// 全托管时命令在哪跑：默认进一次性的沙箱副本，跑完把改动带回待保存的改动里；
// 只有必须动真实文件夹的命令（Git、装依赖、整套编译工具）留在原处，运行前先备份。
// 没有常驻程序：第一条命令才建副本，这一轮结束就删。
import {createHash,randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {lstat,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {constants as osConstants,setPriority} from 'node:os'
import {dirname,join} from 'node:path'
import {compareSnapshots,snapshot} from './copykit.mjs'
import {IGNORED_DIRS} from './evidence.mjs'

const SCAN={maxFiles:5000,maxTotalBytes:128*1024*1024,maxFileBytes:8*1024*1024,maxEntries:40000,maxDepth:40}
// 这些工具要写真实仓库、用户目录里的缓存或联网取包，放进沙箱只会失败。
const TOOLCHAIN=new Set(['git','cargo','go','mvn','gradle','gradlew','dotnet','npx','bunx','uvx','uv','rake'])
const INSTALL={npm:/^(?:install|i|ci|add|remove|uninstall|update|audit|link|init|exec|dlx|pack)$/,yarn:/^(?:install|add|remove|upgrade|global|dlx)$/,pnpm:/^(?:install|i|add|remove|update|exec|dlx|init)$/,bun:/^(?:install|i|add|remove|update|x)$/,make:/^install$/,composer:/./,bundle:/./}
/** 这条命令是不是只能在真实文件夹里跑。 */
export function needsFolder(argv){
 const first=String(argv[1]??'').toLowerCase()
 // 只写 yarn 不带参数就是安装依赖。
 return TOOLCHAIN.has(argv[0])||!!INSTALL[argv[0]]?.test(first)||argv[0]==='yarn'&&!first
}
const at=(root,path)=>join(root,...path.split('/'))
const sha=data=>createHash('sha256').update(data).digest('hex')
// 链接、硬链接和特殊文件一律当作拿不到，不跟随。
async function bytes(path){
 const st=await lstat(path).catch(e=>{if(e.code==='ENOENT'||e.code==='ENOTDIR')return null;throw e})
 if(!st)return undefined
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>SCAN.maxFileBytes)throw Object.assign(Error('unsafe_target'),{code:'unsafe_target'})
 return readFile(path)
}
/** 仓库自己忽略的文件（缓存、日志、密钥）不带回来。不是仓库或没有 Git 时都不算忽略。 */
function gitIgnored(root,paths){
 return new Promise(done=>{
  if(!paths.length)return done(new Set())
  const p=execFile('git',['--no-optional-locks','-c','core.fsmonitor=false','-C',root,'check-ignore','--no-index','-z','--stdin'],{windowsHide:true,timeout:15000,maxBuffer:4*1024*1024,encoding:'utf8'},(_e,out)=>done(new Set(String(out??'').split('\0').filter(Boolean))))
  p.on('error',()=>{});p.stdin?.on('error',()=>{});p.stdin?.end(paths.join('\0')+'\0')
 })
}

/**
 * 每次运行最多一个副本。sandbox：{ready(),allow(dir),clean(dir),env(tmp),spawn(file,args,opts,{work,tmp})}
 * staged(chat,root) 返回还没保存的改动 [{path,data}]，data 为 null 表示删除。
 */
export function createBoxes({copies,sandbox}){
 const open=new Map(),closing=new Set(),lanes=new Map()
 // 同一轮里建、用、删排成一队：正在建或还在收尾的副本不会被中途删掉，也不会漏删。
 function queue(run,fn){
  const job=(lanes.get(run)??Promise.resolve()).then(fn),tail=job.catch(()=>{}).then(()=>{if(lanes.get(run)===tail)lanes.delete(run)})
  lanes.set(run,tail)
  return job
 }
 async function get(run,root){
  const old=open.get(run)
  if(old?.root===root)return old
  if(old)await drop(run)
  const id=randomUUID()
  await copies.create(id,root,{boxed:true})
  const work=copies.workDir(id),tmp=join(dirname(work),'tmp')
  const box={id,root,work,tmp,synced:new Set()}
  try{
   await mkdir(tmp,{recursive:true})
   await sandbox.allow(work);await sandbox.allow(tmp)
   // 依赖只借来读：副本里放一个指过去的入口，沙箱写不进真实的那份。
   await copies.lend(id)
  }catch(e){await copies.remove(id).catch(()=>{});throw e}
  open.set(run,box)
  return box
 }
 // 上一条命令可能在副本里放了指向外面的链接。这里是宿主在写，跟着链接走就会改到真实文件，遇到就整个作废。
 async function inside(box,path){
  const target=at(box.work,path);let dir=box.work
  const parts=path.split('/')
  for(const [i,name] of parts.entries()){
   dir=join(dir,name)
   const st=await lstat(dir).catch(e=>{if(e.code==='ENOENT')return null;throw e})
   if(!st)break
   if(st.isSymbolicLink()||(i<parts.length-1?!st.isDirectory():!st.isFile()||st.nlink!==1))throw Object.assign(Error('unsafe_target'),{code:'unsafe_target'})
  }
  return target
 }
 async function sync(box,staged){
  const now=new Set()
  for(const f of staged){
   now.add(f.path);box.synced.add(f.path)
   const target=await inside(box,f.path)
   if(f.data===null){await rm(target,{force:true});continue}
   const cur=await bytes(target)
   if(!cur||!cur.equals(f.data)){await mkdir(dirname(target),{recursive:true});await writeFile(target,f.data)}
  }
  // 之前放进来、后来又撤掉的改动要还原成文件夹里的样子。
  for(const path of box.synced)if(!now.has(path)){
   const data=await bytes(at(box.root,path)).catch(()=>undefined),target=await inside(box,path)
   if(data===undefined)await rm(target,{force:true});else{await mkdir(dirname(target),{recursive:true});await writeFile(target,data)}
   box.synced.delete(path)
  }
 }
 /** 在沙箱里跑一次。exec({cwd,spawn,env}) 由调用方提供；harvest 为假时改动不带回。 */
 const use=(run,root,o)=>queue(run,()=>useNow(run,root,o))
 async function useNow(run,root,{staged,exec,edits=null}){
  let box=await get(run,root)
  try{await sync(box,staged)}
  catch(e){
   if(e?.code!=='unsafe_target')throw e
   await drop(run);box=await get(run,root);await sync(box,staged)
  }
  const before=edits?await snapshot(box.work,SCAN):null
  const result=await exec({cwd:box.work,spawn:(file,args,opts)=>sandbox.spawn(file,args,opts,{work:box.work,tmp:box.tmp}),env:sandbox.env(box.tmp)})
  const missing=[...IGNORED_DIRS].filter(n=>n!=='.git'&&existsSync(join(root,n))&&!existsSync(join(box.work,n)))
  if(!edits||result.canceled)return {result,missing,brought:[],left:[]}
  try{return {result,missing,...await harvest(box,before,edits)}}
  catch(e){return {result,missing,brought:[],left:[],failed:String(e?.code??'failed')}}
 }
 async function harvest(box,before,edits){
  const after=await snapshot(box.work,SCAN),d=compareSnapshots(before,after)
  const all=['added','modified','deleted'].flatMap(k=>d[k].map(path=>({path,kind:k})))
  const skip=await gitIgnored(box.root,d.added),brought=[],left=[]
  await edits.exclusive(async()=>{
   for(const f of all){
    if(skip.has(f.path))continue
    try{
     // 文件夹里的原件和副本建立时不一样了：用户或别的程序改过，不拿旧内容去盖。
     if(await edits.peek(f.path)===undefined){
      const now=await bytes(at(box.root,f.path)),was=before[f.path]
      if((now===undefined)!==(was===undefined)||now&&sha(now)!==was.sha256){left.push(f.path);continue}
     }
     const data=f.kind==='deleted'?null:await bytes(at(box.work,f.path))
     if(data===undefined||data&&sha(data)!==after[f.path].sha256){left.push(f.path);continue}
     await edits.stage(f.path,data);box.synced.add(f.path);brought.push(f.path)
    }catch{left.push(f.path)}
   }
  })
  return {brought,left}
 }
 // 收走副本在后台做，不让用户多等；退出前会等它做完，没做完的下次清理。
 const close=run=>lanes.has(run)?queue(run,()=>drop(run)):drop(run)
 function drop(run){
  const box=open.get(run);if(!box)return Promise.resolve()
  open.delete(run)
  const work=copies.remove(box.id).catch(()=>{}).finally(()=>closing.delete(work));closing.add(work)
  return work
 }
 return {use,close,closeAll:async()=>{await Promise.all([...new Set([...open.keys(),...lanes.keys()])].map(close));await Promise.all(closing)},ids:()=>[...open.values()].map(b=>b.id)}
}
/** 让沙箱里的程序给用户正在用的程序让路。 */
export const yieldCpu=child=>{try{if(child?.pid)setPriority(child.pid,osConstants.priority.PRIORITY_BELOW_NORMAL)}catch{}return child}
