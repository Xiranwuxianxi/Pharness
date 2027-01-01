// 应用内更新试跑（Windows）：给装好的应用备好一个“新版本”，点界面上的更新按钮，确认安装完成并自动重新打开。
// 会真的安装软件，所以只在 CI 里运行。
// 用法：node scripts/update-smoke.mjs <安装目录> <安装包>
import {execFileSync,spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'

if(!process.env.CI||process.platform!=='win32')throw Error('Installs the app, so it only runs in CI on Windows')
const dir=resolve(process.argv[2]),setup=resolve(process.argv[3]),exe=join(dir,'pharness.exe'),PORT=9333
const load=p=>import(pathToFileURL(join(dir,'apps/projects',p)).href)
const step=s=>console.log('• '+s)
const until=async(check,label,ms=60000)=>{for(const end=Date.now()+ms;;){const v=await check();if(v)return v;if(Date.now()>end)throw Error('Timed out: '+label);await wait(300)}}
const ps=script=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','$env:PSModulePath="$PSHOME\\Modules;$env:PSModulePath";'+script],{encoding:'utf8',windowsHide:true}).trim()
/** 正在运行且已经有窗口的应用进程号，没有时是 0。 */
const shown=()=>Number(ps(`@(Get-Process pharness -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowHandle -ne 0 -and $_.Path -eq '${exe.replaceAll("'","''")}'})[0].Id`))||0

// 用安装包里自带的更新模块准备：它以为自己是旧版本，从假的发布页拿到这个安装包。
const {createUpdater}=await load('updater.mjs'),{storagePath}=await load('store.mjs')
const dataDir=dirname(storagePath()),body=readFileSync(setup),name='Pharness_99.0.0_x64-setup.exe'
const at='https://github.com/Xiranwuxianxi/Pharness/releases/download/v99.0.0/'
const files={
 [at+'latest.json']:JSON.stringify({version:'99.0.0',notes:'',pubDate:'',assets:{'windows-x64':{name,sha256:createHash('sha256').update(body).digest('hex'),size:body.length}}}),
 [at+name]:body,
 release:JSON.stringify({html_url:'https://github.com/Xiranwuxianxi/Pharness/releases/tag/v99.0.0',assets:['latest.json',name].map(n=>({name:n,browser_download_url:at+n}))})}
const staging=createUpdater({version:'0.0.1',arch:'x64',dataDir,autoCheck:false,releaseUrl:'release',fetch:async url=>new Response(files[url],{status:200})})
await staging.check({manual:true});assert.equal((await staging.idle()).phase,'ready');staging.close()
const log=join(dataDir,'updates','99.0.0','install.log'),mark=join(dir,'vendor/agent-cast/NOTICE')
assert.equal(existsSync(log),false);writeFileSync(mark,'old')
step('an update is ready in '+dataDir)

// 云端以管理员身份运行，这时 WebView2 只认注册表里的启动参数，不认环境变量。
const policy='HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments'
ps(`New-Item -Path '${policy}' -Force | Out-Null; Set-ItemProperty -Path '${policy}' -Name 'pharness.exe' -Value '--remote-debugging-port=${PORT}'`)
spawn(exe,[],{detached:true,stdio:'ignore'}).unref()
const before=await until(shown,'the window')
const page=await until(async()=>{try{return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(x=>x.type==='page')}catch{return null}},'the page').catch(e=>{
 console.error(ps("Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe' or Name='pharness.exe'\" | ForEach-Object { $_.CommandLine } | Out-String -Width 2000"));throw e
})
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=()=>no(Error('Could not reach the page'))})
let id=0
const evaluate=expression=>new Promise((ok,no)=>{
 const n=++id,timer=setTimeout(()=>no(Error('The page did not answer')),10000)
 const on=e=>{const m=JSON.parse(e.data);if(m.id!==n)return;clearTimeout(timer);ws.removeEventListener('message',on);ok(m.result?.result?.value)}
 ws.addEventListener('message',on);ws.send(JSON.stringify({id:n,method:'Runtime.evaluate',params:{expression,returnByValue:true}}))
})
// 和用户一样点横幅上的按钮；点下去之后页面随应用一起关闭，所以稍后再点，先让这次调用返回。
const label=await until(()=>evaluate(`(()=>{const b=document.querySelector('#update-banner [data-go=updateQuit]');if(!b||b.disabled)return '';setTimeout(()=>b.click(),200);return b.textContent})()`),'the update button')
step('clicked: '+label)

await until(()=>existsSync(log),'the installer',180000)
assert.match(readFileSync(log,'utf8'),/^ok 0/);assert.notEqual(readFileSync(mark,'utf8'),'old','the files must be replaced')
step('installed')
const after=await until(()=>{const p=shown();return p!==before&&p},'the app to open again')
await wait(5000);assert.equal(shown(),after,'the reopened app must stay open')
step('the app opened again by itself')
execFileSync('taskkill',['/PID',String(after),'/T','/F'],{stdio:'ignore'})
