// 本地 Skill 发现、导入与安装。只读取文件内容，永不执行脚本。
import {createHash,randomBytes} from 'node:crypto'
import {statSync} from 'node:fs'
import {lstat,mkdir,mkdtemp,readdir,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {parseFrontmatter} from './skills.mjs'

const NAME=/^[a-z0-9][a-z0-9._-]{0,63}$/i
const RESERVED=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|clock\$|conin\$|conout\$)(?:\.|$)/i
const MAX_FILES=1000
const MAX_FILE=2*1024*1024
const MAX_TOTAL=20*1024*1024
const MAX_SKILL_MD=80000
const MARKER='.pharness-source.json'
const EXEC_EXTS=new Set(['exe','dll','com','scr','msi','bat','cmd','lnk','pif','cpl','hta','vbs','vbe','jse','wsf','wsh','msc','msp','mst','sys','drv','ocx','reg','so','dylib'])
const SCRIPT_EXTS=new Set(['sh','bash','zsh','fish','ksh','csh','ps1','psm1','psd1','py','js','mjs','cjs','ts','tsx','jsx','rb','pl','pm','php','lua','r','ahk','applescript'])
const SOURCE_ERRORS=new Set(['bad_path','too_many_files','file_too_large','total_too_large','read_error'])

const CANDIDATES=[
 ['claude','Claude Code','.claude/skills'],
 ['agents','通用目录','.agents/skills'],
 ['codex','Codex','.codex/skills'],
 ['workbuddy','WorkBuddy','.workbuddy/skills'],
 ['gemini','Gemini','.gemini/skills'],
 ['antigravity','Antigravity','.gemini/antigravity/skills'],
 ['opencode','OpenCode','.config/opencode/skills'],
 ['cursor','Cursor','.cursor/skills'],
 ['qoder','Qoder','.qoder/skills'],
 ['kimi','Kimi','.kimi/skills'],
 ['pi','Pi','.pi/agent/skills'],
 ['grok','Grok','.grok/skills'],
 ['windsurf','Windsurf','.codeium/windsurf/skills'],
 ['hermes','Hermes','.hermes/skills']
]

const fail=code=>{throw Object.assign(Error(code),{code})}
const checkAbort=signal=>{if(signal?.aborted)fail('aborted')}
const sha256=buf=>createHash('sha256').update(buf).digest('hex')
const isName=name=>typeof name==='string'&&NAME.test(name)&&!/[. ]$/.test(name)&&!RESERVED.test(name)
const segment=part=>typeof part==='string'&&part.length>0&&part.length<=255&&
 !part.includes('\\')&&!part.includes('/')&&!part.includes(':')&&
 !/[\x00-\x1f\x7f]/.test(part)&&!part.startsWith('.')&&!/[. ]$/.test(part)&&!RESERVED.test(part)
// 点开头的配置、依赖目录和缓存不属于 Skill 内容：略过它们，不因此放弃整个 Skill。
const SKIP_DIRS=new Set(['node_modules','__pycache__','venv'])
const wantedEntry=name=>segment(name)&&!SKIP_DIRS.has(name.toLowerCase())
const extOf=path=>{
 const base=path.slice(path.lastIndexOf('/')+1),i=base.lastIndexOf('.')
 return i>0?base.slice(i+1).toLowerCase():''
}
const isExecutable=path=>EXEC_EXTS.has(extOf(path))
const isScript=path=>SCRIPT_EXTS.has(extOf(path))
const foldPath=path=>path.normalize('NFC').toLowerCase()
const decodeUtf8=buf=>{
 try{return new TextDecoder('utf-8',{fatal:true}).decode(buf)}catch{fail('invalid_utf8')}
}

function safeRelPath(raw){
 if(typeof raw!=='string'||!raw||raw.length>1024||raw.includes('\\'))fail('bad_path')
 if(raw.startsWith('/')||/^[A-Za-z]:/.test(raw)||/[\x00-\x1f\x7f:]/.test(raw))fail('bad_path')
 const parts=raw.split('/')
 if(!parts.every(segment))fail('bad_path')
 return raw
}

function registerPath(map,path){
 const parts=path.split('/')
 for(let i=1;i<=parts.length;i++){
  const p=parts.slice(0,i).join('/'),key=foldPath(p),type=i===parts.length?'file':'dir'
  const prev=map.get(key)
  if(prev){
   if(prev.path!==p||prev.type!==type||type==='file')fail('path_collision')
   continue
  }
  map.set(key,{path:p,type})
 }
}

/** 只列出实际存在的本地 Skill 来源目录。 */
export function localSkillSources({home=homedir(),env=process.env}={}){
 const out=[]
 for(const [id,label,rel] of CANDIDATES){
  const dir=join(home,rel)
  let st
  try{st=statSync(dir)}catch{continue}
  if(st.isDirectory())out.push({id,label,dir})
 }
 return out
}

/** 限量并行，结果顺序与输入一致。 */
async function pooled(list,fn,limit=24){
 const out=new Array(list.length)
 let next=0
 await Promise.all(Array.from({length:Math.min(limit,list.length)},async()=>{while(next<list.length){const i=next++;out[i]=await fn(list[i])}}))
 return out
}

async function readSkillDir(root,signal,tick){
 checkAbort(signal)
 const mdPath=join(root,'SKILL.md')
 let mdStat
 try{mdStat=await lstat(mdPath)}catch{return {reason:'missing_skill_md'}}
 if(mdStat.isSymbolicLink())return {reason:'link'}
 if(!mdStat.isFile())return {reason:'missing_skill_md'}
 if(mdStat.size>MAX_SKILL_MD)return {reason:'skill_md_too_large'}
 let mdBuf
 try{mdBuf=await readFile(mdPath)}catch{return {reason:'read_error'}}
 if(mdBuf.length>MAX_SKILL_MD)return {reason:'skill_md_too_large'}
 let mdText
 try{mdText=decodeUtf8(mdBuf)}catch(err){return {reason:err.code}}
 const {description}=parseFrontmatter(mdText)
 const hash=sha256(mdBuf)
 // 清点只看目录项，不逐个取大小：上千个 Skill 也能几秒内列完；大小限制在真正导入时再查。
 let files=0,hasScripts=false,links=0
 const walk=async(dir,rel)=>{
  let entries
  try{entries=await readdir(dir,{withFileTypes:true})}catch{fail('read_error')}
  for(const e of entries){
   await tick()
   if(!wantedEntry(e.name))continue
   const relPath=rel?`${rel}/${e.name}`:e.name
   if(e.isSymbolicLink()){links++;continue}
   if(e.isDirectory()){await walk(join(dir,e.name),relPath);continue}
   if(!e.isFile()||isExecutable(relPath))continue
   if(++files>MAX_FILES)fail('too_many_files')
   if(isScript(relPath))hasScripts=true
  }
 }
 try{await walk(root,'')}catch(err){
  if(err&&SOURCE_ERRORS.has(err.code))return {reason:err.code}
  throw err
 }
 return {description,hash,updated:mdStat.mtimeMs,files,hasScripts,links,dir:root}
}

async function scanCore({sources,installed=[],signal}={}){
 if(!Array.isArray(sources))fail('bad_args')
 checkAbort(signal)
 const installedSet=new Set()
 for(const item of Array.isArray(installed)?installed:[]){
  const name=typeof item==='string'?item:item&&typeof item.name==='string'?item.name:null
  if(name)installedSet.add(name.toLowerCase())
 }
 const groups=new Map(),sourceStats=[],skipped=[],locations=new Map()
 let ops=0
 const tick=async()=>{
  if(++ops%50===0)await new Promise(r=>setImmediate(r))
  checkAbort(signal)
 }
 // 同一个真实目录常被好几个工具的联接指到：只读一次。
 const infos=new Map()
 const infoOf=root=>{
  const key=foldPath(root)
  let p=infos.get(key)
  if(!p){p=readSkillDir(root,signal,tick);p.catch(()=>{});infos.set(key,p)}
  return p
 }
 const locate=async(dir,name)=>{
  checkAbort(signal)
  const entryPath=join(dir,name)
  let lst
  try{lst=await lstat(entryPath)}catch{return {name}}
  if(!lst.isSymbolicLink())return lst.isDirectory()?{name,root:entryPath}:{name}
  // 各家工具常用联接共用同一份 Skill：解析到真实目录再读，目录内部的链接仍然一律不跟。
  try{
   const resolved=await realpath(entryPath),tst=await lstat(resolved)
   return tst.isSymbolicLink()||!tst.isDirectory()?{name,badLink:true}:{name,root:resolved}
  }catch{return {name,badLink:true}}
 }
 for(const src of sources){
  if(!src||typeof src!=='object'||typeof src.id!=='string'||typeof src.label!=='string'||typeof src.dir!=='string')fail('bad_args')
  let entries
  try{entries=await readdir(src.dir)}catch{
   sourceStats.push({id:src.id,label:src.label,count:0})
   continue
  }
  entries.sort()
  // 先并行读，再按原来的顺序合并，结果与逐个读完全一致。
  const located=await pooled(entries,entryName=>locate(src.dir,entryName))
  await pooled(located,x=>x.root&&isName(x.name)?infoOf(x.root):null)
  let count=0
  for(const {name:entryName,root,badLink} of located){
   await tick()
   if(badLink){
    skipped.push({source:src.id,name:entryName,reason:'link'})
    continue
   }
   if(!root)continue
   if(!isName(entryName)){
    skipped.push({source:src.id,name:entryName,reason:'bad_name'})
    continue
   }
   const info=await infoOf(root)
   if(info.reason){
    skipped.push({source:src.id,name:entryName,reason:info.reason})
    continue
   }
   count++
   if(info.links)skipped.push({source:src.id,name:entryName,reason:'symlink'})
   const key=entryName.toLowerCase()
   let group=groups.get(key)
   if(!group){
    group={name:entryName,description:info.description,variants:[]}
    groups.set(key,group)
   }
   const existing=group.variants.find(v=>v.hash===info.hash)
   if(existing){
    if(!existing.also.includes(src.label))existing.also.push(src.label)
    continue
   }
   const id=createHash('sha256').update(`pharness-skill-v1\0${src.id}\0${entryName}\0${info.hash}`).digest('hex')
   const variant={
    id,source:src.id,label:src.label,updated:info.updated,hash:info.hash,
    files:info.files,hasScripts:info.hasScripts,also:[],
    _dir:root,_nameKey:key,_sourceId:src.id
   }
   group.variants.push(variant)
   locations.set(id,variant)
  }
  sourceStats.push({id:src.id,label:src.label,count})
 }
 const skills=[]
 for(const group of groups.values()){
  group.variants.sort((a,b)=>b.updated-a.updated)
  const variants=group.variants.map(v=>({
   id:v.id,source:v.source,label:v.label,updated:v.updated,hash:v.hash,
   files:v.files,hasScripts:v.hasScripts,also:[...v.also]
  }))
  skills.push({
   name:group.name,description:group.description,
   hasScripts:variants.some(v=>v.hasScripts),
   installed:installedSet.has(group.name.toLowerCase()),
   variants
  })
 }
 skills.sort((a,b)=>a.name.toLowerCase()<b.name.toLowerCase()?-1:a.name.toLowerCase()>b.name.toLowerCase()?1:0)
 return {result:{sources:sourceStats,total:skills.length,skills,skipped},locations}
}

/** 扫描本地来源，按名字（不分大小写）合并，按 SKILL.md 内容合并 variant。 */
export async function scanLocalSkills({sources,installed=[],signal}={}){
 const list=sources===undefined?localSkillSources():sources
 const {result}=await scanCore({sources:list,installed,signal})
 return result
}

async function ensureRoot(destRoot){
 if(typeof destRoot!=='string'||!destRoot.trim())fail('bad_args')
 const root=resolve(destRoot)
 let st
 try{st=await lstat(root)}catch(err){
  if(err?.code!=='ENOENT')fail('bad_dest')
  try{await mkdir(root,{recursive:true})}catch{fail('bad_dest')}
  try{st=await lstat(root)}catch{fail('bad_dest')}
 }
 if(st.isSymbolicLink())fail('link')
 if(!st.isDirectory())fail('bad_dest')
 return root
}

async function findExisting(root,name){
 let names
 try{names=await readdir(root)}catch{fail('bad_dest')}
 const wanted=name.toLowerCase()
 const matches=names.filter(n=>n.toLowerCase()===wanted)
 if(!matches.length)return null
 if(matches.length>1)fail('exists')
 const picked=matches.includes(name)?name:matches[0]
 return {name:picked,path:join(root,picked)}
}

function prepareFiles(files){
 if(!Array.isArray(files))fail('bad_args')
 if(files.length>MAX_FILES)fail('too_many_files')
 const seen=new Map(),prepared=[],skipped=[]
 let total=0
 for(const item of files){
  if(!item||typeof item!=='object'||typeof item.path!=='string'||!Buffer.isBuffer(item.data))fail('bad_args')
  const path=safeRelPath(item.path)
  registerPath(seen,path)
  if(isExecutable(path)){skipped.push({path,reason:'executable'});continue}
  if(item.data.length>MAX_FILE)fail('file_too_large')
  if(total+item.data.length>MAX_TOTAL)fail('total_too_large')
  total+=item.data.length
  prepared.push({path,data:item.data})
 }
 const md=prepared.find(f=>f.path==='SKILL.md')
 if(!md)fail('missing_skill_md')
 if(md.data.length>MAX_SKILL_MD)fail('skill_md_too_large')
 decodeUtf8(md.data)
 return {prepared,skipped}
}

function normalizeSource(source){
 if(!source||typeof source!=='object')fail('bad_args')
 const out={}
 for(const key of ['kind','label','slug','owner','version']){
  const value=source[key]
  if(value!==undefined&&typeof value!=='string')fail('bad_args')
  out[key]=typeof value==='string'?value.slice(0,500):''
 }
 return out
}

/** 校验并原子写入一个 Skill 目录（先写临时目录，再改名）。 */
export async function installSkillFiles({destRoot,name,files,source,overwrite=false}={}){
 if(!isName(name))fail('bad_name')
 const src=normalizeSource(source)
 const {prepared,skipped}=prepareFiles(files)
 const root=await ensureRoot(destRoot)
 const existing=await findExisting(root,name)
 if(existing){
  let st
  try{st=await lstat(existing.path)}catch{fail('bad_dest')}
  if(st.isSymbolicLink())fail('link')
  if(!st.isDirectory()){if(overwrite)fail('not_directory');fail('exists')}
  if(!overwrite)fail('exists')
  // 没有安装标记的是用户自己写的：覆盖后找不回来，不动它。
  try{if(!(await lstat(join(existing.path,MARKER))).isFile())fail('not_managed')}catch{fail('not_managed')}
 }
 const temp=await mkdtemp(join(root,'.tmp-'))
 try{
  for(const dir of new Set(prepared.map(f=>dirname(join(temp,...f.path.split('/'))))))await mkdir(dir,{recursive:true})
  const written=await Promise.allSettled(prepared.map(f=>writeFile(join(temp,...f.path.split('/')),f.data,{flag:'wx',mode:0o644})))
  if(written.some(r=>r.status==='rejected'))throw Error('write')
  const marker={
   managedBy:'pharness',module:'skill-import',name,
   source:src,createdAt:new Date().toISOString(),
   files:prepared.map(f=>f.path)
  }
  await writeFile(join(temp,MARKER),JSON.stringify(marker,null,2),{flag:'wx',mode:0o644})
 }catch{
  await rm(temp,{recursive:true,force:true}).catch(()=>{})
  fail('write_failed')
 }
 const final=join(root,name)
 if(!existing){
  try{await rename(temp,final)}catch{
   await rm(temp,{recursive:true,force:true}).catch(()=>{})
   fail('write_failed')
  }
 }else{
  const backup=join(root,`.bak-${randomBytes(8).toString('hex')}`)
  try{await rename(existing.path,backup)}catch{
   await rm(temp,{recursive:true,force:true}).catch(()=>{})
   fail('write_failed')
  }
  try{
   await rename(temp,final)
  }catch{
   try{
    try{await lstat(final);await rm(final,{recursive:true,force:true})}catch{}
    await rename(backup,existing.path)
   }catch{}
   await rm(temp,{recursive:true,force:true}).catch(()=>{})
   fail('write_failed')
  }
  await rm(backup,{recursive:true,force:true}).catch(()=>{})
 }
 return {name,files:prepared.length,skipped}
}

// 本机导入时，超过大小上限的附件（多是示例视频和图片）略过，说明和其余文件照常导入。
async function readVariantFiles(root,signal){
 const files=[]
 let omitted=0
 let total=0
 const walk=async(dir,rel)=>{
  let names
  try{names=await readdir(dir)}catch{fail('read_error')}
  names.sort()
  for(const name of names){
   checkAbort(signal)
   if(!wantedEntry(name))continue
   const abs=join(dir,name),relPath=rel?`${rel}/${name}`:name
   let st
   try{st=await lstat(abs)}catch{fail('read_error')}
   if(st.isSymbolicLink())continue
   if(st.isDirectory()){await walk(abs,relPath);continue}
   if(!st.isFile())continue
   if(isExecutable(relPath))continue
   if(relPath!=='SKILL.md'&&(st.size>MAX_FILE||total+st.size>MAX_TOTAL)){omitted++;continue}
   if(files.length+1>MAX_FILES)fail('too_many_files')
   let data
   try{data=await readFile(abs)}catch{fail('read_error')}
   if(data.length>MAX_FILE)fail('file_too_large')
   if(total+data.length>MAX_TOTAL)fail('total_too_large')
   total+=data.length
   files.push({path:relPath,data})
  }
 }
 await walk(root,'')
 files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)
 const md=files.find(f=>f.path==='SKILL.md')
 if(!md)fail('missing_skill_md')
 if(md.data.length>MAX_SKILL_MD)fail('skill_md_too_large')
 decodeUtf8(md.data)
 return {files,omitted}
}

/** 只接受扫描得到的 name/variant id，内部重新扫描定位后安装。 */
export async function importSkills({picks=[],sources,destRoot,overwrite=false,signal}={}){
 if(!Array.isArray(picks))fail('bad_args')
 if(typeof destRoot!=='string'||!destRoot.trim())fail('bad_args')
 const list=sources===undefined?localSkillSources():sources
 const {locations}=await scanCore({sources:list,installed:[],signal})
 const imported=[],skipped=[]
 let ops=0
 const tick=async()=>{
  if(++ops%50===0)await new Promise(r=>setImmediate(r))
  checkAbort(signal)
 }
 // 不同的 Skill 互不相干，几个一起写；同名的只认第一个，避免两份同时落到一个目录。
 const taken=new Set()
 const results=await pooled(picks,async pick=>{
  await tick()
  const raw=pick&&typeof pick.name==='string'?pick.name:''
  if(!isName(raw)){
   return {name:raw.slice(0,64),reason:'bad_name'}
  }
  const variantId=pick&&typeof pick.variant==='string'?pick.variant:''
  const location=locations.get(variantId)
  if(!location||location._nameKey!==raw.toLowerCase()){
   return {name:raw,reason:'not_found'}
  }
  if(taken.has(location._nameKey))return {name:raw,reason:'exists'}
  taken.add(location._nameKey)
  try{
   const {files,omitted}=await readVariantFiles(location._dir,signal)
   const md=files.find(f=>f.path==='SKILL.md')
   if(!md||sha256(md.data)!==location.hash)fail('changed')
   await installSkillFiles({
    destRoot,name:raw,files,overwrite,
    source:{kind:'local',label:location.label,slug:location._sourceId,owner:'',version:''}
   })
   return {name:raw,omitted}
  }catch(err){
   if(err?.code==='aborted')throw err
   return {name:raw,reason:typeof err?.code==='string'?err.code:'error'}
  }
 },8)
 const partial=[]
 for(const r of results){
  if(r.reason)skipped.push(r)
  else{imported.push(r.name);if(r.omitted)partial.push(r.name)}
 }
 return {imported,skipped,partial}
}

/** 读出来源标记；手工放进去的 Skill 没有标记，返回 null。 */
export async function skillOrigin(dir){
 try{
  const st=await lstat(join(dir,MARKER))
  if(!st.isFile()||st.size>200000)return null
  const m=JSON.parse(await readFile(join(dir,MARKER),'utf8'))
  if(m?.managedBy!=='pharness'||!m.source||typeof m.source!=='object')return null
  const files=Array.isArray(m.files)?m.files.filter(f=>typeof f==='string'):[]
  const text=(v,n)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,n):''
  return {kind:text(m.source.kind,20),label:text(m.source.label,80),slug:text(m.source.slug,64),owner:text(m.source.owner,80),version:text(m.source.version,64),files:files.length,hasScripts:files.some(isScript)}
 }catch{return null}
}

/** 只删除由本模块安装（含 .pharness-source.json 标记）的目录。 */
export async function removeSkill({destRoot,name}={}){
 if(typeof destRoot!=='string'||!destRoot.trim())fail('bad_args')
 if(!isName(name))fail('bad_name')
 const root=resolve(destRoot)
 let rst
 try{rst=await lstat(root)}catch{fail('not_managed')}
 if(rst.isSymbolicLink()||!rst.isDirectory())fail('not_managed')
 let names
 try{names=await readdir(root)}catch{fail('not_managed')}
 const match=names.includes(name)?name:names.find(n=>n.toLowerCase()===name.toLowerCase())
 if(!match)fail('not_managed')
 const target=join(root,match)
 let st
 try{st=await lstat(target)}catch{fail('not_managed')}
 if(st.isSymbolicLink()||!st.isDirectory())fail('not_managed')
 let mst
 try{mst=await lstat(join(target,MARKER))}catch{fail('not_managed')}
 if(mst.isSymbolicLink()||!mst.isFile())fail('not_managed')
 await rm(target,{recursive:true,force:true})
 return {name:match}
}
