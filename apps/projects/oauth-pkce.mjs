// OAuth 2.1 Authorization Code + PKCE (S256) with ephemeral loopback callback.
// Pure Node.js, zero external dependencies. Not wired into connector storage yet.
// Security boundaries:
//   - Remote authorize/token/revoke endpoints must be https and pass publicTarget guard (no credentials in URL).
//   - Token exchange/refresh/revoke use redirect:'manual' so client secrets, codes, or tokens never follow redirects.
//   - Loopback callback listens strictly on 127.0.0.1 port 0, validates state with timingSafeEqual, and closes promptly.
//   - Error messages carry only safe error codes, never tokens, authorization codes, verifiers, or raw server bodies.
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto'
import {createServer} from 'node:http'
import https from 'node:https'
import {Readable} from 'node:stream'
import {publicTarget} from './guardproxy.mjs'

const fail=(code,extra)=>{throw Object.assign(Error(code),{code,...extra})}
const CALLBACK_PATH='/callback'
const MAX_URL_LEN=2000
const MAX_SCOPES=32
const MAX_BODY_BYTES=1024*1024

export async function defaultOauthGuard(host){
 return !!(await publicTarget(host))
}

async function requireGuard(host,guard,blocked){
 let ok=false
 try{ok=await guard(host)}catch{}
 if(!ok)fail(blocked)
}

// Shared by OAuth and MCP. Resolve once per request and keep the URL hostname for Host and TLS.
export async function transportFor(url,{fetchImpl=fetch,guard=defaultOauthGuard,allowLoopbackForTests=false},blocked){
 if(allowLoopbackForTests)return init=>fetchImpl(url,init)
 const host=new URL(url).hostname
 if(fetchImpl!==fetch){
  await requireGuard(host,guard,blocked)
  return init=>fetchImpl(url,init)
 }
 if(guard!==defaultOauthGuard)await requireGuard(host,guard,blocked)
 const target=await publicTarget(host)
 if(!target)fail(blocked)
 return ({method,headers,body,signal})=>new Promise((resolve,reject)=>{
  // A pooled socket could have been opened for a different DNS answer.
  const req=https.request(url,{
   method,headers,signal,agent:false,family:target.family,
   lookup(_host,options,done){
    if(options.all)done(null,[target])
    else done(null,target.address,target.family)
   }
  },res=>{
   const status=res.statusCode
   const body=Readable.toWeb(res,{strategy:{highWaterMark:65536,size:chunk=>chunk.byteLength}})
   resolve({status,ok:status>=200&&status<300,headers:new Headers(res.headers),body})
  })
  req.on('error',reject)
  req.end(body)
 })
}

export async function cancelBody(res){
 try{await res.body?.cancel?.()}catch{}
}

function base64Url(buf){
 return buf.toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
}

function safeEqual(a,b){
 const ab=Buffer.from(String(a??''),'utf8')
 const bb=Buffer.from(String(b??''),'utf8')
 if(ab.length!==bb.length||!ab.length)return false
 return timingSafeEqual(ab,bb)
}

function cleanText(value,max=500){
 const s=String(value??'').trim()
 if(!s||s.length>max||/[\u0000-\u001f\u007f]/.test(s))fail('bad_args')
 return s
}

/** Generate a PKCE S256 pair and random CSRF state. */
export function createPkcePair(){
 const verifier=base64Url(randomBytes(32))
 const challenge=base64Url(createHash('sha256').update(verifier,'ascii').digest())
 const state=base64Url(randomBytes(24))
 return {verifier,challenge,method:'S256',state}
}

function endpointUrl(raw,allowLoopbackForTests){
 const text=cleanText(raw,MAX_URL_LEN)
 let u
 try{u=new URL(text)}catch{fail('bad_args')}
 if(u.username||u.password||u.hash)fail('oauth_blocked')
 if(!allowLoopbackForTests&&u.protocol!=='https:')fail('oauth_blocked')
 return u
}

/** Validate an OAuth endpoint URL (https only, no embedded credentials, optional public-host guard). */
export async function validateOauthEndpoint(raw,{guard=defaultOauthGuard,allowLoopbackForTests=false}={}){
 const u=endpointUrl(raw,allowLoopbackForTests)
 if(!allowLoopbackForTests)await requireGuard(u.hostname,guard,'oauth_blocked')
 return u.toString()
}

/** Normalize requested scopes to a deduplicated minimal list. */
export function normalizeScopes(scopes){
 if(scopes==null)return []
 const list=Array.isArray(scopes)?scopes:String(scopes).split(/\s+/)
 const out=[]
 const seen=new Set()
 for(const item of list){
  const s=String(item??'').trim()
  if(!s)continue
  if(s.length>128||/[\u0000-\u0020\u007f"\\]/.test(s))fail('bad_args')
  if(!seen.has(s)){seen.add(s);out.push(s)}
 }
 if(out.length>MAX_SCOPES)fail('bad_args')
 return out
}

/** Build an authorization URL with PKCE S256, state, redirect_uri, and optional resource/scope. */
export async function buildAuthorizeUrl({authorizationEndpoint,clientId,redirectUri,state,challenge,scopes=[],resource='',extra={}},{guard=defaultOauthGuard,allowLoopbackForTests=false}={}){
 const endpoint=await validateOauthEndpoint(authorizationEndpoint,{guard,allowLoopbackForTests})
 const u=new URL(endpoint)
 u.searchParams.set('response_type','code')
 u.searchParams.set('client_id',cleanText(clientId,256))
 u.searchParams.set('redirect_uri',cleanText(redirectUri,500))
 u.searchParams.set('state',cleanText(state,256))
 u.searchParams.set('code_challenge',cleanText(challenge,256))
 u.searchParams.set('code_challenge_method','S256')
 const normalized=normalizeScopes(scopes)
 if(normalized.length)u.searchParams.set('scope',normalized.join(' '))
 if(resource){
  const resUrl=await validateOauthEndpoint(resource,{guard,allowLoopbackForTests})
  u.searchParams.set('resource',resUrl)
 }
 if(extra&&typeof extra==='object'&&!Array.isArray(extra)){
  const reserved=new Set(['response_type','client_id','redirect_uri','state','code_challenge','code_challenge_method','scope','resource'])
  for(const [k,v] of Object.entries(extra)){
   if(reserved.has(k)||!/^[a-zA-Z0-9_]{1,40}$/.test(k))continue
   u.searchParams.set(k,cleanText(v,256))
  }
 }
 return u.toString()
}

function escapeHtml(text){
 return String(text??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
}

function callbackPage(ok,message){
 const title=ok?'Authorization received':'Authorization failed'
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>'+title+'</title></head><body><h1>'+title+'</h1><p>'+escapeHtml(message)+'</p><p>You may close this tab and return to Pharness.</p></body></html>'
}

/**
 * Start a single-use loopback HTTP callback server on 127.0.0.1:0.
 * Returns {redirectUri, waitForCode(), close()}.
 * Ignores wrong paths and mismatched state requests without resolving, so a stray tab or CSRF attempt cannot hijack the flow.
 */
// 浏览器和 fetch 都拒绝访问的端口（1024 以上的部分）。
export const BLOCKED_PORTS=new Set([1719,1720,1723,2049,3659,4045,4190,5060,5061,6000,6566,6665,6666,6667,6668,6669,6679,6697,10080])

export async function startLoopbackCallback({expectedState,timeoutMs=180000,signal,path=CALLBACK_PATH}={}){
 const state=cleanText(expectedState,256)
 if(!path.startsWith('/')||path.includes('..')||path.includes('?'))fail('bad_args')
 if(!Number.isFinite(timeoutMs)||timeoutMs<50||timeoutMs>600000)fail('bad_args')
 let closed=false
 let settled=false
 let resolveCode,rejectCode
 const codePromise=new Promise((resolve,reject)=>{resolveCode=resolve;rejectCode=reject})
 // Attach a no-op handler so close()/timeout before waitForCode() does not cause an unhandled rejection.
 codePromise.catch(()=>{})
 let timer=null

 const server=createServer((req,res)=>{
  const send=(status,ok,msg)=>{
   res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'})
   res.end(callbackPage(ok,msg))
  }
  if(req.method!=='GET'){send(405,false,'Method not allowed.');return}
  let u
  try{u=new URL(req.url??'/','http://127.0.0.1')}catch{send(400,false,'Invalid callback URL.');return}
  if(u.pathname!==path){send(404,false,'Not found.');return}
  if(settled){send(409,false,'This callback has already been handled.');return}
  const gotState=u.searchParams.get('state')??''
  if(!safeEqual(gotState,state)){
   send(400,false,'State mismatch. Please restart sign-in from Pharness.')
   return
  }
  const error=u.searchParams.get('error')
  if(error){
   settled=true
   const code=error==='access_denied'?'oauth_denied':'oauth_failed'
   send(400,false,'Authorization was not completed.')
   cleanup()
   rejectCode(Object.assign(Error(code),{code,oauthError:String(error).slice(0,64)}))
   return
  }
  const authCode=u.searchParams.get('code')??''
  if(!authCode||authCode.length>2048){
   send(400,false,'Missing authorization code.')
   return
  }
  settled=true
  send(200,true,'Sign-in response received.')
  cleanup()
  resolveCode({code:authCode,state:gotState})
 })

 function onAbort(){
  if(settled)return
  settled=true
  cleanup()
  rejectCode(Object.assign(Error('aborted'),{code:'aborted'}))
 }

 function cleanup(){
  if(timer){clearTimeout(timer);timer=null}
  signal?.removeEventListener('abort',onAbort)
  if(!closed){
   closed=true
   try{server.close()}catch{}
   try{server.closeAllConnections?.()}catch{}
  }
 }

 if(signal?.aborted)fail('aborted')
 await new Promise((resolve,reject)=>{
  server.once('error',reject)
  // 系统随机给的端口偶尔落在浏览器禁止访问的名单里（如 6000、10080），那样登录完会打不开回调页：换一个。
  const open=()=>server.listen(0,'127.0.0.1',()=>{
   if(BLOCKED_PORTS.has(server.address().port))return server.close(open)
   server.removeListener('error',reject);resolve()
  })
  open()
 })
 const addr=server.address()
 const redirectUri='http://127.0.0.1:'+addr.port+path

 timer=setTimeout(()=>{
  if(settled)return
  settled=true
  cleanup()
  rejectCode(Object.assign(Error('oauth_timeout'),{code:'oauth_timeout'}))
 },timeoutMs)
 timer.unref?.()
 signal?.addEventListener('abort',onAbort,{once:true})

 return {
  redirectUri,
  port:addr.port,
  waitForCode:()=>codePromise,
  close(){
   if(!settled){
    settled=true
    rejectCode(Object.assign(Error('aborted'),{code:'aborted'}))
   }
   cleanup()
  }
 }
}

async function readBoundedJson(res){
 const reader=res.body?.getReader?.()
 if(!reader){
  const text=await res.text()
  if(text.length>MAX_BODY_BYTES)fail('oauth_bad_response')
  try{return JSON.parse(text)}catch{fail('oauth_bad_response')}
 }
 const chunks=[]
 let size=0
 try{
  for(;;){
   const {value,done}=await reader.read()
   if(done)break
   size+=value.byteLength
   if(size>MAX_BODY_BYTES)fail('oauth_bad_response')
   chunks.push(value)
  }
 }finally{
  try{await reader.cancel()}catch{}
 }
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{fail('oauth_bad_response')}
}

function normalizeTokenResponse(data,nowMs=Date.now()){
 if(!data||typeof data!=='object'||typeof data.access_token!=='string'||!data.access_token)fail('oauth_bad_response')
 const tokenType=typeof data.token_type==='string'?data.token_type:'Bearer'
 if(tokenType.toLowerCase()!=='bearer')fail('oauth_bad_response')
 const expiresIn=Number(data.expires_in)
 const expiresAt=Number.isFinite(expiresIn)&&expiresIn>0?nowMs+Math.round(expiresIn*1000):null
 const out={
  accessToken:data.access_token,
  tokenType:'Bearer',
  refreshToken:typeof data.refresh_token==='string'&&data.refresh_token?data.refresh_token:null,
  scope:typeof data.scope==='string'?data.scope.trim():'',
  expiresAt
 }
 return out
}

async function runTokenPost(endpoint,params,opts={}){
 const url=endpointUrl(endpoint,opts.allowLoopbackForTests).toString()
 const post=await transportFor(url,opts,'oauth_blocked')
 const signal=opts.signal
 if(signal?.aborted)fail('aborted')
 const timeoutMs=opts.timeoutMs??15000
 const controller=new AbortController()
 let timedOut=false
 const timer=setTimeout(()=>{timedOut=true;controller.abort()},timeoutMs)
 timer.unref?.()
 const onAbort=()=>controller.abort()
 signal?.addEventListener('abort',onAbort,{once:true})
 try{
  let res
  try{
   res=await post({
    method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},
    body:new URLSearchParams(params).toString(),
    redirect:'manual',
    signal:controller.signal
   })
  }catch{
   if(signal?.aborted)fail('aborted')
   if(timedOut)fail('oauth_timeout')
   fail('oauth_unavailable')
  }
  if(res.status>=300&&res.status<400){void cancelBody(res);fail('oauth_redirect_refused')}
  let data=null
  try{
   data=await readBoundedJson(res)
  }catch(e){
   if(signal?.aborted)fail('aborted')
   if(timedOut)fail('oauth_timeout')
   if(!res.ok&&e?.code==='oauth_bad_response')fail('oauth_failed',{status:res.status})
   throw e
  }
  if(!res.ok){
   const err=typeof data?.error==='string'?data.error.slice(0,64):''
   if(err==='invalid_grant')fail('oauth_expired',{status:res.status})
   fail('oauth_failed',{status:res.status,oauthError:err})
  }
  return normalizeTokenResponse(data,opts.nowMs??Date.now())
 }finally{
  clearTimeout(timer)
  signal?.removeEventListener('abort',onAbort)
 }
}

/** Exchange an authorization code for tokens using PKCE verifier. */
export async function exchangeCode({tokenEndpoint,clientId,clientSecret='',code,redirectUri,verifier,resource=''},opts={}){
 const params={
  grant_type:'authorization_code',
  client_id:cleanText(clientId,256),
  code:cleanText(code,2048),
  redirect_uri:cleanText(redirectUri,500),
  code_verifier:cleanText(verifier,256)
 }
 // 用户自己登记的客户端可能带密钥（如 Google 桌面应用）；自动登记的没有。
 if(clientSecret)params.client_secret=cleanText(clientSecret,500)
 if(resource)params.resource=await validateOauthEndpoint(resource,{guard:opts.guard,allowLoopbackForTests:opts.allowLoopbackForTests})
 return runTokenPost(tokenEndpoint,params,opts)
}

/** Refresh an access token using a stored refresh token. */
export async function refreshAccessToken({tokenEndpoint,clientId,clientSecret='',refreshToken,scopes=[],resource=''},opts={}){
 const params={
  grant_type:'refresh_token',
  client_id:cleanText(clientId,256),
  refresh_token:cleanText(refreshToken,4000)
 }
 if(clientSecret)params.client_secret=cleanText(clientSecret,500)
 const normalized=normalizeScopes(scopes)
 if(normalized.length)params.scope=normalized.join(' ')
 if(resource)params.resource=await validateOauthEndpoint(resource,{guard:opts.guard,allowLoopbackForTests:opts.allowLoopbackForTests})
 return runTokenPost(tokenEndpoint,params,opts)
}

/** Best-effort RFC 7009 token revocation. Never follows redirects and never leaks tokens in errors. */
export async function revokeToken({revocationEndpoint,clientId,token,tokenTypeHint='refresh_token'},opts={}){
 const url=endpointUrl(revocationEndpoint,opts.allowLoopbackForTests).toString()
 const post=await transportFor(url,opts,'oauth_blocked')
 const signal=opts.signal
 if(signal?.aborted)fail('aborted')
 const timeoutMs=opts.timeoutMs??10000
 const controller=new AbortController()
 let timedOut=false
 const timer=setTimeout(()=>{timedOut=true;controller.abort()},timeoutMs)
 timer.unref?.()
 const onAbort=()=>controller.abort()
 signal?.addEventListener('abort',onAbort,{once:true})
 try{
  const params={token:cleanText(token,4000),client_id:cleanText(clientId,256)}
  if(tokenTypeHint==='access_token'||tokenTypeHint==='refresh_token')params.token_type_hint=tokenTypeHint
  let res
  try{
   res=await post({
    method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams(params).toString(),
    redirect:'manual',
    signal:controller.signal
   })
  }catch{
   if(signal?.aborted)fail('aborted')
   if(timedOut)fail('oauth_timeout')
   fail('oauth_unavailable')
  }
  void cancelBody(res)
  if(res.status>=300&&res.status<400)fail('oauth_redirect_refused')
  // RFC 7009 §2.2: 200 OK indicates revocation succeeded or token was already invalid.
  return {ok:res.ok,status:res.status}
 }finally{
  clearTimeout(timer)
  signal?.removeEventListener('abort',onAbort)
 }
}
