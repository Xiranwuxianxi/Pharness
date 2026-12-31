// 内置浏览器：一个后台 Chrome/Edge，多个标签页。AI 的网页工具和右侧“网页”面板用的是同一批标签页，
// 所以 AI 打开的页面用户当场看得见、点得动，用户打开的页面 AI 也能接着读。
// 画面用浏览器自带的截屏流传给界面，点击和键入原样送回；没人看时不取画面。
import {randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {mkdirSync,mkdtempDisposableSync} from 'node:fs'
import {createServer,request} from 'node:http'
import {connect} from 'node:net'
import {tmpdir} from 'node:os'
import {join,resolve as absolute} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {upstreamFrom} from './guardproxy.mjs'

const error=code=>Object.assign(Error(code),{code})
const fail=code=>{throw error(code)}
export const MAX_TABS=12
const FRAME_MS=66,WATCH_MS=4000
const LOCAL=/^(?:localhost|127\.0\.0\.1|\[::1\])$/
/** 用户在地址栏里输入的内容：网址直接用，本机开发地址放行，其余当搜索词。 */
export function addressOf(raw){
 const v=String(raw??'').trim()
 if(!v||v.length>2000)return ''
 const local=/^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?#]|$)/i.test(v)
 let u=null
 try{u=new URL(/^https?:\/\//i.test(v)?v:(local?'http://':'https://')+v)}catch{}
 const looksUrl=/^https?:\/\//i.test(v)||local||(!/\s/.test(v)&&/^[^/?#]+\.[a-z\u00a1-\uffff]{2,}(?::\d+)?(?:[/?#]|$)/i.test(v))
 if(u&&looksUrl&&!u.username&&!u.password)return u.href
 return /^[a-z][a-z0-9+.-]*:/i.test(v)&&!/\s/.test(v)?'':'https://www.bing.com/search?q='+encodeURIComponent(v)
}
export const isLocal=raw=>{try{return LOCAL.test(new URL(raw).hostname)}catch{return false}}

/** 用户电脑上设置的系统代理：浏览器固定走守卫代理，守卫再按它出门，否则只有直连能打开的网站才打得开。 */
export async function systemProxy({env=process.env,platform=process.platform,run=(cmd,args)=>new Promise(yes=>execFile(cmd,args,{windowsHide:true,timeout:3000},(e,out)=>yes(e?'':String(out))))}={}){
 const set=upstreamFrom(env)
 if(set)return set
 let host=''
 if(platform==='win32'){
  const out=await run('reg.exe',['query','HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'])
  if(/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out)){
   const v=/ProxyServer\s+REG_SZ\s+(\S+)/i.exec(out)?.[1]??''
   host=/(?:^|;)https?=([^;]+)/i.exec(v)?.[1]??(v.includes('=')?'':v)
  }
 }else if(platform==='darwin'){
  const out=await run('/usr/sbin/scutil',['--proxy']),of=k=>new RegExp('\\b'+k+'\\s*:\\s*(\\S+)').exec(out)?.[1]
  if(of('HTTPSEnable')==='1'&&of('HTTPSProxy'))host=of('HTTPSProxy')+':'+(of('HTTPSPort')??443)
 }
 return upstreamFrom({PHARNESS_GUARD_UPSTREAM:host||env.HTTPS_PROXY||env.https_proxy||env.HTTP_PROXY||env.http_proxy||''})
}

// 守卫代理：浏览器的每条连接（含内嵌框架、弹出页和 WebSocket）都从这里出去，目标先核对，再固定连到核对过的那个地址。
function pinnedProxy(guard,upstream){
 const pins=new Map(),sockets=new Set(),password=randomUUID()
 const auth='Basic '+Buffer.from('pharness:'+password).toString('base64')
 const authorized=req=>req.headers['proxy-authorization']===auth
 const challenge='Basic realm="pharness"'
 const target=async raw=>{
  const u=new URL(raw)
  return {u,address:pins.get(u.origin)??(await guard(raw)).address}
 }
 const via=address=>upstream&&!/^(?:127\.|::1$)/.test(address)?upstream:null
 const server=createServer((req,res)=>{
  if(!authorized(req))return res.writeHead(407,{'Proxy-Authenticate':challenge}).end()
  target(req.url).then(({u,address})=>{
   if(u.protocol!=='http:')throw error('bad_url')
   const headers={...req.headers,host:u.host,connection:'close'}
   delete headers['proxy-authorization'];delete headers['proxy-connection']
   const hop=via(address)
   if(hop?.auth)headers['proxy-authorization']='Basic '+hop.auth
   const up=request(hop?{method:req.method,host:hop.hostname,port:hop.port,path:req.url,headers,agent:false}
    :{method:req.method,host:address,port:u.port||80,path:u.pathname+u.search,headers,agent:false},r=>{
    res.writeHead(r.statusCode,r.headers)
    r.on('error',()=>res.destroy()).pipe(res)
   })
   up.on('error',()=>res.destroy())
   res.on('close',()=>up.destroy())
   req.pipe(up)
  }).catch(()=>{if(!res.headersSent)res.writeHead(403).end()})
 })
 server.on('connection',s=>{
  sockets.add(s)
  s.on('close',()=>sockets.delete(s))
  s.on('error',()=>s.destroy())
 })
 server.on('connect',(req,client,head)=>{
  if(!authorized(req))return client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: '+challenge+'\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
  target('https://'+req.url).then(({u,address})=>{
   const hop=via(address),port=Number(u.port)||443
   const join=up=>{
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if(head.length)up.write(head)
    up.pipe(client)
    client.pipe(up)
   }
   const up=hop?connect(hop.port,hop.hostname,()=>{
    up.write('CONNECT '+u.hostname+':'+port+' HTTP/1.1\r\nHost: '+u.hostname+':'+port+'\r\n'+(hop.auth?'Proxy-Authorization: Basic '+hop.auth+'\r\n':'')+'\r\n')
    let got=Buffer.alloc(0)
    const read=d=>{
     got=Buffer.concat([got,d]);const end=got.indexOf('\r\n\r\n')
     if(end<0){if(got.length>16384)up.destroy();return}
     up.off('data',read)
     if(!/^HTTP\/1\.[01] 2\d\d/.test(got.toString('latin1',0,16))){up.destroy();return}
     join(up)
     if(got.length>end+4)client.write(got.subarray(end+4))
    }
    up.on('data',read)
   }):connect(port,address,()=>join(up))
   client.on('close',()=>up.destroy())
   up.on('error',()=>client.destroy())
   up.on('close',()=>client.destroy())
  }).catch(()=>client.end('HTTP/1.1 403 Forbidden\r\n\r\n'))
 })
 return {
  pin:({url,address})=>pins.set(url.origin,address),
  password,
  listen:()=>new Promise((yes,no)=>{
   server.once('error',no)
   server.listen(0,'127.0.0.1',()=>yes('http://127.0.0.1:'+server.address().port))
  }),
  close(){
   for(const s of sockets)s.destroy()
   server.close()
  }
 }
}

// 在隔离环境里看一眼指针下面是什么：决定光标样式；下拉框的原生菜单不在画面里，把选项交给界面自己画。
function under({x,y,pick}){
 let el=document.elementFromPoint(x,y)
 while(el?.shadowRoot?.elementFromPoint(x,y)&&el.shadowRoot.elementFromPoint(x,y)!==el)el=el.shadowRoot.elementFromPoint(x,y)
 if(!el)return {cursor:'default'}
 const select=el.closest('select')
 if(select&&!select.multiple&&!select.disabled&&!(select.size>1)){
  if(Number.isInteger(pick)){
   if(select.options[pick]&&!select.options[pick].disabled){select.selectedIndex=pick;select.dispatchEvent(new Event('input',{bubbles:true}));select.dispatchEvent(new Event('change',{bubbles:true}))}
   return {cursor:'default'}
  }
  return {cursor:'pointer',select:{value:select.selectedIndex,options:[...select.options].slice(0,300).map(o=>({label:String(o.label||o.text).slice(0,120),off:o.disabled}))}}
 }
 const c=getComputedStyle(el).cursor
 return {cursor:c&&c!=='auto'?c.split(',').at(-1).trim():el.closest('a[href]')?'pointer':el.closest('input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=image],[type=range],[type=color]),textarea,[contenteditable=""],[contenteditable=true]')?'text':'default'}
}

const MOUSE={down:'mousePressed',up:'mouseReleased',move:'mouseMoved',wheel:'mouseWheel'}
const clamp=(v,min,max)=>Math.min(max,Math.max(min,Number(v)||0))

/**
 * guard(url) 核对一个地址并返回 {url,address}；blockPage(url) 为真的页面 AI 不能打开（用户自己可以）。
 * onChange 在标签页列表、标题、加载状态变化时触发。
 */
export function createTabDriver({dir,path,start,guard,blockPage=()=>false,upstream=systemProxy,onChange=()=>{}}){
 const locals=new Set()
 // 本机开发地址只有用户亲手输入过的才放行，AI 自己填的一律按内网拒绝。
 const check=async raw=>{
  const u=new URL(raw)
  return LOCAL.test(u.hostname)&&locals.has(u.host)?{url:u,address:u.hostname==='[::1]'?'::1':'127.0.0.1'}:guard(raw)
 }
 let proxy=null
 const pending=new Map(),tabs=new Map(),attaching=new Set()
 let spare=null,child,profile,proxyUrl,closed=false,seq=0,buffer='',active=null,work=null,version=1,watchers=new Set()
 const exited=Promise.withResolvers()
 const wake=()=>{for(const w of [...watchers])w()}
 const changed=()=>{version++;wake();onChange()}
 function gone(){
  if(closed)return
  closed=true
  for(const p of pending.values())p.reject(error('browser_closed'))
  pending.clear()
  proxy?.close()
  exited.resolve();wake();onChange()
 }
 function send(method,params={},session){
  if(closed)return Promise.reject(error('browser_closed'))
  const id=++seq,p=Promise.withResolvers()
  pending.set(id,p)
  child.stdio[3].write(JSON.stringify({id,method,params,sessionId:session})+'\0')
  return p.promise
 }
 const quiet=p=>p.catch(()=>{})
 const bySession=sid=>{for(const t of tabs.values())if(t.sessionId===sid)return t}
 async function event({method,params:p,sessionId:sid}){
  if(closed)return
  if(!sid){
   // 网页自己弹出的新页面也收进标签页。
   if(method==='Target.targetCreated'&&p.targetInfo.type==='page'&&p.targetInfo.openerId&&!tabs.has(p.targetInfo.targetId)&&!attaching.has(p.targetInfo.targetId)){
    const id=p.targetInfo.targetId,from=tabs.get(p.targetInfo.openerId)
    if(tabs.size>=MAX_TABS)return void quiet(send('Target.closeTarget',{targetId:id}))
    attaching.add(id)
    try{
     const t=await attach(id);t.byUser=!!from?.byUser
     if(active===from?.id)active=id
     if(work===from?.id&&!from?.byUser)work=id
     quiet(t.cmd('Page.bringToFront'))
     changed()
    }finally{attaching.delete(id)}
   }
   if(method==='Target.targetDestroyed'&&tabs.has(p.targetId))drop(p.targetId)
   return
  }
  const t=bySession(sid)
  if(!t)return
  if(method==='Page.screencastFrame'){
   t.frame={seq:++t.frames,data:p.data,ack:p.sessionId,at:Date.now(),scale:p.metadata?.pageScaleFactor??1}
   return wake()
  }
  if(method==='Fetch.requestPaused'){
   const {requestId,request,resourceType}=p,top=resourceType==='Document'&&(!p.frameId||p.frameId===t.frameId)
   try{
    const checked=await check(request.url)
    if(resourceType==='Document'&&!t.byUser&&blockPage(checked.url))fail('payment_blocked')
    proxy.pin(checked)
   }catch(e){
    if(top){t.blocked=e.code==='payment_blocked'?e.code:'bad_url';t.error=t.blocked;changed()}
    return quiet(t.cmd('Fetch.failRequest',{requestId,errorReason:'AccessDenied'}))
   }
   return quiet(t.cmd('Fetch.continueRequest',{requestId}))
  }
  if(method==='Fetch.authRequired'){
   const c=p.authChallenge
   const local=c.source==='Proxy'&&c.origin.replace(/\/$/,'')===proxyUrl&&c.realm==='pharness'
   const authChallengeResponse=local?{response:'ProvideCredentials',username:'pharness',password:proxy.password}:{response:'CancelAuth'}
   return quiet(t.cmd('Fetch.continueWithAuth',{requestId:p.requestId,authChallengeResponse}))
  }
  if(method==='Page.javascriptDialogOpening'){
   // 离开页面的确认一律放行；其余弹窗只有用户正看着这一页时才交给用户，否则取消。
   if(p.type==='beforeunload')return quiet(t.cmd('Page.handleJavaScriptDialog',{accept:true}))
   if(!t.byUser||!watched(t))return quiet(t.cmd('Page.handleJavaScriptDialog',{accept:false}))
   t.dialog={type:p.type,message:String(p.message??'').slice(0,1000),value:String(p.defaultPrompt??'').slice(0,1000)}
   return changed()
  }
  if(method==='Page.javascriptDialogClosed'){t.dialog=null;return changed()}
  if(method==='Page.frameNavigated'&&!p.frame.parentId){
   t.contextId=undefined;t.frameId=p.frame.id
   if(!p.frame.unreachableUrl){t.url=p.frame.url;t.title='';if(!t.blocked)t.error=''}
   refreshTab(t);return changed()
  }
  if(method==='Page.navigatedWithinDocument'&&p.frameId===t.frameId){t.url=p.url;refreshTab(t);return changed()}
  if(method==='Page.domContentEventFired'){t.dom=Date.now();return}
  if(method==='Page.frameStartedLoading'&&p.frameId===t.frameId){t.loading=true;t.dom=0;return changed()}
  if(method==='Page.frameStoppedLoading'&&p.frameId===t.frameId||method==='Page.loadEventFired'){t.loading=false;refreshTab(t);changed()}
 }
 function refreshTab(t){
  quiet(t.cmd('Page.getNavigationHistory').then(h=>{
   const now=h.entries?.[h.currentIndex];if(!now)return
   t.history=h;if(now.url!=='about:blank')t.url=now.url;t.title=String(now.title||'').slice(0,200);changed()
  }))
 }
 function receive(chunk){
  buffer+=chunk
  let end
  while((end=buffer.indexOf('\0'))>=0){
   let message
   try{message=JSON.parse(buffer.slice(0,end))}catch{child.kill();return}
   buffer=buffer.slice(end+1)
   if(!message.id){
    event(message).catch(()=>{if(!closed)child.kill()})
    continue
   }
   const p=pending.get(message.id)
   pending.delete(message.id)
   if(message.error)p?.reject(error('unreadable'))
   else p?.resolve(message.result)
  }
 }
 async function attach(id){
  const {sessionId}=await send('Target.attachToTarget',{targetId:id,flatten:true})
  const t={id,sessionId,frameId:id,contextId:undefined,loading:false,dom:0,blocked:'',error:'',url:'',title:'',byUser:false,dialog:null,history:null,
   frame:null,frames:0,sent:0,casting:'',seen:0,cmd:(m,p)=>send(m,p,sessionId)}
  tabs.set(id,t)
  await t.cmd('Page.enable')
  const {frame}=(await t.cmd('Page.getFrameTree')).frameTree
  t.frameId=frame.id
  await t.cmd('Network.enable')
  await t.cmd('Network.setBypassServiceWorker',{bypass:true})
  await t.cmd('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}],handleAuthRequests:true})
  // 弹出的页面可能在接上之前就开始加载了：地址和标题补取一次。
  if(frame.url&&frame.url!=='about:blank'){t.url=frame.url;refreshTab(t)}
  return t
 }
 function drop(id){
  const at=[...tabs.keys()].indexOf(id)
  tabs.delete(id)
  if(active===id)active=[...tabs.keys()][Math.max(0,at-1)]??null
  if(work===id)work=null
  changed()
 }
 async function create(byUser){
  if(tabs.size>=MAX_TABS)fail('too_many_tabs')
  const targetId=spare??(await send('Target.createTarget',{url:'about:blank'})).targetId
  spare=null
  const t=await attach(targetId);t.byUser=byUser
  return t
 }
 async function open(){
  if(!path)fail('no_browser')
  proxy=pinnedProxy(check,await upstream().catch(()=>null))
  proxyUrl=await proxy.listen()
  if(closed){proxy.close();fail('browser_closed')}
  if(!dir)profile=mkdtempDisposableSync(join(tmpdir(),'pharness-act-'))
  const folder=dir?absolute(dir):profile.path
  mkdirSync(folder,{recursive:true})
  child=start(path,['--remote-debugging-pipe','--headless=new','--user-data-dir='+folder,
   '--no-first-run','--no-default-browser-check','--disable-extensions','--disable-sync',
   '--disable-background-networking','--disable-features=AutofillServerCommunication,OptimizationHints,MediaRouter,Translate','--disable-component-update','--disable-quic',
   '--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--proxy-server='+proxyUrl,
   '--proxy-bypass-list=<-loopback>','--mute-audio','--window-size=1280,1000','about:blank'],
   {stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true})
  child.once('error',gone)
  child.once('exit',gone)
  for(const stream of child.stdio.slice(3))stream.on('error',()=>{if(!closed)child.kill()})
  child.stdio[4].setEncoding('utf8').on('data',receive)
  await send('Browser.setDownloadBehavior',{behavior:'deny'})
  await send('Target.setDiscoverTargets',{discover:true})
  // 启动时自带一个空白页，第一个标签页直接用它。
  spare=(await send('Target.getTargets')).targetInfos?.find(x=>x.type==='page')?.targetId??null
 }
 const tabOf=id=>tabs.get(id)??fail('no_tab')
 async function settled(t,signal){
  // 正文出来后最多再等一会儿：很多网站的统计和广告要拖很久才算“加载完”。
  while(t.loading&&!(t.dom&&Date.now()-t.dom>1500)&&!t.blocked&&!closed&&tabs.has(t.id))await delay(25,null,{signal})
  if(closed||!tabs.has(t.id))fail('browser_closed')
  if(t.blocked)fail(t.blocked)
 }
 async function load(t,url){
  t.blocked='';t.error='';t.loading=true;t.dom=0;t.dialog=null;changed()
  const nav=await t.cmd('Page.navigate',{url})
  if(!nav.loaderId)t.loading=false
  if(nav.errorText||nav.isDownload){
   t.loading=false
   if(!/ERR_ABORTED/.test(nav.errorText??'')||nav.isDownload||t.blocked)t.error=t.blocked||(nav.isDownload?'download':'unreachable')
   changed()
   return false
  }
  return true
 }

 // ===== 画面：只给正在看的那一页取，几秒没人要就停 =====
 const watched=t=>Date.now()-t.seen<WATCH_MS
 function stopCast(t){if(!t.casting)return;t.casting='';t.frame=null;quiet(t.cmd('Page.stopScreencast'))}
 const sweep=setInterval(()=>{for(const t of tabs.values())if(t.casting&&!watched(t))stopCast(t)},1000)
 sweep.unref?.()
 async function cast(t,{width,height,scale}){
  const key=[width,height,scale].join('x')
  if(t.casting===key)return
  t.casting=key
  await t.cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:false})
  await quiet(t.cmd('Page.stopScreencast'))
  t.frame=null
  await t.cmd('Page.startScreencast',{format:'jpeg',quality:scale>1?72:82,maxWidth:Math.round(width*scale),maxHeight:Math.round(height*scale),everyNthFrame:1})
 }
 const list=()=>[...tabs.values()].map(t=>({id:t.id,title:t.title,url:t.url==='about:blank'?'':t.url,loading:t.loading,error:t.error,dialog:t.dialog,
  back:(t.history?.currentIndex??0)>(t.history?.entries?.[0]?.url==='about:blank'?1:0),forward:!!t.history&&t.history.currentIndex<t.history.entries.length-1}))
 const snapshot=()=>({version,active,tabs:list()})

 return {
  keep:true,
  open,
  // ----- AI 用的三个动作 -----
  async navigate(url,{signal}){
   let t=work&&tabs.get(work)
   if(!t||t.byUser&&tabs.size<MAX_TABS)t=await create(false)
   t.byUser=false
   work=t.id;active=t.id
   if(!await load(t,url)&&!t.blocked)fail('unreadable')
   await settled(t,signal)
  },
  /** 没给网址的读取：看的就是用户眼前这一页。 */
  follow(){if(active)work=active},
  /** 出错或被停下时留着页面，只停止加载；用户可能正要在上面接着操作。 */
  halt(){const t=work&&tabs.get(work);if(t){t.loading=false;quiet(t.cmd('Page.stopLoading'));changed()}},
  async evaluate(fn,args,{signal}){
   const t=tabs.get(work)??fail('bad_url')
   await settled(t,signal)
   const {frameTree}=await t.cmd('Page.getFrameTree')
   t.frameId=frameTree.frame.id
   t.contextId??=(await t.cmd('Page.createIsolatedWorld',{frameId:t.frameId,worldName:'pharness-act'})).executionContextId
   const expression='('+fn.toString()+')('+JSON.stringify(args)+')'
   const r=await t.cmd('Runtime.evaluate',{expression,contextId:t.contextId,returnByValue:true})
   if(r.exceptionDetails)fail('unreadable')
   if(args.op!=='snapshot'&&args.op!=='inspect'){
    // Let the page start a navigation before reading the next document.
    await delay(75,null,{signal})
    await settled(t,signal)
   }
   return r.result.value
  },
  // ----- 用户在面板里的操作 -----
  state:snapshot,
  /** 打开网址；不给标签页就新开一个。byUser=false 表示 AI 替用户打开的。 */
  async show(raw,{tab=null,byUser=true}={}){
   const url=byUser?addressOf(raw):raw
   if(!url)fail('bad_url')
   if(byUser&&isLocal(url))locals.add(new URL(url).host)
   await check(url)
   let t=tab?tabOf(tab):[...tabs.values()].find(x=>!x.url&&!x.loading&&!x.error)
   t??=await create(byUser)
   t.byUser=byUser;active=t.id
   if(!byUser)work=t.id
   // 不等网页加载完：标签页先亮出来，加载进度和失败原因随画面一起更新。
   t.loading=true;quiet(load(t,url));changed()
   return {...snapshot(),tab:t.id}
  },
  async blank(){const t=await create(true);active=t.id;changed();return snapshot()},
  select(id){tabOf(id);active=id;changed();return snapshot()},
  async shut(id){const t=tabOf(id);drop(id);await quiet(send('Target.closeTarget',{targetId:t.id}));return snapshot()},
  async go(id,action){
   const t=tabOf(id);t.byUser=true
   if(action==='stop'){t.loading=false;await quiet(t.cmd('Page.stopLoading'))}
   else if(action==='reload'){
    t.blocked=''
    if(t.error&&t.history?.entries?.[t.history.currentIndex]){t.error='';await load(t,t.history.entries[t.history.currentIndex].url)}
    else{t.loading=true;await t.cmd('Page.reload')}
   }else{
    const h=await t.cmd('Page.getNavigationHistory'),e=h.entries[h.currentIndex+(action==='back'?-1:1)]
    if(e&&e.url!=='about:blank'){t.blocked='';t.error='';await t.cmd('Page.navigateToHistoryEntry',{entryId:e.id})}
   }
   changed();return snapshot()
  },
  /** 等下一张画面或状态变化；什么都没变时最多等 waitMs。 */
  async frame(id,{after=0,known=0,width=1000,height=800,scale=1,waitMs=8000}={}){
   const t=tabs.get(id)
   if(!t)return {...snapshot(),seq:0}
   width=Math.round(clamp(width,320,2560));height=Math.round(clamp(height,240,1600));scale=clamp(scale,1,2)
   t.seen=Date.now()
   if(active!==id)return {...snapshot(),seq:after}
   await cast(t,{width,height,scale})
   const ready=()=>closed||!tabs.has(id)||version>known||(t.frame&&t.frame.seq>after)
   if(!ready())await new Promise(done=>{
    const beat=setInterval(()=>{t.seen=Date.now()},1000)
    const end=()=>{clearTimeout(timer);clearInterval(beat);watchers.delete(look);done()}
    const look=()=>{if(ready())end()},timer=setTimeout(end,waitMs)
    watchers.add(look)
   })
   t.seen=Date.now()
   if(closed)fail('browser_closed')
   const f=t.frame&&t.frame.seq>after?t.frame:null
   if(f?.ack!=null){
    const ack=f.ack;f.ack=null
    // 界面取走这一张才要下一张，并限制在每秒约十五张：动态页面也不会把带宽和 CPU 占满。
    setTimeout(()=>quiet(t.cmd('Page.screencastFrameAck',{sessionId:ack})),Math.max(0,t.sent+FRAME_MS-Date.now()));t.sent=Date.now()
   }
   return {...snapshot(),seq:f?f.seq:after,...(f?{image:f.data}:{})}
  },
  async input(id,events){
   const t=tabOf(id);t.byUser=true
   let look=null
   for(const e of events){
    const mods=clamp(e.mods,0,15),x=clamp(e.x,0,4000),y=clamp(e.y,0,4000)
    if(e.t==='text'){if(e.text)await t.cmd('Input.insertText',{text:String(e.text).slice(0,20000)});continue}
    if(e.t==='key'){
     const text=e.down&&typeof e.text==='string'&&e.text.length<=2?e.text:undefined
     await t.cmd('Input.dispatchKeyEvent',{type:e.down?(text?'keyDown':'rawKeyDown'):'keyUp',key:String(e.key).slice(0,32),code:String(e.code??'').slice(0,32),windowsVirtualKeyCode:clamp(e.vk,0,255),modifiers:mods,...(text?{text}:{}),
      ...(e.down&&['selectAll','undo','redo'].includes(e.command)?{commands:[e.command]}:{})})
     continue
    }
    if(!Object.hasOwn(MOUSE,e.t))fail('bad_args')
    if(e.t==='down'&&e.button!=='right'){
     look=await peek(t,{x,y})
     if(look?.select)continue
    }
    if(e.t==='up'&&look?.select)continue
    const button=['left','middle','right'].includes(e.button)?e.button:'none'
    const p=t.cmd('Input.dispatchMouseEvent',{type:MOUSE[e.t],x,y,modifiers:mods,button,buttons:clamp(e.buttons,0,7),clickCount:clamp(e.clicks,0,3),...(e.t==='wheel'?{deltaX:clamp(e.dx,-4000,4000),deltaY:clamp(e.dy,-4000,4000)}:{})})
    // 按下后若弹出确认框，浏览器要等用户处理完才回应，不能让后面的操作一起卡住。
    await Promise.race([p,delay(1500,null,{ref:false})]).catch(()=>{})
    if(e.t==='move'&&e===events.at(-1))look=await peek(t,{x,y})
   }
   return look??{}
  },
  async pick(id,{x,y,index}){await peek(tabOf(id),{x:clamp(x,0,4000),y:clamp(y,0,4000),pick:Number(index)});return {}},
  async dialog(id,{accept,text}){const t=tabOf(id);t.dialog=null;await quiet(t.cmd('Page.handleJavaScriptDialog',{accept:!!accept,...(accept&&typeof text==='string'?{promptText:text.slice(0,1000)}:{})}));changed();return snapshot()},
  /** 用户按了复制：取出选中的文字，由界面写进系统剪贴板。 */
  async selection(id,{cut=false}={}){
   const t=tabOf(id),r=await t.cmd('Runtime.evaluate',{expression:'(()=>{const a=document.activeElement;return a&&typeof a.value==="string"&&a.type!=="password"&&a.selectionEnd>a.selectionStart?a.value.slice(a.selectionStart,a.selectionEnd):String(getSelection())})()',returnByValue:true})
   const text=String(r.result?.value??'').slice(0,200000)
   if(cut&&text)await t.cmd('Input.insertText',{text:''})
   return {text}
  },
  async close(){
   clearInterval(sweep)
   if(child&&!closed){
    for(const id of tabs.keys())quiet(send('Target.closeTarget',{targetId:id}))
    quiet(send('Browser.close'))
    const kill=setTimeout(()=>child.kill(),1500)
    await exited.promise
    clearTimeout(kill)
   }else gone()
   profile?.remove()
  }
 }
 async function peek(t,args){
  try{
   t.contextId??=(await t.cmd('Page.createIsolatedWorld',{frameId:t.frameId,worldName:'pharness-act'})).executionContextId
   const r=await t.cmd('Runtime.evaluate',{expression:'('+under.toString()+')('+JSON.stringify(args)+')',contextId:t.contextId,returnByValue:true})
   return r.result?.value??null
  }catch{return null}
 }
}
