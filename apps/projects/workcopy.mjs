// worker 的独立副本：建立、比较、合入与撤销。只做文件操作，不启动助手，不执行仓库里的任何东西。
// 目录结构：<store>/<id>/base（原始内容，也是撤销依据）、work（worker 在这里改）、meta.json（建好后才写）。
import {createHash,randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {copyFile,link,lstat,mkdir,readFile,readdir,rename,rm,rmdir,stat,unlink,writeFile} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {dirname,join,resolve} from 'node:path'
import {checkAncestors,compareSnapshots,mergePlan,snapshot} from './copykit.mjs'

const LIMITS={maxFiles:5000,maxTotalBytes:128*1024*1024,maxFileBytes:8*1024*1024,maxEntries:40000,maxDepth:40}
const ID=/^[a-f0-9-]{36}$/
const fail=(code,extra={})=>{throw Object.assign(Error(code),{code,...extra})}
// 会被工具自动执行、或会改变助手与构建行为的文件：合入前单独提醒。
const AUTO=/(^|\/)(package\.json|makefile|dockerfile|build\.rs|conftest\.py|setup\.py|\.npmrc|\.gitattributes|\.envrc|agents\.md|claude\.md|\.mcp\.json)$|(^|\/)(\.github|\.gitlab-ci\.yml|\.husky|\.vscode|\.idea|\.claude|\.codex|\.cursor)(\/|$)|\.(ps1|bat|cmd|sh)$/i
const at=(root,path)=>join(root,...path.split('/'))
const same=(a,b)=>a===undefined?b===undefined:b!==undefined&&a.sha256===b.sha256&&a.size===b.size

/**
 * Git 仓库只复制已跟踪和未忽略的文件；不是仓库时返回 null，由 copykit 的规则筛选。不运行钩子和过滤器。
 * 目录本身被上级仓库忽略时 ls-files 什么都不返回：那不代表项目是空的，同样交给 copykit 复制。
 */
async function gitScope(root){
 try{
  const {stdout}=await promisify(execFile)('git',['--no-optional-locks','-C',root,'ls-files','-co','--exclude-standard','-z'],{encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:32*1024*1024})
  const files=stdout.split('\0').filter(Boolean)
  return files.length?files:null
 }catch{return null}
}
// 单个文件的当前内容；链接、硬链接与特殊文件一律视为异常，不跟随。
async function fileState(path){
 let st
 try{st=await lstat(path)}catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR')return undefined;throw e}
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)fail('unsafe_target')
 const data=await readFile(path)
 return {sha256:createHash('sha256').update(data).digest('hex'),size:data.length}
}
export function workCopies(store){
 const home=id=>{if(!ID.test(String(id)))fail('bad_copy');return join(store,id)}
 const paths=id=>({root:home(id),base:join(home(id),'base'),work:join(home(id),'work'),meta:join(home(id),'meta.json')})
 async function ready(id){try{return JSON.parse(await readFile(paths(id).meta,'utf8'))}catch{return null}}
 async function create(id,project){
  const p=paths(id),root=resolve(project),old=await ready(id)
  if(old){if(old.project!==root)fail('project_changed');return p.work}
  await rm(p.root,{recursive:true,force:true})
  try{
   const only=await gitScope(root),before=await snapshot(root,{...LIMITS,...(only?{only}:{})})
   for(const side of [p.base,p.work]){
    await mkdir(side,{recursive:true})
    for(const path of Object.keys(before)){
     await mkdir(dirname(at(side,path)),{recursive:true})
     await copyFile(at(root,path),at(side,path),constants.COPYFILE_EXCL)
    }
    // 复制期间项目有变化就放弃，不留下混合内容。
    const d=compareSnapshots(before,await snapshot(side,LIMITS))
    if(d.added.length||d.modified.length||d.deleted.length)fail('source_changed')
   }
   await writeFile(p.meta,JSON.stringify({project:root,created:Date.now()}))
   return p.work
  }catch(e){await rm(p.root,{recursive:true,force:true}).catch(()=>{});throw e}
 }
 /** 只装改过的文件的小副本：原文件第一次被改时才记下原始内容。合入、撤销与完整副本共用同一套检查。 */
 async function open(id,project){
  const p=paths(id),root=resolve(project),old=await ready(id)
  if(old){if(old.project!==root)fail('project_changed');return}
  for(const side of [p.base,p.work])await mkdir(side,{recursive:true})
  await writeFile(p.meta,JSON.stringify({project:root,created:Date.now()}))
 }
 /** data 为 Buffer 表示新内容，null 表示删除。只写副本，不碰原文件夹。 */
 async function stage(id,path,data){
  const p=paths(id),meta=await ready(id)
  if(!meta)fail('no_copy')
  const target=at(p.work,path),original=at(p.base,path)
  if(!await fileState(original)&&!await fileState(target)){
   const source=at(meta.project,path)
   if(await guardDirs(meta.project,dirname(source))){
    const now=await fileState(source)
    if(now){
     if(now.size>LIMITS.maxFileBytes)fail('max_file_bytes')
     await mkdir(dirname(original),{recursive:true});await copyFile(source,original,constants.COPYFILE_EXCL)
     if(!same(await fileState(original),now)){await rm(original,{force:true});fail('source_changed')}
    }
   }
  }
  if(data===null){await rm(target,{force:true});return}
  await mkdir(dirname(target),{recursive:true});await writeFile(target,data)
 }
 /** 副本里这个文件的内容：Buffer 为改后内容，null 为已删除，undefined 为没碰过。 */
 async function peek(id,path){
  const p=paths(id)
  if(await fileState(at(p.work,path)))return readFile(at(p.work,path))
  return await fileState(at(p.base,path))?null:undefined
 }
 async function delta(id){
  const p=paths(id)
  if(!await ready(id))fail('no_copy')
  const base=await snapshot(p.base,LIMITS),work=await snapshot(p.work,LIMITS),d=compareSnapshots(base,work)
  const files=['added','modified','deleted'].flatMap(kind=>d[kind].map(path=>({path,kind}))).sort((a,b)=>a.path<b.path?-1:1)
  const hash=createHash('sha256').update(JSON.stringify(files.map(f=>[f.path,f.kind,base[f.path]?.sha256??'',work[f.path]?.sha256??'']))).digest('hex')
  return {base,work,files,hash}
 }
 async function changes(id){const {files,hash}=await delta(id);return {files,hash}}
 /** 展示内容与哈希来自同一份字节；放不下就标明不完整，由调用方禁止合入。 */
 async function diff(id,{maxChars=2000000}={}){
  const {base,work,files,hash}=await delta(id),p=paths(id),out=[]
  let left=maxChars
  for(const f of files){
   const read=async(side,want)=>{
    if(!want)return Buffer.alloc(0)
    const data=await readFile(at(side,f.path))
    if(createHash('sha256').update(data).digest('hex')!==want.sha256)fail('source_changed')
    return data
   }
   const a=await read(p.base,base[f.path]),b=await read(p.work,work[f.path]),binary=a.includes(0)||b.includes(0)
   let text=binary?'':lineDiff(a.toString('utf8'),b.toString('utf8')),truncated=false
   if(text.length>left){text=text.slice(0,left);truncated=true}
   left-=text.length
   out.push({...f,binary,truncated,auto:AUTO.test(f.path),before:a.length,after:b.length,text})
  }
  return {hash,files:out,complete:!out.some(f=>f.truncated)}
 }
 /** 合入用户看过的那一份改动。任何文件在项目里已变化都整体拒绝；中途失败则恢复已写入的部分。 */
 async function merge(id,project,expected){
  const p=paths(id),root=resolve(project),meta=await ready(id)
  if(!meta)fail('no_copy')
  if(meta.project!==root)fail('project_changed')
  const {base,work,files,hash}=await delta(id)
  if(hash!==expected)fail('diff_changed')
  if(!files.length)fail('no_changes')
  const current=await snapshot(root,{...LIMITS,only:files.map(f=>f.path)}),plan=mergePlan(base,work,current)
  const conflicts=plan.changes.filter(c=>c.status==='conflict').map(c=>c.path)
  if(conflicts.length)fail('conflict',{conflicts})
  const done=[]
  try{
   for(const f of files){await put(root,f.path,base[f.path],work[f.path],p.work);done.push(f)}
  }catch(e){
   const stuck=[]
   for(const f of done.reverse())try{await put(root,f.path,work[f.path],base[f.path],p.base)}catch{stuck.push(f.path)}
   fail(stuck.length?'merge_partial':'merge_failed',{conflicts:stuck,cause:e})
  }
  return {files,hash}
 }
 /** 撤销合入（含中断的合入）：只处理仍等于合入结果的文件，之后又被改过的整体拒绝。 */
 async function undo(id,project,{interrupted=false}={}){
  const p=paths(id),root=resolve(project),meta=await ready(id)
  if(!meta)fail('no_copy')
  if(meta.project!==root)fail('project_changed')
  const {base,work,files}=await delta(id),todo=[],conflicts=[]
  for(const f of files){
   let now;try{now=await fileState(at(root,f.path))}catch{conflicts.push(f.path);continue}
   if(same(now,base[f.path]))continue
   // 中断可能停在“原文件已挪开、新文件还没放上”：此时目标不存在，用原始内容恢复。
   if(same(now,work[f.path])||interrupted&&now===undefined)todo.push({...f,now});else conflicts.push(f.path)
  }
  if(conflicts.length)fail('conflict',{conflicts})
  for(const f of todo)await put(root,f.path,f.now,base[f.path],p.base)
  // 收走中断留下的临时文件，只删内容确实属于这次合入的。
  if(interrupted){
   const known=new Set(files.flatMap(f=>[base[f.path]?.sha256,work[f.path]?.sha256]))
   for(const dir of new Set(files.map(f=>dirname(at(root,f.path)))))for(const name of await readdir(dir).catch(()=>[]))if(TEMP.test(name))try{if(known.has((await fileState(join(dir,name)))?.sha256))await unlink(join(dir,name))}catch{}
  }
  return {restored:todo.length}
 }
 async function remove(id){await rm(paths(id).root,{recursive:true,force:true})}
 /** 清理没有任何任务引用的副本。刚建立的留一小时，避免与其他进程竞争。 */
 async function sweep(keep){
  let names=[];try{names=await readdir(store)}catch{return}
  for(const name of names)if(ID.test(name)&&!keep.has(name))try{if(Date.now()-(await stat(join(store,name))).mtimeMs>3600000)await remove(name)}catch{}
 }
 const workDir=id=>paths(id).work
 return {create,open,stage,peek,changes,diff,merge,undo,remove,sweep,workDir}
}
// 从项目根往下逐级确认都是真实目录；遇到尚不存在的一级就停。写入、建目录和删除之前都要先过这一关。
async function guardDirs(root,dir){
 await checkAncestors(root)
 const rest=dir.slice(root.length).split(/[\\/]/).filter(Boolean)
 let path=root
 for(const name of rest){
  path=join(path,name)
  let st;try{st=await lstat(path)}catch(e){if(e.code==='ENOENT')return false;throw e}
  if(st.isSymbolicLink()||!st.isDirectory())fail('unsafe_directory')
 }
 await checkAncestors(dir)
 return true
}
const TEMP=/^\.pharness-[a-f0-9-]{36}\.tmp$/
const tempIn=dir=>join(dir,'.pharness-'+randomUUID()+'.tmp')
// 只在目标不存在时放上去；期间别人新建了同名文件就失败，不覆盖。
async function place(temp,target){
 try{await link(temp,target)}catch(e){if(e.code==='EEXIST')fail('target_changed');await copyFile(temp,target,constants.COPYFILE_EXCL)}
 await unlink(temp)
}
/**
 * 把一个文件从 from 状态换成 to 状态（undefined 表示不存在）。
 * 先把原文件原样挪开再核对：如果用户刚好保存过，挪开的就是新内容，核对不符便放回去，不会被覆盖。
 */
async function put(root,path,from,to,source){
 const target=at(root,path),dir=dirname(target)
 if(!await guardDirs(root,dir)){
  if(from)fail('target_changed')
  if(!to)return
  await mkdir(dir,{recursive:true});await guardDirs(root,dir)
 }
 if(!same(await fileState(target),from))fail('target_changed')
 let temp='',aside=''
 try{
  if(to){
   temp=tempIn(dir);await copyFile(at(source,path),temp,constants.COPYFILE_EXCL)
   if(!same(await fileState(temp),to))fail('source_changed')
  }
  if(from){
   const moved=tempIn(dir);await rename(target,moved);aside=moved
   if(!same(await fileState(aside),from))fail('target_changed')
  }
  if(to){await place(temp,target);temp=''}
  if(aside){
   // 仍开着旧文件的程序可能刚写入：内容有变就当作冲突，把它放回去。
   if(!same(await fileState(aside),from)){if(to)await unlink(target);fail('target_changed')}
   await unlink(aside);aside=''
  }
 }catch(e){
  if(temp)await rm(temp,{force:true}).catch(()=>{})
  if(aside)try{await place(aside,target)}catch{throw Object.assign(Error('restore_failed'),{code:'restore_failed',kept:aside})}
  throw e
 }
 // 只收走因此变空的目录，非空时 rmdir 会失败。
 if(!to)for(let d=dir;d.length>root.length;d=dirname(d))try{await rmdir(d)}catch{break}
}
/** 简单行级差异，带 3 行上下文。过大的文件按整段替换显示，不影响合入内容。 */
export function lineDiff(before,after){
 const split=s=>s===''?[]:s.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n'),a=split(before),b=split(after)
 let s=0,e=0
 while(s<a.length&&s<b.length&&a[s]===b[s])s++
 while(e<a.length-s&&e<b.length-s&&a[a.length-1-e]===b[b.length-1-e])e++
 const x=a.slice(s,a.length-e),y=b.slice(s,b.length-e),ops=a.slice(0,s).map(t=>[' ',t])
 if(x.length*y.length>4e6){for(const t of x)ops.push(['-',t]);for(const t of y)ops.push(['+',t])}
 else{
  const w=y.length+1,m=new Uint32Array((x.length+1)*w)
  for(let i=x.length-1;i>=0;i--)for(let j=y.length-1;j>=0;j--)m[i*w+j]=x[i]===y[j]?m[(i+1)*w+j+1]+1:Math.max(m[(i+1)*w+j],m[i*w+j+1])
  let i=0,j=0
  while(i<x.length||j<y.length){
   if(i<x.length&&j<y.length&&x[i]===y[j]){ops.push([' ',x[i]]);i++;j++}
   else if(j>=y.length||i<x.length&&m[(i+1)*w+j]>=m[i*w+j+1])ops.push(['-',x[i++]])
   else ops.push(['+',y[j++]])
  }
 }
 for(let i=a.length-e;i<a.length;i++)ops.push([' ',a[i]])
 const show=new Uint8Array(ops.length);ops.forEach(([k],i)=>{if(k!==' ')for(let n=Math.max(0,i-3);n<=Math.min(ops.length-1,i+3);n++)show[n]=1})
 const out=[];let la=1,lb=1,gap=true
 ops.forEach(([k,t],i)=>{
  if(show[i]){if(gap)out.push('@@ -'+la+' +'+lb+' @@');out.push(k+t)}
  gap=!show[i];if(k!=='+')la++;if(k!=='-')lb++
 })
 // 换行符与末尾换行的变化在正文里看不出来，单独说明。
 const eol=s=>{const crlf=(s.match(/\r\n/g)||[]).length,lf=(s.match(/\n/g)||[]).length-crlf;return (crlf&&lf?'mixed':crlf?'CRLF':lf?'LF':'none')+(s===''||/\n$/.test(s)?'':', no final newline')},from=eol(before),to=eol(after)
 if(before&&after&&(from!==to||from.startsWith('mixed')))out.unshift('@@ line endings: '+from+' -> '+to+' @@')
 return out.join('\n')
}
