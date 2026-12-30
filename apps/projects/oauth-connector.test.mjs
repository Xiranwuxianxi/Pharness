import test, {beforeEach} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {Server} from 'node:http'
import {createConnectorSecrets} from './connector-secrets.mjs'
import {createOauthConnectorManager} from './oauth-connector.mjs'

const config = {
  slug: 'demo', clientId: 'public-client',
  authorizeUrl: 'https://auth.example/authorize',
  tokenUrl: 'https://auth.example/token',
  revokeUrl: 'https://auth.example/revoke',
  scopes: ['read', 'write'], resource: 'https://service.example/api',
}
const tokens = {
  access_token: 'private-access', refresh_token: 'private-refresh',
  expires_in: 120, scope: 'read',
}

// Keep the real PKCE listener and handler available even in network-denied CI.
const listeners = new Map()
beforeEach(t => {
  const listen = Server.prototype.listen
  t.mock.method(Server.prototype, 'listen', function (...args) {
    this.once('listening', () => listeners.set(this.address().port, this))
    return listen.apply(this, args)
  })
  t.after(() => {
    for (const server of listeners.values()) assert.equal(server.listening, false)
    listeners.clear()
  })
})

async function callback(url, fields = {code: 'private-code'}) {
  const params = new URL(url).searchParams
  const target = new URL(params.get('redirect_uri'))
  target.search = new URLSearchParams({state: params.get('state'), ...fields})
  const server = listeners.get(Number(target.port))
  if (!server?.listening) throw Error('listener_closed')
  try {
    const response = await fetch(target)
    await response.text()
    return response.status
  } catch (err) {
    if (err.cause?.code !== 'EACCES') throw err
    let status
    server.emit('request', {method: 'GET', url: target.pathname + target.search}, {
      writeHead(code) { status = code },
      end() {},
    })
    return status
  }
}

function fixture(options = {}) {
  let time = 1000
  const now = () => time
  // Opaque handles stand in for the desktop encrypt/decrypt functions.
  const encrypted = []
  let stored
  const vault = createConnectorSecrets({
    encrypt: text => String(encrypted.push(text)),
    decrypt: handle => encrypted[Number(handle) - 1],
    load: () => stored, save: data => { stored = data }, now,
  })
  const meta = new Map()
  const urls = []
  const requests = []
  const manager = createOauthConnectorManager({
    connectorSecrets: vault, metaStore: meta, now,
    guard: host => ['auth.example', 'service.example'].includes(host),
    callbackTimeoutMs: 3000,
    async openExternal(url) {
      urls.push(url)
      await callback(url)
    },
    async fetchImpl(url, init) {
      requests.push({url, init, params: Object.fromEntries(new URLSearchParams(init.body))})
      return Response.json(tokens)
    },
    ...options,
  })
  return {manager, meta, vault, urls, requests, advance: ms => { time += ms }, stored: () => stored}
}

test('login binds S256 to the loopback redirect, persists only config outside the vault', async () => {
  const {manager, meta, vault, urls, requests, stored} = fixture()
  const status = await manager.login({...config, scopes: 'read write read'})
  const expected = {
    slug: 'demo', kind: 'oauth', configured: true, expiresAt: 121000, expired: false, scope: 'read',
  }
  assert.deepEqual(status, expected)
  assert.deepEqual(await manager.status('demo'), expected)
  const {slug, ...metadata} = config
  assert.deepEqual(meta.get(slug), metadata)
  assert.doesNotMatch(JSON.stringify(stored()), /private-/)
  const auth = new URL(urls[0]).searchParams
  assert.equal(auth.get('response_type'), 'code')
  assert.equal(auth.get('client_id'), config.clientId)
  assert.equal(auth.get('scope'), 'read write')
  assert.equal(auth.get('resource'), config.resource)
  assert.equal(auth.get('code_challenge_method'), 'S256')
  assert.ok(auth.get('state'))
  assert.match(auth.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  const [{url, init, params}] = requests
  assert.equal(url, config.tokenUrl)
  assert.equal(init.redirect, 'manual')
  assert.equal(params.grant_type, 'authorization_code')
  assert.equal(params.code, 'private-code')
  assert.equal(params.redirect_uri, auth.get('redirect_uri'))
  assert.equal(params.resource, config.resource)
  assert.equal(createHash('sha256').update(params.code_verifier).digest('base64url'), auth.get('code_challenge'))
  assert.deepEqual(await vault.get(slug), {
    kind: 'oauth', accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
    expiresAt: 121000, scope: 'read',
  })
  await vault.setBearer('other', 'private-bearer')
  assert.equal(await manager.resolveAccessToken('other'), 'private-bearer')
  assert.equal(await manager.resolveAccessToken(slug), tokens.access_token)
  assert.equal(requests.length, 1)
  assert.deepEqual(await manager.listStatuses(['other', slug, 'missing']), [
    {slug: 'other', configured: true, kind: 'bearer', scope: null, expired: false, expiresAt: null},
    expected,
    {slug: 'missing', configured: false, kind: null, scope: null, expired: false, expiresAt: null},
  ])
})

test('invalid slugs, scopes and blocked endpoints never open the browser', async () => {
  const {manager, urls} = fixture()
  for (const invalid of [{slug: '../a'}, {slug: 'constructor'}, {scopes: ['a b']}, {clientId: ''}]) {
    await assert.rejects(manager.login({...config, ...invalid}), {code: 'bad_args'})
  }
  for (const key of ['authorizeUrl', 'tokenUrl', 'revokeUrl', 'resource']) {
    await assert.rejects(manager.login({...config, [key]: 'https://blocked.example/'}), {code: 'oauth_blocked'})
    await assert.rejects(manager.login({...config, [key]: config[key] + '?client_secret=private'}), {code: 'oauth_blocked'})
  }
  assert.deepEqual(urls, [])
})

test('browser failures close the listener and replace sensitive exception details', async () => {
  let target
  const {manager} = fixture({openExternal(url) {
    target = new URL(url).searchParams.get('redirect_uri')
    throw Error('private-browser ' + url)
  }})
  await assert.rejects(manager.login(config), {code: 'browser_open_failed', message: 'browser_open_failed'})
  assert.equal(listeners.get(Number(new URL(target).port)).listening, false)
  assert.equal(manager.cancelLogin('demo'), false)
})

test('cancelLogin, external abort, and disconnect stop a pending login', async () => {
  for (const action of ['cancel', 'abort', 'disconnect']) {
    const opened = Promise.withResolvers()
    const {manager, requests} = fixture({openExternal: opened.resolve})
    const controller = new AbortController()
    const login = manager.login({...config, signal: controller.signal})
    const rejected = assert.rejects(login, {code: 'aborted', message: 'aborted'})
    const url = await opened.promise
    if (action === 'cancel') assert.equal(manager.cancelLogin('demo'), true)
    if (action === 'abort') controller.abort(Error('private-reason'))
    if (action === 'disconnect') await manager.disconnect('demo')
    await rejected
    await assert.rejects(callback(url), {message: 'listener_closed'})
    assert.equal(requests.length, 0)
  }
})

test('timeout and provider errors expose only safe codes', async () => {
  const timeout = fixture({openExternal: null, callbackTimeoutMs: 60})
  await assert.rejects(timeout.manager.login(config), {code: 'oauth_timeout'})
  const denied = fixture({openExternal: url => callback(url, {error: 'access_denied'})})
  await assert.rejects(denied.manager.login(config), {code: 'oauth_denied'})
  const failure = fixture({fetchImpl: () => Response.json({error: 'private-code'}, {status: 400})})
  await assert.rejects(failure.manager.login(config), err => {
    assert.equal(err.code, 'oauth_failed')
    assert.doesNotMatch(err.stack + JSON.stringify(err), /private-/)
    return true
  })
})

test('wrong state is ignored and a code echoed as public scope is rejected', async () => {
  let wrongStatus
  const {manager, meta, vault} = fixture({
    async openExternal(url) {
      wrongStatus = await callback(url, {code: 'wrong', state: 'wrong'})
      await callback(url)
    },
    fetchImpl: () => Response.json({...tokens, scope: 'read private-code'}),
  })
  await assert.rejects(manager.login(config), {code: 'oauth_bad_response'})
  assert.equal(wrongStatus, 400)
  assert.equal(await vault.get('demo'), null)
  assert.equal(meta.size, 0)
})

test('cancelLogin interrupts an unresolved endpoint guard', async () => {
  const {manager} = fixture({guard: () => new Promise(() => {})})
  const pending = manager.login(config)
  manager.cancelLogin('demo')
  await assert.rejects(pending, {code: 'aborted'})
})

test('concurrent refresh shares one request, retains omitted fields and rotates refresh tokens', async () => {
  const calls = []
  const {manager, vault, advance} = fixture({
    metaStore: null,
    fetchImpl(url, init) {
      const params = new URLSearchParams(init.body)
      if (params.get('grant_type') === 'authorization_code') return Response.json(tokens)
      calls.push(Object.fromEntries(params))
      return Response.json({
        access_token: 'new-' + calls.length, expires_in: 120,
        refresh_token: calls.length === 2 ? 'rotated' : undefined,
      })
    },
  })
  await manager.login(config)
  advance(59999)
  assert.equal(await manager.resolveAccessToken('demo'), tokens.access_token)
  advance(1)
  const results = await Promise.all(Array.from({length: 12}, () => manager.resolveAccessToken('demo')))
  assert.deepEqual(results, Array(12).fill('new-1'))
  assert.deepEqual(calls, [{
    grant_type: 'refresh_token', refresh_token: tokens.refresh_token,
    client_id: config.clientId, resource: config.resource,
  }])
  assert.deepEqual(await vault.get('demo'), {
    kind: 'oauth', accessToken: 'new-1', refreshToken: tokens.refresh_token, scope: 'read', expiresAt: 181000,
  })
  advance(60000)
  assert.equal(await manager.resolveAccessToken('demo'), 'new-2')
  assert.equal((await vault.get('demo')).refreshToken, 'rotated')
  advance(60000)
  await manager.resolveAccessToken('demo')
  assert.equal(calls[2].refresh_token, 'rotated')
})

test('a single cancelled waiter does not abort another caller or resurrect a disconnected login', async () => {
  const start = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const {manager, vault, meta} = fixture({
    async fetchImpl() {
      start.resolve()
      await finish.promise
      return Response.json(tokens)
    },
  })
  await vault.setOauth('demo', {accessToken: 'old', refreshToken: 'refresh', expiresAt: 1})
  meta.set('demo', config)
  const controller = new AbortController()
  const first = manager.resolveAccessToken('demo', {signal: controller.signal})
  const second = manager.resolveAccessToken('demo')
  await start.promise
  controller.abort()
  await assert.rejects(first, {code: 'aborted'})
  const rejected = assert.rejects(second, {code: 'aborted'})
  await manager.disconnect('demo', {revokeRemote: false})
  finish.resolve()
  await rejected
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(await vault.get('demo'), null)
  assert.equal(meta.has('demo'), false)
})

test('disconnect revokes the preferred credential and clears local stores despite network failure', async () => {
  for (const refreshToken of ['private-refresh', null]) {
    let request
    const {manager, vault, meta} = fixture({fetchImpl(url, init) {
      request = {url, redirect: init.redirect, ...Object.fromEntries(new URLSearchParams(init.body))}
      throw Error('network ' + init.body)
    }})
    await vault.setOauth('demo', {accessToken: 'private-access', refreshToken})
    meta.set('demo', config)
    assert.deepEqual(await manager.disconnect('demo'), {slug: 'demo', configured: false})
    assert.deepEqual(request, {
      url: config.revokeUrl, redirect: 'manual', client_id: config.clientId,
      token: refreshToken || 'private-access', token_type_hint: refreshToken ? 'refresh_token' : 'access_token',
    })
    assert.equal(await vault.get('demo'), null)
    assert.equal(meta.has('demo'), false)
  }
})

test('metadata persistence failure restores an existing bearer credential', async () => {
  let writes = 0
  const {manager, vault} = fixture({
    metaStore: {
      async get() { return null },
      async set() { writes++; throw Error('private-storage') },
      async delete() {},
      async list() { return [] },
    },
  })
  await vault.setBearer('demo', 'old-bearer')
  await assert.rejects(manager.login(config), {message: 'oauth_failed'})
  assert.equal(writes, 1)
  assert.equal(await manager.resolveAccessToken('demo'), 'old-bearer')
})

const REMOTE_RESOURCE = 'https://service.example/mcp'
const REMOTE_META = 'https://service.example/.well-known/oauth-protected-resource'
const REMOTE_AS = 'https://auth.example/.well-known/oauth-authorization-server'

function remoteFetch(overrides = {}, calls = []) {
  return async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const target = String(url)
    const params = method === 'GET' || !init.body ? {} : Object.fromEntries(new URLSearchParams(init.body))
    calls.push({url: target, method, init, text: init.body, params})
    const override = overrides[method + ' ' + target]
    if (override) return override({url: target, method, init})
    if (method === 'POST' && target === REMOTE_RESOURCE) {
      return new Response(null, {
        status: 401,
        headers: {'WWW-Authenticate': 'Bearer resource_metadata="' + REMOTE_META + '"'},
      })
    }
    if (method === 'GET' && target === REMOTE_META) {
      return Response.json({
        resource: REMOTE_RESOURCE, authorization_servers: ['https://auth.example'],
        scopes_supported: ['read', 'write'],
      })
    }
    if (method === 'GET' && target === REMOTE_AS) {
      return Response.json({
        issuer: 'https://auth.example',
        authorization_endpoint: 'https://auth.example/authorize',
        token_endpoint: 'https://auth.example/token',
        registration_endpoint: 'https://auth.example/register',
        revocation_endpoint: 'https://auth.example/revoke',
        code_challenge_methods_supported: ['S256'],
      })
    }
    if (method === 'POST' && target === 'https://auth.example/register') {
      return Response.json({client_id: 'dynamic-client', token_endpoint_auth_method: 'none'})
    }
    if (method === 'POST' && target === 'https://auth.example/token') {
      const params = new URLSearchParams(init.body)
      if (params.get('grant_type') === 'refresh_token') {
        return Response.json({access_token: 'refreshed-access', expires_in: 120})
      }
      return Response.json(tokens)
    }
    return new Response(null, {status: 404})
  }
}

test('loginRemote discovers, registers, logs in, and stores the same metadata shape', async () => {
  const calls = []
  const {manager, meta, vault, urls, stored} = fixture({fetchImpl: remoteFetch({}, calls)})
  const status = await manager.loginRemote({
    slug: 'remote', resource: REMOTE_RESOURCE, clientName: 'My MCP',
  })
  const expected = {
    slug: 'remote', kind: 'oauth', configured: true, expiresAt: 121000, expired: false, scope: 'read',
  }
  assert.deepEqual(status, expected)
  assert.deepEqual(await manager.status('remote'), expected)
  assert.deepEqual(meta.get('remote'), {
    authorizeUrl: 'https://auth.example/authorize',
    tokenUrl: 'https://auth.example/token',
    revokeUrl: 'https://auth.example/revoke',
    clientId: 'dynamic-client',
    scopes: ['read', 'write'],
    resource: REMOTE_RESOURCE,
  })
  assert.doesNotMatch(JSON.stringify(stored()), /private-/)
  assert.deepEqual(await vault.get('remote'), {
    kind: 'oauth', accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
    expiresAt: 121000, scope: 'read',
  })
  const auth = new URL(urls[0]).searchParams
  assert.equal(auth.get('client_id'), 'dynamic-client')
  assert.equal(auth.get('scope'), 'read write')
  assert.equal(auth.get('resource'), REMOTE_RESOURCE)
  assert.equal(auth.get('code_challenge_method'), 'S256')
  const register = calls.find(request => request.url === 'https://auth.example/register')
  assert.deepEqual(JSON.parse(register.text), {
    client_name: 'My MCP',
    redirect_uris: [auth.get('redirect_uri')],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  })
  const exchange = calls.find(request => request.url === 'https://auth.example/token')
  assert.equal(exchange.init.redirect, 'manual')
  assert.equal(exchange.params.grant_type, 'authorization_code')
  assert.equal(exchange.params.client_id, 'dynamic-client')
  assert.equal(exchange.params.resource, REMOTE_RESOURCE)
  assert.equal(exchange.params.redirect_uri, auth.get('redirect_uri'))
})

test('loginRemote credentials can be refreshed with the discovered config', async () => {
  const calls = []
  const {manager, vault, advance} = fixture({fetchImpl: remoteFetch({}, calls)})
  await manager.loginRemote({slug: 'remote', resource: REMOTE_RESOURCE})
  advance(60000)
  assert.equal(await manager.resolveAccessToken('remote'), 'refreshed-access')
  const refresh = calls.find(request => request.params.grant_type === 'refresh_token')
  assert.equal(refresh.url, 'https://auth.example/token')
  assert.equal(refresh.params.client_id, 'dynamic-client')
  assert.equal(refresh.params.refresh_token, tokens.refresh_token)
  assert.equal(refresh.params.resource, REMOTE_RESOURCE)
  assert.equal((await vault.get('remote')).accessToken, 'refreshed-access')
})

test('cancelLogin aborts loginRemote during discovery and closes its listener', async () => {
  const started = Promise.withResolvers()
  const {manager} = fixture({fetchImpl: async (url, init = {}) => {
    if (String(url) === REMOTE_RESOURCE) {
      return new Promise((resolve, reject) => {
        started.resolve()
        if (init.signal.aborted) reject(Error('private-abort-reason'))
        else init.signal.addEventListener('abort', () => reject(Error('private-abort-reason')), {once: true})
      })
    }
    return new Response(null, {status: 404})
  }})
  const pending = manager.loginRemote({slug: 'remote', resource: REMOTE_RESOURCE})
  const rejected = assert.rejects(pending, {code: 'aborted', message: 'aborted'})
  await started.promise
  assert.equal(manager.cancelLogin('remote'), true)
  await rejected
  assert.equal(manager.cancelLogin('remote'), false)
})

test('loginRemote exposes oauth_needs_client and never leaks provider text or secrets', async () => {
  const secret = fixture({fetchImpl: remoteFetch({
    ['POST https://auth.example/register']: () => Response.json({
      client_id: 'dynamic-client', client_secret: 'private-secret-value',
      token_endpoint_auth_method: 'client_secret_basic',
    }),
  })})
  await assert.rejects(secret.manager.loginRemote({slug: 'remote', resource: REMOTE_RESOURCE}), err => {
    assert.equal(err.code, 'oauth_needs_client')
    assert.equal(err.message, 'oauth_needs_client')
    assert.doesNotMatch(err.stack + JSON.stringify(err), /private-secret-value/)
    return true
  })
  assert.deepEqual(secret.urls, [])
  assert.equal(secret.meta.has('remote'), false)
  assert.equal(await secret.vault.get('remote'), null)

  const leak = fixture({fetchImpl: remoteFetch({
    ['GET ' + REMOTE_META]: () => new Response('private-server-sentinel', {status: 200}),
  })})
  await assert.rejects(leak.manager.loginRemote({slug: 'remote', resource: REMOTE_RESOURCE}), err => {
    assert.equal(err.code, 'oauth_bad_response')
    assert.doesNotMatch(err.stack + JSON.stringify(err), /private-server-sentinel/)
    return true
  })
  assert.deepEqual(leak.urls, [])
})
