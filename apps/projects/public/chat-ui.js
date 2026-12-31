// 对话主界面用到的纯函数：步骤、文件卡片、常用开头、列表分组、引用与目录。
// 这里不碰页面状态，也不发请求，只把数据变成 HTML 或文字。
import {t} from './i18n.js'
import {icon} from './icons.js'

const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))

// ===== 工作步骤 =====
const STEP_ICONS={read_file:'file',list_files:'folder',search_files:'search',search_notes:'search',web_search:'globe',open_page:'globe',show_page:'globe',write_file:'filePlus',edit_file:'fileEdit',move_file:'file',delete_file:'trash',run_command:'terminal',todo_write:'list2',delegate_tasks:'team',group_start:'team',group_roster:'team',connect_service:'plug',manage_work:'calendar',project_tasks:'board',compact_context:'archive',read_skill:'puzzle',list_skills:'puzzle',companion_recall:'clock',pharness:'gear'}
export function stepIcon(e){
 if(e?.type==='team_started'||e?.type==='team_finished')return 'team'
 if(e?.type==='egress_decision')return 'globe'
 if(e?.type!=='tool_started')return 'alert'
 const n=String(e.data?.name??'')
 return STEP_ICONS[n]||(/^desktop_/.test(n)?'monitor':/^browser_/.test(n)?'globe':/^memory_/.test(n)?'brain':/^mcp__/.test(n)?'plug':'tools')
}
/** 把事件并成步骤：一步没成功时，原因写在那一步下面，不另起一行。 */
export function stepsOf(events,textOf){
 const out=[]
 for(const e of Array.isArray(events)?events:[]){
  const text=textOf(e);if(!text)continue
  const bad=(e.type==='tool_result'||e.type==='tool_rejected')&&!e.data?.ok,last=out.at(-1)
  if(bad&&last&&!last.note){last.note=text;last.bad=true}
  else out.push({text,icon:stepIcon(e),bad,note:''})
 }
 return out
}
export const stepsHtml=steps=>'<ol class="steps">'+steps.map(s=>'<li'+(s.bad?' class="bad"':'')+'>'+icon(s.icon)+'<span>'+escape(s.text)+(s.note?'<small>'+escape(s.note)+'</small>':'')+'</span></li>').join('')+'</ol>'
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
 const k=fileKind(f.path),open=canRead(f.path)
 return '<div class="file-card">'+fileBtn(open?'open':'reveal',run,f.path,'file-main','<span class="bicon plain">'+icon(k.icon)+'</span><span><strong>'+escape(nameOf(f.path))+'</strong><small>'+escape(t('made.kind.'+k.kind)+' · '+(waiting?t('made.waiting'):sizeText(f.size)))+'</small></span>',f.path)+
  (open&&!waiting?fileBtn('reveal',run,f.path,'icon',icon('folder'),t('made.reveal')):'')+'</div>'
}
/** 成品（网页、文档、图片等）做成卡片；改动的代码文件收成一行，点开再看。 */
export function madeHtml(made,run){
 const files=(made?.files||[]).filter(f=>f&&typeof f.path==='string')
 if(!files.length)return ''
 const show=files.filter(f=>fileKind(f.path).kind!=='code').slice(0,4),rest=files.filter(f=>!show.includes(f)),more=Math.max(0,(made.total||0)-files.length)
 return '<div class="made">'+(show.length?'<div class="file-cards">'+show.map(f=>fileCard(f,run,made.waiting===true)).join('')+'</div>':'')+
  (rest.length&&!made.waiting?'<details class="made-more"><summary>'+escape(t(show.length?'made.more':'made.changed',{count:rest.length+more}))+'</summary><ul>'+rest.map(f=>'<li>'+fileBtn(canRead(f.path)?'open':'reveal',run,f.path,'link',icon(fileKind(f.path).icon)+escape(f.path))+'</li>').join('')+'</ul>'+(more?'<small>'+escape(t('made.hidden',{count:more}))+'</small>':'')+'</details>':'')+'</div>'
}
/** 右侧预览的外框；成品内容由调用方填进 [data-preview-body]。 */
export function previewHtml(view){
 const both=/\.(html?|md|markdown|svg)$/i.test(view.path),tab=(id)=>'<button type="button" role="tab" data-made="'+id+'" aria-selected="'+(view.tab===id)+'">'+escape(t('made.tab.'+id))+'</button>'
 return '<div class="pv-head"><strong title="'+escape(view.path)+'">'+escape(nameOf(view.path))+'</strong>'+(both?'<div class="pv-tabs" role="tablist">'+tab('result')+tab('source')+'</div>':'')+
  fileBtn('reload',view.run,view.path,'icon',icon('refresh'),t('made.reload'))+fileBtn('reveal',view.run,view.path,'icon',icon('folder'),t('made.reveal'))+'</div>'+
  (view.outside&&!view.external&&view.tab==='result'?'<div class="pv-note"><span>'+escape(t('made.outside'))+'</span>'+fileBtn('external',view.run,view.path,'small',escape(t('made.allowOutside')))+'</div>':'')+
  '<div class="pv-body" data-preview-body></div>'
}
/** 网页里有没有要从别处加载的脚本、样式、图片或字体。 */
export const usesOutside=html=>/<(?:script|link|img)\b[^>]*\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html)||/(?:@import\s+(?:url\()?|url\()\s*["']?(?:https?:)?\/\//i.test(html)

// ===== 新对话的常用开头 =====
export const STARTERS=[['page','palette'],['research','search'],['data','sheet'],['write','pen']]
export const startersHtml=()=>'<div class="starters"><h2>'+escape(t('chat.emptyLog'))+'</h2><div>'+STARTERS.map(([id,ico])=>'<button type="button" data-go="starter" data-id="'+id+'">'+icon(ico)+'<span>'+escape(t('start.'+id))+'</span></button>').join('')+'</div></div>'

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

// 拖进来的文字文件放在正文后面一起发出去，界面上收成一行。
export const TEXT_FILE_MAX=12000
const FILE_BLOCK=/\n\n<<<file (.+)\n([\s\S]*?)\nfile>>>/g
export const fileText=(name,content)=>'\n\n<<<file '+String(name).replace(/[\r\n<>]/g,' ').slice(0,200)+'\n'+String(content).replaceAll('\nfile>>>','\nfile>> >')+'\nfile>>>'
export function splitFiles(body){
 const files=[],text=String(body??'').replace(FILE_BLOCK,(all,name,content)=>{files.push({name,content});return ''})
 return {text,files}
}
/** 用户说的话：引用、正文、附带的文件分开显示。 */
export function userBodyHtml(body){
 const {quote,text:rest}=splitQuote(body),{text,files}=splitFiles(rest)
 return (quote?'<blockquote class="quoted">'+escape(quote)+'</blockquote>':'')+escape(text)+files.map(f=>'<details class="sent-file"><summary>'+icon('file')+escape(f.name)+'</summary><pre>'+escape(f.content)+'</pre></details>').join('')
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
export function paletteHtml(query=''){
 const q=String(query).trim().toLowerCase(),hit=PALETTE.filter(([id])=>!q||(t('cmdk.'+id)+' '+id).toLowerCase().includes(q))
 return hit.length?'<div class="cmdk">'+hit.map(([id,ico])=>'<button type="button" class="search-item cmdk-item" data-go="cmdk" data-id="'+id+'">'+icon(ico)+'<span>'+escape(t('cmdk.'+id))+'</span></button>').join('')+'</div>':''
}
export const attachmentsHtml=list=>list.map((x,i)=>'<span class="attach">'+(x.data?'<img alt="" src="data:'+escape(x.mime)+';base64,'+escape(x.data)+'">':icon('file'))+'<span title="'+escape(x.name)+'">'+escape(x.name)+'</span><button type="button" data-go="attachRemove" data-id="'+i+'" title="'+escape(t('attach.remove'))+'" aria-label="'+escape(t('attach.remove'))+'">'+icon('close')+'</button></span>').join('')
