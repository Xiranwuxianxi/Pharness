// 安装包试装：在全新的机器上安装、打开窗口、用包里自带的 Node 跑命令行任务、强行关闭、卸载。
// 会真的安装和卸载软件，所以只在 CI 里运行。
// 用法：node scripts/installed-smoke.mjs <安装包> <截图目录>
import {execFileSync,spawn} from 'node:child_process'
import {existsSync,mkdirSync,openSync,readFileSync,readdirSync} from 'node:fs'
import {basename,dirname,join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'

if(!process.env.CI)throw Error('Installs and removes the app, so it only runs in CI')
const file=resolve(process.argv[2]),shots=resolve(process.argv[3]),os=process.platform,win=os==='win32',mac=os==='darwin',appImage=file.endsWith('.AppImage')
mkdirSync(shots,{recursive:true})
const run=(cmd,args,o={})=>execFileSync(cmd,args,{encoding:'utf8',stdio:['ignore','pipe','inherit'],windowsHide:true,maxBuffer:2**26,...o})
// 先找系统自带模块：云端机器装了整套 Azure 模块，逐个扫描会卡住。
const ps=script=>run('powershell.exe',['-NoProfile','-NonInteractive','-Command','$env:PSModulePath="$PSHOME\\Modules;$env:PSModulePath";'+script]).trim()
const step=s=>console.log('• '+s)
const until=async(check,label,ms=60000)=>{for(const end=Date.now()+ms;;){const v=await check();if(v)return v;if(Date.now()>end)throw Error('Timed out: '+label);await wait(500)}}

/** 装好后返回 {res 资源目录, start 启动命令, remove 卸载}。 */
async function install(){
 if(win){
  run(file,['/S'],{timeout:300000})
  const key='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Pharness'
  const dir=await until(()=>ps(`(Get-ItemProperty '${key}' -ErrorAction SilentlyContinue).InstallLocation`).replaceAll('"',''),'the uninstall entry')
  return {res:dir,start:[join(dir,'pharness.exe')],async remove(){
   run(join(dir,'uninstall.exe'),['/S'],{timeout:300000})
   // 卸载程序会把自己复制到临时目录再执行，先返回，后删完。
   await until(()=>!existsSync(join(dir,'pharness.exe')),'the uninstaller')
  }}
 }
 if(mac){
  const at=join(shots,'..','dmg-mount');run('hdiutil',['attach',file,'-nobrowse','-readonly','-mountpoint',at])
  const app=join('/Applications',readdirSync(at).find(n=>n.endsWith('.app')))
  run('ditto',[join(at,basename(app)),app]);run('hdiutil',['detach',at])
  // 只有本地签名，没有开发者证书：签名结构必须完整，否则下载后会被说成“已损坏”；系统不信任它是预期的，只记录。
  run('codesign',['--verify','--deep','--strict',app]);step('signature is intact')
  try{run('spctl',['--assess','-vv',app]);step('Gatekeeper: accepted')}catch{step('Gatekeeper: asks the user first')}
  return {res:join(app,'Contents/Resources'),start:['open',app],async remove(){run('rm',['-rf',app])}}
 }
 if(appImage){
  run('chmod',['+x',file]);const dir=join(shots,'..','appimage');mkdirSync(dir,{recursive:true});run(file,['--appimage-extract'],{cwd:dir})
  const cli=run('find',[dir,'-path','*/apps/projects/cli.mjs']).trim().split('\n')[0]
  return {res:resolve(dirname(cli),'../..'),start:[file],async remove(){}}
 }
 run('sudo',['apt-get','install','-y','--no-install-recommends',file],{stdio:'inherit'})
 const name=run('dpkg-deb',['-f',file,'Package']).trim(),cli=run('dpkg',['-L',name]).split('\n').find(p=>p.endsWith('/apps/projects/cli.mjs'))
 return {res:resolve(dirname(cli),'../..'),start:['pharness'],async remove(){run('sudo',['apt-get','remove','-y',name],{stdio:'inherit'});assert.equal(existsSync(cli),false)}}
}
const processes=()=>win
 ?[].concat(JSON.parse(ps('@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine) | ConvertTo-Json -Compress'))).map(p=>({pid:p.ProcessId,parent:p.ParentProcessId,cmd:p.CommandLine||p.Name}))
 :run('ps',['-axww','-o','pid=,ppid=,command=']).split('\n').map(l=>/^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map(m=>({pid:+m[1],parent:+m[2],cmd:m[3]}))
/** 桌面后端：由窗口进程启动、带 --desktop 的 Node。 */
const backend=()=>processes().find(p=>/service\.mjs/.test(p.cmd)&&/--desktop/.test(p.cmd)&&/runtime[\\/]node/.test(p.cmd))
const windowShown=()=>{
 if(win)return ps("@(Get-Process pharness -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowHandle -ne 0}).Count")!=='0'
 if(mac)return run('osascript',['-l','JavaScript','-e',"ObjC.import('CoreGraphics');ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17,0))).filter(w=>/pharness/i.test(w.kCGWindowOwnerName)&&w.kCGWindowBounds.Height>300).length"]).trim()!=='0'
 try{return run('xdotool',['search','--onlyvisible','--name','^Pharness$']).trim()!==''}catch{return false}
}
const shot=name=>{
 const to=join(shots,name+'.png')
 if(win){
  // 云端机器会弹出系统欢迎页盖住屏幕，所以截程序自己的窗口（用的是包里的桌面脚本）。
  const windowId=Number(ps('@(Get-Process pharness | Where-Object {$_.MainWindowHandle -ne 0})[0].MainWindowHandle'))
  run('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',join(app.res,'apps/projects/desktop/win.ps1')],{stdio:['pipe','pipe','inherit'],input:JSON.stringify({id:1,op:'screenshot',windowId,out:to})+'\n',timeout:60000})
 }
 else if(mac)run('screencapture',['-x',to])
 else run('import',['-window','root',to])
}

const app=await install();step('installed: '+app.res)
const node=join(app.res,'runtime',win?'node.exe':'node')
const {storagePath}=await import(pathToFileURL(join(app.res,'apps/projects/store.mjs')).href),db=storagePath()
assert.equal(existsSync(db),false,'the machine must start without any Pharness data')

const log=join(shots,'app.log'),out=openSync(log,'w')
const child=spawn(app.start[0],app.start.slice(1),{detached:true,stdio:['ignore',out,out],env:{...process.env,...(appImage?{APPIMAGE_EXTRACT_AND_RUN:'1'}:{})}});child.unref()
let host
try{
 host=await until(backend,'the backend started by the window')
 await until(windowShown,'the window');await until(()=>existsSync(db),'the database')
 await wait(12000);shot('window');assert.ok(existsSync(join(shots,'window.png')),'the window can be captured')
 assert.equal(backend()?.pid,host.pid,'the backend must still be the same process')
 step('window and backend are running')
}catch(e){try{shot('failed')}catch{};console.error(readFileSync(log,'utf8').slice(-4000));throw e}

// 窗口开着的同时，包里的命令行也要能用（用另一份临时数据）。
run(node,[fileURLToPath(new URL('headless-smoke.mjs',import.meta.url)),'--app',app.res],{stdio:'inherit',timeout:300000});step('packaged command line works')

// 窗口进程被强行结束时，后端要自己退出，不能留在后台。
const parent=host.parent;process.kill(parent,'SIGKILL')
await until(()=>!processes().some(p=>p.pid===host.pid),'the backend to exit after the window was killed',30000);step('no process is left behind')

await wait(2000);await app.remove();assert.ok(existsSync(db),'uninstalling must keep the user\'s data');step('removed; user data kept')
