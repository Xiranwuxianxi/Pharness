import {t,localize,localeTag} from './i18n.js'

const FILTERS=['all','inbox','published','image']

export async function knowledgeView(root,{rpc,escape:e,tell,desktop,seed,tab='library'}){
 const find=s=>root.querySelector(s)
 const act=(key,name,cls='',extra='')=>'<button type="button" class="'+cls+'" data-k="'+key+'"'+extra+'>'+e(name)+'</button>'
 const value=(key)=>find('#k-'+key)?.value.trim()||''
 const label=(key,title,v='',area=false,placeholder='')=>'<label>'+e(title)+(area?'<textarea id="k-'+key+'" placeholder="'+e(placeholder)+'">'+e(v)+'</textarea>':'<input id="k-'+key+'" value="'+e(v)+'" placeholder="'+e(placeholder)+'">')+'</label>'
 let view=tab,item,image='',query='',filter='all',topic='',data,agentList,serial=0,lastSeed=seed
 const path=(name,s)=>'<div class="vault"><span>'+e(name)+' · '+e(s||t('kb.notBound'))+'</span>'+act('bind',t('kb.selectFolder'))+'</div>'
 function askPath(title){
  return new Promise(resolve=>{
   const d=document.createElement('dialog')
   d.innerHTML='<form method="dialog"><h3>'+e(title)+'</h3><label>'+e(t('kb.askPathLabel'))+'<input name="path" required maxlength="4096" autocomplete="off"></label><footer><button type="button" data-cancel>'+e(t('common.cancel'))+'</button><button class="primary" type="submit">'+e(t('common.confirm'))+'</button></footer></form>'
   document.body.append(d)
   const input=d.querySelector('input')
   d.addEventListener('close',()=>{const v=d.returnValue==='ok'?input.value.trim():'';d.remove();resolve(v)})
   d.querySelector('[data-cancel]').onclick=()=>d.close('')
   d.querySelector('form').onsubmit=ev=>{ev.preventDefault();if(!input.value.trim())return;d.close('ok')}
   d.showModal();input.focus()
  })
 }
 const head=(title,info)=>'<h1>'+e(title)+'</h1><small>'+e(info)+'</small>'
 function page(html){
  const kbTab=view==='memory'||view==='memEdit'?'memory':'library'
  const tabs=['library','memory'].map(key=>act(key,t(key==='library'?'nav.knowledge':'nav.memory'),key===kbTab?'tab chosen':'tab',' aria-pressed="'+(key===kbTab)+'"')).join('')
  root.innerHTML='<div class="kb"><div class="kb-content"><div class="kb-tabs">'+tabs+'</div>'+html+'</div></div>'
 }
 function renderLibrary(){
  const topics=[...new Set(data.items.map(x=>x.topic))]
  if(!topics.includes(topic))topic=''
  page('<div class="top"><div>'+head(t('kb.title'),t('kb.subtitle'))+'</div>'+act('new',t('kb.newExcerpt'),'primary')+'</div>'+path(t('kb.notesFolder'),data.vault)+(data.vaultNotice?'<p class="vault-notice" role="alert">'+e(localize(data.vaultNotice))+'</p>':'')+
  '<div class="kfilter"'+(data.items.length?'':' hidden')+'>'+FILTERS.map(f=>act('filter',t('kb.filter.'+f),filter===f?'on':'',' data-filter="'+f+'"')).join('')+
  '<select aria-label="'+e(t('kb.topicLabel'))+'" id="k-topic"><option value="">'+e(t('kb.allTopics'))+'</option>'+topics.map(x=>'<option '+(x===topic?'selected':'')+'>'+e(x)+'</option>').join('')+'</select><input id="k-query" type="search" placeholder="'+e(t('kb.searchPlaceholder'))+'" value="'+e(query)+'"></div><div class="entries"></div>')
  draw()
 }
 async function showTab(next){
  const id=++serial
  const memory=next==='memory'
  let result
  try{result=await rpc({op:memory?'memoryList':'kbState'})}
  catch(err){
   if(id!==serial)return
   // An unavailable source must not block the other tab or discard an open draft.
   if(!root.innerHTML)page('<p role="alert">'+e(localize(err.message))+'</p>')
   else tell(localize(err.message))
   return
  }
  if(id!==serial)return
  view=next;item=null;memEdit=null
  if(memory){memData=result;renderMemory()}
  else{data=result;renderLibrary()}
 }
 const showLibrary=()=>showTab('library')
 const showMemory=()=>showTab('memory')
 function draw(){
  const items=data.items.filter(x=>(!topic||x.topic===topic)&&
  (filter==='all'||(filter==='inbox'&&x.status==='inbox')||(filter==='published'&&x.status==='published')||(filter==='image'&&x.hasImage))&&
  [x.title,x.topic,x.excerpt,x.summary,x.source].join(' ').toLowerCase().includes(query.toLowerCase()))
  find('.entries').innerHTML=items.map(x=>'<button class="entry" data-k="entry" data-id="'+x.id+'"><small>'+e(x.topic)+' · '+e(x.hasImage?t('kb.kindImage'):t('kb.kindText'))+'</small><strong>'+e(x.title)+'</strong><span>'+e(x.excerpt||t('kb.imageExcerpt'))+'</span><small>'+e(x.status==='inbox'?t('kb.statusInbox'):t('kb.statusPublished'))+' · '+new Date(x.created).toLocaleDateString(localeTag())+'</small></button>').join('')||
  '<div class="empty">'+e(data.items.length?t('kb.emptySearch'):t('kb.emptyNone'))+'<p>'+act('new',t('kb.addExcerpt'))+'</p></div>'
 }
 function form(initial){
  ++serial;view='new';image='';item=null;lastSeed=initial
  page(head(t('kb.createTitle'),t('kb.createSubtitle'))+
  '<div class="kform">'+label('title',t('kb.fieldTitle'),initial?.title,false,t('kb.fieldTitlePlaceholder'))+
  label('text',t('kb.fieldText'),initial?.text,true,t('kb.fieldTextPlaceholder'))+
  '<div class="drop"><input type="file" id="k-file" accept="image/png,image/jpeg,image/webp"><small>'+e(t('kb.fileHint'))+'</small><div id="k-image"></div></div>'+
  label('source',t('kb.fieldSource'),initial?.source,false,t('kb.fieldSourcePlaceholder'))+label('category',t('kb.fieldCategory'),'',false,t('kb.fieldCategoryPlaceholder'))+
  '<footer>'+act('library',t('common.cancel'))+act('capture',t('kb.saveToInbox'),'primary')+'</footer></div>')
  find('#k-text').focus()
 }
 async function file(f){
  if(!f||view!=='new')return
  if(!['image/png','image/jpeg','image/webp'].includes(f.type)||f.size>5242880)return tell(t('kb.invalidImage'))
  const reader=new FileReader()
  reader.onload=()=>{if(view==='new'){image=reader.result;find('#k-image').innerHTML='<img alt="'+e(t('kb.previewAlt'))+'" src="'+e(image)+'">'+act('clear',t('kb.removeImage'))}}
  reader.readAsDataURL(f)
 }
 function detail(entry){
  ++serial;view='detail';item=entry
  const done=entry.status==='published'
  page('<header>'+act('library',t('kb.backToLibrary'))+'<b>'+e(done?t('kb.statusPublished'):t('kb.statusInbox'))+'</b></header><div class="kform">'+
   '<fieldset '+(done?'disabled':'')+'>'+label('title',t('kb.fieldTitle'),entry.title)+label('category',t('kb.fieldCategory'),entry.topic)+label('source',t('kb.fieldSource'),entry.source)+'</fieldset>'+
   (entry.image?'<img alt="'+e(t('kb.originalImageAlt'))+'" src="'+e(entry.image)+'">':'')+
   '<details open><summary>'+e(t('kb.originalContent'))+'</summary><p class="original">'+e(entry.text||t('kb.noOcrText'))+'</p></details>'+
   (!done&&desktop?'<div id="k-helper">'+act('assist',t('kb.assistBtn'))+'</div>':'')+
   '<fieldset '+(done?'disabled':'')+'>'+label('summary',t('kb.fieldSummary'),entry.summary,true,t('kb.fieldSummaryPlaceholder'))+
   label('evidence',t('kb.fieldEvidence'),entry.evidence,true,t('kb.fieldEvidencePlaceholder'))+'</fieldset>'+
   (done?'<p class="original">'+e(entry.path)+'</p><details><summary>'+e(t('kb.activeRecall'))+'</summary><p>'+e(t('kb.activeRecallText'))+'</p></details>':
    '<label class="verify"><input id="k-verified" type="checkbox">'+e(t('kb.verifyCheckbox'))+'</label><footer>'+act('update',t('kb.saveDraft'))+act('publish',t('kb.publishBtn'),'primary')+'</footer>')+'</div>')
 }
 async function update(){
  item=await rpc({op:'kbUpdate',id:item.id,title:value('title'),source:value('source'),topic:value('category'),summary:value('summary'),evidence:value('evidence')})
 }
 const MEM_FOLDERS=['00_protocol','10_user','30_tasks/active']
 const MEM_WRITABLE=['10_user','30_tasks/active']
 const memFolderLabel=f=>({'00_protocol':t('mem.folder.protocol'),'10_user':t('mem.folder.user'),'30_tasks/active':t('mem.folder.tasks')})[f]||f
 const fmtSize=v=>{const n=Number(v);if(!Number.isFinite(n)||n<0)return '0 B';return n<1024?Math.round(n)+' B':(n/1024).toFixed(1)+' KB'}
 let memData=null,memQuery='',memEdit=null
 function confirmBox(title,body,ok){
  return new Promise(resolve=>{
   const d=document.createElement('dialog')
   d.innerHTML='<form method="dialog"><h3>'+e(title)+'</h3><p class="original">'+e(body)+'</p><footer><button type="button" data-cancel>'+e(t('common.cancel'))+'</button><button class="primary danger" type="submit">'+e(ok)+'</button></footer></form>'
   document.body.append(d)
   d.addEventListener('close',()=>{const v=d.returnValue==='ok';d.remove();resolve(v)})
   d.querySelector('[data-cancel]').onclick=()=>d.close('')
   d.querySelector('form').onsubmit=ev=>{ev.preventDefault();d.close('ok')}
   d.showModal()
  })
 }
 function renderMemory(){
  const m=memData,files=m.files||[]
  const badge=m.connected?'<b class="mem-kind '+(m.kind==='app'?'app':'ext')+'">'+e(t(m.kind==='app'?'mem.kindApp':'mem.kindExternal'))+'</b>':''
  const actions=m.connected
   ?(m.kind==='external'?act('useDefault',t('mem.useDefault'))+act('bind',t('mem.connectExternal')):act('bind',t('mem.connectExternal')))
   :act('bind',t('kb.selectFolder'))
  let html='<div class="top"><div>'+head(t('mem.title'),t('mem.subtitle'))+'</div>'+(m.connected?act('memNew',t('mem.newFile'),'primary'):'')+'</div>'+
   '<div class="vault">'+badge+'<span>'+e(m.path||t('kb.notBound'))+'</span>'+actions+'</div>'+
   (m.notice?'<p class="vault-notice" role="alert">'+e(localize(m.notice))+'</p>':'')+
   '<p class="mem-note">'+e(t('mem.privacyNote'))+'</p>'+
   '<details class="mem-rules"><summary>'+e(t('mem.rulesHeading'))+'</summary><p class="original">'+e(t('mem.rules'))+'</p></details>'
  if(!m.connected)return page(html+'<p>'+e(t('mem.bindPrompt'))+'</p>')
  html+='<div class="kfilter"><b>'+e(t('mem.userDocs',{count:m.counts?.user??0}))+'</b><b>'+e(t('mem.activeTasks',{count:m.counts?.tasks??0}))+'</b></div>'+
   '<div class="kfilter"><input type="search" id="k-mquery" placeholder="'+e(t('mem.searchPlaceholder'))+'" value="'+e(memQuery)+'">'+act('search',t('mem.searchBtn'),'primary')+'</div><div id="k-results"></div>'
  html+=MEM_FOLDERS.map(folder=>{
   const items=files.filter(f=>f.folder===folder)
   return '<section class="memory-group"><h3>'+e(memFolderLabel(folder))+' <small>'+items.length+'</small></h3>'+
    (items.length?'<ul class="memory-list">'+items.map(f=>'<li><button type="button" class="memory-file" data-k="memOpen" data-folder="'+e(f.folder)+'" data-name="'+e(f.name)+'"><strong>'+e(f.name)+'</strong><small>'+e(fmtSize(f.size))+' · '+new Date(f.updated).toLocaleDateString(localeTag())+'</small></button></li>').join('')+'</ul>'
     :'<p class="empty">'+e(t('mem.emptyFolder'))+'</p>')+
   '</section>'
  }).join('')
  page(html)
 }
 function memEditor(){
  const ed=memEdit
  const writable=MEM_WRITABLE.includes(ed.folder)
  const fields=ed.isNew
   ?'<label>'+e(t('mem.folderField'))+'<select id="k-memfolder">'+MEM_WRITABLE.map(f=>'<option value="'+f+'"'+(f===ed.folder?' selected':'')+'>'+e(memFolderLabel(f))+'</option>').join('')+'</select></label>'+
    '<label>'+e(t('mem.nameField'))+'<input id="k-memname" maxlength="120" value="'+e(ed.name)+'" placeholder="'+e(t('mem.namePlaceholder'))+'" autocomplete="off"></label>'
   :'<div class="vault"><span>'+e(ed.path)+'</span></div>'
  const content='<label>'+e(t('mem.contentField'))+'<textarea id="k-memcontent" maxlength="200000"'+(writable?'':' readonly')+'>'+e(ed.content)+'</textarea></label>'
  const footer=writable
   ?'<footer>'+act('memBack',t('common.cancel'))+(ed.isNew?'':act('memDelete',t('mem.delete'),'danger'))+act('memSave',t('mem.save'),'primary')+'</footer>'
   :'<p class="mem-note">'+e(t('mem.readOnly'))+'</p><footer>'+act('memBack',t('mem.backToList'))+'</footer>'
  page(head(ed.isNew?t('mem.newTitle'):(ed.name||t('mem.openTitle')),t('mem.editorSubtitle'))+'<div class="kform">'+fields+content+footer+'</div>')
  if(ed.isNew)find('#k-memname')?.focus()
 }
 async function go(b){
  const key=b.dataset.k
  switch(key){
   case 'library':case 'memory':return showTab(key)
   case 'new':return form()
   case 'bind':{
    const memory=view==='memory';let folder;try{folder=await rpc({op:'pick'})}catch{folder=await askPath(t('kb.askPathTitle'))}
    if(!folder)return
    await rpc({op:memory?'memoryBind':'kbBind',path:folder})
    return memory?showMemory():showLibrary()
   }
   case 'unlink':case 'useDefault':await rpc({op:'memoryBind',path:''});return showMemory()
   case 'memNew':
    ++serial;view='memEdit'
    memEdit={folder:'10_user',name:'',content:'',isNew:true}
    return memEditor()
   case 'memOpen':{
    const folder=b.dataset.folder,name=b.dataset.name
    const file=await rpc({op:'memoryRead',folder,name})
    ++serial;view='memEdit'
    memEdit={folder,name,path:file.path||folder+'/'+name,content:file.content||'',isNew:false}
    return memEditor()
   }
   case 'memBack':memEdit=null;return showMemory()
   case 'memSave':{
    if(!memEdit)return
    const folder=memEdit.isNew?value('memfolder'):memEdit.folder
    const name=memEdit.isNew?value('memname'):memEdit.name
    const content=find('#k-memcontent')?.value??''
    await rpc({op:'memoryWrite',folder,name,content})
    memEdit=null;tell(t('mem.saved'));return showMemory()
   }
   case 'memDelete':{
    if(!memEdit)return
    const rootPath=memData?.path||''
    if(!await confirmBox(t('mem.deleteTitle'),t('mem.deleteConfirm',{path:rootPath,folder:memEdit.folder,name:memEdit.name}),t('mem.deleteOk')))return
    await rpc({op:'memoryDelete',folder:memEdit.folder,name:memEdit.name})
    memEdit=null;tell(t('mem.deleted'));return showMemory()
   }
   case 'search':{
    memQuery=value('mquery')
    const rows=await rpc({op:'memorySearch',query:memQuery})
    if(view==='memory')find('#k-results').innerHTML=rows.map(r=>'<article><small>'+e(t('mem.resultMeta',{path:r.path,line:r.line}))+'</small><p>'+e(r.text)+'</p>'+act('copy',t('mem.copySnippet'))+'</article>').join('')||'<small>'+e(t('mem.emptyResults'))+'</small>';break}
   case 'copy':await navigator.clipboard.writeText(b.previousElementSibling.textContent);tell(t('mem.copied'));break
   case 'filter':filter=b.dataset.filter||'all';return showLibrary()
   case 'entry':return detail(await rpc({op:'kbGet',id:Number(b.dataset.id)}))
   case 'clear':image='';find('#k-image').innerHTML='';find('#k-file').value='';break
   case 'capture':{
    b.textContent=image?t('kb.recognizing'):t('common.saving')
    const result=await rpc({op:'kbCapture',title:value('title'),text:value('text'),source:value('source'),topic:value('category'),image})
    detail(result);tell(image&&!result.ocrFound?t('kb.savedNoOcr'):t('kb.savedToInbox'));break}
   case 'update':await update();tell(t('kb.saved'));break
   case 'publish':{
    if(!find('#k-verified').checked||!value('evidence')||!value('source'))throw Error(t('kb.publishRequired'))
    await update()
    const published=await rpc({op:'kbPublish',id:item.id,verified:true,evidence:value('evidence')})
    detail(published);tell(t('kb.publishedToast'));break}
   case 'assist':{
    const result=await rpc({op:'agents'})
    agentList=result.agents
    const agentLabel=a=>a.id==='api-auto'?t('assistant.autoRoute'):a.label
    find('#k-helper').innerHTML='<small>'+e(t('kb.assistNotice'))+'</small>'+
     (agentList.length?'<select id="k-agent">'+agentList.map(a=>'<option value="'+e(a.id)+'">'+e(agentLabel(a))+'</option>').join('')+'</select>'+
      (item.image?'<label class="verify"><input type="checkbox" id="k-share">'+e(t('kb.shareImage'))+'</label>':'')+act('suggest',t('kb.sendSuggest')):e(t('kb.noAgents')))
    break}
   case 'suggest':{
    await update()
    const id=item.id,token=serial
    b.textContent=t('kb.organizing')
    await rpc({op:'kbSuggest',id,agent:value('agent'),sendImage:!!find('#k-share')?.checked})
    while(serial===token&&root.isConnected){
     await new Promise(r=>setTimeout(r,1600))
     const job=await rpc({op:'kbPoll',id})
     if(serial!==token||!root.isConnected)return
     if(job.pending)continue
     if(job.error)throw Error(localize(job.error))
     const v=job.data
     find('#k-helper').innerHTML='<strong>'+e(t('kb.suggestionHeading',{title:v.title,topic:v.topic}))+'</strong><p class="original">'+e(v.summary)+'</p>'+act('accept',t('kb.acceptSuggestion'))
     find('[data-k=accept]').onclick=()=>{find('#k-title').value=v.title;find('#k-category').value=v.topic;find('#k-summary').value=[value('summary'),v.summary].filter(Boolean).join('\n\n');find('#k-verified').checked=false;find('#k-helper').innerHTML=e(t('kb.suggestionApplied'))}
     return
    }
   }
  }
 }
 root.onclick=async ev=>{
  const b=ev.target.closest('[data-k]');if(!b)return
  const old=b.textContent;b.disabled=true
  try{await go(b)}catch(err){tell(localize(err?.message||String(err)))}finally{b.disabled=false;b.textContent=old}
 }
 root.oninput=ev=>{
  if(ev.target.id==='k-query'){query=value('query');draw()}
  if(ev.target.id==='k-mquery'){memQuery=value('mquery')}
  if(view==='detail'&&ev.target.id!=='k-verified'&&find('#k-verified'))find('#k-verified').checked=false
 }
 root.onchange=ev=>{if(ev.target.id==='k-file')file(ev.target.files[0]);if(ev.target.id==='k-topic'){topic=value('topic');draw()}}
 root.onkeydown=ev=>{if(ev.target.id==='k-mquery'&&ev.key==='Enter'&&!ev.isComposing)find('[data-k=search]').click()}
 root.onpaste=ev=>{if(view==='new'&&ev.clipboardData.files.length){ev.preventDefault();file(ev.clipboardData.files[0])}}
 root.ondragover=ev=>{if(view==='new')ev.preventDefault()}
 root.ondrop=ev=>{ev.preventDefault();if(view==='new')file(ev.dataTransfer.files[0])}
 if(seed)form(seed);else if(tab==='memory')await showMemory();else await showLibrary()
 return {
  tab:()=>view==='memory'||view==='memEdit'?'memory':'library',
  rerender(){
   if(view==='library'&&data)renderLibrary()
   else if(view==='memory'&&memData)renderMemory()
   else if(view==='memEdit'&&memEdit){
    const draft={...memEdit}
    const nameEl=find('#k-memname'),contentEl=find('#k-memcontent'),folderEl=find('#k-memfolder')
    if(nameEl)draft.name=String(nameEl.value??'').trim()
    if(contentEl)draft.content=String(contentEl.value??'')
    if(folderEl)draft.folder=String(folderEl.value??'')||draft.folder
    memEdit=draft;memEditor()
   }
   else if(view==='detail'&&item){
    const snapshot={...item,title:value('title')||item.title,topic:value('category')||item.topic,source:value('source')||item.source,summary:value('summary')||item.summary,evidence:value('evidence')||item.evidence}
    detail(snapshot)
   }else if(view==='new'){
    const draft={title:value('title'),text:value('text'),source:value('source')}
    const savedImg=image
    form({...lastSeed,...draft})
    if(savedImg){image=savedImg;find('#k-image').innerHTML='<img alt="'+e(t('kb.previewAlt'))+'" src="'+e(image)+'">'+act('clear',t('kb.removeImage'))}
   }
  }
 }
}
