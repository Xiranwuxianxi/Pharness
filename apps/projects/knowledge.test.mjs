import {test, afterEach} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {knowledge} from './knowledge.mjs'

// 离线回归：草稿的「核验依据」必须随 kbUpdate 持久化，重新打开后仍在，并能正常发布。
const cleanup = []
afterEach(() => {
  while (cleanup.length) {
    const fn = cleanup.pop()
    try { fn() } catch {}
  }
})
// 临时根目录必须先规范化：macOS 的 /var 是指向 private/var 的符号链接，Windows CI 的 tmpdir()
// 可能是 8.3 短名；产品代码要求 Vault 路径每一级都是真实路径，并与规范化后的路径做比较。
const TMP_BASE = process.env.PH_TEST_TMP || realpathSync.native(tmpdir())
function tmp() {
  const dir = mkdtempSync(join(TMP_BASE, 'ph-kb-evidence-'))
  cleanup.push(() => rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50}))
  return dir
}
function open(kb) { cleanup.push(() => kb.close()); return kb }
// 与 learning.test.mjs 相同的探测：受限沙箱里临时目录上层可能不可 lstat，此时跳过依赖 Vault 的用例。
const needVault = (() => {
  const dir = mkdtempSync(join(TMP_BASE, 'ph-probe-'))
  const kb = knowledge(':memory:')
  try { kb.handle({op: 'kbBind', path: dir}); return false }
  catch (e) { return '临时目录的上层目录不可访问，无法绑定 Vault（' + e.message + '）；可设置 PH_TEST_TMP' }
  finally { kb.close(); rmSync(dir, {recursive: true, force: true}) }
})()

test('草稿保存核验依据：关闭并重新打开数据库后仍在，随后正常发布', {skip: needVault}, () => {
  const root = tmp()
  const vault = join(root, 'vault'); mkdirSync(vault)
  const file = join(root, 'data', 'kb.db')
  const kb = open(knowledge(file))
  kb.handle({op: 'kbBind', path: vault})
  const item = kb.handle({op: 'kbCapture', text: '大模型评测原文', source: 'https://example.com/paper'})
  assert.equal(item.evidence, '')
  const updated = kb.handle({op: 'kbUpdate', id: item.id, evidence: '对照原始论文第 12 页逐段核实'})
  assert.equal(updated.evidence, '对照原始论文第 12 页逐段核实')
  assert.equal(updated.status, 'inbox')
  kb.close()

  // 模拟重启 / 重新打开 store：新的实例读取同一数据库文件。
  const reopened = open(knowledge(file))
  const reread = reopened.handle({op: 'kbGet', id: item.id})
  assert.equal(reread.evidence, '对照原始论文第 12 页逐段核实')
  assert.equal(reopened.handle({op: 'kbState'}).vault, vault)

  // 发布校验保持原样：未勾选确认仍然拒绝。
  assert.throws(() => reopened.handle({op: 'kbPublish', id: item.id, evidence: '对照原始论文第 12 页逐段核实'}),
    /请填写出处、核验依据，并明确确认已核验/)
  const pub = reopened.handle({op: 'kbPublish', id: item.id, verified: true, evidence: '对照原始论文第 12 页逐段核实'})
  assert.equal(pub.status, 'published')
  assert.equal(pub.evidence, '对照原始论文第 12 页逐段核实')
  assert.ok(readFileSync(pub.path, 'utf8').includes('对照原始论文第 12 页逐段核实'))
})

test('kbUpdate 未提供 evidence 时保持原值，不会误清空；其他字段照常更新', () => {
  const kb = open(knowledge(join(tmp(), 'kb.db')))
  const item = kb.handle({op: 'kbCapture', text: '原文', source: 's'})
  kb.handle({op: 'kbUpdate', id: item.id, evidence: '已核对官方文档'})
  const again = kb.handle({op: 'kbUpdate', id: item.id, summary: '只改整理内容'})
  assert.equal(again.evidence, '已核对官方文档')
  assert.equal(again.summary, '只改整理内容')
  const renamed = kb.handle({op: 'kbUpdate', id: item.id, title: '新标题', topic: '素材'})
  assert.equal(renamed.evidence, '已核对官方文档')
  assert.equal(renamed.title, '新标题')
  // 显式传入空字符串视为有意清空。
  assert.equal(kb.handle({op: 'kbUpdate', id: item.id, evidence: ''}).evidence, '')
})

test('kbUpdate 的 evidence 沿用发布时的 4000 字符限制', () => {
  const kb = open(knowledge(join(tmp(), 'kb.db')))
  const item = kb.handle({op: 'kbCapture', text: '原文', source: 's'})
  assert.throws(() => kb.handle({op: 'kbUpdate', id: item.id, evidence: 'x'.repeat(4001)}), /4000/)
  assert.equal(kb.handle({op: 'kbGet', id: item.id}).evidence, '')
  assert.equal(kb.handle({op: 'kbUpdate', id: item.id, evidence: 'x'.repeat(4000)}).evidence.length, 4000)
})

test('默认 Vault 不可用时服务仍可启动，并在知识库提示手动绑定', () => {
  const root = tmp()
  const blocked = join(root, 'not-a-directory'); writeFileSync(blocked, 'x')
  const kb = open(knowledge(join(root, 'kb.db'), {defaultVault: blocked}))
  const state = kb.handle({op: 'kbState'})
  assert.equal(state.vault, '')
  assert.match(state.vaultNotice || '', /默认笔记目录不可用/)
  // 手动绑定可用目录后恢复正常。
  const vault = join(root, 'vault'); mkdirSync(vault)
  kb.handle({op: 'kbBind', path: vault})
  assert.equal(kb.handle({op: 'kbState'}).vault, vault)
  assert.equal(kb.handle({op: 'kbState'}).vaultNotice, undefined)
})

test('前端 update() 将核验依据随 kbUpdate 一起提交', () => {
  const src = readFileSync(new URL('./public/knowledge.js', import.meta.url), 'utf8')
  const fn = /function update\(\)\{[\s\S]*?\n \}/.exec(src)
  assert.ok(fn, '未找到 update() 函数')
  assert.match(fn[0], /op:'kbUpdate'/)
  assert.match(fn[0], /evidence:value\('evidence'\)/)
})
