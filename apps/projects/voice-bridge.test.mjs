import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {
  DEFAULT_VOICE_BASE_URL,
  VOICE_STATES,
  validateVoiceBaseUrl,
  probeVoiceServer,
  createVoiceSession,
} from './voice-bridge.mjs'

async function startMockServer(t, handler) {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  })
  return {server, baseUrl, port: address.port}
}

async function getUnusedPort() {
  const server = http.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const {port} = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

function sleep(ms) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

test('validateVoiceBaseUrl accepts canonical loopback http URLs and normalizes trailing slashes', () => {
  assert.equal(validateVoiceBaseUrl(DEFAULT_VOICE_BASE_URL), 'http://127.0.0.1:8765')
  assert.equal(validateVoiceBaseUrl('http://127.0.0.1:8765/'), 'http://127.0.0.1:8765')
  assert.equal(validateVoiceBaseUrl('http://127.0.0.1:8765///'), 'http://127.0.0.1:8765')
  assert.equal(validateVoiceBaseUrl('http://localhost:8765'), 'http://localhost:8765')
  assert.equal(validateVoiceBaseUrl('HTTP://LOCALHOST:8765/voice/'), 'http://localhost:8765/voice')
  assert.equal(validateVoiceBaseUrl('http://localhost'), 'http://localhost')
  assert.equal(validateVoiceBaseUrl('http://[::1]:8765'), 'http://[::1]:8765')
  assert.equal(validateVoiceBaseUrl('http://[::1]:8765/api/'), 'http://[::1]:8765/api')
  assert.equal(validateVoiceBaseUrl('  http://127.0.0.1:9000  '), 'http://127.0.0.1:9000')
})

test('validateVoiceBaseUrl rejects non-loopback hosts, non-http schemes, credentials, queries, hashes, and malformed inputs', () => {
  const rejected = [
    [undefined, 'invalid_voice_url'],
    [null, 'invalid_voice_url'],
    ['', 'invalid_voice_url'],
    ['   ', 'invalid_voice_url'],
    [12345, 'invalid_voice_url'],
    ['not a url', 'invalid_voice_url'],
    ['http://127.0.0.1:8765\n', 'invalid_voice_url'],
    ['http://127.0.0.1:8765\\health', 'invalid_voice_url'],
    ['http://127.0.0.1:0', 'invalid_voice_url'],
    ['https://127.0.0.1:8765', 'voice_url_protocol'],
    ['ws://127.0.0.1:8765', 'voice_url_protocol'],
    ['file:///etc/passwd', 'voice_url_protocol'],
    ['http://user:pass@127.0.0.1:8765', 'voice_url_credentials'],
    ['http://user@127.0.0.1:8765', 'voice_url_credentials'],
    ['http://@127.0.0.1:8765', 'voice_url_credentials'],
    ['http://127.0.0.1:8765?token=1', 'voice_url_query_or_hash'],
    ['http://127.0.0.1:8765?', 'voice_url_query_or_hash'],
    ['http://127.0.0.1:8765#section', 'voice_url_query_or_hash'],
    ['http://127.0.0.1:8765#', 'voice_url_query_or_hash'],
    ['http://example.com:8765', 'voice_url_host'],
    ['http://localhost.localdomain:8765', 'voice_url_host'],
    ['http://localhost.:8765', 'voice_url_host'],
    ['http://10.0.0.1:8765', 'voice_url_host'],
    ['http://192.168.1.20:8765', 'voice_url_host'],
    ['http://0.0.0.0:8765', 'voice_url_host'],
    ['http://127.0.0.2:8765', 'voice_url_host'],
    ['http://[::ffff:127.0.0.1]:8765', 'voice_url_host'],
    ['http://127.1:8765', 'voice_url_host'],
    ['http://2130706433:8765', 'voice_url_host'],
    ['http://0x7f000001:8765', 'voice_url_host'],
    [`http://127.0.0.1:8765/${'a'.repeat(512)}`, 'invalid_voice_url'],
  ]
  for (const [input, expectedCode] of rejected) {
    assert.throws(
      () => validateVoiceBaseUrl(input),
      err => {
        assert.equal(err.code, expectedCode, `Input ${String(input)} expected ${expectedCode}, got ${err.code}`)
        return true
      },
    )
  }
})

test('probeVoiceServer succeeds on healthy JSON /health response', async t => {
  const {baseUrl} = await startMockServer(t, (req, res) => {
    assert.equal(req.url, '/health')
    assert.equal(req.method, 'GET')
    res.writeHead(200, {'Content-Type': 'application/json'})
    res.end(JSON.stringify({ok: true, status: 'ok', version: '1.2.3', features: ['asr', 'tts', '']}))
  })
  const result = await probeVoiceServer({baseUrl, timeoutMs: 1000})
  assert.deepEqual(result, {
    available: true,
    status: 200,
    version: '1.2.3',
    features: ['asr', 'tts'],
    reason: 'ok',
  })
})

test('probeVoiceServer treats explicit unhealthy payload as unavailable', async t => {
  const {baseUrl} = await startMockServer(t, (_req, res) => {
    res.writeHead(200, {'Content-Type': 'application/json'})
    res.end(JSON.stringify({ok: false, version: '0.9.0', features: ['tts']}))
  })
  const result = await probeVoiceServer({baseUrl, timeoutMs: 1000})
  assert.deepEqual(result, {
    available: false,
    status: 200,
    version: '0.9.0',
    features: ['tts'],
    reason: 'unhealthy',
  })
})

test('probeVoiceServer treats explicit ready:false payload as unavailable (not_ready)', async t => {
  let payload = {ok: true, status: 'ok', ready: false, version: '1.0.0', features: ['asr']}
  const {baseUrl} = await startMockServer(t, (_req, res) => {
    res.writeHead(200, {'Content-Type': 'application/json'})
    res.end(JSON.stringify(payload))
  })
  assert.deepEqual(await probeVoiceServer({baseUrl, timeoutMs: 1000}), {
    available: false,
    status: 200,
    version: '1.0.0',
    features: ['asr'],
    reason: 'not_ready',
  })
  // Only an explicit boolean false counts; true, missing, or non-boolean values stay available.
  for (const ready of [true, undefined, 0, 'false', null]) {
    payload = {ok: true, ready, version: '1.0.0'}
    const result = await probeVoiceServer({baseUrl, timeoutMs: 1000})
    assert.equal(result.available, true, `ready=${String(ready)} should stay available`)
    assert.equal(result.reason, 'ok')
  }
})

test('probeVoiceServer handles 404, 500, and invalid JSON cleanly without throwing', async t => {
  let mode = '404'
  const {baseUrl} = await startMockServer(t, (_req, res) => {
    if (mode === '404') {
      res.writeHead(404, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({error: 'missing'}))
    } else if (mode === '500') {
      res.writeHead(500, {'Content-Type': 'text/plain'})
      res.end('boom')
    } else if (mode === 'badjson') {
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end('{not json')
    } else if (mode === 'array') {
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end('[]')
    } else {
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end('')
    }
  })

  assert.deepEqual(await probeVoiceServer({baseUrl}), {
    available: false, status: 404, version: null, features: [], reason: 'not_found',
  })

  mode = '500'
  assert.deepEqual(await probeVoiceServer({baseUrl}), {
    available: false, status: 500, version: null, features: [], reason: 'http_error',
  })

  for (const m of ['badjson', 'array', 'empty']) {
    mode = m
    assert.deepEqual(await probeVoiceServer({baseUrl}), {
      available: false, status: 200, version: null, features: [], reason: 'invalid_json',
    })
  }
})

test('probeVoiceServer refuses redirects without following them', async t => {
  let targetHit = false
  const {baseUrl} = await startMockServer(t, (req, res) => {
    if (req.url === '/health') {
      res.writeHead(302, {Location: '/target'})
      res.end()
      return
    }
    targetHit = true
    res.writeHead(200, {'Content-Type': 'application/json'})
    res.end(JSON.stringify({ok: true}))
  })

  const result = await probeVoiceServer({baseUrl, timeoutMs: 1000})
  assert.equal(targetHit, false)
  assert.deepEqual(result, {
    available: false,
    status: 302,
    version: null,
    features: [],
    reason: 'redirect_refused',
  })
})

test('probeVoiceServer returns unreachable for offline loopback port', async () => {
  const port = await getUnusedPort()
  const started = Date.now()
  const result = await probeVoiceServer({baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 1000})
  assert.ok(Date.now() - started < 5000)
  assert.deepEqual(result, {
    available: false,
    status: null,
    version: null,
    features: [],
    reason: 'unreachable',
  })
})

test('probeVoiceServer times out on slow headers and stalled response bodies', async t => {
  let mode = 'headers'
  const {baseUrl} = await startMockServer(t, (_req, res) => {
    if (mode === 'headers') {
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, {'Content-Type': 'application/json'})
          res.end(JSON.stringify({ok: true}))
        }
      }, 400)
      timer.unref?.()
      return
    }
    res.writeHead(200, {'Content-Type': 'application/json'})
    res.write('{"ok":')
    const timer = setTimeout(() => {
      if (!res.writableEnded) res.end('true}')
    }, 400)
    timer.unref?.()
  })

  const headerStart = Date.now()
  const headerResult = await probeVoiceServer({baseUrl, timeoutMs: 80})
  assert.ok(Date.now() - headerStart < 350)
  assert.deepEqual(headerResult, {
    available: false, status: null, version: null, features: [], reason: 'timeout',
  })

  mode = 'body'
  const bodyStart = Date.now()
  const bodyResult = await probeVoiceServer({baseUrl, timeoutMs: 80})
  assert.ok(Date.now() - bodyStart < 350)
  assert.deepEqual(bodyResult, {
    available: false, status: null, version: null, features: [], reason: 'timeout',
  })
})

test('probeVoiceServer rejects oversized bodies and honors AbortSignal', async t => {
  const {baseUrl} = await startMockServer(t, (_req, res) => {
    res.writeHead(200, {'Content-Type': 'application/json'})
    res.end(JSON.stringify({ok: true, pad: 'x'.repeat(70 * 1024)}))
  })

  const tooLarge = await probeVoiceServer({baseUrl, timeoutMs: 1000})
  assert.equal(tooLarge.available, false)
  assert.equal(tooLarge.reason, 'body_too_large')
  assert.equal(tooLarge.status, 200)

  let called = false
  const aborted = new AbortController()
  aborted.abort()
  const preAborted = await probeVoiceServer({
    baseUrl,
    signal: aborted.signal,
    fetchImpl: async () => { called = true; throw new Error('should not be called') },
  })
  assert.equal(called, false)
  assert.equal(preAborted.reason, 'aborted')

  const invalid = await probeVoiceServer({
    baseUrl: 'https://example.com',
    fetchImpl: async () => { called = true; throw new Error('should not be called') },
  })
  assert.equal(called, false)
  assert.equal(invalid.available, false)
  assert.equal(invalid.reason, 'voice_url_protocol')
})

test('createVoiceSession enforces valid URLs and full lifecycle transitions', async t => {
  assert.deepEqual(VOICE_STATES, ['idle', 'connecting', 'listening', 'speaking', 'stopped', 'error'])
  assert.throws(() => createVoiceSession({baseUrl: 'http://example.com:8765'}), {code: 'voice_url_host'})

  let hits = 0
  const {baseUrl} = await startMockServer(t, (_req, res) => {
    hits += 1
    res.writeHead(200, {'Content-Type': 'application/json'})
    res.end(JSON.stringify({ok: true, version: '2.0.0', features: ['asr']}))
  })

  const session = createVoiceSession({baseUrl, timeoutMs: 1000})
  const initial = session.status()
  assert.equal(initial.state, 'idle')
  assert.equal(initial.available, false)
  assert.equal(initial.baseUrl, baseUrl)
  assert.throws(() => session.transition('speaking'), {code: 'invalid_voice_transition'})
  assert.throws(() => session.transition('bogus'), {code: 'invalid_voice_transition'})

  // Defensive snapshot copy.
  initial.features.push('mutated')
  assert.deepEqual(session.status().features, [])

  // Concurrent start() calls share the same in-flight probe.
  const p1 = session.start()
  assert.equal(session.status().state, 'connecting')
  const p2 = session.start()
  const [s1, s2] = await Promise.all([p1, p2])
  assert.equal(hits, 1)
  assert.equal(s1.state, 'listening')
  assert.equal(s2.state, 'listening')
  assert.equal(s1.available, true)
  assert.equal(s1.version, '2.0.0')
  assert.deepEqual(s1.features, ['asr'])
  assert.equal(s1.sessionId, 'vs-1')

  // Active start() is idempotent.
  const s3 = await session.start()
  assert.equal(hits, 1)
  assert.equal(s3.sessionId, 'vs-1')

  assert.equal(session.transition('speaking', {reason: 'reply'}).state, 'speaking')
  assert.equal(session.transition('listening', {reason: 'turn_done'}).state, 'listening')

  const stopped = session.stop()
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.reason, 'stopped')
  assert.ok(typeof stopped.endedAt === 'number')
  assert.equal(session.stop('second_stop').reason, 'stopped')

  // Restart works cleanly with a fresh session id.
  const restarted = await session.start()
  assert.equal(restarted.state, 'listening')
  assert.equal(restarted.sessionId, 'vs-4')
  assert.equal(hits, 2)
  session.stop()
})

test('createVoiceSession cancel() aborts in-flight start and ignores late response', async t => {
  const {baseUrl} = await startMockServer(t, (_req, res) => {
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({ok: true, version: 'late'}))
      }
    }, 150)
    timer.unref?.()
  })

  const session = createVoiceSession({baseUrl, timeoutMs: 1000})
  const startPromise = session.start()
  assert.equal(session.status().state, 'connecting')

  await sleep(20)
  const cancelled = session.cancel()
  assert.equal(cancelled.state, 'stopped')
  assert.equal(cancelled.reason, 'cancelled')

  const afterStart = await startPromise
  assert.equal(afterStart.state, 'stopped')
  assert.equal(afterStart.reason, 'cancelled')

  await sleep(180)
  assert.equal(session.status().state, 'stopped')
  assert.equal(session.status().version, null)
})

test('createVoiceSession honors pre-aborted and mid-flight AbortSignal', async t => {
  const {baseUrl} = await startMockServer(t, (_req, res) => {
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({ok: true}))
      }
    }, 200)
    timer.unref?.()
  })

  let called = false
  const sessionA = createVoiceSession({
    baseUrl,
    fetchImpl: async () => { called = true; throw new Error('unexpected') },
  })
  const ac1 = new AbortController()
  ac1.abort()
  const preAborted = await sessionA.start({signal: ac1.signal})
  assert.equal(called, false)
  assert.equal(preAborted.state, 'stopped')
  assert.equal(preAborted.reason, 'aborted')

  const sessionB = createVoiceSession({baseUrl, timeoutMs: 1000})
  const ac2 = new AbortController()
  const pending = sessionB.start({signal: ac2.signal})
  assert.equal(sessionB.status().state, 'connecting')
  await sleep(20)
  ac2.abort()
  const abortedMidFlight = await pending
  assert.equal(abortedMidFlight.state, 'stopped')
  assert.equal(abortedMidFlight.reason, 'aborted')
})

test('createVoiceSession transitions to error on timeout, unreachable server, or probe throw', async t => {
  const {baseUrl} = await startMockServer(t, (_req, res) => {
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({ok: true}))
      }
    }, 300)
    timer.unref?.()
  })

  const slowSession = createVoiceSession({baseUrl, timeoutMs: 60})
  const slowStatus = await slowSession.start()
  assert.equal(slowStatus.state, 'error')
  assert.equal(slowStatus.reason, 'timeout')
  assert.equal(slowStatus.error, 'timeout')

  const deadPort = await getUnusedPort()
  const offlineSession = createVoiceSession({baseUrl: `http://127.0.0.1:${deadPort}`, timeoutMs: 500})
  const offlineStatus = await offlineSession.start()
  assert.equal(offlineStatus.state, 'error')
  assert.equal(offlineStatus.reason, 'unreachable')

  const throwingSession = createVoiceSession({
    baseUrl,
    probeImpl: async () => { throw Object.assign(new Error('boom'), {code: 'probe_boom'}) },
  })
  const throwStatus = await throwingSession.start()
  assert.equal(throwStatus.state, 'error')
  assert.equal(throwStatus.reason, 'probe_boom')
})

test('voice-bridge.mjs contains only ASCII text for i18n cleanliness', () => {
  const source = readFileSync(fileURLToPath(new URL('./voice-bridge.mjs', import.meta.url)), 'utf8')
  assert.equal(/[^\x00-\x7f]/.test(source), false)
})
