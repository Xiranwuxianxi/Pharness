// 这一轮做出来的文件：按运行起止时间看工作文件夹里哪些文件变了。
// 外部助手不会报告它改了什么，只有文件自己的时间是事实；所以不区分是谁改的。
import {spawn} from 'node:child_process'
import {readdir,realpath,stat} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isSensitive} from './evidence.mjs'
import {allowedPath,filePath} from './workbench.mjs'

const MAX_SEEN=6000,MAX_DEPTH=8,MAX_MS=1500,SLACK=1500
/** 已经知道是哪些文件时传 paths，只核对它们还在不在。最近改动的在前，最多 limit 个；文件夹太大时到时间就停，complete 为假。 */
export async function listMade(root,{since,until=Infinity,paths=null,limit=12,now=Date.now}={}){
 const found=[],from=now();let seen=0,complete=true
 const read=list=>Promise.all(list.map(path=>stat(join(root,path)).then(s=>s.isFile()?{path,size:s.size,at:s.mtimeMs}:null,()=>null)))
 if(paths){const files=(await read(paths.filter(allowedPath))).filter(Boolean);return {files:files.slice(0,limit),total:files.length,complete}}
 const queue=[['',0]]
 while(queue.length){
  const [rel,depth]=queue.shift()
  let list;try{list=await readdir(join(root,rel),{withFileTypes:true})}catch{continue}
  const files=[]
  for(const e of list){
   const path=rel?rel+'/'+e.name:e.name
   if(++seen>MAX_SEEN||now()-from>MAX_MS){complete=false;queue.length=0;break}
   if(!allowedPath(path))continue
   if(e.isDirectory()){if(depth<MAX_DEPTH)queue.push([path,depth+1])}
   else if(e.isFile())files.push(path)
  }
  for(const s of await read(files))
   if(s&&s.at>=since-SLACK&&s.at<=until+SLACK)found.push(s)
 }
 found.sort((a,b)=>b.at-a.at)
 return {files:found.slice(0,limit),total:found.length,complete}
}
// ===== 点文件名就打开 =====
/** 把回答里写的路径整理成能查的样子：去掉引号、行号、锚点和编码，file:// 与 Git Bash 写法换成本机写法。 */
export function cleanRef(raw,{platform=process.platform,home=homedir()}={}){
 let s=String(raw??'').trim().replace(/^[<"'“‘]+|[>"'”’]+$/g,'')
 if(!s||s.length>1000||/[\x00-\x1f]/.test(s))return ''
 if(/^file:/i.test(s)){try{return fileURLToPath(s.replace(/[?#].*$/,''),{windows:platform==='win32'})}catch{return ''}}
 if(/^[a-z][a-z\d+.-]+:/i.test(s))return ''
 s=s.replace(/#(?:L\d+(?:-L?\d+)?|[^\\/.]*)$/,'').replace(/(\.\w{1,10}):\d+(?:[:-]\d+)*$/,'$1')
 if(/%[\da-f]{2}/i.test(s))try{s=decodeURIComponent(s)}catch{}
 if(/^~(?=[\\/])/.test(s))s=join(home,s.slice(1))
 if(platform==='win32')s=s.replace(/^\/(?:mnt\/)?([a-z])\//i,(_,d)=>d.toUpperCase()+':/')
 return s
}
const inside=(p,root)=>{const r=relative(root,p);return r===''||r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r)}
/**
 * 找到一处引用指的是哪个文件或文件夹。roots 是这个对话已经能用的文件夹；写了完整路径的由 real 核对真实位置和私密规则。
 * 返回 {root,path}：path 相对 root；网页要带上同一文件夹里的样式和图片，所以 root 尽量取整个工作文件夹。
 */
export async function placeRef(raw,{roots=[],from='',names=[],real,platform=process.platform,home=homedir()}){
 const ref=cleanRef(raw,{platform,home});if(!ref)return null
 const seen=async(root,rel)=>{const at=await stat(await filePath(root,rel));return {root,path:rel.replace(/\\/g,'/').replace(/\/+$/,''),dir:at.isDirectory()}}
 const under=isAbsolute(ref)&&roots.find(r=>inside(resolve(ref),r)&&resolve(ref)!==resolve(r))
 if(isAbsolute(ref)&&!under){
  const full=await real(ref),at=await stat(full),root=roots.find(r=>inside(full,r)&&full!==resolve(r)&&allowedPath(relative(r,full).replaceAll('\\','/')))??dirname(full)
  return {root,path:relative(root,full).replaceAll('\\','/'),dir:at.isDirectory(),full}
 }
 const rel=(under?relative(under,resolve(ref)):ref).replace(/\\/g,'/').replace(/^(?:\.\/)+/,'').replace(/\/+$/,'');if(!rel||rel==='.')return null
 const near=from?join(dirname(from),rel).replaceAll('\\','/'):'',same=names.filter(n=>n===rel||n.endsWith('/'+rel))
 for(const root of roots)for(const p of new Set([near,rel,...(same.length===1?same:[])]))if(p&&!p.startsWith('..'))try{return await seen(root,p)}catch{}
 // 生成目录（dist、build 等）平时不列出来，但写明了位置就该能打开。
 for(const root of roots){
  const full=resolve(root,rel);if(!inside(full,root)||isSensitive(rel))continue
  try{const p=await realpath(full);if(inside(p,await realpath(root))&&!isSensitive(relative(root,p)))return {root:dirname(p),path:relative(dirname(p),p),dir:(await stat(p)).isDirectory(),full:p}}catch{}
 }
 return null
}
// 只有文档、图片、音视频这类看的东西才交给默认程序；程序和脚本双击就会执行，一律不代开。
const VIEWABLE=/\.(?:html?|xhtml|md|markdown|txt|pdf|docx?|pptx?|xlsx?|csv|tsv|rtf|od[tps]|key|pages|numbers|epub|png|jpe?g|gif|webp|bmp|avif|ico|svg|tiff?|heic|mp3|wav|m4a|flac|ogg|aac|mp4|mov|webm|mkv|avi|zip|7z|gz|tar|rar|json|ya?ml|xml|log|srt|psd|ai|sketch|fig)$/i
export const openable=path=>VIEWABLE.test(String(path??''))&&!/[. ]$/.test(String(path))
/** 用系统默认程序打开；文件夹直接打开。 */
export async function openFile(root,path,{open,reveal=revealFile}={}){
 const target=await filePath(root,path),at=await stat(target)
 if(!at.isDirectory()&&!openable(target)){await reveal(root,path);return {ok:false,code:'unsafe'}}
 await open(target);return {ok:true}
}
/** 在系统的文件管理器里选中这个文件；只传路径参数，不经过命令行解释。 */
export async function revealFile(root,path,{platform=process.platform,run=spawn}={}){
 const target=await filePath(root,path)
 const [cmd,args]=platform==='win32'?['explorer.exe',['/select,"'+target+'"']]:platform==='darwin'?['open',['-R',target]]:['xdg-open',[dirname(target)]]
 run(cmd,args,{detached:true,stdio:'ignore',windowsVerbatimArguments:true}).on('error',()=>{}).unref()
 return {ok:true}
}
