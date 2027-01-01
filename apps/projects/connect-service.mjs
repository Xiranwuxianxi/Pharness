// 一句话接入的宿主部分：记下请求、收表单、真的连一次、成功才保存。
// 真实值只在 submit 与发起连接时短暂出现在内存里；交给模型、界面和记录的都是 ${变量}。
import {fileURLToPath} from 'node:url'
import {createMcpClient} from './mcp.mjs'
import {createHttpMcpClient} from './mcp-http.mjs'
import {checkValues,connectView,createRedactor,normalizeProposal,parsePastedConfig,resolveSpec} from './connect-request.mjs'
import {createGithubLogin} from './github-login.mjs'
import {launch} from './steward.mjs'
import {findServices,serviceBySlug,serviceSpec} from './connector-catalog.mjs'

// 随包自带的 MCP 服务：用自带的 Node 启动，配置里只写名字，换版本换位置都不受影响。
const BUILTIN={'pharness:mail':'./mail-mcp.mjs','pharness:service':'./service-mcp.mjs'}
export const CONNECT_START_MS=120000
const fault=(code,extra={})=>Object.assign(Error(code),{code,...extra})
const refused=e=>['bad_args'].includes(e?.code)&&e.why

export function createConnectService({store,secrets,oauth,readSecret,clients,httpOptions={},stdioOptions={},timeoutMs=CONNECT_START_MS,github=createGithubLogin(),openUrl=launch}){
 const busy=new Map()
 // 从文档粘贴进来的真实值只留在内存里给表单预填，半小时后丢掉，从不写盘。
 const prefill=new Map()
 // 正在进行的 GitHub 登录：令牌到手就交给提交那一步，不经过界面。
 const signins=new Map()
 const rows=()=>store.call({op:'mcpServers'})
 const rowOf=name=>rows().find(r=>r.name===name)??null

 async function values(name){
  const ref=await readSecret(name)
  if(!ref)return {}
  try{const v=JSON.parse(await secrets.open(ref));return v&&typeof v==='object'&&!Array.isArray(v)?v:{}}catch{return {}}
 }
 /** 按模板与真实值造一个客户端；token 是浏览器登录得来的令牌。 */
 function makeClient(name,spec,vars,{token='',startMs}={}){
  const real=resolveSpec(spec,vars)
  if(real.transport==='http')return createHttpMcpClient({name,url:real.url,token,headers:real.headers},httpOptions)
  const builtin=BUILTIN[real.command]
  return createMcpClient(builtin?{name,command:process.execPath,args:[fileURLToPath(new URL(builtin,import.meta.url)),...real.args],env:real.env}:{name,command:real.command,args:real.args,env:real.env},{...stdioOptions,...(startMs?{timeoutMs:startMs}:{})})
 }
 // 填过一次就不再问：同一项服务重新连接，或几项 Google 服务共用一个客户端。只认目录里的服务，且去处必须相同。
 const GOOGLE=/^https:\/\/[a-z]+\.googleapis\.com\//,place=s=>JSON.stringify([s.url,s.command,s.args,s.headers,s.env])
 const kept=spec=>!spec.known?null:rows().find(r=>r.name===spec.name&&r.spec?.known&&place(r.spec)===place(spec))
   ??(spec.auth==='client'&&GOOGLE.test(spec.url)?rows().find(r=>r.spec?.known&&r.spec.auth==='client'&&GOOGLE.test(r.spec.url)):null)
 const card=id=>{
  const r=store.call({op:'connectGet',id})
  if(!r?.spec)return {gone:true}
  const row=rowOf(r.spec.name),live=busy.get(id)
  return {...connectView(r.spec),...(quick(r.spec.quick)?{quick:r.spec.quick}:{}),id:r.id,...(signins.get(id)?.code?{code:signins.get(id).code}:{}),status:live?'busy':r.status,tools:r.tools,replaces:r.status==='open'&&!!row,connected:!!row?.enabled,filled:[...new Set([...Object.keys(prefill.get(id)??{}),...(kept(r.spec)?.spec.fields??[]).map(f=>f.key)])].filter(k=>r.spec.fields.some(f=>f.key===k))}
 }
 function create(spec,chat=null,filled=null){
  store.call({op:'connectTidy'})
  const {id}=store.call({op:'connectAdd',chat,spec})
  if(filled&&Object.keys(filled).length){prefill.set(id,filled);setTimeout(()=>prefill.delete(id),1800000).unref?.()}
  return id
 }
 /** 目录里有的用现成方案；没有的按描述整理。模型不能借用目录里的名字去连别的地址。 */
 function specFrom(input,local=''){
  const known=serviceBySlug(input?.service)
  if(known)return serviceSpec(known)
  return ownName(normalizeProposal(input,{local}))
 }
 const ownName=spec=>serviceBySlug(spec.name)||spec.name.startsWith('cx-')?{...spec,name:('my-'+spec.name.replace(/^cx-/,'')).slice(0,28)}:spec
 function propose(input,{chat=null,local=''}={}){
  const spec=specFrom(input,local)
  return {id:create(spec,chat),spec,view:connectView(spec)}
 }
 function paste(text){const {spec,values:filled}=parsePastedConfig(text);return card(create(ownName(spec),null,filled))}

 /** 这台电脑上现在能不能免密钥登录。 */
 const quick=kind=>kind==='github'&&github.available()
 /** 不填密钥，直接登录：已经登录过就没有验证码，否则返回要在浏览器里输入的那一串。 */
 async function signin(id){
  const r=store.call({op:'connectGet',id})
  if(!quick(r?.spec?.quick)||!['open','failed'].includes(r.status)||busy.has(id))throw Error('这张表单已经处理过了')
  signins.get(id)?.stop.abort()
  const stop=new AbortController(),mine={stop};signins.set(id,mine)
  try{Object.assign(mine,await github.start({signal:stop.signal}))}catch(e){if(signins.get(id)===mine)signins.delete(id);return {ok:false,code:e?.code??'oauth_failed'}}
  if(mine.code)await openUrl(mine.url).catch(()=>{})
  return {ok:true,code:mine.code,url:mine.url??''}
 }

 async function submit(id,input,{signin:signed=false}={}){
  const r=store.call({op:'connectGet',id})
  if(!r?.spec||!['open','failed'].includes(r.status))throw Error('这张表单已经处理过了')
  if(busy.has(id))throw Error('正在连接，请稍候')
  // 先占住这张表单再等任何东西，连点两次也只会连一次。
  const mark={canceled:false,client:null}
  busy.set(id,mark)
  const spec=r.spec,saved=kept(spec)
  let vars
  try{
   const filled={...(saved?await values(saved.name):{}),...prefill.get(id)}
   if(signed){
    const at=signins.get(id);if(!at?.wait)throw fault('oauth_failed')
    filled[spec.fields[0].key]=await at.wait
    if(mark.canceled)throw fault('aborted')
   }
   vars=checkValues(spec,{...filled,...Object.fromEntries(Object.entries(input??{}).filter(([,v])=>v!==''))})}
  catch(e){busy.delete(id);return signed&&!e.why?{ok:false,code:e?.code??'oauth_failed'}:{ok:false,code:e.why||'connect_value',field:e.field??''}}
  finally{signins.delete(id)}
  let redact=createRedactor(spec,vars)
  const signedIn=spec.auth==='login'||spec.auth==='client'
  try{
   let token=''
   if(signedIn){
    await oauth.loginRemote({slug:spec.name,resource:resolveSpec(spec,vars).url,...(spec.scopes?{scopes:spec.scopes}:{}),...(spec.extra?{extra:spec.extra}:{}),
     ...(spec.auth==='client'?{client:{id:vars.CLIENT_ID,secret:vars.CLIENT_SECRET||''}}:{})})
    token=await oauth.resolveAccessToken(spec.name)||''
    redact=createRedactor(spec,vars,[token])
   }
   if(mark.canceled)throw fault('aborted')
   mark.client=makeClient(spec.name,spec,vars,{token,startMs:timeoutMs})
   const {tools}=await mark.client.start()
   const env=spec.fields.length?await secrets.seal(JSON.stringify(vars)):''
   // 真的连上了才保存；从这里往后不再等待，取消不会落在保存到一半的时候。
   if(mark.canceled)throw fault('aborted')
   store.call({op:'mcpSave',name:spec.name,transport:spec.transport,url:spec.url,command:spec.command,args:spec.args,spec,env,enabled:true})
   store.call({op:'mcpToggle',name:spec.name,enabled:true})
   store.call({op:'connectSet',id,status:'done',tools:tools.length})
   prefill.delete(id)
   clients.adopt(rowOf(spec.name),{client:mark.client,token,tools,spec,vars,redact})
   return {ok:true,name:spec.name,title:spec.title,tools:tools.length}
  }catch(e){
   const stderr=String(mark.client?.stderr??'').trim()
   mark.client?.close?.()
   if(signedIn&&!rowOf(spec.name))await oauth.disconnect(spec.name).catch(()=>{})
   if(mark.canceled||e?.code==='aborted')return {ok:false,code:'aborted'}
   const code=String(refused(e)?e.why:e?.code??'mcp_failed'),said=e?.message&&e.message!==code?e.message:''
   return {ok:false,code,detail:redact(said||stderr.slice(-400)).slice(0,400)}
  }finally{busy.delete(id)}
 }
 /** 连接中点取消是停下这一次，表单还在；没在连接时是不接了。 */
 function cancel(id){
  signins.get(id)?.stop.abort()
  const mark=busy.get(id)
  if(mark){mark.canceled=true;const r=store.call({op:'connectGet',id});oauth.cancelLogin(r.spec.name);mark.client?.close?.();return {canceled:true}}
  const r=store.call({op:'connectGet',id})
  if(r&&r.status!=='done')store.call({op:'connectSet',id,status:'canceled'})
  prefill.delete(id)
  return {canceled:false}
 }
 const reopen=id=>{const r=store.call({op:'connectGet',id});if(r?.status==='canceled')store.call({op:'connectSet',id,status:'open'});return card(id)}
 const describe=row=>{
  const live=clients.peek(row.name),open=(row.spec?.fields??[]).filter(f=>!f.secret).map(f=>'${'+f.key+'}')
  return '- '+row.name+(row.spec?.title?' ('+row.spec.title+')':'')+': '+(!row.enabled?'turned off by the user':live?.status==='connected'?'connected, '+live.toolCount+' tools':live?.status==='error'?'last attempt failed ('+live.lastError+')':'saved, not used yet')+
   (open.length?'. In its tool arguments you may write '+open.join(', ')+'; the host fills in the real value':'')
 }
 /** 模型的 connect_service 工具；返回的文字里没有任何真实值。 */
 async function tool(input,{chat,attach,test,local=''}){
  const action=String(input?.action??'')
  if(action==='find'){
   const hits=findServices(input.service??'',12),saved=new Set(rows().map(r=>r.name))
   return {ok:true,text:hits.length?hits.map(s=>'- '+s.slug+': '+s.name+' ('+s.category+'), '+({login:'browser sign-in, nothing to type',client:'browser sign-in with the user\'s own OAuth client',none:'no account needed'}[s.auth]??'needs '+(s.fields??[]).map(f=>f.label).join(', '))+(saved.has('cx-'+s.slug)?' [already connected]':'')).join('\n')
    :'Not in the catalog. Look up the vendor\'s official MCP documentation, then use action "propose" with the details.'}
  }
  if(action==='list'){const all=rows();return {ok:true,text:all.length?all.map(describe).join('\n'):'Nothing is connected yet.'}}
  if(action==='test'){
   const want=String(input.service??''),row=rowOf(want)??rowOf('cx-'+want)
   if(!row)return {ok:false,code:'not_found',text:'No connected service has that name.'}
   const r=await test(row.name)
   return {ok:!!r.ok,code:r.ok?'':'mcp_failed',text:r.ok?'Works: '+r.count+' tools.':'Failed: '+r.code+(r.message?' — '+r.message:'')}
  }
  if(action!=='propose')throw fault('bad_args')
  let made
  try{made=propose(input,{chat,local})}
  catch(e){return {ok:false,code:'bad_args',text:'That setup cannot be used ('+(e.why||'invalid')+'). '+(HINTS[e.why]??'Check the vendor documentation and try once more.')}}
  attach(made.id,made.spec.title)
  const need=made.spec.fields.map(f=>f.label+(f.help?' ('+f.help+')':''))
  return {ok:true,text:(made.spec.auth==='login'?'A "Sign in" button':need.length?'A private form':'A card with one "Connect" button')+' for "'+made.spec.title+'" is shown under your reply.'+
   (need.length?' It asks for: '+need.join('; ')+'.':'')+''+(need.length?' You will not see what the user enters. In one or two sentences say where to find these values, then stop.':' Nothing has to be filled in: say so in one sentence, then stop.')+' Do not say it is connected yet; its tools appear after the user finishes.'}
 }
 return {propose,paste,quick,signin,submit,cancel,reopen,card,tool,values,makeClient,rowOf}
}
const HINTS={
 connect_command:'command must be one of npx, uvx, bunx, uv, node, python, python3, deno or docker with a published package or an existing script in args; inline code is refused.',
 connect_url:'url must start with https:// and contain no user name, password or #fragment. Private values in it must be written as ${NAME}.',
 connect_header:'That request header cannot be set. Use Authorization or the vendor\'s own API key header.',
 connect_env:'That environment variable cannot be set for a connected service.',
 connect_name:'Give service as a short name in Latin letters.',
 connect_field:'Each field needs key in UPPER_SNAKE_CASE and a short label.',
 connect_fields:'Too many fields: at most 8.'
}
