// 对话主界面用到的纯函数：步骤、文件卡片、常用开头、列表分组、引用与目录。
// 这里不碰页面状态，也不发请求，只把数据变成 HTML 或文字。
import {t} from './i18n.js'
import {icon} from './icons.js'
import {brandIcon,brandOf} from './brand-icons.js'

const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))

// ===== 工作步骤 =====
const STEP_ICONS={read_file:'file',list_files:'folder',search_files:'search',search_notes:'search',web_search:'globe',open_page:'globe',weather:'cloud',show_page:'globe',write_file:'filePlus',edit_file:'fileEdit',move_file:'file',delete_file:'trash',run_command:'terminal',todo_write:'list2',delegate_tasks:'team',ask_everyone:'team',group_start:'team',group_roster:'team',connect_service:'plug',manage_work:'calendar',project_tasks:'board',compact_context:'archive',read_skill:'puzzle',list_skills:'puzzle',companion_recall:'clock',more_tools:'plus',pharness:'gear'}
export function stepIcon(e){
 if(e?.type==='team_started'||e?.type==='team_finished')return 'team'
 if(e?.type==='egress_decision')return 'globe'
 if(e?.type==='command_started')return 'terminal'
 if(e?.type==='backup_saved')return 'archive'
 if(e?.type!=='tool_started')return 'alert'
 const n=String(e.data?.name??'')
 return STEP_ICONS[n]||(/^desktop_/.test(n)?'monitor':/^browser_/.test(n)?'globe':/^memory_/.test(n)?'brain':/^mcp__/.test(n)?'plug':'tools')
}
/** 把事件并成步骤：一步没成功时，原因写在那一步下面，不另起一行；派给其他助手的活单独成列，不混在这里。 */
export function stepsOf(events,textOf){
 const out=[]
 let openCmd=null
 for(const e of Array.isArray(events)?events:[]){
  if(!e||e.type==='team_started'||e.type==='team_finished'||/^review_/.test(e.type))continue
  // 沙箱标记挂在刚才那条命令上，不另起重复行；独立出现时才补一行。
  if(e.type==='command_started'){
   if(openCmd&&e.data?.program&&openCmd.text.trim()===t('run.do.run_command',{what:''}).trim())openCmd.text=t('run.do.run_command',{what:String(e.data.program)})
   if(e.data?.box){
    if(openCmd)openCmd.box=true
    else out.push({text:textOf?.(e)||(e.data?.program?t('run.do.run_command',{what:String(e.data.program)}):t('sandbox.label')),icon:'terminal',bad:false,note:'',box:true})
   }
   continue
  }
  if(e.type==='command_finished'){openCmd=null;continue}
  if(e.type==='backup_saved'){
   const id=e.data?.id!=null?String(e.data.id):''
   out.splice(openCmd?out.indexOf(openCmd):out.length,0,{kind:'backup',id,files:Number(e.data?.files)||0,text:t('sandbox.backupSaved'),icon:'archive',bad:false,note:''})
   continue
  }
  const text=textOf(e)
  if(e.type==='tool_result'||e.type==='tool_rejected')openCmd=null
  if(!text)continue
  const bad=(e.type==='tool_result'||e.type==='tool_rejected')&&!e.data?.ok,last=out.findLast(x=>x.kind!=='backup')
  if(bad&&last&&!last.note){last.note=text;last.bad=true}
  else{
   const item={text,icon:stepIcon(e),bad,note:''}
   out.push(item)
   if(e.type==='tool_started')openCmd=e.data?.name==='run_command'?item:null
  }
 }
 return out
}
const boxMark=s=>s.box?' <span class="sandbox-mark">'+escape(t('sandbox.label'))+'</span>':''
export const stepsHtml=steps=>'<ol class="steps">'+steps.map(s=>s.kind==='backup'
 ?'<li class="step-backup">'+icon(s.icon||'archive')+'<span>'+escape(t('sandbox.backupSaved'))+(s.id?' · <button type="button" class="link-btn" data-go="backupRestore" data-id="'+escape(s.id)+'" data-files="'+escape(s.files)+'">'+escape(t('sandbox.restore'))+'</button>':'')+'</span></li>'
 :'<li'+(s.bad?' class="bad"':'')+'>'+icon(s.icon)+'<span>'+escape(s.text)+boxMark(s)+(s.note?'<small>'+escape(s.note)+'</small>':'')+'</span></li>').join('')+'</ol>'
// ===== 一起做事的助手 =====
export const helperIcon=name=>brandIcon(brandOf(name)||String(name),name)
/** 每件派出去的活一条：谁在做、做什么、做完没有。同一位助手可以同时做几件。 */
export function crewOf(events){
 const out=[]
 for(const e of Array.isArray(events)?events:[]){
  const helper=String(e?.data?.helper??''),title=String(e?.data?.title??'')
  if(e?.type==='team_started')out.push({helper,title,state:'busy',ms:0})
  else if(e?.type==='team_finished'){
   const x=out.find(x=>x.state==='busy'&&x.helper===helper&&x.title===title)
   if(x){x.state=e.data.ok?'ok':'bad';x.ms=Number(e.data.ms)||0}
  }
 }
 return out
}
export function crewHtml(crew,{live=false}={}){
 if(!crew.length)return ''
 return '<ul class="crew">'+crew.map(x=>{
  const state=x.state==='busy'&&!live?'bad':x.state,word=t('crew.'+state)+(x.ms?' · '+durationText(x.ms):'')
  return '<li data-state="'+state+'" title="'+escape(x.helper+' · '+word)+'">'+helperIcon(x.helper)+'<span><b>'+escape(x.helper)+'</b>'+escape(x.title)+'</span><i role="status" aria-label="'+escape(word)+'">'+(state==='busy'?'':icon(state==='ok'?'check':'alert'))+'</i></li>'
 }).join('')+'</ul>'
}
// ===== 全托管的互审 =====
/** 每个送审的步骤一条：谁怎么看、最后放没放行。 */
export function reviewsOf(events){
 const out=[]
 for(const e of Array.isArray(events)?events:[]){
  const d=e?.data??{},last=out.at(-1)
  if(e?.type==='review_started')out.push({kind:String(d.kind??''),action:String(d.action??''),opinions:[],allow:null,why:'',reason:''})
  else if(!last)continue
  else if(e.type==='review_opinion'){const o={by:String(d.reviewer??''),allow:d.decision==='allow',reason:String(d.reason??'')},i=last.opinions.findIndex(x=>x.by===o.by);if(i<0)last.opinions.push(o);else last.opinions[i]=o}
  else if(e.type==='review_finished'){last.allow=d.allow===true;last.why=String(d.why??'');last.reason=String(d.reason??'')}
 }
 return out
}
export function reviewsHtml(list,{live=false}={}){
 if(!list.length)return ''
 return '<ul class="crew reviews">'+list.map(x=>{
  const state=x.allow===null?live?'busy':'bad':x.allow?'ok':'bad',what=x.kind==='edits'?t('review.edits'):x.action
  const word=t(state==='busy'?'review.busy':x.allow?'review.ok':x.why==='human'?'review.human':x.why==='no_reviewers'?'review.none':'review.denied')
  return '<li data-state="'+state+'"><details><summary>'+icon('lock')+'<span title="'+escape(what)+'"><b>'+escape(word)+'</b>'+escape(what)+'</span>'+x.opinions.map(o=>helperIcon(o.by)).join('')+'<i>'+(state==='busy'?'':icon(state==='ok'?'check':'alert'))+'</i></summary>'+
   x.opinions.map(o=>'<p>'+helperIcon(o.by)+'<span><b>'+escape(o.by)+' · '+escape(t(o.allow?'review.yes':'review.no'))+'</b>'+escape(o.reason)+'</span></p>').join('')+'</details></li>'
 }).join('')+'</ul>'
}
/** 在输入框里直接说“开启全托管”也行：只认整句话就是这个意思的。 */
export function managedCommand(text){
 const s=String(text??'').trim().replace(/[。！!.~]+$/,'')
 if(/^\/(?:managed|autopilot)(?:\s+on)?$/i.test(s)||/^(?:请|帮我|给我)?(?:开启|打开|启用|进入|切换到|开)(?:一下)?全(?:权)?托管(?:模式)?$/.test(s)||/^(?:please )?(?:turn on|enable|start) (?:the )?(?:fully )?managed(?: mode)?$/i.test(s))return 'on'
 if(/^\/(?:managed|autopilot)\s+off$/i.test(s)||/^(?:请|帮我|给我)?(?:关闭|关掉|退出|停止|取消)(?:一下)?全(?:权)?托管(?:模式)?$/.test(s)||/^(?:please )?(?:turn off|disable|stop|exit) (?:the )?(?:fully )?managed(?: mode)?$/i.test(s))return 'off'
 return ''
}
const ready=agents=>(agents??[]).filter(a=>a.id!=='api-auto'&&(!a.card?.block||a.card.block.code==='unsupported'))
/** 主 Agent 的新对话：先看到这台电脑上有哪些助手能一起做事，点一个就点名派给它。 */
export function crewStartHtml(agents,nameOf=x=>x){
 const list=ready(agents)
 return '<div class="starters crew-start"><h2>'+escape(t('crew.start'))+'</h2>'+(list.length?'<div>'+list.slice(0,14).map(a=>{const name=nameOf(a.label);return '<button type="button" data-go="crewPick" data-id="'+escape(name)+'" title="'+escape(t('crew.pickHint',{name}))+'">'+brandIcon(brandOf(a.id+' '+a.label)||a.id,name)+'<span>'+escape(name)+'</span></button>'}).join('')+'</div>':'')+'</div>'
}
/** 对话开始后收成标题旁的一排小图标。 */
export function crewStackHtml(agents,nameOf=x=>x){
 const list=ready(agents);if(!list.length)return ''
 const label=t('crew.ready',{names:list.map(a=>nameOf(a.label)).join(t('conn.sep'))})
 return '<button type="button" class="crew-stack" data-go="agents" title="'+escape(label)+'" aria-label="'+escape(label)+'">'+list.slice(0,6).map(a=>brandIcon(brandOf(a.id+' '+a.label)||a.id,nameOf(a.label))).join('')+(list.length>6?'<small>+'+(list.length-6)+'</small>':'')+'</button>'
}
export function durationText(ms){
 const s=Math.max(1,Math.round((Number(ms)||0)/1000))
 return s<60?t('time.secs',{n:s}):s<3600?t('time.mins',{n:Math.round(s/60)}):t('time.hours',{h:Math.floor(s/3600),m:Math.round(s%3600/60)})
}

// ===== 没有得到回答的那句话 =====
/** 最后一句是用户说的、后面只有失败提示时，返回它的编号；正在回答或已有回答返回 null。 */
export function unansweredId(messages){
 const list=Array.isArray(messages)?messages:[]
 for(let i=list.length-1;i>=0;i--){
  if(list[i]?.role==='error')continue
  return list[i]?.role==='user'?list[i].id:null
 }
 return null
}

// ===== 做出来的文件 =====
const KINDS=[[/\.(html?|xhtml)$/i,'page','globe'],[/\.(md|markdown)$/i,'doc','file'],[/\.(png|jpe?g|gif|webp|bmp|avif|ico|svg)$/i,'image','image'],[/\.pdf$/i,'pdf','book'],[/\.(pptx?|key|odp)$/i,'slides','presentation'],[/\.(xlsx?|csv|tsv|ods)$/i,'sheet','sheet'],[/\.(docx?|rtf|odt|txt)$/i,'doc','file'],[/\.(mp3|wav|m4a|flac|ogg)$/i,'audio','play'],[/\.(mp4|mov|webm|mkv)$/i,'video','play'],[/\.(zip|7z|gz|tar)$/i,'archive','archive']]
export function fileKind(path){const k=KINDS.find(([re])=>re.test(String(path??'')));return k?{kind:k[1],icon:k[2]}:{kind:'code',icon:'code'}}
/** 能直接看成品的：网页、Markdown、图片。 */
export const canPreview=path=>['page','image'].includes(fileKind(path).kind)||/\.(md|markdown)$/i.test(String(path??''))
/** 能直接看源码或原文的文字文件。 */
export const canRead=path=>canPreview(path)||fileKind(path).kind==='code'||/\.(txt|csv|tsv)$/i.test(String(path??''))
const nameOf=path=>String(path??'').split('/').pop()
const sizeText=n=>n<1024?n+' B':n<1048576?Math.round(n/1024)+' KB':(n/1048576).toFixed(1)+' MB'
const fileBtn=(act,run,path,cls,html,hint='')=>'<button type="button" class="'+cls+'" data-made="'+act+'" data-run="'+escape(run)+'" data-path="'+escape(path)+'"'+(hint?' title="'+escape(hint)+'" aria-label="'+escape(hint)+'"':'')+'>'+html+'</button>'
function fileCard(f,run,waiting){
 const k=fileKind(f.path)
 return '<div class="file-card">'+fileBtn('open',run,f.path,'file-main','<span class="bicon plain">'+icon(k.icon)+'</span><span><strong>'+escape(nameOf(f.path))+'</strong><small>'+escape(t('made.kind.'+k.kind)+' · '+(waiting?t('made.waiting'):sizeText(f.size)))+'</small></span>',f.path)+
  (!waiting?fileBtn('reveal',run,f.path,'icon',icon('folder'),t('made.reveal')):'')+'</div>'
}
/** 成品（网页、文档、图片等）做成卡片；改动的代码文件收成一行，点开再看。 */
export function madeHtml(made,run){
 const files=(made?.files||[]).filter(f=>f&&typeof f.path==='string')
 if(!files.length)return ''
 const show=files.filter(f=>fileKind(f.path).kind!=='code').slice(0,4),rest=files.filter(f=>!show.includes(f)),more=Math.max(0,(made.total||0)-files.length)
 return '<div class="made">'+(show.length?'<div class="file-cards">'+show.map(f=>fileCard(f,run,made.waiting===true)).join('')+'</div>':'')+
  (rest.length&&!made.waiting?'<details class="made-more"><summary>'+escape(t(show.length?'made.more':'made.changed',{count:rest.length+more}))+'</summary><ul>'+rest.map(f=>'<li>'+fileBtn('open',run,f.path,'link',icon(fileKind(f.path).icon)+escape(f.path))+'</li>').join('')+'</ul>'+(more?'<small>'+escape(t('made.hidden',{count:more}))+'</small>':'')+'</details>':'')+'</div>'
}
/** 已经写进文件夹的文件名，一个个都能点开。 */
export const fileNamesHtml=(files,run)=>files.map(f=>f.kind==='deleted'?escape(f.path):'<span class="file-ref" role="link" tabindex="0" data-made="open" data-run="'+escape(run)+'" data-path="'+escape(f.path)+'">'+escape(f.path)+'</span>').join(t('conn.sep'))
/** 右侧预览的外框；成品内容由调用方填进 [data-preview-body]。 */
export function previewHtml(view){
 const both=/\.(html?|md|markdown|svg)$/i.test(view.path),tab=(id)=>'<button type="button" role="tab" data-made="'+id+'" aria-selected="'+(view.tab===id)+'">'+escape(t('made.tab.'+id))+'</button>'
 return '<div class="pv-head"><strong title="'+escape(view.path)+'">'+escape(nameOf(view.path))+'</strong>'+(both?'<div class="pv-tabs" role="tablist">'+tab('result')+tab('source')+'</div>':'')+
  fileBtn('reload',view.run,view.path,'icon',icon('refresh'),t('made.reload'))+fileBtn('launch',view.run,view.path,'icon',icon('external'),t('made.launch'))+fileBtn('reveal',view.run,view.path,'icon',icon('folder'),t('made.reveal'))+'</div>'+
  (view.outside&&!view.external&&view.tab==='result'?'<div class="pv-note"><span>'+escape(t('made.outside'))+'</span>'+fileBtn('external',view.run,view.path,'small',escape(t('made.allowOutside')))+'</div>':'')+
  '<div class="pv-body" data-preview-body></div>'
}
/** 网页里有没有要从别处加载的脚本、样式、图片或字体。 */
export const usesOutside=html=>/<(?:script|link|img)\b[^>]*\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html)||/(?:@import\s+(?:url\()?|url\()\s*["']?(?:https?:)?\/\//i.test(html)

// ===== 新对话的点子 =====
/** view 还没到时先占好位置，卡片出来不会把输入框顶走。 */
export function startersHtml(view){
 const items=view?.items??[]
 return '<div class="starters"><h2>'+escape(t('chat.emptyLog'))+'</h2><div class="idea-grid">'+
  (items.length?items.map((x,i)=>'<button type="button" class="idea" data-go="starter" data-id="'+i+'" title="'+escape(x.prompt)+'"><strong><span>'+escape(x.title)+'</span>'+(x.news?'<i>'+escape(t('start.news'))+'</i>':'')+'</strong><small>'+escape(x.prompt)+'</small></button>').join('')
   :'<span class="idea ghost" aria-hidden="true"></span>'.repeat(4))+'</div>'+
  (items.length?'<button type="button" class="idea-more" data-go="ideasMore"'+(view.busy?' aria-disabled="true"':'')+'>'+icon('refresh')+escape(t(view.busy?'start.thinking':'start.more'))+'</button>':'')+'</div>'
}

// ===== 对话列表按时间分组 =====
/** 固定的在最前，其余按最后更新的日子分：今天、最近 7 天、更早。 */
export function groupChats(chats,now=Date.now()){
 const day=new Date(now);day.setHours(0,0,0,0)
 const from=day.getTime(),week=from-6*86400000,g={pinned:[],today:[],week:[],older:[]}
 for(const c of chats)g[c.pin?'pinned':c.updated>=from?'today':c.updated>=week?'week':'older'].push(c)
 return Object.entries(g).filter(([,list])=>list.length)
}

// ===== 引用一段话接着问 =====
export const QUOTE_MAX=2000
export function quoteText(quote,text){
 const q=String(quote??'').trim().slice(0,QUOTE_MAX);if(!q)return text
 return q.split('\n').map(l=>'> '+l).join('\n')+'\n\n'+text
}
/** 用户消息开头的引用拆出来单独显示，正文照旧。 */
export function splitQuote(body){
 const lines=String(body??'').split('\n');let i=0
 while(i<lines.length&&/^> ?/.test(lines[i]))i++
 if(!i||lines[i]!=='')return {quote:'',text:String(body??'')}
 return {quote:lines.slice(0,i).map(l=>l.replace(/^> ?/,'')).join('\n'),text:lines.slice(i+1).join('\n')}
}

// 旧版本把文字文件的内容放在正文后面，界面上收成一行。
const FILE_BLOCK=/\n\n<<<file (.+)\n([\s\S]*?)\nfile>>>/g
// 附加的文件和文件夹只记路径，助手自己去读。
const PATH_BLOCK=/\n*<<<path (folder|file) ([^\r\n]+)\npath>>>/g
export const pathText=({path,dir})=>'\n\n<<<path '+(dir?'folder':'file')+' '+path+'\npath>>>'
export const baseName=path=>String(path??'').split(/[\\/]/).filter(Boolean).pop()??''
export function splitFiles(body){
 const files=[],paths=[],text=String(body??'').replace(FILE_BLOCK,(all,name,content)=>{files.push({name,content});return ''}).replace(PATH_BLOCK,(all,kind,path)=>{paths.push({path,dir:kind==='folder'});return ''})
 return {text,files,paths}
}
/** 用户说的话：引用、正文、附带的文件分开显示。 */
export function userBodyHtml(body){
 const {quote,text:rest}=splitQuote(body),{text,files,paths}=splitFiles(rest)
 return (quote?'<blockquote class="quoted">'+escape(quote)+'</blockquote>':'')+escape(text)+files.map(f=>'<details class="sent-file"><summary>'+icon('file')+escape(f.name)+'</summary><pre>'+escape(f.content)+'</pre></details>').join('')+
  (paths.length?'<div class="attaches">'+paths.map(p=>'<span class="attach file-ref" role="link" tabindex="0" data-made="open" data-run="" data-path="'+escape(p.path)+'"'+(p.dir?' data-dir="1"':'')+'>'+icon(p.dir?'folder':fileKind(p.path).icon)+'<span title="'+escape(p.path)+'">'+escape(baseName(p.path))+'</span></span>').join('')+'</div>':'')
}
export const quoteChipHtml=q=>q?'<div class="quote-chip">'+icon('quote')+'<span>'+escape(q)+'</span><button type="button" data-go="quoteDrop" title="'+escape(t('attach.remove'))+'" aria-label="'+escape(t('attach.remove'))+'">'+icon('close')+'</button></div>':''
export const selectBarHtml=()=>'<button type="button" data-go="quoteUse">'+icon('quote')+escape(t('quote.use'))+'</button><button type="button" data-go="quoteAside">'+icon('chat')+escape(t('quote.aside'))+'</button>'

// ===== 长对话的小目录 =====
export const TOC_MIN=4
export function tocItems(messages){
 return (messages||[]).filter(m=>m?.role==='user').map(m=>({id:m.id,text:splitFiles(splitQuote(m.body).text).text.replace(/\s+/g,' ').trim().slice(0,60)})).filter(x=>x.text)
}
export const tocHtml=items=>items.length<TOC_MIN?'':'<nav class="toc" aria-label="'+escape(t('chat.toc'))+'"><ol>'+items.map(x=>'<li><button type="button" data-go="tocGo" data-id="'+escape(x.id)+'"><i></i><span>'+escape(x.text)+'</span></button></li>').join('')+'</ol></nav>'

// ===== 图片附件 =====
export const IMAGE_TYPES=['image/png','image/jpeg','image/webp','image/gif']
export const IMAGE_LIMIT=4,IMAGE_BYTES=2*1024*1024
// Ctrl+K：上面是常用操作，下面是对话。
export const PALETTE=[['newStandalone','plus'],['newProject','folder'],['companion','spark'],['connectors','plug'],['settings','gear'],['conversations','chat'],['projects','folder'],['ops','board']]
export function paletteHtml(query='',name='Aevra'){
 const label=id=>t('cmdk.'+id,{name}),q=String(query).trim().toLowerCase(),hit=PALETTE.filter(([id])=>!q||(label(id)+' '+id).toLowerCase().includes(q))
 return hit.length?'<div class="cmdk">'+hit.map(([id,ico])=>'<button type="button" class="search-item cmdk-item" data-go="cmdk" data-id="'+id+'">'+icon(ico)+'<span>'+escape(label(id))+'</span></button>').join('')+'</div>':''
}
export const attachmentsHtml=list=>list.map((x,i)=>'<span class="attach">'+(x.data?'<img alt="" src="data:'+escape(x.mime)+';base64,'+escape(x.data)+'">':icon(x.dir?'folder':fileKind(x.name).icon))+'<span title="'+escape(x.path||x.name)+'"'+(x.path?' class="file-ref" role="link" tabindex="0" data-made="open" data-run="" data-path="'+escape(x.path)+'"'+(x.dir?' data-dir="1"':''):'')+'>'+escape(x.name)+'</span><button type="button" data-go="attachRemove" data-id="'+i+'" title="'+escape(t('attach.remove'))+'" aria-label="'+escape(t('attach.remove'))+'">'+icon('close')+'</button></span>').join('')
