import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {request} from 'node:http'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {createConnectBridge} from './connect-bridge.mjs'

const timeout=30000
const spec={name:'echo',description:'Echo test input',inputSchema:{type:'object'},annotations:{readOnlyHint:true}}
const fixture=(t,overrides={})=>{
 const service=createConnectBridge({list:async()=>[spec],call:async(scope,name,args)=>({ok:true,text:scope.tag+':'+name+':'+args.value}),...overrides})
 t.after(()=>service.close())
 return service
}

function post({url,token},path,{body='{}',headers={},chunks,signal,method='POST'}={}){
 return new Promise((resolve,reject)=>{
  const req=request(url+path,{method,signal,headers:{
   ...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json',...headers
  }},res=>{
   let text=''
   res.setEncoding('utf8').on('data',chunk=>text+=chunk)
   res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(text)}))
   res.on('error',reject)
  })
  req.on('error',reject)
  for(const chunk of chunks??[body])req.write(chunk)
  req.end()
 })
}

test('bridge requires a bearer token, exact loopback Host, JSON and no Origin',{timeout},async t=>{
 const bridge=fixture(t)
 const connection=await bridge.open({tag:'first'})
 const {url,token}=connection
 assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/)
 assert.match(token,/^[a-f0-9]{64}$/)
 assert.deepEqual(await post(connection,'/tools'),{status:200,body:{tools:[spec]}})
 assert.equal((await post({url},'/tools')).status,401)
 assert.equal((await post({url,token:'a'.repeat(64)},'/tools')).status,401)
 assert.equal((await post(connection,'/tools',{headers:{Origin:''}})).status,403)
 assert.equal((await post(connection,'/tools',{headers:{Host:'localhost:'+new URL(url).port}})).status,403)
 assert.equal((await post(connection,'/tools',{headers:{'Content-Type':'text/plain'}})).status,415)
 assert.equal((await post(connection,'/tools',{method:'PUT'})).status,405)
 assert.equal((await post(connection,'/call',{body:'{'})).status,400)
 assert.equal((await post(connection,'/call',{body:JSON.stringify({name:'echo',args:[]})})).status,400)
})

test('bridge bounds declared and streaming requests, truncates UTF-8 text and hides exceptions',{timeout},async t=>{
 const bridge=fixture(t,{call:async(_scope,name)=>{
  if(name==='throw')throw Error('private credential and address')
  return {ok:true,text:'界'.repeat(100000)}
 }})
 const connection=await bridge.open({})
 const large='x'.repeat(1024*1024)
 assert.equal((await post(connection,'/call',{body:'a',headers:{'Content-Length':large.length+1}})).status,413)
 assert.equal((await post(connection,'/call',{chunks:[large,'x']})).status,413)
 const answer=await post(connection,'/call',{body:'{"name":"large","args":{}}'})
 assert.equal(answer.status,200)
 assert.equal(Buffer.byteLength(answer.body.text),200*1024-2)
 assert.ok(answer.body.text.endsWith('界'))
 assert.deepEqual(await post(connection,'/call',{body:'{"name":"throw","args":{}}'}),
  {status:500,body:{error:'Bridge request failed'}})
})

test('concurrent tokens keep their own scope and abort only their active calls on release',{timeout},async t=>{
 const started=Promise.withResolvers(),aborted=Promise.withResolvers()
 const first={tag:'first'},second={tag:'second'}
 const bridge=fixture(t,{list:async scope=>[{...spec,description:scope.tag}],call:async(scope,_name,_args,{signal})=>{
  if(scope===second)return {ok:true,text:'second'}
  assert.equal(scope,first)
  started.resolve()
  await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
  aborted.resolve()
  return {ok:true,text:'late'}
 }})
 const [a,b]=await Promise.all([bridge.open(first),bridge.open(second)])
 assert.equal(a.url,b.url)
 assert.notEqual(a.token,b.token)
 const body='{"name":"echo","args":{}}'
 const pending=post(a,'/call',{body})
 await started.promise
 assert.deepEqual(await post(b,'/call',{body}),{status:200,body:{ok:true,text:'second'}})
 bridge.release(a.token)
 await aborted.promise
 assert.equal((await pending).status,401)
 assert.equal((await post(a,'/tools')).status,401)
 assert.equal((await post(b,'/tools')).body.tools[0].description,'second')
 await bridge.release(b.token)
 await assert.rejects(post(b,'/tools'),e=>['ECONNREFUSED','ECONNRESET'].includes(e.code))
 const reopened=await bridge.open(second)
 assert.equal((await post(reopened,'/tools')).status,200)
})

test('disconnecting the HTTP client aborts the host call, and closing during open revokes the pending token',{timeout},async t=>{
 const started=Promise.withResolvers(),aborted=Promise.withResolvers()
 const bridge=fixture(t,{call:async(_scope,_name,_args,{signal})=>{
  started.resolve()
  await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
  aborted.resolve()
  return {ok:true,text:'late'}
 }})
 const connection=await bridge.open({})
 const controller=new AbortController()
 const pending=post(connection,'/call',{body:'{"name":"echo","args":{}}',signal:controller.signal})
 await started.promise
 controller.abort()
 await assert.rejects(pending,{name:'AbortError'})
 await aborted.promise
 const other=fixture(t)
 const opening=other.open({})
 const closing=other.close()
 await assert.rejects(opening,/closed/)
 await closing
})

test('stdio negotiates MCP, forwards list and call, reports offline and exits on EOF',{timeout},async t=>{
 const bridge=fixture(t)
 const connection=await bridge.open({tag:'stdio'})
 const child=spawn(process.execPath,[fileURLToPath(new URL('./connect-mcp.mjs',import.meta.url))],{
  env:{...process.env,PHARNESS_BRIDGE_URL:connection.url,PHARNESS_BRIDGE_TOKEN:connection.token},
  stdio:['pipe','pipe','pipe'],windowsHide:true
 })
 t.after(()=>{child.kill()})
 const exited=once(child,'close')
 const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
 let id=0,stderr=''
 child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk)
 const send=(method,params,id)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,id})+'\n')
 const rpc=async(method,params)=>{
  send(method,params,++id)
  const {value}=await lines.next()
  assert.ok(value)
  assert.ok(!value.includes(connection.token))
  const response=JSON.parse(value)
  assert.equal(response.id,id)
  return response
 }
 assert.equal((await rpc('initialize',{protocolVersion:'2025-06-18'})).result.protocolVersion,'2024-11-05')
 send('notifications/initialized')
 assert.deepEqual((await rpc('tools/list')).result,{tools:[spec]})
 assert.deepEqual((await rpc('tools/call',{name:'echo',arguments:{value:'a\u2028b'}})).result,
  {content:[{type:'text',text:'stdio:echo:a\u2028b'}]})
 await bridge.release(connection.token)
 assert.match((await rpc('tools/list')).error.message,/Pharness tool bridge is unavailable/)
 child.stdin.end()
 assert.deepEqual(await exited,[0,null])
 assert.equal(stderr,'')
})
