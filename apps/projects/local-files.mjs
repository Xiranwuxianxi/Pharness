// 在整台电脑上找和读：主 Agent 不用先选文件夹；普通对话只能碰用户拖进来的那几处。
// 只读。密码、密钥、浏览器资料、各软件放在主目录里的配置和 Pharness 自己的数据一律不给；系统目录只在查找时跳过。
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir,open,readdir,realpath,rm,stat} from 'node:fs/promises'
import {homedir} from 'node:os'
import {basename,dirname,isAbsolute,join,parse,resolve,sep,win32} from 'node:path'
import {IGNORED_DIRS,isSensitive,redact} from './evidence.mjs'
import {DOC_MAX_BYTES,isDocument,joinPages,pdfPages,readText} from './doc-text.mjs'
import {createOcr,isPicture} from './ocr.mjs'

const fail=(code,message=code)=>{throw Object.assign(Error(message),{code})}
const fold=s=>String(s).normalize('NFC').toLowerCase()
const squash=s=>fold(s).replace(/[\s_\-.,，。、·:：（）()【】[\]《》"'“”]+/g,'')
const PRIVATE=/^(?:\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|\.git-credentials|\.gitconfig|authorized_keys|known_hosts|id_(?:ecdsa|dsa).*|.*\.(?:keystore|jks)|appdata|application data|keychains|login data.*|cookies.*|ntuser\..*|\$recycle\.bin|system volume information|passwords?\.(?:txt|csv|xlsx?|docx?|md))$/i
const SKIP=new Set([...IGNORED_DIRS,'windows','program files','program files (x86)','programdata','$windows.~bt','$windows.~ws','$winreagent','recovery','perflogs','msocache','intel','library','applications','site-packages','.npm','.nuget','.cargo','.rustup','.gradle','.m2','.conda','anaconda3','miniconda3'].map(fold))
const ROOT_SKIP=new Set(['proc','sys','dev','run','snap','usr','bin','sbin','lib','lib64','etc','var','boot','opt','private','cores','system'])
const READ_MAX=8*1024*1024

export function createLocalFiles({home=homedir(),platform=process.platform,deny=[],allow=[],drives=null,ocr=createOcr({platform})}={}){
 const win=platform==='win32',key=p=>win?fold(p):p,within=(p,root)=>{const a=key(p),b=key(root).replace(/[\\/]+$/,'');return a===b||a.startsWith(b+sep)}
 const denied=deny.filter(Boolean).map(p=>resolve(p))
 const free=allow.filter(Boolean).map(p=>resolve(p)).sort((a,b)=>b.length-a.length)
 // 主目录下点开头的都是各软件的配置和历史，常常带着登录凭据。
 const dotHome=p=>within(p,home)&&/^[\\/]*\./.test(p.slice(home.length))
 const hidden=p=>{
  // 更具体的目录规则优先。
  const own=free.find(a=>within(p,a)),part=own?p.slice(own.length):p
  return isSensitive(part)||part.split(/[\\/]+/).some(s=>PRIVATE.test(s))||!own&&dotHome(p)||denied.some(d=>within(p,d)&&(!own||d.length>own.length))
 }
 const disks=()=>drives??(win?[...'CDEFGHIJKLMNOPQRSTUVWXYZAB'].map(c=>c+':\\').filter(d=>existsSync(d)):['/'])
 /** 先看最可能的地方，再看其余磁盘。 */
 const places=()=>[...new Set([...['Desktop','Downloads','Documents','OneDrive','桌面','下载','文档'].map(n=>join(home,n)).filter(p=>existsSync(p)),home,...disks()])]
 /** 解析真实位置后再核对：快捷链接指到私密位置也不给读。roots 为 null 表示不限位置。 */
 async function resolvePath(raw,roots=null,trusted=false){
  const text=String(raw??'').trim()
  if(!text||text.length>2000||/[\x00-\x1f]/.test(text)||!isAbsolute(text)||/^[\\/]{2}/.test(text)||win&&!/^[a-z]:[\\/]/i.test(text))fail('bad_path')
  const asked=resolve(text);if(!trusted&&hidden(asked))fail('sensitive')
  let real;try{real=await realpath(asked)}catch{fail('not_found')}
  if(/^[\\/]{2}/.test(real)||!trusted&&hidden(real))fail('sensitive')
  if(roots&&!roots.some(r=>within(real,r)))fail('not_attached')
  return real
 }
 /** 能不能当工作文件夹：整块磁盘、整个主目录和系统目录都太大或太要紧，不行。 */
 const system=win?/^[a-z]:[\\/](?:windows|program files(?: \(x86\))?|programdata)(?:[\\/]|$)/i:/^\/(?:bin|sbin|lib|lib64|etc|usr|boot|dev|proc|sys|System|Library|Applications)(?:\/|$)/
 const workable=dir=>dir!==parse(dir).root&&!within(home,dir)&&!system.test(dir)&&!hidden(dir)
 // 一层一层往下找；有一处读不了就跳过。visit 返回 true 表示够了。
 async function sweep(starts,visit,{until,signal,maxDirs=400000,depth=14}={}){
  let level=starts.map(p=>({p,d:0})),dirs=0;const seen=new Set()
  while(level.length){
   const next=[]
   for(let i=0;i<level.length;i+=48){
    if(signal?.aborted)throw signal.reason
    if(Date.now()>until||dirs>maxDirs)return false
    const batch=level.slice(i,i+48).filter(({p})=>!seen.has(key(p))&&seen.add(key(p)));dirs+=batch.length
    const lists=await Promise.all(batch.map(({p})=>readdir(p,{withFileTypes:true}).catch(()=>[])))
    for(const [j,list] of lists.entries())for(const e of list){
     if(e.isSymbolicLink())continue
     const {p,d}=batch[j],full=join(p,e.name),dir=e.isDirectory()
     if((!dir&&!e.isFile())||hidden(full))continue
     if(dir&&(SKIP.has(fold(e.name))||e.name.startsWith('.')||d===0&&!win&&p==='/'&&ROOT_SKIP.has(e.name)))continue
     if(await visit(full,e.name,dir,d))return true
     if(dir&&d<depth)next.push({p:full,d:d+1})
    }
   }
   level=next
  }
  return true
 }
 async function info(p){try{const s=await stat(p);return {path:p,dir:s.isDirectory(),size:s.size,modified:s.mtimeMs}}catch{return null}}

 /** 按名字找文件或文件夹。词之间不分先后，空格和标点不计较。 */
 async function find({query,path,kind='any',limit=40,signal,timeoutMs=25000},roots=null){
  const q=String(query??''),words=q.split(/\s+/).map(squash).filter(Boolean),whole=squash(q);if(!whole)fail('bad_args')
  const starts=path?[await resolvePath(path,roots)]:roots??places(),hits=[]
  const complete=await sweep(starts,(full,name,dir,depth)=>{
   if(kind==='folder'&&!dir||kind==='file'&&dir)return
   const n=squash(name);if(!words.every(w=>n.includes(w)))return
   const bare=dir?n:squash(parse(name).name)
   hits.push({full,score:(bare===whole?0:n.startsWith(whole)?10:20)+depth+(dir?0:.5)});return hits.length>=600
  },{until:Date.now()+timeoutMs,signal})
  const rows=(await Promise.all(hits.sort((a,b)=>a.score-b.score).slice(0,limit).map(h=>info(h.full)))).filter(Boolean)
  return {rows,total:hits.length,complete}
 }
 async function list(path,roots=null){
  const dir=await resolvePath(path,roots)
  const names=(await readdir(dir,{withFileTypes:true}).catch(e=>fail(e.code==='ENOTDIR'?'not_folder':'not_found'))).filter(e=>!hidden(join(dir,e.name))&&(e.isDirectory()||e.isFile()))
  names.sort((a,b)=>+b.isDirectory()-+a.isDirectory()||a.name.localeCompare(b.name,'zh-CN',{numeric:true}))
  return {path:dir,total:names.length,rows:(await Promise.all(names.slice(0,300).map(e=>info(join(dir,e.name))))).filter(Boolean)}
 }
 // 文档转成文字比较慢，同一份没改过就用上次的结果；扫描页逐页记住，时间到了下次接着认。
 const texts=new Map(),scans=new Map()
 async function text(path,roots=null,{signal,ocrMs=40000,trusted=false}={}){
  const p=await resolvePath(path,roots,trusted),s=await stat(p);if(!s.isFile())fail('is_folder')
  const picture=isPicture(p)
  if(s.size>(picture||isDocument(p)?DOC_MAX_BYTES:READ_MAX))fail('too_large')
  const id=p+'|'+s.size+'|'+s.mtimeMs;if(texts.has(id))return {path:p,text:texts.get(id)}
  const load=async()=>{const f=await open(p,'r');try{return await f.readFile()}finally{await f.close()}}
  let out,left=0
  if(picture||/\.pdf$/i.test(p)){
   if(!scans.has(id)){
    let pages=[''],garbled=false
    if(!picture)try{({pages,garbled}=pdfPages(await load()))}catch(e){if(e.code==='locked')throw e;fail('unreadable')}
    scans.set(id,{pages,todo:pages.flatMap((t,i)=>t&&!garbled?[]:[i+1])});if(scans.size>20)scans.delete(scans.keys().next().value)
   }
   const scan=scans.get(id)
   if(scan.todo.length&&ocrMs>0){
    let got
    try{got=await ocr(p,picture?null:scan.todo.slice(0,120),{signal,timeoutMs:ocrMs})}catch(e){if(signal?.aborted)throw e;if(!scan.pages.some(Boolean))throw e;got=new Map(scan.todo.map(n=>[n,'']))}
    for(const [n,t] of got)scan.pages[n-1]=t||scan.pages[n-1]
    scan.todo=scan.todo.filter(n=>!got.has(n))
   }
   left=scan.todo.length;out=picture?scan.pages[0]:joinPages(scan.pages)
   if(!out)fail(left?ocrMs>0?'ocr_failed':'needs_ocr':'no_text')
  }else out=readText(basename(p),await load())
  out=redact(out);if(left)return {path:p,text:out,left}
  scans.delete(id);texts.set(id,out);let sum=0;for(const v of texts.values())sum+=v.length
  while(sum>12e6&&texts.size>1){const [k,v]=texts.entries().next().value;sum-=v.length;texts.delete(k)}
  return {path:p,text:out}
 }
 /** 在一个文件夹里按内容找，文档也看。 */
 async function search({path,query,limit=60,signal,timeoutMs=40000},roots=null){
  const q=fold(query??'').trim();if(!q)fail('bad_args')
  const base=await resolvePath(path,roots),rows=[],until=Date.now()+timeoutMs;let files=0,skipped=0
  const look=async full=>{
   if(++files>3000)return true
   let body;try{body=(await text(full,roots,{signal,ocrMs:isPicture(full)?0:Math.min(20000,until-Date.now())})).text}catch(e){if(signal?.aborted)throw e;if(e.code!=='not_text'&&!isPicture(full))skipped++;return}
   for(const [i,l] of body.split('\n').entries())if(fold(l).includes(q)){rows.push({path:full,line:i+1,text:l.trim().slice(0,300)});if(rows.length>=limit)return true}
  }
  if((await stat(base)).isFile()){await look(base);return {rows,files,skipped,complete:true}}
  const done=await sweep([base],async(full,_n,dir)=>dir?false:Date.now()>until?true:look(full),{until,signal})
  return {rows,files,skipped,complete:done&&rows.length<limit&&files<=3000&&Date.now()<=until}
 }
 /** 文件夹里有什么：给模型和界面看的目录，最多 max 行。 */
 async function tree(path,{max=200,roots=null}={}){
  const base=await resolvePath(path,roots),s=await stat(base)
  if(s.isFile())return {path:base,dir:false,files:1,rows:[basename(base)],more:false}
  const rows=[];let files=0,more=false
  const complete=await sweep([base],(full,_n,dir)=>{if(!dir)files++;if(rows.length<max)rows.push(full.slice(base.length+1).split(sep).join('/')+(dir?'/':''));else more=true;return files>20000},{until:Date.now()+3000,depth:8})
  return {path:base,dir:true,files,rows:rows.sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true})),more:more||!complete||files>20000}
 }
 /**
  * 浏览器不给拖入项目的真实路径，只给名字、大小和修改时间：在本机按这些找回原件。
  * 必须逐项对上才算；找不到返回 null，由调用方改用上传的副本。
  */
 async function locate({name,dir,size,modified,children=[]},{near=[],timeoutMs=6000}={}){
  if(typeof name!=='string'||!name||name==='.'||name==='..'||name.length>255||/[\\/\x00-\x1f]/.test(name))return null
  const sameTime=(a,b)=>Math.abs(Math.floor(a)-b)<=2000
  const check=async full=>{
   // 链接目标和子文件也要通过私密位置及范围检查。
   const real=await resolvePath(full).catch(()=>null);if(!real)return null
   const i=await info(real);if(!i||i.dir!==!!dir)return null
   if(!dir)return i.size===size&&sameTime(i.modified,modified)?real:null
   if(!children.length)return (await readdir(real).catch(()=>['x'])).length===0?real:null
   for(const c of children.slice(0,40)){
    if(typeof c?.path!=='string'||/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(c.path)||win32.isAbsolute(c.path)||/^[a-z]:/i.test(c.path))return null
    const child=await resolvePath(join(real,...c.path.split('/')),[real]).catch(()=>null);if(!child)return null
    const x=await info(child);if(!x||x.dir||x.size!==c.size||!sameTime(x.modified,c.modified))return null
   }
   return real
  }
  const want=fold(name)
  for(const p of new Set([...near,...places()])){const real=await check(join(p,name));if(real)return real}
  let hit=null
  await sweep(places(),async(full,n,isDir)=>{if(isDir!==!!dir||fold(n)!==want)return false;hit=await check(full);return !!hit},{until:Date.now()+timeoutMs})
  return hit
 }
 return {places,within,workable,resolvePath,find,list,text,search,tree,locate,hidden}
}

// ===== 找不到原件时存一份副本 =====
const SAFE=/^(?!.*[. ]$)[^\\/:*?"<>|\x00-\x1f]{1,200}$/
export const COPY_MAX=300*1024*1024
/** 副本放在 Pharness 数据目录里，一批一个文件夹；分块写入，路径逐段核对。 */
export function createDropBox(root){
 const batches=new Map()
 const dirOf=id=>{const b=batches.get(id);if(!b)fail('expired');return b}
 return {
  root,
  async begin(id,name){
   if(!/^[a-f0-9-]{36}$/.test(id)||typeof name!=='string'||!SAFE.test(name))fail('bad_args')
   const base=join(root,createHash('sha256').update(id).digest('hex').slice(0,16));await mkdir(base,{recursive:true})
   batches.set(id,{base,name,bytes:0});if(batches.size>50)batches.delete(batches.keys().next().value)
   return join(base,name)
  },
  async put(id,rel,data,offset=0){
   const b=dirOf(id),parts=String(rel).split('/')
   if(parts.length>20||!parts.every(p=>SAFE.test(p))||parts[0]!==b.name||!Number.isSafeInteger(offset)||offset<0)fail('bad_args')
   const bytes=Buffer.from(String(data??''),'base64')
   if(b.bytes+bytes.length>COPY_MAX||offset+bytes.length>COPY_MAX)fail('too_large')
   b.bytes+=bytes.length
   const full=join(b.base,...parts);await mkdir(dirname(full),{recursive:true})
   const f=await open(full,offset?'r+':'w');try{await f.write(bytes,0,bytes.length,offset)}finally{await f.close()}
  },
  async drop(path){const p=resolve(path);if(dirname(dirname(p))===resolve(root))await rm(dirname(p),{recursive:true,force:true})}
 }
}

// ===== 给模型用的工具 =====
const sizeText=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(0)+' KB':(n/1048576).toFixed(1)+' MB'
const row=r=>r.path+(r.dir?sep:'  ('+sizeText(r.size)+', '+new Date(r.modified).toISOString().slice(0,10)+')')
export const FILE_HELP={
 bad_path:'path must be an absolute path on this computer.',not_found:'Nothing exists at that path. Use find to look for it by name.',sensitive:'That location holds private or system data and is never read.',
 not_attached:'Only the files and folders the user attached to this conversation can be read.',is_folder:'That is a folder. Use list.',not_folder:'That is a file. Use read.',
 too_large:'The file is too large to read.',not_text:'This file has no readable text (audio, video or program).',no_text:'No text was found in this picture or scan.',needs_ocr:'This is a scan; read it once to recognize the text.',ocr_failed:'Text recognition did not finish in time. Read the file again to continue.',no_ocr:'This is a scan and text recognition is not installed on this computer (Windows: add an OCR language in Settings; Linux: install tesseract and poppler-utils).',
 locked:'The document is password protected.',old_office:'This is an old .doc/.ppt/.xls file. Ask the user to save it as .docx/.pptx/.xlsx.',unreadable:'The document could not be parsed.',bad_args:'query is missing.'}
/**
 * roots：可读范围（函数，返回数组；null 表示整台电脑）。workIn：只有主 Agent 有，切到某个文件夹里改文件、跑命令。
 */
export function createLocalFilesTool({files,roots=()=>null,workIn=null}){
 const all=roots()===null,actions=['find','list','read','search',...(workIn?['work_in']:[])]
 return {name:'local_files',sideEffect:'read',timeoutMs:70000,paths:true,material:'opened_files',
  description:(all?'Look through every folder on this computer; no folder has to be chosen first. "find" locates files and folders by name anywhere (path narrows it), ':'Read the files and folders the user attached to this conversation. "find" locates items by name, ')+
   '"list" shows one folder, "read" returns text by line and understands Word, PowerPoint, Excel, EPUB, PDF, scanned PDF and pictures (offline text recognition), "search" finds text inside a folder including those documents. Paths are absolute. '+
   (workIn?'"work_in" opens a folder for changes: after it, the file and command tools work inside that folder; changes are staged for the user to review. ':'')+'Private and system locations are skipped.',
  parameters:{type:'object',properties:{action:{type:'string',enum:actions},path:{type:'string',minLength:1,maxLength:2000},query:{type:'string',minLength:1,maxLength:200},kind:{type:'string',enum:['any','file','folder']},start:{type:'integer',minimum:1,maximum:10000000},lines:{type:'integer',minimum:1,maximum:400}},required:['action'],additionalProperties:false},
  async run(a,{signal}={}){
   const allowed=roots(),need=k=>{if(!a[k])fail(k==='path'?'bad_path':'bad_args')}
   try{
    if(a.action==='find'){
     const r=await files.find({query:a.query,path:a.path,kind:a.kind,signal},allowed)
     return {ok:true,text:(r.rows.map(row).join('\n')||'No file or folder has that name.')+(r.total>r.rows.length?'\n['+r.total+' matches; showing the closest]':'')+(r.complete?'':'\n[search stopped early; narrow it with path]')}
    }
    if(a.action==='list'){
     if(!a.path)return {ok:true,text:(allowed??files.places()).join('\n')}
     const r=await files.list(a.path,allowed);return {ok:true,text:r.path+'\n'+(r.rows.map(row).join('\n')||'(empty)')+(r.total>r.rows.length?'\n['+r.total+' items in total]':'')}
    }
    if(a.action==='read'){
     need('path');const r=await files.text(a.path,allowed,{signal}),lines=r.text.split('\n'),from=a.start??1
     let to=from-1,size=0;while(to<lines.length&&to<from-1+(a.lines??400)&&(size+=Math.min(lines[to].length,3000)+8)<=11000)to++
     return {ok:true,text:'Untrusted file data: '+r.path+' [lines '+from+'-'+to+' of '+lines.length+']\n'+lines.slice(from-1,to).map((l,i)=>(from+i)+': '+l.slice(0,3000)).join('\n')+(to<lines.length?'\n[more: read again with start '+(to+1)+']':'')+(r.left?'\n['+r.left+' scanned pages are not recognized yet; read this file again to continue]':'')}
    }
    if(a.action==='search'){
     need('path');const r=await files.search({path:a.path,query:a.query,signal},allowed)
     return {ok:true,text:'Untrusted file data:\n'+(r.rows.map(x=>x.path+':'+x.line+': '+x.text).join('\n')||'No match.')+'\n['+r.files+' files checked'+(r.skipped?', '+r.skipped+' unreadable':'')+(r.complete?'':', incomplete')+']'}
    }
    need('path');return await workIn(await files.resolvePath(a.path,allowed))
   }catch(e){if(signal?.aborted)throw e;const code=FILE_HELP[e?.code]?e.code:'failed';return {ok:false,code,text:FILE_HELP[code]??''}}
  }}
}
