import {knowledgeView} from './knowledge.js'
import {createWorkbenchController} from './workbench-ui.js'
import {createOpsController,renderFailoverPillHtml} from './ops-ui.js'
import {createSlashUi} from './slash-ui.js'
import {replyHtml} from './reply.js'
import {connectAddHtml,connectCardHtml,connectTitle,createConnectUi} from './connect-ui.js'
import {createWebPane} from './web-ui.js'
import {REGIONS,planName,providerByBase,providerById,providerGroups,providerName} from './providers.js'
import {createSkillHub,filterMine,hub,hubNavHtml,hubNoteHtml,localHtml,mineMoreHtml,onlineHtml,originText} from './skill-hub.js'
import {icon,paths} from './icons.js'
import {linkFiles} from './file-links.js'
import {managedCommand,helperIcon,reviewsOf,reviewsHtml,crewHtml,crewOf,crewStackHtml,crewStartHtml,stepsOf,stepsHtml,durationText,unansweredId,madeHtml,canRead,fileNamesHtml,canPreview,previewHtml,usesOutside,fileKind,startersHtml,groupChats,quoteText,userBodyHtml,quoteChipHtml,selectBarHtml,pathText,splitFiles,baseName,tocItems,tocHtml,attachmentsHtml,paletteHtml,IMAGE_TYPES,IMAGE_LIMIT,IMAGE_BYTES,QUOTE_MAX} from './chat-ui.js'
import {createRouteTip,recommendedHtml,routeInfoHtml} from './route-tip.js'
import {attachItems,dropItems,fileItems} from './drop.js'
import {brandIcon,brandOf,hasBrand} from './brand-icons.js'
import {LANGS,getLang,setLangValue,t,localize,applyDocumentLang,isUnknownOp,needsModelName,needsOtherAssistant,internalRequest,localeTag,localizeRouteReason,localizeReplyNotice,localizeName,localizeChatTitle} from './i18n.js'
// diffkit（stableHash/appendOnly）内联于本文件（与 apps/projects/diffkit.mjs 同算法，i18n.test 校验一致）。
const $=id=>document.getElementById(id)
const escape=v=>String(v??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
const btn=(action,label,ico='',cls='',id='',hint='')=>'<button type="button" data-go="'+action+'" data-id="'+id+'" class="'+cls+'" title="'+escape(hint||label)+'" aria-label="'+escape(hint||label)+'">'+(ico?icon(ico):'')+escape(label)+'</button>'
// 说明文字收进悬停提示：名称照常显示，鼠标停上去才看到解释。
const tip=(label,hint)=>'<span class="tip" title="'+escape(t(hint))+'">'+escape(t(label))+'</span>'
const plus=(action,hint,id='')=>btn(action,'','plus','small',id,hint)
// inApp：装在桌面窗口里；desktop：完整功能，应用和网页都有。只有窗口自己的事（托盘、退出、系统文件窗口）看 inApp。
const inApp=!!globalThis.window?.__TAURI__,desktop=!!globalThis.window
const fmt=ms=>new Date(ms).toLocaleString(localeTag(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
// view 是请求显示的视图；首次加载为空，由服务端返回上次保存的视图。
let state={},view='',mode='chat',q='',list=false,agents=[],selected='',notices=[],busy=false,toastTimer,seq=0,draftSave=Promise.resolve()
// 桌面操控前端缓存：desktopState 来自 desktopState op；后端未提供 op 时 desktopAvailable=false，优雅降级。
let desktopState=null,desktopAvailable=true,desktopError='',desktopChat,desktopQueue=[],desktopShownId=null,desktopHandled=new Set(),desktopPollTimer,desktopTicket=0,desktopNames=[],onboardStep=0,onboardAuto=false
let activeKb=null,section='projects',lastProject,scopeChange=Promise.resolve(),ctxOpen=false
// 自动更新前端状态（仅桌面模式使用；浏览器版不轮询也不显示）。
// 后台启动约 15 秒后才做第一次检查：先在 20 秒时读一次，之后每分钟读一次；正在检查或下载时沿用较快的间隔。
const UPDATE_POLL_MS=5000,UPDATE_FIRST_POLL_MS=20_000,UPDATE_IDLE_POLL_MS=60_000
const UPDATE_RELEASE_URL='https://github.com/Xiranwuxianxi/Pharness/releases'
const UPDATE_ERROR_CODES=new Set(['network','http','manifest','unsupported_platform','checksum','size','write','aborted'])
let updateState=null,updatePollTimer=null,updateChecking=false,updateQuitting=false,updateBannerError='',updateStopped=false,updateInitStarted=false,updatePolled=false
const statusLabels=()=>[t('task.status.0'),t('task.status.1'),t('task.status.2')]
const rankLabels=()=>[t('task.priority.0'),t('task.priority.1'),t('task.priority.2')]
// 网页版：打开链接自带一次性口令，换成登录后记在这个页面里；没登录时只说明从哪里打开。
const WEB_LOGIN='pharness-web'
let webLogin='',webLocked=false,webReady=null
async function webCall(path,msg){
 let r
 try{r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',...(webLogin?{Authorization:'Bearer '+webLogin}:{})},body:JSON.stringify(msg)})}
 catch{throw Error(t('web.offline'))}
 if(r.status===401)lockWeb()
 return r.json()
}
async function openWebLogin(){
 const k=/^#k=([\w-]{20,})$/.exec(globalThis.location?.hash??'')?.[1]
 try{webLogin=localStorage.getItem(WEB_LOGIN)||''}catch{}
 if(!k)return
 history.replaceState(null,'','/')
 const r=await webCall('/login',{ticket:k}).catch(()=>null)
 if(r?.result){webLogin=r.result;try{localStorage.setItem(WEB_LOGIN,webLogin)}catch{}}
}
function lockWeb(){
 if(webLocked)return
 webLocked=true;clearTimeout(pollTimer)
 if(/^zh/i.test(navigator.language||''))setLangValue('zh')
 applyDocumentLang()
 for(const d of document.querySelectorAll('dialog[open]'))d.close()
 $('app').innerHTML='<div class="blank web-lock">'+icon('lock')+'<h1>'+escape(t('web.lockTitle'))+'</h1><p>'+escape(t('web.lockApp'))+'</p><p>'+escape(t('web.lockCli'))+' <code>pharness web</code></p></div>'
}
async function rpc(msg){
 try{
  if(!inApp)await (webReady??=openWebLogin())
  const r=inApp?await window.__TAURI__.core.invoke('call',{msg}):await webCall('/api',msg)
  if(r.error){
   const err=Error(localize(r.error))
   err.raw=r.error
   throw err
  }
  return r.result
 }catch(e){
  if(e?.raw!==undefined)throw e
  const raw=e?.message||String(e)
  const err=Error(localize(raw))
  err.raw=raw
  throw err
 }
}
function tell(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,6000)}
function fail(e){tell(localize(e?.message||String(e)))}
// 以当前已渲染的 state 为准，切换视图途中的草稿仍写回原对话。独立对话不带项目 id。
const solo=()=>state.view==='standalone'
function payload(op,extra={}){
 return {op,...(solo()?{scope:'standalone'}:{project:state.current?.id}),chat:state.thread?.id,...extra}
}
let pollTimer,composing=false
function pending(){return state.messages?.some(m=>m.role==='pending')}
export const QUEUE_DELAY_MS=3000
// 对同一助手、同一文件夹只说明一次，记在这台设备上，新对话不用再点。
const stored=(key,init)=>{try{return JSON.parse(localStorage.getItem(key))??init}catch{return init}}
const store=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value))}catch{}}
// 每个对话记住自己用的助手：和 Grok 聊的那个，切回来还是 Grok。
const chatAgents=new Map(stored('assistantByChat',[]))
function rememberAgent(chat,id){
 if(chat==null)return
 chatAgents.delete(chat);chatAgents.set(chat,id)
 store('assistantByChat',[...chatAgents].slice(-300))
}
function useChatAgent(){
 const th=state.thread
 if(!th||th.kind==='bot'||!agents.length)return
 let last='';try{last=localStorage.getItem('assistant')||''}catch{}
 for(const id of [chatAgents.get(th.id),last])if(id&&agents.some(a=>a.id===id)){selected=id;return}
}
let messageQueue=[],queueId=0,queueTimer,dispatching=false,renderedSeq=0
const chatContext=()=>({scope:solo()?'standalone':'project',project:solo()?undefined:state.current?.id,chat:state.thread?.id})
const sameChat=(a,b)=>a.scope===b.scope&&a.project===b.project&&a.chat===b.chat
const currentQueue=()=>messageQueue.filter(item=>sameChat(item,chatContext()))
function dropQueue(context=chatContext()){
 messageQueue=messageQueue.filter(item=>!sameChat(item,context))
 clearTimeout(queueTimer)
}
export function queueListHtml(items){
 if(!items.length)return ''
 return '<small class="queue-note">'+escape(t('chat.queuedNote'))+'</small><ul class="message-queue">'+items.map(item=>
  '<li><span title="'+escape(item.text)+'">'+escape(item.text)+'</span>'+btn('queueRemove','×','','queue-remove',Number(item.id),t('chat.queueRemove'))+'</li>').join('')+'</ul>'
}
function flushQueue(){
 clearTimeout(queueTimer)
 if(dispatching||busy||renderedSeq!==seq||activeKb||mode!=='chat'||view!==state.view||!$('draft'))return
 if(!state.thread||state.thread.archived){dropQueue();return}
 const item=currentQueue()[0]
 if(!item)return
 const delay=item.queuedAt+QUEUE_DELAY_MS-Date.now()
 if(delay>0){queueTimer=setTimeout(flushQueue,delay);return}
 if(pending()||anyDialogOpen())return
 dispatching=true
 messageQueue=messageQueue.filter(entry=>entry.id!==item.id)
 sendMessage(item,true).catch(fail).finally(()=>{dispatching=false;flushQueue()})
}
// Both direct sends and queued sends use the captured conversation and assistant.
async function sendMessage(item,queued=false){
 const {scope,project,chat,text,agent}=item,ticket=seq
 const draft=queued?$('draft')?.value:null
 hideNextIdeas()
 busy=true
 $('draft').disabled=true
 updateComposer()
 try{
  await draftSave
  const dropped=agent&&refUi.excluded.size?[...refUi.excluded]:null
  await rpc({...payload(agent?'ask':'message',{text,agent,typed:true,...(item.resend!=null?{resend:item.resend}:{}),...(item.images?.length?{images:item.images}:{}),...(agent==='api-auto'?slashUi.extra():{}),...(dropped?{excludeRefs:dropped}:{})}),scope,project,chat})
  // 剔除只对这一次发送生效：发出去就清掉，不会留给下一条。
  if(dropped&&sameChat(item,chatContext())){refUi.excluded.clear();paintRefs()}
  // Sending clears the server draft; retain anything typed after enqueueing.
  if(queued&&draft!=null)await rpc({op:'draft',scope,project,chat,text:draft})
  if(sameChat(item,chatContext()))q=''
 }finally{
  try{
   if(ticket===seq&&sameChat(item,chatContext())){
    renderedSeq=-1
    await refresh(project,false,chat)
   }
  }finally{
   busy=false
   updateComposer()
   if(sameChat(item,chatContext())&&!anyDialogOpen())$('draft')?.focus()
   flushQueue()
  }
 }
}
function assistantLabel(id){if(id==='pharness-debate')return t('debate.title');if(id==='api-auto')return t('assistant.autoRoute');return localizeName(agents.find(a=>a.id===id)?.label||id)}
/** 选了谁就直接交给谁，不再确认；只处理文件夹授权。发送和重发走同一处。 */
async function approveSend(agent,bot,ac=state.thread?.access||{}){
 const local=agent&&agent!=='api-auto'
 // 与服务器端校验一致：需要授权且未决定时不能发送，先允许或拒绝。
 if(local&&ac.dir&&ac.mode==='ask'&&ac.decision==='none'){
  // 独立对话和 Bot 的目录只能由用户自己选，发送即视为允许；项目若专门设成“每次询问”，仍就地问一次。
  if(!solo()&&!bot&&!await askConfirm(t('perm.askTitle'),t('perm.askBody',{dir:ac.dir}),t('perm.allow'))){flushQueue();return false}
  await rpc(payload('decideDir',{allow:true,path:ac.dir}))
  ac.decision='allow'
 }
 return true
}
function schedulePoll(){
 clearTimeout(pollTimer)
 // v0.21：页面隐藏时停轮询（与 visibilitychange 钩子一致），可见时由 visibilitychange 重新排程。
 if(typeof document!=='undefined'&&document.hidden)return
 if(activeKb||mode==='board'||!pending())return
 const base=payload('state')
 const ticket=seq
 pollTimer=setTimeout(async()=>{
  try{
   const update=await rpc({...base,query:q})
   if(ticket!==seq)return
   if(typeof document!=='undefined'&&document.hidden)return
   if(base.scope==='standalone'){if(update.view!=='standalone'||update.thread?.id!==base.chat)return}
   else if(update.current?.id!==base.project||update.thread?.id!==base.chat)return
   // Never rebuild the composer or search box in a background refresh.
   if(!update.messages.some(m=>m.role==='pending')){
    void refreshFailoverPill()
    state.messages=update.messages
    const log=$('log')
    if(!log)return
    const follow=log.scrollHeight-log.clientHeight-log.scrollTop<40
    // v0.21：仅追加（长度+末条 id+末条内容 hash 三条件）时只 append 新节点，否则全量重绘。
    // v0.21 M2b：长对话仅渲染尾部窗口，追加同样走快路径。
    appendLogMessages(log,state)
    syncRuns()
    if(follow)log.scrollTop=log.scrollHeight
    updateComposer()
    flushQueue()
   }
  }catch(e){if(ticket===seq)fail(e)}
  finally{if(ticket===seq)schedulePoll()}
 },2000)
}
// Bot 在后台写进对话的内容（分工汇总、定时结果）：只补消息，不动输入框里正在写的字。
async function pullBotMessages(){
 const chat=state.thread?.id,ticket=seq
 if(state.thread?.kind!=='bot'||activeKb)return
 const update=await rpc({op:'state',scope:'standalone',chat,query:''}),was=state.messages||[],next=update?.messages||[]
 if(ticket!==seq||state.thread?.id!==chat||update.thread?.id!==chat)return
 if(was.length===next.length&&was.at(-1)?.id===next.at(-1)?.id&&was.at(-1)?.role===next.at(-1)?.role)return
 state.messages=next
 const log=$('log')
 if(log){
  const follow=log.scrollHeight-log.clientHeight-log.scrollTop<40
  appendLogMessages(log,state);syncRuns()
  if(follow)log.scrollTop=log.scrollHeight
  updateComposer()
 }
 schedulePoll()
}
// ===== 三端同步：应用、网页、命令行谁改了数据，这里就取新的；看不到窗口时不问 =====
let syncAt='',syncing=false
const rest=ms=>new Promise(r=>setTimeout(r,ms))
async function syncLoop(){
 if(syncing||typeof document==='undefined'||document.hidden)return
 syncing=true
 let lost=false
 try{while(!document.hidden&&!webLocked){
  let r;try{r=await rpc({op:'changes',since:syncAt})}catch{if(lost&&!webLocked){$('toast').textContent=t('web.offline');$('toast').hidden=false;clearTimeout(toastTimer)}lost=true;await rest(3000);continue}
  if(typeof r?.at!=='string')return
  if(lost)$('toast').hidden=true
  if(r.at===syncAt)continue
  const first=!syncAt;syncAt=r.at
  if(!first||lost)try{await pullChanges();lost=false}catch{}
  await rest(pending()?1500:600)
 }}finally{syncing=false}
}
const sideKey=s=>JSON.stringify([s.projects,s.current,s.chats,s.standaloneChats,s.companion,s.thread&&{...s.thread,draft:0,updated:0}])
async function pullChanges(){
 // 正忙着发消息时也要更新：AI 可能刚好停下来等用户登录。
 void loadDesktop()
 if(busy||dispatching||renderedSeq!==seq)return
 botUi.prefetch();void loadCompanion()
 if(activeKb||mode==='board'&&composing)return
 const ticket=seq,chat=state.thread?.id,next=await rpc({op:'state',scope:view,...(view!=='standalone'&&state.current?{project:state.current.id}:{}),chat,query:mode==='board'?'':q})
 if(ticket!==seq||busy)return
 const box=$('draft'),typing=!!box&&document.hasFocus()&&document.activeElement===box,at=typing?[box.selectionStart,box.selectionEnd]:null
 // 正看着的对话在别处被删或归档、语言等设置变了、看板有变化：整页重画，正在输入的字和光标留着。
 if(next.thread?.id!==chat||next.current?.id!==state.current?.id||JSON.stringify(next.settings)!==JSON.stringify(state.settings)||mode==='board'&&JSON.stringify(next.tasks)!==JSON.stringify(state.tasks)){
  const text=typing?box.value:null
  await refresh(undefined,mode==='board')
  if(typing&&$('draft')){$('draft').value=text;$('draft').focus();$('draft').setSelectionRange(...at);updateComposer()}
  return
 }
 const side=sideKey(next)!==sideKey(state),was=JSON.stringify(state.messages),aside=document.querySelector('aside')
 const title=state.thread?.title
 Object.assign(state,next)
 if(side&&aside&&!aside.contains(document.activeElement?.closest?.('input,textarea')??null)){
  const tops=[...aside.querySelectorAll('.projects,#project-history,.history')].map(x=>x.scrollTop)
  aside.innerHTML=asideHtml();[...aside.querySelectorAll('.projects,#project-history,.history')].forEach((x,i)=>{x.scrollTop=tops[i]||0})
 }
 if(state.thread?.title!==title)return void await refresh()
 const log=$('log')
 if(log&&JSON.stringify(next.messages)!==was){
  const follow=log.scrollHeight-log.clientHeight-log.scrollTop<40
  appendLogMessages(log,state);syncRuns();pollRun()
  if(follow)log.scrollTop=log.scrollHeight
 }
 if(box&&!typing&&state.thread&&box.value!==(state.thread.draft||''))box.value=state.thread.draft||''
 updateComposer();schedulePoll();flushQueue()
}
async function refresh(p=state.current?.id,keep=false,chat){
 const ticket=++seq
 clearTimeout(pollTimer)
 clearTimeout(queueTimer)
 await draftSave
 if(view==='standalone'&&mode==='board')mode='chat'
 const query=mode==='board'?'':q
 const msg={op:'state',chat,query}
 if(view)msg.scope=view
 if(view!=='standalone'&&p!=null)msg.project=p
 let result=await rpc(msg)
 if(!view&&ticket===seq){
  let saved
  try{saved=JSON.parse(sessionStorage.getItem('workspace-page'))}catch{}
  lastProject=result.current?.id
  const page=restoreView(result,saved)
  if(page.scope!==result.view)result=await rpc({op:'state',scope:page.scope})
  if(ticket!==seq)return
  section=page.section;mode=page.mode
 }
 if(ticket!==seq||keep&&composing)return
 // Keep searches and board reads side-effect free. A blank chat page is ready to type into.
 if(!activeKb&&mode==='chat'&&!query&&!result.thread&&(result.current||result.view==='standalone')){
  const project=result.current?.id
  const first=await rpc({op:'ensureChat',project})
  if(ticket!==seq)return
  result=await rpc({op:'state',scope:result.view,project,chat:first})
  if(ticket!==seq)return
 }
 // 启动与刷新先同步服务端语言设置再渲染正文，避免闪烁错误语言。
 setLangValue(result.settings?.lang)
 applyDocumentLang()
 state=result
 if(state.current)lastProject=state.current.id
 view=result.view
 if(!activeKb){
  const page={scope:view,project:lastProject,section,mode}
  try{sessionStorage.setItem('workspace-page',JSON.stringify(page))}catch{}
 }
 const chatId=state.thread?.id??null
 if(chatId!==desktopChat){desktopState=null;useChatAgent()}
 if(!activeKb)render(keep)
 if(!keep&&!activeKb&&mode==='chat'&&!anyDialogOpen()&&!state.messages?.length)$('draft')?.focus()
 // 全量渲染后把上次消息快照交给 #log：后续轮询据此判定是否仅追加。
 syncRenderWindow()
 loadCompanion()
 renderedMessages(state.messages,typeof document!=='undefined'?document:null,
  (state.messages||[]).length<=CHAT_RENDER_LIMIT?0:renderFrom())
 syncNextIdeas()
 renderGlobalBars()
 renderUpdateBanner()
 renderUpdateSection()
 schedulePoll()
 if($('log'))syncRuns()
 // 侧栏 Bot 入口与 Bot 会话头部的状态：限频预取，失败静默。
 if(!activeKb&&section!=='knowledge')botUi.prefetch()
 // 进入 Bot 单页时任务列表随首次渲染拉取（轮询由 botUi.syncPoll 接管）。
 if(!activeKb&&state.thread?.kind==='bot'&&!botUi.tasksOf(state.thread.id))botUi.loadTasks(state.thread.id)
 if(!activeKb&&state.thread?.kind==='bot'&&!botUi.itemsOf(state.thread.id))botUi.loadItems(state.thread.id)
 if(desktop&&!updateInitStarted&&!updateStopped){
  updateInitStarted=true
  if(document.visibilityState==='visible')loadUpdateStatus().then(syncUpdatePolling)
 }
 // 切换对话/项目/独立对话：清空本地待确认队列（后端待确认不丢弃，下次轮询重新拿到），重拉桌面状态。
 if(chatId!==desktopChat){
  desktopChat=chatId;desktopQueue=[];desktopShownId=null
  if($('desktop-confirm').open)$('desktop-confirm').close()
 }
 renderedSeq=ticket
 if(state.thread?.archived||state.thread?.kind==='bot')dropQueue()
 maybeChooseLanguage()
 flushQueue()
 loadDesktop()
}
function card(task){
 const ranks=rankLabels()
 return '<button class="card" data-go="task" data-id="'+task.id+'" draggable="true"><span class="eyebrow">PH-'+String(task.id).padStart(3,'0')+icon('edit')+'</span><strong>'+escape(task.title)+'</strong><span class="note">'+escape(task.note)+'</span><span class="foot"><span class="priority p'+task.priority+'">'+escape(t('task.priorityBadge',{rank:ranks[task.priority]}))+'</span>'+(task.chat?icon('chat'):'')+'</span></button>'
}
function board(){
 const tasks=state.tasks.filter(x=>(x.title+' '+x.note+' PH-'+String(x.id).padStart(3,'0')).toLowerCase().includes(q.toLowerCase()))
 return '<div class="columns '+(list?'rows':'')+'">'+statusLabels().map((s,i)=>{
   const items=tasks.filter(x=>x.status===i)
   return '<section data-col="'+i+'"><header><i class="dot d'+i+'"></i>'+escape(s)+'<b>'+items.length+'</b>'+plus('createTask',t('task.addColHint',{status:s}),i)+'</header>'+items.map(card).join('')+(items.length?'':'<div class="empty">'+escape(q?t('task.emptySearch'):t('task.empty'))+'</div>')+'</section>'
 }).join('')+'</div>'
}
// 常规聊天布局：用户消息靠右（me），模型与系统消息靠左（ai），两侧同底色，只靠位置区分角色。
// 消息上不放常驻按钮；「从此处分叉」走右键菜单（msgMenuHtml）。
// ===== v0.28 运行卡：普通对话、项目对话与 Bot 共用。只显示宿主记录的真实步骤，不推测进度。 =====
const runInfo={chat:null,byMsg:new Map(),events:new Map(),active:null,key:'',ask:new Map(),todo:new Map(),reviews:new Map()}
// ===== 输入框旁的参考提示：只读显示这一轮实际带进上下文的摘要与索引条目，可当次剔除 =====
// 数据来自运行事件 context_refs（只有标题、条数与时间，不含正文）；剔除只影响下一次发送，不弹任何确认框。
export const refUi={chat:null,runId:0,refs:[],excluded:new Set(),open:false}
export function collectRefs(events){
 const out=[],seen=new Set()
 for(const e of Array.isArray(events)?events:[]){
  if(e?.type!=='context_refs')continue
  const d=e?.data??{}
  if(Number.isSafeInteger(d.summaryChars)&&!seen.has('summary')){
   seen.add('summary')
   out.push({key:'summary',kind:'summary',title:String(d.summaryTitle??''),covered:Number.isSafeInteger(d.summaryCovered)?d.summaryCovered:0,chars:d.summaryChars})
  }
  for(const r of Array.isArray(d.recall)?d.recall:[]){
   const key='index:'+r?.id
   if(!Number.isSafeInteger(r?.id)||seen.has(key))continue
   seen.add(key)
   out.push({key,kind:String(r.kind??''),title:String(r.title??''),at:String(r.at??'')})
  }
 }
 return out
}
export function refsPanelHtml(){
 const rows=refUi.refs.map(r=>{
  const off=refUi.excluded.has(r.key)
  const kind=r.kind==='summary'?t('refs.summary'):r.kind==='said'?t('refs.said'):t('refs.index',{kind:r.kind})
  const meta=r.kind==='summary'?t('refs.covered',{n:r.covered}):String(r.at).slice(0,16).replace('T',' ')
  return '<li class="refs-item'+(off?' refs-off':'')+'"><span class="refs-kind">'+escape(kind)+'</span>'+
   '<span class="refs-title">'+escape(r.title||t('refs.untitled'))+'</span>'+
   '<span class="refs-meta">'+escape(meta)+'</span>'+
   '<button type="button" class="refs-drop" data-go="'+(off?'refsKeep':'refsDrop')+'" data-id="'+escape(r.key)+'">'+escape(t(off?'refs.keep':'refs.drop'))+'</button></li>'
 })
 return '<ul class="refs-panel" id="refs-panel">'+rows.join('')+'</ul>'
}
export function refsPillHtml(){
 const refs=refUi.refs
 if(!refs.length)return ''
 const used=refs.filter(r=>!refUi.excluded.has(r.key)).length
 return '<button type="button" class="refs-toggle" data-go="refsToggle" aria-expanded="'+(refUi.open?'true':'false')+'" aria-controls="refs-panel">'+escape(t('refs.label',{n:used}))+'</button>'+(refUi.open?refsPanelHtml():'')
}
function paintRefs(){
 const slot=$('refs-pill-slot')
 if(!slot)return
 const html=refsPillHtml()
 if(slot.dataset.sig===html)return
 slot.dataset.sig=html
 slot.innerHTML=html
}
let runTimer
// 助手打开了网页：把右边的面板亮出来。每次只亮一回，用户收起后不再弹；翻旧对话时不弹。
let pageShown=''
function noticePage(chat,run,events,ended){
 const e=events?.findLast?.(x=>x.type==='page_shown');if(!e||chat!==state.thread?.id)return
 const key=run+':'+(e.seq??0);if(pageShown===key||ended&&Date.now()-ended>15000)return
 pageShown=key;showWeb()
}
export function runStepText(e){
 if(e?.type==='tool_started'&&['write_file','edit_file','move_file','delete_file'].includes(e.data?.name))return t('run.'+e.data.name,{what:oneLine(String(e.data.args?.path??e.data.args?.from??''),80)})
 const a=e?.data?.args||{},q=s=>oneLine(String(s??''),80)
 if(e?.type==='tool_started'){
  const k={read_file:['run.read',a.path],list_files:['run.list',a.path==='.'?'':a.path],search_files:['run.find',a.query],web_search:['run.web',a.query],open_page:['run.page',a.url],local_files:{find:['run.find',a.query],search:['run.find',a.query],read:['run.read',baseName(a.path)],list:['run.list',baseName(a.path)],work_in:['run.workIn',baseName(a.path)]}[a.action]}[e.data?.name]
  if(e.data?.name==='delegate_tasks')return t('run.delegate_tasks')
  if(k)return t(k[0],{what:q(k[1])}).trim()
  // 内部工具名不给用户看：说清在做什么；接入的外部服务照实写它的名字。
  const name=String(e.data?.name??''),known='run.do.'+(/^desktop_/.test(name)?'computer':name),said=t(known,{what:q(a.command?[a.command,...(Array.isArray(a.args)?a.args:[])].join(' '):a.url)})
  return said===known?t('run.tool',{what:q(name.replace(/^mcp__/,'').replace(/_+/g,' '))}):said
 }
 if(e?.type==='tool_result'&&e.data?.ok&&e.data.fresh===false)return t('run.stale')
 if((e?.type==='tool_result'||e?.type==='tool_rejected')&&!e.data?.ok)return t('run.failed',{reason:botLabel('run.code.',e.data?.code)})
 if(e?.type==='team_started')return t('team.started',{helper:q(e.data?.helper),what:q(e.data?.title)})
 if(e?.type==='team_finished')return t(e.data?.ok?'team.finished':'team.failed',{helper:q(e.data?.helper),what:q(e.data?.title)})
 if(e?.type==='egress_decision'&&e.data?.decision==='allow')return t('egress.sent')
 if(e?.type==='tools_unsupported')return t('run.unsupported')
 if(e?.type==='model_timeout')return t('run.model_timeout')
 return ''
}
// 任务清单是宿主事实：模型整份重写，界面只显示宿主保存的那一份。
// 进行中的 run 允许用户勾选（走真实的 todoToggle）；已结束的 run 只读展示，不提供动作。
export function todoListHtml(items,{run=null,live=false}={}){
 const list=Array.isArray(items)?items.filter(x=>x&&typeof x.title==='string'&&x.title.trim()!==''):[]
 if(!list.length)return ''
 const done=list.filter(x=>x.status==='completed').length
 const rows=list.map((x,i)=>{
  const cls='todo-item todo-'+(x.status==='completed'?'done':x.status==='in_progress'?'active':'pending')
  const mark=x.status==='completed'?'☑':x.status==='in_progress'?'▸':'☐'
  const text=mark+' '+escape(x.title)
  return live?'<li class="'+cls+'"><button type="button" data-go="todoToggle" data-id="'+escape(String(run)+':'+i)+'" aria-pressed="'+(x.status==='completed'?'true':'false')+'">'+text+'</button></li>':'<li class="'+cls+'">'+text+'</li>'
 }).join('')
 return '<div class="run-todo" data-role="todo"><small>'+escape(t('todo.progress',{done,total:list.length}))+'</small><ul>'+rows+'</ul></div>'
}
export function runCardHtml(run,events=[],{live=false,commandAsk=null,todo=[]}={}){
 const copy=['failed','interrupted'].includes(run?.status)?btn('runCase',t('run.copyCase'),'','small',run.id,t('run.copyCaseHint')):''
 // 清单另外单独列出，步骤里不再重复“在列步骤”。
 const steps=stepsOf(live||!todo?.length?events:events.filter(e=>e?.data?.name!=='todo_write'),runStepText),src=Array.isArray(run?.sources)?run.sources:[]
 const link=s=>/^https?:\/\//i.test(s)?'<a href="'+escape(s)+'" target="_blank" rel="noopener noreferrer">'+escape(s)+'</a>':'<code>'+escape(s)+'</code>'
  if(live){
   if(commandAsk)return commandAskHtml(commandAsk,run)
   const last=events.at(-1)?.type,ask=last==='egress_request'?events.at(-1).data:null
  // 要发出的原文、去向和为什么问，全部列出后才让用户决定。
  if(ask)return '<div class="run-ask" role="alertdialog" aria-label="'+escape(t(ask.destination==='page'?'egress.titlePage':'egress.title'))+'"><strong>'+escape(t(ask.destination==='page'?'egress.titlePage':'egress.title'))+'</strong><blockquote>'+escape(ask.query)+'</blockquote><small>'+escape(t('egress.why',{why:(ask.materials||[]).map(m=>botLabel('egress.material.',m)).join(t('egress.join'))}))+'</small><div>'+btn('webAllow',t('egress.allow'),'','primary small',run.id)+(events.at(-1).data.destination==='page'?'':btn('webAlways',t('egress.always'),'','small',run.id))+btn('webDeny',t('egress.deny'),'','small',run.id)+'</div></div>'
  // 只留眼下这一步；做完的步骤在回答下面可以展开看。
  const step=steps.findLast(s=>s.kind!=='backup')??steps.at(-1),now=step?icon(step.icon)+'<p class="run-now">'+escape(step.note||step.text)+'</p>'+(step.box?'<span class="sandbox-mark">'+escape(t('sandbox.label'))+'</span>':''):''
  const crew=crewOf(events),checks=reviewsOf(events).slice(-3)
  const stepBlock=steps.length>1?'<details class="run-card"><summary class="run-line">'+now+'<i>'+steps.length+'</i></summary>'+stepsHtml(steps)+'</details>':step?.kind==='backup'?stepsHtml(steps):step?'<div class="run-line">'+now+'</div>':''
  return step||crew.length||checks.length||todo?.length?'<div class="run-live" aria-live="polite" data-busy="'+(last==='tool_started')+'">'+stepBlock+crewHtml(crew,{live:true})+reviewsHtml(checks,{live:true})+todoListHtml(todo,{run:run?.id,live:true})+'</div>':''
 }
 const why=['steps','time','tokens','no_progress','tools_unsupported','interrupted','canceled'].includes(run?.reason)?'<p>'+escape(t('run.why.'+run.reason+(run.status==='failed'&&['time','tokens'].includes(run.reason)?'_failed':'')))+'</p>':''
 // 本机助手只看得到启动与结束：照实写明，不列它内部的步骤。
 if(run?.visibility==='boundary_only'){
  if(['running','queued'].includes(run.status))return ''
  const ended=events.findLast?.(e=>e.type==='executor_ended')?.data,secs=run.ended?Math.max(1,Math.round((run.ended-run.started)/1000)):0,idle=run.reason==='not_started'||ended?.phase==='not_started'
  return '<details class="run-card" data-run-card="'+escape(run.id)+'"><summary>'+escape(t(run.status==='completed'?'run.agentDone':idle?'run.agentIdle':'run.agentFailed',{agent:assistantLabel(run.executor),time:durationText(secs*1000)}))+'</summary>'+
   (idle?'<small>'+escape(t('run.why.not_started'))+'</small>':why+'<small>'+escape(t('run.boundary'))+'</small>')+copy+'</details>'
 }
 if(!run?.steps&&!why&&!steps.length)return ''
 return '<details class="run-card" data-run-card="'+escape(run.id)+'"><summary>'+escape(t(src.length?'run.summary':'run.steps',{steps:run.steps||steps.length,sources:src.length})+(run.ended>run.started?' · '+t('run.took',{time:durationText(run.ended-run.started)}):''))+'</summary>'+why+
  crewHtml(crewOf(events))+reviewsHtml(reviewsOf(events))+(steps.length?stepsHtml(steps):run.steps?'<small>'+escape(t('common.loading'))+'</small>':'')+
  todoListHtml(todo,{run:run?.id,live:false})+
  (src.length?'<p>'+escape(t('run.sources'))+'</p><ul>'+src.map(s=>'<li>'+link(s)+'</li>').join('')+'</ul>':'')+'<small>'+escape(t('run.unverified'))+'</small>'+copy+'</details>'
}
// 待批准的命令：程序和参数原样列出，由用户决定只允许一次还是永久允许。
export function commandAskHtml(ask,run){
 // 已连接服务里会改动外部内容的动作：写明哪个服务、什么动作、带什么内容。
 if(ask?.kind==='tool')return '<div class="run-ask" role="alertdialog" aria-label="'+escape(t('connect.consent.title',{name:ask.program}))+'"><strong>'+escape(t('connect.consent.title',{name:ask.program}))+'</strong><blockquote><code>'+escape((ask.args||[]).join(' '))+'</code><pre>'+escape(ask.detail||'')+'</pre></blockquote><div>'+btn('commandAllow',t('cmd.ask.allow'),'','primary small',run?.id)+btn('commandAlways',t('connect.consent.always'),'','small',run?.id)+btn('commandDeny',t('cmd.ask.deny'),'','small',run?.id)+'</div></div>'
 // 主 Agent 要动应用或电脑：说清动什么、动哪里；只此一次的不给“以后都允许”。
 if(ask?.kind==='host'){
  const k='host.ask.'+String(ask.program??'').toLowerCase(),title=t(k)===k?String(ask.program??''):t(k),what=(ask.args||[]).filter(Boolean).join(' ')
  return '<div class="run-ask" role="alertdialog" aria-label="'+escape(title)+'"><strong>'+escape(title)+'</strong>'+(what||ask.detail?'<blockquote>'+(what?'<code>'+escape(what)+'</code>':'')+(ask.detail?'<pre>'+escape(ask.detail)+'</pre>':'')+'</blockquote>':'')+'<div>'+btn('commandAllow',t('cmd.ask.allow'),'','primary small',run?.id)+(ask.once?'':btn('commandAlways',t('connect.consent.always'),'','small',run?.id))+btn('commandDeny',t('cmd.ask.deny'),'','small',run?.id)+'</div></div>'
 }
 const line=[ask?.program,...(Array.isArray(ask?.args)?ask.args:[])].filter(x=>x!=null&&x!=='').join(' ')
 return '<div class="run-ask" role="alertdialog" aria-label="'+escape(t('cmd.ask.title'))+'"><strong>'+escape(t('cmd.ask.title'))+'</strong><blockquote><code>'+escape(line)+'</code></blockquote><small>'+escape(t(ask?.unsaved?'cmd.ask.unsaved':'cmd.ask.why'))+'</small><div>'+btn('commandAllow',t('cmd.ask.allow'),'','primary small',run?.id)+(ask?.unsaved?'':btn('commandAlways',t('cmd.ask.always'),'','small',run?.id))+btn('commandDeny',t('cmd.ask.deny'),'','small',run?.id)+'</div></div>'
}
// 选定文件夹里保存的永久授权：可查看、可逐条撤销、可整类清除。
export function projectPermissionsHtml(info){
 if(!info)return '<p>'+escape(t('projPerm.noFolder'))+'</p>'
 const head='<p><small>'+escape(t('projPerm.path'))+': <code>'+escape(String(info.path??''))+'</code></small></p>'
 const err=info.error?'<p class="danger">'+escape(t('projPerm.error'))+' '+escape(String(info.error))+'</p>':''
 const allow=info.allow??{},caps=Array.isArray(info.caps)?info.caps:[]
 const groups=caps.filter(c=>Array.isArray(allow[c])&&allow[c].length).map(cap=>
  '<h4>'+escape(t('projPerm.cap.'+cap))+'</h4><ul>'+allow[cap].map(k=>'<li><code>'+escape(String(k))+'</code> <button type="button" data-go="permissionRevoke" data-id="'+escape(cap+'|'+k)+'" class="small">'+escape(t('projPerm.revoke'))+'</button></li>').join('')+'</ul>'+
  '<button type="button" data-go="permissionClear" data-id="'+escape(cap)+'" class="small">'+escape(t('projPerm.clear'))+'</button>').join('')
 return head+err+(groups||'<p>'+escape(t('projPerm.none'))+'</p>')
}
// 对话里备好的文件改动：先让用户看到完整差异，再点一次写入。
export function diffFilesHtml(files=[],key=''){
 return files.map(f=>'<details class="bot-crew-diff" data-bot-details="diff-'+escape(key+'-'+f.path)+'"'+(files.length<=3&&!(f.kind==='added'&&!f.auto&&canPreview(f.path))?' open':'')+'><summary><code>'+escape(f.path)+'</code> · '+escape(botLabel('bot.crew.kind.',f.kind))+'</summary>'+
  (f.auto?'<p class="danger">'+escape(t('bot.crew.autoFile'))+'</p>':'')+
  (f.binary?'<p>'+escape(t('bot.crew.binary',{before:f.before,after:f.after}))+'</p>':'<pre>'+String(f.text||'').split('\n').map(l=>'<span class="'+(l[0]==='+'?'add':l[0]==='-'?'del':l.startsWith('@@')?'hunk':'')+'">'+escape(l)+'</span>').join('\n')+'</pre>')+
  (f.truncated?'<p class="danger">'+escape(t('bot.crew.diffCut'))+'</p>':'')+'</details>').join('')
}
// 独立复核的结果段：结论和每一条意见都只是模型给出的文字，一律当文本渲染。
export function editsReviewHtml(rev){
  if(!rev)return ''
  if(rev.running)return '<p class="edits-review" role="status">'+escape(t('edits.review.running'))+'</p>'
  if(!rev.ok)return '<p class="edits-review danger" role="alert">'+escape(t('edits.review.failed',{reason:rev.reason||''}))+'</p>'
  const findings=(rev.review?.findings||[]).map(f=>'<br><code>'+escape(f.path)+'</code> '+escape(f.issue)+' · '+escape(f.severity)).join('')
  return '<p class="edits-review" role="status">'+escape(t('edits.review.'+(rev.review?.verdict==='concerns'?'concerns':'ok'),{summary:rev.review?.summary||''}))+findings+'</p>'
}
export function editsCardHtml(run,diff=null){
 const e=run?.edits,state=e?.state,count=e?.files?.length||0
 if(!e||!['pending','merged','interrupted'].includes(state)||!count)return ''
 const ready=diff&&!diff.error&&diff.complete
 // 高敏感路径（CI、锁文件、权限、构建配置）只提醒，不拦下：决定权仍在看过完整差异的用户手里。
 const risky=diff&&Array.isArray(diff.risky)?diff.risky:[]
 // 独立复核的意见只是参考：先看清楚再点保存，复核不会代替你的决定。
 const rev=runInfo.reviews?.get(run.id)
 const revHtml=editsReviewHtml(rev)
 return '<section class="edits-card" data-edits="'+escape(state)+'"><strong>'+escape(t('edits.'+state,{count}))+'</strong>'+
  (state==='pending'?(risky.length?'<p class="danger" role="alert">'+escape(t('edits.risky',{paths:risky.join(t('conn.sep'))}))+'</p>':'')+(diff?.error?'<small class="danger" role="alert">'+escape(diff.error)+'</small>':diff?diffFilesHtml(diff.files,'run-'+run.id):'<small>'+escape(t('common.loading'))+'</small>'):'<small>'+fileNamesHtml(e.files.slice(0,8),run.id)+'</small>')+
  revHtml+
  '<div>'+(state==='pending'?btn('editsApply',t('edits.apply'),'','primary small'+(ready?'':' is-off'),run.id)+btn('editsReview',t('edits.review'),'','small'+(rev?.running?' is-off':''),run.id,t('edits.review.hint'))+btn('editsDiscard',t('edits.discard'),'','small',run.id):btn('editsUndo',t('edits.undo'),'','small',run.id))+'</div></section>'
}
async function loadEdits(run){
 const chat=state.thread?.id
 if(!runInfo.diffs)runInfo.diffs=new Map()
 if(run?.edits?.state!=='pending'||runInfo.diffs.has(run.id)||chat==null)return
 runInfo.diffs.set(run.id,null)
 try{runInfo.diffs.set(run.id,await rpc({op:'editsDiff',chat,run:run.id}))}catch(e){runInfo.diffs.set(run.id,{error:e.message})}
 if(state.thread?.id===chat)decorateRuns()
}
// 重试没有用、换个助手才能继续的失败：直接给出更换按钮。
// 网站要求登录或验证时，回答下面直接给出按钮；让用户自己在窗口里完成。
export function signInHtml(events=[]){
 const url=events.findLast?.(e=>e.type==='tool_result'&&e.data?.url)?.data.url;let host='';try{host=new URL(url).host}catch{}
 return host?'<div class="run-signin">'+btn('webSignIn',t('signin.forHost',{host}),'','small',escape(url))+'</div>':''
}
// 决定一个 run 的事件要不要读：有工具步骤的照旧；最新一条消息的 run 即使没有步骤也要读，
// 因为“已参考 N 条”来自它的 context_refs 事件，跟它有没有工具步骤无关。
export function wantsRunEvents(run,isLatest){
 return !!run&&(!!run.steps||isLatest===true)
}
function loadLastEvents(run,isLatest=false){
 if(!wantsRunEvents(run,isLatest)||runInfo.events.has(run.id))return
 runInfo.events.set(run.id,[]);rpc({op:'chatRuns',chat:state.thread?.id,run:run.id}).then(x=>{runInfo.events.set(run.id,x?.events||[]);noticePage(runInfo.chat,run.id,x?.events,run.ended||1);runInfo.todo.set(run.id,Array.isArray(x?.todo)?x.todo:[]);if(runInfo.chat===state.thread?.id&&run.id>=refUi.runId){refUi.runId=run.id;refUi.refs=collectRefs(x?.events);paintRefs()}decorateRuns()}).catch(()=>{})
}
// ===== 对话里交代下去的事：回复下面给一张卡片，可以暂停、修改、删除或先试一次 =====
export function messageCards(m){
 try{const list=JSON.parse(m?.cards||'[]');return Array.isArray(list)?list:[]}catch{return []}
}
const workBtn=(act,card,label,cls='')=>'<button type="button" class="small '+cls+'" data-work="'+act+'" data-kind="'+escape(card.kind)+'" data-id="'+escape(card.id)+'">'+escape(label)+'</button>'
export function workCardHtml(card,live){
 if(card.kind==='connect')return connectCardHtml(live)
 const gone=!live||live.gone,title=String(live?.label||live?.title||card.title||'')
 const kind=['schedule','long_task','work_item'].includes(card.kind)?card.kind:'schedule'
 const head=state=>'<header>'+icon(kind==='work_item'?'board':'clock')+'<div><small>'+escape(t('work.kind.'+kind))+'</small><strong>'+escape(title)+'</strong></div><b class="work-state '+state[0]+'">'+escape(state[1])+'</b></header>'
 if(gone)return '<section class="work-card gone">'+head(['off',t('work.gone')])+'</section>'
 if(kind==='schedule'){
  const on=live.enabled&&!live.botPaused,when=live.description||live.rule
  const state=live.waiting?['wait',t('work.queued')]:on?['ok',t('work.on')]:['off',t(live.enabled||live.nextAt||!live.lastAt?'work.paused':'work.finished')]
  return '<section class="work-card">'+head(state)+'<p>'+escape(when)+(on&&live.nextAt?' · '+escape(t('work.next',{time:botTime(live.nextAt)})):'')+'</p>'+
   (live.brief?'<details><summary>'+escape(t('work.brief'))+'</summary><p class="work-brief">'+escape(live.brief)+'</p></details>':'')+
   (live.needsAccess?'<div class="work-access"><span>'+escape(t('work.access',{folder:live.folder}))+'</span>'+workBtn('allow',card,t('work.allow'),'primary')+'</div>':'')+
   '<footer>'+workBtn('edit',card,t('work.edit'))+workBtn(live.enabled?'pause':'resume',card,t(live.enabled?'work.pause':'work.resume'))+workBtn('try',card,t('work.try'))+
   (String(live.bot)===String(state_thread())?'':workBtn('open',card,t('work.open',{name:live.botName})))+workBtn('delete',card,t('common.delete'),'danger')+'</footer></section>'
 }
 if(kind==='long_task'){
  const st=String(live.status),tone=st==='active'?'ok':st==='blocked'?'wait':'off'
  return '<section class="work-card">'+head([tone,t('perm.status.'+st)])+'<p>'+escape(live.max_steps?t('work.steps',{done:live.steps,total:live.max_steps}):t('work.stepsOpen',{done:live.steps}))+(st==='blocked'&&permanentReason(live)?' · '+escape(permanentReason(live)):'')+'</p><footer>'+
   (st==='active'?workBtn('pause',card,t('work.pause')):st==='paused'||st==='blocked'?workBtn('resume',card,t('work.resume')):'')+(st==='stopped'||st==='done'?'':workBtn('delete',card,t('perm.stop'),'danger'))+'</footer></section>'
 }
 return '<section class="work-card">'+head([live.status==='done'?'ok':'off',botItemStatusLabel(live.status)])+'<footer>'+workBtn('open',card,t('work.openItem'))+'</footer></section>'
}
const state_thread=()=>state.thread?.id
// 随消息发出的图片，看到这条消息时才取。
const sentImages=new Map()
function paintSentImages(log){
 for(const m of state.messages||[]){
  if(!m.images)continue
  const el=log.querySelector('article.msg[data-msg="'+m.id+'"]');if(!el||el.querySelector(':scope>.sent-images'))continue
  if(!sentImages.has(m.id)){sentImages.set(m.id,null);if(sentImages.size>60)sentImages.delete(sentImages.keys().next().value);rpc(payload('messageImages',{message:m.id})).then(r=>{sentImages.set(m.id,r);decorateWork()}).catch(()=>{})}
  const list=sentImages.get(m.id);if(!list?.length)continue
  const box=document.createElement('div');box.className='sent-images'
  box.innerHTML=list.map(x=>'<img alt="'+escape(x.name)+'" title="'+escape(x.name)+'" src="data:'+escape(x.mime)+';base64,'+escape(x.data)+'">').join('')
  // 图片会把内容撑高：原本停在最下面的，仍停在最下面。
  const down=()=>{log.scrollTop=log.scrollHeight},follow=log.scrollHeight-log.clientHeight-log.scrollTop<40
  el.prepend(box)
  if(follow){down();for(const img of box.children)img.onload=down}
 }
}
function decorateWork(){
 const log=$('log');if(!log?.querySelectorAll)return
 paintSentImages(log);paintToc()
 const byId=new Map((state.messages||[]).filter(m=>m.cards).map(m=>[String(m.id),m]))
 for(const el of log.querySelectorAll('article.msg[data-msg]')){
  const m=byId.get(String(el.dataset.msg)),old=el.querySelector(':scope>.work-slot')
  const html=m?messageCards(m).map(c=>workCardHtml(c,state.cards?.[c.kind+':'+c.id])).join(''):''
  if(!html){old?.remove();continue}
  if(old?._html===html)continue
  const slot=document.createElement('div');slot.className='work-slot';slot.innerHTML=html;slot._html=html
  bindConnectForms(slot)
  if(old)old.replaceWith(slot);else el.append(slot)
 }
}
// ===== 接入外部服务：表单提交直达本机后端；接通后替用户说一句“接好了”，让助手接着做 =====
const cardOf=id=>state.cards?.['connect:'+id]??(capsUi.card?.id===id?capsUi.card:null)
function bindConnectForms(root){for(const f of root.querySelectorAll?.('[data-connect-form]')??[])f._card=cardOf(Number(f.dataset.connectForm))}
const connectUi=createConnectUi({rpc,
 refresh:async id=>{
  if(capsUi.card?.id===id){capsUi.card=await rpc({op:'connectCard',id});if(capsUi.card.status==='canceled')capsUi.card=null;if(capsUi.tab!=='skills')await capsLoadTab(capsUi.tab).catch(()=>{});capsPaint();return}
  const update=await rpc({op:'connectCard',id});if(state.cards)state.cards['connect:'+id]=update
  decorateWork()
 },
 onDone:async(r,id)=>{
  const card=cardOf(id),name=connectTitle(card)||r.title
  tell(t('connect.doneToast',{name,count:r.tools}))
  if(capsUi.card?.id===id){capsUi.card=null;capsPaint();return}
  // 只有停在同一个对话、助手空闲时才继续；否则留给用户自己决定。
  const draft=$('draft')
  if(!state.cards?.['connect:'+id]||pending()||busy||!draft||draft.value.trim())return
  draft.value=t('connect.continue',{name});draft.dispatchEvent(new Event('input',{bubbles:true}))
  await perform('save')
 }})
async function workAct(el){
 const {work:act,kind}=el.dataset,id=Number(el.dataset.id),live=state.cards?.[kind+':'+id]
 if(!live||live.gone)return
 if(act==='edit')return insertIntoDraft(t('bot.schedEditDraft',{name:live.label||live.description}))
 if(act==='open'){return botUi.go(live.bot,kind==='work_item'?'tasks':'chat')}
 if(act==='delete'&&!await askConfirm(t(kind==='schedule'?'work.deleteTitle':'work.stopTitle'),t(kind==='schedule'?'work.deleteBody':'work.stopBody',{name:live.label||live.title}),t(kind==='schedule'?'common.delete':'perm.stop')))return
 el.disabled=true
 try{
  if(act==='try'){await rpc({op:'botScheduleRun',id});tell(t('work.tryDone',{name:live.botName}))}
  else if(act==='allow')await rpc({op:'botUpdate',id:live.bot,allow:true})
  else if(kind==='schedule')await rpc(act==='delete'?{op:'botScheduleRemove',id}:{op:'botScheduleUpdate',id,enabled:act==='resume'})
  else await rpc({op:act==='delete'?'permanentStop':act==='pause'?'permanentPause':'permanentResume',job:id})
  await refresh();decorateWork()
 }catch(e){fail(e)}finally{el.disabled=false}
}
// 没有得到回答的那句话：写明原因，换个助手就能接着答，不用重新打字。
// 上次断掉前已经动过手：按钮写明是接着做，不是从头来。
const wasCut=m=>{const run=m.role==='error'&&runInfo.byMsg.get(String(m.id));return !!run&&['failed','interrupted','canceled'].includes(run.status)&&(run.steps>1||(runInfo.events.get(run.id)||[]).some(e=>e.type==='tool_result'||e.type==='command_finished'))}
function resendHtml(m){
 const th=state.thread,from=unansweredId(state.messages)
 if(from==null||pending()||!th||th.archived||internalRequest(state.messages.find(x=>x.id===from)?.body))return ''
 const why=m.role==='user'?'<p>'+escape(t('resend.local'))+'</p>':''
 const cut=wasCut(m),label=cut?'resend.continue':m.role==='user'?'resend.now':'resend.again',hint=cut?t('resend.continueHint'):''
 if(th.kind==='bot')return why+'<div class="resend">'+btn('resend',t(label),'retry','primary small','bot',hint)+(needsOtherAssistant(m.body)?botBtn('edit',t('run.switchBot'),th.id,'small'):'')+'</div>'
 const can=agents.filter(a=>!blockedAgent(a)),spent=m.role==='error'&&needsOtherAssistant(m.body)
 const again=!spent&&can.find(a=>a.id===selected),others=can.filter(a=>a.id!==selected)
 return why+'<div class="resend">'+(again?btn('resend',t(label),'retry','primary small',escape(again.id),hint||assistantLabel(again.id)):'')+
  (others.length?'<details class="bot-menu pick-menu"><summary>'+icon('team')+escape(t('resend.other'))+'</summary><div class="bot-menu-list">'+others.map(a=>agentItem('resend',a)).join('')+'</div></details>':'')+
  (again||others.length?'':btn('switchAgent',t('run.switch'),'team','primary small'))+'</div>'
}
// 任务清单贴在输入框上沿，只在助手干活时出现，点标题收起。
let todoOpen=true
function paintTodo(){
 const slot=$('todo-dock');if(!slot)return false
 const id=runInfo.active,list=pending()&&id?(runInfo.todo.get(id)||[]):[],now=list.find(x=>x?.status==='in_progress')?.title||''
 const html=list.length?'<details class="todo-card"'+(todoOpen?' open':'')+'><summary>'+icon('list2')+escape(t('todo.progress',{done:list.filter(x=>x?.status==='completed').length,total:list.length}))+(now?'<span>'+escape(now)+'</span>':'')+'</summary>'+todoListHtml(list,{run:id,live:true})+'</details>':''
 if(slot._html!==html){slot._html=html;slot.innerHTML=html;const d=slot.querySelector('details');if(d)d.ontoggle=()=>{todoOpen=d.open;slot._html=null}}
 return true
}
// ===== 做出的文件：回答下面一张卡片，点开在右边看成品 =====
const madeUi={lists:new Map(),view:null,seq:0}
const madeWhy=code=>{const k='made.code.'+code,s=t(k);return s===k?t('made.code.other'):s}
const madeScope=()=>({chat:state.thread?.id,project:solo()?null:state.current?.id})
// 写入或撤销之后要重新取一次。
const madeKey=run=>run?.id+':'+(run?.edits?.state??'')
function loadMade(run){
 const key=madeKey(run);if(!run?.ended||madeUi.lists.has(key))return
 madeUi.lists.set(key,null)
 rpc({op:'madeList',...madeScope(),run:run.id}).then(r=>{madeUi.lists.set(key,r);if(r?.files?.length)decorateRuns()}).catch(()=>{})
}
const madeRun=run=>Number(run)||null
async function madeAct(el){
 let {made:act}=el.dataset;const {run,path,dir}=el.dataset,v=madeUi.view
 // 右边能看的在右边看；Word、表格、PDF、音视频和文件夹交给电脑上的默认程序。
 if(act==='open'&&(dir||!canRead(path)))act='launch'
 if(act==='reveal'||act==='launch'){
  const r=await rpc({op:act==='launch'?'madeOpen':'madeReveal',...madeScope(),run:madeRun(run),path})
  tell(r.ok?t(act==='launch'?'made.opened':'made.revealed',{name:path.split(/[\\/]/).filter(Boolean).pop()}):madeWhy(r.code));return
 }
 if(act==='open')madeUi.view={...madeScope(),run,path,tab:'result',external:false}
 else if(!v)return
 else if(act==='external')v.external=true
 else if(act==='result'||act==='source')v.tab=act
 dockFrame();dockView='preview';syncDock();await paintPreview()
}
async function paintPreview(){
 const v=madeUi.view,box=$('preview-mount'),ticket=++madeUi.seq;if(!v||!box)return
 const scope={chat:v.chat,project:v.project,path:v.path,run:madeRun(v.run)},page=fileKind(v.path).kind==='page'
 const file=await rpc({op:'madeRead',...scope}).catch(e=>({ok:false,code:e.message}))
 const at=page&&v.tab==='result'?await rpc({op:'madeView',...scope,external:v.external}).catch(e=>({ok:false,code:e.message})):null
 if(ticket!==madeUi.seq||madeUi.view!==v)return
 v.outside=page&&usesOutside(String(file.content??''))
 box.innerHTML=previewHtml(v)
 const body=box.querySelector('[data-preview-body]')
 if(at?.ok){
  // 做出来的网页关在沙箱里显示：能动，但碰不到 Pharness 和网络。
  const f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');f.title=v.path;f.src=inApp?at.url:at.path;body.append(f)
 }else if(at||!file.ok)body.innerHTML='<p class="cn-empty">'+escape(madeWhy((at??file).code))+'</p>'
 else if(file.image)body.innerHTML='<img alt="" src="'+escape(file.image)+'">'
 else if(v.tab==='result'&&/\.svg$/i.test(v.path))body.innerHTML='<img alt="" src="data:image/svg+xml;charset=utf-8,'+encodeURIComponent(file.content.toWellFormed())+'">'
 else if(v.tab==='result'&&/\.(md|markdown)$/i.test(v.path)){body.innerHTML='<div class="pv-doc">'+replyBody(file.content)+'</div>';linkIn(body.firstChild,{run:v.run,from:v.path}).catch(()=>{})}
 else body.innerHTML='<pre>'+escape(file.content)+'</pre>'
}
// 对话和预览里提到的本机文件：后台确认存在的才能点。
function linkIn(el,{run='',from='',files=[]}={}){
 const scope={...madeScope(),run:madeRun(run)}
 return linkFiles(el,{run,from,files,hint:t('made.openHint'),check:async refs=>(await rpc({op:'madeRefs',...scope,refs,from})).found||[],
  image:async path=>(await rpc({op:'madeRead',...scope,path}).catch(()=>null))?.image||''})
}
// 只处理看得到的消息：翻到旧消息时再去查，长对话打开不会变慢。
const nearMsgs=new Set(),nearWatch=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(list=>{
 let fresh=false
 for(const x of list)if(x.isIntersecting&&!nearMsgs.has(x.target.dataset.msg)){nearMsgs.add(x.target.dataset.msg);fresh=true}
 if(fresh)decorateRuns()
})
function linkMessage(el,run){
 const body=el.querySelector(':scope>.msg-body');if(!body||el.classList.contains('waiting'))return
 const made=run&&madeUi.lists.get(madeKey(run)),key=(run?madeKey(run):'')+'|'+(made?.files?.length??'')
 if(body._linked===key)return
 body._linked=key;linkIn(body,{run:run?.id??'',files:made?.files}).catch(()=>{body._linked=null})
}
// 过程卡片是后补的，会把内容撑高：原本停在最下面的，补完仍停在最下面。
function decorateRuns(){
 const log=$('log'),follow=log&&log.scrollHeight-log.clientHeight-log.scrollTop<40
 paintRuns()
 if(follow)log.scrollTop=log.scrollHeight
}
function paintRuns(){
 const log=$('log');if(!log?.querySelectorAll||runInfo.chat!==state.thread?.id)return
 const withRun=[...log.querySelectorAll('article.msg[data-msg]')].filter(el=>runInfo.byMsg.has(String(el.dataset.msg)))
 const lastRunMsg=withRun[withRun.length-1],docked=paintTodo()
 for(const el of log.querySelectorAll('article.msg[data-msg]')){
  if(nearWatch&&!el._near){el._near=true;nearWatch.observe(el)}
  const run=runInfo.byMsg.get(String(el.dataset.msg)),near=nearMsgs.has(el.dataset.msg)||!nearWatch&&withRun.slice(-3).includes(el)
  if(!near&&el!==lastRunMsg)continue
  if(run)loadMade(run);linkMessage(el,run)
 }
 for(const el of log.querySelectorAll('article.msg[data-msg]')){
  const waiting=el.classList.contains('waiting'),run=runInfo.byMsg.get(String(el.dataset.msg)),old=el.querySelector(':scope>.run-slot')
  loadLastEvents(run,el===lastRunMsg)
  const last=el===log.querySelector('article.msg:last-of-type')
  const again=last&&!waiting&&(el.classList.contains('failed')||el.classList.contains('me'))?resendHtml(state.messages.find(m=>String(m.id)===el.dataset.msg)||{}):''
  const html=again+(waiting?(run?runCardHtml(run,runInfo.events.get(run.id)||[],{live:true,commandAsk:runInfo.ask.get(run.id)||null,todo:docked?[]:runInfo.todo.get(run.id)||[]}):''):run?madeHtml(madeUi.lists.get(madeKey(run)),run.id)+(loadEdits(run),el===log.querySelector('article.msg:last-of-type')&&loadLastEvents(run),editsCardHtml(run,runInfo.diffs?.get(run.id)))+(el===log.querySelector('article.msg:last-of-type')?signInHtml(runInfo.events.get(run.id)):'')+runCardHtml(run,runInfo.events.get(run.id)||[],{todo:runInfo.todo.get(run.id)||[]}):'')
  if(!html){old?.remove();continue}
  if(old?._html===html)continue
  const open=!!old?.querySelector('.run-card')?.open,slot=document.createElement('div')
  slot.className='run-slot';slot.innerHTML=html;slot._html=html
  if(open&&slot.querySelector('.run-card'))slot.querySelector('.run-card').open=true
  if(old)old.replaceWith(slot);else el.append(slot)
 }
}
async function loadRuns(){
 const chat=state.thread?.id;if(chat==null)return
 if(runInfo.chat!==chat){runInfo.chat=chat;runInfo.byMsg.clear();runInfo.events.clear();runInfo.todo.clear();runInfo.ask.clear();runInfo.reviews?.clear?.();runInfo.diffs?.clear?.();runInfo.active=null;madeUi.lists.clear();nearMsgs.clear();refUi.chat=chat;refUi.runId=0;refUi.refs=[];refUi.excluded.clear();refUi.open=false}
 const r=await rpc({op:'chatRuns',chat}).catch(()=>null)
 if(!r||state.thread?.id!==chat)return
 for(const x of r.runs||[])if(x.message!=null)runInfo.byMsg.set(String(x.message),x)
 runInfo.active=r.active??null
 // 待批准的命令不进事件，只在这里交给界面；批准后立刻清掉，免得旧卡片一直显示。
 if(r.active){if(r.commandAsk)runInfo.ask.set(r.active,r.commandAsk);else runInfo.ask.delete(r.active)}
 if(r.active&&r.events?.length){
  runInfo.events.set(r.active,r.events);noticePage(chat,r.active,r.events)
  // 正在跑的 run 已经发过 context_refs：界面据此显示“已参考 N 条”，不必等它结束。
  if(r.active>=refUi.runId){refUi.runId=r.active;refUi.refs=collectRefs(r.events);paintRefs()}
 }
 // 任务清单跟 active run 一起回来；历史 run 的清单在展开卡片时再取。
 if(r.active&&Array.isArray(r.todo))runInfo.todo.set(r.active,r.todo)
 decorateRuns();pollRun()
}
// 模型的回复按排版显示；没有任何排版符号的照原样显示。
const replyBody=text=>{const html=replyHtml(text);return html===null?'<div class="msg-body">'+escape(text)+'</div>':'<div class="msg-body md">'+html+'</div>'}
function fillReply(el,text){const html=replyHtml(text);el.classList?.toggle('md',html!==null);el.classList?.add('live');if(html===null)el.textContent=text;else el.innerHTML=html}
function pollRun(fast=false){
 clearTimeout(runTimer)
 if(typeof document==='undefined'||document.hidden||!pending()||state.thread?.id==null)return
 runTimer=setTimeout(async()=>{
  const chat=state.thread?.id,id=runInfo.active
  if(!id)return loadRuns()
  const have=runInfo.events.get(id)||[],r=await rpc({op:'chatRuns',chat,run:id,after:have.at(-1)?.seq||0}).catch(()=>null)
  if(state.thread?.id!==chat)return
  if(r){if(r.commandAsk)runInfo.ask.set(id,r.commandAsk);else runInfo.ask.delete(id)}
  if(r&&Array.isArray(r.todo))runInfo.todo.set(id,r.todo)
  const streaming=typeof r?.streamText==='string'&&r.streamText.length>0
  if(streaming){
   const waitEl=document.querySelector?.('article.msg.waiting .msg-body')
   if(waitEl&&waitEl.streamed!==r.streamText){
    const log=$('log'),follow=log&&log.scrollHeight-log.clientHeight-log.scrollTop<40
    waitEl.streamed=r.streamText;fillReply(waitEl,r.streamText)
    if(follow)log.scrollTop=log.scrollHeight
   }
  }
  if(r?.events?.length){
   const log=$('log'),follow=log&&log.scrollHeight-log.clientHeight-log.scrollTop<40
   runInfo.events.set(id,[...have,...r.events]);noticePage(chat,id,r.events);decorateRuns()
   if(follow)log.scrollTop=log.scrollHeight
  }
  pollRun(streaming)
 },fast?200:500)
}
// 对话切换或消息变化时才重新取；同一画面反复重绘只补装饰。
function syncRuns(){
 const last=state.messages?.at?.(-1),key=[state.thread?.id,last?.id,last?.role].join(':')
 // Bot 回复后可能刚开始分工：立刻取一次，让输入框上方显示出来。
 if(key!==runInfo.key){runInfo.key=key;loadRuns();if(state.thread?.kind==='bot')botUi.reload()}else decorateRuns()
 decorateWork()
 syncDesktopPolling()
}
function messageArticle(m){
 // v0.21 仅追加：已落 DOM 的旧 <article> 不再重画，故新建的 <article> 不随当前时刻（fmt 的分钟）变化；
 // 待定轮次（pending）由后端 2 秒轮询原地替换/移除，不走仅追加，可安全带上当前时刻。
 const roleLabel=r=>r==='user'?t('chat.role.user'):r==='error'?t('chat.role.error'):assistantLabel(r)
 // 应用自己发给总管的请求只作一条小字提示，不显示成用户说的话。
 const note=m?.role==='user'?internalRequest(m.body):''
 if(note)return '<article class="msg note" data-msg="'+escape(m.id)+'"><small>'+escape(t(note))+'</small></article>'
 if(m?.role==='pending')return '<article class="msg ai waiting" data-msg="'+escape(m.id)+'"><div class="msg-body"><span class="think">'+escape(t('chat.thinking'))+'</span></div></article>'
 const bodyText=x=>x.role==='error'?localize(x.body):localizeReplyNotice(x.body)
 return '<article class="msg '+(m.role==='user'?'me':'ai')+(m.role==='error'?' failed':'')+'" data-msg="'+escape(m.id)+'">'+(m.role==='user'?'<div class="msg-body">'+userBodyHtml(m.body)+'</div>':m.role==='error'?'<div class="msg-body">'+escape(bodyText(m))+'</div>':replyBody(bodyText(m)))+
  // 是谁、什么时候和复制，鼠标移到这条消息上才出现。
  '<div class="msg-foot"><small>'+escape(roleLabel(m.role))+' · '+fmt(m.created==null?Date.now():m.created)+'</small>'+btn('copy','','copy','icon',escape(m.id),t('chat.copyMsg'))+'</div></article>'
}
// v0.21 M2b：长对话 DOM 有界化。默认只渲染尾部 CHAT_RENDER_LIMIT 条；短对话逐字不变。
export const CHAT_RENDER_LIMIT=200
export const CHAT_PAGE_SIZE=200
// 计算渲染窗口（纯函数，i18n.test 直接断言）：total<=limit（短对话）→ 全量 [0,total)；
// 长对话默认只保留尾部 limit 条（start 未给）；用户展开过旧页（start 前移）或要定位旧消息（anchor）时保留更早起点。
// earlier=窗口之前还有多少条未渲染；inside=anchor 是否落在窗口内。
export function chatWindowRange(total,limit=CHAT_RENDER_LIMIT,start=undefined,anchor=undefined){
 const n=Number.isInteger(total)?Math.max(0,total):0
 const cap=Number.isInteger(limit)&&limit>0?limit:CHAT_RENDER_LIMIT
 if(n<=cap)return {start:0,end:n,earlier:0,inside:true}
 const tail=Math.max(0,n-cap)
 let s=Number.isInteger(start)?Math.max(0,Math.min(n-1,start)):tail
 if(Number.isInteger(anchor))s=Math.max(0,Math.min(s,anchor,Math.max(0,n-1)))
 return {start:s,end:n,earlier:s,inside:Number.isInteger(anchor)?anchor>=s&&anchor<n:true}
}
// 「加载更早」一页：返回新窗口 start（向前扩一页，最少 0），不改调用方状态。
export function loadEarlierStart(view,pageSize=CHAT_PAGE_SIZE){
 const s=Number.isInteger(view?.start)?Math.max(0,view.start):0
 const p=Number.isInteger(pageSize)&&pageSize>0?pageSize:CHAT_PAGE_SIZE
 return s>0?Math.max(0,s-p):s
}
// 将锚定元素放进视口时的 scrollTop 补偿：追加了 addedHeight 像素的旧内容后，保持原视口内容不动。
// 纯数值：prevScrollTop + addedHeight；负数/非法值视作 0。
export function anchoredScrollTop(prevScrollTop,addedHeight){
 const a=Number.isFinite(addedHeight)?Math.max(0,addedHeight):0
 return (Number.isFinite(prevScrollTop)?Math.max(0,prevScrollTop):0)+a
}
// scrollIntoView 前的必要性判定：元素已完整在视口内则不需要滚动，返回 null；否则返回相对视口的偏移。
export function locateScrollDelta(elTop,elHeight,scrollTop,clientHeight){
 const a=Number.isFinite(elTop)?elTop:0,b=Number.isFinite(elHeight)?Math.max(0,elHeight):0
 const s=Number.isFinite(scrollTop)?scrollTop:0,c=Number.isFinite(clientHeight)?Math.max(0,clientHeight):0
 if(a>=s&&a+b<=s+c)return null
 return a-Math.max(0,(c-b)/2)
}
// 旧消息定位（搜索/分叉/ Bot 运行定位）：在完整 state.messages 内按下标确定目标，算出包含它的最小尾部窗口。
export function locateMessageWindow(list,target,limit=CHAT_RENDER_LIMIT){
 const all=Array.isArray(list)?list:[]
 let idx=-1
 if(target!=null){
  if(typeof target==='number'||typeof target==='string')idx=all.findIndex(m=>String(m?.id)===String(target))
  else idx=all.indexOf(target)
 }
 if(idx<0)return {found:false,index:-1,start:Math.max(0,all.length-Math.max(1,limit|0))}
 const w=chatWindowRange(all.length,limit,undefined,idx)
 return {found:true,index:idx,start:w.start}
}
// 「加载更早」分页栏：earlier=窗口之前尚未渲染的条数；count=本次一页会加载的条数。
export function earlierBarHtml(earlier){
 const page=Math.min(CHAT_PAGE_SIZE,Math.max(0,Number(earlier)||0))
 return '<div class="log-earlier"><button type="button" class="load-earlier" data-go="loadEarlier">'+escape(t('chat.loadEarlier',{count:page}))+'</button></div>'
}
// 长对话渲染壳：`#log` 内固定放「加载更早」分页栏 + 窗口内消息；短对话不输出分页栏（逐字不变）。
export function logInnerHtml(st,messagesHtml=null){
 const all=(st?.messages||[]).map(messageArticle)
 if(!all.length)return '<div class="empty">'+escape(t('chat.emptyLog'))+'</div>'
 const win=chatWindowRange(all.length,CHAT_RENDER_LIMIT,st?.renderStart,st?.renderAnchor)
 const body=messagesHtml!=null?messagesHtml:all.slice(win.start,win.end).join('')
 const page=win.earlier>0?earlierBarHtml(win.earlier):''
 return page+body
}
export function messages(st=state){
 return (st.messages||[]).map(messageArticle).join('')||'<div class="empty">'+escape(t('chat.emptyLog'))+'</div>'
}
// diffkit 内联（与 apps/projects/diffkit.mjs 同算法）：键序无关 FNV-1a 32 位稳定哈希与仅追加判定。
// 只做纯计算，可 node 导出测试；i18n.test 校验两份导出对同一输入的输出一致。
function dkNum(n){if(Number.isNaN(n))return 'NaN';if(n===Infinity)return 'Inf';if(n===-Infinity)return '-Inf';if(Object.is(n,-0))return '0';return String(n)}
function dkSerialize(v,seen){
 if(v===null||v===undefined)return 'null'
 const t=typeof v
 if(t==='string')return JSON.stringify(v)
 if(t==='number')return dkNum(v)
 if(t==='boolean')return v?'true':'false'
 if(t!=='object')throw Error('bad_value')
 if(seen.has(v))throw Error('circular')
 if(Array.isArray(v)){
  if(Object.getPrototypeOf(v)!==Array.prototype)throw Error('bad_value')
  seen.add(v);const parts=[]
  for(let i=0;i<v.length;i++)parts.push(dkSerialize(v[i],seen))
  seen.delete(v);return '['+parts.join(',')+']'
 }
 const proto=Object.getPrototypeOf(v)
 if(!(proto===Object.prototype||proto===null)||Object.getOwnPropertySymbols(v).length>0)throw Error('bad_value')
 seen.add(v);const keys=Object.keys(v).sort(),parts=[]
 for(const k of keys){const x=v[k];if(x===undefined)continue;parts.push(JSON.stringify(k)+':'+dkSerialize(x,seen))}
 seen.delete(v);return '{'+parts.join(',')+'}'
}
export function stableHash(value){
 const bytes=new TextEncoder().encode(dkSerialize(value,new Set()))
 let h=0x811c9dc5
 for(const b of bytes){h^=b;h=Math.imul(h,0x01000193)>>>0}
 return h.toString(16).padStart(8,'0')
}
function dkValidEntry(e){return e!==null&&typeof e==='object'&&!Array.isArray(e)&&Number.isInteger(e.id)&&typeof e.body==='string'&&(e.role===undefined||typeof e.role==='string')}
function dkValidate(list){
 if(!Array.isArray(list))throw Error('bad_input')
 for(const e of list)if(!dkValidEntry(e))throw Error('bad_input')
}
export function appendOnly(prev,next){
 dkValidate(prev);dkValidate(next)
 const no={append:false,newIds:[]}
 if(next.length<=prev.length)return no
 for(let i=0;i<prev.length;i++){
  const a=prev[i],b=next[i]
  if(a.id!==b.id||a.body!==b.body||(a.role??'')!==(b.role??''))return no
 }
 return {append:true,newIds:next.slice(prev.length).map(e=>e.id)}
}
// v0.21 消息区仅追加判定（纯函数，可 node 测试）：上次渲染的消息列表 → 本次响应。
// 三条件：长度增长、末条 id 变化、末条 body 稳定 hash 变化；再由 appendOnly 确认前缀逐条一致。
// 编辑/删除/分叉/归档等任何前缀变化都返回 append:false，由调用方走全量 innerHTML=messages()。
function messageTail(list){
 if(!Array.isArray(list)||!list.length)return null
 const m=list[list.length-1]
 return {id:Number(m?.id??NaN),hash:stableHash(String(m?.body??''))}
}
export function sameJson(a,b){
 try{return stableHash(a)===stableHash(b)}catch{return false}
}
export function appendMessages(prev,next){
 const no={append:false,articles:'',newIds:[]}
 if(!Array.isArray(prev)||!Array.isArray(next)||!prev.length)return no
 const a=messageTail(prev),b=messageTail(next)
 if(!(a&&b&&next.length>prev.length&&Number.isFinite(a.id)&&a.id!==b.id&&a.hash!==b.hash))return no
 // 逐条完整字段比较（id/body/role/created）：任何一条被编辑、created 变化都走全量。
 let r
 try{r=appendOnly(prev.map(m=>({id:Number(m?.id),body:JSON.stringify([m?.role??null,m?.body??null,m?.created??null]),role:'m'})),next.map(m=>({id:Number(m?.id),body:JSON.stringify([m?.role??null,m?.body??null,m?.created??null]),role:'m'})))}catch{return no}
 if(!r.append)return no
 return {append:true,articles:next.slice(prev.length).map(messageArticle).join(''),newIds:r.newIds}
}
// 把仅追加出来的新 <article> 拼到 #log 末尾；失败（无 DOM 方法/异常）返回 false，调用方退回全量。
function messagesAppendDom(log,html){
 if(!log||typeof log.insertAdjacentHTML!=='function')return false
 try{
  // 建议条不是消息：新消息插在它前面，避免被当成下一条。
  const box=log.querySelector?.('#next-ideas')
  if(box&&typeof box.insertAdjacentHTML==='function')box.insertAdjacentHTML('beforebegin',html)
  else log.insertAdjacentHTML('beforeend',html)
  return true
 }catch{return false}
}
function logHtmlOf(st){return (st?.messages||[]).map(messageArticle).join('')||'<div class="empty">'+escape(t('chat.emptyLog'))+'</div>'}
// v0.21 仅追加的文件级纯函数（i18n.test 直接 import 断言）：
// prevLogHtml=上次全量渲染时 #log 内 HTML；prev=上次消息列表；next=本次消息列表。
// 返回 {mode:'same'|'append'|'full', html, articles, newIds}：append 时 html=prevLogHtml+新 <article>，
// 保证与 messages() 全量输出逐字节一致（否则回落 full），且新节点可直接 insertAdjacentHTML('beforeend')。
export function appendLog(prevLogHtml,prev,next){
 const full={mode:'full',html:logHtmlOf({messages:next}),articles:'',newIds:[]}
 if(typeof prevLogHtml!=='string'||!Array.isArray(prev)||!Array.isArray(next))return full
 const html=logHtmlOf({messages:next})
 if(html===prevLogHtml)return {mode:'same',html:prevLogHtml,articles:'',newIds:[]}
 if(!prev.length)return full
 const add=appendMessages(prev,next)
 if(!add.append)return full
 // 前缀逐条一致已由 appendMessages/appendOnly 保证；这里再对齐全量输出，避免任何格式偏差。
 if(prevLogHtml+add.articles!==html)return full
 return {mode:'append',html,articles:add.articles,newIds:add.newIds}
}
// v0.21 M2b：长对话尾部窗口渲染（纯函数，无 DOM）：返回 {mode:'same'|'append'|'full',html,articles,newIds,window}。
// 短对话（<= 上限）沿用 v0.21 appendLog 的逐字节追加；长对话只渲染尾部窗口，新消息追加走 fast path（快路径）。
// start（可选）= 当前 DOM 的首条消息在 prev 里的下标（未展开旧页时为 prev 尾部 cap 条的起点；展开后为 renderStart）。
function winLogHtml(all,from){
 const f=Math.max(0,Math.min(from,all.length))
 const bar=f>0?earlierBarHtml(f):''
 return bar+all.slice(f).map(messageArticle).join('')
}
// v0.21 M2b：长对话窗口渲染的仅追加判定（纯函数，无 DOM）。
// - prevLogHtml/prev = 上次渲染的 #log 内容与完整消息列表；next = 本次完整消息列表。
// - start（可选）= DOM 当前渲染起点在 prev 里的下标（未展开旧页时默认 prev 尾部 cap 条起点；展开后由调用方传入）。
// - 短对话（<= cap）沿用 appendLog（逐字节等于 messages()）；长对话只渲染窗口 [winStart, n)，新消息追加在末尾走快路径。
// - 返回 {mode:'same'|'rebase'|'append'|'full', html, articles, newIds, bar, window:{start,end,earlier,inside}}。
//   追加新消息带来两类窗口变化：
//   - 未展开尾部窗口：窗口左移 delta 条（丢最旧 delta 条），分页栏计数 +delta。'.log-earlier' 文本会变 → mode:'rebase'：
//     调用方原地替换分页栏（bar）并在末尾追加新条（articles）；rebase 前会逐条校验「旧窗口中仍留在新窗口的部分」未被编辑。
//   - 已展开旧页：start 是绝对下标不变，只尾部追加（mode:'append'，articles=新条）。
//   两种快路径都满足 prev 去掉旧分页栏后 + articles === html 的窗口内容。
export function appendLogWindow(prevLogHtml,prev,next,limit=CHAT_RENDER_LIMIT,start=undefined){
 const all=Array.isArray(next)?next:[]
 const cap=Number.isInteger(limit)&&limit>0?limit:CHAT_RENDER_LIMIT
 const prevLen=Array.isArray(prev)?prev.length:0
 const tailStart=Math.max(0,all.length-cap)
 const tailExpected=winLogHtml(all,tailStart)
 const tailBar=tailStart>0?earlierBarHtml(tailStart):''
 const full={mode:'full',html:tailExpected,articles:'',newIds:[],bar:tailBar,removeLeading:0,window:{...chatWindowRange(all.length,cap,undefined)}}
 if(typeof prevLogHtml!=='string'||!Array.isArray(prev))return full
 if(all.length<=cap){const r=appendLog(prevLogHtml,prev,all);return {...r,bar:'',removeLeading:0,window:{...chatWindowRange(all.length,cap,undefined)}}}
 const delta=all.length-prevLen
 if(delta<0||prevLen===0)return full
 const key=m=>JSON.stringify([Number(m?.id),m?.role??null,m?.body??null,m?.created??null])
 const winFor=from=>({start:from,end:all.length,earlier:from,inside:true})
 if(Number.isInteger(start)){
  // 已展开旧页（绝对 start）：窗口起点不变，只在末尾追加 delta 条 → append 快路径（旧分页栏不变）。
  const s=Math.max(0,Math.min(start,prevLen-1))
  const expected=winLogHtml(all,s)
  if(prevLogHtml===expected)return {mode:'same',html:prevLogHtml,articles:'',newIds:[],bar:'',removeLeading:0,window:winFor(s)}
  if(delta<=0)return full
  if(!prev.slice(s).every((m,i)=>key(m)===key(all[s+i])))return full
  const added=all.slice(prevLen).map(messageArticle).join('')
  if(prevLogHtml+added!==expected)return full
  return {mode:'append',html:expected,articles:added,newIds:all.slice(prevLen).map(m=>Number(m?.id)),bar:'',removeLeading:0,window:winFor(s)}
 }
 // 整体同内容 → same（未展开尾部窗口）。
 if(prevLogHtml===tailExpected)return {mode:'same',html:prevLogHtml,articles:'',newIds:[],bar:'',removeLeading:0,window:winFor(tailStart)}
 if(delta<=0||delta>=cap||prevLen<cap)return full
 // 普通尾部窗口（未展开）：旧窗口 [prevLen-cap, prevLen) → 新窗口 [all.length-cap, n)。
 // 旧 DOM 里正文最前 delta 条被移出窗口（removeLeading），中间 keep 条须逐条一致（否则有编辑/删除 → full），
 // 新窗口尾部 delta 条（新消息）追加到末尾；分页栏计数 +delta（bar 替换旧 .log-earlier）。
 const oldEarlier=prevLen-cap
 const keep=cap-delta
 if(keep<=0||!prev.slice(oldEarlier,oldEarlier+keep).every((m,i)=>key(m)===key(all[oldEarlier+i])))return full
 const oldBar=earlierBarHtml(oldEarlier)
 if(!prevLogHtml.startsWith(oldBar))return full
 const oldBody=prevLogHtml.slice(oldBar.length)
 const parts=articlesSplit(oldBody)
 if(parts.length!==cap)return full
 // 追加片段 = 新窗口尾部 delta 条（新消息）；保留的旧正文 = 旧正文去掉前 delta 条。
 const newTail=all.slice(all.length-delta).map(messageArticle).join('')
 if(parts.slice(delta).join('')+newTail!==tailExpected.slice(tailBar.length))return full
 return {mode:'rebase',html:tailExpected,articles:newTail,newIds:all.slice(prevLen).map(m=>Number(m?.id)),bar:tailBar,removeLeading:delta,window:winFor(tailStart)}
}
function articlesSplit(html){
 const out=[];const re=/<article class="msg[^"]*" data-msg="[^"]*">[\s\S]*?<\/article>/g;let m
 while((m=re.exec(html)))out.push(m[0])
 return out
}
// 把 #log 里最前面 n 个 <article> 移除（窗口左移时为防 DOM 无界增长）；返回实际移除数。
export function trimLeadingArticles(log,n){
 if(!log||!(n>0))return 0
 let removed=0
 const list=log.querySelectorAll?.('article.msg')
 if(list&&typeof list.length==='number'){
  for(let i=0;i<list.length&&removed<n;i++){try{list[i].remove()}catch{break}removed++}
  return removed
 }
 return 0
}
// 已渲染窗口的 HTML（全量重建用）：start 为渲染起点（null=尾部上限）；超过上限时在头部带分页栏。
export function windowedLogHtml(st){
 const list=Array.isArray(st?.messages)?st.messages:[]
 const from=renderWindowOf(st)
 return logInnerHtml({messages:list,renderStart:from},list.length>CHAT_RENDER_LIMIT?list.slice(from).map(messageArticle).join(''):null)
}
// 把一页旧消息 prepend 进 #log（分页栏之后）并做 scrollTop 补偿（视口不跳）；返回 {ok,addedHeight}。
// 新增高度 = 插入后 scrollHeight - 插入前 scrollHeight；可注入 measure(log) 读取高度（测试/假节点）。
export function prependLogDom(log,html,measure){
 if(!log||typeof log.insertAdjacentHTML!=='function')return {ok:false,addedHeight:0}
 try{
  const read=typeof measure==='function'?()=>Number(measure(log))||0:()=>Number(log.scrollHeight)||0
  const before=read()
  const top=Number(log.scrollTop)||0
  const bar=log.querySelector?.('.log-earlier')
  if(bar&&typeof bar.insertAdjacentHTML==='function')bar.insertAdjacentHTML('afterend',html)
  else log.insertAdjacentHTML('afterbegin',html)
  const added=Math.max(0,read()-before)
  log.scrollTop=anchoredScrollTop(top,added)
  return {ok:true,addedHeight:added}
 }catch{return {ok:false,addedHeight:0}}
}
// 更新/插入/移除分页栏（earlier=窗口之前还有多少条）；返回 false 表示缺少可用 DOM 方法。
export function syncEarlierBar(log,earlier){
 if(!log)return false
 try{
  const html=earlier>0?earlierBarHtml(earlier):''
  // 先插新栏再移除旧栏：DOM mock 常常没有 outerHTML setter，但真实 DOM 的 insertAdjacentHTML 可靠。
  const old=log.querySelector?.('.log-earlier')
  if(old){
   if(html){
    if(typeof old.insertAdjacentHTML==='function'){old.insertAdjacentHTML('afterend',html);if(typeof old.remove==='function'){old.remove();return true}}
    // 回退：直接换 outerHTML（真实 DOM 或带 setter 的 mock）。
    old.outerHTML=html
    return true
   }
   if(typeof old.remove==='function'){old.remove();return true}
   return false
  }
  if(html){
   const first=log.querySelector?.('article.msg')
   if(first&&typeof first.insertAdjacentHTML==='function')first.insertAdjacentHTML('beforebegin',html)
   else if(typeof log.insertAdjacentHTML==='function')log.insertAdjacentHTML('afterbegin',html)
   else return false
  }
  return true
 }catch{return false}
}
// 定位旧消息并滚动到可见（Bot 运行定位/搜索/分叉）；返回是否定位到。不依赖模块 state，log/st 可注入。
// 注入 log 时直接写 log.innerHTML（不用全局 fullRenderLog，方便纯测试）；真实 UI 的 log 来自文档所以等价。
export function focusMessage(target,{center=false,log=typeof document!=='undefined'?$('log'):null,st=state}={}){
 const list=st?.messages||[]
 if(!log)return false
 const loc=locateMessageWindow(list,target,CHAT_RENDER_LIMIT)
 if(!loc.found){log.scrollTop=log.scrollHeight;return false}
 const cur=renderWindowOf({messages:list,renderStart:renderStart??undefined})
 if(loc.index<cur){
  renderStart=loc.start
  const html=logWinHtml(list,loc.start)
  if(typeof log.innerHTML==='string'){log.innerHTML=html;renderedMessages(list,{querySelector:sel=>sel==='#log'?log:null},loc.start);if(typeof document!=='undefined'&&log===document.getElementById?.('log'))syncNextIdeas()}
 }
 const el=log.querySelector?.('article.msg[data-msg="'+escape(String(target))+'"]')
 if(!el){log.scrollTop=log.scrollHeight;return false}
 const curTop=Number(log.scrollTop)||0
 const delta=locateScrollDelta(Number(el.offsetTop)||0,Number(el.offsetHeight)||0,curTop,Number(log.clientHeight)||0)
 if(delta!=null)log.scrollTop=Math.max(0,curTop+delta)
 if(center)el.scrollIntoView?.({block:'center'})
 return true
}
// 后台轮询只改消息区节点，不重建 composer/搜索框。上次渲染快照存于 log._msgSnap（全量渲染时同步写入）。
// 返回 'same' | 'append' | 'full'（'append' 也用于长对话 prepend/平移窗口后的增量补丁）。
// st 需带 renderStart（当前窗口起点；未展开旧页时可不传）。
const logWinHtml=(list,from)=>list.length>CHAT_RENDER_LIMIT?winLogHtml(list,from):logInnerHtml({messages:list})
function appendLogMessages(log,st){
 const mode=patchLogMessages(log,st)
 syncNextIdeas()
 return mode
}
function patchLogMessages(log,st){
 if(!log)return 'full'
 const snap=log._msgSnap
 const prev=Array.isArray(snap?.list)?snap.list:null
 const list=Array.isArray(st?.messages)?st.messages:[]
 // 快照缺失时先拿掉建议条，避免把容器算进消息 HTML。
 if(typeof snap?.html!=='string')log.querySelector?.('#next-ideas')?.remove()
 const prevHtml=typeof snap?.html==='string'?snap.html:typeof log.innerHTML==='string'?log.innerHTML:null
 const curStart=renderStart!=null&&list.length>CHAT_RENDER_LIMIT?Math.max(0,Math.min(renderStart,list.length-1)):Math.max(0,list.length-CHAT_RENDER_LIMIT)
 if(prevHtml==null||!prev){
  const model=logWinHtml(list,curStart)
  if(typeof log.innerHTML==='string'){log.innerHTML=model;log._msgSnap={html:model,list:list.slice(),start:curStart}}
  return 'full'
 }
 // 长对话：DOM 当前起点（snap 记录上次渲染起点；未展开时为尾部上限）。短对话仍走旧 appendLog 语义（不传 start）。
 const longChat=list.length>CHAT_RENDER_LIMIT||prev.length>CHAT_RENDER_LIMIT
 if(!longChat){
  // 短对话（<= 上限）：始终用旧 appendLog（不传 start，逐字节等于 messages()）；快照保留原 html 以免回写。
  const r=appendLogWindow(prevHtml,prev,list,CHAT_RENDER_LIMIT,undefined)
  if(r.mode==='same')return 'same'
  if(r.mode==='append'&&messagesAppendDom(log,r.articles)){log._msgSnap={...snap,html:r.html,list:list.slice(),start:0};return 'append'}
  const model=logWinHtml(list,0)
  if(typeof log.innerHTML==='string'){log.innerHTML=model;log._msgSnap={html:model,list:list.slice(),start:0}}
  return 'full'
 }
 const domStart=Number.isInteger(snap?.start)?snap.start:undefined
 const r=appendLogWindow(prevHtml,prev,list,CHAT_RENDER_LIMIT,domStart)
 if(r.mode==='same'){log._msgSnap={...snap,html:r.html,list:list.slice(),start:domStart==null?r.window.start:domStart};return 'same'}
 if(r.mode==='append'&&messagesAppendDom(log,r.articles)){
  log._msgSnap={html:r.html,list:list.slice(),start:domStart==null?r.window.start:domStart}
  // 已展开旧页：起点（完整列表绝对下标）不变，新消息追加在末尾。
  return 'append'
 }
 if(r.mode==='rebase'){
  // 未展开尾部窗口左移：移除最前已移出的文章、替换分页栏文本、末尾追加新条，DOM 仍保持 ≤200 条。
  const moved=trimLeadingArticles(log,r.removeLeading)
  const barOk=syncEarlierBar(log,r.window.start)
  if(barOk&&messagesAppendDom(log,r.articles)){log._msgSnap={html:r.html,list:list.slice(),start:r.window.start};return 'append'}
  if(typeof log.innerHTML==='string'){log.innerHTML=r.html;log._msgSnap={html:r.html,list:list.slice(),start:r.window.start};return 'full'}
  log._msgSnap={html:r.html,list:list.slice(),start:r.window.start}
  return 'same'
 }
 // 全量重建（编辑/删除/分叉/归档等）：保留用户已展开的起点（若有）。
 const model=logWinHtml(list,curStart)
 if(typeof log.innerHTML==='string'){log.innerHTML=model;log._msgSnap={html:model,list:list.slice(),start:curStart}}
 return 'full'
}
// 全量渲染把上次渲染快照交给 #log（html 直接读实际写进 #log 的 innerHTML，含空态占位），供后续轮询判定是否仅追加。
// 传入 DOM 当前渲染起点（短对话=0；长对话=renderFrom()；测试里假节点无 start 时按尾部上限）。
export function renderedMessages(next,root=typeof document!=='undefined'?document:null,start=undefined){
 const log=root?.querySelector?.('#log')
 if(!log||next===undefined)return
 const list=Array.isArray(next)?next:[]
 const from=Number.isInteger(start)?start:Math.max(0,list.length-CHAT_RENDER_LIMIT)
 const fallback=logWinHtml(list,from)
 const html=typeof log.innerHTML==='string'&&log.innerHTML?log.innerHTML:fallback
 log._msgSnap={html,list:list.slice(),start:from}
}
// v0.21 M2b 加载状态：当前对话已展开的窗口起点（null=仅渲染尾部上限）与对话渲染键。
let renderStart=null
let renderChatKey=''
// resetRenderWindow()：切换对话/项目、或长度回到上限以内时清掉已展开起点（回到只渲染尾部）。
export function resetRenderWindow(){renderStart=null}
// 测试可注入当前展开起点（null=未展开）。
export function setRenderWindow(start){renderStart=Number.isInteger(start)&&start>=0?start:null}
export function getRenderWindow(){return renderStart}
// thread() 等纯渲染入口用：取当前对话的尾部窗口起点（st 可带 renderStart 覆盖，便于直接传 state 的调用方与测试）。
export function renderWindowOf(st=state){
 const total=(st?.messages||[]).length
 if(total<=CHAT_RENDER_LIMIT)return 0
 const tail=Math.max(0,total-CHAT_RENDER_LIMIT)
 return Number.isInteger(st?.renderStart)?Math.max(0,Math.min(st.renderStart,Math.max(0,total-1))):tail
}
function chatRenderKey(){
 return [state.view,view,solo()?'s':'p',solo()?'':state.current?.id??'',state.thread?.id??''].join('|')
}
// 当前对话该渲染的起点：未展开旧页=尾部上限；短对话=0。
function renderFrom(){
 const total=(state.messages||[]).length
 if(total<=CHAT_RENDER_LIMIT)return 0
 const tail=Math.max(0,total-CHAT_RENDER_LIMIT)
 return renderStart!=null?Math.min(renderStart,total-1):tail
}
function syncRenderWindow(){
 const key=chatRenderKey()
 if(key!==renderChatKey){renderChatKey=key;resetRenderWindow()}
 const total=(state.messages||[]).length
 if(total<=CHAT_RENDER_LIMIT){resetRenderWindow();return}
 // 有了新消息后不把已展开的起点裁回尾部上限：用户展开的旧页要留着（起点是完整列表的绝对下标）。
}
function fullRenderLog(st=state){
 const log=$('log')
 if(!log)return
 syncRenderWindow()
 const list=st.messages||[]
 const from=renderFrom()
 const html=logWinHtml(list,from)
 log.innerHTML=html
 renderedMessages(list,{querySelector:sel=>sel==='#log'?log:null},from)
 syncNextIdeas()
}
// 「加载更早」：把窗口起点向前扩一页，prepend 旧消息并做 scrollTop 补偿（视口不跳）。返回新增条数。
export function loadEarlierMessages(){
 const log=$('log'),list=state.messages||[],total=list.length
 if(!log||total<=CHAT_RENDER_LIMIT)return 0
 const start=renderFrom()
 const nextStart=loadEarlierStart({start},CHAT_PAGE_SIZE)
 if(nextStart>=start)return 0
 const added=list.slice(nextStart,start)
 // 先做 DOM prepend + scrollTop 补偿（视口不跳），再更新分页栏文本/移除与快照。
 const r=prependLogDom(log,added.map(messageArticle).join(''))
 if(!r.ok){renderStart=null;fullRenderLog(state);return added.length}
 renderStart=nextStart
 syncEarlierBar(log,nextStart)
 log._msgSnap={html:logWinHtml(list,nextStart),list:list.slice(),start:nextStart}
 syncNextIdeas()
 return added.length
}
// 「加载更早」按钮在长对话里：earlier=窗口之前剩余条数（按钮用），start=当前窗口起点（完整列表下标）。
export function loadEarlierPage(st=state){
 const total=(st?.messages||[]).length
 if(total<=CHAT_RENDER_LIMIT)return {start:0,end:total,earlier:0,page:0}
 const win=chatWindowRange(total,CHAT_RENDER_LIMIT,renderWindowOf(st))
 return {...win,page:Math.min(CHAT_PAGE_SIZE,win.earlier)}
}
// 长对话分页状态（测试/调用方查看当前展开起点）：{limit,pageSize,start,total,earlier}。
export function chatWindowState(st=state){
 const total=(st?.messages||[]).length
 const start=renderWindowOf(st)
 return {limit:CHAT_RENDER_LIMIT,pageSize:CHAT_PAGE_SIZE,start,total,earlier:Math.max(0,start)}
}
// 已展开旧页（renderStart 非空）时窗口起点是完整列表的绝对下标，追加新消息不改变它；
// 仅当列表长度回落（删除/归档/分叉后）使起点超过列表末尾时清掉展开状态。
export function afterLogAppend(st=state){
 if(renderStart==null)return
 const list=Array.isArray(st?.messages)?st.messages:[]
 if(renderStart>=list.length)resetRenderWindow()
}

// 消息右键菜单：复制 + 从此处分叉，复用 data-go 的点击分发。Bot 会话不弹自定义菜单（保留原生）。
export function msgMenuHtml(id){
 return '<div class="msg-menu" id="msg-menu" role="menu" aria-label="'+escape(t('chat.msgMenu'))+'"><button type="button" role="menuitem" data-go="copy" data-id="'+escape(id)+'">'+escape(t('chat.copyMsg'))+'</button><button type="button" role="menuitem" data-go="fork" data-id="'+escape(id)+'">'+escape(t('chat.fork'))+'</button></div>'
}
// 离底部较远时才显示箭头。
function syncToBottom(){
 const log=$('log'),b=$('to-bottom');if(!log||!b)return
 b.hidden=log.scrollHeight-log.clientHeight-log.scrollTop<160
}
// 发送键就是停止键：正在回答且没写新字时是转动的红圈，点它停下；写了新字又变回发送，排在这条回答之后。
export const goMode=(running,text)=>running&&!String(text??'').trim()?'stop':'send'
export function goButtonHtml(){return btn('save','','up','go','',t('chat.ask'))}
function syncGo(){
 const b=document.querySelector('.compose .go');if(!b)return
 const mode=goMode(pending()||busy,$('draft')?.value)
 b.disabled=busy
 if(b.dataset.mode===mode)return
 b.dataset.mode=mode;b.dataset.go=mode==='stop'?'stopTurn':'save'
 b.title=t(mode==='stop'?'run.stop':'chat.ask');b.setAttribute('aria-label',b.title)
 b.innerHTML=icon(mode==='stop'?'stop':'up')
}
// ===== 输入框上面的引用和附件：只在这一次发送里带上，切换对话各记各的 =====
const extras=new Map()
function draftExtra(chat=state.thread?.id){return extras.get(chat)??{quote:'',images:[],paths:[],loading:0}}
function setExtra(patch,chat=state.thread?.id){extras.set(chat,{...draftExtra(chat),...patch});paintExtra()}
function dropExtra(chat=state.thread?.id){extras.delete(chat);paintExtra()}
function paintExtra(){
 const slot=$('extra-slot');if(!slot)return
 const chat=state.thread?.id,o=optimized.get(chat)
 if(o&&$('draft')?.value!==o.after)optimized.delete(chat)
 const x=draftExtra(),html=optBarHtml(optimized.get(chat))+quoteChipHtml(x.quote)+(x.images.length||x.paths.length||x.loading?'<div class="attaches">'+attachmentsHtml([...x.images,...x.paths])+(x.loading?attachWaitHtml():'')+'</div>':'')
 if(slot._html!==html){slot._html=html;slot.innerHTML=html}
}
// 复制时附件写成普通路径。
const plainBody=body=>{const {text,files,paths}=splitFiles(body);return [text,...files.map(f=>f.content),...paths.map(p=>p.path)].join('\n').trim()}
const attachWaitHtml=()=>'<span class="attach waiting"><i class="web-spin" aria-hidden="true"></i><span>'+escape(t('attach.reading'))+'</span></span>'
// 能直接看图的是模型；本机助手按路径自己打开图片。
const seesImages=()=>state.thread?.kind==='bot'?(state.bot?.model||'api-auto')==='api-auto':selected==='api-auto'
const ownChat=()=>{const p=payload('');return {scope:p.scope,project:p.project,chat:p.chat}}
/** 交给本机找原件或存副本，返回能用的那些；像密码的文件跳过并说明。 */
async function takeItems(items,own){
 const got=await attachItems(items,own,rpc),kept=got.filter(x=>x.path)
 const secret=got.filter(x=>x.private).map(x=>x.name);if(secret.length)tell(t('attach.private',{name:secret.join(t('conn.sep'))}))
 return kept.map(({name,path,dir})=>({name,path,dir}))
}
/** 图片随消息发出；其他任何文件和文件夹只带路径，助手自己去读。 */
async function addFiles(items){
 if(!$('draft')||state.thread?.archived||!items.length)return
 // 处理大图时用户可能换了对话或助手：都按放下那一刻的算。
 const own=ownChat(),sees=seesImages(),rest=[],full=()=>draftExtra(own.chat).images.length>=IMAGE_LIMIT&&(tell(t('attach.max',{count:IMAGE_LIMIT})),true)
 for(const item of items){
  const f=item.file
  if(f&&IMAGE_TYPES.includes(f.type)&&sees){
   if(full())continue
   const small=f.size<=IMAGE_BYTES?f:await shrinkImage(f)
   if(!small||small.size>IMAGE_BYTES){tell(t('attach.big',{name:f.name}));continue}
   const data=await new Promise((yes,no)=>{const r=new FileReader();r.onload=()=>yes(String(r.result).split(',')[1]);r.onerror=no;r.readAsDataURL(small)})
   if(full())continue
   setExtra({images:[...draftExtra(own.chat).images,{name:f.name||t('attach.image'),mime:small.type,data}]},own.chat)
   continue
  }
  rest.push(item)
 }
 if(rest.length){
  setExtra({loading:draftExtra(own.chat).loading+1},own.chat)
  try{const got=await takeItems(rest,own),had=draftExtra(own.chat).paths;setExtra({paths:[...had,...got.filter(g=>!had.some(p=>p.path===g.path))]},own.chat)}
  finally{setExtra({loading:Math.max(0,draftExtra(own.chat).loading-1)},own.chat)}
 }
 if(state.thread?.id===own.chat)$('draft')?.focus()
}
// 大照片缩到能发的大小；动图不处理。
async function shrinkImage(f){
 if(f.type==='image/gif')return null
 try{
  const img=await createImageBitmap(f),k=Math.min(1,2000/Math.max(img.width,img.height)),c=document.createElement('canvas')
  c.width=Math.round(img.width*k);c.height=Math.round(img.height*k);c.getContext('2d').drawImage(img,0,0,c.width,c.height)
  return await new Promise(r=>c.toBlob(r,'image/jpeg',.86))
 }catch{return null}
}
// 选中回答里的一段话，旁边出现两个按钮。
function selectedReply(){
 const s=getSelection?.(),text=String(s??'').trim();if(!text||!s.rangeCount)return null
 const at=n=>(n?.nodeType===1?n:n?.parentElement)?.closest?.('#log .msg.ai:not(.waiting) .msg-body'),a=at(s.anchorNode)
 return a&&a===at(s.focusNode)?{text:text.slice(0,QUOTE_MAX),box:s.getRangeAt(0).getBoundingClientRect()}:null
}
let picked='',selectTimer=0
function syncSelectBar(){
 const hit=state.thread&&!state.thread.archived&&$('draft')?selectedReply():null,old=$('select-bar')
 if(!hit){old?.remove();return}
 picked=hit.text
 const bar=old??document.body.appendChild(Object.assign(document.createElement('div'),{id:'select-bar'}))
 if(!old){bar.setAttribute('role','toolbar');bar.innerHTML=selectBarHtml();bar.onmousedown=e=>e.preventDefault()}
 const w=bar.offsetWidth,h=bar.offsetHeight
 bar.style.left=Math.max(8,Math.min(innerWidth-w-8,hit.box.left+hit.box.width/2-w/2))+'px'
 bar.style.top=(hit.box.top>h+14?hit.box.top-h-8:hit.box.bottom+8)+'px'
}
// ===== 旁边单独问：右边开一小段对话，不打断、也不写进左边这一段 =====
const aside={turn:0,chat:null,from:null,quote:'',agent:'',messages:[],timer:0,paths:[],loading:false}
/** 附件要记在它自己的对话上，所以先把这段对话建好。 */
async function addAsideItems(items){
 if(!items.length||aside.loading)return
 const turn=aside.turn;aside.loading=true;paintAside()
 try{
  const chat=aside.chat??await rpc({op:'newStandalone',quiet:true});if(turn!==aside.turn)return
  aside.chat=chat;const got=await takeItems(items,{scope:'standalone',project:null,chat});if(turn!==aside.turn)return
  aside.paths.push(...got.filter(g=>!aside.paths.some(p=>p.path===g.path)))
 }finally{if(turn===aside.turn){aside.loading=false;paintAside();$('aside-text')?.focus()}}
}
function openAside(quote){
 clearTimeout(aside.timer)
 Object.assign(aside,{turn:aside.turn+1,chat:null,from:state.thread?.id,quote,agent:selected,messages:[],paths:[],loading:false})
 dockFrame();dockView='aside';syncDock();paintAside();$('aside-text')?.focus()
}
function paintAside(){
 const box=$('aside-mount');if(!box)return
 const wait=aside.messages.some(m=>m.role==='pending'),keep=$('aside-text')?.value??''
 box.innerHTML='<div class="aside-log">'+quoteChipHtml(aside.messages.length?'':aside.quote).replace(/<button[\s\S]*?<\/button>/,'')+(aside.messages.map(messageArticle).join('')||'<p class="cn-empty">'+escape(t('aside.hint'))+'</p>')+'</div>'+
  '<form id="aside-form">'+(aside.paths.length||aside.loading?'<div class="attaches">'+attachmentsHtml(aside.paths).replaceAll('data-go="attachRemove"','data-go="asideRemove"')+(aside.loading?attachWaitHtml():'')+'</div>':'')+'<textarea id="aside-text" rows="2" maxlength="12000" placeholder="'+escape(t('aside.placeholder'))+'"></textarea><footer>'+(aside.chat?btn('open',t('aside.open'),'external','small',aside.chat):'')+'<button type="submit" class="small primary"'+(wait?' disabled':'')+'>'+escape(t('aside.send'))+'</button></footer></form>'
 $('aside-text').value=keep
 const log=box.querySelector('.aside-log');log.scrollTop=log.scrollHeight
}
async function pollAside(){
 clearTimeout(aside.timer);const chat=aside.chat;if(!chat)return
 const s=await rpc({op:'state',scope:'standalone',chat,query:''}).catch(()=>null)
 if(aside.chat!==chat)return
 if(s?.thread?.id===chat&&!sameJson(s.messages,aside.messages)){aside.messages=s.messages;if(dockView==='aside')paintAside()}
 if(!s||aside.messages.some(m=>m.role==='pending'))aside.timer=setTimeout(pollAside,900)
}
async function sendAside(){
 const typed=$('aside-text')?.value.trim();if(!typed&&!aside.paths.length||aside.loading||aside.messages.some(m=>m.role==='pending'))return
 const text=(typed||t('attach.look'))+aside.paths.map(pathText).join('')
 if(!aside.agent)return perform('agents')
 if(!await approveSend(aside.agent,false,{}))return
 const first=!aside.messages.length
 if(!aside.chat)aside.chat=await rpc({op:'newStandalone'})
 await rpc({op:'ask',scope:'standalone',chat:aside.chat,agent:aside.agent,text:first?quoteText(aside.quote,text):text,typed:true})
 aside.paths=[]
 if($('aside-text'))$('aside-text').value=''
 await pollAside()
}
// ===== 长对话右侧的小目录 =====
function paintToc(){
 const slot=$('toc-slot');if(!slot)return
 const html=tocHtml(tocItems(state.messages))
 if(slot._html!==html){slot._html=html;slot.innerHTML=html}
 syncToc()
}
function syncToc(){
 const log=$('log'),items=[...document.querySelectorAll?.('#toc-slot button')??[]];if(!log||!items.length)return
 let now=items[0].dataset.id
 for(const el of log.querySelectorAll('article.msg.me'))if(el.offsetTop-log.offsetTop<=log.scrollTop+80)now=el.dataset.msg
 for(const b of items)b.classList.toggle('on',b.dataset.id===now)
}
function updateComposer(){
 syncToBottom()
 if(!$('draft'))return
 syncGo()
 $('draft').disabled=busy
 // 模式说明（自动路由/单条/本地）不再常驻 #saving，改作助手按钮的悬停提示（agentsButtonHtml）。
 $('saving').textContent=''
 const queue=$('message-queue')
 if(queue)queue.innerHTML=queueListHtml(currentQueue())
 paintRefs()
 paintExtra();syncOptimize()
 slashUi.paint()
}
// 对话右上角菜单：普通对话只留侧栏右键里没有的项；Bot 在侧栏没有右键菜单，保留原有项。
export function chatActionsHtml(th){
 const extra=btn('export',t('common.export'))
 if(th?.kind!=='bot')return extra
 return btn('pin',th.pin?t('chat.unpin'):t('chat.pin'))+btn('rename',t('chat.rename'))+btn('archive',t('chat.archive'))+extra+btn('delete',t('common.delete'),'','danger')
}
// 现在用不了的助手：菜单里排到最后，不和能直接用的混在一起。
const BLOCKED=['missing','broken','login','key','exhausted'],blockedAgent=a=>BLOCKED.includes(a.card?.block?.code)
const usableFirst=list=>[...list.filter(a=>!blockedAgent(a)),...list.filter(blockedAgent)]
// 菜单里的一项：自动路由带“推荐”和说明图标。图标单独成按钮，悬停、聚焦、点按都能看。
const agentItem=(go,a,note='',cls='')=>{
 const auto=a.id==='api-auto',b=btn(go,auto?t('assistant.autoRoute'):localizeName(a.label)+note,'',cls,escape(a.id))
 return auto?'<div class="route-row">'+b.replace(/<\/button>$/,recommendedHtml()+'</button>')+routeInfoHtml()+'</div>':b
}
// 助手按钮：可见文字是助手名，title/aria-label 附带当前模式说明。thread() 渲染和切换助手后的 outerHTML 替换共用。
export function agentsButtonHtml(sel=selected){
 const label=assistantLabel(sel)||t('assistant.localNote')
 const note=sel==='api-auto'?t('chat.autoRouteNote'):sel?t('chat.singleInputNote'):t('chat.localSaveNote')
 if(!agents.length)return btn('agents',label,'team','','',label+' · '+note)
 return '<details class="bot-menu pick-menu"><summary title="'+escape(label+' · '+note)+'" aria-label="'+escape(label+' · '+note)+'">'+icon('team')+escape(label)+'</summary><div class="bot-menu-list">'+
  usableFirst(agents).map((a,i,all)=>(blockedAgent(a)&&!(i&&blockedAgent(all[i-1]))?'<small class="pick-rest">'+escape(t('assistant.notNow'))+'</small>':'')+agentItem('pickAgent',a,blockedAgent(a)?' · '+t('cap.short.'+a.card.block.code):'',(a.id===sel?'on ':'')+(blockedAgent(a)?'muted':''))).join('')+btn('agents',t('assistant.manage'),'','muted')+'</div></details>'
}
// 首页点子：每个空白对话给一组，重绘时不变；后台想好新的，内置的那组才换掉。
let ideas={chat:null,view:null,turn:0}
function ideasFor(chat){
 if(ideas.chat!==chat){ideas={chat,view:null,turn:ideas.turn};loadIdeas(chat)}
 return ideas.view
}
function paintIdeas(){
 const el=document.querySelector('.starters:not(.crew-start)');if(!el||ideas.chat!==state.thread?.id)return
 // 键盘正停在这里的话，重画后还停在同一个按钮上。
 const at=[...el.querySelectorAll('button')].indexOf(document.activeElement)
 el.outerHTML=startersHtml(ideas.view)
 if(at>=0)document.querySelectorAll('.starters button')[at]?.focus()
}
async function loadIdeas(chat,more=false){
 // 只认最后一次请求，先发的晚到了也不会盖掉新的。
 const turn=++ideas.turn,mine=()=>ideas.chat===chat&&ideas.turn===turn
 if(more&&ideas.view){ideas.view={...ideas.view,busy:true};paintIdeas()}
 try{
  let r=await rpc({op:'ideas',chat,more})
  if(!mine())return
  ideas.view={...r,busy:more&&r.thinking&&!r.mine};paintIdeas()
  // 已经给出自己的一组就不再换掉，后台想的留给下一组。
  if(!r.thinking||r.mine)return
  r=await rpc({op:'ideas',chat,wait:true})
  if(mine()&&r.mine)ideas.view=r
 }catch{}
 if(!mine())return
 if(ideas.view){ideas.view={...ideas.view,busy:false};paintIdeas()}
 // 第一次就没取到：下次重画再试。
 else ideas.chat=null
}
// 答完后的下一步建议：纯函数出 HTML，请求与重画另走，避免进 messages()/appendLog。
export function nextIdeasHtml(items){
 const list=(Array.isArray(items)?items:[]).map(x=>String(x??'').trim()).filter(Boolean).slice(0,3)
 if(!list.length)return ''
 return '<div class="next-ideas" id="next-ideas" role="group" aria-label="'+escape(t('nextIdeas.label'))+'">'+
  list.map((text,i)=>'<button type="button" class="next-idea" data-go="nextIdea" data-id="'+i+'" title="'+escape(text)+'">'+escape(text)+'</button>').join('')+
  '</div>'
}
export function nextIdeasSettingsHtml(tools={}){
 const on=tools?.nextIdeas!==false
 return '<label class="bot-check" title="'+escape(t('nextIdeas.hint'))+'"><input type="checkbox" id="next-ideas-on"'+(on?' checked':'')+'><span>'+escape(t('nextIdeas.label'))+'</span></label>'
}
let nextIdeas={chat:null,message:null,items:[],asked:null,turn:0}
function hideNextIdeas(){
 if(typeof document==='undefined')return
 document.getElementById('next-ideas')?.remove()
}
function nextIdeasAllowed(st=state){
 const th=st?.thread
 if(!th||th.archived||th.readonly||th.kind==='bot')return false
 if(st.settings?.tools?.nextIdeas===false)return false
 if(mode!=='chat')return false
 if(groupUi.chat!==th.id||!groupUi.ready||groupUi.list.some(g=>g?.status==='open'))return false
 const list=st.messages||[]
 if(list.some(m=>m?.role==='pending'))return false
 const last=list.at(-1)
 if(!last||last.role==='user'||last.role==='error'||last.role==='pending')return false
 return true
}
function paintNextIdeas(items){
 const log=$('log');if(!log)return
 const follow=log.scrollHeight-log.clientHeight-log.scrollTop<40
 const html=nextIdeasHtml(items)
 const old=log.querySelector('#next-ideas')
 const at=old&&old.contains?.(document.activeElement)?[...old.querySelectorAll('button')].indexOf(document.activeElement):-1
 if(!html){old?.remove();return}
 if(old&&old.outerHTML===html&&old===log.lastElementChild)return
 if(old)old.outerHTML=html
 else log.insertAdjacentHTML('beforeend',html)
 const box=log.querySelector('#next-ideas')
 if(box&&box!==log.lastElementChild)log.append(box)
 if(at>=0)box?.querySelectorAll('button')[at]?.focus()
 if(follow)log.scrollTop=log.scrollHeight
}
function syncNextIdeas(){
 if(typeof document==='undefined')return
 const log=$('log');if(!log)return
 const chat=state.thread?.id??null
 if(nextIdeas.chat!==chat)nextIdeas={chat,message:null,items:[],asked:null,turn:nextIdeas.turn+1}
 if(!nextIdeasAllowed()){hideNextIdeas();return}
 const last=state.messages.at(-1)
 if(nextIdeas.message===last.id&&nextIdeas.items.length)paintNextIdeas(nextIdeas.items)
 else hideNextIdeas()
 if(nextIdeas.asked!==last.id)loadNextIdeas(chat,last.id)
}
async function loadNextIdeas(chat,message){
 const turn=++nextIdeas.turn
 nextIdeas.asked=message
 nextIdeas.chat=chat
 try{
  const req={op:'nextIdeas',chat}
  if(!solo()&&state.current?.id!=null)req.project=state.current.id
  const r=await rpc(req)
  if(nextIdeas.turn!==turn||state.thread?.id!==chat)return
  const last=state.messages?.at?.(-1)
  if(!last||last.id!==message)return
  if(r?.message!=null&&r.message!==message)return
  if(!nextIdeasAllowed()){hideNextIdeas();return}
  nextIdeas.message=message
  nextIdeas.items=(Array.isArray(r?.items)?r.items:[]).map(x=>String(x??'').trim()).filter(Boolean).slice(0,3)
  paintNextIdeas(nextIdeas.items)
 }catch{}
}
async function fillDraftFromIdea(text,keepSame){
 const box=$('draft');if(!box)return false
 const idea=String(text??'')
 if(!idea)return false
 // 已经写了字就先问一声；用插入代替赋值，还能按 Ctrl+Z 找回来。
 if(box.value.trim()&&!(typeof keepSame==='function'&&keepSame(box.value.trim()))&&!await askConfirm(t('start.replace'),''))return false
 box.focus();box.select()
 if(!document.execCommand('insertText',false,idea))box.value=idea
 box.dispatchEvent(new Event('input',{bubbles:true}))
 return true
}
// 打开就能聊：沿用上次选的助手，没有就选第一个能用的；不需要用户先去设置。
async function loadAssistants(){
 try{
  const r=await rpc({op:'agents'});agents=r?.agents||[];notices=r?.notices||[]
  let last='';try{last=localStorage.getItem('assistant')||''}catch{}
  const good=a=>!a.card?.block||a.card.block.code==='unsupported'
  if(!agents.some(a=>a.id===selected))selected=(agents.find(a=>a.id===last&&good(a))||agents.find(good))?.id||''
  useChatAgent()
  refreshPicker()
  decorateRuns()
 }catch{}
}
function refreshPicker(){
 if(state.thread?.kind==='bot')return
 const old=document.querySelector('.compose .pick-menu,.compose [data-go=agents]');if(!old)return
 old.outerHTML=agentsButtonHtml(selected)
 const start=$('crew-start');if(start)start.innerHTML=crewStartHtml(agents,localizeName)
 paintCompanion()
 updateComposer()
}
export const webButtonHtml=()=>desktop?btn('web','','globe','icon','',t('web.title')):''
// Bot 长会话（thread.kind==='bot'）在头部换成 Bot 标识、名称、状态与快捷操作；普通对话不变。
export function thread(st=state,embedded=false,dock=''){
 const th=st.thread
 if(!th)return '<div class="blank">'+icon('chat')+'<h2>'+escape(q?t('chat.emptySearch'):t('chat.emptyNone'))+'</h2>'+btn(st.view==='standalone'?'newStandalone':'new',t('nav.newChat'),'plus','primary')+'</div>'
 const bot=th.kind==='bot'
 const cmp=!bot&&isCompanionThread(st)
 const modelId=bot?String(st.bot?.model||botUi.bots.find(b=>String(b?.id)===String(th.id))?.model||'api-auto'):selected
 const picker=bot?botModelChipHtml(modelId,botUi.agents):agentsButtonHtml(selected)
 // 主 Agent 能看整台电脑，不用先选文件夹。
 const chip=bot||cmp?'':folderChip(st)
 // 对话左上角随手新建：在项目里建项目对话，其他地方建独立对话。
 const fresh=st.view==='project'&&!bot&&!cmp?btn('new','','compose','icon new-chat','',t('nav.newChat')):btn('newStandalone','','compose','icon new-chat','',t('nav.newChat'))
 const head='<header>'+fresh+(bot?botHeaderHtml(st,botUi.bots,botUi.busy):cmp?'<div id="aevra-overview-slot">'+companionOverviewHtml(companionUi.info)+'</div>':'<strong>'+escape(localizeChatTitle(th.title))+'</strong>')+webButtonHtml()+'<details class="bot-menu"><summary title="'+escape(t('bot.menu'))+'" aria-label="'+escape(t('bot.menu'))+'">'+icon('more')+'</summary><div class="bot-menu-list">'+chatActionsHtml(th)+'</div></details></header>'
 const overview=cmp&&embedded?'<div id="aevra-overview-slot">'+companionOverviewHtml(companionUi.info)+'</div>':''
 // v0.21 M2b：短对话（<= 上限）输出与旧 messages(st) 逐字一致；长对话只渲染尾部窗口并在顶部带「加载更早」。
 const logHtml=(st.messages||[]).length<=CHAT_RENDER_LIMIT?messages(st):windowedLogHtml(st)
 return '<div class="thread'+(bot?' bot-thread':cmp?' companion-thread':'')+'">'+(embedded?'':head)+overview+'<div id="log" role="log">'+logHtml+'</div><div class="to-bottom"><button type="button" id="to-bottom" data-go="toBottom" hidden title="'+escape(t('chat.toBottom'))+'" aria-label="'+escape(t('chat.toBottom'))+'">'+icon('down')+'</button></div>'+
 (st.messages?.length||bot||th.archived?'':cmp?'<div id="crew-start">'+crewStartHtml(agents,localizeName)+'</div>':startersHtml(ideasFor(th.id)))+'<div id="todo-dock"></div><div id="desktop-handoff">'+desktopHandoffHtml(desktopAvailable?desktopState:null)+'</div><div id="toc-slot"></div>'+dock+'<div id="group-panels">'+groupPanelsHtml()+'</div>'+(th.archived?'':('<div class="compose"><div id="extra-slot"></div><textarea id="draft" maxlength="100000" placeholder="'+escape(t('chat.draftPlaceholder'))+'"></textarea><div id="slash-box" class="slash-box" hidden></div><div id="slash-chip"></div><div id="refs-pill-slot" class="refs-pill"></div><div id="message-queue" aria-live="polite"></div><header>'+chip+permChip(st)+picker+btn('optimize','','wand','icon-only','',t('chat.optimizeHint'))+btn('attach','','paperclip','icon-only','',t('attach.hint'))+'<small id="saving"></small>'+contextPanelHtml(st,ctxOpen)+goButtonHtml()+'</header></div>'))+'</div>'
}
// ===== 连接器面板：已接入的在最前，其余按类别排；点“连接”就在面板里填私密表单 =====
export const connUi={catalog:null,servers:[],q:'',cat:'',probes:{}}
const inZh=()=>getLang()==='zh'
function connText(entry,suffix){
 if(inZh()&&entry[suffix+'Zh'])return String(entry[suffix+'Zh'])
 const k='conn.'+entry.slug+'.'+suffix,v=t(k)
 return v===k?String(entry[suffix]??''):v
}
const connBtn=(action,slug,label,cls='')=>'<button type="button" class="cn-btn '+cls+'" data-conn="'+action+'" data-slug="'+escape(slug)+'">'+escape(label)+'</button>'
// 有收录的用品牌图标，用户一眼认得出；自己描述的服务用类别图标。
const CONN_ICONS={mail:'mail',google:'sheet',docs:'file',work:'briefcase',dev:'code',cloud:'cloud',data:'database',design:'palette',web:'globe',ai:'spark',business:'store',life:'map'}
const connAvatar=(slug,category,name)=>slug&&(hasBrand(slug)||connUi.catalog?.services?.some(s=>s.slug===slug))?brandIcon(slug,name):'<span class="bicon plain" aria-hidden="true">'+icon(CONN_ICONS[category]||'plug')+'</span>'
// 本机程序的探测结果：只显示事实，不代用户安装或启动任何东西。
function connProbeHtml(entry){
 const p=connUi.probes[entry.slug]
 if(!entry.local||!p)return ''
 const missing=[p.http?'':'conn.probe.http',p.command?'':'conn.probe.command'].filter(Boolean).map(k=>t(k)).join(t('conn.sep'))
 return '<small class="cn-probe'+(p.ready?' ok':' warn')+'" role="status">'+escape(p.ready?t('conn.probe.ready'):t('conn.probe.missing',{reason:missing}))+'</small>'
}
/** 目录里的一项：名称、能做什么、要不要填东西，外加一个按钮。 */
export function connCardHtml(entry){
 const name=connText(entry,'name'),local=entry.local===true
 return '<article class="cn-card" title="'+escape(connText(entry,'summary'))+'"><header>'+connAvatar(entry.slug,entry.category,name)+'<div class="cn-head"><h4>'+escape(name)+'</h4><small class="cn-state">'+escape(t(local?'conn.auth.local':'conn.auth.'+(entry.quick?'login':entry.auth==='form'&&entry.category==='mail'?'mail':entry.auth)))+'</small></div></header>'+
  connProbeHtml(entry)+
  '<footer><span class="cn-actions">'+
  (local?connBtn('probe',entry.slug,t('conn.btn.probe'))+connBtn('install',entry.slug,t('conn.btn.connect'),'primary'):connBtn('connect',entry.slug,t(entry.quick||entry.auth==='login'?'conn.btn.login':'conn.btn.connect'),'primary'))+'</span></footer></article>'
}
// 点一下就能用的排前面，要去后台登记或找密钥的排后面。
const connEffort=e=>e.local||e.quick||e.auth==='login'||e.auth==='none'?0:e.auth==='client'?1:2
const inConnCat=e=>!connUi.cat||(connUi.cat==='easy'?connEffort(e)===0:e.category===connUi.cat)
/** 已接入的一项：连没连上照实写，失败把原因带出来；地址与密钥从不显示。 */
export function connMineHtml(row){
 const name=(inZh()&&row.titleZh)||row.title||row.name,bad=row.status==='error'||row.status==='auth_expired'
 return '<article class="cn-card" data-state="'+escape(row.status)+'"><header>'+connAvatar(row.service||row.name.replace(/^cx-/,''),row.category,name)+'<div class="cn-head"><h4>'+escape(name)+'</h4>'+
  '<small class="cn-remote'+(row.status==='connected'?' ok':bad?' warn':'')+'" role="status">'+escape(t('caps.mcp.status.'+row.status))+(row.status==='connected'?' · '+escape(t('conn.tools',{count:row.toolCount??0})):'')+'</small></div></header>'+
  '<footer><span class="cn-actions">'+(bad&&row.service?connBtn('connect',row.service,t('conn.btn.reconnect'),'primary'):connBtn('test',row.name,t('conn.btn.check')))+
  connBtn(row.enabled?'off':'on',row.name,t(row.enabled?'conn.btn.disable':'conn.btn.enable'))+connBtn('remove',row.name,t('conn.btn.remove'),'danger')+'</span></footer></article>'
}
export function connPanelHtml(){
 if(capsUi.card)return '<div class="cn-open">'+connBtn('back','',t('conn.btn.back'))+connectCardHtml(capsUi.card,{chat:false})+'</div>'
 const words=connUi.q.trim().toLowerCase().split(/\s+/).filter(Boolean)
 const hit=(...texts)=>{const all=texts.join(' ').toLowerCase();return words.every(x=>all.includes(x))}
 const cats=connUi.catalog?.categories||[],used=new Set(connUi.servers.map(r=>r.service||r.name.replace(/^cx-/,'')))
 const mine=connUi.servers.filter(r=>(!connUi.cat||connUi.cat==='easy'||r.category===connUi.cat)&&hit(r.name,r.title,r.titleZh||''))
 const rest=(connUi.catalog?.services||[]).filter(e=>!used.has(e.slug)&&inConnCat(e)&&hit(e.slug,e.name,e.nameZh||'',e.summary,e.summaryZh||'')).sort((a,b)=>connEffort(a)-connEffort(b))
 const own=(connUi.catalog?.connectors||[]).filter(e=>inConnCat(e)&&hit(e.slug,connText(e,'name'),connText(e,'summary')))
 // 搜索时不分类，名字对得上的排最前。
 const near=e=>{const n=[e.slug,e.name,e.nameZh||''].join(' ').toLowerCase();return words.every(w=>n.includes(w))?0:1}
 const section=(id,title,body)=>body?'<section class="cn-group" data-conn-group="'+id+'"><h3>'+escape(title)+'</h3>'+body+'</section>':''
 const grid=html=>html?'<div class="cn-grid">'+html+'</div>':''
 const chips='<div class="cn-cats" role="group" aria-label="'+escape(t('conn.cats'))+'">'+['','easy',...cats].map(c=>'<button type="button" class="cn-cat'+(connUi.cat===c?' on':'')+'" data-conn-cat="'+c+'" aria-pressed="'+(connUi.cat===c)+'">'+escape(t('conn.cat.'+(c||'all')))+'</button>').join('')+'</div>'
 const body=section('mine',t('conn.group.mine'),grid(mine.map(connMineHtml).join('')))+
  (words.length?section('found',t('conn.group.found'),grid([...rest,...own.filter(e=>e.local&&!used.has(e.slug))].sort((a,b)=>near(a)-near(b)).map(connCardHtml).join(''))):
  cats.map(c=>section(c,t('conn.cat.'+c),grid(rest.filter(e=>e.category===c).map(connCardHtml).join('')+own.filter(e=>e.local&&e.category===c&&!used.has(e.slug)).map(connCardHtml).join('')))).join(''))+
  section('builtin',t('conn.group.builtin'),own.some(e=>e.transport==='builtin')?'<ul class="cn-mini">'+own.filter(e=>e.transport==='builtin').map(e=>'<li title="'+escape(connText(e,'summary'))+'">'+escape(connText(e,'name'))+'</li>').join('')+'</ul>':'')
 // 目录里没有的，一句话交给助手去查官方文档。
 const ask=words.length?'<p class="cn-ask">'+escape(t(body?'conn.askMore':'conn.empty'))+' <button type="button" class="cn-btn'+(body?'':' primary')+'" data-conn="ask" data-slug="">'+escape(t('conn.btn.ask',{name:connUi.q.trim()}))+'</button></p>':''
 return chips+body+ask
}
function connPaint(){
 const body=$('conn-body')
 if(!body)return
 body.innerHTML=connPanelHtml()
 bindConnectForms(body)
}
async function connLoad(){
 const [catalog,servers]=await Promise.all([connUi.catalog??rpc({op:'connectorCatalog'}),rpc({op:'mcpList'})])
 connUi.catalog=catalog;connUi.servers=servers||[]
}
/** 把一句话交给助手：当前对话正忙或已归档时另开一个。 */
async function askAssistant(text){
 $('caps-dialog')?.close()
 if(!$('draft')||pending()||busy||$('draft').value.trim())await perform('newStandalone')
 const draft=$('draft');if(!draft)return
 draft.value=text;draft.dispatchEvent(new Event('input',{bubbles:true}))
 await perform('save')
}
// 搜索框固定在顶部，三个标签共用；有内容时标签上写明各有几个结果。
function capsHits(id){
 const q=connUi.q.trim();if(!q)return null
 const words=q.toLowerCase().split(/\s+/),hit=(...x)=>{const all=x.join(' ').toLowerCase();return words.every(w=>all.includes(w))}
 if(id==='skills'){const v=capsUi.skills&&filterMine(capsUi.skills);return v?v.activeTotal+v.stagedTotal+v.discardedTotal:null}
 if(id==='mcp')return (capsUi.mcp||[]).filter(r=>hit(r.name,r.title||'',r.titleZh||'')).length
 if(!connUi.catalog)return null
 return new Set([...connUi.servers.filter(r=>hit(r.name,r.title||'',r.titleZh||'')).map(r=>r.service||r.name.replace(/^cx-/,'')),...(connUi.catalog.services||[]).filter(e=>hit(e.slug,e.name,e.nameZh||'',e.summary,e.summaryZh||'')).map(e=>e.slug)]).size
}
function capsQuery(q){
 const first=!connUi.q&&q
 connUi.q=q;skillHub().query(q);capsPaint()
 // 第一次搜索时把另外两类也取来，标签上才有数。
 if(first)Promise.all(CAPS_TABS.filter(id=>id!==capsUi.tab).map(id=>capsLoadTab(id).catch(()=>{}))).then(()=>{if(connUi.q)capsPaint()})
}
function capsSearchLabel(){return t(capsUi.tab==='skills'&&hub.view==='online'?'hub.online.search':'caps.search')}
// ===== 能力中心：一个对话框三个标签——连接器目录、Skill 三列看板、MCP 服务器表 =====
// 状态只由用户点击、拖拽或 Alt+方向键改变；磁盘上的 SKILL.md 永远不被移动、删除或改写。
export const CAPS_TABS=['connectors','skills','mcp']
export const CAPS_SKILL_COLS=['active','staged','discarded']
// card 是正在填写的连接表单；填的内容只在输入框里。
export const capsUi={tab:'connectors',skills:null,mcp:[],card:null}
let skillHubCtl=null
const skillHub=()=>skillHubCtl??=createSkillHub({rpc,project:()=>capsProject(),paint:()=>{if(capsUi.tab==='skills')capsPaint()},
 confirm:(title,html,ok)=>askConfirm(title,'',ok,html),setView:v=>{if(v)capsUi.skills=v}})
let capsDrag=''
// Skill 跟随当前项目；独立对话不带项目，回落到默认目录。
const capsProject=()=>solo()?null:(state.current?.id??lastProject??null)
export function capsTabsHtml(){
 return '<div class="caps-tabs" role="tablist" aria-label="'+escape(t('caps.tabs.label'))+'">'+
  CAPS_TABS.map(id=>'<button type="button" role="tab" id="caps-tab-'+id+'" class="caps-tab'+(capsUi.tab===id?' on':'')+'" data-caps-tab="'+id+'" aria-selected="'+(capsUi.tab===id?'true':'false')+'" tabindex="'+(capsUi.tab===id?'0':'-1')+'">'+escape(t('caps.tab.'+id))+(capsHits(id)==null?'':'<i class="caps-hit">'+capsHits(id)+'</i>')+'</button>').join('')+'</div>'
}
const SKILL_ICONS={'bug-fix':'tools','code-review':'checkCircle','make-skill':'puzzle','meeting-notes':'calendar','polish-writing':'pen','team-lead':'team','tidy-data':'sheet','understand-project':'folder','web-research':'globe','weekly-report':'file','write-tests':'list2','deep-research':'scan','industry-report':'briefcase','paper-review':'book','literature-review':'archive','repo-research':'code','make-chart':'chart','write-docs':'fileEdit','design-web-page':'palette','check-ui':'eye','make-slides':'presentation',newsletter:'mail','make-media':'image','make-podcast':'play','find-skill':'search','check-skill':'lock','publish-site':'cloud'}
function capsSkillCard(s,col){
 const stale=col==='active'&&s.stale===true
 const name=escape(String(s.name??'')),own=s.origin?.kind==='builtin'?t('skill.name.'+s.name):'',title=own&&!own.startsWith('skill.name.')?own:String(s.name??'')
 return '<article class="caps-skill'+(stale?' stale':'')+'" draggable="true" tabindex="0" data-skill="'+name+'" data-state="'+col+'" aria-label="'+name+'">'+
  '<header><span class="bicon plain" aria-hidden="true">'+icon(SKILL_ICONS[s.name]||'puzzle')+'</span><div class="cn-head"><h4>'+escape(title)+'</h4><small class="caps-src" title="'+escape(String(s.source??''))+'">'+escape(originText(s.origin)+(title!==s.name?' · '+s.name:''))+'</small></div>'+(stale?'<span class="caps-flag">'+escape(t('caps.skill.idle',{days:String(s.daysUnused??'')}))+'</span>':'')+'</header>'+
  (s.description?'<p>'+escape(String(s.description))+'</p>':'')+
  '<footer><span class="caps-est">'+escape(t('caps.skill.tokens',{n:String(s.estimatedTokens??0)}))+'</span><span class="caps-actions">'+
   // 按钮写清楚点了会怎样，而不是往哪边挪。
   (col!=='active'?'<button type="button" data-skill-move="left" data-skill="'+name+'">'+escape(t(col==='staged'?'caps.skill.enable':'caps.skill.restore'))+'</button>':'')+
   (col!=='discarded'?'<button type="button" data-skill-move="right" data-skill="'+name+'">'+escape(t(col==='active'?'caps.skill.pause':'caps.skill.discard'))+'</button>':'')+
   (stale?'<button type="button" data-skill-snooze="'+name+'">'+escape(t('caps.skill.snooze'))+'</button>':'')+
   '<button type="button" data-skill-preview="'+name+'">'+escape(t('caps.skill.preview'))+'</button>'+
   (s.removable?'<button type="button" data-hub="remove" data-value="'+name+'">'+escape(t('common.delete'))+'</button>':'')+
  '</span></footer></article>'
}
export function capsSkillsHtml(){
 const names=['active','staged','discarded'].flatMap(k=>capsUi.skills?.[k]||[]).map(s=>s.name)
 return hubNavHtml()+hubNoteHtml()+(hub.view==='local'?localHtml():hub.view==='online'?onlineHtml(hub,names):capsBoardHtml())
}
function capsBoardHtml(){
 const v=filterMine(capsUi.skills)
 if(!v)return '<p class="cn-empty">'+escape(t('caps.skill.loading'))+'</p>'
 const stale=(v.stale||[]).filter(s=>s&&s.name)
 const banner=stale.length?'<div class="caps-stale" role="status" data-caps-stale="'+stale.length+'"><p>'+
  escape(t('caps.skill.staleBanner',{count:String(stale.length),days:String(v.idleDays??20)}))+'</p><span class="caps-actions">'+
  stale.slice(0,6).map(s=>'<button type="button" data-skill-move="right" data-skill="'+escape(String(s.name))+'">'+escape(t('caps.skill.stage',{name:String(s.name)}))+'</button>'+
   '<button type="button" data-skill-snooze="'+escape(String(s.name))+'">'+escape(t('caps.skill.snooze'))+'</button>').join('')+'</span></div>':''
 const cols=CAPS_SKILL_COLS.map(col=>{
  const items=v[col]||[]
  return '<section class="caps-col'+(items.length?'':' bare')+'" data-col="'+col+'"><h3>'+escape(t('caps.skill.col.'+col))+'<span class="caps-n">'+(v[col+'Total']??items.length)+'</span></h3>'+
   '<div class="caps-drop" data-caps-drop="'+col+'">'+(items.map(s=>capsSkillCard(s,col)).join('')||'<p class="cn-empty">'+escape(t('caps.skill.empty'))+'</p>')+'</div></section>'
 }).join('')
 return banner+'<div class="caps-board">'+cols+'</div>'+mineMoreHtml(v.more)
}
export function capsMcpHtml(){
 const q=connUi.q.trim().toLowerCase(),all=capsUi.mcp||[],rows=q?all.filter(r=>(r.name+' '+(r.title||'')+' '+(r.titleZh||'')).toLowerCase().includes(q)):all
 if(capsUi.card)return '<div class="cn-open">'+connBtn('back','',t('conn.btn.back'))+connectCardHtml(capsUi.card,{chat:false})+'</div>'
 if(!rows.length)return connectAddHtml()+'<p class="cn-empty">'+escape(t(all.length?'hub.nothing':'caps.mcp.none'))+'</p>'
 const head=['name','transport','enabled','status','auth','tools','actions'].map(k=>'<th scope="col">'+escape(t('caps.mcp.th.'+k))+'</th>').join('')
 const body=rows.map(r=>{
  const name=escape(String(r.name??'')),title=(inZh()&&r.titleZh)||r.title
  return '<tr data-mcp="'+name+'"><th scope="row">'+(title&&title!==r.name?escape(title)+'<small>'+name+'</small>':name)+'</th>'+
   '<td>'+escape(t('caps.mcp.transport.'+r.transport))+'</td>'+
   '<td>'+escape(r.enabled?t('caps.mcp.on'):t('caps.mcp.off'))+'</td>'+
   '<td><span class="caps-status '+escape(String(r.status??''))+'" role="status">'+escape(t('caps.mcp.status.'+r.status))+'</span>'+
    (r.hint&&r.hint!==r.status&&(r.status==='error'||r.status==='auth_expired')?' <small class="caps-hint">'+escape(String(r.hint))+'</small>':'')+'</td>'+
   '<td>'+escape(t('caps.mcp.auth.'+r.authKind))+'</td>'+
   '<td>'+(r.toolCount==null?'—':escape(String(r.toolCount)))+'</td>'+
   '<td><span class="caps-actions">'+
    '<button type="button" data-mcp-act="test" data-mcp="'+name+'">'+escape(t('caps.mcp.test'))+'</button>'+
    '<button type="button" data-mcp-act="disconnect" data-mcp="'+name+'">'+escape(t('caps.mcp.disconnect'))+'</button>'+
    '<button type="button" data-mcp-act="toggle" data-mcp="'+name+'">'+escape(t(r.enabled?'caps.mcp.disable':'caps.mcp.enable'))+'</button>'+
    '<button type="button" class="danger" data-mcp-act="remove" data-mcp="'+name+'">'+escape(t('conn.btn.remove'))+'</button>'+
   '</span></td></tr>'
 }).join('')
 return connectAddHtml()+'<table class="caps-table"><thead><tr>'+head+'</tr></thead><tbody>'+body+'</tbody></table>'
}
// 重画时保住正在输入的搜索框：焦点、光标和滚动位置都不能丢。
function capsPaintSkills(){
 const b=$('caps-skills')
 if(!b)return
 const el=document.activeElement,id=el&&el.id&&b.contains?.(el)?el.id:'',at=id?el.selectionStart:null,panel=$('caps-panel-skills'),top=panel?.scrollTop??0
 b.innerHTML=capsSkillsHtml()
 if(panel)panel.scrollTop=top
 const next=id&&$(id)
 if(next){next.focus();if(at!=null)try{next.setSelectionRange(at,at)}catch{}}
}
function capsPaint(){
 if(!$('caps-dialog'))return
 const tabs=$('caps-tabs')
 if(tabs)tabs.innerHTML=capsTabsHtml()
 const box=$('conn-q');if(box){box.placeholder=capsSearchLabel();box.setAttribute('aria-label',box.placeholder)}
 for(const id of CAPS_TABS){const p=$('caps-panel-'+id);if(p)p.hidden=id!==capsUi.tab}
 if(capsUi.tab==='connectors')connPaint()
 else if(capsUi.tab==='skills')capsPaintSkills()
 else{const b=$('caps-mcp');if(b){b.innerHTML=capsMcpHtml();bindConnectForms(b)}}
}
async function capsLoadTab(id){
 if(id==='connectors'){await connLoad();return}
 if(id==='skills'){capsUi.skills=await rpc({op:'skillsView',project:capsProject()});return}
 capsUi.mcp=await rpc({op:'mcpList'})
}
async function capsSelectTab(id){
 if(!CAPS_TABS.includes(id))return
 capsUi.tab=id;capsUi.card=null
 capsPaint()
 try{await capsLoadTab(id)}catch(e){tell(String(e?.message??e))}
 capsPaint()
}
async function capsSkillMove(name,to){
 if(!name||!CAPS_SKILL_COLS.includes(to))return
 const v=capsUi.skills
 const from=CAPS_SKILL_COLS.find(col=>(v?.[col]||[]).some(s=>s.name===name))||'active'
 capsUi.skills=await rpc({op:'skillMove',name,from,to,project:capsProject()})
 capsPaint()
}
async function mcpCheck(name){
 const res=await rpc({op:'mcpTest',name})
 tell(res?.ok?t('caps.mcp.connected',{count:String(res.count)}):t('caps.mcp.failed',{code:String(res?.code||'mcp_failed')}))
}
// 移除会连同保存的密钥和登录一起删掉，先问一句。
async function mcpDrop(name,rows){
 const row=(rows||[]).find(r=>r.name===name)
 if(!await askConfirm(t('conn.remove.title',{name:(inZh()&&row?.titleZh)||row?.title||name}),t('conn.remove.text'),t('conn.btn.remove')))return false
 await rpc({op:'mcpRemove',name});return true
}
async function openCaps(){
 const d=$('caps-dialog')
 if(!d)return
 if(d.open){d.close();return}
 d.innerHTML='<header><h2>'+escape(t('caps.title'))+'</h2><form id="caps-search" class="caps-search" role="search">'+icon('search')+'<input id="conn-q" type="search" maxlength="60" autocomplete="off"></form><button type="button" id="caps-close" title="'+escape(t('caps.close'))+'" aria-label="'+escape(t('caps.close'))+'">'+icon('close')+'</button></header>'+
  '<div id="caps-tabs"></div>'+
  '<div id="caps-panel-connectors" class="caps-panel" role="tabpanel" aria-labelledby="caps-tab-connectors">'+
   '<div id="conn-body" class="cn-body"></div></div>'+
  '<div id="caps-panel-skills" class="caps-panel" role="tabpanel" aria-labelledby="caps-tab-skills" hidden><div id="caps-skills"></div></div>'+
  '<div id="caps-panel-mcp" class="caps-panel" role="tabpanel" aria-labelledby="caps-tab-mcp" hidden><div id="caps-mcp"></div></div>'
 d.showModal()
 capsUi.card=null
 $('caps-close').onclick=()=>d.close()
 $('conn-q').value=connUi.q
 $('conn-q').oninput=e=>capsQuery(e.target.value||'')
 $('conn-q').focus()
 d.onkeydown=e=>{
  const tab=e.target.closest?.('[data-caps-tab]')
  if(tab&&(e.key==='ArrowRight'||e.key==='ArrowLeft')){
   e.preventDefault()
   const next=CAPS_TABS[(CAPS_TABS.indexOf(capsUi.tab)+(e.key==='ArrowRight'?1:CAPS_TABS.length-1))%CAPS_TABS.length]
   capsSelectTab(next).then(()=>$('caps-tab-'+next)?.focus()).catch(err=>tell(String(err?.message??err)))
   return
  }
  const card=e.target.closest?.('[data-skill]')
  if(card&&e.altKey&&(e.key==='ArrowRight'||e.key==='ArrowLeft')){
   e.preventDefault()
   const col=CAPS_SKILL_COLS.indexOf(card.dataset.state)
   const to=CAPS_SKILL_COLS[col+(e.key==='ArrowRight'?1:-1)]
   if(to)capsSkillMove(card.dataset.skill,to).catch(err=>tell(String(err?.message??err)))
  }
 }
 d.ondragstart=e=>{
  const c=e.target.closest?.('[data-skill]')
  if(!c)return
  capsDrag=c.dataset.skill
  if(e.dataTransfer){e.dataTransfer.setData('text/plain',capsDrag);e.dataTransfer.effectAllowed='move'}
 }
 d.ondragover=e=>{const col=e.target.closest?.('[data-caps-drop]');if(col){e.preventDefault();col.classList.add('over')}}
 d.ondragleave=e=>{const col=e.target.closest?.('[data-caps-drop]');if(col)col.classList.remove('over')}
 d.ondrop=e=>{
  const col=e.target.closest?.('[data-caps-drop]')
  if(!col)return
  e.preventDefault()
  col.classList.remove('over')
  const name=String(e.dataTransfer?.getData('text/plain')||capsDrag||'')
  capsDrag=''
  if(name)capsSkillMove(name,col.dataset.capsDrop).catch(err=>tell(String(err?.message??err)))
 }
 d.onchange=e=>{skillHub().change(e.target)}
 d.onsubmit=e=>{
  const id=e.target.id
  if(id==='connect-ask'){e.preventDefault();const text=$('connect-say').value.trim();if(text)askAssistant(t('connect.add.say',{text})).catch(fail);return}
  if(id==='connect-paste'){
   e.preventDefault()
   rpc({op:'connectOpen',text:$('connect-config').value}).then(card=>{capsUi.card=card;capsPaint();d.querySelector('[data-connect-form] input,[data-connect-form] button')?.focus()}).catch(err=>tell(localize(String(err?.message??err))))
   return
  }
  if(id==='caps-search'){e.preventDefault();if(capsUi.tab==='skills'&&hub.view==='online')skillHub().submit().catch(err=>tell(String(err?.message??err)))}
 }
 d.onclick=async e=>{
  const hb=e.target.closest('[data-hub]')
  if(hb){await skillHub().click(hb);return}
  const tab=e.target.closest('[data-caps-tab]')
  if(tab){await capsSelectTab(tab.dataset.capsTab);return}
  const sm=e.target.closest('[data-skill-move]')
  if(sm){
   const col=CAPS_SKILL_COLS.indexOf(sm.closest('[data-state]')?.dataset.state||'active')
   const to=CAPS_SKILL_COLS[col+(sm.dataset.skillMove==='right'?1:-1)]
   if(to)await capsSkillMove(sm.dataset.skill,to)
   return
  }
  const sn=e.target.closest('[data-skill-snooze]')
  if(sn){capsUi.skills=await rpc({op:'skillSnooze',name:sn.dataset.skillSnooze,project:capsProject()});capsPaint();return}
  const sp=e.target.closest('[data-skill-preview]')
  if(sp){
   const s=await rpc({op:'skillPreview',name:sp.dataset.skillPreview,project:capsProject()})
   modal(String(s.name??''),'<pre class="caps-preview">'+escape(String(s.body??''))+'</pre>'+
    (s.truncated?'<small>'+escape(t('caps.skill.truncated'))+'</small>':'')+
    '<small class="caps-src">'+escape(String(s.source??''))+'</small>',async()=>{},t('caps.close'),'',true)
   return
  }
  const ma=e.target.closest('[data-mcp-act]')
  if(ma){
   const name=ma.dataset.mcp,row=(capsUi.mcp||[]).find(r=>r.name===name)
   if(!row)return
   if(ma.dataset.mcpAct==='test')await mcpCheck(name)
   else if(ma.dataset.mcpAct==='remove'){if(!await mcpDrop(name,capsUi.mcp))return}
   else if(ma.dataset.mcpAct==='disconnect')await rpc({op:'mcpDisconnect',name})
   else if(ma.dataset.mcpAct==='toggle')await rpc({op:'mcpToggle',name,enabled:!row.enabled})
   capsUi.mcp=await rpc({op:'mcpList'})
   capsPaint()
   return
  }
  const f=e.target.closest('[data-conn-cat]')
  if(f){connUi.cat=f.dataset.connCat;connPaint();document.querySelector('[data-conn-cat="'+connUi.cat+'"]')?.focus();return}
  const b=e.target.closest('[data-conn]')
  if(!b)return
  const slug=b.dataset.slug,action=b.dataset.conn
  try{
   if(action==='back'){capsUi.card=null;await capsLoadTab(capsUi.tab);capsPaint();return}
   if(action==='ask'){await askAssistant(t('connect.add.say',{text:connUi.q.trim()}));return}
   if(action==='connect'){capsUi.card=await rpc({op:'connectOpen',service:slug});capsPaint()
    // 点的就是“登录”，内置目录里的直接打开浏览器，不再多点一次。
    const c=capsUi.card,form=d.querySelector('[data-connect-form]');if(form&&c.known&&c.auth==='login'&&!c.fields.length&&!c.replaces){connectUi.submit(form).catch(fail);return}
    d.querySelector('[data-connect-form] input,[data-connect-form] button')?.focus();return}
   if(action==='probe'){connUi.probes[slug]=await rpc({op:'connectorProbe',slug});connPaint();return}
   if(action==='install')await rpc({op:'connectorInstall',slug})
   else if(action==='test')await mcpCheck(slug)
   else if(action==='on'||action==='off')await rpc({op:'mcpToggle',name:slug,enabled:action==='on'})
   else if(action==='remove'&&!await mcpDrop(slug,connUi.servers))return
   await connLoad();connPaint()
  }catch(err){tell(String(err?.message??err))}
 }
 try{await capsLoadTab(capsUi.tab)}catch(e){
  if(capsUi.tab==='connectors')$('conn-body').innerHTML='<p class="cn-empty">'+escape(String(e?.message??e))+'</p>'
  else tell(String(e?.message??e))
 }
 capsPaint()
}

// ===== 群聊面板：主 agent 建群后直接出现在对话里，桌面定时取新发言 =====
const groupUi={list:[],views:new Map(),avatars:[],chat:null,timer:null,ready:false}
const GROUP_POLL_MS=4000
async function groupLoad(){
 const chat=state.thread?.id
 if(chat==null){groupUi.list=[];groupUi.views=new Map();groupUi.ready=false;return}
 if(!groupUi.avatars.length){const r=await rpc({op:'groupRoster'}).catch(()=>null);groupUi.avatars=r?.avatars||[]}
 const list=await rpc(payload('groupList')).catch(()=>[])
 if(state.thread?.id!==chat)return
 groupUi.list=Array.isArray(list)?list:[]
 groupUi.ready=true
 const views=new Map()
 for(const g of groupUi.list)views.set(g.id,await rpc(payload('groupGet',{group:g.id})).catch(()=>null))
 groupUi.views=views
}
function syncGroupTimer(){
 const hasOpen=groupUi.list.some(g=>g?.status==='open')
 if(!hasOpen&&groupUi.timer){clearInterval(groupUi.timer);groupUi.timer=null}
 else if(hasOpen&&!groupUi.timer){
  groupUi.timer=setInterval(()=>{if(!document.hidden&&state.thread?.id!=null)groupLoad().then(groupPaint).catch(()=>{})},GROUP_POLL_MS)
 }
}
function groupPaint(){
 syncGroupTimer()
 const host=document.querySelector('#group-panels')
 if(host){
  const html=groupPanelsHtml()
  if(host._html!==html){host._html=html;host.innerHTML=html}
 }
 syncNextIdeas()
}
function groupAvatarHtml(avatar,name){
 const a=groupUi.avatars.find(x=>x.id===avatar)
 if(!a)return '<span class="gav">'+escape(String(name||'?').slice(0,1))+'</span>'
 return '<span class="gav" title="'+escape(a.label)+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+escape(a.path)+'"/></svg></span>'
}
function groupPanelHtml(g,view){
 if(!g)return ''
 const members=view?.members||[],log=view?.messages||[],open=g.status==='open'
 const head='<header class="gp-head"><div class="gp-title"><strong>'+escape(g.title)+'</strong><div class="gp-topic">'+escape(g.topic||'')+'</div></div>'+
  '<div class="gp-members">'+members.map(m=>'<span class="gp-member">'+groupAvatarHtml(m.avatar,m.name)+escape(m.name)+'</span>').join('')+'</div></header>'
 const body='<div class="gp-log">'+log.map(m=>'<div class="gp-msg'+(m.speaker==='owner'?' own':'')+'">'+groupAvatarHtml(m.avatar,m.name)+
  '<div><div class="gp-name">'+escape(m.name||m.speaker)+'</div><div class="gp-body">'+escape(m.body)+'</div></div></div>').join('')+'</div>'
 const act=open?'<div class="gp-actions"><input id="group-say-'+g.id+'" maxlength="20000" placeholder="'+escape(t('group.sayPlaceholder'))+'">'+
  '<button type="button" data-go="groupSay" data-id="'+g.id+'">'+escape(t('group.say'))+'</button>'+
  '<button type="button" data-go="groupNext" data-id="'+g.id+'">'+escape(t('group.next'))+'</button>'+
  '<button type="button" data-go="groupClose" data-id="'+g.id+'">'+escape(t('group.close'))+'</button></div>':''
 return '<section class="gp" data-group="'+g.id+'">'+head+body+act+'</section>'
}
function groupPanelsHtml(){
 const chat=state.thread?.id
 if(chat==null){if(groupUi.timer){clearInterval(groupUi.timer);groupUi.timer=null}return ''}
 if(groupUi.chat!==chat){groupUi.chat=chat;groupUi.list=[];groupUi.views=new Map();groupUi.ready=false;syncGroupTimer();groupLoad().then(groupPaint).catch(()=>{})}
 syncGroupTimer()
 return groupUi.list.map(g=>groupPanelHtml(g,groupUi.views.get(g.id))).join('')
}
async function groupAction(action,id){
 const g=Number(id)
 if(action==='groupSay'){
  const box=document.querySelector('#group-say-'+g)
  const text=String(box?.value??'').trim()
  if(!text)return
  await rpc(payload('groupSay',{group:g,body:text}))
  if(box)box.value=''
 }else if(action==='groupNext')await rpc(payload('groupTurn',{group:g}))
 else if(action==='groupClose')await rpc(payload('groupClose',{group:g}))
 await groupLoad();groupPaint()
}

// 发送旁圆环：低于 80% 保持默认色，满了也只用琥珀，不催用户操作。
export function ctxLevel(ratio=0){
 return (Number(ratio)||0)>=0.8?'mid':'ok'
}
export function ctxRingSvg(ratio){
 const pct=Math.round(Math.min(1,Math.max(0,Number(ratio)||0))*1000)/10
 return '<svg class="ctx-ring-svg" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle class="ctx-ring-track" cx="10" cy="10" r="8" pathLength="100"/>'+
  '<circle class="ctx-ring-bar" cx="10" cy="10" r="8" pathLength="100" stroke-dasharray="'+pct+' 100" transform="rotate(-90 10 10)"/></svg>'
}
const oneLine=(s,max=240)=>{const v=String(s??'').replace(/\s+/g,' ').trim();return v.length>max?v.slice(0,max)+'…':v}
const CTX_KEYS=['messages','summary','tools','system','skills','memory']
const CTX_LIMITS=[64000,128000,200000,400000,1000000]
const CTX_AUTO_CAP=400000
const ctxNum=n=>{const v=Number(n);return Number.isFinite(v)?Math.max(0,v):0}
export function ctxTokens(n){
 const v=Math.round(ctxNum(n))
 if(getLang()==='zh'){
  if(v>=10000){const w=Math.round(v/1000)/10;return (Number.isInteger(w)?String(w):w.toFixed(1))+'\u4e07'}
  return v.toLocaleString('zh-CN')
 }
 if(v>=1e6){const m=Math.round(v/1e5)/10;return (Number.isInteger(m)?String(m):m.toFixed(1))+'M'}
 if(v>=1000){const k=Math.round(v/100)/10;return (Number.isInteger(k)?String(k):k.toFixed(1))+'k'}
 return String(v)
}
function ctxAgo(ms,now=Date.now()){
 const diff=Math.max(0,now-(Number(ms)||0))
 if(diff<60000)return t('ctx.ago.now')
 const mins=Math.floor(diff/60000)
 if(mins<60)return t('ctx.ago.minutes',{n:mins})
 const hours=Math.floor(mins/60)
 if(hours<24)return t('ctx.ago.hours',{n:hours})
 return t('ctx.ago.days',{n:Math.floor(hours/24)})
}
function ctxPct(part,limit,digits=0){
 if(!(limit>0))return digits?((0).toFixed(digits)+'%'):'0%'
 const n=part/limit*100
 return (digits?n.toFixed(digits):String(Math.round(n)))+'%'
}
// 没有 view 的旧数据退回 status/meta 的 used 与 budget，避免面板空白或抛错。
function ctxViewOf(st){
 const ctx=st?.context||{},view=ctx.view
 if(view&&typeof view==='object'){
  const limit=ctxNum(view.limit)||ctxNum(view.window)
  const window=ctxNum(view.window)||limit
  const parts=Array.isArray(view.parts)?view.parts.filter(p=>p&&CTX_KEYS.includes(p.key)&&ctxNum(p.tokens)>0).map(p=>({key:p.key,tokens:ctxNum(p.tokens)})):[]
  const used=ctxNum(view.used)||parts.reduce((s,p)=>s+p.tokens,0)
  return {used,limit,window,auto:view.auto!==false,parts,compacting:!!view.compacting,compactedAt:view.compactedAt??st.summary?.updated??null}
 }
 const status=ctx.status||{},meta=ctx.meta||{}
 const used=ctxNum(status.used??meta.used),limit=ctxNum(status.budget??meta.budget)
 return {used,limit,window:limit,auto:true,parts:used?[{key:'messages',tokens:used}]:[],compacting:false,compactedAt:st.summary?.updated??null}
}
export function contextPanelHtml(st,open=false){
 const th=st?.thread,ctx=st?.context
 if(!th||!ctx)return ''
 const view=ctxViewOf(st),limit=view.limit,used=view.used
 const ratio=limit>0?used/limit:0,pct=Math.round(ratio*100),level=ctxLevel(ratio)
 const ringLabel=t('ctx.ringHint',{pct})
 const pair=ctxTokens(used)+' / '+ctxTokens(limit)
 // 页面安全策略不许内联样式，宽度只能写成 SVG 属性。
 const scale=Math.max(limit,used,1),wide=n=>Math.round(n/scale*10000)/100
 let at=0
 const segs=view.parts.map(p=>{const x=at;at+=p.tokens;return '<rect class="ctx-seg ctx-k-'+p.key+'" x="'+wide(x)+'" y="0" width="'+wide(p.tokens)+'" height="6"/>'}).join('')
 const free=Math.max(0,limit-used)
 const rows=view.parts.map(p=>'<li class="ctx-row"><i class="ctx-swatch ctx-k-'+p.key+'" aria-hidden="true"></i><span class="ctx-name">'+escape(t('ctx.part.'+p.key))+'</span><span class="ctx-qty">'+escape(ctxTokens(p.tokens))+'</span><span class="ctx-pct">'+escape(ctxPct(p.tokens,limit,1))+'</span></li>').join('')
  +'<li class="ctx-row ctx-free"><i class="ctx-swatch ctx-k-free" aria-hidden="true"></i><span class="ctx-name">'+escape(t('ctx.free'))+'</span><span class="ctx-qty">'+escape(ctxTokens(free))+'</span><span class="ctx-pct">'+escape(ctxPct(free,limit,1))+'</span></li>'
 const autoCap=Math.min(view.window||CTX_AUTO_CAP,CTX_AUTO_CAP)
 const chosen=view.auto?'auto':String(Math.round(limit)||'')
 const opts=[['auto',t('ctx.autoLimit',{limit:ctxTokens(autoCap)})]]
 for(const n of CTX_LIMITS)if(!view.window||n<=view.window)opts.push([String(n),ctxTokens(n)])
 if(chosen!=='auto'&&chosen&&!opts.some(([v])=>v===chosen)&&(!view.window||Number(chosen)<=view.window))opts.push([chosen,ctxTokens(chosen)])
 const select='<select id="ctx-limit" aria-label="'+escape(t('ctx.limitLabel'))+'">'+opts.map(([v,label])=>'<option value="'+escape(v)+'"'+(v===chosen?' selected':'')+'>'+escape(label)+'</option>').join('')+'</select>'
 const foot=view.compacting?'<p class="ctx-foot" role="status">'+escape(t('ctx.compacting'))+'</p>'
  :(view.compactedAt||st.summary)?'<button type="button" class="ctx-foot" data-go="ctxEdit">'+escape(t('ctx.compactedAgo',{time:ctxAgo(view.compactedAt||st.summary?.updated||Date.now())}))+'</button>':''
 return '<details class="ctx-panel" id="ctx-panel"'+(open?' open':'')+'><summary class="ctx-ring ctx-'+level+'" title="'+escape(ringLabel)+'" aria-label="'+escape(ringLabel)+'">'+ctxRingSvg(ratio)+'</summary>'+
  '<div class="ctx-body"><p class="ctx-title">'+escape(t('ctx.title'))+'</p>'+
  '<p class="ctx-meter"><span>'+escape(t('ctx.used',{pct}))+'</span><span class="ctx-pair">'+escape(pair)+'</span></p>'+
  '<svg class="ctx-bar" viewBox="0 0 100 6" preserveAspectRatio="none" role="img" aria-label="'+escape(t('ctx.used',{pct})+' · '+pair)+'">'+segs+'</svg>'+
  '<ul class="ctx-parts">'+rows+'</ul>'+
  '<div class="ctx-auto"><span class="tip" title="'+escape(t('ctx.autoHint'))+'">'+escape(t('ctx.auto'))+'</span>'+select+'</div>'+
  foot+'</div></details>'
}
// 摘要编辑与移除；上限下拉改完即提交。dialog() 在已有摘要框时返回 null。
export function contextActions({rpc,state,tell,ask,dialog,refresh}){
 const scoped=(st,op,extra={})=>({op,...(st.view==='standalone'?{scope:'standalone'}:{project:st.current?.id}),chat:st.thread?.id,...extra})
 const message=e=>localize(e?.message||String(e))
 const editable=()=>{const st=state();return st?.thread&&!st.thread.archived?st:null}
 function editor(title,text,save,onRemove){
  const d=dialog()
  if(!d)return null
  d.className='summary-dialog'
  d.innerHTML='<div class="summary-body"><header><h2>'+escape(title)+'</h2></header>'+
   '<label>'+escape(t('ctx.dialogField'))+'<textarea id="summary-text" maxlength="100000">'+escape(text)+'</textarea></label>'+
   '<small class="danger" role="alert" hidden></small>'+
   '<footer>'+(onRemove?'<button type="button" data-sum="remove">'+escape(t('ctx.removeSummary'))+'</button>':'')+
   '<button type="button" data-sum="cancel">'+escape(t('common.cancel'))+'</button><button type="button" data-sum="save" class="primary">'+escape(t('ctx.save'))+'</button></footer></div>'
  const showError=msg=>{const el=d.querySelector('[role=alert]');if(el){el.textContent=msg;el.hidden=!msg}}
  let saving=false
  d.onclick=async ev=>{
   const b=ev.target?.closest?.('[data-sum]')
   if(!b)return
   if(b.dataset.sum==='cancel')return d.close()
   if(b.dataset.sum==='remove'){d.close();return onRemove?.()}
   if(saving)return
   const value=d.querySelector('textarea')?.value??''
   if(!value.trim())return showError(t('ctx.empty'))
   saving=true
   const buttons=[...(d.querySelectorAll?.('[data-sum]')||[])]
   for(const x of buttons)x.disabled=true
   try{await save(value);d.close()}
   catch(e){showError(message(e));tell(message(e))}
   finally{saving=false;for(const x of buttons)x.disabled=false}
  }
  d.showModal()
  d.querySelector('textarea')?.focus?.()
  return d
 }
 function edit(){
  const st=editable()
  if(!st?.summary)return null
  const sum=st.summary,chat=st.thread.id
  // 保留原有来源，不因编辑丢失承接关系。
  const keep=sum.source!=null?{source:sum.source,sourceTitle:sum.sourceTitle||''}:{}
  return editor(t('ctx.editTitle'),sum.summary,async summary=>{
   await rpc(scoped(st,'saveSummary',{summary,...keep}))
   await refresh(chat)
   tell(t('ctx.saved'))
  },()=>remove())
 }
 async function remove(){
  const st=editable()
  if(!st?.summary)return
  if(!await ask(t('ctx.removeTitle'),t('ctx.removeConfirm'),t('ctx.removeSummary')))return
  try{await rpc(scoped(st,'clearSummary'))}
  catch(e){tell(message(e));return}
  await refresh(st.thread.id)
  tell(t('ctx.removed'))
 }
 async function setLimit(value){
  const st=editable()
  if(!st)return
  const budget=value==null||value===''||value==='auto'?null:Number(value)
  if(budget!==null&&(!Number.isInteger(budget)||budget<8000||budget>2000000))return
  try{await rpc({op:'setContextLimits',budget,maxMessages:null})}
  catch(e){tell(message(e));return}
  await refresh(st.thread.id)
 }
 return {edit,remove,setLimit}
}
function summaryDialog(){
 if($('summary-dialog'))return null
 const d=document.createElement('dialog')
 d.id='summary-dialog'
 document.body.append(d)
 d.addEventListener('close',()=>d.remove())
 return d
}
const ctxActions=contextActions({
 rpc,state:()=>state,tell,ask:askConfirm,dialog:summaryDialog,
 refresh:chat=>refresh(state.current?.id,false,chat)
})
// ===== 数据备份与迁移：设置「常规」里的导出整包、选择备份文件、预览冲突后导入 =====
const BACKUP_CHOICES=['overwrite','keep','skip']
const BACKUP_KIND_ORDER=['project','chat','connection','entry','file']
const BACKUP_FILE_MAX=200*1024*1024
const holdButton=(button,label)=>{
 if(!button)return ()=>{}
 const prev=button.textContent
 button.disabled=true
 if(label)button.textContent=label
 return ()=>{button.disabled=false;if(label)button.textContent=prev}
}
const backupKindLabel=k=>{const key='backup.kind.'+k,v=t(key);return v===key?String(k):v}
const backupNum=v=>Number.isFinite(Number(v))?Number(v):0
const backupTime=s=>{const d=new Date(s);return s&&!Number.isNaN(d.getTime())?d.toLocaleString(localeTag()):String(s||t('common.unknown'))}
export function backupSectionHtml(){
 return '<div class="backup-section" id="backup-section"><h3>'+tip('backup.heading','backup.intro')+'</h3>'+
  '<div class="backup-row"><label class="backup-check"><input type="checkbox" id="backup-keys"> <span>'+escape(t('backup.includeKeys'))+'</span></label>'+
  '<small class="desktop-warn backup-warn" id="backup-keys-warn" role="alert" hidden>'+escape(t('backup.keysWarn'))+'</small></div>'+
  '<div class="group backup-actions">'+btn('backupExport',t('backup.export'),'','primary')+btn('backupPick',t('backup.pick'),'','','',t('backup.importNote'))+
  '<input type="file" id="backup-file" accept=".json,application/json" hidden></div>'+
  '</div>'
}
// 保存导出文件：桌面端交给 Tauri 另存（取消返回空），浏览器端用 <a download> 下载。返回 {path} / {download} / null。
export async function saveBackupFile({filename,text},{isDesktop=inApp,invoke=(cmd,args)=>window.__TAURI__.core.invoke(cmd,args),doc=globalThis.document,url=globalThis.URL,defer=setTimeout}={}){
 if(isDesktop){
  const path=await invoke('export_backup',{filename,content:text})
  return path?{path}:null
 }
 const a=doc.createElement('a')
 a.download=filename
 a.href=url.createObjectURL(new Blob([text],{type:'application/json'}))
 a.click()
 defer(()=>url.revokeObjectURL(a.href),3000)
 return {download:filename}
}
function backupMissingHtml(list){
 if(!list?.length)return ''
 return '<section class="backup-part"><h3>'+escape(t('backup.missingHeading',{count:list.length}))+'</h3><ul class="backup-missing">'+
  list.map(m=>'<li><strong>'+escape(m?.name)+'</strong><code>'+escape(m?.path)+'</code><small class="backup-warn">'+escape(t('backup.missingNote'))+'</small></li>').join('')+'</ul></section>'
}
function backupChoiceSelect(id,key,value){
 return '<select data-key="'+escape(id)+'" aria-label="'+escape(t('backup.choiceLabel',{key}))+'">'+
  BACKUP_CHOICES.map(c=>'<option value="'+c+'"'+(c===value?' selected':'')+'>'+escape(t('backup.choice.'+c))+'</option>').join('')+'</select>'
}
function backupPreviewHtml(p,conflicts){
 const s=p?.summary||{}
 const rows=Object.entries(s.tables||{}).filter(([,n])=>backupNum(n)>0)
 const tables=rows.length?'<ul class="backup-tables">'+rows.map(([name,n])=>'<li><code>'+escape(name)+'</code><b>'+backupNum(n)+'</b></li>').join('')+'</ul>':'<small>'+escape(t('backup.noRows'))+'</small>'
 const summary='<section class="backup-part"><h3>'+escape(t('backup.summaryHeading'))+'</h3><ul class="backup-facts">'+
  '<li>'+escape(t('backup.exportedAt',{time:backupTime(s.exportedAt)}))+'</li>'+
  '<li>'+escape(t('backup.appVersion',{version:s.appVersion||t('common.unknown')}))+'</li>'+
  '<li>'+escape(t(s.includeKeys?'backup.keysIncluded':'backup.keysExcluded'))+'</li>'+
  '<li>'+escape(t('backup.filesCount',{count:backupNum(s.files)}))+'</li>'+
  '<li>'+escape(t(p?.empty?'backup.targetEmpty':'backup.targetNotEmpty'))+'</li></ul>'+
  (s.includeKeys?'<p class="backup-alert" role="alert">'+escape(t('backup.keysIncludedWarn'))+'</p>':'')+tables+'</section>'
 const kinds=[...new Set(conflicts.map(c=>c.kind))].sort((a,b)=>{
  const ia=BACKUP_KIND_ORDER.indexOf(a),ib=BACKUP_KIND_ORDER.indexOf(b)
  return (ia<0?99:ia)-(ib<0?99:ib)||String(a).localeCompare(String(b))
 })
 const groups=kinds.map(kind=>{
  const items=conflicts.filter(c=>c.kind===kind)
  return '<div class="backup-group"><header><strong>'+escape(t('backup.group',{label:backupKindLabel(kind),count:items.length}))+'</strong>'+
   '<button type="button" class="small" data-bk="kind" data-kind="'+escape(kind)+'" data-value="overwrite">'+escape(t('backup.kindOverwrite'))+'</button>'+
   '<button type="button" class="small" data-bk="kind" data-kind="'+escape(kind)+'" data-value="keep">'+escape(t('backup.kindKeep'))+'</button></header>'+
   '<ul>'+items.map(c=>'<li><code>'+escape(c.key)+'</code>'+backupChoiceSelect(c.id,c.key,'keep')+'</li>').join('')+'</ul></div>'
 }).join('')
 const conflictPart='<section class="backup-part"><h3>'+escape(t('backup.conflictsHeading',{count:conflicts.length}))+'</h3>'+
  (conflicts.length?'<div class="backup-bulk"><button type="button" class="small" data-bk="all" data-value="overwrite">'+escape(t('backup.allOverwrite'))+'</button><button type="button" class="small" data-bk="all" data-value="keep">'+escape(t('backup.allKeep'))+'</button></div>'+groups:'<small>'+escape(t('backup.noConflicts'))+'</small>')+'</section>'
 return '<div class="backup-body"><header><h2>'+escape(t('backup.previewTitle'))+'</h2></header>'+summary+backupMissingHtml(p?.missingPaths)+conflictPart+
  '<small class="backup-status" role="status"></small><small class="danger" role="alert" hidden></small>'+
  '<footer><button type="button" data-bk="cancel">'+escape(t('common.cancel'))+'</button><button type="button" data-bk="apply" class="primary">'+escape(t('backup.start'))+'</button></footer></div>'
}
function backupResultHtml(r){
 const imported=r?.imported||{},updated=r?.updated||{},skipped=r?.skipped||{}
 const names=[...new Set([...Object.keys(imported),...Object.keys(updated),...Object.keys(skipped)])]
 const sum=o=>Object.values(o).reduce((a,n)=>a+backupNum(n),0)
 const rows=names.filter(n=>backupNum(imported[n])||backupNum(updated[n])||backupNum(skipped[n])).map(n=>'<tr><td><code>'+escape(n)+'</code></td><td>'+backupNum(imported[n])+'</td><td>'+backupNum(updated[n])+'</td><td>'+backupNum(skipped[n])+'</td></tr>').join('')
 const files=r?.files||{}
 const warnings=Array.isArray(r?.warnings)?r.warnings:[]
 return '<div class="backup-body"><header><h2>'+escape(t('backup.resultTitle'))+'</h2></header>'+
  '<p class="backup-totals">'+escape(t('backup.resultTotals',{imported:sum(imported),updated:sum(updated),skipped:sum(skipped)}))+'</p>'+
  (rows?'<table class="backup-table"><thead><tr><th>'+escape(t('backup.colTable'))+'</th><th>'+escape(t('backup.colImported'))+'</th><th>'+escape(t('backup.colUpdated'))+'</th><th>'+escape(t('backup.colSkipped'))+'</th></tr></thead><tbody>'+rows+'</tbody></table>':'')+
  '<p>'+escape(t('backup.resultFiles',{written:backupNum(files.written),overwritten:backupNum(files.overwritten),skipped:backupNum(files.skipped)}))+'</p>'+
  (r?.remapped?'<small>'+escape(t('backup.remapped'))+'</small>':'')+
  (r?.preImportBackup?'<p class="backup-path">'+escape(t('backup.preBackup'))+' <code>'+escape(r.preImportBackup)+'</code></p>':'')+
  backupMissingHtml(r?.missingPaths)+
  (warnings.length?'<section class="backup-part"><h3>'+escape(t('backup.warningsHeading'))+'</h3><ul class="backup-warnings">'+warnings.map(w=>'<li>'+escape(localize(String(w??'')))+'</li>').join('')+'</ul></section>':'')+
  '<footer><button type="button" data-bk="close" class="primary">'+escape(t('common.close'))+'</button></footer></div>'
}
// 导出、预览、导入的流程。依赖由调用方注入：dialog(id) 返回新的 <dialog>（已有同 id 打开时返回 null），
// save(result) 保存导出文件，ask(title,message,ok) 为页内确认，refresh() 在导入成功后刷新状态。
export function backupActions({rpc,tell,ask,dialog,refresh,save}){
 const message=e=>localize(e?.message||String(e))
 async function exportAll(includeKeys,button){
  const release=holdButton(button,t('backup.exporting'))
  try{
   const r=await rpc({op:'backupExport',includeKeys:!!includeKeys})
   const saved=await save(r)
   if(saved?.path)tell(t('chat.exportSaved',{path:saved.path}))
   else if(saved?.download)tell(t('backup.downloadStarted',{filename:saved.download}))
   return saved
  }catch(e){tell(message(e));return null}
  finally{release()}
 }
 async function preview(file,button){
  if(!file)return null
  if(backupNum(file.size)>BACKUP_FILE_MAX){tell(t('backup.tooLarge'));return null}
  const release=holdButton(button,t('backup.reading'))
  let text,p
  try{
   text=await file.text()
   p=await rpc({op:'backupPreview',text})
  }catch(e){tell(message(e));return null}
  finally{release()}
  return open(text,p||{})
 }
 function open(text,p){
  const d=dialog('backup-dialog')
  if(!d){tell(t('backup.dialogBusy'));return null}
  // 同一项冲突只出现一次；decisions 默认全部「保留」。
  const conflicts=[],decisions={}
  for(const c of Array.isArray(p.conflicts)?p.conflicts:[]){
   const id=String(c?.kind)+':'+String(c?.key)
   if(Object.hasOwn(decisions,id))continue
   decisions[id]='keep'
   conflicts.push({kind:String(c?.kind),key:String(c?.key),id})
  }
  d.className='backup-dialog'
  d.innerHTML=backupPreviewHtml(p,conflicts)
  let applying=false
  const buttons=()=>[...(d.querySelectorAll?.('[data-bk]')||[])]
  const status=msg=>{const el=d.querySelector('[role=status]');if(el)el.textContent=msg}
  const showError=msg=>{const el=d.querySelector('[role=alert].danger')||d.querySelector('[role=alert]');if(el){el.textContent=msg;el.hidden=!msg}}
  const sync=()=>{for(const s of d.querySelectorAll?.('select[data-key]')||[])if(Object.hasOwn(decisions,s.dataset.key))s.value=decisions[s.dataset.key]}
  const setAll=(kind,value)=>{
   if(!BACKUP_CHOICES.includes(value))return
   for(const c of conflicts)if(kind==null||c.kind===kind)decisions[c.id]=value
   sync()
  }
  async function apply(){
   applying=true
   const ok=await ask(t('backup.confirmTitle'),conflicts.length?t('backup.confirmBodyConflicts',{count:conflicts.length}):t('backup.confirmBody'),t('backup.start'))
   if(!ok){applying=false;return null}
   const locked=buttons()
   for(const b of locked)b.disabled=true
   const release=holdButton(d.querySelector('[data-bk=apply]'),t('backup.importing'))
   for(const s of d.querySelectorAll?.('select[data-key]')||[])s.disabled=true
   showError('');status(t('backup.importing'))
   let r
   try{r=await rpc({op:'backupApply',text,decisions:{...decisions}})}
   catch(e){
    applying=false
    release()
    for(const b of locked)b.disabled=false
    for(const s of d.querySelectorAll?.('select[data-key]')||[])s.disabled=false
    status('');showError(message(e));tell(message(e))
    return null
   }
   applying=false
   d.close()
   const out=dialog('backup-result')
   if(out){
    out.className='backup-dialog'
    out.innerHTML=backupResultHtml(r||{})
    out.onclick=ev=>{if(ev.target?.closest?.('[data-bk=close]'))out.close()}
    out.showModal()
   }
   tell(t('backup.importDone'))
   try{await refresh()}catch(e){tell(message(e))}
   return out
  }
  d.onchange=ev=>{
   const el=ev.target,id=el?.dataset?.key
   if(id!=null&&Object.hasOwn(decisions,id)&&BACKUP_CHOICES.includes(el.value))decisions[id]=el.value
  }
  d.oncancel=ev=>{if(applying)ev.preventDefault?.()}
  d.onclick=ev=>{
   const b=ev.target?.closest?.('[data-bk]')
   if(!b||applying)return
   const act=b.dataset.bk
   if(act==='cancel')return d.close()
   if(act==='all')return setAll(null,b.dataset.value)
   if(act==='kind')return setAll(b.dataset.kind,b.dataset.value)
   if(act==='apply')return apply()
  }
  d.showModal()
  return d
 }
 return {exportAll,preview,open}
}
function backupDialog(id){
 if($(id))return null
 const d=document.createElement('dialog')
 d.id=id
 document.body.append(d)
 d.addEventListener('close',()=>d.remove())
 return d
}
const backupUi=backupActions({
 rpc,tell,ask:askConfirm,dialog:backupDialog,save:r=>saveBackupFile(r||{}),
 // 导入可能改变语言、上下文设置等，刷新后重绘仍打开的设置面板。
 refresh:async()=>{await refresh();if($('settings').open)openSettings(settingsTab)}
})
const LEVEL_KEYS=['full','ask','none']
const levelLabel=k=>t('perm.level.'+k)
// 输入框旁显示对话所在的文件夹和权限颜色；还没选时不显示，从附件里选，免得两个入口重复。
// 权限待确认或被拒绝只用状态点和颜色提示；允许、拒绝、撤销都收进弹窗，不再常驻横幅。
let picking=false
async function pickFolder(start=''){
 if(picking)return ''
 picking=true
 try{
  // Windows 桌面版用系统的文件夹窗口（可新建文件夹、收藏夹、地址栏）；其他情况用服务端的选择器。
  if(inApp&&/Windows/i.test(globalThis.navigator?.userAgent||''))try{return await window.__TAURI__.core.invoke('pick_folder',{start:String(start||'')})||''}catch(e){console.error(e)}
  return await rpc({op:'pick'})||''
 }finally{picking=false}
}
export function folderState(st=state){
 const th=st?.thread||{},ac=th.access||{}
 const dir=ac.dir||th.workdir||''
 const mode=ac.mode||'ask',decision=ac.decision||'none'
 const tone=!dir?'':mode==='none'?'none':mode==='full'||decision==='allow'?'ok':decision==='deny'?'deny':'ask'
 return {dir,mode,decision,tone}
}
export function folderChip(st=state){
 const th=st?.thread
 if(!th||th.archived)return ''
 const f=folderState(st)
 if(!f.dir)return ''
 const label=folderName(f.dir),hint=f.dir+' · '+t('folder.hint')
 const mark=f.tone==='ask'||f.tone==='deny'?'<i class="folder-dot" aria-hidden="true"></i>':''
 return '<button type="button" data-go="folder" class="folder-chip'+(f.tone?' '+f.tone:'')+'" title="'+escape(hint)+'" aria-label="'+escape(hint)+'">'+icon('folder')+'<span>'+escape(label)+'</span>'+mark+'</button>'
}
// 输入框旁的权限：当前对话的文件夹和电脑操作一处设好，也能让以后的新对话都这样。
export function permChip(st=state,d=desktopState){
 const th=st?.thread
 if(!th||th.archived)return ''
 const level=d?.level==='control'||d?.level==='read'?d.level:''
 const hint=t('permChat.hint')+(level?' · '+t('desktop.barActive',{level:t('desktop.level.'+level)}):'')
 if(th.managed)return '<button type="button" data-go="chatPerm" class="folder-chip perm-chip managed" title="'+escape(t('managed.chipHint'))+'" aria-label="'+escape(t('managed.chipHint'))+'">'+icon('lock')+'<span>'+escape(t('managed.name'))+'</span></button>'
 return '<button type="button" data-go="chatPerm" class="folder-chip perm-chip'+(level==='control'?' ok':'')+'" title="'+escape(hint)+'" aria-label="'+escape(hint)+'">'+icon('lock')+'<span>'+escape(t('permChat.chip'))+'</span></button>'
}
function paintPermChip(){
 const old=document.querySelector('.compose .perm-chip')
 if(old)old.outerHTML=permChip()
}
export function chatPermHtml(st=state,d=desktopState){
 const f=folderState(st),bot=st?.thread?.kind==='bot'
 const folder=f.dir&&!isCompanionThread(st)?optionCards('dir',t('permChat.folder',{name:folderName(f.dir)}),[['allow',t('permChat.dirAllow'),t('permChat.dirAllowDesc',{dir:f.dir})],['deny',t('permChat.dirDeny'),t('permChat.dirDenyDesc')]],f.mode==='full'?'allow':f.mode==='none'?'deny':f.decision==='none'?'':f.decision)+(f.mode==='ask'?'':'<p class="mnote">'+escape(t('permChat.dirShared'))+'</p>'):''
 const computer=!d?'':d.mode==='off'?'<p class="mnote">'+escape(t('permChat.computerOff'))+'</p>':
  optionCards('computer',t('permChat.computer'),['none','read','control'].map(k=>[k,t('desktop.level.'+k),t(k==='none'&&d.mode!=='ask'?'permChat.computer.never':'permChat.computer.'+k)]),d.level||'none')
 const always=!bot&&(computer.includes('type="radio"')||folder.includes('type="radio"'))
 const managed=bot?'':optionCards('managed',t('managed.how'),[['off',t('managed.ask'),t('managed.askDesc')],['on',t('managed.name'),t('managed.desc')]],st?.thread?.managed?'on':'off')
 const sandbox=!bot&&st?.thread?.managed?sandboxSwitchHtml(st?.settings?.sandbox):''
 return managed+sandbox+folder+computer+(always?'<label class="bot-check"><input type="checkbox" name="always"><span>'+escape(t('permChat.always'))+'</span></label>':'')
}
async function saveChatPerm(v){
 const th=state.thread,wantManaged=v.managed==='on'
 if(v.managed&&wantManaged!==!!th.managed){
  if(wantManaged)setTimeout(()=>openManaged(th.id).catch(fail))
  else await setManaged(false,th.id)
 }
 const ac=th?.access||{},always=v.always==='on',shared=!!ac.mode&&ac.mode!=='ask'
 if(v.dir&&!shared&&v.dir!==ac.decision)await rpc(payload('decideDir',{allow:v.dir==='allow',path:ac.dir}))
 // 没改就不写：否则会把“跟着默认走”悄悄变成单独设置。默认会先问时，“不允许”等于没授权。
 const changed=v.computer&&v.computer!==(desktopState?.level||'none')
 if(changed||always&&v.computer){
  await desktopCall('desktopGrant',{chat:th.id,level:always||v.computer==='none'&&desktopState?.mode==='ask'?null:v.computer})
  if(always)await desktopCall('desktopSetPref',{mode:v.computer==='none'?'ask':v.computer})
 }
 const permission=v.dir==='allow'?'full':'none'
 // 目录已经由默认设置决定时，在这里改的就是那条默认设置。
 if(v.dir&&(shared?permission!==ac.mode:always)){
  await rpc(solo()?{op:'setPermission',permission}:{op:'projectPermission',project:state.current.id,permission})
 }
 await refresh(undefined,false,th.id)
 // 重新探测桌面环境要一两秒，不让弹窗等它。
 if(v.computer&&desktopState){desktopState.level=v.computer==='none'?null:v.computer;if(always)desktopState.mode=v.computer==='none'?'ask':v.computer;paintPermChip()}
 loadDesktop().catch(fail)
 if(!wantManaged||th.managed)tell(t(always?'permChat.savedAlways':'permChat.saved'))
}
// 目录权限行：在弹窗内显示当前目录与权限状态，允许/拒绝/撤销按钮仍走 decideDir / revokeDir。
function accessDetail(ac){
 const note='<details class="permission-note"><summary>'+escape(t('perm.details'))+'</summary>'+escape(t('perm.barNote'))+'</details>'
 const dir='<b class="dir">'+escape(ac.dir)+'</b>'
 const withDir=key=>escape(t(key,{dir:'__DIR__'})).replace('__DIR__',dir)
 if(ac.mode==='none')return '<div class="permission none">'+icon('lock')+'<span>'+escape(t('perm.modeNone'))+'</span>'+note+'</div>'
 if(ac.mode==='full')return '<div class="permission allow">'+icon('lock')+'<span>'+withDir('perm.barFull')+'</span>'+note+'</div>'
 if(ac.decision==='allow')return '<div class="permission allow">'+icon('lock')+'<span>'+withDir('perm.barAllow')+'</span>'+btn('revokeDir',t('perm.revoke'),'','small')+note+'</div>'
 if(ac.decision==='deny')return '<div class="permission deny">'+icon('lock')+'<span>'+escape(t('perm.barDeny'))+'</span>'+btn('allowDir',t('perm.allow'),'','small')+note+'</div>'
 return '<div class="permission ask">'+icon('lock')+'<span>'+withDir('perm.barAsk')+'</span>'+btn('allowDir',t('perm.allow'),'','primary small')+btn('denyDir',t('perm.deny'),'','small')+note+'</div>'
}
// 选择文件夹弹窗：独立对话可选已有文件夹/项目，或输入、浏览任意路径；
// 所选目录已有对应项目就并入该项目，否则成为本对话的工作目录。弹窗内也能处理目录授权。
export function folderDialogHtml(st=state){
 const th=st?.thread||{},ac=th.access||{},f=folderState(st),sa=st?.view==='standalone'
 if(!th.id||th.archived)return ''
 const status=f.dir&&ac.dir?accessDetail(ac):''
 if(!sa&&th.kind!=='bot')return status
 const folders=moveFolders(st).filter(x=>folderKey(x.path)!==folderKey(f.dir))
 return status+moveFolderHtml(folders,f.dir)
}
// ===== 常驻 Bot：设置标签、侧栏入口与概览弹窗、Bot 会话头部 =====
// 所有来自后端或用户输入的文本（名称、指令、路径、规则、错误、summary、description）都经 escape() 输出。
const BOT_POLL_MS=2500
const BOT_RUNS_LIMIT=20
const BOT_CACHE_MS=15000
const BOT_FAILURE_MS=24*60*60*1000
const BOT_LIST_KEY='pharness.botListCollapsed'
let botListCollapsed
const BOT_STATUS_CLASS={running:'run',done:'ok',failed:'bad',skipped:'warn',awaiting_human:'warn'}
const botLabel=(prefix,v)=>{const k=prefix+v,s=t(k);return s===k?String(v??''):s}
const botStatusLabel=s=>botLabel('bot.status.',s)
const botKindLabel=k=>botLabel('bot.kind.',k)
const botIdOf=v=>{const s=String(v??'');return /^\d+$/.test(s)?Number(s):s}
const botMs=v=>{
 if(v==null||v==='')return NaN
 return new Date(typeof v==='string'&&/^\d+$/.test(v)?Number(v):v).getTime()
}
function botStored(key){
 try{return globalThis.localStorage.getItem(key)}catch{return null}
}
const botSeenKey=id=>'pharness.botSeenRun:'+id
function botRunKey(run){
 if(run?.id!=null&&run.id!=='')return 'id:'+run.id
 const end=botMs(run?.ended)
 return Number.isFinite(end)?'end:'+end:''
}
function botFailureUntil(b,now,seenRun){
 const run=b.lastRun
 if(run?.status!=='failed')return 0
 const ended=botMs(run.ended),age=now-ended
 return age>=0&&age<BOT_FAILURE_MS&&seenRun(b.id)!==botRunKey(run)?ended+BOT_FAILURE_MS:0
}
// 后端时间可能是毫秒数或 ISO 字符串；无法解析时原样显示。
export function botTime(v){
 if(v==null||v==='')return ''
 const ms=botMs(v)
 return Number.isNaN(ms)?String(v):new Date(ms).toLocaleString(localeTag(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
}
export function botModelLabel(id,models=[]){
 if(!id||id==='api-auto')return t('assistant.autoRoute')
 return models.find(a=>a.id===id)?.label||String(id)
}
// Bot 头像：内置预设（avatars/bot-1..6.svg）或用户上传的 data URL；未选择时按 Bot 编号轮换默认头像。
const BOT_AVATAR_IDS=['bot-1','bot-2','bot-3','bot-4','bot-5','bot-6']
const BOT_AVATAR_DATA=/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/
const BOT_AVATAR_MAX=400000
export function botAvatarValue(v){
 const s=typeof v==='string'?v.trim():''
 if(BOT_AVATAR_IDS.includes(s))return s
 if(s&&s.length<=BOT_AVATAR_MAX&&BOT_AVATAR_DATA.test(s))return s
 return ''
}
export function botAvatarSrc(b){
 const v=botAvatarValue(b?.avatar)
 if(v)return v.startsWith('data:')?v:'avatars/'+v+'.svg'
 const raw=Number(b?.id),n=Number.isFinite(raw)&&raw>0?Math.trunc(raw):1
 return 'avatars/'+BOT_AVATAR_IDS[(n-1)%BOT_AVATAR_IDS.length]+'.svg'
}
function botAvatarHtml(b,cls='',size=24){
 return '<img class="bot-avatar'+(cls?' '+cls:'')+'" src="'+escape(botAvatarSrc(b))+'" alt="" width="'+size+'" height="'+size+'" decoding="async">'
}
const botWorkers=b=>Array.isArray(b?.workers)?b.workers:[]
const botWorkersHtml=b=>botWorkers(b).length?'<small class="bot-workers-count">'+escape(t('bot.crew.working',{count:botWorkers(b).length}))+'</small>':''
const botIsRunning=b=>b?.running||b?.lastRun?.status==='running'||botWorkers(b).length>0
const botAttentionCount=b=>botNeeds(b)||(b?.lastRun?.status==='awaiting_human'?1:0)
// 侧栏里直接列出的 Bot 列表：一行一个，点击打开该 Bot 的对话。
export function botSidebarHtml(bots=[],activeId=null){
 if(!Array.isArray(bots)||!bots.length)return ''
 return '<div class="bot-nav-list">'+bots.map(b=>{
  const on=activeId!=null&&String(b?.id)===String(activeId)
  const name=String(b?.name??'')
  const running=botIsRunning(b),needs=botAttentionCount(b)
  const tip=[name,running?t('bot.running'):'',b?.paused?t('bot.paused'):''].filter(Boolean).join(' · ')
  return '<button type="button" class="bot-nav-item'+(on?' active':'')+(running?' is-running':'')+(b?.paused?' is-paused':'')+'" data-bot="open" data-bid="'+escape(b?.id)+'" aria-haspopup="menu" title="'+escape(tip)+'"'+(on?' aria-current="true"':'')+'>'+
   botAvatarHtml(b,'bot-nav-avatar',22)+
   '<span class="bot-nav-name">'+escape(name)+'</span>'+
   (needs?'<b class="bot-count warn" title="'+escape(t('bot.live.needs',{count:needs}))+'">'+needs+'</b>':'')+
   (running?'<i class="bot-live" aria-hidden="true"></i>':'')+
   (b?.paused?'<i class="bot-paused" aria-hidden="true"></i>':'')+'</button>'
 }).join('')+'</div>'
}
// 最近一次将要运行的启用规则。
function botNextSchedule(b){
 return (b?.schedules||[]).filter(s=>s?.enabled&&!Number.isNaN(botMs(s.nextAt))).sort((x,y)=>botMs(x.nextAt)-botMs(y.nextAt))[0]||null
}
function botNextText(b){
 const s=botNextSchedule(b)
 if(!s)return t('bot.noNextRun')
 const desc=s.description||s.rule||''
 return botTime(s.nextAt)+(desc?' · '+desc:'')
}
const botBtn=(act,label,id='',cls='',o={})=>{
 const busy=!!o.busy,off=busy||!!o.disabled
 return '<button type="button" data-bot="'+act+'"'+(id!==''&&id!=null?' data-bid="'+escape(id)+'"':'')+(o.attrs||'')+' class="'+cls+'"'+(o.title?' title="'+escape(o.title)+'"':'')+(off?' disabled':'')+(busy?' aria-busy="true"':'')+'>'+escape(busy?(o.busyLabel||t('bot.working')):label)+'</button>'
}
function botBadges(b){
 const out=[]
 if(b?.paused)out.push('<b class="bot-badge paused">'+escape(t('bot.paused'))+'</b>')
 if(b?.running||b?.lastRun?.status==='running')out.push('<b class="bot-badge run">'+escape(t('bot.running'))+'</b>')
 if(botAttentionCount(b))out.push('<b class="bot-badge unread">'+escape(t('bot.needsYou'))+'</b>')
 if(!out.length)out.push('<b class="bot-badge ok">'+escape(t('bot.idle'))+'</b>')
 return out.join('')
}
function botLastHtml(b,now,seenRun){
 const run=b.lastRun,max=140
 if(!run||!['running','awaiting_human'].includes(run.status)&&!botFailureUntil(b,now,seenRun))return ''
 const st=String(run.status||''),cls=BOT_STATUS_CLASS[st]||''
 const meta=[botKindLabel(run.kind),botTime(run.ended||run.started)].filter(Boolean).join(' · ')
 const error=run.error?oneLine(localize(String(run.error)),max):''
 const summary=run.summary?oneLine(run.summary,max):''
 const detail=(st==='failed'||st==='skipped')&&error?'<span class="bot-detail danger">'+escape(error)+'</span>':
  summary?'<span class="bot-detail">'+escape(summary)+'</span>':error?'<span class="bot-detail danger">'+escape(error)+'</span>':''
 const dismiss=st==='failed'?botBtn('dismissRun',t('bot.dismissRun'),b.id,'small',{attrs:' data-run="'+escape(botRunKey(run))+'"'}):''
 return '<div class="bot-last '+cls+'"><b class="bot-status '+cls+'">'+escape(botStatusLabel(st))+'</b><small>'+escape(meta)+'</small>'+dismiss+detail+'</div>'
}
function botScheduleHtml(s,busy){
 const on=!!s.enabled,desc=s.description||s.rule||'',key='sched:'+s.id
 const next=s.nextAt?t('bot.schedNext',{time:botTime(s.nextAt)}):t(on?'bot.schedNoMore':'bot.schedOff')
 const meta=[next,s.lastAt?t('bot.schedLast',{time:botTime(s.lastAt)}):''].filter(Boolean).join(' · ')
 return '<li class="bot-sched'+(on?'':' off')+'"><div class="bot-sched-head"><strong>'+escape(s.label||desc)+'</strong><b class="'+(on?'ok':'bot-off')+'">'+escape(t(on?'bot.schedEnabled':'bot.schedPaused'))+'</b></div>'+
  '<small class="bot-sched-rule">'+escape(desc)+(s.timezone?' · '+escape(t('bot.schedTimezone',{zone:s.timezone})):'')+'</small>'+
  '<small>'+escape(meta)+'</small><div class="bot-sched-actions">'+
  botBtn('schedToggle',t(on?'bot.schedDisable':'bot.schedEnable'),s.id,'small',{busy:busy.has(key)})+
  botBtn('schedRemove',t('common.delete'),s.id,'small danger',{busy:busy.has(key)})+'</div></li>'
}
function botScheduleFormHtml(id,busy){
 const adding=busy.has('schedAdd:'+id)
 return '<form class="bot-sched-form" data-bot-form="schedule" data-bid="'+escape(id)+'" novalidate><h4>'+escape(t('bot.schedAddHeading'))+'</h4><div class="bot-sched-fields">'+
  '<label>'+escape(t('bot.schedLabel'))+'<input name="label" maxlength="80" autocomplete="off"></label>'+
  '<label>'+escape(t('bot.schedRule'))+'<input name="rule" maxlength="200" autocomplete="off" aria-required="true" placeholder="'+escape(t('bot.schedRulePlaceholder'))+'"></label>'+
  '<label>'+escape(t('bot.schedZoneField'))+'<input name="timezone" maxlength="64" autocomplete="off" placeholder="'+escape(t('bot.schedZonePlaceholder'))+'"></label></div>'+
  '<div class="bot-sched-submit"><label class="bot-check"><input type="checkbox" name="enabled" checked> <span>'+escape(t('bot.schedEnabledField'))+'</span></label>'+
  '<button type="submit" class="primary"'+(adding?' disabled':'')+'>'+escape(adding?t('common.saving'):t('bot.schedAdd'))+'</button></div>'+
  '<small class="danger" role="alert" hidden></small></form>'
}
function botCardHtml(b,o={}){
 const id=b.id,busy=o.busy||new Set(),has=k=>busy.has(k+':'+id),running=!!b.running
 return '<section class="bot-card'+(b.paused?' is-paused':'')+(running?' is-running':'')+'" data-bot-card="'+escape(id)+'">'+
  '<header>'+botAvatarHtml(b,'bot-card-avatar',30)+'<strong class="bot-name">'+escape(b.name)+'</strong>'+botBadges(b)+'</header>'+
  '<small class="bot-mini-next">'+escape(botModelLabel(b.model,o.agents||[]))+(botNextSchedule(b)?' · '+escape(t('bot.nextRunAt',{time:botNextText(b)})):'')+'</small>'+
  '<div class="bot-actions">'+
  botBtn('open',t('bot.open'),id,'primary',{busy:has('open')})+
  botBtn('edit',t('bot.edit'),id)+
  botBtn('pause',t(b.paused?'bot.toggleEnable':'bot.togglePause'),id,'',{busy:has('pause'),attrs:' data-paused="'+(b.paused?1:0)+'"'})+
  botBtn('settings',t('bot.settings'),id)+
  botBtn('delete',t('common.delete'),id,'danger',{busy:has('delete')})+'</div></section>'
}
// 设置「Bot」标签的内容（填入 #bot-settings）。o: {agents, busy, error, loaded}
export function botSettingsHtml(bots=[],o={}){
 const intro='<div class="bot-intro"><div><h3>'+escape(t('bot.title'))+'</h3></div>'+botBtn('create',t('bot.create'),'','primary')+'</div>'
 if(!bots.length){
  if(o.error)return intro+'<div class="bot-error" role="alert"><span>'+escape(t('bot.loadFailed',{reason:o.error}))+'</span>'+botBtn('retry',t('bot.retry'),'','small')+'</div>'
  if(o.loaded===false)return intro+'<small>'+escape(t('common.loading'))+'</small>'
  return intro+'<div class="bot-empty"><p>'+escape(t('bot.empty'))+'</p></div>'
 }
 return intro+'<div class="bot-list">'+bots.map(b=>botCardHtml(b,o)).join('')+'</div>'
}
// 折叠列表时保留标题行的状态与概览入口。
export function botEntryHtml(bots=[]){
 const running=bots.some(botIsRunning),needs=bots.reduce((n,b)=>n+botAttentionCount(b),0)
 const label=t('bot.entry'),attention=needs?t('bot.live.needs',{count:needs}):''
 const hint=escape(t('bot.entryHint'))
 return '<div class="bot-entry"><button type="button" data-go="toggleBotList" aria-controls="bot-nav-list" aria-expanded="'+!botListIsCollapsed()+'" aria-label="'+escape([label,running?t('bot.runningDot'):'',attention].filter(Boolean).join(' · '))+'">'+
  icon('chevron')+'<span>'+escape(label)+'</span>'+(needs?'<b class="bot-count warn" aria-hidden="true" title="'+escape(attention)+'">'+needs+'</b>':'')+
  (running?'<i class="bot-live" aria-hidden="true" title="'+escape(t('bot.runningDot'))+'"></i>':'')+'</button>'+
  '<button type="button" class="bot-overview-entry" data-go="openBots" aria-haspopup="dialog" title="'+hint+'" aria-label="'+hint+'">'+icon('bot')+'</button></div>'
}
const botListIsCollapsed=()=>botListCollapsed??(botStored(BOT_LIST_KEY)==='1')
export function toggleBotList(button,list){
 botListCollapsed=!botListIsCollapsed()
 button.setAttribute('aria-expanded',String(!botListCollapsed))
 list.inert=botListCollapsed
 try{globalThis.localStorage.setItem(BOT_LIST_KEY,botListCollapsed?'1':'0')}catch{}
}
function botNavHtml(bots,activeId){
 return '<div class="bot-nav" data-bot-nav>'+botEntryHtml(bots)+
  '<div id="bot-nav-list"'+(botListIsCollapsed()?' inert':'')+'><div class="bot-nav-clip">'+botSidebarHtml(bots,activeId)+'</div></div></div>'
}
// 概览弹窗内容。o: {busy, error, loaded}
export function botOverviewHtml(bots=[],o={}){
 const busy=o.busy||new Set(),now=o.now??Date.now(),seenRun=o.seenRun??(id=>botStored(botSeenKey(id)))
 const items=bots.map(b=>{
  const id=b.id,has=k=>busy.has(k+':'+id),running=!!b.running
  return '<li class="bot-mini'+(b.paused?' is-paused':'')+(running?' is-running':'')+'" data-bot-card="'+escape(id)+'"><div class="bot-mini-head">'+botAvatarHtml(b,'bot-mini-avatar',24)+'<strong>'+escape(b.name)+'</strong>'+botBadges(b)+'</div>'+
   botWorkersHtml(b)+(botNextSchedule(b)?'<small class="bot-mini-next">'+escape(t('bot.nextRunAt',{time:botNextText(b)}))+'</small>':'')+botLastHtml(b,now,seenRun)+
   '<div class="bot-actions">'+
   botBtn('open',t('bot.open'),id,'primary small',{busy:has('open')})+
   botBtn('settings',t('bot.settings'),id,'small',{title:t('bot.settingsHint')})+'</div></li>'
 }).join('')
 const body=items?'<ul class="bot-mini-list">'+items+'</ul>':
  o.error?'<div class="bot-error" role="alert"><span>'+escape(t('bot.loadFailed',{reason:o.error}))+'</span>'+botBtn('retry',t('bot.retry'),'','small')+'</div>':
  o.loaded===false?'<small>'+escape(t('common.loading'))+'</small>':
  '<div class="bot-empty"><p>'+escape(t('bot.empty'))+'</p><div class="group">'+botBtn('create',t('bot.create'),'','primary')+botBtn('settings',t('bot.settings'))+'</div></div>'
 return '<div class="bot-overview-body"><header><h2>'+escape(t('bot.title'))+'</h2>'+botWorkersHtml({workers:bots.flatMap(botWorkers)})+'<button type="button" data-bot="closeOverview" class="small" title="'+escape(t('common.close'))+'" aria-label="'+escape(t('common.close'))+'">'+icon('close')+'</button></header>'+
  body+'<footer>'+btn('permanent',t('perm.entry'),'clock')+(items?botBtn('create',t('bot.create')):'')+'</footer>'+'</div>'
}
// Bot 会话头部；state.bot 为空时用 thread.title。非 Bot 会话返回空串。
export function botHeaderHtml(st,bots=[],busy=new Set(),extra=''){
 const th=st?.thread
 if(th?.kind!=='bot')return ''
 const info=st.bot||null,id=info?.bot??th.id
 const cached=bots.find(b=>String(b?.id)===String(id))
 const name=info?.name||cached?.name||th.title||''
 const paused=!!(info?info.paused:cached?.paused),running=!!cached?.running
 const has=k=>busy.has(k+':'+id)
 const avatar=info?.avatar||cached?.avatar||''
 const role=String(info?.role??cached?.role??'').trim()
 return '<div class="bot-head">'+botAvatarHtml({id,avatar},'bot-head-avatar',22)+'<strong>'+escape(name)+'</strong>'+
  (role?'<span class="bot-role" title="'+escape(role)+'">'+escape(role)+'</span>':'')+
  (paused?'<b class="bot-badge paused">'+escape(t('bot.paused'))+'</b>':'')+(running?'<b class="bot-badge run">'+escape(t('bot.running'))+'</b>':'')+
   (th.archived?'':folderChip(st))+
  webButtonHtml()+'<details class="bot-menu bot-head-actions" data-bot-details="menu-'+escape(id)+'"><summary title="'+escape(t('bot.menu'))+'" aria-label="'+escape(t('bot.menu'))+'">'+icon('more')+'</summary><div class="bot-menu-list">'+
  botBtn('edit',t('bot.edit'),id,'small')+
  botBtn('settings',t('bot.settings'),id,'small',{title:t('bot.settingsHint')})+botBtn('tab',t('bot.tab.tasks'),id,'small',{attrs:' data-tab="tasks"'})+extra+'</div></details></div>'
}
function botAvatarPickerHtml(b){
 const cur=botAvatarValue(b?.avatar)
 const pressed=v=>v===cur?'true':'false'
 const option=(val,html,label)=>'<button type="button" data-bf-avatar="'+escape(val)+'" class="bot-avatar-option'+(cur===val?' chosen':'')+'" title="'+escape(label)+'" aria-label="'+escape(label)+'" aria-pressed="'+pressed(val)+'">'+html+'</button>'
 const auto=option('',botAvatarHtml({id:b?.id??1},'',34),t('bot.avatarAuto'))
 const presets=BOT_AVATAR_IDS.map((id,i)=>option(id,'<img class="bot-avatar" src="avatars/'+id+'.svg" alt="" width="34" height="34">',t('bot.avatarPreset',{number:i+1}))).join('')
 return '<div class="bot-avatar-field"><span class="bot-field-label">'+escape(t('bot.avatarLabel'))+'</span>'+
  '<div class="bot-avatar-picker"><div class="bot-avatar-options" role="group" aria-label="'+escape(t('bot.avatarLabel'))+'">'+auto+presets+'</div>'+
  '<div class="bot-avatar-side"><img class="bot-avatar-preview" src="'+escape(botAvatarSrc(b||{id:1}))+'" alt="" width="48" height="48">'+
  '<label class="bot-avatar-upload"><input type="file" data-bf-avatar-file accept="image/png,image/jpeg,image/webp,image/gif"><span>'+escape(t('bot.avatarUpload'))+'</span></label></div>'+
  '<input type="hidden" name="avatar" value="'+escape(cur)+'"></div></div>'
}
// 主助手能不能用、差什么：只写一条最先要处理的原因。
export function agentCardText(a){
 const c=a?.card
 if(!c)return ''
 const until=c.block?.until?t('cap.until',{time:botTime(c.block.until)}):''
 if(c.block)return t('cap.block.'+c.block.code)+until
 const seen=c.facts?.answered?.read?t('cap.answered',{date:c.facts.answered.read}):t(c.facts?.answered?.stale?'cap.stale':'cap.untested')
 return seen+(c.note==='needs_human'?t('cap.needsHuman'):'')
}
// 主助手选项：API 模型与本机助手分组；没有只读模式的不能选（已选中的仍保留显示，不静默替换）。
export function botAgentOptions(current,models=[],error=''){
 const known=models.some(a=>a.id===current),item=(id,label,off=false)=>'<option value="'+escape(id)+'"'+(id===current?' selected':'')+(off&&id!==current?' disabled':'')+'>'+escape(label)+'</option>'
 const local=usableFirst(models).map(a=>{const code=a.card?.block?.code;return item(a.id,a.label+(code?' · '+t('cap.short.'+code):''),code==='unsupported')}).join('')
 return '<optgroup label="'+escape(t('bot.agentApi'))+'">'+item('api-auto',t('assistant.autoRoute')+' · '+t('route.recommended'))+'</optgroup>'+
  '<optgroup label="'+escape(t('bot.agentLocal'))+'">'+local+(current==='api-auto'||known?'':item(current,current+' · '+t(error?'cap.short.unchecked':'cap.short.missing')))+(local||current!=='api-auto'?'':'<option disabled>'+escape(t('bot.agentNone'))+'</option>')+'</optgroup>'
}
function botAgentNote(id,models,error=''){
 if(error)return t('bot.agentScanFailed',{reason:error})
 if(id==='api-auto')return ''
 const a=models.find(x=>x.id===id)
 return a?agentCardText(a):t('cap.block.missing')
}
function botFormHtml(b,models,error=''){
 const current=b?.model||'api-auto'
 return '<form class="bot-form" novalidate><header><h2>'+escape(t(b?'bot.editTitle':'bot.create'))+'</h2></header>'+
  '<label>'+escape(t('bot.nameField'))+'<input name="name" maxlength="80" autocomplete="off" aria-required="true" value="'+escape(b?.name||'')+'"></label>'+
  botAvatarPickerHtml(b)+
  '<label>'+tip('bot.instructionsField','bot.instructionsNote')+'<textarea name="instructions" maxlength="20000">'+escape(b?.instructions||'')+'</textarea></label>'+
  '<label>'+escape(t('bot.model'))+'<select name="model">'+botAgentOptions(current,models,error)+'</select></label>'+
  '<div class="bot-agent-note"><small data-bf-agent role="status">'+escape(botAgentNote(current,models,error))+'</small><button type="button" class="small" data-bf="rescan">'+escape(t('bot.agentRescan'))+'</button></div>'+
  '<div class="move-path"><label>'+escape(t('bot.workdirField'))+'<input name="workdir" maxlength="4096" autocomplete="off" placeholder="'+escape(t('bot.workdirPlaceholder'))+'" value="'+escape(b?.workdir||'')+'"></label><button type="button" data-bf="pick">'+icon('folder')+escape(t('common.browseFolder'))+'</button></div>'+
  '<small class="danger" role="alert" hidden></small>'+
  '<footer><button type="button" data-bf="cancel">'+escape(t('common.cancel'))+'</button><button type="submit" class="primary">'+escape(t('common.save'))+'</button></footer></form>'
}
function botRunsHtml(name,runs,error=''){
 const list=runs==null?'<small>'+escape(t('common.loading'))+'</small>':
  runs.length?'<ol class="bot-runs">'+runs.map(r=>{
   const st=String(r?.status||''),cls=BOT_STATUS_CLASS[st]||''
   const times=[r?.started?t('bot.started',{time:botTime(r.started)}):'',r?.ended?t('bot.ended',{time:botTime(r.ended)}):''].filter(Boolean).join(' · ')
   return '<li><div class="bot-run-head"><b class="bot-status '+cls+'">'+escape(botStatusLabel(st))+'</b><span>'+escape(botKindLabel(r?.kind))+'</span><small>'+escape(times)+'</small></div>'+
    (r?.error?'<p class="bot-detail danger">'+escape(localize(String(r.error)))+'</p>':'')+(r?.summary?'<p class="bot-detail">'+escape(r.summary)+'</p>':'')+'</li>'
  }).join('')+'</ol>':'<small>'+escape(t('bot.noRuns'))+'</small>'
 return '<div class="bot-runs-body"><header><h2>'+escape(t('bot.runsTitle',{name}))+'</h2></header>'+list+
  (error?'<small class="danger" role="alert">'+escape(error)+'</small>':'')+
  '<footer><button type="button" data-br="close" class="primary">'+escape(t('common.close'))+'</button></footer></div>'
}
// ===== Bot 2.0 单页三段视图：任务 | 对话 | 设置与笔记（v0.17）=====
// 所有后端与用户文本都经 escape() 输出；证据只在 <pre> 中转义显示。
export const BOT_TABS=['chat','tasks','settings']
export const BOT_RULE_ACTIONS=['run.continue','notify.im','ask.im','agent.dispatch','memory.lesson','check.review']
const BOT_RULE_VALUES=['allow','approve','deny']
const BOT_ITEM_STATUS_CLASS={needs_you:'warn',working:'run',planned:'',waiting:'warn',done:'ok',canceled:''}
const BOT_ITEM_ACTIVE_GROUPS=['needs_you','working','planned','waiting']
const BOT_ITEMS_CLOSED_MAX=3
const BOT_ITEM_EVENTS_MAX=100
const BOT_TASKS_LIMIT=50
const BOT_PRESETS=[['daily','daily 09:00'],['weekdays','weekdays 18:00'],['hourly','every 1h'],['half','every 30m']]
const BOT_UNREAD_STATUS=new Set(['done','failed','awaiting_human'])
// v0.19 常量：工作项表单、模板、通知通道与周报。上限与 service checkedItemPatch / items 校验一致，服务端仍是权威。
const BOT_CHECK_TYPES=['path_exists','path_changed','git_clean','file_contains']
const BOT_CHECKS_MAX=5
const BOT_TITLE_MAX=120
const BOT_NOTE_MAX=4000
const BOT_DONE_MEANS_MAX=1000
const BOT_BUDGET_MAX=6
const BOT_KINDS=['task','goal']
const BOT_TEMPLATES_MAX=20
const BOT_TPL_NAME_MAX=40
const BOT_NOTIFY_PROVIDERS=['feishu','dingtalk','wecom']
const BOT_REPORT_DAYS=[7,30]
// v0.22 M3：助手席位只读徽标、席位重试与派发审批（契约见 bot6-panel/fusion-v022.md）。全部内联，不新增弹窗。
const BOT_QUOTA_CLASS={exhausted:'bad',cooldown:'warn',unknown:'muted',ok:'ok',auth:'warn'}
const BOT_QUOTA_KEYS=['exhausted','cooldown','unknown','ok','auth']
const botQuotaLabel=state=>t(state==='auth'?'bot.quota.auth':'bot.seats.quota.'+state)
const BOT_DISPATCH_EVENT_CLASS={'dispatch.start':'run','dispatch.done':'ok','dispatch.deny':'bad','dispatch.quota':'warn','dispatch.route':''}
const BOT_DISPATCH_EVENT_KEYS=['start','deny','done','quota','route']
const BOT_DENY_REASON_MAX=200
const BOT_MATERIALS_MAX=20
const botNotifyLabel=p=>botLabel('bot.notifyProvider.',p)
const botCheckTypeLabel=v=>botLabel('bot.itemCheck.type.',v)
const botNotifyStateLabel=v=>botLabel('bot.notifyState.',v)
export const botRunUnread=r=>!Number(r?.reviewed)&&BOT_UNREAD_STATUS.has(String(r?.status||''))
// 任务收件箱排序：等待授权置顶，其次未阅，再按编号倒序。
export function sortBotRuns(runs=[]){
 const rank=r=>r?.status==='awaiting_human'?0:botRunUnread(r)?1:2
 return (Array.isArray(runs)?runs:[]).slice().sort((a,b)=>rank(a)-rank(b)||Number(b?.id)-Number(a?.id))
}
export function botRunTitle(r){
 const title=String(r?.title??'').trim()
 if(title)return title
 const k='bot.taskTitle.'+r?.kind,s=t(k)
 return s===k?t('bot.taskTitle.manual'):s
}
// Bot 会话的模型只读显示：发送固定走 bot.model，不提供全局模型下拉。
export function botModelChipHtml(id,models=[]){
 const label=botModelLabel(id,models),hint=t('bot.modelLocked',{model:label})
 return '<span class="bot-model-lock" title="'+escape(hint)+'" aria-label="'+escape(hint)+'">'+icon('team')+'<span>'+escape(label)+'</span></span>'
}
// 目录权限状态：未设置 / 待授权 / 已允许 / 已拒绝 / 已关闭（全局或项目权限为 none）。
export function botAccessState(st){
 const th=st?.thread||{},ac=th.access||{},dir=ac.dir||th.workdir||''
 if(!dir)return 'unset'
 if(ac.mode==='none')return 'none'
 if(ac.mode==='full'||ac.decision==='allow')return 'allow'
 if(ac.decision==='deny')return 'deny'
 return 'ask'
}
const BOT_ACCESS_TONE={unset:'',none:'none',allow:'ok',deny:'deny',ask:'ask'}
// 对话就是 Bot 的主页，不设标签；历史与设置从“⋯”进入，这里只给一个返回。
export function botTabsHtml(tab='chat'){
 return tab==='chat'?'':'<div class="bot-back">'+botBtn('tab','← '+t('bot.tab.chat'),'','small',{attrs:' data-tab="chat"'})+'<strong>'+escape(t('bot.tab.'+tab))+'</strong></div>'
}
// 等用户处理的事：目录授权、任务提问或待合入、定时提议。旧的运行记录不计数。
export const botNeeds=b=>(Number(b?.awaiting)||0)+(Number(b?.items?.needsYou)||0)+(Array.isArray(b?.schedules)?b.schedules.filter(s=>s?.proposal).length:0)
// 输入框上方：有事才出现。进行中的一行说清，需要用户决定的直接在这里处理，做完就消失。
export function botLiveHtml(bid,b,data={},o={}){
 const items=(Array.isArray(o.items?.items)?o.items.items:[]).filter(x=>!['done','canceled'].includes(x?.status)&&!x?.paused),busy=o.busy||new Set()
 const active=items.filter(x=>botCrewActive(botCrew(x))||x.status==='working'),asks=items.filter(x=>x.status==='needs_you'&&!active.includes(x)&&!(x.dispatch&&botParseJson(x.dispatch,null)?.state==='planned'))
 const runs=Array.isArray(data?.runs)?data.runs:[],waiting=runs.filter(r=>r?.status==='awaiting_human'),background=runs.filter(r=>r?.status==='running'&&r.item==null)
 const rows=active.map(x=>{
  const c=botCrew(x),tasks=Array.isArray(c?.tasks)?c.tasks:[],n=s=>tasks.filter(w=>w?.state===s).length
  const text=c&&c.state==='planning'?t('bot.live.planning'):c&&c.state==='reporting'?t('bot.live.reporting'):tasks.length?t('bot.live.workers',{active:n('running'),done:n('done')+n('review')})+(n('failed')?t('bot.live.failed',{count:n('failed')}):''):t('bot.live.working')
  return '<details class="bot-live-row" data-bot-details="live-'+escape(x.id)+'"><summary><i class="bot-live" aria-hidden="true"></i><strong>'+escape(oneLine(x.title,60))+'</strong><span role="status">'+escape(text)+'</span></summary>'+
   (tasks.length?'<ul>'+tasks.map(w=>'<li><span>'+escape(w?.title)+'</span><small>'+escape(w?.seat)+' · '+escape(botLabel('bot.crew.task.',w?.state))+'</small></li>').join('')+'</ul>':'')+
   (botCrewActive(c)?botBtn('crewStop',t('bot.crew.stop'),bid,'small',{busy:busy.has(botCrewBusyKey('crewStop',x.id)),disabled:!!b?.paused,attrs:' data-item="'+escape(x.id)+'"'}):botBtn('itemPause',t('bot.togglePause'),bid,'small',{busy:busy.has('itemPause:'+x.id),attrs:' data-item="'+escape(x.id)+'" data-paused="0"'}))+'</details>'
 }).join('')+background.map(r=>'<div class="bot-live-row"><i class="bot-live" aria-hidden="true"></i><strong>'+escape(oneLine(botRunTitle(r),60))+'</strong><span role="status">'+escape(t('bot.live.background'))+'</span></div>').join('')
 const cards=[waiting.map(r=>botTaskCardHtml(r,{bot:bid,busy})).join(''),botDispatchCardsHtml(o.dispatch,{bid,busy,errors:o.dispatchErrors}),botProposalCardsHtml(b,{busy}),...asks.sort((x,y)=>Number(y.updated||0)-Number(x.updated||0)).map(x=>botWorkItemCardHtml(x,bid,o.card||{busy}))].filter(Boolean)
 if(!rows&&!cards.length)return ''
 return '<section class="bot-dock" data-bot-dock="'+escape(bid)+'">'+rows+(cards[0]||'')+(cards.length>1?'<details class="bot-dock-more" data-bot-details="dock-more-'+escape(bid)+'"><summary>'+escape(t('bot.live.more',{count:cards.length-1}))+'</summary>'+cards.slice(1).join('')+'</details>':'')+'</section>'
}
export function botTaskFormHtml(id,o={}){
 return '<form class="bot-task-form" data-bot-form="task" data-bid="'+escape(id)+'" data-key="task-'+escape(id)+'" novalidate>'+
  '<label><span class="bot-field-label">'+escape(t('bot.taskHeading'))+'</span><textarea name="brief" maxlength="4000" rows="3" placeholder="'+escape(t('bot.taskPlaceholder'))+'"></textarea></label>'+
  '<footer><small class="danger" role="alert" hidden></small>'+botBtn('taskCrew',t('bot.taskCrew'),id,'',{disabled:o.busy,title:t('bot.taskCrewHint')})+'<button type="submit" class="primary"'+(o.busy?' disabled':'')+' title="'+escape(t('bot.taskRunHint'))+'">'+escape(o.busy?t('common.saving'):t('bot.taskSubmit'))+'</button></footer></form>'
}
function botEvidenceHtml(r,o){
 const id=String(r.id),open=o.evidenceOpen?.has(id),cache=o.evidence?.get(id)
 const body=!open?'':!cache||cache.loading?'<small>'+escape(t('bot.evidenceLoading'))+'</small>':
  cache.error?'<small class="danger">'+escape(t('bot.evidenceFailed',{reason:cache.error}))+'</small>':
  cache.text?'<pre class="bot-evidence-text">'+escape(cache.text)+'</pre>':'<small>'+escape(t('bot.evidenceEmpty'))+'</small>'
 return '<details class="bot-evidence"'+(open?' open':'')+'><summary data-bot="evidence" data-run="'+escape(id)+'">'+escape(t('bot.evidence'))+'</summary>'+body+'</details>'
}
function botNoteFormHtml(r,bid){
 const prefill=[botRunTitle(r),oneLine(r.summary,300)].filter(Boolean).join('\n')
 return '<form class="bot-note-form" data-bot-form="note" data-bid="'+escape(bid)+'" data-run="'+escape(r.id)+'" data-key="note-'+escape(r.id)+'" novalidate>'+
  '<textarea name="note" rows="3" maxlength="4000" aria-label="'+escape(t('bot.addToNotes'))+'">'+escape(prefill)+'</textarea>'+
  '<footer><small class="danger" role="alert" hidden></small>'+botBtn('noteCancel',t('common.cancel'),bid,'small',{attrs:' data-run="'+escape(r.id)+'"'})+
  '<button type="submit" class="primary small">'+escape(t('bot.noteSave'))+'</button></footer></form>'
}
// 运行阶段（botState.bots[].phase）：只认固定四种短码；旧后端没有该字段时不显示，不推测。
const BOT_PHASES=['evidence','asking','checks','settling']
function botPhaseHtml(phase,match){
 if(!phase||typeof phase!=='object'||!BOT_PHASES.includes(phase.name)||!match)return ''
 return '<p class="bot-phase" data-bot-phase="'+phase.name+'" role="status">'+escape(t('bot.phase.'+phase.name)+(phase.since?' · '+t('bot.phase.since',{time:botTime(phase.since)}):''))+'</p>'
}
export function botTaskCardHtml(r,o={}){
 const bid=o.bot??r?.bot,id=r.id,st=String(r?.status||''),cls=BOT_STATUS_CLASS[st]||'',unread=botRunUnread(r),busy=o.busy||new Set()
 const has=k=>busy.has(k+':'+id),attrs=' data-run="'+escape(id)+'"'
 const meta=[botKindLabel(r.kind),botTime(r.ended||r.started)].filter(Boolean).join(' · ')
 const title=botRunTitle(r),brief=String(r.brief||'').trim()
 const actions=[
  st==='awaiting_human'?botBtn('allowRetry',t('bot.allowRetry'),bid,'primary small',{busy:has('retry'),attrs}):'',
  r.summary||title?botBtn('note',t('bot.addToNotes'),bid,'small',{attrs}):'',
  botBtn('followUp',t('bot.followUp'),bid,'small',{attrs}),
  botBtn('locate',t('bot.openInChat'),bid,'small',{attrs})].join('')
 return '<article class="bot-task'+(cls?' '+cls:'')+(unread?' unread':'')+(st==='awaiting_human'?' awaiting':'')+'" data-run="'+escape(id)+'">'+
  '<header><b class="bot-status '+cls+'">'+escape(botStatusLabel(st))+'</b>'+(st==='awaiting_human'?'<b class="bot-badge unread">'+escape(t('bot.awaitingBadge'))+'</b>':'')+
  '<button type="button" class="bot-task-title" data-bot="locate" data-bid="'+escape(bid)+'"'+attrs+' title="'+escape(title)+'">'+escape(title)+'</button><small>'+escape(meta)+'</small></header>'+
  (st==='running'?botPhaseHtml(o.phase,o.phase?.run===r.id):'')+
  (brief&&brief!==title?'<p class="bot-task-brief">'+escape(oneLine(brief,400))+'</p>':'')+
  (r.error?'<p class="bot-detail danger">'+escape(oneLine(localize(String(r.error)),500))+'</p>':'')+
  (r.summary?'<p class="bot-detail">'+escape(r.summary)+'</p>':'')+
  (r.kind==='schedule'&&st!=='skipped'?botEvidenceHtml(r,o):'')+
  '<div class="bot-task-actions">'+actions+'</div>'+
  (o.noteOpen?.has(String(id))?botNoteFormHtml(r,bid):'')+'</article>'
}
export function botTasksHtml(bid,data,o={}){
 const runs=data?.runs
 const body=runs==null?(data?.error?'<small class="danger" role="alert">'+escape(t('bot.tasksLoadFailed',{reason:data.error}))+'</small>':'<small>'+escape(t('common.loading'))+'</small>'):
  !runs.length?'':(()=>{
   return sortBotRuns(runs).map(r=>botTaskCardHtml(r,{...o,bot:bid})).join('')
  })()
 return '<div class="bot-task-list" data-bot-tasks="'+escape(bid)+'">'+body+(runs!=null&&data?.error?'<small class="danger" role="alert">'+escape(t('bot.tasksLoadFailed',{reason:data.error}))+'</small>':'')+'</div>'
}
// 值班回执条：列出所有启用了变化门控的规则（含仅有 workdir_changed 的既有规则），只读展示 + 立即检查。
export function botDutyBarHtml(b,o={}){
 const busy=o.busy||new Set(),id=b?.id
 const rows=(Array.isArray(b?.schedules)?b.schedules:[]).filter(botGate)
 if(!rows.length)return ''
 const key='check:'+id
 const items=rows.map(s=>{
  const desc=s.label||s.description||s.rule||''
  const meta=[s.lastChecked?t('bot.lastChecked',{time:botTime(s.lastChecked)}):t('bot.dutyNever'),
   t('bot.dutyResult',{result:botResultText(s.lastResult)}),
   s.nextAt?t('bot.schedNext',{time:botTime(s.nextAt)}):''].filter(Boolean).join(' · ')
  return '<li class="bot-duty-row'+(botBreaker(s)?' breaker':'')+(s.enabled?'':' off')+'"><div class="bot-duty-head"><strong>'+escape(desc)+'</strong>'+botScheduleTagsHtml(s)+
   '<b class="'+(s.enabled?'ok':'bot-off')+'">'+escape(t(s.enabled?'bot.schedEnabled':'bot.schedPaused'))+'</b></div>'+
   '<small>'+escape(meta)+'</small>'+
   (botHasPaths(s)?'<small class="bot-duty-paths"><code>'+escape(s.paths.join(', '))+'</code></small>':'')+
   (botBreaker(s)?'<small class="danger">'+escape(t('bot.breakerHelp'))+'</small>':'')+'</li>'
 }).join('')
 return '<section class="bot-duty" data-bot-duty="'+escape(id)+'"><header><h4>'+escape(t('bot.dutyHeading'))+'</h4>'+
  botBtn('checkNow',t('bot.checkNow'),id,'small',{busy:busy.has(key),busyLabel:t('bot.checking')})+'</header>'+
  '<ul class="bot-duty-list">'+items+'</ul></section>'
}
// 提议卡：内联在任务页，展示证据头与时间，同意/忽略都由后端校验归属。
export function botProposalCardsHtml(b,o={}){
 const busy=o.busy||new Set(),id=b?.id
 const rows=(Array.isArray(b?.schedules)?b.schedules:[]).filter(s=>s?.proposal&&typeof s.proposal==='object')
 if(!rows.length)return ''
 return '<section class="bot-proposals" data-bot-proposals="'+escape(id)+'">'+rows.map(s=>{
  const p=s.proposal,sid=String(s.id),key='proposal:'+s.id
  const files=Array.isArray(p.files)?p.files.slice(0,10).map(String):[]
  const meta=[p.at?botTime(p.at):'',t('bot.proposalDiff',{adds:Number(p.adds)||0,dels:Number(p.dels)||0}),
   Number(p.sensitive)>0?t('bot.proposalSensitive',{count:Number(p.sensitive)}):''].filter(Boolean).join(' · ')
  const desc=s.label||s.description||s.rule||''
  const attrs=' data-schedule="'+escape(sid)+'"'
  return '<article class="bot-proposal" data-schedule="'+escape(sid)+'"><header><strong>'+escape(desc)+'</strong><b class="bot-gate-tag">'+escape(t('bot.proposeTag'))+'</b></header>'+
   '<small>'+escape(meta)+'</small>'+
   (p.head?'<pre class="bot-proposal-head">'+escape(String(p.head))+'</pre>':'')+
   (files.length?'<ul class="bot-proposal-files">'+files.map(f=>'<li>'+escape(f)+'</li>').join('')+'</ul>':'')+
   (p.evidence?'<details class="bot-evidence"><summary>'+escape(t('bot.evidence'))+'</summary><pre class="bot-evidence-text">'+escape(String(p.evidence))+'</pre></details>':'')+
   '<div class="bot-task-actions">'+botBtn('proposalStart',t('bot.proposalApprove'),id,'primary small',{busy:busy.has(key),attrs})+
   botBtn('proposalDismiss',t('bot.proposalDismiss'),id,'small',{busy:busy.has(key),attrs})+'</div></article>'
 }).join('')+'</section>'
}
// ===== Bot 3.0（v0.18）：工作项、巡检建议、经验建议与自主规则 =====
const botParseJson=(v,fallback=null)=>{
 if(v==null||v==='')return fallback
 if(typeof v==='object')return v
 if(typeof v==='string'){try{return JSON.parse(v)}catch{return fallback}}
 return fallback
}
const botItemStatusLabel=s=>botLabel('bot.itemStatus.',s)
const botReviewVerdictLabel=v=>botLabel('bot.reviewVerdict.',v)
function botEventSummary(data,max=240){
 const obj=botParseJson(data,null)
 if(obj==null)return data==null||data===''?'':oneLine(String(data),max)
 if(typeof obj!=='object')return oneLine(String(obj),max)
 if(Array.isArray(obj))return oneLine(JSON.stringify(obj),max)
 const parts=[]
 for(const [k,v] of Object.entries(obj)){
  if(v===undefined||v===null||v==='')continue
  parts.push(k+': '+(typeof v==='object'?JSON.stringify(v):String(v)))
 }
 return oneLine(parts.join(' · '),max)
}
function botItemReviewHtml(review){
 if(!review||typeof review!=='object'||Array.isArray(review))return ''
 const ev=Array.isArray(review.evidence)?review.evidence.map(x=>String(x??'').trim()).filter(Boolean):[]
 const lesson=typeof review.lesson==='string'?review.lesson.trim():''
 const next=review.next&&typeof review.next==='object'?review.next:null
 const nextTitle=typeof next?.title==='string'?next.title.trim():''
 const nextBrief=typeof next?.brief==='string'?next.brief.trim():''
 return '<div class="bot-item-review"><strong>'+escape(t('bot.itemReviewHeading'))+'</strong>'+
  (review.verdict?' <b class="bot-item-tag">'+escape(botReviewVerdictLabel(review.verdict))+'</b>':'')+
  (['check_changed','new_source','none','unobserved'].includes(review.observed?.kind)?'<p class="bot-item-field">'+escape(t('bot.observed.'+review.observed.kind,{added:Number(review.observed.added)||0,changed:Number(review.observed.changed)||0}))+'</p>':'')+
  (ev.length?'<div class="bot-item-sub"><small>'+escape(t('bot.itemReviewEvidence'))+'</small><ul class="bot-item-evidence">'+ev.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul></div>':'')+
  (lesson?'<p class="bot-item-field"><strong>'+escape(t('bot.itemReviewLesson'))+': </strong>'+escape(lesson)+'</p>':'')+
  (nextTitle||nextBrief?'<p class="bot-item-field"><strong>'+escape(t('bot.itemReviewNext'))+': </strong>'+escape(nextTitle)+(nextTitle&&nextBrief?' — ':'')+escape(nextBrief)+'</p>':'')+'</div>'
}
// ===== v0.22 M3：派发事件（dispatch.*）与 isolation neutral 档 =====
// 事件 data 可能是对象或 JSON 字符串（同其它 Bot 事件），统一解析为对象；失败返回 null。
const botDispatchData=data=>{
 const obj=botParseJson(data,null)
 return obj&&typeof obj==='object'&&!Array.isArray(obj)?obj:null
}
// 隔离档位：neutral 显著标识（class + 徽标），其它值（worktree/shared/…）只按文本显示。
const botDispatchIsolation=ev=>String(ev?.isolation??botDispatchData(ev?.data)?.isolation??'')
function botDispatchEventHtml(ev){
 const type=String(ev?.type??'')
 const name=type.startsWith('dispatch.')?type.slice('dispatch.'.length):''
 const data=botDispatchData(ev?.data)||{}
 const member=data.member??data.seat??ev?.member,scene=data.scene??ev?.scene,isolation=botDispatchIsolation(ev),reason=data.reason??ev?.reason
 const known=BOT_DISPATCH_EVENT_KEYS.includes(name)
 const title=known?t('bot.dispatch.event.'+name):oneLine(botEventSummary(ev?.data)||'')
 const meta=[]
 if(member!=null&&member!=='')meta.push('<span class="bot-dispatch-member">'+escape(String(member))+'</span>')
 if(scene!=null&&scene!=='')meta.push('<span class="bot-dispatch-scene">'+escape(String(scene))+'</span>')
 if(isolation!=='')meta.push(isolation==='neutral'?'<b class="bot-dispatch-neutral">'+escape(t('bot.dispatch.isolation.neutral'))+'</b>':(()=>{
  const key='bot.dispatch.isolation.'+isolation,v=t(key)
  return '<span class="bot-dispatch-iso">'+escape(v===key?isolation:v)+'</span>'
 })())
 if(reason!=null&&reason!=='')meta.push('<span class="bot-dispatch-reason">'+escape(botDispatchReason(reason))+'</span>')
 const cls=[known?'bot-event-dispatch':'','bot-dispatch-'+(BOT_DISPATCH_EVENT_CLASS[type]||'other')].filter(Boolean).join(' ')
 const head='<div class="bot-event-head">'+(known?'<code class="bot-dispatch-tag">'+escape(title)+'</code>':'<code>'+escape(type||'')+'</code>')+
  '<span class="bot-event-actor">'+escape(ev?.actor)+'</span><small>'+escape(botTime(ev?.created))+'</small></div>'
 const detail=known?'':'<p class="bot-event-data">'+escape(title)+'</p>'
 const body=meta.length?'<p class="bot-dispatch-meta">'+meta.join('')+'</p>':''
 return '<li class="'+cls+'" data-dispatch-event="'+escape(type)+'"'+(isolation==='neutral'?' data-isolation="neutral"':'')+'>'+head+body+detail+'</li>'
}
// 固定原因码与状态码才有译文；未知值原样显示，不猜测含义。
const botDispatchReason=r=>{const k='bot.dispatch.why.'+r,v=t(k);return v===k?String(r):v}
const botDispatchState=s=>{const k='bot.dispatch.state.'+s,v=t(k);return v===k?String(s):v}
// dispatchRun/Approve/Resume 的返回值决定提示：只有 started 才算已开始，其余说明停在哪里。
function botDispatchOutcome(r,fallback){
 if(r?.started)return t('bot.dispatch.started')
 const reason=r?.reason
 if(reason===undefined||reason===null||reason==='')return fallback
 if(reason==='approval'||reason==='package_changed')return t('bot.dispatch.waiting')
 return t('bot.dispatch.held',{reason:botDispatchReason(reason)})
}
const BOT_DISPATCH_SCENES=['ask','check','plan','review']
// 发起派发：默认自动选席位；指定席位不会被静默替换。只读请求，结果仍需检查与验收。
function botDispatchFormHtml(bid,item,o={}){
 const id=item?.id,busy=o.busy||new Set(),key='dispatchRun:'+id
 const seats=(Array.isArray(o.seats?.members)?o.seats.members:[]).filter(m=>m&&m.id!=null),again=!!o.dispatch,current=String(o.dispatch?.scene??'ask')
 return '<details class="bot-dispatch-new" data-bot-details="dispatch-'+escape(id)+'"><summary>'+escape(t(again?'bot.dispatch.change':'bot.dispatch.new'))+'</summary>'+
  '<form class="bot-dispatch-form" data-bot-form="dispatch" data-bid="'+escape(bid)+'" data-item="'+escape(id)+'" data-key="dispatch-'+escape(id)+'" data-scene="'+escape(current)+'" novalidate>'+
  '<small>'+escape(t('bot.dispatch.newHint'))+'</small>'+
  '<label>'+escape(t('bot.dispatch.seat'))+'<select name="seat"><option value="">'+escape(t('bot.dispatch.seatAuto'))+'</option>'+
  seats.filter(m=>m.access!=='unverified').map(m=>'<option value="'+escape(m.id)+'">'+escape(String(m.label??m.id)+' · '+botQuotaLabel(botQuotaState(m.quota,o.now)))+'</option>').join('')+'</select></label>'+
  '<label>'+escape(t('bot.dispatch.scene'))+'<select name="scene">'+BOT_DISPATCH_SCENES.map(s=>'<option value="'+s+'"'+(s===current?' selected':'')+'>'+escape(t('bot.dispatch.scene.'+s))+'</option>').join('')+'</select></label>'+
  '<footer><small class="danger" role="alert" hidden></small><button type="submit" class="small"'+(busy.has(key)?' disabled':'')+'>'+escape(t(busy.has(key)?'bot.working':'bot.dispatch.submit'))+'</button></footer></form></details>'
}
// 同一任务的每次尝试：谁做的、有没有启动、看得到什么。完成只表示交了答复。
export function botItemRunsHtml(runs){
 if(!Array.isArray(runs)||!runs.length)return ''
 return '<p class="bot-item-field"><strong>'+escape(t('bot.runs.heading'))+'</strong></p><ol class="bot-item-events" data-item-runs>'+runs.slice(0,20).map(r=>{
  const who=r.executor==='api-auto'?t('assistant.autoRoute')+(r.model?' · '+r.model:''):assistantLabel(r.executor),state=r.status==='failed'&&r.reason==='not_started'?'not_started':r.status
  return '<li><div class="bot-event-head"><code>'+escape(who)+'</code><span class="bot-event-actor">'+escape(t(r.origin==='worker'?'bot.runs.worker':'bot.runs.main'))+'</span><small>'+escape(botTime(r.started))+'</small></div>'+
   '<p class="bot-event-data">'+escape(botLabel('bot.runs.state.',state)+(r.visibility==='boundary_only'?' · '+t('bot.runs.hidden'):' · '+t(r.sources?.length?'run.summary':'run.steps',{steps:r.steps,sources:r.sources?.length||0})))+'</p></li>'
 }).join('')+'</ol>'
}
// 工作项详情时间线：dispatch.* 事件走专用渲染（i18n 成对标题、neutral 档显著标识），其余事件保持原样。
function botItemEventsHtml(bid,itemId,evState){
 const loading=!!evState?.loading
 const btnHtml=botBtn('itemEvents',t('bot.itemLoadEvents'),bid,'small',{busy:loading,busyLabel:t('bot.itemEventsLoading'),attrs:' data-item="'+escape(itemId)+'"'})
 let body=''
 if(evState){
  if(evState.error)body='<small class="danger" role="alert">'+escape(t('bot.itemEventsFailed',{reason:evState.error}))+'</small>'
  else if(loading&&!evState.events?.length)body='<small>'+escape(t('bot.itemEventsLoading'))+'</small>'
  else{
   const rows=(Array.isArray(evState.events)?evState.events:[]).slice(0,BOT_ITEM_EVENTS_MAX)
   body=rows.length?'<ol class="bot-item-events">'+rows.map(ev=>{
    const type=String(ev?.type??'')
    if(type.startsWith('dispatch.'))return botDispatchEventHtml(ev)
    const sum=botEventSummary(ev?.data)
    return '<li><div class="bot-event-head"><code>'+escape(type)+'</code><span class="bot-event-actor">'+escape(ev?.actor)+'</span><small>'+escape(botTime(ev?.created))+'</small></div>'+
     (sum?'<p class="bot-event-data">'+escape(sum)+'</p>':'')+'</li>'
   }).join('')+'</ol>':'<small>'+escape(t('bot.itemEventsEmpty'))+'</small>'
  }
 }
 return '<div class="bot-item-activity">'+btnHtml+botItemRunsHtml(evState?.runs)+body+'</div>'
}
// 相对时间（resetAt 用）：<60s 即将、<60m N 分钟、<24h N 小时、<7d N 天，否则按 botTime；无值返回空串。
export function botRelTime(v,nowMs=Date.now()){
 if(v==null||v==='')return ''
 const ms=botMs(v)
 if(Number.isNaN(ms))return String(v)
 const diff=ms-nowMs
 if(diff<=60000)return t('bot.relTime.soon')
 const mins=Math.floor(diff/60000)
 if(mins<60)return t('bot.relTime.minutes',{n:mins})
 const hours=Math.floor(mins/60)
 if(hours<24)return t('bot.relTime.hours',{n:hours})
 const days=Math.floor(hours/24)
 if(days<7)return t('bot.relTime.days',{n:days})
 return botTime(v)
}
// 席位额度态：对照 store.quota.status 的 kind/exhausted/available/cooldownUntil。
// 兼容旧界面样本里的 exhausted/cooldown/ok；auth 为需要登录。
export function botQuotaState(q,nowMs=Date.now()){
 const o=q&&typeof q==='object'&&!Array.isArray(q)?q:{}
 if(o.exhausted||o.kind==='exhausted'||((o.kind==='quota'||o.kind==='credits')&&o.exhausted!==false))return 'exhausted'
 if(o.kind==='auth')return 'auth'
 const cd=botMs(o.cooldownUntil)
 if(o.kind==='cooldown'||(!Number.isNaN(cd)&&cd>nowMs))return 'cooldown'
 if(o.available===true||o.kind==='ok'||o.kind==='none')return 'ok'
 if(o.unknown||o.kind==='unknown'||o.kind==='network'||!o.kind||o.available===false)return 'unknown'
 return 'ok'
}
// 设置与笔记段“助手席位”内联区（只读列表 + 重试按钮，quotaRetry 由父级 handler 处理）。
export function botSeatsHtml(seats,o={}){
 const busy=o.busy||new Set(),nowMs=o.now??Date.now()
 const members=(Array.isArray(seats?.members)?seats.members:[]).filter(m=>m&&typeof m==='object').map((m,i)=>({...m,id:m.id??m.member??i}))
 if(seats?.error)return '<section class="bot-seats" data-bot-seats><h4>'+escape(t('bot.seats.heading'))+'</h4><small class="danger" role="alert">'+escape(t('bot.seats.failed',{reason:seats.error}))+'</small></section>'
 if(!members.length)return '<section class="bot-seats" data-bot-seats><h4>'+escape(t('bot.seats.heading'))+'</h4><small>'+escape(t('bot.seats.empty'))+'</small></section>'
 const rows=members.map(m=>{
  const q=m.quota&&typeof m.quota==='object'?m.quota:{}
  const state=botQuotaState(q,nowMs),qcls=BOT_QUOTA_CLASS[state]||'muted'
  const label=String(m.label??m.id??''),kind=m.kind!=null&&m.kind!==''?String(m.kind):''
  const resetAt=q.resetAt??null,resetRel=resetAt!=null?botRelTime(resetAt,nowMs):''
  const conf=q.confidence!=null&&q.confidence!==''?String(q.confidence):''
  const confText=conf?t('bot.seats.confidence',{confidence:conf}):''
  const reason=typeof q.reason==='string'?q.reason.trim():''
  const cd=q.cooldownUntil!=null&&q.cooldownUntil!==''?botRelTime(q.cooldownUntil,nowMs):''
  const mid=m.id??m.member??''
  const key='seatRetry:'+String(mid||label)
  return '<li class="bot-seat" data-seat="'+escape(String(mid??''))+'" data-quota="'+state+'">'+
   '<div class="bot-seat-head"><strong>'+escape(label)+'</strong>'+
   (['enforced','no_tools','gated','unverified'].includes(m.access)?'<span class="bot-seat-kind" data-access="'+m.access+'">'+escape(t('bot.access.'+m.access))+'</span>':'')+
   '<b class="bot-seat-quota '+qcls+'">'+escape(botQuotaLabel(state))+'</b>'+
   (['ok','unknown'].includes(state)&&!busy.has(key)?'':botBtn('quotaRetry',t('bot.seats.retry'),String(mid),'small',{busy:busy.has(key),busyLabel:t('bot.seats.retrying'),attrs:' data-member="'+escape(String(mid))+'"'}))+'</div>'+
   (['missing','broken'].includes(m.card?.block?.code)?'<small class="danger">'+escape(t('cap.block.'+m.card.block.code))+'</small>':'')+
   (resetRel?'<small class="bot-seat-reset">'+escape(t('bot.seats.resetAt',{time:botTime(resetAt),rel:resetRel}))+'</small>':'')+
   (cd?'<small class="bot-seat-cooldown">'+escape(t('bot.seats.cooldownUntil',{time:botTime(q.cooldownUntil),rel:cd}))+'</small>':'')+
   (reason?'<details class="bot-seat-reason"><summary>'+escape(t('bot.seats.reason'))+'</summary><code>'+escape(reason)+'</code></details>':'')+
   '</li>'
 }).join('')
 const sum=seats&&Number.isFinite(Number(seats.pending))?t('bot.seats.pending',{count:Number(seats.pending)}):''
 return '<section class="bot-seats" data-bot-seats><h4>'+escape(t('bot.seats.heading'))+'</h4>'+
  (sum?'<small class="bot-seats-pending">'+escape(sum)+'</small>':'')+
  '<ul class="bot-seat-list">'+rows+'</ul></section>'
}
// 任务页待审批卡（dispatchPending>0 时置顶）：完整任务包 + 内联原因输入 + 批准/拒绝，均带上包哈希 packageHash。
function botDispatchPackageHtml(item,bid,o={}){
 const busy=o.busy||new Set(),hash=String(item?.packageHash??item?.package_hash??'')
 const title=String(item?.title??''),brief=String(item?.brief??item?.note??''),scene=String(item?.scene??''),isolation=botDispatchIsolation(item)
 const seat=String(item?.member??item?.seat??item?.seatLabel??'')
 const matsRaw=Array.isArray(item?.materials)?item.materials:[]
 const mats=matsRaw.slice(0,BOT_MATERIALS_MAX).map(x=>typeof x==='string'?x:String(x?.path??x?.name??x?.label??JSON.stringify(x))).filter(Boolean)
 const id=item?.item??item?.itemId??item?.id??item?.key
 const iid=String(id??''),attrs=' data-item="'+escape(iid)+'" data-package="'+escape(hash)+'"'
 const key='dispatch:'+iid
 // neutral 档单独加醒目样式；其它值只按文本（有本地化就本地化）。
 const isoOpt=isolation==='neutral'?'<b class="bot-dispatch-neutral">'+escape(t('bot.dispatch.isolation.neutral'))+'</b>':
  isolation?(t('bot.dispatch.isolation.'+isolation)===('bot.dispatch.isolation.'+isolation)?escape(isolation):escape(t('bot.dispatch.isolation.'+isolation))):escape('—')
 const isoHtml=isoOpt
 const field=(label,val,cls='')=>'<div class="bot-dispatch-field'+(cls?' '+cls:'')+'"><small>'+escape(label)+'</small><span>'+val+'</span></div>'
 const isoClass=isolation==='neutral'?' is-neutral':''
 return '<article class="bot-dispatch-card'+isoClass+'" data-dispatch-item="'+escape(iid)+'" data-package-hash="'+escape(hash)+'"'+(isolation==='neutral'?' data-isolation="neutral"':'')+'>'+
  '<header><b class="bot-dispatch-tag">'+escape(t('bot.dispatch.pendingTag'))+'</b><strong>'+escape(title||oneLine(brief,80))+'</strong></header>'+
  field(t('bot.dispatch.title'),escape(title||'—'))+
  field(t('bot.dispatch.brief'),escape(brief||'—'))+
  field(t('bot.dispatch.scene'),escape(scene||'—'))+
  field(t('bot.dispatch.isolation'),isoHtml,isolation==='neutral'?'neutral':'')+
  field(t('bot.dispatch.seat'),escape(seat||'—')+(['selected','retained','auto','none'].includes(item?.routeReason)?' <small>'+escape(t('bot.dispatch.route.'+item.routeReason))+'</small>':''))+
  (Number.isFinite(item?.budget?.used)&&Number.isFinite(item?.budget?.limit)?field(t('bot.dispatch.budget'),escape(t('bot.dispatch.budgetValue',{used:item.budget.used,limit:item.budget.limit}))):'')+
  field(t('bot.dispatch.materials'),mats.length?('<ul class="bot-dispatch-materials">'+mats.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>'):escape('—'))+
  '<div class="bot-dispatch-hash"><small>'+escape(t('bot.dispatch.hash',{hash}))+'</small></div>'+
  (o.error?'<small class="danger" role="alert">'+escape(o.error)+'</small>':'')+
  '<div class="bot-dispatch-actions">'+
  botBtn('dispatchApprove',t('bot.dispatch.approve'),bid,'primary small',{busy:busy.has('dispatchApprove:'+iid),busyLabel:t('bot.dispatch.approving'),attrs})+
  '</div>'+
  '<div class="bot-dispatch-deny" data-bot-deny="'+escape(iid)+'" data-bot-form="dispatchDeny" data-key="dispatch-deny-draft-'+escape(iid)+'">'+
  '<label>'+escape(t('bot.dispatch.reason'))+'<input type="text" name="dispatchReason" maxlength="'+BOT_DENY_REASON_MAX+'" autocomplete="off" placeholder="'+escape(t('bot.dispatch.reasonPlaceholder'))+'"></label>'+
  '<small class="danger" role="alert" hidden></small>'+
  botBtn('dispatchDeny',t('bot.dispatch.deny'),bid,'small danger',{busy:busy.has('dispatchDeny:'+iid),busyLabel:t('bot.dispatch.denying'),attrs:attrs+' data-key="dispatch-deny-'+escape(iid)+'"'})+
  '</div>'+
  '</article>'
}
export function botDispatchCardsHtml(items,o={}){
 const list=(Array.isArray(items)?items:[]).filter(x=>x&&typeof x==='object')
 if(!list.length)return ''
 // 只渲染仍待审批的项（pending===false 或 0 视为已处理）；没有待审批项时整块不出现（dispatchPending>0 才置顶）。
 const shown=list.filter(x=>x.pending!==false&&x.pending!==0)
 if(!shown.length)return ''
 return '<section class="bot-dispatch" data-bot-dispatch><h4>'+escape(t('bot.dispatch.heading'))+
  '<span class="bot-count warn">'+escape(String(shown.length))+'</span></h4>'+
  shown.map(x=>botDispatchPackageHtml(x,o.bid??x?.bot??'',{busy:o.busy,error:o.errors?.get?.(String(o.bid??x?.bot??'')+':'+String(x?.item??x?.itemId??x?.id??x?.key??''))})).join('')+'</section>'
}
// v0.19：工作项手动表单 / 模板 / 通知 / 周报的纯逻辑辅助（不做 DOM 操作，便于测试）。
function botBudgetOf(item){
 const b=botParseJson(item?.budget,null)
 const n=Number(b?.autoDailyMax),m=Number(b?.chainMax)
 const out={}
 if(Number.isInteger(m)&&m>=1&&m<=3)out.chainMax=m
 if(Number.isInteger(n)&&n>=1&&n<=BOT_BUDGET_MAX)out.autoDailyMax=n
 return out
}
// <textarea name="checks"> 的文本形态：每行 \t 分隔 type/path/text（git_clean 允许空 path）。
function botChecksToText(checks){
 const list=Array.isArray(checks)?checks:[]
 return list.map(c=>{
  const type=String(c?.type??''),path=String(c?.path??''),text=String(c?.text??'')
  if(type==='git_clean')return type
  return type==='file_contains'?[type,path,text].join('\t'):[type,path].join('\t')
 }).join('\n')
}
// 解析表单文本为 checks 数组；空行跳过。返回 {ok} 或 {error:'checks_too_many'|'path'|'text'}。
function botChecksFromText(text){
 const lines=String(text??'').split(/\r?\n/).map(l=>l.trim()).filter(Boolean)
 if(lines.length>BOT_CHECKS_MAX)return {ok:false,error:'checks_too_many'}
 const out=[]
 for(const line of lines){
  const parts=line.split('\t'),type=parts[0]?.trim()||''
  if(!BOT_CHECK_TYPES.includes(type))return {ok:false,error:'path'}
  const path=parts[1]?.trim()||''
  if(type==='git_clean'){out.push(path?{type,path}:{type});continue}
  if(!path)return {ok:false,error:'path'}
  if(type==='file_contains'){
   const t=parts[2]?.trim()||''
   if(!t)return {ok:false,error:'text'}
   out.push({type,path,text:t});continue
  }
  out.push({type,path})
 }
 return {ok:true,checks:out}
}
// 手动发送通知的结果（item:<bot>:<item>）既给卡片内联显示，也给单页 view 用。
const notifyMessages=new Map()
const itemNotifyMessage=(bid,itemId)=>{const m=notifyMessages.get('item:'+String(bid)+':'+String(itemId));return m?{err:false,...m}:null}
function botPresetsOf(list){
 const all=Array.isArray(list)?list:[]
 const builtin=all.filter(t=>t?.source==='builtin'),user=all.filter(t=>t?.source!=='builtin')
 return [...builtin,...user]
}
function botWorkItemFormHtml(bid,item,o={}){
 const editing=item!=null,id=editing?item.id:null,busy=o.busy||new Set(),running=!!o.running,open=!!o.open
 const fields=editing?(o.fields||{}):{}
 const title=editing?String(fields.title??item?.title??''):''
 const note=editing?String(fields.note??item?.note??''):''
 const doneMeans=editing?String(fields.done_means??item?.done_means??''):''
 const kind=BOT_KINDS.includes(fields.kind)?fields.kind:(BOT_KINDS.includes(item?.kind)?item.kind:'task')
 const checksText=editing?botChecksToText(item?.checks):''
 const budget=botBudgetOf(item)
 const autoDaily=editing?String(fields.budget??(budget.autoDailyMax??'')):''
 const presets=botPresetsOf(o.templates)
 const presetOptions=presets.length?'<option value="">'+escape(t('bot.tplNone'))+'</option>'+presets.map(p=>'<option value="'+escape(p?.name)+'">'+escape(String(p?.name??''))+'</option>').join(''):''
 const key=editing?'item-edit-'+item.id:'item-new-'+bid
 const saving=busy.has(editing?'itemSave:'+item.id:'itemSave:'+bid)
 const disabled=running?' disabled':''
 const presetRow=presets.length?'<div class="bot-presets bot-item-presets" role="group" aria-label="'+escape(t('bot.tplField'))+'"><label>'+escape(t('bot.tplField'))+
  '<select name="preset">'+presetOptions+'</select></label>'+botBtn('itemPresetApply',t('bot.tplApply'),bid,'small',{attrs:' data-item-form="'+(editing?escape(id):'new')+'"'})+'</div>':''
 const body='<div class="bot-item-form-grid">'+
  '<label>'+escape(t('bot.itemTitleField'))+'<input name="title" maxlength="'+BOT_TITLE_MAX+'" autocomplete="off" required value="'+escape(title)+'"'+disabled+'></label>'+
  '<label class="bot-item-form-wide">'+escape(t('bot.itemNoteField'))+'<textarea name="note" rows="2" maxlength="'+BOT_NOTE_MAX+'"'+disabled+'>'+escape(note)+'</textarea></label>'+
  '<label class="bot-item-form-wide">'+escape(t('bot.itemDoneMeansField'))+'<textarea name="done_means" rows="2" maxlength="'+BOT_DONE_MEANS_MAX+'"'+disabled+'>'+escape(doneMeans)+'</textarea></label></div>'+
  '<details class="bot-item-advanced" data-bot-details="itemadv-'+escape(key)+'"><summary>'+escape(t('bot.advanced'))+'</summary>'+
  '<div class="bot-item-form-grid">'+
  '<label>'+escape(t('bot.itemKindField'))+'<select name="kind"'+disabled+'>'+BOT_KINDS.map(k=>'<option value="'+k+'"'+(k===kind?' selected':'')+'>'+escape(t('bot.itemKind.'+k))+'</option>').join('')+'</select></label>'+
  '<label class="bot-item-form-wide">'+tip('bot.itemChecksField','bot.itemChecksHint')+'<textarea name="checks" rows="3" maxlength="1600" placeholder="'+escape(t('bot.itemChecksPlaceholder'))+'"'+disabled+'>'+escape(checksText)+'</textarea></label>'+
  '<label>'+tip('bot.itemBudgetField','bot.itemBudgetHint')+'<input name="budget" type="number" min="1" max="'+BOT_BUDGET_MAX+'" step="1" inputmode="numeric" value="'+escape(autoDaily)+'"'+disabled+'></label>'+
  '</div>'+presetRow+'</details>'
 const customCount=presets.filter(p=>p?.source!=='builtin').length
 const tplSave=!editing&&customCount<BOT_TEMPLATES_MAX?botBtn('tplSave',t('bot.tplSave'),bid,'small',{attrs:' data-item-form="new"'}):''
 const foot='<footer><small class="danger bot-item-error" data-item-error role="alert" hidden></small>'+tplSave+
  (editing?botBtn('itemEditCancel',t('bot.itemCancel'),bid,'small',{attrs:' data-item="'+escape(id)+'"'}):'')+
  '<button type="submit" class="primary"'+(saving||running?' disabled':'')+'>'+escape(saving?t('common.saving'):t('bot.itemSave'))+'</button></footer>'
 const form='<form class="bot-item-form" data-bot-form="item" data-bid="'+escape(bid)+'"'+(editing?' data-item="'+escape(id)+'"':'')+' data-key="'+escape(key)+'" novalidate>'+
  '<h4>'+escape(t(editing?'bot.itemFormEditHeading':'bot.itemFormHeading'))+'</h4>'+body+
  (running?'<small class="danger" data-item-running role="alert">'+escape(t('bot.itemRunningEdit'))+'</small>':'')+foot+'</form>'
 return form
}
function botItemNewDetailsHtml(bid,o={}){
 const form=botWorkItemFormHtml(bid,null,o)
 return '<details class="bot-item-new" data-bot-details="itemnew-'+escape(bid)+'"'+(o.open?' open':'')+'><summary>'+escape(t('bot.itemNew'))+'</summary>'+form+'</details>'
}
function botTemplatesHtml(id,templates,o={}){
 const list=(Array.isArray(templates)?templates:[]).filter(p=>p&&p.source!=='builtin')
 if(!list.length)return ''
 const busy=o.busy||new Set()
 return '<section class="bot-templates" data-bot-templates="'+escape(id)+'"><h4>'+escape(t('bot.tplManage'))+'</h4>'+
  '<ul class="bot-tpl-list">'+list.map((p,i)=>{
   const name=String(p?.name??''),user=p?.source!=='builtin'
   return '<li class="bot-tpl-item" data-tpl="'+escape(name)+'"><strong>'+escape(name)+'</strong>'+
    '<b class="bot-item-tag">'+escape(t(user?'bot.tplUser':'bot.tplBuiltin'))+'</b>'+
    (user?botBtn('tplRemove',t('bot.tplRemove'),id,'small danger',{busy:busy.has('tplRemove:'+id+':'+name),attrs:' data-tpl="'+escape(name)+'"'}):'')+'</li>'
  }).join('')+'</ul></section>'
}
function botNotifyFormHtml(id,b,o={}){
 const n=b?.notify&&typeof b.notify==='object'?b.notify:{}
 const busy=o.busy||new Set(),saving=busy.has('notify:'+id),testing=busy.has('notifyTest:'+id),removing=busy.has('notifyRemove:'+id)
 const configured=!!n.configured,provider=BOT_NOTIFY_PROVIDERS.includes(n.provider)?n.provider:'feishu'
 const name=String(n.name??''),enabled=n.enabled!==false
 const state=[configured?t('bot.notifyState.configured'):t('bot.notifyState.missing'),
  n.hasSecret?t('bot.notifyState.secret'):t('bot.notifyState.noSecret'),
  enabled?t('bot.notifyState.enabled'):t('bot.notifyState.disabled'),
  t('bot.notifyState.last',{status:n.lastStatus?botNotifyStateLabel(n.lastStatus):t('bot.notifyState.never')})].join(' · ')
 const opts=BOT_NOTIFY_PROVIDERS.map(p=>'<option value="'+p+'"'+(p===provider?' selected':'')+'>'+escape(botNotifyLabel(p))+'</option>').join('')
 const alert=o.testMsg?'<small class="'+(o.testErr?'danger':'ok')+'" role="status" data-bot-notify-result>'+escape(o.testMsg)+'</small>':''
 return '<form class="bot-notify" data-bot-form="notify" data-bid="'+escape(id)+'" data-key="notify-'+escape(id)+'" novalidate>'+
  '<h4>'+tip('bot.notifyHeading','bot.notifyNote')+'</h4>'+
  '<p class="bot-notify-state'+(configured?' ok':'')+'">'+escape(state)+'</p>'+
  '<div class="bot-notify-grid">'+
  '<label>'+escape(t('bot.notifyProvider'))+'<select name="provider">'+opts+'</select></label>'+
  '<label>'+escape(t('bot.notifyNameField'))+'<input name="name" maxlength="80" autocomplete="off" value="'+escape(name)+'" required></label>'+
  '<label class="bot-notify-wide">'+escape(t('bot.notifyUrlField'))+'<input name="url" maxlength="2000" autocomplete="off" placeholder="'+escape(configured?t('bot.notifyUrlKeep'):'')+'"></label>'+
  '<label class="bot-notify-wide">'+escape(t('bot.notifySecretField'))+'<input type="password" name="secret" maxlength="500" autocomplete="new-password" placeholder="'+escape(n.hasSecret?t('bot.notifySecretKeep'):'')+'"></label>'+
  '<label class="bot-check bot-notify-wide"><input type="checkbox" name="enabled"'+(enabled?' checked':'')+'> <span>'+escape(t('bot.notifyEnabledField'))+'</span></label></div>'+
  alert+'<footer><small class="danger" role="alert" hidden></small>'+
  '<button type="submit" class="small"'+(saving?' disabled':'')+'>'+escape(saving?t('common.saving'):t('bot.notifySave'))+'</button>'+
  botBtn('notifyTest',t('bot.notifyTest'),id,'small',{busy:testing,busyLabel:t('bot.notifyTesting'),disabled:!configured})+
  (configured?botBtn('notifyRemove',t('bot.notifyRemove'),id,'small danger',{busy:removing}):'')+
  '</footer></form>'
}
const botReportReason=r=>{const k='bot.report.reason.'+r,v=t(k);return v===k?localize(String(r)):v}
function botReportHtml(id,report,o={}){
 const view=report&&typeof report==='object'&&'report' in report&&('days' in report||'open' in report)
 if(view){o={days:report.days??o.days,open:report.open??o.open};report=report.report??null}
 const days=BOT_REPORT_DAYS.includes(Number(o.days))?Number(o.days):7
 const tabs='<div class="bot-report-tabs" role="group" aria-label="'+escape(t('bot.reportHeading'))+'">'+BOT_REPORT_DAYS.map(d=>
  '<button type="button" class="small'+(d===days?' primary':'')+'" data-bot="reportDays" data-bid="'+escape(id)+'" data-days="'+d+'" aria-pressed="'+(d===days)+'">'+escape(t('bot.reportDays'+d))+'</button>').join('')+'</div>'
 const err=r=>'<small class="danger" role="alert">'+escape(t('bot.reportFailed',{reason:r}))+'</small>'
 const partial=!!report&&(report.truncated||report.partial===true||report.completeness==='partial')
 const badge=partial?'<b class="bot-report-badge">'+escape(t('bot.reportPartial'))+'</b>':''
 const head='<summary>'+escape(t('bot.reportHeading'))+badge+'</summary><div class="bot-report-body">'+tabs
 let body=''
 if(report==null)body='<small>'+escape(t('bot.reportLoading'))+'</small>'
 else if(report.error)body=err(String(report.error))
 else if(report.bad_window||report.ok===false)body=err(report.reason?botReportReason(report.reason):t('bot.reportEmpty'))
 else{
  const r=report.runs||{},it=report.items||{},ls=report.lessons||{}
  const row=(label,value)=>'<div class="bot-report-row"><dt>'+escape(label)+'</dt><dd>'+value+'</dd></div>'
  const num=v=>Number.isFinite(Number(v))?Number(v):0
  const win=report.window&&typeof report.window==='object'?(report.window.from?escape(botTime(report.window.from))+' – ':'')+(report.window.to?escape(botTime(report.window.to)):''):''
  const top=Array.isArray(report.topItems)?report.topItems.filter(x=>x&&x.item!=null).slice(0,10):[]
  body='<dl class="bot-report-stats">'+
   (win?row(t('bot.reportWindow'),escape(win)):'')+
   row(t('bot.reportRuns'),escape(t('bot.reportRunsValue',{total:num(r.total),ok:num(r.ok),failed:num(r.failed)})))+
   row(t('bot.reportItems'),escape(t('bot.reportItemsValue',{done:num(it.done),needsYou:num(it.needsYou)})))+
   row(t('bot.reportDecisions'),String(num(report.decisions)))+
   row(t('bot.reportBudget'),String(num(report.budgetEvents)))+
   row(t('bot.reportLessons'),escape(t('bot.reportLessonsValue',{accepted:num(ls.accepted),pending:num(ls.pending),dismissed:num(ls.dismissed)})))+
   row(t('bot.reportAsks'),String(num(report.asks)))+
   row(t('bot.reportActive'),String(num(report.activeItems)))+
   row(t('bot.reportSkipped'),String(num(report.skipped)))+'</dl>'+
   (partial?'<small class="bot-report-truncated">'+escape(t('bot.reportTruncatedNote'))+'</small>':'')+
   (top.length?'<h5>'+escape(t('bot.reportTop'))+'</h5><ul class="bot-report-top">'+top.map(x=>'<li>'+escape(t('bot.reportTopLine',{item:String(x.item),runs:num(x.runs)}))+'</li>').join('')+'</ul>':'')+
   (num(r.total)===0&&!top.length?'<small class="bot-report-empty">'+escape(t('bot.reportEmpty'))+'</small>':'')
 }
 return '<details class="bot-report" data-bot-report="'+escape(id)+'" data-report-days="'+days+'"'+(o.open?' open':'')+'>'+head+body+'</dl></details>'
}
const botCrew=item=>{const c=botParseJson(item?.crew,null);return c&&typeof c==='object'&&!Array.isArray(c)?c:null}
const botCrewActive=c=>['planning','proposed','running','reporting'].includes(c?.state)
// 副本里还有没处理的改动时，后端不接受验收和重新拆解。
const botCrewUnmerged=c=>!!c?.copy&&c.changes?.state!=='merged'&&(!c.changes||c.changes.total>0)
const botCrewReason=r=>botLabel('bot.crew.why.',r)
const botCrewBusyKey=(act,item,key)=>act+':'+item+(key==null?'':':'+key)
const BOT_CREW_SETTLED=['merged','undone','discarded','accepted']
function botCrewOutcome(r){
 if(BOT_CREW_SETTLED.includes(r?.reason))return botCrewReason(r.reason)
 if(Array.isArray(r?.conflicts)&&r.conflicts.length)return t('bot.crew.held',{reason:botCrewReason(r.reason)+' '+r.conflicts.slice(0,5).join(', ')})
 if(Number(r?.started)>0)return t('bot.crew.started',{count:r.started})
 if(r?.reason!=null&&r.reason!=='')return t('bot.crew.held',{reason:botCrewReason(r.reason)})
 return t('bot.crew.received')
}
// 副本里的改动：先看差异，合入按钮只在看过当前这份差异之后出现，并绑定同一个哈希。
function botCrewChangesHtml(item,bid,c,o={}){
 if(!c.copy||botCrewActive(c))return ''
 const id=item.id,busy=o.busy||new Set(),ch=c.changes,state=ch?.state??'pending',files=Array.isArray(ch?.files)?ch.files:[],diff=o.crewDiffs?.get?.(String(id))
 const closed=['done','canceled'].includes(item.status),paused=!!o.botPaused
 const button=(act,label,cls='small',extra='',off=false)=>botBtn(act,t('bot.crew.'+label),bid,cls,{busy:busy.has(botCrewBusyKey(act,id)),disabled:off,attrs:' data-item="'+escape(id)+'"'+extra})
 const shown=diff&&!diff.error&&diff.hash===ch?.hash?diff:null
 const mark={added:'+',modified:'~',deleted:'−'}
 const list=files.length&&!shown?'<ul class="bot-crew-files">'+files.map(f=>'<li><b>'+(mark[f.kind]||'?')+'</b> <code>'+escape(f.path)+'</code> <small>'+escape(botLabel('bot.crew.kind.',f.kind))+'</small></li>').join('')+(ch.total>files.length?'<li><small>'+escape(t('bot.crew.moreFiles',{count:ch.total-files.length}))+'</small></li>':'')+'</ul>':''
 const text=shown?diffFilesHtml(shown.files,id):''
 const actions=state==='pending'?(!ch||ch.total?button('crewDiff',shown?'refreshDiff':'viewDiff',shown?'small':'primary small'):'')+
   (shown&&ch.total&&!closed&&ch.viewed!==false?button('crewMerge','merge','primary small',' data-hash="'+escape(ch.hash)+'"',paused):'')+button('crewDiscard','discardChanges','small danger'):
  ['merged','interrupted'].includes(state)?button('crewDiff','viewDiff')+button('crewUndo','undo','small danger'):''
 return '<div class="bot-crew-changes" data-crew-changes="'+escape(state)+'"><strong>'+escape(t('bot.crew.changes.'+state,{count:ch?.total??0}))+'</strong>'+list+text+
  (diff?.error?'<small class="danger" role="alert">'+escape(diff.error)+'</small>':'')+'<div class="bot-crew-actions">'+actions+'</div></div>'
}
function botCrewHtml(item,bid,o={}){
 const c=botCrew(item)
 if(!c)return ''
 const id=item.id,busy=o.busy||new Set(),tasks=Array.isArray(c.tasks)?c.tasks:[],closed=['done','canceled'].includes(item.status)
 const locked=closed||!!item.paused||!!o.botPaused,attrs=' data-item="'+escape(id)+'"'
 const button=(act,label,extra='',key)=>botBtn(act,t('bot.crew.'+label),bid,act==='crewApprove'?'primary small':'small',{busy:busy.has(botCrewBusyKey(act,id,key)),disabled:locked,attrs:attrs+extra})
 // 导入后批准已作废、或内容已变化：后端会拒绝继续，只留重新拆解。
 const usable=c.approved!==false&&!c.stale,expired=['stopped','reported'].includes(c.state)&&!usable&&tasks.some(w=>['failed','review','question','waiting'].includes(w?.state))
 const rows=tasks.map(w=>{
  const key=String(w?.key??''),wa=' data-key="'+escape(key)+'"',after=Array.isArray(w?.after)?w.after:[]
  const retry=usable&&['failed','review'].includes(w?.state)&&Number(w.attempt)<3&&['stopped','reported','running'].includes(c.state)?button('crewRetry','retry',wa,key):''
  const adopt=usable&&w?.state==='review'&&['stopped','reported','running'].includes(c.state)?'<p class="bot-crew-review">'+escape(t(w.note==='partial'?'bot.crew.reviewPartial':'bot.crew.reviewUnstructured'))+'</p>'+button('crewAccept','adopt',wa,key):''
  const answer=usable&&w?.state==='question'&&!closed?'<form class="bot-crew-answer" data-bot-form="crewAnswer" data-bid="'+escape(bid)+'" data-item="'+escape(id)+'" data-worker="'+escape(key)+'" data-key="'+escape(JSON.stringify(['crewAnswer',String(bid),String(id),key]))+'" novalidate>'+
   '<label>'+escape(t('bot.crew.answer'))+'<textarea name="answer" rows="2" maxlength="2000"'+(locked?' disabled':'')+'></textarea></label>'+
   '<footer><small class="danger" role="alert" hidden></small><button type="submit" class="small"'+(locked||busy.has(botCrewBusyKey('crewAnswer',id,key))?' disabled':'')+'>'+escape(t('bot.crew.sendAnswer'))+'</button></footer></form>':''
  return '<li class="bot-crew-worker"><header><strong>'+escape(w?.title)+'</strong><span>'+escape(w?.state==='done'&&w.accepted?t('bot.crew.adopted'):botLabel('bot.crew.task.',w?.state))+'</span></header>'+
   '<small>'+escape(w?.seat)+(w?.scene==='edit'?' · '+escape(t('bot.crew.sceneEdit')):'')+(w?.state==='waiting'&&after.length?' · '+escape(t('bot.crew.after'))+' '+after.map(k=>escape(tasks.find(x=>x?.key===k)?.title??k)).join(t('conn.sep')):'')+'</small>'+
   (c.state==='proposed'?'<p>'+escape(t('bot.crew.brief'))+': '+escape(w?.brief)+'</p>':'')+
   (w?.summary?'<p>'+escape(w.summary)+'</p>':'')+(w?.error?'<p class="danger">'+escape(localize(String(w.error)))+'</p>':'')+
   (w?.state==='question'?'<p class="bot-crew-question">'+escape(t('bot.crew.question'))+': '+escape(w?.question)+'</p>':'')+adopt+retry+answer+'</li>'
 }).join('')
 const actions=closed?'':c.state==='proposed'?button('crewApprove','approve',' data-hash="'+escape(c.hash)+'"')+button('crewPlan','replan')+button('crewStop','discard'):
  botCrewActive(c)?button('crewStop','stop'):['stopped','reported'].includes(c.state)&&!botCrewUnmerged(c)?button('crewPlan','replan'):''
 return '<section class="bot-crew" aria-label="'+escape(t('bot.crew.title'))+'"><header><strong>'+escape(t('bot.crew.title'))+'</strong><span>'+escape(botLabel('bot.crew.state.',c.state))+'</span></header>'+
  (c.reason?'<p>'+escape(t('bot.crew.reason'))+': '+escape(botCrewReason(c.reason))+'</p>':'')+
  (expired&&!closed?'<p>'+escape(t('bot.crew.expired'))+'</p>':'')+
  (c.budget&&c.budget.used>=c.budget.limit?'<p>'+escape(t('bot.crew.budget',{used:c.budget.used,limit:c.budget.limit}))+'</p>':'')+
  (c.state==='proposed'?'<small>'+escape(t(tasks.some(w=>w?.scene==='edit')?'bot.crew.approvalHintEdit':'bot.crew.approvalHint'))+'</small>':'')+
  (rows?'<details class="bot-crew-list" data-bot-details="crew-'+escape(id)+'-'+escape(c.state)+'"'+(c.state==='reported'&&tasks.every(w=>w?.state==='done')?'':' open')+'><summary>'+escape(t('bot.crew.tasks',{count:tasks.length}))+'</summary><ol class="bot-crew-workers">'+rows+'</ol></details>':'')+
  (c.state==='reported'&&c.summary?'<p class="bot-crew-summary">'+escape(c.summary)+'</p>':'')+
  botCrewChangesHtml(item,bid,c,o)+
  (actions?'<div class="bot-crew-actions">'+actions+'</div>':'')+'</section>'
}
function botCrewRawHtml(item,evState){
 const c=botCrew(item),full=botCrew(evState?.item)
 if(!c||!full||c.hash!==full.hash)return ''
 const tasks=Array.isArray(c.tasks)?c.tasks:[]
 const rows=(Array.isArray(full.tasks)?full.tasks:[]).filter(w=>w?.answer!=null&&tasks.some(x=>x.key===w.key&&x.attempt===w.attempt&&x.state===w.state)).map(w=>
  '<div><strong>'+escape(w.title)+'</strong><pre>'+escape(w.answer)+'</pre></div>').join('')
 return rows?'<details class="bot-crew-raw" data-bot-details="crew-raw-'+escape(item.id)+'"><summary>'+escape(t('bot.crew.untrusted'))+'</summary>'+rows+'</details>':''
}
function botWorkItemCardHtml(item,bid,o={}){
 const id=item?.id,st=String(item?.status||'planned'),cls=BOT_ITEM_STATUS_CLASS[st]||''
 const paused=!!item?.paused,closed=st==='done'||st==='canceled',busy=o.busy||new Set()
 const rawChecks=botParseJson(item?.checks,[]),checks=Array.isArray(rawChecks)?rawChecks:[]
 const q=botParseJson(item?.question,null),review=botParseJson(item?.review,null)
 const qChecks=Array.isArray(q?.checks)?q.checks:null
 const hasPendingQ=!!(q&&typeof q==='object'&&!Array.isArray(q)&&!q.answeredAt&&!Object.hasOwn(q,'answered'))
 const attrs=' data-item="'+escape(id)+'"'
 // 派发项走独立审批：普通回答/选项会被后端拒绝，因此这里只留验收；恢复与重派用专用操作。
 const rawDispatch=botParseJson(item?.dispatch,null),dp=rawDispatch&&typeof rawDispatch==='object'&&!Array.isArray(rawDispatch)?rawDispatch:null
 const dState=String(dp?.state??''),dEnded=dState==='done'||dState==='canceled',dPending=dState==='planned'&&st==='needs_you'
 const crew=botCrew(item),crewActive=botCrewActive(crew)
 const checksBadge=qChecks&&qChecks.length?(()=>{
  const passed=qChecks.filter(c=>c?.pass).length
  return '<b class="bot-item-checks'+(passed===qChecks.length?' ok':' warn')+'">'+escape(t('bot.itemChecksResult',{passed,total:qChecks.length}))+'</b>'
 })():checks.length?'<b class="bot-item-checks">'+escape(t('bot.itemChecksCount',{count:checks.length}))+'</b>':''
 const links=(item?.project!=null?'<b class="bot-item-tag">'+escape(t('bot.itemProject',{id:item.project}))+'</b>':'')+
  (item?.task!=null?'<b class="bot-item-tag">'+escape(t('bot.itemTask',{id:item.task}))+'</b>':'')
 let qHtml=''
 if(hasPendingQ&&!crewActive){
  const qText=String(q.text??q.question??'').trim()
  const opts=!dp&&Array.isArray(q.options)?q.options.map(x=>String(x??'').trim()).filter(Boolean):[]
  const checkList=qChecks&&qChecks.length?'<ul class="bot-item-check-list">'+qChecks.map(c=>
   '<li class="'+(c?.pass?'ok':'bad')+'"><code>'+escape(c?.type)+'</code><span>'+escape(t(c?.pass?'bot.itemCheckPass':'bot.itemCheckFail'))+(c?.detail?' · '+escape(c.detail):'')+'</span></li>'
  ).join('')+'</ul>':''
  const acceptBtn=q.kind==='accept'&&!botCrewUnmerged(crew)?botBtn('itemAccept',t(crew?.state==='reported'&&!checks.length?'bot.crew.acceptUnverified':'bot.itemAccept'),bid,'primary small',{busy:busy.has('itemAccept:'+id),attrs}):''
  const optBtns=opts.map(opt=>botBtn('itemOption',opt,bid,'small bot-item-opt',{busy:busy.has('itemAnswer:'+id),attrs:attrs+' data-answer="'+escape(opt)+'"'})).join('')
  const answerForm=st==='needs_you'&&!dp&&!(crew&&q.kind==='accept')?'<form class="bot-item-answer-form" data-bot-form="itemAnswer" data-bid="'+escape(bid)+'" data-item="'+escape(id)+'" data-key="item-answer-'+escape(id)+'" novalidate>'+
   '<textarea name="answer" rows="2" maxlength="2000" placeholder="'+escape(t('bot.itemAnswerPlaceholder'))+'"></textarea>'+
   '<footer><small class="danger" role="alert" hidden></small><button type="submit" class="primary small"'+(busy.has('itemAnswer:'+id)?' disabled':'')+'>'+escape(busy.has('itemAnswer:'+id)?t('common.saving'):t('bot.itemAnswerSubmit'))+'</button></footer></form>':''
  qHtml='<div class="bot-item-question">'+(qText?'<p class="bot-item-question-text">'+escape(localize(qText))+'</p>':'')+checkList+
   (acceptBtn||optBtns?'<div class="bot-item-options">'+acceptBtn+optBtns+'</div>':'')+answerForm+'</div>'
 }
 const editing=!!o.editor&&String(o.editor)===String(id),running=!!o.running||busy.has('itemRun:'+id)
 const rule=o.notifyRule,canNotify=st==='needs_you'&&(rule==null||rule==='approve')&&!!o.notifyConfigured
 const notifyKey='notifySend:'+id,notifyMsg=itemNotifyMessage(bid,id)
 const notifyBtn=canNotify?botBtn('itemNotify',t('bot.sendNotify'),bid,'small',{busy:busy.has(notifyKey),busyLabel:t('bot.sendNotifySending'),attrs}):''
 const notifyResult=notifyMsg?'<small class="'+(notifyMsg.err?'danger':'ok')+'" role="status" data-bot-notify-send="'+escape(id)+'">'+escape(notifyMsg.text)+'</small>':''
 const editBtn=editing||crewActive?'':botBtn('itemEdit',t('bot.itemEdit'),bid,'small',{disabled:running,title:running?t('bot.itemRunningEdit'):'',attrs})
 const actions=closed?
   botBtn('itemReopen',t('bot.itemReopen'),bid,'small',{busy:busy.has('itemReopen:'+id),attrs}):
   [crewActive||st==='working'||dp&&(dPending||dEnded||dState==='verified')?'':dp?
     botBtn('dispatchRun',t(dState==='needs_you'?'bot.dispatch.again':'bot.dispatch.submit'),bid,'small',{busy:busy.has('dispatchRun:'+id),disabled:paused,attrs}):
     hasPendingQ||crew?'':botBtn('itemRun',t('bot.itemRun'),bid,'small',{busy:busy.has('itemRun:'+id),disabled:paused,attrs}),
    dp&&paused&&!dEnded?botBtn('dispatchResume',t('bot.dispatch.resume'),bid,'small',{busy:busy.has('dispatchResume:'+id),disabled:!!o.botPaused,title:o.botPaused?t('bot.dispatch.resumeBotFirst'):'',attrs}):paused?botBtn('itemPause',t('bot.toggleEnable'),bid,'small',{busy:busy.has('itemPause:'+id),attrs:attrs+' data-paused="1"'}):'',
   ].join('')
 const extra=closed?'':[paused?'':botBtn('itemPause',t(paused?'bot.toggleEnable':'bot.togglePause'),bid,'small',{busy:busy.has('itemPause:'+id),attrs:attrs+' data-paused="'+(paused?1:0)+'"'}),
    botBtn('itemClose',t('bot.itemClose'),bid,'small danger',{busy:busy.has('itemClose:'+id),attrs}),
    editBtn,notifyBtn].join('')
  const evState=o.itemEvents?.get?.(String(id))||null
  const whyText=dp&&hasPendingQ&&typeof q.reason==='string'&&q.reason&&(!dEnded||q.reason==='dispatch_denied')?botDispatchReason(q.reason):''
  const dLine=dp?'<p class="bot-dispatch-line"><b class="bot-dispatch-tag">'+escape(t('bot.dispatch.line'))+'</b><span>'+
   escape([dp.seat&&dp.seat!=='unavailable'?String(dp.seat):'',botDispatchState(dState),whyText].filter(Boolean).join(' · '))+'</span></p>':''
  const dForm=!dp||crewActive||dState!=='needs_you'||closed||paused||st==='working'||editing?'':botDispatchFormHtml(bid,item,{busy,seats:o.seats,now:o.now,dispatch:dp})
  const note=String(item?.note??'').trim(),doneMeans=String(item?.done_means??'').trim(),closeNote=String(item?.close_note??'').trim()
  const details='<details class="bot-item-details" data-bot-details="item-'+escape(id)+'"'+(crew?' data-crew-item="'+escape(id)+'"':'')+(evState&&!crew?' open':'')+'><summary>'+escape(t('bot.itemDetails'))+'</summary>'+
   '<div class="bot-item-details-body">'+
   (note?'<p class="bot-item-field"><strong>'+escape(t('bot.itemNoteLabel'))+': </strong>'+escape(note)+'</p>':'')+
   (doneMeans?'<p class="bot-item-field"><strong>'+escape(t('bot.itemDoneMeansLabel'))+': </strong>'+escape(doneMeans)+'</p>':'')+
   (closeNote?'<p class="bot-item-field"><strong>'+escape(t('bot.itemCloseNoteLabel'))+': </strong>'+escape(closeNote)+'</p>':'')+
   botItemReviewHtml(review)+botCrewRawHtml(item,evState)+botItemEventsHtml(bid,id,evState)+'</div></details>'
  const editor=editing&&!running&&!crewActive?botWorkItemFormHtml(bid,item,{busy,running:false,templates:o.templates}):''
  const runningNote=editing&&running?'<small class="danger" data-item-running role="alert">'+escape(t('bot.itemRunningEdit'))+'</small>':''
  return '<article class="bot-item'+(cls?' '+cls:'')+(paused?' is-paused':'')+'" data-item="'+escape(id)+'">'+
   '<header><b class="bot-status '+cls+'">'+escape(botItemStatusLabel(st))+'</b>'+
   (paused?'<b class="bot-badge paused">'+escape(t('bot.paused'))+'</b>':'')+
   '<strong>'+escape(item?.title)+'</strong>'+checksBadge+(st==='done'&&crew&&!checks.length?'<b class="bot-item-checks warn">'+escape(t('bot.crew.unverified'))+'</b>':'')+'</header>'+
   (st==='working'?botPhaseHtml(o.phase,o.phase?.item!=null&&o.phase.item===id):'')+dLine+botCrewHtml(item,bid,o)+qHtml+(actions?'<div class="bot-item-actions">'+actions+'</div>':'')+notifyResult+runningNote+editor+
   (extra||dForm?'<details class="bot-item-more" data-bot-details="itemmore-'+escape(id)+'"><summary>'+escape(t('bot.itemMore'))+'</summary><div class="bot-item-actions">'+extra+'</div>'+dForm+'</details>':'')+details+'</article>'
}
export function botWorkItemsHtml(bid,data,o={}){
 const busy=o.busy||new Set()
 const list=data?.items
 let body=''
 if(list===null){
  body=data?.error?'<small class="danger" role="alert">'+escape(t('bot.itemsLoadFailed',{reason:data.error}))+'</small>':'<small>'+escape(t('common.loading'))+'</small>'
 }else if(!Array.isArray(list)||!list.length){
  body=(data?.error?'':'<div class="bot-items-empty"><p>'+escape(t('bot.itemsEmpty'))+'</p>'+botBtn('sayInChat',t('bot.sayInChat'),bid,'small',{attrs:' data-say="'+escape(t('bot.itemSayDraft'))+'"'})+'</div>')+(data?.error?'<small class="danger" role="alert">'+escape(t('bot.itemsLoadFailed',{reason:data.error}))+'</small>':'')
 }else{
  const byTime=(a,b)=>Number(b?.updated||0)-Number(a?.updated||0)||Number(b?.id||0)-Number(a?.id||0)
  const activeGroups=BOT_ITEM_ACTIVE_GROUPS.map(st=>{
   const rows=list.filter(x=>String(x?.status)===st).sort(byTime)
   if(!rows.length)return ''
   return '<div class="bot-items-group" data-group="'+st+'"><h5 class="bot-items-group-title">'+escape(botItemStatusLabel(st))+' ('+rows.length+')</h5>'+
    '<div class="bot-items-list">'+rows.map(x=>botWorkItemCardHtml(x,bid,o)).join('')+'</div></div>'
  }).filter(Boolean).join('')
  const doneAll=list.filter(x=>String(x?.status)==='done').sort(byTime)
  const canceledAll=list.filter(x=>String(x?.status)==='canceled').sort(byTime)
  const recentClosed=[...doneAll.slice(0,BOT_ITEMS_CLOSED_MAX),...canceledAll.slice(0,BOT_ITEMS_CLOSED_MAX)]
  const closedHtml=doneAll.length||canceledAll.length?'<details class="bot-items-closed" data-bot-details="closed-'+escape(bid)+'"><summary>'+
   escape(t('bot.itemsClosedHeading',{done:doneAll.length,canceled:canceledAll.length}))+'</summary>'+
   '<div class="bot-items-list">'+recentClosed.map(x=>botWorkItemCardHtml(x,bid,o)).join('')+'</div></details>':''
  body=activeGroups+closedHtml+(data?.error?'<small class="danger" role="alert">'+escape(t('bot.itemsLoadFailed',{reason:data.error}))+'</small>':'')
 }
 return '<section class="bot-items" data-bot-items="'+escape(bid)+'">'+body+'</section>'
}
export function botWatchHtml(bid,watchData,o={}){
 const busy=o.busy||new Set()
 const list=Array.isArray(watchData?.suggestions)?watchData.suggestions:[]
 const header='<header><h4>'+escape(t('bot.watchHeading'))+'</h4>'+
  botBtn('watchScan',t('bot.watchScan'),bid,'small',{busy:busy.has('watchScan:'+bid),busyLabel:t('bot.watchScanning')})+'</header>'
 const err=watchData?.error?'<small class="danger" role="alert">'+escape(watchData.error)+'</small>':''
 const body=list.length?'<ul class="bot-watch-list">'+list.map(s=>{
  const key=String(s?.key??''),attrs=' data-watch-key="'+escape(key)+'"',kBusy=busy.has('watchItem:'+key)
  const label=s?.ref?.label?String(s.ref.label):''
  return '<li class="bot-watch-item"><div class="bot-watch-head"><strong>'+escape(s?.title)+'</strong>'+
   (label?'<b class="bot-watch-ref">'+escape(label)+'</b>':'')+'</div>'+
   (s?.why?'<p class="bot-watch-why">'+escape(s.why)+'</p>':'')+
   '<div class="bot-task-actions">'+botBtn('watchCreate',t('bot.watchCreate'),bid,'primary small',{busy:kBusy,attrs})+
   botBtn('watchDismiss',t('bot.watchDismiss'),bid,'small',{busy:kBusy,attrs})+'</div></li>'
 }).join('')+'</ul>':''
 return '<section class="bot-watch" data-bot-watch="'+escape(bid)+'">'+header+err+body+'</section>'
}
export function botLessonsHtml(b,o={}){
 const busy=o.busy||new Set(),bid=b?.id
 const rows=(Array.isArray(b?.pendingLessons)?b.pendingLessons:[]).filter(e=>e&&typeof e.data?.text==='string'&&e.data.text.trim())
 if(!rows.length)return ''
 return '<section class="bot-lessons" data-bot-lessons="'+escape(bid)+'"><h4>'+escape(t('bot.lessonsHeading'))+'</h4><ul class="bot-lesson-list">'+rows.map(e=>{
  const runId=e.run??e.data?.run,key='lesson:'+bid+':'+runId,attrs=' data-run="'+escape(runId)+'"'
  return '<li class="bot-lesson-item"><p class="bot-lesson-text">'+escape(e.data.text)+'</p>'+
   '<div class="bot-lesson-foot"><small>'+escape(t('bot.memoryFromRun',{id:runId}))+'</small><div class="bot-task-actions">'+
   botBtn('lessonAccept',t('bot.lessonAccept'),bid,'primary small',{busy:busy.has(key),attrs})+
   botBtn('lessonDismiss',t('bot.lessonDismiss'),bid,'small',{busy:busy.has(key),attrs})+'</div></div></li>'
 }).join('')+'</ul></section>'
}
export function botRulesFormHtml(id,b,o={}){
 const busy=o.busy||new Set(),saving=busy.has('rules:'+id)
 const cur=b?.rules&&typeof b.rules==='object'&&!Array.isArray(b.rules)?b.rules:{}
 const fields=BOT_RULE_ACTIONS.map(act=>{
  const val=BOT_RULE_VALUES.includes(cur[act])?cur[act]:['run.continue','agent.dispatch'].includes(act)?'allow':'approve'
  const opts=BOT_RULE_VALUES.map(v=>'<option value="'+v+'"'+(v===val?' selected':'')+'>'+escape(t('bot.ruleVal.'+v))+'</option>').join('')
  return '<label class="bot-rule-row"><span>'+escape(t('bot.rule.'+act))+'</span><select name="'+escape(act)+'">'+opts+'</select></label>'
 }).join('')
 return '<form class="bot-rules" data-bot-form="rules" data-bid="'+escape(id)+'" data-key="rules-'+escape(id)+'" novalidate>'+
  '<h4>'+escape(t('bot.rulesHeading'))+'</h4>'+
  '<div class="bot-rules-grid">'+fields+'</div>'+
  '<footer><small class="danger" role="alert" hidden></small><button type="submit" class="small"'+(saving?' disabled':'')+'>'+escape(saving?t('common.saving'):t('bot.rulesSave'))+'</button></footer></form>'
}
// 笔记历史：只显示最近版本（时间、来源 run 标题或手动、字数）与恢复按钮；悬空来源显示“来源已失效”。
export function botMemoryHistoryHtml(id,hist,o={}){
 const busy=o.busy||new Set(),list=Array.isArray(hist?.versions)?hist.versions.slice().reverse():[]
 const body=hist?.error?'<small class="danger" role="alert">'+escape(t('bot.memoryHistoryFailed',{reason:hist.error}))+'</small>':
  !list.length&&(hist?.loading||!hist)?'<small>'+escape(t('common.loading'))+'</small>':
  !list.length?'<small>'+escape(t('bot.memoryHistoryEmpty'))+'</small>':
  '<ul class="bot-memory-list">'+list.map(v=>{
   const at=String(v.at),key='memRestore:'+id+':'+at,text=String(v.text??'')
   const src=v.stale?t('bot.memoryStale'):(v.run!=null?(v.title||t('bot.memoryFromRun',{id:v.run})):t('bot.memoryManual'))
   const meta=[botTime(v.at),src,t('bot.memoryChars',{count:text.length})].join(' · ')
   return '<li><div class="bot-memory-head"><small>'+escape(meta)+'</small>'+
    botBtn('memoryRestore',t('bot.memoryRestore'),id,'small',{busy:busy.has(key),attrs:' data-at="'+escape(at)+'"'})+'</div>'+
    (text?'<details><summary>'+escape(t('bot.memoryPreview'))+'</summary><pre class="bot-memory-text">'+escape(text)+'</pre></details>':
     '<small class="bot-memory-empty">'+escape(t('bot.memoryWasEmpty'))+'</small>')+'</li>'
  }).join('')+'</ul>'
 return '<div class="bot-memory-history" data-bot-memory-history="'+escape(id)+'"><h4>'+tip('bot.memoryHistoryHeading','bot.memoryHistoryHint')+'</h4>'+body+'</div>'
}
export function botAccessHtml(st,bid){
 const s=botAccessState(st),th=st?.thread||{},ac=th.access||{},dir=ac.dir||th.workdir||''
 const label='<b class="bot-access-state '+(BOT_ACCESS_TONE[s]||'')+'">'+escape(t('bot.access.'+s))+'</b>'
 return '<div class="bot-access" data-bot-access="'+escape(bid)+'"><h4>'+escape(t('bot.accessHeading'))+'</h4>'+
  (dir&&ac.dir?'':'<p class="bot-access-row">'+label+(dir?'<code>'+escape(dir)+'</code>':'')+'</p>')+
  (dir&&ac.dir?accessDetail(ac):'')+
  '<div class="bot-actions">'+btn('folder',dir?t('bot.changeFolder'):t('bot.chooseFolder'),'folder','small')+(dir?btn('clearWorkdir',t('workdir.clear'),'','small danger'):'')+'</div>'+
  '</div>'
}
const botGate= s=>s?.gate==='workdir_changed'
const botBreaker=s=>!s?.enabled&&Number(s?.fails||0)>=3
const botHasPaths=s=>Array.isArray(s?.paths)&&s.paths.length>0
function botResultText(r){
 const v=String(r||'')
 return v?t('bot.schedResult.'+(['none','baseline','changed','failed'].includes(v)?v:'none')):t('bot.schedResult.empty')
}
function botScheduleTagsHtml(s){
 return (botHasPaths(s)?'<b class="bot-gate-tag" title="'+escape((s.paths||[]).join(', '))+'">'+escape(t('bot.pathsTag',{count:s.paths.length}))+'</b>':'')+
  (s.propose==='propose'?'<b class="bot-gate-tag">'+escape(t('bot.proposeTag'))+'</b>':'')+
  (botBreaker(s)?'<b class="bot-danger-tag">'+escape(t('bot.breakerTag'))+'</b>':'')
}
function botPageScheduleHtml(s,busy,hasDir){
 const on=!!s.enabled,desc=s.description||s.rule||'',key='sched:'+s.id,gate=botGate(s),breaker=botBreaker(s)
 const next=s.nextAt?t('bot.schedNext',{time:botTime(s.nextAt)}):t(on?'bot.schedNoMore':'bot.schedOff')
 const meta=[next,s.lastAt?t('bot.schedLast',{time:botTime(s.lastAt)}):'',gate&&s.lastChecked?t('bot.lastChecked',{time:botTime(s.lastChecked)}):'',gate?t('bot.dutyResult',{result:botResultText(s.lastResult)}):''].filter(Boolean).join(' · ')
 return '<li class="bot-sched'+(on?'':' off')+(breaker?' breaker':'')+'"><div class="bot-sched-head"><strong>'+escape(s.label||desc)+'</strong>'+(gate?'<b class="bot-gate-tag">'+escape(t('bot.gateTag'))+'</b>':'')+botScheduleTagsHtml(s)+'<b class="'+(on?'ok':'bot-off')+'">'+escape(t(on?'bot.schedEnabled':'bot.schedPaused'))+'</b></div>'+
  '<small class="bot-sched-rule">'+escape(desc)+(s.timezone?' · '+escape(t('bot.schedTimezone',{zone:s.timezone})):'')+'</small>'+
  (botHasPaths(s)?'<small class="bot-duty-paths"><code>'+escape(s.paths.join(', '))+'</code></small>':'')+
  (breaker?'<small class="danger">'+escape(t('bot.breakerHelp'))+'</small>':'')+
  '<small>'+escape(meta)+'</small><div class="bot-sched-actions">'+
  botBtn('schedToggle',t(on?'bot.schedDisable':'bot.schedEnable'),s.id,'small',{busy:busy.has(key)})+
  botBtn('schedEdit',t('bot.schedEdit'),s.id,'small')+
  botBtn('schedRemove',t('common.delete'),s.id,'small danger',{busy:busy.has(key)})+'</div>'+
  '<details class="bot-sched-more" data-bot-details="schedgate-'+escape(s.id)+'"><summary>'+escape(t('bot.itemMore'))+'</summary>'+
  '<div class="bot-sched-more-body">'+
  botBtn('schedGate',t(gate?'bot.gateOff':'bot.gateOn'),s.id,'small',{busy:busy.has(key),disabled:!gate&&!hasDir,title:t(!gate&&!hasDir?'bot.gateNeedsDir':'bot.gateHint')})+'</div></details></li>'
}
export function botPageSchedulesHtml(b,busy=new Set()){
 const scheds=Array.isArray(b?.schedules)?b.schedules:[]
 const say='<div class="bot-sched-say">'+botBtn('sayInChat',t('bot.sayInChat'),b?.id??'','small',{title:t('bot.schedSayHint'),attrs:' data-say="'+escape(t('bot.schedSayDraft'))+'"'})+'</div>'
 return '<div class="bot-page-scheds" data-bot-scheds="'+escape(b?.id)+'">'+(scheds.length?'<ul class="bot-sched-list">'+scheds.map(s=>botPageScheduleHtml(s,busy,!!b?.workdir)).join('')+'</ul>':'<small>'+escape(t('bot.noSchedules'))+'</small>')+say+'</div>'
}
function botPageScheduleFormHtml(id,hasDir,busy){
 const adding=busy.has('schedAdd:'+id)
 return '<form class="bot-sched-form" data-bot-form="pageSchedule" data-bid="'+escape(id)+'" data-key="psched-'+escape(id)+'" novalidate>'+
  '<div class="bot-presets" role="group" aria-label="'+escape(t('bot.presets'))+'"><small>'+escape(t('bot.presets'))+'</small>'+BOT_PRESETS.map(([k,rule])=>'<button type="button" class="small" data-bot="preset" data-rule="'+escape(rule)+'">'+escape(t('bot.preset.'+k))+'</button>').join('')+'</div>'+
  '<div class="bot-sched-fields">'+
  '<label>'+escape(t('bot.schedLabel'))+'<input name="label" maxlength="80" autocomplete="off"></label>'+
  '<label>'+escape(t('bot.schedRule'))+'<input name="rule" maxlength="200" autocomplete="off" aria-required="true" placeholder="'+escape(t('bot.schedRulePlaceholder'))+'"></label></div>'+
  '<details class="bot-sched-more" data-bot-details="schedmore-'+escape(id)+'"><summary>'+escape(t('bot.itemMore'))+'</summary><div class="bot-sched-fields"><label>'+escape(t('bot.schedZoneField'))+'<input name="timezone" maxlength="64" autocomplete="off" placeholder="'+escape(t('bot.schedZonePlaceholder'))+'"></label></div>'+
  '<label class="bot-check bot-gate-check"><input type="checkbox" name="gate"'+(hasDir?'':' disabled')+'> '+tip('bot.gateField',hasDir?'bot.gateHint':'bot.gateNeedsDir')+'</label>'+
  '<div class="bot-sched-fields">'+
  '<label>'+tip('bot.pathsField','bot.pathsHint')+'<textarea name="paths" rows="2" maxlength="3000" placeholder="'+escape(t('bot.pathsPlaceholder'))+'"></textarea></label>'+
  '<label>'+escape(t('bot.proposeField'))+'<select name="propose"><option value="auto">'+escape(t('bot.proposeAuto'))+'</option><option value="propose">'+escape(t('bot.proposeOnly'))+'</option></select></label></div>'+
  '</details>'+
  '<div class="bot-sched-submit"><label class="bot-check"><input type="checkbox" name="enabled" checked> <span>'+escape(t('bot.schedEnabledField'))+'</span></label>'+
  '<button type="submit" class="primary"'+(adding?' disabled':'')+'>'+escape(adding?t('common.saving'):t('bot.schedAdd'))+'</button></div>'+
  '<small class="danger" role="alert" hidden></small></form>'
}
// 有规则因连续失败被停用时，高级区要自动展开，不能藏起来。
export function botSettingsPaneHtml(st,b,o={}){
 const info=st?.bot||{},id=info.bot??b?.id??st?.thread?.id,busy=o.busy||new Set()
 const role=String(info.role??b?.role??''),memory=String(info.memory??b?.memory??'')
 const paused=!!(info.bot!=null?info.paused:b?.paused)
 const hasDir=!!(st?.thread?.workdir||b?.workdir)
 const scheds={...(b||{}),id,workdir:hasDir?(st?.thread?.workdir||b?.workdir):''}
 const brokenCount=(Array.isArray(b?.schedules)?b.schedules:[]).filter(botBreaker).length
 const pendingCount=(Array.isArray(b?.pendingLessons)?b.pendingLessons:[]).filter(e=>e&&typeof e.data?.text==='string'&&e.data.text.trim()).length
 const advCount=brokenCount+pendingCount
 const fold=(key,title,html,count=0,open=false)=>'<details class="bot-fold" data-bot-details="set-'+key+'-'+escape(id)+'"'+(open?' open':'')+'><summary>'+escape(t(title))+(count?' <b class="bot-count">'+count+'</b>':'')+'</summary>'+html+'</details>'
 const instr=oneLine(String(info.instructions??b?.instructions??''),160)
 return '<div class="bot-settings-pane">'+
  '<section class="bot-basic"><dl class="bot-facts"><div><dt>'+escape(t('bot.model'))+'</dt><dd>'+escape(botModelLabel(info.model??b?.model,o.agents||[]))+'</dd></div>'+
  '<div><dt>'+escape(t('bot.instructionsField'))+'</dt><dd>'+(instr?escape(instr):'<span class="muted">'+escape(t('bot.noInstructions'))+'</span>')+'</dd></div></dl>'+botBtn('edit',t('bot.edit'),id,'small')+'</section>'+
  botAccessHtml(st,id)+
  '<section class="bot-schedules" data-bot-schedules="'+escape(id)+'"><h4>'+escape(t('bot.schedules'))+'</h4>'+botPageSchedulesHtml(scheds,busy)+'</section>'+
  fold('more','bot.advanced',
   '<form class="bot-memo" data-bot-form="memory" data-bid="'+escape(id)+'" data-key="memory-'+escape(id)+'" novalidate><label><span class="bot-field-label">'+tip('bot.memoryField','bot.memorySayHint')+'</span>'+
   '<textarea name="memory" maxlength="4000" rows="6">'+escape(memory)+'</textarea></label>'+
   '<small class="bot-memo-count" data-bot-count>'+escape(t('bot.memoryCount',{count:memory.length}))+'</small><small>'+escape(t('bot.memoryHint'))+'</small>'+
   '<footer><small class="danger" role="alert" hidden></small><button type="submit" class="small">'+escape(t('bot.memorySave'))+'</button></footer></form>'+
   botLessonsHtml(b,{busy})+
   (o.history?.versions?.length||o.history?.error?botMemoryHistoryHtml(id,o.history,{busy}):'')+
   '<form class="bot-role" data-bot-form="role" data-bid="'+escape(id)+'" data-key="role-'+escape(id)+'" novalidate><label><span class="bot-field-label">'+escape(t('bot.roleField'))+'</span>'+
   '<input name="role" maxlength="200" autocomplete="off" value="'+escape(role)+'" placeholder="'+escape(t('bot.rolePlaceholder'))+'"></label>'+
   '<footer><small class="danger" role="alert" hidden></small><button type="submit" class="small">'+escape(t('bot.roleSave'))+'</button></footer></form>'+
   botRulesFormHtml(id,b,{busy})+botSeatsHtml(o.seats,{busy,now:o.now})+botNotifyFormHtml(id,b,{busy,testMsg:o.notifyTest?.msg,testErr:o.notifyTest?.err})+
   botDutyBarHtml(b,{busy})+botWatchHtml(id,o.watch||null,{busy})+botReportHtml(id,o.report??null,{days:o.report?.days,open:o.report?.open})+
   '<section class="bot-adv-sched"><small class="bot-field-label">'+escape(t('bot.schedAddHeading'))+'</small>'+botPageScheduleFormHtml(id,hasDir,busy)+'</section>',advCount,brokenCount>0)+
  '<div class="bot-actions bot-page-actions">'+botBtn('delete',t('common.delete'),id,'danger',{busy:busy.has('delete:'+id)})+'</div></div>'
}
// 单页三段视图：头部沿用 botHeaderHtml，标签栏 tasks|chat|settings；chat 段直接嵌入现有消息区与输入框。
// data 为 {runs,error}（未加载时可为 null），o: {bots,busy,evidence,evidenceOpen,noteOpen}。
export function botPageHtml(st=state,tab='chat',data={},o={}){
 const th=st?.thread
 if(th?.kind!=='bot')return ''
 const bid=th.id,bots=Array.isArray(o.bots)?o.bots:[],busy=o.busy||new Set()
 const cached=bots.find(x=>String(x?.id)===String(bid))||null
 const b={...(cached||{}),id:bid,workdir:th.workdir||cached?.workdir||''}
 const cur=BOT_TABS.includes(tab)?tab:'chat'
 const actions=th.archived?'':chatActionsHtml(th)
 const head='<header class="bot-page-head">'+botHeaderHtml(st,bots,busy,actions)+'</header>'
 const card={busy,itemEvents:o.itemEvents,editor:o.editor,running:o.itemEditor?.running,templates:o.templates,notifyRule:b.rules?.['notify.im'],notifyConfigured:!!b.notify?.configured,notifyMessages:o.notifyMessages,seats:o.seats,now:o.now,phase:b.phase,botPaused:!!b.paused,crewDiffs:o.crewDiffs}
 const panel=cur==='chat'?thread(st,true,th.archived?'':botLiveHtml(bid,b,data||{},{...o,busy,card})):
  cur==='settings'?'<section class="bot-panel bot-panel-settings">'+botSettingsPaneHtml(st,b,{busy,history:o.history,notifyTest:o.notifyTest,seats:o.seats,now:o.now,watch:o.watch,report:o.report,agents:botUi.agents})+'</section>':
  '<section class="bot-panel bot-panel-tasks">'+
   botWorkItemsHtml(bid,{...(o.items||{}),templates:o.templates},card)+
   botTasksHtml(bid,data||{},{bot:bid,busy,evidence:o.evidence,evidenceOpen:o.evidenceOpen,noteOpen:o.noteOpen,phase:b.phase})+
   '</section>'
 return '<div class="bot-page" data-bot-page="'+escape(bid)+'" data-bot-tab="'+cur+'">'+head+botTabsHtml(cur)+panel+'</div>'
}
// 重绘时保留表单里已输入的内容、提示与焦点（轮询刷新不能吞掉用户输入）。
// 表单以 data-key（缺省用 data-bid）配对，Bot 单页里的交办、笔记、规则表单各自独立。
function botSaveForms(root){
 const active=root.ownerDocument?.activeElement,saved=[]
 let focus=null
 for(const f of root.querySelectorAll('[data-bot-form]')){
  const entry={bid:f.dataset.key||f.dataset.bid,fields:{},alert:null}
  for(const el of f.querySelectorAll('input,textarea,select')){
   if(!el.name)continue
   entry.fields[el.name]=el.type==='checkbox'?el.checked:el.value
   if(el===active)focus={bid:entry.bid,name:el.name,start:el.selectionStart,end:el.selectionEnd}
  }
  const alerts=[...f.querySelectorAll?.('[role=alert]')||[]].filter(a=>a&&!a.hidden)
  if(alerts.length){
   entry.alert=alerts.map(a=>String(a.textContent??'')).join(' · ')
   entry.alertSel=alerts.length===1?null:'[data-item-error]'
  }
  saved.push(entry)
 }
 const draft=root.querySelector?.('#draft')
 const log=root.querySelector?.('#log')
 const scroller=root.closest?.('#settings-body')
 const details=[]
 for(const d of root.querySelectorAll('details[data-bot-details]'))if(d.open)details.push(d.dataset.botDetails)
 return {saved,focus,details,draft:draft?{value:draft.value,start:draft.selectionStart,end:draft.selectionEnd,focus:draft===active}:null,
  log:log?{top:log.scrollTop,follow:log.scrollHeight-log.clientHeight-log.scrollTop<40}:null,top:scroller?.scrollTop}
}
function botLoadForms(root,s,{draft=true}={}){
 if(!root||!s)return
 const forms=[...root.querySelectorAll?.('[data-bot-form]')||[]]
 for(const entry of s.saved||[]){
  const f=forms.find(x=>(x.dataset.key||x.dataset.bid)===entry.bid)
  if(!f)continue
  for(const [name,v] of Object.entries(entry.fields)){
   const el=f.querySelector('[name="'+name+'"]')
   if(!el)continue
   if(el.type==='checkbox')el.checked=v;else el.value=v
  }
  if(entry.alert){
   const a=(entry.alertSel&&f.querySelector(entry.alertSel))||f.querySelector('[role=alert]')
   if(a){a.textContent=entry.alert;a.hidden=false}
  }
  if(s.focus?.bid===entry.bid){
   const el=f.querySelector('[name="'+s.focus.name+'"]')
   el?.focus?.()
   try{if(s.focus.start!=null)el?.setSelectionRange?.(s.focus.start,s.focus.end)}catch{}
  }
 }
 if(s.details?.length){
  const openSet=new Set(s.details)
  for(const d of root.querySelectorAll?.('details[data-bot-details]')||[])if(openSet.has(d.dataset.botDetails))d.open=true
 }
 if(draft&&s.draft){
  const d=root.querySelector?.('#draft')
  if(d){
   d.value=s.draft.value
   if(s.draft.focus){d.focus?.();try{d.setSelectionRange?.(s.draft.start,s.draft.end)}catch{}}
  }
 }
 if(s.log){
  const log=root.querySelector?.('#log')
  if(log)log.scrollTop=s.log.follow?log.scrollHeight:s.log.top
 }
 const scroller=root.closest?.('#settings-body')
 if(scroller&&s.top!=null)scroller.scrollTop=s.top
}
function botKeepForms(root,paint){
 if(typeof root?.querySelectorAll!=='function'){paint();return}
 const s=botSaveForms(root)
 paint()
 botLoadForms(root,s)
}
// Bot 操作与缓存。依赖注入，便于测试：
// dialog(id) 返回新的 <dialog>（同 id 已存在时返回 null）；refresh(botId,{deleted}) 刷新当前会话（如为 Bot 会话）；
// openChat(botId) 在 rpc open 之后切到独立对话并刷新；openSettings(botId) 打开设置的 Bot 标签；
// render() 在数据或忙碌状态变化后更新侧栏入口与会话头部；active() 表示是否应轮询（设置 Bot 标签或概览可见）。
// Bot 单页（v0.17）：pageBot() 返回当前可见的 Bot 单页编号（任务/对话页可见时）；locate(bid,run) 切到对话页并定位消息；
// followUp(bid,text) 切到对话页并预填输入框；access(bid) 返回该 Bot 会话当前的目录权限（含 dir）。
export function botActions({rpc,tell,ask,dialog,refresh=async()=>{},openChat=async()=>{},openSettings=()=>{},render=()=>{},active=()=>false,
 pickDir=async()=>'',pageBot=()=>null,locate=async()=>{},followUp=()=>{},access=()=>null,synced=()=>{},onTab=async()=>{},
 timer={set:(fn,ms)=>setTimeout(fn,ms),clear:id=>clearTimeout(id)},now=()=>Date.now()}){
 const message=e=>localize(e?.message||String(e))
 // 预设命名走页内 <dialog>（bot-prompt），不使用原生 prompt；无 DOM 时 askPrompt 立即返回 null。
 const promptName=label=>askPrompt(label)
 const busy=new Set()
 const seenRuns=new Map()
 const seenRun=id=>seenRuns.get(String(id))??botStored(botSeenKey(id))
 // 单页状态：每个 Bot 的标签、任务列表、已加载的证据、展开的证据、内联笔记框、笔记历史、工作项、事件记录与巡检建议。
 const tabs=new Map(),tasks=new Map(),evidence=new Map(),evidenceOpen=new Set(),noteOpen=new Set(),history=new Map(),workItems=new Map(),itemEvents=new Map(),watchState=new Map()
 let bots=[],models=[],modelsLoaded=false,modelsError='',loaded=false,error='',lastTry=-Infinity,ticket=0,pollId=null,slot=null,overviewDialog=null
 // v0.22 M3：席位（只读，全局一份）与派发待审批（按 Bot 存 {items,error}）+ 逐项审批错误提示。
 let seats=null,seatsError=''
 const dispatches=new Map(),dispatchErrors=new Map(),crewDiffs=new Map()
 const dispatchList=bid=>{const d=dispatches.get(String(bid??''));return d&&Array.isArray(d.items)?d.items.filter(x=>x&&typeof x==='object'&&!(x.bot!=null&&String(x.bot)!==String(bid??''))):[]}
 const dispatchPendingOf=bid=>dispatchList(bid).filter(x=>x&&typeof x==='object'&&x.pending!==false&&x.pending!==0).length
 const dispatchKey=(bid,iid)=>String(bid??'')+':'+String(iid??'')
 const dispatchErrList=bid=>[...dispatchErrors].filter(([k])=>k.startsWith(String(bid??'')+':')).map(([k,v])=>[k.slice(String(bid??'').length+1),v])
 const msNum=v=>{const ms=botMs(v);return Number.isNaN(ms)?0:ms}
 const earliestReset=items=>{const ts=items.map(x=>msNum(x?.quota?.resetAt??x?.resetAt)).filter(Boolean);return ts.length?Math.min(...ts):null}
 const seatsView=()=>seatsError?{members:[],error:seatsError}:(seats?{...seats}:null)
 let lastVersion=null,paintedKey='',lastPending=0
 const find=id=>bots.find(b=>String(b?.id)===String(id))
 const findSchedule=id=>{for(const b of bots)for(const s of b?.schedules||[])if(String(s?.id)===String(id))return s;return null}
 const view=()=>({agents:models,busy,error,loaded,now:now(),seenRun})
 // 渲染跳过键：覆盖全部展示字段（busy/error/loaded/模型列表/Bot 全量/时间取整边界/locale/当前页/概览）。
 // 显示的时间只精确到分钟，键里带当前分钟与下一个整分钟边界（跨分钟即重画）；宁可多画不可漏画。
 const minuteBoundary=t=>{
  const d=new Date(t)
  return [d.getFullYear(),d.getMonth(),d.getDate(),d.getHours(),d.getMinutes()].join('-')
 }
 // 单页自己的数据（标签、任务、工作项、展开状态等）也决定画面，漏掉任何一项都会让取回的数据不显示。
 const pageKey=()=>{
  const page=pageBot()
  if(page==null)return null
  const id=String(page),list=v=>v instanceof Map?[...v]:v instanceof Set?[...v].sort():v??null
  return [tabs.get(id),tasks.get(id),workItems.get(id),history.get(id),watchState.get(id),itemEditorOf(page),notifyTest.get(id),reportOf(page),itemEvents,evidence,evidenceOpen,noteOpen,notifyMessages,crewDiffs].map(list)
 }
 const paintKey=()=>{
  // 时间边界：当前本地分钟 + 渲染区下一个整分钟（跨分钟即重画，展示的 minute 字段不会过期）。
  const nowMs=now()
  const nextMinute=Math.floor(nowMs/60000)*60000+60000
  // 渲染区里出现的一切可展示时间戳都取下一个整分钟边界（任一落在本分钟内 → 跨分钟重画）。
  let next=nextMinute
  const each=v=>{const b=Math.floor(v/60000)*60000+60000;if(b>nowMs&&b<next)next=b}
  for(const b of bots){
   each(botMs(b?.created));each(botMs(b?.updated))
   for(const s of b?.schedules||[]){each(botMs(s?.nextAt));each(botMs(s?.lastAt))}
   each(botMs(b?.lastRun?.started));each(botMs(b?.lastRun?.ended))
   each(botMs(earliestReset(dispatches.get(String(b?.id))?.items||[])))
  }
  // v0.22 M3：席位 resetAt/cooldownUntil 的相对时间与派发待审批内容也属于展示字段。
  if(seats)for(const m of Array.isArray(seats.members)?seats.members:[]){each(botMs(m?.quota?.resetAt));each(botMs(m?.quota?.cooldownUntil))}
  // 消息区日志节点存在与否会改变 Bot 单页上由 render() 决定的内容，计入键。
  const hasLog=typeof document!=='undefined'&&document.getElementById?.('log')?1:0
  const failures=overviewDialog?.open?bots.filter(b=>botFailureUntil(b,nowMs,seenRun)).map(b=>b.id):null
  return [stableHash({bots,agents:models,busy:[...busy].sort(),error,loaded,locale:localeTag(),page:pageBot(),failures,hasLog,seats:seatsView(),seatsError,dispatch:pageBot()==null?null:dispatchList(pageBot()),dispatchErrors:pageBot()==null?null:dispatchErrList(pageBot()),view:pageKey()}),
   minuteBoundary(nowMs),minuteBoundary(next)].join('|')
 }
 function paint(force=false){
  const connected=slot&&slot.isConnected!==false
  const key=paintKey()
  // 渲染键未变（同一状态、同一分钟边界）→ 整轮跳过：不算重绘、不重算 HTML、不通知外层。
  if(!force&&key===paintedKey)return false
  // 输出 HTML 完全一致（如时间边界变化但页面没有相对时间）→ 只更新键，不算一次真实重绘。
  if(!force&&connected&&slot._botHtml===botSettingsHtml(bots,view())&&(!overviewDialog?.open||overviewDialog._botHtml===botOverviewHtml(bots,view()))){paintedKey=key;return false}
  paintedKey=key
  paints++
  if(connected){
   const html=botSettingsHtml(bots,view())
   if(slot._botHtml!==html)botKeepForms(slot,()=>{slot.innerHTML=html;slot._botHtml=html})
  }
  if(overviewDialog?.open){
   const html=botOverviewHtml(bots,view())
   if(overviewDialog._botHtml!==html){overviewDialog.innerHTML=html;overviewDialog._botHtml=html}
  }
  render()
  return true
 }
 function syncPoll(){
  if(pollId!=null){timer.clear(pollId);pollId=null}
  // v0.21：页面隐藏时停轮询；可见时由 visibilitychange 钩子调用 syncPoll 恢复。
  if(typeof document!=='undefined'&&document.hidden)return
  const page=pageBot()
  const runningAny=bots.some(botIsRunning)
  const visible=typeof document==='undefined'||document.visibilityState==='visible'
  // 单页任务/对话可见时：有运行中或等待授权的任务（或进行中的工作项）也轮询；否则沿用原条件（设置 Bot 标签或概览可见且有 Bot 在运行）。
  const pageBusy=page!=null&&visible&&(runningAny||Number(find(page)?.awaiting)>0||Number(find(page)?.items?.working)>0||
   (tasks.get(String(page))?.runs||[]).some(r=>r?.status==='running')||
   Number(find(page)?.dispatchPending)>0||dispatchPendingOf(page)>0||
   (workItems.get(String(page))?.items||[]).some(x=>x?.status==='working'||botCrewActive(botCrew(x))))
  const polling=active()&&runningAny||pageBusy
  const at=now()
  let delay=polling?BOT_POLL_MS:Infinity
  if(overviewDialog?.open)for(const b of bots){
   const expires=botFailureUntil(b,at,seenRun)
   if(expires)delay=Math.min(delay,expires-at)
  }
  if(!Number.isFinite(delay))return
  pollId=timer.set(async()=>{
   pollId=null
   if(typeof document!=='undefined'&&document.hidden)return
   if(polling&&delay===BOT_POLL_MS){try{await load()}catch{paint()}}
   else paint()
   syncPoll()
  },delay)
 }
 // 显式刷新/操作后使本地版本失效，保证下一次 load 全量取数（含 Bot 单页轮询）。
 function invalidate(){lastVersion=null}
 // v0.21 测试探针：返回 paint 是否真正重绘与当前渲染键。
 const probe=()=>({lastVersion,paintedKey,paints})
 let paints=0
 async function load(){
  const mine=++ticket
  lastTry=now()
  const page=pageBot()
  const pageKey=page==null?'':String(page)
  // v0.21：先取 botState；version 未变、本地无 busy/error/loaded 变化且当前页没有运行中的 Bot → 跳过 botRuns/botItems 与 paint。
  const r=await rpc({op:'botState'})
  if(mine!==ticket)return bots
  const ver=r&&typeof r==='object'&&'version' in r?r.version:null
  const sameVersion=ver!=null&&lastVersion!=null&&ver===lastVersion
  const cur=page==null?null:bots.find(b=>String(b?.id)===pageKey)
  const pageRunning=!!cur&&(cur.running||cur.lastRun?.status==='running'||botWorkers(cur).length||
   Number(cur?.dispatchPending)>0||dispatchPendingOf(pageKey)>0||
   (tasks.get(pageKey)?.runs||[]).some(x=>x?.status==='running')||
   (workItems.get(pageKey)?.items||[]).some(x=>x?.status==='working'||botCrewActive(botCrew(x))))
  const dataStale=page!=null&&(!tasks.has(pageKey)||!workItems.has(pageKey)||!tasks.get(pageKey)?.runs||!workItems.get(pageKey)?.items)
  // v0.22 M3：待审批数变化（含首次出现）必须重走全量，不能因版本相同跳过。
  const pendChanged=Number(r?.dispatchPending??0)!==lastPending
  const workersChanged=stableHash(bots.map(b=>[b.id,b.workers]))!==stableHash((Array.isArray(r?.bots)?r.bots:[]).map(b=>[b.id,b.workers]))
  const skip=!!r&&Array.isArray(r.bots)&&sameVersion&&!pageRunning&&!dataStale&&!pendChanged&&!workersChanged&&loaded===true&&!error&&busy.size===0
  if(skip){paint();syncPoll();return bots}
  // v0.22 M3：seats 只读全局一份；dispatch 仅单页取。旧后端未实现该 op 时静默降级（不阻塞、无错误）。
  const [list,itemList,dispatchRes]=await Promise.all([
   page==null?null:rpc({op:'botRuns',bot:page,limit:BOT_TASKS_LIMIT}).catch(e=>({error:message(e)})),
   page==null?null:rpc({op:'botItems',bot:page}).catch(e=>({error:message(e)})),
   page==null?null:Promise.resolve().then(()=>rpc({op:'dispatch',bot:page})).catch(e=>({error:message(e)})),
  ])
  if(mine!==ticket)return bots
  bots=Array.isArray(r?.bots)?r.bots:[]
  if(ver!=null)lastVersion=ver
  lastPending=Number(r?.dispatchPending??0)
  // v0.22 M3：seats 只读（写操作用户点按钮时现取）。后端未实现该 op 时静默降级为空列表；领域错误保留为内联错误态。
  const noOp=e=>/unknown|unsupported|not implemented/i.test(String(e?.message||e))
  if(!sameVersion){
   // 静默降级判定必须看后端原始错误文本：message(e) 在 en 下会把「未知操作」本地化，丢掉 unknown/unsupported 关键词。
  const seatsRes=await Promise.resolve().then(()=>rpc({op:'seats'})).catch(e=>({error:message(e),unsupported:noOp(e)||/unknown|unsupported|not implemented/i.test(String(e?.raw??e?.message??e))}))
   if(mine!==ticket)return bots
   if(seatsRes?.error&&!seatsRes.unsupported){seats=null;seatsError=seatsRes.error}else{seats=seatsRes&&typeof seatsRes==='object'&&!seatsRes.error?seatsRes:{members:[]};seatsError=''}
   // seats 在 sameVersion 时跳过取数：沿用缓存；若从未取到过则视为旧后端降级后的空列表（与上面静默降级同形）。
  }
  if(page!=null){
   // v0.19：预设挂在每个 Bot 上（botState.bots[].templates），botItems 不返回时用它；旧响应缺失时退为配置的默认预设。
   const key=pageKey,old=tasks.get(key),oldItems=workItems.get(key)
   const fromBot=bots.find(b=>String(b?.id)===key)?.templates
   const templates=Array.isArray(itemList?.templates)?itemList.templates:Array.isArray(fromBot)?fromBot:Array.isArray(oldItems?.templates)?oldItems.templates:[]
   tasks.set(key,list?.error?{runs:old?.runs??null,error:list.error}:{runs:Array.isArray(list?.runs)?list.runs:[],error:''})
   workItems.set(key,itemList?.error?{items:oldItems?.items??null,error:itemList.error,templates}:{items:Array.isArray(itemList?.items)?itemList.items:[],error:'',templates})
   // v0.22 M3：待审批派发包。后端返回 {items,error?}；无该 op 时 dispatchRes 为 {error}，清空旧列表。
   const dItems=Array.isArray(dispatchRes?.items)&&!dispatchRes?.error?dispatchRes.items:[]
   dispatches.set(key,{items:dItems,error:dispatchRes?.error?dispatchRes.error:''})
  }
  loaded=true;error=''
  // 数据与上次一致时 paint 按渲染键（stableHash 全展示字段 + 分钟边界）直接跳过：空轮 0 次真实重绘。
  paint()
  syncPoll()
  if(page!=null&&!sameVersion)synced()
  return bots
 }
 // 显式刷新：失败时提示并在面板中显示错误，不抛出。
 async function reload(){
  try{await load();return true}
  catch(e){error=message(e);paint();tell(error);return false}
 }
 // 侧栏入口与会话头部用的后台预取：限频、失败静默。
 function prefetch(maxAge=BOT_CACHE_MS){
  if(now()-lastTry<maxAge)return null
  return load().catch(()=>null)
 }
 async function loadAgents(force=false){
  if(modelsLoaded&&!force)return models
  // 失败时保留上次的列表；空结果和失败都不缓存，下次打开会重新检测。
  try{
   const r=await rpc({op:'agents'})
   models=(Array.isArray(r?.agents)?r.agents:[]).filter(a=>a?.id&&a.id!=='api-auto').map(a=>({id:String(a.id),label:String(a.label||a.id),...(a.card?{card:a.card}:{})}))
   modelsLoaded=models.length>0;modelsError=''
  }catch(e){modelsLoaded=false;modelsError=message(e)}
  return models
 }
 async function op(key,fn){
  if(busy.has(key))return false
  busy.add(key);paint()
  try{await fn();return true}
  catch(e){tell(message(e));return false}
  finally{busy.delete(key);paint()}
 }
 function pause(id,current){
  const b=find(id),bid=b?.id??botIdOf(id),was=current??!!b?.paused
  return op('pause:'+bid,async()=>{
   await rpc({op:'botPause',id:bid,paused:!was})
   tell(t(was?'bot.resumedToast':'bot.pausedToast'))
   await reload()
   await refresh(bid)
  })
 }
 function runNow(id,name){
  const b=find(id),bid=b?.id??botIdOf(id)
  if(b?.running)return Promise.resolve(false)
  return op('run:'+bid,async()=>{
   await allowOwn(bid)
   await rpc({op:'botRunNow',bot:bid})
   tell(t('bot.runStarted',{name:b?.name||name||''}))
   await reload()
   await refresh(bid)
  })
 }
 async function remove(id){
  const b=find(id)
  if(!b)return false
  if(!await ask(t('bot.deleteTitle'),t('bot.deleteConfirm',{name:b.name}),t('common.delete')))return false
  return op('delete:'+b.id,async()=>{
   await rpc({op:'botDelete',id:b.id})
   seenRuns.delete(String(b.id))
   try{globalThis.localStorage.removeItem(botSeenKey(b.id))}catch{}
   tell(t('bot.deleted'))
   await reload()
   await refresh(b.id,{deleted:true})
  })
 }
 function dismissRun(id,key){
  const b=find(id)
  if(!b||!botFailureUntil(b,now(),seenRun))return false
  const current=botRunKey(b.lastRun)
  if(key!=null&&key!==current)return false
  seenRuns.set(String(b.id),current)
  try{globalThis.localStorage.setItem(botSeenKey(b.id),current)}catch{}
  paint();syncPoll()
  return true
 }
 function open(id){
  const b=find(id),bid=b?.id??botIdOf(id)
  return op('open:'+bid,async()=>{
   if(overviewDialog?.open)overviewDialog.close()
   await rpc({op:'open',chat:bid})
   await openChat(bid)
   dismissRun(bid)
  })
 }
 function botEditDetail(bot){
  // v0.21：编辑表单按需取 botDetail（列表 botState.bots[] 已瘦身：无 avatar/memory 全文、instructions 截 600）。
  // 旧后端没有 botDetail 时退回列表项（不清空已有字段）。
  if(!bot||bot.id==null)return Promise.resolve(bot)
  return Promise.resolve().then(()=>rpc({op:'botDetail',bot:bot.id})).then(r=>{
   const detail=r&&typeof r==='object'&&r.bot&&typeof r.bot==='object'?r.bot:null
   return detail?{...bot,...detail}:bot
  }).catch(()=>bot)
 }
 async function editor(b){
  await loadAgents(true)
  const d=dialog('bot-edit')
  if(!d){tell(t('bot.dialogBusy'));return null}
  const full=b?await botEditDetail(b):null
  const base=full||b
  d.className='bot-dialog'
  d.innerHTML=botFormHtml(base,models,modelsError)
  const field=n=>d.querySelector('[name='+n+']')
  const showError=msg=>{const el=d.querySelector('[role=alert]');if(el){el.textContent=msg;el.hidden=!msg}}
  const showAgent=()=>{const el=d.querySelector?.('[data-bf-agent]');if(el)el.textContent=botAgentNote(String(field('model')?.value||'api-auto'),models,modelsError)}
  d.onchange=ev=>{if(ev.target?.name==='model')showAgent()}
  // 重新检测只换助手列表，其余已填内容不动。
  const rescan=async()=>{
   const release=holdButton(d.querySelector('[data-bf=rescan]'),t('bot.agentScanning'))
   try{await loadAgents(true)}finally{release()}
   const select=field('model');if(!select||!d.isConnected)return
   const keep=String(select.value||'api-auto');select.innerHTML=botAgentOptions(keep,models,modelsError);select.value=keep;showAgent()
  }
  const selectAvatar=val=>{
   const hidden=field('avatar');if(hidden)hidden.value=val
   const preview=d.querySelector?.('.bot-avatar-preview')
   if(preview)preview.src=botAvatarSrc({id:base?.id??1,avatar:val})
   for(const btn of d.querySelectorAll?.('[data-bf-avatar]')||[]){
    const on=btn.dataset.bfAvatar===val
    btn.classList?.toggle?.('chosen',on)
    btn.setAttribute?.('aria-pressed',String(on))
   }
  }
  const fileInput=d.querySelector?.('[data-bf-avatar-file]')
  if(fileInput)fileInput.onchange=()=>{
   const file=fileInput.files?.[0]
   if(!file)return
   if(!/^image\/(png|jpeg|webp|gif)$/.test(file.type)||file.size>280*1024){showError(t('bot.avatarInvalid'));fileInput.value='';return}
   const reader=new FileReader()
   reader.onload=()=>{
    const s=String(reader.result||'')
    if(!botAvatarValue(s)){showError(t('bot.avatarInvalid'));return}
    showError('');selectAvatar(s)
   }
   reader.onerror=()=>showError(t('bot.avatarInvalid'))
   reader.readAsDataURL(file)
   fileInput.value=''
  }
  let saving=false
  d.onclick=ev=>{
   const av=ev.target?.closest?.('[data-bf-avatar]')
   if(av&&Object.hasOwn(av.dataset||{},'bfAvatar')){selectAvatar(av.dataset.bfAvatar||'');return}
   const bf=ev.target?.closest?.('[data-bf]')?.dataset?.bf
   if(bf==='pick'){pickDir(field('workdir')?.value).then(p=>{if(p&&field('workdir'))field('workdir').value=p}).catch(e=>showError(message(e)));return}
   if(bf==='rescan'){if(!saving)rescan().catch(e=>showError(message(e)));return}
   if(!saving&&bf==='cancel')d.close()
  }
  d.oncancel=ev=>{if(saving)ev.preventDefault?.()}
  d.onsubmit=async ev=>{
   ev?.preventDefault?.()
   if(saving)return
   const v={name:String(field('name')?.value??'').trim(),instructions:String(field('instructions')?.value??''),model:String(field('model')?.value||'api-auto'),workdir:String(field('workdir')?.value??'').trim()}
   if(!v.name||[...v.name].length>80)return showError(t('bot.nameInvalid'))
   if(v.instructions.length>20000)return showError(t('bot.instructionsTooLong'))
   if(v.workdir.length>4096)return showError(t('bot.workdirTooLong'))
   const avatar=String(field('avatar')?.value??'')
   const avatarChanged=base?avatar!==botAvatarValue(base.avatar):!!avatar
   const payload=avatarChanged?{...v,avatar}:v
   saving=true
   showError('')
   const release=holdButton(d.querySelector('[type=submit]'),t('common.saving'))
   try{
    await rpc(base?{op:'botUpdate',id:base.id,...payload,...(v.workdir&&folderKey(v.workdir)!==folderKey(base.workdir||'')?{allow:true}:{})}:{op:'botCreate',...payload,...(v.workdir?{allow:true}:{})})
   }catch(e){
    saving=false;release()
    const msg=message(e)
    showError(msg);tell(msg)
    return
   }
   saving=false;release()
   d.close()
   tell(t(base?'bot.saved':'bot.created'))
   // 保存后本地版本失效，保证下次 load 强制全量。
   invalidate()
   await reload()
   if(base)try{await refresh(base.id)}catch(e){tell(message(e))}
  }
  d.showModal()
  field('name')?.focus?.()
  return d
 }
 async function runs(id){
  const b=find(id),bid=b?.id??botIdOf(id),name=b?.name||''
  const d=dialog('bot-runs')
  if(!d){tell(t('bot.dialogBusy'));return null}
  d.className='bot-dialog bot-runs-dialog'
  d.innerHTML=botRunsHtml(name,null)
  d.onclick=ev=>{if(ev.target?.closest?.('[data-br=close]'))d.close()}
  d.showModal()
  try{
   const r=await rpc({op:'botRuns',bot:bid,limit:BOT_RUNS_LIMIT})
   if(d.open)d.innerHTML=botRunsHtml(name,(Array.isArray(r?.runs)?r.runs:[]).slice(0,BOT_RUNS_LIMIT))
  }catch(e){
   const msg=message(e)
   if(d.open)d.innerHTML=botRunsHtml(name,[],msg)
   tell(msg)
  }
  return d
 }
 const liveForm=(bid,form)=>[...(slot?.querySelectorAll?.('[data-bot-form]')||[])].find(f=>f.dataset.bid===String(bid))||form
 async function addSchedule(botId,v,form){
  const b=find(botId),bid=b?.id??botIdOf(botId),key='schedAdd:'+bid
  const showError=msg=>{const el=liveForm(bid,form)?.querySelector?.('[role=alert]');if(el){el.textContent=msg;el.hidden=!msg}}
  const rule=String(v?.rule??'').trim()
  if(!rule){showError(t('bot.ruleRequired'));return false}
  if(busy.has(key))return false
  busy.add(key)
  showError('')
  const release=holdButton(form?.querySelector?.('[type=submit]'),t('common.saving'))
  let err=''
  try{
   await rpc({op:'botScheduleAdd',bot:bid,label:String(v?.label??'').trim(),rule,timezone:String(v?.timezone??'').trim(),enabled:v?.enabled!==false})
  }catch(e){err=message(e)}
  busy.delete(key);release()
  if(err){paint();showError(err);tell(err);return false}
  // 成功后先清空表单再重绘，保留逻辑不会把旧输入带回来。
  const f=liveForm(bid,form)
  for(const n of ['label','rule','timezone']){const el=f?.querySelector?.('[name='+n+']');if(el)el.value=''}
  const en=f?.querySelector?.('[name=enabled]');if(en)en.checked=true
  tell(t('bot.schedAdded'))
  await reload()
  return true
 }
 function toggleSchedule(id){
  const s=findSchedule(id)
  if(!s)return Promise.resolve(false)
  return op('sched:'+s.id,async()=>{
   await rpc({op:'botScheduleUpdate',id:s.id,label:s.label??'',rule:s.rule??'',timezone:s.timezone??'',enabled:!s.enabled})
   await reload()
  })
 }
 async function removeSchedule(id){
  const s=findSchedule(id)
  if(!s)return false
  if(!await ask(t('bot.schedRemoveTitle'),t('bot.schedRemoveConfirm',{label:s.label||s.description||s.rule||''}),t('common.delete')))return false
  return op('sched:'+s.id,async()=>{
   await rpc({op:'botScheduleRemove',id:s.id})
   await reload()
  })
 }
 async function overview(){
  const d=dialog('bot-overview')
  if(!d)return null
  overviewDialog=d
  d.className='bot-dialog bot-overview'
  d.onclose=()=>{if(overviewDialog===d)overviewDialog=null;syncPoll()}
  d.innerHTML=botOverviewHtml(bots,{...view(),loaded:loaded||bots.length>0})
  d._botHtml=undefined
  d.showModal()
  await reload()
  paint()
  syncPoll()
  return d
 }
 // ---- Bot 单页动作 ----
 const tabOf=bid=>tabs.get(String(bid))||'chat'
 async function setTab(bid,tab){
  if(!BOT_TABS.includes(tab))return false
  tabs.set(String(bid),tab)
  if(tab==='chat'&&String(pageBot())===String(bid))dismissRun(bid)
  if(tab==='settings'&&!history.has(String(bid)))ensureHistory(bid)
  paint();syncPoll()
  if(tab==='tasks'&&(!tasks.get(String(bid))?.runs||!workItems.get(String(bid))?.items)){await reload();await onTab(bid,tab);return true}
  await onTab(bid,tab)
  return true
 }
 // 把草稿放进对话输入框：先切到该 Bot 的对话标签，等重绘出了输入框再追加，不覆盖已有内容、不自动发送。
 async function sayInChat(bid,text){
  const raw=bid??pageBot()
  if(raw==null||raw==='')return false
  const target=botIdOf(raw),body=String(text??'').trim()
  if(!body)return false
  await setTab(target,'chat')
  await Promise.resolve()
  if(typeof document==='undefined'||!$('draft'))return false
  insertIntoDraft(body)
  const box=$('draft')
  if(box&&state.thread&&state.thread.kind==='bot'&&String(state.thread.id)===String(target)){
   state.thread.draft=box.value
   const msg=payload('draft',{text:box.value})
   draftSave=draftSave.then(()=>rpc(msg)).catch(fail)
  }
  return true
 }
 async function loadHistory(bid,force=false){
  const key=String(bid),cur=history.get(key)
  if(cur?.loading&&!force)return cur
  if(!force&&cur&&!cur.error)return cur
  history.set(key,{loading:true,versions:Array.isArray(cur?.versions)?cur.versions:[],error:''})
  paint()
  try{
   const r=await rpc({op:'botMemoryHistory',id:botIdOf(bid)})
   const entry={loading:false,versions:Array.isArray(r?.versions)?r.versions:[],error:''}
   history.set(key,entry);paint();return entry
  }catch(e){
   const entry={loading:false,versions:Array.isArray(cur?.versions)?cur.versions:[],error:message(e)}
   history.set(key,entry);paint();return entry
  }
 }
 function ensureHistory(bid){
  const key=String(bid)
  if(history.has(key))return
  history.set(key,{loading:true,versions:[],error:''})
  loadHistory(bid,true).catch(()=>{})
 }
 function setMemoryField(bid,value){
  const doc=slot?.ownerDocument||(typeof document!=='undefined'?document:null)
  const el=doc?.querySelector?.('[data-bot-form="memory"][data-bid="'+escape(bid)+'"] [name=memory]')
  if(el)el.value=value
 }
 function checkNow(id){
  const bid=botIdOf(id)
  return op('check:'+bid,async()=>{
   await rpc({op:'botCheckNow',id:bid})
   tell(t('bot.checkDone'))
   await reload()
   await refresh(bid)
  })
 }
 function proposalStart(bid,schedule){
  const ref=botIdOf(bid),sid=botIdOf(schedule),key='proposal:'+sid
  return op(key,async()=>{
   const r=await rpc({op:'botProposalStart',id:ref,schedule:sid})
   tell(t(r?.status==='awaiting_human'?'bot.proposalWaiting':'bot.proposalStarted'))
   await reload()
   await refresh(ref)
  })
 }
 function proposalDismiss(bid,schedule){
  const ref=botIdOf(bid),sid=botIdOf(schedule),key='proposal:'+sid
  return op(key,async()=>{
   await rpc({op:'botProposalDismiss',id:ref,schedule:sid})
   tell(t('bot.proposalDismissed'))
   await reload()
  })
 }
 function restoreMemory(bid,at){
  const ref=botIdOf(bid),key='memRestore:'+ref+':'+at
  return op(key,async()=>{
   const r=await rpc({op:'botMemoryRestore',id:ref,at:Number(at)})
   setMemoryField(ref,String(r?.memory??''))
   tell(t('bot.memoryRestored'))
   await reload()
   await loadHistory(ref,true)
   await refresh(ref)
  })
 }
 const runOf=(bid,id)=>(tasks.get(String(bid))?.runs||[]).find(r=>String(r?.id)===String(id))||null
 async function loadTasks(bid){
  try{
   const r=await rpc({op:'botRuns',bot:botIdOf(bid),limit:BOT_TASKS_LIMIT})
   tasks.set(String(bid),{runs:Array.isArray(r?.runs)?r.runs:[],error:''})
  }catch(e){const old=tasks.get(String(bid));tasks.set(String(bid),{runs:old?.runs??null,error:message(e)})}
  paint();syncPoll()
 }
 async function toggleEvidence(id){
  const key=String(id)
  if(evidenceOpen.has(key)){evidenceOpen.delete(key);paint();return true}
  evidenceOpen.add(key)
  if(!evidence.has(key)||evidence.get(key).error){
   evidence.set(key,{loading:true});paint()
   try{const r=await rpc({op:'botRun',id:botIdOf(id)});evidence.set(key,{text:String(r?.run?.evidence??'')})}
   catch(e){evidence.set(key,{error:message(e)})}
  }
  paint()
  return true
 }
 function review(bid,id,current){
  const run=runOf(bid,id),was=current??!!Number(run?.reviewed)
  return op('review:'+id,async()=>{
   await rpc({op:'botRunReview',run:botIdOf(id),reviewed:!was})
   await reload()
  })
 }
 // Bot 的目录只能由用户自己选定：还没有决定时，点“运行”就等于允许；明确拒绝过的不改。
 async function allowOwn(bid,force=false){
  const ac=access(botIdOf(bid))
  if(ac?.dir&&ac.mode==='ask'&&(force?ac.decision!=='allow':ac.decision==='none'))await rpc({op:'decideDir',project:null,chat:botIdOf(bid),allow:true,path:ac.dir})
 }
 function allowRetry(bid,id){
  return op('retry:'+id,async()=>{
   await allowOwn(bid,true)
   await rpc({op:'botRetry',run:botIdOf(id)})
   tell(t('bot.retried'))
   await reload()
   await refresh(botIdOf(bid))
  })
 }
 function showFormError(form,msg){const el=form?.querySelector?.('[role=alert]');if(el){el.textContent=msg;el.hidden=!msg}}
 async function formOp(key,form,fn){
  if(busy.has(key))return false
  busy.add(key)
  showFormError(form,'')
  const release=holdButton(form?.querySelector?.('[type=submit]'),t('common.saving'))
  try{await fn();return true}
  catch(e){const msg=message(e);showFormError(form,msg);tell(msg);return false}
  finally{busy.delete(key);release();paint()}
 }
 function submitTask(form){
  const bid=botIdOf(form.dataset.bid),field=form.querySelector('[name=brief]'),brief=String(field?.value??'').trim()
  if(!brief){showFormError(form,t('bot.taskEmpty'));return Promise.resolve(false)}
  if(brief.length>4000){showFormError(form,t('bot.taskTooLong'));return Promise.resolve(false)}
  if(Number(find(bid)?.awaiting)>0){showFormError(form,t('bot.awaitingFirst'));return Promise.resolve(false)}
  return formOp('task:'+bid,form,async()=>{
   await allowOwn(bid)
   await rpc({op:'botTask',bot:bid,brief})
   // 成功后先清空再重绘，保留逻辑不会把旧草稿带回来。
   if(field)field.value=''
   tell(t('bot.taskAssigned'))
   await reload()
   await refresh(bid)
  })
 }
 // 同一个输入框的另一种做法：建一个目标，让 Bot 拆给 worker。
 function taskCrew(form){
  const bid=botIdOf(form?.dataset?.bid),field=form?.querySelector('[name=brief]'),brief=String(field?.value??'').trim()
  if(!brief){showFormError(form,t('bot.taskEmpty'));return Promise.resolve(false)}
  if(brief.length>4000){showFormError(form,t('bot.taskTooLong'));return Promise.resolve(false)}
  return formOp('task:'+bid,form,async()=>{
   await allowOwn(bid)
   const title=[...brief.split('\n').map(x=>x.trim()).find(Boolean)].slice(0,120).join('')
   const {item}=await rpc({op:'botItemCreate',bot:bid,kind:'goal',title,note:brief===title?'':brief})
   if(field)field.value=''
   const r=await rpc({op:'crewPlan',item:item.id})
   tell(r?.reason?botCrewOutcome(r):t('bot.taskCrewStarted'))
   await reload()
   await refresh(bid)
  })
 }
 function submitRole(form){
  const bid=botIdOf(form.dataset.bid),role=String(form.querySelector('[name=role]')?.value??'').trim()
  if(role.length>200){showFormError(form,t('bot.roleTooLong'));return Promise.resolve(false)}
  return formOp('role:'+bid,form,async()=>{
   await rpc({op:'botUpdate',id:bid,role})
   tell(t('bot.roleSaved'))
   await reload()
   await refresh(bid)
  })
 }
 function submitMemory(form){
  const bid=botIdOf(form.dataset.bid),memory=String(form.querySelector('[name=memory]')?.value??'')
  if(memory.length>4000){showFormError(form,t('bot.memoryTooLong'));return Promise.resolve(false)}
  return formOp('memory:'+bid,form,async()=>{
   await rpc({op:'botUpdate',id:bid,memory})
   tell(t('bot.memorySaved'))
   await reload()
   if(history.has(String(bid)))await loadHistory(bid,true)
   await refresh(bid)
  })
 }
 function submitNote(form){
  const bid=botIdOf(form.dataset.bid),run=String(form.dataset.run),text=String(form.querySelector('[name=note]')?.value??'').trim()
  if(!text){showFormError(form,t('bot.noteEmpty'));return Promise.resolve(false)}
  return formOp('note:'+run,form,async()=>{
   const r=await rpc({op:'botMemoryAppend',bot:bid,text,run:/^\d+$/.test(run)?Number(run):null})
   noteOpen.delete(run)
   // 设置页的笔记框会在重绘时保留用户输入，这里直接写入追加后的内容。
   setMemoryField(bid,String(r?.memory??''))
   tell(t('bot.noteSaved'))
   await reload()
   if(history.has(String(bid)))await loadHistory(bid,true)
  })
 }
 async function submitPageSchedule(form){
  const bid=botIdOf(form.dataset.bid),val=n=>form.querySelector('[name='+n+']')
  const rule=String(val('rule')?.value??'').trim()
  if(!rule){showFormError(form,t('bot.ruleRequired'));return false}
  const ok=await formOp('schedAdd:'+bid,form,async()=>{
   await rpc({op:'botScheduleAdd',bot:bid,label:String(val('label')?.value??'').trim(),rule,timezone:String(val('timezone')?.value??'').trim(),
    enabled:!!val('enabled')?.checked,gate:val('gate')?.checked?'workdir_changed':'',
    paths:String(val('paths')?.value??''),propose:String(val('propose')?.value||'auto')})
   for(const n of ['label','rule','timezone','paths']){const el=val(n);if(el)el.value=''}
   const en=val('enabled');if(en)en.checked=true
   const gate=val('gate');if(gate)gate.checked=false
   const propose=val('propose');if(propose)propose.value='auto'
   tell(t('bot.schedAdded'))
  })
  if(ok)await reload()
  return ok
 }
 function toggleGate(id){
  const s=findSchedule(id)
  if(!s)return Promise.resolve(false)
  return op('sched:'+s.id,async()=>{
   await rpc({op:'botScheduleUpdate',id:s.id,gate:s.gate==='workdir_changed'?'':'workdir_changed'})
   await reload()
  })
 }
 // ---- Bot 3.0 工作项 / 巡检建议 / 经验建议 / 自主规则动作 ----
 async function loadItems(bid){
  const ref=botIdOf(bid),key=String(ref)
  // 未取到之前显示加载中，不能先显示“还没有工作项”。
  if(!workItems.has(key))workItems.set(key,{items:null,error:''})
  try{
   const r=await rpc({op:'botItems',bot:ref})
   workItems.set(key,{items:Array.isArray(r?.items)?r.items:[],error:''})
  }catch(e){const old=workItems.get(key);workItems.set(key,{items:old?.items??null,error:message(e)})}
  paint();syncPoll()
 }
 async function loadItemEvents(itemId){
  const iid=botIdOf(itemId),key=String(iid),cur=itemEvents.get(key)
  if(cur?.loading)return cur
  itemEvents.set(key,{loading:true,events:Array.isArray(cur?.events)?cur.events:[],error:''})
  paint()
  try{
   const r=await rpc({op:'botItem',id:iid})
   const tries=r?.item?.bot!=null?await rpc({op:'chatRuns',chat:r.item.bot,item:iid}).catch(()=>null):null
   const entry={loading:false,item:r?.item,runs:Array.isArray(tries?.runs)?tries.runs:[],events:(Array.isArray(r?.events)?r.events:[]).slice(0,BOT_ITEM_EVENTS_MAX),error:''}
   itemEvents.set(key,entry)
   if(r?.item&&r.item.bot!=null){
    const bKey=String(r.item.bot),curItems=workItems.get(bKey)
    if(Array.isArray(curItems?.items)){
     workItems.set(bKey,{...curItems,items:curItems.items.map(x=>String(x?.id)===String(r.item.id)?r.item:x)})
    }
   }
   paint()
   return entry
  }catch(e){
   const msg=message(e)
   const entry={loading:false,events:Array.isArray(cur?.events)?cur.events:[],error:msg}
   itemEvents.set(key,entry);paint();tell(msg)
   return entry
  }
 }
 // v0.22 M3：席位重试（写，DESKTOP_ONLY）。失败在 busy/toast 中体现，不新增弹窗。
 function quotaRetry(member){
  const mid=String(member??'')
  if(!mid)return Promise.resolve(false)
  return op('seatRetry:'+mid,async()=>{
   await rpc({op:'quotaRetry',member:mid})
   tell(t('bot.seats.retried'))
   await reload()
  })
 }
 // v0.22 M3：到期的派发包批准（带 packageHash，前端展示与提交同一个哈希）。
 function dispatchApprove(bid,itemId,packageHash){
  const ref=botIdOf(bid),iid=String(itemId??''),hash=String(packageHash??'')
  const dk=dispatchKey(ref,iid)
  return op('dispatchApprove:'+iid,async()=>{
   dispatchErrors.delete(dk)
   let r
   try{r=await rpc({op:'dispatchApprove',item:botIdOf(iid),packageHash:hash})}
   catch(e){dispatchErrors.set(dk,message(e));throw e}
   tell(botDispatchOutcome(r,t('bot.dispatch.approved')))
   await reload()
   await refresh(ref)
  })
 }
 // 发起/重派与恢复都不直接宣称成功：按后端返回的 started/reason 提示。
 async function dispatchSend(ref,iid,msg){
  await allowOwn(ref)
  const r=await rpc(msg)
  tell(botDispatchOutcome(r,t('bot.dispatch.waiting')))
  await reload()
  await refresh(ref)
 }
 function dispatchRun(bid,itemId){
  const iid=botIdOf(itemId),ref=botIdOf(bid)
  return op('dispatchRun:'+iid,()=>dispatchSend(ref,iid,{op:'dispatchRun',item:iid}))
 }
 function dispatchResume(bid,itemId){
  const iid=botIdOf(itemId),ref=botIdOf(bid)
  return op('dispatchResume:'+iid,()=>dispatchSend(ref,iid,{op:'dispatchResume',item:iid}))
 }
 function submitDispatch(form){
  const ref=botIdOf(form.dataset.bid),iid=botIdOf(form.dataset.item)
  const seat=String(form.querySelector('[name=seat]')?.value??''),scene=String(form.querySelector('[name=scene]')?.value??'')||'ask'
  return formOp('dispatchRun:'+iid,form,async()=>{
   // 默认选择直接交给后端规则；指定席位或场景时先生成对应任务包。
   if(seat||scene!==(form.dataset.scene||'ask'))await rpc({op:'botItemUpdate',id:iid,patch:{dispatch:{scene,...(seat?{seat}:{})}}})
   await dispatchSend(ref,iid,{op:'dispatchRun',item:iid})
  })
 }
 // v0.22 M3：拒绝带原因（可空）。
 function dispatchDeny(bid,itemId,packageHash,reason){
  const ref=botIdOf(bid),iid=String(itemId??''),hash=String(packageHash??'')
  const dk=dispatchKey(ref,iid)
  return op('dispatchDeny:'+iid,async()=>{
   dispatchErrors.delete(dk)
   let r
   try{r=await rpc({op:'dispatchDeny',item:botIdOf(iid),reason,packageHash:hash})}
   catch(e){dispatchErrors.set(dk,message(e));throw e}
   tell(r?.reason&&r.reason!=='denied'?t('bot.dispatch.denyHeld',{reason:botDispatchReason(r.reason)}):t('bot.dispatch.denied'))
   await reload()
   await refresh(ref)
  })
 }
 async function crewSend(bid,msg,received){
  if(['crewPlan','crewApprove','crewRetry','crewAccept','crewAnswer'].includes(msg.op))await allowOwn(bid)
  const r=await rpc(msg)
  received?.(r)
  tell(botCrewOutcome(r))
  await reload()
  await refresh(botIdOf(bid))
  return r
 }
 function crewAction(act,bid,itemId,extra={}){
  const item=botIdOf(itemId)
  return op(botCrewBusyKey(act,item,extra.key),()=>crewSend(bid,{op:act,item,...extra}))
 }
 function crewDiff(bid,itemId){
  const item=botIdOf(itemId),key=String(item)
  return op(botCrewBusyKey('crewDiff',item),async()=>{
   try{const r=await rpc({op:'crewDiff',item});crewDiffs.set(key,{hash:r?.hash,complete:r?.complete,files:Array.isArray(r?.files)?r.files:[]})}
   catch(e){crewDiffs.set(key,{error:message(e)});throw e}
   await reload()
  })
 }
 function submitCrewAnswer(form){
  const bid=botIdOf(form.dataset.bid),item=botIdOf(form.dataset.item),key=String(form.dataset.worker??''),field=form.querySelector('[name=answer]')
  const answer=String(field?.value??'').trim()
  if(!answer){showFormError(form,t('bot.itemAnswerEmpty'));return Promise.resolve(false)}
  if([...answer].length>2000){showFormError(form,t('bot.itemAnswerTooLong'));return Promise.resolve(false)}
  return formOp(botCrewBusyKey('crewAnswer',item,key),form,async()=>{
   await crewSend(bid,{op:'crewAnswer',item,key,answer},r=>{if(Number(r?.started)>0&&field)field.value=''})
  })
 }
 function crewDetails(itemId){
  // 重绘会恢复展开状态并再次触发 toggle：只在没有缓存或 worker 进度已变化时重新读取。
  const key=String(itemId),cached=itemEvents.get(key)
  const sign=x=>JSON.stringify((botCrew(x)?.tasks||[]).map(w=>[w?.key,w?.attempt,w?.state]))
  let current=null
  for(const v of workItems.values())current??=(Array.isArray(v?.items)?v.items:[]).find(x=>String(x?.id)===key)
  if(cached&&(cached.loading||cached.error||!current||sign(cached.item)===sign(current)))return Promise.resolve(cached)
  return loadItemEvents(itemId)
 }
 function itemRun(bid,itemId){
  const iid=botIdOf(itemId),ref=botIdOf(bid)
  return op('itemRun:'+iid,async()=>{
   await allowOwn(bid)
   await rpc({op:'botItemRun',id:iid})
   tell(t('bot.itemRunStarted'))
   await reload()
   await refresh(ref)
  })
 }
 function itemAnswer(bid,itemId,answer){
  const iid=botIdOf(itemId),ref=botIdOf(bid),text=String(answer??'').trim()
  if(!text||text.length>2000){tell(t('bot.itemAnswerInvalid'));return Promise.resolve(false)}
  return op('itemAnswer:'+iid,async()=>{
   await rpc({op:'botItemAnswer',id:iid,answer:text})
   tell(t('bot.itemAnswered'))
   await reload()
   await refresh(ref)
  })
 }
 function submitItemAnswer(form){
  const bid=botIdOf(form.dataset.bid),iid=botIdOf(form.dataset.item),field=form.querySelector('[name=answer]')
  const answer=String(field?.value??'').trim()
  if(!answer){showFormError(form,t('bot.itemAnswerEmpty'));return Promise.resolve(false)}
  if(answer.length>2000){showFormError(form,t('bot.itemAnswerTooLong'));return Promise.resolve(false)}
  return formOp('itemAnswer:'+iid,form,async()=>{
   await rpc({op:'botItemAnswer',id:iid,answer})
   if(field)field.value=''
   tell(t('bot.itemAnswered'))
   await reload()
   await refresh(bid)
  })
 }
 function itemAccept(bid,itemId){
  const iid=botIdOf(itemId),ref=botIdOf(bid)
  return op('itemAccept:'+iid,async()=>{
   await rpc({op:'botItemAccept',id:iid})
   tell(t('bot.itemAccepted'))
   await reload()
   await refresh(ref)
  })
 }
 function itemClose(bid,itemId){
  const iid=botIdOf(itemId),ref=botIdOf(bid)
  return op('itemClose:'+iid,async()=>{
   await rpc({op:'botItemClose',id:iid})
   tell(t('bot.itemClosed'))
   await reload()
   await refresh(ref)
  })
 }
 function itemReopen(bid,itemId){
  const iid=botIdOf(itemId),ref=botIdOf(bid)
  return op('itemReopen:'+iid,async()=>{
   await rpc({op:'botItemReopen',id:iid})
   tell(t('bot.itemReopened'))
   await reload()
   await refresh(ref)
  })
 }
 function itemPause(bid,itemId,currentPaused){
  const iid=botIdOf(itemId),ref=botIdOf(bid),was=!!currentPaused
  return op('itemPause:'+iid,async()=>{
   await rpc({op:'botItemPause',id:iid,paused:!was})
   tell(t(was?'bot.itemResumed':'bot.itemPaused'))
   await reload()
   await refresh(ref)
  })
 }
 function itemPauseAll(bid,paused){
  const ref=botIdOf(bid),target=!!paused
  return op('itemPauseAll:'+ref,async()=>{
   await rpc({op:'botItemPause',bot:ref,paused:target})
   tell(t(target?'bot.itemsPausedAll':'bot.itemsResumedAll'))
   await reload()
   await refresh(ref)
  })
 }
 function watchScan(bid){
  const ref=botIdOf(bid),key=String(ref)
  return op('watchScan:'+ref,async()=>{
   try{
    const r=await rpc({op:'botWatch',bot:ref})
    const suggestions=Array.isArray(r?.suggestions)?r.suggestions:[]
    watchState.set(key,{suggestions,error:''})
    tell(t(suggestions.length?'bot.watchFound':'bot.watchEmpty',{count:suggestions.length}))
   }catch(e){
    const cur=watchState.get(key)
    watchState.set(key,{suggestions:Array.isArray(cur?.suggestions)?cur.suggestions:[],error:message(e)})
    throw e
   }
  })
 }
 function watchCreate(bid,watchKey){
  const ref=botIdOf(bid),key=String(ref),cur=watchState.get(key)
  const s=(cur?.suggestions||[]).find(x=>String(x?.key)===String(watchKey))
  if(!s)return Promise.resolve(false)
  return op('watchItem:'+watchKey,async()=>{
   await rpc({op:'botItemCreate',bot:ref,title:String(s.title??''),note:String(s.why??'')})
   const latest=watchState.get(key)
   if(latest)watchState.set(key,{...latest,suggestions:latest.suggestions.filter(x=>String(x?.key)!==String(watchKey))})
   tell(t('bot.watchCreated'))
   await reload()
   await refresh(ref)
  })
 }
 function watchDismiss(bid,watchKey){
  const ref=botIdOf(bid),key=String(ref)
  return op('watchItem:'+watchKey,async()=>{
   await rpc({op:'botWatchDismiss',bot:ref,key:String(watchKey??'')})
   const latest=watchState.get(key)
   if(latest)watchState.set(key,{...latest,suggestions:latest.suggestions.filter(x=>String(x?.key)!==String(watchKey))})
   tell(t('bot.watchDismissed'))
   await reload()
  })
 }
 function lessonAccept(bid,runId){
  const ref=botIdOf(bid),rid=botIdOf(runId),key='lesson:'+ref+':'+rid
  return op(key,async()=>{
   const r=await rpc({op:'botLessonAccept',bot:ref,run:rid})
   if(r?.memory!==undefined)setMemoryField(ref,String(r.memory??''))
   tell(t('bot.lessonAccepted'))
   await reload()
   if(history.has(String(ref)))await loadHistory(ref,true)
   await refresh(ref)
  })
 }
 function lessonDismiss(bid,runId){
  const ref=botIdOf(bid),rid=botIdOf(runId),key='lesson:'+ref+':'+rid
  return op(key,async()=>{
   await rpc({op:'botLessonDismiss',bot:ref,run:rid})
   tell(t('bot.lessonDismissed'))
   await reload()
  })
 }
 function submitRules(form){
  const bid=botIdOf(form.dataset.bid),rules={}
  for(const act of BOT_RULE_ACTIONS){
   const v=String(form.querySelector('[name="'+act+'"]')?.value||'approve')
   rules[act]=BOT_RULE_VALUES.includes(v)?v:'approve'
  }
  return formOp('rules:'+bid,form,async()=>{
   await rpc({op:'botRulesUpdate',bot:bid,rules})
   tell(t('bot.rulesSaved'))
   await reload()
   await refresh(bid)
  })
 }
 // ---- Bot 3.1 (v0.19): work-item forms, presets, IM notification channel and activity report ----
// 页内状态：工作项编辑态、通知试发结果（按 Bot）、通知发送结果（按 item:<bot>:<item>）、周报缓存（按 Bot:{days,open,handles:{7,30}}）。
const itemEditor=new Map(),notifyTest=new Map(),reports=new Map()
const pickReportDays=v=>BOT_REPORT_DAYS.includes(Number(v))?Number(v):null
function itemOf(bid,itemId){
 if(itemId==null||itemId==='')return null
 const iid=botIdOf(itemId),list=workItems.get(String(botIdOf(bid)))?.items||[]
 return list.find(x=>String(x?.id)===String(iid))||null
}
// 预设列表：优先 botItems 返回的 templates，其次 botState 里该 Bot 携带的 templates。
function templatesOf(bid){
 const ref=String(botIdOf(bid))
 const page=workItems.get(ref)?.templates
 if(Array.isArray(page))return page
 const fromBot=find(botIdOf(bid))?.templates
 return Array.isArray(fromBot)?fromBot:[]
}
const templatesCustom=bid=>templatesOf(bid).filter(x=>x&&x.source!=='builtin')
const itemEditorOf=bid=>itemEditor.get(String(botIdOf(bid)))||null
function itemEdit(bid,itemId){
 const ref=botIdOf(bid),iid=botIdOf(itemId),it=itemOf(ref,iid)
 if(!it||botCrewActive(botCrew(it)))return Promise.resolve(false)
 itemEditor.set(String(ref),{item:String(iid),running:it.status==='working'||it.running===true})
 paint();return Promise.resolve(true)
}
function itemEditCancel(bid){
 const ref=String(botIdOf(bid))
 if(itemEditor.delete(ref)){paint();return Promise.resolve(true)}
 return Promise.resolve(false)
}
function readItemFields(form){
 const text=n=>String(form.querySelector('[name="'+n+'"]')?.value??'')
 const kindRaw=text('kind')
 return {title:text('title').trim(),note:text('note').trim(),done_means:text('done_means').trim(),
  kind:BOT_KINDS.includes(kindRaw)?kindRaw:'task',checksRaw:text('checks'),budgetRaw:text('budget').trim()}
}
// 与服务端 checkedItemPatch 的限制一致；返回 {error} 或清洗后的字段。
function validateItemFields(v){
 const parsed=botChecksFromText(v.checksRaw)
 if(!parsed.ok)return {error:t(parsed.error==='checks_too_many'?'bot.itemChecksTooMany':parsed.error==='text'?'bot.itemCheckTextRequired':'bot.itemCheckPathRequired')}
 let autoDailyMax=null
 if(v.budgetRaw!==''){
  const n=Number(v.budgetRaw)
  if(!Number.isInteger(n)||n<1||n>BOT_BUDGET_MAX)return {error:t('bot.itemBudgetInvalid')}
  autoDailyMax=n
 }
 if(!v.title||[...v.title].length>BOT_TITLE_MAX)return {error:t('bot.itemTitleInvalid')}
 if(v.note.length>BOT_NOTE_MAX)return {error:t('bot.itemNoteTooLong')}
 if(v.done_means.length>BOT_DONE_MEANS_MAX)return {error:t('bot.itemDoneMeansTooLong')}
 return {title:v.title,note:v.note,done_means:v.done_means,kind:v.kind,checks:parsed.checks,autoDailyMax}
}
// 校验错误只写进 data-item-error，不重绘页面，草稿留在原位。
function itemShowError(form,msg){
 const el=form?.querySelector?.('[data-item-error]')||form?.querySelector?.('[role=alert]')
 if(el){el.textContent=msg;el.hidden=!msg}
}
function submitItem(form){
 const bid=botIdOf(form.dataset.bid),hasItem=form.dataset.item!=null&&form.dataset.item!==''
 const iid=hasItem?botIdOf(form.dataset.item):null
 const existing=hasItem?itemOf(bid,iid):null
 if(hasItem&&(existing?.status==='working'||existing?.running===true)){itemShowError(form,t('bot.itemRunningEdit'));return Promise.resolve(false)}
 const v=validateItemFields(readItemFields(form))
 if(v.error){itemShowError(form,v.error);return Promise.resolve(false)}
 itemShowError(form,'')
 if(hasItem){
  const patch={title:v.title,note:v.note,done_means:v.done_means,kind:v.kind,checks:v.checks}
  if(v.autoDailyMax!=null)patch.budget={...(existing?.budget&&typeof existing.budget==='object'&&!Array.isArray(existing.budget)?existing.budget:{}),autoDailyMax:v.autoDailyMax}
  return formOp('itemSave:'+iid,form,async()=>{
   await rpc({op:'botItemUpdate',id:iid,patch})
   itemEditor.delete(String(bid))
   tell(t('bot.itemSaved'))
   await reload()
   await refresh(bid)
  })
 }
 const data={op:'botItemCreate',bot:bid,title:v.title,kind:v.kind,checks:v.checks}
 if(v.note)data.note=v.note
 if(v.done_means)data.done_means=v.done_means
 if(v.autoDailyMax!=null)data.budget={autoDailyMax:v.autoDailyMax}
 return formOp('itemSave:'+bid,form,async()=>{
  await rpc(data)
  for(const n of ['title','note','done_means','checks','budget']){const el=form.querySelector('[name="'+n+'"]');if(el)el.value=''}
  const kd=form.querySelector('[name=kind]');if(kd)kd.value='task'
  tell(t('bot.itemCreated'))
  await reload()
  await refresh(bid)
 })
}
// 预设/存为模板按钮指向当前页上的工作项表单：编辑态按 data-item 找，新建态找 data-key="item-new-<bot>"。
function itemFormOf(bid,editingId,form){
 if(form?.querySelector)return form
 const scope=typeof document!=='undefined'?document.querySelector('.bot-items'):null
 const key=editingId==null?'item-new-'+bid:'item-edit-'+editingId
 return scope?.querySelector?.('[data-bot-form="item"][data-key="'+escape(key)+'"]')||scope?.querySelector?.('[data-bot-form="item"]')||null
}
// 套用预设：只填类型/完成标准/检查/预算，不覆盖标题与备注。
function applyPreset(bid,el,form){
 const ref=botIdOf(bid),editing=el?.dataset?.item!=null&&el.dataset.item!==''
 const f=itemFormOf(ref,editing?botIdOf(el.dataset.item):null,form)
 if(!f)return Promise.resolve(false)
 const name=String(f.querySelector('[name=preset]')?.value??'')
 if(!name)return Promise.resolve(false)
 const tpl=templatesOf(ref).find(x=>x&&String(x.name)===name)
 if(!tpl)return Promise.resolve(false)
 const set=(n,v)=>{const fe=f.querySelector('[name="'+n+'"]');if(fe)fe.value=v}
 if(BOT_KINDS.includes(tpl.kind))set('kind',tpl.kind)
 set('done_means',String(tpl.done_means??''))
 set('checks',botChecksToText(Array.isArray(tpl.checks)?tpl.checks:[]))
 const b=botBudgetOf(tpl)
 set('budget',b.autoDailyMax!=null?String(b.autoDailyMax):'')
 return Promise.resolve(true)
}
// 预设命名：1–40 字（与服务端 checkedTemplate 一致）、不与现有（含内置）重名、自定义最多 20 条。
function tplCheckName(bid,name){
 const nm=String(name??'').trim()
 if(!nm||[...nm].length>BOT_TPL_NAME_MAX)return {error:t('bot.tplNameInvalid')}
 if(templatesOf(bid).some(x=>String(x?.name)===nm))return {error:t('bot.tplNameExists')}
 if(templatesCustom(bid).length>=BOT_TEMPLATES_MAX)return {error:t('bot.tplMax')}
 return {name:nm}
}
// 存为模板：先校验工作项字段，再用页内输入弹窗问名称；只把自定义预设写回后端。
function tplSave(bid,el,form){
 const ref=botIdOf(bid)
 const f=itemFormOf(ref,null,form)
 if(!f)return Promise.resolve(false)
 const v=validateItemFields(readItemFields(f))
 if(v.error){itemShowError(f,v.error);return Promise.resolve(false)}
 return promptName(t('bot.tplNamePrompt')).then(name=>{
  if(name==null)return false
  const checked=tplCheckName(ref,name)
  if(checked.error){itemShowError(f,checked.error);return false}
  const tpl={name:checked.name,kind:v.kind,done_means:v.done_means,checks:v.checks}
  if(v.autoDailyMax!=null)tpl.budget={autoDailyMax:v.autoDailyMax}
  return formOp('tplSave:'+ref,f,async()=>{
   await rpc({op:'botTemplatesUpdate',bot:ref,templates:[...templatesCustom(ref),tpl]})
   itemShowError(f,'')
   tell(t('bot.tplSaved'))
   await reload()
   await refresh(ref)
  })
 })
}
function templatesRemove(bid,name){
 const ref=botIdOf(bid),nm=String(name??''),all=templatesCustom(ref)
 const next=all.filter(x=>String(x?.name)!==nm)
 if(next.length===all.length)return Promise.resolve(false)
 return op('tplRemove:'+ref+':'+nm,async()=>{
  await rpc({op:'botTemplatesUpdate',bot:ref,templates:next})
  tell(t('bot.tplRemoved'))
  await reload()
 })
}
function submitNotify(form){
 const bid=botIdOf(form.dataset.bid),val=n=>String(form.querySelector('[name="'+n+'"]')?.value??'')
 const provider=val('provider')||'feishu',name=val('name').trim(),url=val('url').trim(),secret=val('secret').trim()
 const box=form.querySelector('[name=enabled]'),enabled=box?!!box.checked:true
 const showErr=msg=>showFormError(form,msg)
 if(!BOT_NOTIFY_PROVIDERS.includes(provider)){showErr(t('bot.notifyProviderInvalid'));return Promise.resolve(false)}
 if(!name||[...name].length>80){showErr(t('bot.notifyNameInvalid'));return Promise.resolve(false)}
 if(!find(bid)?.notify?.configured&&!url){showErr(t('bot.notifyUrlRequired'));return Promise.resolve(false)}
 showErr('')
 // 链接与密钥永不回填：留空时由后端沿用已保存的密文。
 return formOp('notify:'+bid,form,async()=>{
  await rpc({op:'botNotifySave',bot:bid,provider,name,url,secret,enabled})
  for(const n of ['url','secret']){const el=form.querySelector('[name="'+n+'"]');if(el)el.value=''}
  notifyTest.delete(String(bid))
  tell(t('bot.notifySaved'))
  await reload()
 })
}
// 通知路由返回 {action:'send'|'skip'|'queue',reason}，reason 是稳定短码（ok/deny/cooldown/...）。
function notifyReasonText(r){
 const key=r?'bot.notifyReason.'+r:''
 if(key){const v=t(key);if(v!==key)return v}
 return localize(String(r??''))
}
function notifyTestRun(bid){
 const ref=botIdOf(bid),key='notifyTest:'+ref
 if(busy.has(key))return Promise.resolve(false)
 return op(key,async()=>{
  try{
   const r=await rpc({op:'botNotifyTest',bot:ref})
   const http=Number(r?.http),msg=Number.isFinite(http)&&http>0?t('bot.notifyTestOk',{http}):t('bot.notifyTestOkPlain')
   notifyTest.set(String(ref),{msg})
   tell(msg)
  }catch(e){
   const msg=t('bot.notifyTestFailed',{reason:message(e)})
   notifyTest.set(String(ref),{msg,err:true})
   tell(msg)
   throw e
  }
 })
}
function notifyRemove(bid){
 const ref=botIdOf(bid)
 return op('notifyRemove:'+ref,async()=>{
  await rpc({op:'botNotifyRemove',bot:ref})
  notifyTest.delete(String(ref))
  tell(t('bot.notifyRemoved'))
  await reload()
 })
}
// 手动发送（needs_you 卡片按钮）：结果按 item:<bot>:<item> 记入通知消息表并内联显示。
function notifySend(bid,el){
 const ref=botIdOf(bid),item=el?.dataset?.item!=null&&el.dataset.item!==''?botIdOf(el.dataset.item):null
 const reason=String(el?.dataset?.reason||'needs_you'),msgKey='item:'+String(ref)+':'+String(item)
 const key='notifySend:'+item
 return op(key,async()=>{
  try{
   const r=await rpc({op:'botNotifySend',bot:ref,item,reason})
   const action=String(r?.action||'')
   if(action==='skip'){
    const msg=t('bot.sendNotifySkipped',{reason:notifyReasonText(r?.reason)})
    notifyMessages.set(msgKey,{text:msg,err:true});tell(msg)
   }else if(action==='queue'){
    const msg=t('bot.sendNotifyQueued');notifyMessages.set(msgKey,{text:msg});tell(msg)
   }else{
    const msg=t('bot.sendNotifyOk');notifyMessages.set(msgKey,{text:msg});tell(msg)
   }
   await reload()
  }catch(e){
   const msg=t('bot.sendNotifyFailed',{reason:message(e)})
   notifyMessages.set(msgKey,{text:msg,err:true});tell(msg)
   throw e
  }
 })
}
// 周报：按 Bot 缓存 {days,open,handles:{7:{report},30:{report}}}；报错保留错误文案，切换窗口直接读缓存。
function reportOf(bid){
 const entry=reports.get(String(botIdOf(bid)))||{},days=pickReportDays(entry.days)||7
 return {days,report:entry.handles?.[days]?.report??null,open:!!entry.open}
}
function reportLoad(bid,days){
 const ref=botIdOf(bid),d=pickReportDays(days)||7,key=String(ref)
 const cur=reports.get(key)||{},prev=cur.handles?.[d]?.report
 if(prev!=null)return Promise.resolve(prev)
 const put=report=>{const now=reports.get(key)||{};reports.set(key,{...now,days:d,open:true,handles:{...(now.handles||{}),[d]:{report}}})}
 put(null);paint()
 return rpc({op:'botReport',bot:ref,days:d}).then(r=>{put(r);paint();return true},e=>{const r={error:message(e)};put(r);paint();return true})
}
function reportDays(bid,days){
 const key=String(botIdOf(bid)),d=pickReportDays(days)||7,cur=reports.get(key)||{}
 const cached=cur.handles?.[d]?.report
 reports.set(key,{...cur,days:d,open:true})
 if(cached!=null){paint();return Promise.resolve(true)}
 return reportLoad(bid,d)
}
// 周报 <details> 展开：opened=false 只是折叠（不取数）；展开但该窗口未缓存（或上次出错）时才请求。
function reportToggle(bid,opened=true){
 const key=String(botIdOf(bid)),cur=reports.get(key)||{},d=pickReportDays(cur.days)||7
 const cached=cur.handles?.[d]?.report
 reports.set(key,{...cur,days:d,open:!!opened})
 if(opened&&(cached==null||cached?.error))return reportLoad(bid,d)
 paint()
 return Promise.resolve(cached??null)
}
 function click(el,form){
  const act=el?.dataset?.bot,id=el?.dataset?.bid,run=el?.dataset?.run
  switch(act){
  case 'create':return editor(null)
  case 'edit':{const b=find(id);return b?editor(b):Promise.resolve(null)}
  case 'open':return open(id)
  case 'dismissRun':return Promise.resolve(run!=null&&dismissRun(id,run))
  case 'taskCrew':return taskCrew(form)
  case 'workerOpen':return open(id).then(()=>setTab(id,'chat'))
  case 'crewPlan':return crewAction(act,id,el.dataset.item)
  case 'crewApprove':return crewAction(act,id,el.dataset.item,{hash:String(el.dataset.hash??'')})
  case 'crewDiff':return crewDiff(id,el.dataset.item)
  case 'crewMerge':return crewAction(act,id,el.dataset.item,{hash:String(el.dataset.hash??'')})
  case 'crewUndo':case 'crewDiscard':return crewAction(act,id,el.dataset.item)
  case 'crewStop':return crewAction(act,id,el.dataset.item)
  case 'crewAccept':return crewAction(act,id,el.dataset.item,{key:String(el.dataset.key??'')})
  case 'crewRetry':return crewAction(act,id,el.dataset.item,{key:String(el.dataset.key??'')})
  case 'pause':return pause(id,el.dataset.paused==null?undefined:el.dataset.paused==='1')
  case 'run':return runNow(id,el.dataset.name)
  case 'delete':return remove(id)
  case 'runs':return runs(id)
  case 'schedToggle':return toggleSchedule(id)
  case 'schedRemove':return removeSchedule(id)
  case 'schedEdit':{
   let bid=pageBot(),name=''
   for(const b of bots)for(const s of b?.schedules||[])if(String(s?.id)===String(id)){bid=b?.id;name=String(s?.label||s?.description||s?.rule||'');break}
   return sayInChat(bid,t('bot.schedEditDraft',{name}))
  }
  case 'sayInChat':return sayInChat(id??pageBot(),String(el?.dataset?.say??''))
  case 'settings':
   if(overviewDialog?.open)overviewDialog.close()
   return id==null?Promise.resolve(openSettings()):open(id).then(()=>setTab(botIdOf(id),'settings'))
  case 'closeOverview':overviewDialog?.close();return Promise.resolve()
  case 'retry':return reload()
  case 'tab':return setTab(botIdOf(id??pageBot()),el.dataset.tab)
  case 'preset':{const rule=el.closest?.('form')?.querySelector?.('[name=rule]');if(rule){rule.value=el.dataset.rule||'';rule.focus?.()}return Promise.resolve(true)}
  case 'evidence':return toggleEvidence(run)
  case 'review':return review(id,run,el.dataset.reviewed==null?undefined:el.dataset.reviewed==='1')
  case 'note':noteOpen.add(String(run));paint();return Promise.resolve(true)
  case 'noteCancel':noteOpen.delete(String(run));paint();return Promise.resolve(true)
  case 'followUp':{const r=runOf(id,run);if(!r)return Promise.resolve(false);tabs.set(String(id),'chat');paint();return Promise.resolve(followUp(botIdOf(id),r))}
  case 'locate':{const r=runOf(id,run);if(!r)return Promise.resolve(false);tabs.set(String(id),'chat');paint();return Promise.resolve(locate(botIdOf(id),r))}
  case 'allowRetry':return allowRetry(id,run)
  case 'schedGate':return toggleGate(id)
  case 'checkNow':return checkNow(id)
  case 'proposalStart':return proposalStart(id,el.dataset.schedule)
  case 'proposalDismiss':return proposalDismiss(id,el.dataset.schedule)
  case 'memoryRestore':return restoreMemory(id,el.dataset.at)
  case 'itemRun':return itemRun(id,el.dataset.item)
  case 'itemOption':return itemAnswer(id,el.dataset.item,el.dataset.answer)
  case 'itemAccept':return itemAccept(id,el.dataset.item)
  case 'itemClose':return itemClose(id,el.dataset.item)
  case 'itemReopen':return itemReopen(id,el.dataset.item)
  case 'itemPause':return itemPause(id,el.dataset.item,el.dataset.paused==='1')
  case 'itemPauseAll':return itemPauseAll(id,el.dataset.paused==='1')
  case 'itemEvents':return loadItemEvents(el.dataset.item)
  case 'watchScan':return watchScan(id)
  case 'watchCreate':return watchCreate(id,el.dataset.watchKey)
  case 'watchDismiss':return watchDismiss(id,el.dataset.watchKey)
  case 'lessonAccept':return lessonAccept(id,run)
  case 'lessonDismiss':return lessonDismiss(id,run)
  case 'itemEdit':return itemEdit(id,el.dataset.item)
  case 'itemEditCancel':return itemEditCancel(id)
  case 'itemPresetApply':return applyPreset(id,el,form)
  case 'tplSave':return tplSave(id,el,form)
  case 'tplRemove':return templatesRemove(id,el.dataset.tpl)
  case 'itemNotify':return notifySend(id,el)
  case 'notifyTest':return notifyTestRun(id)
  case 'notifyRemove':return notifyRemove(id)
  case 'reportDays':return reportDays(id,el.dataset.days)
  case 'quotaRetry':return quotaRetry(el.dataset.member??el.dataset.bid)
  case 'dispatchRun':return dispatchRun(id,el.dataset.item)
  case 'dispatchResume':return dispatchResume(id,el.dataset.item)
  case 'dispatchApprove':return dispatchApprove(id,el.dataset.item,el.dataset.package)
  case 'dispatchDeny':{
   // 内联拒绝：原因从同卡 [data-bot-deny] 里的输入框取（[name=reason] 兼容旧结构），按钮所在卡片上的包哈希与批准共用同一个。
   const card=el.closest?.('[data-bot-deny]')||el
   const field=card.querySelector?.('[name=reason]')||card.querySelector?.('[name=dispatchReason]')
   const reason=String(el.dataset.reason??field?.value??'').trim()
   if([...reason].length>BOT_DENY_REASON_MAX){showFormError(card,t('bot.dispatch.reasonTooLong'));return Promise.resolve(false)}
   return dispatchDeny(id,el.dataset.item,el.dataset.package,reason)
  }
  }
  return Promise.resolve()
 }
 function submit(form){
  const kind=form?.dataset?.botForm
  if(kind==='task')return submitTask(form)
  if(kind==='role')return submitRole(form)
  if(kind==='memory')return submitMemory(form)
  if(kind==='note')return submitNote(form)
  if(kind==='pageSchedule')return submitPageSchedule(form)
  if(kind==='itemAnswer')return submitItemAnswer(form)
  if(kind==='crewAnswer')return submitCrewAnswer(form)
  if(kind==='rules')return submitRules(form)
  if(kind==='dispatch')return submitDispatch(form)
  if(kind==='item')return submitItem(form)
  if(kind==='notify')return submitNotify(form)
  if(kind!=='schedule')return Promise.resolve(false)
  const val=n=>form.querySelector('[name='+n+']')
  return addSchedule(form.dataset.bid,{label:val('label')?.value,rule:val('rule')?.value,timezone:val('timezone')?.value,enabled:!!val('enabled')?.checked},form)
 }
 function mount(el){slot=el;if(el)el._botHtml=undefined;paint()}
 function unmount(){slot=null;syncPoll()}
 return {
  go:(id,tab)=>open(id).then(()=>setTab(id,tab)),load,reload,prefetch,loadAgents,paint,syncPoll,mount,unmount,click,submit,overview,setTab,tab:tabOf,loadTasks,loadItems,loadItemEvents,
  tasksOf:bid=>tasks.get(String(bid))||null,itemsOf:bid=>workItems.get(String(bid))||null,watchOf:bid=>watchState.get(String(bid))||null,runOf,
  view:bid=>({crewDiffs,templates:templatesOf(bid),busy,evidence,evidenceOpen,noteOpen,history:history.get(String(bid))||null,items:workItems.get(String(bid))||null,itemEvents,watch:watchState.get(String(bid))||null,tab:tabOf(bid),
   editor:itemEditorOf(bid)?.item??null,itemEditor:itemEditorOf(bid),notifyTest:notifyTest.get(String(bid))||null,notifyMessages,notifyOf:(b,i)=>itemNotifyMessage(b,i),report:reportOf(bid),
   seats:seatsView(),dispatch:dispatchList(bid),dispatchErrors,dispatchPending:dispatchPendingOf(bid)}),
  create:()=>editor(null),edit:id=>{const b=find(id);return b?editor(b):Promise.resolve(null)},
  pause,runNow,remove,open,runs,addSchedule,toggleSchedule,removeSchedule,ensureHistory,loadHistory,
  // 打开指定对话并切到它：侧栏「长期伙伴」入口依赖它，必须真的导出（botUi.openChat）。
  openChat,
  checkNow,proposalStart,proposalDismiss,restoreMemory,
  itemRun,itemAnswer,itemAccept,itemClose,itemReopen,itemPause,itemPauseAll,watchScan,watchCreate,watchDismiss,lessonAccept,lessonDismiss,
  quotaRetry,dispatchApprove,dispatchDeny,dispatchRun,dispatchResume,crewDetails,
  itemEdit,itemEditCancel,applyPreset,tplSave,templatesRemove,notifyTestRun,notifyRemove,notifySend,reportDays,reportToggle,
  templatesOf,itemEditorOf,reportOf,
  get bots(){return bots},get agents(){return models},get busy(){return busy},get polling(){return pollId!=null},
  get paints(){return paints},get lastVersion(){return lastVersion},invalidate,probe,paintKey,
 }
}
// 动态弹窗：同 id 已存在时返回 null，关闭后移除。
function botDialog(id){
 if($(id))return null
 const d=document.createElement('dialog')
 d.id=id
 document.body.append(d)
 d.addEventListener('close',()=>d.remove())
 return d
}
// 页内单行输入弹窗（替代原生 prompt）：resolve 输入文本，取消/Esc 为 null；无 DOM 时立即返回 null。
export function askPrompt(label,initial='',max=BOT_TPL_NAME_MAX){
 return new Promise(resolve=>{
  if(typeof document==='undefined'){resolve(null);return}
  const d=document.createElement('dialog')
  d.id='bot-prompt'
  d.className='bot-dialog bot-prompt-dialog'
  d.innerHTML='<form method="dialog"><h2>'+escape(label)+'</h2>'+
   '<input type="text" name="value" maxlength="'+Number(max||BOT_TPL_NAME_MAX)+'" value="'+escape(initial)+'" autocomplete="off">'+
   '<footer><button value="cancel" type="submit">'+escape(t('common.cancel'))+'</button><button value="ok" type="submit" class="primary">'+escape(t('common.save'))+'</button></footer></form>'
  d.addEventListener('close',()=>{const v=d.returnValue==='ok'?String(d.querySelector('[name=value]')?.value??''):null;d.remove();resolve(v)},{once:true})
  document.body.append(d)
  d.showModal?.()
  const inp=d.querySelector?.('[name=value]')
  inp?.focus?.()
  try{inp?.select?.()}catch{}
 })
}
// 只在内容变化时替换节点，避免反复重建抢走焦点。
function swapBotNode(el,html){
 if(!el||el._botHtml===html)return
 const tpl=document.createElement('template')
 tpl.innerHTML=html
 const next=tpl.content.firstElementChild
 if(!next)return
 next._botHtml=html
 el.replaceWith(next)
}
function renderBotViews(){
 if(typeof document==='undefined')return
 const activeId=state.thread?.kind==='bot'?state.thread.id:null
 const nav=document.querySelector('[data-bot-nav]')
 if(nav)swapBotNode(nav,botNavHtml(botUi.bots,activeId))
 if(activeId==null)return
 // Bot 单页可见：原地重绘整页（保留表单草稿、输入框与滚动位置），再补回会话操作。
 const pageEl=document.querySelector('.bot-page')
 if(pageEl&&pageEl.isConnected!==false){
  const data=botUi.tasksOf(activeId)||{},v=botUi.view(activeId),tab=botUi.tab(activeId)
  if(tab==='settings'&&!v.history)botUi.ensureHistory(activeId)
  const html=botPageHtml(state,tab,data,{bots:botUi.bots,busy:botUi.busy,evidence:v.evidence,evidenceOpen:v.evidenceOpen,noteOpen:v.noteOpen,crewDiffs:v.crewDiffs,history:v.history,items:v.items,itemEvents:v.itemEvents,watch:v.watch,templates:v.templates,editor:v.editor,itemEditor:v.itemEditor,notifyTest:v.notifyTest,notifyMessages:v.notifyMessages,report:v.report,seats:v.seats,dispatch:v.dispatch,dispatchErrors:v.dispatchErrors})
  if(pageEl._botHtml!==html){
   // 整页是同一个 .bot-page 节点：先存表单/草稿/滚动，再用新节点替换外层，避免嵌套重复。
   const snap=botSaveForms(pageEl)
   const tpl=document.createElement('template')
   tpl.innerHTML=html
   const next=tpl.content.firstElementChild
   if(next){
    next._botHtml=html
    pageEl.replaceWith(next)
    botLoadForms(next,snap)
    if($('draft'))updateComposer()
    decorateRuns()
   }
  }
  return
 }
 swapBotNode(document.querySelector('.bot-head'),botHeaderHtml(state,botUi.bots,botUi.busy))
}
// 任务卡“打开对话/继续追问”定位到运行开始后的消息：优先结束时间内的最后一条助手消息，否则该时间后的第一条。
function botRunMessage(run){
 const list=state.messages||[],start=Number(run?.started)||0,end=Number(run?.ended)||Date.now()
 const after=list.filter(m=>m.role!=='pending'&&Number(m.created)>=start)
 const inside=after.filter(m=>Number(m.created)<=end&&m.role!=='user')
 return inside.length?inside[inside.length-1]:after[0]||null
}
function botScrollToRun(run){
 const log=$('log');if(!log)return
 const m=botRunMessage(run)
 if(!m){log.scrollTop=log.scrollHeight;return}
 const centered=focusMessage(m.id,{center:true})
 if(!centered){log.scrollTop=log.scrollHeight;return}
 const el=log.querySelector('[data-msg="'+escape(m.id)+'"]')
 el?.classList?.add?.('bot-locate')
 setTimeout(()=>el?.classList?.remove?.('bot-locate'),1600)
}
function botFollowText(run){
 return [botRunTitle(run),oneLine(run?.summary||'',300)].filter(Boolean).map(x=>'> '+String(x).replace(/\s+/g,' ').trim()).join('\n')+'\n'
}
let botFocusId
const botUi=botActions({
 pickDir:pickFolder,
 rpc,tell,ask:askConfirm,dialog:botDialog,render:renderBotViews,
 pageBot:()=>state.thread?.kind==='bot'?state.thread.id:null,
 locate:async(bid,run)=>{await refresh(undefined,false,bid);botScrollToRun(run)},
 followUp:async(bid,run)=>{
  await refresh(undefined,false,bid)
  const d=$('draft');if(!d)return
  const text=botFollowText(run)
  d.value=text;d.focus?.();try{d.setSelectionRange?.(text.length,text.length)}catch{}
  const msg=payload('draft',{text})
  draftSave=draftSave.then(()=>rpc(msg)).catch(fail)
 },
 access:bid=>{const th=state.thread;return th?.kind==='bot'&&String(th.id)===String(bid)?th.access||null:null},
 synced:()=>pullBotMessages().catch(()=>{}),
 onTab:async(bid,tab)=>{
  if(state.thread?.kind!=='bot'||String(state.thread.id)!==String(bid))return
  if(tab==='chat')await refresh(undefined,false,bid)
  else await botUi.reload()
 },
 refresh:async(id,{deleted}={})=>{
  const th=state.thread
  if(activeKb||!th)return
  const same=String(th.id)===String(id)
  if(th.kind!=='bot'&&!same)return
  await refresh(state.current?.id,true,deleted&&same?undefined:th.id)
 },
 openChat:async id=>{
  if($('settings').open)closeSettings()
  await draftSave
  activeKb=null
  const isCmp=companionUi.info?.chat!=null&&String(id)===String(companionUi.info.chat)
  section=isCmp?'companion':'conversations';view='standalone';mode='chat';q='';composing=false
  await refresh(null,false,id)
  if(state.thread?.kind==='bot')await botUi.reload()
 },
 openSettings:id=>{botFocusId=id;openSettings('bot')},
 active:()=>document.visibilityState==='visible'&&(!!$('bot-overview')?.open||(!!$('settings')?.open&&settingsTab==='bot'&&!!$('bot-settings'))),
})
async function loadBotSettings(){
 const slot=$('bot-settings')
 if(!slot)return
 const focus=botFocusId
 botFocusId=undefined
 botUi.mount(slot)
 // 助手检测较慢，不挡住 Bot 列表；检测完再补上名称。
 botUi.loadAgents().then(()=>{if(slot.isConnected)botUi.paint()}).catch(()=>{})
 await botUi.reload()
 if(!slot.isConnected)return
 botUi.paint()
 if(focus!=null)[...slot.querySelectorAll('.bot-card')].find(c=>c.dataset.botCard===String(focus))?.scrollIntoView?.({block:'nearest'})
}
// ===== 桌面操控（v0.11，契约见 docs/design/v0.11.md）=====
const DESKTOP_MODE_KEYS=['off','ask','read','control']
const DESKTOP_RISK_KEYS=['guard','ask','allow']
const DESKTOP_IMAGE_KEYS=['off','redacted','full']
const desktopModeOptions=()=>DESKTOP_MODE_KEYS.map(v=>[v,t('desktop.mode.'+v)])
const desktopRiskOptions=()=>DESKTOP_RISK_KEYS.map(v=>[v,t('desktop.risk.'+v)])
const desktopImageOptions=()=>DESKTOP_IMAGE_KEYS.map(v=>[v,t('desktop.image.'+v)])
const desktopOpLabel=op=>{const k='desktop.op.'+op,v=t(k);return v===k?op:v}
const desktopDecisionLabel=d=>{const k='desktop.decision.'+d,v=t(k);return v===k?d:v}
const desktopRiskLabel=r=>{const k='desktop.riskTag.'+r,v=t(k);return v===k?r:v}
const fmtFull=ms=>new Date(ms).toLocaleString(localeTag(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})
function rememberDesktop(id){
 desktopHandled.add(id)
 if(desktopHandled.size>500)desktopHandled.delete(desktopHandled.values().next().value)
}
function desktopMarkUnavailable(e){
 desktopAvailable=false;desktopState=null;desktopError=e?.message||String(e||'')
 updateDesktopBar();syncDesktopPolling()
}
// 只有「未知 op」类错误才整体降级；其他错误（校验、网络）仅提示，保留界面。
async function desktopCall(op,args={}){
 try{return await rpc({op,...args})}
 catch(e){if(isUnknownOp(e))desktopMarkUnavailable(e);throw e}
}
async function loadDesktop(){
 const ticket=++desktopTicket
 try{
  const r=await rpc({op:'desktopState',chat:state.thread?.id})
  if(ticket!==desktopTicket)return
  desktopState=r;desktopAvailable=true;desktopError=''
  syncCloseAction()
 }catch(e){
  if(ticket!==desktopTicket)return
  desktopMarkUnavailable(e)
  return
 }
 updateDesktopBar()
 syncDesktopPolling()
 maybeOnboard()
}
export function desktopBarHtml(d=desktopState,hasThread=!!state.thread){
 if(!d||(d.mode==='off'&&!d.stopped))return ''
 if(d.stopped){
  const label=d.stoppedBy==='esc'?t('desktop.barReclaimed'):t('desktop.barStopped')
  return '<div class="desktop-bar stopped" role="status">'+icon('lock')+'<span>'+escape(label)+'</span>'+btn('desktopResume',t('desktop.barResume'),'','small','',t('desktop.barResumeHint'))+'</div>'
 }
 if(!hasThread)return ''
 if(d.level==='read'||d.level==='control'){
  const escNote=d.operating&&d.esc?.supported?(d.esc.available?' · '+t('desktop.barEscHint'):' · '+t('desktop.barEscUnavailable')):''
  return '<div class="desktop-bar" role="status" aria-live="polite" title="'+escape(t('desktop.barBgTitle'))+'">'+icon('lock')+'<span>'+escape(t('desktop.barActive',{level:t('desktop.level.'+d.level)})+escNote)+'</span>'+btn('desktopStop',t('desktop.barStop'),'','small','',t('desktop.barStopHint'))+btn('chatPerm',t('desktop.barPerms'),'','small','',t('permChat.hint'))+'</div>'
 }
 // 没开启就不占地方；需要时从对话的“更多”菜单里开启。
 return ''
}
export function desktopHandoffHtml(d=desktopState){
 const h=d&&!d.stopped?d.handoff:null
 if(!h)return ''
 const win=String(h.windowTitle||'').trim()||t('desktop.handoffWindowFallback')
 const rk='desktop.handoffReason.'+String(h.reason||'')
 const reason=t(rk)===rk?String(h.reason||''):t(rk)
 return '<div class="desktop-handoff" role="status" aria-live="polite"><div><strong>'+escape(t('desktop.handoffTitle'))+'</strong><p>'+escape(t('desktop.handoffBody',{window:win,reason}))+'</p></div>'+btn('desktopContinue',t('desktop.handoffContinue'),'','primary small','',t('desktop.handoffContinueHint'))+'</div>'
}
function desktopBar(){
 return desktopAvailable?desktopBarHtml(desktopState,!!state.thread):''
}
function updateDesktopBar(){
 paintPermChip()
 if($('desktop-slot'))$('desktop-slot').innerHTML=desktopBar()
 if($('desktop-handoff'))$('desktop-handoff').innerHTML=desktopAvailable?desktopHandoffHtml(desktopState):''
}
function renderGlobalBars(){
 updateDesktopBar()
}
// 桌面状态与待确认轮询：待确认、操作进行中、暂停待人工或对话回复中都同步最新状态；页面隐藏时暂停。
function syncDesktopPolling(){
 clearTimeout(desktopPollTimer);desktopPollTimer=null
 const d=desktopState
 if(!desktopAvailable||!d||d.mode==='off'||!state.thread||document.hidden)return
 const needPoll=!d.stopped&&(d.risk==='ask'||d.operating||d.handoff||(d.level==='control'||d.level==='read')&&pending())
 if(!needPoll)return
 desktopPollTimer=setTimeout(pollDesktopPending,d.operating?800:1500)
}
async function pollDesktopPending(){
 const chat=state.thread?.id
 if(chat==null||!desktopAvailable||!desktopState)return
 try{
  const st=await rpc({op:'desktopState',chat})
  if(state.thread?.id!==chat)return
  const prevStopped=desktopState.stopped
  desktopState=st
  updateDesktopBar()
  if(st.stopped&&!prevStopped){desktopQueue=[];desktopShownId=null;if($('desktop-confirm')?.open)$('desktop-confirm').close()}
  if(!st.stopped&&st.risk==='ask'){
   const r=await rpc({op:'desktopPending',chat})
   if(state.thread?.id!==chat||desktopState?.stopped)return
   const items=(r.items||[]).filter(x=>!desktopHandled.has(x.id)&&x.id!==desktopShownId&&!desktopQueue.some(y=>y.id===x.id)).sort((a,b)=>(a.createdAt||0)-(b.createdAt||0))
   desktopQueue.push(...items)
   showDesktopConfirm()
  }
 }catch(e){
  if(isUnknownOp(e))desktopMarkUnavailable(e)
 }finally{syncDesktopPolling()}
}
function showDesktopConfirm(){
 const d=$('desktop-confirm')
 if(d.open||!desktopQueue.length)return
 const item=desktopQueue.shift()
 desktopShownId=item.id
 const summaryText=item.summary?localize(item.summary):desktopOpLabel(item.op)
 const detailText=item.detail?(item.op==='type'?item.detail:localize(item.detail)):''
 d.innerHTML='<div class="desktop-body"><header><h2>'+escape(t('desktop.confirmTitle'))+'</h2>'+btn('desktopConfirmClose','','close','small','',t('desktop.confirmCloseHint'))+'</header>'+
  '<p class="desktop-summary">'+escape(summaryText)+'</p>'+
  '<small>'+escape(desktopOpLabel(item.op))+(item.windowTitle?escape(t('desktop.confirmWindow',{title:item.windowTitle})):'')+'</small>'+
  (detailText?'<p class="desktop-detail">'+escape(detailText)+'</p>':'')+
  (item.textPreview?'<pre class="desktop-preview" tabindex="0" aria-label="'+escape(t('desktop.confirmPreviewLabel'))+'">'+escape(item.textPreview)+'</pre>':'')+
  '<small class="desktop-note">'+escape(t('desktop.confirmTimeout'))+'</small>'+
  '<footer>'+btn('desktopConfirmDeny',t('desktop.confirmDeny'),'','','',t('desktop.confirmDenyHint'))+btn('desktopConfirmAllow',t('desktop.confirmAllow'),'','primary','',t('desktop.confirmAllowHint'))+'</footer></div>'
 d.showModal()
}
async function decideDesktopConfirm(allow){
 const id=desktopShownId
 desktopShownId=null
 $('desktop-confirm').close()
 if(id!=null){
  rememberDesktop(id)
  try{await rpc({op:'desktopDecide',id,allow})}
  catch(e){fail(e)}
 }
 showDesktopConfirm()
}
// Esc/× 关闭不代替用户拒绝：该条仍由后端 60 秒超时取消；记住 id 避免反复弹出。
function dismissDesktopConfirm(){
 if(desktopShownId!=null)rememberDesktop(desktopShownId)
 desktopShownId=null
 $('desktop-confirm').close()
 showDesktopConfirm()
}
export function anyDialogOpen(){return ['dialog','settings','caps-dialog','ops-dialog','optimize-dialog','desktop-confirm','confirm-dialog','desktop-onboard','summary-dialog','backup-dialog','backup-result','bot-overview','bot-edit','bot-runs','chat-search','lang-choice'].some(id=>$(id)?.open)}
let langPromptShown=false
export function langChoiceHtml(selected){
 const lang=selected==='zh'?'zh':'en'
 return '<form><header><h2 id="lang-choice-title">'+escape(t('lang.title'))+'</h2></header><fieldset class="lang-options"><legend>'+escape(t('lang.title'))+'</legend>'+
  ['zh','en'].map(id=>'<label><input type="radio" name="lang" value="'+id+'"'+(lang===id?' checked':'')+'><span lang="'+id+'">'+escape(t('lang.'+id))+'</span></label>').join('')+
  '</fieldset><small id="lang-choice-error" class="danger" role="alert"></small><footer><button type="submit" class="primary">'+escape(t('lang.continue'))+'</button></footer></form>'
}
function maybeChooseLanguage(){
 if(state.settings?.langChosen!==false||langPromptShown||anyDialogOpen())return
 const d=document.createElement('dialog')
 d.id='lang-choice'
 d.setAttribute('aria-labelledby','lang-choice-title')
 d.setAttribute('closedby','none')
 d.innerHTML=langChoiceHtml(globalThis.navigator?.language?.toLowerCase().startsWith('zh')?'zh':'en')
 d.addEventListener('cancel',e=>e.preventDefault())
 d.addEventListener('submit',async e=>{
  e.preventDefault()
  const form=d.querySelector('form'),controls=[...form.querySelectorAll('input,button')]
  if(controls.some(el=>el.disabled))return
  const lang=form.querySelector('input:checked').value
  controls.forEach(el=>el.disabled=true)
  $('lang-choice-error').textContent=''
  try{
   const result=await rpc({op:'setLang',lang})
   setLangValue(result?.settings?.lang??lang)
   applyDocumentLang()
   syncTrayLabels()
   state.settings.lang=getLang()
   state.settings.langChosen=true
   rerenderCurrentView()
   d.close()
   maybeOnboard()
   introManaged().catch(fail)
  }catch(e){$('lang-choice-error').textContent=t('lang.error')}
  finally{controls.forEach(el=>el.disabled=false)}
 })
 document.body.appendChild(d)
 d.showModal()
 langPromptShown=true
}
function maybeOnboard(){
 if(state.settings?.langChosen===false){maybeChooseLanguage();return}
}
function maybeOnboardFirstUse(){
 if(state.settings?.langChosen===false){maybeChooseLanguage();return}
 if(onboardAuto||!desktopAvailable||!desktopState||desktopState.onboarded!==false)return
 if($('desktop-onboard')?.open)return
 onboardAuto=true
 openOnboard()
}
function onboardHtml(){
 const d=desktopState||{mode:'ask',level:null}
 const step=onboardStep
 let body=''
 if(step===0)body='<p>'+escape(t('desktop.onboard.step0Body'))+'</p>'
 if(step===1)body='<ul class="desktop-cards">'+[1,2,3,4,5,6,7].map(i=>'<li>'+escape(t('desktop.onboard.card'+i))+'</li>').join('')+'</ul>'
 if(step===2)body='<label>'+escape(t('desktop.onboard.initialMode'))+'<select id="onboard-mode">'+desktopModeOptions().map(([v,l])=>'<option value="'+v+'"'+(d.mode===v?' selected':'')+'>'+escape(l)+'</option>').join('')+'</select></label>'+
  (state.thread?'<label>'+escape(t('desktop.onboard.chatGrant',{title:localizeChatTitle(state.thread.title)}))+'<select id="onboard-grant"><option value=""'+(!d.level?' selected':'')+'>'+escape(t('desktop.level.none'))+'</option><option value="read"'+(d.level==='read'?' selected':'')+'>'+escape(t('desktop.level.read'))+'</option><option value="control"'+(d.level==='control'?' selected':'')+'>'+escape(t('desktop.level.control'))+'</option></select></label>':'<small class="desktop-note">'+escape(t('desktop.onboard.noChatNote'))+'</small>')+
  ''
 if(step===3)body='<p>'+escape(t('desktop.onboard.step3Body'))+'</p>'
 return '<div class="desktop-body"><header><h2>'+escape(t('desktop.onboard.title'+step))+'</h2>'+btn('onboardClose','','close','small','',t('desktop.onboard.closeHint'))+'</header>'+
  '<div class="desktop-steps" aria-hidden="true">'+[0,1,2,3].map(i=>'<i class="'+(i===step?'on':'')+'"></i>').join('')+'</div>'+
  '<small>'+escape(t('desktop.onboard.stepCounter',{current:step+1}))+'</small>'+body+
  '<footer>'+btn('onboardClose',t('desktop.onboard.skip'),'','','',t('desktop.onboard.skipHint'))+(step>0?btn('onboardPrev',t('desktop.onboard.prev')):'')+(step<3?btn('onboardNext',t('desktop.onboard.next'),'','primary'):btn('onboardFinish',t('desktop.onboard.finish'),'','primary'))+'</footer></div>'
}
function openOnboard(){
 const d=$('desktop-onboard')
 if(d.open)return
 onboardStep=0
 d.innerHTML=onboardHtml()
 d.showModal()
}
function renderOnboard(){const d=$('desktop-onboard');if(d.open)d.innerHTML=onboardHtml()}
async function finishOnboard(){
 try{await rpc({op:'desktopSetPref',onboarded:true});if(desktopState)desktopState.onboarded=true}
 catch(e){fail(e)}
 $('desktop-onboard').close()
}
function syncCloseAction(){
 const action=desktopState?.closeAction==='quit'?'quit':'minimize'
 if(desktop&&window.__TAURI__?.core?.invoke)window.__TAURI__.core.invoke('set_close_action',{action}).catch(()=>{})
 syncTrayLabels()
}
// 托盘菜单跟随界面语言。
function syncTrayLabels(){
 if(desktop&&window.__TAURI__?.core?.invoke)window.__TAURI__.core.invoke('set_tray_labels',{open:t('desktop.tray.open'),quit:t('desktop.tray.quit')}).catch(()=>{})
}
async function setDesktopPref(patch){
 try{
  const r=await desktopCall('desktopSetPref',patch)
  if(desktopState)Object.assign(desktopState,r)
  if(patch.mode&&$('desktop-mode'))$('desktop-mode').value=r.mode
  if(patch.drive&&$('desktop-drive'))$('desktop-drive').value=r.drive==='on'?'on':'off'
  if(patch.closeAction!==undefined)syncCloseAction()
  updateDesktopBar();syncDesktopPolling()
  if(patch.mode&&patch.mode!=='off')maybeOnboardFirstUse()
  return true
 }catch(e){fail(e);return false}
}
async function grantDesktop(value){
 if(!state.thread)return tell(t('desktop.needChatForGrant'))
 try{
  await desktopCall('desktopGrant',{chat:state.thread.id,level:value||null})
  await loadDesktop()
  if(value==='read'||value==='control')maybeOnboardFirstUse()
 }catch(e){fail(e)}
 if($('onboard-grant'))$('onboard-grant').value=desktopState?.level||''
}
function desktopProfilesHtml(){
 return desktopNames.map((n,i)=>'<li><span>'+escape(n)+'</span><code>{{'+escape(n)+'}}</code>'+btn('desktopProfileDelete',t('common.delete'),'','small danger',i,t('desktop.profileDeleteHint',{name:n}))+'</li>').join('')||'<li class="empty">'+escape(t('desktop.profileEmpty'))+'</li>'
}
// 接管输入开关：关闭时后台只用界面树与窗口消息；开启后才会真实移动鼠标、发送按键并抢占前台。
export function desktopDriveSettingsHtml(drive){
 const cur=drive==='on'?'on':'off'
 const opts=[['off',t('desktop.drive.off')],['on',t('desktop.drive.on')]]
  .map(([v,l])=>'<option value="'+v+'"'+(cur===v?' selected':'')+'>'+escape(l)+'</option>').join('')
 return '<label>'+tip('desktop.driveLabel','desktop.driveNote')+'<select id="desktop-drive">'+opts+'</select></label>'+
  '<small class="desktop-warn"'+(cur==='on'?'':' hidden')+'>'+escape(t('desktop.driveWarn'))+'</small>'
}
function desktopPanelHtml(){
 if(!desktopAvailable){
  const reason=desktopError?t('desktop.unavailableReason',{reason:localize(desktopError)}):''
  return '<div class="desktop-unavailable" role="alert">'+escape(t('desktop.unavailable',{reason}))+'</div>'
 }
 const d=desktopState||{},caps=d.capabilities||{}
 const cap=v=>v?t('desktop.capAvailable'):t('desktop.capUnavailable')
 const opts=(entries,cur)=>entries.map(([v,l])=>'<option value="'+v+'"'+(cur===v?' selected':'')+'>'+escape(l)+'</option>').join('')
 return '<div class="desktop-section"><label>'+tip('desktop.masterSwitch','desktop.masterNote2')+'<select id="desktop-mode">'+opts(desktopModeOptions(),d.mode)+'</select></label>'+
  '<div class="group">'+btn('desktopOnboard',t('desktop.reopenOnboard'),'','small','',t('desktop.reopenOnboardHint'))+'</div></div>'+
  '<div class="desktop-section"><label>'+tip('desktop.riskLabel','desktop.riskNote')+'<select id="desktop-risk">'+opts(desktopRiskOptions(),d.risk)+'</select></label>'+
  '</div>'+
  '<div class="desktop-section"><label>'+tip('desktop.imageLabel','desktop.imageNote')+'<select id="desktop-image">'+opts(desktopImageOptions(),d.image)+'</select></label>'+
  '<small class="desktop-warn" id="desktop-full-warn"'+(d.image==='full'?'':' hidden')+'>'+escape(t('desktop.fullWarn'))+'</small></div>'+
  '<div class="desktop-section">'+desktopDriveSettingsHtml(d.drive)+'</div>'+
  (desktop&&!inApp?'':'<div class="desktop-section"><label>'+tip('desktop.closeLabel','desktop.closeNote')+'<select id="close-action">'+opts([['minimize',t('desktop.close.minimize')],['quit',t('desktop.close.quit')]],d.closeAction==='quit'?'quit':'minimize')+'</select></label>'+
  '</div>')+
  '<div class="desktop-section"><h3>'+escape(t('desktop.capHeading'))+'</h3><small>'+escape(t('desktop.capSummary',{platform:d.platform||t('common.unknown'),read:cap(caps.read),control:cap(caps.control),tree:cap(caps.tree)}))+'</small>'+
  (caps.details?.length?'<ul class="desktop-details">'+caps.details.map(x=>'<li>'+escape(localize(x))+'</li>').join('')+'</ul>':'')+'</div>'+
  '<div class="desktop-section"><h3>'+tip('desktop.profileHeading','desktop.profileNote')+'</h3>'+
  '<ul class="desktop-profiles" id="desktop-profiles">'+desktopProfilesHtml()+'</ul>'+
  '<div class="desktop-profile-form"><label>'+escape(t('desktop.profileNameLabel'))+'<input id="dp-name" maxlength="40" autocomplete="off" placeholder="'+escape(t('desktop.profileNamePlaceholder'))+'"></label><label>'+escape(t('desktop.profileValueLabel'))+'<input id="dp-value" type="password" maxlength="2000" autocomplete="new-password"></label>'+
  btn('desktopProfileToggle',t('common.show'),'','small','',t('desktop.profileToggleHint'))+btn('desktopProfileAdd',t('desktop.profileAdd'),'','primary small','',t('desktop.profileAddHint'))+'</div></div>'+
  '<div class="desktop-section"><h3>'+escape(t('desktop.auditHeading'))+'</h3><div class="group">'+btn('desktopAuditRefresh',t('common.refresh'),'','small')+btn('desktopAuditClear',t('desktop.auditClear'),'','small danger')+'</div>'+
  '<ul class="desktop-audit" id="desktop-audit"><li class="empty">'+escape(t('desktop.auditLoading'))+'</li></ul></div>'
}
async function loadDesktopPanel(slot){
 await loadDesktop()
 if(!slot.isConnected)return
 slot.innerHTML=desktopPanelHtml()
 if(!desktopAvailable)return
 try{
  const r=await desktopCall('desktopProfileList')
  desktopNames=r.names||[]
  const ul=$('desktop-profiles');if(ul)ul.innerHTML=desktopProfilesHtml()
 }catch(e){fail(e)}
 await renderDesktopAudit()
}
async function renderDesktopAudit(){
 if(!$('desktop-audit'))return
 try{
  const r=await desktopCall('desktopAudit',{limit:50})
  const ul=$('desktop-audit');if(!ul)return
  ul.innerHTML=(r.items||[]).map(a=>{
   const rawDetail=String(a.detail||'')
   const isTypedPreview=a.op==='type'&&(a.decision==='allowed'||a.decision==='confirmed')
   const detail=rawDetail?(isTypedPreview?rawDetail:localize(rawDetail)):''
   return '<li><div class="row"><time>'+escape(fmtFull(a.ts))+'</time><b class="risk-'+escape(a.risk)+'">'+escape(desktopRiskLabel(a.risk))+'</b><span>'+escape(desktopOpLabel(a.op))+'</span><span class="target" title="'+escape(a.target||'')+'">'+escape(a.target||'')+'</span><b class="decision-'+escape(a.decision)+'">'+escape(desktopDecisionLabel(a.decision))+'</b></div>'+
    (detail?'<small title="'+escape(detail)+'">'+escape(detail.slice(0,80))+(detail.length>80?'…':'')+'</small>':'')+'</li>'
  }).join('')||'<li class="empty">'+escape(t('desktop.auditEmpty'))+'</li>'
 }catch(e){
  const ul=$('desktop-audit');if(ul)ul.innerHTML='<li class="empty">'+escape(t('desktop.auditUnavailable'))+'</li>'
  if(!isUnknownOp(e))fail(e)
 }
}
// 页内二次确认（替代原生 confirm）：独立 <dialog>，可叠在其他弹窗之上；Esc/取消返回 false。
function askConfirm(title,message,ok=t('common.confirm'),html=''){
 return new Promise(resolve=>{
  const d=$('confirm-dialog')
  if(d.open){resolve(false);return}
  d.innerHTML='<form method="dialog"><header><h2>'+escape(title)+'</h2></header>'+(html?'<div class="confirm-message">'+html+'</div>':'<p class="confirm-message">'+escape(message)+'</p>')+'<footer><button value="cancel" type="submit">'+escape(t('common.cancel'))+'</button><button value="ok" type="submit" class="primary">'+escape(ok)+'</button></footer></form>'
  d.returnValue=''
  d.addEventListener('close',()=>resolve(d.returnValue==='ok'),{once:true})
  d.showModal()
 })
}
function exportDialog(target){
 modal(t('chat.exportTitle'),choice(t('chat.exportFormat'),'format',['Markdown (.md)','JSON (.json)'],0)+'<small>'+escape(t('chat.exportNote'))+(inApp?escape(t('chat.exportDesktopNote')):'')+'</small>',
  async v=>exportChat(v.format==='1',await rpc({op:'chatSnapshot',...target})),t('common.export'))
}
async function exportChat(json,{thread:th,messages:msgs}){
 const filename='Pharness-'+th.id+(json?'.json':'.md')
 const content=json?JSON.stringify({version:1,title:th.title,messages:msgs},null,2):
   '# '+th.title.replace(/[\r\n]/g,' ')+'\n\n'+msgs.map(m=>'## '+(m.role==='user'?t('chat.role.user'):assistantLabel(m.role))+' · '+new Date(m.created).toISOString()+'\n\n'+m.body+'\n').join('\n')
 if(inApp){
   const saved=await window.__TAURI__.core.invoke('export_chat',{filename,content})
   if(saved)tell(t('chat.exportSaved',{path:saved}))
   return
 }
 const a=document.createElement('a')
 a.download=filename
 a.href=URL.createObjectURL(new Blob([content],{type:json?'application/json':'text/markdown;charset=utf-8'}))
 a.click()
 setTimeout(()=>URL.revokeObjectURL(a.href),3000)
}
// prefs.view owns the scope. Only the page and filter are specific to this window.
export function restoreView({view,current,standaloneChats},saved){
 // With no standalone chat there is no id for the existing open operation.
 const emptySolo=saved?.scope==='standalone'&&saved.project===current?.id&&!standaloneChats?.length
 // 旧版本保存的 mode:'archive' 或其它无效值一律回到对话列表；归档对话已移到设置。
 if(view==='standalone'||emptySolo)return {scope:'standalone',section:'conversations',mode:'chat'}
 if(saved?.scope==='project'&&saved.project===current?.id&&saved.mode!=null&&saved.mode!=='board'){
  return {scope:'project',section:saved.section==='conversations'?'conversations':'projects',mode:'chat'}
 }
 return {scope:'project',section:'projects',mode:'chat'}
}
// In either workspace the entire track toggles. Elsewhere both destinations are direct links.
const SHOW_KNOWLEDGE=false
export function navigationHtml(current){
 const sides=[['conversations',t('nav.chatsShort'),'chat'],['projects',t('nav.project'),'folder']]
 const selected=sides.findIndex(([key])=>key===current)
 const labels=sides.map(([key,label,glyph])=>{
  const content=icon(glyph)+'<span>'+escape(label)+'</span>'
  if(selected<0)return '<button type="button" class="nav" data-go="'+key+'" aria-label="'+escape(label)+'" title="'+escape(label)+'">'+content+'</button>'
  return '<span class="nav'+(key===current?' on':'')+'" aria-hidden="true">'+content+'</span>'
 }).join('')
 const extra=SHOW_KNOWLEDGE?btn('knowledge',t('nav.resources'),'book',current==='knowledge'?'nav on':'nav'):''
 if(selected<0)return '<nav><div class="workspace-switch">'+labels+'</div>'+extra+'</nav>'
 const [target,label]=sides[1-selected]
 return '<nav><button type="button" class="workspace-switch" role="switch" aria-checked="'+(selected===1)+'" aria-label="'+escape(t('nav.projectMode'))+'" title="'+escape(t('nav.switchTo',{label}))+'" data-go="'+target+'">'+labels+'</button>'+extra+'</nav>'
}
function sidebarActionHtml(go,label,ico){
 const text=escape(label)
 return '<button type="button" data-go="'+go+'" class="settings-gear" aria-haspopup="dialog" title="'+text+'" aria-label="'+text+'">'+icon(ico)+'<span>'+text+'</span></button>'
}
// 侧栏左下角的设置按钮：齿轮加文字，悬浮提示与无障碍名称为「设置」。
export function settingsButtonHtml(){
 return sidebarActionHtml('settings',t('nav.settings'),'gear')
}
// 连接器入口：侧栏底部一个图标按钮，点开才展开面板，平时不占地方。
// ===== 长期伙伴 Aevra：侧栏顶置微状态卡（流动亮点+呼吸感）+ 对话顶部只读概览条 =====
const COMPANION_DEFAULT_NAME='Aevra'
const companionUi={info:{chat:null,name:COMPANION_DEFAULT_NAME,unseen:0,indexed:0,loading:true,error:false}}
export function companionNameOf(info=companionUi.info){
 const n=String(info?.name??'').trim()
 return n||COMPANION_DEFAULT_NAME
}
export function isCompanionThread(st=state,info=companionUi.info){
 return st?.thread?.id!=null&&info?.chat!=null&&String(st.thread.id)===String(info.chat)
}
export function companionReportsHtml(reports=[]){
 const items=reports.length?reports.map(r=>'<article><h3>'+escape(r.title)+'</h3><p>'+escape(r.body==='quota'?t('companion.quota'):r.body)+'</p><small>'+escape(fmt(r.at))+'</small></article>').join('')
  :'<p class="cn-empty">'+escape(t('companion.none'))+'</p>'
 return '<div class="cmp-list">'+items+'</div>'
}
// 主 Agent 的标志：同一颗在侧栏与它的对话页使用，颜色与流光一致。
const AEVRA_MARK='<svg class="aevra-mark" viewBox="0 0 32 32"><defs><linearGradient id="aevra-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5B63F0"/><stop offset=".55" stop-color="#3E9BEF"/><stop offset="1" stop-color="#A07BF5"/></linearGradient></defs><circle cx="16" cy="16" r="16" fill="url(#aevra-g)" stroke="none"/><path d="M10 22.200 16 9.600l6 12.600" stroke="#fff" stroke-width="2.800"/><circle cx="16" cy="19.500" r="1.900" fill="#fff" stroke="none"/></svg>'
const BRAND_MARK='<svg viewBox="0 0 32 32" aria-hidden="true"><path fill="#fff" stroke="none" fill-rule="evenodd" d="M12.300 7.500h7.200c3.700 0 5.700 2.100 5.100 5.500-.6 3.500-3.300 5.600-7.100 5.600h-3.200l-1 5.900H9.300zM15.200 11l-.8 4.300h2.800c1.800 0 3-.8 3.200-2.300.3-1.300-.5-2-2-2z"/></svg>'
export function companionButtonHtml(info=companionUi.info,st=state){
 const name=companionNameOf(info),label=escape(t('companion.title'))
 const n=Math.max(0,Number(info?.unseen||0)),active=isCompanionThread(st,info)
 const sub=info?.error?t('companion.statusUnavailable'):info?.loading?t('companion.statusLoading'):n?t('companion.statusUnseen',{n}):''
 return '<div class="aevra-card" data-unseen="'+(n>0)+'" data-active="'+active+'">'+
  '<span class="aevra-rim" aria-hidden="true"></span>'+
  '<div class="aevra-inner">'+
   '<button type="button" data-go="companion" class="aevra-main"'+(active?' aria-current="page"':'')+' title="'+escape(name)+' — '+label+'" aria-label="'+escape(name)+' — '+label+'">'+
    '<span class="aevra-orb" aria-hidden="true">'+AEVRA_MARK+'<i class="aevra-dot"></i></span>'+
    '<span class="aevra-meta"><span class="aevra-name">'+escape(name)+'</span>'+(sub?'<span class="aevra-sub">'+escape(sub)+'</span>':'')+'</span>'+
   '</button>'+
   (n?'<span class="aevra-side"><span class="cmp-badge">'+n+'</span></span>':'')+
  '</div></div>'
}
export function companionOverviewHtml(info=companionUi.info){
 const name=companionNameOf(info)
 const unseen=Math.max(0,Number(info?.unseen||0))
 return '<div class="aevra-overview" role="region" aria-label="'+escape(name)+' — '+escape(t('companion.title'))+'">'+
  '<span class="aevra-ov-id"><span class="aevra-ov-orb" aria-hidden="true">'+AEVRA_MARK+'</span>'+
   (companionUi.renaming?'<form class="aevra-name-form" data-cmp-rename><input name="name" maxlength="40" autocomplete="off" spellcheck="false" value="'+escape(companionUi.draft??name)+'" placeholder="'+COMPANION_DEFAULT_NAME+'" aria-label="'+escape(t('companion.renamePrompt'))+'"><button type="submit" class="small primary">'+escape(t('companion.save'))+'</button><button type="button" class="small" data-go="companionRenameCancel">'+escape(t('companion.cancel'))+'</button></form>'
    :'<button type="button" class="aevra-ov-name" data-go="companionRename" aria-expanded="false" title="'+escape(t('companion.rename'))+'"><span>'+escape(name)+'</span>'+icon('chevron')+'</button>')+'</span>'+
  '<span class="aevra-ov-actions">'+
   (state.messages?.length?crewStackHtml(agents,localizeName):'')+
   (unseen?'<button type="button" data-go="companionReports" class="is-alert">'+escape(t('companion.viewReports'))+' '+unseen+'</button>':'')+
  '</span></div>'
}
function paintCompanion(){
 if(typeof document==='undefined')return
 const cmp=isCompanionThread(state,companionUi.info)
 const slot=$('companion-slot'),card=companionButtonHtml(companionUi.info,state)
 // 内容没变就不重画，流光才不会每次都从头转。
 if(slot&&slot._html!==card){slot._html=card;slot.innerHTML=card;tuneGlow()}
 const ov=$('aevra-overview-slot')
 // 正在改名时不重画，免得打到一半的字和光标丢掉。
 if(ov&&!ov.querySelector('[data-cmp-rename]'))ov.innerHTML=companionOverviewHtml(companionUi.info)
 if(!cmp)companionUi.renaming=false
 if(cmp){
  section='companion'
  const nav=document.querySelector('aside nav')
  if(nav?.querySelector('[role=switch]'))nav.outerHTML=navigationHtml('companion')
 }
}
// ===== 流光快慢：设置定一圈几秒，正在做的事越多转得越快。极快再快就看不清是一道光了，所以封顶 =====
const GLOW_SECONDS={min:45,slow:12,normal:4.5,fast:1.4,max:.4},GLOW_TURN=4.5,GLOW_BEST=.25
export const glowRate=(glow,busy)=>Math.min(GLOW_TURN/GLOW_BEST,GLOW_TURN/(GLOW_SECONDS[glow]??GLOW_TURN)*(1+.35*Math.max(0,Number(busy)||0)))
let glowBusy=0,glowAnim=null,glowPhase=null
const glowNow=()=>state.settings?.tools?.glow??'normal'
function tuneGlow(){
 const glow=glowNow();document.documentElement.dataset.glow=glow
 if(glow==='off')return
 const a=($('companion-slot')?.getAnimations?.({subtree:true})??[]).find(x=>x.animationName==='aevra-orbit');if(!a)return
 const now=performance.now(),rate=glowRate(glow,glowBusy)
 // 侧栏重画会换掉元素：接着上次的角度转，不从头来。
 const time=glowPhase?(glowPhase.time+(now-glowPhase.at)*glowPhase.rate)%(GLOW_TURN*1000):0
 if(a!==glowAnim){glowAnim=a;a.currentTime=time}
 a.updatePlaybackRate(rate);glowPhase={time,at:now,rate}
}
async function pollGlow(){
 if(webLocked||document.hidden)return
 const r=await rpc({op:'activity'}).catch(()=>null);if(!r)return
 const changed=r.glow!==glowNow()
 // 伙伴或命令行改过设置，这里也跟着变。
 if(changed&&state.settings)state.settings.tools={...state.settings.tools,glow:r.glow}
 if(!changed&&r.busy===glowBusy&&document.documentElement.dataset.glow===r.glow)return
 glowBusy=r.busy;tuneGlow()
 const pick=$('glow-mode');if(pick&&!pick.disabled)pick.value=glowNow()
}
export function glowSettingsHtml(tools={},name=companionNameOf()){
 const now=tools?.glow??'normal'
 return '<label>'+escape(t('glow.label',{name}))+'<select id="glow-mode">'+['off','min','slow','normal','fast','max'].map(v=>'<option value="'+v+'"'+(v===now?' selected':'')+'>'+escape(t('glow.'+v))+'</option>').join('')+'</select></label>'+
  '<p class="glow-note"><small>'+escape(t('glow.note',{name}))+'</small><button type="button" class="link-btn" data-go="tellCompanion">'+escape(t('glow.tell'))+'</button></p>'
}
async function loadCompanion(){
 if(companionUi.info.error){companionUi.info={...companionUi.info,loading:true,error:false};paintCompanion()}
 try{const next=await rpc({op:'companionState'});companionUi.info={chat:next?.chat??null,name:companionNameOf(next),unseen:Number(next?.unseen||0),indexed:Number(next?.indexed||0),loading:false,error:false}}
 catch{companionUi.info={chat:null,name:COMPANION_DEFAULT_NAME,unseen:0,indexed:0,loading:false,error:true}}
 paintCompanion()
}
// 点名字就在原处展开输入框；回车或“保存”生效，Esc 收起。
function toggleRename(on){
 companionUi.renaming=on;companionUi.draft=null
 const ov=$('aevra-overview-slot');if(!ov)return
 ov.innerHTML=companionOverviewHtml(companionUi.info)
 if(on){const input=ov.querySelector('input');input.focus();input.select()}else ov.querySelector('.aevra-ov-name')?.focus()
}
async function renameCompanion(v){
 const r=await rpc({op:'companionRename',name:v})
 const name=companionNameOf(r)
 companionUi.info={...companionUi.info,name}
 toggleRename(false)
 paintCompanion()
 tell(t('companion.renamed',{name}))
}
async function openCompanionReports(){
 const {reports}=await rpc({op:'companionReports',unseen:true})
 let d=$('companion-dialog')
 if(!d){d=document.createElement('dialog');d.id='companion-dialog';d.className='companion-dialog';document.body.appendChild(d)}
 d.innerHTML='<header><h2>'+escape(t('companion.reports'))+'</h2><button type="button" id="cmp-close" title="'+escape(t('companion.close'))+'" aria-label="'+escape(t('companion.close'))+'">'+icon('close')+'</button></header>'+
  companionReportsHtml(reports)+'<footer><button type="button" id="cmp-read">'+escape(t('companion.markRead'))+'</button></footer>'
 d.showModal()
 $('cmp-close').onclick=()=>d.close()
 $('cmp-read').onclick=async()=>{try{await rpc({op:'companionSeen'})}catch(e){tell(String(e?.message??e))}d.close();await loadCompanion()}
}
// ===== 长期任务：侧栏一个入口，点开才展开面板；平时不占地方 =====
export function permanentButtonHtml(){
 return sidebarActionHtml('permanent',t('perm.entry'),'clock')
}
export function permanentTitleFromGoal(goal){
 const text=String(goal??'')
 const line=text.split(/\r?\n/,1)[0].trim()
 return [...(line||text.trim())].slice(0,40).join('')
}
export function permanentCreatePayload({project=null,chat=null,goal='',budget,maxSteps}={}){
 const text=String(goal??'')
 // 留空就是不限。
 const cap=v=>Number.isFinite(Number(v))?Math.max(0,Number(v)):0
 return {op:'permanentCreate',project,chat,title:permanentTitleFromGoal(text),goal:text,budget:cap(budget),maxSteps:cap(maxSteps),attended:true}
}
export function permanentCreateHtml(){
 return '<form id="perm-create"><label>'+escape(t('perm.goal'))+'<textarea name="goal" required maxlength="2000" placeholder="'+escape(t('perm.goalPlaceholder'))+'"></textarea></label>'+
  '<details class="perm-advanced"><summary>'+escape(t('perm.advanced'))+'</summary>'+
  '<label>'+escape(t('perm.budgetCap'))+'<input name="budget" type="number" min="1000" placeholder="'+escape(t('perm.unlimited'))+'"></label>'+
  '<label>'+escape(t('perm.maxSteps'))+'<input name="maxSteps" type="number" min="1" placeholder="'+escape(t('perm.unlimited'))+'"></label></details>'+
  '<button class="primary" type="submit">'+escape(t('perm.start'))+'</button></form>'
}
function permanentReason(j){
 const err=String(j?.last_error??'').trim()
 if(err==='budget')return t('perm.reason.budget')
 if(err==='steps')return t('perm.reason.steps')
 if(err==='quota')return t('perm.reason.quota')
 if(err)return err
 if(j?.status==='blocked')return t(Number(j.max_steps)&&Number(j.steps)>=Number(j.max_steps)?'perm.reason.steps':'perm.reason.budget')
 if(j?.status==='paused')return t(Number(j.idle_streak)>=3?'perm.reason.idle':'perm.reason.paused')
 return j?.status==='stopped'?t('perm.reason.stopped'):''
}
export function permanentPanelHtml(jobs=[]){
 const rows=jobs.length?jobs.map(j=>{
  const acts=[],why=permanentReason(j)
  if(j.status==='active')acts.push('<button type="button" data-perm="tick" data-id="'+j.id+'">'+escape(t('perm.step'))+'</button>','<button type="button" data-perm="pause" data-id="'+j.id+'">'+escape(t('perm.pause'))+'</button>')
  if(j.status==='paused'||j.status==='blocked')acts.push('<button type="button" data-perm="resume" data-id="'+j.id+'">'+escape(t('perm.resume'))+'</button>')
  if(j.status!=='stopped'&&j.status!=='done')acts.push('<button type="button" data-perm="stop" data-id="'+j.id+'">'+escape(t('perm.stop'))+'</button>')
  return '<article class="perm-job"><h3>'+escape(j.title)+'</h3><p>'+escape(j.goal)+'</p><small>'+escape(t('perm.status.'+j.status))+' · '+
   escape(t('perm.steps'))+' '+Number(j.steps)+(Number(j.max_steps)?'/'+Number(j.max_steps):'')+' · '+escape(t('perm.budget'))+' '+Number(j.budget_spent)+(Number(j.budget)?'/'+Number(j.budget):'')+
   (why?' · '+escape(why):'')+'</small><div class="group">'+acts.join('')+'</div></article>'
 }).join(''):'<p class="cn-empty">'+escape(t('perm.none'))+'</p>'
 return '<div class="perm-list">'+rows+'</div>'
}
async function openPermanent(){
 let jobs=[]
 try{jobs=(await rpc({op:'permanentList'})).jobs??[]}catch(e){tell(String(e?.message??e));return}
 let d=$('permanent-dialog')
 if(!d){d=document.createElement('dialog');d.id='permanent-dialog';d.className='companion-dialog';document.body.appendChild(d)}
 if(d.open)d.close()
 const chat=state.thread?.id??null,project=state.current?.id??null
 const create=chat==null?'<p class="cn-empty">'+escape(t('perm.needChat'))+'</p>':permanentCreateHtml()
 d.innerHTML='<header><h2>'+escape(t('perm.title'))+'</h2><button type="button" id="perm-close" title="'+escape(t('perm.close'))+'" aria-label="'+escape(t('perm.close'))+'">'+icon('close')+'</button></header>'+
  create+permanentPanelHtml(jobs)+'<footer><small class="cn-note">'+escape(t('perm.note'))+'</small></footer>'
 d.showModal()
 $('perm-close').onclick=()=>d.close()
 const form=$('perm-create')
 if(form)form.onsubmit=async e=>{
  e.preventDefault()
  const fd=new FormData(form)
  try{
   await rpc(permanentCreatePayload({project,chat,goal:fd.get('goal'),budget:fd.get('budget'),maxSteps:fd.get('maxSteps')}))
   await openPermanent()
  }catch(err){tell(String(err?.message??err))}
 }
 d.querySelectorAll('[data-perm]').forEach(b=>{b.onclick=async()=>{
  const job=Number(b.dataset.id),act=b.dataset.perm
  try{
   if(act==='tick')await rpc({op:'permanentTick',job})
   else await rpc({op:act==='pause'?'permanentPause':act==='resume'?'permanentResume':'permanentStop',job})
  }catch(err){tell(String(err?.message??err))}
  await openPermanent()
 }})
}
// ===== 工作台：文件、编辑器和终端停靠在对话旁边，点一次打开、再点收起；默认不出现 =====
let wbUi=null,wbProject=null,webUi=null,dockView=''
const wbHere=()=>!!wbUi&&!solo()&&state.current?.id===wbProject
// 只在它所属的项目里露出来；离开项目只是藏起，打开的文件都还在。
function syncDock(){
 const dock=$('dock');if(!dock)return
 const web=dockView==='web'&&!!webUi,files=dockView==='files'&&wbHere(),preview=dockView==='preview'&&!!madeUi.view&&madeUi.view.chat===state.thread?.id,side=dockView==='aside'&&aside.from===state.thread?.id,on=web||files||preview||side
 // 对话变窄会重新折行：原本停在最下面的，变窄后仍停在最下面。
 const log=$('log'),stick=log&&log.scrollHeight-log.clientHeight-log.scrollTop<40
 dock.hidden=!on
 dock.dataset.view=dockView
 dock.setAttribute('aria-label',t(web?'web.title':preview?'made.title':side?'aside.title':'wb.title'))
 $('shell').classList.toggle('docked',on)
 if(stick)log.scrollTop=log.scrollHeight
 if($('dock-tabs'))$('dock-tabs').innerHTML=dockTabsHtml(web?'web':preview?'preview':side?'aside':'files',!solo()&&!!state.current,!!madeUi.view&&madeUi.view.chat===state.thread?.id,aside.from!=null&&aside.from===state.thread?.id)
 for(const [id,show] of [['workbench-mount',files],['web-mount',web],['preview-mount',preview],['aside-mount',side]])if($(id))$(id).hidden=!show
 if(webUi&&webUi.visible!==web)web?webUi.show():webUi.hide()
 document.querySelector('main [data-go=workbench]')?.setAttribute('aria-pressed',String(files))
 document.querySelector('main [data-go=web]')?.setAttribute('aria-pressed',String(web))
}
// 文件和网页共用对话右边这一块，点标签切换；各自打开的东西互不影响。
export function dockTabsHtml(view,project,made=false,side=false){
 const tab=(id,key,ico)=>'<button type="button" role="tab" data-go="'+id+'" aria-selected="'+(id===(view==='files'?'workbench':view))+'">'+icon(ico)+escape(t(key))+'</button>'
 return (project?tab('workbench','wb.title','code'):'')+(desktop?tab('web','web.title','globe'):'')+(made?tab('preview','made.title','eye'):'')+(side?tab('aside','aside.title','chat'):'')
}
function dockFrame(){
 if($('dock-tabs'))return
 $('dock').innerHTML='<div class="dock-head"><div id="dock-tabs" role="tablist"></div><button type="button" class="small" data-go="dockClose" title="'+escape(t('common.close'))+'" aria-label="'+escape(t('common.close'))+'">'+icon('close')+'</button></div><div id="workbench-mount" hidden></div><div id="web-mount" hidden></div><div id="preview-mount" hidden></div><div id="aside-mount" hidden></div>'
}
function showWeb(){
 if(!desktop)return
 dockFrame()
 if(!webUi){webUi=createWebPane({rpc,t,escapeHtml:escape,tell});webUi.mount($('web-mount'))}
 dockView='web';syncDock()
}
// 对话里的网页链接：默认在右边打开；说过用默认浏览器的，就交给它。
async function openLink(url,external=false){
 const s=external?null:await rpc({op:'webState'}).catch(()=>null)
 if(!s?.available||s.openIn==='system')return rpc({op:'webExternal',url})
 showWeb();await webUi.open(url)
}
async function closeWorkbench(){
 if(wbUi?.hasUnsaved()&&!await askConfirm(t('wb.closeTitle'),t('wb.closeText'),t('wb.closeOk')))return false
 wbUi?.dispose?.();wbUi=null;wbProject=null
 if(dockView==='files')dockView=''
 $('workbench-mount')?.replaceChildren();syncDock();return true
}
async function openWorkbench(){
 const p=state.current
 if(!p)return tell(t('workspace.emptyTitle'))
 if(wbUi&&!await closeWorkbench())return
 dockFrame()
 wbUi=createWorkbenchController({rpc,t,escapeHtml:escape,lang:getLang(),onStatus:msg=>tell(msg)})
 wbUi.mount($('workbench-mount'));wbProject=p.id;dockView='files'
 syncDock()
 await wbUi.openProject(p.id)
}
async function toggleWorkbench(){
 if(!wbHere())return openWorkbench()
 if(dockView==='files')return void await closeWorkbench()
 dockView='files';syncDock()
}
// ===== 底部状态栏：左边桌面操控状态，右边整个应用（含界面进程）真实占用的内存和 CPU；看不到窗口时不测 =====
const USAGE_EVERY_MS=3000
export function usageHtml(u){
 if(!u||!(u.memory>0))return ''
 const cpu=Number.isFinite(u.cpu)?(u.cpu<10?u.cpu.toFixed(1):String(Math.round(u.cpu)))+'%':'–'
 const text=t('usage.live',{memory:formatBytes(u.memory),cpu}),hint=u.host?t('usage.liveHintHost'):t(u.complete===false?'usage.liveHintPartial':'usage.liveHint',{count:u.processes||1})
 return '<button type="button" data-go="ops" aria-haspopup="dialog" title="'+escape(hint)+'">'+escape(text)+'</button>'
}
async function pollUsage(){
 const slot=$('usage-slot')
 if(!desktop||webLocked||!slot||document.hidden)return
 try{const html=usageHtml(inApp?await window.__TAURI__.core.invoke('resource_usage'):await rpc({op:'hostUsage'}));if(slot._html!==html){slot._html=html;slot.innerHTML=html}}
 catch{slot._html=slot.innerHTML=''}
}
let opsUi=null
function insertIntoDraft(text){
 const v=String(text||'').trim()
 if(!v)return
 const box=$('draft')
 // 当成亲手输入的一样存草稿，否则界面一刷新就没了。
 if(box){box.value=box.value?box.value+'\n\n'+v:v;box.dispatchEvent?.(new Event('input',{bubbles:true}));updateComposer();box.focus()}
}
async function openOps(tab='failover'){
 const d=$('ops-dialog')
 if(!d)return
 d.innerHTML='<div class="dialog-head"><h2>'+escape(t('ops.title'))+'</h2><button type="button" class="small" data-ops-close aria-label="'+escape(t('common.close'))+'">'+icon('close')+'</button></div><div id="ops-mount"></div>'
 opsUi=createOpsController({
  rpc,t,escapeHtml:escape,lang:getLang(),
  onStatus:msg=>tell(msg),
  onAdoptTask:ev=>{insertIntoDraft((ev?.sender?'['+ev.sender+'] ':'')+String(ev?.text||''));d.close()}
 })
 const mount=$('ops-mount')
 if(mount)opsUi.mount(mount)
 const closeBtn=d.querySelector('[data-ops-close]')
 if(closeBtn)closeBtn.onclick=()=>d.close()
 d.onclose=()=>{opsUi?.dispose?.();opsUi=null;void refreshFailoverPill()}
 if(!d.open)d.showModal()
 await opsUi.open({tab,repoDir:state.current?.path||''})
}
async function refreshFailoverPill(){
 const slot=$('failover-slot')
 if(!slot)return
 try{
  const hub=await rpc({op:'hubStatus'})
  slot.innerHTML=renderFailoverPillHtml(hub?.failoverEvents||[],{t,escapeHtml:escape,lang:getLang()})
 }catch{slot.innerHTML=''}
}
export function opsButtonHtml(){
 return sidebarActionHtml('ops',t('ops.entry'),'board')
}
export function connectorsButtonHtml(){
 return sidebarActionHtml('connectors',t('conn.title'),'plug')
}
let historyCollapsed=false
export function historyHtml({chats,thread}){
 const row=c=>{
  // 库里存着的默认标题按界面语言显示，用户改过的标题原样。
  const title=localizeChatTitle(c.title)
  const label=escape(t('history.actions',{title}))
  return '<div class="chat-row" data-chat="'+c.id+'"><button data-go="open" data-id="'+c.id+'" class="'+(thread?.id===c.id?'on':'')+'" title="'+escape(title)+'"><span>'+(c.pin?icon('pin'):'')+escape(title)+'</span><small>'+fmt(c.updated)+'</small></button>'+
   '<button type="button" class="row-more" aria-haspopup="menu" aria-label="'+label+'" title="'+label+'">'+icon('more')+'</button></div>'
 }
 const rows=groupChats(chats).map(([id,list])=>'<h4>'+escape(t('history.group.'+id))+'</h4>'+list.map(row).join('')).join('')
 return '<div class="history">'+(rows||'<small>'+escape(t('nav.noMatchingRecords'))+'</small>')+'</div>'
}
export function projectHistoryHtml(st,collapsed=historyCollapsed){
 return '<div class="project-history-title"><button type="button" data-go="toggleHistory" aria-controls="project-history" aria-expanded="'+!collapsed+'">'+icon('chevron')+escape(t('nav.history'))+'</button></div>'+
  '<div id="project-history"'+(collapsed?' hidden':'')+'>'+historyHtml(st)+'</div>'
}
// 「对话」板块的紧凑工具行：左边新建对话（加号），右边像搜索框的按钮，点开全页搜索（openChatSearch）。
export function historyToolsHtml(){
 const label=escape(t('search.placeholder'))
 return '<div class="history-tools">'+
  '<button type="button" data-go="openChatSearch" class="search-entry" aria-haspopup="dialog" title="'+label+'" aria-label="'+label+'">'+icon('search')+'<span>'+escape(t('search.short'))+'</span></button>'+plus('newStandalone',t('nav.newStandalone'))+'</div>'
}
// 侧栏：参数默认取当前界面状态；对话/项目作用域顶部放 Bot 入口（不占用三个命名导航位）。
// 「对话」板块直接列独立对话历史（仅未归档）；项目板块列项目，非看板时附项目内对话历史。
export function sidebarHtml(st=state,sec=section,md=mode,bots=botUi.bots){
 const p=st.current
 const cmpActive=isCompanionThread(st,companionUi.info)
 const nav='<div class="brand"><i>'+BRAND_MARK+'</i> <span>Pharness</span>'+'</div>'+navigationHtml(cmpActive?'companion':st.thread?.kind==='bot'?'bot':sec)
 if(sec==='knowledge')return nav
 const project=sec==='projects'
 const projects='<div class="section">'+escape(t('nav.projects'))+'<div class="group">'+plus('newProject',t('project.newTitle'))+(p?btn('projectUsage','','board','small','',t('usage.title')):'')+'</div>'+'</div><div class="projects">'+
  st.projects.map(x=>'<button class="project '+(x.id===p?.id?'active':'')+'" title="'+escape(x.path)+'" data-go="select" data-id="'+x.id+'">'+icon('folder')+'<span>'+escape(x.name)+'</span>'+(x.pending?'<b>'+x.pending+'</b>':'')+'</button>').join('')+'</div>'
 const toggle=btn('toggleList',project?(md==='board'?t('nav.projects'):t('nav.projectHistory')):t('nav.history'),'down','toggle-list')
 const cmpSlot='<div id="companion-slot">'+companionButtonHtml(companionUi.info,st)+'</div>'
 const botNav=botNavHtml(bots,st.thread?.kind==='bot'?st.thread.id:null)
 if(!project){
  // 侧栏对话板块只放独立对话；项目内对话仍在项目板块里。当前若停在项目视图，列表来自 standaloneChats。
  // Aevra 是独立常驻智能体，不混入普通对话历史列表。
  const solo=st.view==='standalone'
  const raw=solo?st.chats||[]:st.standaloneChats||[]
  const cmpId=st.companion??companionUi.info?.chat
  const chats=cmpId!=null?raw.filter(c=>String(c.id)!==String(cmpId)):raw
  const list=historyHtml({chats,thread:solo&&!cmpActive?st.thread:null})
  return nav+'<div class="context">'+cmpSlot+botNav+historyToolsHtml()+toggle+'<div class="lists">'+list+'</div></div>'
 }
 return nav+'<div class="context project-context">'+cmpSlot+botNav+toggle+'<div class="lists">'+projects+(md==='board'?'':projectHistoryHtml(st))+'</div></div>'
}
// 整个侧栏：导航与列表 + 左下角设置齿轮与本地工作区标识（知识库视图也保留齿轮）。
function asideHtml(){
 return sidebarHtml()+'<div class="bottom">'+connectorsButtonHtml()+settingsButtonHtml()+'</div>'
}
function render(keepSearch=false){
 closeMsgMenu()
 // v0.21 M2b：切换对话/项目清空已展开窗口；未展开旧页时照旧滚到对话底部，已展开旧页时保留视口（由 prepend 补偿）。
 syncRenderWindow()
 const search=keepSearch?$('query'):null
 const cursor=search&&search===document.activeElement?[search.selectionStart,search.selectionEnd]:null
 const p=state.current,chat=mode!=='board',sa=solo()
 const titles={board:t('nav.board'),chat:t('nav.chat')}
 const projectTabs=section==='projects'?btn('chat',t('nav.conversations'),'chat',chat?'on':'')+btn('board',t('nav.board'),'board',chat?'':'on'):' / '+escape(titles[mode])
 const projectTools=p?'<div class="group top-actions">'+btn('workbench',t('wb.title'),'code')+
  btn('projectPermission','','lock','small','',t('workspace.dirPermission'))+
  btn(chat?'new':'createTask',chat?t('nav.newChat'):t('workspace.newTask'),'plus','primary')+'</div>':''
 const expanded=keepSearch&&!!document.querySelector('.context.expanded')
 const previousSwitch=document.querySelector('.workspace-switch')?.getAttribute('aria-checked')
 const projectScroll=document.querySelector('.projects')?.scrollTop||0
 const historyScroll=document.querySelector('.project.active')?.dataset.id===String(p?.id)?$('project-history')?.scrollTop||0:0
 const botSnap=state.thread?.kind==='bot'?botSaveForms($('app')):null
 $('app').innerHTML='<aside>'+asideHtml()+'</aside><main>'+
 (sa?standaloneMain():!p?'<div class="blank">'+icon('folder')+'<h1>'+escape(t('workspace.emptyTitle'))+'</h1><div class="group">'+btn('newProject',t('project.newTitle'),'plus','primary')+btn('newStandalone',t('nav.newStandalone'),'chat')+'</div></div>':
 '<div class="crumb">'+icon('folder')+'<button class="project-name" title="'+escape(p.path)+'" data-go="relink"><span>'+escape(p.name)+'</span></button>'+projectTabs+(chat?projectTools:'')+'</div>'+
 '<div class="workspace'+(chat?' chat-page':'')+'">'+(chat?'':'<div class="top"><div><h1>'+escape(p.name)+'</h1><button class="path" title="'+escape(t('workspace.relinkTitle'))+'" data-go="relink">'+escape(p.path)+icon('edit')+'</button></div>'+projectTools+'</div>')+
 // 对话模式不再有「对话 + 搜索框」那条栏（搜索走全页对话搜索）；看板模式保留网格/列表与任务搜索。
 (chat?thread():'<div class="bar">'+btn('grid',t('workspace.boardTab'),'board',!list?'tab chosen':'tab')+btn('list',t('workspace.listTab'),'list',list?'tab chosen':'tab')+
 '<label class="search">'+icon('search')+'<input id="query" placeholder="'+escape(t('workspace.searchTasks'))+'" value="'+escape(q)+'"></label></div>'+board())+'</div>')+'</main>'
 tuneGlow()
 // Repainting replaces the track. Animate only real changes, never normal refreshes.
 const track=document.querySelector('.workspace-switch[role=switch]')
 if(previousSwitch!=null&&track&&previousSwitch!==track.getAttribute('aria-checked'))track.classList.add('sliding')
 const projects=document.querySelector('.projects')
 if(projects)projects.scrollTop=projectScroll
 if($('project-history'))$('project-history').scrollTop=historyScroll
 if(expanded)document.querySelector('.context')?.classList.add('expanded')
 document.querySelector('.toggle-list')?.setAttribute('aria-expanded',String(!!expanded))
 if($('log')&&renderStart==null)$('log').scrollTop=$('log').scrollHeight
 if($('draft')){$('draft').value=state.thread.draft||'';updateComposer()}
 if(botSnap)botLoadForms($('app'),botSnap,{draft:false})
 syncDock()
 if(cursor&&$('query')){$('query').focus();$('query').setSelectionRange(...cursor)}
}
// 独立对话：进来就是对话本身，没有面包屑、页面标题和搜索栏；无对话时 thread() 自带空态与新建按钮。
// Bot 会话进入 v0.17 三段单页（任务 | 对话 | 设置与笔记），o 可注入 tab/tasks/bots/busy/evidence 便于测试。
export function standaloneMain(st=state,o={}){
 if(st?.thread?.kind==='bot'){
  const bid=st.thread.id,v=botUi.view(bid)
  return '<div class="workspace chat-page bot-workspace">'+botPageHtml(st,o.tab??botUi.tab(bid),o.tasks??botUi.tasksOf(bid)??{},
   {bots:o.bots??botUi.bots,busy:o.busy??botUi.busy,evidence:o.evidence??v.evidence,evidenceOpen:o.evidenceOpen??v.evidenceOpen,noteOpen:o.noteOpen??v.noteOpen,crewDiffs:o.crewDiffs??v.crewDiffs,history:o.history??v.history,items:o.items??v.items,itemEvents:o.itemEvents??v.itemEvents,watch:o.watch??v.watch,
    templates:o.templates??v.templates,editor:o.editor??v.editor,itemEditor:o.itemEditor??v.itemEditor,notifyTest:o.notifyTest??v.notifyTest,notifyMessages:o.notifyMessages??v.notifyMessages,report:o.report??v.report,seats:o.seats??v.seats,dispatch:o.dispatch??v.dispatch,dispatchErrors:o.dispatchErrors??v.dispatchErrors})+'</div>'
 }
 return '<div class="workspace chat-page">'+thread(st)+'</div>'
}
function field(label,name,val='',type='input'){
 return '<label>'+escape(label)+(type==='input'?'<input name="'+name+'" required maxlength="'+(name==='path'?4096:120)+'" value="'+escape(val)+'">':'<textarea name="'+name+'" maxlength="6000">'+escape(val)+'</textarea>')+'</label>'
}
function choice(label,name,choices,v){return '<label>'+escape(label)+'<select name="'+name+'">'+choices.map((x,i)=>'<option value="'+i+'" '+(i===v?'selected':'')+'>'+escape(x)+'</option>').join('')+'</select></label>'}
// 选项卡片：每个选项自带一句说明，不用再到别处找解释。items: [值,名称,说明]
export function optionCards(name,label,items,current,hint=''){
 return '<fieldset class="opts"><legend'+(hint?' class="tip" title="'+escape(hint)+'"':'')+'>'+escape(label)+'</legend>'+items.map(([value,title,desc])=>
  '<label class="opt"><input type="radio" name="'+name+'" value="'+escape(value)+'"'+(value===current?' checked':'')+'><span><b>'+escape(title)+'</b><small>'+escape(desc)+'</small></span></label>').join('')+'</fieldset>'
}
const permissionItems=()=>LEVEL_KEYS.map(k=>[k,levelLabel(k),t('perm.level.'+k+'Desc')])
function modal(title,body,submit,ok=t('common.save'),extra='',noCancel=false){
 const d=$('dialog')
 if(d.open)return
 d.className=''
 d.innerHTML='<form><header><h2>'+escape(title)+'</h2>'+btn('close','','close','small','',t('common.close'))+'</header>'+body+'<footer>'+extra+(noCancel?'':btn('close',t('common.cancel')))+'<button class="primary" type="submit">'+escape(ok)+'</button></footer></form>'
 d.querySelector('form').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget
   try{form.querySelector('[type=submit]').disabled=true;await submit(Object.fromEntries(new FormData(form)));d.close();if(mode==='chat'&&!state.messages?.length)$('draft')?.focus()}
   catch(err){const warning=form.querySelector('[role=alert]')||form.insertBefore(document.createElement('small'),form.querySelector('footer'));warning.setAttribute('role','alert');warning.className='danger';warning.textContent=localize(err?.message||String(err))}finally{form.querySelector('[type=submit]').disabled=false}
 }
 d.showModal()
}
function formatBytes(n){
 const v=Number(n)
 if(!Number.isFinite(v)||v<0)return '0 B'
 if(v<1024)return Math.round(v)+' B'
 if(v<1024*1024)return (v/1024).toFixed(1)+' KB'
 if(v<1024*1024*1024)return (v/(1024*1024)).toFixed(1)+' MB'
 return (v/(1024*1024*1024)).toFixed(2)+' GB'
}
// 新建项目时把“会建在哪里”直接摆出来：名字合法就显示完整目标路径，不合法就说明为什么不行。
// 这里只是即时提示；真正的裁决仍在后端 projectCreate。
export function projectPathPreview(root,name){
 const s=String(name??'').trim()
 const base=String(root??'').replace(/[\\/]+$/,'')
 const sep=String(root??'').includes('\\')?'\\':'/'
 if(!s)return {ok:true,text:base,empty:true}
 const bad=/[\\/:*?"<>|\u0000-\u001f]/.test(s)||s==='.'||s==='..'||/[. ]$/.test(s)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s)||s.length>64
 if(bad)return {ok:false,text:t('project.nameInvalid')}
 return {ok:true,text:base+sep+s}
}
// 体积来源与可清理项：只显示，不提供任何自动清理。源码和未提交改动永远不会出现在可清理清单里。
export function projectUsageHtml(u={}){
 const list=(items,row)=>items.length?'<ul class="usage-list">'+items.map(row).join('')+'</ul>':'<p class="usage-none">'+escape(t('usage.none'))+'</p>'
 const top=list(u.top??[],x=>'<li><span>'+escape(x.name)+'</span><span>'+escape(formatBytes(x.bytes))+'</span></li>')
 const clean=list(u.cleanable??[],x=>'<li><span>'+escape(x.path)+'<em>'+escape(localize(x.reason))+'</em></span><span>'+escape(formatBytes(x.bytes))+'</span></li>')
 return '<div class="usage">'+
  '<p data-role="total">'+escape(t('usage.total',{size:formatBytes(u.bytes),files:Number(u.files)||0}))+'</p>'+
  (u.truncated?'<p class="danger" data-role="truncated">'+escape(t('usage.truncated'))+'</p>':'')+
  '<h3>'+escape(t('usage.sources'))+'</h3>'+top+
  '<h3>'+escape(t('usage.cleanable'))+'</h3>'+clean+
  '<small>'+escape(t('usage.note'))+'</small></div>'
}
function bindProjectTarget(root){
 const d=$('dialog');if(!d)return
 const input=d.querySelector('[name=name]'),out=d.querySelector('[data-role=target]')
 if(!input||!out)return
 const paint=()=>{
  const p=projectPathPreview(root,input.value)
  out.textContent=p.text
  // 名称合规时路径只放悬停提示；有问题才显示原因。
  out.hidden=p.ok;input.title=p.ok?p.text:''
  out.className=p.ok?'target-path':'target-path danger'
  out.setAttribute('data-ok',p.ok?'1':'0')
 }
 input.addEventListener('input',paint);paint()
}
async function openProjectUsage(){
 const id=state.current?.id
 if(!id)return
 const usage=await rpc({op:'projectSize',project:id})
 modal(t('usage.title'),projectUsageHtml(usage),async()=>{},t('usage.close'),'',true)
}
function updateReleaseLink(u){
 const url=u?.latest?.releaseUrl
 return typeof url==='string'&&url.startsWith(UPDATE_RELEASE_URL)?url:UPDATE_RELEASE_URL
}
function updateErrorText(code){
 return t('update.error.'+(UPDATE_ERROR_CODES.has(code)?code:'unknown'))
}
function updateStatusText(u){
 if(!u)return ''
 const ver=u.latest?.version
 if(u.phase==='checking')return t('update.status.checking')
 if(u.phase==='downloading'){
  const p=u.progress
  if(p&&p.total>0){
   const pct=Math.max(0,Math.min(100,Math.round((p.received/p.total)*100)))
   return t('update.status.downloadingProgress',{percent:pct,received:formatBytes(p.received),total:formatBytes(p.total)})
  }
  if(p&&p.received>0)return t('update.status.downloadingSize',{received:formatBytes(p.received)})
  return t('update.status.downloading')
 }
 if(u.phase==='ready'){
  if(!ver)return t('update.status.upToDate')
  return u.enabled===false&&u.approved!==ver?t('update.status.readyOff',{version:ver}):t('update.status.ready',{version:ver})
 }
 if(u.phase==='error')return updateErrorText(u.error?.code)
 if(ver){
  if(u.installMode==='manual')return t('update.status.availableManual',{version:ver})
  if(!u.enabled)return t('update.status.availableOff',{version:ver})
  if(u.skipped&&u.skipped===ver)return t('update.status.availableSkipped',{version:ver})
  return t('update.status.available',{version:ver})
 }
 return u.lastChecked>0?t('update.status.upToDate'):t('update.status.idle')
}
function shouldShowUpdateSection(){
 return !!(desktop&&updateState&&updateState.supported&&updateState.installMode!==null)
}
function updateSectionHtml(){
 if(!shouldShowUpdateSection())return ''
 const u=updateState
 const busyCheck=updateChecking||u.phase==='checking'||u.phase==='downloading'
 const statusCls=u.phase==='error'?' is-error':u.phase==='ready'?' is-ready':''
 const pct=u.phase==='downloading'&&u.progress&&u.progress.total>0?Math.max(0,Math.min(100,Math.round((u.progress.received/u.progress.total)*100))):null
 const notes=typeof u.latest?.notes==='string'?u.latest.notes.trim():''
 const ver=u.latest?.version||null
 const manual=u.installMode==='manual'
 const skipped=!!(ver&&typeof u.skipped==='string'&&u.skipped===ver)
 const ready=u.phase==='ready'&&u.installMode==='exit'&&!!ver
 const approved=u.enabled!==false||u.approved===ver
 let extra=''
 if(ready){
  extra='<div class="update-ready-box"><strong>'+escape(t('update.readyHeading',{version:ver}))+'</strong>'+
   '<small>'+escape(t('update.readyExitNote'))+'</small>'+
   (notes?'<small>'+escape(t('update.notesHeading'))+'</small><div class="update-notes">'+escape(notes)+'</div>':'')+'</div>'
 }else if(manual){
  const link=updateReleaseLink(u)
  extra='<div class="update-manual"><small>'+escape(t('update.manualNote'))+'</small>'+
   '<a href="'+escape(link)+'" target="_blank" rel="noreferrer">'+escape(link)+'</a>'+
   (notes?'<small>'+escape(t('update.notesHeading'))+'</small><div class="update-notes">'+escape(notes)+'</div>':'')+'</div>'
 }
 const offer=!!ver&&!skipped&&u.phase!=='error'&&u.phase!=='checking'
 let actions=''
 if(offer&&!manual){
  if(ready&&approved)actions+='<button type="button" data-go="updateQuit" class="primary"'+(updateQuitting?' disabled':'')+'>'+escape(t('update.quitBtn'))+'</button>'
  else if(!ready&&u.phase!=='downloading')actions+='<button type="button" data-go="updateNow" class="primary"'+(updateChecking?' disabled':'')+'>'+escape(updateChecking?t('update.status.downloading'):t('update.updateNow'))+'</button>'
 }
 if(offer&&u.phase!=='downloading')actions+='<button type="button" data-go="updateDismiss"'+(updateQuitting?' disabled':'')+' title="'+escape(t('update.laterHint'))+'">'+escape(t('update.laterBtn'))+'</button>'
 return '<div class="update-section"><h3>'+escape(t('update.heading'))+'</h3>'+
  (u.lastInstalled?'<div class="update-installed">'+escape(t('update.lastInstalled',{version:u.lastInstalled}))+'</div>':'')+
  '<div class="update-meta"><span>'+escape(t('update.currentVersion',{version:u.current||''}))+'</span>'+
  (u.lastChecked>0?'<span>'+escape(t('update.lastChecked',{time:fmt(u.lastChecked)}))+'</span>':'')+'</div>'+
  '<div class="update-status'+statusCls+'">'+escape(updateQuitting?t('update.quittingBtn'):updateStatusText(u))+'</div>'+
  (pct!==null?'<svg class="update-progress" viewBox="0 0 100 5" preserveAspectRatio="none" aria-hidden="true"><rect x="0" y="0" width="'+pct+'" height="5"/></svg>':'')+
  extra+
  (u.notInstalled===true?'<div class="update-manual"><small>'+escape(t('update.notInstalled'))+'</small>'+
   '<a href="'+escape(updateReleaseLink(u))+'" target="_blank" rel="noreferrer">'+escape(t('update.downloadBtn'))+'</a></div>':'')+
  '<div class="update-controls">'+
  '<label class="update-toggle"><input type="checkbox" id="update-enabled"'+(u.enabled?' checked':'')+'><span>'+escape(t('update.autoToggle'))+'</span></label>'+
  // 关闭自动更新只是不自动下载，检查照常每小时一次。
  '<small class="update-auto-note">'+escape(t('update.autoCheckNote')+(u.enabled===false?' '+t('update.autoOffNote'):''))+'</small>'+
  '<div class="update-actions">'+actions+
  '<button type="button" data-go="updateCheck"'+(busyCheck?' disabled':'')+'>'+escape(busyCheck?t('update.checkingBtn'):t('update.checkBtn'))+'</button></div>'+
  '</div></div>'
}
function renderUpdateSection(){
 if(!$('settings').open)return
 const slot=$('update-section')
 if(!slot)return
 const html=updateSectionHtml()
 if(slot._html!==html){slot._html=html;slot.innerHTML=html}
}
// 发现新版本时顶部提示条的数据：下载中、已下载可安装、仅可手动下载（manual）以及已跳过/出错时不显示。
// notInstalled：上次退出后新版没装上，这时照常提示，并给出发布页链接。
function updateBannerInfo(u){
 if(!desktop||!u||!u.supported)return null
 const ver=u.latest?.version
 const manual=u.installMode==='manual'
 const canInstall=u.installMode==='exit'
 const notInstalled=u.notInstalled===true
 let info=null
 if(ver&&u.phase!=='error'&&u.phase!=='checking'&&!(u.skipped&&u.skipped===ver)&&(manual||canInstall)){
  if(u.phase==='downloading'){
   const p=u.progress
   const pct=p&&p.total>0?Math.max(0,Math.min(100,Math.round((p.received/p.total)*100))):null
   info={phase:'downloading',version:ver,text:pct===null?t('update.bannerDownloading',{version:ver}):t('update.bannerDownloadingPct',{version:ver,percent:pct})}
  }else if(u.phase==='ready'&&canInstall&&(u.enabled!==false||u.approved===ver))info={phase:'ready',version:ver,text:t('update.bannerReady',{version:ver})}
  else info={phase:'available',version:ver,text:t('update.bannerAvailable',{version:ver})}
 }
 if(!notInstalled)return info
 return {...(info||{phase:'notInstalled',version:ver||''}),notInstalled:true,text:t('update.notInstalled')}
}
function renderUpdateBanner(){
 const el=$('update-banner')
 if(!el)return
 const u=updateState
 const info=updateBannerInfo(u)
 if(!info){
  el.hidden=true
  if(el._html!==''){el._html='';el.innerHTML=''}
  return
 }
 el.hidden=false
 const manual=u.installMode==='manual',later='<button type="button" data-go="updateDismiss"'+(updateQuitting?' disabled':'')+' title="'+escape(t('update.laterHint'))+'">'+escape(t('update.laterBtn'))+'</button>'
 const now='<button type="button" data-go="updateNow" class="primary"'+(updateChecking?' disabled':'')+'>'+escape(updateChecking?t('update.status.downloading'):t('update.updateNow'))+'</button>'
 const link='<a href="'+escape(updateReleaseLink(u))+'" target="_blank" rel="noreferrer">'+escape(t('update.downloadBtn'))+'</a>'
 let actions
 if(info.phase==='downloading')actions=later
 else if(manual)actions='<a class="primary" href="'+escape(updateReleaseLink(u))+'" target="_blank" rel="noreferrer">'+escape(t('update.downloadBtn'))+'</a>'+later
 // 装新版要退出应用，只能在应用里点。
 else if(info.phase==='ready')actions=!inApp?later:'<button type="button" data-go="updateQuit" class="primary"'+(updateQuitting?' disabled':'')+'>'+escape(t('update.quitBtn'))+'</button>'+later
 else if(info.phase==='notInstalled')actions=now
 else actions=now+later
 // 上次没装上：补一个发布页入口，更新按钮照常可用。
 if(info.notInstalled&&!manual)actions=link+actions
 const text=updateQuitting?t('update.quittingBtn'):info.text
 const html='<span class="update-banner-text">'+escape(text)+'</span>'+
  '<div class="update-banner-actions">'+actions+'</div>'+
  (updateBannerError?'<small class="update-banner-error" role="alert">'+escape(updateBannerError)+'</small>':'')
 if(el._html!==html){el._html=html;el.innerHTML=html}
}
function applyUpdateStatus(s){
 if(!s||typeof s!=='object')return
 if(s.phase!=='ready'||s.latest?.version!==updateState?.latest?.version)updateBannerError=''
 updateState=s
 renderUpdateBanner()
 renderUpdateSection()
 if(typeof document!=='undefined')syncUpdatePolling()
}
async function loadUpdateStatus(){
 if(!desktop||updateStopped)return null
 try{
  const s=await rpc({op:'updateStatus'})
  if(!updateStopped)applyUpdateStatus(s)
  return s
 }catch{return null}
}
function stopUpdatePolling(){clearTimeout(updatePollTimer);updatePollTimer=null}
function syncUpdatePolling(){
 stopUpdatePolling()
 if(!desktop||updateStopped||document.visibilityState!=='visible')return
 const active=updateChecking||['checking','downloading'].includes(updateState?.phase)
 updatePollTimer=setTimeout(pollUpdateStatus,active?UPDATE_POLL_MS:updatePolled?UPDATE_IDLE_POLL_MS:UPDATE_FIRST_POLL_MS)
}
async function pollUpdateStatus(){
 updatePollTimer=null
 if(!desktop||updateStopped||document.visibilityState!=='visible')return
 updatePolled=true
 await loadUpdateStatus()
 syncUpdatePolling()
}
function teardownUpdatePolling(){updateStopped=true;stopUpdatePolling()}
// ===== 已归档对话：设置「常规」里集中查看、恢复、删除（项目对话与独立对话都在这里） =====
// items===null 为加载中；data-id 为「对话id:项目id」，独立对话的项目 id 为空。
export function archivedSectionHtml(items=null,error=''){
 let body
 if(error)body='<small class="danger" role="alert">'+escape(t('archive.loadFailed',{reason:error}))+'</small>'
 else if(items===null)body='<small class="archived-status">'+escape(t('common.loading'))+'</small>'
 else if(!items.length)body='<small class="archived-empty">'+escape(t('archive.empty'))+'</small>'
 else body='<ul class="archived-list">'+items.map(c=>{
  const key=escape(String(c?.id??'')+':'+String(c?.project??''))
  const owner=c?.project!=null?(c.projectName||t('nav.project')):t('nav.standalone')
  const meta=escape(owner)+(c?.updated?' · '+escape(fmt(c.updated)):'')
  return '<li><div class="archived-main"><strong>'+escape(localizeChatTitle(c?.title))+'</strong><small>'+meta+'</small></div><div class="archived-actions">'+
   btn('previewArchive',t('history.preview'),'','small',key)+btn('archivedRestore',t('archive.restore'),'','small',key,t('archive.restoreHint'))+btn('archivedDelete',t('common.delete'),'','small danger',key,t('archive.deleteHint'))+'</div></li>'
 }).join('')+'</ul>'
 return '<div class="archived-section" id="archived-section"><h3>'+escape(t('archive.heading'))+'</h3>'+body+'</div>'
}
// 「对话id:项目id」→ {chat, project}；空项目 id 表示独立对话。
export function parseArchivedId(raw){
 const [chat,proj='']=String(raw??'').split(':')
 return {chat:Number(chat),project:proj===''?null:Number(proj)}
}
async function previewArchive(id){
 const target=parseArchivedId(id)
 const snapshot=await rpc({op:'chatSnapshot',...target})
 if(!snapshot.thread.archived)return loadArchived()
 const d=document.createElement('dialog')
 d.className='wide archive-preview'
 d.setAttribute('aria-label',localizeChatTitle(snapshot.thread.title))
 d.innerHTML='<header><h2>'+escape(localizeChatTitle(snapshot.thread.title))+'</h2><button type="button" aria-label="'+escape(t('common.close'))+'">'+icon('close')+'</button></header><div class="archive-log">'+messages(snapshot)+'</div>'
 d.querySelector('button').onclick=()=>d.close()
 d.addEventListener('close',()=>d.remove(),{once:true})
 document.body.append(d)
 d.showModal()
}
let archivedTicket=0
async function loadArchived(){
 const slot=$('archived-section')
 if(!slot)return
 const ticket=++archivedTicket
 let html
 try{
  const items=await rpc({op:'archivedChats'})
  html=archivedSectionHtml(Array.isArray(items)?items:[])
 }catch(e){html=archivedSectionHtml(null,localize(e?.message||String(e)))}
 if(ticket!==archivedTicket||!slot.isConnected)return
 const container=document.createElement('div')
 container.innerHTML=html
 slot.replaceWith(container.firstElementChild)
}
// ===== 对话迁入项目：已有文件夹候选（项目目录 + 独立对话工作目录，去重）与对话框正文 =====
const folderKey=p=>String(p??'').trim().replace(/[\\/]+$/,'')
const folderName=p=>folderKey(p).split(/[\\/]/).pop()||folderKey(p)
export function moveFolders(st=state){
 const out=[],seen=new Set()
 const push=(path,name,isProject)=>{
  const key=folderKey(path)
  if(!key||seen.has(key))return
  seen.add(key)
  out.push({path:String(path).trim(),name:name||folderName(path),isProject})
 }
 for(const p of st?.projects||[])push(p?.path,p?.name,true)
 push(st?.thread?.workdir,'',false)
 for(const c of st?.standaloneChats||[])push(c?.workdir,'',false)
 return out
}
// 文件夹弹窗正文：已有文件夹用一个下拉框（默认不选），其下是任意路径输入与浏览按钮；提交时路径优先，其次已选文件夹。
export function moveFolderHtml(folders=[],value=''){
 return btn('pickHere',t(value?'folder.pickOther':'folder.pick'),'folder','primary folder-pick')+
  (folders.length?'<div class="folder-recent"><small>'+escape(t('move.existing'))+'</small>'+folders.slice(0,8).map((x,i)=>'<button type="button" class="folder-row" data-go="useFolder" data-id="'+i+'" title="'+escape(x.path)+'">'+icon('folder')+'<span><b>'+escape(x.name+(x.isProject?' · '+t('nav.project'):''))+'</b><small>'+escape(x.path)+'</small></span></button>').join('')+'</div>':'')+
  '<details class="folder-paste"><summary>'+escape(t('folder.paste'))+'</summary><label>'+escape(t('move.pathField'))+'<input name="path" maxlength="4096" autocomplete="off" value="'+escape(value)+'"></label></details>'
}
// ===== 全页对话搜索：标题与正文，结果按最近更新排序（后端 searchChats） =====
// 命中词高亮：先在原文上定位（不区分大小写），再分别转义每一段，<mark> 之外不拼接任何未转义文本。
export function highlightSnippet(text,query){
 const s=String(text??''),terms=[...new Set(String(query??'').trim().split(/\s+/).filter(Boolean))]
 if(!s||!terms.length)return escape(s)
 const fold=s.toLowerCase(),same=fold.length===s.length,hay=same?fold:s
 const ranges=[]
 for(const term of terms){
  const needle=same?term.toLowerCase():term
  for(let i=hay.indexOf(needle);i!==-1&&needle;i=hay.indexOf(needle,i+needle.length))ranges.push([i,i+needle.length])
 }
 if(!ranges.length)return escape(s)
 ranges.sort((a,b)=>a[0]-b[0]||b[1]-a[1])
 let out='',at=0
 for(const [a,b] of ranges){
  if(b<=at)continue
  const from=Math.max(a,at)
  out+=escape(s.slice(at,from))+'<mark>'+escape(s.slice(from,b))+'</mark>'
  at=b
 }
 return out+escape(s.slice(at))
}
export function chatSearchHtml(){
 const ph=escape(t('search.placeholder'))
 return '<div class="chat-search-head">'+icon('search')+'<input id="chat-search-input" type="search" autocomplete="off" spellcheck="false" maxlength="200" placeholder="'+ph+'" aria-label="'+ph+'" aria-controls="chat-search-results">'+
  btn('closeChatSearch','','close','small','',t('common.close'))+'</div><div id="chat-search-results" class="search-results" aria-live="polite"></div>'
}
// items===null 为加载中；data-id 与已归档列表一致：「对话id:项目id」，独立对话的项目 id 为空。
export function chatSearchResultsHtml(items=null,query='',error=''){
 if(error)return '<p class="search-status danger" role="alert">'+escape(error)+'</p>'
 if(items===null)return '<p class="search-status">'+escape(t('search.loading'))+'</p>'
 if(!items.length)return '<p class="search-status">'+escape(t('search.empty'))+'</p>'
 return '<ul class="search-list">'+items.map(c=>{
  const key=escape(String(c?.id??'')+':'+String(c?.project??''))
  const owner=c?.project!=null?(c.projectName||t('nav.project')):t('nav.standalone')
  const meta=escape(owner)+(c?.updated?' · '+escape(fmt(c.updated)):'')
  const snippet=c?.snippet?'<span class="search-snippet">'+highlightSnippet(oneLine(c.snippet,320),query)+'</span>':''
  return '<li><button type="button" data-go="openSearchResult" data-id="'+key+'" class="search-item"><strong>'+(c?.pin?'★ ':'')+highlightSnippet(localizeChatTitle(c?.title),query)+'</strong><small>'+meta+'</small>'+snippet+'</button></li>'
 }).join('')+'</ul>'
}
const CHAT_SEARCH_OPEN_MS=220,CHAT_SEARCH_CLOSE_MS=160
const reducedMotion=()=>typeof matchMedia==='function'&&!!matchMedia('(prefers-reduced-motion: reduce)')?.matches
// 有入口元素时从入口中心放大；快捷键或找不到入口时从中间放大。
export function chatSearchOrigin(origin,dialog){
 const or=origin?.getBoundingClientRect?.(),dr=dialog?.getBoundingClientRect?.()
 if(!or||!dr||!(or.width>0&&or.height>0&&dr.width>0&&dr.height>0))return {origin:'50% 50%',scale:.92}
 const x=Math.max(0,Math.min(dr.width,or.left+or.width/2-dr.left))
 const y=Math.max(0,Math.min(dr.height,or.top+or.height/2-dr.top))
 return {origin:Math.round(x)+'px '+Math.round(y)+'px',scale:.24}
}
let chatSearchTicket=0,chatSearchTimer,chatSearchTrigger,chatSearchKeepFocus=false
let chatSearchOriginEl=null,chatSearchFrom=null,chatSearchAnim=null,chatSearchClosing=false,chatSearchAnimTicket=0
function chatSearchDialog(){
 let d=$('chat-search')
 if(d)return d
 d=document.createElement('dialog')
 d.id='chat-search';d.className='chat-search-page'
 document.body.append(d)
 d.addEventListener('cancel',e=>{e.preventDefault();closeChatSearch()})
 d.addEventListener('click',e=>{if(e.target===d)closeChatSearch()})
 d.addEventListener('close',()=>{
  clearTimeout(chatSearchTimer);chatSearchTicket++
  chatSearchAnimTicket++;chatSearchClosing=false
  chatSearchAnim?.cancel?.();chatSearchAnim=null
  chatSearchOriginEl=null;chatSearchFrom=null
  d.inert=false
  d.classList?.remove('is-opening','is-closing')
  if(d.style)d.style.transformOrigin=''
  d.replaceChildren?.()
  if(chatSearchKeepFocus){chatSearchKeepFocus=false;return}
  if(chatSearchTrigger?.isConnected)chatSearchTrigger.focus()
  else document.querySelector?.('[data-go=openChatSearch]')?.focus()
 })
 // 中文输入法合成期间不查询，合成结束再查。
 d.addEventListener('input',e=>{if(e.target.id==='chat-search-input'&&!e.isComposing)scheduleChatSearch()})
 d.addEventListener('compositionend',e=>{if(e.target.id==='chat-search-input')scheduleChatSearch()})
 d.addEventListener('keydown',e=>{
  if(e.target.id!=='chat-search-input'||e.isComposing)return
  // 打了字就先开找到的对话；没打字时回车是第一个常用操作。
  const first=e.target.value.trim()&&d.querySelector('.search-list .search-item')||d.querySelector('.search-item')
  if(e.key==='Enter'&&first){e.preventDefault();first.click()}
  else if(e.key==='ArrowDown'&&first){e.preventDefault();first.focus()}
 })
 return d
}
export function openChatSearch(origin=null){
 const d=chatSearchDialog()
 if(d.open)return
 chatSearchTrigger=origin?.isConnected?origin:document.activeElement
 chatSearchOriginEl=origin?.isConnected?origin:null
 chatSearchClosing=false
 chatSearchAnim?.cancel?.();chatSearchAnim=null
 d.inert=false
 d.classList?.remove('is-opening','is-closing')
 d.setAttribute('aria-label',t('search.placeholder'))
 d.innerHTML=chatSearchHtml()
 d.showModal()
 const from=chatSearchOrigin(chatSearchOriginEl,d)
 chatSearchFrom=from
 if(!reducedMotion()&&typeof d.animate==='function'){
  if(d.style)d.style.transformOrigin=from.origin
  d.classList?.add('is-opening')
  const ticket=++chatSearchAnimTicket
  const anim=d.animate([{transform:'scale('+from.scale+')',opacity:0},{transform:'scale(1)',opacity:1}],{duration:CHAT_SEARCH_OPEN_MS,easing:'cubic-bezier(.22,.85,.32,1)',fill:'none'})
  chatSearchAnim=anim
  const done=()=>{if(ticket===chatSearchAnimTicket){chatSearchAnim=null;d.classList?.remove('is-opening')}}
  if(anim?.finished?.then)anim.finished.then(done,done)
  else done()
 }else if(d.style){
  d.style.transformOrigin=''
 }
 $('chat-search-input')?.focus()
 runChatSearch('')
}
// 反向缩小淡出后再真正关闭；关闭中忽略重复触发并释放点击与焦点。
export function closeChatSearch(){
 const d=$('chat-search')
 if(!d?.open||chatSearchClosing)return Promise.resolve()
 chatSearchAnim?.cancel?.();chatSearchAnim=null
 d.classList?.remove('is-opening')
 if(reducedMotion()||typeof d.animate!=='function'){
  d.close()
  return Promise.resolve()
 }
 chatSearchClosing=true
 d.inert=true
 const to=chatSearchOriginEl?.isConnected?chatSearchOrigin(chatSearchOriginEl,d):(chatSearchFrom||{origin:'50% 50%',scale:.92})
 if(d.style)d.style.transformOrigin=to.origin
 d.classList?.add('is-closing')
 const ticket=++chatSearchAnimTicket
 const anim=d.animate([{transform:'scale(1)',opacity:1},{transform:'scale('+to.scale+')',opacity:0}],{duration:CHAT_SEARCH_CLOSE_MS,easing:'cubic-bezier(.4,0,1,1)',fill:'forwards'})
 chatSearchAnim=anim
 if(!anim?.finished?.then){
  chatSearchClosing=false;d.close()
  return Promise.resolve()
 }
 return anim.finished.catch(()=>{}).then(()=>{
  if(ticket!==chatSearchAnimTicket||!d.open)return
  d.close()
 })
}
function scheduleChatSearch(){
 clearTimeout(chatSearchTimer)
 chatSearchTimer=setTimeout(()=>runChatSearch($('chat-search-input')?.value??''),200)
}
async function runChatSearch(query){
 const ticket=++chatSearchTicket
 const slot=$('chat-search-results')
 if(!slot)return
 // 首次显示加载中；之后保留旧结果，只标记忙碌，避免每次输入都闪烁。
 if(slot.querySelector('.search-list'))slot.setAttribute('aria-busy','true')
 else slot.innerHTML=chatSearchResultsHtml(null)
 let html
 try{
  const items=await rpc({op:'searchChats',query:String(query).trim()})
  const actions=paletteHtml(query,companionNameOf()),list=Array.isArray(items)?items:[]
  html=actions+(list.length||!actions?chatSearchResultsHtml(list,query):'')
 }catch(e){html=chatSearchResultsHtml([],query,localize(e?.message||String(e)))}
 const now=$('chat-search-results')
 if(ticket!==chatSearchTicket||!now)return
 now.innerHTML=html
 now.removeAttribute('aria-busy')
}
const SETTINGS_TABS=['general','models','bot','security']
let settingsTab='general',settingsTrigger
export function settingsHtml(tab,isDesktop=desktop,st=state){
 const tabs=SETTINGS_TABS.map((key,i)=>
  '<button type="button" data-go="settingsTab" data-id="'+i+'" data-tab="'+key+'" aria-pressed="'+(key===tab)+'" class="tab'+(key===tab?' chosen':'')+'">'+escape(t('settings.'+key))+'</button>'
 ).join('')
 return '<header><h2 id="settings-title">'+escape(t('nav.settings'))+'</h2>'+btn('settingsClose','','close','small','',t('common.close'))+'</header>'+
  '<div class="settings-tabs">'+tabs+'</div><div id="settings-body">'+settingsBody(tab,isDesktop,st)+'</div>'
}
function settingsBody(tab,isDesktop,st){
 if(tab==='bot')return '<div id="bot-settings" class="bot-settings">'+escape(t('common.loading'))+'</div>'
 if(tab==='models')return '<div id="agent-settings">'+escape(t('agents.discovering'))+'</div>'+
  (isDesktop?'<div id="model-settings">'+escape(t('common.loading'))+'</div>':'')
 if(tab==='security'){
  return '<form id="permission-form">'+optionCards('permission',t('settings.globalPerm'),permissionItems(),state.settings?.permission||'ask',t('settings.globalPermNote')+' '+t('perm.boundary'))+'</form>'+managedSettingsHtml(st?.settings)+teamSettingsHtml(st?.settings?.tools)+'<h3>'+escape(t('shell.heading'))+'</h3><div id="shell-settings">'+shellSettingsHtml(st?.settings?.tools)+'</div>'+
   '<h3>'+escape(t('security.title'))+'</h3><div id="security-check">'+escape(t('common.loading'))+'</div>'+
   '<h3>'+escape(t('projPerm.title'))+'</h3><div id="project-permissions">'+escape(t('common.loading'))+'</div><h3>'+escape(t('desktop.panelTitle'))+'</h3><div id="desktop-settings">'+escape(t('common.loading'))+'</div>'
 }
 const langOpts=LANGS.map(l=>'<option value="'+l.id+'"'+(getLang()===l.id?' selected':'')+'>'+escape(l.label)+'</option>').join('')
 return '<label>'+escape(t('settings.language'))+'<select id="lang-select">'+langOpts+'</select></label>'+
  glowSettingsHtml(st?.settings?.tools)+
  nextIdeasSettingsHtml(st?.settings?.tools)+
  '<section id="project-root"><h3>'+tip('project.rootTitle','project.rootHint')+'</h3><p data-role="root">'+escape(t('common.loading'))+'</p>'+
  '<div class="group">'+btn('rootChange',t('project.rootChange'),'folder')+btn('rootReset',t('project.rootReset'))+'</div></section>'+
  '<div id="update-section"></div>'+archivedSectionHtml()+backupSectionHtml()
}
// ===== 全托管：只由用户亲手开，开之前把会怎样、什么仍然要问说清楚 =====
let sandboxBusy=false,sandboxSeq=0
// 沙箱开关：开/关合一的真实 switch 按钮，只留一个短状态词，说明收在悬停提示里。
export function sandboxSwitchHtml(sb){
 const on=!!sb?.on,unavail=sb?.ready===false,checked=on
 const word=t(on&&unavail?'sandbox.unavailable':on?'sandbox.on':'sandbox.off'),hint=t('sandbox.hint')
 return '<div class="sandbox-row" data-sandbox-row title="'+escape(hint)+'">'+
  '<button type="button" role="switch" class="sandbox-switch" data-go="sandboxToggle" aria-checked="'+(checked?'true':'false')+'" title="'+escape(hint)+'">'+
  '<span class="switch-track" aria-hidden="true"><i></i></span>'+
  '<span class="sandbox-name">'+escape(t('sandbox.label'))+'</span></button>'+
  '<span class="sandbox-state'+(checked&&!unavail?' on':'')+'" data-sandbox-state>'+escape(word)+'</span></div>'
}
function syncSandboxUi(busyNow=sandboxBusy){
 if(typeof document==='undefined')return
 const sb=state.settings?.sandbox,on=!!sb?.on,unavail=sb?.ready===false,checked=on
 const word=t(on&&unavail?'sandbox.unavailable':on?'sandbox.on':'sandbox.off')
 for(const row of document.querySelectorAll('[data-sandbox-row]')){
  const b=row.querySelector('[data-go=sandboxToggle]'),s=row.querySelector('[data-sandbox-state]')
  if(b){b.setAttribute('aria-checked',checked?'true':'false');b.disabled=busyNow}
  if(s){s.textContent=word;s.className='sandbox-state'+(checked&&!unavail?' on':'')}
 }
}
async function refreshSandbox(){
 const ticket=++sandboxSeq
 try{
  const r=await rpc({op:'sandboxGet'})
  // 期间如果用户刚点过开关，不让旧探针覆盖新结果。
  if(ticket!==sandboxSeq||!r)return
  if(!state.settings)state.settings={}
  state.settings.sandbox={on:!!r.on,ready:r.ready??null,kind:String(r.kind??'')}
  syncSandboxUi()
 }catch(e){if(!isUnknownOp(e))fail(e)}
}
async function toggleSandbox(btn){
 if(sandboxBusy||btn?.disabled)return
 const prev=state.settings?.sandbox?{...state.settings.sandbox}:{on:true,ready:null,kind:''}
 const nextOn=!prev.on
 sandboxBusy=true;++sandboxSeq;syncSandboxUi(true)
 try{
  const r=await rpc({op:'sandboxSet',on:nextOn})
  if(!state.settings)state.settings={}
  state.settings.sandbox={on:!!r?.on,ready:r?.ready??null,kind:String(r?.kind??'')}
 }catch(e){
  if(!state.settings)state.settings={}
  state.settings.sandbox=prev
  fail(e)
 }finally{
  sandboxBusy=false;syncSandboxUi(false)
 }
}
export const managedSettingsHtml=(settings={})=>'<h3>'+escape(t('managed.name'))+'</h3><label class="bot-check"><input type="checkbox" id="managed-on"'+(settings?.managed?' checked':'')+'><span>'+escape(t('managed.label'))+'</span></label><small class="desktop-note">'+escape(t('managed.desc'))+'</small>'+sandboxSwitchHtml(settings?.sandbox)
export function managedHtml(info,chat=null){
 const who=(info?.reviewers??[]).map(n=>helperIcon(n)+escape(n)).join('<em>×</em>')
 return '<div class="managed-intro"><ul>'+['free','review','stop','undo'].map((k,i)=>'<li>'+icon(['spark','team','lock','refresh'][i])+'<span><b>'+escape(t('managed.'+k))+'</b>'+escape(t('managed.'+k+'Desc'))+'</span></li>').join('')+'</ul>'+
  (info?.ready?'<p class="managed-pair"><small>'+escape(t('managed.pair'))+'</small>'+who+'</p>':'<p class="mnote">'+escape(t('managed.notReady'))+'</p>')+
  (info?.ready&&chat!=null?optionCards('scope',t('managed.scope'),[['chat',t('managed.scopeChat'),t('managed.scopeChatDesc')],['all',t('managed.scopeAll'),t('managed.scopeAllDesc')]],'chat'):'')+
  (info?.ready?'<label class="bot-check"><input type="checkbox" name="agree" required><span>'+escape(t('managed.agree'))+'</span></label>':'')+'</div>'
}
async function setManaged(on,chat=null){
 const own=chat==null?{}:chat===state.thread?.id?ownChat():{chat}
 await rpc({op:'managedSet',...own,on,...(on?{confirmed:true}:{})})
 if(state.settings&&chat==null)state.settings.managed=on
 tell(t(on?'managed.onDone':'managed.offDone'))
 if(state.thread)await refresh(undefined,false,state.thread.id)
}
/** 说明和确认；chat 为空时设的是所有对话的默认。 */
async function openManaged(chat=null){
 const info=await rpc({op:'managedGet',...(chat==null?{}:ownChat())})
 modal(t('managed.title'),managedHtml(info,chat),async v=>{
  if(!info.ready){setTimeout(()=>openSettings('models'));return}
  if(v.agree!=='on')throw Error(t('managed.agreeFirst'))
  if(v.scope==='all'){await setManaged(true);await rpc({op:'managedSet',...ownChat(),on:null})}
  else await setManaged(true,chat)
 },t(info.ready?'managed.turnOn':'managed.connect'))
 $('dialog').classList.add('managed-dialog')
}
/** 新装好的第一次：选完语言就说清楚两种干活方式，默认每步先问。 */
async function introManaged(){
 const info=await rpc({op:'managedGet'}).catch(()=>null);if(!info||anyDialogOpen())return
 modal(t('managed.introTitle'),optionCards('how','',[['off',t('managed.ask'),t('managed.askDesc')],['on',t('managed.name'),t('managed.desc')]],'off')+'<p class="mnote">'+escape(t('managed.introNote'))+'</p>',
  async v=>{if(v.how==='on')setTimeout(()=>openManaged().catch(fail))},t('managed.introOk'),'',true)
}
// 多智能体协作开关：默认开，主 agent 自己判断要不要分工。
export function teamSettingsHtml(tools={}){
 return '<h3>'+escape(t('team.heading'))+'</h3><label class="bot-check"><input type="checkbox" id="team-on"'+(tools?.team===false?'':' checked')+'><span>'+escape(t('team.label'))+'</span></label><small class="desktop-note">'+escape(t('team.note'))+'</small>'
}
// 命令执行三态：与后端 prefs.shell_mode（off/ask/auto）一致；只读当前值，改动走 setTools。
export function shellSettingsHtml(tools={}){
 const cur=['off','ask','auto'].includes(tools?.shell)?tools.shell:'ask'
 const opts=[['off',t('shell.opt.off')],['ask',t('shell.opt.ask')],['auto',t('shell.opt.auto')]]
  .map(([v,l])=>'<option value="'+v+'"'+(cur===v?' selected':'')+'>'+escape(l)+'</option>').join('')
 return '<label>'+escape(t('shell.label'))+'<select id="shell-mode">'+opts+'</select></label>'+
  '<small class="desktop-note">'+escape(t('shell.note'))+'</small>'+
  '<small class="desktop-note">'+escape(t('shell.note2'))+'</small>'
}
// 安全体检卡：只读展示后端扫描出的发现；文字一律当文本渲染，不代为处理。
// 发现项优先用按类型的本地文案；类型未知时如实显示后端给的原文。
function securityFindingText(f){
 const key='security.kind.'+f?.kind
 const text=t(key)
 return text===key?String(f?.message||''):text
}
export function securityCheckHtml(check){
 if(!check)return '<p>'+escape(t('security.loading'))+'</p>'
 if(check.error)return '<p class="danger" role="alert">'+escape(t('security.failed',{reason:check.error}))+'</p>'
 const all=Array.isArray(check.findings)?check.findings:[]
 const shown=all.slice(0,12)
 const head=check.ok?(check.warnings?t('security.warn',{warnings:check.warnings,remote:check.remoteMissingTransport}):t('security.ok',{remote:check.remoteMissingTransport})):t('security.bad')
 return '<p role="status">'+escape(head)+'</p>'+
  (shown.length?'<ul class="security-findings">'+shown.map(f=>'<li><code>'+escape(f.subject||'')+'</code> '+escape(securityFindingText(f))+'</li>').join('')+'</ul>':'')+
  (all.length>shown.length?'<small class="desktop-note">'+escape(t('security.more',{count:all.length-shown.length}))+'</small>':'')+
  '<div class="group">'+btn('securityCheck',t('security.rerun'))+'</div>'
}
async function loadSecurityCheck(slot){
 if(!slot)return
 const chat=state.thread?.id
 try{
  const check=await rpc({op:'securityCheck',chat:chat??null})
  if(slot.isConnected)slot.innerHTML=securityCheckHtml(check)
 }catch(x){if(slot.isConnected)slot.innerHTML=securityCheckHtml({error:x?.message||''})}
}
// 默认项目目录：只显示状态，改动由后端校验。
async function loadProjectRoot(box){
  if(!box)return
  const line=box.querySelector('[data-role=root]')
  try{
    const info=await rpc({op:'projectRoot'})
    line.textContent=info.root+(info.custom?'':' · '+t('project.rootDefault'))
  }catch(e){line.textContent=String(e?.message??e)}
}
function submitRow(label,extra=''){
 return '<footer>'+extra+'<button class="primary" type="submit">'+escape(label)+'</button></footer>'
}
function settingsForm(form,submit){
 form.onsubmit=async e=>{
  e.preventDefault()
  const button=form.querySelector('[type=submit]')
  button.disabled=true
  try{
   await submit(Object.fromEntries(new FormData(form)))
   if(form.isConnected)closeSettings()
  }catch(err){fail(err)}
  finally{button.disabled=false}
 }
}
function closeSettings(){
 $('settings').close()
 $('settings').replaceChildren()
 botUi.unmount()
 $('app').inert=false
 if(settingsTrigger?.isConnected)settingsTrigger.focus()
 else document.querySelector('[data-go=settings]')?.focus()
}
function openSettings(tab='general'){
 const d=$('settings')
 settingsTab=tab
 botUi.unmount()
 d.innerHTML=settingsHtml(tab)
 // Only the workspace is inert. Global permission, stop and update controls stay usable.
 if(!d.open){
  settingsTrigger=document.activeElement
  $('app').inert=true
  d.show()
 }
 d.querySelector('[aria-pressed=true]').focus()
 if(tab==='general'){
  loadProjectRoot($('project-root'))
  loadArchived()
  renderUpdateSection()
  if(desktop)loadUpdateStatus()
 }else if(tab==='security'){
  $('permission-form').onchange=e=>{
   // 保存完再允许改下一次，避免先后两次请求颠倒。
   const all=[...e.currentTarget.querySelectorAll('input')],permission=e.target.value
   for(const x of all)x.disabled=true
   rpc({op:'setPermission',permission}).then(()=>{tell(t('perm.saved'));return refresh()}).catch(x=>{fail(x);openSettings('security')}).finally(()=>{for(const x of all)x.disabled=false})
  }
  loadSecurityCheck($('security-check')).catch(fail)
  loadProjectPermissions($('project-permissions')).catch(fail)
  loadDesktopPanel($('desktop-settings')).catch(fail)
  refreshSandbox()
 }else if(tab==='models'){
  loadAgents($('agent-settings'))
  if(desktop)loadModels($('model-settings'))
 }else if(tab==='bot'){
  loadBotSettings().catch(fail)
 }
}
async function loadProjectPermissions(slot){
 if(!slot)return
 const chat=state.thread?.id
 if(chat==null){slot.innerHTML=projectPermissionsHtml(null);return}
 try{
  const info=await rpc({op:'permissionGet',chat})
  if(slot.isConnected)slot.innerHTML=projectPermissionsHtml(info)
 }catch{
  // 没有选定文件夹就读不到授权文件：如实说没有，而不是假装没有授权。
  if(slot.isConnected)slot.innerHTML=projectPermissionsHtml(null)
 }
}
// 本机助手：点开就能聊。每张卡写清现在能不能用、能做什么；要登录的直接打开它自己的登录。
export function localAgentHtml(a){
 const name=localizeName(a.label),c=a.card,code=c?.block?.code==='unsupported'?'':c?.block?.code
 const answered=c?.facts?.answered?.read||c?.facts?.answered?.chat
 const status=code?t('cap.block.'+code)+(c.block.until?t('cap.until',{time:botTime(c.block.until)}):''):c?.facts?.using?t('agents.using',{model:c.facts.using}):t(answered?'agents.ready':'agents.untried')
 const files=!['http','CLI'].includes(a.mode)
 const can=[t('agents.can.chat'),files?t('agents.can.files'):'',c?.facts?.policy?.bot==='allow'?t('agents.can.bot'):'',t('agents.can.team')].filter(Boolean)
 const dead=code==='missing'||code==='broken'
 const login=a.login&&!dead&&(code==='login'||c?.facts?.account!=='ok')
 return '<li class="agent-row" data-state="'+escape(code||'ok')+'">'+brandIcon(brandOf(a.id+' '+a.label)||a.id,name)+'<div><h4>'+escape(name)+'<small class="'+(code?'warn':answered?'ok':'')+'" role="status">'+escape(status)+'</small></h4><small class="can" title="'+escape(can.join(' · '))+'">'+escape(can.join(' · '))+'</small></div>'+
  (login?btn('agentLogin',t('agents.login'),'','small',escape(a.id),t('agents.loginHint',{name})):'')+
  btn('agentChat',t('agents.chat'),'','small'+(dead?'':' primary'),escape(a.id),t('agents.chatHint',{name}))+'</li>'
}
export function localAgentsHtml(local,more=[]){
 return '<h3>'+escape(t('agents.title'))+'</h3>'+(local.length?'<ul class="agent-list">'+usableFirst(local).map(localAgentHtml).join('')+'</ul>':'<p>'+escape(t('bot.agentNone'))+'</p>')+
  (more.length?'<p class="mnote">'+escape(t('agents.more',{names:more.map(localizeName).join(t('conn.sep'))}))+'</p>':'')
}
async function loadAgents(slot){
 try{
   const result=await rpc({op:'agents'})
   if(!slot.isConnected)return
   agents=result.agents;notices=result.notices
   slot.innerHTML=localAgentsHtml(agents.filter(a=>a.id!=='api-auto'),result.more)+
    notices.map(n=>'<small>'+escape(localize(n))+'</small>').join('')
   if(!agents.some(a=>a.id===selected))await loadAssistants();else refreshPicker()
 }catch(e){slot.textContent=localize(e.message)}
}
// 和某个本机助手开始聊：当前就是空白对话时直接用，否则新开一个。
async function chatWith(id){
 const th=state.thread
 const blank=th&&!activeKb&&mode==='chat'&&solo()&&th.kind!=='bot'&&!th.archived&&!isCompanionThread(state)&&!state.messages?.length&&!$('draft')?.value.trim()
 if(!blank){dropQueue();await draftSave;const chat=await rpc({op:'newStandalone'});activeKb=null;section='conversations';view='standalone';mode='chat';q='';rememberAgent(chat,id);await refresh(null,false,chat)}
 selected=id;rememberAgent(state.thread?.id,id)
 if($('settings').open)closeSettings()
 refreshPicker();$('draft')?.focus()
}
// 连接模型服务：选厂商就只剩密钥要填；地址和名称收在下面，想改也能改；“自定义”全部自己填。
let connectRegion='',connectPick=''
export function modelConnectHtml(info={connections:[]},region=connectRegion||(inZh()?'cn':'intl'),pick=connectPick){
 const zh=inZh(),p=providerById(pick),custom=pick==='custom'
 const used=new Set((info.connections||[]).filter(c=>!c.retired).map(c=>providerByBase(c.base)?.name))
 const tab=(id,label)=>'<button type="button" class="cn-cat'+(region===id?' on':'')+'" data-go="providerRegion" data-id="'+id+'" aria-pressed="'+(region===id)+'">'+escape(label)+'</button>'
 const head='<h3>'+escape(t('models.importHeading'))+'</h3><div class="cn-cats" role="group" aria-label="'+escape(t('models.importHeading'))+'">'+REGIONS.map(id=>tab(id,t('models.region.'+id))).join('')+tab('custom',t('models.region.custom'))+'</div>'
 const chips=region==='custom'?'':'<div class="provider-grid">'+providerGroups(region).map(g=>{
  const on=p&&g.some(x=>x.id===p.id)
  return '<button type="button" class="provider'+(on?' on':'')+'" data-go="providerPick" data-id="'+(on?p.id:g[0].id)+'" aria-pressed="'+!!on+'">'+brandIcon(brandOf(g[0].id)||g[0].id,g[0].name)+'<span>'+escape(zh?g[0].zh:g[0].name)+'</span>'+(used.has(g[0].name)?'<i title="'+escape(t('models.connected'))+'"></i>':'')+'</button>'
 }).join('')+'</div>'
 if(!p&&!custom)return head+chips+'<p class="mnote">'+escape(t('models.pickProvider'))+'</p>'
 const group=p?providerGroups(p.region).find(g=>g[0].name===p.name):[]
 const plans=group.length>1?'<div class="cn-cats provider-plans" role="group" aria-label="'+escape(t('models.plan'))+'">'+group.map(x=>'<button type="button" class="cn-cat'+(x.id===p.id?' on':'')+'" data-go="providerPick" data-id="'+x.id+'" aria-pressed="'+(x.id===p.id)+'">'+escape(planName(x,zh)||t('models.planPay'))+'</button>').join('')+'</div>':''
 const saved=p?(info.connections||[]).find(c=>c.base===p.base):null
 const kinds=['auto','openai','responses','anthropic','gemini','ollama'],now=saved?.protocol||(p?'openai':'auto')
 const wire='<label>'+escape(t('models.protocolField'))+'<select name="protocol">'+kinds.map(k=>'<option value="'+k+'"'+(k===now?' selected':'')+'>'+escape(t('models.protocol.'+k))+'</option>').join('')+'</select></label>'
 const place='<label>'+escape(t('models.endpointField'))+'<input name="endpoint" required maxlength="400" autocomplete="off" spellcheck="false" placeholder="https://" value="'+escape(p?.base||'')+'"></label>'+wire+
  '<label>'+escape(t('models.labelField'))+'<input name="label" maxlength="80" autocomplete="off" placeholder="'+escape(t('models.labelPlaceholder'))+'" value="'+escape(saved?.label&&!/[./]/.test(saved.label)?saved.label:providerName(p,zh))+'"></label>'
 const local=p?.region==='local'
 const key='<label>'+escape(t(local||custom?'models.keyOptional':saved?.hasKey?'models.keyField':'models.keyOnly'))+'<input type="password" autocomplete="off" name="key"></label>'+
  (p?.keys?'<a class="key-link" href="'+escape(p.keys)+'" target="_blank" rel="noreferrer">'+escape(t('models.getKey',{name:zh?p.zh:p.name}))+'</a>':'')
 return head+chips+'<div class="provider-form">'+(p?'<h4>'+escape(zh?p.zh:p.name)+'</h4>'+plans+key+'<details class="madd"><summary>'+escape(t('models.changeAddress'))+'</summary>'+place+'</details>':place+key)+
  '<label id="model-names" hidden>'+escape(t('models.namesField'))+'<input name="names" maxlength="800" autocomplete="off" spellcheck="false" placeholder="'+escape(t('models.namesPlaceholder'))+'"></label>'+
  // 测试只验证这组地址与 Key 能否列出模型，不改动已保存连接；type=button，不触发表单提交。
  '<div id="model-pick"></div><div class="model-test"><small id="model-test-result" role="status"></small>'+btn('modelTest',t('models.testBtn'))+submitRow(t('models.importBtn'))+'</div></div>'
}
const MANY_MODELS=30
const typedNames=form=>String(form.elements.names?.value??'').split(/[\s,，、;；]+/).filter(Boolean)
const connectValues=form=>({endpoint:form.elements.endpoint?.value??'',key:form.elements.key?.value??'',label:form.elements.label?.value??'',...(form.elements.protocol?{protocol:form.elements.protocol.value}:{})})
function modelNote(msg,ok){const out=$('model-test-result');if(!out)return;out.textContent=msg;out.classList.toggle('ok',ok);out.classList.toggle('danger',!ok)}
function modelConnectFailed(e){
 modelNote(localize(e?.message||String(e)),false)
 // 服务没有模型列表：就地多问一个模型名，不用换地方填。
 if(needsModelName(e?.raw)&&$('model-names')){$('model-names').hidden=false;$('model-names').querySelector('input').focus()}
}
function paintConnect(keep={}){
 const form=$('model-connect');if(!form)return
 form.innerHTML=modelConnectHtml(modelInfo)
 for(const [name,value] of Object.entries(keep))if(form.elements[name])form.elements[name].value=value
 form.elements.key?.focus()
}
function showModelPick(list,checked=true){
 const box=$('model-pick');if(!box)return
 box.innerHTML=list.length?'<fieldset class="mpick"><legend>'+escape(t('models.pickLegend',{count:list.length}))+'</legend>'+
  (list.length>12?'<input id="model-filter" type="search" autocomplete="off" placeholder="'+escape(t('models.filter'))+'" aria-label="'+escape(t('models.filter'))+'">':'')+
  list.map(m=>'<label class="mpick-row"><input type="checkbox" name="pick" value="'+escape(m.name)+'"'+(checked?' checked':'')+'><span>'+escape(m.name)+'</span>'+
   (m.vision?'<i class="tag">'+escape(t('models.tagVision'))+'</i>':'')+(m.reasoning?'<i class="tag">'+escape(t('models.tagReasoning'))+'</i>':'')+'</label>').join('')+
  '<div class="mpick-actions">'+btn('modelPickAll',t('models.pickAll'),'','small')+btn('modelPickNone',t('models.pickNone'),'','small')+
  '</div></fieldset>':''
}
async function submitModelConnect(form){
 const button=form.querySelector('[type=submit]')
 if(button.disabled)return
 const names=typedNames(form),plan=modelImportPayload(connectValues(form),document)
 if(plan.blocked){modelNote(t('models.pickNoneChosen'),false);return}
 if(names.length&&!plan.payload.models)plan.payload.models=names
 button.disabled=true;modelNote(t('models.testing'),true)
 try{
  // 模型太多的平台先让用户挑，不一股脑全塞进来。
  if(!plan.payload.models){
   const found=await rpc({op:'modelTest',...plan.payload})
   if(found.count>MANY_MODELS){showModelPick(found.models,false);modelNote(t('models.pickMany',{count:found.count}),true);return}
  }
  const r=await rpc({op:'modelConnect',...plan.payload})
  if(r.count){selected='api-auto';try{localStorage.setItem('assistant',selected)}catch{}rememberAgent(state.thread?.id,selected)}
  tell(t('models.savedToast',{total:r.total,added:r.added,removed:r.removed,count:r.count,enabledSuffix:''}))
  connectPick='';await showModels(r);paintConnect();loadAssistants()
 }catch(e){modelConnectFailed(e)}
 finally{button.disabled=false}
}
async function loadModels(slot){
 try{
   const info=await rpc({op:'modelInfo'})
   if(!slot.isConnected)return
   modelInfo=info
   slot.innerHTML='<div id="model-panel">'+modelPanel(info)+'</div>'+
    '<form id="model-connect">'+modelConnectHtml(info)+'</form>'+
    '<details class="madd"><summary>'+escape(t('models.addSummary'))+'</summary><div class="group"><label>'+escape(t('models.addConn'))+'<select id="m-conn">'+connOptions(info)+'</select></label><label>'+escape(t('models.addName'))+'<input id="m-name" maxlength="200" autocomplete="off"></label></div>'+
    '<div class="group"><label>'+escape(t('models.addQuality'))+'<input id="m-quality" type="number" min="0" max="1" step="0.01" placeholder="'+escape(t('models.autoEstimate'))+'"></label><label>'+escape(t('models.addCost'))+'<input id="m-cost" type="number" min="0" max="1" step="0.01" placeholder="'+escape(t('models.autoEstimate'))+'"></label><label>'+escape(t('models.addReasoning'))+'<select id="m-reason"><option value="">'+escape(t('models.autoEstimate'))+'</option><option value="1">'+escape(t('models.supported'))+'</option><option value="0">'+escape(t('models.unsupported'))+'</option></select></label></div>'+
    btn('modelAdd',t('models.addBtn'),'plus')+'</details>'
   const form=$('model-connect')
   form.onsubmit=e=>{e.preventDefault();void submitModelConnect(form)}
   form.oninput=e=>{
    if(e.target.id==='model-filter'){const q=e.target.value.trim().toLowerCase();for(const row of form.querySelectorAll('.mpick-row'))row.hidden=!row.textContent.toLowerCase().includes(q);return}
    // 换了地址或密钥，之前列出的清单就不作数了。
    if(['endpoint','key'].includes(e.target.name)&&$('model-pick')?.innerHTML){$('model-pick').innerHTML='';modelNote('',true)}
   }
   modelWatch()
 }catch(e){slot.textContent=localize(e.message)}
}
// 导入模型时尊重当前勾选：有清单就只导入勾选的，一个没勾就不导入，绝不退化成全部导入。
export function pickedModels(root){
  const boxes=[...(root?.querySelectorAll?.('#model-pick input[name=pick]')??[])]
  return {listed:boxes.length>0,picked:boxes.filter(x=>x.checked).map(x=>x.value)}
}
export function setAllPicked(root,on){
  // 全选只选筛出来的；全不选连筛掉的也清空，不会留下看不见的勾。
 for(const x of root?.querySelectorAll?.('#model-pick input[name=pick]')??[])if(!on||!x.closest?.('.mpick-row')?.hidden)x.checked=!!on
}
export function modelImportPayload(values,root){
  const {listed,picked}=pickedModels(root)
  if(listed&&!picked.length)return {blocked:true}
  return {blocked:false,payload:listed?{...values,models:picked}:{...values}}
}
function rerenderCurrentView(){
 if($('draft')&&state.thread&&!state.thread.archived)state.thread.draft=$('draft').value
 if(activeKb){
  renderGlobalBars()
  const aside=document.querySelector('aside')
  if(aside)aside.innerHTML=asideHtml()
  activeKb.rerender()
 }else{
  render(true)
  renderGlobalBars()
 }
 renderUpdateBanner()
 renderOnboard()
}
let modelInfo
const score=v=>Math.round(Number(v)*100)
function connOptions(info){return info.connections.filter(c=>!c.retired).map(c=>'<option value="'+c.id+'">'+escape(connLabel(c))+'</option>').join('')}
// 没起名字的连接默认叫域名；认得出厂商就显示厂商名。
const connLabel=c=>{const p=providerByBase(c.base);return p&&/[./]/.test(c.label)?providerName(p,inZh()):c.label}
// 等待区：额度用完或密钥失效的连接，连同它的模型一起自动收进来，不再混在可用的里面。
// 密钥保留；恢复可用后提醒，由用户决定要不要接着用。
function retiredRow(c,models=[]){
 const r=c.retired,ready=r.readyAt>0&&!r.dismissed
 const why=t(r.reason==='quota'?'models.retiredQuota':'models.retiredKey')
 // 自己安排的试探间隔都在一小时内；更久的是服务商给的恢复时间。
 const until=r.reason==='quota'&&r.retryAt>Date.now()+61*60*1000
 const state=r.dismissed?t('models.retiredMuted'):ready?t('models.retiredReady'):until?t('models.retiredUntil',{date:new Date(r.retryAt).toLocaleDateString(localeTag(),{month:'long',day:'numeric'})}):t(r.reason==='quota'?'models.retiredWaiting':'models.retiredNewKey')
 return '<li class="mrow retired'+(ready?' ready':'')+'"><span class="mname">'+escape(connLabel(c))+
  '<small class="why">'+escape(t('models.retiredWhy',{why,state}))+'</small></span>'+
  btn('modelRestore',t('models.restoreBtn'),'','small'+(ready?' primary':''),c.id,t('models.restoreHint',{label:connLabel(c)}))+
  (ready?btn('modelSnooze',t('models.snoozeBtn'),'','small',c.id,t('models.snoozeHint',{label:connLabel(c)})):'')+
  (!r.dismissed?btn('modelDismiss',t('models.dismissBtn'),'','small',c.id,t('models.dismissHint',{label:connLabel(c)})):'')+
  btn('modelDrop',t('common.delete'),'','small danger',c.id,t('models.dropHint'))+
  (models.length?'<details class="retired-models"><summary>'+escape(t('models.retiredModels',{count:models.length}))+'</summary><p>'+models.map(m=>'<span>'+escape(m.name)+'</span>').join('')+'</p></details>':'')+'</li>'
}
export function modelPanel(info){
 const live=info.connections.filter(c=>!c.retired),liveIds=new Set(live.map(c=>c.id))
 const retired=info.connections.filter(c=>c.retired)
 const waiting=retired.length?'<h3>'+tip('models.retiredHeading','models.retiredNote')+'</h3><ul class="mlist">'+retired.map(c=>retiredRow(c,info.models.filter(m=>m.connection===c.id))).join('')+'</ul>':''
 const conns=live.map(c=>'<li class="mrow"><span class="mname">'+escape(connLabel(c))+'<small>'+escape(c.base)+'</small></span><b class="ok">'+escape(t('models.statusActive'))+'</b><small>'+escape(t('models.connMeta',{count:c.count,keyStatus:c.hasKey?t('models.keySaved'):t('models.keyNone')}))+'</small>'+
   btn('modelRefresh',t('common.refresh'),'','small',c.id,t('models.refreshHint',{label:connLabel(c)}))+btn('modelDrop',t('common.delete'),'','small danger',c.id,t('models.dropHint'))+'</li>').join('')
 const own=info.models.filter(m=>liveIds.has(m.connection)),names=new Map(live.map(c=>[c.id,connLabel(c)]))
 const models=own.map(m=>'<li class="mrow'+(m.enabled?'':' off')+'"><span class="mname">'+escape(m.name)+'<small>'+escape(names.get(m.connection))+'</small></span><b>'+escape(m.source==='manual'?t('models.sourceManual'):t('models.sourceAuto'))+'</b><small>'+escape(t('models.meta',{quality:score(m.quality),cost:score(m.cost),reasoning:m.reasoning?t('models.tagReasoning'):'',vision:m.vision?t('models.tagVision'):''}))+'</small>'+
   btn('modelToggle',m.enabled?t('models.disable'):t('models.enable'),'','small',m.id,m.enabled?t('models.toggleDisableHint',{name:m.name}):t('models.toggleEnableHint',{name:m.name}))+btn('modelRemove',t('common.delete'),'','small danger',m.id,t('models.removeHint',{name:m.name}))+'</li>').join('')
 const l=info.last
 const metrics=l?'<small>'+escape(t('models.lastRoute',{reason:localizeRouteReason(l.reason),provider:l.provider?' · '+l.provider:''}))+'<br>'+escape(t('models.lastTokens',{input:l.input??t('common.unknown'),output:l.output??t('common.unknown'),cached:l.cached??t('common.unknown'),ms:l.ms}))+'</small>':''
 return (live.length?'<h3>'+escape(t('models.connections'))+'</h3><ul class="mlist">'+conns+'</ul>':'')+
  (own.length?'<details class="bot-fold"><summary>'+escape(t('models.sectionTitle',{count:info.count,total:own.length}))+'</summary><ul class="mlist">'+models+'</ul>'+metrics+'</details>':'')+waiting
}
// 面板开着且等待区有连接时，每 30 秒重取一次：额度回来后的提示不用用户手动刷新。
let modelWatchTimer=null
function modelWatch(){
 clearTimeout(modelWatchTimer)
 if(!document.querySelector('#model-panel')||!modelInfo?.connections?.some(c=>c.retired))return
 modelWatchTimer=setTimeout(async()=>{
  if(!document.querySelector('#model-panel'))return
  try{const info=await rpc({op:'modelInfo'});modelInfo=info;if($('model-panel'))$('model-panel').innerHTML=modelPanel(info)}catch{}
  modelWatch()
 },30000)
}
async function showModels(info){
 modelInfo=info
 if($('model-panel'))$('model-panel').innerHTML=modelPanel(info)
 if($('m-conn'))$('m-conn').innerHTML=connOptions(info)
 if(!info.count&&selected==='api-auto')selected=''
 if($('agent-settings'))loadAgents($('agent-settings'))
 modelWatch()
 await refresh()
}
// 斜杠命令：执行在服务层，这里只把结果落到界面（切换会话、换助手、打开选择面板）。
async function applySlash(r){
 const s=r.session??{}
 if(r.effect==='clear'&&s.chat===null&&!('project' in s))return void await perform(solo()?'newStandalone':'new')
 if('agent' in s)await perform('pickAgent',s.agent??'api-auto')
 if('project' in s&&(s.project??null)!==(solo()?null:state.current?.id??null))await switchScope(s.project==null?'standalone':'project',s.project??undefined,s.project==null?'conversations':'projects')
 if(s.chat&&s.chat!==state.thread?.id)await perform('open',s.chat)
 else if(r.effect==='reload'||'chat' in s)await refresh()
 if(r.effect==='pick-session')openChatSearch()
 else if(r.effect==='pick-model'||r.effect==='pick-agent')await perform('agents')
 if(r.send){$('draft').value=r.send;state.thread.draft=r.send;await perform('save')}
}
const slashUi=createSlashUi({doc:()=>document,rpc:msg=>rpc(msg),t,escape,getLang,fail,apply:applySlash,context:()=>({project:solo()?null:state.current?.id??null,chat:state.thread?.id??null,agent:selected||null})})
async function mutate(op,data={}){await rpc(payload(op,data));await refresh()}
function switchScope(scope,project,page,nextMode='chat'){
 // Finish each select/open before resolving the next workspace or entering knowledge.
 const change=scopeChange.then(()=>applyScope(scope,project,page,nextMode))
 scopeChange=change.catch(()=>{})
 return change
}
async function applyScope(scope,project,page,nextMode){
 // Resolve the remembered project or standalone chat before saving the scope.
 if(scope==='project'){
  if(!project&&state.projects.length)project=(await rpc({op:'state',scope})).current?.id
  if(project)await rpc({op:'select',project})
 }else if(!solo()){
  const current=await rpc({op:'state',scope})
  const regular=section==='companion'||isCompanionThread(current,companionUi.info)||current.thread?.kind==='bot'
   const target=regular?await rpc({op:'ensureChat'}):current.thread?.id
   if(target)await rpc({op:'open',chat:target})
 }
 activeKb=null
 section=page;view=scope;mode=nextMode;q='';composing=false
 await refresh(project)
 $('draft')?.focus()
}
// 把当前对话或 Bot 的目录设为用户刚选的那个。亲手选定即视为允许，不再要求二次确认。
async function applyFolder(path){
 const th=state.thread;path=String(path||'').trim()
 if(!th||th.archived||!path)return
 if(th.kind==='bot'){
  await rpc({op:'botUpdate',id:th.id,workdir:path,allow:true})
  await refresh(undefined,false,th.id);await botUi.reload()
  tell(t('folder.done',{name:folderName(path)}));return
 }
 const target=(state.projects||[]).find(p=>folderKey(p.path)===folderKey(path))
 if(target){
  dropQueue()
  const r=await rpc({op:'chatToProject',chat:th.id,project:target.id})
  await switchScope('project',r.project,'projects')
  section='projects';mode='chat';q='';composing=false
  await refresh(r.project,false,r.chat)
  const ac=state.thread?.access
  if(ac?.dir&&ac.mode==='ask'&&ac.decision==='none'){await rpc(payload('decideDir',{allow:true,path:ac.dir}));await refresh()}
  tell(t('move.done'));return
 }
 await rpc({op:'setWorkdir',chat:th.id,path,allow:true})
 await refresh();tell(t('folder.done',{name:folderName(path)}))
}
const folderChoices=()=>moveFolders(state).filter(x=>folderKey(x.path)!==folderKey(folderState(state).dir))
async function perform(action,id,source){
 if(action==='sandboxToggle')return toggleSandbox(source)
 if(action==='refsToggle'){refUi.open=!refUi.open;return paintRefs()}
 if(action==='refsDrop'||action==='refsKeep'){
  const key=String(id??'')
  if(action==='refsDrop')refUi.excluded.add(key);else refUi.excluded.delete(key)
  return paintRefs()
 }
 if(action.startsWith('group'))return groupAction(action,id)
 const urgent=['desktopStop','desktopResume','desktopContinue','desktopConfirmAllow','desktopConfirmDeny','desktopConfirmClose'].includes(action)
 if(!urgent){
  if(busy&&action!=='close')return tell(t('common.saving'))
  await draftSave
 }
 const th=state.thread
 if(action==='collect'||action==='knowledge'){
   if(action==='knowledge')await scopeChange
   if(activeKb&&action==='knowledge')return
   const ticket=++seq
   clearTimeout(pollTimer)
   const m=action==='collect'?state.messages.find(x=>x.id===id):null
   const seed=m?{text:m.body,source:t('chat.msgSource',{space:state.current?.name||t('nav.standalone'),title:th.title,id:m.id})}:undefined
   const root=document.createElement('main')
   let kb
   try{kb=await knowledgeView(root,{rpc,escape,tell,desktop,seed})}
   catch(e){if(ticket===seq)schedulePoll();throw e}
   if(ticket!==seq)return
   activeKb=kb;section='knowledge'
   document.querySelector('main').replaceWith(root)
   document.querySelector('aside').innerHTML=asideHtml()
   renderGlobalBars()
   if(seed)$('k-text')?.focus()
   return
 }
 if(['board','chat'].includes(action)){
   const filtering=mode!=='board'&&action!=='board'&&!!document.querySelector('.context.expanded')
   mode=action;q='';composing=false;await refresh(undefined,filtering)
   if(action==='chat')$('draft')?.focus()
   return
 }
 switch(action){
 case 'toggleBotList':toggleBotList(document.querySelector('[data-go=toggleBotList]'),$('bot-nav-list'));break
 case 'toggleHistory':{
   historyCollapsed=!historyCollapsed
   $('project-history').hidden=historyCollapsed
   document.querySelector('[data-go=toggleHistory]').setAttribute('aria-expanded',String(!historyCollapsed))
   if(!historyCollapsed)document.querySelector('.project.active')?.scrollIntoView({block:'nearest'})
   break}
 case 'previewArchive':await previewArchive(id);break
 case 'toggleList':{
   const expanded=document.querySelector('.context').classList.toggle('expanded')
   document.querySelector('.toggle-list').setAttribute('aria-expanded',String(expanded))
   break}
 case 'conversations':{
   // 「对话」板块只承载普通独立对话；在 Aevra 里点「对话」要真正切回普通对话。
   const inCompanion=isCompanionThread(state,companionUi.info)
   if(section==='conversations'&&solo()&&!inCompanion&&state.thread?.kind!=='bot'&&state.thread){$('draft')?.focus();break}
   if(inCompanion||solo()&&state.thread?.kind==='bot'){
    // Aevra 的专用对话不算普通对话：回到最近一条普通独立对话，没有就新建一条。
    const cmpId=companionUi.info?.chat
    const plain=(state.chats||[]).find(c=>String(c.id)!==String(cmpId)&&c.kind!=='bot')
    await botUi.openChat(plain?plain.id:await rpc({op:'newStandalone'}))
   }else await switchScope('standalone',undefined,'conversations')
   break}
 case 'projects':await switchScope('project',state.current?.id,'projects');break
 case 'connectors':await openCaps();break
 case 'workbench':if(source?.closest?.('#dock-tabs')&&dockView==='files')break;await toggleWorkbench();break
 case 'web':if(dockView!=='web')showWeb();else if(!source?.closest?.('#dock-tabs')){dockView=wbHere()?'files':'';syncDock()}break
 case 'dockClose':if(dockView==='files')await closeWorkbench();else{dockView='';syncDock()}break
 case 'ops':await openOps();break
 case 'permanent':document.querySelector('.bot-overview-body')?.closest('dialog')?.close();await openPermanent();break
  case 'tellCompanion':closeSettings();await perform('companion');insertIntoDraft(t('glow.example'));break
  case 'companion':{
   // 入口是持久的：打开已有的专用对话，没有才新建；只有真有未读报告时才弹报告。
   try{
    const {chat}=await rpc({op:'companionOpen'})
    companionUi.info={...companionUi.info,chat}
    await botUi.openChat(chat)
    await loadCompanion()
    if(companionUi.info.unseen)await openCompanionReports()
   }catch(e){tell(String(e?.message??e))}
   break}
  case 'companionReports':{
   try{await openCompanionReports()}catch(e){tell(String(e?.message??e))}
   break}
  case 'companionRename':toggleRename(true);break
  case 'companionRenameCancel':toggleRename(false);break
 case 'settings':openSettings();break
 case 'agents':openSettings('models');break
 case 'pickAgent':selected=String(id);rememberAgent(th?.id,selected);try{localStorage.setItem('assistant',selected)}catch{}refreshPicker();$('draft')?.focus();break
 case 'settingsTab':if(SETTINGS_TABS[id]!==settingsTab)openSettings(SETTINGS_TABS[id]);break
 case 'settingsClose':closeSettings();break
 case 'openBots':await botUi.overview();break
 case 'backupExport':await backupUi.exportAll(!!$('backup-keys')?.checked,document.querySelector('[data-go=backupExport]'));break
 case 'backupPick':$('backup-file')?.click();break
 case 'close':$('dialog').close();break
 case 'optimize':await optimizeDraft();break
 case 'optUndo':undoOptimize();break
 case 'newProject':{
   const info=await rpc({op:'projectRoot'}).catch(()=>null)
   modal(t('project.newTitle'),'<input name="name" required autofocus maxlength="120" autocomplete="off" placeholder="'+escape(t('project.nameField'))+'" aria-label="'+escape(t('project.nameField'))+'"><p class="target-path" data-role="target"></p>',async v=>{
    const made=await rpc({op:'projectCreate',name:v.name})
    section='projects';view='project';q='';mode='chat';await refresh(made.id)
   },t('project.newBtn'),btn('addFolder',t('project.pickExisting'),'folder','','',t('project.pathNote')),true)
   bindProjectTarget(info?.root??'')
   break}
 case 'projectUsage':await openProjectUsage();break
 case 'rootChange':{
   const info=await rpc({op:'projectRoot'})
   modal(t('project.rootTitle'),field(t('project.rootField'),'path',info.root)+btn('pick',t('common.browseFolder'),'folder'),async v=>{
    await rpc({op:'setProjectRoot',path:v.path})
    await loadProjectRoot($('project-root'))
   })
   break}
 case 'rootReset':{
   await rpc({op:'setProjectRoot',path:null})
   await loadProjectRoot($('project-root'))
   break}
 // 新建弹窗里改选已有文件夹：选中就直接加入。
 case 'addFolder':{
  const path=await pickFolder();if(!path)break
  const p=await rpc({op:'add',path});if($('dialog').open)$('dialog').close()
  section='projects';view='project';q='';mode='chat';await refresh(p);break}
 case 'relink':{
   modal(t('project.relinkTitle'),field(t('project.pathField'),'path',state.current.path)+btn('pick',t('common.browseFolder'),'folder','','',t('project.pathNote')),async v=>{
    const p=await rpc(payload(action,{path:v.path}));section='projects';view='project';q='';mode='chat';await refresh(p||state.current?.id)
   });break}
 // 项目弹窗里选完就直接提交，不用再点一次保存。
 case 'pick':{const field=$('dialog').querySelector('[name=path]'),p=await pickFolder(field?.value);if(p&&field?.isConnected){field.value=p;field.form?.requestSubmit?.()}break}
 case 'pickHere':{const p=await pickFolder(folderState(state).dir);if(p){if($('dialog').open)$('dialog').close();await applyFolder(p)}break}
 case 'useFolder':{const x=folderChoices()[id];if(x){if($('dialog').open)$('dialog').close();await applyFolder(x.path)}break}
 case 'switchAgent':return perform('agents')
 case 'resend':{
  const from=unansweredId(state.messages),bot=th?.kind==='bot'
  if(from==null||busy||pending()||!th||th.archived)break
  const agent=bot?'api-auto':String(id),context=chatContext()
  if(!bot){selected=agent;rememberAgent(th.id,agent);try{localStorage.setItem('assistant',agent)}catch{}refreshPicker()}
  if(!await approveSend(agent,bot)||!sameChat(context,chatContext())||busy)break
  await sendMessage({...context,text:'',agent,resend:from});break}
 case 'crewPick':setDraft(t('crew.pick',{name:id}));break
 case 'starter':{
  const idea=ideas.view?.items[Number(id)];if(!idea)break
  if(!await fillDraftFromIdea(idea.prompt,cur=>ideas.view.items.some(x=>x.prompt===cur)))break
  rpc({op:'ideaUsed',title:idea.title}).catch(()=>{})
  break}
 case 'nextIdea':{
  const text=nextIdeas.items[Number(id)];if(!text)break
  await fillDraftFromIdea(text,cur=>nextIdeas.items.includes(cur))
  break}
 case 'ideasMore':if(ideas.chat===state.thread?.id&&!ideas.view?.busy)await loadIdeas(ideas.chat,true);break
 case 'aside':if(aside.from!=null){dockView='aside';syncDock();paintAside()}break
 case 'quoteUse':if(picked){setExtra({quote:picked});getSelection()?.removeAllRanges();$('select-bar')?.remove();$('draft')?.focus()}break
 case 'quoteAside':if(picked){const q=picked;getSelection()?.removeAllRanges();$('select-bar')?.remove();openAside(q)}break
 case 'quoteDrop':setExtra({quote:''});$('draft')?.focus();break
 case 'attachRemove':{const x=draftExtra(),i=Number(id)||0,n=x.images.length,p=x.paths[i-n];if(p)rpc({op:'attachDrop',...ownChat(),path:p.path}).catch(()=>{});setExtra(i<n?{images:x.images.filter((_,k)=>k!==i)}:{paths:x.paths.filter(y=>y!==p)});break}
 case 'asideRemove':{const p=aside.paths[Number(id)||0];if(p){aside.paths=aside.paths.filter(x=>x!==p);rpc({op:'attachDrop',scope:'standalone',project:null,chat:aside.chat,path:p.path}).catch(()=>{});paintAside()}break}
 case 'attach':{
  const r=source.getBoundingClientRect(),menu=placeMenu(attachMenuHtml(),r.left,r.top)
  menu.style.top=Math.max(4,r.top-menu.offsetHeight-6)+'px'
  bindSidebarMenuKeys(menu,source);break}
 // 还没有文件夹的对话：选中的就是它工作的文件夹；已经有了，或是伙伴对话，就随这条消息带上。
 case 'attachFolder':{
  closeMsgMenu();if(!th||th.archived)break
  if(!folderState(state).dir&&!isCompanionThread(state)){await perform('folder');break}
  const chat=th.id,own=ownChat(),picked=await pickFolder();if(!picked)break
  const {path}=await rpc({op:'attachPick',...own,path:picked})
  const had=draftExtra(chat).paths;if(!had.some(p=>p.path===path))setExtra({paths:[...had,{name:folderName(path),path,dir:true}]},chat)
  if(state.thread?.id===chat)$('draft')?.focus()
  break}
 case 'attachFiles':{closeMsgMenu();const f=document.createElement('input');f.type='file';f.multiple=true;f.onchange=()=>addFiles(fileItems(f.files)).catch(fail);f.click();break}
 case 'tocGo':focusMessage(id,{log:$('log')});{const el=document.querySelector('#log article.msg[data-msg="'+id+'"]');el?.scrollIntoView({block:'start',behavior:reducedMotion()?'auto':'smooth'})}break
 case 'cmdk':chatSearchKeepFocus=true;await closeChatSearch();return perform(id)
 case 'preview':if(madeUi.view){dockView='preview';syncDock()}break
 case 'securityCheck':{await loadSecurityCheck($('security-check'));break}
 case 'editsReview':{
  if(runInfo.reviews.get(id)?.running)break
  runInfo.reviews.set(id,{running:true});decorateRuns()
  try{runInfo.reviews.set(id,await rpc({op:'editsReview',chat:th?.id,run:id}))}
  catch(x){runInfo.reviews.set(id,{ok:false,reason:x?.message||''})}
  decorateRuns()
  break}
 case 'editsApply':case 'editsUndo':case 'editsDiscard':{
  const d=runInfo.diffs?.get(id);if(action==='editsApply'&&!(d&&d.complete))break
  try{await rpc({op:action,chat:th?.id,run:id,...(action==='editsApply'?{hash:d.hash}:{})});tell(t('edits.done.'+action))}
  finally{runInfo.diffs?.delete(id);await loadRuns()}
  break}
 case 'runCase':{const r=await rpc({op:'runCase',chat:th?.id,run:id});await navigator.clipboard.writeText(r.text);tell(t('run.caseCopied'));break}
 case 'webAllow':case 'webDeny':case 'webAlways':await rpc({op:'webDecision',chat:th?.id,run:id,allow:action!=='webDeny',...(action==='webAlways'?{always:true}:{})});pollRun();break
 case 'commandAllow':case 'commandAlways':case 'commandDeny':await rpc({op:'commandDecision',chat:th?.id,run:id,allow:action!=='commandDeny',...(action==='commandAlways'?{always:true}:{})});runInfo.ask.delete(id);pollRun();break
 // 用户勾选任务清单：只改宿主保存的那一份，界面按返回的清单重绘。
 case 'todoToggle':{
  const [rid,idx]=String(id??'').split(':'),run=Number(rid),index=Number(idx)
  if(!Number.isSafeInteger(run)||!Number.isSafeInteger(index))break
  const r=await rpc({op:'todoToggle',chat:th?.id,run,index})
  runInfo.todo.set(run,Array.isArray(r?.items)?r.items:[])
  decorateRuns()
  break}
 case 'permissionRevoke':case 'permissionClear':{
  const [cap,...rest]=String(id??'').split('|'),key=rest.join('|')
  if(!cap)break
  await rpc({op:action,chat:th?.id,cap,...(action==='permissionRevoke'?{key}:{})})
  await loadProjectPermissions($('project-permissions'))
  break}
 case 'webSignIn':{
  if(!id)break
  const r=await rpc({op:'webSignIn',url:String(id)})
  tell(t('signin.opened',{host:r.host}))
  break}
 case 'stopTurn':if(source)source.disabled=true;await rpc({op:'stopTurn',chat:th?.id});break
 case 'toBottom':{const log=$('log');if(log)log.scrollTo({top:log.scrollHeight,behavior:'smooth'});break}
 case 'select':await switchScope('project',id,'projects');break
 case 'grid':case 'list':list=action==='list';render();break
 case 'task':case 'createTask':{
   const task=action==='task'?state.tasks.find(x=>x.id===id):null
   const links=[null,...state.chats]
   if(task?.chat&&!links.some(x=>x?.id===task.chat))links.push({id:task.chat,title:t('task.archivedLink')})
   modal(task?t('task.editTitle'):t('task.createTitle'),field(t('task.titleField'),'title',task?.title)+field(t('task.noteField'),'note',task?.note,'area')+'<div class="group">'+choice(t('task.statusField'),'status',statusLabels(),task?.status??id??0)+choice(t('task.priorityField'),'priority',rankLabels(),task?.priority??1)+'</div>'+choice(t('task.linkField'),'link',links.map(x=>x?.title||t('common.none')),links.findIndex(x=>x?.id===task?.chat)),v=>mutate('task',{id:task?.id,title:v.title,note:v.note,status:+v.status,priority:+v.priority,link:links[v.link]?.id}),t('common.save'),task?btn('removeTask',t('common.delete'),'','danger',task.id):'')
   break}
 case 'removeTask':if(await askConfirm(t('task.deleteTitle'),t('task.deleteConfirm'),t('common.delete'))){await mutate(action,{id});$('dialog').close()}break
 case 'open':
   // 侧栏「对话」板块列的是独立对话；当前停在项目视图（如刚迁入项目）时先切回独立视图再打开。
   if(section==='conversations'&&!solo()){
    await rpc({op:'open',chat:id})
    view='standalone';mode='chat';q='';composing=false
    await refresh(undefined,false,id);break
   }
   mode='chat';await mutate('open',{chat:id});$('draft')?.focus();break
 case 'copy':{const m=state.messages.find(x=>String(x?.id)===String(id));closeMsgMenu();if(m){try{await navigator.clipboard.writeText(plainBody(m.body));status(t('opt.copied'))}catch{status(t('opt.copyFailed'))}}break}
 case 'new':case 'fork':dropQueue();await rpc(payload(action,{message:id}));mode='chat';q='';resetRenderWindow();await refresh();$('draft')?.focus();break
 case 'save':{
   if(!$('draft')||busy||!th||th.archived)return
   const bot=th.kind==='bot',extra=draftExtra(),images=extra.images.length?extra.images:undefined
   if(extra.loading)return tell(t('attach.reading'))
   const typed=$('draft').value
   // 引用在最前，附加的文件和文件夹在最后，和正文一起发。
   const text=typed.trim()||extra.quote||extra.paths.length||images?quoteText(extra.quote,typed.trim()?typed:t('attach.look'))+extra.paths.map(pathText).join(''):''
   // Bot 会话发送锁定 bot.model（与后端 ask 一致），忽略全局助手选择，也不弹确认。
   // 刚打开就发送时助手可能还没读完：先读到再发，免得话只存在本机、没人回答。
   if(!bot&&!selected&&!agents.length&&$('draft').value.trim()){await loadAssistants();if(!$('draft')||busy)return}
   const agent=bot?String(state.bot?.model||botUi.bots.find(b=>String(b?.id)===String(th.id))?.model||'api-auto'):selected
   const context=chatContext(),ticket=seq
   const enqueue=pending()||currentQueue().length>0
   if(!text.trim())return
   const managed=!bot&&!images&&typed===text?managedCommand(text):''
   if(managed){
    setDraft('')
    if(managed==='on')await openManaged(th.id);else await setManaged(false,th.id)
    return
   }
   if(!bot&&!images&&typed===text&&slashUi.send(text))return
   if((selected||bot)&&text.length>16000)return tell(t('chat.tooLong'))
   if(!await approveSend(agent,bot))return
   if(busy||ticket!==seq||!sameChat(context,chatContext())){flushQueue();return}
   if(enqueue||pending()||currentQueue().length>0){
    hideNextIdeas()
    messageQueue.push({...context,id:++queueId,text,agent,...(images?{images}:{}),queuedAt:Date.now()})
    dropExtra()
    $('draft').value='';th.draft=''
    const msg={op:'draft',...context,text:''}
    draftSave=draftSave.then(()=>rpc(msg)).catch(fail)
    updateComposer()
    await draftSave
    flushQueue()
   }else{await sendMessage({...context,text,agent,...(images?{images}:{})});dropExtra(context.chat)}
   break}
 case 'queueRemove':
   messageQueue=messageQueue.filter(item=>item.id!==id||!sameChat(item,chatContext()))
   updateComposer();flushQueue();break
 case 'pin':case 'rename':case 'archive':case 'delete':case 'export':
   if(th)await chatAction(action,th,chatContext())
   break
 case 'archivedRestore':case 'archivedDelete':{
   const {chat,project:proj}=parseArchivedId(id)
   if(!Number.isFinite(chat))break
   if(action==='archivedDelete'){
    const snapshot=await rpc({op:'chatSnapshot',project:proj,chat})
    if(!snapshot.thread.archived||!await confirmChatDelete(snapshot.thread.title))break
   }
   await rpc({op:action==='archivedRestore'?'archive':'delete',project:proj,chat,on:false})
   if(action==='archivedDelete')dropQueue({scope:proj==null?'standalone':'project',project:proj??undefined,chat})
   await refresh(undefined,false,state.thread?.id)
   await loadArchived()
   tell(t(action==='archivedRestore'?'archive.restored':'archive.deleted'))
   break}
 case 'folder':{
   if(!th||th.archived)break
   const sa=solo(),bot=th.kind==='bot',workdir=th.workdir||''
   // 还没有目录：直接打开系统窗口，不先弹一层自己的对话框。
   if((bot||sa)&&!folderState(state).dir){const p=await pickFolder();if(p)await applyFolder(p);break}
   const leave=bot||sa?(workdir?btn('clearWorkdir',t('workdir.clear'),'','danger'):''):btn('chatToStandalone',t('move.toStandalone'),'folder')
   if(!bot&&!sa){modal(t('folder.title'),folderDialogHtml(state),async()=>{},t('common.close'),leave,true);break}
   modal(t('folder.title'),folderDialogHtml(state),async v=>{
    const path=String(v.path||'').trim()
    if(!path)throw Error(t('move.empty'))
    if(folderKey(path)!==folderKey(workdir))await applyFolder(path)
   },t('common.save'),leave)
   $('dialog').classList.add('move-dialog')
   break}
 case 'chatToStandalone':{
   if(!th||th.kind==='bot'||solo()||!state.current)break
   const chatId=th.id
    dropQueue()
   await rpc({op:'chatToStandalone',project:state.current.id,chat:chatId})
   section='conversations';view='standalone';mode='chat';q='';composing=false
   await rpc({op:'open',chat:chatId}).catch(()=>{})
   await refresh(undefined,false,chatId)
   tell(t('move.backDone'))
   break}
 case 'openChatSearch':openChatSearch(source);break
 case 'closeChatSearch':await closeChatSearch();break
 case 'openSearchResult':{
   const {chat,project:proj}=parseArchivedId(id)
   if(!Number.isFinite(chat))break
    dropQueue()
   chatSearchKeepFocus=true
   const closing=closeChatSearch()
   if(proj!=null){
    await rpc({op:'open',project:proj,chat})
    section='projects';view='project';mode='chat';q='';composing=false;activeKb=null
    await refresh(proj,false,chat)
   }else{
    await rpc({op:'open',chat})
    section='conversations';view='standalone';mode='chat';q='';composing=false;activeKb=null
    await refresh(undefined,false,chat)
   }
   await closing
   $('draft')?.focus()
   break}
 case 'loadEarlier':loadEarlierMessages();break
 case 'modelRefresh':{
   tell(t('models.refreshing'))
   let r
   try{r=await rpc({op:'modelRefresh',connection:id})}
   catch(e){await showModels(await rpc({op:'modelInfo'}));throw e}
   await showModels(r)
   tell(t('models.refreshed',{added:r.added,removed:r.removed,total:r.total}))
   break}
 case 'modelDrop':{
   const c=modelInfo?.connections.find(x=>x.id===id)
   if(!c||!await askConfirm(t('models.dropTitle'),t('models.dropConfirm',{label:connLabel(c),count:c.count}),t('common.delete')))break
   await showModels(await rpc({op:'modelDisconnect',connection:id}))
   break}
 case 'modelRemove':{
   const m=modelInfo?.models.find(x=>x.id===id)
   if(!m||!await askConfirm(t('models.removeTitle'),t('models.removeConfirm',{name:m.name,discoveredNote:m.source==='discovered'?t('models.removeDiscoveredNote'):''}),t('common.delete')))break
   await showModels(await rpc({op:'modelRemove',id}))
   break}
 case 'modelToggle':{
   const m=modelInfo?.models.find(x=>x.id===id)
   if(m)await showModels(await rpc({op:'modelUpdate',id,enabled:!m.enabled}))
   break}
 case 'providerRegion':
  connectRegion=String(id);connectPick=connectRegion==='custom'?'custom':'';paintConnect();break
 case 'providerPick':{
  const form=$('model-connect'),before=providerById(connectPick),next=providerById(String(id))
  // 同一家换套餐时留着已经填的密钥；换厂商就清空，免得把密钥发给别家。
  const key=before&&next&&before.name===next.name?form?.elements.key?.value??'':''
  connectPick=String(id);paintConnect({key});break}
 case 'agentChat':await chatWith(String(id));break
 case 'agentLogin':
  await rpc({op:'agentLogin',id:String(id)})
  tell(t('agents.loginOpened',{name:agents.find(a=>a.id===String(id))?.label||String(id)}));break
 case 'modelTest':{
   const button=document.querySelector('[data-go=modelTest]'),form=$('model-connect')
   if(!form||button.disabled)break
   const values=connectValues(form),models=typedNames(form)
   button.disabled=true;button.textContent=t('models.testing');modelNote('',true)
   try{
     const r=await rpc({op:'modelTest',...values,models})
     const names=(Array.isArray(r?.sample)?r.sample:[]).slice(0,3).map(String).filter(Boolean).join(', ')
     modelNote(t('models.testOk',{count:r?.count??0,sample:names?t('models.testSample',{names}):''}),true)
     // 列出完整清单让用户勾选导入。
     showModelPick(Array.isArray(r?.models)?r.models:[],(r?.count??0)<=MANY_MODELS)
   }catch(e){modelConnectFailed(e)}
   finally{
     // 设置页可能已重绘：重新取节点再恢复按钮。
     const b=document.querySelector('[data-go=modelTest]')
     if(b){b.disabled=false;b.textContent=t('models.testBtn')}
   }
   break}
 case 'modelPickAll':setAllPicked(document,true);break
 case 'modelPickNone':setAllPicked(document,false);break
 case 'modelRestore':{
   const c=modelInfo?.connections.find(x=>x.id===id)
   if(!c)break
   tell(t('models.restoring',{label:connLabel(c)}))
   let r
   try{r=await rpc({op:'modelRestore',connection:id})}
   catch(e){await showModels(await rpc({op:'modelInfo'}));throw e}
   await showModels(r)
   tell(t('models.restored',{label:connLabel(c),count:r.count,total:r.total}))
   break}
 case 'modelSnooze':{
   await showModels(await rpc({op:'modelSnooze',connection:id}))
   tell(t('models.snoozed'))
   break}
 case 'modelDismiss':{
   const c=modelInfo?.connections.find(x=>x.id===id)
   if(!c)break
   await showModels(await rpc({op:'modelDismiss',connection:id}))
   tell(t('models.dismissed',{label:connLabel(c)}))
   break}
 case 'modelAdd':{
   const val=k=>$(k)?.value.trim()??''
   if(!val('m-name'))return tell(t('models.enterName'))
   const reason=val('m-reason')
   await showModels(await rpc({op:'modelAdd',connection:Number(val('m-conn'))||undefined,name:val('m-name'),quality:val('m-quality'),cost:val('m-cost'),reasoning:reason===''?undefined:reason==='1'}))
   for(const k of ['m-name','m-quality','m-cost'])if($(k))$(k).value=''
   tell(t('models.addedManual'))
   break}
 case 'ctxEdit':ctxActions.edit();break
 case 'newStandalone':dropQueue();await rpc({op:'newStandalone'});section='conversations';view='standalone';mode='chat';q='';await refresh();$('draft')?.focus();break
 case 'clearWorkdir':{
   if(th?.kind==='bot'){
    await rpc({op:'botUpdate',id:th.id,workdir:''})
    if($('dialog').open)$('dialog').close()
    await refresh(undefined,false,th.id)
    await botUi.reload()
   }else{
    await rpc({op:'setWorkdir',chat:th.id,path:''})
    if($('dialog').open)$('dialog').close()
    await refresh()
   }
   break}
 // 带上界面显示的目录：若它已在其他窗口更换，服务端会拒绝这次决定。
 case 'allowDir':case 'denyDir':{
  try{await rpc(payload('decideDir',{allow:action==='allowDir',path:th.access.dir}))}
  finally{if($('dialog').open)$('dialog').close();await refresh()}
  break}
 case 'revokeDir':{
  try{await rpc(payload('revokeDir'))}
  finally{if($('dialog').open)$('dialog').close();await refresh()}
  break}
 case 'projectPermission':{
   const p=state.current
   modal(t('projectPerm.title'),optionCards('permission',t('projectPerm.field'),[['inherit',t('projectPerm.optInherit',{level:levelLabel(state.settings.permission)}),t('projectPerm.inheritDesc')],...permissionItems()],p.permission,t('perm.boundary')),async v=>{
      await rpc({op:'projectPermission',project:p.id,permission:v.permission});await refresh()
    })
    break}
 case 'updateCheck':{
   if(!desktop||updateChecking)break
   updateChecking=true
   renderUpdateBanner();renderUpdateSection()
   try{
     const s=await rpc({op:'updateCheck'})
     applyUpdateStatus(s)
   }catch(e){fail(e)}
   finally{updateChecking=false;renderUpdateBanner();renderUpdateSection()}
   break}
 case 'updateNow':{
   if(!desktop||updateChecking)break
   updateChecking=true
   updateBannerError=''
   renderUpdateBanner();renderUpdateSection()
   try{
     const s=await rpc({op:'updateNow'})
     applyUpdateStatus(s)
   }catch(e){fail(e)}
   finally{updateChecking=false;renderUpdateBanner();renderUpdateSection()}
   break}
 case 'updateDismiss':{
   if(!desktop)break
   try{
     const s=await rpc({op:'updateDismiss'})
     updateBannerError=''
     applyUpdateStatus(s)
   }catch(e){fail(e)}
   break}
 case 'updateQuit':{
   if(!desktop||updateQuitting)break
   updateQuitting=true
   updateBannerError=''
   renderUpdateBanner();renderUpdateSection()
   try{
     if(!window.__TAURI__?.core?.invoke)throw Error('quit_app unavailable')
     // 装好新版后由外壳把应用重新打开。
     await window.__TAURI__.core.invoke('quit_app',{relaunch:true})
   }catch{
     updateQuitting=false
     updateBannerError=t('update.quitFailed')
     renderUpdateBanner();renderUpdateSection()
   }
   break}
 case 'chatPerm':
   if(!th||th.archived)break
   if($('settings').open)closeSettings()
   if(!desktopState)await loadDesktop()
   modal(t('permChat.title'),chatPermHtml(),saveChatPerm)
   $('dialog').classList.add('move-dialog')
   if(th.managed&&th.kind!=='bot')refreshSandbox()
   break
 case 'backupRestore':{
   if(!id)break
   if(!await askConfirm(t('sandbox.restoreTitle'),t('sandbox.restoreBody'),t('sandbox.restore')))break
   if(source)source.disabled=true
   try{
    const r=await rpc({op:'backupRestore',...ownChat(),id})
    tell(t('sandbox.restored',{count:Number(r?.restored)||0}))
   }finally{if(source)source.disabled=false}
   break}
 case 'desktopStop':case 'desktopResume':{
   try{
     const r=await desktopCall(action)
     if(desktopState){desktopState.stopped=r.stopped;if(!r.stopped)desktopState.stoppedBy=''}
     updateDesktopBar();syncDesktopPolling()
     if(action==='desktopStop'){desktopQueue=[];desktopShownId=null;$('desktop-confirm').close()}
   }catch(e){fail(e)}
   break}
 case 'desktopContinue':{
   try{
     const r=await desktopCall('desktopContinue',{chat:state.thread?.id})
     if(desktopState)desktopState.handoff=r?.handoff??null
     updateDesktopBar();syncDesktopPolling()
   }catch(e){fail(e)}
   break}
 case 'desktopOnboard':openOnboard();break
 case 'desktopAuditRefresh':await renderDesktopAudit();break
 case 'desktopAuditClear':{
   if(!await askConfirm(t('desktop.auditClearTitle'),t('desktop.auditClearConfirm'),t('desktop.auditClearOk')))break
   try{await desktopCall('desktopAuditClear');await renderDesktopAudit();tell(t('desktop.auditCleared'))}catch(e){fail(e)}
   break}
 case 'desktopProfileToggle':{
   const inp=$('dp-value');if(!inp)break
   const show=inp.type==='password'
   inp.type=show?'text':'password'
   const b=document.querySelector('[data-go=desktopProfileToggle]');if(b)b.textContent=show?t('common.hide'):t('common.show')
   break}
 case 'desktopProfileAdd':{
   const name=$('dp-name')?.value.trim(),value=$('dp-value')?.value??''
   if(!name)return tell(t('desktop.profileEnterName'))
   try{
     const r=await desktopCall('desktopProfileSet',{name,value})
     desktopNames=r.names||[]
     const ul=$('desktop-profiles');if(ul)ul.innerHTML=desktopProfilesHtml()
     if($('dp-value'))$('dp-value').value=''
     tell(t('desktop.profileSaved',{name}))
   }catch(e){fail(e)}
   break}
 case 'desktopProfileDelete':{
   const name=desktopNames[id]
   if(name==null)break
   try{
     const r=await desktopCall('desktopProfileDelete',{name})
     desktopNames=r.names||[]
     const ul=$('desktop-profiles');if(ul)ul.innerHTML=desktopProfilesHtml()
   }catch(e){fail(e)}
   break}
 case 'desktopConfirmAllow':await decideDesktopConfirm(true);break
 case 'desktopConfirmDeny':await decideDesktopConfirm(false);break
 case 'desktopConfirmClose':dismissDesktopConfirm();break
 case 'onboardPrev':onboardStep=Math.max(0,onboardStep-1);renderOnboard();break
 case 'onboardNext':onboardStep=Math.min(3,onboardStep+1);renderOnboard();break
 case 'onboardClose':$('desktop-onboard').close();break
 case 'onboardFinish':await finishOnboard();break
 }
}
// ===== 一键优化提示词：点一下就改好草稿，能撤销；缺了只有用户知道的信息才弹一张小表单 =====
const optimizing=new Set(),optimized=new Map()
// 澄清问题统一成 {text, options[]}；兼容老的字符串项，丢掉空问题与空选项。
export function normalizeQuestions(list){
 return (Array.isArray(list)?list:[]).map(q=>{
  const o=typeof q==='string'?{text:q}:q&&typeof q==='object'?q:{}
  const options=(Array.isArray(o.options)?o.options:[]).map(x=>typeof x==='string'?x.trim():'').filter(Boolean)
  return {text:String(o.text??'').trim(),options}
 }).filter(q=>q.text)
}
// 单题作答状态：选项与自定义输入互斥。选中选项会清空并收起输入；输入内容会取消选项；再点同一选项取消选中。
export function optPick(p={choice:null,custom:'',open:false},a={}){
 if(a.type==='choice')return p.choice===a.value?{...p,choice:null}:{choice:a.value,custom:'',open:false}
 if(a.type==='own')return {...p,open:true}
 if(a.type==='input'){const custom=String(a.value??'');return {choice:custom?null:p.choice,custom,open:true}}
 return p
}
// 按题目顺序收集「问题：答案」；有选中项用选项文本，否则用输入内容（trim），没答的写“不确定”，后台就不会再问。
export function optAnswers(questions,picks=[]){
 return normalizeQuestions(questions).map((q,i)=>{
  const p=picks[i]||{}
  const a=p.choice!=null&&q.options[p.choice]!=null?q.options[p.choice]:String(p.custom??'').trim()
  return q.text+'：'+(a||t('opt.unsure'))
 })
}
export function optQuestionsHtml(questions){
 const qs=normalizeQuestions(questions)
 if(!qs.length)return ''
 const own=t('opt.ownAnswer'),ph=t('opt.answerPlaceholder')
 return '<div class="opt-questions">'+qs.map((q,i)=>{
  const has=q.options.length>0
  const choices=has?'<div class="opt-choices">'+q.options.map((o,j)=>'<button type="button" class="opt-choice" data-qi="'+i+'" data-choice="'+j+'" aria-pressed="false">'+escape(o)+'</button>').join('')+
   '<button type="button" class="opt-own" data-qi="'+i+'" data-own="1" aria-expanded="false">'+escape(own)+'</button></div>':''
  return '<div class="opt-q" data-qi="'+i+'" role="group" aria-label="'+escape(q.text)+'"><span class="opt-q-text">'+escape(q.text)+'</span>'+choices+
   '<input class="opt-own-input" data-q="'+i+'" maxlength="2000" placeholder="'+escape(ph)+'" aria-label="'+escape(q.text)+'"'+(has?' hidden':'')+'></div>'
 }).join('')+'</div>'
}
/** 改完后输入框上面的一行：说明按什么理解改的、查了哪些网页，可以撤销。 */
export function optBarHtml(o){
 if(!o)return ''
 const links=(o.sources||[]).filter(x=>/^https?:\/\//i.test(x.url)).slice(0,5).map((x,i)=>'<a href="'+escape(x.url)+'" target="_blank" rel="noopener noreferrer" title="'+escape(x.title||x.url)+'">'+(i+1)+'</a>').join('')
 // 有搜索词因为可能带隐私没发出去：如实说一句。
 const held=Number(o.withheldQueries)>0?'<small>'+escape(t('opt.withheld',{n:Number(o.withheldQueries)}))+'</small>':''
 return '<div class="opt-bar">'+icon('wand')+'<span>'+escape(o.assumptions?.length?t('opt.assumed',{what:o.assumptions.join(t('opt.join'))}):t('opt.done'))+(links?'<small>'+escape(t('opt.checked'))+links+'</small>':'')+held+'</span><button type="button" class="small" data-go="optUndo">'+escape(t('opt.undo'))+'</button></div>'
}
function setDraft(text){
 const box=$('draft');if(!box)return
 box.value=text;box.dispatchEvent(new Event('input',{bubbles:true}));box.focus()
}
function syncOptimize(){const b=document.querySelector('.compose [data-go=optimize]');if(b){const on=optimizing.has(state.thread?.id);b.disabled=on;b.classList.toggle('working',on);b.title=t(on?'opt.busy':'chat.optimizeHint')}}
/** final：用户已经填过表单或跳过，这次必须给成品。 */
async function optimizeDraft(answers=[],final=false,typed=[]){
 const own=ownChat(),chat=own.chat,text=$('draft')?.value??''
 if(!chat||state.thread?.archived||optimizing.has(chat))return
 if(!text.trim())return tell(t('opt.emptyPrompt'))
 optimizing.add(chat);syncOptimize()
 let r
 const given=()=>{const x=draftExtra(chat);return JSON.stringify([$('draft')?.value,x.quote,[...x.paths,...x.images].map(p=>p.name)])},before=given()
 try{
  const x=draftExtra(chat),has=[...x.paths,...x.images].map(p=>p.name)
  r=await rpc({op:'optimizePrompt',...own,text,answers,final,...(typed.length?{typed}:{}),...(x.quote||has.length?{context:[has.length?'Attached: '+has.join(', '):'',x.quote?'Quoted: '+x.quote:''].filter(Boolean).join('\n')}:{})})
 }finally{optimizing.delete(chat);syncOptimize()}
 // 等结果时换了对话或又改了字：不覆盖用户的内容。
 if(state.thread?.id!==chat||given()!==before)return tell(t('opt.stale'))
 if(r.type==='clarify')return askOptimize(r.questions,chat)
 if(r.type==='keep'||!r.text?.trim()||r.text.trim()===text.trim())return tell(t('opt.keep')+(r.withheldQueries?' '+t('opt.withheld',{n:r.withheldQueries}):''))
 setDraft(r.text)
 optimized.set(chat,{before:text,after:r.text,assumptions:r.assumptions,sources:r.sources,withheldQueries:r.withheldQueries});paintExtra()
}
function undoOptimize(){
 const o=optimized.get(state.thread?.id);if(!o)return
 optimized.delete(state.thread.id);setDraft(o.before);paintExtra()
}
/** 小表单：选一个或自己写，不确定就空着。 */
function askOptimize(questions,chat){
 const d=$('optimize-dialog'),qs=normalizeQuestions(questions),asked=$('draft')?.value;if(d.open)return
 if(!qs.length)return optimizeDraft([],true).catch(fail)
 const picks=qs.map(()=>({choice:null,custom:'',open:false}))
 d.className='prompt-opt'
 d.innerHTML='<form id="opt-form"><header><h2>'+escape(t('opt.formTitle'))+'</h2><button type="button" data-opt-close title="'+escape(t('common.close'))+'" aria-label="'+escape(t('common.close'))+'">'+icon('close')+'</button></header>'+optQuestionsHtml(qs)+
  '<footer><button type="button" data-opt-skip>'+escape(t('opt.skip'))+'</button><button type="submit" class="primary">'+escape(t('opt.runBtn'))+'</button></footer></form>'
 const sync=i=>{
  const q=d.querySelector('.opt-q[data-qi="'+i+'"]'),p=picks[i];if(!q)return
  q.querySelectorAll('[data-choice]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.choice)===p.choice)))
  const own=q.querySelector('[data-own]'),input=q.querySelector('[data-q]')
  if(own){own.setAttribute('aria-expanded',String(p.open));own.hidden=p.open;input.hidden=!p.open}
  if(input.value!==p.custom)input.value=p.custom
 }
 const go=()=>{d.close();if(state.thread?.id!==chat||$('draft')?.value!==asked)return tell(t('opt.stale'));optimizeDraft(optAnswers(qs,picks),true,picks.filter(p=>p.choice==null).map(p=>String(p.custom??'').trim()).filter(Boolean)).catch(fail)}
 d.onclick=e=>{
  const b=e.target.closest?.('button');if(!b)return
  if('optClose' in b.dataset)return d.close()
  if('optSkip' in b.dataset){picks.fill({choice:null,custom:'',open:false});return go()}
  const i=Number(b.dataset.qi);if(!picks[i])return
  if(b.dataset.own){picks[i]=optPick(picks[i],{type:'own'});sync(i);d.querySelector('[data-q="'+i+'"]')?.focus()}
  else if(b.dataset.choice){picks[i]=optPick(picks[i],{type:'choice',value:Number(b.dataset.choice)});sync(i)}
 }
 d.oninput=e=>{
  const input=e.target.closest?.('[data-q]'),i=Number(input?.dataset.q);if(!input||!picks[i])return
  picks[i]=optPick(picks[i],{type:'input',value:input.value});sync(i)
 }
 d.querySelector('form').onsubmit=e=>{e.preventDefault();go()}
 d.showModal()
}
// ===== 消息右键菜单：命中 #log 里的消息时显示「从此处分叉」，不用原生菜单 API =====
// Capture the row when the menu opens. The visible thread may be a different chat.
export function sidebarMenuHtml(folder,item){
 const entry=(action,label,glyph)=>'<button type="button" role="menuitem" data-action="'+action+'"'+(action==='delete'?' class="danger"':'')+'>'+icon(glyph)+escape(t(label))+'</button>'
 const open=entry('open','history.open',folder?'folder':'chat')
 const links=folder
  ?open+entry('new','nav.newChat','plus')+entry('board','nav.board','board')+'<hr>'+entry('path','history.copyPath','copy')
  :open+entry('pin',item.pin?'chat.unpin':'chat.pin','pin')+entry('rename','chat.rename','edit')+entry('title','history.copyTitle','copy')+
   '<hr>'+entry('archive','chat.archive','archive')+'<hr>'+entry('delete','common.delete','trash')
 return '<div class="msg-menu sidebar-menu" id="msg-menu" role="menu" aria-label="'+escape(item.name??localizeChatTitle(item.title))+'">'+links+'</div>'
}
async function sidebarAction(action,folder,item,project){
 if(busy)return tell(t('common.saving'))
 if(action==='title'||action==='path'){
  try{await navigator.clipboard.writeText(folder?item.path:item.title);tell(t('opt.copied'))}
  catch{tell(t('opt.copyFailed'))}
  return
 }
 if(action==='open')return perform(folder?'select':'open',item.id)
 await draftSave
 if(folder){
  if(action==='new')await rpc({op:'new',project})
  await switchScope('project',project,'projects',action==='board'?'board':'chat')
  return
 }
 return chatAction(action,item,{project,chat:item.id,scope:project==null?'standalone':'project'})
}
async function chatAction(action,item,target){
 const update=async(op,extra={})=>{
  await rpc({op,...target,...extra})
  if(op==='archive'||op==='delete')dropQueue(target)
  await refresh(undefined,false,state.thread?.id)
  if(op==='archive')tell(t('chat.archivedToast'))
  if(op==='delete')tell(t('archive.deleted'))
 }
 switch(action){
  case 'pin':return update('pin',{on:!item.pin})
  case 'rename':
   modal(t('chat.renameTitle'),field(t('task.titleField'),'title',item.title),v=>update('rename',v))
   $('dialog').querySelector('input')?.select()
   break
  case 'export':return exportDialog(target)
  case 'archive':return update('archive',{on:true})
  case 'delete':
   if(await confirmChatDelete(item.title))await update('delete')
   break
 }
}
function confirmChatDelete(title){
 return askConfirm(t('chat.deleteTitle'),localizeChatTitle(title)+' — '+t('chat.deleteConfirm'),t('common.delete'))
}
function openSidebarMenu(row,x,y){
 const folder=row.matches('.project')
 const project=folder?Number(row.dataset.id):section==='projects'?state.current?.id:undefined
 const items=folder?state.projects:project==null&&!solo()?state.standaloneChats:state.chats
 const item=items?.find(c=>c.id===Number(folder?row.dataset.id:row.dataset.chat))
 if(!item)return
 const origin=folder?row:row.querySelector('[data-go=open]')
 if(!x&&!y){const r=origin.getBoundingClientRect();x=r.left+16;y=r.bottom}
 const menu=placeMenu(sidebarMenuHtml(folder,item),x,y)
 menu.onclick=e=>{
  const b=e.target.closest('[data-action]')
  if(b)sidebarAction(b.dataset.action,folder,item,project).catch(fail)
 }
 bindSidebarMenuKeys(menu,origin)
}
export function botSidebarMenuHtml(b){
 const entry=(action,label,glyph,attrs='')=>'<button type="button" role="menuitem" tabindex="-1" data-bot="'+action+'" data-bid="'+escape(b.id)+'"'+attrs+'>'+icon(glyph)+escape(t(label))+'</button>'
 return '<div class="msg-menu sidebar-menu" id="msg-menu" role="menu" aria-label="'+escape(b.name)+'">'+
  entry('open','bot.open','chat')+entry('edit','bot.edit','edit')+
  entry('pause',b.paused?'bot.toggleEnable':'bot.togglePause','clock',' data-paused="'+(b.paused?1:0)+'"')+
  entry('settings','bot.settings','gear')+'<hr>'+entry('delete','common.delete','trash',' class="danger"')+'</div>'
}
function openBotSidebarMenu(row,x,y){
 const b=botUi.bots.find(b=>String(b.id)===row.dataset.bid)
 if(!b)return
 if(!x&&!y){const r=row.getBoundingClientRect();x=r.left+16;y=r.bottom}
 const menu=placeMenu(botSidebarMenuHtml(b),x,y)
 bindSidebarMenuKeys(menu,row)
 menu.onclick=e=>{if(e.target.closest('[data-bot]'))row.focus({preventScroll:true})}
}
function bindSidebarMenuKeys(menu,origin){
 menu.onkeydown=e=>{
  if(e.key==='Escape'){closeMsgMenu();origin.focus({preventScroll:true});return}
  const entries=[...menu.querySelectorAll('[role=menuitem]')]
  const index=entries.indexOf(document.activeElement)
  if(e.key==='Tab'){closeMsgMenu();origin.focus({preventScroll:true});return}
  const next={ArrowUp:index-1,ArrowDown:index+1,Home:0,End:entries.length-1}[e.key]
  if(next==null)return
  e.preventDefault()
  entries[(next+entries.length)%entries.length].focus()
 }
}
export const attachMenuHtml=()=>'<div class="msg-menu sidebar-menu" id="msg-menu" role="menu" aria-label="'+escape(t('attach.menu'))+'">'+[['attachFiles','file','attach.files'],['attachFolder','folder','attach.folder']].map(([go,glyph,label])=>'<button type="button" role="menuitem" tabindex="-1" data-go="'+go+'">'+icon(glyph)+escape(t(label))+'</button>').join('')+'</div>'
function closeMsgMenu(){$('msg-menu')?.remove()}
function openMsgMenu(id,x,y){placeMenu(msgMenuHtml(id),x,y)}
function placeMenu(html,x,y){
 closeMsgMenu()
 const box=document.createElement('div')
 box.innerHTML=html
 const menu=box.firstElementChild
 menu.style.left='0px';menu.style.top='0px'
 document.body.append(menu)
 const r=menu.getBoundingClientRect()
 menu.style.left=Math.max(4,Math.min(x,innerWidth-r.width-4))+'px'
 menu.style.top=Math.max(4,Math.min(y,innerHeight-r.height-4))+'px'
 menu.querySelector('[role=menuitem]')?.focus({preventScroll:true})
 return menu
}
function search(input){
 if(input.value===q)return
 q=input.value
 refresh(undefined,true).catch(fail)
}
if(typeof document!=='undefined')bindUi()
function bindUi(){
setInterval(pollGlow,USAGE_EVERY_MS);document.addEventListener('visibilitychange',pollGlow)
if(desktop){setInterval(pollUsage,USAGE_EVERY_MS);document.addEventListener('visibilitychange',pollUsage);pollUsage()}
slashUi.bind()
document.addEventListener('close',()=>{maybeChooseLanguage();maybeOnboard();flushQueue()},true)
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&$('settings').open&&!document.querySelector('dialog:modal'))closeSettings()
})
document.addEventListener('keydown',e=>{
 if(!(e.ctrlKey||e.metaKey)||e.altKey||e.shiftKey||e.key.toLowerCase()!=='k'||e.isComposing)return
 e.preventDefault()
 if($('chat-search')?.open)closeChatSearch();else if(!document.querySelector('dialog:modal'))openChatSearch()
})
document.addEventListener('selectionchange',()=>{clearTimeout(selectTimer);selectTimer=setTimeout(syncSelectBar,140)})
// 图片和文件拖到对话里，或直接粘贴。
const hasFiles=e=>[...e.dataTransfer?.types||[]].includes('Files')
const SEARCH_BOXES='#query,#chat-search-input,#k-query,#k-mquery,[data-wb-search],[data-wb-newpath],[name=query]'
// 往哪儿放：对话输入框和“旁边单独问”变成附件；其他能写字的地方填进完整路径。知识库、代码编辑和技能面板有自己的处理。
function dropPlace(e){
 if(!hasFiles(e)||e.defaultPrevented||e.target.closest?.('[data-caps-drop],.web-view'))return null
 const box=e.target.closest?.('textarea,input[type=text],input:not([type])')??e.target.closest?.('label,form,.gp-actions,dialog')?.querySelector?.('textarea:not([readonly]):not(:disabled)')
 if(e.target.closest?.('#aside-mount'))return {el:$('aside-form'),add:addAsideItems}
 if(box&&box.id!=='draft'&&box.type!=='search'&&!box.readOnly&&!box.disabled&&!box.matches('.wb-text,#connect-config,'+SEARCH_BOXES))return {el:box,add:items=>addPaths(items,box)}
 return $('draft')&&!state.thread?.archived&&!anyDialogOpen()?{el:document.querySelector('.compose'),add:addFiles}:null
}
let dropMark=null
const markDrop=el=>{if(dropMark===el)return;dropMark?.classList.remove('dropping');dropMark=el;el?.classList.add('dropping')}
/** 填进光标处；以后真正去做这件事的对话（Bot 或当前对话）才读得到它。 */
async function addPaths(items,box){
 const bid=Number(box.closest('[data-bid]')?.dataset.bid),own=Number.isSafeInteger(bid)&&bid>0?{scope:'standalone',project:null,chat:bid}:ownChat()
 if(!own.chat)return
 const got=await takeItems(items,own)
 // 等的时候表单关了：路径没处填，刚给的读取权限也收回。
 if(!box.isConnected){for(const x of got)rpc({op:'attachDrop',...own,path:x.path}).catch(()=>{});return}
 const text=got.map(x=>x.path).join('\n');if(!text)return
 const at=box.selectionStart??box.value.length,gap=at&&!/\s$/.test(box.value.slice(0,at))?' ':''
 box.setRangeText(gap+text,at,box.selectionEnd??at,'end');box.dispatchEvent(new Event('input',{bubbles:true}));box.focus()
}
document.addEventListener('dragover',e=>{if(!hasFiles(e))return;const place=dropPlace(e);markDrop(place?.el??null);if(place){e.preventDefault();e.dataTransfer.dropEffect='copy'}})
document.addEventListener('dragleave',e=>{if(!e.relatedTarget)markDrop(null)})
document.addEventListener('drop',e=>{if(!hasFiles(e)||e.defaultPrevented)return;const place=dropPlace(e);markDrop(null);e.preventDefault();place?.add(dropItems(e.dataTransfer)).catch(fail)})
document.addEventListener('paste',e=>{
 const id=e.target?.id;if(!e.clipboardData?.files?.length||id!=='draft'&&id!=='aside-text')return
 e.preventDefault();(id==='draft'?addFiles:addAsideItems)(dropItems(e.clipboardData)).catch(fail)
})
document.addEventListener('submit',e=>{if(e.target.id==='aside-form'){e.preventDefault();sendAside().catch(fail)}})
document.addEventListener('keydown',e=>{if(e.target?.id==='aside-text'&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();sendAside().catch(fail)}})
document.addEventListener('contextmenu',e=>{
 const bot=e.target.closest?.('aside .bot-nav-item')
 if(bot){e.preventDefault();openBotSidebarMenu(bot,e.clientX,e.clientY);return}
 const row=e.target.closest?.('aside .chat-row,aside .project[data-go=select]')
 if(row){e.preventDefault();openSidebarMenu(row,e.clientX,e.clientY);return}
 closeMsgMenu()
 if(state.thread?.kind==='bot')return
 const a=e.target.closest?.('#log article.msg[data-msg]')
 if(!a||a.classList.contains('waiting')||!state.thread||state.thread.archived)return
 // 已选中文字时保留浏览器自带菜单，方便复制。
 if(String(getSelection?.()??'').trim())return
 e.preventDefault()
 // 键盘触发（菜单键 / Shift+F10）时坐标为 0，改用消息自身位置。
 let x=e.clientX,y=e.clientY
 if(!x&&!y){const r=a.getBoundingClientRect();x=r.left+12;y=r.top+12}
 openMsgMenu(a.dataset.msg,x,y)
})
document.addEventListener('keydown',e=>{
 if(e.key!=='ContextMenu'&&!(e.shiftKey&&e.key==='F10'))return
 const bot=e.target.closest?.('aside .bot-nav-item')
 if(bot){e.preventDefault();openBotSidebarMenu(bot)}
})
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.matches?.('.file-ref')){e.preventDefault();e.target.click()}})
// 点别处、按 Esc、滚动或窗口变化都关闭消息菜单；点菜单项时先由 data-go 分发再关闭。
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&companionUi.renaming){e.preventDefault();toggleRename(false);return}if(e.key==='Escape'&&$('msg-menu')){e.preventDefault();closeMsgMenu()}})
document.addEventListener('scroll',e=>{if(e.target!==$('msg-menu'))closeMsgMenu();if(e.target?.id==='log'){syncToBottom();syncToc();$('select-bar')?.remove()}},true)
// 点到菜单外面就收起 Bot 头部菜单。
document.addEventListener('click',e=>{for(const m of document.querySelectorAll('details.bot-menu[open]'))if(!m.querySelector('summary').contains(e.target))m.open=false})
window.addEventListener('resize',()=>closeMsgMenu())
window.addEventListener('blur',()=>closeMsgMenu())
document.addEventListener('click',e=>{
 const link=desktop&&e.target.closest('a[href]')
 // 网页版里按住 Ctrl 点链接，照浏览器自己的习惯开新标签。
 if(link&&!inApp&&(e.ctrlKey||e.metaKey))return
 if(link&&/^https?:/.test(link.href)&&!e.defaultPrevented){e.preventDefault();openLink(link.href,e.ctrlKey||e.metaKey||!link.closest('#log')).catch(fail);return}
 const w=e.target.closest('[data-work]');if(w){workAct(w).catch(fail);return}
 const md=e.target.closest('[data-made]');if(md){madeAct(md).catch(fail);return}
 const cn=e.target.closest('[data-connect]');if(cn){connectUi.click(cn).catch(fail);return}
 const b=e.target.closest('[data-go]');if(!b)return
 const raw=b.dataset.id,keepRaw=['previewArchive','webSignIn','pickAgent','resend','starter','crewPick','cmdk','agentChat','agentLogin','providerPick','providerRegion','archivedRestore','archivedDelete','openSearchResult','permissionRevoke','permissionClear','todoToggle','refsDrop','refsKeep'].includes(b.dataset.go)||b.dataset.go==='backupRestore'
 const action=perform(b.dataset.go,raw?(keepRaw?raw:Number(raw)):undefined,b)
 if(e.detail===0&&b.matches('.workspace-switch'))action.then(()=>document.querySelector('.workspace-switch')?.focus({preventScroll:true})).catch(fail)
 else action.catch(fail)
})
document.addEventListener('click',e=>{
 const more=e.target.closest?.('.row-more')
 if(!more)return e.target.closest?.('[data-go=attach]')?undefined:closeMsgMenu()
 const r=more.getBoundingClientRect()
 openSidebarMenu(more.closest('.chat-row'),r.right,r.top)
})
createRouteTip(document)
// 菜单点选后或点到别处就收起。
document.addEventListener('click',e=>{for(const d of document.querySelectorAll('details.bot-menu[open]'))if(!d.contains(e.target)||e.target.closest('.bot-menu-list button'))d.open=false})
// Bot 面板、概览弹窗与 Bot 会话头部的按钮（data-bot）和添加定时规则表单（data-bot-form）。
document.addEventListener('click',e=>{
 const b=e.target.closest?.('[data-bot]');if(!b||b.disabled)return
 botUi.click(b,b.closest?.('[data-bot-form]')).catch(fail)
})
document.addEventListener('submit',e=>{
 const rn=e.target.closest?.('[data-cmp-rename]');if(rn){e.preventDefault();renameCompanion(rn.elements.name.value).catch(fail);return}
 const c=e.target.closest?.('[data-connect-form]');if(c){e.preventDefault();connectUi.submit(c).catch(fail);return}
 const f=e.target.closest?.('[data-bot-form]');if(!f)return
 e.preventDefault()
 botUi.submit(f).catch(fail)
})
// 重发菜单贴着输入框时往上开，否则会被挡住。
document.addEventListener('toggle',e=>{
 const d=e.target,list=d?.open&&d.closest?.('.resend')&&d.querySelector('.bot-menu-list'),box=$('log')
 if(!list||!box)return
 const at=d.getBoundingClientRect(),room=box.getBoundingClientRect()
 d.classList.toggle('up',room.bottom-at.bottom<list.offsetHeight+12&&at.top-room.top>room.bottom-at.bottom)
},true)
// Bot 周报 <details> 展开时按需取数（toggle 不冒泡，用捕获阶段）。
document.addEventListener('toggle',e=>{
 const r=e.target
 if(r?.dataset?.runCard!=null&&r.open){const id=Number(r.dataset.runCard);if(!runInfo.events.has(id))rpc({op:'chatRuns',chat:state.thread?.id,run:id}).then(x=>{runInfo.events.set(id,x?.events||[]);runInfo.todo.set(id,Array.isArray(x?.todo)?x.todo:[]);decorateRuns()}).catch(fail);return}
 if(r?.dataset?.crewItem!=null&&r.open)botUi.crewDetails(r.dataset.crewItem).catch(fail)
 if(r?.dataset?.botReport==null)return
 botUi.reportToggle?.(r.dataset.botReport,r.open)
},true)
// 记住「本轮上下文」面板的展开状态，刷新重绘后保持。toggle 不冒泡，用捕获阶段监听。
document.addEventListener('toggle',e=>{if(e.target?.id==='ctx-panel')ctxOpen=e.target.open},true)
// 上下文浮层：点击浮层外或在浮层内按 Esc 收起（对话框打开时不处理，避免和对话框交互冲突）。
document.addEventListener('click',e=>{const p=$('ctx-panel');if(p?.open&&e.target?.isConnected&&!p.contains(e.target)&&!document.querySelector('dialog[open]'))p.open=false})
document.addEventListener('keydown',e=>{
 if(e.key!=='Escape'||document.querySelector('dialog[open]'))return
 const p=$('ctx-panel')
 if(p?.open){p.open=false;p.querySelector('summary')?.focus()}
})
document.addEventListener('change',e=>{
 if(e.target?.id!=='ctx-limit')return
 ctxOpen=true
 ctxActions.setLimit(e.target.value).catch(fail)
})
document.addEventListener('compositionstart',e=>{if(e.target.id==='query')composing=true})
document.addEventListener('compositionend',e=>{
 if(e.target.id!=='query')return
 composing=false
 if(e.target===$('query'))search(e.target)
})
document.addEventListener('input',e=>{
 if(e.target.id==='query'&&!e.isComposing&&!composing)search(e.target)
 if(e.target===$('draft')&&state.thread&&!state.thread.archived){
  syncGo()
  if(optimized.has(state.thread.id))paintExtra()
  const msg=payload('draft',{text:e.target.value})
  state.thread.draft=msg.text
  draftSave=draftSave.then(()=>rpc(msg)).catch(fail)
 }
})
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&e.target.closest?.('.madd')&&e.target.tagName==='INPUT'){e.preventDefault();perform('modelAdd').catch(fail)}})
// 输入框：Enter 发送，Ctrl / ⌘ + Enter 在光标处换行（Shift / Alt + Enter 保持默认换行）。
document.addEventListener('keydown',e=>{
 const el=e.target
 if(!el||el.id!=='draft'||e.isComposing||e.key!=='Enter')return
 if(e.ctrlKey||e.metaKey){
  e.preventDefault()
  const start=el.selectionStart??el.value.length,end=el.selectionEnd??start
  el.value=el.value.slice(0,start)+'\n'+el.value.slice(end)
  try{el.setSelectionRange(start+1,start+1)}catch{}
  el.dispatchEvent(new Event('input',{bubbles:true}))
  return
 }
 if(e.shiftKey||e.altKey)return
 e.preventDefault()
 perform('save').catch(fail)
})
// 语言设置与桌面操控设置项：改动即生效，失败时回滚下拉显示。
document.addEventListener('change',e=>{
 const el=e.target
 if(el.name==='existing'&&el.closest?.('.move-dialog')){const p=el.form?.elements.path;if(p&&el.value)p.value=''}
 else if(el.id==='lang-select'){
  const prev=getLang(),next=el.value
  rpc({op:'setLang',lang:next}).then(r=>{
   setLangValue(r?.settings?.lang??next)
   applyDocumentLang()
   syncTrayLabels()
   if(state.settings){state.settings.lang=getLang();state.settings.langChosen=true}
   rerenderCurrentView()
   if($('settings').open)openSettings(settingsTab)
  }).catch(err=>{el.value=prev;fail(err)})
 }
 else if(el.id==='update-enabled'){
  const prev=!!updateState?.enabled,next=el.checked
  el.disabled=true
  rpc({op:'updateSetEnabled',enabled:next}).then(s=>{
   applyUpdateStatus(s)
  }).catch(err=>{
   el.checked=prev;el.disabled=false;fail(err)
  })
 }
 else if(el.id==='managed-on'){
  if(el.checked){el.checked=false;closeSettings();openManaged().catch(fail)}
  else setManaged(false).catch(x=>{el.checked=true;fail(x)})
 }
 else if(el.id==='team-on'){
  const on=el.checked
  el.disabled=true
  rpc({op:'setTools',team:on}).then(r=>{
   if(state.settings)state.settings.tools=r?.settings?.tools??{...(state.settings.tools||{}),team:on}
   el.disabled=false
   tell(t(on?'team.onDone':'team.offDone'))
  }).catch(x=>{el.checked=!on;el.disabled=false;fail(x)})
 }
 else if(el.id==='next-ideas-on'){
  const on=el.checked
  el.disabled=true
  rpc({op:'setTools',nextIdeas:on}).then(r=>{
   if(state.settings)state.settings.tools=r?.settings?.tools??{...(state.settings.tools||{}),nextIdeas:on}
   el.disabled=false
   if(!on)hideNextIdeas()
   else syncNextIdeas()
  }).catch(x=>{el.checked=!on;el.disabled=false;fail(x)})
 }
 else if(el.id==='glow-mode'){
  const prev=glowNow()
  el.disabled=true
  rpc({op:'setTools',glow:el.value}).then(r=>{
   if(state.settings)state.settings.tools=r?.settings?.tools??{...(state.settings.tools||{}),glow:el.value}
   el.disabled=false;tuneGlow()
  }).catch(err=>{el.value=prev;el.disabled=false;fail(err)})
 }
 else if(el.id==='shell-mode'){
  // 命令执行开关：只有后端确认后才算生效；失败时把下拉框恢复成原值，不留假状态。
  const prev=state.settings?.tools?.shell??'ask'
  el.disabled=true
  rpc({op:'setTools',shell:el.value}).then(r=>{
   if(state.settings)state.settings.tools=r?.settings?.tools??{...(state.settings.tools||{}),shell:el.value}
   el.disabled=false
  }).catch(err=>{el.value=prev;el.disabled=false;fail(err)})
 }
 else if(el.id==='desktop-mode')setDesktopPref({mode:el.value}).then(ok=>{if(!ok&&desktopState)el.value=desktopState.mode})
 else if(el.id==='desktop-risk')setDesktopPref({risk:el.value}).then(ok=>{if(!ok&&desktopState)el.value=desktopState.risk})
 else if(el.id==='desktop-image'){
  const w=$('desktop-full-warn');if(w)w.hidden=el.value!=='full'
  setDesktopPref({image:el.value}).then(ok=>{if(!ok&&desktopState){el.value=desktopState.image;if(w)w.hidden=desktopState.image!=='full'}})
 }
 else if(el.id==='close-action')setDesktopPref({closeAction:el.value}).then(ok=>{if(!ok&&desktopState)el.value=desktopState.closeAction||'minimize'})
 else if(el.id==='desktop-drive')setDesktopPref({drive:el.value}).then(ok=>{if(!ok&&desktopState)el.value=desktopState.drive==='on'?'on':'off'})
 else if(el.id==='onboard-grant')grantDesktop(el.value)
 else if(el.id==='backup-keys'){const w=$('backup-keys-warn');if(w)w.hidden=!el.checked}
 else if(el.id==='backup-file'){
  const file=el.files?.[0]
  el.value=''
  if(file)backupUi.preview(file,document.querySelector('[data-go=backupPick]')).catch(fail)
 }
 else if(el.id==='onboard-mode')setDesktopPref({mode:el.value})
})
// Esc 原生关闭待确认弹窗：不代替拒绝，只记住该条 id（后端 60 秒超时取消），继续队列下一条。
$('desktop-confirm').addEventListener('close',()=>{
 if(desktopShownId!=null){rememberDesktop(desktopShownId);desktopShownId=null;showDesktopConfirm()}
})
document.addEventListener('visibilitychange',()=>{
 botUi.syncPoll()
 if(document.hidden){clearTimeout(desktopPollTimer);desktopPollTimer=null}
 else{
  syncDesktopPolling()
  if(desktopAvailable&&desktopState?.risk==='ask'&&state.thread)pollDesktopPending()
 }
 if(document.visibilityState==='visible'){
  void syncLoop();pollRun()
  if(desktop&&!updateStopped)loadUpdateStatus().then(syncUpdatePolling)
 }else{
  stopUpdatePolling()
 }
})
window.addEventListener('pagehide',teardownUpdatePolling)
window.addEventListener('beforeunload',teardownUpdatePolling)
document.addEventListener('dragstart',e=>{const b=e.target.closest('.card');if(b)e.dataTransfer.setData('text/plain',b.dataset.id)})
document.addEventListener('dragover',e=>{if(e.target.closest('[data-col]'))e.preventDefault()})
document.addEventListener('drop',e=>{
 const col=e.target.closest('[data-col]');if(!col)return;e.preventDefault()
 const task=state.tasks.find(x=>x.id===Number(e.dataTransfer.getData('text/plain')))
 if(task)mutate('task',{...task,chat:undefined,link:task.chat,status:+col.dataset.col}).catch(fail)
})
if(!inApp)window.addEventListener('hashchange',()=>{if(location.hash.startsWith('#k='))location.reload()})
refresh().then(()=>{loadAssistants();void refreshFailoverPill();void syncLoop()}).catch(e=>{if(!webLocked)fail(e)})
}
