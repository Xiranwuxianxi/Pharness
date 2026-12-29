import test from 'node:test'
import assert from 'node:assert/strict'
import {CHECKS,PHYSICAL_APIS,planFor,staticIsolation,summarize} from './desktop-matrix.mjs'

// 矩阵脚本的纯逻辑：平台判定、汇总和静态隔离检查。实测部分只在真实机器上跑，不进自动测试。
test('非 Windows 平台不做实测，全部如实标成待实机',()=>{
  for(const platform of ['darwin','linux']){
    const plan=planFor(platform)
    assert.equal(plan.length,CHECKS.length)
    assert.ok(plan.every(c=>c.status==='pending-machine'))
    assert.ok(plan.every(c=>c.detail.includes(platform)))
  }
  const win=planFor('win32')
  assert.ok(win.every(c=>c.status==='pending'),'Windows 上才真正跑')
})

test('汇总如实计数，有失败或待实机就不算通过',()=>{
  const all=summarize([{status:'pass'},{status:'skipped'}])
  assert.deepEqual(all,{total:2,pass:1,fail:0,skipped:1,pendingMachine:0,ok:true,verified:2})
  assert.equal(summarize([{status:'pass'},{status:'fail'}]).ok,false)
  const pending=summarize([{status:'pending-machine'}])
  assert.equal(pending.ok,false,'待实机不能算通过')
  assert.equal(pending.verified,0)
  assert.equal(summarize([]).total,0)
})

test('静态隔离：后台路径不得出现物理输入接口，接管实现独立成文件',()=>{
  assert.ok(PHYSICAL_APIS.includes('SendInput')&&PHYSICAL_APIS.includes('mouse_event'))
  const result=staticIsolation()
  assert.equal(result.status,'pass',result.detail)
  assert.match(result.detail,/没有真实输入/)
})

test('矩阵覆盖了后台能力、静态隔离与接管拒绝分支',()=>{
  const ids=CHECKS.map(c=>c.id)
  for(const id of ['adapter-status','list-windows','tree','screenshot','ocr','forms','reflex','static-isolation','drive-reject','drive-not-loaded'])
    assert.ok(ids.includes(id),'缺少 '+id)
  // 实测项不能包含会产生真实物理输入的动作。
  assert.ok(!ids.some(id=>/drive-(click|type|key|scroll)$/.test(id)))
})
