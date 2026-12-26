import {knowledgeView} from './knowledge.js'
import {LANGS,getLang,setLangValue,t,localize,applyDocumentLang,isUnknownOp,localeTag,localizeRouteReason,localizeReplyNotice} from './i18n.js'
const $=id=>document.getElementById(id)
const escape=v=>String(v??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
const paths={folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',plus:'M12 5v14M5 12h14',board:'M3 4h18v16H3zM9 4v16M15 4v16',chat:'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3V6a2 2 0 0 1 1-2zM8 9h9M8 13h6',archive:'M3 4h18v5H3zM5 9v11h14V9M10 13h4',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',team:'M16 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 4 5',list:'M4 6h1M9 6h11M4 12h1M9 12h11M4 18h1M9 18h11',edit:'M16 4l4 4M4 20l5-1L21 7l-4-4L5 15z',more:'M5 12h.1M12 12h.1M19 12h.1',close:'M6 6l12 12M18 6L6 18',send:'M12 20V4M5 11l7-7 7 7',down:'M6 9l6 6 6-6',lock:'M12 3l8 3v6c0 4.6-3.2 7.7-8 9-4.8-1.3-8-4.4-8-9V6zM9 12l2 2 4-4',wand:'M12 4l1.7 4.8 4.8 1.7-4.8 1.7L12 17l-1.7-4.8-4.8-1.7 4.8-1.7zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z'}
paths.settings='M4 7h5m4 0h7M4 17h10m4 0h2M13 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0'
paths.book='M12 6Q7 3 3 5v14q4-2 9 1 5-3 9-1V5q-4-2-9 1v14'
paths.gear='M10 5.4L10.4 2.9h3.2l.4 2.5 1.2.5 2.1-1.4 2.2 2.2-1.4 2.1.5 1.2 2.5.4v3.2l-2.5.4-.5 1.2 1.4 2.1-2.2 2.2-2.1-1.4-1.2.5-.4 2.5h-3.2l-.4-2.5-1.2-.5-2.1 1.4-2.2-2.2 1.4-2.1-.5-1.2-2.5-.4v-3.2l2.5-.4.5-1.2-1.4-2.1 2.2-2.2 2.1 1.4zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'
paths.bot='M12 3v4M7 7h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM9.5 12.5h.01M14.5 12.5h.01M9.5 16h5M3 12v3M21 12v3'
const icon=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[k]+'"/></svg>'
const btn=(action,label,ico='',cls='',id='',hint='')=>'<button type="button" data-go="'+action+'" data-id="'+id+'" class="'+cls+'" title="'+escape(hint||label)+'" aria-label="'+escape(hint||label)+'">'+(ico?icon(ico):'')+escape(label)+'</button>'
const plus=(action,hint,id='')=>btn(action,'','plus','small',id,hint)
const desktop=!!globalThis.window?.__TAURI__
const fmt=ms=>new Date(ms).toLocaleString(localeTag(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
// view 是请求显示的视图；首次加载为空，由服务端返回上次保存的视图。
let state={},view='',mode='board',q='',list=false,agents=[],selected='',notices=[],busy=false,toastTimer,seq=0,draftSave=Promise.resolve()
// 桌面操控前端缓存：desktopState 来自 desktopState op；后端未提供 op 时 desktopAvailable=false，优雅降级。
let desktopState=null,desktopAvailable=true,desktopError='',desktopChat,desktopQueue=[],desktopShownId=null,desktopHandled=new Set(),desktopPollTimer,desktopTicket=0,desktopNames=[],onboardStep=0,onboardAuto=false
let activeKb=null,section='projects',lastProject,scopeChange=Promise.resolve(),ctxOpen=false
// 自动更新前端状态（仅桌面模式使用；浏览器版不轮询也不显示）。
const UPDATE_POLL_MS=5000
const UPDATE_RELEASE_URL='https://github.com/Xiranwuxianxi/Pharness/releases'
const UPDATE_ERROR_CODES=new Set(['network','http','manifest','unsupported_platform','checksum','size','write','aborted'])
let updateState=null,updatePollTimer=null,updateChecking=false,updateQuitting=false,updateBannerError='',updateStopped=false,updateInitStarted=false
const statusLabels=()=>[t('task.status.0'),t('task.status.1'),t('task.status.2')]
const rankLabels=()=>[t('task.priority.0'),t('task.priority.1'),t('task.priority.2')]
async function rpc(msg){
 try{
  const r=desktop?await window.__TAURI__.core.invoke('call',{msg}):await (await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(msg)})).json()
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
let messageQueue=[],queueId=0,queueTimer,dispatching=false,confirmingSend=false,renderedSeq=0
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
 if(dispatching||busy||confirmingSend||renderedSeq!==seq||activeKb||mode!=='chat'||view!==state.view||!$('draft'))return
 if(!state.thread||state.thread.archived||state.thread.kind==='bot'){dropQueue();return}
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
 busy=true
 $('draft').disabled=true
 updateComposer()
 $('saving').textContent=agent?t('chat.dispatching'):t('chat.savingDraft')
 try{
  await draftSave
  await rpc({...payload(agent?'ask':'message',{text,agent}),scope,project,chat})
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
function assistantLabel(id){if(id==='api-auto')return t('assistant.autoRoute');return agents.find(a=>a.id===id)?.label||id}
function schedulePoll(){
 clearTimeout(pollTimer)
 if(activeKb||mode==='board'||!pending())return
 const base=payload('state')
 const ticket=seq
 pollTimer=setTimeout(async()=>{
  try{
   const update=await rpc({...base,query:q})
   if(ticket!==seq)return
   if(base.scope==='standalone'){if(update.view!=='standalone'||update.thread?.id!==base.chat)return}
   else if(update.current?.id!==base.project||update.thread?.id!==base.chat)return
   // Never rebuild the composer or search box in a background refresh.
   if(!update.messages.some(m=>m.role==='pending')){
    state.messages=update.messages
    const log=$('log')
    if(!log)return
    const follow=log.scrollHeight-log.clientHeight-log.scrollTop<40
    log.innerHTML=messages()
    if(follow)log.scrollTop=log.scrollHeight
    updateComposer()
    flushQueue()
   }
  }catch(e){if(ticket===seq)fail(e)}
  finally{if(ticket===seq)schedulePoll()}
 },2000)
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
 // 启动与刷新先同步服务端语言设置再渲染正文，避免闪烁错误语言。
 setLangValue(result.settings?.lang)
 applyDocumentLang()
 if(state.current?.id!==result.current?.id)selected=''
 state=result
 if(state.current)lastProject=state.current.id
 view=result.view
 if(!activeKb){
  const page={scope:view,project:lastProject,section,mode}
  try{sessionStorage.setItem('workspace-page',JSON.stringify(page))}catch{}
 }
 const chatId=state.thread?.id??null
 if(chatId!==desktopChat)desktopState=null
 if(!activeKb)render(keep)
 renderGlobalBars()
 renderUpdateBanner()
 renderUpdateSection()
 schedulePoll()
 // 侧栏 Bot 入口与 Bot 会话头部的状态：限频预取，失败静默。
 if(!activeKb&&section!=='knowledge')botUi.prefetch()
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
export function messages(st=state){
 const roleLabel=r=>r==='user'?t('chat.role.user'):r==='pending'?t('chat.role.pending'):r==='error'?t('chat.role.error'):assistantLabel(r)
 const bodyText=m=>m.role==='pending'?t('chat.thinking',{name:assistantLabel(m.body)}):m.role==='error'?localize(m.body):localizeReplyNotice(m.body)
 return (st.messages||[]).map(m=>'<article class="msg '+(m.role==='user'?'me':'ai')+(m.role==='pending'?' waiting':m.role==='error'?' failed':'')+'" data-msg="'+escape(m.id)+'"><small class="msg-meta">'+escape(roleLabel(m.role))+' · '+fmt(m.created)+'</small><div class="msg-body">'+escape(bodyText(m))+'</div></article>').join('')||'<div class="empty">'+escape(t('chat.emptyLog'))+'</div>'
}
// 消息右键菜单：只有一个「从此处分叉」菜单项，复用 data-go="fork" 的点击分发。
export function msgMenuHtml(id){
 return '<div class="msg-menu" id="msg-menu" role="menu" aria-label="'+escape(t('chat.msgMenu'))+'"><button type="button" role="menuitem" data-go="fork" data-id="'+escape(id)+'">'+escape(t('chat.fork'))+'</button></div>'
}
function updateComposer(){
 if(!$('draft'))return
 const waiting=pending()
 const save=document.querySelector('[data-go=save]')
 save.disabled=busy
 $('draft').disabled=busy
 // 模式说明（自动路由/单条/本地）不再常驻 #saving，改作助手按钮的悬停提示（agentsButtonHtml）；这里只显示等待等临时状态。
 $('saving').textContent=waiting?t('chat.waitingNote'):''
 const queue=$('message-queue')
 if(queue)queue.innerHTML=queueListHtml(currentQueue())
}
// 助手按钮：可见文字是助手名，title/aria-label 附带当前模式说明。thread() 渲染和切换助手后的 outerHTML 替换共用。
export function agentsButtonHtml(sel=selected){
 const label=assistantLabel(sel)||t('assistant.localNote')
 const note=sel==='api-auto'?t('chat.autoRouteNote'):sel?t('chat.singleInputNote'):t('chat.localSaveNote')
 return btn('agents',label,'team','','',label+' · '+note)
}
// Bot 长会话（thread.kind==='bot'）在头部换成 Bot 标识、名称、状态与快捷操作；普通对话不变。
export function thread(st=state){
 const th=st.thread
 if(!th)return '<div class="blank">'+icon('chat')+'<h2>'+escape(q?t('chat.emptySearch'):t('chat.emptyNone'))+'</h2>'+btn(st.view==='standalone'?'newStandalone':'new',t('nav.newChat'),'plus','primary')+'</div>'
 const bot=th.kind==='bot'
 return '<div class="thread'+(bot?' bot-thread':'')+'"><header>'+(bot?botHeaderHtml(st,botUi.bots,botUi.busy):'<strong>'+escape(th.title)+'</strong>')+btn('pin',th.pin?t('chat.unpin'):t('chat.pin'))+btn('rename',t('chat.rename'))+btn('archive',t('chat.archive'))+btn('export',t('common.export'))+btn('delete',t('common.delete'),'','danger')+'</header><div id="log" role="log">'+messages(st)+'</div>'+
 (th.archived?'':('<div class="compose"><textarea id="draft" maxlength="100000" placeholder="'+escape(t('chat.draftPlaceholder'))+'"></textarea><div id="message-queue" aria-live="polite"></div><header>'+folderChip(st)+agentsButtonHtml(selected)+btn('optimize',t('chat.optimize'),'wand','','',t('chat.optimizeHint'))+'<small id="saving"></small>'+contextPanelHtml(st,ctxOpen)+btn('save',selected?t('chat.ask'):t('common.save'),'send','primary')+'</header></div>'))+'</div>'
}
// 「本轮上下文」：发送按钮旁的小圆环（<summary>），点击展开靠近输入框的浮层（.ctx-body）。
// 圆环颜色三档：正常 ctx-ok（蓝）、status.shouldWarn 时 ctx-mid（琥珀）、overBudget 或用量比 ≥ 0.9 时 ctx-high（红）。
// 用量文字不常驻，只放在圆环 title/aria-label 和展开后的面板首行。摘要与消息都按不可信文本转义。
export function ctxLevel(status={},ratio=0){
 if(status.overBudget||ratio>=0.9)return 'high'
 return status.shouldWarn?'mid':'ok'
}
export function ctxRingSvg(ratio){
 const pct=Math.round(Math.min(1,Math.max(0,Number(ratio)||0))*1000)/10
 return '<svg class="ctx-ring-svg" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle class="ctx-ring-track" cx="10" cy="10" r="8" pathLength="100"/>'+
  '<circle class="ctx-ring-bar" cx="10" cy="10" r="8" pathLength="100" stroke-dasharray="'+pct+' 100" transform="rotate(-90 10 10)"/></svg>'
}
const oneLine=(s,max=240)=>{const v=String(s??'').replace(/\s+/g,' ').trim();return v.length>max?v.slice(0,max)+'…':v}
export function contextPanelHtml(st,open=false){
 const th=st?.thread,ctx=st?.context
 if(!th||!ctx)return ''
 const meta=ctx.meta||{},status=ctx.status||{},sum=st.summary,list=ctx.messages||[]
 const roleLabel=r=>r==='user'?t('chat.role.user'):assistantLabel(r)
 const used=Number(meta.used??status.used??0)||0,budget=Number(meta.budget??status.budget??0)||0
 const usage=t('ctx.usage',{used,budget})
 const ratio=Number.isFinite(status.ratio)?status.ratio:budget>0?used/budget:0
 const level=ctxLevel(status,ratio)
 const ringLabel=t('ctx.title')+' · '+usage+' · '+t(level==='high'?'ctx.levelHigh':level==='mid'?'ctx.nearLimit':'ctx.levelOk')
 const flag=status.shouldWarn?'<b class="ctx-flag">'+escape(t('ctx.nearLimit'))+'</b>':''
 const notes=[]
 if(meta.droppedCount>0)notes.push(t('ctx.dropped',{count:meta.droppedCount}))
 if(meta.summaryTruncated)notes.push(t('ctx.summaryTruncated'))
 if(meta.messageTruncated)notes.push(t('ctx.messageTruncated'))
 const warn=status.shouldWarn?'<p class="ctx-warn" role="status">'+escape(t(status.overBudget?'ctx.over':'ctx.warn'))+'</p>':''
 const source=sum&&sum.source!=null?'<b class="ctx-source">'+escape(sum.sourceTitle?t('ctx.source',{title:sum.sourceTitle}):t('ctx.sourceChat',{id:sum.source}))+'</b>':''
 const summary=sum?'<div class="ctx-meta">'+source+(sum.updated?'<small>'+escape(t('ctx.updated',{time:fmt(sum.updated)}))+'</small>':'')+'</div><pre class="ctx-text" tabindex="0">'+escape(sum.summary)+'</pre>':'<small>'+escape(t('ctx.noSummary'))+'</small>'
 const items=list.map(m=>'<li'+(m.truncated?' class="cut"':'')+'><span class="ctx-role">'+escape(roleLabel(m.role))+'</span><span class="ctx-line" title="'+escape(oneLine(m.body,400))+'">'+escape(oneLine(m.body))+'</span>'+(m.truncated?'<b>'+escape(t('ctx.truncatedTag'))+'</b>':'')+'</li>').join('')
 const hasMessages=(st.messages||[]).some(m=>m.role!=='pending'&&m.role!=='error')
 const actions=th.archived?'':(hasMessages?btn('ctxCompress',t('ctx.compress'),'','small','',t('ctx.compressHint')):'')+
  (sum?btn('ctxEdit',t('ctx.editSummary'),'','small')+btn('ctxCarry',t('ctx.carry'),'','small','',t('ctx.carryHint'))+btn('ctxRemove',t('ctx.removeSummary'),'','small danger'):'')
 return '<details class="ctx-panel" id="ctx-panel"'+(open?' open':'')+'><summary class="ctx-ring ctx-'+level+'" title="'+escape(ringLabel)+'" aria-label="'+escape(ringLabel)+'">'+ctxRingSvg(ratio)+'</summary>'+
  '<div class="ctx-body"><p class="ctx-head"><span>'+escape(t('ctx.title'))+'</span>'+flag+'<small class="ctx-usage">'+escape(usage)+'</small></p>'+warn+
  '<section class="ctx-part"><h3>'+escape(t('ctx.summaryHeading'))+'</h3>'+summary+'</section>'+
  '<section class="ctx-part"><h3>'+escape(t('ctx.messagesHeading',{count:list.length}))+'</h3>'+(items?'<ol class="ctx-messages">'+items+'</ol>':'<small>'+escape(t('ctx.noMessages'))+'</small>')+'</section>'+
  (notes.length?'<ul class="ctx-notes">'+notes.map(n=>'<li>'+escape(n)+'</li>').join('')+'</ul>':'')+
  (actions?'<div class="ctx-actions">'+actions+'</div>':'')+'</div></details>'
}
// 摘要操作：压缩预览 → 编辑确认 → 保存；编辑、移除、新会话承接。依赖由调用方注入，便于测试。
// dialog() 返回一个新的 <dialog>（或 null 表示已有摘要对话框打开）；refresh(chat) 刷新状态；afterNew({chat,standalone}) 切到新对话。
export function contextActions({rpc,state,tell,ask,dialog,refresh,afterNew}){
 const scoped=(st,op,extra={})=>({op,...(st.view==='standalone'?{scope:'standalone'}:{project:st.current?.id}),chat:st.thread?.id,...extra})
 const message=e=>localize(e?.message||String(e))
 const editable=()=>{const st=state();return st?.thread&&!st.thread.archived?st:null}
 const hold=(button,label)=>{
  if(!button)return ()=>{}
  const prev=button.textContent
  button.disabled=true
  if(label)button.textContent=label
  return ()=>{button.disabled=false;if(label)button.textContent=prev}
 }
 function editor(title,text,save){
  const d=dialog()
  if(!d)return null
  d.className='summary-dialog'
  d.innerHTML='<div class="summary-body"><header><h2>'+escape(title)+'</h2></header><small>'+escape(t('ctx.dialogNote'))+'</small>'+
   '<label>'+escape(t('ctx.dialogField'))+'<textarea id="summary-text" maxlength="100000">'+escape(text)+'</textarea></label>'+
   '<small class="danger" role="alert" hidden></small>'+
   '<footer><button type="button" data-sum="cancel">'+escape(t('common.cancel'))+'</button><button type="button" data-sum="save" class="primary">'+escape(t('ctx.save'))+'</button></footer></div>'
  const showError=msg=>{const el=d.querySelector('[role=alert]');if(el){el.textContent=msg;el.hidden=!msg}}
  let saving=false
  d.onclick=async ev=>{
   const b=ev.target?.closest?.('[data-sum]')
   if(!b)return
   if(b.dataset.sum==='cancel')return d.close()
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
 async function compress(button){
  const st=editable()
  if(!st)return
  const chat=st.thread.id,release=hold(button,t('ctx.compressing'))
  let r
  try{r=await rpc(scoped(st,'compressSummary'))}
  catch(e){tell(message(e));return}
  finally{release()}
  if(state()?.thread?.id!==chat)return tell(t('ctx.chatChanged'))
  return editor(t('ctx.previewTitle'),String(r?.summary??''),async summary=>{
   await rpc(scoped(st,'saveSummary',{summary}))
   await refresh(chat)
   tell(t('ctx.saved'))
  })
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
  })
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
 async function carry(button){
  const st=editable()
  if(!st?.summary)return
  const standalone=st.view==='standalone',release=hold(button)
  const summary=st.summary.summary,source=st.thread.id,sourceTitle=st.thread.title||''
  let chat
  try{chat=await rpc(standalone?{op:'newStandalone'}:scoped(st,'new'))}
  catch(e){tell(message(e));return}
  finally{release()}
  let failed
  try{await rpc(scoped({...st,thread:{id:chat}},'saveSummary',{summary,source,sourceTitle}))}
  catch(e){failed=e}
  // 无论摘要是否保存成功都切到新对话并重新拉取状态，界面与服务端保持一致。
  await afterNew({chat,standalone})
  tell(failed?t('ctx.carryFailed',{reason:message(failed)}):t('ctx.carried'))
 }
 return {compress,edit,remove,carry}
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
 refresh:chat=>refresh(state.current?.id,false,chat),
 afterNew:async({chat,standalone})=>{
  dropQueue()
  if(standalone){section='conversations';view='standalone'}
  mode='chat';q='';composing=false
  await refresh(state.current?.id,false,chat)
 }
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
 return '<div class="backup-section" id="backup-section"><h3>'+escape(t('backup.heading'))+'</h3><small>'+escape(t('backup.intro'))+'</small>'+
  '<div class="backup-row"><label class="backup-check"><input type="checkbox" id="backup-keys"> <span>'+escape(t('backup.includeKeys'))+'</span></label>'+
  '<small class="desktop-warn backup-warn" id="backup-keys-warn" role="alert" hidden>'+escape(t('backup.keysWarn'))+'</small></div>'+
  '<div class="group backup-actions">'+btn('backupExport',t('backup.export'),'','primary')+btn('backupPick',t('backup.pick'))+
  '<input type="file" id="backup-file" accept=".json,application/json" hidden></div>'+
  '<small>'+escape(t('backup.importNote'))+'</small></div>'
}
// 保存导出文件：桌面端交给 Tauri 另存（取消返回空），浏览器端用 <a download> 下载。返回 {path} / {download} / null。
export async function saveBackupFile({filename,text},{isDesktop=desktop,invoke=(cmd,args)=>window.__TAURI__.core.invoke(cmd,args),doc=globalThis.document,url=globalThis.URL,defer=setTimeout}={}){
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
// 输入框旁的文件夹入口：没有目录时显示「选择文件夹」，有目录时显示文件夹名。
// 权限待确认或被拒绝只用状态点和颜色提示；允许、拒绝、撤销都收进弹窗，不再常驻横幅。
export function folderState(st=state){
 const th=st?.thread||{},ac=th.access||{}
 const dir=ac.dir||th.workdir||''
 const mode=ac.mode||'ask',decision=ac.decision||'none'
 const tone=!dir?'':mode==='none'?'none':mode==='full'||decision==='allow'?'ok':decision==='deny'?'deny':'ask'
 return {dir,mode,decision,tone}
}
export function folderChip(st=state){
 const th=st?.thread
 if(!th||th.kind==='bot'||th.archived)return ''
 const f=folderState(st)
 const label=f.dir?folderName(f.dir):t('folder.choose')
 const hint=(f.dir?f.dir+' · ':'')+t('folder.hint')
 const mark=f.tone==='ask'||f.tone==='deny'?'<i class="folder-dot" aria-hidden="true"></i>':''
 return '<button type="button" data-go="folder" class="folder-chip'+(f.tone?' '+f.tone:'')+'" title="'+escape(hint)+'" aria-label="'+escape(hint)+'">'+icon('folder')+'<span>'+escape(label)+'</span>'+mark+'</button>'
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
 if(!th.id||th.kind==='bot'||th.archived)return ''
 const status=f.dir&&ac.dir?accessDetail(ac):''
 if(!sa)return status+'<small>'+escape(t('folder.projectNote'))+'</small>'
 const folders=moveFolders(st).filter(x=>folderKey(x.path)!==folderKey(f.dir))
 return status+moveFolderHtml(folders,f.dir)
}
// ===== 常驻 Bot：设置「Bot」标签、侧栏入口与概览弹窗、Bot 会话头部 =====
// 所有来自后端或用户输入的文本（名称、指令、路径、规则、错误、summary、description）都经 escape() 输出。
const BOT_POLL_MS=2500
const BOT_RUNS_LIMIT=20
const BOT_CACHE_MS=15000
const BOT_STATUS_CLASS={running:'run',done:'ok',failed:'bad',skipped:'warn',awaiting_human:'warn'}
const botLabel=(prefix,v)=>{const k=prefix+v,s=t(k);return s===k?String(v??''):s}
const botStatusLabel=s=>botLabel('bot.status.',s)
const botKindLabel=k=>botLabel('bot.kind.',k)
const botIdOf=v=>{const s=String(v??'');return /^\d+$/.test(s)?Number(s):s}
const botMs=v=>{
 if(v==null||v==='')return NaN
 return new Date(typeof v==='string'&&/^\d+$/.test(v)?Number(v):v).getTime()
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
// 侧栏里直接列出的 Bot 列表：一行一个，点击打开该 Bot 的对话。
export function botSidebarHtml(bots=[],activeId=null){
 if(!Array.isArray(bots)||!bots.length)return ''
 return '<div class="bot-nav-list">'+bots.map(b=>{
  const on=activeId!=null&&String(b?.id)===String(activeId)
  const name=String(b?.name??'')
  const tip=[name,b?.running?t('bot.running'):'',b?.paused?t('bot.paused'):''].filter(Boolean).join(' · ')
  return '<button type="button" class="bot-nav-item'+(on?' active':'')+(b?.running?' is-running':'')+(b?.paused?' is-paused':'')+'" data-bot="open" data-bid="'+escape(b?.id)+'" title="'+escape(tip)+'"'+(on?' aria-current="true"':'')+'>'+
   botAvatarHtml(b,'bot-nav-avatar',22)+
   '<span class="bot-nav-name">'+escape(name)+'</span>'+
   (b?.running?'<i class="bot-live" aria-hidden="true"></i>':'')+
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
 if(b?.running)out.push('<b class="bot-badge run">'+escape(t('bot.running'))+'</b>')
 if(!out.length)out.push('<b class="bot-badge ok">'+escape(t('bot.idle'))+'</b>')
 return out.join('')
}
function botLastHtml(run,max=220){
 if(!run)return '<p class="bot-last none">'+escape(t('bot.noRuns'))+'</p>'
 const st=String(run.status||''),cls=BOT_STATUS_CLASS[st]||''
 const meta=[botKindLabel(run.kind),botTime(run.ended||run.started)].filter(Boolean).join(' · ')
 const error=run.error?oneLine(localize(String(run.error)),max):''
 const summary=run.summary?oneLine(run.summary,max):''
 const detail=(st==='failed'||st==='skipped')&&error?'<span class="bot-detail danger">'+escape(error)+'</span>':
  summary?'<span class="bot-detail">'+escape(summary)+'</span>':error?'<span class="bot-detail danger">'+escape(error)+'</span>':''
 return '<p class="bot-last '+cls+'"><b class="bot-status '+cls+'">'+escape(botStatusLabel(st))+'</b><small>'+escape(meta)+'</small>'+detail+'</p>'
}
function botScheduleHtml(s,busy){
 const on=!!s.enabled,desc=s.description||s.rule||'',key='sched:'+s.id
 const next=s.nextAt?t('bot.schedNext',{time:botTime(s.nextAt)}):t(on?'bot.schedNoMore':'bot.schedOff')
 const meta=[next,s.lastAt?t('bot.schedLast',{time:botTime(s.lastAt)}):''].filter(Boolean).join(' · ')
 return '<li class="bot-sched'+(on?'':' off')+'"><div class="bot-sched-head"><strong>'+escape(s.label||desc)+'</strong><b class="'+(on?'ok':'bot-off')+'">'+escape(t(on?'bot.schedEnabled':'bot.schedPaused'))+'</b></div>'+
  '<small class="bot-sched-rule">'+escape(desc)+(s.description&&s.rule&&s.description!==s.rule?' · <code>'+escape(s.rule)+'</code>':'')+(s.timezone?' · '+escape(t('bot.schedTimezone',{zone:s.timezone})):'')+'</small>'+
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
 const fact=(label,html)=>'<div><dt>'+escape(label)+'</dt><dd>'+html+'</dd></div>'
 const scheds=Array.isArray(b.schedules)?b.schedules:[]
 return '<section class="bot-card'+(b.paused?' is-paused':'')+(running?' is-running':'')+'" data-bot-card="'+escape(id)+'">'+
  '<header>'+botAvatarHtml(b,'bot-card-avatar',30)+'<strong class="bot-name">'+escape(b.name)+'</strong>'+botBadges(b)+'</header>'+
  '<p class="bot-instr" title="'+escape(oneLine(b.instructions,600))+'">'+escape(oneLine(b.instructions,180)||t('bot.noInstructions'))+'</p>'+
  '<dl class="bot-facts">'+
  fact(t('bot.model'),escape(botModelLabel(b.model,o.agents||[])))+
  fact(t('bot.workdir'),b.workdir?'<code>'+escape(b.workdir)+'</code>':'<span class="muted">'+escape(t('bot.workdirUnset'))+'</span>')+
  fact(t('bot.nextRun'),escape(botNextText(b)))+
  fact(t('bot.lastRun'),botLastHtml(b.lastRun))+'</dl>'+
  '<div class="bot-actions">'+
  botBtn('open',t('bot.open'),id,'primary',{busy:has('open')})+
  botBtn('edit',t('bot.edit'),id)+
  botBtn('pause',t(b.paused?'bot.resume':'bot.pause'),id,'',{busy:has('pause'),attrs:' data-paused="'+(b.paused?1:0)+'"'})+
  botBtn('run',t(running?'bot.runningBtn':'bot.runNow'),id,'',{busy:has('run'),disabled:running,busyLabel:t('bot.runningBtn'),attrs:' data-name="'+escape(b.name)+'"'})+
  botBtn('runs',t('bot.runs'),id)+
  botBtn('delete',t('common.delete'),id,'danger',{busy:has('delete')})+'</div>'+
  '<div class="bot-schedules"><h4>'+escape(t('bot.schedules'))+'</h4>'+
  (scheds.length?'<ul class="bot-sched-list">'+scheds.map(s=>botScheduleHtml(s,busy)).join('')+'</ul>':'<small>'+escape(t('bot.noSchedules'))+'</small>')+
  botScheduleFormHtml(id,busy)+'</div></section>'
}
// 设置「Bot」标签的内容（填入 #bot-settings）。o: {agents, busy, error, loaded}
export function botSettingsHtml(bots=[],o={}){
 const intro='<div class="bot-intro"><div><h3>'+escape(t('bot.title'))+'</h3><small>'+escape(t('bot.intro'))+'</small></div>'+botBtn('create',t('bot.create'),'','primary')+'</div>'
 if(!bots.length){
  if(o.error)return intro+'<div class="bot-error" role="alert"><span>'+escape(t('bot.loadFailed',{reason:o.error}))+'</span>'+botBtn('retry',t('bot.retry'),'','small')+'</div>'
  if(o.loaded===false)return intro+'<small>'+escape(t('common.loading'))+'</small>'
  return intro+'<div class="bot-empty"><p>'+escape(t('bot.empty'))+'</p><small>'+escape(t('bot.emptyNote'))+'</small>'+botBtn('create',t('bot.create'))+'</div>'
 }
 return intro+'<div class="bot-list">'+bots.map(b=>botCardHtml(b,o)).join('')+'</div>'
}
// 侧栏 Bot 入口：有 Bot 运行时附带运行提示点。
export function botEntryHtml(bots=[]){
 const running=bots.some(b=>b?.running)
 const hint=t('bot.entryHint')+(running?' · '+t('bot.runningDot'):'')
 return '<button type="button" data-go="openBots" class="bot-entry'+(running?' live':'')+'" aria-haspopup="dialog" title="'+escape(hint)+'" aria-label="'+escape(hint)+'">'+icon('bot')+'<span>'+escape(t('bot.entry'))+'</span>'+(running?'<i class="bot-live" aria-hidden="true"></i>':'')+'</button>'
}
// 概览弹窗内容。o: {busy, error, loaded}
export function botOverviewHtml(bots=[],o={}){
 const busy=o.busy||new Set()
 const items=bots.map(b=>{
  const id=b.id,has=k=>busy.has(k+':'+id),running=!!b.running
  return '<li class="bot-mini'+(b.paused?' is-paused':'')+(running?' is-running':'')+'" data-bot-card="'+escape(id)+'"><div class="bot-mini-head">'+botAvatarHtml(b,'bot-mini-avatar',24)+'<strong>'+escape(b.name)+'</strong>'+botBadges(b)+'</div>'+
   '<small class="bot-mini-next">'+escape(t('bot.nextRunAt',{time:botNextText(b)}))+'</small>'+botLastHtml(b.lastRun,140)+
   '<div class="bot-actions">'+
   botBtn('open',t('bot.open'),id,'primary small',{busy:has('open')})+
   botBtn('run',t(running?'bot.runningBtn':'bot.runNow'),id,'small',{busy:has('run'),disabled:running,busyLabel:t('bot.runningBtn'),attrs:' data-name="'+escape(b.name)+'"'})+
   botBtn('pause',t(b.paused?'bot.resume':'bot.pause'),id,'small',{busy:has('pause'),attrs:' data-paused="'+(b.paused?1:0)+'"'})+
   botBtn('settings',t('bot.settings'),id,'small',{title:t('bot.settingsHint')})+'</div></li>'
 }).join('')
 const body=items?'<ul class="bot-mini-list">'+items+'</ul>':
  o.error?'<div class="bot-error" role="alert"><span>'+escape(t('bot.loadFailed',{reason:o.error}))+'</span>'+botBtn('retry',t('bot.retry'),'','small')+'</div>':
  o.loaded===false?'<small>'+escape(t('common.loading'))+'</small>':
  '<div class="bot-empty"><p>'+escape(t('bot.empty'))+'</p><small>'+escape(t('bot.emptyNote'))+'</small><div class="group">'+botBtn('create',t('bot.create'),'','primary')+botBtn('settings',t('bot.settings'))+'</div></div>'
 return '<div class="bot-overview-body"><header><h2>'+escape(t('bot.title'))+'</h2><button type="button" data-bot="closeOverview" class="small" title="'+escape(t('common.close'))+'" aria-label="'+escape(t('common.close'))+'">'+icon('close')+'</button></header>'+
  '<small>'+escape(t('bot.intro'))+'</small>'+body+
  '<footer>'+botBtn('settings',t('bot.settings'))+botBtn('closeOverview',t('common.close'))+'</footer></div>'
}
// Bot 会话头部；state.bot 为空时用 thread.title。非 Bot 会话返回空串。
export function botHeaderHtml(st,bots=[],busy=new Set()){
 const th=st?.thread
 if(th?.kind!=='bot')return ''
 const info=st.bot||null,id=info?.bot??th.id
 const cached=bots.find(b=>String(b?.id)===String(id))
 const name=info?.name||cached?.name||th.title||''
 const paused=!!(info?info.paused:cached?.paused),running=!!cached?.running
 const has=k=>busy.has(k+':'+id)
 const avatar=info?.avatar||cached?.avatar||''
 return '<div class="bot-head">'+botAvatarHtml({id,avatar},'bot-head-avatar',22)+'<strong>'+escape(name)+'</strong>'+
  (paused?'<b class="bot-badge paused">'+escape(t('bot.paused'))+'</b>':'')+(running?'<b class="bot-badge run">'+escape(t('bot.running'))+'</b>':'')+
  '<span class="bot-head-actions">'+
  botBtn('pause',t(paused?'bot.resume':'bot.pause'),id,'small',{busy:has('pause'),attrs:' data-paused="'+(paused?1:0)+'"'})+
  botBtn('run',t(running?'bot.runningBtn':'bot.runNow'),id,'small',{busy:has('run'),disabled:running,busyLabel:t('bot.runningBtn'),attrs:' data-name="'+escape(name)+'"'})+
  botBtn('settings',t('bot.settings'),id,'small',{title:t('bot.settingsHint')})+'</span></div>'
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
  '<input type="hidden" name="avatar" value="'+escape(cur)+'"><small class="bot-avatar-hint">'+escape(t('bot.avatarHint'))+'</small></div></div>'
}
function botFormHtml(b,models){
 const current=b?.model||'api-auto'
 const options=[['api-auto',t('assistant.autoRoute')],...models.map(a=>[a.id,a.label])]
 if(!options.some(([id])=>id===current))options.push([current,current])
 return '<form class="bot-form" novalidate><header><h2>'+escape(t(b?'bot.editTitle':'bot.create'))+'</h2></header>'+
  '<label>'+escape(t('bot.nameField'))+'<input name="name" maxlength="80" autocomplete="off" aria-required="true" value="'+escape(b?.name||'')+'"></label>'+
  botAvatarPickerHtml(b)+
  '<label>'+escape(t('bot.instructionsField'))+'<textarea name="instructions" maxlength="20000">'+escape(b?.instructions||'')+'</textarea></label>'+
  '<small>'+escape(t('bot.instructionsNote'))+'</small>'+
  '<label>'+escape(t('bot.model'))+'<select name="model">'+options.map(([id,label])=>'<option value="'+escape(id)+'"'+(id===current?' selected':'')+'>'+escape(label)+'</option>').join('')+'</select></label>'+
  '<label>'+escape(t('bot.workdirField'))+'<input name="workdir" maxlength="4096" autocomplete="off" placeholder="'+escape(t('bot.workdirPlaceholder'))+'" value="'+escape(b?.workdir||'')+'"></label>'+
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
// 重绘时保留添加规则表单里已输入的内容、提示与焦点（轮询刷新不能吞掉用户输入）。
function botKeepForms(root,paint){
 if(typeof root?.querySelectorAll!=='function'){paint();return}
 const active=root.ownerDocument?.activeElement,saved=[]
 let focus=null
 for(const f of root.querySelectorAll('[data-bot-form]')){
  const entry={bid:f.dataset.bid,fields:{},alert:null}
  for(const el of f.querySelectorAll('input,textarea,select')){
   if(!el.name)continue
   entry.fields[el.name]=el.type==='checkbox'?el.checked:el.value
   if(el===active)focus={bid:entry.bid,name:el.name,start:el.selectionStart,end:el.selectionEnd}
  }
  const a=f.querySelector('[role=alert]')
  if(a&&!a.hidden)entry.alert=a.textContent
  saved.push(entry)
 }
 const scroller=root.closest?.('#settings-body'),top=scroller?.scrollTop
 paint()
 const forms=[...root.querySelectorAll('[data-bot-form]')]
 for(const entry of saved){
  const f=forms.find(x=>x.dataset.bid===entry.bid)
  if(!f)continue
  for(const [name,v] of Object.entries(entry.fields)){
   const el=f.querySelector('[name="'+name+'"]')
   if(!el)continue
   if(el.type==='checkbox')el.checked=v;else el.value=v
  }
  if(entry.alert){const a=f.querySelector('[role=alert]');if(a){a.textContent=entry.alert;a.hidden=false}}
  if(focus?.bid===entry.bid){
   const el=f.querySelector('[name="'+focus.name+'"]')
   el?.focus?.()
   try{if(focus.start!=null)el?.setSelectionRange?.(focus.start,focus.end)}catch{}
  }
 }
 if(scroller&&top!=null)scroller.scrollTop=top
}
// Bot 操作与缓存。依赖注入，便于测试：
// dialog(id) 返回新的 <dialog>（同 id 已存在时返回 null）；refresh(botId,{deleted}) 刷新当前会话（如为 Bot 会话）；
// openChat(botId) 在 rpc open 之后切到独立对话并刷新；openSettings(botId) 打开设置的 Bot 标签；
// render() 在数据或忙碌状态变化后更新侧栏入口与会话头部；active() 表示是否应轮询（设置 Bot 标签或概览可见）。
export function botActions({rpc,tell,ask,dialog,refresh=async()=>{},openChat=async()=>{},openSettings=()=>{},render=()=>{},active=()=>false,timer={set:(fn,ms)=>setTimeout(fn,ms),clear:id=>clearTimeout(id)},now=()=>Date.now()}){
 const message=e=>localize(e?.message||String(e))
 const busy=new Set()
 let bots=[],models=[],modelsLoaded=false,loaded=false,error='',lastTry=-Infinity,ticket=0,pollId=null,slot=null,overviewDialog=null
 const find=id=>bots.find(b=>String(b?.id)===String(id))
 const findSchedule=id=>{for(const b of bots)for(const s of b?.schedules||[])if(String(s?.id)===String(id))return s;return null}
 const view=()=>({agents:models,busy,error,loaded})
 function paint(){
  if(slot&&slot.isConnected!==false){
   const html=botSettingsHtml(bots,view())
   if(slot._botHtml!==html)botKeepForms(slot,()=>{slot.innerHTML=html;slot._botHtml=html})
  }
  if(overviewDialog?.open){
   const html=botOverviewHtml(bots,view())
   if(overviewDialog._botHtml!==html){overviewDialog.innerHTML=html;overviewDialog._botHtml=html}
  }
  render()
 }
 function syncPoll(){
  if(pollId!=null){timer.clear(pollId);pollId=null}
  if(!active()||!bots.some(b=>b?.running||b?.lastRun?.status==='running'))return
  pollId=timer.set(async()=>{
   pollId=null
   try{await load()}catch{}
   syncPoll()
  },BOT_POLL_MS)
 }
 async function load(){
  const mine=++ticket
  lastTry=now()
  const r=await rpc({op:'botState'})
  if(mine!==ticket)return bots
  bots=Array.isArray(r?.bots)?r.bots:[]
  loaded=true;error=''
  paint();syncPoll()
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
  try{
   const r=await rpc({op:'agents'})
   models=(Array.isArray(r?.agents)?r.agents:[]).filter(a=>a?.id&&a.id!=='api-auto').map(a=>({id:String(a.id),label:String(a.label||a.id)}))
  }catch{models=[]}
  modelsLoaded=true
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
   tell(t('bot.deleted'))
   await reload()
   await refresh(b.id,{deleted:true})
  })
 }
 function open(id){
  const b=find(id),bid=b?.id??botIdOf(id)
  return op('open:'+bid,async()=>{
   if(overviewDialog?.open)overviewDialog.close()
   await rpc({op:'open',chat:bid})
   await openChat(bid)
  })
 }
 async function editor(b){
  await loadAgents()
  const d=dialog('bot-edit')
  if(!d){tell(t('bot.dialogBusy'));return null}
  d.className='bot-dialog'
  d.innerHTML=botFormHtml(b,models)
  const field=n=>d.querySelector('[name='+n+']')
  const showError=msg=>{const el=d.querySelector('[role=alert]');if(el){el.textContent=msg;el.hidden=!msg}}
  const selectAvatar=val=>{
   const hidden=field('avatar');if(hidden)hidden.value=val
   const preview=d.querySelector?.('.bot-avatar-preview')
   if(preview)preview.src=botAvatarSrc({id:b?.id??1,avatar:val})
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
   if(!saving&&ev.target?.closest?.('[data-bf]')?.dataset?.bf==='cancel')d.close()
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
   const avatarChanged=b?avatar!==botAvatarValue(b.avatar):!!avatar
   const payload=avatarChanged?{...v,avatar}:v
   saving=true
   showError('')
   const release=holdButton(d.querySelector('[type=submit]'),t('common.saving'))
   try{
    await rpc(b?{op:'botUpdate',id:b.id,...payload}:{op:'botCreate',...payload})
   }catch(e){
    saving=false;release()
    const msg=message(e)
    showError(msg);tell(msg)
    return
   }
   saving=false;release()
   d.close()
   tell(t(b?'bot.saved':'bot.created'))
   await reload()
   if(b)try{await refresh(b.id)}catch(e){tell(message(e))}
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
  return d
 }
 function click(el){
  const act=el?.dataset?.bot,id=el?.dataset?.bid
  switch(act){
  case 'create':return editor(null)
  case 'edit':{const b=find(id);return b?editor(b):Promise.resolve(null)}
  case 'open':return open(id)
  case 'pause':return pause(id,el.dataset.paused==null?undefined:el.dataset.paused==='1')
  case 'run':return runNow(id,el.dataset.name)
  case 'delete':return remove(id)
  case 'runs':return runs(id)
  case 'schedToggle':return toggleSchedule(id)
  case 'schedRemove':return removeSchedule(id)
  case 'settings':
   if(overviewDialog?.open)overviewDialog.close()
   return Promise.resolve(openSettings(id==null?undefined:botIdOf(id)))
  case 'closeOverview':overviewDialog?.close();return Promise.resolve()
  case 'retry':return reload()
  }
  return Promise.resolve()
 }
 function submit(form){
  if(form?.dataset?.botForm!=='schedule')return Promise.resolve(false)
  const val=n=>form.querySelector('[name='+n+']')
  return addSchedule(form.dataset.bid,{label:val('label')?.value,rule:val('rule')?.value,timezone:val('timezone')?.value,enabled:!!val('enabled')?.checked},form)
 }
 function mount(el){slot=el;if(el)el._botHtml=undefined;paint()}
 function unmount(){slot=null;syncPoll()}
 return {
  load,reload,prefetch,loadAgents,paint,syncPoll,mount,unmount,click,submit,overview,
  create:()=>editor(null),edit:id=>{const b=find(id);return b?editor(b):Promise.resolve(null)},
  pause,runNow,remove,open,runs,addSchedule,toggleSchedule,removeSchedule,
  get bots(){return bots},get agents(){return models},get busy(){return busy},get polling(){return pollId!=null},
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
 if(nav)swapBotNode(nav,'<div class="bot-nav" data-bot-nav>'+botEntryHtml(botUi.bots)+botSidebarHtml(botUi.bots,activeId)+'</div>')
 else swapBotNode(document.querySelector('.bot-entry'),botEntryHtml(botUi.bots))
 if(state.thread?.kind==='bot')swapBotNode(document.querySelector('.bot-head'),botHeaderHtml(state,botUi.bots,botUi.busy))
}
let botFocusId
const botUi=botActions({
 rpc,tell,ask:askConfirm,dialog:botDialog,render:renderBotViews,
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
  section='conversations';view='standalone';mode='chat';q='';composing=false
  await refresh(null,false,id)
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
 await Promise.all([botUi.loadAgents(),botUi.reload()])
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
function desktopBar(){
 const d=desktopState
 if(!desktopAvailable||!d||(d.mode==='off'&&!d.stopped))return ''
 if(d.stopped)return '<div class="desktop-bar stopped" role="status">'+icon('lock')+'<span>'+escape(t('desktop.barStopped'))+'</span>'+btn('desktopResume',t('desktop.barResume'),'','small','',t('desktop.barResumeHint'))+'</div>'
 if(!state.thread)return ''
 if(d.level==='read'||d.level==='control')return '<div class="desktop-bar" role="status" aria-live="polite" title="'+escape(t('desktop.barBgTitle'))+'">'+icon('lock')+'<span>'+escape(t('desktop.barActive',{level:t('desktop.level.'+d.level)}))+'</span>'+btn('desktopStop',t('desktop.barStop'),'','small','',t('desktop.barStopHint'))+btn('desktopPanel',t('desktop.barPerms'),'','small','',t('desktop.barPermsHint'))+'</div>'
 return '<div class="desktop-bar offer">'+icon('lock')+'<span>'+escape(t('desktop.barOff'))+'</span>'+btn('desktopEnable',t('desktop.barEnable'),'','small','',t('desktop.barEnableHint'))+'</div>'
}
function updateDesktopBar(){
 $('desktop-slot').innerHTML=desktopBar()
}
function renderGlobalBars(){
 updateDesktopBar()
}
// 待确认轮询：仅 mode 非 off 且 risk==='ask' 且当前有对话时进行；页面隐藏时暂停。
function syncDesktopPolling(){
 clearTimeout(desktopPollTimer);desktopPollTimer=null
 const d=desktopState
 if(!desktopAvailable||!d||d.stopped||d.mode==='off'||d.risk!=='ask'||!state.thread||document.hidden)return
 desktopPollTimer=setTimeout(pollDesktopPending,1500)
}
async function pollDesktopPending(){
 const chat=state.thread?.id
 if(chat==null||!desktopAvailable||desktopState?.stopped||desktopState?.risk!=='ask')return
 try{
  const r=await rpc({op:'desktopPending',chat})
  if(state.thread?.id!==chat||desktopState?.stopped)return
  const items=(r.items||[]).filter(x=>!desktopHandled.has(x.id)&&x.id!==desktopShownId&&!desktopQueue.some(y=>y.id===x.id)).sort((a,b)=>(a.createdAt||0)-(b.createdAt||0))
  desktopQueue.push(...items)
  showDesktopConfirm()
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
export function anyDialogOpen(){return ['dialog','settings','optimize-dialog','desktop-confirm','confirm-dialog','desktop-onboard','summary-dialog','backup-dialog','backup-result','bot-overview','bot-edit','bot-runs','chat-search','lang-choice'].some(id=>$(id)?.open)}
let langPromptShown=false
export function langChoiceHtml(selected){
 const lang=selected==='zh'?'zh':'en'
 return '<form><header><h2 id="lang-choice-title">'+escape(t('lang.title'))+'</h2></header><p>'+escape(t('lang.subtitle'))+'</p><fieldset class="lang-options"><legend>'+escape(t('lang.title'))+'</legend>'+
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
   state.settings.lang=getLang()
   state.settings.langChosen=true
   rerenderCurrentView()
   d.close()
   maybeOnboard()
  }catch(e){$('lang-choice-error').textContent=t('lang.error')}
  finally{controls.forEach(el=>el.disabled=false)}
 })
 document.body.appendChild(d)
 d.showModal()
 langPromptShown=true
}
function maybeOnboard(){
 if(state.settings?.langChosen===false){maybeChooseLanguage();return}
 if(onboardAuto||!desktopAvailable||!desktopState||desktopState.onboarded!==false)return
 if(anyDialogOpen())return
 onboardAuto=true
 openOnboard()
}
function onboardHtml(){
 const d=desktopState||{mode:'ask',level:null}
 const step=onboardStep
 let body=''
 if(step===0)body='<p>'+escape(t('desktop.onboard.step0Body'))+'</p><small class="desktop-note">'+escape(t('desktop.onboard.step0Note'))+'</small>'
 if(step===1)body='<ul class="desktop-cards">'+[1,2,3,4,5,6,7].map(i=>'<li>'+escape(t('desktop.onboard.card'+i))+'</li>').join('')+'</ul>'
 if(step===2)body='<label>'+escape(t('desktop.onboard.initialMode'))+'<select id="onboard-mode">'+desktopModeOptions().map(([v,l])=>'<option value="'+v+'"'+(d.mode===v?' selected':'')+'>'+escape(l)+'</option>').join('')+'</select></label>'+
  (state.thread?'<label>'+escape(t('desktop.onboard.chatGrant',{title:state.thread.title}))+'<select id="onboard-grant"><option value=""'+(!d.level?' selected':'')+'>'+escape(t('desktop.level.none'))+'</option><option value="read"'+(d.level==='read'?' selected':'')+'>'+escape(t('desktop.level.read'))+'</option><option value="control"'+(d.level==='control'?' selected':'')+'>'+escape(t('desktop.level.control'))+'</option></select></label>':'<small class="desktop-note">'+escape(t('desktop.onboard.noChatNote'))+'</small>')+
  '<small class="desktop-note">'+escape(t('desktop.onboard.applyNote'))+'</small>'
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
}
async function setDesktopPref(patch){
 try{
  const r=await desktopCall('desktopSetPref',patch)
  if(desktopState)Object.assign(desktopState,r)
  if(patch.mode&&$('desktop-mode'))$('desktop-mode').value=r.mode
  if(patch.closeAction!==undefined)syncCloseAction()
  updateDesktopBar();syncDesktopPolling()
  return true
 }catch(e){fail(e);return false}
}
async function grantDesktop(value){
 if(!state.thread)return tell(t('desktop.needChatForGrant'))
 try{
  await desktopCall('desktopGrant',{chat:state.thread.id,level:value||null})
  await loadDesktop()
 }catch(e){fail(e)}
 for(const id of ['desktop-grant','onboard-grant'])if($(id))$(id).value=desktopState?.level||''
}
function desktopProfilesHtml(){
 return desktopNames.map((n,i)=>'<li><span>'+escape(n)+'</span><code>{{'+escape(n)+'}}</code>'+btn('desktopProfileDelete',t('common.delete'),'','small danger',i,t('desktop.profileDeleteHint',{name:n}))+'</li>').join('')||'<li class="empty">'+escape(t('desktop.profileEmpty'))+'</li>'
}
function desktopPanelHtml(){
 if(!desktopAvailable){
  const reason=desktopError?t('desktop.unavailableReason',{reason:localize(desktopError)}):''
  return '<div class="desktop-unavailable" role="alert">'+escape(t('desktop.unavailable',{reason}))+'<br>'+escape(t('desktop.unavailableHint'))+'</div>'
 }
 const d=desktopState||{},caps=d.capabilities||{},grant=d.level||''
 const cap=v=>v?t('desktop.capAvailable'):t('desktop.capUnavailable')
 const opts=(entries,cur)=>entries.map(([v,l])=>'<option value="'+v+'"'+(cur===v?' selected':'')+'>'+escape(l)+'</option>').join('')
 return '<div class="desktop-section"><label>'+escape(t('desktop.masterSwitch'))+'<select id="desktop-mode">'+opts(desktopModeOptions(),d.mode)+'</select></label>'+
  '<small class="desktop-note">'+escape(t('desktop.masterNote1'))+'</small>'+
  '<small class="desktop-note">'+escape(t('desktop.masterNote2'))+'</small>'+
  '<div class="group">'+btn('desktopOnboard',t('desktop.reopenOnboard'),'','small','',t('desktop.reopenOnboardHint'))+'</div></div>'+
  '<div class="desktop-section"><label>'+escape(t('desktop.riskLabel'))+'<select id="desktop-risk">'+opts(desktopRiskOptions(),d.risk)+'</select></label>'+
  '<small class="desktop-note">'+escape(t('desktop.riskNote'))+'</small></div>'+
  '<div class="desktop-section"><label>'+escape(t('desktop.imageLabel'))+'<select id="desktop-image">'+opts(desktopImageOptions(),d.image)+'</select></label>'+
  '<small class="desktop-note">'+escape(t('desktop.imageNote'))+'</small>'+
  '<small class="desktop-warn" id="desktop-full-warn"'+(d.image==='full'?'':' hidden')+'>'+escape(t('desktop.fullWarn'))+'</small></div>'+
  '<div class="desktop-section"><label>'+escape(t('desktop.closeLabel'))+'<select id="close-action">'+opts([['minimize',t('desktop.close.minimize')],['quit',t('desktop.close.quit')]],d.closeAction==='quit'?'quit':'minimize')+'</select></label>'+
  '<small class="desktop-note">'+escape(t('desktop.closeNote'))+'</small></div>'+
  '<div class="desktop-section"><h3>'+escape(t('desktop.capHeading'))+'</h3><small>'+escape(t('desktop.capSummary',{platform:d.platform||t('common.unknown'),read:cap(caps.read),control:cap(caps.control),tree:cap(caps.tree)}))+'</small>'+
  (caps.details?.length?'<ul class="desktop-details">'+caps.details.map(x=>'<li>'+escape(localize(x))+'</li>').join('')+'</ul>':'')+'</div>'+
  '<div class="desktop-section"><h3>'+escape(t('desktop.chatGrantHeading'))+'</h3>'+
  (state.thread?'<label>'+escape(t('desktop.chatGrantLabel',{title:state.thread.title}))+'<select id="desktop-grant"><option value=""'+(grant===''?' selected':'')+'>'+escape(t('desktop.level.none'))+'</option><option value="read"'+(grant==='read'?' selected':'')+'>'+escape(t('desktop.level.read'))+'</option><option value="control"'+(grant==='control'?' selected':'')+'>'+escape(t('desktop.level.control'))+'</option></select></label><small class="desktop-note">'+escape(t('desktop.chatGrantNote'))+'</small>':'<label>'+escape(t('desktop.chatGrantHeading'))+'<select id="desktop-grant" disabled title="'+escape(t('desktop.chatGrantDisabledHint'))+'"><option>'+escape(t('desktop.level.none'))+'</option></select></label><small class="desktop-note">'+escape(t('desktop.needChatForGrant'))+'</small>')+'</div>'+
  '<div class="desktop-section"><h3>'+escape(t('desktop.profileHeading'))+'</h3><small class="desktop-note">'+escape(t('desktop.profileNote'))+'</small>'+
  '<ul class="desktop-profiles" id="desktop-profiles">'+desktopProfilesHtml()+'</ul>'+
  '<div class="desktop-profile-form"><label>'+escape(t('desktop.profileNameLabel'))+'<input id="dp-name" maxlength="40" autocomplete="off" placeholder="'+escape(t('desktop.profileNamePlaceholder'))+'"></label><label>'+escape(t('desktop.profileValueLabel'))+'<input id="dp-value" type="password" maxlength="2000" autocomplete="new-password"></label>'+
  btn('desktopProfileToggle',t('common.show'),'','small','',t('desktop.profileToggleHint'))+btn('desktopProfileAdd',t('desktop.profileAdd'),'','primary small','',t('desktop.profileAddHint'))+'</div></div>'+
  '<div class="desktop-section"><h3>'+escape(t('desktop.auditHeading'))+'</h3><div class="group">'+btn('desktopAuditRefresh',t('common.refresh'),'','small')+btn('desktopAuditClear',t('desktop.auditClear'),'','small danger')+'</div>'+
  '<ul class="desktop-audit" id="desktop-audit"><li class="empty">'+escape(t('desktop.auditLoading'))+'</li></ul></div>'
}
async function loadDesktopPanel(slot,focusGrant){
 await loadDesktop()
 if(!slot.isConnected)return
 slot.innerHTML=desktopPanelHtml()
 if(focusGrant)$('desktop-grant')?.focus()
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
function askConfirm(title,message,ok=t('common.confirm')){
 return new Promise(resolve=>{
  const d=$('confirm-dialog')
  if(d.open){resolve(false);return}
  d.innerHTML='<form method="dialog"><header><h2>'+escape(title)+'</h2></header><p class="confirm-message">'+escape(message)+'</p><footer><button value="cancel" type="submit">'+escape(t('common.cancel'))+'</button><button value="ok" type="submit" class="primary">'+escape(ok)+'</button></footer></form>'
  d.returnValue=''
  d.addEventListener('close',()=>resolve(d.returnValue==='ok'),{once:true})
  d.showModal()
 })
}
async function exportChat(json){
 const {thread:th,messages:msgs}=state
 const filename='Pharness-'+th.id+(json?'.json':'.md')
 const content=json?JSON.stringify({version:1,title:th.title,messages:msgs},null,2):
   '# '+th.title.replace(/[\r\n]/g,' ')+'\n\n'+msgs.map(m=>'## '+(m.role==='user'?t('chat.role.user'):assistantLabel(m.role))+' · '+new Date(m.created).toISOString()+'\n\n'+m.body+'\n').join('\n')
 if(desktop){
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
 return {scope:'project',section:'projects',mode:'board'}
}
// 顶部只保留三个命名入口；设置在侧栏左下角（settingsButtonHtml）。
export function navigationHtml(current){
 const items=[
  ['conversations',t('nav.conversations'),'chat'],['projects',t('nav.project'),'folder'],
  ['knowledge',t('nav.resources'),'book']
 ]
 return '<nav>'+items.map(([action,label,glyph])=>
  '<button type="button" data-go="'+action+'" class="nav'+(action===current?' on':'')+'"'+
  (action===current?' aria-current="page"':'')+
  ' title="'+escape(label)+'" aria-label="'+escape(label)+'">'+icon(glyph)+'<span>'+escape(label)+'</span></button>'
 ).join('')+'</nav>'
}
// 侧栏左下角的设置按钮：只有齿轮图标，悬浮提示与无障碍名称为「设置」。
export function settingsButtonHtml(){
 const label=escape(t('nav.settings'))
 return '<button type="button" data-go="settings" class="settings-gear" aria-haspopup="dialog" title="'+label+'" aria-label="'+label+'">'+icon('gear')+'</button>'
}
// 只渲染对话列表本身；新建与搜索入口在侧栏的 historyToolsHtml 工具行。
export function historyHtml({chats,thread}){
 return '<div class="history">'+(chats.map(c=>'<button data-go="open" data-id="'+c.id+'" class="'+(thread?.id===c.id?'on':'')+'"><span>'+escape((c.pin?'★ ':'')+c.title)+'</span><small>'+fmt(c.updated)+'</small></button>').join('')||'<small>'+escape(t('nav.noMatchingRecords'))+'</small>')+'</div>'
}
// 「对话」板块的紧凑工具行：左边新建对话（加号），右边像搜索框的按钮，点开全页搜索（openChatSearch）。
export function historyToolsHtml(){
 const label=escape(t('search.placeholder'))
 return '<div class="history-tools">'+plus('newStandalone',t('nav.newStandalone'))+
  '<button type="button" data-go="openChatSearch" class="search-entry" aria-haspopup="dialog" title="'+label+'" aria-label="'+label+'">'+icon('search')+'<span>'+escape(t('search.short'))+'</span></button></div>'
}
// 侧栏：参数默认取当前界面状态；对话/项目作用域顶部放 Bot 入口（不占用三个命名导航位）。
// 「对话」板块直接列独立对话历史（仅未归档）；项目板块列项目，非看板时附项目内对话历史。
export function sidebarHtml(st=state,sec=section,md=mode,bots=botUi.bots){
 const p=st.current
 const nav='<div class="brand"><i>P</i> Pharness</div>'+navigationHtml(sec)
 if(sec==='knowledge')return nav
 const project=sec==='projects'
 const projects='<div class="section">'+escape(t('nav.projects'))+plus('add',t('nav.addFolder'))+'</div><div class="projects">'+
  st.projects.map(x=>'<button class="project '+(x.id===p?.id?'active':'')+'" title="'+escape(x.path)+'" data-go="select" data-id="'+x.id+'">'+icon('folder')+'<span>'+escape(x.name)+'</span><b>'+x.pending+'</b></button>').join('')+'</div>'
 const toggle=btn('toggleList',project?(md==='board'?t('nav.projects'):t('nav.projectHistory')):t('nav.history'),'down','toggle-list')
 // Bot 入口下直接列出所有 Bot，点击即可打开对话；入口本身仍打开概览弹窗。
 const botNav='<div class="bot-nav" data-bot-nav>'+botEntryHtml(bots)+botSidebarHtml(bots,st.thread?.kind==='bot'?st.thread.id:null)+'</div>'
 if(!project){
  // 侧栏对话板块只放独立对话；项目内对话仍在项目板块里。当前若停在项目视图，列表来自 standaloneChats。
  const solo=st.view==='standalone'
  const chats=solo?st.chats||[]:st.standaloneChats||[]
  const list=historyHtml({chats,thread:solo?st.thread:null})
  return nav+'<div class="context">'+botNav+historyToolsHtml()+toggle+'<div class="lists">'+list+'</div></div>'
 }
 return nav+'<div class="context">'+botNav+toggle+'<div class="lists">'+projects+(md==='board'?'':historyHtml(st))+'</div></div>'
}
// 整个侧栏：导航与列表 + 左下角设置齿轮与本地工作区标识（知识库视图也保留齿轮）。
function asideHtml(){
 return sidebarHtml()+'<div class="bottom">'+settingsButtonHtml()+'<small><i class="dot d2"></i>'+escape(t('nav.localWorkspace'))+'</small></div>'
}
function render(keepSearch=false){
 closeMsgMenu()
 const search=keepSearch?$('query'):null
 const cursor=search&&search===document.activeElement?[search.selectionStart,search.selectionEnd]:null
 const p=state.current,chat=mode!=='board',sa=solo()
 const titles={board:t('nav.board'),chat:t('nav.chat')}
 const projectTabs=section==='projects'?btn('board',t('nav.board'),'board',chat?'':'on')+btn('chat',t('nav.conversations'),'chat',chat?'on':''):' / '+escape(titles[mode])
 const expanded=keepSearch&&!!document.querySelector('.context.expanded')
 $('app').innerHTML='<aside>'+asideHtml()+'</aside><main>'+
 (sa?standaloneMain():!p?'<div class="blank">'+icon('folder')+'<h1>'+escape(t('workspace.emptyTitle'))+'</h1><div class="group">'+btn('add',t('workspace.selectFolder'),'plus','primary')+btn('newStandalone',t('nav.newStandalone'),'chat')+'</div></div>':
 '<div class="crumb">'+icon('folder')+'<span>'+escape(p.name)+'</span>'+projectTabs+'</div><div class="workspace'+(chat?' chat-page':'')+'"><div class="top"><div><h1>'+escape(p.name)+'</h1><button class="path" title="'+escape(t('workspace.relinkTitle'))+'" data-go="relink">'+escape(p.path)+icon('edit')+'</button></div><div class="group top-actions">'+btn('projectPermission',t('workspace.dirPermission'),'lock')+btn(chat?'new':'createTask',chat?t('nav.newChat'):t('workspace.newTask'),'plus','primary')+'</div></div>'+
 // 对话模式不再有「对话 + 搜索框」那条栏（搜索走全页对话搜索）；看板模式保留网格/列表与任务搜索。
 (chat?thread():'<div class="bar">'+btn('grid',t('workspace.boardTab'),'board',!list?'tab chosen':'tab')+btn('list',t('workspace.listTab'),'list',list?'tab chosen':'tab')+
 '<label class="search">'+icon('search')+'<input id="query" placeholder="'+escape(t('workspace.searchTasks'))+'" value="'+escape(q)+'"></label></div>'+board())+'</div>')+'</main>'
 if(expanded)document.querySelector('.context')?.classList.add('expanded')
 document.querySelector('.toggle-list')?.setAttribute('aria-expanded',String(!!expanded))
 if($('log'))$('log').scrollTop=$('log').scrollHeight
 if($('draft')){$('draft').value=state.thread.draft||'';updateComposer()}
 if(cursor&&$('query')){$('query').focus();$('query').setSelectionRange(...cursor)}
}
// 独立对话：进来就是对话本身，没有面包屑、页面标题和搜索栏；无对话时 thread() 自带空态与新建按钮。
export function standaloneMain(st=state){
 return '<div class="workspace chat-page">'+thread(st)+'</div>'
}
function field(label,name,val='',type='input'){
 return '<label>'+escape(label)+(type==='input'?'<input name="'+name+'" required maxlength="'+(name==='path'?4096:120)+'" value="'+escape(val)+'">':'<textarea name="'+name+'" maxlength="6000">'+escape(val)+'</textarea>')+'</label>'
}
function choice(label,name,choices,v){return '<label>'+escape(label)+'<select name="'+name+'">'+choices.map((x,i)=>'<option value="'+i+'" '+(i===v?'selected':'')+'>'+escape(x)+'</option>').join('')+'</select></label>'}
function modal(title,body,submit,ok=t('common.save'),extra='',noCancel=false){
 const d=$('dialog')
 if(d.open)return
 d.className=''
 d.innerHTML='<form><header><h2>'+escape(title)+'</h2>'+btn('close','','close','small','',t('common.close'))+'</header>'+body+'<footer>'+extra+(noCancel?'':btn('close',t('common.cancel')))+'<button class="primary" type="submit">'+escape(ok)+'</button></footer></form>'
 d.querySelector('form').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget
   try{form.querySelector('[type=submit]').disabled=true;await submit(Object.fromEntries(new FormData(form)));d.close()}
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
  if(ready&&approved)actions+='<button type="button" data-go="updateQuit" class="primary"'+(updateQuitting?' disabled':'')+'>'+escape(updateQuitting?t('update.quittingBtn'):t('update.quitBtn'))+'</button>'
  else if(!ready&&u.phase!=='downloading')actions+='<button type="button" data-go="updateNow" class="primary"'+(updateChecking?' disabled':'')+'>'+escape(updateChecking?t('update.status.downloading'):t('update.updateNow'))+'</button>'
 }
 if(offer&&u.phase!=='downloading')actions+='<button type="button" data-go="updateDismiss"'+(updateQuitting?' disabled':'')+' title="'+escape(t('update.laterHint'))+'">'+escape(t('update.laterBtn'))+'</button>'
 return '<div class="update-section"><h3>'+escape(t('update.heading'))+'</h3>'+
  (u.lastInstalled?'<div class="update-installed">'+escape(t('update.lastInstalled',{version:u.lastInstalled}))+'</div>':'')+
  '<div class="update-meta"><span>'+escape(t('update.currentVersion',{version:u.current||''}))+'</span>'+
  (u.lastChecked>0?'<span>'+escape(t('update.lastChecked',{time:fmt(u.lastChecked)}))+'</span>':'')+'</div>'+
  '<div class="update-status'+statusCls+'">'+escape(updateStatusText(u))+'</div>'+
  (pct!==null?'<div class="update-progress" aria-hidden="true"><span style="width:'+pct+'%"></span></div>':'')+
  extra+
  '<div class="update-controls">'+
  '<label class="update-toggle"><input type="checkbox" id="update-enabled"'+(u.enabled?' checked':'')+'><span>'+escape(t('update.autoToggle'))+'</span></label>'+
  '<div class="update-actions">'+actions+
  '<button type="button" data-go="updateCheck"'+(busyCheck?' disabled':'')+'>'+escape(busyCheck?t('update.checkingBtn'):t('update.checkBtn'))+'</button></div>'+
  '</div><small>'+escape(t('update.autoNote'))+'</small></div>'
}
function renderUpdateSection(){
 if(!$('settings').open)return
 const slot=$('update-section')
 if(!slot)return
 const html=updateSectionHtml()
 if(slot._html!==html){slot._html=html;slot.innerHTML=html}
}
// 发现新版本时顶部提示条的数据：下载中、已下载可安装、仅可手动下载（manual）以及已跳过/出错时不显示。
function updateBannerInfo(u){
 if(!desktop||!u||!u.supported)return null
 const ver=u.latest?.version
 if(!ver||u.phase==='error'||u.phase==='checking')return null
 if(u.skipped&&u.skipped===ver)return null
 const manual=u.installMode==='manual'
 const canInstall=u.installMode==='exit'
 if(!manual&&!canInstall)return null
 if(u.phase==='downloading'){
  const p=u.progress
  const pct=p&&p.total>0?Math.max(0,Math.min(100,Math.round((p.received/p.total)*100))):null
  return {phase:'downloading',version:ver,text:pct===null?t('update.bannerDownloading',{version:ver}):t('update.bannerDownloadingPct',{version:ver,percent:pct})}
 }
 if(u.phase==='ready'&&canInstall&&(u.enabled!==false||u.approved===ver))return {phase:'ready',version:ver,text:t('update.bannerReady',{version:ver})}
 return {phase:'available',version:ver,text:t('update.bannerAvailable',{version:ver})}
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
 let actions
 if(info.phase==='downloading')actions=later
 else if(manual)actions='<a class="primary" href="'+escape(updateReleaseLink(u))+'" target="_blank" rel="noreferrer">'+escape(t('update.downloadBtn'))+'</a>'+later
 else if(info.phase==='ready')actions='<button type="button" data-go="updateQuit" class="primary"'+(updateQuitting?' disabled':'')+'>'+escape(updateQuitting?t('update.quittingBtn'):t('update.quitBtn'))+'</button>'+later
 else actions='<button type="button" data-go="updateNow" class="primary"'+(updateChecking?' disabled':'')+'>'+escape(updateChecking?t('update.status.downloading'):t('update.updateNow'))+'</button>'+later
 const html='<span class="update-banner-text">'+escape(info.text)+'</span>'+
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
 updatePollTimer=setTimeout(pollUpdateStatus,UPDATE_POLL_MS)
}
async function pollUpdateStatus(){
 updatePollTimer=null
 if(!desktop||updateStopped||document.visibilityState!=='visible')return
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
  return '<li><div class="archived-main"><strong>'+escape(c?.title)+'</strong><small>'+meta+'</small></div><div class="archived-actions">'+
   btn('archivedRestore',t('archive.restore'),'','small',key,t('archive.restoreHint'))+btn('archivedDelete',t('common.delete'),'','small danger',key,t('archive.deleteHint'))+'</div></li>'
 }).join('')+'</ul>'
 return '<div class="archived-section" id="archived-section"><h3>'+escape(t('archive.heading'))+'</h3><small>'+escape(t('archive.intro'))+'</small>'+body+'</div>'
}
// 「对话id:项目id」→ {chat, project}；空项目 id 表示独立对话。
export function parseArchivedId(raw){
 const [chat,proj='']=String(raw??'').split(':')
 return {chat:Number(chat),project:proj===''?null:Number(proj)}
}
let archivedTicket=0
async function loadArchived(){
 if(!$('archived-section'))return
 const ticket=++archivedTicket
 let html
 try{
  const items=await rpc({op:'archivedChats'})
  html=archivedSectionHtml(Array.isArray(items)?items:[])
 }catch(e){html=archivedSectionHtml(null,localize(e?.message||String(e)))}
 const slot=$('archived-section')
 if(ticket===archivedTicket&&slot)slot.outerHTML=html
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
 const options=folders.map(x=>'<option value="'+escape(x.path)+'" title="'+escape(x.path)+'">'+escape(x.name+(x.isProject?' · '+t('nav.project'):'')+' — '+x.path)+'</option>').join('')
 return (options?'<label>'+escape(t('move.existing'))+'<select name="existing"><option value="">'+escape(t('move.existingNone'))+'</option>'+options+'</select></label>':'')+
  '<div class="move-path"><label>'+escape(t('move.pathField'))+'<input name="path" maxlength="4096" autocomplete="off" value="'+escape(value)+'"></label>'+btn('pick',t('common.browseFolder'),'folder')+'</div>'+
  '<small>'+escape(t('move.note'))+'</small>'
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
  return '<li><button type="button" data-go="openSearchResult" data-id="'+key+'" class="search-item"><strong>'+(c?.pin?'★ ':'')+highlightSnippet(c?.title,query)+'</strong><small>'+meta+'</small>'+snippet+'</button></li>'
 }).join('')+'</ul>'
}
let chatSearchTicket=0,chatSearchTimer,chatSearchTrigger,chatSearchKeepFocus=false
function chatSearchDialog(){
 let d=$('chat-search')
 if(d)return d
 d=document.createElement('dialog')
 d.id='chat-search';d.className='chat-search-page'
 document.body.append(d)
 d.addEventListener('close',()=>{
  clearTimeout(chatSearchTimer);chatSearchTicket++
  d.replaceChildren()
  if(chatSearchKeepFocus){chatSearchKeepFocus=false;return}
  if(chatSearchTrigger?.isConnected)chatSearchTrigger.focus()
  else document.querySelector('[data-go=openChatSearch]')?.focus()
 })
 // 中文输入法合成期间不查询，合成结束再查。
 d.addEventListener('input',e=>{if(e.target.id==='chat-search-input'&&!e.isComposing)scheduleChatSearch()})
 d.addEventListener('compositionend',e=>{if(e.target.id==='chat-search-input')scheduleChatSearch()})
 d.addEventListener('keydown',e=>{
  if(e.target.id!=='chat-search-input'||e.isComposing)return
  const first=d.querySelector('.search-item')
  if(e.key==='Enter'&&first){e.preventDefault();first.click()}
  else if(e.key==='ArrowDown'&&first){e.preventDefault();first.focus()}
 })
 return d
}
function openChatSearch(){
 const d=chatSearchDialog()
 if(d.open)return
 chatSearchTrigger=document.activeElement
 d.setAttribute('aria-label',t('search.placeholder'))
 d.innerHTML=chatSearchHtml()
 d.showModal()
 $('chat-search-input')?.focus()
 runChatSearch('')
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
  html=chatSearchResultsHtml(Array.isArray(items)?items:[],query)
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
  const permIndex=LEVEL_KEYS.indexOf(state.settings?.permission||'ask')
  return '<form id="permission-form">'+choice(t('settings.globalPerm'),'permission',LEVEL_KEYS.map(levelLabel),permIndex)+
   '<small>'+escape(t('settings.globalPermNote'))+'<br>'+escape(t('settings.globalPermDetail'))+'<br>'+escape(t('perm.boundary'))+' '+escape(t('settings.autoRouteNoDir'))+'</small>'+
   submitRow(t('common.save'))+'</form><h3>'+escape(t('desktop.panelTitle'))+'</h3><div id="desktop-settings">'+escape(t('common.loading'))+'</div>'
 }
 const langOpts=LANGS.map(l=>'<option value="'+l.id+'"'+(getLang()===l.id?' selected':'')+'>'+escape(l.label)+'</option>').join('')
 return '<label>'+escape(t('settings.language'))+'<select id="lang-select">'+langOpts+'</select></label>'+
  '<small>'+escape(t('settings.languageNote'))+'</small>'+contextLimitsHtml(st?.settings?.context)+'<div id="update-section"></div>'+archivedSectionHtml()+backupSectionHtml()
}
// 上下文预算设置：与后端 setContextLimits 校验范围一致，先在前端拦下明显错误。
function contextLimitsHtml(lim={}){
 const num=(name,label,min,max,v)=>'<label>'+escape(label)+'<input name="'+name+'" type="number" required min="'+min+'" max="'+max+'" step="1" inputmode="numeric" value="'+escape(v??'')+'"></label>'
 return '<form id="context-form" class="ctx-limits"><h3>'+escape(t('ctx.settingsHeading'))+'</h3><div class="group">'+
  num('budget',t('ctx.budgetField'),100,200000,lim?.budget)+num('maxMessages',t('ctx.maxField'),1,50,lim?.maxMessages)+'</div>'+
  '<small>'+escape(t('ctx.settingsNote'))+'</small>'+submitRow(t('ctx.settingsSave'))+'</form>'
}
export async function submitContextLimits(v,{rpc,refresh}){
 const budget=Number(String(v?.budget??'').trim()||NaN),maxMessages=Number(String(v?.maxMessages??'').trim()||NaN)
 if(!Number.isInteger(budget)||budget<100||budget>200000)throw Error(t('ctx.budgetInvalid'))
 if(!Number.isInteger(maxMessages)||maxMessages<1||maxMessages>50)throw Error(t('ctx.maxInvalid'))
 const r=await rpc({op:'setContextLimits',budget,maxMessages})
 if(refresh)await refresh(r)
 return r
}
function bindContextForm(form){
 if(!form)return
 form.onsubmit=async e=>{
  e.preventDefault()
  const button=form.querySelector('[type=submit]')
  button.disabled=true
  try{
   await submitContextLimits(Object.fromEntries(new FormData(form)),{rpc,refresh:()=>refresh()})
   tell(t('ctx.settingsSaved'))
  }catch(err){fail(err)}
  finally{button.disabled=false}
 }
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
function openSettings(tab='general',focusGrant=false){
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
  bindContextForm($('context-form'))
  loadArchived()
  renderUpdateSection()
  if(desktop)loadUpdateStatus()
 }else if(tab==='security'){
  settingsForm($('permission-form'),async v=>{
   await rpc({op:'setPermission',permission:LEVEL_KEYS[v.permission]})
   await refresh()
  })
  loadDesktopPanel($('desktop-settings'),focusGrant).catch(fail)
 }else if(tab==='models'){
  loadAgents($('agent-settings'))
  if(desktop)loadModels($('model-settings'))
 }else if(tab==='bot'){
  loadBotSettings().catch(fail)
 }
}
async function loadAgents(slot){
 try{
   const result=await rpc({op:'agents'})
   if(!slot.isConnected)return
   agents=result.agents;notices=result.notices
   const options=agents.map(a=>(a.id==='api-auto'?t('assistant.autoRoute'):a.label)+' · '+a.mode)
   slot.innerHTML='<form><h3>'+escape(t('agents.title'))+'</h3><small>'+escape(t(desktop?'agents.introDesktop':'agents.introWeb',{count:agents.length}))+'</small>'+
    (desktop?choice(t('agents.entryField'),'agent',[t('assistant.localOnly'),...options],agents.findIndex(a=>a.id===selected)+1):'<ul>'+options.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>')+
    notices.map(n=>'<small>'+escape(localize(n))+'</small>').join('')+
    submitRow(t('common.confirm'))+'</form>'
   settingsForm(slot.querySelector('form'),v=>{
     selected=desktop?(agents[v.agent-1]?.id||''):''
     const button=document.querySelector('.compose [data-go=agents]')
     if(button){
       button.outerHTML=agentsButtonHtml(selected)
       document.querySelector('[data-go=save]').outerHTML=btn('save',selected?t('chat.ask'):t('common.save'),'send','primary')
       updateComposer()
     }
   })
 }catch(e){slot.textContent=localize(e.message)}
}
async function loadModels(slot){
 try{
   const info=await rpc({op:'modelInfo'})
   if(!slot.isConnected)return
   modelInfo=info
   slot.innerHTML='<form><h3>'+escape(t('nav.models'))+'</h3><small>'+escape(t('models.intro'))+'</small>'+
    '<div id="model-panel">'+modelPanel(info)+'</div>'+
    '<details class="madd"><summary>'+escape(t('models.addSummary'))+'</summary><div class="group"><label>'+escape(t('models.addConn'))+'<select id="m-conn">'+connOptions(info)+'</select></label><label>'+escape(t('models.addName'))+'<input id="m-name" maxlength="200" autocomplete="off"></label></div>'+
    '<div class="group"><label>'+escape(t('models.addQuality'))+'<input id="m-quality" type="number" min="0" max="1" step="0.01" placeholder="'+escape(t('models.autoEstimate'))+'"></label><label>'+escape(t('models.addCost'))+'<input id="m-cost" type="number" min="0" max="1" step="0.01" placeholder="'+escape(t('models.autoEstimate'))+'"></label><label>'+escape(t('models.addReasoning'))+'<select id="m-reason"><option value="">'+escape(t('models.autoEstimate'))+'</option><option value="1">'+escape(t('models.supported'))+'</option><option value="0">'+escape(t('models.unsupported'))+'</option></select></label></div>'+
    btn('modelAdd',t('models.addBtn'),'plus')+'</details>'+
    '<h3>'+escape(t('models.importHeading'))+'</h3>'+field(t('models.endpointField'),'endpoint',info.endpoint||'https://api.openai.com/v1')+
    '<label>'+escape(t('models.labelField'))+'<input name="label" maxlength="80" autocomplete="off" placeholder="'+escape(t('models.labelPlaceholder'))+'"></label>'+
    '<label>'+escape(t('models.keyField'))+'<input type="password" autocomplete="off" name="key"></label>'+
    // 测试只验证这组地址与 Key 能否列出模型，不改动已保存连接；type=button，不触发表单提交。
    '<div class="model-test">'+btn('modelTest',t('models.testBtn'))+'<small id="model-test-result" role="status"></small></div>'+
    submitRow(t('models.importBtn'),info.connections.length?btn('disconnect',t('models.deleteAllBtn'),'','danger'):'')+'</form>'
   settingsForm(slot.querySelector('form'),async v=>{
     const r=await rpc({op:'modelConnect',...v})
     if(r.count)selected='api-auto'
     const enabledSuffix=r.count?(solo()?t('models.enabledInChat'):t('models.enabledInProject')):''
     tell(t('models.savedToast',{total:r.total,added:r.added,removed:r.removed,count:r.count,enabledSuffix}))
     await refresh()
   })
 }catch(e){slot.textContent=localize(e.message)}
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
function connOptions(info){return info.connections.map(c=>'<option value="'+c.id+'">'+escape(c.label)+(c.status==='active'?'':escape(t('models.expiredSuffix')))+'</option>').join('')}
function modelPanel(info){
 const conns=info.connections.map(c=>'<li class="mrow"><span class="mname">'+escape(c.label)+'<small>'+escape(c.base)+'</small></span><b class="'+(c.status==='active'?'ok':'bad')+'">'+escape(c.status==='active'?t('models.statusActive'):t('models.statusExpired'))+'</b><small>'+escape(t('models.connMeta',{count:c.count,keyStatus:c.hasKey?t('models.keySaved'):c.status==='active'?t('models.keyNone'):t('models.keyCleared')}))+'</small>'+
   btn('modelRefresh',t('common.refresh'),'','small',c.id,t('models.refreshHint',{label:c.label}))+btn('modelDrop',t('common.delete'),'','small danger',c.id,t('models.dropHint'))+'</li>').join('')
 const models=info.models.map(m=>'<li class="mrow'+(m.enabled&&m.status==='active'?'':' off')+'"><span class="mname">'+escape(m.name)+'<small>'+escape(m.label)+(m.status==='active'?'':escape(t('models.connExpiredTag')))+'</small></span><b>'+escape(m.source==='manual'?t('models.sourceManual'):t('models.sourceAuto'))+'</b><small>'+escape(t('models.meta',{quality:score(m.quality),cost:score(m.cost),reasoning:m.reasoning?t('models.tagReasoning'):'',vision:m.vision?t('models.tagVision'):''}))+'</small>'+
   btn('modelToggle',m.enabled?t('models.disable'):t('models.enable'),'','small',m.id,m.enabled?t('models.toggleDisableHint',{name:m.name}):t('models.toggleEnableHint',{name:m.name}))+btn('modelRemove',t('common.delete'),'','small danger',m.id,t('models.removeHint',{name:m.name}))+'</li>').join('')
 const l=info.last
 const metrics=l?'<small>'+escape(t('models.lastRoute',{reason:localizeRouteReason(l.reason),provider:l.provider?' · '+l.provider:''}))+'<br>'+escape(t('models.lastTokens',{input:l.input??t('common.unknown'),output:l.output??t('common.unknown'),cached:l.cached??t('common.unknown'),ms:l.ms}))+'</small>':''
 return '<h3>'+escape(t('models.connections'))+'</h3><ul class="mlist">'+(conns||'<li class="empty">'+escape(t('models.emptyConns'))+'</li>')+'</ul>'+
  '<h3>'+escape(t('models.sectionTitle',{count:info.count,total:info.total}))+'</h3><ul class="mlist">'+(models||'<li class="empty">'+escape(t('models.emptyModels'))+'</li>')+'</ul>'+metrics
}
async function showModels(info){
 modelInfo=info
 if($('model-panel'))$('model-panel').innerHTML=modelPanel(info)
 if($('m-conn'))$('m-conn').innerHTML=connOptions(info)
 if(!info.count&&selected==='api-auto')selected=''
 if($('agent-settings'))loadAgents($('agent-settings'))
 await refresh()
}
async function mutate(op,data={}){await rpc(payload(op,data));await refresh()}
function switchScope(scope,project,page){
 // Finish each select/open before resolving the next workspace or entering knowledge.
 const change=scopeChange.then(()=>applyScope(scope,project,page))
 scopeChange=change.catch(()=>{})
 return change
}
async function applyScope(scope,project,page){
 // Resolve the remembered project or standalone chat before saving the scope.
 if(scope==='project'){
  if(!project&&state.projects.length)project=(await rpc({op:'state',scope})).current?.id
  if(project)await rpc({op:'select',project})
 }else if(!solo()){
  const current=await rpc({op:'state',scope})
  if(current.thread)await rpc({op:'open',chat:current.thread.id})
 }
 activeKb=null
 section=page;view=scope;mode=page==='projects'?'board':'chat';q='';composing=false
 await refresh(project)
}
async function perform(action,id){
 const urgent=['desktopStop','desktopResume','desktopConfirmAllow','desktopConfirmDeny','desktopConfirmClose'].includes(action)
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
   return
 }
 switch(action){
 case 'toggleList':{
   const expanded=document.querySelector('.context').classList.toggle('expanded')
   document.querySelector('.toggle-list').setAttribute('aria-expanded',String(expanded))
   break}
 case 'conversations':
   // 「对话」板块只承载独立对话。
   if(section==='conversations'&&solo())break
   await switchScope('standalone',undefined,'conversations');break
 case 'projects':await switchScope('project',state.current?.id,'projects');break
 case 'settings':openSettings();break
 case 'agents':openSettings('models');break
 case 'settingsTab':if(SETTINGS_TABS[id]!==settingsTab)openSettings(SETTINGS_TABS[id]);break
 case 'settingsClose':closeSettings();break
 case 'openBots':await botUi.overview();break
 case 'backupExport':await backupUi.exportAll(!!$('backup-keys')?.checked,document.querySelector('[data-go=backupExport]'));break
 case 'backupPick':$('backup-file')?.click();break
 case 'close':$('dialog').close();break
 case 'optimize':openOptimizer();break
 case 'add':case 'relink':{
   modal(action==='add'?t('project.addTitle'):t('project.relinkTitle'),field(t('project.pathField'),'path',action==='add'?'':state.current.path)+btn('pick',t('common.browseFolder'),'folder')+'<small>'+escape(t('project.pathNote'))+'</small>',async v=>{
    const p=await rpc(payload(action,{path:v.path}));section='projects';view='project';q='';mode='board';await refresh(p||state.current?.id)
   });break}
 case 'pick':{const p=await rpc({op:'pick'});if(p){const d=$('dialog');d.querySelector('[name=path]').value=p;const ex=d.querySelector('[name=existing]');if(ex)ex.value=''}break}
 case 'select':selected='';await switchScope('project',id,'projects');break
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
   await mutate('open',{chat:id});break
 case 'new':case 'fork':dropQueue();await rpc(payload(action,{message:id}));mode='chat';q='';await refresh();$('draft')?.focus();break
 case 'save':{
   if(!$('draft')||busy||confirmingSend||!th||th.archived||(th.kind==='bot'&&pending()))return
   const text=$('draft').value
   const context=chatContext(),agent=selected,ticket=seq
   const enqueue=th.kind!=='bot'&&(pending()||currentQueue().length>0)
   if(!text.trim())return
   if(selected&&text.length>16000)return tell(t('chat.tooLong'))
   // 与服务器端校验一致：需要授权且未决定时不能发送，先允许或拒绝。
   const ac=th.access||{},local=selected&&selected!=='api-auto'&&selected!=='pi-direct'
   if(local&&ac.dir&&ac.mode==='ask'&&ac.decision==='none')return tell(t('chat.needDirAuth'))
   const dirNote=local&&ac.decision==='allow'?t('chat.sendConfirmDirNote',{dir:ac.dir}):''
   const confirmBody=selected==='api-auto'?t('chat.sendConfirmAuto'):t('chat.sendConfirmLocal',{agent:assistantLabel(selected),dirNote})
   if(selected){
    confirmingSend=true
    let confirmed
    try{confirmed=await askConfirm(t('chat.sendConfirmTitle'),confirmBody,t('chat.sendConfirmOk'))}
    finally{confirmingSend=false}
    if(!confirmed){flushQueue();return}
   }
   if(busy||ticket!==seq||!sameChat(context,chatContext())){flushQueue();return}
   if(th.kind==='bot'&&pending())return
   if(enqueue||(th.kind!=='bot'&&(pending()||currentQueue().length>0))){
    messageQueue.push({...context,id:++queueId,text,agent,queuedAt:Date.now()})
    $('draft').value='';th.draft=''
    const msg={op:'draft',...context,text:''}
    draftSave=draftSave.then(()=>rpc(msg)).catch(fail)
    updateComposer()
    await draftSave
    flushQueue()
   }else await sendMessage({...context,text,agent})
   break}
 case 'queueRemove':
   messageQueue=messageQueue.filter(item=>item.id!==id||!sameChat(item,chatContext()))
   updateComposer();flushQueue();break
 case 'pin':await mutate('pin');break
 case 'archive':dropQueue();await rpc(payload('archive'));q='';await refresh();tell(t('chat.archivedToast'));break
 case 'archivedRestore':case 'archivedDelete':{
   const {chat,project:proj}=parseArchivedId(id)
   if(!Number.isFinite(chat))break
   if(action==='archivedDelete'&&!await askConfirm(t('chat.deleteTitle'),t('chat.deleteConfirm'),t('common.delete')))break
    dropQueue({scope:proj==null?'standalone':'project',project:proj??undefined,chat})
   await rpc({op:action==='archivedRestore'?'archive':'delete',project:proj,chat})
   await refresh()
   await loadArchived()
   tell(t(action==='archivedRestore'?'archive.restored':'archive.deleted'))
   break}
 case 'folder':{
   if(!th||th.kind==='bot'||th.archived)break
   const chatId=th.id,sa=solo(),workdir=th.workdir||''
   const leave=sa?(workdir?btn('clearWorkdir',t('workdir.clear'),'','danger'):''):btn('chatToStandalone',t('move.toStandalone'),'folder')
   if(!sa){
    modal(t('folder.title'),folderDialogHtml(state),async()=>{},t('common.close'),leave,true)
    break
   }
   modal(t('folder.title'),folderDialogHtml(state),async v=>{
    const path=String(v.path||'').trim()||String(v.existing||'').trim()
    if(!path)throw Error(t('move.empty'))
    const target=(state.projects||[]).find(p=>folderKey(p.path)===folderKey(path))
    if(target){
     dropQueue()
     const r=await rpc({op:'chatToProject',chat:chatId,project:target.id})
     await switchScope('project',r.project,'projects')
     section='projects';mode='chat';q='';composing=false
     await refresh(r.project,false,r.chat)
     tell(t('move.done'))
     return
    }
    if(folderKey(path)!==folderKey(workdir)){
     await rpc({op:'setWorkdir',chat:chatId,path})
     await refresh()
    }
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
 case 'openChatSearch':openChatSearch();break
 case 'closeChatSearch':$('chat-search')?.close();break
 case 'openSearchResult':{
   const {chat,project:proj}=parseArchivedId(id)
   if(!Number.isFinite(chat))break
    dropQueue()
   chatSearchKeepFocus=true
   $('chat-search')?.close()
   if(proj!=null){
    await rpc({op:'open',project:proj,chat})
    section='projects';view='project';mode='chat';q='';composing=false;activeKb=null
    await refresh(proj,false,chat)
   }else{
    await rpc({op:'open',chat})
    section='conversations';view='standalone';mode='chat';q='';composing=false;activeKb=null
    await refresh(undefined,false,chat)
   }
   $('draft')?.focus()
   break}
 case 'rename':modal(t('chat.renameTitle'),field(t('task.titleField'),'title',th.title),v=>mutate('rename',v));break
 case 'delete':if(await askConfirm(t('chat.deleteTitle'),t('chat.deleteConfirm'),t('common.delete'))){dropQueue();await mutate('delete')}break
 case 'export':{
   modal(t('chat.exportTitle'),choice(t('chat.exportFormat'),'format',['Markdown (.md)','JSON (.json)'],0)+'<small>'+escape(t('chat.exportNote'))+(desktop?escape(t('chat.exportDesktopNote')):'')+'</small>',v=>exportChat(v.format==='1'),t('common.export'))
   break}
 case 'disconnect':
   if(!await askConfirm(t('models.disconnectTitle'),t('models.disconnectConfirm'),t('common.delete')))break
   await rpc({op:'modelDisconnect'});selected='';closeSettings();await refresh();break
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
   if(!c||!await askConfirm(t('models.dropTitle'),t('models.dropConfirm',{label:c.label,count:c.count}),t('common.delete')))break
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
 case 'modelTest':{
   const button=document.querySelector('[data-go=modelTest]'),form=button?.closest('form')
   if(!form||button.disabled)break
   const val=k=>form.elements[k]?.value??''
   const endpoint=val('endpoint'),key=val('key'),label=val('label')
   const show=(msg,ok)=>{const out=$('model-test-result');if(!out)return;out.textContent=msg;out.classList.toggle('ok',ok);out.classList.toggle('danger',!ok)}
   button.disabled=true;button.textContent=t('models.testing');show('',true)
   try{
     const r=await rpc({op:'modelTest',endpoint,key,label})
     const names=(Array.isArray(r?.sample)?r.sample:[]).slice(0,3).map(String).filter(Boolean).join(', ')
     const msg=t('models.testOk',{count:r?.count??0,sample:names?t('models.testSample',{names}):''})
     show(msg,true);tell(msg)
   }catch(e){
     const msg=localize(e?.message||String(e))
     show(msg,false);tell(msg)
   }finally{
     // 设置页可能已重绘：重新取节点再恢复按钮。
     const b=document.querySelector('[data-go=modelTest]')
     if(b){b.disabled=false;b.textContent=t('models.testBtn')}
   }
   break}
 case 'modelAdd':{
   const val=k=>$(k)?.value.trim()??''
   if(!val('m-name'))return tell(t('models.enterName'))
   const reason=val('m-reason')
   await showModels(await rpc({op:'modelAdd',connection:Number(val('m-conn'))||undefined,name:val('m-name'),quality:val('m-quality'),cost:val('m-cost'),reasoning:reason===''?undefined:reason==='1'}))
   for(const k of ['m-name','m-quality','m-cost'])if($(k))$(k).value=''
   tell(t('models.addedManual'))
   break}
 case 'ctxCompress':await ctxActions.compress(document.querySelector('[data-go=ctxCompress]'));break
 case 'ctxEdit':ctxActions.edit();break
 case 'ctxRemove':await ctxActions.remove();break
 case 'ctxCarry':await ctxActions.carry(document.querySelector('[data-go=ctxCarry]'));break
 case 'newStandalone':dropQueue();await rpc({op:'newStandalone'});section='conversations';view='standalone';mode='chat';q='';await refresh();$('draft')?.focus();break
 case 'clearWorkdir':await rpc({op:'setWorkdir',chat:th.id,path:''});if($('dialog').open)$('dialog').close();await refresh();break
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
   const p=state.current,values=['inherit','full','ask','none']
   modal(t('projectPerm.title'),choice(t('projectPerm.field'),'permission',[t('projectPerm.optInherit',{level:levelLabel(state.settings.permission)}),t('projectPerm.optFull'),t('projectPerm.optAsk'),t('projectPerm.optNone')],values.indexOf(p.permission))+
    '<small>'+escape(t('projectPerm.note',{boundary:t('perm.boundary')}))+'</small>',async v=>{
      await rpc({op:'projectPermission',project:p.id,permission:values[v.permission]});await refresh()
    },t('common.save'),btn('desktopPanel',t('settings.desktopBtn'),'lock','','',t('settings.desktopBtnHint')))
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
   renderUpdateBanner()
   try{
     if(!window.__TAURI__?.core?.invoke)throw Error('quit_app unavailable')
     await window.__TAURI__.core.invoke('quit_app')
   }catch{
     updateQuitting=false
     updateBannerError=t('update.quitFailed')
     renderUpdateBanner()
   }
   break}
 case 'desktopPanel':case 'desktopEnable':
   $('dialog').close()
   if(!$('settings').open||settingsTab!=='security')openSettings('security',true)
   else $('desktop-grant')?.focus()
   break
 case 'desktopStop':case 'desktopResume':{
   try{
     const r=await desktopCall(action)
     if(desktopState)desktopState.stopped=r.stopped
     updateDesktopBar();syncDesktopPolling()
     if(action==='desktopStop'){desktopQueue=[];desktopShownId=null;$('desktop-confirm').close()}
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
// 提示词优化：独立对话框（#optimize-dialog）与局部状态，不复用 modal()/#dialog，便于后续与独立对话合并。
// 只编辑提示词，不执行原任务；采用到草稿走现有 draft op 的保存逻辑，不自动发送。
const opt={text:'',context:'',mode:'one_click',answers:[],result:null,confirmed:false,busy:false}
const optTypeLabel=type=>{const k='opt.label.'+type,v=t(k);return v===k?type:v}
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
// 按题目顺序收集「问题：答案」；有选中项用选项文本，否则用输入内容（trim），空的跳过。
export function optAnswers(questions,picks=[]){
 return normalizeQuestions(questions).map((q,i)=>{
  const p=picks[i]||{}
  const a=p.choice!=null&&q.options[p.choice]!=null?q.options[p.choice]:String(p.custom??'').trim()
  return a?q.text+'：'+a:''
 }).filter(Boolean)
}
export function optQuestionsHtml(questions){
 const qs=normalizeQuestions(questions)
 if(!qs.length)return ''
 const own=t('opt.ownAnswer'),ph=t('opt.answerPlaceholder')
 return '<div class="opt-questions"><strong>'+escape(t('opt.questions'))+'</strong>'+qs.map((q,i)=>{
  const has=q.options.length>0
  const choices=has?'<div class="opt-choices">'+q.options.map((o,j)=>'<button type="button" class="opt-choice" data-qi="'+i+'" data-choice="'+j+'" aria-pressed="false">'+escape(o)+'</button>').join('')+
   '<button type="button" class="opt-own" data-qi="'+i+'" data-own="1" aria-expanded="false">'+escape(own)+'</button></div>':''
  return '<div class="opt-q" data-qi="'+i+'" role="group" aria-label="'+escape(q.text)+'"><span class="opt-q-text">'+escape(q.text)+'</span>'+choices+
   '<input class="opt-own-input" data-q="'+i+'" maxlength="2000" placeholder="'+escape(ph)+'" aria-label="'+escape(q.text)+'"'+(has?' hidden':'')+'></div>'
 }).join('')+'<button type="button" id="opt-continue" class="primary">'+escape(t('opt.continueBtn'))+'</button></div>'
}
export function optResultHtml(r){
  const parts=['<b class="opt-type">'+escape(optTypeLabel(r.type))+'</b>']
  if(r.type==='keep')parts.push('<div class="opt-preview">'+escape(opt.text)+'</div><small>'+escape(t('opt.keepNote'))+'</small>')
  else if(r.text)parts.push('<textarea id="opt-out" readonly>'+escape(r.text)+'</textarea>')
  if(r.assumptions?.length)parts.push('<div class="opt-list'+(r.sources?.length?' opt-facts':'')+'"><strong>'+escape(r.sources?.length?t('opt.assumptionsWithSources'):t('opt.assumptions'))+'</strong><ul>'+r.assumptions.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul></div>')
  if(r.missing?.length)parts.push('<div class="opt-list"><strong>'+escape(t('opt.missing'))+'</strong><ul>'+r.missing.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul></div>')
  if(r.type==='clarify'){const qh=optQuestionsHtml(r.questions);if(qh)parts.push(qh)}
  if(r.sources?.length)parts.push('<div class="opt-sources"><strong>'+escape(t('opt.sourcesHeading'))+'</strong><ul>'+r.sources.map(s=>'<li><a href="'+escape(s.url)+'" target="_blank" rel="noopener noreferrer">'+escape(s.title||s.url)+'</a><small>'+escape(s.url)+'</small></li>').join('')+'</ul><label class="opt-confirm"><input type="checkbox" id="opt-confirm"> '+escape(t('opt.sourcesConfirm'))+'</label></div>')
  return parts.join('')
}
function openOptimizer(){
  const th=state.thread
  if(!th||th.archived)return
  const d=$('optimize-dialog')
  if(d.open)return
  opt.text=$('draft')?.value||th.draft||''
  opt.context='';opt.mode='one_click';opt.answers=[];opt.result=null;opt.confirmed=false;opt.busy=false
  d.className='prompt-opt'
  d.innerHTML='<form id="opt-form"><header><h2>'+escape(t('opt.title'))+'</h2><button type="button" id="opt-close" title="'+escape(t('common.close'))+'" aria-label="'+escape(t('common.close'))+'">'+icon('close')+'</button></header>'+
   '<small>'+escape(t('opt.intro'))+'</small>'+
   '<label>'+escape(t('opt.promptField'))+'<textarea id="opt-text" maxlength="20000">'+escape(opt.text)+'</textarea></label>'+
   '<label>'+escape(t('opt.contextField'))+'<textarea id="opt-context" maxlength="20000" placeholder="'+escape(t('opt.contextPlaceholder'))+'"></textarea></label>'+
   '<label>'+escape(t('opt.modeField'))+'<select id="opt-mode"><option value="one_click">'+escape(t('opt.modeOneClick'))+'</option><option value="clarify">'+escape(t('opt.modeClarify'))+'</option></select></label>'+
   '<small id="opt-status" role="status"></small>'+
   '<div id="opt-result"></div>'+
   '<footer><button type="button" id="opt-cancel">'+escape(t('common.cancel'))+'</button><button type="button" id="opt-copy" hidden>'+escape(t('common.copy'))+'</button><button type="button" id="opt-apply" hidden>'+escape(t('opt.applyBtn'))+'</button><button type="submit" id="opt-run" class="primary">'+escape(t('opt.runBtn'))+'</button></footer></form>'
  const status=(msg,danger=false)=>{const s=$('opt-status');if(!s)return;s.textContent=msg;s.classList.toggle('danger',danger)}
  const usable=()=>opt.result&&(opt.result.type==='keep'||!!opt.result.text)
  const canApply=()=>usable()&&(!opt.result.sources?.length||opt.confirmed)
  const setBusy=v=>{
   opt.busy=v
   $('opt-run').disabled=v
   $('opt-apply').disabled=v||!canApply()
   const cont=$('opt-continue');if(cont)cont.disabled=v
   if(v)status(t('opt.busy'))
  }
  const show=r=>{
   opt.result=r;opt.confirmed=false
   $('opt-result').innerHTML=optResultHtml(r)
   $('opt-apply').hidden=!usable()
   $('opt-copy').hidden=!usable()
   $('opt-apply').disabled=!canApply()
   const confirm=$('opt-confirm')
   if(confirm)confirm.onchange=()=>{opt.confirmed=confirm.checked;$('opt-apply').disabled=!canApply()}
   const qs=r.type==='clarify'?normalizeQuestions(r.questions):[]
   const picks=qs.map(()=>({choice:null,custom:'',open:false}))
   const box=$('opt-result')
   const sync=i=>{
    const q=box.querySelector('.opt-q[data-qi="'+i+'"]'),p=picks[i]
    if(!q)return
    q.querySelectorAll('[data-choice]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.choice)===p.choice)))
    const own=q.querySelector('[data-own]'),input=q.querySelector('[data-q]')
    if(own){own.setAttribute('aria-expanded',String(p.open));own.hidden=p.open;input.hidden=!p.open}
    if(input.value!==p.custom)input.value=p.custom
   }
   box.onclick=e=>{
    const b=e.target.closest?.('[data-choice],[data-own]')
    if(!b||!box.contains(b))return
    const i=Number(b.dataset.qi)
    if(!picks[i])return
    if(b.dataset.own){picks[i]=optPick(picks[i],{type:'own'});sync(i);box.querySelector('[data-q="'+i+'"]')?.focus()}
    else{picks[i]=optPick(picks[i],{type:'choice',value:Number(b.dataset.choice)});sync(i)}
   }
   box.oninput=e=>{
    const input=e.target.closest?.('[data-q]')
    const i=Number(input?.dataset.q)
    if(!input||!picks[i])return
    picks[i]=optPick(picks[i],{type:'input',value:input.value});sync(i)
   }
   const cont=$('opt-continue')
   if(cont)cont.onclick=()=>{
    const added=optAnswers(qs,picks)
    if(!added.length)return status(t('opt.answerRequired'),true)
    opt.answers=opt.answers.concat(added)
    submit()
   }
   status(r.type==='clarify'?t('opt.clarifyHint'):'')
  }
  const submit=async()=>{
   if(opt.busy)return
   opt.text=$('opt-text').value
   opt.context=$('opt-context').value
   opt.mode=$('opt-mode').value
   if(!opt.text.trim())return status(t('opt.emptyPrompt'),true)
   setBusy(true)
   try{
    const r=await rpc({op:'optimizePrompt',text:opt.text,context:opt.context,answers:opt.answers,mode:opt.mode})
    if(d.open)show(r)
   }catch(e){if(d.open)status(localize(e?.message||String(e)),true)}
   finally{if(d.open)setBusy(false)}
  }
  d.querySelector('#opt-form').onsubmit=e=>{e.preventDefault();submit()}
  // 澄清回答框内 Enter 触发「带着回答继续优化」，避免隐式表单提交丢掉本轮回答。
  d.onkeydown=e=>{
   if(e.key==='Enter'&&!e.isComposing&&e.target.matches?.('[data-q]')){e.preventDefault();$('opt-continue')?.click()}
  }
  d.querySelector('#opt-cancel').onclick=()=>d.close()
  d.querySelector('#opt-close').onclick=()=>d.close()
  d.querySelector('#opt-apply').onclick=()=>{
   const r=opt.result
   if(!r)return
   if(r.sources?.length&&!opt.confirmed)return status(t('opt.confirmRequired'),true)
   const text=r.type==='keep'?opt.text:r.text
   if(!text.trim())return status(t('opt.noUsableResult'),true)
   const draft=$('draft')
   if(!draft||!state.thread||state.thread.archived)return status(t('opt.chatChanged'),true)
   // 与用户输入一致的保存逻辑：更新本地草稿状态并走现有 draft op。
   draft.value=text
   state.thread.draft=text
   const msg=payload('draft',{text})
   draftSave=draftSave.then(()=>rpc(msg)).catch(fail)
   d.close()
   draft.focus()
  }
  d.querySelector('#opt-copy').onclick=async()=>{
   const r=opt.result
   const text=r?(r.type==='keep'?opt.text:r.text):''
   try{await navigator.clipboard.writeText(text);status(t('opt.copied'))}
   catch{
    const out=$('opt-out')
    if(out){out.focus();out.select();status(t('opt.selectedForCopy'))}
    else status(t('opt.copyFailed'),true)
   }
  }
  d.showModal()
  if(!opt.text.trim())status(t('opt.draftFirst'))
  else $('opt-text').focus()
}
// ===== 消息右键菜单：命中 #log 里的消息时显示「从此处分叉」，不用原生菜单 API =====
function closeMsgMenu(){$('msg-menu')?.remove()}
function openMsgMenu(id,x,y){
 closeMsgMenu()
 const box=document.createElement('div')
 box.innerHTML=msgMenuHtml(id)
 const menu=box.firstElementChild
 menu.style.left='0px';menu.style.top='0px'
 document.body.append(menu)
 const r=menu.getBoundingClientRect()
 menu.style.left=Math.max(4,Math.min(x,innerWidth-r.width-4))+'px'
 menu.style.top=Math.max(4,Math.min(y,innerHeight-r.height-4))+'px'
 menu.querySelector('[role=menuitem]')?.focus()
}
function search(input){
 if(input.value===q)return
 q=input.value
 refresh(undefined,true).catch(fail)
}
if(typeof document!=='undefined')bindUi()
function bindUi(){
document.addEventListener('close',()=>{maybeChooseLanguage();maybeOnboard();flushQueue()},true)
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&$('settings').open&&!document.querySelector('dialog:modal'))closeSettings()
})
document.addEventListener('contextmenu',e=>{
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
// 点别处、按 Esc、滚动或窗口变化都关闭消息菜单；点菜单项时先由 data-go 分发再关闭。
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('msg-menu')){e.preventDefault();closeMsgMenu()}})
document.addEventListener('scroll',()=>closeMsgMenu(),true)
window.addEventListener('resize',()=>closeMsgMenu())
window.addEventListener('blur',()=>closeMsgMenu())
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-go]');if(!b)return
 const raw=b.dataset.id,keepRaw=['archivedRestore','archivedDelete','openSearchResult'].includes(b.dataset.go)
 perform(b.dataset.go,raw?(keepRaw?raw:Number(raw)):undefined).catch(fail)
})
document.addEventListener('click',()=>closeMsgMenu())
// Bot 面板、概览弹窗与 Bot 会话头部的按钮（data-bot）和添加定时规则表单（data-bot-form）。
document.addEventListener('click',e=>{
 const b=e.target.closest?.('[data-bot]');if(!b||b.disabled)return
 botUi.click(b).catch(fail)
})
document.addEventListener('submit',e=>{
 const f=e.target.closest?.('[data-bot-form]');if(!f)return
 e.preventDefault()
 botUi.submit(f).catch(fail)
})
// 记住「本轮上下文」面板的展开状态，刷新重绘后保持。toggle 不冒泡，用捕获阶段监听。
document.addEventListener('toggle',e=>{if(e.target?.id==='ctx-panel')ctxOpen=e.target.open},true)
// 上下文浮层：点击浮层外或在浮层内按 Esc 收起（对话框打开时不处理，避免和对话框交互冲突）。
document.addEventListener('click',e=>{const p=$('ctx-panel');if(p?.open&&e.target?.isConnected&&!p.contains(e.target)&&!document.querySelector('dialog[open]'))p.open=false})
document.addEventListener('keydown',e=>{
 if(e.key!=='Escape')return
 const p=e.target?.closest?.('#ctx-panel')
 if(p?.open){p.open=false;p.querySelector('summary')?.focus()}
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
 else if(el.id==='desktop-mode')setDesktopPref({mode:el.value}).then(ok=>{if(!ok&&desktopState)el.value=desktopState.mode})
 else if(el.id==='desktop-risk')setDesktopPref({risk:el.value}).then(ok=>{if(!ok&&desktopState)el.value=desktopState.risk})
 else if(el.id==='desktop-image'){
  const w=$('desktop-full-warn');if(w)w.hidden=el.value!=='full'
  setDesktopPref({image:el.value}).then(ok=>{if(!ok&&desktopState){el.value=desktopState.image;if(w)w.hidden=desktopState.image!=='full'}})
 }
 else if(el.id==='close-action')setDesktopPref({closeAction:el.value}).then(ok=>{if(!ok&&desktopState)el.value=desktopState.closeAction||'minimize'})
 else if(el.id==='desktop-grant')grantDesktop(el.value)
 else if(el.id==='backup-keys'){const w=$('backup-keys-warn');if(w)w.hidden=!el.checked}
 else if(el.id==='backup-file'){
  const file=el.files?.[0]
  el.value=''
  if(file)backupUi.preview(file,document.querySelector('[data-go=backupPick]')).catch(fail)
 }
 else if(el.id==='onboard-mode')setDesktopPref({mode:el.value})
 else if(el.id==='onboard-grant')grantDesktop(el.value)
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
refresh().catch(fail)
}
