// 可选：改用 agent-browser（https://github.com/vercel-labs/agent-browser）驱动本机 Chrome 读网页。
// 只用它的导航和读取命令（open、eval、read、close），不点击、不填表、不下载。
// 浏览器必须经由 guardproxy 出门：每个请求的目标地址都先核对，公开才放行。
// 启动时先自检：公开页面读得到、内网地址确实被拦住；任何一项不成立就整个不用，交给内置浏览器。
// 需要登录的网站仍由内置浏览器的可见窗口处理，agent-browser 读不到就退回内置浏览器。
import {spawn} from 'node:child_process'
import {lookup} from 'node:dns/promises'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {CHECK,ENGINES,filterHits,findBrowser,looseHits,pageUrl,publicHost,READ} from './browser.mjs'
import {createGuard,upstreamFrom,MARKER} from './guardproxy.mjs'

const SESSION='pharness',PROBE='https://www.bing.com/'
const fail=(code,message=code)=>{throw Object.assign(Error(message),{code})}

/**
 * 找到 agent-browser 的启动方式。
 * Windows 的 .cmd 不能直接带地址参数启动（要过 cmd.exe，地址里的 & 会被当成命令），所以找到它指向的 Node 入口，用 node 启动。
 */
export function findAgentBrowser(env=process.env,platform=process.platform,has=existsSync,read=readFileSync){
 const launch=p=>{
  if(!has(p))return null
  if(/\.(mjs|cjs|js)$/i.test(p))return {cmd:process.execPath,prefix:[p]}
  if(/\.(cmd|bat)$/i.test(p)){
   let text='';try{text=read(p,'utf8')}catch{return null}
   const m=/["']?([^"'\s]*node_modules[\\/]agent-browser[\\/]bin[\\/]agent-browser\.js)/i.exec(text)
   if(!m)return null
   const rel=m[1].replace(/^%~?dp0%[\\/]?/i,'').replace(/\\/g,'/')
   const full=join(p,'..',rel)
   return has(full)?{cmd:process.execPath,prefix:[full]}:null
  }
  return has(p)?{cmd:p,prefix:[]}:null
 }
 const direct=String(env.PHARNESS_AGENT_BROWSER??'').trim()
 if(direct)return launch(direct)
 const names=platform==='win32'?['agent-browser.cmd','agent-browser.exe']:['agent-browser']
 for(const dir of String(env.PATH??'').split(platform==='win32'?';':':')){
  if(!dir)continue
  for(const n of names){const p=join(dir,n);if(has(p)){const r=launch(p);if(r)return r}}
 }
 return null
}

export function createAgentBrowser({dir,env=process.env,spawn:spawnFn=spawn,resolve=lookup,idleMs=180000,has=existsSync}={}){
 const spec=findAgentBrowser(env),chrome=findBrowser(env,process.platform,has)
 const file=()=>join(dir,'signed-hosts.json'),visited=new Set()
 try{for(const h of JSON.parse(readFileSync(file(),'utf8')))if(typeof h==='string')visited.add(h)}catch{}
 const remember=h=>{if(visited.has(h))return;visited.add(h);try{writeFileSync(file(),JSON.stringify([...visited].slice(-300)))}catch{}}
 let guard=null,flags=null,state='new',idle=null,queue=Promise.resolve(),lastSearch=0
 const lock=fn=>{const run=queue.then(fn,fn);queue=run.then(()=>{},()=>{});return run}
 const rest=()=>{clearTimeout(idle);idle=setTimeout(()=>{lock(stop).catch(()=>{})},idleMs);idle.unref()}
 const exec=(args,{timeoutMs=30000,signal}={},use=flags)=>new Promise((yes,no)=>{
  if(signal?.aborted)return no(signal.reason)
  if(!spec||!use)return no(Object.assign(Error('unavailable'),{code:'unavailable'}))
  let child
  // agent-browser 没有单条命令的超时参数，只有这个环境变量；超时后由这里杀掉客户端并重置会话。
  try{child=spawnFn(spec.cmd,[...spec.prefix,'--session',SESSION,'--profile',join(dir,'agent-profile'),'--json',...use,...args],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AGENT_BROWSER_DEFAULT_TIMEOUT:String(timeoutMs)}})}
  catch(e){return no(Object.assign(Error(e.message),{code:'unavailable'}))}
  let out='',err=''
  child.stdout.on('data',d=>{out+=d});child.stderr.on('data',d=>{err+=d})
  const timer=setTimeout(()=>{child.kill();no(Object.assign(Error('timeout'),{code:'timeout'}))},timeoutMs+5000)
  const onAbort=()=>{child.kill();no(signal.reason)}
  signal?.addEventListener('abort',onAbort,{once:true})
  const over=()=>{clearTimeout(timer);signal?.removeEventListener('abort',onAbort)}
  child.on('error',e=>{over();no(Object.assign(Error(e.message),{code:'unavailable'}))})
  child.on('close',code=>{
   over()
   let j=null;try{j=JSON.parse(out)}catch{}
   if(!j||j.success===false||code!==0)return no(Object.assign(Error(String(j?.error??err.trim().split('\n').pop()??'agent-browser failed').slice(0,200)),{code:'failed'}))
   yes(j.data??{})
  })
 })
 async function stop(){
  const use=flags
  flags=null;clearTimeout(idle)
  if(use){try{await exec(['close'],{timeoutMs:8000},use)}catch{}}
  try{await guard?.close()}catch{}
  guard=null
 }
 /** 自检通过才启用：公开页面读得到，并且内网地址确实被守卫拦住。 */
 async function start(){
  if(state==='bad')return false
  if(guard)return true
  if(!spec||!chrome)return false
  try{
   mkdirSync(dir,{recursive:true})
   guard=createGuard({resolve,upstream:upstreamFrom(env)})
   const port=await guard.listen()
   flags=['--proxy',guard.url(),'--args','--proxy-bypass-list=<-loopback>','--executable-path',chrome]
   const first=await exec(['open',PROBE],{timeoutMs:20000})
   let host='';try{host=new URL(String(first?.url??'')).hostname}catch{}
   if(!/(^|\.)bing\.com$/.test(host))throw Error('guard_unreachable')
   // 内网地址必须读不到：读到了说明浏览器绕过了代理，守卫形同虚设。
   const second=await exec(['open','http://127.0.0.1:'+port+'/__pharness/probe'],{timeoutMs:12000}).catch(()=>null)
   let text=''
   if(second){const r=await exec(['eval','String(document.body?document.body.innerText:"")'],{timeoutMs:8000}).catch(()=>null);text=String(r?.result??'')}
   if(text.includes(MARKER))throw Error('guard_bypass')
   state='ok';return true
  }catch{state='bad';await stop();return false}
 }
 async function read(raw,{signal,timeoutMs=35000}={}){
  const url=pageUrl(raw);if(!url)fail('bad_url')
  if(!await publicHost(url.hostname,resolve))fail('bad_url')
  if(signal?.aborted)throw signal.reason
  return lock(async()=>{
   if(!await start())fail('unavailable')
   let opened
   try{opened=await exec(['open',url.href],{timeoutMs,signal})}catch(e){if(e?.code==='timeout')await stop();throw e}
   const final=pageUrl(opened?.url);if(!final||!await publicHost(final.hostname,resolve))fail('bad_url')
   const r=await exec(['eval','JSON.stringify('+READ+')'],{timeoutMs,signal})
   let v;try{v=JSON.parse(String(r?.result??''))}catch{fail('unreadable')}
   if(!v||!pageUrl(v.url))fail('bad_url')
   v.text=String(v.text??'')
   // 正文太薄时再要一次 agent-browser 自己的正文（它会读无障碍树，脚本画出来的页面也有字）。
   if(v.text.length<400){
    try{const t=await exec(['read'],{timeoutMs,signal});const text=String(t?.content??'').trim();if(text.length>v.text.length)v.text=text}catch{}
   }
   if(v.text.length<1500&&CHECK.test(String(v.title)+'\n'+v.text))throw Object.assign(Error('needs_person'),{code:'needs_person',url:v.url})
   rest()
   return {title:String(v.title??''),url:v.url,text:v.text,links:Array.isArray(v.links)?v.links:[],status:0}
  })
 }
async function search(query,{signal,limit=8,deadline,timeoutMs}={}){
  const q=String(query).trim().slice(0,200);if(!q)fail('bad_args')
  // 整条链共用一个时限：启动自检、引擎节流等待、打开、提取都从剩余时间里取。
  const leftOf=()=>deadline?deadline-Date.now():(timeoutMs??60000)
  return lock(async()=>{
   if(signal?.aborted)throw signal.reason??Object.assign(Error('canceled'),{code:'canceled'})
   if(leftOf()<=1500)fail('timeout')
   let timer,onAbort
   try{
    const started=await Promise.race([start(),new Promise((_,no)=>{
     timer=setTimeout(()=>no(Object.assign(Error('timeout'),{code:'timeout'})),Math.max(1000,leftOf()))
     onAbort=()=>no(signal?.reason??Object.assign(Error('canceled'),{code:'canceled'}))
     signal?.addEventListener('abort',onAbort,{once:true})
    })])
    if(!started)fail('unavailable')
    const seen=new Set(),looseSeen=new Set(),results=[],loose=[],attempts=[]
    const order=/[\u4e00-\u9fff]/.test(q)?ENGINES:ENGINES.slice(1)
    let last,used=''
    for(const [i,engine] of order.entries()){
     const wait=lastSearch+1500-Date.now()
     // 节流等待也算时间：等不起就不等。
     if(wait>0){if(leftOf()<=wait+1500){attempts.push({engine:engine.name,why:'out_of_time'});break}await new Promise(r=>setTimeout(r,wait))}
     lastSearch=Date.now()
     const left=leftOf()
     if(left<=1500){attempts.push({engine:engine.name,why:'out_of_time'});break}
     try{
      const opened=await exec(['open',engine.url(q)],{timeoutMs:Math.min(left,20000),signal})
      // open 结束之后重新算剩余：提取不能用打开之前的预算。
      const afterOpen=leftOf()
      if(afterOpen<=1000){attempts.push({engine:engine.name,why:'out_of_time'});break}
      const r=await exec(['eval','JSON.stringify('+engine.rows+')'],{timeoutMs:Math.min(afterOpen,15000),signal})
      let page=null;try{page=JSON.parse(String(r?.result??''))}catch{}
      // 被跳转到首页或别的页面，说明这个入口在这里用不了。
      const rows=page&&/^https:\/\/[^/]+\/search\?/.test(String(page.url??opened?.url??''))?page.rows:[]
      const found=filterHits(q,rows,seen,limit-results.length)
      if(found.length){used=used||engine.name;results.push(...found);attempts.push({engine:engine.name,rows:rows.length,kept:found.length})}
      else{
       loose.push(...looseHits(rows,looseSeen,limit))
       attempts.push({engine:engine.name,rows:rows.length,kept:0,why:rows.length?'no_keyword_match':'no_rows'})
      }
     }catch(e){if(signal?.aborted)throw e;last=e;attempts.push({engine:engine.name,why:String(e?.code??'failed')})}
     if(results.length>=3||i===order.length-1)break
    }
    // 关键词一个都没命中时不谎报「没有结果」：候选标 weak 交出去，由模型打开核实。
    if(!results.length&&loose.length){results.push(...loose.slice(0,limit));used=used||'weak'}
    if(!results.length&&last)throw Object.assign(last,{attempts})
    return {query:q,results,engine:results.length?used:'',weak:results.some(r=>r.weak),attempts}
   }finally{clearTimeout(timer);if(onAbort)signal?.removeEventListener('abort',onAbort);rest()}
  })
 }
 return {
  available:()=>!!spec&&!!chrome,
  start,
  read,
  search,
  close:()=>lock(stop),
 }
}

/**
 * 选浏览器：agent-browser 可用且自检通过就用它，否则用内置浏览器。
 * 读网页失败时退回内置浏览器；连续失败两次后不再尝试。需要登录的网站始终由内置浏览器处理。
 */
export function pickBrowser({dir,builtin,env=process.env,create=createAgentBrowser}={}){
 if(!builtin||String(env.PHARNESS_BROWSER??'').toLowerCase()==='cdp')return builtin
 let ab=null,ready=null,fails=0
 const ensure=()=>{if(!ab)ab=create({dir,env});if(!ready)ready=ab.start();return ready}
 return {
  available:()=>builtin.available(),
  async read(url,o={}){
   if(fails<2&&await ensure()){
    try{const r=await ab.read(url,o);fails=0;return r}catch(e){if(e?.code==='bad_url'||o?.signal?.aborted)throw e;fails++}
   }
   return builtin.read(url,o)
  },
  async search(query,o={}){
   if(fails<2&&await ensure()){
    // 第一次失败就立刻用内置浏览器接着搜，不把失败抛给上层；连续失败才停用 agent-browser。
    try{const r=await ab.search(query,o);fails=0;return r}catch(e){if(o?.signal?.aborted)throw e;fails++}
   }
   return builtin.search(query,o)
  },
  signIn:url=>builtin.signIn(url),
  signedIn:url=>builtin.signedIn(url),
  async close(){await ab?.close().catch(()=>{});await builtin.close()},
 }
}
