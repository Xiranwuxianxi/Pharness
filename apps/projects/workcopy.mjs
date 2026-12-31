// worker 的独立副本：建立、比较、合入与撤销。不启动助手，不执行仓库里的钩子和过滤器。
// work 供 worker 修改。Git 工作树的 base 只存不能从固定提交恢复的原件和撤销时按需取出的文件。
import {createHash,randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {copyFile,link,lstat,mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,rmdir,stat,symlink,unlink,writeFile} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {dirname,join,relative,resolve,sep} from 'node:path'
import {checkAncestors,compareSnapshots,mergePlan,snapshot} from './copykit.mjs'

const LIMITS={maxFiles:5000,maxTotalBytes:128*1024*1024,maxFileBytes:8*1024*1024,maxEntries:40000,maxDepth:40}
const ID=/^[a-f0-9-]{36}$/
const fail=(code,extra={})=>{throw Object.assign(Error(code),{code,...extra})}
// 会被工具自动执行、或会改变助手与构建行为的文件：合入前单独提醒。
const AUTO=/(^|\/)(package\.json|makefile|dockerfile|build\.rs|conftest\.py|setup\.py|\.npmrc|\.gitattributes|\.envrc|agents\.md|claude\.md|\.mcp\.json)$|(^|\/)(\.github|\.gitlab-ci\.yml|\.husky|\.vscode|\.idea|\.claude|\.codex|\.cursor)(\/|$)|\.(ps1|bat|cmd|sh)$/i
const at=(root,path)=>join(root,...path.split('/'))
const same=(a,b)=>a===undefined?b===undefined:b!==undefined&&a.sha256===b.sha256&&a.size===b.size
const exec=promisify(execFile)
const teamCopies=new WeakMap()
export async function isTeamCopy(proof,dir){
 const owned=teamCopies.get(proof)
 if(!owned||typeof dir!=='string'||relative(owned.dir,resolve(dir))!=='')return false
 try{
  await checkAncestors(owned.dir)
  const current=await lstat(owned.dir,{bigint:true})
  const gitEntry=await lstat(join(owned.dir,'.git')).catch(e=>{if(e.code!=='ENOENT')throw e})
  return !gitEntry&&current.dev===owned.dev&&current.ino===owned.ino&&teamCopies.has(proof)
 }catch{return false}
}
async function git(root,args,{hooks='/dev/null',encoding='utf8',maxBuffer=32*1024*1024}={}){
 const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1'}
 for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY'])delete env[key]
 const {stdout}=await exec('git',['--no-optional-locks','--no-replace-objects','-C',root,
  '-c','core.hooksPath='+hooks,'-c','core.fsmonitor=false','-c','filter.lfs.smudge=','-c','filter.lfs.process=',
  '-c','core.sparseCheckout=false',...args],{env,encoding,windowsHide:true,timeout:60000,maxBuffer})
 return stdout
}
const emptyHooks=p=>process.platform==='win32'?mkdtemp(join(resolve(p.root),'hooks-')):'/dev/null'
async function repoRoot(root){
 const top=(await git(root,['rev-parse','--show-toplevel'])).replace(/\r?\n$/,'')
 return relative(await realpath(root),await realpath(top))===''
}
async function committedHead(root){
 try{
  if(await repoRoot(root))return (await git(root,['rev-parse','--verify','HEAD^{commit}'])).trim()
 }catch{}
 return null
}

/**
 * Git 仓库只复制已跟踪和未忽略的文件；不是仓库时返回 null，由 copykit 的规则筛选。不运行钩子和过滤器。
 * 目录本身被上级仓库忽略时 ls-files 什么都不返回：那不代表项目是空的，同样交给 copykit 复制。
 */
async function gitScope(root,worktree){
 try{
  const stdout=await git(root,['ls-files','-co','--exclude-standard','-z'])
  const files=stdout.split('\0').filter(Boolean)
  return files.length||worktree?files:null
 }catch(e){if(worktree)throw e;return null}
}
function verifySnapshot(before,after){
 const d=compareSnapshots(before,after)
 if(d.added.length||d.modified.length||d.deleted.length)fail('source_changed')
}
async function writeOriginal(side,path,data,mode){
 const file=at(side,path),dir=dirname(file)
 await mkdir(dir,{recursive:true})
 await checkAncestors(dir)
 await writeFile(file,data,{flag:'wx',mode})
}
// 不让 checkout 先把密钥或链接写到磁盘，也不触发任意命名的 smudge/process。
// 只装载索引，按快照白名单填充工作树。比较原始 blob ID，保留换行转换等造成的字节差异。
async function populate(p,{project,head,baseSnapshot,modes},hooks){
 await git(p.work,['read-tree',head],{hooks})
 const index=await git(p.work,['ls-files','--stage','-z'],{hooks})
 const blobs=new Map()
 for(const line of index.split('\0')){
  const match=/^100(?:644|755) ([a-f0-9]+) 0\t(.+)$/s.exec(line)
  if(match)blobs.set(match[2],match[1])
 }
 for(const [path,want] of Object.entries(baseSnapshot)){
  const source=at(project,path)
  await checkAncestors(dirname(source))
  const st=await lstat(source).catch(()=>fail('source_changed'))
  if(!st.isFile()||st.nlink!==1||st.size!==want.size)fail('source_changed')
  const data=verifyBytes(await readFile(source,{flag:constants.O_RDONLY|(constants.O_NOFOLLOW||0)}).catch(()=>fail('source_changed')),want)
  const mode=st.mode&0o777
  await writeOriginal(p.work,path,data,mode)
  const oid=blobs.get(path)
  if(oid){
   const hash=createHash(oid.length===64?'sha256':'sha1').update('blob '+data.length+'\0').update(data).digest('hex')
   if(hash===oid){
    if(mode!==0o644)modes[path]=mode
    continue
   }
  }
  await writeOriginal(p.base,path,data,mode)
 }
}
async function cleanWorktree(p,meta,id){
 if(meta?.mode!=='worktree'||meta.branch!=='pharness-wt-'+id)return
 if(!await repoRoot(meta.project).catch(()=>false))return
 const hooks=await emptyHooks(p)
 // 不用 worktree prune：它会顺手清掉用户暂时没接上的其他工作树。
 for(const args of [['worktree','remove','--force',resolve(p.work)],['branch','-D',meta.branch]]){
  await git(meta.project,args,{hooks}).catch(()=>{})
 }
}
// 单个文件的当前内容；链接、硬链接与特殊文件一律视为异常，不跟随。
async function regularBytes(path){
 let st
 try{st=await lstat(path)}catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR')return undefined;throw e}
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)fail('unsafe_target')
 return readFile(path)
}
async function fileState(path){
 const data=await regularBytes(path)
 if(!data)return undefined
 return {sha256:createHash('sha256').update(data).digest('hex'),size:data.length}
}
function verifyBytes(data,want){
 if(!data||data.length!==want.size||createHash('sha256').update(data).digest('hex')!==want.sha256)fail('source_changed')
 return data
}
async function originalBytes(p,meta,path,want,materialize=false){
 if(!want)return Buffer.alloc(0)
 const file=at(p.base,path),dir=dirname(file)
 const local=await guardDirs(p.base,dir)?await regularBytes(file):undefined
 if(local||meta.mode!=='worktree')return verifyBytes(local,want)
 const data=verifyBytes(await git(meta.project,['cat-file','blob',meta.head+':'+path],
  {encoding:'buffer',maxBuffer:LIMITS.maxFileBytes}),want)
 if(materialize)await writeOriginal(p.base,path,data,Object.hasOwn(meta.modes??{},path)?meta.modes[path]:0o644)
 return data
}
// 借给副本读的依赖目录：太大不复制，只放一个指过去的入口。
const LENT=['node_modules','.venv','venv','vendor']
/** wipe(dir)：清掉跑过命令的副本时先用它（Windows 上由沙箱自己删，删不到外面）。 */
export function workCopies(store,{wipe}={}){
 const proofs=new Map()
 const home=id=>{if(!ID.test(String(id)))fail('bad_copy');return join(store,id)}
 const paths=id=>({root:home(id),base:join(home(id),'base'),work:join(home(id),'work'),meta:join(home(id),'meta.json')})
 async function ready(id){try{return JSON.parse(await readFile(paths(id).meta,'utf8'))}catch{return null}}
 async function create(id,project,{plain=false,boxed=false}={}){
  const p=paths(id),root=resolve(project),old=await ready(id)
  if(old){if(old.project!==root||plain)fail('project_changed');return p.work}
  await rm(p.root,{recursive:true,force:true})
  let registered
  try{
   await checkAncestors(root)
   const head=await committedHead(root),only=await gitScope(root,!!head)
   const before=await snapshot(root,{...LIMITS,...(only?{only}:{})})
   await mkdir(p.base,{recursive:true})
   if(head&&!plain&&!boxed){
    const branch='pharness-wt-'+id,hooks=await emptyHooks(p)
    await git(root,['worktree','add','--no-checkout','-b',branch,resolve(p.work),head],{hooks})
    registered={mode:'worktree',project:root,head,branch,baseSnapshot:before,modes:Object.create(null)}
    await populate(p,registered,hooks)
    verifySnapshot(before,await snapshot(p.work,LIMITS))
    // 再取一次范围，捕获建副本期间新增、修改或删除的文件。排除项目内的副本自身。
    const prefix=relative(root,p.root).split(sep).join('/')+'/'
    const current=(await gitScope(root,true)).filter(path=>!path.startsWith(prefix))
    verifySnapshot(before,await snapshot(root,{...LIMITS,only:current}))
   }else{
    await mkdir(p.work,{recursive:true})
    // 沙箱副本用完就删，不用留对照的原件。
    for(const side of boxed?[p.work]:[p.base,p.work]){
     for(const path of Object.keys(before)){
      await mkdir(dirname(at(side,path)),{recursive:true})
      await copyFile(at(root,path),at(side,path),constants.COPYFILE_EXCL)
     }
     verifySnapshot(before,await snapshot(side,LIMITS))
    }
   }
   await writeFile(p.meta,JSON.stringify({mode:'copy',project:root,...registered,...(boxed?{boxed}:{}),created:Date.now()}))
   return p.work
  }catch(e){
   await cleanWorktree(p,registered,id).catch(()=>{})
   await rm(p.root,{recursive:true,force:true}).catch(()=>{})
   throw e
  }
 }
 // 不让受提示词约束的助手通过 worktree 指针接触原仓库。
 async function createTeam(id,project){
  const p=paths(id),proof=Object.freeze({})
  if(project)await create(id,project,{plain:true})
  else{
   // 纯文字任务也给需要隔离的适配器一个宿主目录，里面没有项目文件。
   await mkdir(store,{recursive:true})
   await mkdir(p.root,{mode:0o700})
   await mkdir(p.work,{mode:0o700})
  }
  const dir=resolve(p.work)
  const {dev,ino}=await lstat(dir,{bigint:true})
  teamCopies.set(proof,{dir,dev,ino});proofs.set(id,proof)
  return {dir,proof}
 }
 /** 只装改过的文件的小副本：原文件第一次被改时才记下原始内容。合入、撤销与完整副本共用同一套检查。 */
 async function open(id,project){
  const p=paths(id),root=resolve(project),old=await ready(id)
  if(old){if(old.project!==root)fail('project_changed');return}
  for(const side of [p.base,p.work])await mkdir(side,{recursive:true})
  await writeFile(p.meta,JSON.stringify({mode:'copy',project:root,created:Date.now()}))
 }
 /** data 为 Buffer 表示新内容，null 表示删除。只写副本，不碰原文件夹。 */
 async function stage(id,path,data){
  const p=paths(id),meta=await ready(id)
  if(!meta)fail('no_copy')
  const target=at(p.work,path),original=at(p.base,path)
  const base=meta.mode==='worktree'?meta.baseSnapshot:null
  if(base){
   compareSnapshots(base,{[path]:{sha256:'0'.repeat(64),size:0}})
   await guardDirs(p.work,dirname(target))
   await fileState(target)
  }
  if(!(base&&Object.hasOwn(base,path))&&!await fileState(original)&&!await fileState(target)){
   const source=at(meta.project,path)
   if(await guardDirs(meta.project,dirname(source))){
    const now=await fileState(source)
    if(now){
     if(now.size>LIMITS.maxFileBytes)fail('max_file_bytes')
     await mkdir(dirname(original),{recursive:true});await copyFile(source,original,constants.COPYFILE_EXCL)
     if(!same(await fileState(original),now)){await rm(original,{force:true});fail('source_changed')}
     if(base){
      meta.baseSnapshot={...base,[path]:now}
      await writeFile(p.meta,JSON.stringify(meta))
     }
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
  const meta=await ready(id)
  if(meta?.mode==='worktree'&&Object.hasOwn(meta.baseSnapshot,path))return null
  return await fileState(at(p.base,path))?null:undefined
 }
 async function delta(id){
  const p=paths(id),meta=await ready(id)
  if(!meta)fail('no_copy')
  const base=meta.mode==='worktree'?Object.assign(Object.create(null),meta.baseSnapshot):await snapshot(p.base,LIMITS)
  const work=await snapshot(p.work,LIMITS),d=compareSnapshots(base,work)
  const files=['added','modified','deleted'].flatMap(kind=>d[kind].map(path=>({path,kind}))).sort((a,b)=>a.path<b.path?-1:1)
  const hash=createHash('sha256').update(JSON.stringify(files.map(f=>[f.path,f.kind,base[f.path]?.sha256??'',work[f.path]?.sha256??'']))).digest('hex')
  return {meta,base,work,files,hash}
 }
 async function changes(id){const {files,hash}=await delta(id);return {files,hash}}
 /** 展示内容与哈希来自同一份字节；放不下就标明不完整，由调用方禁止合入。 */
 async function diff(id,{maxChars=2000000}={}){
  const {meta,base,work,files,hash}=await delta(id),p=paths(id),out=[]
  let left=maxChars
  for(const f of files){
   const a=await originalBytes(p,meta,f.path,base[f.path])
   const b=work[f.path]?verifyBytes(await readFile(at(p.work,f.path)),work[f.path]):Buffer.alloc(0)
   const binary=a.includes(0)||b.includes(0)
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
   for(const f of done.reverse())try{
    await originalBytes(p,meta,f.path,base[f.path],true)
    await put(root,f.path,work[f.path],base[f.path],p.base)
   }catch{stuck.push(f.path)}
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
  // 先确认所有原件可恢复，避免缺失的 Git 对象导致只撤销一部分。
  for(const f of todo)await originalBytes(p,meta,f.path,base[f.path],true)
  for(const f of todo)await put(root,f.path,f.now,base[f.path],p.base)
  // 收走中断留下的临时文件，只删内容确实属于这次合入的。
  if(interrupted){
   const known=new Set(files.flatMap(f=>[base[f.path]?.sha256,work[f.path]?.sha256]))
   for(const dir of new Set(files.map(f=>dirname(at(root,f.path)))))for(const name of await readdir(dir).catch(()=>[]))if(TEMP.test(name))try{if(known.has((await fileState(join(dir,name)))?.sha256))await unlink(join(dir,name))}catch{}
  }
  return {restored:todo.length}
 }
 async function lend(id){
  const p=paths(id),meta=await ready(id);if(!meta?.boxed)fail('no_copy')
  for(const name of LENT){
   const from=join(meta.project,name),to=join(p.work,name),st=await lstat(from).catch(()=>null)
   if(st?.isDirectory()&&!st.isSymbolicLink()&&!await lstat(to).catch(()=>null))await symlink(from,to,process.platform==='win32'?'junction':'dir').catch(()=>{})
  }
 }
 async function remove(id){
  teamCopies.delete(proofs.get(id));proofs.delete(id)
  const p=paths(id),meta=await ready(id)
  // 先只摘掉入口本身，再删副本：顺着入口删下去就会删到真实的依赖。摘不掉就整个留着，绝不硬删。
  if(meta?.boxed){
   for(const name of LENT){const to=join(p.work,name),st=await lstat(to).catch(()=>null);if(st?.isSymbolicLink())await unlink(to).catch(()=>rmdir(to))}
   // 跑过的程序可能自己放了指向外面的入口，删除也交给沙箱来做。
   if(wipe)for(const dir of [p.work,join(p.root,'tmp')])if(await lstat(dir).catch(()=>null))await wipe(resolve(dir))
  }
  await cleanWorktree(p,await ready(id),id).catch(()=>{})
  await rm(p.root,{recursive:true,force:true})
 }
 /** 清理没有任何任务引用的副本。刚建立的留一小时，避免与其他进程竞争。 */
 async function sweep(keep){
  let names=[];try{names=await readdir(store)}catch{return}
  for(const name of names)if(ID.test(name)&&!keep.has(name))try{if(Date.now()-(await stat(join(store,name))).mtimeMs>3600000)await remove(name)}catch{}
 }
 const workDir=id=>paths(id).work
 return {create,lend,createTeam,open,stage,peek,changes,diff,merge,undo,remove,sweep,workDir}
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
