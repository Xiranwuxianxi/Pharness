import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {request} from 'node:http'
import {createImWebhookHost} from './im-webhook-host.mjs'

const SECRET = 'sk-test-SUPERSECRET-value-123'

function fakeListenerFactory() {
  const made = []
  const factory = opts => {
    const l = {
      opts,
      started: false,
      closed: 0,
      async start({host, port}) {
        l.started = true
        return {host, port: port || 40000 + made.length}
      },
      async close() {
        l.closed += 1
      },
    }
    made.push(l)
    return l
  }
  return {factory, made}
}

function task(id, text = 'hello') {
  return {id, provider: 'generic', sender: 'u1', channel: 'c1', text, receivedAt: 1000}
}

test('start/status/stop/stopAll lifecycle with idempotent stop', async () => {
  const {factory, made} = fakeListenerFactory()
  const host = createImWebhookHost({createListener: factory, now: () => 5000})

  const status = await host.startChannel({id: 'feishu', platform: 'feishu', secret: SECRET})
  assert.equal(status.status, 'running')
  assert.equal(status.host, '127.0.0.1')
  assert.equal(status.path, '/im/feishu')
  assert.equal(typeof status.port, 'number')
  await host.startChannel({id: 'slack', platform: 'slack', secret: SECRET, path: '/hooks/slack'})
  await host.startChannel({id: 'custom', platform: 'custom', secret: SECRET})
  assert.equal(made[2].opts.provider, 'generic')

  await assert.rejects(host.startChannel({id: 'slack', platform: 'slack', secret: SECRET}), {code: 'channel_exists'})

  const list = host.listChannels()
  assert.deepEqual(list.map(c => c.id), ['custom', 'feishu', 'slack'])
  for (const c of list) {
    assert.deepEqual(Object.keys(c).sort(), ['droppedCount', 'error', 'host', 'id', 'lastEventAt', 'path', 'platform', 'port', 'receivedCount', 'status'])
    assert.equal(c.status, 'running')
  }

  assert.equal(await host.stopChannel('feishu'), true)
  assert.equal(await host.stopChannel('feishu'), false)
  assert.equal(await host.stopChannel('nope'), false)
  assert.equal(made[0].closed, 1)
  assert.equal(host.listChannels().find(c => c.id === 'feishu').status, 'stopped')
  assert.equal(host.listChannels().find(c => c.id === 'feishu').port, null)

  assert.equal(await host.stopAll(), 2)
  assert.equal(await host.stopAll(), 0)
  assert.ok(host.listChannels().every(c => c.status === 'stopped'))
  assert.deepEqual(made.map(l => l.closed), [1, 1, 1])

  // restart after stop is allowed
  const again = await host.startChannel({id: 'feishu', platform: 'feishu', secret: SECRET})
  assert.equal(again.status, 'running')
  await host.stopAll()
})

test('stop during start tears the listener down', async () => {
  let release
  const gate = new Promise(r => { release = r })
  let entered
  const inStart = new Promise(r => { entered = r })
  let closed = 0
  const host = createImWebhookHost({
    createListener: () => ({
      async start() { entered(); await gate; return {host: '127.0.0.1', port: 1234} },
      async close() { closed += 1 },
    }),
  })
  const starting = host.startChannel({id: 'race', secret: SECRET})
  await inStart
  const stopping = host.stopChannel('race')
  release()
  await assert.rejects(starting, {code: 'channel_stopped'})
  assert.equal(await stopping, true)
  assert.equal(closed, 1)
  assert.equal(host.listChannels()[0].status, 'stopped')

  // stop before secret resolution finishes: no listener is ever created
  let made = 0
  const early = createImWebhookHost({
    createListener: () => { made += 1; return {async start() { return {port: 1} }, async close() {}} },
  })
  const p = early.startChannel({id: 'early', secret: SECRET})
  assert.equal(await early.stopChannel('early'), true)
  await assert.rejects(p, {code: 'channel_stopped'})
  assert.equal(made, 0)
})

test('non-loopback bind hosts are rejected fail-closed', async () => {
  const {factory, made} = fakeListenerFactory()
  const host = createImWebhookHost({createListener: factory})
  for (const bad of ['0.0.0.0', '::', '192.168.1.5', 'example.com', '', '127.0.0.1 ']) {
    await assert.rejects(host.startChannel({id: 'x', host: bad, secret: SECRET}), {code: 'non_loopback'})
  }
  assert.equal(made.length, 0)
  assert.deepEqual(host.listChannels(), [])
})

test('invalid channel id, platform, path, port and missing secret fail closed', async () => {
  const {factory, made} = fakeListenerFactory()
  const host = createImWebhookHost({createListener: factory, secrets: {async get() { return null }}})
  for (const id of [undefined, '', 'Bad', '../x', '__proto__', 'a'.repeat(40), 'has space', 42]) {
    await assert.rejects(host.startChannel({id, secret: SECRET}), {code: 'bad_channel_id'})
  }
  await assert.rejects(host.startChannel({id: 'ok', platform: 'telegram', secret: SECRET}), {code: 'bad_platform'})
  await assert.rejects(host.startChannel({id: 'ok', path: 'no-slash', secret: SECRET}), {code: 'bad_path'})
  await assert.rejects(host.startChannel({id: 'ok', path: '/a/../b', secret: SECRET}), {code: 'bad_path'})
  await assert.rejects(host.startChannel({id: 'ok', port: 70000, secret: SECRET}), {code: 'bad_port'})
  await assert.rejects(host.startChannel({id: 'ok'}), {code: 'missing_secret'})
  await assert.rejects(host.startChannel({id: 'ok', secret: ''}), {code: 'missing_secret'})
  await assert.rejects(host.startChannel({id: 'ok', secret: 'a\nb'}), {code: 'missing_secret'})
  await assert.rejects(host.startChannel({id: 'ok', secretKey: 'absent'}), {code: 'missing_secret'})
  await assert.rejects(host.stopChannel('BAD!'), {code: 'bad_channel_id'})
  assert.equal(made.length, 0)
  assert.equal(host.listChannels()[0].status, 'error')
  assert.equal(host.listChannels()[0].error, 'missing_secret')

  const noVault = createImWebhookHost({createListener: factory})
  await assert.rejects(noVault.startChannel({id: 'ok', secretKey: 'slack'}), {code: 'missing_secret'})
})

test('secret resolved from vault never appears in status or errors', async () => {
  const seen = []
  const secrets = {
    async get(key) {
      if (key === 'boom') throw new Error('vault exploded: ' + SECRET)
      return {kind: 'bearer', token: SECRET}
    },
  }
  const host = createImWebhookHost({
    secrets,
    createListener: opts => {
      seen.push(opts.secret)
      return {
        async start() {
          if (opts.id === 'failing') throw Object.assign(new Error('listen failed with ' + opts.secret), {stack: opts.secret})
          return {host: '127.0.0.1', port: 5555}
        },
        async close() {},
      }
    },
  })
  await host.startChannel({id: 'vaulted', platform: 'slack', secretKey: 'slack'})
  assert.deepEqual(seen, [SECRET])

  const errs = []
  try { await host.startChannel({id: 'failing', secretKey: 'slack'}) } catch (e) { errs.push(e) }
  try { await host.startChannel({id: 'vaultfail', secretKey: 'boom'}) } catch (e) { errs.push(e) }
  assert.equal(errs.length, 2)
  assert.equal(errs[0].code, 'listen_failed')
  assert.equal(errs[1].code, 'secret_unavailable')
  for (const e of errs) {
    assert.ok(!String(e.message).includes(SECRET))
    assert.ok(!String(e.stack).includes(SECRET))
    assert.equal(e.cause, undefined)
  }
  const dump = JSON.stringify(host.listChannels())
  assert.ok(!dump.includes(SECRET))
  assert.ok(!dump.includes('SUPERSECRET'))
  assert.ok(!/secret/i.test(Object.keys(host.listChannels()[0]).join(',')))
  await host.stopAll()
})

test('verified inbound events are enqueued and drained in FIFO order', async () => {
  const {factory, made} = fakeListenerFactory()
  let t = 100
  const host = createImWebhookHost({createListener: factory, now: () => t})
  await host.startChannel({id: 'a', secret: SECRET})
  await host.startChannel({id: 'b', platform: 'slack', secret: SECRET})
  const [la, lb] = made

  la.opts.onTask(task('e1'))
  t = 200
  lb.opts.onTask(task('e2'))
  la.opts.onTask({...task('e3'), secret: SECRET, authorization: 'Bearer x', signature: 'sig'})
  assert.equal(host.queueSize(), 3)

  const first = host.drainQueue(2)
  assert.deepEqual(first.map(e => e.id), ['e1', 'e2'])
  assert.deepEqual(first.map(e => e.channelId), ['a', 'b'])
  assert.equal(first[1].platform, 'slack')
  assert.equal(host.queueSize(), 1)
  const rest = host.drainQueue()
  assert.deepEqual(rest.map(e => e.id), ['e3'])
  assert.ok(!JSON.stringify(rest).includes(SECRET))
  assert.ok(!('authorization' in rest[0]) && !('signature' in rest[0]))
  assert.deepEqual(host.drainQueue(), [])
  assert.equal(host.queueSize(), 0)
  assert.throws(() => host.drainQueue(-1), {code: 'bad_args'})

  const a = host.listChannels().find(c => c.id === 'a')
  assert.equal(a.receivedCount, 2)
  assert.equal(a.lastEventAt, 200)
  await host.stopAll()
})

test('maxQueue overflow drops oldest and tracks droppedCount', async () => {
  const {factory, made} = fakeListenerFactory()
  const host = createImWebhookHost({createListener: factory, maxQueue: 3})
  await host.startChannel({id: 'a', secret: SECRET})
  await host.startChannel({id: 'b', secret: SECRET})
  const [la, lb] = made
  la.opts.onTask(task('1'))
  la.opts.onTask(task('2'))
  lb.opts.onTask(task('3'))
  lb.opts.onTask(task('4'))
  lb.opts.onTask(task('5'))
  assert.equal(host.queueSize(), 3)
  const byId = Object.fromEntries(host.listChannels().map(c => [c.id, c]))
  assert.equal(byId.a.droppedCount, 2)
  assert.equal(byId.b.droppedCount, 0)
  assert.equal(byId.a.receivedCount + byId.b.receivedCount, 5)
  assert.deepEqual(host.drainQueue(10).map(e => e.id), ['3', '4', '5'])
  await host.stopAll()
})

test('maxQueue overflow with reject policy refuses new events honestly', async () => {
  const {factory, made} = fakeListenerFactory()
  const host = createImWebhookHost({createListener: factory, maxQueue: 2, overflow: 'reject'})
  await host.startChannel({id: 'a', secret: SECRET})
  const [la] = made
  la.opts.onTask(task('1'))
  la.opts.onTask(task('2'))
  assert.throws(() => la.opts.onTask(task('3')), {code: 'queue_full'})
  assert.equal(host.listChannels()[0].droppedCount, 1)
  assert.deepEqual(host.drainQueue().map(e => e.id), ['1', '2'])
  assert.throws(() => createImWebhookHost({maxQueue: 0}), {code: 'bad_args'})
  assert.throws(() => createImWebhookHost({overflow: 'whatever'}), {code: 'bad_args'})
  await host.stopAll()
})

function post(port, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({host: '127.0.0.1', port, path, method: 'POST', headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      ...headers,
    }}, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({status: res.statusCode, body: Buffer.concat(chunks).toString('utf8')}))
    })
    req.setTimeout(5000, () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(body)
  })
}

test('real loopback HTTP smoke check via im-webhook.mjs', async t => {
  const host = createImWebhookHost()
  t.after(() => host.stopAll())
  const status = await host.startChannel({id: 'smoke', platform: 'custom', secret: SECRET, path: '/hooks/smoke'})
  assert.equal(status.host, '127.0.0.1')
  assert.ok(status.port > 0)

  const body = JSON.stringify({id: 'evt-1', text: 'run the build', sender: 'alice'})
  const sig = createHmac('sha256', SECRET).update(body).digest('hex')

  const ok = await post(status.port, '/hooks/smoke', body, {'x-signature': sig})
  assert.equal(ok.status, 200)
  assert.ok(!ok.body.includes(SECRET) && !ok.body.includes(sig))

  const bad = await post(status.port, '/hooks/smoke', JSON.stringify({id: 'evt-2', text: 'x'}), {'x-signature': sig})
  assert.equal(bad.status, 401)
  assert.ok(!bad.body.includes(SECRET) && !bad.body.includes(sig))

  const wrongPath = await post(status.port, '/other', body, {'x-signature': sig})
  assert.equal(wrongPath.status, 404)

  assert.equal(host.queueSize(), 1)
  const [evt] = host.drainQueue()
  assert.equal(evt.id, 'evt-1')
  assert.equal(evt.text, 'run the build')
  assert.equal(evt.sender, 'alice')
  assert.equal(evt.channelId, 'smoke')
  assert.ok(!JSON.stringify(evt).includes(SECRET))
  assert.equal(host.listChannels()[0].receivedCount, 1)

  assert.equal(await host.stopChannel('smoke'), true)
  await assert.rejects(post(status.port, '/hooks/smoke', body, {'x-signature': sig}))
})
