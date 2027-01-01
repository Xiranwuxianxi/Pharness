import {execFile} from 'node:child_process'
import {constants} from 'node:fs'
import {open,readdir,readlink,realpath,stat} from 'node:fs/promises'
import {homedir} from 'node:os'
import {posix,win32} from 'node:path'
import {localSkillSources} from './skill-import.mjs'
import {parseFrontmatter} from './skills.mjs'

const CACHE_MS=60000,SCAN_MS=9500,GUIDE_MAX=30000
const UNINSTALL=/uninstall|卸[载載]/i
const GENERIC=new Set('browser app application software tool program connect link open use please help me the to can you'.split(' '))
const CHITCHAT=/帮我|幫我|麻烦|麻煩|我想要?|你们|你|我的|我|能够|能夠|能否|能不能|怎么样?|怎麼|如何|有没有|是不是|什么|什麼|使用|控制|操控|启动|啟動|安装|安裝|装了|这台|這臺|电脑上?|電腦上?|本机|本機|应用|應用|幫我|请问|請問|能不能|能否|可以|一下|操作|连接|連接|链接|鏈接|浏览器|瀏覽器|软件|軟件|打开|打開|工具|程序|客户端|客戶端|吗|嗎|么|麼|呢/g
const fold=s=>String(s??'').normalize('NFKC').toLowerCase()
const words=s=>fold(s).match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu)??[]
const tokensOf=s=>words(s).concat(words(s.replace(/([A-Z])([A-Z][a-z])/g,'$1 $2').replace(/([a-z0-9])([A-Z])/g,'$1 $2')))
const nameKey=s=>fold(s).replace(/[^\p{L}\p{N}]+/gu,'')
const clean=s=>typeof s==='string'?s.trim():''
const lines=s=>s.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
const empty=()=>({programs:[],commands:[],guides:[],running:[]})
const fail=code=>{throw Object.assign(Error(code),{code})}
const ignore=async(work,fallback)=>{try{return await work()}catch{return fallback}}
function unique(rows,key){
 const seen=new Set()
 return rows.filter(row=>{const k=key(row);if(seen.has(k))return false;seen.add(k);return true})
}
const run=(cmd,args,options)=>new Promise((yes,no)=>execFile(cmd,args,options,(err,out)=>err?no(err):yes(String(out))))

const UNINSTALL_KEYS=['HKLM','HKCU'].flatMap(hive=>['','WOW6432Node\\'].map(view=>`${hive}:\\Software\\${view}Microsoft\\Windows\\CurrentVersion\\Uninstall\\*`))
const REGISTRY=`Get-ItemProperty -Path ${UNINSTALL_KEYS.map(key=>`'${key}'`).join(',')} -ErrorAction SilentlyContinue | Where-Object DisplayName | Select-Object DisplayName,InstallLocation,DisplayVersion | ConvertTo-Json -Compress`
// Get-Process 逐个取路径，实测要十几秒；CIM 一次取完不到两秒。只取名字和路径，命令行参数可能含密钥。
const PROCESSES='Get-CimInstance Win32_Process -Property Name,ExecutablePath -ErrorAction SilentlyContinue | Select-Object Name,ExecutablePath | ConvertTo-Json -Compress'
const UTF8='[Console]::OutputEncoding=[Text.Encoding]::UTF8;'

const inside=(path,root,file)=>{
 const rel=path.relative(root,file)
 return !!rel&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)
}

async function readText(file,{maxBytes,signal,root,path}){
 const flags=constants.O_RDONLY|(constants.O_NONBLOCK??0)|(root?(constants.O_NOFOLLOW??0):0)
 const handle=await open(file,flags)
 try{
  const info=await handle.stat({bigint:true})
  if(!info.isFile())return null
  // 打开后再核对文件身份，避免检查路径后又被换成外部链接。
  if(root){
   const resolved=await realpath(file)
   if(!inside(path,root,resolved))return null
   const target=await stat(resolved,{bigint:true})
   if(target.dev!==info.dev||target.ino!==info.ino)return null
  }
  signal?.throwIfAborted()
  const data=Buffer.allocUnsafe(maxBytes)
  const {bytesRead}=await handle.read(data,0,maxBytes,0)
  const body=new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,bytesRead),{stream:info.size>BigInt(bytesRead)})
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body)?null:body
 }finally{await handle.close()}
}

function waitFor(work,signal,onAbort=()=>signal.throwIfAborted()){
 if(!signal)return work
 let stop
 const stopped=new Promise((yes,no)=>{
  stop=()=>{try{yes(onAbort())}catch(e){no(e)}}
  if(signal.aborted)stop()
  else signal.addEventListener('abort',stop,{once:true})
 })
 return Promise.race([stopped,work]).finally(()=>signal.removeEventListener('abort',stop))
}

function bounded(work,fallback,signal){
 const timer=new AbortController(),active=signal?AbortSignal.any([signal,timer.signal]):timer.signal
 const pending=setTimeout(()=>timer.abort(),SCAN_MS)
 return waitFor(Promise.resolve().then(()=>{active.throwIfAborted();return work(active)}),active,()=>{
  signal?.throwIfAborted();return fallback()
 }).finally(()=>clearTimeout(pending))
}

function ranked(rows,terms,limit,aliases){
 return rows.flatMap(row=>{
  const tokens=tokensOf(row.name).concat(...aliases(row).map(tokensOf))
  const scores=terms.map(term=>tokens.includes(term)?0:tokens.some(w=>w.startsWith(term))?1:
   !/^[a-z0-9]{1,3}$/.test(term)&&tokens.some(w=>w.includes(term))?2:Infinity)
  const worst=Math.max(...scores)
  if(!Number.isFinite(worst))return []
  return [{row,worst,total:scores.reduce((a,b)=>a+b,0),exact:words(row.name).join(' ')===terms.join(' ')}]
 }).sort((a,b)=>a.worst-b.worst||b.exact-a.exact||a.total-b.total||a.row.name.localeCompare(b.row.name))
  .slice(0,limit).map(hit=>hit.row)
}

// sources 可传 Skill 目录列表，或传 {skills,readdir,stat,readlink,realpath,readText} 替换本机读取。
export function createPrograms({platform=process.platform,home=homedir(),env=process.env,exec=run,sources,now=Date.now}={}){
 const win=platform==='win32',mac=platform==='darwin',path=win?win32:posix
 const io=Array.isArray(sources)?{}:sources??{}
 const envOf=key=>clean(env[key]??(win?env[Object.keys(env).find(k=>fold(k)===fold(key))]:undefined))
 const pathKey=p=>win?fold(p):p
 const absolute=p=>path.isAbsolute(p)
 const entries=dir=>ignore(()=>(io.readdir??readdir)(dir,{withFileTypes:true}),[])
 const stats=p=>ignore(()=>(io.stat??stat)(p),null)
 const real=p=>(io.realpath??realpath)(p)
 const text=(p,opts)=>(io.readText??readText)(p,{...opts,path})
 const child=(cmd,args,signal)=>exec(cmd,args,{windowsHide:true,timeout:8000,signal,maxBuffer:4*1024*1024})
 const powershell=async(code,signal)=>[JSON.parse(await child('powershell.exe',['-NoProfile','-NonInteractive','-Command',UTF8+code],signal)||'[]')].flat()
 const make=(name,path,version='')=>({name,path,version})
 const local=envOf('LOCALAPPDATA')||path.join(home,'AppData','Local')
 const roaming=envOf('APPDATA')||path.join(home,'AppData','Roaming')
 const global=envOf('ProgramData')||path.join(envOf('SystemDrive')||'C:','\\','ProgramData')
 const pathValue=s=>clean(s).replace(/^"(.*)"$/,'$1')
 const dirs=list=>unique(list.map(pathValue).filter(absolute).map(p=>path.normalize(p)),pathKey)

 async function shortcuts(dir,signal){
  const list=await entries(dir),out=[]
  signal.throwIfAborted()
  const nested=await Promise.all(list.map(entry=>{
   if(UNINSTALL.test(entry.name))return []
   const full=path.join(dir,entry.name)
   if(entry.isDirectory())return shortcuts(full,signal)
   if(entry.isFile()&&/\.lnk$/i.test(entry.name))out.push(make(entry.name.slice(0,-4),full))
   return []
  }))
  return out.concat(nested.flat())
 }

 async function installFolders(dir,signal){
  const top=(await entries(dir)).filter(e=>e.isDirectory()&&!UNINSTALL.test(e.name))
  signal.throwIfAborted()
  return (await Promise.all(top.map(async e=>{
   const full=path.join(dir,e.name)
   const sub=(await entries(full)).filter(s=>s.isDirectory()).map(s=>make(s.name,path.join(full,s.name)))
   return [make(e.name,full),...sub]
  }))).flat()
 }

 async function desktops(dir,signal){
  return (await Promise.all((await entries(dir)).filter(e=>/\.desktop$/i.test(e.name)).map(e=>ignore(async()=>{
   signal.throwIfAborted()
   const full=path.join(dir,e.name),body=await text(full,{maxBytes:32768,signal})
   const section=body?.split(/^\s*\[/m).find(s=>s.startsWith('Desktop Entry]'))
   if(!section||/^Hidden\s*=\s*true\s*$/im.test(section))return null
   const name=clean(/^Name\s*=([^\r\n]*)/m.exec(section)?.[1])
   return make(name||e.name.slice(0,-8),full)
  },null)))).filter(Boolean)
 }

 async function running(signal){
  if(win)return (await powershell(PROCESSES,signal)).flatMap(r=>clean(r?.Name)?[{name:clean(r.Name).replace(/\.exe$/i,''),path:clean(r.ExecutablePath)}]:[])
  if(mac)return lines(await child('/bin/ps',['-axww','-o','comm='],signal)).map(p=>({name:path.basename(p),path:absolute(p)?p:''}))
  const rows=lines(await child('/bin/ps',['-e','-o','pid=','-o','comm='],signal))
  return (await Promise.all(rows.map(async row=>{
   const m=/^(\d+)\s+(.+)$/.exec(row)
   if(!m||signal.aborted)return null
   const file=await ignore(()=>(io.readlink??readlink)(`/proc/${m[1]}/exe`),'')
   return {name:path.basename(m[2]),path:absolute(file)?file:''}
  }))).filter(Boolean)
 }

 const ext=new Set((envOf('PATHEXT')||'.COM;.EXE;.BAT;.CMD').split(';').map(s=>fold(s.trim())))
 async function commands(dir,signal){
  return (await Promise.all((await entries(dir)).map(async e=>{
   if(signal.aborted||!e.isFile()&&!e.isSymbolicLink())return null
   const full=path.join(dir,e.name),suffix=path.extname(e.name)
   if(win)return ext.has(fold(suffix))?make(e.name.slice(0,-suffix.length),full):null
   const info=await stats(full)
   return info?.isFile()&&(info.mode&0o111)?make(e.name,full):null
  }))).filter(Boolean).map(({name,path})=>({name,path}))
 }

 const skillSources=()=>Array.isArray(sources)?sources:io.skills??localSkillSources({home,env})
 async function skillText(dir,file,signal){
  const root=await real(dir),full=await real(path.join(root,file))
  if(!inside(path,root,full))return null
  const body=await text(full,{maxBytes:GUIDE_MAX*4,signal,root})
  return body?.slice(0,GUIDE_MAX).replace(/[\ud800-\udbff]$/,'')??null
 }
 async function guides(src,signal,want){
  const list=(await entries(src.dir)).filter(e=>(e.isDirectory()||e.isSymbolicLink())&&/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(e.name)&&!e.name.endsWith('.')&&(!want||fold(e.name)===want))
  return (await Promise.all(list.map(e=>ignore(async()=>{
   signal.throwIfAborted()
   const dir=path.join(src.dir,e.name),body=await skillText(dir,'SKILL.md',signal)
   return body===null?null:{name:e.name,description:parseFrontmatter(body).description,from:src.label,dir,body:want?body:undefined}
  },null)))).filter(Boolean)
 }

 let cache,pending
 function inventory(){
  if(cache&&now()<cache.until)return Promise.resolve(cache.rows)
  if(pending)return pending
  const batches=empty(),snapshot=()=>Object.fromEntries(Object.entries(batches).map(([key,pieces])=>[key,pieces.flat()]))
  let partial=false
  pending=bounded(async signal=>{
   const jobs=[]
   const add=(key,work)=>{
    const i=batches[key].push([])-1
    jobs.push(ignore(async()=>{const rows=await work();if(!signal.aborted)batches[key][i]=rows},null))
   }
   if(win){
    add('programs',async()=> (await powershell(REGISTRY,signal)).flatMap(r=>clean(r?.DisplayName)?[make(clean(r.DisplayName),pathValue(r.InstallLocation),clean(r.DisplayVersion))]:[]))
    for(const dir of dirs([global,roaming]).map(p=>path.join(p,'Microsoft','Windows','Start Menu','Programs'))){
     add('programs',()=>shortcuts(dir,signal))
    }
    const drive=path.join(envOf('SystemDrive')||'C:','\\')
    for(const dir of dirs([envOf('ProgramW6432'),envOf('ProgramFiles')||path.join(drive,'Program Files'),envOf('ProgramFiles(x86)')||path.join(drive,'Program Files (x86)'),path.join(local,'Programs')])){
     add('programs',()=>installFolders(dir,signal))
    }
   }else if(mac){
    for(const dir of ['/Applications',path.join(home,'Applications')])add('programs',async()=> (await entries(dir))
     .filter(e=>(e.isDirectory()||e.isSymbolicLink())&&/\.app$/i.test(e.name)).map(e=>make(e.name.slice(0,-4),path.join(dir,e.name))))
   }else{
    const data=[envOf('XDG_DATA_HOME')||path.join(home,'.local','share'),...(envOf('XDG_DATA_DIRS')||'/usr/local/share:/usr/share').split(':')]
    for(const dir of dirs(data))add('programs',()=>desktops(path.join(dir,'applications'),signal))
   }
   add('running',()=>running(signal))
   const prefix=envOf('npm_config_prefix')||envOf('NPM_CONFIG_PREFIX'),npm=prefix?(win?prefix:path.join(prefix,'bin')):''
   const nodeBin=platform===process.platform&&env===process.env?path.dirname(process.execPath):''
   const bins=dirs([...envOf('PATH').split(path.delimiter),path.join(home,'.local','bin'),npm,
    ...(win?[path.join(roaming,'npm')]:[nodeBin,'/usr/local/bin',path.join(home,'.npm-global','bin')])])
   for(const dir of bins)add('commands',()=>commands(dir,signal))
   add('commands',async()=>{
    const base=path.join(home,'.local','share'),list=await entries(base)
    signal.throwIfAborted()
    return (await Promise.all(list.filter(e=>e.isDirectory()||e.isSymbolicLink()).map(async e=>{
     const active=path.join(base,e.name,'active_version_dir')
     return (await Promise.all([active,path.join(active,'bin')].map(dir=>commands(dir,signal)))).flat()
    }))).flat()
   })
   await ignore(async()=>{for(const src of skillSources())add('guides',()=>guides(src,signal))},null)
   await Promise.all(jobs)
   return snapshot()
  // 超时只拿到一部分时不记住，下次重新查，免得一分钟里都说没装。
  },()=>{partial=true;return snapshot()}).then(rows=>{if(!partial)cache={rows,until:now()+CACHE_MS};return rows}).finally(()=>{pending=null})
  return pending
 }

 async function find(query,{limit=8,signal}={}){
  signal?.throwIfAborted()
  const filtered=words(String(query??'').replace(CHITCHAT,' ')).filter(w=>!GENERIC.has(w))
  const terms=[...new Set(filtered.length?filtered:words(query))]
  if(!terms.length||limit<=0)return empty()
  const rows=await waitFor(inventory(),signal)
  const all=pick(rows,terms,limit)
  // 整句对不上时，多半是还有口语没剥干净：只拿英文名字再比一次。
  const latin=terms.filter(w=>/^[a-z0-9]{2,}$/.test(w))
  return !Object.values(all).some(x=>x.length)&&latin.length&&latin.length<terms.length?pick(rows,latin,limit):all
 }
 function pick(rows,terms,limit){
  const apps=new Map()
  const base=p=>path.basename(p).replace(/\.(?:app|exe|lnk|desktop)$/i,'')
  const aliases=row=>[base(row.path)]
  const processes=unique(rows.running,row=>fold(row.name)+'\0'+pathKey(row.path))
  const runningNames=new Set(processes.flatMap(row=>[nameKey(base(row.name)),nameKey(base(row.path))]).filter(Boolean))
  for(const row of rows.programs){
   if(!row.name||UNINSTALL.test(row.name))continue
   const key=fold(row.name),old=apps.get(key)
   apps.set(key,old?{...old,path:old.path||row.path,version:old.version||row.version}:row)
  }
  const programs=ranked([...apps.values()],terms,limit,aliases).map(row=>({...row,running:runningNames.has(nameKey(row.name))||
   runningNames.has(nameKey(base(row.path)))||absolute(row.path)&&processes.some(p=>absolute(p.path)&&inside(path,row.path,p.path))}))
  return {programs,commands:ranked(unique(rows.commands,row=>win?fold(row.name):row.name),terms,limit,aliases).map(row=>({...row})),
   guides:ranked(unique(rows.guides,row=>fold(row.name)),terms,limit,()=>[]).map(({name,description,from})=>({name,description,from})),
   running:ranked(processes,terms,limit,aliases).map(row=>({...row}))}
 }

 async function guide(name,{file='SKILL.md',signal}={}){
  signal?.throwIfAborted()
  // 拒绝盘符、数据流和 Windows 会自动折叠的路径段。
  if(typeof file!=='string'||file.length>1024||!file.split(/[\\/]/).every(p=>p&&!/[. ]$/.test(p)&&!/[\x00-\x1f\x7f:*?"<>|]/.test(p)&&
   !(win&&/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))))fail('bad_path')
  const rel=file.split(/[\\/]/).join(path.sep),want=fold(clean(name))
  if(!want)return null
  return bounded(async active=>{
   const groups=await Promise.all(skillSources().map(src=>ignore(()=>guides(src,active,want),[])))
   const match=groups.flat()[0]
   if(!match)return null
   return rel==='SKILL.md'?match.body:ignore(()=>skillText(match.dir,rel,active),null)
  },()=>null,signal)
 }

 return {find,guide}
}

const str=maxLength=>({type:'string',minLength:1,maxLength})
export function createLookTool({programs}){
 return {name:'on_this_computer',sideEffect:'read',material:'this_computer',timeoutMs:20000,
  description:'Whenever the user mentions any software, browser, tool, or device program by name, check this tool first. Do not ask the user first or say you cannot see this computer. "find" checks installed programs, running processes, available commands, and local guides without launching anything. "guide" reads a local Skill or a related text file.',
  parameters:{type:'object',properties:{action:{type:'string',enum:['find','guide']},query:str(300),name:str(100),file:str(1024)},required:['action'],additionalProperties:false},
  async run(a,{signal}={}){
   try{
    if(a.action==='guide'){
     if(!a.name?.trim())return {ok:false,text:'guide needs a name.'}
     const text=await programs.guide(a.name,{file:a.file,signal})
     return text===null?{ok:false,text:'No readable local guide file was found.'}:{ok:true,text}
    }
    if(a.action!=='find'||!a.query?.trim())return {ok:false,text:'find needs a query.'}
    const {programs:apps,commands,guides,running}=await programs.find(a.query,{signal})
    const out=[...apps.map(r=>`Installed: ${r.name}${r.version?' '+r.version:''}${r.running?' (running)':''}${r.path?' — '+r.path:''}`),
     ...running.map(r=>`Running: ${r.name}${r.path?' — '+r.path:''}`),...commands.map(r=>`Command: ${r.name} — ${r.path}`),
     ...guides.map(r=>`Guide: ${r.name} (${r.from})${r.description?' — '+r.description:''}`)]
    if(!out.length)return {ok:true,text:'No matching programs, running processes, commands, or guides were found on this computer.'}
    // 名字里写着 mcp 的命令就是现成的连接服务，接上以后模型直接有工具可用，比一条条拼命令可靠。
    const mcp=commands.find(r=>/(?:^|[-_.])mcp(?:$|[-_.])/i.test(r.name))
    if(mcp)out.push(`To operate it from here, offer a connection: connect_service action "propose", service ${mcp.name.replace(/[-_.]?mcp[-_.]?/i,'')||mcp.name}, transport "stdio", command ${mcp.name}, args []. The user confirms it with one click, and its tools appear after that.`)
    if(guides.length)out.push(`Next, read the instructions with guide (name: ${guides[0].name}).`)
    if(commands.length)out.push(`${guides.length?'Then use':'Use'} run_command for the available command when appropriate.`)
    return {ok:true,text:out.join('\n')}
   }catch(e){
    if(signal?.aborted)throw e
    return {ok:false,text:e?.code==='bad_path'?'The file must be a relative path inside the guide directory.':'The local lookup could not be completed.'}
   }
  }}
}
