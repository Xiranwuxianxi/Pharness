import assert from 'node:assert/strict'
import {test} from 'node:test'
import {win32} from 'node:path'
import {createLookTool,createPrograms} from './programs.mjs'

const missed=()=>{throw Error('missing')}
const dir=name=>[name,'dir']
const link=name=>[name,'link']
const noHits={programs:[],commands:[],guides:[],running:[]}
const names=rows=>rows.map(r=>r.name)
const md='---\nname: ego-browser\ndescription: >-\n  Control the local browser.\n---\n# Ego Browser\n'

function machine({platform='linux',home='/home/u',env={},dirs={},files={},modes={},links={},processPaths={},skills=[],exec=async()=>'',now}={}){
 const reads=[]
 const sources={skills,
  async readdir(p){
   if(!Object.hasOwn(dirs,p))return missed()
   const list=typeof dirs[p]==='function'?await dirs[p]():dirs[p]
   return list.map(entry=>{
    const [name,kind]=Array.isArray(entry)?entry:[entry,'file']
    return {name,isDirectory:()=>kind==='dir',isFile:()=>kind==='file',isSymbolicLink:()=>kind==='link'}
   })
  },
  async stat(p){return {isFile:()=>Object.hasOwn(modes,p),mode:modes[p]}},
  async readlink(p){return processPaths[p]??missed()},
  async realpath(p){
   const key=Object.keys(links).find(from=>p===from||p.startsWith(from+'/'))
   if(key)return links[key]+p.slice(key.length)
   return Object.hasOwn(dirs,p)||Object.hasOwn(files,p)?p:missed()
  },
  async readText(p){reads.push(p);return files[p]??missed()}
 }
 return {programs:createPrograms({platform,home,env,exec,sources,now}),reads}
}

test('Windows 查两处开始菜单、卸载注册表、两层安装目录、PATHEXT 和进程',async()=>{
 const home='C:\\Users\\u',roaming=win32.join(home,'AppData','Roaming'),local=win32.join(home,'AppData','Local')
 const menu='Microsoft\\Windows\\Start Menu\\Programs',user=win32.join(roaming,menu)
 const shared=win32.join('C:\\ProgramData',menu),install='C:\\Program Files\\Vendor\\Ego Browser'
 const npm=win32.join(roaming,'npm'),prefix='C:\\npm-prefix',active=win32.join(home,'.local','share','ego','active_version_dir')
 const {programs}=machine({platform:'win32',home,env:{Path:'"C:\\tools"',PATHEXT:'.CMD;.EXE',npm_config_prefix:prefix},dirs:{
  [shared]:[dir('Vendor'),'Uninstall Ego.lnk'],[win32.join(shared,'Vendor')]:['Ego Recorder.lnk'],
  [user]:['Ego Browser.lnk','卸载 Ego.lnk'],
  'C:\\Program Files':[dir('Vendor')],'C:\\Program Files\\Vendor':[dir('Ego Browser')],
  'C:\\Program Files (x86)':[dir('Ego Legacy')],[win32.join(local,'Programs')]:[dir('Ego Studio')],
  [win32.join(home,'.local','bin')]:['ego-local.exe'],[win32.join(home,'.local','share')]:[dir('ego')],[active]:['ego-active.cmd'],
  'C:\\tools':['ego.cmd','ego.txt','lego.exe',dir('ego-fake.exe')],[npm]:['ego.cmd','ego-npm.cmd'],[prefix]:['ego-prefix.cmd']
 },exec:async(cmd,args,opts)=>{
  assert.equal(cmd,'powershell.exe');assert.equal(opts.windowsHide,true);assert.equal(opts.timeout,8000)
  const script=args.at(-1)
  if(script.includes('Win32_Process')){
   assert.match(script,/Select-Object Name,ExecutablePath\b/)
   return JSON.stringify({Name:'ego.exe',ExecutablePath:win32.join(install,'ego.exe'),CommandLine:'ego --token=secret'})
  }
  for(const hive of ['HKLM','HKCU'])for(const view of ['', 'WOW6432Node\\'])assert.ok(script.includes(`${hive}:\\Software\\${view}Microsoft\\Windows\\CurrentVersion\\Uninstall`))
  return JSON.stringify([{DisplayName:'Ego Browser',InstallLocation:install,DisplayVersion:'2.1'},{DisplayName:'Ego Uninstall'}])
 }})
 const found=await programs.find('链接 ego 浏览器吗')
 assert.deepEqual(found.programs,[
  {name:'Ego Browser',path:install,version:'2.1',running:true},
  {name:'Ego Legacy',path:'C:\\Program Files (x86)\\Ego Legacy',version:'',running:false},
  {name:'Ego Recorder',path:win32.join(shared,'Vendor','Ego Recorder.lnk'),version:'',running:false},
  {name:'Ego Studio',path:win32.join(local,'Programs','Ego Studio'),version:'',running:false}
 ])
 assert.deepEqual(names(found.commands),['ego','ego-active','ego-local','ego-npm','ego-prefix'])
 assert.equal(found.commands[0].path,'C:\\tools\\ego.cmd')
 assert.deepEqual(found.running,[{name:'ego',path:win32.join(install,'ego.exe')}])
 assert.doesNotMatch(JSON.stringify(found),/secret|CommandLine/)
})

test('macOS 查两处 .app、无参数的进程路径和可执行命令',async()=>{
 const cli='/home/u/.local/share/ego/active_version_dir/bin/egoctl',npm='/npm/bin/ego-npm'
 const process='/Applications/Ego Browser.app/Contents/MacOS/Ego Browser'
 const {programs}=machine({platform:'darwin',env:{PATH:'/bin',NPM_CONFIG_PREFIX:'/npm'},dirs:{
  '/Applications':[dir('Ego Browser.app'),dir('Ego Data')],'/home/u/Applications':[link('Ego Notes.app')],
  '/bin':['ego-helper','ego-lorem'],'/home/u/.local/share':[dir('ego')],
  '/home/u/.local/share/ego/active_version_dir/bin':['egoctl'],'/npm/bin':['ego-npm']
 },modes:{[cli]:0o755,[npm]:0o700,'/bin/ego-helper':0o644},exec:async(cmd,args)=>{
  assert.equal(cmd,'/bin/ps');assert.deepEqual(args,['-axww','-o','comm='])
  return `${process}\nEgoAgent\n`
 }})
 const found=await programs.find('ego浏览器')
 assert.deepEqual(found.programs,[{name:'Ego Browser',path:'/Applications/Ego Browser.app',version:'',running:true},
  {name:'Ego Notes',path:'/home/u/Applications/Ego Notes.app',version:'',running:false}])
 assert.deepEqual(found.commands,[{name:'ego-npm',path:npm},{name:'egoctl',path:cli}])
 assert.deepEqual(found.running,[{name:'Ego Browser',path:process},{name:'EgoAgent',path:''}])
})

test('Linux 查 XDG .desktop、可执行链接和没有权限读路径的进程',async()=>{
 const system='/usr/share/applications/ego.desktop',user='/xdg/applications/ego-notes.desktop',cli='/home/u/.local/bin/ego'
 const hidden='/xdg/applications/ego-hidden.desktop'
 const {programs}=machine({env:{XDG_DATA_HOME:'/xdg',XDG_DATA_DIRS:'/usr/share'},dirs:{
  '/usr/share/applications':[link('ego.desktop')],'/xdg/applications':['ego-notes.desktop','ego-hidden.desktop'],
  '/home/u/.local/bin':[link('ego'),'ego.txt']
 },files:{[system]:'[Desktop Entry]\nType=Application\nName=Ego\nExec=ego --token=secret\n[Desktop Action Other]\nName=Wrong',
  [user]:'[Desktop Entry]\nName=Ego Notes\n',[hidden]:'[Desktop Entry]\nName=Ego Hidden\nHidden=true\n'},modes:{[cli]:0o755},
 processPaths:{'/proc/21/exe':'/opt/ego/ego'},exec:async(cmd,args)=>{
  assert.equal(cmd,'/bin/ps');assert.deepEqual(args,['-e','-o','pid=','-o','comm='])
  return ' 21 ego\n 22 ego-notes\n'
 }})
 const found=await programs.find('帮我操作 Ego')
 assert.deepEqual(found.programs,[{name:'Ego',path:system,version:'',running:true},{name:'Ego Notes',path:user,version:'',running:true}])
 assert.deepEqual(found.commands,[{name:'ego',path:cli}])
 assert.deepEqual(found.running,[{name:'ego',path:'/opt/ego/ego'},{name:'ego-notes',path:''}])
 assert.doesNotMatch(JSON.stringify(found),/secret/)
})

test('中英文分词，整词优先，短词排除中间命中，空了回退原词',async()=>{
 const {programs}=machine({platform:'darwin',dirs:{'/Applications':[
  'Lego','Diego','EGOBrowser','Egotron','Ego','A Ego','Browser','Retoolkit','ToolKit','ToolkitPro','微信企业版','chatgpt'
 ].map(name=>dir(name+'.app'))}})
 assert.deepEqual(names((await programs.find('帮我连接ego浏览器吗')).programs),['Ego','A Ego','EGOBrowser','Egotron'])
 assert.deepEqual(names((await programs.find('ego',{limit:2})).programs),['Ego','A Ego'])
 assert.deepEqual(names((await programs.find('toolkit')).programs),['ToolKit','ToolkitPro','Retoolkit'])
 assert.deepEqual(names((await programs.find('browser')).programs),['Browser','EGOBrowser'])
 assert.deepEqual(names((await programs.find('请问可以打开微信吗')).programs),['微信企业版'])
 assert.deepEqual(names((await programs.find('ChatGPT')).programs),['chatgpt'])
})

test('缓存共用一次扫描，满 60 秒后刷新，取消一个查询不影响另一个',async()=>{
 let clock=0,calls=0,resume
 const first=new Promise(resolve=>{resume=resolve})
 const {programs}=machine({now:()=>clock,exec:async()=>{calls++;return calls===1?first:'2 editor'}})
 const stop=new AbortController()
 const cancelled=programs.find('ego',{signal:stop.signal}),also=programs.find('editor')
 stop.abort()
 await assert.rejects(cancelled,{name:'AbortError'})
 resume('1 editor')
 assert.deepEqual(names((await also).running),['editor'])
 clock=59999
 await programs.find('unrelated');assert.equal(calls,1)
 clock=60000
 await programs.find('editor');assert.equal(calls,2)
})

test('进程和目录来源失败时，其他安装项、命令和 Skill 照常返回',async()=>{
 const {programs}=machine({platform:'darwin',env:{PATH:'/blocked:/ok'},dirs:{
  '/Applications':missed,'/home/u/Applications':[dir('Ego.app')],'/blocked':missed,'/ok':['egoctl'],
  '/bad-skills':missed,'/skills':[dir('ego-browser')],'/skills/ego-browser':[]
 },modes:{'/ok/egoctl':0o755},files:{'/skills/ego-browser/SKILL.md':md},
 skills:[{label:'Bad',dir:'/bad-skills'},{label:'Codex',dir:'/skills'}],exec:missed})
 const found=await programs.find('ego')
 assert.deepEqual(names(found.programs),['Ego']);assert.deepEqual(names(found.commands),['egoctl'])
 assert.deepEqual(found.guides,[{name:'ego-browser',description:'Control the local browser.',from:'Codex'}]);assert.deepEqual(found.running,[])
})

test('读目录卡住也会在十秒内交回已完成的来源',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const {programs}=machine({platform:'darwin',env:{PATH:'/slow:/ok'},dirs:{
  '/slow':()=>new Promise(()=>{}),'/ok':['egoctl'],'/Applications':[dir('Ego.app')]
 },modes:{'/ok/egoctl':0o755}})
 const done=programs.find('ego')
 await new Promise(resolve=>setImmediate(resolve))
 t.mock.timers.tick(9999)
 const found=await done
 assert.deepEqual(names(found.programs),['Ego']);assert.deepEqual(names(found.commands),['egoctl'])
})

test('Skill 同名去重，截断文本，拒绝越界和指向外部的链接',async()=>{
 const root='/shared/ego-browser',main=root+'/SKILL.md',outside='/private/token.txt'
 const body=md+'汉'.repeat(31000)
 const {programs,reads}=machine({dirs:{
  '/codex':[link('ego-browser')],'/claude':[dir('Ego-Browser')],'/claude/Ego-Browser':[],[root]:[]
 },files:{[main]:body,'/claude/Ego-Browser/SKILL.md':'Alternate instructions',
  [root+'/refs/usage.txt']:'Usage', [outside]:'private', '/private/nested/help.md':'private'},
 links:{'/codex/ego-browser':root,[root+'/leak.txt']:outside,[root+'/refs/escape']:'/private/nested',
  [root+'/alias.txt']:root+'/refs/usage.txt'},skills:[{label:'Codex',dir:'/codex'},{label:'Claude Code',dir:'/claude'}]})
 assert.deepEqual((await programs.find('ego')).guides,[{name:'ego-browser',description:'Control the local browser.',from:'Codex'}])
 assert.equal(await programs.guide('EGO-BROWSER'),body.slice(0,30000))
 assert.equal(await programs.guide('ego-browser',{file:'refs/usage.txt'}),'Usage')
 assert.equal(await programs.guide('ego-browser',{file:'alias.txt'}),'Usage')
 for(const file of ['../token.txt','refs/../usage.txt','..\\token.txt','/private/token.txt','C:\\secret.txt','refs//usage.txt','refs/file.txt:stream']){
  await assert.rejects(programs.guide('ego-browser',{file}),{code:'bad_path'})
 }
 assert.equal(await programs.guide('ego-browser',{file:'leak.txt'}),null)
 assert.equal(await programs.guide('ego-browser',{file:'refs/escape/help.md'}),null)
 assert.equal(await programs.guide('other'),null)
 assert.ok(reads.every(p=>!p.startsWith('/private/')))
})

test('查无匹配时给空结果，宿主工具如实说明',async()=>{
 const {programs}=machine()
 assert.deepEqual(await programs.find('missing'),noHits)
 assert.deepEqual(await programs.find(''),noHits)
 const tool=createLookTool({programs})
 assert.deepEqual(await tool.run({action:'find',query:'missing'}),{ok:true,text:'No matching programs, running processes, commands, or guides were found on this computer.'})
 assert.deepEqual(await tool.run({action:'guide',name:'missing'}),{ok:false,text:'No readable local guide file was found.'})
})

test('宿主工具传递参数和取消信号，提示先读 guide 再用 run_command',async()=>{
 const {signal}=new AbortController(),tool=createLookTool({programs:{
  async find(query,opts){assert.equal(query,'ego');assert.equal(opts.signal,signal);return {...noHits,
   commands:[{name:'ego',path:'/bin/ego'}],guides:[{name:'ego-browser',description:'Ego guide',from:'Codex'}]}},
  async guide(name,opts){assert.equal(name,'ego-browser');assert.deepEqual(opts,{file:'refs/help.md',signal});return 'Help'}
 }})
 assert.equal(tool.name,'on_this_computer');assert.equal(tool.sideEffect,'read');assert.equal(tool.timeoutMs,20000)
 const found=await tool.run({action:'find',query:'ego'},{signal})
 assert.equal(found.ok,true);assert.match(found.text,/read the instructions with guide.*\nThen use run_command/)
 assert.deepEqual(await tool.run({action:'guide',name:'ego-browser',file:'refs/help.md'},{signal}),{ok:true,text:'Help'})
})
