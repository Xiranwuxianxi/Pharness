export async function knowledgeView(root,{rpc,escape:e,tell,desktop,seed,tab='library'}){
 const find=s=>root.querySelector(s)
 const act=(key,name,cls='')=>'<button type="button" class="'+cls+'" data-k="'+key+'">'+name+'</button>'
 const value=(key)=>find('#k-'+key)?.value.trim()||''
 const label=(key,title,v='',area=false,placeholder='')=>'<label>'+title+(area?'<textarea id="k-'+key+'" placeholder="'+e(placeholder)+'">'+e(v)+'</textarea>':'<input id="k-'+key+'" value="'+e(v)+'" placeholder="'+e(placeholder)+'">')+'</label>'
 let view=tab,item,image='',query='',filter='全部',topic='',data,agentList,serial=0
  const path=(name,s)=>'<div class="vault"><span>'+name+' · '+e(s||'尚未绑定')+'</span>'+act('bind','选择目录')+'</div>'
  function askPath(title){
   return new Promise(resolve=>{
    const d=document.createElement('dialog')
    d.innerHTML='<form method="dialog"><h3>'+e(title)+'</h3><label>目录绝对路径<input name="path" required maxlength="4096" autocomplete="off"></label><footer><button type="button" data-cancel>取消</button><button class="primary" type="submit">确定</button></footer></form>'
    document.body.append(d)
    const input=d.querySelector('input')
    d.addEventListener('close',()=>{const v=d.returnValue==='ok'?input.value.trim():'';d.remove();resolve(v)})
    d.querySelector('[data-cancel]').onclick=()=>d.close('')
    d.querySelector('form').onsubmit=ev=>{ev.preventDefault();if(!input.value.trim())return;d.close('ok')}
    d.showModal();input.focus()
   })
  }
  const head=(title,info)=>'<h1>'+e(title)+'</h1><small>'+e(info)+'</small>'
  function page(html){root.innerHTML='<div class="kb"><div class="kb-content">'+html+'</div></div>'}
 async function showLibrary(){
   const id=++serial;view='library';item=null
   const result=await rpc({op:'kbState'})
   if(id!==serial)return
   data=result
   const topics=[...new Set(data.items.map(t=>t.topic))]
   if(!topics.includes(topic))topic=''
   page('<div class="top"><div>'+head('个人知识库','把对话、笔记和图片整理成可以反复学习的资料。')+'</div>'+act('new','＋ 新建摘录','primary')+'</div>'+path('Obsidian',data.vault)+(data.vaultNotice?'<p class="vault-notice" role="alert">'+e(data.vaultNotice)+'</p>':'')+
   '<div class="kfilter">'+['全部','待核验','已入库','图片素材'].map(t=>act('filter',t,filter===t?'on':'')).join('')+
   '<select aria-label="分类" id="k-topic"><option value="">所有分类</option>'+topics.map(t=>'<option '+(t===topic?'selected':'')+'>'+e(t)+'</option>').join('')+'</select><input id="k-query" type="search" placeholder="搜索标题、分类和摘要" value="'+e(query)+'"></div><div class="entries"></div>')
   draw()
 }
 function draw(){
   const items=data.items.filter(t=>(!topic||t.topic===topic)&&
   (filter==='全部'||(filter==='待核验'&&t.status==='inbox')||(filter==='已入库'&&t.status==='published')||(filter==='图片素材'&&t.hasImage))&&
   [t.title,t.topic,t.excerpt,t.summary,t.source].join(' ').toLowerCase().includes(query.toLowerCase()))
   find('.entries').innerHTML=items.map(t=>'<button class="entry" data-k="entry" data-id="'+t.id+'"><small>'+e(t.topic)+' · '+(t.hasImage?'图片':'文字')+'</small><strong>'+e(t.title)+'</strong><span>'+e(t.excerpt||'图片摘录')+'</span><small>'+(t.status==='inbox'?'待核验':'已入库')+' · '+new Date(t.created).toLocaleDateString('zh-CN')+'</small></button>').join('')||
   '<div class="empty">'+(data.items.length?'没有匹配的摘录':'还没有内容。粘贴一段文字或一张图，开始积累。')+'<p>'+act('new','添加摘录')+'</p></div>'
 }
 function form(initial){
   ++serial;view='new';image='';item=null
   page(head('新建摘录','先保留原件，再核验并整理。图片将在本机尝试识别。')+
   '<div class="kform">'+label('title','标题',initial?.title,false,'留空时提取首行')+
   label('text','文字或笔记',initial?.text,true,'粘贴文字或图片，也可以把图片拖到这里')+
   '<div class="drop"><input type="file" id="k-file" accept="image/png,image/jpeg,image/webp"><small>PNG、JPEG 或 WebP，最大 5 MB</small><div id="k-image"></div></div>'+
   label('source','出处',initial?.source,false,'网页、书目、课程、原创素材或对话来源')+label('category','分类','',false,'留空自动归类，或填写素材、复盘等')+
   '<footer>'+act('library','取消')+act('capture','保存到待核验区','primary')+'</footer></div>')
   find('#k-text').focus()
 }
 async function file(f){
   if(!f||view!=='new')return
   if(!['image/png','image/jpeg','image/webp'].includes(f.type)||f.size>5242880)return tell('请选择不超过 5 MB 的 PNG、JPEG 或 WebP')
   const reader=new FileReader()
   reader.onload=()=>{if(view==='new'){image=reader.result;find('#k-image').innerHTML='<img alt="原图预览" src="'+e(image)+'">'+act('clear','移除图片')}}
   reader.readAsDataURL(f)
 }
 function detail(t){
   ++serial;view='detail';item=t
   const done=t.status==='published'
   page('<header>'+act('library','‹ 返回知识库')+'<b>'+(done?'已入库':'待核验')+'</b></header><div class="kform">'+
    '<fieldset '+(done?'disabled':'')+'>'+label('title','标题',t.title)+label('category','分类',t.topic)+label('source','出处',t.source)+'</fieldset>'+
    (t.image?'<img alt="摘录原图" src="'+e(t.image)+'">':'')+
    '<details open><summary>原始内容</summary><p class="original">'+e(t.text||'未提取到文字，请校对图片后手动补充。')+'</p></details>'+
    (!done&&desktop?'<div id="k-helper">'+act('assist','选择助手整理与纠错')+'</div>':'')+
    '<fieldset '+(done?'disabled':'')+'>'+label('summary','整理、勘误与补充',t.summary,true,'保留事实和推断的区别，核对模型补充的每一项内容。')+
    label('evidence','核验依据',t.evidence,true,'如原始论文页码、官方文档段落或复现实验结果。')+'</fieldset>'+
    (done?'<p class="original">'+e(t.path)+'</p><details><summary>主动回忆</summary><p>用自己的话复述要点。它能用在哪里？给出反例，并回看核验依据。</p></details>':
     '<label class="verify"><input id="k-verified" type="checkbox">我已对照出处核实原文及补充内容</label><footer>'+act('update','保存草稿')+act('publish','写入 Obsidian','primary')+'</footer>')+'</div>')
 }
 async function update(){
   item=await rpc({op:'kbUpdate',id:item.id,title:value('title'),source:value('source'),topic:value('category'),summary:value('summary'),evidence:value('evidence')})
 }
 async function showMemory(){
   const id=++serial;view='memory'
   const m=await rpc({op:'memoryState'});if(id!==serial)return
   page(head('共享记忆','按需查找 AgentsMemory 中的用户资料和进行中的任务。内容只在本地展示。')+path('AgentsMemory',m.path)+
     (m.connected?'<div class="kfilter"><b>'+m.counts.user+' 份用户文档</b><b>'+m.counts.tasks+' 份活跃任务</b>'+act('unlink','断开连接')+'</div><div class="kfilter"><input type="search" id="k-mquery" placeholder="搜索记忆关键词">'+act('search','查找','primary')+'</div><div id="k-results"></div>':'<p>请绑定包含 10_user 和 30_tasks 的本地记忆库根目录。</p>'))
 }
 async function go(b){
  const key=b.dataset.k
  switch(key){
    case 'library':return showLibrary()
    case 'memory':return showMemory()
    case 'new':return form()
    case 'bind':{
     const memory=view==='memory';let folder;try{folder=await rpc({op:'pick'})}catch{folder=await askPath('请输入已有目录的绝对路径')}
     if(!folder)return
     await rpc({op:memory?'memoryBind':'kbBind',path:folder})
     return memory?showMemory():showLibrary()
    }
    case 'unlink':await rpc({op:'memoryBind',path:''});return showMemory()
    case 'search':{
      const rows=await rpc({op:'memorySearch',query:value('mquery')})
      if(view==='memory')find('#k-results').innerHTML=rows.map(r=>'<article><small>'+e(r.path)+' · 第 '+r.line+' 行</small><p>'+e(r.text)+'</p>'+act('copy','复制片段')+'</article>').join('')||'<small>没有匹配的记忆。</small>';break}
    case 'copy':await navigator.clipboard.writeText(b.previousElementSibling.textContent);tell('已复制');break
    case 'filter':filter=b.textContent;return showLibrary()
    case 'entry':return detail(await rpc({op:'kbGet',id:Number(b.dataset.id)}))
    case 'clear':image='';find('#k-image').innerHTML='';find('#k-file').value='';break
    case 'capture':{
     b.textContent=image?'正在识别图片…':'正在保存…'
     const result=await rpc({op:'kbCapture',title:value('title'),text:value('text'),source:value('source'),topic:value('category'),image})
     detail(result);tell(image&&!result.ocrFound?'图片已保存，本机没有识别到文字。':'已保存到待核验区');break}
    case 'update':await update();tell('已保存');break
    case 'publish':{
     if(!find('#k-verified').checked||!value('evidence')||!value('source'))throw Error('请填写出处、核验依据并勾选核验确认')
     await update()
     const t=await rpc({op:'kbPublish',id:item.id,verified:true,evidence:value('evidence')})
     detail(t);tell('已写入 Obsidian');break}
    case 'assist':{
     const result=await rpc({op:'agents'})
     agentList=result.agents
     find('#k-helper').innerHTML='<small>将发送本条标题、分类、文字和识别结果。助手可能使用云端服务。不会发送共享记忆。</small>'+
      (agentList.length?'<select id="k-agent">'+agentList.map(a=>'<option value="'+e(a.id)+'">'+e(a.label)+'</option>').join('')+'</select>'+
       (item.image?'<label class="verify"><input type="checkbox" id="k-share">允许将原图一并交给助手</label>':'')+act('suggest','发送并获取建议'):'未发现本机助手')
     break}
    case 'suggest':{
     await update()
     const id=item.id,token=serial
     b.textContent='正在整理…'
     await rpc({op:'kbSuggest',id,agent:value('agent'),sendImage:!!find('#k-share')?.checked})
     while(serial===token&&root.isConnected){
       await new Promise(r=>setTimeout(r,1600))
       const job=await rpc({op:'kbPoll',id})
       if(serial!==token||!root.isConnected)return
       if(job.pending)continue
       if(job.error)throw Error(job.error)
       const v=job.data
       find('#k-helper').innerHTML='<strong>待核实的建议 · '+e(v.title)+' / '+e(v.topic)+'</strong><p class="original">'+e(v.summary)+'</p>'+act('accept','将建议填入草稿')
       find('[data-k=accept]').onclick=()=>{find('#k-title').value=v.title;find('#k-category').value=v.topic;find('#k-summary').value=[value('summary'),v.summary].filter(Boolean).join('\n\n');find('#k-verified').checked=false;find('#k-helper').innerHTML='已填入，请逐条复核。'}
       return
     }
    }
  }
 }
 root.onclick=async ev=>{
   const b=ev.target.closest('[data-k]');if(!b)return
   const old=b.textContent;b.disabled=true
   try{await go(b)}catch(err){tell(err.message||String(err))}finally{b.disabled=false;b.textContent=old}
 }
 root.oninput=ev=>{
   if(ev.target.id==='k-query'){query=value('query');draw()}
   if(view==='detail'&&ev.target.id!=='k-verified'&&find('#k-verified'))find('#k-verified').checked=false
 }
 root.onchange=ev=>{if(ev.target.id==='k-file')file(ev.target.files[0]);if(ev.target.id==='k-topic'){topic=value('topic');draw()}}
 root.onkeydown=ev=>{if(ev.target.id==='k-mquery'&&ev.key==='Enter'&&!ev.isComposing)find('[data-k=search]').click()}
 root.onpaste=ev=>{if(view==='new'&&ev.clipboardData.files.length){ev.preventDefault();file(ev.clipboardData.files[0])}}
 root.ondragover=ev=>{if(view==='new')ev.preventDefault()}
 root.ondrop=ev=>{ev.preventDefault();if(view==='new')file(ev.dataTransfer.files[0])}
 if(seed)form(seed);else if(tab==='memory')await showMemory();else await showLibrary()
}
