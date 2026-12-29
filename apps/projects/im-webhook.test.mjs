import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {
  DEFAULT_HOST,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_MAX_EVENTS,
  DEFAULT_MAX_SKEW_SEC,
  DEFAULT_RATE_LIMIT_PER_MIN,
  DEFAULT_TTL_MS,
  createReplayCache,
  createWebhookReceiver,
  readBoundedBody,
  verifyFeishuChallenge,
  verifyHmacSha256,
} from './im-webhook.mjs'

const SECRET = 'webhook-secret-1'
const FEISHU_TOKEN = 'feishu-verify-token'
const NOW_MS = 1_700_000_000_000
const NOW_SEC = Math.floor(NOW_MS / 1000)

function hmacHex(secret, message) {
  return createHmac('sha256', secret).update(message).digest('hex')
}

function githubSig(secret, body) {
  return 'sha256=' + hmacHex(secret, body)
}

function slackSig(secret, timestamp, body) {
  return 'v0=' + hmacHex(secret, 'v0:' + timestamp + ':' + body)
}

function tsBodySig(secret, timestamp, body) {
  return hmacHex(secret, String(timestamp) + ':' + body)
}

async function withReceiver(opts, fn) {
  const tasks = []
  const receiver = createWebhookReceiver({
    now: () => NOW_MS,
    onTask: task => {
      tasks.push(task)
    },
    ...opts,
  })
  const bound = await receiver.start({host: '127.0.0.1', port: 0})
  try {
    await fn({receiver, bound, tasks, url: bound.url})
  } finally {
    await receiver.close()
  }
}

async function post(url, {body, headers = {}, path = '/'} = {}) {
  const res = await fetch(url + path, {
    method: 'POST',
    headers: {'content-type': 'application/json', ...headers},
    body,
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return {status: res.status, json, text}
}

test('exports and defaults stay stable', () => {
  assert.equal(DEFAULT_HOST, '127.0.0.1')
  assert.equal(DEFAULT_MAX_BODY_BYTES, 262144)
  assert.equal(DEFAULT_MAX_EVENTS, 1000)
  assert.equal(DEFAULT_TTL_MS, 300000)
  assert.equal(DEFAULT_RATE_LIMIT_PER_MIN, 60)
  assert.equal(DEFAULT_MAX_SKEW_SEC, 300)
  assert.equal(typeof verifyHmacSha256, 'function')
  assert.equal(typeof verifyFeishuChallenge, 'function')
  assert.equal(typeof readBoundedBody, 'function')
  assert.equal(typeof createReplayCache, 'function')
  assert.equal(typeof createWebhookReceiver, 'function')
})

test('verifyHmacSha256 accepts GitHub, Slack v0, and timestamp+body signatures', () => {
  const body = '{"text":"hello"}'
  assert.equal(verifyHmacSha256({
    secret: SECRET,
    rawBody: body,
    signature: githubSig(SECRET, body),
    prefix: 'sha256=',
  }), true)

  const slack = slackSig(SECRET, NOW_SEC, body)
  assert.equal(verifyHmacSha256({
    secret: SECRET,
    rawBody: body,
    signature: slack,
    prefix: 'v0=',
    timestamp: String(NOW_SEC),
    nowSec: NOW_SEC,
  }), true)

  assert.equal(verifyHmacSha256({
    secret: SECRET,
    rawBody: body,
    signature: tsBodySig(SECRET, NOW_SEC, body),
    timestamp: NOW_SEC,
    nowSec: NOW_SEC,
  }), true)
})

test('verifyHmacSha256 rejects missing signatures, bad signatures, and stale timestamps', () => {
  const body = '{"text":"hello"}'
  assert.equal(verifyHmacSha256({secret: SECRET, rawBody: body, signature: ''}), false)
  assert.equal(verifyHmacSha256({secret: SECRET, rawBody: body}), false)
  assert.equal(verifyHmacSha256({
    secret: SECRET,
    rawBody: body,
    signature: githubSig(SECRET, body + 'x'),
    prefix: 'sha256=',
  }), false)
  assert.equal(verifyHmacSha256({
    secret: SECRET,
    rawBody: body,
    signature: slackSig(SECRET, NOW_SEC - 301, body),
    prefix: 'v0=',
    timestamp: String(NOW_SEC - 301),
    nowSec: NOW_SEC,
    maxSkewSec: 300,
  }), false)
  assert.equal(verifyHmacSha256({
    secret: SECRET,
    rawBody: body,
    signature: slackSig(SECRET, NOW_SEC + 301, body),
    prefix: 'v0=',
    timestamp: String(NOW_SEC + 301),
    nowSec: NOW_SEC,
  }), false)
})

test('verifyFeishuChallenge accepts a matching token and rejects unverified tokens', () => {
  const ok = verifyFeishuChallenge({
    type: 'url_verification',
    token: FEISHU_TOKEN,
    challenge: 'challenge-abc',
  }, FEISHU_TOKEN)
  assert.equal(ok.ok, true)
  assert.equal(ok.challenge, 'challenge-abc')

  const bad = verifyFeishuChallenge({
    type: 'url_verification',
    token: 'wrong-token',
    challenge: 'challenge-abc',
  }, FEISHU_TOKEN)
  assert.equal(bad.ok, false)
  assert.equal(bad.reason, 'bad_token')

  const missing = verifyFeishuChallenge({
    type: 'url_verification',
    challenge: 'challenge-abc',
  }, FEISHU_TOKEN)
  assert.equal(missing.ok, false)

  const noExpected = verifyFeishuChallenge({
    type: 'url_verification',
    token: FEISHU_TOKEN,
    challenge: 'challenge-abc',
  }, '')
  assert.equal(noExpected.ok, false)
})

test('replay cache ignores duplicates and stays bounded by maxEvents and TTL', () => {
  let now = 1000
  const cache = createReplayCache({maxEvents: 2, ttlMs: 50, now: () => now})
  assert.equal(cache.checkAndAdd('a'), 'ok')
  assert.equal(cache.checkAndAdd('a'), 'duplicate')
  assert.equal(cache.checkAndAdd('b'), 'ok')
  assert.equal(cache.checkAndAdd('c'), 'ok')
  assert.equal(cache.size() <= 2, true)
  now = 1100
  assert.equal(cache.has('c'), false)
})

test('HTTP valid HMAC is accepted and normalized into a task event', async () => {
  await withReceiver({
    handlers: {generic: {secret: SECRET, prefix: 'sha256='}},
  }, async ({url, tasks}) => {
    const body = JSON.stringify({id: 'evt-1', sender: 'alice', channel: 'ops', text: 'deploy now'})
    const res = await post(url, {
      body,
      headers: {'x-signature': githubSig(SECRET, body), 'x-event-id': 'evt-1'},
    })
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(tasks.length, 1)
    assert.deepEqual(tasks[0], {
      id: 'evt-1',
      provider: 'generic',
      sender: 'alice',
      channel: 'ops',
      text: 'deploy now',
      receivedAt: NOW_MS,
    })
  })
})

test('HTTP invalid signature is rejected without echoing secrets or signatures', async () => {
  await withReceiver({
    handlers: {generic: {secret: SECRET, prefix: 'sha256='}},
  }, async ({url, tasks}) => {
    const body = JSON.stringify({id: 'evt-bad', text: 'nope'})
    const badSig = githubSig('other-secret', body)
    const res = await post(url, {
      body,
      headers: {'x-signature': badSig},
    })
    assert.equal(res.status, 401)
    assert.equal(res.json.error, 'bad_signature')
    assert.equal(tasks.length, 0)
    assert.equal(res.text.includes(SECRET), false)
    assert.equal(res.text.includes(badSig), false)
    assert.equal(res.text.toLowerCase().includes('stack'), false)
  })
})

test('HTTP missing signature is rejected', async () => {
  await withReceiver({
    handlers: {generic: {secret: SECRET, prefix: 'sha256='}},
  }, async ({url, tasks}) => {
    const body = JSON.stringify({id: 'evt-miss', text: 'nope'})
    const res = await post(url, {body})
    assert.equal(res.status, 401)
    assert.equal(res.json.error, 'missing_signature')
    assert.equal(tasks.length, 0)
  })
})

test('HTTP stale timestamp is rejected', async () => {
  await withReceiver({
    handlers: {generic: {secret: SECRET, prefix: 'v0='}},
  }, async ({url, tasks}) => {
    const body = JSON.stringify({id: 'evt-stale', text: 'late'})
    const ts = String(NOW_SEC - 400)
    const res = await post(url, {
      body,
      headers: {
        'x-signature': slackSig(SECRET, ts, body),
        'x-request-timestamp': ts,
      },
    })
    assert.equal(res.status, 401)
    assert.equal(res.json.error, 'stale_timestamp')
    assert.equal(tasks.length, 0)
  })
})

test('HTTP duplicate event deliveries are ignored', async () => {
  await withReceiver({
    handlers: {generic: {secret: SECRET, prefix: 'sha256='}},
  }, async ({url, tasks, receiver}) => {
    const body = JSON.stringify({id: 'evt-dup', sender: 'bob', channel: 'dev', text: 'ping'})
    const headers = {'x-signature': githubSig(SECRET, body), 'x-event-id': 'evt-dup'}
    const first = await post(url, {body, headers})
    const second = await post(url, {body, headers})
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.equal(second.json.duplicate, true)
    assert.equal(tasks.length, 1)
    assert.equal(receiver.stats().duplicates, 1)
  })
})

test('HTTP oversized body is rejected with 413', async () => {
  await withReceiver({
    handlers: {generic: {secret: SECRET, prefix: 'sha256='}},
    maxBodyBytes: 64,
  }, async ({url, tasks}) => {
    const body = '{"text":"' + 'x'.repeat(80) + '"}'
    const res = await post(url, {
      body,
      headers: {'x-signature': githubSig(SECRET, body)},
    })
    assert.equal(res.status, 413)
    assert.equal(res.json.error, 'payload_too_large')
    assert.equal(tasks.length, 0)
  })
})

test('HTTP Feishu challenge handshake echoes challenge only after token verification', async () => {
  await withReceiver({
    handlers: {feishu: {token: FEISHU_TOKEN, secret: SECRET}},
  }, async ({url, tasks}) => {
    const good = JSON.stringify({
      type: 'url_verification',
      token: FEISHU_TOKEN,
      challenge: 'feishu-challenge-1',
    })
    const ok = await post(url, {body: good, path: '/feishu'})
    assert.equal(ok.status, 200)
    assert.equal(ok.json.challenge, 'feishu-challenge-1')
    assert.equal(tasks.length, 0)

    const bad = JSON.stringify({
      type: 'url_verification',
      token: 'forged-token',
      challenge: 'feishu-challenge-1',
    })
    const denied = await post(url, {body: bad, path: '/feishu'})
    assert.equal(denied.status, 401)
    assert.equal(denied.json.error, 'bad_token')
    assert.equal(denied.text.includes(FEISHU_TOKEN), false)
    assert.equal(denied.json.challenge, undefined)
  })
})

test('HTTP rate limiting returns 429 after the per-minute budget', async () => {
  await withReceiver({
    handlers: {generic: {secret: SECRET, prefix: 'sha256='}},
    rateLimitPerMin: 2,
  }, async ({url, tasks}) => {
    for (let i = 1; i <= 2; i++) {
      const body = JSON.stringify({id: 'evt-rl-' + i, text: 'n' + i})
      const res = await post(url, {
        body,
        headers: {'x-signature': githubSig(SECRET, body), 'x-event-id': 'evt-rl-' + i},
      })
      assert.equal(res.status, 200)
    }
    const body = JSON.stringify({id: 'evt-rl-3', text: 'n3'})
    const limited = await post(url, {
      body,
      headers: {'x-signature': githubSig(SECRET, body), 'x-event-id': 'evt-rl-3'},
    })
    assert.equal(limited.status, 429)
    assert.equal(limited.json.error, 'rate_limited')
    assert.equal(tasks.length, 2)
  })
})

test('start rejects non-loopback bind by default and allows it only with allowNonLoopback', async () => {
  const receiver = createWebhookReceiver({
    handlers: {generic: {secret: SECRET}},
    onTask() {},
  })
  await assert.rejects(() => receiver.start({host: '0.0.0.0', port: 0}), err => err.code === 'non_loopback')
  await assert.rejects(() => receiver.start({host: '::', port: 0}), err => err.code === 'non_loopback')
  const bound = await receiver.start({host: '127.0.0.1', port: 0})
  assert.equal(bound.host, '127.0.0.1')
  await receiver.close()

  const open = createWebhookReceiver({
    handlers: {generic: {secret: SECRET}},
    onTask() {},
  })
  const wide = await open.start({host: '0.0.0.0', port: 0, allowNonLoopback: true})
  assert.equal(typeof wide.port, 'number')
  await open.close()
})

test('Slack v0 HTTP delivery is accepted inside the replay window', async () => {
  await withReceiver({
    handlers: {slack: {secret: SECRET, prefix: 'v0='}},
  }, async ({url, tasks}) => {
    const body = JSON.stringify({
      event_id: 'EvSlack1',
      event: {user: 'U1', channel: 'C1', text: 'hello slack'},
    })
    const res = await post(url, {
      path: '/slack',
      body,
      headers: {
        'x-slack-signature': slackSig(SECRET, NOW_SEC, body),
        'x-slack-request-timestamp': String(NOW_SEC),
      },
    })
    assert.equal(res.status, 200)
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].provider, 'slack')
    assert.equal(tasks[0].id, 'EvSlack1')
    assert.equal(tasks[0].sender, 'U1')
    assert.equal(tasks[0].channel, 'C1')
    assert.equal(tasks[0].text, 'hello slack')
  })
})

test('module and tests contain English-only ASCII bytes', () => {
  const dir = dirname(fileURLToPath(import.meta.url))
  for (const name of ['im-webhook.mjs', 'im-webhook.test.mjs']) {
    const buf = readFileSync(join(dir, name))
    for (let i = 0; i < buf.length; i++) {
      assert.equal(buf[i] < 128, true, name + ' contains a non-ASCII byte at ' + i)
    }
  }
})
