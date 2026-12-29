import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createFailoverLog, buildHubStatus} from './hub-status.mjs'

const SECRET_MARKERS = [
  'sk-live-SUPERSECRET-value',
  'Bearer abc.def.ghi',
  'plain-password-xyz',
  'oauth-refresh-secret',
  'C:\\Users\\me\\secrets\\key.txt',
  'https://evil.example/steal?token=abc',
  'Error: boom\n    at leak (/tmp/secret.js:1:1)',
]

const FAILOVER_KEYS = ['at', 'exhausted', 'from', 'kind', 'reason', 'to']

function assertNoSecrets(value) {
  const dumped = JSON.stringify(value)
  for (const marker of SECRET_MARKERS) {
    assert.equal(dumped.includes(marker), false, 'leaked marker: ' + marker)
  }
  const walk = (node, path) => {
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, path + '[' + i + ']'))
      return
    }
    if (!node || typeof node !== 'object') return
    for (const [key, child] of Object.entries(node)) {
      assert.equal(
        /token|secret|password|authorization|bearer|api[_-]?key|headers?|cookie|credential|stack/i.test(key),
        false,
        'secret-like key at ' + path + '.' + key,
      )
      walk(child, path + '.' + key)
    }
  }
  walk(value, '$')
}

function switchEvent(overrides = {}) {
  return {
    from: 'seat-a',
    to: 'seat-b',
    kind: 'quota',
    reason: 'Explicit quota exhaustion reported.',
    exhausted: true,
    at: 1000,
    ...overrides,
  }
}

test('createFailoverLog records whitelisted fields only and strips secrets, paths, urls, extra keys', () => {
  const log = createFailoverLog()
  const stored = log.record({
    from: 'alpha',
    to: 'beta',
    kind: 'credits',
    reason: 'Explicit insufficient credits reported.',
    exhausted: true,
    at: 42,
    secret: SECRET_MARKERS[0],
    token: SECRET_MARKERS[0],
    apiKey: SECRET_MARKERS[0],
    password: SECRET_MARKERS[2],
    url: SECRET_MARKERS[5],
    path: SECRET_MARKERS[4],
    error: new Error(SECRET_MARKERS[6]),
    stack: SECRET_MARKERS[6],
    extra: 'should-not-survive',
  })

  assert.deepEqual(Object.keys(stored).sort(), FAILOVER_KEYS)
  assert.deepEqual(stored, {
    from: 'alpha',
    to: 'beta',
    kind: 'credits',
    reason: 'Explicit insufficient credits reported.',
    exhausted: true,
    at: 42,
  })
  assert.equal(Object.isFrozen(stored), true)
  assertNoSecrets(stored)
  assertNoSecrets(log.list())

  const unsafe = log.record({
    from: SECRET_MARKERS[5],
    to: SECRET_MARKERS[4],
    kind: 'quota with spaces',
    reason: SECRET_MARKERS[6],
    exhausted: 'yes',
    at: 'not-a-time',
    error: SECRET_MARKERS[0],
  })
  assert.equal(unsafe.from, '[redacted]')
  assert.equal(unsafe.to, '[redacted]')
  assert.equal(unsafe.kind, 'unknown')
  assert.equal(unsafe.reason, '')
  assert.equal(unsafe.exhausted, false)
  assert.equal(typeof unsafe.at, 'number')
  assert.deepEqual(Object.keys(unsafe).sort(), FAILOVER_KEYS)
  assertNoSecrets(unsafe)

  const keyLike = log.record(switchEvent({from: 'sk-live-abc', to: 'seat-ok'}))
  assert.equal(keyLike.from, '[redacted]')
  assert.equal(keyLike.to, 'seat-ok')
})

test('bounded FIFO cap evicts oldest and list() returns newest-first frozen entries', () => {
  const log = createFailoverLog({maxEntries: 3})
  log.record(switchEvent({from: 'a', to: 'b', at: 1}))
  log.record(switchEvent({from: 'b', to: 'c', at: 2}))
  log.record(switchEvent({from: 'c', to: 'd', at: 3}))
  log.record(switchEvent({from: 'd', to: 'e', at: 4}))

  assert.equal(log.size(), 3)
  const listed = log.list()
  assert.equal(listed.length, 3)
  assert.deepEqual(listed.map(entry => entry.from), ['d', 'c', 'b'])
  assert.deepEqual(listed.map(entry => entry.at), [4, 3, 2])
  for (const entry of listed) {
    assert.equal(Object.isFrozen(entry), true)
    assert.deepEqual(Object.keys(entry).sort(), FAILOVER_KEYS)
  }

  const limited = log.list(2)
  assert.deepEqual(limited.map(entry => entry.from), ['d', 'c'])
  listed.pop()
  assert.equal(log.size(), 3)
  assert.equal(log.list().length, 3)

  const tiny = createFailoverLog({maxEntries: 1})
  tiny.record(switchEvent({from: 'old', at: 1}))
  tiny.record(switchEvent({from: 'new', at: 2}))
  assert.equal(tiny.size(), 1)
  assert.equal(tiny.list()[0].from, 'new')

  const capped = createFailoverLog({maxEntries: 1000})
  for (let i = 0; i < 105; i++) capped.record(switchEvent({from: 's' + i, at: i}))
  assert.equal(capped.size(), 100)
  assert.equal(capped.list(1)[0].from, 's104')
})

test('clear() and size() work accurately', () => {
  const log = createFailoverLog({maxEntries: 5})
  assert.equal(log.size(), 0)
  assert.deepEqual(log.list(), [])

  log.record(switchEvent({at: 1}))
  log.record(switchEvent({at: 2}))
  assert.equal(log.size(), 2)
  assert.equal(Number.isInteger(log.size()), true)

  log.clear()
  assert.equal(log.size(), 0)
  assert.deepEqual(log.list(), [])

  log.record(switchEvent({from: 'after-clear', at: 3}))
  assert.equal(log.size(), 1)
  assert.equal(log.list()[0].from, 'after-clear')
})

test('buildHubStatus handles all deps present, missing deps, and a throwing dependency safely', () => {
  const failoverLog = createFailoverLog()
  failoverLog.record(switchEvent({from: 'primary', to: 'backup', at: 9}))
  failoverLog.record(switchEvent({
    from: 'backup',
    to: null,
    kind: 'rate_limit',
    reason: 'Request rate limited; plan exhaustion is not established.',
    exhausted: false,
    at: 10,
    secret: SECRET_MARKERS[0],
  }))

  const webhookHost = {
    listChannels() {
      return [
        {
          id: 'feishu',
          platform: 'feishu',
          status: 'running',
          host: '127.0.0.1',
          port: 41001,
          path: '/im/feishu',
          receivedCount: 2,
          droppedCount: 0,
          lastEventAt: 8,
          error: null,
          secret: SECRET_MARKERS[0],
          token: SECRET_MARKERS[1],
        },
      ]
    },
    queueSize() {
      return 4
    },
  }
  const presetsCatalog = {
    summary: {
      remoteTotal: 3,
      remoteVerified: 1,
      localTotal: 2,
      localAvailable: 1,
      configuredCount: 2,
      token: SECRET_MARKERS[0],
    },
    remote: [{endpoint: SECRET_MARKERS[5], secret: SECRET_MARKERS[0]}],
  }

  const full = buildHubStatus({webhookHost, presetsCatalog, failoverLog})
  assert.equal(full.webhooks.length, 1)
  assert.equal(full.webhooks[0].id, 'feishu')
  assert.equal(full.webhooks[0].path, '/im/feishu')
  assert.equal(full.webhookQueueSize, 4)
  assert.deepEqual(full.presets, {
    remoteTotal: 3,
    remoteVerified: 1,
    localTotal: 2,
    localAvailable: 1,
    configuredCount: 2,
  })
  assert.equal(full.failoverEvents.length, 2)
  assert.equal(full.failoverEvents[0].from, 'backup')
  assert.equal(full.failoverEvents[0].to, null)
  assert.equal(full.failoverEvents[1].from, 'primary')
  assert.equal(Object.isFrozen(full.failoverEvents[0]), true)
  assertNoSecrets(full)

  const missing = buildHubStatus()
  assert.deepEqual(missing.webhooks, [])
  assert.equal(missing.webhookQueueSize, 0)
  assert.equal(missing.presets, null)
  assert.deepEqual(missing.failoverEvents, [])
  assertNoSecrets(missing)

  const partial = buildHubStatus({failoverLog})
  assert.deepEqual(partial.webhooks, [])
  assert.equal(partial.webhookQueueSize, 0)
  assert.equal(partial.presets, null)
  assert.equal(partial.failoverEvents.length, 2)

  const throwingHost = {
    listChannels() {
      throw new Error(SECRET_MARKERS[6] + ' ' + SECRET_MARKERS[0])
    },
    queueSize() {
      throw new Error(SECRET_MARKERS[0])
    },
  }
  const throwingCatalog = {
    get summary() {
      throw new Error(SECRET_MARKERS[1])
    },
  }
  const throwingLog = {
    list() {
      throw new Error(SECRET_MARKERS[2])
    },
  }

  let crashed = false
  let thrownStatus
  try {
    thrownStatus = buildHubStatus({
      webhookHost: throwingHost,
      presetsCatalog: throwingCatalog,
      failoverLog: throwingLog,
    })
  } catch {
    crashed = true
  }
  assert.equal(crashed, false)
  assert.deepEqual(thrownStatus.webhooks, [])
  assert.equal(thrownStatus.webhookQueueSize, 0)
  assert.equal(thrownStatus.presets, null)
  assert.deepEqual(thrownStatus.failoverEvents, [])
  assertNoSecrets(thrownStatus)

  const mixed = buildHubStatus({
    webhookHost: throwingHost,
    presetsCatalog,
    failoverLog,
  })
  assert.deepEqual(mixed.webhooks, [])
  assert.equal(mixed.webhookQueueSize, 0)
  assert.equal(mixed.presets.remoteTotal, 3)
  assert.equal(mixed.failoverEvents.length, 2)
  assertNoSecrets(mixed)
})
