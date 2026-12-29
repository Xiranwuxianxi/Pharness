import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {runCommand} from './shell.mjs'

// 取消一条命令必须终止整棵进程树：宿主包了一层 shell 时，真正的进程是它的子进程，
// 只杀直接子进程会留下继续运行的孤儿。孙进程继承 stdio 管道，所以“等 close 再结算”会一直等不到。
// 整树终止目前只在 Windows 上实测验证。
test('cancelling a command stops the whole process tree, not just the shell wrapper',{timeout:60000,skip:process.platform!=='win32'?'process-tree termination is only verified on Windows':false},async t=>{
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
 // 等孙进程真的起来并且在心跳。
 for(let i=0;i<100&&beats()<2;i++)await wait(100)
 const before=beats()
 await wait(400)
 assert.ok(beats()>before,'the grandchild is really running before the cancel')
 ac.abort()
 const result=await Promise.race([done,wait(20000).then(()=>{throw Error('runCommand did not settle after the cancel')})])
 assert.equal(result.canceled,true,'the result says the command was canceled')
 assert.equal(result.timedOut,false,'a cancel is not reported as a timeout')
 // 取消之后心跳必须停下来。
 await wait(1200)
 const a=beats();await wait(800);const b=beats()
 assert.equal(b,a,'the grandchild keeps running after the cancel')
 assert.ok(existsSync(marker),'the grandchild did write its marker')
 const pid=JSON.parse(readFileSync(marker,'utf8')).pid
 let alive=true
 for(let i=0;i<50&&alive;i++){try{process.kill(pid,0);alive=true}catch{alive=false}if(alive)await wait(100)}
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
 assert.equal(existsSync(marker),false,'the program ran even though the command was already canceled')
})
