// Skill 面板：我的 Skill、从本机其他工具导入、在线搜索安装。这里只拼界面和发请求，联网与写文件都在后端。
import {t,localize,getLang} from './i18n.js'

const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export const HUB_VIEWS=['mine','local','online']
export const HUB_PAGE=40
const IMPORT_BATCH=60
export const freshHub=()=>({view:'mine',q:'',shown:HUB_PAGE,
 local:null,localBusy:false,localError:'',localQ:'',source:'',onlyNew:true,picked:new Set(),variants:new Map(),localShown:HUB_PAGE,importing:false,
 online:{source:'skillhub',q:'',category:'',page:1,items:[],total:0,busy:false,error:'',loaded:false},categories:null,installing:'',note:''})
export const hub=freshHub()

const count=n=>{const v=Number(n)||0;return getLang()==='zh'?v>=10000?(v/10000).toFixed(v>=100000?0:1)+' 万':String(v):v>=1000?(v/1000).toFixed(v>=100000?0:1)+'k':String(v)}
const has=(s,q)=>!q||(String(s.name)+' '+String(s.description??'')).toLowerCase().includes(q.trim().toLowerCase())
const button=(act,label,{cls='',value='',disabled=false,pressed=null}={})=>'<button type="button" class="hub-btn '+cls+'" data-hub="'+act+'" data-value="'+escape(value)+'"'+(disabled?' disabled':'')+(pressed===null?'':' aria-pressed="'+(pressed?'true':'false')+'"')+'>'+escape(label)+'</button>'
export function originText(origin){
 if(origin?.kind==='builtin')return t('hub.origin.builtin')
 if(origin?.kind==='local')return t('hub.origin.local',{from:origin.label||'?'})
 if(origin?.kind==='online')return t('hub.origin.online',{from:origin.label||'?'})
 return t(origin?.kind==='project'?'hub.origin.project':'hub.origin.manual')
}
export const hubNoteHtml=(h=hub)=>h.note?'<p class="hub-note" role="status">'+escape(h.note)+'</p>':''
export function hubNavHtml(h=hub){
 return '<nav class="hub-nav" aria-label="'+escape(t('hub.nav'))+'">'+HUB_VIEWS.map(v=>button('view',t('hub.view.'+v),{cls:'hub-tab',value:v,pressed:h.view===v})).join('')+'</nav>'
}
/** 我的 Skill：先按搜索词过滤，再由三列看板显示；每列只画前若干个，装几百个也不卡。 */
export function filterMine(view,h=hub){
 if(!view)return view
 const out={...view,more:0}
 for(const col of ['active','staged','discarded']){
  const rows=(view[col]||[]).filter(s=>has(s,h.q))
  out[col]=rows.slice(0,h.shown);out[col+'Total']=rows.length;out.more+=Math.max(0,rows.length-h.shown)
 }
 return out
}
export function mineToolsHtml(h=hub){
 return '<div class="hub-bar"><input type="search" id="hub-q" maxlength="60" value="'+escape(h.q)+'" placeholder="'+escape(t('hub.mine.search'))+'" aria-label="'+escape(t('hub.mine.search'))+'"></div>'
}
export const mineMoreHtml=(more)=>more?'<div class="hub-more">'+button('mineMore',t('hub.more',{count:more}))+'</div>':''

/** 当前筛选下能导入的条目；导入哪个版本由用户选，没选就用最新的。 */
export function localRows(h=hub){
 return (h.local?.skills??[]).filter(s=>has(s,h.localQ)&&(!h.onlyNew||!s.installed)&&(!h.source||s.variants.some(v=>v.source===h.source||v.label===sourceLabel(h)||v.also.includes(sourceLabel(h)))))
}
const sourceLabel=h=>h.local?.sources.find(s=>s.id===h.source)?.label??''
export const pickOf=(s,h=hub)=>({name:s.name,variant:h.variants.get(s.name)??s.variants[0].id})
const day=ms=>{const d=new Date(ms);return Number.isNaN(d.getTime())?'':d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function localRowHtml(s,h){
 const on=h.picked.has(s.name),labels=[...new Set(s.variants.flatMap(v=>[v.label,...v.also]))]
 const variants=s.variants.length>1?'<label class="hub-variant"><span>'+escape(t('hub.local.version'))+'</span><select data-hub-variant="'+escape(s.name)+'">'+
  s.variants.map((v,i)=>'<option value="'+escape(v.id)+'"'+((h.variants.get(s.name)??s.variants[0].id)===v.id?' selected':'')+'>'+escape(v.label+' · '+day(v.updated)+(i?'':' · '+t('hub.local.newest')))+'</option>').join('')+'</select></label>':''
 return '<li class="hub-row'+(on?' on':'')+'"><label class="hub-pick"><input type="checkbox" data-hub-pick="'+escape(s.name)+'"'+(on?' checked':'')+'><span class="hub-name">'+escape(s.name)+'</span></label>'+
  (s.installed?'<b class="hub-tag ok">'+escape(t('hub.installed'))+'</b>':'')+(s.hasScripts?'<b class="hub-tag" title="'+escape(t('hub.scriptsHint'))+'">'+escape(t('hub.scripts'))+'</b>':'')+
  (s.description?'<p>'+escape(s.description)+'</p>':'')+'<small>'+escape(labels.slice(0,4).join(' · ')+(labels.length>4?' +'+(labels.length-4):''))+'</small>'+variants+'</li>'
}
export function localHtml(h=hub){
 if(h.localBusy)return '<p class="cn-empty" role="status">'+escape(t('hub.local.scanning'))+'</p>'
 if(h.localError)return '<p class="cn-empty" role="alert">'+escape(h.localError)+'</p>'+button('rescan',t('hub.local.rescan'))
 if(!h.local)return ''
 const fresh=h.local.skills.filter(s=>!s.installed).length,rows=localRows(h),sources=h.local.sources.filter(s=>s.count)
 if(!h.local.total)return '<p class="cn-empty">'+escape(t('hub.local.none'))+'</p>'
 return '<div class="hub-lead"><div><strong>'+escape(t('hub.local.found',{count:h.local.total,sources:sources.length}))+'</strong><small>'+escape(t(fresh?'hub.local.fresh':'hub.local.allIn',{count:fresh}))+'</small></div>'+
   '<div class="hub-lead-actions">'+button('importAll',t('hub.local.all',{count:fresh}),{cls:'primary',disabled:!fresh||h.importing})+button('importPicked',t('hub.local.picked',{count:h.picked.size}),{disabled:!h.picked.size||h.importing})+'</div></div>'+
  '<div class="hub-bar"><input type="search" id="hub-local-q" maxlength="60" value="'+escape(h.localQ)+'" placeholder="'+escape(t('hub.local.search'))+'" aria-label="'+escape(t('hub.local.search'))+'">'+
   '<select id="hub-source" aria-label="'+escape(t('hub.local.source'))+'"><option value="">'+escape(t('hub.local.anySource'))+'</option>'+sources.map(s=>'<option value="'+escape(s.id)+'"'+(h.source===s.id?' selected':'')+'>'+escape(s.label+' ('+s.count+')')+'</option>').join('')+'</select>'+
   '<label class="hub-check"><input type="checkbox" id="hub-new"'+(h.onlyNew?' checked':'')+'><span>'+escape(t('hub.local.onlyNew'))+'</span></label>'+button('pickShown',t('hub.local.pickShown',{count:rows.length}),{disabled:!rows.length})+'</div>'+
  (h.importing?'<p role="status">'+escape(t('hub.local.importing',{done:h.progress?.done??0,total:h.progress?.total??0}))+'</p>':'')+
  (rows.length?'<ul class="hub-list">'+rows.slice(0,h.localShown).map(s=>localRowHtml(s,h)).join('')+'</ul>':'<p class="cn-empty">'+escape(t('hub.nothing'))+'</p>')+
  (rows.length>h.localShown?'<div class="hub-more">'+button('localMore',t('hub.more',{count:rows.length-h.localShown}))+'</div>':'')+
  '<small class="cn-note">'+escape(t('hub.local.note'))+'</small>'
}
function onlineCardHtml(s,h,mine){
 const id=s.source+'/'+s.owner+'/'+s.slug,busy=h.installing===id,have=mine.has(s.slug.toLowerCase())
 return '<article class="cn-card hub-card"><header><div class="cn-head"><h4>'+escape(s.name)+'</h4><small>'+escape(s.owner+(s.downloads?' · '+t('hub.online.downloads',{count:count(s.downloads)}):''))+'</small></div></header>'+
  '<p>'+escape(s.description)+'</p>'+(s.needsKey?'<small class="cn-warn">'+escape(t('hub.online.needsKey'))+'</small>':'')+
  '<footer><span class="cn-state">'+(have?escape(t('hub.installed')):s.verified?escape(t('hub.online.verified')):'')+'</span><span class="cn-actions">'+
  button('install',t(busy?'hub.online.installing':have?'hub.online.again':'hub.online.install'),{cls:have?'':'primary',value:id,disabled:!!h.installing})+'</span></footer></article>'
}
export function onlineHtml(h=hub,installed=[]){
 const o=h.online,mine=new Set(installed.map(n=>String(n).toLowerCase()))
 const cats=o.source==='skillhub'&&h.categories?.length?'<div class="hub-chips">'+[{key:'',name:t('hub.online.anyCategory'),nameEn:t('hub.online.anyCategory')},...h.categories].map(c=>button('category',getLang()==='zh'?c.name:c.nameEn||c.name,{cls:'hub-chip',value:c.key,pressed:o.category===c.key})).join('')+'</div>':''
 return '<div class="hub-bar"><div class="hub-sources" role="group" aria-label="'+escape(t('hub.online.where'))+'">'+['skillhub','clawhub'].map(s=>button('site',t('hub.site.'+s),{cls:'hub-tab',value:s,pressed:o.source===s})).join('')+'</div>'+
  '<form id="hub-search" class="hub-search"><input type="search" id="hub-online-q" maxlength="100" value="'+escape(o.q)+'" placeholder="'+escape(t('hub.online.search'))+'" aria-label="'+escape(t('hub.online.search'))+'"><button type="submit" class="hub-btn primary">'+escape(t('hub.online.go'))+'</button></form></div>'+cats+
  (o.error?'<p class="cn-empty" role="alert">'+escape(o.error)+'</p>'+button('retry',t('hub.online.retry')):o.busy&&!o.items.length?'<p class="cn-empty" role="status">'+escape(t('hub.online.loading'))+'</p>':
   o.items.length?'<div class="cn-grid">'+o.items.map(s=>onlineCardHtml(s,h,mine)).join('')+'</div>'+(o.source==='skillhub'&&o.items.length<o.total?'<div class="hub-more">'+button('onlineMore',t(o.busy?'hub.online.loading':'hub.online.more'),{disabled:o.busy})+'</div>':''):
   o.loaded?'<p class="cn-empty">'+escape(t('hub.nothing'))+'</p>':'')+
  '<small class="cn-note">'+escape(t('hub.online.note'))+'</small>'
}
/** 安全检测没有明确通过或本机有同名时，安装前给用户看的说明。 */
export function confirmHtml(r){
 return '<p>'+escape(t('hub.confirm.security.'+(['warn','unknown','safe'].includes(r.security?.status)?r.security.status:'unknown')))+'</p>'+
  (r.security?.text&&r.security.status!=='safe'?'<small>'+escape(r.security.text)+'</small>':'')+(r.exists?'<p>'+escape(t('hub.confirm.exists',{name:r.name}))+'</p>':'')+'<small>'+escape(t('hub.confirm.files',{count:r.files}))+'</small>'
}

/** 依赖由 app.js 注入：rpc、当前项目、重画、提示、确认框，以及取放“我的 Skill”。 */
export function createSkillHub({rpc,project,paint,confirm,getView,setView,state:h=hub}){
 const why=e=>localize(String(e?.message??e))
 let searchId=0
 async function scan(){
  if(h.localBusy)return
  h.localBusy=true;h.localError='';paint()
  try{h.local=await rpc({op:'skillsLocal'});h.picked.clear()}catch(e){h.localError=why(e)}
  finally{h.localBusy=false;paint()}
 }
 async function search(more=false){
  const o=h.online,id=++searchId
  o.busy=true;o.error='';if(!more){o.page=1;o.items=[];o.total=0}else o.page++
  paint()
  try{
   if(!h.categories&&o.source==='skillhub')rpc({op:'skillCategories'}).then(r=>{h.categories=r?.items??[];if(id===searchId)paint()}).catch(()=>{})
   const r=await rpc({op:'skillSearch',source:o.source,query:o.q,category:o.source==='skillhub'?o.category:'',page:o.page})
   if(id!==searchId)return
   const seen=new Set(o.items.map(s=>s.owner+'/'+s.slug))
   o.items=[...o.items,...(r.items??[]).filter(s=>!seen.has(s.owner+'/'+s.slug))];o.total=r.total??0;o.loaded=true
  }catch(e){if(id===searchId)o.error=why(e)}
  finally{if(id===searchId){o.busy=false;paint()}}
 }
 async function bring(picks,overwrite){
  if(!picks.length||h.importing)return
  const again=overwrite?(h.local?.skills??[]).filter(s=>s.installed&&picks.some(p=>p.name===s.name)).length:0
  if(again&&!await confirm(t('hub.local.replaceTitle'),'<p>'+escape(t('hub.local.replace',{count:again}))+'</p>',t('hub.local.replaceOk')))return
  h.importing=true;h.progress={done:0,total:picks.length};h.note='';paint()
  try{
   // 分批导入：看得到进度，中途出错时已导入的也算数。
   const r={imported:[],skipped:[],partial:[]}
   for(let i=0;i<picks.length;i+=IMPORT_BATCH){
    const part=await rpc({op:'skillsImport',picks:picks.slice(i,i+IMPORT_BATCH),overwrite,project:project()})
    for(const k of Object.keys(r))r[k].push(...(part[k]??[]))
    setView(part.view);h.progress.done=Math.min(picks.length,i+IMPORT_BATCH);paint()
   }
   const done=new Set(r.imported.map(n=>n.toLowerCase()))
   for(const s of h.local?.skills??[])if(done.has(s.name.toLowerCase()))s.installed=true
   h.picked.clear()
   h.note=t(r.skipped.length?'hub.local.donePart':'hub.local.done',{count:r.imported.length,skipped:r.skipped.length})+(r.partial.length?' '+t('hub.local.partial',{count:r.partial.length}):'')
  }catch(e){h.note=why(e)}
  finally{h.importing=false;paint()}
 }
 async function install(id){
  const item=h.online.items.find(s=>s.source+'/'+s.owner+'/'+s.slug===id)
  if(!item||h.installing)return
  h.installing=id;h.note='';paint()
  const ask={op:'skillInstall',source:item.source,slug:item.slug,owner:item.owner,project:project()}
  try{
   let r=await rpc(ask)
   if(r.needsConfirm){
    if(!await confirm(t('hub.confirm.title',{name:item.name}),confirmHtml(r),t('hub.online.install')))return
    r=await rpc({...ask,confirm:true})
   }
   setView(r.view)
   h.note=t(r.hasScripts?'hub.online.doneScripts':'hub.online.done',{name:item.name})
  }catch(e){h.note=t('hub.online.failed',{name:item.name,reason:why(e)})}
  finally{h.installing='';paint()}
 }
 async function remove(name){
  if(!await confirm(t('hub.remove.title',{name}),'<p>'+escape(t('hub.remove.body'))+'</p>',t('common.delete')))return
  h.note=''
  try{
   setView(await rpc({op:'skillRemove',name,project:project()}))
   h.note=t('hub.remove.done',{name})
   for(const s of h.local?.skills??[])if(s.name.toLowerCase()===name.toLowerCase())s.installed=false
  }catch(e){h.note=why(e)}
  paint()
 }
 return {
  scan,search,
  async open(view){
   if(!HUB_VIEWS.includes(view))return
   h.view=view;h.note='';paint()
   if(view==='local'&&!h.local)await scan()
   if(view==='online'&&!h.online.loaded&&!h.online.busy)await search()
  },
  async click(el){
   const act=el.dataset.hub,value=el.dataset.value
   if(act==='view')return this.open(value)
   if(act==='mineMore'){h.shown+=HUB_PAGE;return paint()}
   if(act==='localMore'){h.localShown+=HUB_PAGE;return paint()}
   if(act==='rescan')return scan()
   if(act==='pickShown'){for(const s of localRows(h))h.picked.add(s.name);return paint()}
   if(act==='importAll')return bring(h.local.skills.filter(s=>!s.installed).map(s=>pickOf(s,h)),false)
   if(act==='importPicked')return bring(h.local.skills.filter(s=>h.picked.has(s.name)).map(s=>pickOf(s,h)),true)
   if(act==='site'){h.online.source=value;h.online.category='';h.note='';return search()}
   if(act==='category'){h.online.category=value;return search()}
   if(act==='retry')return search()
   if(act==='onlineMore')return search(true)
   if(act==='install')return install(value)
   if(act==='remove')return remove(value)
  },
  change(el){
   if(el.dataset.hubPick!==undefined){if(el.checked)h.picked.add(el.dataset.hubPick);else h.picked.delete(el.dataset.hubPick);paint();return true}
   if(el.dataset.hubVariant!==undefined){h.variants.set(el.dataset.hubVariant,el.value);h.picked.add(el.dataset.hubVariant);paint();return true}
   if(el.id==='hub-source'){h.source=el.value;h.localShown=HUB_PAGE;paint();return true}
   if(el.id==='hub-new'){h.onlyNew=el.checked;h.localShown=HUB_PAGE;paint();return true}
   return false
  },
  input(el){
   if(el.id==='hub-q'){h.q=el.value;h.shown=HUB_PAGE;paint();return true}
   if(el.id==='hub-local-q'){h.localQ=el.value;h.localShown=HUB_PAGE;paint();return true}
   if(el.id==='hub-online-q'){h.online.q=el.value;return true}
   return false
  },
  submit(){return search()}
 }
}
