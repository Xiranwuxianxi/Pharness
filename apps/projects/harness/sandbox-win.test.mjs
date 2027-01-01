import assert from 'node:assert/strict'
import childProcess,{execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {link,lstat,mkdir,mkdtemp,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {promisify} from 'node:util'
import test from 'node:test'
import {createWinSandbox} from './sandbox-win.mjs'

const exec=promisify(execFile)
const runOptions={windowsHide:true,timeout:10000}
const blocked=`const assert=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path')
const dir=process.argv[1],file=p.join(dir,'keep')
fs.writeFileSync('write-'+process.pid,'ok')
for(const op of [()=>fs.writeFileSync(file,'bad'),()=>fs.appendFileSync(file,'bad'),
 ()=>fs.renameSync(file,p.join(dir,'moved')),()=>fs.unlinkSync(file),()=>fs.writeFileSync(p.join(dir,'new'),'bad')])
 assert.throws(op,{code:/^(EACCES|EPERM)$/})
`

async function output(child){
 let stdout='',stderr=''
 child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s})
 child.stderr.setEncoding('utf8').on('data',s=>{stderr+=s})
 const [code,signal]=await once(child,'close')
 return {code,signal,stdout,stderr}
}

function firstLine(child){
 return new Promise((resolve,reject)=>{
  let text=''
  function data(chunk){
   text+=chunk
   const end=text.indexOf('\n')
   if(end!==-1){child.stdout.off('data',data);resolve(text.slice(0,end).trim())}
  }
  child.stdout.setEncoding('utf8').on('data',data)
  child.once('error',reject)
  child.once('close',code=>reject(Error(`process exited ${code} before output: ${text}`)))
 })
}

function alive(pid){
 try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}
}

test('Windows sandbox', {skip:process.platform!=='win32',timeout:300000},async t=>{
 const scratch=await mkdtemp(join(tmpdir(),'pharness-win-test-'))
 t.after(()=>rm(scratch,{recursive:true,force:true}))
 const dir=join(scratch,'监管 & work'), outside=join(scratch,'outside'), box=join(dir,'copy')
 await mkdir(box,{recursive:true})
 await mkdir(outside)
 const keep=join(outside,'keep')
 await writeFile(keep,'original')
 await writeFile(join(box,'existing'),'keep')
 const sandbox=createWinSandbox({dir})
 const run=(code,args=[],options={})=>sandbox.spawn(process.execPath,['-e',code,...args],{...runOptions,cwd:box,...options})

 await t.test('ready builds the launcher and shares the real proof',async t=>{
  const started=performance.now()
  const ready=sandbox.ready()
  assert.strictEqual(sandbox.ready(),ready)
  assert.deepEqual(await ready,{ok:true})
  assert.strictEqual(sandbox.ready(),ready)
  t.diagnostic(`first ready (build and proof): ${(performance.now()-started).toFixed(1)} ms`)
  await assert.rejects(sandbox.allow(dir),/inside/)
  await assert.rejects(sandbox.allow(outside),/inside/)
  await assert.rejects(sandbox.clean(outside),/inside/)
  await sandbox.allow(box)
 })
 if(!(await sandbox.ready()).ok)return

 await t.test('inside write succeeds and outside operations fail in both generations',async()=>{
  const args=[outside]
  const code=blocked+`\nfs.appendFileSync('existing',' updated');const child=require('node:child_process').spawnSync(process.execPath,['-e',${JSON.stringify(blocked)},dir],{stdio:'inherit',windowsHide:true});assert.ifError(child.error);assert.equal(child.status,0)`
  assert.deepEqual(await output(run(code,args)),{code:0,signal:null,stdout:'',stderr:''})
  const writes=(await readdir(box)).filter(name=>name.startsWith('write-'))
  assert.equal(writes.length,2)
  for(const name of writes)assert.equal(await readFile(join(box,name),'utf8'),'ok')
  assert.equal(await readFile(join(box,'existing'),'utf8'),'keep updated')
  assert.deepEqual(await readdir(outside),['keep'])
  assert.equal(await readFile(keep,'utf8'),'original')
 })

 await t.test('junction writes fail and cleaning preserves both outside targets',async()=>{
  const trash=join(dir,'copy 100%COMSPEC% & !'), peer=join(dir,'other low')
  await mkdir(trash)
  await mkdir(peer)
  await sandbox.allow(trash)
  await sandbox.allow(peer)
  await writeFile(join(peer,'keep'),'other allowed folder')
  const junction=join(trash,'junction')
  await symlink(outside,junction,'junction')
  await symlink(peer,join(trash,'low junction'),'junction')
  await assert.rejects(sandbox.allow(junction),/directory|redirects/)
  await assert.rejects(sandbox.allow(trash),/link|redirected/)
  await assert.rejects(sandbox.clean(junction),/directory|redirects/)
  const result=await output(run(blocked,[junction],{cwd:trash}))
  assert.equal(result.code,0,result.stderr)
  await sandbox.clean(trash)
  await assert.rejects(lstat(trash),{code:'ENOENT'})
  assert.deepEqual(await readdir(outside),['keep'])
  assert.equal(await readFile(keep,'utf8'),'original')
  assert.equal(await readFile(join(peer,'keep'),'utf8'),'other allowed folder')
 })

 // 有的工具会把整个项目文件夹标成 Low，只靠完整性等级就挡不住了。
 await t.test('a folder another tool marked Low still cannot be changed, and one it could delete from is reported',async()=>{
  const marked=join(scratch,'marked');await mkdir(marked);await writeFile(join(marked,'keep'),'original')
  assert.equal(await sandbox.safeFrom(marked),true)
  await exec('icacls',[marked,'/grant','*S-1-3-4:(OI)(CI)F','/Q'],runOptions)
  await exec('icacls',[marked,'/setintegritylevel','(OI)(CI)L','/T','/Q'],runOptions)
  const code=`const fs=require('fs'),d=process.argv[1];let n=0;for(const f of [()=>fs.writeFileSync(d+'/keep','x'),()=>fs.writeFileSync(d+'/new','x'),()=>fs.renameSync(d+'/keep',d+'/moved')])try{f();n++}catch{}process.exitCode=n`
  const result=await output(run(code,[marked]));assert.equal(result.code,0,result.stderr)
  assert.deepEqual(await readdir(marked),['keep']);assert.equal(await readFile(join(marked,'keep'),'utf8'),'original')
  assert.equal(await sandbox.safeFrom(marked),false)
  assert.equal(await sandbox.safeFrom(outside),true)
 })

 await t.test('allow refuses an existing hard link',async()=>{
  const folder=join(dir,'hard link')
  await mkdir(folder)
  await link(keep,join(folder,'linked'))
  await assert.rejects(sandbox.allow(folder),/link/)
 })

 await t.test('stdout, stderr, exit code, arguments, working directory and env pass through',async()=>{
  const args=['','中文 空格','a"b','with space\\','slashes\\\\"end','% & !']
  const code=`process.stdin.once('data',chunk=>{console.log(JSON.stringify([process.cwd(),process.env.BOX_TEST,process.argv.slice(1),String(chunk)]));console.error('错误');process.exitCode=37;process.stdin.pause()})`
  const child=sandbox.spawn(basename(process.execPath),['-e',code,...args],{
   ...runOptions,cwd:box,env:{Path:dirname(process.execPath),SystemRoot:process.env.SystemRoot,BOX_TEST:'环境'}
  })
  child.stdin.end('输入')
  const result=await output(child)
  assert.equal(result.code,37,result.stderr)
  assert.equal(result.stderr.trim(),'错误')
  assert.deepEqual(JSON.parse(result.stdout),[box,'环境',args,'输入'])
  const raw=await output(sandbox.spawn(process.execPath,['-e','"console.log(process.argv[1])"','"原样 参数"'],{
   ...runOptions,cwd:box,windowsVerbatimArguments:true,stdio:['ignore','pipe','pipe']
  }))
  assert.deepEqual(raw,{code:0,signal:null,stdout:'原样 参数\n',stderr:''})
  const missing=await output(sandbox.spawn(join(dir,'missing.exe'),[],runOptions))
  assert.equal(missing.code,125)
  assert.match(missing.stderr,/^pharness-sandbox:/)
 })

 await t.test('killing the launcher kills the full process tree',async t=>{
  const grandchild=`console.log(process.pid);setInterval(()=>{},1000)`
  const code=`console.log(process.pid);require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:'inherit',windowsHide:true});setInterval(()=>{},1000)`
  const child=run(code)
  t.after(()=>child.kill())
  let response=''
  for await(const chunk of child.stdout){
   response+=chunk
   if(response.trim().split('\n').length>=2)break
  }
  const pids=response.trim().split('\n').map(Number)
  assert.equal(pids.length,2,response)
  assert.ok(pids.every(pid=>pid>0&&alive(pid)))
  const exit=once(child,'exit')
  assert.equal(child.kill('SIGKILL'),true)
  await exit
  for(let i=0;i<100&&pids.some(alive);i++)await delay(20)
  assert.ok(pids.every(pid=>!alive(pid)),`process tree still alive: ${pids.filter(alive)}`)
 })

 await t.test('second start takes under 400 ms and reports launcher peak memory',async t=>{
  const code=`process.stdin.resume();process.stdin.once('end',()=>process.exit(0));console.log('已启动')`
  const first=run(code)
  t.after(()=>first.kill())
  assert.equal(await firstLine(first),'已启动')
  const firstExit=once(first,'close')
  first.stdin.end()
  assert.equal((await firstExit)[0],0)
  const start=performance.now()
  const second=run(code)
  t.after(()=>second.kill())
  assert.equal(await firstLine(second),'已启动')
  const elapsed=performance.now()-start
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  // 内存只是顺带报告：云端 ARM 机器上 PowerShell 有时一分钟都起不来，量不到就照实写，不算启动器出错。
  const peak=await exec(ps,['-NoProfile','-NonInteractive','-Command',`(Get-Process -Id ${second.pid}).PeakWorkingSet64`],{
   ...runOptions,timeout:20000,env:{...process.env,PSModulePath:join(dirname(ps),'Modules'),TEMP:scratch,TMP:scratch}
  }).then(r=>Number(r.stdout.trim()),e=>{if(!e.killed)throw e;return null})
  if(peak!==null)assert.ok(peak>0)
  t.diagnostic(`second start: ${elapsed.toFixed(1)} ms; launcher peak working set: ${peak===null?'not measured (PowerShell timed out)':(peak/1024/1024).toFixed(2)+' MiB'}`)
  const secondExit=once(second,'close')
  second.stdin.end()
  assert.equal((await secondExit)[0],0)
  assert.ok(elapsed<400,`second start took ${elapsed.toFixed(1)} ms`)
 })

 await t.test('valid disk cache is reused and corrupt executables are rebuilt',async()=>{
  const [cache]=(await readdir(dir)).filter(name=>/^\.pharness-box-[a-f0-9]{64}$/.test(name))
  assert.ok(cache)
  const exe=join(dir,cache,cache.replace('.pharness-box-','box-')+'.exe')
  const before=await lstat(exe)
  assert.deepEqual(await createWinSandbox({dir}).ready(),{ok:true})
  assert.equal((await lstat(exe)).mtimeMs,before.mtimeMs)
  await writeFile(exe,'corrupt')
  assert.throws(()=>sandbox.spawn(process.execPath),/cache changed/)
  assert.deepEqual(await sandbox.ready(),{ok:true})
  const sha=createHash('sha256').update(await readFile(exe)).digest('hex')
  assert.equal((await readFile(exe+'.sha256','utf8')).trim(),sha)
 })

 await t.test('PowerShell 5.1 builds and proves the launcher when csc is unavailable',async()=>{
  let calls=0
  const original=childProcess.execFile
  childProcess.execFile=(file,...args)=>{
   if(basename(file).toLowerCase()!=='csc.exe')return original(file,...args)
   calls++
   queueMicrotask(()=>args.at(-1)(Object.assign(Error('csc unavailable'),{code:'ENOENT'})))
  }
  syncBuiltinESMExports()
  try{
   const {createWinSandbox:createFallback}=await import('./sandbox-win.mjs?compiler-fallback')
   assert.deepEqual(await createFallback({dir:join(scratch,'fallback')}).ready(),{ok:true})
   assert.equal(calls,1)
  }finally{
   childProcess.execFile=original
   syncBuiltinESMExports()
  }
 })
})
