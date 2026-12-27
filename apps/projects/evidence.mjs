// Bot 工作目录巡检：快照只存清单（路径、大小、修改时间），变化时生成差异优先、已脱敏的证据包。
// 纯 Node 内置模块。git 一律 execFile（不经 shell），找不到 git 或不是仓库时退回目录遍历。
// 证据只作为不可信参考数据交给模型，所有给模型看的文本都用英文。
import {execFile} from 'node:child_process'
import {lstat,readdir,open} from 'node:fs/promises'
import {join,relative,sep} from 'node:path'
import {WRITE_FILTER} from './memory.mjs'

export const EVIDENCE_MAX=6000
export const SNIPPET_MAX=1500
const SNIPPET_FILES=10
const TEXT_MAX_BYTES=64*1024
const NUL_PROBE=8*1024
const DIFF_FILES=60
export const IGNORED_DIRS=new Set(['.git','node_modules','target','dist','build','.venv','venv','__pycache__','vendor','.next','.cache','coverage'])
const SENSITIVE=/^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|kdbx)|.*secret.*|.*credential.*|id_rsa.*|id_ed25519.*|\.npmrc|\.pypirc|\.netrc)$/i
const GIT_BASE=['--no-optional-locks','-c','core.fsmonitor=false','-c','core.quotePath=false']
const DIFF_FLAGS=['--no-ext-diff','--no-textconv','--no-color']

// 任一路径段命中敏感名单（不区分大小写）就永不读取内容，只列路径。
export function isSensitive(rel){
 return String(rel).split(/[\\/]+/).filter(Boolean).some(part=>SENSITIVE.test(part))
}
// 规则路径 glob：\ → /、不区分大小写，支持 *（不跨目录）、**（跨目录）、?；拒绝 ..、绝对路径、盘符与空段。
// 入参可以是数组、规范 JSON 数组字符串或换行文本；返回小写、去重前的规范数组（最多 10 条）。
export function normalizePaths(input){
 let list
 if(Array.isArray(input))list=input
 else if(input==null||input==='')list=[]
 else if(typeof input==='string'){
  const text=input.trim()
  if(!text)list=[]
  else if(text.startsWith('[')){try{list=JSON.parse(text)}catch{throw Error('路径过滤规则无效')}}
  else list=text.split(/\r?\n/)
 }else throw Error('路径过滤规则无效')
 if(!Array.isArray(list)||list.some(x=>typeof x!=='string'))throw Error('路径过滤规则无效')
 const out=[]
 for(const raw of list){
  const p=raw.trim().replace(/\\/g,'/')
  if(!p)continue
  if(p.length>300)throw Error('路径过滤规则无效：单条不能超过 300 个字符')
  if(p.startsWith('/')||/^[a-zA-Z]:/.test(p)||p.split('/').some(seg=>seg===''||seg==='.'||seg==='..'))
   throw Error('路径过滤规则无效：请使用工作目录内的相对路径，不支持 ..、绝对路径或盘符')
  const low=p.toLowerCase()
  if(out.includes(low))continue
  if(out.length>=10)throw Error('路径过滤规则最多 10 条')
  out.push(low)
 }
 return out
}
function globToRegExp(pattern){
 const escaped=pattern.replace(/[.+^${}()|[\]\\]/g,'\\$&')
 const src=escaped.replace(/\*\*\/|\*\*|\*|\?/g,m=>m==='**/'?'(?:.*/)?':m==='**'?'.*':m==='*'?'[^/]*':'[^/]')
 return new RegExp('^'+src+'$')
}
// 无规则返回 null（全部命中）；否则返回忽略大小写的匹配函数。
export function compileGlobs(patterns){
 const list=(patterns||[]).map(p=>String(p).toLowerCase())
 if(!list.length)return null
 const res=list.map(globToRegExp)
 return rel=>{const r=String(rel).replace(/\\/g,'/').toLowerCase();return res.some(re=>re.test(r))}
}
// 先按行脱敏：命中 WRITE_FILTER 的整行替换；私钥块从 BEGIN 到 END 整段替换。
export function redact(text){
 let inKey=false
 return String(text??'').split('\n').map(line=>{
   if(inKey){if(/-----END [A-Z ]*PRIVATE KEY-----/.test(line))inKey=false;return '[redacted]'}
   if(/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)){inKey=!/-----END [A-Z ]*PRIVATE KEY-----/.test(line);return '[redacted]'}
   return WRITE_FILTER.test(line)?'[redacted]':line
 }).join('\n')
}
// 截断到 max 个字符（按码点，不切开代理对），超出时以 [truncated] 结尾。
export function truncate(text,max){
 const chars=Array.from(String(text??''))
 if(chars.length<=max)return chars.join('')
 const mark='\n[truncated]'
 return chars.slice(0,Math.max(0,max-mark.length)).join('')+mark
}
const size=s=>Array.from(s).length

function git(cwd,args,opts={}){
 const cmd=opts.git||'git'
 return new Promise((resolve,reject)=>{
   execFile(cmd,[...GIT_BASE,...args],{cwd,timeout:opts.timeout??3000,maxBuffer:512*1024,windowsHide:true,encoding:'utf8',
     env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C'}},(error,stdout)=>{
     if(error)reject(error);else resolve(stdout)
   })
 })
}
async function statOf(path){
 try{const s=await lstat(path);return s.isFile()?[s.size,Math.trunc(s.mtimeMs)]:[-1,0]}
 catch{return [-1,0]}
}
const literal=paths=>paths.map(p=>':(literal)'+p)

// 解析 git status --porcelain -z：重命名条目后面紧跟原路径。
function parseStatus(out){
 const parts=out.split('\0'),items=[]
 for(let i=0;i<parts.length;i++){
   const entry=parts[i]
   if(entry.length<4)continue
   const code=entry.slice(0,2),path=entry.slice(3)
   if(code[0]==='R'||code[0]==='C')i++
   items.push([path,code.trim()||'M'])
 }
 return items
}
async function gitSnapshot(dir,opts){
 let top
 // 找不到 git（ENOENT）或不是仓库（非零退出码）都退回目录遍历；超时等其他错误让本次检查失败。
 try{top=(await git(dir,['rev-parse','--show-toplevel'],opts)).trim()}catch(e){
   if(e?.code==='ENOENT'||typeof e?.code==='number')return null
   throw e
 }
 if(!top)return null
 let head=''
 try{head=(await git(dir,['rev-parse','--verify','-q','HEAD'],opts)).trim()}catch{head=''}
 // 路径规则相对工作目录；git 清单路径相对仓库根，先去掉工作目录前缀再匹配。
 const base=relative(top,dir).split(sep).join('/')
 const outer=opts.match||null
 const match=outer?rel=>{
  const r=String(rel).replace(/\\/g,'/')
  const local=!base?r:r===base?'':r.startsWith(base+'/')?r.slice(base.length+1):null
  return local!==null&&outer(local)
 }:null
 // 路径规则在写入快照前生效：未匹配的文件既不进清单，也不占 maxFiles 名额。
 const all=parseStatus(await git(dir,['status','--porcelain','-uall','-z','--','.'],opts)).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)
 const items=match?all.filter(([rel])=>match(rel)):all
 const max=opts.maxFiles??2000,dirty=[]
 for(const [rel,status] of items.slice(0,max)){
   const [bytes,mtime]=await statOf(join(top,...rel.split('/')))
   dirty.push([rel,status,bytes,mtime])
 }
 const snap={v:1,kind:'git',head,dirty}
 if(items.length>max)snap.truncated=true
 return {snap,top}
}
async function dirSnapshot(dir,opts){
 const maxFiles=opts.maxFiles??2000,maxDepth=opts.maxDepth??8,deadline=Date.now()+(opts.timeBudgetMs??3000)
 const match=opts.match||null,files=[]
 let truncated=false,seen=0
 async function walk(abs,depth){
   if(truncated)return
   let entries
   try{entries=await readdir(abs,{withFileTypes:true})}catch{return}
   entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
   for(const entry of entries){
     if(truncated)return
     if(++seen%64===0&&Date.now()>deadline){truncated=true;return}
     const path=join(abs,entry.name)
     let st
     try{st=await lstat(path)}catch{continue}
     if(st.isSymbolicLink())continue
     if(st.isDirectory()){
       if(IGNORED_DIRS.has(entry.name))continue
       if(depth+1>=maxDepth){truncated=true;continue}
       await walk(path,depth+1)
     }else if(st.isFile()){
       const rel=relative(dir,path).split(sep).join('/')
       if(match&&!match(rel))continue
       if(files.length>=maxFiles){truncated=true;return}
       files.push([rel,st.size,Math.trunc(st.mtimeMs)])
     }
   }
 }
 await walk(dir,0)
 if(Date.now()>deadline)truncated=true
 files.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)
 const snap={v:1,kind:'dir',files}
 if(truncated)snap.truncated=true
 return snap
}
// 采集当前快照（对象 + 仓库根目录）。git 不可用或不是仓库时用目录遍历。
async function capture(dir,opts={}){
 const match=opts.match??compileGlobs(normalizePaths(opts.paths??opts.patterns??[]))
 const passed=match===opts.match?opts:{...opts,match}
 const repo=await gitSnapshot(dir,passed)
 if(repo)return repo
 return {snap:await dirSnapshot(dir,passed),top:dir}
}
export async function takeSnapshot(dir,opts={}){
 return JSON.stringify((await capture(dir,opts)).snap)
}
function parseSnapshot(text){
 try{const s=JSON.parse(text);return s&&s.v===1&&(s.kind==='git'||s.kind==='dir')?s:null}catch{return null}
}

// 小文本文件头部片段：大小、NUL 字节与敏感名单都在读取前判断。
async function snippet(top,rel){
 if(isSensitive(rel))return null
 let handle
 try{
   const path=join(top,...rel.split('/'))
   const st=await lstat(path)
   if(!st.isFile()||st.size>TEXT_MAX_BYTES)return null
   handle=await open(path,'r')
   const buf=Buffer.alloc(Math.min(st.size,TEXT_MAX_BYTES))
   const {bytesRead}=await handle.read(buf,0,buf.length,0)
   const data=buf.subarray(0,bytesRead)
   if(data.subarray(0,NUL_PROBE).includes(0))return null
   return truncate(redact(data.toString('utf8')),SNIPPET_MAX)
 }catch{return null}
 finally{await handle?.close().catch(()=>{})}
}
function numstat(out){
 const map=new Map(),parts=out.split('\0')
 for(let i=0;i<parts.length;i++){
   const m=/^(-|\d+)\t(-|\d+)\t(.*)$/.exec(parts[i])
   if(!m)continue
   let path=m[3]
   if(path===''){i+=2;path=parts[i]??''}
   map.set(path,[m[1]==='-'?null:Number(m[1]),m[2]==='-'?null:Number(m[2])])
 }
 return map
}
function nameStatus(out){
 const parts=out.split('\0').filter(x=>x!==''),list=[]
 for(let i=0;i<parts.length;i++){
   const code=parts[i]
   if(!/^[A-Z]\d*$/.test(code))continue
   if(code[0]==='R'||code[0]==='C'){list.push([parts[i+2],code[0]]);i+=2}
   else{list.push([parts[i+1],code[0]]);i++}
 }
 return list
}
// 按“变更清单 → 提交日志/统计 → diff 片段 → 文件片段”的优先级顺序填满上限，后面的段落先被截断。
function assemble(sections,max=EVIDENCE_MAX){
 let out=''
 for(const part of sections){
   if(!part)continue
   const next=(out?out+'\n\n':'')+part
   if(size(next)<=max){out=next;continue}
   out=truncate(next,max)
   break
 }
 return out
}
const fileLine=(code,rel,stat)=>{
 if(isSensitive(rel))return code+' '+rel+' [skipped-sensitive]'
 const [adds,dels]=stat||[]
 return code+' '+rel+(adds!=null||dels!=null?' (+'+(adds??0)+' -'+(dels??0)+')':'')
}

async function gitEvidence(dir,top,prev,snap,opts,match){
 // 仓库根到工作目录的前缀：git 输出的路径相对仓库根，规则路径相对工作目录，过滤前先去掉该前缀。
 const base=relative(top,dir).split(sep).join('/')
 const toDir=rel=>{
  const r=String(rel).replace(/\\/g,'/')
  if(!base)return r
  return r===base?'':r.startsWith(base+'/')?r.slice(base.length+1):null
 }
 const allowed=rel=>{const r=toDir(rel);return r!==null&&(!match||match(r))}
 const literalIn=paths=>literal(paths.map(toDir).filter(x=>x!=null&&x!==''))
 const changes=new Map(),sections=[],stats={adds:0,dels:0}
 let commits='',diffStat='',diff='',headChanged=prev.head!==snap.head
 if(headChanged&&prev.head&&snap.head){
   const range=prev.head+'..'+snap.head
   try{
     // 路径规则先于 diff/stat：未匹配的文件不进变化清单，也不送给 diff。
     const status=nameStatus(await git(dir,['diff',...DIFF_FLAGS,'--name-status','-z',range,'--','.'],opts)).filter(([rel])=>allowed(rel))
     const counts=numstat(await git(dir,['diff',...DIFF_FLAGS,'--numstat','-z',range,'--','.'],opts))
     for(const [rel,code] of status)changes.set(rel,{code,stat:counts.get(rel)})
     if(status.length){
       const matched=status.map(([rel])=>rel),safeAll=matched.filter(rel=>!isSensitive(rel))
       // 路径参数相对当前目录（dir），不是仓库根；过滤后的 rel 仍是仓库根相对，供快照/清单一致使用。
       commits=(await git(dir,['log','--oneline','--no-decorate','-n','20',range,'--',...literalIn(matched.slice(0,200))],opts)).trim()
       if(safeAll.length)diffStat=(await git(dir,['diff',...DIFF_FLAGS,'--stat',range,'--',...literalIn(safeAll.slice(0,200))],opts)).trim()
       const safe=safeAll.slice(0,DIFF_FILES)
       if(safe.length)diff=(await git(dir,['diff',...DIFF_FLAGS,'--unified=0',range,'--',...literalIn(safe)],opts)).trim()
     }
   }catch{commits='(commit range unavailable)'}
 }else if(headChanged&&snap.head&&!prev.head){
   try{
     const paths=(snap.dirty||[]).map(([rel])=>rel).filter(allowed).slice(0,200)
     commits=(await git(dir,['log','--oneline','--no-decorate','-n','20',snap.head,'--',...(paths.length?literalIn(paths):['.'])],opts)).trim()
   }catch{}
 }
 // 未提交变化：只看本次新出现或大小/时间有变化的条目。
 const before=new Map((prev.dirty||[]).map(([rel,status,bytes,mtime])=>[rel,status+'|'+bytes+'|'+mtime]))
 const dirtyChanged=snap.dirty.filter(([rel,status,bytes,mtime])=>allowed(rel)&&before.get(rel)!==status+'|'+bytes+'|'+mtime)
 const cleaned=(prev.dirty||[]).filter(([rel])=>allowed(rel)&&!snap.dirty.some(d=>d[0]===rel)&&!changes.has(rel))
 let uncommitted=new Map(),patch=''
 if(dirtyChanged.length&&snap.head){
   try{
     uncommitted=numstat(await git(dir,['diff',...DIFF_FLAGS,'--numstat','-z','HEAD','--','.'],opts))
     const tracked=dirtyChanged.filter(([rel,status])=>status!=='??'&&!isSensitive(rel)).map(([rel])=>rel).slice(0,DIFF_FILES)
     if(tracked.length)patch=(await git(dir,['diff',...DIFF_FLAGS,'--unified=0','HEAD','--',...literalIn(tracked)],opts)).trim()
   }catch{}
 }
 for(const [rel,status] of dirtyChanged){
   const code=status==='??'?'A':status.includes('D')?'D':status.includes('A')?'A':'M'
   changes.set(rel,{code,stat:uncommitted.get(rel)||changes.get(rel)?.stat,dirty:true})
 }
 for(const [rel] of cleaned)if(!headChanged)changes.set(rel,{code:'M',stat:null})
 if(!changes.size)return null
 for(const {stat} of changes.values()){stats.adds+=stat?.[0]??0;stats.dels+=stat?.[1]??0}
 const ordered=[...changes.entries()].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)
 const short=h=>h?h.slice(0,7):'(none)'
 const sensitive=ordered.filter(([rel])=>isSensitive(rel)).length
 sections.push('Workdir changes (untrusted evidence):\nRepository: git, base HEAD '+short(prev.head)+' -> '+short(snap.head)+
   (snap.truncated?'\nRepository has many changed files; only the first '+snap.dirty.length+' were checked.':'')+
   (sensitive?'\nSensitive files skipped (names only, contents not read): '+sensitive:'')+
   '\nChanged files:\n'+ordered.map(([rel,c])=>fileLine(c.code,rel,c.stat)).join('\n'))
 if(commits||diffStat)sections.push(redact([commits?'Commits:\n'+commits:'',diffStat?'Stat:\n'+diffStat:''].filter(Boolean).join('\n\n')))
 const diffs=[diff,patch].filter(Boolean).join('\n')
 if(diffs)sections.push('Diff:\n'+redact(diffs))
 const snippets=[]
 for(const [rel,c] of ordered){
   if(snippets.length>=SNIPPET_FILES)break
   if(!c.dirty||c.code!=='A')continue
   const text=await snippet(top,rel)
   if(text)snippets.push('--- '+rel+'\n'+text)
 }
 if(snippets.length)sections.push('File snippets:\n'+snippets.join('\n\n'))
 return {evidence:assemble(sections),files:ordered.map(([rel])=>rel),skippedSensitive:sensitive,...stats}
}
async function dirEvidence(dir,prev,snap,match){
 const allowed=rel=>!match||match(rel)
 const before=new Map((prev.files||[]).map(([rel,bytes,mtime])=>[rel,bytes+'|'+mtime]))
 const now=new Set(snap.files.map(f=>f[0]))
 const added=[],modified=[],removed=[]
 for(const [rel,bytes,mtime] of snap.files){
   if(!allowed(rel))continue
   if(!before.has(rel))added.push(rel)
   else if(before.get(rel)!==bytes+'|'+mtime)modified.push(rel)
 }
 // 被截断的快照只比较两次都覆盖到的范围，避免把未扫描到的文件当成删除。
 const limit=snap.truncated&&snap.files.length?snap.files.at(-1)[0]:null
 for(const [rel] of prev.files)if(allowed(rel)&&!now.has(rel)&&(limit==null||rel<=limit))removed.push(rel)
 if(!added.length&&!modified.length&&!removed.length)return null
 const lines=[...added.map(r=>['A',r]),...modified.map(r=>['M',r]),...removed.map(r=>['D',r])].sort((a,b)=>a[1]<b[1]?-1:a[1]>b[1]?1:0)
 const sensitive=lines.filter(([,rel])=>isSensitive(rel)).length
 const sections=['Workdir changes (untrusted evidence):\nDirectory snapshot: '+added.length+' added, '+modified.length+' modified, '+removed.length+' removed'+
   (snap.truncated?'\nDirectory is large; only the first '+snap.files.length+' files were checked.':'')+
   (sensitive?'\nSensitive files skipped (names only, contents not read): '+sensitive:'')+
   '\nChanged files:\n'+lines.map(([code,rel])=>fileLine(code,rel)).join('\n')]
 const snippets=[]
 for(const [code,rel] of lines){
   if(snippets.length>=SNIPPET_FILES)break
   if(code==='D')continue
   const text=await snippet(dir,rel)
   if(text)snippets.push('--- '+rel+'\n'+text)
 }
 if(snippets.length)sections.push('File snippets:\n'+snippets.join('\n\n'))
 return {evidence:assemble(sections),files:lines.map(l=>l[1]),skippedSensitive:sensitive,adds:added.length,dels:removed.length}
}
// 对比上一次快照：
// - 没有可用的旧快照（或类型变了）→ {baseline:true, snapshot}，只建基线；
// - 无变化（或变化都不在路径规则内）→ {changed:false, snapshot}；
// - 有变化 → {changed:true, snapshot, evidence, files, adds, dels, skippedSensitive}。
export async function checkChanges(dir,previous,opts={}){
 const match=compileGlobs(normalizePaths(opts.paths??opts.patterns??[]))
 const {snap,top}=await capture(dir,{...opts,match})
 const snapshot=JSON.stringify(snap)
 const prev=previous?parseSnapshot(previous):null
 if(!prev||prev.kind!==snap.kind)return {baseline:true,changed:false,snapshot}
 const found=snap.kind==='git'?await gitEvidence(dir,top,prev,snap,opts,match):await dirEvidence(dir,prev,snap,match)
 if(!found)return {changed:false,snapshot}
 return {changed:true,snapshot,...found}
}
// 写进聊天的精简证据头（≤ 500 字）：变化文件数、前 5 个路径与增删统计，完整证据只在任务卡里。
export function evidenceHead(result){
 if(!result?.changed)return ''
 const files=result.files||[]
 const skipped=Number(result.skippedSensitive||0)
 const text='Workdir changes: '+files.length+' file(s) (+'+(result.adds||0)+' -'+(result.dels||0)+')'+
   (skipped?' (skipped '+skipped+' sensitive file(s))':'')+'\n'+
   files.slice(0,5).map(f=>'- '+f).join('\n')+(files.length>5?'\n- …':'')+'\nSee the task card for the full evidence.'
 return truncate(text,500)
}
