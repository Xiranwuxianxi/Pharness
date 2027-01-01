// MCP 远程传输（Streamable HTTP）：向单个端点 POST JSON-RPC，响应可以是 application/json 或 text/event-stream。
// 与 stdio 客户端保持同一套语义：只实现 initialize / tools/list / tools/call，服务器主动发来的请求一律拒绝。
// 安全边界：只允许 https、必须过公网地址守卫（拒绝 localhost、私网、链路本地、凭据 URL），
// 每一跳重定向都重新过守卫且不允许降级到 http；取消会传播到 fetch 与 SSE 流，结果如实标记。
// 只发送用户为该连接器配置的 token，Pharness 自己的密钥不会发出去。
import {defaultOauthGuard as defaultGuard,transportFor,cancelBody} from './oauth-pkce.mjs'
import {MCP_PROTOCOL,contentText} from './mcp.mjs'

export const MCP_HTTP_MAX_REDIRECTS=3
const MAX_BODY_BYTES=1048576
const NAME=/^[a-z0-9][a-z0-9_-]{0,31}$/i
const REDIRECT_KEEP=new Set([307,308])
// SSE 的事件分隔符可能是 \n\n 或 \r\n\r\n，两种都要认。
const SSE_SEP=/\r?\n\r?\n/
const fail=(code,extra)=>{throw Object.assign(Error(code),{code,...extra})}

export {defaultGuard}

// 只取消当前等待者，不中止其他调用方仍在使用的握手。
async function waitFor(promise,signal){
 if(!signal)return promise
 let onAbort
 const aborted=new Promise((_,reject)=>{
  onAbort=()=>reject(Object.assign(Error('aborted'),{code:'aborted'}))
  if(signal.aborted)onAbort()
  else signal.addEventListener('abort',onAbort,{once:true})
 })
 try{return await Promise.race([aborted,promise])}
 finally{signal.removeEventListener('abort',onAbort)}
}

const HEADER=/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/
const HEADER_OFF=/^(?:host|content-length|content-type|accept|transfer-encoding|connection|upgrade|te|trailer|cookie|expect|mcp-.*|proxy-.*|sec-.*)$/i

/** 校验远程服务器配置；只接受 https、拒绝带凭据的 URL；自定义请求头只用于厂商要求的密钥头。 */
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
 const headers={}
 for(const [k,v] of Object.entries(config.headers??{})){
  if(!HEADER.test(k)||HEADER_OFF.test(k)||typeof v!=='string'||v.length>4100||/[^\x20-\x7e]/.test(v)||Object.keys(headers).length>=16)fail('bad_args')
  headers[k]=v
 }
 return {name,url:url.toString(),token,headers}
}

/**
 * 连接一个远程 MCP 服务器。
 * start() 幂等，返回 {tools:[{name,description,inputSchema}]}；close() 中止进行中的请求并尽力结束会话。
 * allowLoopbackForTests 只给测试用：它同时放开协议与地址检查，生产路径永远不要传。
 */
export function createHttpMcpClient(config,{fetchImpl=fetch,guard=defaultGuard,timeoutMs=15000,callTimeoutMs=60000,textMax,allowLoopbackForTests=false}={}){
 const server=validateHttpServer(config,{allowLoopbackForTests})
 let closed=false,seq=0,starting=null,sessionId=''
 let tools=[],rejected=0,lastError=''
 const inflight=new Set()

 async function checkedTransport(raw){
  let u
  try{u=new URL(raw)}catch{fail('bad_args')}
  if(u.username||u.password)fail('mcp_blocked')
  if(!allowLoopbackForTests&&u.protocol!=='https:')fail('mcp_blocked')
  return transportFor(raw,{fetchImpl,guard,allowLoopbackForTests},'mcp_blocked')
 }

 const baseOrigin=new URL(server.url).origin
 const sameOrigin=raw=>{try{return new URL(raw).origin===baseOrigin}catch{return false}}
 /** 请求头：令牌、密钥头与会话号只发给配置的那个来源；重定向换了来源就一律不带。 */
 function headersFor(url){
  const h={'Content-Type':'application/json','Accept':'application/json, text/event-stream'}
  if(sameOrigin(url)){
   Object.assign(h,server.headers)
   if(server.token)h.Authorization='Bearer '+server.token
   if(sessionId)h['Mcp-Session-Id']=sessionId
  }
  return h
 }
 /** 从地址检查到读完正文，都按实际的中止原因报错。 */
 function checkActive(ctl){
  if(ctl.timedOut())fail('mcp_timeout')
  if(ctl.caller?.aborted)fail('aborted')
  if(closed)fail('mcp_unavailable')
 }

 /** 发一个请求；手动跟随重定向，每一跳重新过守卫，且只跟随保持方法与请求体的 307/308。 */
 async function send(body,{method='POST',timeout=timeoutMs,signal}={}){
  if(closed)fail('mcp_unavailable')
  if(signal?.aborted)fail('aborted')
  // 所有跳转、守卫检查和最终正文共用一个截止时间。
  const deadline=Date.now()+timeout
  const controller=new AbortController()
  let timedOut=false
  const timer=setTimeout(()=>{timedOut=true;controller.abort()},timeout)
  timer.unref?.()
  const onAbort=()=>controller.abort()
  signal?.addEventListener('abort',onAbort,{once:true})
  inflight.add(controller)
  const release=()=>{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);inflight.delete(controller)}
  const ctl={signal:controller.signal,timedOut:()=>timedOut||Date.now()>=deadline,caller:signal}
  try{
   let url=server.url
   for(let hop=0;hop<=MCP_HTTP_MAX_REDIRECTS;hop++){
    const fetchUrl=await waitFor(checkedTransport(url),controller.signal)
    checkActive(ctl)
    let res
    try{
     res=await fetchUrl({method,headers:headersFor(url),body:body===undefined?undefined:JSON.stringify(body),redirect:'manual',signal:controller.signal})
    }catch(e){
     fail('mcp_unavailable',{message:String(e?.message??'')})
    }
    if(controller.signal.aborted||ctl.timedOut()){
     void cancelBody(res)
     checkActive(ctl)
    }
    if(!(res.status>=300&&res.status<400))return {res,release,ctl:{...ctl,same:sameOrigin(url)}}
    void cancelBody(res)
    if(!REDIRECT_KEEP.has(res.status))fail('mcp_redirect_unsupported')
    const location=res.headers?.get?.('location')
    if(!location)fail('mcp_bad_response')
    url=new URL(location,url).toString()
   }
   fail('mcp_too_many_redirects')
  }catch(e){
   release()
   checkActive(ctl)
   throw e
  }
 }

 /** 拒绝服务器主动发来的请求：回一个 method not found，失败也不影响当前调用。 */
 function refuseServerRequest(msg){
  rejected++
  send({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'method not found'}},{timeout:5000})
   .then(({res,release})=>{release();void cancelBody(res)})
   .catch(()=>{})
 }

 function pick(msg,id){
  if(!msg||typeof msg!=='object')return null
  if(msg.id!==undefined&&typeof msg.method==='string'){refuseServerRequest(msg);return null}
  if(msg.id!==undefined&&msg.id!==null&&String(msg.id)===String(id))return msg
  return null
 }

 async function* readChunks(res,ctl){
  const reader=res.body?.getReader?.()
  if(!reader)fail('mcp_bad_response')
  const stop=async()=>{try{await reader.cancel()}catch{}}
  if(ctl.signal.aborted)void stop()
  else ctl.signal.addEventListener('abort',stop,{once:true})
  try{
   checkActive(ctl)
   for(;;){
    const {value,done}=await reader.read()
    checkActive(ctl)
    if(done)return
    yield value
   }
  }catch(e){
   checkActive(ctl)
   throw e
  }finally{
   ctl.signal.removeEventListener('abort',stop)
   if(!ctl.signal.aborted)void stop()
  }
 }

 async function readJson(res,id,ctl){
  const decoder=new TextDecoder()
  let msg,text='',size=0
  try{
   for await(const value of readChunks(res,ctl)){
    size+=value.byteLength
    if(size>MAX_BODY_BYTES)fail('mcp_bad_response')
    text+=decoder.decode(value,{stream:true})
   }
   msg=JSON.parse(text+decoder.decode())
  }catch{
   checkActive(ctl)
   fail('mcp_bad_response')
  }
  const picked=pick(msg,id)
  if(!picked)fail('mcp_bad_response')
  return picked
 }

 async function readSse(res,id,ctl){
  const decoder=new TextDecoder()
  let buffer=''
  for await(const value of readChunks(res,ctl)){
   buffer+=decoder.decode(value,{stream:true})
   for(let m=SSE_SEP.exec(buffer);m;m=SSE_SEP.exec(buffer)){
    const raw=buffer.slice(0,m.index)
    buffer=buffer.slice(m.index+m[0].length)
    const data=raw.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).replace(/^ /,'')).join('\n')
    if(!data)continue
    let msg
    try{msg=JSON.parse(data)}catch{continue}
    const picked=pick(msg,id)
    if(picked)return picked
   }
   if(buffer.length>MAX_BODY_BYTES)fail('mcp_bad_response')
  }
  // 流结束还没有等到这条请求的答复：如实算失败，不假装成功。
  fail('mcp_unavailable')
 }

 async function readResponse(res,id,ctl){
  const sid=res.headers?.get?.('mcp-session-id')
  // 会话号只认同源响应：跨源重定向回来的头不该换掉我们自己的会话。
  if(sid&&ctl?.same)sessionId=String(sid).slice(0,200)
  if(res.status===202){void cancelBody(res);return null}
  if(!res.ok){void cancelBody(res);fail('mcp_failed',{status:res.status})}
  const type=String(res.headers?.get?.('content-type')??'').toLowerCase()
  if(type.includes('application/json'))return await readJson(res,id,ctl)
  if(type.includes('text/event-stream'))return await readSse(res,id,ctl)
  void cancelBody(res)
  fail('mcp_bad_response')
 }

 async function request(method,params,{timeout=timeoutMs,signal}={}){
  const id=++seq
  const {res,release,ctl}=await send({jsonrpc:'2.0',id,method,params},{timeout,signal})
  try{
   const msg=await readResponse(res,id,ctl)
   if(!msg)fail('mcp_bad_response')
   if(msg.error)fail('mcp_failed',{message:String(msg.error?.message??'')})
   return msg.result
  }finally{release()}
 }

 async function start({signal}={}){
  if(signal?.aborted)fail('aborted')
  starting??=(async()=>{
   await request('initialize',{protocolVersion:MCP_PROTOCOL,capabilities:{},clientInfo:{name:'pharness',version:'1'}})
   try{
    const {res,release}=await send({jsonrpc:'2.0',method:'notifications/initialized',params:{}},{timeout:5000})
    release()
    void cancelBody(res)
   }catch{}
   const list=await request('tools/list',{})
   tools=(Array.isArray(list?.tools)?list.tools:[]).filter(t=>t&&typeof t.name==='string').slice(0,128).map(t=>({
    name:t.name,
    description:String(t.description??'').slice(0,1000),
    inputSchema:t.inputSchema&&typeof t.inputSchema==='object'?t.inputSchema:undefined,
    // 只认只读与破坏性两个标注，用来决定要不要先问用户。
    ...(t.annotations&&typeof t.annotations==='object'?{annotations:{...(typeof t.annotations.readOnlyHint==='boolean'?{readOnlyHint:t.annotations.readOnlyHint}:{}),destructiveHint:t.annotations.destructiveHint===true}}:{})
   }))
   return {tools}
  })().catch(e=>{lastError=String(e?.code??e?.message??e);starting=null;throw e})
  return waitFor(starting,signal)
 }

 async function call(tool,args,{signal,timeoutMs:limit=callTimeoutMs}={}){
  await start({signal})
  const result=await request('tools/call',{name:tool,arguments:args&&typeof args==='object'&&!Array.isArray(args)?args:{}},{timeout:limit,signal})
  return {ok:!result?.isError,text:contentText(result,textMax)}
 }

 async function close(){
  if(closed)return
  closed=true
  for(const controller of inflight){try{controller.abort()}catch{}}
  inflight.clear()
  if(!sessionId)return
  // 尽力结束会话；服务器不支持或已断开都不算错误。
  try{
   const fetchUrl=await checkedTransport(server.url)
   const res=await fetchUrl({method:'DELETE',headers:headersFor(server.url),redirect:'manual',signal:AbortSignal.timeout(3000)})
   void cancelBody(res)
  }catch{}
 }

 return {name:server.name,start,call,close,get tools(){return tools},get sessionId(){return sessionId},get running(){return !closed},get rejected(){return rejected},get lastError(){return lastError}}
}
