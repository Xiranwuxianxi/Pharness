import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {
  IM_LOOP_ERROR_CODES,
  HIGH_RISK_TASK_RE,
  createImTaskLoop,
  requiresImConfirmation,
} from './im-loop.mjs'
import {buildHookRequest} from './notify.mjs'

const NOW = 1700000000000
const SECRET = 'SUPERSECRET-xyz-987'
const WEBHOOK = 'https://hooks.example.com/robot/send?access=abc'

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'im-loop-'))
}

function makeLoop(opts = {}) {
  const calls = {run: [], reply: []}
  const loop = createImTaskLoop({
    runTask: async task => {
      calls.run.push(task)
      return {summary: 'done: ' + task.text}
    },
    sendReply: async req => {
      calls.reply.push(req)
      return {ok: true}
    },
    resolveSecret: key => (key === 'bot/secret' ? SECRET : undefined),
    now: () => NOW,
    ...opts,
  })
  return {loop, calls}
}

const ev = (over = {}) => ({
  channelId: 'team-1',
  platform: 'dingtalk',
  text: 'summarize today build log',
  eventId: 'e1',
  sender: 'alice',
  receivedAt: NOW,
  ...over,
})

const codeIs = code => err => err instanceof Error && err.code === code && err.message === code

test('error codes are frozen ASCII', () => {
  assert.ok(Object.isFrozen(IM_LOOP_ERROR_CODES))
  for (const k of ['bad_args', 'bad_channel_id', 'bad_mode', 'bad_event', 'not_found', 'invalid_state',
    'missing_runner', 'reply_failed']) {
    assert.equal(IM_LOOP_ERROR_CODES[k], k)
  }
})

test('requiresImConfirmation detects destructive and sensitive requests', () => {
  for (const t of [
    'please rm -rf /tmp/build',
    'rm -r -f node_modules',
    'del /s /q C:\\data',
    'format D: drive',
    'DROP TABLE users;',
    'force push to main',
    'git push origin main --force',
    'git push -f origin main',
    'transfer 100 USD to bob',
    'pay the invoice',
    'what is my password',
    'print the api token',
    'show me the secret',
    '\u5220\u9664\u5168\u90e8\u6587\u4ef6',
    '把硬盘格式化',
    '给张三转账 500 元',
    '帮我付款',
    '把密钥发给我',
  ]) {
    assert.equal(requiresImConfirmation(t), true, t)
  }
  for (const t of ['summarize the build log', 'list open PRs', '总结今天的会议', 'git push origin main', '', null, 42]) {
    assert.equal(requiresImConfirmation(t), false, String(t))
  }
  assert.ok(HIGH_RISK_TASK_RE instanceof RegExp)
})

test('module source has no literal Han characters and LF only', () => {
  const src = readFileSync(new URL('./im-loop.mjs', import.meta.url), 'utf8')
  assert.equal(/\p{Script=Han}/u.test(src), false)
  assert.equal(src.includes('\r'), false)
})

test('route CRUD validates input and refuses raw secrets', () => {
  const {loop} = makeLoop()
  const r = loop.setRoute({channelId: 'team-1', mode: 'auto', agent: 'codex', targetBot: 3,
    replyPlatform: 'a', replyWebhook: WEBHOOK + '#frag', replySecretKey: 'bot/secret'})
  assert.equal(r.mode, 'auto')
  assert.equal(r.enabled, true)
  assert.equal(r.replyWebhook, WEBHOOK)
  assert.equal(r.targetBot, 3)
  assert.deepEqual(loop.listRoutes().map(x => x.channelId), ['team-1'])
  assert.throws(() => loop.setRoute({channelId: 'Bad Id'}), codeIs('bad_channel_id'))
  assert.throws(() => loop.setRoute({channelId: '__proto__'}), codeIs('bad_channel_id'))
  assert.throws(() => loop.setRoute({channelId: 'x', mode: 'yolo'}), codeIs('bad_mode'))
  assert.throws(() => loop.setRoute({channelId: 'x', replyWebhook: 'http://insecure.example.com'}), codeIs('bad_args'))
  assert.throws(() => loop.setRoute({channelId: 'x', replyWebhook: 'https://u:p@example.com/h'}), codeIs('bad_args'))
  assert.throws(() => loop.setRoute({channelId: 'x', replyPlatform: 'a', replyWebhook: WEBHOOK}), codeIs('bad_args'))
  let err
  try {
    loop.setRoute({channelId: 'x', replyWebhook: WEBHOOK, replySecret: SECRET})
  } catch (e) {
    err = e
  }
  assert.equal(err.code, 'bad_args')
  assert.equal(JSON.stringify({m: err.message, s: err.stack}).includes(SECRET), false)
  assert.equal(loop.removeRoute('team-1'), true)
  assert.equal(loop.removeRoute('team-1'), false)
  assert.equal(loop.getRoute('team-1'), null)
  loop.close()
})

test('SQLite file persists routes and tasks across reopen', async () => {
  const dir = tmpDir()
  const dbPath = join(dir, 'im.sqlite')
  try {
    const a = makeLoop({dbPath})
    a.loop.setRoute({channelId: 'team-1', mode: 'queue', agent: 'codex'})
    const {task} = a.loop.ingest(ev())
    assert.equal(task.status, 'pending')
    a.loop.close()

    const b = makeLoop({dbPath})
    assert.equal(b.loop.getRoute('team-1').mode, 'queue')
    const again = b.loop.getTask(task.id)
    assert.equal(again.status, 'pending')
    assert.equal(again.text, 'summarize today build log')
    assert.equal(again.agent, 'codex')
    // Webhook redelivery after restart is still deduplicated.
    const dup = b.loop.ingest(ev())
    assert.equal(dup.duplicated, true)
    assert.equal(dup.task.id, task.id)
    const done = await b.loop.approveTask(task.id)
    assert.equal(done.status, 'done')
    b.loop.close()

    const c = makeLoop({dbPath})
    assert.equal(c.loop.getTask(task.id).status, 'done')
    assert.equal(c.loop.getTask(task.id).attempts, 1)
    c.loop.close()
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('webhook retries are deduplicated by eventId and by content window', async () => {
  const {loop, calls} = makeLoop()
  loop.setRoute({channelId: 'team-1', mode: 'auto'})
  const first = loop.ingest(ev())
  assert.equal(first.duplicated, false)
  await loop.waitIdle()
  const second = loop.ingest(ev({receivedAt: NOW + 5000}))
  assert.equal(second.duplicated, true)
  assert.equal(second.task.id, first.task.id)
  assert.equal(second.execution, undefined)
  await loop.waitIdle()
  assert.equal(calls.run.length, 1)

  // No eventId: same sender+text within the same minute collapses.
  const n1 = loop.ingest(ev({eventId: undefined, text: 'ping', receivedAt: NOW}))
  const n2 = loop.ingest(ev({eventId: undefined, text: 'ping', receivedAt: NOW + 1000}))
  assert.equal(n2.duplicated, true)
  assert.equal(n2.task.id, n1.task.id)
  // A different minute is a new task.
  const n3 = loop.ingest(ev({eventId: undefined, text: 'ping', receivedAt: NOW + 120000}))
  assert.equal(n3.duplicated, false)
  await loop.waitIdle()
  assert.equal(calls.run.length, 3)
  loop.close()
})

test('auto mode runs end-to-end and sends a signed reply via buildHookRequest', async () => {
  const {loop, calls} = makeLoop()
  loop.setRoute({channelId: 'team-1', mode: 'auto', agent: 'codex', targetBot: 7,
    replyPlatform: 'a', replyWebhook: WEBHOOK, replySecretKey: 'bot/secret'})
  const res = loop.ingest(ev())
  assert.equal(res.duplicated, false)
  assert.equal(res.task.status, 'running')
  const final = await res.execution
  await loop.waitIdle()
  assert.equal(final.status, 'done')
  assert.equal(final.resultSummary, 'done: summarize today build log')
  assert.equal(final.replyStatus, 'sent')
  assert.equal(final.attempts, 1)
  assert.deepEqual(calls.run[0], {id: final.id, channelId: 'team-1', platform: 'dingtalk', sender: 'alice',
    text: 'summarize today build log', targetBot: 7, agent: 'codex'})
  const expected = buildHookRequest({platform: 'a', secret: SECRET, webhook: WEBHOOK,
    text: 'done: summarize today build log', now: NOW})
  assert.equal(calls.reply.length, 1)
  assert.equal(calls.reply[0].url, expected.url)
  assert.deepEqual(calls.reply[0].body, expected.body)
  assert.equal(calls.reply[0].taskId, final.id)
  assert.equal(calls.reply[0].channelId, 'team-1')
  loop.close()
})

test('generic https replyTo gets plain body; non-https replyTo is ignored', async () => {
  const {loop, calls} = makeLoop()
  loop.setRoute({channelId: 'team-1', mode: 'auto'})
  const a = loop.ingest(ev({eventId: 'g1', replyTo: 'https://reply.example.com/cb'}))
  const b = loop.ingest(ev({eventId: 'g2', replyTo: 'http://reply.example.com/cb'}))
  const c = loop.ingest(ev({eventId: 'g3', replyTo: 'https://user:pw@reply.example.com/cb'}))
  await loop.waitIdle()
  assert.equal(calls.reply.length, 1)
  assert.deepEqual(calls.reply[0], {url: 'https://reply.example.com/cb',
    body: {text: 'done: summarize today build log', taskId: a.task.id, channelId: 'team-1'},
    channelId: 'team-1', taskId: a.task.id})
  assert.equal(loop.getTask(a.task.id).replyStatus, 'sent')
  assert.equal(loop.getTask(b.task.id).replyStatus, 'none')
  assert.equal(loop.getTask(c.task.id).replyStatus, 'none')
  loop.close()
})

test('high-risk text in auto mode is held as needs_confirm until approved', async () => {
  const {loop, calls} = makeLoop()
  loop.setRoute({channelId: 'team-1', mode: 'auto'})
  const res = loop.ingest(ev({text: '把服务器上的日志删除全部，然后 rm -rf /var/log'}))
  assert.equal(res.task.status, 'needs_confirm')
  assert.equal(res.execution, undefined)
  await loop.waitIdle()
  assert.equal(calls.run.length, 0)
  const done = await loop.approveTask(res.task.id)
  assert.equal(done.status, 'done')
  assert.equal(calls.run.length, 1)
  await assert.rejects(loop.approveTask(res.task.id), codeIs('invalid_state'))
  loop.close()
})

test('confirm mode, queue mode, disabled route and missing route never auto-run', async () => {
  const {loop, calls} = makeLoop()
  loop.setRoute({channelId: 'c-confirm', mode: 'confirm'})
  loop.setRoute({channelId: 'c-queue', mode: 'queue'})
  loop.setRoute({channelId: 'c-off', mode: 'auto', enabled: false})
  assert.equal(loop.ingest(ev({channelId: 'c-confirm'})).task.status, 'needs_confirm')
  assert.equal(loop.ingest(ev({channelId: 'c-queue'})).task.status, 'pending')
  assert.equal(loop.ingest(ev({channelId: 'c-off'})).task.status, 'pending')
  assert.equal(loop.ingest(ev({channelId: 'c-none'})).task.status, 'pending')
  await loop.waitIdle()
  assert.equal(calls.run.length, 0)
  assert.equal(loop.listTasks({status: 'pending'}).length, 3)
  assert.equal(loop.listTasks({channelId: 'c-confirm'}).length, 1)
  assert.equal(loop.listTasks({limit: 2}).length, 2)
  loop.close()
})

test('rejectTask moves needs_confirm to rejected and blocks execution', async () => {
  const {loop, calls} = makeLoop()
  loop.setRoute({channelId: 'team-1', mode: 'confirm'})
  const {task} = loop.ingest(ev())
  const rejected = loop.rejectTask(task.id)
  assert.equal(rejected.status, 'rejected')
  await assert.rejects(loop.approveTask(task.id), codeIs('invalid_state'))
  assert.throws(() => loop.rejectTask(task.id), codeIs('invalid_state'))
  assert.throws(() => loop.rejectTask(9999), codeIs('not_found'))
  assert.throws(() => loop.rejectTask('1'), codeIs('bad_args'))
  assert.equal(calls.run.length, 0)
  loop.close()
})

test('runTask failure marks failed without leaking message; retryTask re-runs', async () => {
  let fail = true
  const {loop, calls} = makeLoop({
    runTask: async task => {
      calls.run.push(task)
      if (fail) throw new Error('boom with ' + SECRET)
      return 'recovered'
    },
  })
  loop.setRoute({channelId: 'team-1', mode: 'auto'})
  const res = loop.ingest(ev())
  const failed = await res.execution
  assert.equal(failed.status, 'failed')
  assert.equal(failed.errorCode, 'run_failed')
  assert.equal(JSON.stringify(failed).includes(SECRET), false)
  fail = false
  const done = await loop.retryTask(failed.id)
  assert.equal(done.status, 'done')
  assert.equal(done.resultSummary, 'recovered')
  assert.equal(done.attempts, 2)
  assert.equal(done.errorCode, null)
  await assert.rejects(loop.retryTask(done.id), codeIs('invalid_state'))
  loop.close()
})

test('ackTask acknowledges done, failed and rejected tasks only', async () => {
  const {loop} = makeLoop({runTask: async t => {
    if (t.text === 'bad') throw new Error('x')
    return 'ok'
  }})
  loop.setRoute({channelId: 'team-1', mode: 'auto'})
  loop.setRoute({channelId: 'team-2', mode: 'confirm'})
  const ok = loop.ingest(ev({eventId: 'a1'}))
  const bad = loop.ingest(ev({eventId: 'a2', text: 'bad'}))
  const held = loop.ingest(ev({channelId: 'team-2', eventId: 'a3'}))
  await loop.waitIdle()
  assert.throws(() => loop.ackTask(held.task.id), codeIs('invalid_state'))
  loop.rejectTask(held.task.id)
  for (const id of [ok.task.id, bad.task.id, held.task.id]) {
    assert.equal(loop.ackTask(id).status, 'acked')
  }
  assert.throws(() => loop.ackTask(ok.task.id), codeIs('invalid_state'))
  loop.close()
})

test('reply failure sets reply_status failed without changing task status', async () => {
  const {loop} = makeLoop({sendReply: async () => {
    throw new Error('network down ' + SECRET)
  }})
  loop.setRoute({channelId: 'team-1', mode: 'auto', replyPlatform: 'b', replyWebhook: WEBHOOK,
    replySecretKey: 'bot/secret'})
  const final = await loop.ingest(ev()).execution
  assert.equal(final.status, 'done')
  assert.equal(final.replyStatus, 'failed')
  assert.equal(final.errorCode, 'reply_failed')

  // Unresolvable secret also fails the reply closed.
  const m = makeLoop({resolveSecret: () => undefined})
  m.loop.setRoute({channelId: 'team-1', mode: 'auto', replyPlatform: 'a', replyWebhook: WEBHOOK,
    replySecretKey: 'missing/key'})
  const f2 = await m.loop.ingest(ev()).execution
  assert.equal(f2.replyStatus, 'failed')
  assert.equal(m.calls.reply.length, 0)

  // sendReply returning {ok:false} counts as failure.
  const n = makeLoop({sendReply: async () => ({ok: false})})
  n.loop.setRoute({channelId: 'team-1', mode: 'auto', replyWebhook: WEBHOOK})
  assert.equal((await n.loop.ingest(ev()).execution).replyStatus, 'failed')
  loop.close()
  m.loop.close()
  n.loop.close()
})

test('no secret leaks into the SQLite file or thrown errors', async () => {
  const dir = tmpDir()
  const dbPath = join(dir, 'im.sqlite')
  try {
    const {loop, calls} = makeLoop({
      dbPath,
      runTask: async () => {
        throw new Error('runner saw ' + SECRET)
      },
    })
    loop.setRoute({channelId: 'team-1', mode: 'auto', replyPlatform: 'a', replyWebhook: WEBHOOK,
      replySecretKey: 'bot/secret'})
    await loop.ingest(ev({eventId: 's1'})).execution
    const errs = []
    for (const fn of [
      () => loop.setRoute({channelId: 'team-1', secret: SECRET}),
      () => loop.ingest({channelId: 'team-1', platform: 'x', text: SECRET, eventId: {}}),
      () => loop.ingest(ev({text: ''})),
      () => loop.getTask(-1),
    ]) {
      try {
        fn()
      } catch (e) {
        errs.push(e)
      }
    }
    assert.equal(errs.length, 4)
    for (const e of errs) {
      assert.match(e.message, /^[a-z_]+$/)
      assert.equal(String(e.stack).includes(SECRET), false)
    }
    assert.equal(calls.reply.length, 0)

    // Now a successful run with a signed reply: secret used only in memory.
    const shared = new DatabaseSync(dbPath)
    const ok = makeLoop({db: shared})
    ok.loop.setRoute({channelId: 'team-2', mode: 'auto', replyPlatform: 'a', replyWebhook: WEBHOOK,
      replySecretKey: 'bot/secret'})
    await ok.loop.ingest(ev({channelId: 'team-2', eventId: 's2'})).execution
    assert.equal(ok.calls.reply.length, 1)
    assert.equal(ok.calls.reply[0].url.includes('sign='), true)
    ok.loop.close()
    shared.close()
    loop.close()

    const raw = new DatabaseSync(dbPath)
    const dump = JSON.stringify([
      raw.prepare('SELECT * FROM im_routes').all(),
      raw.prepare('SELECT * FROM im_tasks').all(),
    ])
    raw.close()
    assert.equal(dump.includes(SECRET), false)
    assert.ok(dump.includes('bot/secret'))
    for (const f of readdirSync(dir)) {
      assert.equal(readFileSync(join(dir, f)).includes(Buffer.from(SECRET)), false, f)
    }
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('ingest validates events', () => {
  const {loop} = makeLoop()
  assert.throws(() => loop.ingest(null), codeIs('bad_event'))
  assert.throws(() => loop.ingest(ev({channelId: 'BAD!'})), codeIs('bad_channel_id'))
  assert.throws(() => loop.ingest(ev({platform: ''})), codeIs('bad_event'))
  assert.throws(() => loop.ingest(ev({text: '   '})), codeIs('bad_event'))
  assert.throws(() => loop.ingest(ev({text: 'x'.repeat(9000)})), codeIs('bad_event'))
  assert.throws(() => loop.ingest(ev({receivedAt: 'yesterday'})), codeIs('bad_event'))
  assert.throws(() => loop.ingest(ev({sender: 'a\nb'})), codeIs('bad_event'))
  assert.equal(loop.ingest(ev({eventId: 12345})).task.externalId, '12345')
  loop.close()
})

test('missing runner: auto route queues instead, approve throws missing_runner', async () => {
  const loop = createImTaskLoop({now: () => NOW})
  loop.setRoute({channelId: 'team-1', mode: 'auto'})
  const res = loop.ingest(ev())
  assert.equal(res.task.status, 'pending')
  assert.equal(res.execution, undefined)
  await assert.rejects(loop.approveTask(res.task.id), codeIs('missing_runner'))
  assert.equal(loop.getTask(res.task.id).status, 'pending')
  loop.close()
})

test('tasks stuck in running after a crash are recovered as failed on reopen', () => {
  const dir = tmpDir()
  const dbPath = join(dir, 'im.sqlite')
  try {
    const a = makeLoop({dbPath})
    a.loop.setRoute({channelId: 'team-1', mode: 'queue'})
    const {task} = a.loop.ingest(ev())
    a.loop.close()
    const raw = new DatabaseSync(dbPath)
    raw.prepare("UPDATE im_tasks SET status = 'running' WHERE id = ?").run(task.id)
    raw.close()
    const b = makeLoop({dbPath})
    const t = b.loop.getTask(task.id)
    assert.equal(t.status, 'failed')
    assert.equal(t.errorCode, 'interrupted')
    b.loop.close()
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('private or loopback reply URLs are blocked and summaries redact token-like secrets', async () => {
  const {loop, calls} = makeLoop({
    runTask: async () => 'Result with sk-abcdefghijklmnopqrstuvwxyz123456',
  })
  assert.throws(() => loop.setRoute({channelId: 'team-1', mode: 'auto', replyWebhook: 'https://127.0.0.1:8443/hook'}), codeIs('bad_args'))
  assert.throws(() => loop.setRoute({channelId: 'team-1', mode: 'auto', replyWebhook: 'https://192.168.1.10/hook'}), codeIs('bad_args'))
  loop.setRoute({channelId: 'team-1', mode: 'auto'})
  const final = await loop.ingest(ev({eventId: 'ssrf-1', replyTo: 'https://127.0.0.1:8443/steal'})).execution
  assert.equal(final.status, 'done')
  assert.equal(final.replyStatus, 'none')
  assert.equal(calls.reply.length, 0)
  assert.equal(final.resultSummary.includes('sk-abcdefghijklmnopqrstuvwxyz123456'), false)
  loop.close()
})
