import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PassThrough,Writable} from 'node:stream'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {mkdirSync,mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {join,resolve,posix} from 'node:path'
import {fileURLToPath} from 'node:url'
import {serve,publicError} from './service.mjs'

const tick=()=>new Promise(done=>setImmediate(done))
function start(handle){
 const input=new PassThrough(),output=new PassThrough()
 const host={input,output,text:'',closed:0,
   send:(...list)=>input.write(list.map(x=>(typeof x==='string'?x:JSON.stringify(x))+'\n').join('')),
   replies:()=>host.text.split('\n').slice(0,-1).map(x=>JSON.parse(x)),
   async until(count){while(host.replies().length<count)await once(output,'data');return host.replies()}}
 output.setEncoding('utf8');output.on('data',part=>{host.text+=part})
 host.done=serve({handle:async msg=>handle(msg),close(){host.closed++}},input,output)
 return host
}
const gate=()=>Promise.withResolvers()

test('A slow request does not hold back later ones, and replies carry their own id',async()=>{
 const slow=gate()
 const host=start(msg=>msg.op==='pick'?slow.promise:msg.value)
 host.send({id:1,msg:{op:'pick'}},{id:2,msg:{op:'state',value:'a'}},{id:'x',msg:{op:'state',value:'b'}})
 assert.deepEqual(await host.until(2),[{id:2,result:'a'},{id:'x',result:'b'}])
 slow.resolve('C:/work')
 assert.deepEqual((await host.until(3))[2],{id:1,result:'C:/work'})
 host.input.end();await host.done
})

test('Bare requests keep the earlier reply shape, even when they have an id field',async()=>{
 const host=start(msg=>{if(msg.op==='bad')throw Error('项目不存在');return msg.id})
 host.send({op:'kbGet',id:7})
 await host.until(1)
 host.send({op:'select'})
 await host.until(2)
 host.send({op:'bad'},{id:3,msg:{op:'bad'}},{id:4,msg:{op:'select'}})
 assert.deepEqual(await host.until(5),[{result:7},{result:null},{error:'项目不存在'},{id:3,error:'项目不存在'},{id:4,result:null}])
 host.input.end();await host.done
})

test('Malformed input gets a safe reply and does not stop the service',async()=>{
 const host=start(()=>'ok')
 host.send('{"key":"sk-secret-value"','null','[]','{"id":5,"msg":null}','{"id":{},"msg":{"op":"state"}}',{id:6,msg:{op:'state'}})
 const replies=await host.until(6),error='请求格式无效'
 assert.deepEqual(replies.filter(x=>x.error),[{error},{error},{error},{id:5,error},{id:null,error}])
 assert.deepEqual(replies.find(x=>x.result),{id:6,result:'ok'})
 assert.doesNotMatch(host.text,/secret/)
 host.input.end();await host.done
})

test('Errors never expose paths, credentials or raw CLI output',async()=>{
 const coded=(message,code)=>Object.assign(Error(message),{code})
 const cases=[
   [Error('请填写必填内容'),'请填写必填内容'],
   [Error('模型服务 HTTP 401'),'模型服务 HTTP 401'],
   [coded("ENOENT: no such file or directory, realpath 'C:\\Users\\某人\\secret'",'ENOENT'),'找不到指定的文件或目录'],
   [coded('Command failed: python cast.py secret',1),'操作未完成，请重试'],
   [Error('无法读取 C:\\Users\\secret'),'操作未完成，请重试'],
   [Error('无法读取 /home/secret/file'),'操作未完成，请重试'],
   [Error('密钥 sk-secret-0123456789 无效'),'操作未完成，请重试'],
   [Error('失败\n    at secret.mjs:1'),'操作未完成，请重试'],
   [TypeError("Cannot read properties of undefined (reading 'secret')"),'操作未完成，请重试'],
   [TypeError('fetch failed'),'无法连接服务，请检查地址和网络'],
   [new DOMException('The operation was aborted due to timeout','TimeoutError'),'等待服务响应超时，请重试'],
   ['secret','操作未完成，请重试'],[undefined,'操作未完成，请重试']]
 const host=start(msg=>{throw cases[msg.n][0]})
 host.send(...cases.map((_,n)=>({id:n,msg:{op:'x',n}})))
 for(const {id,error} of await host.until(cases.length))assert.equal(error,cases[id][1])
 assert.doesNotMatch(host.text,/secret|Users/)
 assert.equal(publicError(cases[0][0]),'请填写必填内容')
 host.input.end();await host.done
})

test('Replies stay whole across split input, line separators and a slow reader',async()=>{
 const chunks=[]
 const output=new Writable({highWaterMark:16,write(chunk,_,done){chunks.push(chunk);setImmediate(done)}})
 const input=new PassThrough()
 const done=serve({handle:async msg=>{if(msg.n%3)await tick();return msg.text},close(){}},input,output)
 const text=n=>'第'+n+'条\u2028\u2029\r\n"'+'文'.repeat(n*50)
 const bytes=Buffer.from(Array.from({length:60},(_,n)=>JSON.stringify({id:n,msg:{op:'x',n,text:text(n)}})+'\n').join(''))
 // An odd chunk size cuts through multi-byte characters.
 for(let i=0;i<bytes.length;i+=997)input.write(bytes.subarray(i,i+997))
 input.end();await done
 const replies=Buffer.concat(chunks).toString().split('\n').slice(0,-1).map(x=>JSON.parse(x))
 assert.equal(replies.length,60)
 assert.equal(new Set(replies.map(x=>x.id)).size,60)
 for(const {id,result} of replies)assert.equal(result,text(id))
})

test('End of input waits for running requests, then closes once',async()=>{
 const slow=gate()
 const host=start(msg=>msg.op==='slow'?slow.promise:'quick')
 host.input.end('{"id":1,"msg":{"op":"slow"}}\n{"id":2,"msg":{"op":"x"}}')
 await host.until(1);await tick();await tick()
 assert.equal(host.closed,0)
 slow.resolve('saved');await host.done
 assert.equal(host.closed,1)
 assert.deepEqual(host.replies(),[{id:2,result:'quick'},{id:1,result:'saved'}])
})

test('A lost output pipe still finishes work and closes',async()=>{
 const slow=gate();let closed=0
 const input=new PassThrough()
 const output=new Writable({write(chunk,_,done){done(Object.assign(Error('broken pipe'),{code:'EPIPE'}))}})
 const done=serve({handle:()=>slow.promise,close(){closed++}},input,output)
 input.end('{"id":1,"msg":{"op":"x"}}\n{"id":2,"msg":{"op":"x"}}\n')
 slow.resolve(1);await done
 assert.equal(closed,1)
})

test('A disconnect sent during a connect takes effect last, without blocking other requests',async()=>{
 const connect=gate(),log=[]
 const host=start(async msg=>{if(msg.op==='modelConnect')await connect.promise;log.push(msg.op)})
 host.send({id:1,msg:{op:'modelConnect'}},{id:2,msg:{op:'modelDisconnect'}},{id:3,msg:{op:'agents'}},{id:4,msg:{op:'state'}})
 await host.until(2)
 assert.deepEqual([...log].sort(),['agents','state'])
 connect.reject(Error('连接失败'))
 const replies=await host.until(4)
 assert.deepEqual(replies.slice(2),[{id:1,error:'连接失败'},{id:2,result:null}])
 assert.equal(log[2],'modelDisconnect')
 host.input.end();await host.done
})

test('The real service process answers by id and exits cleanly at end of input',async t=>{
 const parent=resolve(process.env.PH_TEST_TMP||'.local')
 mkdirSync(parent,{recursive:true})
 const home=mkdtempSync(join(parent,'pharness-ipc-'))
 t.after(()=>rmSync(home,{recursive:true,force:true}))
 const child=spawn(process.execPath,[fileURLToPath(new URL('./service.mjs',import.meta.url))],
   {env:{...process.env,LOCALAPPDATA:home,HOME:home,USERPROFILE:home,XDG_DATA_HOME:home},stdio:['pipe','pipe','inherit']})
 t.after(()=>child.kill())
 const exit=once(child,'exit'),replies=new Map()
 child.stdin.end([{id:1,msg:{op:'add',path:join(home,'missing')}},{id:2,msg:{op:'add',path:home}},{id:3,msg:{op:'state'}}].map(x=>JSON.stringify(x)+'\n').join(''))
 for await(const line of createInterface({input:child.stdout})){const reply=JSON.parse(line);replies.set(reply.id,reply)}
 assert.deepEqual(await exit,[0,null])
 assert.equal(replies.get(1).error,'找不到指定的文件或目录')
 // Storage requests keep their order, so the project added just before is visible.
 assert.equal(replies.get(3).result.current.id,replies.get(2).result)
})

test('The desktop bundle includes every script the service loads',()=>{
 const resources=JSON.parse(readFileSync('src-tauri/tauri.conf.json','utf8')).bundle.resources
 const seen=new Set(),queue=['service.mjs']
 for(const name of queue){
   if(seen.has(name))continue
   seen.add(name)
   assert.equal(resources['../apps/projects/'+name],'apps/projects/'+name,name+' is missing from the desktop bundle')
   const code=readFileSync(new URL('./'+name,import.meta.url),'utf8')
   for(const [,file] of code.matchAll(/from\s+'(\.{1,2}\/[^']+)'/g))queue.push(posix.normalize(posix.join(posix.dirname(name),file)))
 }
 assert.ok(seen.size>5)
})
