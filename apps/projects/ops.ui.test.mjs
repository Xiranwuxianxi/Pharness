import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createFailoverLog, buildHubStatus} from './hub-status.mjs'
import {createImWebhookHost} from './im-webhook-host.mjs'
import {
  OPS_TEXT_EN, OPS_TEXT_ZH, createOpsController, renderFailoverPillHtml,
} from './public/ops-ui.js'

const xss = `"><img src=x onerror='alert(1)'>&`
const escaped = '&quot;&gt;&lt;img src=x onerror=&#39;alert(1)&#39;&gt;&amp;'
const repoDir = 'E:/sample'
const start = 'data-ops-wh-start'
const create = 'data-ops-wt-create'

// Exercise the delegated DOM listeners without a browser or a DOM dependency.
function harness(handlers, options = {}) {
  const calls = [], statuses = [], listeners = new Map()
  const root = {
    innerHTML: '',
    addEventListener(type, fn) {
      assert.ok(!listeners.has(type))
      listeners.set(type, fn)
    },
    removeEventListener(type, fn) {
      assert.equal(listeners.get(type), fn)
      listeners.delete(type)
    },
  }
  const controller = createOpsController({
    rpc(request) {
      calls.push(request)
      const handle = handlers[request.op]
      if (!handle) throw Error('Unexpected op ' + request.op)
      return typeof handle === 'function' ? handle(request) : handle
    },
    onStatus: (...args) => statuses.push(args),
    ...options,
  })
  controller.mount(root)
  function click(dataset) {
    const [key, value] = Object.entries(dataset)[0]
    const attr = 'data-' + key.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
    assert.ok(root.innerHTML.includes(value === '' ? attr : `${attr}="${value}"`), attr)
    return listeners.get('click')({target: {closest: () => ({dataset})}})
  }
  function submit(attr, values) {
    assert.ok(root.innerHTML.includes(attr))
    const fields = Object.fromEntries(Object.entries(values).map(([k, value]) => [k, {value}]))
    let prevented = false
    const done = listeners.get('submit')({
      preventDefault() { prevented = true },
      target: {hasAttribute: name => name === attr, elements: {namedItem: name => fields[name]}},
    })
    assert.ok(prevented)
    return {fields, done}
  }
  return {controller, root, listeners, calls, statuses, click, submit, open: controller.open, html: () => root.innerHTML}
}

test('module and stylesheet use local CSP-safe assets and all three files use LF', () => {
  for (const path of ['./public/ops-ui.js', './public/ops-ui.css', './ops.ui.test.mjs']) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /\r/, path)
    if (path.endsWith('.mjs')) continue
    assert.doesNotMatch(source, /\bstyle\s*=|<style|@import|https?:|url\s*\(|\bon(?:click|submit)\s*=/i, path)
  }
})

test('pill is absent for missing, malformed or empty logs', () => {
  for (const events of [null, undefined, {}, 'switch', []]) assert.equal(renderFailoverPillHtml(events), '')
})

test('pill shows the newest hub entry, string seats and localized reason', () => {
  const failoverLog = createFailoverLog()
  failoverLog.record({from: 'old', to: 'a', kind: 'credits'})
  failoverLog.record({from: 'a', to: 'b', kind: 'quota'})
  const {failoverEvents} = buildHubStatus({failoverLog})
  const html = renderFailoverPillHtml(failoverEvents)
  assert.match(html, /<button[^>]+data-go="ops"/)
  assert.match(html, /已自动切换：a → b/)
  assert.match(html, /额度用尽/)
  assert.doesNotMatch(html, /old/)
  assert.match(renderFailoverPillHtml(failoverEvents, {lang: 'en', t: key => key}), /Auto-switched: a → b/)
  assert.doesNotMatch(renderFailoverPillHtml([{from: 'a', to: null, exhausted: true}]), /已自动切换|null/)
})

test('pill escapes both seat formats and interpolates injected translations safely', () => {
  const events = [{from: {host: 'local', connection: xss}, to: {host: xss, connection: 'seat'}}]
  const html = renderFailoverPillHtml(events, {t: () => '<b>{from} → {to}</b>'})
  assert.ok(html.includes(`&lt;b&gt;local / ${escaped} → ${escaped} / seat&lt;/b&gt;`))
  assert.doesNotMatch(html, /<img|<b>|\[object Object\]/)
  assert.ok(renderFailoverPillHtml([{from: xss, to: xss}], {escapeHtml: s => s}).includes(escaped))
  assert.deepEqual(Object.keys(OPS_TEXT_EN).sort(), Object.keys(OPS_TEXT_ZH).sort())
})

test('failover tab reads hubStatus and renders kinds, timestamps and escaped switches', async () => {
  const at = Date.UTC(2026, 10, 8, 12)
  const events = ['quota', 'credits', 'rate_limit', xss].map(kind =>
    ({from: {host: 'machine', connection: 'plan'}, to: xss, kind, at}))
  const ui = harness({hubStatus: {failoverEvents: events}}, {lang: 'en', t: key => key})
  await ui.open()
  assert.deepEqual(ui.calls, [{op: 'hubStatus'}])
  assert.equal(ui.html().match(/data-ops-tab=/g).length, 4)
  assert.match(ui.html(), /machine \/ plan → &quot;/)
  assert.match(ui.html(), /quota[\s\S]*credits[\s\S]*rate_limit/)
  assert.ok(ui.html().includes(new Date(at).toLocaleString('en')))
  assert.doesNotMatch(ui.html(), /<img|\p{Script=Han}/u)
})

test('failover empty state and refresh use injected copy with a locale fallback', async () => {
  const ui = harness({hubStatus: {failoverEvents: []}}, {t: key => key === 'ops.refresh' ? xss : key})
  await ui.open()
  assert.match(ui.html(), /额度用尽时.*自动切换/)
  assert.ok(ui.html().includes(escaped))
  await ui.click({opsRefresh: ''})
  assert.equal(ui.calls.length, 2)
})

test('tokens tab renders cumulative usage by model and resets cleanly', async () => {
  const ui = harness({
    tokenStats: {
      totals: {totalTokens: 1500, inputTokens: 1000, outputTokens: 500, cachedTokens: 200, calls: 3},
      byModel: [{model: 'gpt-test', provider: 'openai', totalTokens: 1500, inputTokens: 1000, outputTokens: 500, cachedTokens: 200, calls: 3}],
    },
    tokenReset: {totals: {totalTokens: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, calls: 0}, byModel: []},
  })
  await ui.open({tab: 'tokens'})
  assert.deepEqual(ui.calls[0], {op: 'tokenStats', days: 30})
  assert.match(ui.html(), /gpt-test/)
  await ui.click({opsTokReset: ''})
  assert.equal(ui.calls[1].op, 'tokenReset')
})

test('webhook starts on loopback, clears the password before resolution, refreshes and stops', async () => {
  const pending = Promise.withResolvers()
  const channels = []
  const ui = harness({
    imWebhookList: () => ({channels}),
    imWebhookStart: () => pending.promise,
    imWebhookStop: () => { channels[0].status = 'stopped'; return {stopped: true} },
  })
  await ui.open({tab: 'webhook'})
  for (const platform of ['feishu', 'slack', 'wecom', 'dingtalk', 'discord', 'github', 'custom']) {
    assert.ok(ui.html().includes(`<option value="${platform}"`))
  }
  assert.match(ui.html(), /name="port"[^>]+value="0"/)
  assert.match(ui.html(), /name="secret"[^>]+type="password"/)
  const secret = 'private-signing-material'
  const {fields, done} = ui.submit(start, {id: 'chat', platform: 'slack', port: '0', secret})
  assert.equal(fields.secret.value, '')
  assert.deepEqual(ui.calls[1], {op: 'imWebhookStart', id: 'chat', platform: 'slack', port: 0, secret})
  channels.push({id: 'chat', platform: 'slack', status: 'running', host: '127.0.0.1',
    port: 8080, path: '/im/chat', receivedCount: 8, droppedCount: 2, secret})
  pending.resolve({secret})
  await done
  assert.match(ui.html(), /running/)
  assert.match(ui.html(), /127\.0\.0\.1:8080\/im\/chat/)
  assert.match(ui.html(), /已接收 8 · 已丢弃 2/)
  assert.ok(!ui.html().includes(secret))
  await ui.click({opsWhStop: 'chat'})
  assert.deepEqual(ui.calls.slice(2), [{op: 'imWebhookList'}, {op: 'imWebhookStop', id: 'chat'}, {op: 'imWebhookList'}])
  assert.match(ui.html(), /stopped/)
  assert.doesNotMatch(ui.html(), /data-ops-wh-stop/)
  assert.deepEqual(ui.statuses, [])
})

test('a failed start never echoes secret-bearing errors, channel metadata is escaped', async () => {
  const secret = 'do-not-echo'
  const ui = harness({
    imWebhookList: {channels: [{id: xss, platform: xss, path: xss, status: 'running', secret}]},
    imWebhookStart: () => { throw Error(secret) },
  })
  await ui.open({tab: 'webhook'})
  const {fields, done} = ui.submit(start, {id: 'chat', platform: 'custom', port: '4312', secret})
  assert.equal(fields.secret.value, '')
  await done
  assert.ok(ui.html().includes(`data-ops-wh-stop="${escaped}"`))
  assert.doesNotMatch(ui.html() + JSON.stringify(ui.statuses), /do-not-echo|<img/)
  assert.equal(ui.statuses[0][1], 'error')
})

test('drain keeps unadopted messages across tabs, adoption is explicit and passes the original event', async () => {
  const task = {channelId: 'chat', sender: xss, text: 'Build ' + xss, receivedAt: 42}
  const adopted = []
  const ui = harness({imWebhookList: {channels: []}, imWebhookDrain: {events: [task]}, hubStatus: {}},
    {onAdoptTask: event => adopted.push(event)})
  await ui.open({tab: 'webhook'})
  await ui.click({opsWhDrain: ''})
  assert.deepEqual(ui.calls[1], {op: 'imWebhookDrain', limit: 20})
  assert.ok(ui.html().includes('Build ' + escaped))
  assert.doesNotMatch(ui.html(), /<img/)
  assert.deepEqual(adopted, [])
  await ui.click({opsTab: 'failover'})
  await ui.click({opsTab: 'webhook'})
  await ui.click({opsWhAdopt: '0'})
  assert.equal(adopted[0], task)
  assert.doesNotMatch(ui.html(), /data-ops-wh-adopt/)
})

test('drain without an adoption callback only displays messages', async () => {
  const ui = harness({imWebhookList: {}, imWebhookDrain: {events: [{text: 'Review'}]}})
  await ui.open({tab: 'webhook'})
  await ui.click({opsWhDrain: ''})
  assert.match(ui.html(), /Review/)
  assert.doesNotMatch(ui.html(), /data-ops-wh-adopt/)
})

test('host contract binds only to loopback and keeps drained tasks available after failed adoption', async () => {
  let binding, deliver, closed = false
  const host = createImWebhookHost({
    createListener({onTask}) {
      deliver = onTask
      return {
        async start(address) { binding = address; return {...address, port: 7321} },
        async close() { closed = true },
      }
    },
  })
  const ui = harness({
    imWebhookList: () => ({channels: host.listChannels()}),
    imWebhookStart: request => host.startChannel(request),
    imWebhookDrain: ({limit}) => ({events: host.drainQueue(limit)}),
    imWebhookStop: ({id}) => host.stopChannel(id),
  }, {onAdoptTask() { throw Error('private failure') }})
  await ui.open({tab: 'webhook'})
  await ui.submit(start, {id: 'team', platform: 'feishu', port: '0', secret: 'private value'}).done
  assert.deepEqual(binding, {host: '127.0.0.1', port: 0})
  assert.match(ui.html(), /127\.0\.0\.1:7321\/im\/team/)
  deliver({text: 'Review this change', sender: 'Sam'})
  await ui.click({opsWhDrain: ''})
  assert.equal(host.queueSize(), 0)
  await ui.click({opsWhAdopt: '0'})
  assert.match(ui.html(), /Review this change/)
  assert.doesNotMatch(ui.html() + JSON.stringify(ui.statuses), /private/)
  await ui.click({opsWhStop: 'team'})
  assert.equal(closed, true)
})

test('missing and non-Git directories use incremental copies without worktree controls', async () => {
  const ui = harness({wtList: {git: false, worktrees: []}})
  await ui.open({tab: 'worktree'})
  assert.deepEqual(ui.calls, [])
  assert.match(ui.html(), /无需额外配置，非 Git 目录自动使用增量隔离小副本/)
  await ui.open({tab: 'worktree', repoDir})
  assert.deepEqual(ui.calls, [{op: 'wtList', repoDir}])
  assert.match(ui.html(), /增量隔离小副本/)
  assert.doesNotMatch(ui.html(), /data-ops-wt-/)
})

test('worktree create, preview and non-force cleanup use the current project and managed branch ID', async () => {
  const worktrees = [{path: repoDir, branch: 'refs/heads/main', managed: false},
    {path: xss, branch: 'refs/heads/pharness-wt-other', managed: false}]
  const wtPath = 'E:/data/worktrees/test-1'
  const ui = harness({
    hubStatus: {},
    wtList: () => ({git: true, worktrees}),
    wtCreate: () => worktrees.push({path: wtPath, branch: 'refs/heads/pharness-wt-test-1', managed: true}),
    wtDiff: {files: [{status: ' M', path: 'src/main.js'}, {status: '??', path: xss}]},
    wtRemove: () => worktrees.pop(),
  })
  await ui.open({repoDir})
  await ui.click({opsTab: 'worktree'})
  assert.doesNotMatch(ui.html(), /data-ops-wt-remove|<img/)
  await ui.submit(create, {id: 'test-1'}).done
  assert.match(ui.html(), /pharness-wt-test-1[\s\S]*受管/)
  assert.equal(ui.html().match(/data-ops-wt-remove/g).length, 1)
  await ui.click({opsWtDiff: '2'})
  assert.match(ui.html(), /src\/main\.js/)
  assert.ok(ui.html().includes('??</code> ' + escaped))
  assert.doesNotMatch(ui.html(), /<img/)
  await ui.click({opsWtRemove: 'test-1'})
  assert.doesNotMatch(ui.html(), /pharness-wt-test-1|src\/main\.js/)
  const list = {op: 'wtList', repoDir}
  assert.deepEqual(ui.calls, [
    {op: 'hubStatus'}, list, {op: 'wtCreate', repoDir, id: 'test-1'}, list,
    {op: 'wtDiff', wtPath}, {op: 'wtRemove', repoDir, id: 'test-1', wtPath}, list,
  ])
})

test('stale RPCs do not repaint another tab or a disposed controller', async () => {
  const pending = Promise.withResolvers()
  const ui = harness({hubStatus: () => pending.promise, imWebhookList: {channels: []}})
  const first = ui.open()
  await ui.open({tab: 'webhook'})
  pending.resolve({failoverEvents: [{from: 'stale', to: 'other'}]})
  await first
  assert.doesNotMatch(ui.html(), /stale/)
  assert.match(ui.html(), /data-ops-wh-start/)
  const last = ui.open()
  ui.controller.dispose()
  await last
  assert.equal(ui.listeners.size, 0)
  assert.equal(ui.html(), '')
})

test('webhook tab renders persistent IM tasks, saves auto routes, and dispatches approve/ack actions', async () => {
  const tasks = [{id: 7, channelId: 'ops-1', status: 'needs_confirm', replyStatus: 'none', text: 'rm -rf ' + xss}]
  const ui = harness({
    imWebhookList: () => ({channels: [], tasks}),
    imRouteSet: () => ({route: {channelId: 'ops-1', mode: 'auto'}}),
    imTaskApprove: () => { tasks[0] = {...tasks[0], status: 'done', replyStatus: 'sent', resultSummary: 'ok'}; return {task: tasks[0]} },
    imTaskAck: () => { tasks[0] = {...tasks[0], status: 'acked'}; return {task: tasks[0]} },
  })
  await ui.open({tab: 'webhook'})
  assert.match(ui.html(), /needs_confirm/)
  assert.doesNotMatch(ui.html(), /<img/)
  await ui.submit('data-ops-im-route', {channelId: 'ops-1', mode: 'auto', replyWebhook: 'https://hooks.example.com/r'}).done
  await ui.click({opsImApprove: '7'})
  assert.match(ui.html(), /reply:sent/)
  await ui.click({opsImAck: '7'})
  assert.match(ui.html(), /acked/)
})
