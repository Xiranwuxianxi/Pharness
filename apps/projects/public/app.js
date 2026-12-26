import {knowledgeView} from './knowledge.js'
const $=id=>document.getElementById(id)
const escape=v=>String(v??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
const paths={folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',plus:'M12 5v14M5 12h14',board:'M3 4h18v16H3zM9 4v16M15 4v16',chat:'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3V6a2 2 0 0 1 1-2zM8 9h9M8 13h6',archive:'M3 4h18v5H3zM5 9v11h14V9M10 13h4',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',team:'M16 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 4 5',list:'M4 6h1M9 6h11M4 12h1M9 12h11M4 18h1M9 18h11',edit:'M16 4l4 4M4 20l5-1L21 7l-4-4L5 15z',more:'M5 12h.1M12 12h.1M19 12h.1',close:'M6 6l12 12M18 6L6 18',send:'M12 20V4M5 11l7-7 7 7',down:'M6 9l6 6 6-6',lock:'M12 3l8 3v6c0 4.6-3.2 7.7-8 9-4.8-1.3-8-4.4-8-9V6zM9 12l2 2 4-4',wand:'M12 4l1.7 4.8 4.8 1.7-4.8 1.7L12 17l-1.7-4.8-4.8-1.7 4.8-1.7zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z'}
const icon=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[k]+'"/></svg>'
const btn=(action,label,ico='',cls='',id='',hint='')=>'<button type="button" data-go="'+action+'" data-id="'+id+'" class="'+cls+'" title="'+escape(hint||label)+'" aria-label="'+escape(hint||label)+'">'+(ico?icon(ico):'')+escape(label)+'</button>'
const plus=(action,hint,id='')=>btn(action,'','plus','small',id,hint)
const desktop=!!window.__TAURI__
const fmt=ms=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
// view 是请求显示的视图；首次加载为空，由服务端返回上次保存的视图。
let state={},view='',mode='board',q='',list=false,agents=[],selected='',notices=[],busy=false,toastTimer,seq=0,draftSave=Promise.resolve()
// 桌面操控前端缓存：desktopState 来自 desktopState op；后端未提供 op 时 desktopAvailable=false，优雅降级。
let desktopState=null,desktopAvailable=true,desktopError='',desktopChat,desktopQueue=[],desktopShownId=null,desktopHandled=new Set(),desktopPollTimer,desktopTicket=0,desktopNames=[],onboardStep=0,onboardAuto=false
const status=['待处理','进行中','已完成'],rank=['低','中','高']
async function rpc(msg){
 const r=desktop?await window.__TAURI__.core.invoke('call',{msg}):await (await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(msg)})).json()
 if(r.error)throw Error(r.error)
 return r.result
}
function tell(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,6000)}
function fail(e){tell(e.message||String(e))}
// 以当前已渲染的 state 为准，切换视图途中的草稿仍写回原对话。独立对话不带项目 id。
const solo=()=>state.view==='standalone'
function payload(op,extra={}){
 return {op,...(solo()?{scope:'standalone'}:{project:state.current?.id}),chat:state.thread?.id,...extra}
}
let pollTimer,composing=false
function pending(){return state.messages?.some(m=>m.role==='pending')}
function assistantLabel(id){if(id==='api-auto')return '自动路由';return agents.find(a=>a.id===id)?.label||id}
function schedulePoll(){
 clearTimeout(pollTimer)
 if(mode==='board'||!pending())return
 const base=payload('state')
 const ticket=seq
 pollTimer=setTimeout(async()=>{
  try{
   const update=await rpc({...base,query:q,archived:mode==='archive'})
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
   }
  }catch(e){if(ticket===seq)fail(e)}
  finally{if(ticket===seq)schedulePoll()}
 },2000)
}
async function refresh(p=state.current?.id,keep=false,chat){
 const ticket=++seq
 clearTimeout(pollTimer)
 await draftSave
 if(view==='standalone'&&mode==='board')mode='chat'
 const query=mode==='board'?'':q
 const msg={op:'state',chat,query,archived:mode==='archive'}
 if(view)msg.scope=view
 if(view!=='standalone'&&p!=null)msg.project=p
 const result=await rpc(msg)
 if(ticket!==seq||keep&&composing)return
 if(state.current?.id!==result.current?.id)selected=''
 state=result
 view=result.view
 if(view==='standalone'&&mode==='board')mode='chat'
 render(keep)
 schedulePoll()
 // 切换对话/项目/独立对话：清空本地待确认队列（后端待确认不丢弃，下次轮询重新拿到），重拉桌面状态。
 const chatId=state.thread?.id??null
 if(chatId!==desktopChat){
  desktopChat=chatId;desktopQueue=[];desktopShownId=null
  if($('desktop-confirm').open)$('desktop-confirm').close()
 }
 loadDesktop()
}
function card(t){
 return '<button class="card" data-go="task" data-id="'+t.id+'" draggable="true"><span class="eyebrow">PH-'+String(t.id).padStart(3,'0')+icon('edit')+'</span><strong>'+escape(t.title)+'</strong><span class="note">'+escape(t.note)+'</span><span class="foot"><span class="priority p'+t.priority+'">'+rank[t.priority]+'优先级</span>'+(t.chat?icon('chat'):'')+'</span></button>'
}
function board(){
 const tasks=state.tasks.filter(t=>(t.title+' '+t.note+' PH-'+String(t.id).padStart(3,'0')).toLowerCase().includes(q.toLowerCase()))
 return '<div class="columns '+(list?'rows':'')+'">'+status.map((s,i)=>{
   const items=tasks.filter(t=>t.status===i)
   return '<section data-col="'+i+'"><header><i class="dot d'+i+'"></i>'+s+'<b>'+items.length+'</b>'+plus('createTask','添加'+s+'任务',i)+'</header>'+items.map(card).join('')+(items.length?'':'<div class="empty">'+(q?'没有匹配任务':'暂无任务')+'</div>')+'</section>'
 }).join('')+'</div>'
}
function messages(){
 return state.messages.map(m=>'<article class="'+(m.role==='pending'?'waiting':m.role==='error'?'failed':'')+'"><small>'+escape(({user:'我',pending:'等待回复',error:'调用失败'})[m.role]||assistantLabel(m.role))+' · '+fmt(m.created)+'</small><p>'+escape(m.role==='pending'?assistantLabel(m.body)+' 正在处理…':m.body)+'</p>'+(m.role==='pending'?'':btn('fork','从此处分支','','muted',m.id)+btn('collect','收藏到知识库','','muted',m.id))+'</article>').join('')||'<div class="empty">在下方记录想法，或选择本机助手提问。</div>'
}
function updateComposer(){
 if(!$('draft'))return
 const waiting=pending()
 const save=document.querySelector('[data-go=save]')
 save.disabled=busy||waiting
 $('saving').textContent=waiting?'助手正在回复，可继续起草或切换项目':(selected==='api-auto'?'最多携带最近 8 条消息':selected?'仅发送本次输入':'仅保存到本机')
}
function thread(){
 const t=state.thread
 if(!t)return '<div class="blank">'+icon('chat')+'<h2>'+(q?'没有匹配的对话':mode==='archive'?'暂无归档对话':'还没有对话')+'</h2>'+btn(solo()?'newStandalone':'new','新建对话','plus','primary')+'</div>'
 return '<div class="thread"><header><strong>'+escape(t.title)+'</strong>'+btn('pin',t.pin?'取消置顶':'置顶')+btn('rename','重命名')+btn('archive',t.archived?'恢复':'归档')+btn('export','导出')+btn('delete','删除','','danger')+'</header><div id="log" role="log">'+messages()+'</div>'+
 accessBar()+
 '<div id="desktop-slot">'+desktopBar()+'</div>'+
 (t.archived?'':('<div class="compose"><textarea id="draft" maxlength="100000" placeholder="输入消息，Ctrl / ⌘ + Enter 保存"></textarea><header>'+btn('agents',assistantLabel(selected)||'本地记录','team')+btn('optimize','优化提示词','wand','','','只编辑提示词，不执行原任务')+'<small id="saving"></small>'+btn('save',selected?'提问':'保存','send','primary')+'</header></div>'))+'</div>'
}
const LEVEL={full:'全权限',ask:'需要授权',none:'无权限'}
const BOUNDARY='这项设置只决定 Pharness 是否把目录交给本机助手，不是操作系统沙箱。助手以当前用户身份运行，“只看不改”是对它的要求，不是强制限制。'
// 对话内的目录权限状态。授权按目录记录在对话上，可撤销。
function accessBar(){
 const ac=state.thread?.access
 if(!ac)return ''
 const note='<small class="permission-note">权限在「权限设置」或项目「目录权限」中修改，助手不能自行更改。这里只决定 Pharness 是否把目录交给本机助手，不是操作系统沙箱。</small>'
 const dir=ac.dir?'<b class="dir">'+escape(ac.dir)+'</b>':''
 if(!ac.dir||ac.mode==='none')return '<div class="permission none">'+icon('lock')+'<span>未提供目录，助手在隔离临时目录运行。</span>'+note+'</div>'
 if(ac.mode==='full')return '<div class="permission allow">'+icon('lock')+'<span>可直接访问 '+dir+'</span>'+note+'</div>'
 if(ac.decision==='allow')return '<div class="permission allow">'+icon('lock')+'<span>已允许助手访问 '+dir+'</span>'+btn('revokeDir','撤销授权','','small')+note+'</div>'
 if(ac.decision==='deny')return '<div class="permission deny">'+icon('lock')+'<span>已拒绝，将在隔离临时目录运行。</span>'+btn('allowDir','允许访问','','small')+note+'</div>'
  return '<div class="permission ask">'+icon('lock')+'<span>助手访问 '+dir+' 需要你的授权</span>'+btn('allowDir','允许访问','','primary small')+btn('denyDir','拒绝','','small')+note+'</div>'
}
// ===== 桌面操控（v0.11，契约见 docs/design/v0.11.md）=====
const DESKTOP_MODES=[['off','关闭'],['ask','按对话确认（默认）'],['read','默认只读'],['control','默认可操作']]
const DESKTOP_RISKS=[['guard','自动拦截高危（默认）'],['ask','高危逐次确认'],['allow','放行高危']]
const DESKTOP_IMAGES=[['off','只留本地'],['redacted','涂黑敏感区域后发送（默认）'],['full','发送原图']]
const DESKTOP_OP={status:'查看状态',listWindows:'列出窗口',getTree:'读取界面',screenshot:'截图',profileList:'查看资料夹字段',focus:'定向窗口',click:'点击',type:'输入文字',key:'按键',scroll:'滚动',stop:'停止'}
const DESKTOP_DECISION={allowed:'已允许',denied:'已拒绝',confirmed:'已确认',cancelled:'已取消',blocked:'已拦截',failed:'失败'}
const DESKTOP_RISK={read:'只读',control:'操作',guard:'高危',block:'禁止'}
const fmtFull=ms=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})
const isUnknownOp=e=>/未知命令|未知操作|unknown\s*(op|command|operation)/i.test(e?.message||String(e||''))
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
 if(!desktopAvailable||!d||d.mode==='off')return ''
 if(d.stopped)return '<div class="desktop-bar stopped" role="status">'+icon('lock')+'<span>桌面操控已停止</span>'+btn('desktopResume','恢复','','small','','恢复桌面操控')+'</div>'
 if(d.level==='read'||d.level==='control')return '<div class="desktop-bar" role="status" aria-live="polite" title="操作在后台进行，不占用你的键鼠">'+icon('lock')+'<span>桌面操控：'+(d.level==='read'?'只读':'可操作')+'</span>'+btn('desktopStop','停止','','small','','停止桌面操控，所有桌面调用立即失败')+btn('desktopPanel','权限','','small','','打开桌面操控授权设置')+'</div>'
 return '<div class="desktop-bar offer">'+icon('lock')+'<span>本对话尚未开启桌面操控</span>'+btn('desktopEnable','开启桌面操控','','small','','为当前对话设置桌面授权')+'</div>'
}
function updateDesktopBar(){const slot=$('desktop-slot');if(slot)slot.innerHTML=desktopBar()}
// 待确认轮询：仅 mode 非 off 且 risk==='ask' 且当前有对话时进行；页面隐藏时暂停。
function syncDesktopPolling(){
 clearTimeout(desktopPollTimer);desktopPollTimer=null
 const d=desktopState
 if(!desktopAvailable||!d||d.mode==='off'||d.risk!=='ask'||!state.thread||document.hidden)return
 desktopPollTimer=setTimeout(pollDesktopPending,1500)
}
async function pollDesktopPending(){
 const chat=state.thread?.id
 if(chat==null||!desktopAvailable||desktopState?.risk!=='ask')return
 try{
  const r=await rpc({op:'desktopPending',chat})
  if(state.thread?.id!==chat)return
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
 d.innerHTML='<div class="desktop-body"><header><h2>桌面操作待确认</h2>'+btn('desktopConfirmClose','','close','small','','关闭（不拒绝，60 秒后自动取消）')+'</header>'+
  '<p class="desktop-summary">'+escape(item.summary||DESKTOP_OP[item.op]||item.op)+'</p>'+
  '<small>'+escape(DESKTOP_OP[item.op]||item.op)+(item.windowTitle?' · 窗口：'+escape(item.windowTitle):'')+'</small>'+
  (item.detail?'<p class="desktop-detail">'+escape(item.detail)+'</p>':'')+
  (item.textPreview?'<pre class="desktop-preview" tabindex="0" aria-label="文本预览，可选中复制">'+escape(item.textPreview)+'</pre>':'')+
  '<small class="desktop-note">60 秒未确认将自动取消。</small>'+
  '<footer>'+btn('desktopConfirmDeny','拒绝','','','','拒绝这次桌面操作')+btn('desktopConfirmAllow','允许一次','','primary','','只允许这一次操作')+'</footer></div>'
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
function anyDialogOpen(){return ['dialog','optimize-dialog','desktop-confirm','confirm-dialog','desktop-onboard'].some(id=>$(id)?.open)}
function maybeOnboard(){
 if(onboardAuto||!desktopAvailable||!desktopState||desktopState.onboarded!==false)return
 onboardAuto=true
 if(anyDialogOpen())return
 openOnboard()
}
const ONBOARD_TITLES=['桌面操控能做什么','我们怎么保护你','选一个初始模式','完成']
function onboardHtml(){
 const d=desktopState||{mode:'ask',level:null}
 const step=onboardStep
 let body=''
 if(step===0)body='<p>让助手查看本机窗口、读取界面结构、截图，并在你授权后点击、输入、按键，帮你填写表单、处理重复操作。</p><small class="desktop-note">桌面操控属于对话：独立对话与项目对话都可以单独授权，互不影响。</small>'
 if(step===1)body='<ul class="desktop-cards">'+[
  '你授权一次后助手直接操作，不用每步点确认；随时可点状态条上的「停止」。',
  '助手在后台操作目标窗口：不移动你的鼠标、不抢键盘、不切换前台、不置顶、不弹窗；你可以同时用自己的键鼠在前台干活。',
  '密码框永远禁止自动输入；UAC、锁屏等系统安全桌面不碰。',
  '支付、删除、系统设置等高风险动作默认自动拦截并记审计（可在设置里改）。',
  '界面里的身份证、银行卡、手机号、邮箱自动打码；本地资料夹的值只在本机，助手只看得到字段名和 {{占位符}}。',
  '截图给助手前，密码框、敏感文本、资料夹值和输入框区域先噪声覆写再纯黑涂黑——不是马赛克，无法还原；定位不了敏感区域就不发图；原图只留本地。',
  '每个动作都记本地审计，可清空。'
 ].map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>'
 if(step===2)body='<label>初始模式<select id="onboard-mode">'+DESKTOP_MODES.map(([v,l])=>'<option value="'+v+'"'+(d.mode===v?' selected':'')+'>'+escape(l)+'</option>').join('')+'</select></label>'+
  (state.thread?'<label>当前对话「'+escape(state.thread.title)+'」授权<select id="onboard-grant"><option value=""'+(!d.level?' selected':'')+'>不允许</option><option value="read"'+(d.level==='read'?' selected':'')+'>只读</option><option value="control"'+(d.level==='control'?' selected':'')+'>可操作</option></select></label>':'<small class="desktop-note">当前没有打开的对话，之后可在权限设置里按对话授权。</small>')+
  '<small class="desktop-note">选择立即生效；之后仍可在「权限设置 → 桌面操控」里修改。</small>'
 if(step===3)body='<p>保护机制已内置并默认开启。随时可以在「权限设置 → 桌面操控」调整模式、风险处理、截图选项，查看审计，或重新打开本引导。</p>'
 return '<div class="desktop-body"><header><h2>'+escape(ONBOARD_TITLES[step])+'</h2>'+btn('onboardClose','','close','small','','关闭引导')+'</header>'+
  '<div class="desktop-steps" aria-hidden="true">'+[0,1,2,3].map(i=>'<i class="'+(i===step?'on':'')+'"></i>').join('')+'</div>'+
  '<small>第 '+(step+1)+' / 4 步</small>'+body+
  '<footer>'+btn('onboardClose','跳过','','','','跳过引导，下次启动仍会出现')+(step>0?btn('onboardPrev','上一步'):'')+(step<3?btn('onboardNext','下一步','','primary'):btn('onboardFinish','开始使用','','primary'))+'</footer></div>'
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
async function setDesktopPref(patch){
 try{
  const r=await desktopCall('desktopSetPref',patch)
  if(desktopState)Object.assign(desktopState,r)
  updateDesktopBar();syncDesktopPolling()
  return true
 }catch(e){fail(e);return false}
}
async function grantDesktop(value){
 if(!state.thread)return tell('先选择或新建一个对话，再设置桌面授权')
 try{
  await desktopCall('desktopGrant',{chat:state.thread.id,level:value||null})
  await loadDesktop()
 }catch(e){fail(e)}
}
function desktopProfilesHtml(){
 return desktopNames.map((n,i)=>'<li><span>'+escape(n)+'</span><code>{{'+escape(n)+'}}</code>'+btn('desktopProfileDelete','删除','','small danger',i,'删除字段 '+n)+'</li>').join('')||'<li class="empty">暂无字段</li>'
}
function desktopPanelHtml(){
 if(!desktopAvailable)return '<div class="desktop-unavailable" role="alert">桌面操控不可用'+(desktopError?'：'+escape(desktopError):'')+'。<br>当前后端尚未提供桌面操控接口；合并 v0.11 后端后，此处将显示完整设置。</div>'
 const d=desktopState||{},caps=d.capabilities||{},grant=d.level||''
 const cap=v=>v?'可用':'不可用'
 const opts=(list,cur)=>list.map(([v,l])=>'<option value="'+v+'"'+(cur===v?' selected':'')+'>'+escape(l)+'</option>').join('')
 return '<div class="desktop-section"><label>总开关<select id="desktop-mode">'+opts(DESKTOP_MODES,d.mode)+'</select></label>'+
  '<small class="desktop-note">授权一次后自动执行；可随时停止；默认不把截图交给助手。</small>'+
  '<small class="desktop-note">操作在后台对目标窗口生效，不占用本机键鼠与前台；目标应用不支持后台输入时会报错，不会改用会抢键鼠的物理模拟。</small>'+
  '<div class="group">'+btn('desktopOnboard','重新查看引导','','small','','重新打开首次引导')+'</div></div>'+
  '<div class="desktop-section"><label>风险处理<select id="desktop-risk">'+opts(DESKTOP_RISKS,d.risk)+'</select></label>'+
  '<small class="desktop-note">密码框与系统安全桌面始终阻止。</small></div>'+
  '<div class="desktop-section"><label>截图选项<select id="desktop-image">'+opts(DESKTOP_IMAGES,d.image)+'</select></label>'+
  '<small class="desktop-note">涂黑是直接破坏像素（噪声覆写＋纯黑），不是马赛克，无法还原；无法定位敏感区域时不发图。</small>'+
  '<small class="desktop-warn" id="desktop-full-warn"'+(d.image==='full'?'':' hidden')+'>助手能看到完整画面，请确认画面不含敏感信息。</small></div>'+
  '<div class="desktop-section"><h3>能力状态</h3><small>平台：'+escape(d.platform||'未知')+' · 读屏 '+cap(caps.read)+' · 操作 '+cap(caps.control)+' · 界面树 '+cap(caps.tree)+'</small>'+
  (caps.details?.length?'<ul class="desktop-details">'+caps.details.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>':'')+'</div>'+
  '<div class="desktop-section"><h3>当前对话授权</h3>'+
  (state.thread?'<label>对话「'+escape(state.thread.title)+'」<select id="desktop-grant"><option value=""'+(grant===''?' selected':'')+'>不允许</option><option value="read"'+(grant==='read'?' selected':'')+'>只读</option><option value="control"'+(grant==='control'?' selected':'')+'>可操作</option></select></label><small class="desktop-note">授权按对话编号记录，独立对话与项目对话都适用。</small>':'<label>当前对话授权<select id="desktop-grant" disabled title="先选择对话"><option>不允许</option></select></label><small class="desktop-note">先选择或新建一个对话，再设置桌面授权。</small>')+'</div>'+
  '<div class="desktop-section"><h3>本地资料夹</h3><small class="desktop-note">值只保存在本机；助手只能看到字段名，输入时用 {{字段名}} 占位符，由 Pharness 在本机替换。</small>'+
  '<ul class="desktop-profiles" id="desktop-profiles">'+desktopProfilesHtml()+'</ul>'+
  '<div class="desktop-profile-form"><label>字段名<input id="dp-name" maxlength="40" autocomplete="off" placeholder="如 address"></label><label>值<input id="dp-value" type="password" maxlength="2000" autocomplete="new-password"></label>'+
  btn('desktopProfileToggle','显示','','small','','显示或隐藏值')+btn('desktopProfileAdd','保存字段','','primary small','','保存字段名和值到本机')+'</div></div>'+
  '<div class="desktop-section"><h3>最近审计</h3><div class="group">'+btn('desktopAuditRefresh','刷新','','small')+btn('desktopAuditClear','清空审计','','small danger')+'</div>'+
  '<ul class="desktop-audit" id="desktop-audit"><li class="empty">正在加载…</li></ul></div>'
}
async function openDesktopPanel(){
 await loadDesktop()
 modal('桌面操控',desktopPanelHtml(),async()=>{},'完成')
 $('dialog').classList.add('wide')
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
   const detail=String(a.detail||'')
   return '<li><div class="row"><time>'+escape(fmtFull(a.ts))+'</time><b class="risk-'+escape(a.risk)+'">'+escape(DESKTOP_RISK[a.risk]||a.risk)+'</b><span>'+escape(DESKTOP_OP[a.op]||a.op)+'</span><span class="target" title="'+escape(a.target||'')+'">'+escape(a.target||'')+'</span><b class="decision-'+escape(a.decision)+'">'+escape(DESKTOP_DECISION[a.decision]||a.decision)+'</b></div>'+
    (detail?'<small title="'+escape(detail)+'">'+escape(detail.slice(0,80))+(detail.length>80?'…':'')+'</small>':'')+'</li>'
  }).join('')||'<li class="empty">暂无审计记录</li>'
 }catch(e){
  const ul=$('desktop-audit');if(ul)ul.innerHTML='<li class="empty">桌面操控不可用</li>'
  if(!isUnknownOp(e))fail(e)
 }
}
// 页内二次确认（替代原生 confirm）：独立 <dialog>，可叠在其他弹窗之上；Esc/取消返回 false。
function askConfirm(title,message,ok='确定'){
 return new Promise(resolve=>{
  const d=$('confirm-dialog')
  if(d.open){resolve(false);return}
  d.innerHTML='<form method="dialog"><header><h2>'+escape(title)+'</h2></header><p class="confirm-message">'+escape(message)+'</p><footer><button value="cancel" type="submit">取消</button><button value="ok" type="submit" class="primary">'+escape(ok)+'</button></footer></form>'
  d.returnValue=''
  d.addEventListener('close',()=>resolve(d.returnValue==='ok'),{once:true})
  d.showModal()
 })
}
async function exportChat(json){
 const {thread:t,messages}=state
 const filename='Pharness-'+t.id+(json?'.json':'.md')
 const content=json?JSON.stringify({version:1,title:t.title,messages},null,2):
   '# '+t.title.replace(/[\r\n]/g,' ')+'\n\n'+messages.map(m=>'## '+(m.role==='user'?'我':assistantLabel(m.role))+' · '+new Date(m.created).toISOString()+'\n\n'+m.body+'\n').join('\n')
 if(desktop){
   const saved=await window.__TAURI__.core.invoke('export_chat',{filename,content})
   if(saved)tell('已保存至 '+saved)
   return
 }
 const a=document.createElement('a')
 a.download=filename
 a.href=URL.createObjectURL(new Blob([content],{type:json?'application/json':'text/markdown;charset=utf-8'}))
 a.click()
 setTimeout(()=>URL.revokeObjectURL(a.href),3000)
}
function render(keepSearch=false){
 const search=keepSearch?$('query'):null
 const cursor=search&&search===document.activeElement?[search.selectionStart,search.selectionEnd]:null
 const p=state.current,chat=mode!=='board',sa=solo()
 const titles={board:'任务看板',chat:'历史对话',archive:'已归档'}
 const nav=(x,i)=>btn(x,titles[x],i,mode===x?'nav on':'nav')
 const history=(list,go)=>list.map(c=>'<button data-go="'+go+'" data-id="'+c.id+'" class="'+(state.thread?.id===c.id?'on':'')+'"><span>'+escape((c.pin?'★ ':'')+c.title)+'</span><small>'+fmt(c.updated)+'</small></button>').join('')
 $('app').innerHTML='<aside><div class="brand"><i>P</i> Pharness</div>'+
 '<div class="section">独立对话'+plus('newStandalone','新建独立对话')+'</div><div class="history standalone">'+(history(state.standaloneChats||[],'openStandalone')||'<small>暂无独立对话</small>')+'</div>'+
 (sa?nav('chat','chat')+nav('archive','archive')+(mode==='archive'?'<div class="section">归档独立对话</div><div class="history">'+(history(state.chats,'openStandalone')||'<small>暂无匹配记录</small>')+'</div>':''):'')+
 '<div class="section">项目空间'+plus('add','添加目录')+'</div><div class="projects">'+
 state.projects.map(x=>'<button class="project '+(x.id===p?.id&&!sa?'active':'')+'" title="'+escape(x.path)+'" data-go="select" data-id="'+x.id+'">'+icon('folder')+'<span>'+escape(x.name)+'</span><b>'+x.pending+'</b></button>').join('')+
 '</div>'+(!sa&&p?'<div class="section">当前项目</div>'+nav('board','board')+nav('chat','chat')+nav('archive','archive'):'')+
 (!sa&&chat&&p?'<div class="section">对话记录'+plus('new','新建对话')+'</div><div class="history">'+(history(state.chats,'open')||'<small>暂无匹配记录</small>')+'</div>':'')+
 '<div class="bottom">'+(desktop?btn('models','模型路由','list','nav'):'')+btn('knowledge','个人知识库','list','nav')+btn('memory','共享记忆','folder','nav')+btn('agents','本机助手','team','nav')+btn('permission','权限设置','lock','nav')+'<small><i class="dot d2"></i>本地工作区</small></div></aside><main>'+
 (sa?standaloneMain():!p?'<div class="blank">'+icon('folder')+'<h1>添加第一个项目，或直接开始独立对话</h1><div class="group">'+btn('add','选择目录','plus','primary')+btn('newStandalone','新建独立对话','chat')+'</div></div>':
 '<div class="crumb">'+icon('folder')+'<span>'+escape(p.name)+'</span> / '+titles[mode]+'</div><div class="workspace"><div class="top"><div><h1>'+escape(p.name)+'</h1><button class="path" title="重新绑定目录" data-go="relink">'+escape(p.path)+icon('edit')+'</button></div><div class="group top-actions">'+btn('projectPermission','目录权限','lock')+btn(chat?'new':'createTask',chat?'新建对话':'新建任务','plus','primary')+'</div></div>'+
 '<div class="bar">'+(chat?'<strong>'+titles[mode]+'</strong>':btn('grid','看板','board',!list?'tab chosen':'tab')+btn('list','列表','list',list?'tab chosen':'tab'))+
 '<label class="search">'+icon('search')+'<input id="query" placeholder="'+(chat?'搜索标题或消息正文':'搜索任务')+'" value="'+escape(q)+'"></label></div>'+(chat?thread():board())+'</div>')+'</main>'
 if($('log'))$('log').scrollTop=$('log').scrollHeight
 if($('draft')){$('draft').value=state.thread.draft||'';updateComposer()}
 if(cursor&&$('query')){$('query').focus();$('query').setSelectionRange(...cursor)}
}
function standaloneMain(){
 const t=state.thread,label=mode==='archive'?'已归档':'历史对话'
 return '<div class="crumb">'+icon('chat')+'<span>独立对话</span> / '+label+'</div><div class="workspace"><div class="top"><div><h1>独立对话</h1>'+
 (t?'<button class="path" title="设置或更换工作目录" data-go="workdir">'+(t.workdir?escape(t.workdir):'设置目录')+icon('edit')+'</button>':'')+'</div>'+
 btn('newStandalone','新建对话','plus','primary')+'</div>'+
 '<div class="bar"><strong>'+label+'</strong><label class="search">'+icon('search')+'<input id="query" placeholder="搜索标题或消息正文" value="'+escape(q)+'"></label></div>'+thread()+'</div>'
}
function field(label,name,val='',type='input'){
 return '<label>'+label+(type==='input'?'<input name="'+name+'" required maxlength="'+(name==='path'?4096:120)+'" value="'+escape(val)+'">':'<textarea name="'+name+'" maxlength="6000">'+escape(val)+'</textarea>')+'</label>'
}
function choice(label,name,choices,v){return '<label>'+label+'<select name="'+name+'">'+choices.map((x,i)=>'<option value="'+i+'" '+(i===v?'selected':'')+'>'+escape(x)+'</option>').join('')+'</select></label>'}
function modal(title,body,submit,ok='保存',extra=''){
 const d=$('dialog')
 if(d.open)return
 d.className=''
 d.innerHTML='<form><header><h2>'+escape(title)+'</h2>'+btn('close','','close','small','','关闭')+'</header>'+body+'<footer>'+extra+btn('close','取消')+'<button class="primary" type="submit">'+ok+'</button></footer></form>'
 d.querySelector('form').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget
   try{form.querySelector('[type=submit]').disabled=true;await submit(Object.fromEntries(new FormData(form)));d.close()}
   catch(err){const warning=form.querySelector('[role=alert]')||form.insertBefore(document.createElement('small'),form.querySelector('footer'));warning.setAttribute('role','alert');warning.className='danger';warning.textContent=err.message||String(err)}finally{form.querySelector('[type=submit]').disabled=false}
 }
 d.showModal()
}
let modelInfo
const score=v=>Math.round(Number(v)*100)
function connOptions(info){return info.connections.map(c=>'<option value="'+c.id+'">'+escape(c.label)+(c.status==='active'?'':'（已过期）')+'</option>').join('')}
function modelPanel(info){
 const conns=info.connections.map(c=>'<li class="mrow"><span class="mname">'+escape(c.label)+'<small>'+escape(c.base)+'</small></span><b class="'+(c.status==='active'?'ok':'bad')+'">'+(c.status==='active'?'正常':'已过期')+'</b><small>'+c.count+' 个模型 · '+(c.hasKey?'已保存 Key':c.status==='active'?'无 Key':'Key 已清除，请重新导入')+'</small>'+
   btn('modelRefresh','刷新','','small',c.id,'刷新 '+c.label+' 的模型列表')+btn('modelDrop','删除','','small danger',c.id,'删除连接、模型和保存的 Key')+'</li>').join('')
 const models=info.models.map(m=>'<li class="mrow'+(m.enabled&&m.status==='active'?'':' off')+'"><span class="mname">'+escape(m.name)+'<small>'+escape(m.label)+(m.status==='active'?'':' · 连接已过期')+'</small></span><b>'+(m.source==='manual'?'手动':'自动')+'</b><small>质量 '+score(m.quality)+' · 成本 '+score(m.cost)+(m.reasoning?' · 推理':'')+(m.vision?' · 视觉':'')+'</small>'+
   btn('modelToggle',m.enabled?'停用':'启用','','small',m.id,(m.enabled?'停用 ':'启用 ')+m.name)+btn('modelRemove','删除','','small danger',m.id,'删除模型 '+m.name)+'</li>').join('')
 const l=info.last
 const metrics=l?'<small>上次选择 '+escape(l.reason)+(l.provider?' · '+escape(l.provider):'')+'<br>输入 '+escape(l.input??'未知')+' · 输出 '+escape(l.output??'未知')+' · 命中缓存 '+escape(l.cached??'未知')+' · '+escape(l.ms)+' ms</small>':''
 return '<h3>连接</h3><ul class="mlist">'+(conns||'<li class="empty">尚未保存连接，请在下方导入地址和 Key。</li>')+'</ul>'+
  '<h3>模型 · 可路由 '+info.count+' / '+info.total+'</h3><ul class="mlist">'+(models||'<li class="empty">列表为空</li>')+'</ul>'+metrics
}
async function showModels(info){
 modelInfo=info
 if($('model-panel'))$('model-panel').innerHTML=modelPanel(info)
 if($('m-conn'))$('m-conn').innerHTML=connOptions(info)
 if(!info.count&&selected==='api-auto')selected=''
 await refresh()
}
async function mutate(op,data={}){await rpc(payload(op,data));await refresh()}
async function perform(action,id){
 if(busy&&action!=='close')return tell('正在保存…')
 await draftSave
 const t=state.thread
 if(['collect','knowledge','memory'].includes(action)){
   clearTimeout(pollTimer);seq++
   const m=action==='collect'?state.messages.find(x=>x.id===id):null
   const seed=m?{text:m.body,source:(state.current?.name||'独立对话')+' / '+t.title+' · 消息 #'+m.id}:undefined
   const root=document.createElement('main')
   document.querySelector('main').replaceWith(root)
   document.querySelectorAll('aside .nav').forEach(b=>b.classList.toggle('on',b.dataset.go===(action==='memory'?'memory':'knowledge')))
   await knowledgeView(root,{rpc,escape,tell,desktop,seed,tab:action==='memory'?'memory':'library'})
   return
 }
 if(['board','chat','archiveTab'].includes(action)){mode=action==='archiveTab'?'archive':action;q='';composing=false;await refresh();return}
 
 switch(action){
 case 'close':$('dialog').close();break
 case 'optimize':openOptimizer();break
 case 'add':case 'relink':{
   modal(action==='add'?'添加项目':'重新绑定目录',field('项目目录','path',action==='add'?'':state.current.path)+btn('pick','浏览本机目录','folder')+'<small>只建立目录关联，不扫描文件。重新绑定会保留原有任务与对话。</small>',async v=>{
    const p=await rpc(payload(action,{path:v.path}));view='project';q='';mode='board';await refresh(p||state.current?.id)
   });break}
 case 'pick':{const p=await rpc({op:'pick'});if(p)$('dialog').querySelector('[name=path]').value=p;break}
 case 'select':await rpc({op:'select',project:id});view='project';q='';mode='board';selected='';await refresh(id);break
 case 'grid':case 'list':list=action==='list';render();break
 case 'task':case 'createTask':{
   const task=action==='task'?state.tasks.find(x=>x.id===id):null
   const links=[null,...state.chats]
   if(task?.chat&&!links.some(x=>x?.id===task.chat))links.push({id:task.chat,title:'原关联对话（已归档）'})
   modal(task?'编辑任务':'新建任务',field('标题','title',task?.title)+field('说明','note',task?.note,'area')+'<div class="group">'+choice('状态','status',status,task?.status??id??0)+choice('优先级','priority',rank,task?.priority??1)+'</div>'+choice('关联对话','link',links.map(x=>x?.title||'无'),links.findIndex(x=>x?.id===task?.chat)),v=>mutate('task',{id:task?.id,title:v.title,note:v.note,status:+v.status,priority:+v.priority,link:links[v.link]?.id}),'保存',task?btn('removeTask','删除','','danger',task.id):'')
   break}
  case 'removeTask':if(await askConfirm('删除任务','确定删除此任务？','删除')){await mutate(action,{id});$('dialog').close()}break
 case 'open':await mutate('open',{chat:id});break
 case 'new':case 'fork':await rpc(payload(action,{message:id}));mode='chat';q='';await refresh();$('draft')?.focus();break
 case 'save':{
   if(!$('draft')||busy||pending())return
   const text=$('draft').value
   if(!text.trim())return
   if(selected&&text.length>16000)return tell('提问最多 16000 个字符，请缩短后再发送')
   // 与服务器端校验一致：需要授权且未决定时不能发送，先允许或拒绝。
   const ac=t.access||{},local=selected&&selected!=='api-auto'&&selected!=='pi-direct'
   if(local&&ac.dir&&ac.mode==='ask'&&ac.decision==='none')return tell('需要先允许助手访问此目录，或拒绝后在隔离目录运行。')
    if(selected&&!await askConfirm('发送确认',selected==='api-auto'?'向已连接的 API 发送本次输入及本对话最近最多 8 条消息，确认继续？':'将本次输入交给 '+assistantLabel(selected)+'。'+(local&&ac.decision==='allow'?'工作目录为 '+ac.dir+'，助手可以读取其中内容。':'')+'该助手可能联网并按其自身权限运行，确认继续？','继续发送'))return
   busy=true;$('draft').disabled=true;updateComposer();$('saving').textContent=selected?'正在派发…':'保存中…'
   try{
     await rpc(payload(selected?'ask':'message',{text,agent:selected}))
     q=''
   }finally{busy=false;await refresh(state.current?.id,false,t.id);$('draft')?.focus()}
   break}
 case 'pin':await mutate('pin');break
 case 'archive':await rpc(payload('archive'));q='';if(t.archived){mode='chat';await rpc(payload('open'))}await refresh();break
 case 'rename':modal('重命名对话',field('标题','title',t.title),v=>mutate('rename',v));break
  case 'delete':if(await askConfirm('删除对话','永久删除这条对话及全部消息？关联任务将保留。','删除'))await mutate('delete');break
 case 'export':{
   modal('导出对话',choice('文件格式','format',['Markdown (.md)','JSON (.json)'],0)+'<small>仅包含本次对话的标题和已保存消息，不包含草稿。'+(desktop?'文件将保存到下载目录。':'')+'</small>',v=>exportChat(v.format==='1'),'导出')
   break}
 case 'models':{
   const info=modelInfo=await rpc({op:'modelInfo'})
   modal('模型自动路由','<small>兼容 OpenAI Chat Completions 的文本服务。导入一次地址和 Key，连接与模型列表保存在本机，重启后直接用于自动路由。Key 交由系统加密或钥匙串保存，不写入数据库明文。只连接可信地址。</small>'+
    '<div id="model-panel">'+modelPanel(info)+'</div>'+
    '<details class="madd"><summary>手动添加模型</summary><div class="group"><label>所属连接<select id="m-conn">'+connOptions(info)+'</select></label><label>模型名<input id="m-name" maxlength="200" autocomplete="off"></label></div>'+
    '<div class="group"><label>质量 0–1<input id="m-quality" type="number" min="0" max="1" step="0.01" placeholder="自动估计"></label><label>成本 0–1<input id="m-cost" type="number" min="0" max="1" step="0.01" placeholder="自动估计"></label><label>推理<select id="m-reason"><option value="">自动估计</option><option value="1">支持</option><option value="0">不支持</option></select></label></div>'+
    btn('modelAdd','添加到列表','plus')+'</details>'+
    '<h3>导入或更新连接</h3>'+field('API 基础地址','endpoint',info.endpoint||'https://api.openai.com/v1')+
    '<label>名称（可选）<input name="label" maxlength="80" autocomplete="off" placeholder="默认使用域名"></label>'+
    '<label>API Key（留空沿用该地址已保存的 Key；本机服务可留空）<input type="password" autocomplete="off" name="key"></label>',async v=>{
     const r=await rpc({op:'modelConnect',...v})
     if(r.count)selected='api-auto'
     tell('已保存 '+r.total+' 个模型（新增 '+r.added+'，移除 '+r.removed+'），可路由 '+r.count+' 个'+(r.count?'，已在当前'+(solo()?'对话':'项目')+'启用':''))
     await refresh()
   },'导入并启用',info.connections.length?btn('disconnect','全部删除','','danger'):'')
   $('dialog').classList.add('wide')
   break}
  case 'disconnect':
    if(!await askConfirm('删除模型连接','删除全部模型连接、模型列表和保存的 Key？','删除'))break
    await rpc({op:'modelDisconnect'});selected='';$('dialog').close();await refresh();break
 case 'modelRefresh':{
   tell('正在刷新模型列表…')
   let r
   try{r=await rpc({op:'modelRefresh',connection:id})}
   catch(e){await showModels(await rpc({op:'modelInfo'}));throw e}
   await showModels(r)
   tell('已刷新：新增 '+r.added+'，移除 '+r.removed+'，共 '+r.total+' 个模型')
   break}
 case 'modelDrop':{
   const c=modelInfo?.connections.find(x=>x.id===id)
    if(!c||!await askConfirm('删除连接','删除连接「'+c.label+'」、它的 '+c.count+' 个模型和保存的 Key？','删除'))break
   await showModels(await rpc({op:'modelDisconnect',connection:id}))
   break}
 case 'modelRemove':{
   const m=modelInfo?.models.find(x=>x.id===id)
    if(!m||!await askConfirm('删除模型','删除模型 '+m.name+'？'+(m.source==='discovered'?'服务仍提供时，下次刷新会重新加入；想长期排除请使用“停用”。':''),'删除'))break
   await showModels(await rpc({op:'modelRemove',id}))
   break}
 case 'modelToggle':{
   const m=modelInfo?.models.find(x=>x.id===id)
   if(m)await showModels(await rpc({op:'modelUpdate',id,enabled:!m.enabled}))
   break}
 case 'modelAdd':{
   const val=k=>$(k)?.value.trim()??''
   if(!val('m-name'))return tell('请输入模型名')
   const reason=val('m-reason')
   await showModels(await rpc({op:'modelAdd',connection:Number(val('m-conn'))||undefined,name:val('m-name'),quality:val('m-quality'),cost:val('m-cost'),reasoning:reason===''?undefined:reason==='1'}))
   for(const k of ['m-name','m-quality','m-cost'])$(k).value=''
   tell('已添加手动模型')
   break}
 case 'agents':{
   tell('正在发现本机助手…')
   const ticket=seq
   const result=await rpc({op:'agents'})
   if(ticket!==seq||$('dialog').open)return
   agents=result.agents;notices=result.notices
   $('toast').hidden=true
   const options=agents.map(a=>a.label+' · '+a.mode)
   modal('本机助手','<small>已发现 '+agents.length+' 个入口，使用前需在对应程序中登录。'+(desktop?'本机助手仅发送当前输入，API 自动路由可携带最近 8 条。':'当前为浏览器版，请在桌面版中使用本机助手。')+'</small>'+
    (desktop?choice('对话入口','agent',['仅本地记录',...options],agents.findIndex(a=>a.id===selected)+1):'<ul>'+options.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>')+
    notices.map(n=>'<small>'+escape(n)+'</small>').join(''),async v=>{
     selected=desktop?(agents[v.agent-1]?.id||''):''
     const button=document.querySelector('.compose [data-go=agents]')
     if(button){
       button.outerHTML=btn('agents',assistantLabel(selected)||'本地记录','team')
       document.querySelector('[data-go=save]').outerHTML=btn('save',selected?'提问':'保存','send','primary')
       updateComposer()
     }
    },'确定');break}
 case 'newStandalone':await rpc({op:'newStandalone'});view='standalone';mode='chat';q='';await refresh();$('draft')?.focus();break
 case 'openStandalone':
   await rpc({op:'open',chat:id})
   // 归档列表里的对话留在归档视图，侧栏中的对话回到历史视图。
   if(state.standaloneChats.some(x=>x.id===id))mode='chat'
   view='standalone';q='';await refresh();break
 case 'workdir':
   modal('工作目录',field('目录路径','path',t.workdir||'')+btn('pick','浏览本机目录','folder')+
    '<small>本机助手回答这个对话时使用的目录。更换或清除后，之前的授权会失效。'+BOUNDARY+'</small>',async v=>{
     await rpc({op:'setWorkdir',chat:t.id,path:v.path});await refresh()
   },'保存',t.workdir?btn('clearWorkdir','清除目录','','danger'):'')
   break
 case 'clearWorkdir':await rpc({op:'setWorkdir',chat:t.id,path:''});$('dialog').close();await refresh();break
 // 带上界面显示的目录：若它已在其他窗口更换，服务端会拒绝这次决定。
 case 'allowDir':case 'denyDir':await rpc(payload('decideDir',{allow:action==='allowDir',path:t.access.dir})).finally(()=>refresh());break
 case 'revokeDir':await mutate('revokeDir');break
 case 'projectPermission':{
   const p=state.current,values=['inherit','full','ask','none']
   modal('项目目录权限',choice('本项目对话','permission',['跟随全局（当前：'+LEVEL[state.settings.permission]+'）','直接允许项目目录（默认）','每次对话授权','不提供目录'],values.indexOf(p.permission))+
    '<small>直接允许：本机助手在项目目录中回答。每次对话授权：每个对话首次使用目录前确认，可撤销。不提供目录：助手在隔离临时目录运行。'+BOUNDARY+'</small>',async v=>{
      await rpc({op:'projectPermission',project:p.id,permission:values[v.permission]});await refresh()
    },'保存',btn('desktopPanel','桌面操控','lock','','','打开桌面操控设置'))
    break}
 case 'permission':{
   const values=Object.keys(LEVEL)
   modal('助手目录权限',choice('全局权限','permission',Object.values(LEVEL),values.indexOf(state.settings.permission))+
    '<small>用于独立对话和设为「跟随全局」的项目，其他项目以各自的「目录权限」为准。<br>全权限：直接使用对话的目录。需要授权：每个对话首次使用目录前确认，可撤销。无权限：助手在隔离临时目录运行。<br>'+BOUNDARY+'API 自动路由不读取本机目录。</small>',async v=>{
      await rpc({op:'setPermission',permission:values[v.permission]});await refresh()
    },'保存',btn('desktopPanel','桌面操控','lock','','','打开桌面操控设置'))
    break}
  case 'desktopPanel':$('dialog').close();await openDesktopPanel();break
  case 'desktopEnable':await openDesktopPanel();break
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
    if(!await askConfirm('清空审计','确定清空全部桌面操作审计记录？此操作不可恢复。','清空'))break
    try{await desktopCall('desktopAuditClear');await renderDesktopAudit();tell('已清空审计')}catch(e){fail(e)}
    break}
  case 'desktopProfileToggle':{
    const inp=$('dp-value');if(!inp)break
    const show=inp.type==='password'
    inp.type=show?'text':'password'
    const b=document.querySelector('[data-go=desktopProfileToggle]');if(b)b.textContent=show?'隐藏':'显示'
    break}
  case 'desktopProfileAdd':{
    const name=$('dp-name')?.value.trim(),value=$('dp-value')?.value??''
    if(!name)return tell('请输入字段名')
    try{
      const r=await desktopCall('desktopProfileSet',{name,value})
      desktopNames=r.names||[]
      const ul=$('desktop-profiles');if(ul)ul.innerHTML=desktopProfilesHtml()
      if($('dp-value'))$('dp-value').value=''
      tell('已保存字段「'+name+'」，值只留在本机')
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
const OPT_LABEL={keep:'原文已可直接使用',rewrite:'已最小改写',conditional:'已补充可用提示词',clarify:'需要先澄清'}
function optResultHtml(r){
  const parts=['<b class="opt-type">'+(OPT_LABEL[r.type]||escape(r.type))+'</b>']
  if(r.type==='keep')parts.push('<div class="opt-preview">'+escape(opt.text)+'</div><small>原文已可直接使用，采用时将保留原文。</small>')
  else if(r.text)parts.push('<textarea id="opt-out" readonly>'+escape(r.text)+'</textarea>')
  if(r.assumptions?.length)parts.push('<div class="opt-list'+(r.sources?.length?' opt-facts':'')+'"><strong>假设'+(r.sources?.length?'与检索结论（请确认）':'')+'</strong><ul>'+r.assumptions.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul></div>')
  if(r.missing?.length)parts.push('<div class="opt-list"><strong>还缺少以下信息</strong><ul>'+r.missing.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul></div>')
  if(r.type==='clarify'&&r.questions?.length)parts.push('<div class="opt-questions"><strong>请回答以下问题</strong>'+r.questions.map((q,i)=>'<label>'+escape(q)+'<input data-q="'+i+'" maxlength="2000" placeholder="可留空跳过"></label>').join('')+'<button type="button" id="opt-continue" class="primary">带着回答继续优化</button></div>')
  if(r.sources?.length)parts.push('<div class="opt-sources"><strong>已检索以下资料，请确认信息</strong><ul>'+r.sources.map(s=>'<li><a href="'+escape(s.url)+'" target="_blank" rel="noopener noreferrer">'+escape(s.title||s.url)+'</a><small>'+escape(s.url)+'</small></li>').join('')+'</ul><label class="opt-confirm"><input type="checkbox" id="opt-confirm"> 我已核对以上检索资料，确认采用</label></div>')
  return parts.join('')
}
function openOptimizer(){
  const t=state.thread
  if(!t||t.archived)return
  const d=$('optimize-dialog')
  if(d.open)return
  opt.text=$('draft')?.value||t.draft||''
  opt.context='';opt.mode='one_click';opt.answers=[];opt.result=null;opt.confirmed=false;opt.busy=false
  d.className='prompt-opt'
  d.innerHTML='<form id="opt-form"><header><h2>优化提示词</h2><button type="button" id="opt-close" title="关闭" aria-label="关闭">'+icon('close')+'</button></header>'+
   '<small>只编辑提示词，不执行原任务。需要先在「模型路由」连接模型服务；涉及事实核实时会联网搜索（查询会发送给 Bing），检索结果需你确认后才会采用到草稿。</small>'+
   '<label>原文提示词<textarea id="opt-text" maxlength="20000">'+escape(opt.text)+'</textarea></label>'+
   '<label>背景 / 上下文（可选）<textarea id="opt-context" maxlength="20000" placeholder="用户明确提供的背景，例如用途、受众、已知事实；可留空"></textarea></label>'+
   '<label>模式<select id="opt-mode"><option value="one_click">一键优化（默认）</option><option value="clarify">先提问澄清</option></select></label>'+
   '<small id="opt-status" role="status"></small>'+
   '<div id="opt-result"></div>'+
   '<footer><button type="button" id="opt-cancel">取消</button><button type="button" id="opt-copy" hidden>复制</button><button type="button" id="opt-apply" hidden>采用到草稿</button><button type="submit" id="opt-run" class="primary">开始优化</button></footer></form>'
  const status=(msg,danger=false)=>{const s=$('opt-status');if(!s)return;s.textContent=msg;s.classList.toggle('danger',danger)}
  const usable=()=>opt.result&&(opt.result.type==='keep'||!!opt.result.text)
  const canApply=()=>usable()&&(!opt.result.sources?.length||opt.confirmed)
  const setBusy=v=>{
   opt.busy=v
   $('opt-run').disabled=v
   $('opt-apply').disabled=v||!canApply()
   const cont=$('opt-continue');if(cont)cont.disabled=v
   if(v)status('正在优化，可能需要数秒…')
  }
  const show=r=>{
   opt.result=r;opt.confirmed=false
   $('opt-result').innerHTML=optResultHtml(r)
   $('opt-apply').hidden=!usable()
   $('opt-copy').hidden=!usable()
   $('opt-apply').disabled=!canApply()
   const confirm=$('opt-confirm')
   if(confirm)confirm.onchange=()=>{opt.confirmed=confirm.checked;$('opt-apply').disabled=!canApply()}
   const cont=$('opt-continue')
   if(cont)cont.onclick=()=>{
    const added=[...d.querySelectorAll('[data-q]')].map(x=>x.value.trim()).filter(Boolean)
    if(!added.length)return status('请至少回答一个问题，再继续优化。',true)
    opt.answers=opt.answers.concat(added)
    submit()
   }
   status(r.type==='clarify'?'回答后可继续优化；信息足够时会直接给出可用成品。':'')
  }
  const submit=async()=>{
   if(opt.busy)return
   opt.text=$('opt-text').value
   opt.context=$('opt-context').value
   opt.mode=$('opt-mode').value
   if(!opt.text.trim())return status('请先输入需要优化的提示词。',true)
   setBusy(true)
   try{
    const r=await rpc({op:'optimizePrompt',text:opt.text,context:opt.context,answers:opt.answers,mode:opt.mode})
    if(d.open)show(r)
   }catch(e){if(d.open)status(e.message||String(e),true)}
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
   if(r.sources?.length&&!opt.confirmed)return status('请先勾选确认检索资料，再采用到草稿。',true)
   const text=r.type==='keep'?opt.text:r.text
   if(!text.trim())return status('当前结果没有可采用的提示词。',true)
   const draft=$('draft')
   if(!draft||!state.thread||state.thread.archived)return status('对话已变更，请重新打开优化。',true)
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
   try{await navigator.clipboard.writeText(text);status('已复制到剪贴板。')}
   catch{
    const out=$('opt-out')
    if(out){out.focus();out.select();status('已选择文本，请按 Ctrl / ⌘ + C 复制。')}
    else status('复制失败，请手动选择文本复制。',true)
   }
  }
  d.showModal()
  if(!opt.text.trim())status('请先在输入框起草提示词，或在上方填写原文。')
  else $('opt-text').focus()
}
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-go]');if(!b)return
 const a=b.dataset.go==='archive'&&b.closest('aside')?'archiveTab':b.dataset.go
 perform(a,b.dataset.id?Number(b.dataset.id):undefined).catch(fail)
})
function search(input){
 if(input.value===q)return
 q=input.value
 refresh(undefined,true).catch(fail)
}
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
document.addEventListener('keydown',e=>{if(e.target.id==='draft'&&!e.isComposing&&(e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();perform('save').catch(fail)}})
// 桌面操控设置项：改动即生效（desktopSetPref / desktopGrant），失败时回滚下拉显示。
document.addEventListener('change',e=>{
 const el=e.target
 if(el.id==='desktop-mode')setDesktopPref({mode:el.value}).then(ok=>{if(!ok&&desktopState)el.value=desktopState.mode})
 else if(el.id==='desktop-risk')setDesktopPref({risk:el.value}).then(ok=>{if(!ok&&desktopState)el.value=desktopState.risk})
 else if(el.id==='desktop-image'){
  const w=$('desktop-full-warn');if(w)w.hidden=el.value!=='full'
  setDesktopPref({image:el.value}).then(ok=>{if(!ok&&desktopState){el.value=desktopState.image;if(w)w.hidden=desktopState.image!=='full'}})
 }
 else if(el.id==='desktop-grant')grantDesktop(el.value)
 else if(el.id==='onboard-mode')setDesktopPref({mode:el.value})
 else if(el.id==='onboard-grant')grantDesktop(el.value)
})
// Esc 原生关闭待确认弹窗：不代替拒绝，只记住该条 id（后端 60 秒超时取消），继续队列下一条。
$('desktop-confirm').addEventListener('close',()=>{
 if(desktopShownId!=null){rememberDesktop(desktopShownId);desktopShownId=null;showDesktopConfirm()}
})
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){clearTimeout(desktopPollTimer);desktopPollTimer=null}
 else{
  syncDesktopPolling()
  if(desktopAvailable&&desktopState?.risk==='ask'&&state.thread)pollDesktopPending()
 }
})
document.addEventListener('dragstart',e=>{const b=e.target.closest('.card');if(b)e.dataTransfer.setData('text/plain',b.dataset.id)})
document.addEventListener('dragover',e=>{if(e.target.closest('[data-col]'))e.preventDefault()})
document.addEventListener('drop',e=>{
 const col=e.target.closest('[data-col]');if(!col)return;e.preventDefault()
 const t=state.tasks.find(x=>x.id===Number(e.dataTransfer.getData('text/plain')))
 if(t)mutate('task',{...t,chat:undefined,link:t.chat,status:+col.dataset.col}).catch(fail)
})
refresh().catch(fail)
