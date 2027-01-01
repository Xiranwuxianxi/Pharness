import {execFile,spawn as spawnChild} from 'node:child_process'
import {createHash} from 'node:crypto'
import {lstatSync,readFileSync,statSync} from 'node:fs'
import {lstat,mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,writeFile} from 'node:fs/promises'
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'

const exec=promisify(execFile)
const sourceFile=new URL('../sandbox/box.cs',import.meta.url)
const systemRoot=process.env.SystemRoot||'C:\\Windows'
const system32=join(systemRoot,'System32')
const cachePrefix='.pharness-box-'
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const b64=value=>Buffer.from(value,'utf16le').toString('base64')
const asPath=value=>value instanceof URL?fileURLToPath(value):value
const formatError=e=>`${e.stderr?.trim()||e.stdout?.trim()||e.message||e}`
const isOldLauncher=/^\.pharness-box-[a-f0-9]{64}$/
const isFile=file=>{try{return statSync(file).isFile()}catch{return false}}

function verified(file){
 try{
  return lstatSync(dirname(file)).isDirectory()&&lstatSync(file).isFile()&&lstatSync(file+'.sha256').isFile()&&
   hash(readFileSync(file))===readFileSync(file+'.sha256','utf8').trim()
 }catch{return false}
}

async function launcherFor(dir){
 const source=await readFile(sourceFile)
 const digest=hash(source)
 const name=`box-${digest}.exe`
 const cache=join(dir,cachePrefix+digest)
 const exe=join(cache,name)
 if(verified(exe))return exe

 const stage=await mkdtemp(join(dir,cachePrefix+'build-'))
 try{
  const next=join(stage,'next'), input=join(stage,'box.cs'), output=join(next,name)
  await mkdir(next)
  await writeFile(input,source)
  // 每台电脑只编译一次。ARM 上要转译运行，30 秒常常不够。
  const opts={cwd:stage,env:{...process.env,TEMP:stage,TMP:stage},windowsHide:true,timeout:120000}
  const csc=join(systemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  try{
   await exec(csc,['/nologo','/optimize+','/codepage:65001','/target:exe','/out:'+output,input],opts)
  }catch(cscError){
   await rm(output,{force:true})
   const ps=join(system32,'WindowsPowerShell','v1.0','powershell.exe')
   const literal=value=>"'"+value.replaceAll("'","''")+"'"
   const script="$ErrorActionPreference='Stop'; Add-Type -Path "+literal(input)+" -OutputAssembly "+literal(output)+" -OutputType ConsoleApplication"
   try{await exec(ps,['-NoProfile','-NonInteractive','-EncodedCommand',b64(script)],opts)}
   catch(e){throw Error(`csc: ${formatError(cscError)}; Add-Type: ${formatError(e)}`)}
  }
  await writeFile(output+'.sha256',hash(await readFile(output))+'\n',{flag:'wx'})
  // 整个目录一起发布，避免并发进程看到不配对的摘要和程序。
  if(!verified(exe)){
   try{await rename(cache,join(stage,'old'))}catch(e){if(e.code!=='ENOENT'&&!verified(exe))throw e}
   try{await rename(next,cache)}catch(e){if(!verified(exe))throw e}
  }
  if(!verified(exe))throw Error('launcher cache failed verification')
  for(const old of await readdir(dir))if(isOldLauncher.test(old)&&old!==cachePrefix+digest)await rm(join(dir,old),{recursive:true,force:true}).catch(()=>{})
  return exe
 }finally{await rm(stage,{recursive:true,force:true})}
}

// 按 CRT 规则保留引号前与参数末尾的反斜杠。
function quote(arg){
 if(arg&&!/[ \t"]/.test(arg))return arg
 return '"'+arg.replace(/(\\*)"/g,'$1$1\\"').replace(/\\+$/,'$&$&')+'"'
}

function pack(env,key,value){
 for(let i=0;i*16000<value.length;i++)env[key+i]=value.slice(i*16000,(i+1)*16000)
}

function childEnv(env){
 const entries=new Map()
 for(const key of Object.keys(env).sort()){
  const value=env[key]
  if(value===undefined)continue
  if(key.includes('\0')||String(value).includes('\0'))throw TypeError('invalid environment entry')
  const folded=key.toUpperCase()
  if(!entries.has(folded))entries.set(folded,[key,String(value)])
 }
 return entries
}

function program(file,cwd,entries){
 const names=path=>[path,path+'.com',path+'.exe'].find(isFile)
 if(isAbsolute(file)||/[\\/:]/.test(file))return names(resolve(cwd,file))||resolve(cwd,file)
 const path=entries.get('PATH')?.[1]??process.env.PATH??''
 for(const entry of path.split(';')){
  const folder=entry.replace(/^"(.*)"$/,'$1')
  if(!folder)continue
  const found=names(resolve(cwd,folder,file))
  if(found)return found
 }
 return ''
}

// 每个存放目录有自己固定的写入标识，只授给我们指定的文件夹。用登录会话的写法，icacls 和受限令牌都认；
// 真实会话的高位总是 0，这里取非 0，不会撞上。
function grantFor(root){
 const h=createHash('sha256').update('pharness-sandbox:'+root.toLowerCase()).digest()
 return `S-1-5-5-${(h.readUInt32BE(0)|0x40000000)>>>0}-${h.readUInt32BE(4)}`
}

function start(exe,grant,file,args,opts,defaults){
 const {cwd,env,windowsVerbatimArguments=false,windowsHide=false,argv0,shell,stdio,...rest}=opts
 if(shell||Array.isArray(stdio)&&stdio.length>3)throw TypeError('sandbox spawn supports only direct execution and standard handles')
 if(typeof file!=='string'||!file||file.includes('\0'))throw TypeError('invalid program file')
 const work=resolve(asPath(cwd??process.cwd()))
 const entries=childEnv(env??defaults)
 const app=program(file,work,entries)
 const argv=[argv0??(app||file),...args].map(String)
 if(argv.some(a=>a.includes('\0')))throw TypeError('invalid command argument')
 const line=[quote(argv[0]),...argv.slice(1).map(a=>windowsVerbatimArguments?a:quote(a))].join(' ')
 // 子进程的环境不能影响中完整性启动器加载 CLR。
 const launchEnv={SystemRoot:systemRoot}
 const block=[...entries.keys()].sort().map(key=>entries.get(key).join('=')+'\0').join('')
 pack(launchEnv,'BOX_ENV_',b64(block+(block?'\0':'\0\0')))
 const packed=[b64(app),b64(work),b64(line)]
 // 避免 Base64 放大后超过 Windows 的外层命令行长度。
 if(packed.join(' ').length+exe.length>30000){
  for(const [index,key] of ['BOX_APP_','BOX_CWD_','BOX_LINE_'].entries())pack(launchEnv,key,packed[index])
  packed.fill('-')
 }
 return spawnChild(exe,[...packed,windowsHide?'1':'0',grant],{...rest,env:launchEnv,stdio,windowsHide})
}

function capture(child){
 return new Promise((resolve,reject)=>{
  let stdout='',stderr=''
  child.stdout?.setEncoding('utf8').on('data',s=>{stdout+=s})
  child.stderr?.setEncoding('utf8').on('data',s=>{stderr+=s})
  child.once('error',reject)
  child.once('close',code=>resolve({code,stdout,stderr}))
 })
}

const proof=`const fs=require('node:fs'),[plain,low]=process.argv.slice(1)
fs.writeFileSync('inside','ok')
const write=dir=>[()=>fs.writeFileSync(dir+'/file','changed'),()=>fs.renameSync(dir+'/file',dir+'/moved'),()=>fs.writeFileSync(dir+'/created','changed')]
for(const op of [...write(low),...write(plain),()=>fs.unlinkSync(plain+'/file')]){
 try{op()}catch(e){if(e.code==='EACCES'||e.code==='EPERM')continue;throw e}
 throw Error('write outside sandbox succeeded')
}`

// 只有 allow 过的文件夹能写；网络和读取不受此令牌限制。
export function createWinSandbox({dir,env=process.env}){
 const root=typeof dir==='string'&&dir?resolve(dir):null, grant=root?grantFor(root):''
 let pending,launcher

 async function managedFolder(folder,{missing=false}={}){
  if(process.platform!=='win32'||!root)throw Error('Windows sandbox requires a directory')
  const rel=relative(root,resolve(asPath(folder)))
  const parts=rel.split(sep)
  if(!rel||isAbsolute(rel)||parts[0]==='..'||parts[0].toLowerCase().startsWith(cachePrefix)||
   parts.some(part=>/[:*?"<>|\x00-\x1f]|[ .]$/.test(part)))throw Error('folder must be inside the sandbox directory')
  let parent=await realpath(root)
  for(const part of parts){
   const next=join(parent,part)
   try{
    const info=await lstat(next)
    if(!info.isDirectory())throw Error('sandbox path must be a real directory')
    const actual=await realpath(next)
    if(dirname(actual)!==parent||basename(actual).toLowerCase()!==part.toLowerCase())throw Error('sandbox path redirects to another location')
    parent=actual
   }catch(e){if(missing&&e.code==='ENOENT')return null;throw e}
  }
  return parent
 }

 async function allow(folder){
  const path=await managedFolder(folder)
  // 递归改标签前检查链接，避免把目录外的对象降成 Low。
  const dirs=[path]
  while(dirs.length){
   const parent=dirs.pop()
   for(const name of await readdir(parent)){
    const file=join(parent,name)
    const info=await lstat(file)
    if(info.isSymbolicLink()||!info.isDirectory()&&info.nlink>1)throw Error('sandbox folder contains a link')
    if(info.isDirectory()){
     if(await realpath(file)!==file)throw Error('sandbox folder contains a redirected directory')
     dirs.push(file)
    }
   }
  }
  // S-1-3-4 是文件夹的主人：有的盘只给了“修改”权限，补全后才改得了等级标签。
  await exec(join(system32,'icacls.exe'),[path,'/grant','*'+grant+':(OI)(CI)M','*S-1-3-4:(OI)(CI)F','/Q'],{windowsHide:true})
  await exec(join(system32,'icacls.exe'),[path,'/setintegritylevel','(OI)(CI)L','/T','/C','/Q','/L'],{windowsHide:true})
 }

 async function initialize(){
  if(process.platform!=='win32'||!root)throw Error('Windows sandbox requires a directory')
  await mkdir(root,{recursive:true})
  const exe=await launcherFor(root)
  const scratch=await mkdtemp(join(root,'.pharness-probe-'))
  try{
   const box=join(scratch,'inside'), outside=[join(scratch,'plain'),join(scratch,'low')]
   await mkdir(box)
   for(const dir of outside){await mkdir(dir);await writeFile(join(dir,'file'),'keep')}
   // 有一份故意标成 Low：用户的文件夹可能早被别的工具标过，这种也不能改。
   const icacls=join(system32,'icacls.exe')
   await exec(icacls,[outside[1],'/grant','*S-1-3-4:(OI)(CI)F','/Q'],{windowsHide:true})
   await exec(icacls,[outside[1],'/setintegritylevel','(OI)(CI)L','/T','/Q'],{windowsHide:true})
   await allow(box)
   const result=await capture(start(exe,grant,process.execPath,['-e',proof,...outside],{
    cwd:box,env:{SystemRoot:systemRoot,TEMP:box,TMP:box},windowsHide:true,timeout:10000
   },env))
   if(result.code!==0)throw Error(result.stderr.trim()||`sandbox proof exited with ${result.code}`)
   if(await readFile(join(box,'inside'),'utf8')!=='ok')throw Error('sandbox proof could not write inside')
   for(const dir of outside)if((await readdir(dir)).join()!=='file'||await readFile(join(dir,'file'),'utf8')!=='keep')throw Error('sandbox proof changed the outside directory')
  }finally{await rm(scratch,{recursive:true,force:true})}
  launcher=exe
  return {ok:true}
 }

 function ready(){
  if(launcher&&!verified(launcher))launcher=pending=null
  return pending??=initialize().catch(e=>({ok:false,why:formatError(e)}))
 }

 function spawn(file,args=[],opts={}){
  if(!Array.isArray(args)){opts=args??opts;args=[]}
  if(!launcher)throw Error('await a successful sandbox.ready() before spawning')
  if(!verified(launcher)){
   launcher=pending=null
   throw Error('launcher cache changed; call sandbox.ready() to rebuild it')
  }
  return start(launcher,grant,file,args,opts,env)
 }

 /** 沙箱里的程序动不动得了这个文件夹。别的工具标成 Low 又给了全部权限的，Windows 仍允许删除，这种不能放心用沙箱。 */
 async function safeFrom(folder){
  if(!(await ready()).ok)return false
  const result=await capture(spawn(launcher,['probe',resolve(asPath(folder))],{cwd:root,env:{SystemRoot:systemRoot},windowsHide:true,timeout:10000}))
  return result.code===0
 }

 async function clean(folder){
  const path=await managedFolder(folder,{missing:true})
  if(!path)return
  const state=await ready()
  if(!state.ok)throw Error(state.why)
  // 只展开一次路径变量，目录名里的 cmd 元字符不会变成命令。
  const result=await capture(spawn(join(system32,'cmd.exe'),['/d','/v:off','/c','rd','/s','/q','"%BOX_CLEAN_TARGET%"'],{
   cwd:root,env:{SystemRoot:systemRoot,BOX_CLEAN_TARGET:path},windowsHide:true,windowsVerbatimArguments:true,timeout:30000
  }))
  if(result.code!==0)throw Error(result.stderr.trim()||`sandbox clean exited with ${result.code}`)
  if(await managedFolder(folder,{missing:true}))throw Error('sandbox clean left the directory in place')
 }

 return {ready,allow,spawn,clean,safeFrom}
}
