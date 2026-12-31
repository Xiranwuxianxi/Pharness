// 内置轻量沙箱：macOS 用 sandbox-exec，Linux 用 bwrap。只为一条命令启动，命令结束即消失。
// 规则：全机只读，只有临时工作副本与临时目录可写；密钥与凭据目录读不到；网络只留本机回环；
// 也不许让别的进程代劳（启动服务、Apple 事件、dbus、docker 套接字）。
import {spawn} from 'node:child_process'
import {accessSync,constants,mkdirSync,mkdtempSync,realpathSync,rmSync,statSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join,posix} from 'node:path'

const bad=code=>{throw Object.assign(Error(code),{code})}
// 路径必须是绝对 POSIX 路径：换行或 NUL 会截断 profile，.. 会绕出允许目录。
const okPath=p=>typeof p==='string'&&p.startsWith('/')&&!/[\0\r\n]/.test(p)&&!p.split('/').includes('..')
function check(p){if(!okPath(p))bad('bad_sandbox_path');return p}
const dedupe=list=>[...new Set(list)]

// 凭据、密钥与浏览器登录态：命令可以读整台机器，但这些一律看不到。
const SECRET=['.ssh','.aws','.azure','.gnupg','.kube','.config/gcloud','.config/gh','.docker','.netrc','.npmrc','.pypirc','.git-credentials','.password-store',
 'Library/Keychains','Library/Application Support/Google/Chrome','Library/Application Support/Chromium','Library/Application Support/Firefox',
 'Library/Application Support/BraveSoftware','Library/Safari','.config/google-chrome','.config/chromium','.config/BraveSoftware','.mozilla']

export function secretPaths(home){
 const base=check(home)
 return SECRET.map(p=>posix.join(base,p))
}

// SBPL 字符串只认反斜杠与双引号两种转义；换行与 NUL 已在 check 里拒掉。
const quote=p=>'"'+p.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"'
const MAC_MACH=['com.apple.securityd','com.apple.security.agent','com.apple.coreservices.launchservicesd','com.apple.coreservices.appleevents']

export function macProfile({write=[],hide=[],cover=[]}={}){
 const w=dedupe(write.map(check)),h=dedupe(hide.map(check)),c=dedupe(cover.map(check))
 const out=['(version 1)','(allow default)','(deny file-write*)']
 // 应用自己的数据目录整个挡住，只把里面的这份副本重新打开。只挡内容不挡属性：程序要能沿路径走到副本。
 for(const p of c)out.push(`(deny file-read-data (subpath ${quote(p)}))`)
 if(c.length)for(const p of w)out.push(`(allow file-read-data (subpath ${quote(p)}))`)
 for(const p of w)out.push(`(allow file-write* (subpath ${quote(p)}))`)
 for(const d of ['/dev/null','/dev/zero','/dev/tty','/dev/dtracehelper'])out.push(`(allow file-write* (literal ${quote(d)}))`)
 out.push('(allow file-write* (regex #"^/dev/fd/[0-9]+$"))')
 // 只放行本机：这里的主机名只能写 * 或 localhost，写数字地址整份规则都会被拒。
 // 往外连只能按对方地址放行：没绑定地址的连接也算“本地是 localhost”，按本地地址放行等于没拦。
 out.push('(deny network*)','(allow network-bind (local ip "localhost:*"))','(allow network-inbound (local ip "localhost:*"))','(allow network-outbound (remote ip "localhost:*"))')
 // 隐藏放在最后：沙箱规则后写覆盖先写，写入许可也不能把密钥目录重新打开。
 for(const p of h)out.push(`(deny file-read* (subpath ${quote(p)}))`,`(deny file-write* (subpath ${quote(p)}))`)
 out.push('(deny lsopen)','(deny appleevent-send)')
 for(const n of MAC_MACH)out.push(`(deny mach-lookup (global-name ${quote(n)}))`)
 return out.join('\n')+'\n'
}

export function linuxArgs({write=[],hide=[],cover=[],cwd='/',exists=()=>''}={}){
 const w=dedupe(write.map(check))
 const h=dedupe(hide.map(check))
 const args=['--ro-bind','/','/','--dev','/dev','--proc','/proc']
 // 应用自己的数据目录先整个盖住，再把里面的这份副本绑回来。
 for(const p of dedupe(cover.map(check)))if(exists(p)==='dir')args.push('--tmpfs',p)
 for(const p of w)args.push('--bind',p,p)
 // 隐藏放在所有绑定之后：bwrap 后挂的覆盖先挂的，写入路径落在隐藏目录里也仍然看不到真实内容。
 for(const p of h){
  const kind=exists(p)
  if(kind==='dir')args.push('--tmpfs',p)
  else if(kind==='file')args.push('--ro-bind','/dev/null',p)
 }
 args.push('--unshare-net','--unshare-pid','--unshare-ipc','--die-with-parent','--new-session','--chdir',check(cwd))
 return args
}

const runnable=p=>{try{accessSync(p,constants.X_OK);return true}catch{return false}}
const realOr=(p)=>{try{const r=realpathSync(p);return okPath(r)?r:p}catch{return p}}
const kindOf=p=>{try{const s=statSync(p);return s.isDirectory()?'dir':(s.isFile()||s.isSocket()||s.isFIFO()||s.isCharacterDevice()?'file':'')}catch{return ''}}

/**
 * 一次运行一条命令：只在探针里启动子进程。永不抛错，输出与退出码一起返回。
 */
function once(file,args,{cwd,timeout=20000}={}){
 return new Promise(resolve=>{
  let out='',settled=false,timer
  const end=v=>{if(settled)return;settled=true;clearTimeout(timer);resolve(v)}
  let child
  try{child=spawn(file,args,{cwd,stdio:['ignore','pipe','pipe'],windowsHide:true})}catch(e){return end({code:-1,out:String(e?.message||e)})}
  timer=setTimeout(()=>{try{child.kill('SIGKILL')}catch{}end({code:-1,out:out+'\nprobe_timeout'})},timeout)
  child.stdout?.on('data',d=>{out+=d})
  child.stderr?.on('data',d=>{out+=d})
  child.on('error',e=>end({code:-1,out:out+String(e?.message||e)}))
  child.on('close',code=>end({code,out}))
 })
}

export function createNixSandbox({platform=process.platform,home=homedir(),uid=process.getuid?.(),tool,cover=[]}={}){
 const isMac=platform==='darwin',isNix=platform==='linux'
 const find=()=>{
  if(typeof tool==='string'&&tool)return tool
  for(const p of isMac?['/usr/bin/sandbox-exec']:isNix?['/usr/bin/bwrap','/usr/local/bin/bwrap','/bin/bwrap']:[])if(runnable(p))return p
  return ''
 }
 // 写入路径与其软链目标都列上：macOS 的 /tmp 指向 /private/tmp，只写原路径会写不进去。
 const expand=list=>{const out=[];for(const p of list){check(p);const r=realOr(p);out.push(r);if(r!==p)out.push(p)}return dedupe(out)}
 // bwrap 解析不了中间带软链的挂载点，一律换成真实位置。
 const real=list=>dedupe(list.map(p=>realOr(check(p))))
 // 桌面总线、Docker 和 X11 的套接字也盖住，不能让外面的服务代劳。
 const extras=()=>[...(uid==null?[]:['/run/user/'+uid]),'/var/run/docker.sock','/run/docker.sock','/tmp/.X11-unix']
 const wrap=(file,args=[],{write=[],cwd}={})=>{
  if(!isMac&&!isNix)bad('sandbox_unsupported')
  const bin=find();if(!bin)bad('sandbox_tool_missing')
  if(typeof file!=='string'||!file||!Array.isArray(args)||!Array.isArray(write))bad('bad_sandbox_command')
  const rest=args.map(String),dir=typeof cwd==='string'&&cwd?realOr(check(cwd)):''
  // macOS 的 sandbox-exec 没有切换目录的选项，工作目录由调用方 spawn 的 cwd 决定；这里只校验它不是坏路径。
  if(isMac)return {file:bin,args:['-p',macProfile({write:expand(write),hide:expand(secretPaths(home)),cover:expand(cover)}),'--',file,...rest]}
  return {file:bin,args:[...linuxArgs({write:real(write),hide:real([...secretPaths(home),...extras()]),cover:real(cover),cwd:dir||'/',exists:kindOf}),file,...rest]}
 }
 let cached=null
 // 探针：真跑一次，证明沙箱里能写允许目录、且写不到外面；只跑一次，结果缓存。
 const probe=async()=>{
  if(!isMac&&!isNix)return {ok:false,why:'unsupported_platform:'+platform}
  const bin=find();if(!bin)return {ok:false,why:'tool_missing'}
  let root
  try{
   root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-sbx-'))
   const inside=join(root,'in'),outside=join(root,'out')
   mkdirSync(inside);mkdirSync(outside)
   // 用 true 而不是 : —— : 是特殊内建，重定向失败会让整个 shell 直接退出，探针就分不清“写不进去”和“被杀掉”。
   const script='if true > "$1"; then if true > "$2"; then echo both; else echo inside-only; fi; else echo none; fi'
   const w=wrap('/bin/sh',['-c',script,'probe',join(inside,'f'),join(outside,'f')],{write:[inside],cwd:inside})
   const res=await once(w.file,w.args,{cwd:inside})
   if(res.code!==0)return {ok:false,why:'probe_exit:'+res.code}
   if(!/inside-only/.test(res.out))return {ok:false,why:'probe_unexpected:'+res.out.trim().slice(0,120)}
   if(kindOf(join(outside,'f')))return {ok:false,why:'probe_escaped'}
   return {ok:true}
  }catch(e){return {ok:false,why:'probe_error:'+(e?.code||e?.message||'unknown')}}
  finally{if(root){try{rmSync(root,{recursive:true,force:true})}catch{}}}
 }
 const ready=()=>{
  if(!cached)cached=probe().catch(e=>({ok:false,why:'probe_error:'+(e?.code||e?.message||'unknown')}))
  return cached
 }
 return {ready,wrap}
}
