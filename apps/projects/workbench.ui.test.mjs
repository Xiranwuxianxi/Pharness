import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {
  WB_LOG_LIMIT, WB_OPS, WB_TEXT_EN, WB_TEXT_ZH, createWorkbenchController, wbBadgeHtml, wbEditorHtml, wbErrorCode, wbEscape,
  wbFileBadge, wbIndent, wbLayoutHtml, wbLogEntryHtml, wbTerminalHtml, wbTranslator, wbTreeHtml, wbVisibleEntry,
} from './public/workbench-ui.js'
import {t as appT, setLangValue} from './public/i18n.js'

const here = dirname(fileURLToPath(import.meta.url))
const HAN = /\p{Script=Han}/u
const XSS = '<img src=x onerror=alert(1)>'
const enT = key => key // a t() that knows none of our keys -> exercises the fallback table
const trEn = wbTranslator(enT, 'en')
const trZh = wbTranslator(enT, 'zh')

const codeErr = code => Object.assign(new Error(code), {code})

/** Scriptable fake RPC: handlers per op, every call recorded. */
function fakeRpc(handlers = {}) {
  const calls = []
  const rpc = async req => {
    calls.push(req)
    const h = handlers[req.op]
    if (!h) throw codeErr('not_found')
    return typeof h === 'function' ? h(req, calls) : h
  }
  return {rpc, calls, ops: () => calls.map(c => c.op)}
}

const baseState = () => ({project: 'p1', tree: new Map(), expanded: new Set(), tabs: [], active: null, term: {input: '', classification: null, log: []}})
const noRawTag = (html, msg) => assert.doesNotMatch(html, /<img|<script|onerror=alert\(1\)>/i, msg)

// ---------- escaping ----------

test('wbEscape escapes all five HTML-significant characters', () => {
  assert.equal(wbEscape(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
  assert.equal(wbEscape(null), '')
  assert.equal(wbEscape(undefined), '')
  assert.equal(wbEscape(42), '42')
})

test('file tree escapes hostile file names and paths in text and attributes', () => {
  const s = baseState()
  const name = XSS + '"\'.js'
  s.tree.set('', {entries: [{name, path: name, kind: 'file'}, {name: '"><svg onload=1>', path: '"><svg onload=1>', kind: 'dir'}], truncated: false, loading: false, error: ''})
  s.expanded.add('"><svg onload=1>')
  s.tree.set('"><svg onload=1>', {entries: [], truncated: false, loading: false, error: XSS})
  const html = wbTreeHtml(s, trEn)
  noRawTag(html)
  assert.doesNotMatch(html, /<svg(?! viewBox="0 0 24 24" aria-hidden="true">)/)
  assert.match(html, /data-path="&lt;img src=x onerror=alert\(1\)&gt;&quot;&#39;\.js"/)
  assert.match(html, /role="alert">&lt;img/)
})

test('editor escapes file content, path and language; textarea cannot be broken out of', () => {
  const s = baseState()
  const content = '</textarea><script>alert(1)</script>\n' + XSS
  s.tabs = [{path: 'a/' + XSS, content, saved: content, hash: 'h', readOnly: false, notice: '', conflict: true, language: XSS}]
  s.active = s.tabs[0].path
  const html = wbEditorHtml(s, trEn)
  noRawTag(html)
  assert.equal(html.match(/<\/textarea>/g).length, 1, 'only the real closing tag')
  assert.match(html, /&lt;\/textarea&gt;&lt;script&gt;/)
})

test('terminal escapes commands, stdout, stderr, errors and input value', () => {
  const s = baseState()
  s.term.input = '"><script>x</script>'
  s.term.log = [
    {id: 'r1', command: XSS, status: 'done', stdout: XSS, stderr: '<b>bad</b>', exitCode: 1, ms: 5},
    {id: 'r"2', command: 'x', status: 'error', error: XSS},
    {id: 'r3', command: XSS, status: 'pending'},
  ]
  const html = wbTerminalHtml(s, trEn)
  noRawTag(html)
  assert.doesNotMatch(html, /<b>bad/)
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /data-run="r&quot;2"/)
  assert.match(html, /value="&quot;&gt;&lt;script&gt;/)
})

test('an injected escapeHtml is used by the controller render', () => {
  let n = 0
  const {rpc} = fakeRpc()
  const c = createWorkbenchController({rpc, t: enT, lang: 'en', escapeHtml: v => { n++; return wbEscape(v) }})
  c.render()
  assert.ok(n > 0)
})

// ---------- tree ----------

test('sensitive, excluded and secret-looking entries are never shown', () => {
  assert.equal(wbVisibleEntry({name: 'a.js', path: 'a.js', kind: 'file'}), true)
  for (const e of [
    {name: 'x', kind: 'file', sensitive: true}, {name: 'x', kind: 'dir', excluded: true},
    {name: '.env', kind: 'file'}, {name: '.env.local', kind: 'file'}, {name: 'id_rsa', kind: 'file'}, {name: 'server.pem', kind: 'file'},
    {name: '.git', kind: 'dir'}, {name: 'node_modules', kind: 'dir'}, {name: '../x', kind: 'file'}, {name: '', kind: 'file'}, null,
  ]) assert.equal(wbVisibleEntry(e), false, JSON.stringify(e))
})

test('openProject lists the root lazily, filters and sorts dirs first', async () => {
  const f = fakeRpc({wbList: req => req.path === '' ? [
    {name: 'b.js', path: 'b.js', kind: 'file'}, {name: 'src', path: 'src', kind: 'dir'}, {name: '.env', path: '.env', kind: 'file'},
    {name: 'A.md', path: 'A.md', kind: 'file'}, {name: 'secret', path: 'secret', kind: 'file', sensitive: true},
  ] : [{name: 'm.ts', path: 'src/m.ts', kind: 'file'}]})
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en'})
  await c.openProject('proj')
  assert.deepEqual(f.calls, [{op: 'wbList', path: '', project: 'proj'}])
  assert.deepEqual(c.state.tree.get('').entries.map(x => x.name), ['src', 'A.md', 'b.js'])
  assert.equal(c.state.tree.has('src'), false, 'children not loaded until expanded')
  await c.toggleDir('src')
  assert.deepEqual(f.calls.at(-1), {op: 'wbList', path: 'src', project: 'proj'})
  assert.match(c.render(), /m\.ts/)
  await c.toggleDir('src')
  assert.doesNotMatch(c.render(), /m\.ts/)
  await c.toggleDir('src')
  assert.equal(f.calls.length, 2, 're-expanding uses the cache')
  await c.refresh()
  assert.deepEqual(f.calls.slice(2).map(x => x.path).sort(), ['', 'src'])
})

test('truncated listings show a notice; ext badges are derived from the name', async () => {
  const entries = [{name: 'a.js', path: 'a.js', kind: 'file'}]
  Object.defineProperty(entries, 'truncated', {value: true})
  const f = fakeRpc({wbList: {entries, truncated: true}})
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en'})
  await c.openProject('p')
  assert.match(c.render(), /Truncated: only the first 1 items/)
  assert.deepEqual(wbFileBadge('x.MJS', 'file'), {cls: 'ext-mjs', label: 'JS'})
  assert.deepEqual(wbFileBadge('Makefile', 'file'), {cls: 'ext-none', label: '·'})
  assert.equal(wbFileBadge('src', 'dir').cls, 'dir')
})

// ---------- editor state ----------

function editorRpc(over = {}) {
  let disk = {content: 'one\ntwo', hash: 'h1'}
  const f = fakeRpc({
    wbList: [],
    wbRead: () => ({path: 'a.js', ...disk, language: 'javascript'}),
    wbWrite: req => {
      if (req.expectedHash !== disk.hash) throw codeErr('conflict')
      disk = {content: req.content, hash: 'h' + (Number(disk.hash.slice(1)) + 1)}
      return {path: req.path, hash: disk.hash}
    },
    ...over,
  })
  f.setDisk = d => { disk = d }
  f.disk = () => disk
  return f
}

test('open → edit marks dirty with a dot; save clears dirty and updates hash', async () => {
  const f = editorRpc()
  const status = []
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en', onStatus: (m, k) => status.push([k, m])})
  await c.openProject('p')
  const tab = await c.openFile('a.js')
  assert.equal(tab.hash, 'h1')
  assert.equal(c.hasUnsaved(), false)
  assert.doesNotMatch(c.render(), /wb-dot/)
  assert.match(c.render(), /data-wb="save" disabled/)
  c.setContent('one\ntwo\nthree')
  assert.equal(c.hasUnsaved(), true)
  assert.match(c.render(), /class="wb-dot"/)
  assert.match(c.render(), /aria-label="Unsaved changes"/)
  assert.doesNotMatch(c.render(), /data-wb="save" disabled/)
  assert.match(c.render(), />1\n2\n3\n<\/pre>/, 'gutter has three lines')
  assert.equal(await c.save(), true)
  assert.deepEqual(f.calls.find(x => x.op === 'wbWrite'), {op: 'wbWrite', path: 'a.js', content: 'one\ntwo\nthree', expectedHash: 'h1', project: 'p'})
  assert.equal(tab.hash, 'h2')
  assert.equal(c.hasUnsaved(), false)
  assert.deepEqual(status.at(-1), ['ok', 'Saved a.js'])
  assert.equal(await c.save(), false, 'clean tab is not re-saved')
  assert.equal(f.calls.filter(x => x.op === 'wbWrite').length, 1)
})

test('reopening an open file switches tabs without another read', async () => {
  const f = editorRpc({wbRead: req => ({path: req.path, content: req.path, hash: 'h'})})
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en'})
  await c.openProject('p')
  await c.openFile('a.js'); await c.openFile('b.js'); await c.openFile('a.js')
  assert.equal(f.calls.filter(x => x.op === 'wbRead').length, 2)
  assert.equal(c.state.active, 'a.js')
  assert.equal(c.state.tabs.length, 2)
})

test('conflict shows a banner with reload / overwrite; reload discards local edits', async () => {
  const f = editorRpc()
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'zh'})
  await c.openProject('p')
  const tab = await c.openFile('a.js')
  c.setContent('mine')
  f.setDisk({content: 'theirs', hash: 'h9'})
  assert.equal(await c.save(), false)
  assert.equal(tab.conflict, true)
  assert.equal(tab.content, 'mine', 'local edits kept after conflict')
  const html = c.render()
  assert.match(html, /class="wb-banner wb-conflict" role="alert"/)
  assert.match(html, /data-wb="reload">重新载入</)
  assert.match(html, /data-wb="overwrite">覆盖保存</)
  assert.equal(await c.reload(), true)
  assert.equal(tab.content, 'theirs')
  assert.equal(tab.hash, 'h9')
  assert.equal(tab.conflict, false)
  assert.equal(c.hasUnsaved(), false)
})

test('overwrite re-reads the current hash and writes with it (still optimistic)', async () => {
  const f = editorRpc()
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en'})
  await c.openProject('p')
  const tab = await c.openFile('a.js')
  c.setContent('mine')
  f.setDisk({content: 'theirs', hash: 'h5'})
  await c.save()
  assert.equal(tab.conflict, true)
  assert.equal(await c.save('a.js', {overwrite: true}), true)
  const w = f.calls.filter(x => x.op === 'wbWrite').at(-1)
  assert.equal(w.expectedHash, 'h5')
  assert.equal(f.disk().content, 'mine')
  assert.equal(tab.conflict, false)
  assert.equal(c.hasUnsaved(), false)
})

test('non-conflict save errors go to onStatus, not the conflict banner', async () => {
  const f = editorRpc({wbWrite: () => { throw codeErr('bad_content') }})
  const status = []
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en', onStatus: (m, k) => status.push([k, m])})
  await c.openProject('p')
  const tab = await c.openFile('a.js')
  c.setContent('x\0')
  assert.equal(await c.save(), false)
  assert.equal(tab.conflict, false)
  assert.equal(c.hasUnsaved(), true)
  assert.equal(status.at(-1)[0], 'error')
  assert.match(status.at(-1)[1], /NUL/)
})

test('binary and oversized files open read-only with a notice and cannot be saved', async () => {
  const f = editorRpc({wbRead: req => {
    if (req.path === 'big.log') throw codeErr('too_large')
    return {path: req.path, content: '', hash: 'hb', binary: true}
  }})
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en'})
  await c.openProject('p')
  const bin = await c.openFile('img.png')
  assert.equal(bin.readOnly, true)
  let html = c.render()
  assert.match(html, /Not a text file/)
  assert.match(html, /<textarea[^>]* readonly>/)
  assert.doesNotMatch(html, /data-wb="save"/)
  const big = await c.openFile('big.log')
  assert.equal(big.readOnly, true)
  assert.match(c.render(), /larger than 512 KiB/)
  c.setContent('changed', 'big.log')
  assert.equal(big.content, '')
  assert.equal(await c.save('big.log'), false)
  assert.equal(f.calls.some(x => x.op === 'wbWrite'), false)
})

test('closing a dirty tab asks first; declining keeps it', async () => {
  const f = editorRpc()
  let answer = false
  const asked = []
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en', confirmClose: m => { asked.push(m); return answer }})
  await c.openProject('p')
  await c.openFile('a.js')
  c.setContent('dirty')
  assert.equal(c.closeTab('a.js'), false)
  assert.equal(c.state.tabs.length, 1)
  assert.match(asked[0], /a\.js has unsaved changes/)
  answer = true
  assert.equal(c.closeTab('a.js'), true)
  assert.equal(c.state.tabs.length, 0)
  assert.equal(c.state.active, null)
})

test('openProject resets tabs and ignores late responses from the previous project', async () => {
  let release
  const f = fakeRpc({wbList: [], wbRead: () => new Promise(r => { release = () => r({content: 'old', hash: 'h'}) })})
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en'})
  await c.openProject('p1')
  const pending = c.openFile('a.js')
  await c.openProject('p2')
  release()
  assert.equal(await pending, null)
  assert.equal(c.state.tabs.length, 0)
  assert.equal(c.state.project, 'p2')
})

// ---------- Tab key / indentation ----------

test('Tab inserts two spaces; multi-line Tab/Shift+Tab indent and outdent', () => {
  assert.deepEqual(wbIndent('ab', 1, 1), {value: 'a  b', start: 3, end: 3})
  assert.deepEqual(wbIndent('abc', 1, 2), {value: 'a  c', start: 3, end: 3}, 'replaces a single-line selection')
  const r = wbIndent('x\ny\nz', 0, 3)
  assert.equal(r.value, '  x\n  y\nz')
  assert.equal(r.start, 2); assert.equal(r.end, 7)
  const o = wbIndent('  x\n  y', 2, 7, true)
  assert.equal(o.value, 'x\ny')
  assert.equal(o.start, 0); assert.equal(o.end, 3)
  assert.equal(wbIndent('x', 0, 0, true).value, 'x', 'outdent of unindented line is a no-op')
})

// ---------- mounted keyboard handling (minimal fake DOM) ----------

function fakeRoot() {
  const listeners = {}
  return {
    listeners, innerHTML: '',
    addEventListener(k, fn) { listeners[k] = fn },
    removeEventListener(k) { delete listeners[k] },
    querySelector() { return null }, querySelectorAll() { return [] },
    contains() { return true },
  }
}
function fakeTextarea(value, s, e) {
  return {value, selectionStart: s, selectionEnd: e, readOnly: false, matches: sel => sel === '[data-wb-text]',
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b }}
}

test('mounted: Tab key indents the textarea and Ctrl/Cmd+S saves', async () => {
  const f = editorRpc()
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en'})
  const root = fakeRoot()
  c.mount(root)
  assert.match(root.innerHTML, /data-wb-root/)
  await c.openProject('p')
  await c.openFile('a.js')
  const ta = fakeTextarea('one\ntwo', 3, 3)
  let prevented = 0
  root.listeners.keydown({target: ta, key: 'Tab', preventDefault: () => prevented++})
  assert.equal(ta.value, 'one  \ntwo')
  assert.equal(ta.selectionStart, 5)
  assert.equal(c.state.tabs[0].content, 'one  \ntwo')
  assert.equal(c.hasUnsaved(), true)
  root.listeners.keydown({target: ta, key: 's', metaKey: true, preventDefault: () => prevented++})
  await new Promise(r => setTimeout(r, 0))
  assert.equal(prevented, 2)
  assert.equal(f.calls.filter(x => x.op === 'wbWrite').length, 1)
  assert.equal(c.hasUnsaved(), false)
  c.dispose()
  assert.equal(root.innerHTML, '')
  assert.deepEqual(Object.keys(root.listeners), [])
})

// ---------- terminal ----------

function termRpc(decisions, execImpl) {
  return fakeRpc({
    wbList: [],
    wbClassify: req => ({argv: req.command.split(' '), action: decisions[req.command] ?? 'ask', reason: decisions[req.command] === 'deny' ? 'metachar' : 'rule'}),
    wbExec: execImpl,
  })
}

test('classification badge shows 自动允许 / 需确认 / 已禁止 and deny disables Run', async () => {
  const f = termRpc({'npm test': 'allow', 'git push': 'ask', 'rm -rf /': 'deny'})
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'zh', classifyDelay: 0})
  await c.openProject('p')
  const expect = {'npm test': ['allow', '自动允许'], 'git push': ['ask', '需确认'], 'rm -rf /': ['deny', '已禁止']}
  for (const [cmd, [cls, label]] of Object.entries(expect)) {
    const r = await c.setInput(cmd)
    assert.equal(r.action, cls)
    const html = c.render()
    assert.match(html, new RegExp('class="wb-badge ' + cls + '" data-wb-badge[^>]*>' + label + '<'))
    assert.equal(/data-wb-run disabled/.test(html), cls === 'deny', cmd)
  }
  assert.ok(f.calls.filter(x => x.op === 'wbClassify').every(x => x.project === 'p'))
  await c.setInput('   ')
  assert.equal(c.state.term.classification, null)
  assert.match(c.render(), /wb-badge none/)
})

test('stale classify responses are dropped', async () => {
  const resolvers = []
  const f = fakeRpc({wbList: [], wbClassify: req => new Promise(r => resolvers.push(() => r({action: req.command === 'b' ? 'allow' : 'deny'})))})
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en', classifyDelay: 0})
  await c.openProject('p')
  const a = c.classify('a')
  c.state.term.input = 'b'
  const b = c.classify('b')
  resolvers[1](); resolvers[0]()
  assert.equal(await a, null)
  assert.equal((await b).action, 'allow')
  assert.equal(c.state.term.classification.action, 'allow')
})

test('allow: runs directly and logs stdout, stderr, exit code and ms', async () => {
  const f = termRpc({'npm test': 'allow'}, () => ({stdout: 'ok 1\n', stderr: 'warn', exitCode: 0, ms: 123}))
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en', classifyDelay: 0})
  await c.openProject('p')
  await c.setInput('npm test')
  const e = await c.run()
  assert.equal(e.status, 'done')
  assert.deepEqual(f.calls.find(x => x.op === 'wbExec'), {op: 'wbExec', command: 'npm test', project: 'p'})
  assert.equal(c.state.term.input, '', 'input cleared after run')
  const html = c.render()
  assert.match(html, /exit 0 · 123 ms/)
  assert.match(html, /class="wb-out"[^>]*>ok 1\n<\/pre>/)
  assert.match(html, /class="wb-err-out"[^>]*>warn<\/pre>/)
  assert.match(html, /wb-exit ok/)
})

test('ask: server needsApproval shows inline approve; approving re-sends with approved:true', async () => {
  const f = termRpc({'git push': 'ask'}, req => req.approved ? {stdout: 'pushed', stderr: '', exitCode: 0, ms: 9} : {needsApproval: true, approvalId: 'ap-1'})
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'zh', classifyDelay: 0})
  await c.openProject('p')
  await c.setInput('git push')
  const e = await c.run()
  assert.equal(e.status, 'pending')
  let html = c.render()
  assert.match(html, /data-wb="approve" data-run="r1">批准并运行</)
  assert.match(html, /data-wb="reject" data-run="r1">取消</)
  assert.equal(f.calls.filter(x => x.op === 'wbExec').length, 1, 'nothing ran yet')
  await c.approve('r1')
  assert.deepEqual(f.calls.filter(x => x.op === 'wbExec').at(-1), {op: 'wbExec', command: 'git push', approved: true, approvalId: 'ap-1', project: 'p'})
  assert.equal(e.status, 'done')
  html = c.render()
  assert.doesNotMatch(html, /data-wb="approve"/)
  assert.match(html, /pushed/)
  assert.equal(await c.approve('r1'), null, 'cannot approve twice')
})

test('ask: cancelling never executes; a repeated approval prompt is treated as a refusal', async () => {
  const f = termRpc({'git push': 'ask'}, () => ({needsApproval: true}))
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en', classifyDelay: 0})
  await c.openProject('p')
  await c.setInput('git push')
  await c.run()
  c.reject('r1')
  assert.equal(c.state.term.log[0].status, 'cancelled')
  assert.match(c.render(), /Cancelled\./)
  assert.equal(f.calls.filter(x => x.op === 'wbExec').length, 1)
  await c.setInput('git push')
  await c.run()
  const e = await c.approve('r2')
  assert.equal(e.status, 'denied', 'no approval loop')
})

test('deny: never calls wbExec and logs a translated reason', async () => {
  const f = termRpc({'a;b': 'deny'}, () => { throw new Error('must not run') })
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en', classifyDelay: 0})
  await c.openProject('p')
  await c.setInput('a;b')
  const e = await c.run()
  assert.equal(e.status, 'denied')
  assert.equal(f.calls.some(x => x.op === 'wbExec'), false)
  assert.match(c.render(), /Blocked: Shell operators/)
  // Server-side denial is honored too.
  const g = termRpc({ls: 'allow'}, () => ({denied: true, reason: 'policy'}))
  const d = createWorkbenchController({rpc: g.rpc, t: enT, lang: 'en', classifyDelay: 0})
  await d.openProject('p')
  await d.setInput('ls')
  assert.equal((await d.run()).status, 'denied')
})

test('exec errors are logged; log is capped and Clear empties it', async () => {
  const f = termRpc({ls: 'allow', boom: 'allow'}, req => { if (req.command === 'boom') throw codeErr('outside_root'); return {stdout: '', stderr: '', exitCode: 2, ms: 1} })
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en', classifyDelay: 0})
  await c.openProject('p')
  await c.setInput('boom')
  const e = await c.run()
  assert.equal(e.status, 'error')
  assert.match(c.render(), /outside the project/)
  for (let i = 0; i < WB_LOG_LIMIT + 5; i++) { c.state.term.input = 'ls'; c.state.term.classification = {action: 'allow'}; await c.run() }
  assert.equal(c.state.term.log.length, WB_LOG_LIMIT)
  assert.match(c.render(), /wb-exit bad/)
  c.clearLog()
  assert.equal(c.state.term.log.length, 0)
  assert.match(c.render(), /No output yet\./)
})

test('without a project, the terminal and refresh are disabled and nothing is sent', async () => {
  const f = termRpc({})
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en'})
  const html = c.render()
  assert.match(html, /data-wb="refresh"[^>]* disabled/)
  assert.match(html, /data-wb-input[^>]* disabled/)
  assert.equal(await c.run('ls'), null)
  assert.equal(f.calls.length, 0)
})

// ---------- i18n ----------

test('en and zh fallback tables have identical keys and placeholders', () => {
  assert.deepEqual(Object.keys(WB_TEXT_ZH).sort(), Object.keys(WB_TEXT_EN).sort())
  for (const k of Object.keys(WB_TEXT_EN)) {
    const ph = s => (s.match(/\{[a-zA-Z0-9_]+\}/g) || []).sort()
    assert.deepEqual(ph(WB_TEXT_ZH[k]), ph(WB_TEXT_EN[k]), k)
    assert.equal(HAN.test(WB_TEXT_EN[k]), false, 'English table has no Han: ' + k)
  }
})

test('no Han literal leaks outside the zh fallback table (JS) and none in CSS', () => {
  const src = readFileSync(join(here, 'public/workbench-ui.js'), 'utf8')
  const start = src.indexOf('export const WB_TEXT_ZH')
  const end = src.indexOf('\n})\n', start)
  assert.ok(start > 0 && end > start)
  const rest = src.slice(0, start) + src.slice(end + 4)
  const line = rest.split('\n').find(l => HAN.test(l))
  assert.equal(line, undefined, 'Han outside the fallback table: ' + line)
  assert.equal(HAN.test(readFileSync(join(here, 'public/workbench-ui.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')), false)
})

test('every tr() key literal used in the module exists in the fallback table', () => {
  const src = readFileSync(join(here, 'public/workbench-ui.js'), 'utf8')
  const used = new Set([...src.matchAll(/tr\('(wb\.[a-zA-Z0-9_.]+)'[,)]/g)].map(m => m[1]))
  assert.ok(used.size > 20)
  for (const k of used) assert.ok(Object.hasOwn(WB_TEXT_EN, k), k)
  for (const a of ['allow', 'ask', 'deny']) assert.ok(WB_TEXT_EN['wb.term.' + a])
})

test('rendered UI has no Han in English and real Chinese in zh (via the app t())', () => {
  const s = baseState()
  s.tree.set('', {entries: [{name: 'a.js', path: 'a.js', kind: 'file'}], truncated: true, loading: false, error: ''})
  s.tabs = [{path: 'a.js', content: 'x', saved: 'y', hash: 'h', readOnly: false, notice: '', conflict: true, language: 'javascript'}]
  s.active = 'a.js'
  s.term.classification = {action: 'ask'}
  s.term.log = [{id: 'r1', command: 'ls', status: 'pending'}, {id: 'r2', command: 'ls', status: 'done', stdout: 'o', exitCode: 0, ms: 1}]
  setLangValue('en')
  const en = wbLayoutHtml(s, wbTranslator(appT))
  assert.equal(HAN.test(en), false, 'English UI must not contain Han')
  setLangValue('zh')
  const zh = wbLayoutHtml(s, wbTranslator(appT))
  for (const word of ['需确认', '重新载入', '覆盖保存', '批准并运行', '终端']) assert.ok(zh.includes(word), word)
  setLangValue('en')
})

test('injected t() wins over the fallback when it knows the key', () => {
  const tr = wbTranslator(k => (k === 'wb.term.run' ? 'GO' : k), 'zh')
  assert.equal(tr('wb.term.run'), 'GO')
  assert.equal(tr('wb.term.clear'), '清空')
  assert.equal(tr('wb.editor.saved', {path: '<p>'}), '已保存 <p>', 'tr returns raw text; renderers escape')
  assert.equal(tr('wb.unknown.key'), 'wb.unknown.key')
})

test('error codes map to translated text, with a generic fallback', () => {
  assert.equal(wbErrorCode(codeErr('conflict')), 'conflict')
  assert.equal(wbErrorCode(new Error('write failed: conflict')), 'conflict')
  assert.equal(wbErrorCode('binary'), 'binary')
  const html = wbLogEntryHtml({id: 'x', command: 'c', status: 'denied', reason: 'weird_reason'}, trEn)
  assert.match(html, /Blocked: weird_reason/)
  assert.match(wbBadgeHtml({action: 'deny', reason: 'metachar'}, trEn), /title="Shell operators/)
  assert.equal(Object.values(WB_OPS).join(','), 'wbList,wbRead,wbWrite,wbSearch,wbCreate,wbClassify,wbExec')
})

test('searchFiles and createFile invoke wbSearch and wbCreate and escape results', async () => {
  const f = fakeRpc({
    wbList: () => [{name: 'a.js', path: 'a.js', kind: 'file'}],
    wbSearch: req => ({matches: [{path: 'src/' + req.query + '.js', kind: 'content', line: 7, preview: XSS}]}),
    wbCreate: req => ({path: req.path, kind: 'file', size: 0}),
    wbRead: req => ({content: '// ' + req.path, hash: 'h1', language: 'javascript'}),
  })
  const c = createWorkbenchController({rpc: f.rpc, t: enT, lang: 'en'})
  await c.openProject('p1')
  const hits = await c.searchFiles('alpha')
  assert.equal(hits.length, 1)
  const html = c.render()
  noRawTag(html)
  assert.match(html, /src\/alpha\.js:7/)
  const tab = await c.createFile('src/brand-new.js', '')
  assert.equal(tab.path, 'src/brand-new.js')
  assert.ok(f.ops().includes('wbSearch'))
  assert.ok(f.ops().includes('wbCreate'))
})

test('terminal starts collapsed, toggles without losing input, resets on project change', async () => {
  const root = fakeRoot(), c = createWorkbenchController({rpc: async () => ({entries:[]})})
  c.mount(root)
  await c.openProject(1)
  assert.match(c.render(), /data-wb="terminal" aria-expanded="false"/)
  const toggle = () => root.listeners.click({target:{closest:()=>({dataset:{wb:'terminal'}})}})
  toggle()
  c.state.term.input = 'node -v'
  assert.match(c.render(), /data-wb="terminal" aria-expanded="true"/)
  toggle()
  assert.equal(c.state.term.input,'node -v')
  await c.openProject(2)
  assert.equal(c.state.term.expanded,false)
  assert.equal(c.state.term.input,'')
})

test('images are read-only and failed reads and writes are never treated as empty or saved', async () => {
  const f = fakeRpc({wbList: {entries:[]},wbRead: ({path}) =>
    path==='photo.png'?{ok:true,image:'data:image/png;base64,YQ==',size:1}:
    path==='private'?{ok:false,code:'not_authorized'}:{ok:true,content:'abc'},
    wbWrite:{ok:false,code:'conflict'}})
  const c = createWorkbenchController({rpc:f.rpc,lang:'en'})
  await c.openProject(1)
  assert.equal((await c.openFile('photo.png')).readOnly,true)
  assert.match(c.render(),/<img data-wb-preview/)
  assert.equal(await c.openFile('private'),null)
  await c.openFile('x.txt')
  c.setContent('new')
  assert.equal(await c.save(),false)
  assert.equal(c.hasUnsaved(),true)
})
