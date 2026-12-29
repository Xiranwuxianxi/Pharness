import test from 'node:test'
import assert from 'node:assert/strict'
import {createRuntimeBridges} from './runtime-bridges.mjs'

const BEARER_SECRET = 'sk-live-REALSECRET-0123456789abcdef'
const OAUTH_SECRET = 'oauth-access-REALSECRET-zzzz9999'
const MAP_SECRET = 'map-secret-REALSECRET-abcdef12'
const LOOPBACK_SECRET = 'loop-secret-REALSECRET-77889900'
const ALL_SECRETS = [BEARER_SECRET, OAUTH_SECRET, MAP_SECRET, LOOPBACK_SECRET]

function assertNoSecret(text) {
  const haystack = String(text)
  for (const value of ALL_SECRETS) {
    assert.equal(haystack.includes(value), false, 'secret value leaked into text')
  }
}

function jsonResponse(status, payload) {
  const text = JSON.stringify(payload)
  return {
    ok: status >= 200 && status < 300,
    status,
    type: 'basic',
    async text() {
      return text
    },
  }
}

function fetchForHealth(payload, status = 200) {
  return async (url) => {
    assert.match(String(url), /\/health$/)
    return jsonResponse(status, payload)
  }
}

function makeSecrets() {
  const store = {
    openai: {kind: 'bearer', token: BEARER_SECRET},
    github: {kind: 'oauth', accessToken: OAUTH_SECRET},
    maps: MAP_SECRET,
    local: {kind: 'bearer', token: LOOPBACK_SECRET},
  }
  return {
    async get(name) {
      return store[name] ?? null
    },
  }
}

test('voiceStatus() reports honest offline, not_ready, and ready states via fetchImpl', async () => {
  const offline = createRuntimeBridges({
    fetchImpl: async () => {
      throw new Error(`connect failed ${BEARER_SECRET}`)
    },
  })
  const offlineStatus = await offline.voiceStatus()
  assert.deepEqual(offlineStatus, {
    state: 'offline',
    available: false,
    reason: 'unreachable',
    url: 'http://127.0.0.1:8765',
    status: null,
  })
  assertNoSecret(JSON.stringify(offlineStatus))
  offline.close()

  const notReady = createRuntimeBridges({
    fetchImpl: fetchForHealth({ok: true, status: 'ok', ready: false, version: '1.0.0'}),
  })
  const notReadyStatus = await notReady.voiceStatus()
  assert.equal(notReadyStatus.state, 'not_ready')
  assert.equal(notReadyStatus.available, false)
  assert.equal(notReadyStatus.reason, 'not_ready')
  assert.equal(notReadyStatus.status, 200)
  assert.equal(notReadyStatus.url, 'http://127.0.0.1:8765')
  notReady.close()

  const ready = createRuntimeBridges({
    voiceUrl: 'http://127.0.0.1:8765',
    fetchImpl: fetchForHealth({ok: true, status: 'ok', ready: true, version: '1.2.3'}),
  })
  const readyStatus = await ready.voiceStatus()
  assert.deepEqual(readyStatus, {
    state: 'ready',
    available: true,
    reason: 'ok',
    url: 'http://127.0.0.1:8765',
    status: 200,
  })
  ready.close()
})

test('voiceStatus() never throws when the voice URL is invalid or fetchImpl is missing', async () => {
  const invalid = createRuntimeBridges({
    voiceUrl: 'http://example.com:8765',
    fetchImpl: async () => {
      throw new Error('should not probe a non-loopback host')
    },
  })
  const status = await invalid.voiceStatus()
  assert.equal(status.available, false)
  assert.equal(status.state, 'offline')
  assert.equal(typeof status.reason, 'string')
  invalid.close()
})

test('voiceStart() / voiceStop() / close() manage one session and stay idempotent', async () => {
  let hits = 0
  const bridges = createRuntimeBridges({
    fetchImpl: async () => {
      hits += 1
      return jsonResponse(200, {ok: true, status: 'ok', ready: true})
    },
  })

  const started = await bridges.voiceStart()
  assert.equal(started.state, 'listening')
  assert.equal(started.available, true)
  assert.equal(hits, 1)

  const again = await bridges.voiceStart()
  assert.equal(again.state, 'listening')
  assert.equal(hits, 1)

  const stopped = bridges.voiceStop()
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.available, false)
  const stoppedAgain = bridges.voiceStop()
  assert.equal(stoppedAgain.state, 'stopped')

  const restarted = await bridges.voiceStart()
  assert.equal(restarted.state, 'listening')
  assert.equal(hits, 2)

  const closed = bridges.close()
  assert.equal(closed.closed, true)
  bridges.close()
  await assert.rejects(() => bridges.voiceStart(), err => {
    assert.equal(err.code, 'bridges_closed')
    assertNoSecret(err.message)
    return true
  })
})

test('close() stops an in-flight voice start without leaking timers', async () => {
  let release
  const pending = new Promise(resolve => {
    release = resolve
  })
  const bridges = createRuntimeBridges({
    fetchImpl: async (_url, init) => {
      await pending
      if (init?.signal?.aborted) {
        const err = new Error('aborted')
        err.code = 'aborted'
        throw err
      }
      return jsonResponse(200, {ok: true, ready: true})
    },
  })

  const startPromise = bridges.voiceStart()
  bridges.close()
  release()
  const result = await startPromise
  assert.equal(result.state, 'stopped')
  assert.equal(result.available, false)
})

test('prepareOutbound injects placeholders only for allowed HTTPS and loopback requests', async () => {
  const bridges = createRuntimeBridges({secrets: makeSecrets()})

  const httpsOut = await bridges.prepareOutbound({
    url: 'https://api.openai.example/v1/chat',
    headers: {Authorization: 'Bearer {{SECRET:openai}}', 'Content-Type': 'application/json'},
    body: '{"ok":true}',
    allowedSecrets: [{
      name: 'openai',
      origins: ['https://api.openai.example'],
      header: 'Authorization',
      prefix: 'Bearer ',
    }],
  })
  assert.equal(httpsOut.headers.authorization, `Bearer ${BEARER_SECRET}`)
  assert.equal(httpsOut.url, 'https://api.openai.example/v1/chat')
  assert.deepEqual(httpsOut.injected, ['openai'])
  assert.equal(httpsOut.body, '{"ok":true}')

  const oauthOut = await bridges.prepareOutbound({
    url: 'https://api.github.example/repos/a',
    headers: {'X-GitHub-Token': '{{SECRET:github}}'},
    allowedSecrets: {
      github: {origins: ['https://api.github.example'], header: 'X-GitHub-Token', pathPrefix: '/repos'},
    },
  })
  assert.equal(oauthOut.headers['x-github-token'], OAUTH_SECRET)

  const mapOut = await bridges.prepareOutbound({
    url: 'https://maps.example/geo?key={{SECRET:maps}}',
    allowedSecrets: [{name: 'maps', origins: ['https://maps.example']}],
  })
  assert.equal(mapOut.url.includes(MAP_SECRET) || mapOut.url.includes(encodeURIComponent(MAP_SECRET)), true)
  assert.equal(mapOut.url.includes('{{SECRET:maps}}'), false)

  const loopOut = await bridges.prepareOutbound({
    url: 'http://127.0.0.1:9000/v1/run',
    headers: {Authorization: 'Bearer {{SECRET:local}}'},
    body: {ok: true},
    allowedSecrets: [{
      name: 'local',
      origins: ['http://127.0.0.1:9000'],
      header: 'Authorization',
      prefix: 'Bearer ',
    }],
  })
  assert.equal(loopOut.headers.authorization, `Bearer ${LOOPBACK_SECRET}`)
  assert.deepEqual(loopOut.body, {ok: true})

  await assert.rejects(
    () => bridges.prepareOutbound({
      url: 'https://evil.example/v1/chat',
      headers: {Authorization: 'Bearer {{SECRET:openai}}'},
      allowedSecrets: [{
        name: 'openai',
        origins: ['https://api.openai.example'],
        header: 'Authorization',
        prefix: 'Bearer ',
      }],
    }),
    err => {
      assert.equal(err.code, 'secret_origin_denied')
      assertNoSecret(err.message)
      assertNoSecret(err.stack)
      return true
    },
  )

  await assert.rejects(
    () => bridges.prepareOutbound({
      url: 'http://example.com/v1',
      headers: {Authorization: 'Bearer {{SECRET:openai}}'},
      allowedSecrets: [{name: 'openai', origins: ['https://api.openai.example']}],
    }),
    err => {
      assert.equal(err.code, 'secret_origin_denied')
      assertNoSecret(err.message)
      return true
    },
  )

  const scrubbed = bridges.scrubText(
    `https failed Bearer ${BEARER_SECRET}; github=${OAUTH_SECRET}; maps=${MAP_SECRET}; local=${LOOPBACK_SECRET}`,
  )
  assert.equal(scrubbed.includes('[REDACTED]'), true)
  assertNoSecret(scrubbed)

  const status = await bridges.voiceStatus()
  assertNoSecret(JSON.stringify(status))
  bridges.close()
})

test('secrets never appear in voiceStatus() or thrown error messages', async () => {
  const bridges = createRuntimeBridges({
    secrets: makeSecrets(),
    fetchImpl: async () => jsonResponse(200, {ok: true, ready: true, note: BEARER_SECRET}),
  })

  const status = await bridges.voiceStatus()
  assertNoSecret(JSON.stringify(status))
  assert.equal(Object.hasOwn(status, 'token'), false)

  await assert.rejects(
    () => bridges.prepareOutbound({
      url: 'https://api.openai.example/v1',
      headers: {Authorization: `Bearer ${BEARER_SECRET} {{SECRET:missing}}`},
      allowedSecrets: [{name: 'missing', origins: ['https://api.openai.example']}],
    }),
    err => {
      assertNoSecret(err.message)
      assertNoSecret(String(err))
      return true
    },
  )

  await bridges.prepareOutbound({
    url: 'https://api.openai.example/v1',
    headers: {Authorization: 'Bearer {{SECRET:openai}}'},
    allowedSecrets: [{
      name: 'openai',
      origins: ['https://api.openai.example'],
      header: 'Authorization',
      prefix: 'Bearer ',
    }],
  })

  try {
    await bridges.prepareOutbound({
      url: 'not a url',
      headers: {authorization: `Bearer ${BEARER_SECRET}`},
    })
    assert.fail('expected invalid URL to throw')
  } catch (err) {
    assert.equal(err.code, 'secret_url_invalid')
    assertNoSecret(err.message)
  }

  bridges.close()
})
