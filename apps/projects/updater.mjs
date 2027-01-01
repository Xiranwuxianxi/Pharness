import {createHash} from 'node:crypto'
import {chmodSync,existsSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {open} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {storagePath} from './store.mjs'

// Self-update for the desktop build. Pure Node, no dependencies. Checks GitHub Releases,
// downloads the installer for this platform in the background, verifies size and SHA-256,
// and hands the Rust host a detached helper command to run after the window has closed.
// Nothing here throws to the caller: failures are recorded as error.code for the interface.
export const VERSION='0.6.1'
export const RELEASE_URL='https://api.github.com/repos/Xiranwuxianxi/Pharness/releases/latest'
export const RELEASE_PAGE='https://github.com/Xiranwuxianxi/Pharness/releases'
export const PLATFORM_KEYS=['linux-x64','macos-arm64','macos-x64','windows-x64']
const MAX_RELEASE=1024*1024
const MAX_MANIFEST=64*1024
export const MAX_ASSET=500*1024*1024
const REQUEST_TIMEOUT=15000
const IDLE_TIMEOUT=60000
const SEMVER=/^\d+\.\d+\.\d+$/
const SHA256=/^[0-9a-f]{64}$/
// Stricter than "no path separators": keeps helper scripts ASCII and free of quoting surprises.
const ASSET_NAME=/^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/
// Control characters break line-based scripts; U+2018..U+201B are quote marks to PowerShell.
const UNSAFE=/[\u0000-\u001f\u007f\u2018-\u201b]/

class UpdateError extends Error{constructor(code){super(code);this.updateCode=code}}
const fail=code=>{throw new UpdateError(code)}

export function parseVersion(v){
 if(typeof v!=='string'||!SEMVER.test(v))return null
 const parts=v.split('.').map(Number)
 return parts.every(Number.isSafeInteger)?parts:null
}
/** -1, 0 or 1; invalid versions sort below every valid one. */
export function compareVersions(a,b){
 const x=parseVersion(a),y=parseVersion(b)
 if(!x||!y)return x?1:y?-1:0
 for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i]?1:-1
 return 0
}
export function platformKey(platform,arch){
 const os={win32:'windows',darwin:'macos',linux:'linux'}[platform]
 const cpu={x64:'x64',arm64:'arm64'}[arch]
 return os&&cpu?os+'-'+cpu:null
}
export function allowedUrl(url){
 let u
 try{u=new URL(url)}catch{return false}
 return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
  (u.hostname==='github.com'||u.hostname.endsWith('.githubusercontent.com'))
}
export function shQuote(s){
 if(typeof s!=='string'||UNSAFE.test(s))throw new UpdateError('write')
 return "'"+s.replaceAll("'","'\\''")+"'"
}
export function psQuote(s){
 if(typeof s!=='string'||UNSAFE.test(s))throw new UpdateError('write')
 return "'"+s.replaceAll("'","''")+"'"
}
/** The outermost .app bundle containing a POSIX path, e.g. the bundled Node runtime. */
export function appBundleOf(path){
 if(typeof path!=='string')return null
 const m=/^(\/(?:[^/]+\/)*?[^/]+\.app)(?:\/|$)/.exec(path)
 return m?m[1]:null
}
const safeAbsolute=p=>typeof p==='string'&&p.startsWith('/')&&!UNSAFE.test(p)&&!p.split('/').includes('..')
const validBundle=p=>safeAbsolute(p)&&/[^/]\.app$/.test(p)?p:null
// Absolute Windows .exe path; relaunch is skipped when this rejects the value.
const validWinExe=p=>typeof p==='string'&&/\.exe$/i.test(p)&&!UNSAFE.test(p)&&!p.split(/[\\/]/).includes('..')&&
 (/^[A-Za-z]:[\\/]/.test(p)||p.startsWith('\\\\'))?p:null

/** Checks a parsed latest.json. Returns a normalised copy or throws manifest. */
export function validateManifest(m){
 if(!m||typeof m!=='object'||Array.isArray(m)||!parseVersion(m.version))fail('manifest')
 if(!m.assets||typeof m.assets!=='object'||Array.isArray(m.assets))fail('manifest')
 const assets={}
 for(const [key,a] of Object.entries(m.assets)){
   if(!a||typeof a!=='object'||typeof a.name!=='string'||!ASSET_NAME.test(a.name)||a.name==='latest.json')fail('manifest')
   if(typeof a.sha256!=='string'||!SHA256.test(a.sha256))fail('manifest')
   if(!Number.isSafeInteger(a.size)||a.size<1||a.size>MAX_ASSET)fail('manifest')
   assets[key]={name:a.name,sha256:a.sha256,size:a.size}
 }
 const text=(v,max)=>typeof v==='string'?v.slice(0,max):''
 return {version:m.version,notes:text(m.notes,10000),pubDate:text(m.pubDate,64),assets}
}

function helperScript(os,dir,assetName){
 if(os==='windows')return {name:'apply-update.ps1',text:[
   '# Pharness update helper: waits for the app to exit, then runs the installer.',
   'param([Parameter(Mandatory = $true)][int]$AppPid, [string]$App)',
   '$savedModulePath = $env:PSModulePath',
   '$env:PSModulePath = "$PSHOME\\Modules;$env:PSModulePath"',
   "$ErrorActionPreference = 'Stop'",
   "$log = Join-Path $PSScriptRoot 'install.log'",
   '$asset = Join-Path $PSScriptRoot '+psQuote(assetName),
   'function Write-Result([string]$text) { Set-Content -LiteralPath $log -Value $text -Encoding ASCII }',
   'function Restore-ModulePath { $env:PSModulePath = $savedModulePath }',
   'function Reopen-App {',
   '  Restore-ModulePath',
   '  if (-not $App) { return }',
   '  try {',
   '    if (Test-Path -LiteralPath $App) {',
   '      Start-Process -FilePath $App -WorkingDirectory ([IO.Path]::GetDirectoryName($App))',
   '    }',
   '  } catch {}',
   '}',
   'try {',
   '  Wait-Process -Id $AppPid -Timeout 60 -ErrorAction SilentlyContinue',
   "  if (Get-Process -Id $AppPid -ErrorAction SilentlyContinue) { Write-Result 'fail timeout'; exit 1 }",
   // /UPDATE keeps shortcuts the user removed from coming back; /P shows progress and closes by itself.
   "  $mode = '/S', '/UPDATE'",
   "  if ($App) { $mode = '/P', '/UPDATE' }",
   '  $process = Start-Process -FilePath $asset -ArgumentList $mode -Wait -PassThru',
   "  if ($process.ExitCode -eq 0) { Write-Result 'ok 0'; Reopen-App; exit 0 }",
   "  Write-Result ('fail ' + $process.ExitCode)",
   '  Reopen-App',
   '  exit 1',
   '} catch {',
   "  Write-Result 'fail error'",
   '  Reopen-App',
   '  exit 1',
   '}',''].join('\r\n')}
 const reopen=os==='macos'
   ?'reopen() { [ "$relaunch" = relaunch ] || return 0; open "$target" >/dev/null 2>&1 || true; }'
   :'reopen() { [ "$relaunch" = relaunch ] || return 0; [ -e "$target" ] || return 0; unset APPDIR APPIMAGE ARGV0 OWD LD_LIBRARY_PATH; if command -v setsid >/dev/null 2>&1; then setsid "$target" </dev/null >/dev/null 2>&1 & else nohup "$target" </dev/null >/dev/null 2>&1 & fi; }'
 const head=[
   '#!/bin/sh',
   os==='macos'?'# Pharness update helper: waits for the app to exit, then replaces the .app bundle from the dmg.'
     :'# Pharness update helper: waits for the app to exit, then replaces the AppImage.',
   'set -u',
   'pid=${1:-}',
   'target=${2:-}',
   'relaunch=${3:-}',
   'dir='+shQuote(dir),
   'asset="$dir/"'+shQuote(assetName),
   'log="$dir/install.log"',
   reopen,
   // args/timeout leave the old app running, so those exits skip reopen.
   'fail() { printf \'fail %s\\n\' "$1" > "$log"; case "$1" in args|timeout) ;; *) reopen ;; esac; exit 1; }',
   'case "$pid" in \'\'|*[!0-9]*) fail args ;; esac',
   os==='macos'?'case "$target" in /*.app) ;; *) fail args ;; esac':'case "$target" in /*) ;; *) fail args ;; esac',
   'i=0',
   'while kill -0 "$pid" 2>/dev/null; do',
   '  i=$((i + 1))',
   '  [ "$i" -gt 60 ] && fail timeout',
   '  sleep 1',
   'done']
 const body=os==='macos'?[
   'mnt=$(mktemp -d "${TMPDIR:-/tmp}/pharness-update.XXXXXX") || fail mount',
   'if ! hdiutil attach "$asset" -nobrowse -readonly -mountpoint "$mnt" >/dev/null 2>&1; then rmdir "$mnt"; fail mount; fi',
   'tmp="$target.new.$$"',
   'old="$target.old.$$"',
   'status=fail',
   'if ditto "$mnt/Pharness.app" "$tmp"; then',
   '  if mv "$target" "$old"; then',
   '    if mv "$tmp" "$target"; then status=ok; rm -rf "$old"; else mv "$old" "$target"; fi',
   '  fi',
   'fi',
   'rm -rf "$tmp"',
   'hdiutil detach "$mnt" -quiet >/dev/null 2>&1 || hdiutil detach "$mnt" -force >/dev/null 2>&1',
   'rmdir "$mnt" 2>/dev/null',
   '[ "$status" = ok ] || fail copy',
   'printf \'ok 0\\n\' > "$log"',
   'reopen']:[
   'tmp="$target.new"',
   'if cp "$asset" "$tmp" && chmod +x "$tmp" && mv -f "$tmp" "$target"; then',
   '  printf \'ok 0\\n\' > "$log"',
   '  reopen',
   'else',
   '  rm -f "$tmp"',
   '  fail copy',
   'fi']
 return {name:'apply-update.sh',text:[...head,...body,''].join('\n')}
}

export function createUpdater(options={}){
 const version=options.version??VERSION
 const platform=options.platform??process.platform
 const arch=options.arch??process.arch
 const env=options.env??process.env
 const fetchImpl=options.fetch??globalThis.fetch
 const now=options.now??Date.now
 const busyFn=typeof options.busy==='function'?options.busy:()=>false
 const checkIntervalMs=options.checkIntervalMs??60*60*1000
 const firstCheckDelayMs=options.firstCheckDelayMs??15000
 const tickMs=options.tickMs??5*60*1000
 const retryMs=options.retryMs??10*60*1000
 const autoCheck=options.autoCheck??true
 const releaseUrl=options.releaseUrl??RELEASE_URL
 const desktopHost=options.desktopHost??true
 const dataDir=options.dataDir??dirname(storagePath())
 const root=join(dataDir,'updates')
 const statePath=join(root,'state.json'),stagedPath=join(root,'staged.json')
 const key=platformKey(platform,arch)
 const os=key?key.split('-')[0]:null
 const supported=!!(desktopHost&&key&&PLATFORM_KEYS.includes(key))
 const agent='Pharness-Updater/'+version
 const unix=process.platform!=='win32'

 let state={enabled:true,skippedVersion:null,lastChecked:0,failedVersion:null,approvedVersion:null,attemptedVersion:null}
 let phase='idle',latest=null,progress=null,error=null,staged=null,lastInstalled=null,notInstalled=false
 let checking=null,downloading=null,checkCtl=null,downloadCtl=null,closed=false
 let lastAttemptAt=null,autoRetry=false
 const timers=[]
 const holdReady=()=>!!(staged&&intact(staged))
 const stagedInfo=()=>({version:staged.version,notes:staged.notes??'',pubDate:staged.pubDate??'',releaseUrl:staged.releaseUrl??RELEASE_PAGE})
 const clearAttempt=()=>{
   notInstalled=false
   if(state.attemptedVersion){state.attemptedVersion=null;saveState()}
 }

 const appImage=()=>{const p=env?.APPIMAGE;return typeof p==='string'&&p&&safeAbsolute(p)?p:null}
 const installMode=()=>!supported?null:os==='linux'&&!appImage()?'manual':'exit'
 const defaultBundle=()=>validBundle(options.appBundle)??(os==='macos'?appBundleOf(options.execPath??process.execPath):null)
 const busy=()=>{try{return !!busyFn()}catch{return false}}

 function readJson(path){try{return JSON.parse(readFileSync(path,'utf8'))}catch{return null}}
 function ensureRoot(){
   mkdirSync(root,{recursive:true,mode:0o700})
   if(unix)chmodSync(root,0o700)
 }
 function writeJson(path,value){
   ensureRoot()
   const temp=path+'.'+process.pid+'.tmp'
   writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{mode:0o600})
   renameSync(temp,path)
 }
 function saveState(){try{writeJson(statePath,state)}catch{}}
 function removeVersion(v){
   if(!parseVersion(v))return
   try{rmSync(join(root,v),{recursive:true,force:true})}catch{}
   if(readJson(stagedPath)?.version===v)try{rmSync(stagedPath,{force:true})}catch{}
   if(staged?.version===v)staged=null
 }
 function validStaged(s){
   if(!s||typeof s!=='object'||!parseVersion(s.version)||typeof s.assetName!=='string'||!ASSET_NAME.test(s.assetName))return false
   const dir=join(root,s.version)
   return s.assetPath===join(dir,s.assetName)&&typeof s.helper==='string'&&dirname(s.helper)===dir&&
    typeof s.sha256==='string'&&SHA256.test(s.sha256)&&Number.isSafeInteger(s.size)&&s.size>0&&
    s.platform===platform&&s.arch===arch&&(s.installMode==='exit'||s.installMode==='manual')
 }
 function intact(s){try{return statSync(s.assetPath).size===s.size&&existsSync(s.helper)}catch{return false}}
 function installFailed(v){try{return /^fail\b/m.test(readFileSync(join(root,v,'install.log'),'utf8'))}catch{return false}}

 // Restore what an earlier run left behind and learn whether the last exit install worked.
 function init(){
   const saved=readJson(statePath)
   if(saved&&typeof saved==='object')state={
     enabled:saved.enabled!==false,
     skippedVersion:parseVersion(saved.skippedVersion)?saved.skippedVersion:null,
     lastChecked:Number.isFinite(saved.lastChecked)?saved.lastChecked:0,
     failedVersion:parseVersion(saved.failedVersion)?saved.failedVersion:null,
     approvedVersion:parseVersion(saved.approvedVersion)?saved.approvedVersion:null,
     attemptedVersion:parseVersion(saved.attemptedVersion)?saved.attemptedVersion:null}
   // An explicit "update now" approval only matters while that version is still staged.
   const s=readJson(stagedPath)
   if(s&&!validStaged(s)){
     try{rmSync(stagedPath,{force:true})}catch{}
     if(parseVersion(s?.version))removeVersion(s.version)
   }else if(s){
     if(compareVersions(version,s.version)>=0){
       // The helper ran and this is the new build: clean up and report once.
       lastInstalled=version
       removeVersion(s.version)
       if(state.approvedVersion===s.version){state.approvedVersion=null;saveState()}
       clearAttempt()
     }else if(installFailed(s.version)){
       // Do not retry an install that already failed; a manual check may try again.
       removeVersion(s.version)
       state.failedVersion=s.version
       saveState()
       phase='error';error={code:'write'}
       clearAttempt()
     }else if(intact(s)){
       staged=s;phase='ready';latest=stagedInfo()
       // An install was attempted and this is still the old build: the helper never ran, or it changed another copy.
       if(state.attemptedVersion===s.version)notInstalled=true
     }else removeVersion(s.version)
   }
   if(state.attemptedVersion&&(!staged||state.attemptedVersion!==staged.version))clearAttempt()
   if(state.approvedVersion&&(compareVersions(version,state.approvedVersion)>=0||(staged&&state.approvedVersion!==staged.version))){
     state.approvedVersion=null
     saveState()
   }
   // Partial downloads and folders of older versions are never reused.
   let names=[]
   try{names=readdirSync(root,{withFileTypes:true})}catch{}
   for(const entry of names)if(entry.isDirectory()&&entry.name!==staged?.version)try{rmSync(join(root,entry.name),{recursive:true,force:true})}catch{}
 }

 const networkError=()=>new UpdateError(closed?'aborted':'network')
 async function readBody(res,limit,signal){
   if(!res.body)return ''
   const chunks=[];let size=0
   try{
     for await(const chunk of res.body){
       size+=chunk.length
       if(size>limit)fail('manifest')
       chunks.push(Buffer.from(chunk))
     }
   }catch(e){if(e instanceof UpdateError)throw e;throw networkError()}
   if(signal.aborted)throw networkError()
   return Buffer.concat(chunks).toString('utf8')
 }
 async function get(url,accept,limit,signal){
   const timed=AbortSignal.any([signal,AbortSignal.timeout(REQUEST_TIMEOUT)])
   let res
   try{res=await fetchImpl(url,{headers:{Accept:accept,'User-Agent':agent},signal:timed,redirect:'follow'})}
   catch{throw networkError()}
   if(!res||!res.ok){const e=new UpdateError('http');e.status=res?.status??0;throw e}
   return readBody(res,limit,timed)
 }
 const json=text=>{try{return JSON.parse(text)}catch{fail('manifest')}}

 async function download(release,entry,url,ctl){
   const dir=join(root,release.version)
   const finalPath=join(dir,entry.name),part=finalPath+'.part'
   let fh=null
   const disk=async fn=>{try{return await fn()}catch(e){if(e instanceof UpdateError)throw e;fail('write')}}
   try{
     await disk(()=>{ensureRoot();mkdirSync(dir,{recursive:true,mode:0o700});if(unix)chmodSync(dir,0o700)})
     // Prepare the helper first: an unusable data path must fail before a large download.
     const helper=helperScript(os,dir,entry.name)
     const target=os==='linux'?appImage():os==='macos'?defaultBundle():null
     let idle
     const kick=()=>{clearTimeout(idle);idle=setTimeout(()=>ctl.abort('idle'),IDLE_TIMEOUT);idle.unref?.()}
     kick()
     try{
       let res
       try{res=await fetchImpl(url,{headers:{Accept:'application/octet-stream','User-Agent':agent},signal:ctl.signal,redirect:'follow'})}
       catch{throw networkError()}
       if(!res||!res.ok)fail('http')
       const length=res.headers?.get?.('content-length')
       if(length!=null&&length!==''&&Number(length)!==entry.size)fail('size')
       if(!res.body)fail('size')
       fh=await disk(()=>open(part,'w',0o600))
       const hash=createHash('sha256')
       let received=0
       const reader=res.body[Symbol.asyncIterator]()
       for(;;){
         let step
         try{step=await reader.next()}catch{throw networkError()}
         if(step.done)break
         kick()
         const chunk=step.value
         received+=chunk.length
         if(received>entry.size||received>MAX_ASSET){reader.return?.().catch?.(()=>{});fail('size')}
         hash.update(chunk)
         await disk(()=>fh.write(chunk))
         progress={received,total:entry.size}
       }
       if(ctl.signal.aborted)throw networkError()
       await disk(()=>fh.close());fh=null
       if(received!==entry.size)fail('size')
       if(hash.digest('hex')!==entry.sha256)fail('checksum')
     }finally{clearTimeout(idle)}
     if(ctl.signal.aborted)throw networkError()
     const helperPath=join(dir,helper.name)
     await disk(()=>{
       renameSync(part,finalPath)
       writeFileSync(helperPath,helper.text,{mode:0o700})
     })
     const next={version:release.version,assetName:entry.name,assetPath:finalPath,sha256:entry.sha256,size:entry.size,
       platform,arch,installMode:installMode(),target,helper:helperPath,notes:release.notes,pubDate:release.pubDate,
       releaseUrl:release.releaseUrl,createdAt:now()}
     await disk(()=>writeJson(stagedPath,next))
     const previous=staged
     staged=next
     if(previous&&previous.version!==next.version)try{rmSync(join(root,previous.version),{recursive:true,force:true})}catch{}
     if(state.attemptedVersion&&state.attemptedVersion!==next.version)clearAttempt()
     else notInstalled=false
     phase='ready';error=null;autoRetry=false
   }catch(e){
     if(fh)await fh.close().catch(()=>{})
     try{rmSync(part,{force:true})}catch{}
     throw e
   }
 }

 function record(e,ctl,manual=true){
   // A dismiss or disable cancels on purpose; it is not an error.
   if(ctl?.signal.aborted&&(ctl.signal.reason==='dismiss'||ctl.signal.reason==='disable')&&!closed)return
   const code=closed?'aborted':e instanceof UpdateError?e.updateCode:'network'
   if(!manual&&(code==='network'||code==='http'))autoRetry=true
   // A finished download must stay installable: auto failures keep ready and hide the error.
   if(!manual&&holdReady()){phase='ready';error=null;latest=stagedInfo();return}
   phase='error'
   error={code}
 }

 async function run(manual,install){
   const ctl=new AbortController()
   checkCtl=ctl
   const hold=!manual&&holdReady()
   if(!hold){phase='checking';error=null}
   let release,entry,url
   try{
     let info
     try{
       info=json(await get(releaseUrl,'application/vnd.github+json',MAX_RELEASE,ctl.signal))
     }catch(e){
       // 已经发布过版本之前，GitHub 的 releases/latest 返回 404；这不是故障，按“暂无更新”处理。
       if(e instanceof UpdateError&&e.updateCode==='http'&&e.status===404){
         if(holdReady()){phase='ready';return}
         latest=null;phase='idle'
         return
       }
       throw e
     }
     if(!info||!Array.isArray(info.assets))fail('manifest')
     const urls=new Map()
     for(const a of info.assets)
       if(a&&typeof a.name==='string'&&typeof a.browser_download_url==='string'&&!urls.has(a.name))urls.set(a.name,a.browser_download_url)
     const manifestUrl=urls.get('latest.json')
     if(!manifestUrl||!allowedUrl(manifestUrl))fail('manifest')
     const m=validateManifest(json(await get(manifestUrl,'application/octet-stream',MAX_MANIFEST,ctl.signal)))
     entry=m.assets[key]
     if(!entry)fail('manifest')
     url=urls.get(entry.name)
     if(!url||!allowedUrl(url))fail('manifest')
     release={...m,releaseUrl:allowedUrl(info.html_url)&&new URL(info.html_url).hostname==='github.com'?info.html_url:RELEASE_PAGE}
   }finally{
     if(checkCtl===ctl)checkCtl=null
     if(!closed){state.lastChecked=now();saveState()}
   }
   if(closed)fail('aborted')
   if(compareVersions(release.version,version)<=0){
     if(holdReady()){phase='ready';return}
     latest=null;phase='idle'
     return
   }
   latest={version:release.version,notes:release.notes,pubDate:release.pubDate,releaseUrl:release.releaseUrl}
   if(install&&installMode()==='exit'){
     // The user explicitly chose "update now": download even when automatic updates are off
     // and install when the app quits, without changing the automatic-update preference.
     if(state.skippedVersion===release.version)state.skippedVersion=null
     if(state.failedVersion===release.version)state.failedVersion=null
     state.approvedVersion=release.version
     saveState()
   }
   if(staged&&staged.version===release.version&&staged.sha256===entry.sha256&&intact(staged)){phase='ready';return}
   if(manual&&(state.skippedVersion===release.version||state.failedVersion===release.version)){
     // Asking explicitly overrides an earlier "skip this version" or a failed install.
     if(state.skippedVersion===release.version)state.skippedVersion=null
     if(state.failedVersion===release.version)state.failedVersion=null
     saveState()
   }
   const skipped=state.skippedVersion===release.version||state.failedVersion===release.version
   const approved=state.approvedVersion===release.version
   if(installMode()!=='exit'||((!state.enabled&&!approved)||skipped)){phase=staged?'ready':'idle';return}
   phase='downloading';progress={received:0,total:entry.size}
   const dl=new AbortController()
   downloadCtl=dl
   const job=download(release,entry,url,dl).catch(e=>record(e,dl,manual)).finally(()=>{
     if(downloadCtl===dl)downloadCtl=null
     if(downloading===job)downloading=null
     progress=null
   })
   downloading=job
 }

 function check({manual=false,install=false}={}){
   if(!supported){
     if(desktopHost&&manual){phase='error';error={code:'unsupported_platform'}}
     return Promise.resolve(status())
   }
   if(closed||downloading)return Promise.resolve(status())
   if(checking)return checking
   // Already downloaded: approving it needs no network round trip.
   if(install&&phase==='ready'&&staged&&intact(staged)&&installMode()==='exit'){
     if(state.approvedVersion!==staged.version){state.approvedVersion=staged.version;saveState()}
     if(state.skippedVersion===staged.version){state.skippedVersion=null;saveState()}
     return Promise.resolve(status())
   }
   const job=(async()=>{
     try{
       await run(manual===true,install===true)
       if(!manual&&!downloading)autoRetry=false
     }catch(e){record(e,null,manual===true)}
     finally{if(checking===job)checking=null}
     return status()
   })()
   checking=job
   return job
 }

 function status(){
   return {supported,enabled:state.enabled,current:version,phase,latest:latest&&{...latest},progress:progress&&{...progress},
     error:error&&{...error},installMode:installMode(),busy:busy(),lastChecked:state.lastChecked,skipped:state.skippedVersion,
     approved:state.approvedVersion,lastInstalled,notInstalled}
 }

 function dismiss(){
   if(!supported)return status()
   const v=latest?.version??staged?.version
   if(!v)return status()
   state.skippedVersion=v
   if(state.approvedVersion===v)state.approvedVersion=null
   if(state.attemptedVersion===v)state.attemptedVersion=null
   notInstalled=false
   saveState()
   if(downloadCtl)downloadCtl.abort('dismiss')
   removeVersion(v)
   phase=staged?'ready':'idle';error=null;progress=null
   return status()
 }

 function setEnabled(value){
   state.enabled=value===true
   if(!state.enabled)state.approvedVersion=null
   saveState()
   if(!state.enabled&&downloadCtl){
     downloadCtl.abort('disable')
     progress=null
     phase=staged?'ready':'idle'
   }
   return status()
 }

 // The command the Rust host starts, detached, after the window has closed. null means "nothing to do".
 function exitPlan({appBundle=null,appPid=null,relaunch=false,exe=null}={}){
   try{
     if(!supported||!staged||staged.installMode!=='exit')return null
     if(!state.enabled&&state.approvedVersion!==staged.version)return null
     const onDisk=readJson(stagedPath)
     if(!onDisk||onDisk.version!==staged.version||onDisk.sha256!==staged.sha256||!intact(staged))return null
     const pid=String(appPid??options.appPid??process.ppid)
     if(!/^[1-9]\d{0,9}$/.test(pid)||UNSAFE.test(staged.helper))return null
     let plan=null
     if(os==='windows'){
       const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',staged.helper,'-AppPid',pid]
       const app=relaunch===true?validWinExe(exe):null
       if(app)args.push('-App',app)
       plan={version:staged.version,program:'powershell.exe',args}
     }else if(os==='macos'){
       const bundle=validBundle(appBundle)??defaultBundle()??validBundle(staged.target)
       if(!bundle)return null
       const args=[staged.helper,pid,bundle]
       if(relaunch===true)args.push('relaunch')
       plan={version:staged.version,program:'/bin/sh',args}
     }else{
       const image=appImage()
       if(!(image&&image===staged.target))return null
       const args=[staged.helper,pid,image]
       if(relaunch===true)args.push('relaunch')
       plan={version:staged.version,program:'/bin/sh',args}
     }
     state.attemptedVersion=staged.version
     notInstalled=false
     saveState()
     return plan
   }catch{return null}
 }

 function close(){
   if(closed)return
   closed=true
   for(const t of timers.splice(0)){clearTimeout(t);clearInterval(t)}
   checkCtl?.abort('close')
   downloadCtl?.abort('close')
 }

 // Resolves once no check or download is running. Used by tests and orderly shutdown.
 async function idle(){
   while(checking||downloading)await Promise.allSettled([checking,downloading].filter(Boolean))
   return status()
 }

 if(supported){
   try{init()}catch{}
   if(autoCheck){
     // Checks run even when automatic download/install is off, so the user is told about new versions.
     // A short tick plus wall-clock comparison survives sleep; setInterval(1h) would drift after wake.
     const due=()=>{
       if(lastAttemptAt==null)return true
       const t=now()
       if(t<lastAttemptAt)return true
       return t-lastAttemptAt>=(autoRetry?retryMs:checkIntervalMs)
     }
     const tick=()=>{
       if(closed||!due())return
       lastAttemptAt=now()
       check({manual:false})
     }
     const first=setTimeout(tick,firstCheckDelayMs),repeat=setInterval(tick,tickMs)
     first.unref?.();repeat.unref?.()
     timers.push(first,repeat)
   }
 }
 return {status,check,dismiss,setEnabled,exitPlan,close,idle}
}
