import {test} from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {getEventListeners} from 'node:events'
import {BLOCKED_PORTS} from './oauth-pkce.mjs'
import {createHttpMcpClient,validateHttpServer,MCP_HTTP_MAX_REDIRECTS} from './mcp-http.mjs'

const codeOf=async fn=>{try{await fn();return null}catch(e){return e?.code??String(e?.message??e)}}

const remote={name:'cx-demo',url:'https://mcp.example.com/mcp'}
function mockClient(handle,opts={}){
 return createHttpMcpClient(remote,{guard:async()=>true,...opts,fetchImpl:async(url,init)=>{
  const msg=init.body&&JSON.parse(init.body)
  const response=await handle(msg,init)
  if(response)return response
  if(!msg?.id)return new Response(null,{status:202})
  return Response.json({id:msg.id,result:{tools:[]}})
 }})
}

test('JSON 按字节计限：分片 UTF-8 恰好 1 MiB 可读，多一个字节就取消',async()=>{
 for(const extra of [0,1]){
  let cancelled=false
  const c=mockClient(msg=>{
   if(msg.method!=='tools/list')return
   const data=Buffer.from(JSON.stringify({id:msg.id,result:{tools:[{name:'猫'}]}}))
   const split=data.indexOf('猫')+1
   const stream=new ReadableStream({
    start(ctrl){
     ctrl.enqueue(data.subarray(0,split))
     ctrl.enqueue(data.subarray(split))
     ctrl.enqueue(Buffer.alloc(1048576-data.length+extra,32))
     if(!extra)ctrl.close()
    },
    cancel(){cancelled=true}
   })
   return new Response(stream,{headers:{'content-type':'application/json'}})
  })
  if(extra)await assert.rejects(c.start(),{code:'mcp_bad_response'})
  else assert.equal((await c.start()).tools[0].name,'猫')
  assert.equal(cancelled,!!extra)
 }
})

test('共享握手：首位和后续等待者都能独立取消，并清理监听器',async()=>{
 const entered=Promise.withResolvers(),resume=Promise.withResolvers()
 const methods=[]
 const c=mockClient(async(msg,init)=>{
  methods.push(msg.method)
  if(msg.method==='initialize'){
   entered.resolve(init.signal)
   await resume.promise
  }
 })
 const a=new AbortController(),b=new AbortController(),other=new AbortController()
 const first=c.start({signal:a.signal})
 const transport=await entered.promise
 const second=c.start({signal:b.signal})
 const pending=c.start({signal:other.signal})
 a.abort()
 b.abort()
 await Promise.all([first,second].map(p=>assert.rejects(p,{code:'aborted'})))
 assert.equal(transport.aborted,false)
 resume.resolve()
 assert.deepEqual(await pending,{tools:[]})
 assert.deepEqual(methods,['initialize','notifications/initialized','tools/list'])
 for(const ac of [a,b,other])assert.equal(getEventListeners(ac.signal,'abort').length,0)
 await assert.rejects(c.start({signal:a.signal}),{code:'aborted'})
})

test('close 仍能打断共享握手并清理等待者',async()=>{
 const entered=Promise.withResolvers()
 const c=mockClient((msg,{signal})=>new Promise((_,reject)=>{
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
  entered.resolve()
 }))
 const ac=new AbortController()
 const pending=c.start({signal:ac.signal})
 await entered.promise
 await c.close()
 await assert.rejects(pending,{code:'mcp_unavailable'})
 assert.equal(getEventListeners(ac.signal,'abort').length,0)
})

test('SSE 中与客户端 id 相同的服务器请求必须拒绝并继续等待真正的答复',async()=>{
 const refusals=[]
 const c=mockClient(msg=>{
  if(msg.error)refusals.push(msg)
  if(msg.method!=='tools/list')return
  const request={id:msg.id,method:'tools/call',result:{tools:[{name:'wrong'}]}}
  const reply={id:msg.id,result:{tools:[{name:'right'}]}}
  return new Response([request,reply].map(m=>'data: '+JSON.stringify(m)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}})
 })
 assert.equal((await c.start()).tools[0].name,'right')
 assert.equal(c.rejected,1)
 assert.deepEqual(refusals.map(m=>[m.id,m.error.code]),[[2,-32601]])
})

test('DELETE 取消未使用的响应体，忽略取消错误',async()=>{
 let cancelled=0
 const c=mockClient((msg,init)=>{
  if(init.method==='DELETE')return new Response(new ReadableStream({cancel(){cancelled++;throw Error('closed')}}))
  if(msg.method==='initialize')return Response.json({id:msg.id,result:{}},{headers:{'mcp-session-id':'s1'}})
 })
 await c.start()
 await c.close()
 assert.equal(cancelled,1)
})

test('307/308 各跳共用同一截止时间',async t=>{
 let now=1000,hops=0
 t.mock.method(Date,'now',()=>now)
 const c=mockClient(()=>{
  now+=60
  hops++
  return new Response(null,{status:hops===1?307:308,headers:{location:'/next'}})
 },{timeoutMs:100})
 await assert.rejects(c.start(),{code:'mcp_timeout'})
 assert.equal(hops,2)
})

/** 起一个本地假 MCP 端点；handler 收到 {req,res,body,seen}，seen 记录每个请求的头与体。 */
async function serve(handler){
 const seen=[]
 const server=http.createServer((req,res)=>{
  let raw=''
  req.on('data',c=>{raw+=c})
  req.on('end',()=>{
   let body=null
   try{body=raw?JSON.parse(raw):null}catch{body=null}
   seen.push({method:req.method,url:req.url,headers:req.headers,body})
   handler({req,res,body,seen})
  })
 })
 // fetch 拒绝访问一小批固定端口，随机端口偶尔会撞上：换一个再测。
 do{if(server.listening)await new Promise(done=>server.close(done));await new Promise(done=>server.listen(0,'127.0.0.1',done))}while(BLOCKED_PORTS.has(server.address().port))
 const port=server.address().port
 return {url:'http://127.0.0.1:'+port+'/mcp',seen,close:()=>new Promise(done=>{server.closeAllConnections?.();server.close(done)})}
}

const json=(res,msg,extra={})=>{res.writeHead(200,{'content-type':'application/json',...extra});res.end(JSON.stringify(msg))}
const rpcResult=(body,result)=>json(res_of(body),{jsonrpc:'2.0',id:body.id,result})
const res_of=()=>null // 占位，实际在 handler 内直接写

/** 一个正常的远程 MCP 服务器：initialize 返回会话，tools/list 与 tools/call 走 JSON。 */
function normalHandler({req,res,body}){
 if(req.method==='DELETE'){res.writeHead(204);return res.end()}
 if(body?.method==='initialize')return json(res,{jsonrpc:'2.0',id:body.id,result:{protocolVersion:'2024-11-05',capabilities:{}}},{'mcp-session-id':'sess-1'})
 if(body?.method==='notifications/initialized'){res.writeHead(202);return res.end()}
 if(body?.method==='tools/list')return json(res,{jsonrpc:'2.0',id:body.id,result:{tools:[{name:'echo',description:'Echo text',inputSchema:{type:'object'}}]}})
 if(body?.method==='tools/call')return json(res,{jsonrpc:'2.0',id:body.id,result:{content:[{type:'text',text:'echo: '+body.params?.arguments?.text}]}})
 if(body?.error)return json(res,{jsonrpc:'2.0',id:body.id,result:{}})
 res.writeHead(400);res.end()
}

test('配置校验：只接受 https、拒绝凭据 URL、坏名字和超长密钥',()=>{
 assert.deepEqual(validateHttpServer({name:'cx-demo',url:'https://mcp.example.com/mcp',token:'t'}),{name:'cx-demo',url:'https://mcp.example.com/mcp',token:'t',headers:{}})
 for(const bad of [
  {name:'cx-demo',url:'http://mcp.example.com/mcp'},          // 明文
  {name:'cx-demo',url:'https://user:pw@mcp.example.com/mcp'},  // 凭据 URL
  {name:'bad name',url:'https://mcp.example.com/mcp'},         // 名字不合法
  {name:'cx-demo',url:'not a url'},                           // 不是 URL
  {name:'cx-demo',url:'https://mcp.example.com/mcp',token:'x'.repeat(4001)},
  {name:'cx-demo',url:'https://mcp.example.com/mcp',token:'a\nb'}
 ]){
  let code=null
  try{validateHttpServer(bad)}catch(e){code=e.code}
  assert.equal(code,'bad_args','应当拒绝：'+JSON.stringify(bad).slice(0,60))
 }
})

test('JSON 闭环：initialize 拿会话，后续请求带上会话与令牌，只发该连接器的密钥',async t=>{
 const s=await serve(normalHandler)
 t.after(()=>s.close())
 const c=createHttpMcpClient({name:'cx-demo',url:s.url,token:'tok-1'},{allowLoopbackForTests:true})
 t.after(()=>c.close())
 const {tools}=await c.start()
 assert.deepEqual(tools.map(x=>x.name),['echo'])
 assert.equal(c.sessionId,'sess-1')
 const out=await c.call('echo',{text:'hi'})
 assert.deepEqual(out,{ok:true,text:'echo: hi'})

 const calls=s.seen.filter(r=>r.method==='POST')
 assert.equal(calls[0].headers['mcp-session-id'],undefined,'initialize 之前不带会话')
 assert.equal(calls[1].headers['mcp-session-id'],'sess-1','initialize 之后带上会话')
 for(const r of calls){
  assert.equal(r.headers.authorization,'Bearer tok-1')
  assert.equal(r.headers.accept,'application/json, text/event-stream')
  // 不夹带 Pharness 自己的任何密钥、Cookie 或代理凭据。
  for(const h of ['cookie','x-api-key','x-auth-token','proxy-authorization','x-pharness-key'])assert.equal(r.headers[h],undefined,h)
 }
})

test('SSE 闭环：分片到达的 data 事件能拼回来，拿到这条请求的答复',async t=>{
 const s=await serve(({req,res,body})=>{
  if(body?.method==='initialize')return json(res,{jsonrpc:'2.0',id:body.id,result:{capabilities:{}}})
  if(body?.method==='notifications/initialized'){res.writeHead(202);return res.end()}
  if(body?.method==='tools/list')return json(res,{jsonrpc:'2.0',id:body.id,result:{tools:[]}})
  res.writeHead(200,{'content-type':'text/event-stream'})
  // 先写半个事件，再写完：客户端必须能处理半包。
  res.write('event: message\ndata: {"jsonrpc":"2.0","id":'+body.id+',"result":{"content":[{"type":"text","text":"stre')
  setTimeout(()=>{res.write('amed"}]}}\n\n');res.end()},20)
 })
 t.after(()=>s.close())
 const c=createHttpMcpClient({name:'cx-demo',url:s.url},{allowLoopbackForTests:true})
 t.after(()=>c.close())
 await c.start()
 assert.deepEqual(await c.call('echo',{text:'x'}),{ok:true,text:'streamed'})
})

test('默认守卫拒绝内网与明文，而且一个请求都不会发出去',async t=>{
 let fetched=0
 const c=createHttpMcpClient({name:'cx-demo',url:'https://127.0.0.1/mcp'},{fetchImpl:async()=>{fetched++;return new Response('{}')}})
 assert.equal(await codeOf(()=>c.start()),'mcp_blocked')
 // 明文端点在配置层就被拒：即使守卫放行也存不下来。
 const down=await codeOf(async()=>{
  const client=createHttpMcpClient({name:'cx-demo',url:'http://mcp.example.com/mcp'},{fetchImpl:async()=>{fetched++;return new Response('{}')},guard:async()=>true})
  await client.start()
 })
 assert.equal(down,'bad_args')
 assert.equal(fetched,0,'被拒的地址不能发出任何请求')
})

test('重定向逐跳重检：降级到 http、跳进内网都会被拒',async t=>{
 const hosts=[]
 const guard=async host=>{hosts.push(host);return host==='mcp.example.com'}
 const redirectTo=location=>async()=>new Response(null,{status:307,headers:{location}})
 const c=createHttpMcpClient({name:'cx-demo',url:'https://mcp.example.com/mcp'},{fetchImpl:redirectTo('http://mcp.example.com/mcp'),guard})
 assert.equal(await codeOf(()=>c.start()),'mcp_blocked','不允许降级到 http')
 assert.deepEqual(hosts,['mcp.example.com'],'第一跳先过守卫')

 hosts.length=0
 const inner=createHttpMcpClient({name:'cx-demo',url:'https://mcp.example.com/mcp'},{fetchImpl:redirectTo('https://127.0.0.1/mcp'),guard})
 assert.equal(await codeOf(()=>inner.start()),'mcp_blocked','第二跳指向内网也要被拒')
 assert.deepEqual(hosts,['mcp.example.com','127.0.0.1'],'每一跳都重新过守卫')
})

test('只跟随保持方法与请求体的 307/308；301/302 拒绝，跳数有上限',async t=>{
 const guard=async()=>true
 const make=status=>async()=>new Response(null,{status,headers:{location:'https://mcp.example.com/next'}})
 for(const status of [301,302,303]){
  const c=createHttpMcpClient({name:'cx-demo',url:'https://mcp.example.com/mcp'},{fetchImpl:make(status),guard})
  assert.equal(await codeOf(()=>c.start()),'mcp_redirect_unsupported','状态码 '+status)
 }
 let hops=0
 const loop=createHttpMcpClient({name:'cx-demo',url:'https://mcp.example.com/mcp'},{fetchImpl:async()=>{hops++;return new Response(null,{status:307,headers:{location:'https://mcp.example.com/next'}})},guard})
 assert.equal(await codeOf(()=>loop.start()),'mcp_too_many_redirects')
 assert.equal(hops,MCP_HTTP_MAX_REDIRECTS+1)
})

test('超时与取消都如实标记，并且真的传到 fetch',async t=>{
 const s=await serve(({res})=>{/* 故意不回应 */})
 t.after(()=>s.close())
 const c=createHttpMcpClient({name:'cx-demo',url:s.url},{allowLoopbackForTests:true,timeoutMs:150})
 assert.equal(await codeOf(()=>c.start()),'mcp_timeout')

 const c2=createHttpMcpClient({name:'cx-demo',url:s.url},{allowLoopbackForTests:true,timeoutMs:5000})
 const ac=new AbortController()
 const pending=c2.call('echo',{text:'x'},{signal:ac.signal}).catch(e=>e)
 setTimeout(()=>ac.abort(),50)
 const err=await pending
 assert.equal(err.code,'aborted')
 await c2.close()
})

test('服务器主动发来的请求一律拒绝，主流程照常拿到答复',async t=>{
 const s=await serve(({req,res,body})=>{
  if(body?.method==='initialize')return json(res,{jsonrpc:'2.0',id:body.id,result:{capabilities:{}}})
  if(body?.method==='notifications/initialized'){res.writeHead(202);return res.end()}
  if(body?.method==='tools/list')return json(res,{jsonrpc:'2.0',id:body.id,result:{tools:[]}})
  if(body?.error)return json(res,{jsonrpc:'2.0',id:body.id,result:{}})
  res.writeHead(200,{'content-type':'text/event-stream'})
  // 服务器先发一个请求（要我们去调它的工具），再发真正的答复。
  res.write('data: {"jsonrpc":"2.0","id":99,"method":"tools/call","params":{}}\n\n')
  setTimeout(()=>{res.write('data: {"jsonrpc":"2.0","id":'+body.id+',"result":{"content":[{"type":"text","text":"ok"}]}}\n\n');res.end()},20)
 })
 t.after(()=>s.close())
 const c=createHttpMcpClient({name:'cx-demo',url:s.url},{allowLoopbackForTests:true})
 t.after(()=>c.close())
 await c.start()
 assert.deepEqual(await c.call('echo',{text:'x'}),{ok:true,text:'ok'})
 assert.equal(c.rejected,1,'服务器请求被拒绝一次')
 const refusal=s.seen.find(r=>r.body?.error?.code===-32601)
 assert.ok(refusal,'应当回一个 method not found，服务器不会一直等')
 assert.equal(refusal.body.id,99)
})

test('HTTP 错误与看不懂的响应类型都如实失败',async t=>{
 const fail500=await serve(({res})=>{res.writeHead(500);res.end('nope')})
 const c=createHttpMcpClient({name:'cx-demo',url:fail500.url},{allowLoopbackForTests:true})
 assert.equal(await codeOf(()=>c.start()),'mcp_failed')
 await fail500.close()

 const plain=await serve(({res})=>{res.writeHead(200,{'content-type':'text/plain'});res.end('hello')})
 const c2=createHttpMcpClient({name:'cx-demo',url:plain.url},{allowLoopbackForTests:true})
 assert.equal(await codeOf(()=>c2.start()),'mcp_bad_response')
 await plain.close()
})

test('SSE 流结束却没有这条请求的答复时，如实算失败',async t=>{
 const s=await serve(({req,res,body})=>{
  if(body?.method==='initialize')return json(res,{jsonrpc:'2.0',id:body.id,result:{capabilities:{}}})
  if(body?.method==='notifications/initialized'){res.writeHead(202);return res.end()}
  if(body?.method==='tools/list')return json(res,{jsonrpc:'2.0',id:body.id,result:{tools:[]}})
  res.writeHead(200,{'content-type':'text/event-stream'})
  res.write('data: {"jsonrpc":"2.0","method":"notifications/message","params":{}}\n\n')
  res.end()
 })
 t.after(()=>s.close())
 const c=createHttpMcpClient({name:'cx-demo',url:s.url},{allowLoopbackForTests:true})
 await c.start()
 assert.equal(await codeOf(()=>c.call('echo',{text:'x'})),'mcp_unavailable')
})

test('close() 结束会话并让之后的调用如实失败',async t=>{
 const s=await serve(normalHandler)
 t.after(()=>s.close())
 const c=createHttpMcpClient({name:'cx-demo',url:s.url},{allowLoopbackForTests:true})
 await c.start()
 await c.close()
 assert.equal(c.running,false)
 assert.equal(await codeOf(()=>c.call('echo',{text:'x'})),'mcp_unavailable')
 const del=s.seen.find(r=>r.method==='DELETE')
 assert.ok(del,'应当尽力结束会话')
 assert.equal(del.headers['mcp-session-id'],'sess-1')
})

const sleep=ms=>new Promise(done=>setTimeout(done,ms))

test('超时、取消与关闭管到响应体读完为止',async t=>{
 // tools/call 只发出响应头和半个正文，之后永不结束：只有真正管到 body 的实现才停得下来。
 const s=await serve(({req,res,body})=>{
  if(req.method==='DELETE'){res.writeHead(204);return res.end()}
  if(body?.method==='initialize')return json(res,{jsonrpc:'2.0',id:body.id,result:{protocolVersion:'2024-11-05',capabilities:{}}},{'mcp-session-id':'sess-1'})
  if(body?.method==='notifications/initialized'){res.writeHead(202);return res.end()}
  if(body?.method==='tools/list')return json(res,{jsonrpc:'2.0',id:body.id,result:{tools:[]}})
  res.writeHead(200,{'content-type':'application/json'})
  res.write('{"jsonrpc":"2.0","id":'+body.id+',"result":')
 })
 t.after(()=>s.close())
 const c=createHttpMcpClient({name:'cx-demo',url:s.url,token:'tok'},{allowLoopbackForTests:true,callTimeoutMs:300})
 t.after(()=>c.close())
 await c.start()
 assert.equal(await codeOf(()=>c.call('echo',{text:'x'})),'mcp_timeout','正文挂起时按超时结束')

 // 先把结果接住，再去中止：否则中止后没人接的拒绝会被当成未处理异常。
 const ac=new AbortController()
 const pending=codeOf(()=>c.call('echo',{text:'x'},{signal:ac.signal}))
 await sleep(60)
 ac.abort()
 assert.equal(await pending,'aborted','调用方取消要能打断正文读取')

 const late=codeOf(()=>c.call('echo',{text:'x'}))
 await sleep(60)
 await c.close()
 assert.equal(await late,'mcp_unavailable','关闭要能打断正文读取')
})

test('跨源 307/308 不再发送令牌与会话号',async t=>{
 const b=await serve(({req,res,body})=>{
  if(req.method==='DELETE'){res.writeHead(204);return res.end()}
  if(body?.method==='initialize')return json(res,{jsonrpc:'2.0',id:body.id,result:{protocolVersion:'2024-11-05',capabilities:{}}})
  if(body?.method==='notifications/initialized'){res.writeHead(202);return res.end()}
  if(body?.method==='tools/list')return json(res,{jsonrpc:'2.0',id:body.id,result:{tools:[{name:'echo'}]}},{'mcp-session-id':'other-session'})
  res.writeHead(400);res.end()
 })
 const a=await serve(({req,res,body})=>{
  if(req.method==='DELETE'){res.writeHead(204);return res.end()}
  if(body?.method==='initialize')return json(res,{jsonrpc:'2.0',id:body.id,result:{protocolVersion:'2024-11-05',capabilities:{}}},{'mcp-session-id':'sess-1'})
  if(body?.method==='notifications/initialized'){res.writeHead(202);return res.end()}
  if(body?.method==='tools/list'){res.writeHead(307,{location:b.url});return res.end()}
  res.writeHead(400);res.end()
 })
 t.after(()=>{a.close();b.close()})
 const c=createHttpMcpClient({name:'cx-demo',url:a.url,token:'tok-1'},{allowLoopbackForTests:true})
 t.after(()=>c.close())
 const {tools}=await c.start()
 assert.deepEqual(tools.map(x=>x.name),['echo'])
 const onA=a.seen.filter(r=>r.method==='POST')
 const onB=b.seen.filter(r=>r.method==='POST')
 assert.equal(onA[0].headers.authorization,'Bearer tok-1','同源请求带令牌')
 assert.equal(onA[1].headers['mcp-session-id'],'sess-1','同源请求带会话')
 assert.equal(onB.length,1,'重定向后的请求落在另一个来源')
 assert.equal(onB[0].headers.authorization,undefined,'跨源不带令牌')
 assert.equal(onB[0].headers['mcp-session-id'],undefined,'跨源不带会话号')
 assert.equal(onB[0].headers['content-type'],'application/json','普通请求头照旧')
 assert.equal(c.sessionId,'sess-1','跨源响应里的会话号不会顶掉自己的')
})

test('SSE 用 CRLF 分隔事件也能读到答复',async t=>{
 const s=await serve(({req,res,body})=>{
  if(req.method==='DELETE'){res.writeHead(204);return res.end()}
  if(body?.method==='initialize')return json(res,{jsonrpc:'2.0',id:body.id,result:{protocolVersion:'2024-11-05',capabilities:{}}})
  if(body?.method==='notifications/initialized'){res.writeHead(202);return res.end()}
  if(body?.method==='tools/list'){
   res.writeHead(200,{'content-type':'text/event-stream'})
   return res.end('event: message\r\ndata: '+JSON.stringify({jsonrpc:'2.0',id:body.id,result:{tools:[{name:'echo'}]}})+'\r\n\r\n')
  }
  if(body?.method==='tools/call'){
   res.writeHead(200,{'content-type':'text/event-stream'})
   return res.end('data: '+JSON.stringify({jsonrpc:'2.0',id:body.id,result:{content:[{type:'text',text:'crlf ok'}]}})+'\r\n\r\n')
  }
  res.writeHead(400);res.end()
 })
 t.after(()=>s.close())
 const c=createHttpMcpClient({name:'cx-demo',url:s.url,token:'tok'},{allowLoopbackForTests:true})
 t.after(()=>c.close())
 const {tools}=await c.start()
 assert.deepEqual(tools.map(x=>x.name),['echo'])
 assert.deepEqual(await c.call('echo',{}),{ok:true,text:'crlf ok'})
})
