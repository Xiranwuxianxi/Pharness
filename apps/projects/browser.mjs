// 用本机已安装的 Chrome 或 Edge 查资料：后台无界面运行，独立的用户目录，与用户日常浏览器互不影响。
// 只导航和读取，不点按钮、不填表、不下载。需要登录时由用户在可见窗口里自己登录，登录状态留在这个独立目录里。
// 通过进程管道控制，不开本机端口，其他程序连不上。
import {spawn} from 'node:child_process'
import {lookup} from 'node:dns/promises'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {BlockList,isIP} from 'node:net'
import {homedir} from 'node:os'
import {join} from 'node:path'

const fail=(code,message=code)=>{throw Object.assign(Error(message),{code})}
const inner=new BlockList()
for(const [a,b] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.168.0.0',16],['224.0.0.0',4],['240.0.0.0',4]])inner.addSubnet(a,b,'ipv4')
for(const [a,b] of [['::',128],['::1',128],['fc00::',7],['fe80::',10],['ff00::',8]])inner.addSubnet(a,b,'ipv6')
export function innerAddress(ip){
 const mapped=/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1],v=mapped??ip,kind=isIP(v)
 return !kind||inner.check(v,kind===6?'ipv6':'ipv4')
}
/** 只接受公开网页地址；本机、局域网和带账号密码的地址一律拒绝。 */
export function pageUrl(raw){
 let u
 try{u=new URL(String(raw??'').trim())}catch{return null}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.href.length>2000)return null
 const host=u.hostname.replace(/^\[|\]$/g,'').toLowerCase()
 if(isIP(host)?innerAddress(host):!host.includes('.')||/(^|\.)(localhost|local|internal|lan|home|test|invalid|onion)$/.test(host))return null
 u.hash='';return u
}
export async function publicHost(host,resolve=lookup){
 host=host.replace(/^\[|\]$/g,'')
 if(isIP(host))return !innerAddress(host)
 // 解析不了时交给浏览器：用户可能走代理，由代理解析域名。
 let list;try{list=await resolve(host,{all:true})}catch{return true}
 return list.every(x=>!innerAddress(x.address))
}
export function findBrowser(env=process.env,platform=process.platform,has=existsSync){
 const list=platform==='win32'?[env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA].filter(Boolean).flatMap(d=>[join(d,'Google/Chrome/Application/chrome.exe'),join(d,'Microsoft/Edge/Application/msedge.exe')]).sort((a,b)=>/msedge/.test(a)-/msedge/.test(b)):
  platform==='darwin'?['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',join(homedir(),'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]:
  ['/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/microsoft-edge']
 return list.find(p=>has(p))??null
}
// 在隔离环境里执行，页面脚本改不了它用到的函数。只取正文、标题和正文里的链接。
export const READ=`(()=>{
 const clean=s=>String(s||'').replace(/[\\t\\u00a0 ]+/g,' ').replace(/ *\\n */g,'\\n').replace(/\\n{3,}/g,'\\n\\n').trim(),body=document.body;if(!body)return {title:document.title,text:'',links:[]}
 const picks=[...document.querySelectorAll('article,main,[role=main],#content,.article,.post,.content')].filter(e=>e.innerText&&e.innerText.length>400).sort((a,b)=>b.innerText.length-a.innerText.length),all=clean(body.innerText),root=picks[0]&&clean(picks[0].innerText).length>all.length*0.35?picks[0]:body
 const seen=new Set(),links=[];for(const a of root.querySelectorAll('a[href]')){const t=clean(a.innerText||a.title||a.getAttribute('aria-label')).replace(/\\n/g,' ').slice(0,120);let h='';try{h=new URL(a.href);if(!/^https?:$/.test(h.protocol))continue;h.hash='';h=h.href}catch{continue}if(!t||seen.has(h)||h===location.href.split('#')[0]||h.length>2000)continue;seen.add(h);links.push([t,h]);if(links.length>=120)break}
 const pass=[...document.querySelectorAll('input[type=password]')].some(e=>e.offsetParent)
 return {title:clean(document.title).slice(0,200),url:location.href,text:clean(root.innerText).slice(0,400000),links,login:pass&&all.length<2500}
})()`
export const CHECK=/captcha|人机验证|安全验证|请解决以下难题|验证码|verify (?:you are|that you are) (?:a )?human|unusual traffic|are you a robot|Just a moment\.\.\.|made by a human/i
export const HITS=`(()=>({text:String(document.body?.innerText||'').slice(0,3000),title:document.title,url:location.href,rows:[...document.querySelectorAll('li.b_algo')].map(li=>{const a=li.querySelector('h2 a');if(!a)return null;let u=a.href;try{const x=new URL(u);if(/(^|\\.)bing\\.com$/.test(x.hostname)&&x.pathname==='/ck/a'){const v=x.searchParams.get('u')||'';u=new TextDecoder().decode(Uint8Array.from(atob(v.slice(2).replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)))}}catch{}return {title:(a.textContent||'').trim(),url:u,snippet:(li.querySelector('.b_caption p,p,.b_lineclamp2,.b_lineclamp3')?.textContent||'').trim()}}).filter(x=>x&&/^https?:/.test(x.url))}))()`
export const HITS_GOOGLE=`(()=>({text:String(document.body?.innerText||'').slice(0,3000),title:document.title,url:location.href,rows:[...document.querySelectorAll('h3')].map(h=>{const a=h.closest('a');if(!a)return null;const box=h.closest('div.g,div[data-hveid],div.MjjYud')||a.parentElement;return {title:(h.textContent||'').trim(),url:a.href,snippet:(box?.textContent||'').replace(/\\s+/g,' ').slice(0,400)}}).filter(x=>x&&/^https?:/.test(x.url)&&!/^https?:\\/\\/(www\\.)?google\\./.test(x.url))}))()`

// 搜索结果里至少要出现查询中的一个词，否则多半是搜索引擎答非所问（例如只匹配到年份）。
export function queryWords(q){
 const set=new Set()
 for(const m of String(q).toLowerCase().matchAll(/[\u4e00-\u9fff]{2,}/g))for(let i=0;i<m[0].length-1;i++)set.add(m[0].slice(i,i+2))
 for(const m of String(q).toLowerCase().matchAll(/[a-z0-9]{3,}/g))set.add(m[0])
 return [...set]
}
// 搜索引擎自己的“图片/文库/资讯”入口不是结果，只是换一种搜法。
export const SEARCH_HOST=/(^|\.)(bing\.com|google\.[a-z.]+)$/i
// 只用 Bing 与 Google。Bing 先试国内版（cn.bing.com）；被跳回首页时改用带国内版参数的地址；都不行再试 Google。
export const ENGINES=[
 {name:'bing-cn',url:q=>'https://cn.bing.com/search?q='+encodeURIComponent(q),rows:HITS},
 {name:'bing',url:q=>'https://www.bing.com/search?q='+encodeURIComponent(q)+'&ensearch=0',rows:HITS},
 {name:'google',url:q=>'https://www.google.com/search?q='+encodeURIComponent(q)+'&hl='+(/[\u4e00-\u9fff]/.test(q)?'zh-CN':'en'),rows:HITS_GOOGLE},
]

/** 从结果页取出的条目里挑出真正相关的：公开地址、去重、不是搜索引擎自己的入口、至少命中四分之一的查询词。 */
export function filterHits(query,rows,seen=new Set(),limit=8){
 const words=queryWords(query),need=Math.max(1,Math.ceil(words.length/4)),out=[]
 for(const x of rows??[]){
  const u=pageUrl(x.url),text=(String(x.title??'')+' '+String(x.snippet??'')+' '+String(x.url??'')).toLowerCase()
  // 至少命中四分之一的查询词：只蹭到一个年份或地名的结果不算。
  if(!u||seen.has(u.href)||SEARCH_HOST.test(u.hostname)||(words.length&&words.filter(w=>text.includes(w)).length<need))continue
  seen.add(u.href);out.push({title:String(x.title??'').slice(0,200)||u.href,url:u.href,snippet:String(x.snippet??'').slice(0,400)})
  if(out.length>=limit)break
 }
 return out
}

/**
 * 关键词一个都没命中时的兜底：只做去重和排除搜索引擎自己的入口，把候选原样交出去并标成 weak，
 * 由模型打开页面核实。宁可给候选，也不把「没匹配上关键词」谎报成「没有结果」。
 */
export function looseHits(rows,seen=new Set(),limit=8){
 const out=[]
 for(const x of rows??[]){
  const u=pageUrl(x.url)
  if(!u||seen.has(u.href)||SEARCH_HOST.test(u.hostname))continue
  seen.add(u.href)
  out.push({title:String(x.title??'').slice(0,200)||u.href,url:u.href,snippet:String(x.snippet??'').slice(0,400),weak:true})
  if(out.length>=limit)break
 }
 return out
}


export function createBrowser({dir,path=findBrowser(),idleMs=180000,start=spawn,resolve=lookup}={}){
 let session=null,starting=null,idle=null,ending=false,lastSearch=0
 // 用户在可见窗口里去过的网站：可能已登录，读到的内容按私有材料对待。
 const visited=new Set(),file=()=>join(dir,'signed-hosts.json')
 try{for(const h of JSON.parse(readFileSync(file(),'utf8')))if(typeof h==='string')visited.add(h)}catch{}
 const remember=h=>{if(visited.has(h))return;visited.add(h);try{writeFileSync(file(),JSON.stringify([...visited].slice(-300)))}catch{}}
 // 自己为读取开的标签页不算用户去过。
 const own=new Set()
 const site=h=>h.split('.').slice(-2).join('.')
 function connect(visible){
  mkdirSync(dir,{recursive:true})
  const child=start(path,['--user-data-dir='+dir,'--remote-debugging-pipe','--no-first-run','--no-default-browser-check','--disable-extensions','--disable-sync','--disable-background-networking','--disable-component-update','--disable-features=Translate,MediaRouter,OptimizationHints','--mute-audio','--lang=zh-CN',
   ...(visible?['--window-size=1100,800']:['--headless=new','--window-size=1280,1600','--blink-settings=imagesEnabled=false']),'about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:!visible})
  const out=child.stdio[3],input=child.stdio[4],waiting=new Map(),listeners=new Set();let id=0,buffer='',alive=true
  const s={child,visible,get alive(){return alive},
   send(method,params={},sessionId){
    if(!alive)return Promise.reject(Object.assign(Error('browser_closed'),{code:'browser_closed'}))
    return new Promise((yes,no)=>{waiting.set(++id,{yes,no});out.write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0')})
   },
   on(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
   end(){if(alive)s.send('Browser.close').catch(()=>{});setTimeout(()=>{if(alive)child.kill()},2000).unref()}}
  const gone=()=>{if(!alive)return;alive=false;for(const w of waiting.values())w.no(Object.assign(Error('browser_closed'),{code:'browser_closed'}));waiting.clear();if(session===s)session=null;s.gone?.()}
  child.on('error',gone);child.on('exit',gone);for(const x of [out,input])x.on('error',gone)
  input.setEncoding('utf8')
  input.on('data',d=>{
   buffer+=d;let i
   while((i=buffer.indexOf('\0'))>=0){
    const raw=buffer.slice(0,i);buffer=buffer.slice(i+1);let m;try{m=JSON.parse(raw)}catch{continue}
    if(m.id){const w=waiting.get(m.id);waiting.delete(m.id);m.error?w?.no(Object.assign(Error(m.error.message),{code:'browser_error'})):w?.yes(m.result)}
    else for(const fn of listeners)fn(m)
   }
  })
  return s
 }
 async function ready(visible=false){
  if(!path)fail('no_browser')
  if(ending)fail('browser_closed')
  if(session?.alive&&(!visible||session.visible))return session
  if(starting){await starting.catch(()=>{});return ready(visible)}
  starting=(async()=>{
   if(session?.alive){const old=session,closed=new Promise(r=>{old.gone=r});old.end();await Promise.race([closed,new Promise(r=>setTimeout(r,4000))])}
   const s=connect(visible)
   await Promise.race([s.send('Browser.getVersion'),new Promise((_,no)=>setTimeout(()=>no(Object.assign(Error('browser_start'),{code:'browser_start'})),15000).unref())]).catch(e=>{s.child.kill();throw e})
   await s.send('Browser.setDownloadBehavior',{behavior:'deny'}).catch(()=>{})
   if(visible){await s.send('Target.setDiscoverTargets',{discover:true});s.on(m=>{if(m.method==='Target.targetInfoChanged'&&m.params.targetInfo.type==='page'&&!own.has(m.params.targetInfo.targetId)){const u=pageUrl(m.params.targetInfo.url);if(u)remember(u.hostname)}})}
   session=s;return s
  })()
  try{return await starting}finally{starting=null}
 }
 const rest=()=>{clearTimeout(idle);idle=setTimeout(()=>{if(session&&!session.visible)session.end()},idleMs);idle.unref()}
 /** 打开一个网页并读取；每次用新标签页，读完即关。所有页面跳转都重新核对地址。 */
 async function visit(raw,script,{signal,timeoutMs=25000}={}){
  const url=pageUrl(raw)
  if(!url)fail('bad_url')
  if(!await publicHost(url.hostname,resolve))fail('bad_url')
  if(signal?.aborted)throw signal.reason
  clearTimeout(idle)
  const s=await ready(),{targetId}=await s.send('Target.createTarget',{url:'about:blank',...(s.visible?{background:true}:{})});own.add(targetId);if(own.size>500)own.delete(own.values().next().value)
  let off=()=>{},timer,onAbort
  const work=(async()=>{
   const {sessionId}=await s.send('Target.attachToTarget',{targetId,flatten:true}),cmd=(m,p)=>s.send(m,p,sessionId)
   let blocked='',status=0,type='',loaded;const done=new Promise(r=>{loaded=r})
   // 页面发出的每个请求都先核对地址：公开才放行，内网地址一律不发出。同一页里每个主机只核对一次。
   const hosts=new Map(),hostOk=h=>{if(!hosts.has(h))hosts.set(h,publicHost(h,resolve));return hosts.get(h)}
   const allowed=async raw=>{
    if(/^(?:about|data|blob):/.test(raw))return true
    let u;try{u=new URL(raw)}catch{return false}
    const host=u.hostname.replace(/^\[|\]$/g,'')
    if(!['http:','https:','ws:','wss:'].includes(u.protocol)||u.username||u.password||!host)return false
    return hostOk(host)
   }
   off=s.on(m=>{
    if(m.sessionId!==sessionId)return
    if(m.method==='Fetch.requestPaused'){
     const {requestId,request,resourceType}=m.params
     ;(async()=>{
      if(await allowed(request.url))return cmd('Fetch.continueRequest',{requestId})
      await cmd('Fetch.failRequest',{requestId,errorReason:'AccessDenied'})
      // 网页本身（导航和跳转）被拦就整体失败；页面里的图片、脚本被拦只丢那个请求。
      if(resourceType==='Document'){blocked='bad_url';loaded()}
     })().catch(()=>{})
    }
    if(m.method==='Page.javascriptDialogOpening')cmd('Page.handleJavaScriptDialog',{accept:false}).catch(()=>{})
    if(m.method==='Network.responseReceived'&&m.params.type==='Document'&&!status){status=m.params.response.status;type=m.params.response.mimeType}
    if(m.method==='Page.loadEventFired')loaded()
   })
   await Promise.all([cmd('Page.enable'),cmd('Network.enable'),cmd('Fetch.enable',{patterns:[{urlPattern:'*'}]})])
   const nav=await cmd('Page.navigate',{url:url.href})
   if(blocked)fail(blocked)
   if(nav.errorText&&!/ERR_ABORTED/.test(nav.errorText))fail('unreachable')
   await Promise.race([done,new Promise(r=>setTimeout(r,12000))])
   if(blocked)fail(blocked)
   if(type&&!/html|xml|text|json/.test(type))fail('not_page')
   const read=async()=>{
    for(let k=0;;k++){
     try{
      // 每次都重新取主框架：页面可能刚跳转过，旧的上下文已经失效。
      const {frameTree}=await cmd('Page.getFrameTree'),{executionContextId}=await cmd('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:'pharness'})
      const r=await cmd('Runtime.evaluate',{expression:script,contextId:executionContextId,returnByValue:true})
      if(r.exceptionDetails)fail('unreadable')
      return r.result.value
     }catch(e){
      if(k>=3||e?.code==='unreadable'||!/context|frame|target|session/i.test(String(e?.message)))throw e
      await new Promise(r=>setTimeout(r,500))
     }
    }
   }
   // 很多网页加载完还要再画一会儿：内容不再变长才算好。
   let value,size=-1
   for(let i=0;i<8;i++){value=await read();const n=value?.rows?value.rows.length*50:value?.text?.length??0;if(n>200&&n===size)break;size=n;await new Promise(r=>setTimeout(r,n?350:600))}
   if(!value||!pageUrl(value.url))fail('bad_url')
   value.status=status
   if((value.text.length<1500||status===403||status===429||status===503)&&CHECK.test(value.title+'\n'+value.text)&&!value.rows?.length)throw Object.assign(Error('needs_person'),{code:'needs_person',url:value.url})
  // 页面画完了却几乎没有内容：这是「渲染未就绪」，不是「这页没有答案」，上层应换一条路径。
  if(!value.rows?.length&&String(value.text??'').trim().length<40)throw Object.assign(Error('render_not_ready'),{code:'render_not_ready',url:value.url})
   return value
  })()
  work.catch(()=>{})
  try{
   return await Promise.race([work,new Promise((_,no)=>{timer=setTimeout(()=>no(Object.assign(Error('timeout'),{code:'timeout'})),timeoutMs);onAbort=()=>no(signal.reason);signal?.addEventListener('abort',onAbort,{once:true})})])
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);off();s.send('Target.closeTarget',{targetId}).catch(()=>{});rest()}
 }
 return {
  available:()=>!!path,
  read:(url,o)=>visit(url,READ,o),
  async search(query,{signal,limit=8,deadline,timeoutMs}={}){
   const q=String(query).trim().slice(0,200);if(!q)fail('bad_args')
   const seen=new Set(),looseSeen=new Set(),results=[],loose=[],attempts=[]
   const order=/[\u4e00-\u9fff]/.test(q)?ENGINES:ENGINES.slice(1)
   let last,used=''
   for(const [i,engine] of order.entries()){
    // 不连珠炮似地搜索，给搜索站点留间隔。
    const wait=lastSearch+1500-Date.now();if(wait>0)await new Promise(r=>setTimeout(r,wait))
    lastSearch=Date.now()
    // 每个引擎只用剩余时间的一部分：三个引擎全跑完也不能超过整次搜索的时限。
    const left=deadline?deadline-Date.now():(timeoutMs??60000)
    if(left<=1500){attempts.push({engine:engine.name,why:'out_of_time'});break}
    try{
     const page=await visit(engine.url(q),engine.rows,{signal,timeoutMs:Math.min(left,20000)})
     // 被跳转到首页或别的页面，说明这个入口在这里用不了。
     const rows=/^https:\/\/[^/]+\/search\?/.test(page.url)?page.rows:[]
     const found=filterHits(q,rows,seen,limit-results.length)
     if(found.length){used=used||engine.name;results.push(...found);attempts.push({engine:engine.name,rows:rows.length,kept:found.length})}
     else{
      loose.push(...looseHits(rows,looseSeen,limit))
      attempts.push({engine:engine.name,rows:rows.length,kept:0,why:rows.length?'no_keyword_match':'no_rows'})
     }
    }catch(e){if(signal?.aborted)throw e;last=e;attempts.push({engine:engine.name,why:String(e?.code??'failed')})}
    if(results.length>=3||i===order.length-1)break
   }
   // 关键词一个都没命中时不谎报「没有结果」：把候选交出去并标 weak，由模型打开核实。
   if(!results.length&&loose.length){results.push(...loose.slice(0,limit));used=used||'weak'}
   if(!results.length&&last)throw Object.assign(last,{attempts})
   return {query:q,results,engine:results.length?used:'',weak:results.some(r=>r.weak),attempts}
  },
  /** 打开可见窗口让用户自己登录；窗口关掉后，后台仍能用这次的登录状态。 */
  async signIn(raw){
   const url=pageUrl(raw)??pageUrl('https://'+raw);if(!url||!await publicHost(url.hostname,resolve))fail('bad_url')
   const s=await ready(true);await s.send('Target.createTarget',{url:url.href});remember(url.hostname);return url.hostname
  },
  signedIn:raw=>{const u=pageUrl(raw);return !!u&&[...visited].some(h=>site(h)===site(u.hostname))},
  close(){ending=true;clearTimeout(idle);const s=session;if(!s?.alive)return Promise.resolve();return new Promise(r=>{s.gone=r;s.end();setTimeout(r,3000).unref()})}
 }
}
