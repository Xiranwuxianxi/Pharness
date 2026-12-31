// 命令改真实目录前的轻量备份：内容寻址，进程不常驻。清单最后原子写入，中途失败不留下半份备份。
import {createHash,randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {chmod,copyFile,lstat,mkdir,open,opendir,readFile,readdir,realpath,rename,rmdir,unlink,writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname,isAbsolute,join,parse,relative,resolve,sep} from 'node:path'
import {checkAncestors} from './copykit.mjs'
import {IGNORED_DIRS} from './evidence.mjs'

const MB=1024*1024
const DEFAULTS={maxFiles:20000,maxBytes:512*MB,maxFileBytes:64*MB,keep:20,keepDays:14,maxStore:1024*MB}
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const HASH=/^[a-f0-9]{64}$/
const SHARD=/^[a-f0-9]{2}$/
const MANIFEST=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/i
const BLOB_TMP=/^[a-f0-9]{64}\.[a-f0-9-]{36}\.tmp$/i
const MAN_TMP=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json\.[a-f0-9-]{36}\.tmp$/i
const GIT_SKIP=new Set(['objects','lfs','worktrees'])
const ignored=new Set([...IGNORED_DIRS].map(s=>s.toLowerCase()).filter(s=>s!=='.git'))
const fold=s=>s.normalize('NFC').toLowerCase()
const samePath=(a,b)=>process.platform==='win32'?fold(a)===fold(b):a===b
const fail=(code,extra={})=>{throw Object.assign(Error(code),{code,...extra})}
const order=(a,b)=>a<b?-1:a>b?1:0
const day=86400000

function limits(options){
 const out={...DEFAULTS}
 for(const key of Object.keys(out)){
  const value=options[key]??out[key]
  if(!Number.isSafeInteger(value)||value<0)fail('bad_limits')
  out[key]=value
 }
 return out
}
function pathOf(raw){
 if(typeof raw!=='string'||!raw||raw.length>1024)fail('unsafe_path')
 const path=raw.replace(/\\/g,'/')
 for(const part of path.split('/')){
  if(!part||part==='.'||part==='..'||/[\x00-\x1f\x7f<>:"|?*]/.test(part)||
     /[. ]$/.test(part)||part.length>255||
     /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i.test(part))fail('unsafe_path')
 }
 return path
}
function inside(root,target){
 const rel=relative(resolve(root),resolve(target))
 return !!rel&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel)
}
function tooWide(abs){
 if(samePath(abs,parse(abs).root))return true
 const home=resolve(homedir())
 return samePath(abs,home)
}
async function tooWideReal(abs){
 if(tooWide(abs))return true
 try{return tooWide(await realpath(abs))||samePath(await realpath(abs),await realpath(resolve(homedir())))}catch{return false}
}
function skipGit(rel,name,isDir){
 if(isDir&&GIT_SKIP.has(fold(name)))return true
 if(!isDir&&/\.lock$/i.test(name))return true
 return false
}

export function createBackups(dir,options={}){
 if(typeof dir!=='string'||!dir)fail('bad_store')
 const store=resolve(dir),cfg=limits(options)
 const blobs=join(store,'blobs'),mans=join(store,'manifests')
 let chain=Promise.resolve()
 const serial=fn=>{const next=chain.then(fn,fn);chain=next.catch(()=>{});return next}

 const blobAt=hash=>join(blobs,hash.slice(0,2),hash.slice(2,4),hash)
 const manAt=id=>join(mans,id+'.json')

 async function ensureStore(){
  await mkdir(store,{recursive:true,mode:0o700})
  await checkAncestors(store)
  await chmod(store,0o700).catch(()=>{})
  for(const p of [blobs,mans]){
   await mkdir(p,{recursive:true,mode:0o700})
   await chmod(p,0o700).catch(()=>{})
  }
 }
 async function hashFile(path,size){
  const before=await lstat(path,{bigint:true})
  if(before.isSymbolicLink()||!before.isFile())fail('backup_incomplete')
  const fh=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0))
  try{
   const hash=createHash('sha256'),buf=Buffer.alloc(64*1024)
   let n=0
   for(;;){
    const {bytesRead}=await fh.read(buf,0,buf.length,n)
    if(!bytesRead)break
    n+=bytesRead
    if(n>size)fail('backup_incomplete')
    hash.update(buf.subarray(0,bytesRead))
   }
   const after=await fh.stat({bigint:true}),now=await lstat(path,{bigint:true})
   if(n!==size||after.size!==before.size||now.size!==before.size||now.mtimeNs!==before.mtimeNs||now.ino!==before.ino||now.isSymbolicLink())fail('backup_incomplete')
   return hash.digest('hex')
  }finally{await fh.close()}
 }
 async function readManifest(id){
  if(!ID.test(String(id)))fail('bad_id')
  let raw
  try{
   const st=await lstat(manAt(id))
   if(st.isSymbolicLink()||!st.isFile())fail('bad_manifest')
   raw=JSON.parse(await readFile(manAt(id),'utf8'))
  }catch(e){if(e.code==='ENOENT')fail('no_backup');if(e.code==='bad_manifest')throw e;fail('bad_manifest')}
  return checkManifest(raw,id)
 }
 function checkManifest(raw,id){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||raw.id!==id||typeof raw.root!=='string'||!isAbsolute(raw.root))fail('bad_manifest')
  if(!Number.isSafeInteger(raw.at)||!Number.isSafeInteger(raw.files)||!Number.isSafeInteger(raw.bytes))fail('bad_manifest')
  if(!raw.entries||typeof raw.entries!=='object'||Array.isArray(raw.entries))fail('bad_manifest')
  const entries=Object.create(null)
  for(const key of Object.keys(raw.entries)){
   let path
   try{path=pathOf(key)}catch{fail('bad_manifest')}
   if(path!==key)fail('bad_manifest')
   const e=raw.entries[key]
   if(!e||typeof e!=='object'||!HASH.test(e.sha256)||!Number.isSafeInteger(e.size)||e.size<0||
      !Number.isSafeInteger(e.mode)||!Number.isFinite(e.mtime)||typeof e.ino!=='string')fail('bad_manifest')
   entries[path]={sha256:e.sha256,size:e.size,mode:e.mode,mtime:e.mtime,ino:e.ino,...(typeof e.ctime==='string'?{ctime:e.ctime}:{})}
  }
  if(Object.keys(entries).length!==raw.files)fail('bad_manifest')
  return {id:raw.id,root:raw.root,chat:raw.chat??null,run:raw.run??null,reason:raw.reason??null,
   at:raw.at,files:raw.files,bytes:raw.bytes,entries}
 }
 async function listManifests(){
  let names=[]
  try{names=await readdir(mans)}catch(e){if(e.code==='ENOENT')return [];throw e}
  const out=[]
  for(const name of names){
   if(!MANIFEST.test(name))continue
   const id=name.slice(0,-5)
   try{out.push(await readManifest(id))}catch{}
  }
  return out
 }
 async function previousOf(root){
  // 还原前那份只存了要覆盖的几个文件，不拿来当对照。
  const all=(await listManifests()).filter(m=>samePath(m.root,root)&&m.reason!=='restore').sort((a,b)=>b.at-a.at||order(b.id,a.id))
  return all[0]||null
 }
 async function putBlob(src,hash,size,fresh){
  const dest=blobAt(hash)
  try{
   const st=await lstat(dest)
   if(st.isSymbolicLink()||!st.isFile())fail('backup_incomplete')
   return false
  }catch(e){if(e.code!=='ENOENT')throw e}
  const shard=dirname(dest)
  await mkdir(shard,{recursive:true,mode:0o700})
  await chmod(dirname(shard),0o700).catch(()=>{})
  await chmod(shard,0o700).catch(()=>{})
  const tmp=dest+'.'+randomUUID()+'.tmp'
  try{
   await copyFile(src,tmp,constants.COPYFILE_FICLONE|constants.COPYFILE_EXCL)
   await chmod(tmp,0o600).catch(()=>{})
   if(await hashFile(tmp,size)!==hash)fail('backup_incomplete')
   try{await rename(tmp,dest);fresh.add(hash);return true}
   catch{
    await unlink(tmp).catch(()=>{})
    const st=await lstat(dest).catch(()=>null)
    if(!st||st.isSymbolicLink()||!st.isFile())fail('backup_incomplete')
    return false
   }
  }catch(e){
   await unlink(tmp).catch(()=>{})
   throw e
  }
 }
 async function walk(root,prev,acc){
  const storeInside=inside(root,store)||samePath(root,store)
  async function visit(abs,rel,inGit){
   await checkAncestors(abs)
   const before=await lstat(abs,{bigint:true})
   const names=[]
   for await(const entry of await opendir(abs))names.push(entry.name)
   names.sort(order)
   for(const name of names){
    if(name.includes('\\'))fail('backup_incomplete')
    const path=rel?rel+'/'+name:name
    let safe
    try{safe=pathOf(path)}catch{fail('backup_incomplete')}
    const target=join(abs,name)
    if(storeInside&&(samePath(target,store)||inside(store,target)))continue
    const st=await lstat(target,{bigint:true})
    if(st.isSymbolicLink())continue
    const gitHere=fold(name)==='.git'
    if(st.isDirectory()){
     if(inGit){if(skipGit(safe,name,true))continue}
     else if(gitHere){await visit(target,safe,true);continue}
     else if(ignored.has(fold(name)))continue
     await visit(target,safe,inGit)
     continue
    }
    if(!st.isFile())continue
    if(inGit&&skipGit(safe,name,false))continue
    if(!inGit&&!gitHere&&ignored.has(fold(name)))continue
    const size=Number(st.size)
    if(!Number.isSafeInteger(size)||size>cfg.maxFileBytes)fail('backup_incomplete')
    if(acc.files.length>=cfg.maxFiles)fail('backup_incomplete')
    if(size>cfg.maxBytes-acc.bytes)fail('backup_incomplete')
    // 修改时间可以被改回去，系统的变更时间不行：两个都没变才沿用上次的校验值。
    const mtime=Number(st.mtimeMs),ino=String(st.ino),ctime=String(st.ctimeNs)
    const old=prev?.entries[safe]
    let sha
    if(old&&old.size===size&&old.mtime===mtime&&old.ctime===ctime&&old.ino===ino&&HASH.test(old.sha256))sha=old.sha256
    else sha=await hashFile(target,size)
    const again=await lstat(target,{bigint:true})
    if(again.isSymbolicLink()||!again.isFile()||Number(again.size)!==size||Number(again.mtimeMs)!==mtime||String(again.ino)!==ino)fail('backup_incomplete')
    acc.files.push({path:safe,size,mode:Number(st.mode)&0o777,mtime,ctime,ino,sha256:sha,abs:target})
    acc.bytes+=size
   }
   const after=await lstat(abs,{bigint:true})
   if(after.mtimeNs!==before.mtimeNs||after.ino!==before.ino)fail('backup_incomplete')
  }
  await visit(root,'',false)
 }
 async function dropFresh(fresh){
  const used=new Set()
  for(const m of await listManifests())for(const e of Object.values(m.entries))used.add(e.sha256)
  for(const hash of fresh)if(!used.has(hash))await unlink(blobAt(hash)).catch(()=>{})
 }
 /** 只收指定的几个文件：还原前留底用，不受单个文件大小限制。 */
 async function pick(root,paths,acc){
  for(const path of paths){
   const target=join(root,...path.split('/')),st=await lstat(target,{bigint:true})
   if(st.isSymbolicLink()||!st.isFile())continue
   const size=Number(st.size)
   if(size>cfg.maxBytes-acc.bytes)fail('backup_incomplete')
   acc.files.push({path,size,mode:Number(st.mode)&0o777,mtime:Number(st.mtimeMs),ctime:String(st.ctimeNs),ino:String(st.ino),sha256:await hashFile(target,size),abs:target})
   acc.bytes+=size
  }
 }
 async function saveNow(root,{chat,run,reason,only}={}){
  if(typeof root!=='string'||!root)fail('backup_incomplete')
  const abs=resolve(root)
  if(await tooWideReal(abs))fail('too_wide')
  const fresh=new Set()
  let manTmp=''
  try{
   await checkAncestors(abs)
   const st=await lstat(abs)
   if(st.isSymbolicLink()||!st.isDirectory())fail('backup_incomplete')
   await ensureStore()
   const acc={files:[],bytes:0}
   if(only)await pick(abs,only,acc);else await walk(abs,await previousOf(abs),acc)
   acc.files.sort((a,b)=>order(a.path,b.path))
   let added=0
   const entries=Object.create(null)
   for(const f of acc.files){
    if(await putBlob(f.abs,f.sha256,f.size,fresh))added++
    entries[f.path]={sha256:f.sha256,size:f.size,mode:f.mode,mtime:f.mtime,ctime:f.ctime,ino:f.ino}
   }
   const id=randomUUID()
   const rec={v:1,id,root:abs,chat:typeof chat==='string'?chat:chat??null,run:run??null,reason:typeof reason==='string'?reason:reason??null,
    at:Date.now(),files:acc.files.length,bytes:acc.bytes,entries}
   const dest=manAt(id)
   manTmp=dest+'.'+randomUUID()+'.tmp'
   await writeFile(manTmp,JSON.stringify(rec),{flag:'wx',mode:0o600})
   await chmod(manTmp,0o600).catch(()=>{})
   await rename(manTmp,dest)
   manTmp=''
   return {id,files:rec.files,bytes:rec.bytes,added}
  }catch(e){
   if(manTmp)await unlink(manTmp).catch(()=>{})
   await dropFresh(fresh).catch(()=>{})
   if(e.code==='too_wide'||e.code==='backup_incomplete'||e.code==='bad_limits')throw e
   fail('backup_incomplete',{cause:e})
  }
 }
 async function listNow({chat,root}={}){
  const abs=typeof root==='string'&&root?resolve(root):null
  const rows=(await listManifests())
   .filter(m=>(chat==null||m.chat===chat)&&(abs==null||samePath(m.root,abs)))
   .sort((a,b)=>b.at-a.at||order(b.id,a.id))
   .map(({id,root,chat,run,reason,at,files,bytes})=>({id,root,chat,run,reason,at,files,bytes}))
  return rows
 }
 async function guardRoot(root){
  try{
   const st=await lstat(root)
   if(st.isSymbolicLink()||!st.isDirectory())fail('root_changed')
   await checkAncestors(root)
  }catch(e){if(e.code==='root_changed')throw e;fail('root_changed')}
 }
 async function ensureDir(root,relDir){
  await guardRoot(root)
  let path=root
  for(const name of relDir.split('/').filter(Boolean)){
   path=join(path,name)
   if(!inside(root,path)&&!samePath(path,root))fail('unsafe_path')
   let st
   try{st=await lstat(path)}catch(e){
    if(e.code!=='ENOENT')throw e
    await mkdir(path,{mode:0o755})
    st=await lstat(path)
   }
   if(st.isSymbolicLink()||!st.isDirectory())fail('unsafe_directory')
  }
  await checkAncestors(path)
 }
 async function currentHash(path,size){
  let st
  try{st=await lstat(path,{bigint:true})}catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR')return null;throw e}
  if(st.isSymbolicLink()||!st.isFile())return 'changed'
  if(Number(st.size)!==size)return 'changed'
  return hashFile(path,size)
 }
 async function restoreFile(root,path,want){
  const target=join(root,...path.split('/'))
  if(!inside(root,target))fail('unsafe_path')
  const dir=dirname(target)
  const relDir=relative(root,dir).split(sep).join('/')
  await ensureDir(root,relDir===''? '':relDir)
  let st
  try{st=await lstat(target)}catch(e){if(e.code!=='ENOENT')throw e}
  if(st){
   if(st.isDirectory()&&!st.isSymbolicLink())fail('unsafe_directory')
   // 只摘掉这一层链接本身，绝不顺着写到外面。
   if(st.isSymbolicLink())await unlink(target).catch(()=>rmdir(target))
  }
  const blob=blobAt(want.sha256)
  const bst=await lstat(blob).catch(()=>fail('bad_manifest'))
  if(bst.isSymbolicLink()||!bst.isFile()||Number(bst.size)!==want.size)fail('bad_manifest')
  if(await hashFile(blob,want.size)!==want.sha256)fail('bad_manifest')
  const tmp=join(dir,'.pharness-bak-'+randomUUID()+'.tmp')
  try{
   await copyFile(blob,tmp,constants.COPYFILE_FICLONE|constants.COPYFILE_EXCL)
   await chmod(tmp,want.mode).catch(()=>{})
   if(await hashFile(tmp,want.size)!==want.sha256)fail('bad_manifest')
   try{await rename(tmp,target)}
   catch(e){
    if(process.platform==='win32'){
     const now=await lstat(target).catch(()=>null)
     if(!now||!now.isSymbolicLink()&&!now.isFile())throw e
     // 先挪开再换上，换不上就放回去，中间断了原文件也还在旁边。
     const aside=join(dir,'.pharness-bak-'+randomUUID()+'.tmp')
     await rename(target,aside)
     try{await rename(tmp,target)}catch(x){await rename(aside,target);throw x}
     await unlink(aside).catch(()=>{})
    }else throw e
   }
  }catch(e){
   await unlink(tmp).catch(()=>{})
   throw e
  }
 }
 // 动手前先确认每一级都是真实文件夹、目标不是文件夹、备份内容完好：有一处不行就一个文件都不动。
 async function checkTarget(root,path,want){
  const parts=path.split('/');let at=root
  for(const [i,name] of parts.entries()){
   at=join(at,name)
   const st=await lstat(at).catch(e=>{if(e.code==='ENOENT')return null;throw e})
   if(!st)break
   if(i<parts.length-1?st.isSymbolicLink()||!st.isDirectory():st.isDirectory()&&!st.isSymbolicLink())fail('unsafe_directory')
  }
  if(!want)return
  const blob=blobAt(want.sha256),st=await lstat(blob).catch(()=>fail('bad_manifest'))
  if(st.isSymbolicLink()||!st.isFile()||Number(st.size)!==want.size||await hashFile(blob,want.size)!==want.sha256)fail('bad_manifest')
 }
 // 分支原来只记在 packed-refs 里，后来的命令又写了单独的文件：单独的那份优先，不拿掉分支就还停在新位置。
 async function newRefs(man){
  const packed=man.entries['.git/packed-refs'];if(!packed)return []
  const out=[]
  for(const line of (await readFile(blobAt(packed.sha256),'utf8')).split('\n')){
   const ref=/^[0-9a-f]{40,64} (refs\/\S+)$/.exec(line)?.[1];if(!ref)continue
   const path='.git/'+ref
   try{if(pathOf(path)!==path||man.entries[path])continue}catch{continue}
   if((await lstat(join(man.root,...path.split('/'))).catch(()=>null))?.isFile()){await checkTarget(man.root,path);out.push(path)}
  }
  return out
 }
 async function restoreNow(id,{chat}={}){
  const man=await readManifest(id)
  if(chat!=null&&man.chat!=null&&man.chat!==chat)fail('bad_backup')
  await guardRoot(man.root)
  const todo=[],kept=[]
  for(const path of Object.keys(man.entries).sort(order)){
   const want=man.entries[path]
   const target=join(man.root,...path.split('/'))
   if(!inside(man.root,target))fail('unsafe_path')
   const now=await currentHash(target,want.size)
   if(now===want.sha256)continue
   await checkTarget(man.root,path,want)
   todo.push(path);if(now!==null)kept.push(path)
  }
  const stale=await newRefs(man)
  const backup=await saveNow(man.root,{chat:chat??man.chat,run:man.run,reason:'restore',only:[...kept,...stale]})
  await guardRoot(man.root)
  const done=[]
  try{
   for(const path of todo){done.push(path);await restoreFile(man.root,path,man.entries[path])}
   for(const path of stale){done.push(path);await unlink(join(man.root,...path.split('/')))}
  }catch(cause){
   const old=(await readManifest(backup.id)).entries;let stuck=0
   for(const path of done.reverse())try{
    if(old[path])await restoreFile(man.root,path,old[path])
    else if(!kept.includes(path))await unlink(join(man.root,...path.split('/'))).catch(e=>{if(e.code!=='ENOENT')throw e})
   }catch{stuck++}
   fail(stuck?'restore_partial':'restore_failed',{backup:backup.id,cause})
  }
  return {restored:todo.length+stale.length,backup:backup.id}
 }
 async function storeBytes(){
  let total=0
  async function add(path){
   const st=await lstat(path).catch(()=>null)
   if(st&&st.isFile()&&!st.isSymbolicLink())total+=st.size
  }
  let manNames=[]
  try{manNames=await readdir(mans)}catch{}
  for(const name of manNames)if(MANIFEST.test(name)||MAN_TMP.test(name))await add(join(mans,name))
  async function walkBlobs(abs,depth){
   let names=[]
   try{names=await readdir(abs)}catch{return}
   for(const name of names){
    const p=join(abs,name)
    const st=await lstat(p).catch(()=>null)
    if(!st||st.isSymbolicLink())continue
    if(st.isDirectory()&&depth<2&&SHARD.test(name))await walkBlobs(p,depth+1)
    else if(st.isFile()&&(HASH.test(name)||BLOB_TMP.test(name)))total+=st.size
   }
  }
  await walkBlobs(blobs,0)
  return total
 }
 async function dropManifest(id){
  if(!ID.test(id))return
  await unlink(manAt(id)).catch(()=>{})
 }
 async function gcBlobs(){
  const used=new Set()
  for(const m of await listManifests())for(const e of Object.values(m.entries))used.add(e.sha256)
  let aa=[]
  try{aa=await readdir(blobs)}catch{return}
  for(const a of aa){
   if(!SHARD.test(a))continue
   const da=join(blobs,a)
   const sta=await lstat(da).catch(()=>null)
   if(!sta||sta.isSymbolicLink()||!sta.isDirectory())continue
   let bb=[]
   try{bb=await readdir(da)}catch{continue}
   for(const b of bb){
    if(!SHARD.test(b))continue
    const db=join(da,b)
    const stb=await lstat(db).catch(()=>null)
    if(!stb||stb.isSymbolicLink()||!stb.isDirectory())continue
    let names=[]
    try{names=await readdir(db)}catch{continue}
    for(const name of names){
     const p=join(db,name)
     const st=await lstat(p).catch(()=>null)
     if(!st||st.isSymbolicLink()||!st.isFile())continue
     if(BLOB_TMP.test(name)){await unlink(p).catch(()=>{});continue}
     if(HASH.test(name)&&!used.has(name))await unlink(p).catch(()=>{})
    }
    try{if(!(await readdir(db)).length)await rmdir(db)}catch{}
   }
   try{if(!(await readdir(da)).length)await rmdir(da)}catch{}
  }
  let manNames=[]
  try{manNames=await readdir(mans)}catch{return}
  for(const name of manNames)if(MAN_TMP.test(name))await unlink(join(mans,name)).catch(()=>{})
 }
 async function sweepNow(){
  // 从没备份过就什么都不建。
  if(!await lstat(store).catch(()=>null))return
  const now=Date.now()
  let items=(await listManifests()).sort((a,b)=>b.at-a.at||order(b.id,a.id))
  const keepDays=cfg.keepDays
  const aged=items.filter(m=>now-m.at>keepDays*day)
  for(const m of aged)await dropManifest(m.id)
  items=items.filter(m=>now-m.at<=keepDays*day)
  while(items.length>cfg.keep){
   const old=items.pop()
   await dropManifest(old.id)
  }
  await gcBlobs()
  while(items.length&&await storeBytes()>cfg.maxStore){
   const old=items.pop()
   await dropManifest(old.id)
   await gcBlobs()
  }
 }

 return {
  save:(root,meta)=>serial(()=>saveNow(root,meta)),
  list:meta=>serial(()=>listNow(meta)),
  restore:(id,meta)=>serial(()=>restoreNow(id,meta)),
  sweep:()=>serial(()=>sweepNow())
 }
}
