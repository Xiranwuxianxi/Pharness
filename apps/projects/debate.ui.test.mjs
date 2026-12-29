import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {
  DEBATE_MAX, DEBATE_OPS, DEBATE_TEXT_EN, DEBATE_TEXT_ZH, createDebateController, debateEscape, debateMember,
  debateResultHtml, debateSeats, debateSummaryMarkdown, debateTranslator,
} from './public/debate-ui.js'
import {DEBATE_PRESETS} from './debate.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const JS = readFileSync(join(here, 'public', 'debate-ui.js'), 'utf8')
const CSS = readFileSync(join(here, 'public', 'debate-ui.css'), 'utf8')
const TEST = readFileSync(fileURLToPath(import.meta.url), 'utf8')
const HAN = /\p{Script=Han}/u
const XSS = '<img src=x onerror=alert(1)>'
const noT = key => key // a t() that knows none of our keys -> exercises the fallback tables
const tick = () => new Promise(r => setTimeout(r, 0))
const noRawTag = (html, msg) => assert.doesNotMatch(html, /<img|<script|<svg|onerror=alert\(1\)>/i, msg)

/** Scriptable fake RPC: handlers per op, every call recorded. */
function fakeRpc(handlers = {}) {
  const calls = []
  const rpc = async req => {
    calls.push(req)
    const h = handlers[req.op]
    if (!h) throw Object.assign(new Error('not_found'), {code: 'not_found'})
    return typeof h === 'function' ? h(req, calls) : h
  }
  return {rpc, calls, ops: () => calls.map(c => c.op)}
}

const AGENTS = {agents: [
  {id: 'api-auto', label: 'Auto', mode: 'API'},
  {id: 'claude', label: 'Claude Code'},
  {id: 'codex', label: 'Codex CLI'},
  {id: 'gemini'},
]}
const baseHandlers = (extra = {}) => ({debatePresets: {presets: DEBATE_PRESETS}, agents: AGENTS, ...extra})

/** Minimal fake DOM: event delegation on the root, elements answer closest/hasAttribute/getAttribute. */
function fakeRoot() {
  const listeners = {}
  return {
    listeners, innerHTML: '',
    addEventListener(k, fn) { listeners[k] = fn },
    removeEventListener(k) { delete listeners[k] },
    querySelector() { return null }, querySelectorAll() { return [] },
  }
}
function el(attrs = {}, value = '') {
  const node = {
    value,
    hasAttribute: a => Object.hasOwn(attrs, a),
    getAttribute: a => (Object.hasOwn(attrs, a) ? attrs[a] : null),
    closest: sel => (Object.keys(attrs).some(a => sel === '[' + a + ']') ? node : null),
  }
  return node
}
const click = (root, attrs) => root.listeners.click({target: el(attrs)})
const type = (root, attrs, value) => root.listeners.input({target: el(attrs, value)})

async function mounted(handlers = baseHandlers(), opts = {}) {
  const f = fakeRpc(handlers)
  const status = []
  const inserted = []
  const c = createDebateController({rpc: f.rpc, t: noT, lang: 'zh', onStatus: (m, k) => status.push([k, m]), onInsert: s => inserted.push(s), ...opts})
  const root = fakeRoot()
  c.mount(root)
  await c.open({initialTopic: opts.topic ?? '', project: 'p1', chat: 7})
  return {c, f, root, status, inserted}
}

// ---------- CSP / file hygiene ----------

test('CSP: js and css have no inline styles, style tags, imports, remote URLs or CRLF', () => {
  for (const [name, src] of [['debate-ui.js', JS], ['debate-ui.css', CSS]]) {
    assert.ok(!src.includes('style="'), name + ' inline style attribute')
    assert.ok(!/<style/i.test(src), name + ' <style> tag')
    assert.ok(!src.includes('@import'), name + ' @import')
    assert.ok(!src.includes('http://') && !src.includes('https://'), name + ' remote URL')
    assert.ok(!src.includes('\r\n'), name + ' CRLF')
    assert.ok(!/url\(/i.test(src), name + ' url()')
  }
  assert.ok(!TEST.includes('\r\n'), 'test file CRLF')
  assert.ok(!/\.style\s*[.=[]/.test(JS), 'no runtime element.style writes')
  assert.ok(!/\bon[a-z]+\s*=\s*["']/i.test(JS.replace(/onerror=alert/g, '')), 'no inline event handler attributes')
})

test('CSS only defines .debate-* classes', () => {
  const selectors = CSS.replace(/\/\*[\s\S]*?\*\//g, '').match(/\.[a-zA-Z][\w-]*/g) ?? []
  const classes = selectors.filter(s => !/^\.\d/.test(s))
  assert.ok(classes.length > 10)
  for (const s of classes) assert.match(s, /^\.debate-/, s)
})

test('Han characters appear only inside the zh fallback table', () => {
  const start = JS.indexOf('export const DEBATE_TEXT_ZH')
  const end = JS.indexOf('})', start)
  assert.ok(start > 0 && end > start)
  assert.doesNotMatch(JS.slice(0, start) + JS.slice(end), HAN)
})

test('en and zh tables have identical keys and placeholders', () => {
  assert.deepEqual(Object.keys(DEBATE_TEXT_EN).sort(), Object.keys(DEBATE_TEXT_ZH).sort())
  const vars = s => (s.match(/\{\w+\}/g) ?? []).sort().join()
  for (const k of Object.keys(DEBATE_TEXT_EN)) assert.equal(vars(DEBATE_TEXT_EN[k]), vars(DEBATE_TEXT_ZH[k]), k)
})

// ---------- helpers ----------

test('translator: injected t wins, misses fall back by lang', () => {
  assert.equal(debateTranslator(noT, 'zh')('debate.insert'), '插入到当前对话')
  assert.equal(debateTranslator(noT, 'en')('debate.insert'), 'Insert into current chat')
  assert.equal(debateTranslator(k => (k === 'debate.insert' ? 'X' : k), 'zh')('debate.insert'), 'X')
  assert.equal(debateTranslator(undefined)('debate.stats', {total: 3, ok: 2, fail: 1}), '共调用 3 次 · 成功 2 · 失败 1')
  assert.equal(debateTranslator(() => { throw Error('x') }, 'en')('debate.cancel'), 'Cancel')
})

test('debateEscape escapes all five HTML-significant characters', () => {
  assert.equal(debateEscape(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
  assert.equal(debateEscape(null), '')
})

test('debateMember keeps only server fields; debateSeats drops api-auto and duplicates', () => {
  assert.deepEqual(debateMember({kind: 'model', name: ' A\nB ', role: 'r', stance: 's', avatar: 'cat', extra: 1}),
    {kind: 'model', ref: 'api-auto', name: 'A B', role: 'r', stance: 's'})
  assert.equal(debateMember({kind: 'bot', ref: 'x'}), null)
  assert.equal(debateMember({kind: 'seat', ref: ''}), null)
  assert.equal(debateMember({kind: 'seat', ref: 'codex', name: 'x'.repeat(99)}).name.length, 40)
  assert.deepEqual(debateSeats({agents: [...AGENTS.agents, {id: 'codex', label: 'dup'}, null, {label: 'no id'}]}),
    [{id: 'claude', label: 'Claude Code'}, {id: 'codex', label: 'Codex CLI'}, {id: 'gemini', label: 'gemini'}])
  assert.deepEqual(debateSeats(null), [])
})

// ---------- open / presets / roster ----------

test('open fetches presets and agents, renders pills and auto-loads the first preset', async () => {
  const {c, f, root} = await mounted()
  assert.deepEqual(f.ops().sort(), [DEBATE_OPS.agents, DEBATE_OPS.presets].sort())
  for (const p of DEBATE_PRESETS) assert.ok(root.innerHTML.includes(`data-debate-preset="${p.id}"`), p.id)
  for (const label of ['方案评审', '技术选型', '商业判断', '自由辩论']) assert.ok(root.innerHTML.includes(label), label)
  assert.equal(c.state.activePreset, 'design-review')
  assert.equal(c.state.members.length, 3)
  assert.match(root.innerHTML, /data-debate-preset="design-review" aria-pressed="true"/)
  assert.match(root.innerHTML, /<option value="claude">Claude Code<\/option>/)
  assert.doesNotMatch(root.innerHTML, /<option value="api-auto"/, 'api-auto is not offered as an external seat')
  assert.match(root.innerHTML, /data-debate-topic/)
  assert.match(root.innerHTML, /maxlength="4000"/)
  assert.match(root.innerHTML, /<select class="debate-input" data-debate-rounds><option value="2" selected>独立立论 \+ 交叉挑刺 \+ 综合<\/option><option value="1">快速立论 \+ 综合<\/option>/)
  assert.equal(c.state.project, 'p1')
  assert.equal(c.state.chat, 7)
})

test('clicking a preset pill replaces the roster with that preset', async () => {
  const {c, root} = await mounted()
  click(root, {'data-debate-preset': 'free-debate'})
  assert.deepEqual(c.state.members.map(m => m.name), ['正方', '反方'])
  assert.ok(c.state.members.every(m => m.kind === 'model' && m.ref === 'api-auto'))
  assert.match(root.innerHTML, /data-debate-preset="free-debate" aria-pressed="true"/)
  click(root, {'data-debate-preset': 'tech-choice'})
  assert.deepEqual(c.state.members.map(m => m.name), ['效率派', '稳定派', '长期维护派'])
  assert.equal(c.state.members[1].stance, '优先考虑故障率、可观测性和恢复时间。')
  assert.equal(c.loadPreset('nope'), false)
})

test('add a custom persona and an external seat via the form, then remove members', async () => {
  const {c, root} = await mounted()
  click(root, {'data-debate-preset': 'free-debate'})
  type(root, {'data-debate-field': 'name'}, '用户代言人')
  type(root, {'data-debate-field': 'role'}, '产品经理')
  type(root, {'data-debate-field': 'stance'}, '只关心用户价值')
  click(root, {'data-debate-add-persona': ''})
  assert.deepEqual(c.state.members[2], {kind: 'model', ref: 'api-auto', name: '用户代言人', role: '产品经理', stance: '只关心用户价值'})
  assert.deepEqual(c.state.draft, {name: '', role: '', stance: '', seat: '', seatRole: '', seatStance: ''}, 'draft cleared after add')
  assert.equal(c.state.activePreset, '', 'roster no longer equals a preset')

  root.listeners.change({target: el({'data-debate-field': 'seat'}, 'codex')})
  type(root, {'data-debate-field': 'seatRole'}, '代码审查')
  click(root, {'data-debate-add-seat': ''})
  assert.deepEqual(c.state.members[3], {kind: 'seat', ref: 'codex', name: 'Codex CLI', role: '代码审查', stance: ''})
  assert.match(root.innerHTML, /本机 Agent/)
  assert.match(root.innerHTML, /自定义人设/)
  assert.match(root.innerHTML, /参与者（4 \/ 6）/)
  assert.match(root.innerHTML, /data-debate-remove="3"/)

  click(root, {'data-debate-remove': '0'})
  assert.deepEqual(c.state.members.map(m => m.name), ['反方', '用户代言人', 'Codex CLI'])
  assert.equal(c.removeMember(99), false)
})

test('persona needs a name; seat needs a pick; duplicates are rejected', async () => {
  const {c, root, status} = await mounted()
  const n = c.state.members.length
  click(root, {'data-debate-add-persona': ''})
  assert.equal(c.state.members.length, n)
  assert.deepEqual(status.at(-1), ['error', '请填写角色名称。'])
  click(root, {'data-debate-add-seat': ''})
  assert.deepEqual(status.at(-1), ['error', '请先选择一个 Agent。'])
  assert.equal(c.addSeat('not-installed'), false)
  assert.equal(c.addSeat('claude'), true)
  assert.equal(c.addSeat('claude'), false)
  assert.deepEqual(status.at(-1), ['error', 'Claude Code 已在列表中。'])
  assert.equal(c.addSeat('api-auto'), false, 'api-auto is not a seat')
})

test('roster is capped at 6 and runs need at least 2 members', async () => {
  const {c, f, root, status} = await mounted(baseHandlers({debateRun: {}}), {topic: 'T'})
  for (const id of ['claude', 'codex', 'gemini']) assert.equal(c.addSeat(id), true)
  assert.equal(c.state.members.length, DEBATE_MAX)
  assert.match(root.innerHTML, /data-debate-add-persona disabled/)
  assert.match(root.innerHTML, /data-debate-add-seat disabled/)
  assert.equal(c.addPersona({name: 'seventh'}), false)
  assert.deepEqual(status.at(-1), ['error', '最多 6 个参与者。'])
  while (c.state.members.length > 1) c.removeMember(0)
  assert.match(root.innerHTML, /data-debate-run disabled/)
  await c.run()
  assert.deepEqual(status.at(-1), ['error', '至少需要 2 个参与者。'])
  assert.ok(!f.ops().includes('debateRun'))
})

test('run requires a topic', async () => {
  const {c, f, status} = await mounted(baseHandlers({debateRun: {}}))
  assert.equal(await c.run(), null)
  assert.deepEqual(status.at(-1), ['error', '请先填写问题或想法。'])
  assert.ok(!f.ops().includes('debateRun'))
})

test('offline / empty agent list is handled gracefully', async () => {
  const offline = await mounted({debatePresets: {presets: DEBATE_PRESETS}})
  assert.equal(offline.c.state.seatsError, true)
  assert.match(offline.root.innerHTML, /无法获取本机 Agent 列表。/)
  assert.doesNotMatch(offline.root.innerHTML, /data-debate-add-seat/)
  assert.equal(offline.c.state.members.length, 3, 'presets still usable')

  const empty = await mounted(baseHandlers({agents: {agents: []}}))
  assert.match(empty.root.innerHTML, /未发现已安装的本机外部 Agent。/)
  assert.match(empty.root.innerHTML, /尚未配置 API 模型/, 'no api-auto -> honest persona warning')

  const none = await mounted({})
  assert.match(none.root.innerHTML, /暂无可用预设。/)
  assert.deepEqual(none.c.state.members, [])
})

// ---------- run / results ----------

const member = (kind, ref, name, role = '') => ({kind, ref, name, avatar: 'a', role, stance: ''})
function sampleResult(topic = 'T') {
  const a = member('seat', 'codex', 'Codex CLI', '代码审查')
  const b = member('model', 'api-auto', '反方', '反对者')
  const g = member('seat', 'claude', 'Claude Code')
  return {
    topic, rounds: 2, members: [a, b, g],
    proposals: [{member: a, ok: true, text: '主张 A\n第二行'}, {member: b, ok: true, text: '主张 B'}, {member: g, ok: false, errorCode: 'agent_failed'}],
    critiques: [{member: a, ok: true, text: '挑刺 A'}, {member: b, ok: true, text: '挑刺 B'}],
    synthesis: {ok: true, text: '共识：先做小规模验证。'},
    stats: {totalCalls: 6, succeeded: 5, failed: 1},
  }
}

test('run sends a mixed seat + model roster and renders synthesis, rounds, failure badge and stats', async () => {
  let pending
  const {c, f, root, status} = await mounted(baseHandlers({debateRun: () => new Promise(r => { pending = r })}))
  click(root, {'data-debate-preset': 'free-debate'})
  c.addSeat('codex', {role: '代码审查'})
  type(root, {'data-debate-topic': ''}, '  要不要重写存储层？  ')
  root.listeners.change({target: el({'data-debate-rounds': ''}, '2')})
  click(root, {'data-debate-run': ''})
  await tick()
  assert.equal(c.state.running, true)
  assert.match(root.innerHTML, /data-debate-run disabled>论证中…/)
  assert.match(root.innerHTML, /data-debate-cancel>取消/)
  assert.match(root.innerHTML, /aria-busy="true"/)
  assert.match(root.innerHTML, /data-debate-remove="0" [^>]*disabled/, 'roster locked while running')

  const req = f.calls.find(x => x.op === 'debateRun')
  assert.deepEqual(req, {op: 'debateRun', topic: '要不要重写存储层？', rounds: 2, project: 'p1', chat: 7, members: [
    {kind: 'model', ref: 'api-auto', name: '正方', role: '支持者', stance: '给出支持命题的最强论据及适用范围。'},
    {kind: 'model', ref: 'api-auto', name: '反方', role: '反对者', stance: '用反例和证据检验命题的局限。'},
    {kind: 'seat', ref: 'codex', name: 'Codex CLI', role: '代码审查', stance: ''},
  ]})

  pending(sampleResult('要不要重写存储层？'))
  await tick()
  const html = root.innerHTML
  assert.equal(c.state.running, false)
  assert.deepEqual(status.at(-1), ['ok', '论证完成。'])
  assert.match(html, /data-debate-run>开始论证/)
  assert.match(html, /<div class="debate-synthesis">.*综合结论.*data-debate-insert>插入到当前对话<\/button>.*共识：先做小规模验证。/s)
  assert.ok(html.indexOf('debate-synthesis') < html.indexOf('第 1 轮：各方独立主张'), 'synthesis first')
  assert.ok(html.indexOf('第 1 轮：各方独立主张') < html.indexOf('第 2 轮：交叉挑刺'))
  const proposals = html.slice(html.indexOf('data-debate-proposals'), html.indexOf('data-debate-critiques'))
  assert.equal(proposals.match(/<article/g).length, 3)
  assert.match(proposals, /Codex CLI<\/strong><span class="debate-badge debate-badge-seat">本机 Agent<\/span><span class="debate-card-role">代码审查/)
  assert.match(proposals, /反方<\/strong><span class="debate-badge debate-badge-model">自定义人设/)
  assert.match(proposals, /主张 A\n第二行/)
  assert.match(proposals, /debate-card debate-card-failed.*Claude Code.*debate-badge-fail" role="status">调用失败（agent_failed）/s)
  assert.match(html, /data-debate-critiques>.*挑刺 A.*挑刺 B/s)
  assert.match(html, /data-debate-stats>共调用 6 次 · 成功 5 · 失败 1</)
})

test('round 1 only: critiques section is omitted', async () => {
  const {c, f, root} = await mounted(baseHandlers({debateRun: {...sampleResult(), rounds: 1, critiques: [], stats: {totalCalls: 4, succeeded: 3, failed: 1}}}), {topic: 'T'})
  root.listeners.change({target: el({'data-debate-rounds': ''}, '1')})
  await c.run()
  assert.equal(f.calls.find(x => x.op === 'debateRun').rounds, 1)
  assert.doesNotMatch(root.innerHTML, /第 2 轮|data-debate-critiques/)
  assert.match(root.innerHTML, /第 1 轮：各方独立主张/)
  assert.match(root.innerHTML, /共调用 4 次 · 成功 3 · 失败 1/)
})

test('failed synthesis shows an honest badge', () => {
  const html = debateResultHtml({...sampleResult(), synthesis: {ok: false, errorCode: 'agent_failed', text: ''}}, debateTranslator(noT, 'zh'))
  assert.match(html, /debate-synthesis.*debate-badge-fail" role="status">未能生成综合结论。/s)
})

test('cancel ignores late results; rpc errors are shown escaped', async () => {
  let pending
  const {c, root, status} = await mounted(baseHandlers({debateRun: () => new Promise(r => { pending = r })}), {topic: 'T'})
  const p = c.run()
  await tick()
  click(root, {'data-debate-cancel': ''})
  assert.equal(c.state.running, false)
  assert.deepEqual(status.at(-1), ['info', '已取消，之后返回的结果将被忽略。'])
  pending(sampleResult())
  assert.equal(await p, null)
  assert.equal(c.state.result, null)
  assert.doesNotMatch(root.innerHTML, /data-debate-results/)
  assert.equal(c.cancel(), false, 'nothing to cancel')

  const bad = await mounted(baseHandlers({debateRun: () => { throw Error(XSS) }}), {topic: 'T'})
  await bad.c.run()
  noRawTag(bad.root.innerHTML)
  assert.match(bad.root.innerHTML, /role="alert">论证失败：&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.equal(bad.status.at(-1)[0], 'error')
})

test('dispose removes listeners, clears the container and drops in-flight results', async () => {
  let pending
  const {c, root} = await mounted(baseHandlers({debateRun: () => new Promise(r => { pending = r })}), {topic: 'T'})
  const p = c.run()
  await tick()
  c.dispose()
  assert.equal(root.innerHTML, '')
  assert.deepEqual(Object.keys(root.listeners), [])
  pending(sampleResult())
  assert.equal(await p, null)
  assert.equal(root.innerHTML, '')
})

// ---------- XSS ----------

test('XSS payloads in topic, agent names, roles, presets, proposals and synthesis are escaped', async () => {
  const evilPreset = {id: '"><svg onload=1>', label: XSS, description: '" onmouseover="x', members: [
    {kind: 'model', ref: 'api-auto', name: XSS, role: '<b>r</b>', stance: '</textarea><script>1</script>'},
    {kind: 'model', ref: 'api-auto', name: 'ok', role: '', stance: ''},
  ]}
  const evilMember = member('seat', '"><svg>', XSS, XSS)
  const result = {topic: XSS, rounds: 2, members: [evilMember],
    proposals: [{member: evilMember, ok: true, text: '</div><script>alert(1)</script>' + XSS}, {member: evilMember, ok: false, errorCode: XSS}],
    critiques: [{member: evilMember, ok: true, text: XSS}],
    synthesis: {ok: true, text: XSS}, stats: {totalCalls: XSS, succeeded: 1, failed: 1}}
  let escCalls = 0
  const {c, root} = await mounted({
    debatePresets: {presets: [evilPreset]},
    agents: {agents: [{id: '"><img src=x>', label: XSS}]},
    debateRun: result,
  }, {topic: '</textarea>' + XSS, escapeHtml: v => { escCalls++; return debateEscape(v) }})
  c.addSeat('"><img src=x>')
  type(root, {'data-debate-field': 'name'}, '"><svg onload=1>')
  c.render()
  let html = root.innerHTML
  noRawTag(html)
  assert.equal(html.match(/<\/textarea>/g).length, 1, 'only the real closing tag')
  assert.doesNotMatch(html, /<b>r<\/b>/)
  assert.doesNotMatch(html, /" onmouseover="/)
  assert.match(html, /value="&quot;&gt;&lt;svg onload=1&gt;"/)
  await c.run()
  html = root.innerHTML
  noRawTag(html)
  assert.doesNotMatch(html, /<script>/)
  assert.doesNotMatch(html, /<\/div><script>/)
  assert.match(html, /&lt;\/div&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /调用失败（&lt;img src=x onerror=alert\(1\)&gt;）/)
  assert.ok(escCalls > 20, 'injected escapeHtml is used')
})

// ---------- insert ----------

test('insert passes a clean markdown summary to onInsert', async () => {
  const {c, root, inserted, status} = await mounted(baseHandlers({debateRun: sampleResult('要不要重写存储层？')}), {topic: '要不要重写存储层？'})
  click(root, {'data-debate-insert': ''})
  assert.deepEqual(inserted, [], 'nothing to insert before a result')
  await c.run()
  click(root, {'data-debate-insert': ''})
  assert.equal(inserted.length, 1)
  assert.deepEqual(status.at(-1), ['ok', '已插入到对话。'])
  assert.equal(inserted[0], [
    '## 多 Agent 论证：要不要重写存储层？',
    '',
    '### 综合结论',
    '',
    '共识：先做小规模验证。',
    '',
    '### 第 1 轮：各方独立主张',
    '',
    '- **Codex CLI** (代码审查): 主张 A',
    '  第二行',
    '- **反方** (反对者): 主张 B',
    '- **Claude Code**: （调用失败）',
    '',
    '### 第 2 轮：交叉挑刺',
    '',
    '- **Codex CLI** (代码审查): 挑刺 A',
    '- **反方** (反对者): 挑刺 B',
    '',
    '_共调用 6 次 · 成功 5 · 失败 1_',
  ].join('\n'))
  assert.doesNotMatch(inserted[0], /<[a-z]|&lt;|&amp;/i, 'markdown carries no HTML markup or entities')
})

test('summary in English with failed synthesis and no critiques', () => {
  const md = debateSummaryMarkdown({...sampleResult('Q'), critiques: [], synthesis: {ok: false}}, debateTranslator(noT, 'en'))
  assert.match(md, /^## Multi-agent debate: Q\n\n### Synthesis\n\nThe synthesis could not be produced\./)
  assert.doesNotMatch(md, /Round 2/)
  assert.match(md, /_6 calls · 5 succeeded · 1 failed_$/)
})
