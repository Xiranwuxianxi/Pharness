// MCP 远程传输（Streamable HTTP）：向单个端点 POST JSON-RPC，响应可以是 application/json 或 text/event-stream。
// 与 stdio 客户端保持同一套语义：只实现 initialize / tools/list / tools/call，服务器主动发来的请求一律拒绝。
// 安全边界：只允许 https、必须过公网地址守卫（拒绝 localhost、私网、链路本地、凭据 URL），
// 每一跳重定向都重新过守卫且不允许降级到 http；取消会传播到 fetch 与 SSE 流，结果如实标记。
// 只发送用户为该连接器配置的 token，Pharness 自己的密钥不会发出去。
import {publicTarget} from './guardproxy.mjs'
import {MCP_PROTOCOL,contentText} from './mcp.mjs'

export const MCP_HTTP_MAX_REDIRECTS=3
export const MCP_HTTP_TEXT_MAX=20000
const NAME=/^[a-z0-9][a-z0-9_-]{0,31}$/i
const REDIRECT_KEEP= new Set([307,308])
const fail=(code,extra)=>{throw Object.assign(Error(code),{code,...extra})}

/** 默认守卫：主机必须解析成公开地址，否则拒绝。 */
export async function defaultGuard(host){
 return !!(await publicTarget(host))
}

/** 校验远程服务器配置；只接受 https、拒绝带凭据的 URL，不接受自定义请求头。 */
export function validateHttpServer(config,{allowLoopbackForTests=false}={}){
 if(!config||typeof config!=='object')fail('bad_args')
 const name=String(config.name??'').trim()
 if(!NAME.test(name))fail('bad_args')
 const raw=String(config.url??'').trim()
 if(!raw||raw.length>2000||/[\u0000-\u001f\u007f]/.test(raw))fail('bad_args')
 let url
 try{url=new URL(raw)}catch{fail('bad_args')}
 // 配置层就只收 https：明文端点不该被存下来。重定向降级由运行时守卫再拦一次。
 if(!allowLoopbackForTests&&url.protocol!=='https:')fail('bad_args')
 if(url.username||url.password)fail('bad_args')
 const token=config.token==null?'':String(config.token)
 if(token.length>4000||/[\u0000-\u001f\u007f]/.test(token))fail('bad_args')
 return {name,url:url.toString(),token}
}

/**
 * 连接一个远程 MCP 服务器。
 * start() 幂等，返回 {tools:[{name,description,inputSchema}]}；close() 中止进行中的请求并尽力结束会话。
 * allowLoopbackForTests 只给测试用：它同时放开协议与地址检查，生产路径永远不要传。
 */
export function createHttpMcpClient(config,{fetchImpl=fetch,guard=defaultGuard,timeoutMs=15000,callTimeoutMs=60000,allowLoopbackForTests=false}={}){
 const server=validateHttpServer(config,{allowLoopbackForTests})
 let closed=false,seq=0,starting=null,sessionId=''
 let tools=[],rejected=0,lastError=''
 const inflight=new Set()

 async function checkUrl(raw){
  let u
  try{u=new URL(raw)}catch{fail('bad_args')}
  if(u.username||u.password)fail('mcp_blocked')
  if(allowLoopbackForTests)return u
  // 只允许 https；守卫拒绝 localhost、私网、链路本地与内网名字。
  if(u.protocol!=='https:')fail('mcp_blocked')
  let ok=false
  try{ok=!!(await guard(u.hostname))}catch{ok=false}
  if(!ok)fail('mcp_blocked')
  return u
 }

 function headers(){
  const h={'Content-Type':'application/json','Accept':'application/json, text/event-stream'}
  if(server.token)h.Authorization='Bearer '+server.token
  if(sessionId)h['Mcp-Session-Id']=sessionId
  return h
 }

 /** 发一个请求；手动跟随重定向，每一跳重新过守卫，且只跟随保持方法与请求体的 307/308。 */
 async function send(body,{method='POST',timeout=timeoutMs,signal}={}){
  if(closed)fail('mcp_unavailable')
  let url=server.url
  for(let hop=0;hop<=MCP_HTTP_MAX_REDIRECTS;hop++){
   await checkUrl(url)
   const controller=new AbortController()
   let timedOut=false
   const timer=setTimeout(()=>{timedOut=true;controller.abort()},timeout)
   timer.unref?.()
   const onAbort=()=>controller.abort()
   if(signal){
    if(signal.aborted){clearTimeout(timer);fail('aborted')}
    signal.addEventListener('abort',onAbort,{once:true})
   }
   inflight.add(controller)
   let res
   try{
    res=await fetchImpl(url,{method,headers:headers(),body:body===undefined?undefined:JSON.stringify(body),redirect:'manual',signal:controller.signal})
   }catch(e){
    if(signal?.aborted)fail('aborted')
    if(timedOut)fail('mcp_timeout')
    if(closed)fail('mcp_unavailable')
    fail('mcp_unavailable',{message:String(e?.message??'')})
   }finally{
    clearTimeout(timer)
    signal?.removeEventListener('abort',onAbort)
    inflight.delete(controller)
   }
   if(res.status===307||res.status===308){
    const location=res.headers?.get?.('location')
    if(!location)fail('mcp_bad_response')
    if(!REDIRECT_KEEP.has(res.status))fail('mcp_redirect_unsupported')
    // 下一跳重新过守卫：降级到 http、跳到内网都会在这里被拒。
    url=new URL(location,url).toString()
    continue
   }
   if(res.status>=300&&res.status<400)fail('mcp_redirect_unsupported')
   return res
  }
  fail('mcp_too_many_redirects')
 }

 /** 拒绝服务器主动发来的请求：回一个 method not found，失败也不影响当前调用。 */
 function refuseServerRequest(msg){
  rejected++
  send({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'method not found'}},{timeout:5000}).catch(()=>{})
 }

 function pick(msg,id){
  if(!msg||typeof msg!=='object')return null
  if(msg.id!==undefined&&msg.id!==null&&String(msg.id)===String(id))return msg
  if(msg.id!==undefined&&typeof msg.method==='string'){refuseServerRequest(msg);return null}
  return null
 }

 async function readJson(res,id){
  let msg
  try{msg=await res.json()}catch{fail('mcp_bad_response')}
  const picked=pick(msg,id)
  if(!picked)fail('mcp_bad_response')
  return picked
 }

 async function readSse(res,id,{signal}){
  const body=res.body
  if(!body||typeof body.getReader!=='function')fail('mcp_bad_response')
  const reader=body.getReader()
  const decoder=new TextDecoder()
  let buffer=''
  try{
   for(;;){
    const {value,done}=await reader.read()
    if(done)break
    buffer+=decoder.decode(value,{stream:true})
    let index
    while((index=buffer.indexOf('\n\n'))>=0){
     const raw=buffer.slice(0,index)
     buffer=buffer.slice(index+2)
     const data=raw.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).replace(/^ /,'')).join('\n')
     if(!data)continue
     let msg
     try{msg=JSON.parse(data)}catch{continue}
     const picked=pick(msg,id)
     if(picked)return picked
    }
    if(buffer.length>1048576)fail('mcp_bad_response')
   }
  }finally{
   try{await reader.cancel()}catch{}
  }
  if(signal?.aborted)fail('aborted')
  // 流结束还没有等到这条请求的答复：如实算失败，不假装成功。
  fail('mcp_unavailable')
 }

 async function readResponse(res,id,{signal}={}){
  const sid=res.headers?.get?.('mcp-session-id')
  if(sid)sessionId=String(sid).slice(0,200)
  if(res.status===202)return null
  if(!res.ok)fail('mcp_failed',{status:res.status})
  const type=String(res.headers?.get?.('content-type')??'').toLowerCase()
  if(type.includes('application/json'))return await readJson(res,id)
  if(type.includes('text/event-stream'))return await readSse(res,id,{signal})
  fail('mcp_bad_response')
 }

 async function request(method,params,{timeout=timeoutMs,signal}={}){
  const id=++seq
  const res=await send({jsonrpc:'2.0',id,method,params},{timeout,signal})
  const msg=await readResponse(res,id,{signal})
  if(!msg)fail('mcp_bad_response')
  if(msg.error)fail('mcp_failed',{message:String(msg.error?.message??'')})
  return msg.result
 }

 function start({signal}={}){
  if(starting)return starting
  starting=(async()=>{
   await request('initialize',{protocolVersion:MCP_PROTOCOL,capabilities:{},clientInfo:{name:'pharness',version:'1'}},{signal})
   try{await send({jsonrpc:'2.0',method:'notifications/initialized',params:{}},{timeout:5000})}catch{}
   const list=await request('tools/list',{},{signal})
   tools=(Array.isArray(list?.tools)?list.tools:[]).filter(t=>t&&typeof t.name==='string').slice(0,128).map(t=>({
    name:t.name,
    description:String(t.description??'').slice(0,1000),
    inputSchema:t.inputSchema&&typeof t.inputSchema==='object'?t.inputSchema:undefined
   }))
   return {tools}
  })().catch(e=>{lastError=String(e?.code??e?.message??e);starting=null;throw e})
  return starting
 }

 async function call(tool,args,{signal,timeoutMs:limit=callTimeoutMs}={}){
  // 取消要一路传到握手阶段，否则等待期间无法停下。
  await start({signal})
  const result=await request('tools/call',{name:tool,arguments:args&&typeof args==='object'&&!Array.isArray(args)?args:{}},{timeout:limit,signal})
  return {ok:!result?.isError,text:contentText(result)}
 }

 async function close(){
  if(closed)return
  closed=true
  for(const controller of inflight){try{controller.abort()}catch{}}
  inflight.clear()
  if(!sessionId)return
  // 尽力结束会话；服务器不支持或已断开都不算错误。
  try{
   await checkUrl(server.url)
   await fetchImpl(server.url,{method:'DELETE',headers:headers(),redirect:'manual',signal:AbortSignal.timeout(3000)})
  }catch{}
 }

 return {name:server.name,start,call,close,get tools(){return tools},get sessionId(){return sessionId},get running(){return !closed},get rejected(){return rejected},get lastError(){return lastError}}
}
