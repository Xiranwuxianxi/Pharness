// 接管输入（drive）独立实现的测试：适配器契约、脚本分离和后台路径的零物理输入。
import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'
import {createDriveAdapter} from './desktop/drive-win.mjs'

const HERE=dirname(fileURLToPath(import.meta.url))
const SCRIPT=join(HERE,'desktop','drive-win.ps1')

// 一个可控的子进程替身：记录参数与写入的请求，由测试决定何时回什么。
function fakeChild(){
  const child=new EventEmitter()
  child.stdout=new EventEmitter();child.stderr=new EventEmitter()
  child.written=[];child.kills=0
  child.stdin={end:value=>child.written.push(String(value??''))}
  child.kill=()=>{child.kills++;child.emit('close',null)}
  return child
}
function harness(reply,{platform='win32',script=SCRIPT,timeoutMs=50}={}){
  const child=fakeChild()
  const spawned=[]
  const adapter=createDriveAdapter({platform,script,timeoutMs,spawnChild:(cmd,args,opts)=>{spawned.push({cmd,args,opts});return child}})
  return {adapter,child,spawned,reply}
}
const settle=(h,reply)=>{
  const text=typeof reply==='string'?reply:JSON.stringify(reply)
  h.child.stdout.emit('data',text+'\n')
  h.child.emit('close',0)
}
const request=h=>JSON.parse(h.child.written[0])

test('非 Windows 或脚本缺失时返回 null，调用方必须拒绝执行',()=>{
  assert.equal(createDriveAdapter({platform:'darwin',script:SCRIPT}),null)
  assert.equal(createDriveAdapter({platform:'linux',script:SCRIPT}),null)
  assert.equal(createDriveAdapter({platform:'win32',script:join(HERE,'desktop','no-such-drive.ps1')}),null)
})

test('脚本以独立进程启动，只带接管脚本路径，不复用后台 win.ps1',async t=>{
  const h=harness({ok:true,via:'drive',focused:true})
  assert.ok(h.adapter)
  const job=h.adapter.click({windowId:7,x:250,y:114})
  assert.deepEqual(request(h),{op:'click',windowId:7,x:250,y:114})
  assert.equal(h.spawned[0].cmd,'powershell.exe')
  assert.ok(h.spawned[0].args.includes('-Sta'))
  assert.equal(h.spawned[0].args.at(-1),SCRIPT)
  assert.ok(!h.spawned[0].args.some(a=>a.endsWith('/win.ps1')||a.endsWith('\\win.ps1')),'不调用后台脚本')
  settle(h,{ok:true,via:'drive',focused:true})
  assert.deepEqual(await job,{via:'drive',focused:true})
})

test('只传白名单字段，后台核对用的 expect 与界面树不会进入物理输入路径',async t=>{
  const h=harness({ok:true})
  const job=h.adapter.type({windowId:7,ref:'2',expect:{role:'Text',name:'x'},text:'你好',x:1,y:2,mode:'drive'})
  assert.deepEqual(request(h),{op:'type',windowId:7,x:1,y:2,text:'你好'})
  settle(h,{ok:true,focused:false})
  assert.deepEqual(await job,{via:'drive',focused:false})
})

test('参数缺失或越界在启动进程之前就拒绝',async t=>{
  const h=harness({ok:true})
  await assert.rejects(h.adapter.click({x:1,y:2}),e=>e.code==='bad_args')
  await assert.rejects(h.adapter.click({windowId:0}),e=>e.code==='bad_args')
  await assert.rejects(h.adapter.type({windowId:7,text:''}),e=>e.code==='bad_args')
  await assert.rejects(h.adapter.type({windowId:7,text:'x'.repeat(2001)}),e=>e.code==='bad_args')
  await assert.rejects(h.adapter.key({windowId:7}),e=>e.code==='bad_args')
  await assert.rejects(h.adapter.scroll({windowId:7,direction:'down',amount:0}),e=>e.code==='bad_args')
  assert.equal(h.spawned.length,0,'一个进程都没有启动')
})

test('脚本返回的错误如实向上传，不改写成成功',async t=>{
  const h=harness({ok:false,error:{code:'focus_failed',message:'无法把目标窗口切到前台，接管输入已放弃'}})
  const job=h.adapter.key({windowId:7,key:'enter',modifiers:['ctrl']})
  settle(h,{ok:false,error:{code:'focus_failed',message:'无法把目标窗口切到前台，接管输入已放弃'}})
  await assert.rejects(job,e=>e.code==='focus_failed'&&/前台/.test(e.message))
})

test('没有输出、无法解析和超时都算失败；超时与 stop 只清理自己启动的进程',async t=>{
  const h=harness({ok:true})
  const job=h.adapter.click({windowId:7,x:1,y:2})
  h.child.emit('close',1)
  await assert.rejects(job,e=>e.code==='failed')

  const bad=harness({ok:true})
  const badJob=bad.adapter.click({windowId:7,x:1,y:2})
  bad.child.stdout.emit('data','not json\n');bad.child.emit('close',0)
  await assert.rejects(badJob,e=>e.code==='no_reply')

  const slow=harness({ok:true}, )
  const slowJob=slow.adapter.click({windowId:7,x:1,y:2})
  await assert.rejects(slowJob,e=>e.code==='timeout')
  assert.equal(slow.child.kills,1)

  const alive=harness({ok:true})
  const pending=alive.adapter.click({windowId:7,x:1,y:2})
  alive.adapter.stop()
  assert.equal(alive.child.kills,1)
  alive.child.emit('close',null)
  await assert.rejects(pending)
})

test('启动失败如实报告缺失依赖',async t=>{
  const adapter=createDriveAdapter({platform:'win32',script:SCRIPT,spawnChild:()=>{throw Object.assign(Error('spawn powershell.exe ENOENT'),{code:'ENOENT'})}})
  await assert.rejects(adapter.click({windowId:7,x:1,y:2}),e=>e.code==='missing_dependency')
})

test('物理输入只存在于独立文件：后台脚本与适配器静态扫描零物理输入',()=>{
  // LockSetForegroundWindow 是后台路径用来防止前台被抢走的锁定调用，不是接管输入。
  const physical=/SendInput|mouse_event|keybd_event|SetCursorPos|SendKeys|(?<!Lock)SetForegroundWindow/i
  for(const file of ['desktop/win.ps1','desktop/win.mjs']){
    const text=readFileSync(join(HERE,file),'utf8')
    assert.ok(!physical.test(text),file+' 不应包含物理输入')
  }
  // desktop.mjs 只在显式接管时动态加载，不做静态导入。
  const main=readFileSync(join(HERE,'desktop.mjs'),'utf8')
  assert.ok(!/^\s*import\s[^\n]*drive-win\.mjs/m.test(main),'接管实现不能被静态导入')
  assert.ok(main.includes("import('./desktop/drive-win.mjs')"))
  // 接管脚本确实包含物理输入，并且是带 BOM 的 UTF-8。
  const drive=readFileSync(join(HERE,'desktop/drive-win.ps1'))
  assert.ok(drive.subarray(0,3).equals(Buffer.from([0xEF,0xBB,0xBF])),'drive-win.ps1 必须带 BOM')
  assert.ok(!drive.includes(Buffer.from('\r\n')),'drive-win.ps1 必须使用 LF')
  assert.ok(/mouse_event/i.test(drive.toString('utf8')))
})
