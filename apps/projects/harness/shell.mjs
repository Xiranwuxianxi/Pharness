// 命令执行：只按参数数组启动程序，不经过 shell 解释（Windows 上由 cmd.exe 转发，同样禁止元字符）。
// 三档判定：allow（白名单内的只读/测试/构建命令，直接运行）、ask（必须由用户逐条批准）、deny（永远拒绝）。
// 环境变量只保留运行所需的少数几项，密钥类变量一律不传。
import {spawn as spawnChild} from 'node:child_process'
import {statSync} from 'node:fs'
import {win32 as pathWin32} from 'node:path'

export const SHELL_LIMITS=Object.freeze({maxArgs:24,maxArgLength:400,timeoutMs:120000,maxTimeoutMs:600000,minTimeoutMs:5000,maxOutput:20000})
const fail=code=>{throw Object.assign(Error(code),{code})}
const PROGRAM=/^[a-z0-9][a-z0-9._+-]{0,63}$/
// Windows 上要交给 cmd.exe 转发，参数里不能出现这些字符。
const WIN_UNSAFE=/["%^&|<>!\r\n\0]/
const INTERPRETER=/^(?:node|nodejs|python|python3|py|ruby|perl|php|deno|bun)$/
// 永远不运行：shell 解释器、网络下载、提权、系统与磁盘操作、进程清理。
const DENY=new Set(['rm','del','erase','rmdir','rd','format','diskpart','shutdown','reboot','halt','poweroff','reg','regedit','regsvr32','rundll32','mshta','wscript','cscript',
 'powershell','powershell_ise','pwsh','cmd','command','bash','sh','zsh','fish','ksh','csh','tcsh','wsl','docker','podman','kubectl','helm','terraform','ansible','vagrant',
 'ssh','scp','sftp','ftp','telnet','nc','ncat','netcat','curl','wget','aria2c','invoke-webrequest','bitsadmin','certutil','schtasks','at','crontab','systemctl','service','launchctl',
 'osascript','open','xdg-open','start','explorer','taskkill','kill','killall','pkill','sudo','su','doas','runas','chmod','chown','chgrp','mkfs','dd','mount','umount','iptables','netsh',
 'route','ifconfig','ip','arp','ping','tracert','traceroute','nslookup','dig','net','net1','sc','wmic','bcdedit','vssadmin','wevtutil','setx','pathping','sfc','dism','winget','choco','scoop','brew','apt','apt-get','yum','dnf','pacman','apk','gem','pip','pip3','pipx','poetry','conda'])
// 白名单：第一个参数必须匹配，其余参数只做通用检查。
const ALLOW={
 npm:/^(?:test|t|ls|ll|la|outdated|explain)$/,
 npx:/^(?:--version|-v)$/,
 yarn:/^(?:test|why|list)$/,
 pnpm:/^(?:test|list|why)$/,
 git:/^(?:status|diff|log|show|branch|ls-files|rev-parse|blame|describe|shortlog|whatchanged|cat-file|grep|check-ignore|check-attr|diff-tree|name-rev|rev-list|count-objects|verify-commit|verify-tag)$/,
 cargo:/^(?:test|check|build|clippy|fmt|tree|metadata|bench|doc|nextest)$/,
 go:/^(?:test|build|vet|fmt|list|version|env|tool)$/,
 node:/^(?:--test|--version|-v)$/,
 python:/^(?:--version|-V)$/,
 python3:/^(?:--version|-V)$/,
 py:/^(?:--version|-V)$/,
 mvn:/^(?:test|verify|compile|validate|checkstyle)$/,
 gradle:/^(?:test|build|check|assemble)$/,
 gradlew:/^(?:test|build|check|assemble)$/,
 dotnet:/^(?:test|build|restore)$/,
 make:/^(?:test|check|build|all|lint)$/,
 rake:/^(?:test|spec)$/,
 phpunit:/^.*$/,
 pytest:/^.*$/,
 jest:/^.*$/,
 vitest:/^.*$/,
 mocha:/^.*$/,
 tsc:/^.*$/,
 eslint:/^.*$/,
 prettier:/^.*$/,
 stylelint:/^.*$/,
 ruff:/^.*$/,
 mypy:/^.*$/,
 black:/^.*$/,
 'golangci-lint':/^.*$/,
 gofmt:/^.*$/,
 shellcheck:/^.*$/,
 hadolint:/^.*$/,
}
// 需要第二个参数配合才放行的解释器用法：python -m pytest 之类。
const ALLOW_PAIRS={python:{'--version':1,'-V':1,'-m':1},python3:{'--version':1,'-V':1,'-m':1},py:{'--version':1,'-V':1,'-m':1},node:{'--test':1,'--version':1,'-v':1}}
const PY_MODULES=new Set(['pytest','unittest','py_compile','compileall','doctest'])
// 明确要用户批准的危险子命令（即使程序在白名单里）。
const ASK_SUBCOMMANDS={npm:/^(?:install|i|ci|add|remove|uninstall|update|publish|exec|dlx|init|config|login|logout|audit|link|pack|token|set)$/,
 yarn:/^(?:install|add|remove|publish|global|config|login|logout|upgrade|set)$/,
 pnpm:/^(?:install|i|add|remove|publish|exec|dlx|init|config|login|logout|update|set)$/,
 git:/^(?:push|commit|add|reset|clean|checkout|switch|restore|merge|rebase|tag|config|remote|fetch|pull|clone|apply|am|cherry-pick|revert|stash|worktree|gc|filter-branch|update-ref|reflog|init|submodule)$/,
 cargo:/^(?:publish|install|run|uninstall|login|owner|yank)$/,
 go:/^(?:run|install|get|mod|generate)$/,
 make:/^(?:install|deploy|publish|clean)$/,
 mvn:/^(?:install|deploy|release)$/,
 gradle:/^(?:publish|deploy|clean)$/,
 gradlew:/^(?:publish|deploy|clean)$/,
 dotnet:/^(?:publish|run|install|tool)$/}
const VERIFY_PROGRAM=new Set(['pytest','jest','vitest','mocha','tsc','eslint','prettier','stylelint','ruff','mypy','black','golangci-lint','gofmt','shellcheck','hadolint','phpunit'])
const VERIFY_SCRIPT=/^(?:test|build|lint|check|typecheck|verify|ci|compile|spec)\b/i
const VERIFY_SUB={npm:/^(?:test|t)$/,yarn:/^(?:test)$/,pnpm:/^(?:test)$/,cargo:/^(?:test|check|build|clippy|bench|nextest|doc)$/,go:/^(?:test|build|vet)$/,
 mvn:/^(?:test|verify|compile|checkstyle)$/,gradle:/^(?:test|build|check|assemble)$/,gradlew:/^(?:test|build|check|assemble)$/,dotnet:/^(?:test|build)$/,make:/^(?:test|check|build|all|lint)$/,rake:/^(?:test|spec)$/}

function deniedPathArg(a){
 if(a==='~'||a.startsWith('~/')||a.startsWith('~\\'))return true
 if(a.startsWith('\\')||a.startsWith('/'))return true
 if(/^[a-zA-Z]:/.test(a))return true
 return a.replace(/\\/g,'/').split('/').some(seg=>seg==='..')
}
function deniedGitFlag(program,first,rest){
 if(program!=='git')return false
 if(rest.some(a=>a==='-O'||(a.startsWith('-O')&&!a.startsWith('--'))||a==='--open-files-in-pager'||a.startsWith('--open-files-in-pager=')))return true
 if(first!=='diff'&&first!=='show')return false
 return rest.some(a=>a==='--ext-diff'||a.startsWith('--ext-diff=')||a==='--textconv'||a.startsWith('--textconv='))
}

// 名字像只读，带上这些参数就会写文件或改分支。Git 接受缩写，所以只比开头。
const BRANCH_LIST=/^(?:-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at)(?:=.*)?$/
const BRANCH_READ=/^(?:-[arv]+|--(?:all|remotes|verbose|show-current|no-color|color|column|no-column|ignore-case|sort|format|abbrev|no-abbrev)(?:=.*)?)$/
function gitWrites(program,first,rest){
 if(program!=='git')return false
 if(rest.some(a=>/^--ou/.test(a)))return true
 if(first!=='branch')return false
 const args=rest.slice(1),listing=args.some(a=>BRANCH_LIST.test(a))
 return args.some(a=>a.startsWith('-')?!BRANCH_LIST.test(a)&&!BRANCH_READ.test(a):!listing)
}

/** 校验并规范化参数数组；不合法直接抛 code。 */
export function parseCommand(input){
 if(!Array.isArray(input)||!input.length||input.length>SHELL_LIMITS.maxArgs)fail('bad_args')
 const argv=input.map(x=>{
  if(typeof x!=='string'||!x.length||x.length>SHELL_LIMITS.maxArgLength)fail('bad_args')
  if(/[\x00-\x1f\x7f]/.test(x))fail('bad_args')
  return x
 })
 const raw=argv[0].replace(/\\/g,'/').split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/,'')
 if(!PROGRAM.test(raw))fail('bad_program')
 argv[0]=raw
 return argv
}

// 带写入参数的格式化命令会直接改文件，不能当成检查放行。
const FIXERS={prettier:/^(?:--write|-w)$/,stylelint:/^--fix$/,eslint:/^--fix$/,ruff:/^(?:--fix|--unsafe-fixes)$/,gofmt:/^-w$/,shfmt:/^-w$/}
const rewrites=(program,first,rest)=>rest.some(a=>FIXERS[program]?.test(a))||program==='golangci-lint'&&rest.includes('--fix')||
 (program==='black'||program==='ruff'&&first==='format'||program==='cargo'&&first==='fmt')&&!rest.some(a=>/^--(?:check|diff|version)$/.test(a))||program==='go'&&first==='fmt'
/** 判定一条命令：allow / ask / deny，并给出供界面展示与信任记忆使用的键。 */
export function classify(argv,{platform=process.platform}={}){
 const program=argv[0],rest=argv.slice(1),first=(rest[0]??'').toLowerCase()
 const key=program+(first?' '+first:'')
 if(DENY.has(program))return {decision:'deny',program,key,reason:'program'}
 if(rest.some(a=>/^--?(?:eval|exec|shell|command|pty|attach)$/i.test(a)))return {decision:'deny',program,key,reason:'flag'}
 if(INTERPRETER.test(program)&&rest.some(a=>/^(?:-e|-c|-i|--interactive|-)$/.test(a)))return {decision:'deny',program,key,reason:'flag'}
 if(rest.some(deniedPathArg))return {decision:'deny',program,key,reason:'path'}
 if(deniedGitFlag(program,first,rest))return {decision:'deny',program,key,reason:'flag'}
 if(platform==='win32'&&argv.some(a=>WIN_UNSAFE.test(a)))return {decision:'deny',program,key,reason:'metachar'}
 if((program==='npm'||program==='yarn'||program==='pnpm')&&first==='run'){
  const script=String(argv[2]??'')
  const runKey=program+' run'+(script?' '+script.toLowerCase():'')
  if(VERIFY_SCRIPT.test(script))return {decision:'allow',program,key:runKey,reason:'allowlist'}
  return {decision:'ask',program,key:runKey,reason:'unlisted'}
 }
 if(ASK_SUBCOMMANDS[program]?.test(first))return {decision:'ask',program,key,reason:'subcommand'}
 if(rewrites(program,first,rest)||gitWrites(program,first,rest))return {decision:'ask',program,key,reason:'writes'}
 const pair=ALLOW_PAIRS[program]
 if(pair){
  if(!pair[first])return {decision:'ask',program,key,reason:'unlisted'}
  if(first==='-m'&&!PY_MODULES.has((rest[1]??'').toLowerCase()))return {decision:'ask',program,key,reason:'unlisted'}
  return {decision:'allow',program,key,reason:'allowlist'}
 }
 if(ALLOW[program]?.test(first))return {decision:'allow',program,key,reason:'allowlist'}
 return {decision:'ask',program,key,reason:'unlisted'}
}

/** 这条命令是不是“验证”类（测试、构建、检查），用于判断改动之后有没有真的跑过。 */
export function isVerifyCommand(argv){
 const program=argv[0],first=(argv[1]??'').toLowerCase()
 if(VERIFY_PROGRAM.has(program))return true
 if(program==='node'&&first==='--test')return true
 if((program==='python'||program==='python3'||program==='py')&&first==='-m'&&PY_MODULES.has((argv[2]??'').toLowerCase()))return true
 if(program==='npm'&&first==='run')return VERIFY_SCRIPT.test(argv[2]??'')
 if(program==='yarn'||program==='pnpm')return first==='run'?VERIFY_SCRIPT.test(argv[2]??''):first==='test'
 return VERIFY_SUB[program]?.test(first)??false
}

/** 只保留运行程序需要的变量；任何像密钥的变量都不传。 */
export function commandEnv(env=process.env){
 const out={}
 for(const [k,v] of Object.entries(env)){
  if(typeof v!=='string')continue
  if(/key|token|secret|password|passwd|credential|cookie|session|auth/i.test(k))continue
  if(/^(?:PATH|Path|path|HOME|USERPROFILE|TMPDIR|TEMP|TMP|LANG|LC_ALL|LC_CTYPE|SystemRoot|SYSTEMROOT|windir|ComSpec|COMSPEC|PATHEXT|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|USER|LOGNAME|SHELL|TERM|COLORTERM|HOSTNAME)$/.test(k))out[k]=v
 }
 out.NO_COLOR='1'
 out.GIT_TERMINAL_PROMPT='0'
 out.GIT_PAGER='cat'
 out.NoDefaultCurrentDirectoryInExePath='1'
 return out
}

const quoteWin=a=>/\s/.test(a)?'"'+a+'"':a
function win32IsFile(p){try{return statSync(p).isFile()}catch{return false}}
function win32CmdPath(env){
 const root=env?.SystemRoot||env?.SYSTEMROOT||'C:\\Windows'
 return pathWin32.join(root,'System32','cmd.exe')
}
function win32SameDir(a,b){
 if(!a||!b)return false
 try{
  return pathWin32.resolve(String(a)).replace(/[\\/]+$/,'').toLowerCase()===pathWin32.resolve(String(b)).replace(/[\\/]+$/,'').toLowerCase()
 }catch{return false}
}
function win32PathDirs(env){
 return String(env?.PATH??env?.Path??env?.path??'').split(';').map(d=>d.trim().replace(/^"(.*)"$/,'$1')).filter(d=>d&&d!=='.')
}
function win32NameExts(env,name){
 const raw=String(env?.PATHEXT??env?.pathext??'.COM;.EXE;.BAT;.CMD')
 const exts=raw.split(';').map(e=>e.trim()).filter(Boolean)
 const list=exts.length?exts:['.COM','.EXE','.BAT','.CMD']
 const lower=name.toLowerCase()
 if(list.some(ext=>lower.endsWith(ext.toLowerCase())))return ['']
 return list
}
/** 在 PATH 里解析 Windows 程序：跳过 “.” 与 cwd，避免当前目录里的同名文件劫持。 */
function resolveWin32Program(name,{cwd,env}={}){
 if(typeof name!=='string'||!name)return null
 if(pathWin32.isAbsolute(name))return name
 if(name.includes('/')||name.includes('\\')){
  const abs=pathWin32.resolve(cwd||'.',name)
  if(win32IsFile(abs))return abs
  for(const ext of win32NameExts(env,name)){
   if(ext&&win32IsFile(abs+ext))return abs+ext
  }
  return null
 }
 const dirs=win32PathDirs(env).filter(dir=>!win32SameDir(dir,cwd))
 for(const dir of dirs){
  for(const ext of win32NameExts(env,name)){
   const candidate=pathWin32.join(dir,name+ext)
   if(win32IsFile(candidate))return candidate
  }
 }
 return null
}
/** 按平台启动一条命令：POSIX 直接执行；Windows 先把 argv0 解析成 cwd 之外的绝对路径，仅 .cmd/.bat 交给 System32\\cmd.exe。 */
export function spawnArgv(argv,{cwd,env,platform=process.platform,spawn=spawnChild,stdio=['ignore','pipe','pipe']}={}){
 if(platform==='win32'){
  const resolved=resolveWin32Program(argv[0],{cwd,env:env||{}})
  if(!resolved)throw Object.assign(Error('spawn_failed'),{code:'spawn_failed'})
  if(/\.(?:cmd|bat)$/i.test(resolved)){
   const line=[resolved,...argv.slice(1)].map(quoteWin).join(' ')
   return spawn(win32CmdPath(env||{}),['/d','/s','/c','"'+line+'"'],{cwd,env,windowsHide:true,windowsVerbatimArguments:true,stdio})
  }
  return spawn(resolved,argv.slice(1),{cwd,env,windowsHide:true,shell:false,stdio})
 }
 return spawn(argv[0],argv.slice(1),{cwd,env,windowsHide:true,shell:false,detached:true,stdio})
}
function clipOutput(text,max){
 if(text.length<=max)return {text,truncated:false}
 const head=Math.floor(max*0.6),tail=max-head
 return {text:text.slice(0,head)+'\n[... '+text.length+' characters, middle omitted ...]\n'+text.slice(text.length-tail),truncated:true}
}

/**
 * 运行一条已通过 parseCommand 的命令。不经过 shell 解释：POSIX 直接 execFile 语义，
 * Windows 交给 cmd.exe /d /s /c 转发（参数已在 classify 里排除元字符）。
 * spawnKill 单独给出：命令可能由沙箱代为启动，结束它的 taskkill 不能也关在沙箱里。
 * 返回 {code,signal,timedOut,canceled,terminationConfirmed,stdout,stderr,ms,truncated}；启动失败抛 code。
 */
export function runCommand(argv,{cwd,timeoutMs=SHELL_LIMITS.timeoutMs,signal,env=commandEnv(),platform=process.platform,spawn=spawnChild,spawnKill=spawn,kill=(pid,sig)=>process.kill(pid,sig),graceMs=2000,maxOutput=SHELL_LIMITS.maxOutput}={}){
 if(typeof cwd!=='string'||!cwd)return Promise.reject(Object.assign(Error('no_cwd'),{code:'no_cwd'}))
 const limit=Math.min(SHELL_LIMITS.maxTimeoutMs,Math.max(SHELL_LIMITS.minTimeoutMs,Number.isFinite(timeoutMs)?Math.round(timeoutMs):SHELL_LIMITS.timeoutMs))
 const grace=Number.isFinite(graceMs)&&graceMs>=0?Math.round(graceMs):2000
 const started=Date.now()
 return new Promise((resolve,reject)=>{
  let child,timer,killTimer,done=false,aborted=false,closed=false,killPromise=null
  let stdout='',stderr='',timedOut=false
  // finish 不清理 killTimer：POSIX 上即使直接子进程提前退出，进程组里的孤儿仍可能活着，必须保留 SIGKILL 升级。
  const finish=fn=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',onAbort);fn()}
  const snapshot=(code,signalled,terminationConfirmed)=>{
   const out=clipOutput(stdout,maxOutput),err=clipOutput(stderr,Math.floor(maxOutput/2))
   return {code:code??null,signal:signalled??null,timedOut,canceled:aborted&&!timedOut,terminationConfirmed,stdout:out.text,stderr:err.text,ms:Date.now()-started,truncated:out.truncated||err.truncated}
  }
  const signalGroup=(pid,sig)=>{
   if(!Number.isInteger(pid)||pid<=0)return 'failed'
   try{kill(-pid,sig);return 'sent'}catch(e){return e?.code==='ESRCH'?'gone':'failed'}
  }
  // 取消或超时要终止整棵进程树：Windows 上 child 往往只是 comspec，POSIX 上用独立进程组。
  const killTree=()=>{
   if(killPromise)return killPromise
   const pid=child?.pid
   if(!Number.isInteger(pid)||pid<=0){killPromise=Promise.resolve(false);return killPromise}
   if(platform!=='win32'){
    const term=signalGroup(pid,'SIGTERM')
    if(term==='gone'){killPromise=Promise.resolve(true);return killPromise}
    killPromise=new Promise(res=>{
     killTimer=setTimeout(()=>{
      const status=signalGroup(pid,'SIGKILL')
      res(status==='sent'||status==='gone')
     },grace)
     killTimer.unref?.()
    })
    return killPromise
   }
   // 先让 taskkill 枚举并终止整棵树，等它结束再兜底杀直接子进程；顺序反了，父 cmd 先死，子树就漏掉了。
   // 用绝对路径：按名字找会先搜当前目录，可能被执行到别的程序。
   const taskkill=(process.env.SystemRoot||'C:\\Windows')+'\\System32\\taskkill.exe'
   killPromise=new Promise(res=>{
    let k,settled=false
    const doneKill=ok=>{if(settled)return;settled=true;clearTimeout(guard);res(ok)}
    const guard=setTimeout(()=>doneKill(false),5000)
    guard.unref?.()
    try{k=spawnKill(taskkill,['/pid',String(pid),'/t','/f'],{windowsHide:true,stdio:'ignore'})}catch{doneKill(false);return}
    k.once('error',()=>doneKill(false))
    k.once('exit',code=>doneKill(code===0))
    k.once('close',code=>doneKill(code===0))
   }).then(ok=>{
    try{child.kill('SIGKILL')}catch{}
    // taskkill 退出时命令可能还占着工作目录。等进程与继承的管道关闭，但不能被孤儿进程无限拖住。
    if(closed)return ok
    return new Promise(res=>{
     const onClose=()=>{clearTimeout(guard);res(ok)}
     const guard=setTimeout(()=>{child.off('close',onClose);res(false)},grace)
     child.once('close',onClose)
    })
   })
   return killPromise
  }
  const onAbort=()=>{
   if(aborted)return
   aborted=true
   // 已经取消过就不再被后来的超时改写原因。
   clearTimeout(timer)
   // 由 killTree 限定等待时间，超时后主动释放管道。
   const settle=confirmed=>{
    try{child?.stdout?.removeAllListeners('data');child?.stdout?.destroy();child?.stderr?.removeAllListeners('data');child?.stderr?.destroy()}catch{}
    finish(()=>resolve(snapshot(null,'SIGKILL',confirmed)))
   }
   killTree().then(settle)
  }
  // 启动前就已经取消：不启动子进程，直接如实报告取消。
  if(signal?.aborted)return finish(()=>resolve({code:null,signal:null,timedOut:false,canceled:true,terminationConfirmed:true,stdout:'',stderr:'',ms:0,truncated:false}))
  try{child=spawnArgv(argv,{cwd,env,platform,spawn})}catch(e){return finish(()=>reject(Object.assign(Error('spawn_failed'),{code:'spawn_failed',cause:e})))}
  const take=(which,chunk)=>{const text=String(chunk);if(which==='out'){if(stdout.length<maxOutput*4)stdout+=text}else if(stderr.length<maxOutput*4)stderr+=text}
  child.stdout?.setEncoding('utf8');child.stderr?.setEncoding('utf8')
  child.stdout?.on('data',c=>take('out',c));child.stderr?.on('data',c=>take('err',c))
  child.on('error',e=>finish(()=>reject(Object.assign(Error('spawn_failed'),{code:'spawn_failed',cause:e}))))
  child.on('close',(code,signalled)=>{
   closed=true
   // 取消或超时后由 killTree 负责收尾并报告 terminationConfirmed，避免在树终止/SIGKILL 升级完成前提前结算。
   if(aborted)return
   finish(()=>resolve(snapshot(code,signalled,true)))
  })
  timer=setTimeout(()=>{if(aborted)return;timedOut=true;onAbort()},limit)
  timer.unref?.()
  if(signal)signal.addEventListener('abort',onAbort,{once:true})
 })
}

/** 把运行结果整理成给模型看的文本（未经信任标记，由调用方加）。 */
export function formatResult(argv,result){
 const head='$ '+argv.join(' ')+'\n'
 const unconfirmed=(result.canceled||result.timedOut)&&result.terminationConfirmed===false
 const status=result.canceled?(unconfirmed?'canceled (termination not confirmed)':'canceled'):result.timedOut?(unconfirmed?'timed out (termination not confirmed)':'timed out'):result.signal?'killed by '+result.signal:'exit code '+String(result.code)
 const body=[result.stdout&&'--- stdout ---\n'+result.stdout,result.stderr&&'--- stderr ---\n'+result.stderr].filter(Boolean).join('\n')
 return head+'['+status+', '+Math.round(result.ms/100)/10+'s'+(result.truncated?', output shortened':'')+']\n'+(body||'(no output)')
}
