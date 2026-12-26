import {knowledgeView} from './knowledge.js'
const $=id=>document.getElementById(id)
const escape=v=>String(v??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
const paths={folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',plus:'M12 5v14M5 12h14',board:'M3 4h18v16H3zM9 4v16M15 4v16',chat:'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3V6a2 2 0 0 1 1-2zM8 9h9M8 13h6',archive:'M3 4h18v5H3zM5 9v11h14V9M10 13h4',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',team:'M16 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 4 5',list:'M4 6h1M9 6h11M4 12h1M9 12h11M4 18h1M9 18h11',edit:'M16 4l4 4M4 20l5-1L21 7l-4-4L5 15z',more:'M5 12h.1M12 12h.1M19 12h.1',close:'M6 6l12 12M18 6L6 18',send:'M12 20V4M5 11l7-7 7 7',down:'M6 9l6 6 6-6'}
const icon=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[k]+'"/></svg>'
const btn=(action,label,ico='',cls='',id='',hint='')=>'<button type="button" data-go="'+action+'" data-id="'+id+'" class="'+cls+'" title="'+escape(hint||label)+'" aria-label="'+escape(hint||label)+'">'+(ico?icon(ico):'')+escape(label)+'</button>'
const plus=(action,hint,id='')=>btn(action,'','plus','small',id,hint)
const desktop=!!window.__TAURI__
const fmt=ms=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
let state={},mode='board',q='',list=false,agents=[],selected='',notices=[],busy=false,toastTimer,seq=0,draftSave=Promise.resolve()
const status=['待处理','进行中','已完成'],rank=['低','中','高']
async function rpc(msg){
 const r=desktop?await window.__TAURI__.core.invoke('call',{msg}):await (await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(msg)})).json()
 if(r.error)throw Error(r.error)
 return r.result
}
function tell(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,6000)}
function fail(e){tell(e.message||String(e))}
function payload(op,extra={}){return {op,project:state.current?.id,chat:state.thread?.id,...extra}}
let pollTimer,composing=false
function pending(){return state.messages?.some(m=>m.role==='pending')}
function assistantLabel(id){if(id==='api-auto')return '自动路由';return agents.find(a=>a.id===id)?.label||id}
function schedulePoll(){
 clearTimeout(pollTimer)
 if(mode==='board'||!pending())return
 const {project,chat}=payload('state')
 const ticket=seq
 pollTimer=setTimeout(async()=>{
  try{
   const update=await rpc({op:'state',project,chat,query:q,archived:mode==='archive'})
   if(ticket!==seq||update.current?.id!==project||update.thread?.id!==chat)return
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
 const query=mode==='board'?'':q
 const result=await rpc({op:'state',project:p,chat,query,archived:mode==='archive'})
 if(ticket!==seq||keep&&composing)return
 if(state.current?.id!==result.current?.id)selected=''
 state=result
 render(keep)
 schedulePoll()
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
 if(!t)return '<div class="blank">'+icon('chat')+'<h2>'+(q?'没有匹配的对话':mode==='archive'?'暂无归档对话':'还没有对话')+'</h2>'+btn('new','新建对话','plus','primary')+'</div>'
 return '<div class="thread"><header><strong>'+escape(t.title)+'</strong>'+btn('pin',t.pin?'取消置顶':'置顶')+btn('rename','重命名')+btn('archive',t.archived?'恢复':'归档')+btn('export','导出')+btn('delete','删除','','danger')+'</header><div id="log" role="log">'+messages()+'</div>'+
 (t.archived?'':('<div class="compose"><textarea id="draft" maxlength="100000" placeholder="输入消息，Ctrl / ⌘ + Enter 保存"></textarea><header>'+btn('agents',assistantLabel(selected)||'本地记录','team')+'<small id="saving"></small>'+btn('save',selected?'提问':'保存','send','primary')+'</header></div>'))+'</div>'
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
 const p=state.current,chat=mode!=='board'
 const titles={board:'任务看板',chat:'历史对话',archive:'已归档'}
 const nav=(x,i)=>btn(x,titles[x],i,mode===x?'nav on':'nav')
 $('app').innerHTML='<aside><div class="brand"><i>P</i> Pharness</div><div class="section">项目空间'+plus('add','添加目录')+'</div><div class="projects">'+
 state.projects.map(x=>'<button class="project '+(x.id===p?.id?'active':'')+'" title="'+escape(x.path)+'" data-go="select" data-id="'+x.id+'">'+icon('folder')+'<span>'+escape(x.name)+'</span><b>'+x.pending+'</b></button>').join('')+
 '</div>'+(p?'<div class="section">当前项目</div>'+nav('board','board')+nav('chat','chat')+nav('archive','archive'):'')+
 (chat&&p?'<div class="section">对话记录'+plus('new','新建对话')+'</div><div class="history">'+(state.chats.map(c=>'<button data-go="open" data-id="'+c.id+'" class="'+(state.thread?.id===c.id?'on':'')+'"><span>'+escape((c.pin?'★ ':'')+c.title)+'</span><small>'+fmt(c.updated)+'</small></button>').join('')||'<small>暂无匹配记录</small>')+'</div>':'')+
 '<div class="bottom">'+(desktop?btn('models','模型路由','list','nav'):'')+btn('knowledge','个人知识库','list','nav')+btn('memory','共享记忆','folder','nav')+btn('agents','本机助手','team','nav')+'<small><i class="dot d2"></i>本地工作区</small></div></aside><main>'+
 (!p?'<div class="blank">'+icon('folder')+'<h1>添加第一个项目</h1>'+btn('add','选择目录','plus','primary')+'</div>':
 '<div class="crumb">'+icon('folder')+'<span>'+escape(p.name)+'</span> / '+titles[mode]+'</div><div class="workspace"><div class="top"><div><h1>'+escape(p.name)+'</h1><button class="path" title="重新绑定目录" data-go="relink">'+escape(p.path)+icon('edit')+'</button></div>'+btn(chat?'new':'createTask',chat?'新建对话':'新建任务','plus','primary')+'</div>'+
 '<div class="bar">'+(chat?'<strong>'+titles[mode]+'</strong>':btn('grid','看板','board',!list?'tab chosen':'tab')+btn('list','列表','list',list?'tab chosen':'tab'))+
 '<label class="search">'+icon('search')+'<input id="query" placeholder="'+(chat?'搜索标题或消息正文':'搜索任务')+'" value="'+escape(q)+'"></label></div>'+(chat?thread():board())+'</div>')+'</main>'
 if($('log'))$('log').scrollTop=$('log').scrollHeight
 if($('draft')){$('draft').value=state.thread.draft||'';updateComposer()}
 if(cursor&&$('query')){$('query').focus();$('query').setSelectionRange(...cursor)}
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
   const seed=m?{text:m.body,source:state.current.name+' / '+t.title+' · 消息 #'+m.id}:undefined
   const root=document.createElement('main')
   document.querySelector('main').replaceWith(root)
   document.querySelectorAll('aside .nav').forEach(b=>b.classList.toggle('on',b.dataset.go===(action==='memory'?'memory':'knowledge')))
   await knowledgeView(root,{rpc,escape,tell,desktop,seed,tab:action==='memory'?'memory':'library'})
   return
 }
 if(['board','chat','archiveTab'].includes(action)){mode=action==='archiveTab'?'archive':action;q='';composing=false;await refresh();return}
 
 switch(action){
 case 'close':$('dialog').close();break
 case 'add':case 'relink':{
   modal(action==='add'?'添加项目':'重新绑定目录',field('项目目录','path',action==='add'?'':state.current.path)+btn('pick','浏览本机目录','folder')+'<small>只建立目录关联，不扫描文件。重新绑定会保留原有任务与对话。</small>',async v=>{
    const p=await rpc(payload(action,{path:v.path}));q='';mode='board';await refresh(p||state.current?.id)
   });break}
 case 'pick':{const p=await rpc({op:'pick'});if(p)$('dialog').querySelector('[name=path]').value=p;break}
 case 'select':await rpc({op:'select',project:id});q='';mode='board';selected='';await refresh(id);break
 case 'grid':case 'list':list=action==='list';render();break
 case 'task':case 'createTask':{
   const task=action==='task'?state.tasks.find(x=>x.id===id):null
   const links=[null,...state.chats]
   if(task?.chat&&!links.some(x=>x?.id===task.chat))links.push({id:task.chat,title:'原关联对话（已归档）'})
   modal(task?'编辑任务':'新建任务',field('标题','title',task?.title)+field('说明','note',task?.note,'area')+'<div class="group">'+choice('状态','status',status,task?.status??id??0)+choice('优先级','priority',rank,task?.priority??1)+'</div>'+choice('关联对话','link',links.map(x=>x?.title||'无'),links.findIndex(x=>x?.id===task?.chat)),v=>mutate('task',{id:task?.id,title:v.title,note:v.note,status:+v.status,priority:+v.priority,link:links[v.link]?.id}),'保存',task?btn('removeTask','删除','','danger',task.id):'')
   break}
 case 'removeTask':if(confirm('确定删除此任务？')){await mutate(action,{id});$('dialog').close()}break
 case 'open':await mutate('open',{chat:id});break
 case 'new':case 'fork':await rpc(payload(action,{message:id}));mode='chat';q='';await refresh();$('draft')?.focus();break
 case 'save':{
   if(!$('draft')||busy||pending())return
   const text=$('draft').value
   if(!text.trim())return
   if(selected&&text.length>16000)return tell('提问最多 16000 个字符，请缩短后再发送')
   if(selected&&!confirm(selected==='api-auto'?'向已连接的 API 发送本次输入及本对话最近最多 8 条消息，确认继续？':'将本次输入交给 '+assistantLabel(selected)+'。该助手可能联网并按其自身权限运行，确认继续？'))return
   busy=true;$('draft').disabled=true;updateComposer();$('saving').textContent=selected?'正在派发…':'保存中…'
   try{
     await rpc(payload(selected?'ask':'message',{text,agent:selected}))
     q=''
   }finally{busy=false;await refresh(state.current.id,false,t.id);$('draft')?.focus()}
   break}
 case 'pin':await mutate('pin');break
 case 'archive':await rpc(payload('archive'));q='';if(t.archived){mode='chat';await rpc(payload('open'))}await refresh();break
 case 'rename':modal('重命名对话',field('标题','title',t.title),v=>mutate('rename',v));break
 case 'delete':if(confirm('永久删除这条对话及全部消息？关联任务将保留。'))await mutate('delete');break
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
     tell('已保存 '+r.total+' 个模型（新增 '+r.added+'，移除 '+r.removed+'），可路由 '+r.count+' 个'+(r.count?'，已在当前项目启用':''))
     await refresh()
   },'导入并启用',info.connections.length?btn('disconnect','全部删除','','danger'):'')
   $('dialog').classList.add('wide')
   break}
 case 'disconnect':
   if(!confirm('删除全部模型连接、模型列表和保存的 Key？'))break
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
   if(!c||!confirm('删除连接「'+c.label+'」、它的 '+c.count+' 个模型和保存的 Key？'))break
   await showModels(await rpc({op:'modelDisconnect',connection:id}))
   break}
 case 'modelRemove':{
   const m=modelInfo?.models.find(x=>x.id===id)
   if(!m||!confirm('删除模型 '+m.name+'？'+(m.source==='discovered'?'服务仍提供时，下次刷新会重新加入；想长期排除请使用“停用”。':'')))break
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
    (desktop?choice('本项目对话入口','agent',['仅本地记录',...options],agents.findIndex(a=>a.id===selected)+1):'<ul>'+options.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>')+
    notices.map(n=>'<small>'+escape(n)+'</small>').join(''),async v=>{
     selected=desktop?(agents[v.agent-1]?.id||''):''
     const button=document.querySelector('.compose [data-go=agents]')
     if(button){
       button.outerHTML=btn('agents',assistantLabel(selected)||'本地记录','team')
       document.querySelector('[data-go=save]').outerHTML=btn('save',selected?'提问':'保存','send','primary')
       updateComposer()
     }
    },'确定');break}
 }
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
document.addEventListener('dragstart',e=>{const b=e.target.closest('.card');if(b)e.dataTransfer.setData('text/plain',b.dataset.id)})
document.addEventListener('dragover',e=>{if(e.target.closest('[data-col]'))e.preventDefault()})
document.addEventListener('drop',e=>{
 const col=e.target.closest('[data-col]');if(!col)return;e.preventDefault()
 const t=state.tasks.find(x=>x.id===Number(e.dataTransfer.getData('text/plain')))
 if(t)mutate('task',{...t,chat:undefined,link:t.chat,status:+col.dataset.col}).catch(fail)
})
refresh().catch(fail)
