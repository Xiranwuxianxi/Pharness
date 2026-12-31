import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {runCommand,formatResult,classify,parseCommand,commandEnv,spawnArgv} from './shell.mjs'

function fakeChild(pid){
 const child=new EventEmitter()
 child.pid=pid
 child.stdout=Object.assign(new EventEmitter(),{setEncoding(){},destroy(){}})
 child.stderr=Object.assign(new EventEmitter(),{setEncoding(){},destroy(){}})
 return child
}

// 取消一条命令必须终止整棵进程树：宿主包了一层 shell 时，真正的进程是它的子进程，
// 只杀直接子进程会留下继续运行的孤儿。孙进程继承 stdio 管道，所以“等 close 再结算”会一直等不到。
// 三个系统都真的跑：Windows 用 taskkill，Linux 和 macOS 用独立进程组。
test('cancelling a command stops the whole process tree, not just the shell wrapper',{timeout:60000},async t=>{
 const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-killtree-'))
 const marker=join(dir,'child.json'),parent=join(dir,'parent.mjs'),child=join(dir,'child.mjs')
 t.after(()=>{
  if(existsSync(marker)){try{process.kill(JSON.parse(readFileSync(marker,'utf8')).pid,'SIGKILL')}catch{}}
  rmSync(dir,{recursive:true,force:true})
 })
 writeFileSync(child,`import {writeFileSync,appendFileSync} from 'node:fs'
const marker=process.argv[2]
writeFileSync(marker,JSON.stringify({pid:process.pid,at:Date.now()}))
setInterval(()=>{appendFileSync(marker+'.beat',String(Date.now())+'\\n');process.stdout.write('beat\\n')},100)
`)
 writeFileSync(parent,`import {spawn} from 'node:child_process'
spawn(process.execPath,[${JSON.stringify(child)},${JSON.stringify(marker)}],{stdio:'inherit'})
setInterval(()=>{},1000)
`)
 const beats=()=>existsSync(marker+'.beat')?readFileSync(marker+'.beat','utf8').trim().split('\n').filter(Boolean).length:0
 const ac=new AbortController()
 const done=runCommand(['node',parent],{cwd:dir,signal:ac.signal,timeoutMs:60000})
 // 心跳间隔会受并发负载影响；等到实际写出三次，不假定 400ms 内必有下一次。
 const before=beats()
 for(let i=0;i<100&&beats()<before+3;i++)await wait(100)
 const running=beats()>=before+3
 ac.abort()
 const result=await Promise.race([done,wait(20000,undefined,{ref:false}).then(()=>{throw Error('runCommand did not settle after the cancel')})])
 assert.ok(running,'the grandchild is really running before the cancel')
 assert.equal(result.canceled,true,'the result says the command was canceled')
 assert.equal(result.timedOut,false,'a cancel is not reported as a timeout')
 assert.equal(result.terminationConfirmed,true,'process-tree termination was confirmed')
 // 取消之后心跳必须停下来。
 await wait(1200)
 const a=beats();await wait(800);const b=beats()
 assert.equal(b,a,'the grandchild keeps running after the cancel')
 assert.ok(existsSync(marker),'the grandchild did write its marker')
 const pid=JSON.parse(readFileSync(marker,'utf8')).pid
 let alive=true
 for(let i=0;i<300&&alive;i++){try{process.kill(pid,0);alive=true}catch{alive=false}if(alive)await wait(100)}
 assert.equal(alive,false,'the grandchild process is still there')
})

// 启动之前就已经取消：不能先真的跑一次再杀。
test('a command that is already canceled never starts a process',{timeout:30000},async t=>{
 const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-precancel-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const marker=join(dir,'started.txt'),script=join(dir,'p.mjs')
 writeFileSync(script,"import {writeFileSync} from 'node:fs'\nwriteFileSync(process.argv[2],'1')\n")
 const ac=new AbortController()
 ac.abort()
 const result=await runCommand(['node',script,marker],{cwd:dir,signal:ac.signal,timeoutMs:60000})
 assert.equal(result.canceled,true)
 assert.equal(result.timedOut,false)
 assert.equal(result.terminationConfirmed,true)
 assert.equal(existsSync(marker),false,'the program ran even though the command was already canceled')
})

// T5: win32 taskkill 异步触发 error（如 ENOENT）不能让宿主崩溃，并应如实报告未确认终止。
test('win32 taskkill async ENOENT error does not crash and reports terminationConfirmed false',{timeout:10000},async()=>{
 const events=[]
 let tkProc
 const spawnStub=cmd=>{
  if(String(cmd).toLowerCase().includes('taskkill')){
   events.push('taskkill:spawn')
   tkProc=new EventEmitter()
   queueMicrotask(()=>{
    events.push('taskkill:error')
    tkProc.emit('error',Object.assign(Error('spawn ENOENT'),{code:'ENOENT'}))
   })
   return tkProc
  }
  const child=fakeChild(4242)
  child.kill=sig=>{events.push('child:kill:'+sig);child.emit('close',null,sig);return true}
  return child
 }
 const ac=new AbortController()
 const done=runCommand([process.execPath,'app.mjs'],{cwd:process.cwd(),platform:'win32',signal:ac.signal,spawn:spawnStub})
 ac.abort()
 const result=await done
 assert.equal(result.canceled,true)
 assert.equal(result.timedOut,false)
 assert.equal(result.terminationConfirmed,false)
 assert.deepEqual(events,['taskkill:spawn','taskkill:error','child:kill:SIGKILL'])
 assert.match(formatResult(['node','app.mjs'],result),/termination not confirmed/)
})

// T6: win32 必须等 taskkill 触发 exit 后再兜底执行 child.kill，否则父 cmd 先死会导致 taskkill 漏掉子树。
test('win32 waits for taskkill exit before calling child.kill',{timeout:10000},async()=>{
 const events=[]
 let tkProc,tkArgs,child
 const spawnStub=(cmd,args)=>{
  if(String(cmd).toLowerCase().includes('taskkill')){
   events.push('taskkill:spawn')
   tkArgs=args
   tkProc=new EventEmitter()
   return tkProc
  }
  child=fakeChild(5151)
  child.kill=sig=>{events.push('child:kill:'+sig);return true}
  return child
 }
 const ac=new AbortController()
 const done=runCommand([process.execPath,'app.mjs'],{cwd:process.cwd(),platform:'win32',signal:ac.signal,spawn:spawnStub})
 ac.abort()
 await wait(30)
 assert.deepEqual(events,['taskkill:spawn'],'child.kill must wait until taskkill exits')
 assert.deepEqual(tkArgs,['/pid','5151','/t','/f'])
 events.push('taskkill:exit')
 tkProc.emit('exit',0,null)
 let settled=false
 done.then(()=>{settled=true})
 await wait(0)
 assert.equal(settled,false,'taskkill exit alone must not release the working copy')
 child.emit('close',1,null)
 const result=await done
 assert.equal(result.canceled,true)
 assert.equal(result.timedOut,false)
 assert.equal(result.terminationConfirmed,true)
 assert.deepEqual(events,['taskkill:spawn','taskkill:exit','child:kill:SIGKILL'])

 // taskkill 以非 0（如 128 找不到进程）退出时，不应虚报已确认终止。
 const ac2=new AbortController()
 let tkProc2,child2
 const spawnFail=cmd=>{
  if(String(cmd).toLowerCase().includes('taskkill')){tkProc2=new EventEmitter();return tkProc2}
  child2=fakeChild(6262)
  child2.kill=()=>true
  return child2
 }
 const done2=runCommand([process.execPath,'app.mjs'],{cwd:process.cwd(),platform:'win32',signal:ac2.signal,spawn:spawnFail})
 ac2.abort()
 child2.emit('close',1,null)
 await wait(10)
 tkProc2.emit('exit',128,null)
 const result2=await done2
 assert.equal(result2.canceled,true)
 assert.equal(result2.terminationConfirmed,false)
})

test('win32 does not confirm termination if inherited pipes never close',{timeout:10000},async()=>{
 const ac=new AbortController(),tk=new EventEmitter(),child=fakeChild(6363)
 child.kill=()=>true
 const done=runCommand([process.execPath,'app.mjs'],{
  cwd:process.cwd(),platform:'win32',signal:ac.signal,graceMs:30,
  spawn:cmd=>cmd.toLowerCase().includes('taskkill')?tk:child,
 })
 ac.abort()
 tk.emit('exit',0,null)
 child.emit('exit',1,null)
 const result=await done
 assert.equal(result.canceled,true)
 assert.equal(result.terminationConfirmed,false)
})

// T7a: POSIX 分支使用 detached: true 启动，按进程组发送 SIGTERM -> SIGKILL，且不被提前 close 取消升级。
test('POSIX uses detached process group and escalates SIGTERM to SIGKILL even after early close',{timeout:10000},async()=>{
 let spawnOpts,child
 const signals=[]
 const spawnStub=(_cmd,_args,opts)=>{
  spawnOpts=opts
  child=fakeChild(7373)
  child.kill=sig=>{signals.push(['child',sig]);return true}
  return child
 }
 const killStub=(pid,sig)=>{
  signals.push([pid,sig])
  if(sig==='SIGKILL')throw Object.assign(Error('No such process'),{code:'ESRCH'})
 }
 const ac=new AbortController()
 const done=runCommand(['node','app.mjs'],{cwd:process.cwd(),platform:'linux',signal:ac.signal,spawn:spawnStub,kill:killStub,graceMs:30})
 assert.equal(spawnOpts.detached,true,'POSIX command must lead its own process group')
 assert.equal(spawnOpts.shell,false)
 ac.abort()
 // 模拟直接子进程在 SIGTERM 后立刻关闭，但进程组仍可能有孙进程存活。
 child.emit('close',null,'SIGTERM')
 const result=await done
 assert.equal(result.canceled,true)
 assert.equal(result.timedOut,false)
 assert.equal(result.terminationConfirmed,true)
 assert.deepEqual(signals,[[-7373,'SIGTERM'],[-7373,'SIGKILL']])

 // 进程组杀除遭遇非 ESRCH 错误（如 EPERM）时，如实返回 terminationConfirmed: false。
 const acErr=new AbortController()
 const errResult=await (async()=>{
  const p=runCommand(['node','app.mjs'],{
   cwd:process.cwd(),platform:'linux',signal:acErr.signal,graceMs:20,
   spawn:()=>{child=fakeChild(8484);return child},
   kill:()=>{throw Object.assign(Error('Operation not permitted'),{code:'EPERM'})},
  })
  acErr.abort()
  return p
 })()
 assert.equal(errResult.canceled,true)
 assert.equal(errResult.terminationConfirmed,false)
})

// T7b: POSIX 真实进程组终止检查（孙进程忽略 SIGTERM，验证 SIGKILL 升级清掉整组）。
test('POSIX real process-group kill stops a grandchild that ignores SIGTERM',{timeout:30000,skip:process.platform==='win32'?'runs on POSIX only':false},async t=>{
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'pharness-posix-killtree-'))
 const marker=join(dir,'child.json'),parent=join(dir,'parent.mjs'),child=join(dir,'child.mjs')
 t.after(()=>{
  if(existsSync(marker)){try{process.kill(JSON.parse(readFileSync(marker,'utf8')).pid,'SIGKILL')}catch{}}
  rmSync(dir,{recursive:true,force:true})
 })
 writeFileSync(child,`import {writeFileSync,appendFileSync} from 'node:fs'
process.on('SIGTERM',()=>{})
const marker=process.argv[2]
writeFileSync(marker,JSON.stringify({pid:process.pid,at:Date.now()}))
setInterval(()=>{appendFileSync(marker+'.beat',String(Date.now())+'\\n');process.stdout.write('beat\\n')},100)
`)
 writeFileSync(parent,`import {spawn} from 'node:child_process'
spawn(process.execPath,[${JSON.stringify(child)},${JSON.stringify(marker)}],{stdio:'inherit'})
setInterval(()=>{},1000)
`)
 const beats=()=>existsSync(marker+'.beat')?readFileSync(marker+'.beat','utf8').trim().split('\n').filter(Boolean).length:0
 const ac=new AbortController()
 const done=runCommand(['node',parent],{cwd:dir,signal:ac.signal,timeoutMs:30000,graceMs:300})
 for(let i=0;i<100&&beats()<2;i++)await wait(100)
 assert.ok(existsSync(marker),'the grandchild wrote its marker')
 ac.abort()
 const result=await Promise.race([done,wait(10000).then(()=>{throw Error('runCommand did not settle after POSIX cancel')})])
 assert.equal(result.canceled,true)
 assert.equal(result.timedOut,false)
 assert.equal(result.terminationConfirmed,true)
 const pid=JSON.parse(readFileSync(marker,'utf8')).pid
 let alive=true
 for(let i=0;i<300&&alive;i++){try{process.kill(pid,0);alive=true}catch{alive=false}if(alive)await wait(100)}
 assert.equal(alive,false,'the grandchild process is still alive after POSIX group kill')
})

test('path deny normalizes backslashes and rejects .. segments, leading \\, and drive-relative args',()=>{
 const deny=arg=>classify(parseCommand(['git','diff',arg])).decision
 assert.equal(deny('foo\\..\\bar'),'deny')
 assert.equal(deny('foo/../bar'),'deny')
 assert.equal(deny('..'),'deny')
 assert.equal(deny('foo\\..'),'deny')
 assert.equal(deny('\\Windows\\notepad.exe'),'deny')
 assert.equal(deny('C:foo'),'deny')
 assert.equal(deny('C:'),'deny')
 assert.equal(deny('C:\\Windows\\notepad.exe'),'deny')
 assert.equal(classify(parseCommand(['git','diff','src/app.mjs'])).decision,'allow')
})

test('git denies pager open flags and diff/show external helpers',()=>{
 for(const args of [
  ['git','grep','-O','pattern'],
  ['git','grep','-Oless','pattern'],
  ['git','grep','--open-files-in-pager','pattern'],
  ['git','grep','--open-files-in-pager=less','pattern'],
  ['git','diff','--ext-diff'],
  ['git','diff','--ext-diff=evil'],
  ['git','show','--textconv'],
  ['git','show','--textconv=evil'],
 ])assert.equal(classify(parseCommand(args)).decision,'deny',args.join(' '))
 assert.equal(classify(parseCommand(['git','diff','--no-ext-diff','--no-textconv'])).decision,'allow')
 assert.equal(classify(parseCommand(['git','grep','pattern'])).decision,'allow')
})

test('npm/yarn/pnpm run is allow only for verify scripts and otherwise asks with the script in the key',()=>{
 assert.deepEqual(classify(parseCommand(['npm','run','test'])),{decision:'allow',program:'npm',key:'npm run test',reason:'allowlist'})
 assert.deepEqual(classify(parseCommand(['yarn','run','lint'])),{decision:'allow',program:'yarn',key:'yarn run lint',reason:'allowlist'})
 assert.deepEqual(classify(parseCommand(['pnpm','run','typecheck'])),{decision:'allow',program:'pnpm',key:'pnpm run typecheck',reason:'allowlist'})
 assert.deepEqual(classify(parseCommand(['npm','run','deploy'])),{decision:'ask',program:'npm',key:'npm run deploy',reason:'unlisted'})
 assert.deepEqual(classify(parseCommand(['yarn','run','publish-docs'])),{decision:'ask',program:'yarn',key:'yarn run publish-docs',reason:'unlisted'})
 assert.deepEqual(classify(parseCommand(['pnpm','run','release'])),{decision:'ask',program:'pnpm',key:'pnpm run release',reason:'unlisted'})
 assert.equal(classify(parseCommand(['npm','test'])).decision,'allow')
})

test('commandEnv sets NoDefaultCurrentDirectoryInExePath',()=>{
 assert.equal(commandEnv({PATH:'C:\\Windows\\System32'}).NoDefaultCurrentDirectoryInExePath,'1')
})

test('win32 spawnArgv resolves PATH outside cwd and uses System32 cmd only for .cmd/.bat',{skip:process.platform!=='win32'?'Windows PATH resolution':false},t=>{
 const area=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-win-spawn-'))
 t.after(()=>rmSync(area,{recursive:true,force:true}))
 const cwd=join(area,'cwd'),bin=join(area,'bin')
 mkdirSync(cwd);mkdirSync(bin)
 writeFileSync(join(cwd,'pharnessprobe.cmd'),'@echo off\r\n')
 writeFileSync(join(cwd,'pharnessprobe.exe'),'decoy')
 writeFileSync(join(bin,'pharnessprobe.cmd'),'@echo off\r\n')
 writeFileSync(join(bin,'pharnessprobe.exe'),'real')
 const env={PATH:'.'+';'+cwd+';'+bin,PATHEXT:'.EXE;.CMD',SystemRoot:process.env.SystemRoot||'C:\\Windows'}
 const calls=[]
 const spawnStub=(cmd,args,opts)=>{calls.push({cmd,args,opts});return fakeChild(1)}
 spawnArgv(['pharnessprobe'],{cwd,env,platform:'win32',spawn:spawnStub})
 assert.equal(calls.length,1)
 assert.equal(String(calls[0].cmd).toLowerCase(),join(bin,'pharnessprobe.exe').toLowerCase())
 assert.deepEqual(calls[0].args,[])
 calls.length=0
 writeFileSync(join(bin,'pharnessbat.cmd'),'@echo off\r\n')
 writeFileSync(join(cwd,'pharnessbat.cmd'),'@echo off\r\n')
 spawnArgv(['pharnessbat','ok'],{cwd,env,platform:'win32',spawn:spawnStub})
 assert.equal(calls.length,1)
 assert.equal(String(calls[0].cmd).toLowerCase(),join(env.SystemRoot,'System32','cmd.exe').toLowerCase())
 assert.match(String(calls[0].args[3]),new RegExp(join(bin,'pharnessbat.cmd').replace(/\\/g,'\\\\'),'i'))
 assert.throws(()=>spawnArgv(['onlycwd'],{cwd,env:{...env,PATH:cwd},platform:'win32',spawn:spawnStub}),{code:'spawn_failed'})
})

test('git 名字像只读但会写文件或改分支的要问用户',()=>{
 const d=(...a)=>classify(parseCommand(['git',...a])).decision
 for(const a of [['branch'],['branch','-a'],['branch','-vv'],['branch','--show-current'],['branch','--list','feat*'],['branch','--merged','main'],['branch','--sort=-committerdate'],['log','--oneline'],['diff','--stat']])assert.equal(d(...a),'allow',a.join(' '))
 for(const a of [['branch','-D','main'],['branch','-d','x'],['branch','--delete','x'],['branch','-f','main','HEAD~5'],['branch','-m','a','b'],['branch','new'],['branch','-u','origin/x'],['branch','--edit-description'],
  ['diff','--output=package.json'],['diff','--outp=package.json'],['log','--output','a.js'],['show','--output=a']])assert.equal(d(...a),'ask',a.join(' '))
})
