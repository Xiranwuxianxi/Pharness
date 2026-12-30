import test from 'node:test'
import assert from 'node:assert/strict'
import {discoverAuth, registerClient} from './oauth-discovery.mjs'

const RESOURCE = 'https://mcp.example/mcp'
const ISSUER = 'https://auth.example'
const RESOURCE_META = 'https://mcp.example/.well-known/oauth-protected-resource'
const AS_META = 'https://auth.example/.well-known/oauth-authorization-server'

const protectedData = {
  resource: RESOURCE,
  authorization_servers: [ISSUER],
  scopes_supported: ['read', 'write'],
}
const authData = {
  issuer: ISSUER,
  authorization_endpoint: ISSUER + '/authorize',
  token_endpoint: ISSUER + '/token',
  registration_endpoint: ISSUER + '/register',
  revocation_endpoint: ISSUER + '/revoke',
  code_challenge_methods_supported: ['S256'],
}

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: {'content-type': 'application/json', ...headers},
})

function stub(routes) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const text = String(url)
    let body = null
    if (typeof init.body === 'string') {
      try { body = JSON.parse(init.body) } catch {}
    }
    calls.push({url: text, method, init, body})
    const handler = routes[method + ' ' + text] ?? routes['*']
    if (typeof handler === 'function') return handler({url: text, method, init, body})
    if (handler instanceof Response) return handler
    if (handler !== undefined) return json(handler)
    return new Response(null, {status: 404})
  }
  return {fetchImpl, calls}
}

function standardRoutes(overrides = {}) {
  return {
    ['POST ' + RESOURCE]: () => new Response(null, {
      status: 401,
      headers: {'WWW-Authenticate': 'Bearer resource_metadata="' + RESOURCE_META + '"'},
    }),
    ['GET ' + RESOURCE_META]: () => json(protectedData),
    ['GET ' + AS_META]: () => json(authData),
    ['POST ' + ISSUER + '/register']: () => json({
      client_id: 'dynamic-client', token_endpoint_auth_method: 'none',
    }),
    ...overrides,
  }
}

const opts = fetchImpl => ({fetchImpl, allowLoopbackForTests: true})

test('discoverAuth follows metadata and registerClient posts public PKCE client fields', async () => {
  const many = ['read', 'write', ...Array.from({length: 25}, (_, i) => 'scope-' + i)]
  const {fetchImpl, calls} = stub(standardRoutes({
    ['GET ' + RESOURCE_META]: () => json({...protectedData, scopes_supported: many}),
  }))
  const result = await discoverAuth({resource: RESOURCE}, opts(fetchImpl))
  assert.deepEqual(result, {
    resource: RESOURCE,
    authorizeUrl: ISSUER + '/authorize',
    tokenUrl: ISSUER + '/token',
    registrationUrl: ISSUER + '/register',
    revokeUrl: ISSUER + '/revoke',
    scopes: many.slice(0, 20),
  })
  const initCall = calls.find(call => call.url === RESOURCE)
  assert.equal(initCall.method, 'POST')
  assert.equal(initCall.init.redirect, 'manual')
  assert.match(initCall.init.headers.Accept, /application\/json/)
  assert.match(initCall.init.headers.Accept, /text\/event-stream/)
  assert.equal(initCall.body.jsonrpc, '2.0')
  assert.equal(initCall.body.method, 'initialize')

  const registered = await registerClient({
    registrationUrl: result.registrationUrl,
    redirectUri: 'http://127.0.0.1:4567/callback',
    clientName: 'Pharness',
    scopes: result.scopes,
  }, opts(fetchImpl))
  assert.deepEqual(registered, {clientId: 'dynamic-client'})
  const registerCall = calls.find(call => call.url === ISSUER + '/register')
  assert.equal(registerCall.method, 'POST')
  assert.equal(registerCall.init.redirect, 'manual')
  assert.deepEqual(registerCall.body, {
    client_name: 'Pharness',
    redirect_uris: ['http://127.0.0.1:4567/callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  })
})

test('discoverAuth falls back to protected resource well-known URLs in order', async () => {
  const noHeader = () => new Response(null, {status: 401})
  const resource = 'https://mcp.example/api/mcp'
  const pathUrl = 'https://mcp.example/.well-known/oauth-protected-resource/api/mcp'
  const originUrl = 'https://mcp.example/.well-known/oauth-protected-resource'

  const first = stub(standardRoutes({
    ['POST ' + resource]: noHeader,
    ['GET ' + pathUrl]: () => json({...protectedData, resource}),
    ['GET ' + originUrl]: () => json({...protectedData, resource}),
  }))
  const result = await discoverAuth({resource}, opts(first.fetchImpl))
  assert.equal(result.resource, resource)
  assert.equal(first.calls.some(call => call.url === pathUrl), true)
  assert.equal(first.calls.some(call => call.url === originUrl), false)

  const second = stub(standardRoutes({
    ['POST ' + resource]: noHeader,
    ['GET ' + originUrl]: () => json({...protectedData, resource}),
  }))
  const fallback = await discoverAuth({resource}, opts(second.fetchImpl))
  assert.equal(fallback.resource, resource)
  assert.equal(second.calls.some(call => call.url === pathUrl), true)
  assert.equal(second.calls.some(call => call.url === originUrl), true)
})

test('metadata with missing scopes yields an empty scope list', async () => {
  const {fetchImpl} = stub(standardRoutes({
    ['GET ' + RESOURCE_META]: () => json({resource: RESOURCE, authorization_servers: [ISSUER]}),
  }))
  const result = await discoverAuth({resource: RESOURCE}, opts(fetchImpl))
  assert.deepEqual(result.scopes, [])
})

test('issuer mismatch and cross-origin resource are rejected', async () => {
  const badIssuer = stub(standardRoutes({
    ['GET ' + AS_META]: () => json({...authData, issuer: 'https://evil.example'}),
  }))
  await assert.rejects(discoverAuth({resource: RESOURCE}, opts(badIssuer.fetchImpl)), {code: 'oauth_bad_response'})

  const badResource = stub(standardRoutes({
    ['GET ' + RESOURCE_META]: () => json({...protectedData, resource: 'https://evil.example/mcp'}),
  }))
  await assert.rejects(discoverAuth({resource: RESOURCE}, opts(badResource.fetchImpl)), {code: 'oauth_bad_response'})
})

test('missing S256 support is oauth_unavailable and missing registration endpoint is oauth_needs_client', async () => {
  const noS256 = stub(standardRoutes({
    ['GET ' + AS_META]: () => json({...authData, code_challenge_methods_supported: undefined}),
  }))
  await assert.rejects(discoverAuth({resource: RESOURCE}, opts(noS256.fetchImpl)), {code: 'oauth_unavailable'})

  const noRegistration = stub(standardRoutes({
    ['GET ' + AS_META]: () => json({...authData, registration_endpoint: undefined}),
  }))
  await assert.rejects(discoverAuth({resource: RESOURCE}, opts(noRegistration.fetchImpl)), {code: 'oauth_needs_client'})
})

test('registration response carrying a secret requires manual client setup and never leaks it', async () => {
  for (const payload of [
    {client_id: 'dynamic-client', client_secret: 'super-secret-value', token_endpoint_auth_method: 'client_secret_basic'},
    {client_id: 'dynamic-client', client_secret: 'super-secret-value'},
  ]) {
    const {fetchImpl} = stub(standardRoutes({
      ['POST ' + ISSUER + '/register']: () => json(payload),
    }))
    await assert.rejects(registerClient({
      registrationUrl: ISSUER + '/register',
      redirectUri: 'http://127.0.0.1:4567/callback',
      clientName: 'Pharness',
      scopes: [],
    }, opts(fetchImpl)), err => {
      assert.equal(err.code, 'oauth_needs_client')
      assert.equal(err.message, 'oauth_needs_client')
      assert.doesNotMatch(err.stack + JSON.stringify(err), /super-secret-value/)
      return true
    })
  }
})

test('redirects, oversized bodies, and malformed JSON are refused with safe codes', async () => {
  const redirect = stub(standardRoutes({
    ['POST ' + RESOURCE]: () => new Response(null, {
      status: 302, headers: {location: 'https://evil.example/metadata'},
    }),
  }))
  await assert.rejects(discoverAuth({resource: RESOURCE}, opts(redirect.fetchImpl)), {code: 'oauth_blocked'})

  const huge = stub(standardRoutes({
    ['GET ' + RESOURCE_META]: () => json({...protectedData, padding: 'x'.repeat(300 * 1024)}),
  }))
  await assert.rejects(discoverAuth({resource: RESOURCE}, opts(huge.fetchImpl)), {code: 'oauth_bad_response'})

  const html = stub(standardRoutes({
    ['GET ' + RESOURCE_META]: () => new Response('private-server-text', {status: 200}),
  }))
  await assert.rejects(discoverAuth({resource: RESOURCE}, opts(html.fetchImpl)), err => {
    assert.equal(err.code, 'oauth_bad_response')
    assert.doesNotMatch(err.stack + JSON.stringify(err), /private-server-text/)
    return true
  })
})

test('network failures and server error bodies never expose provider text', async () => {
  const {fetchImpl} = stub(standardRoutes({
    ['POST ' + RESOURCE]: () => { throw Error('private-network-sentinel') },
  }))
  await assert.rejects(discoverAuth({resource: RESOURCE}, opts(fetchImpl)), err => {
    assert.equal(err.code, 'oauth_unavailable')
    assert.equal(err.message, 'oauth_unavailable')
    assert.doesNotMatch(err.stack + JSON.stringify(err), /private-network-sentinel/)
    return true
  })

  const rejected = stub(standardRoutes({
    ['GET ' + RESOURCE_META]: () => new Response('private-server-body', {status: 500}),
  }))
  await assert.rejects(discoverAuth({resource: RESOURCE}, opts(rejected.fetchImpl)), {code: 'oauth_unavailable'})
})

test('blocked hosts pass through validateOauthEndpoint guard', async () => {
  const {fetchImpl, calls} = stub(standardRoutes())
  await assert.rejects(
    discoverAuth({resource: RESOURCE}, {fetchImpl, guard: async () => false}),
    {code: 'oauth_blocked'},
  )
  assert.equal(calls.length, 0)
})

test('abort during discovery rejects with aborted', async () => {
  const started = Promise.withResolvers()
  const controller = new AbortController()
  const {fetchImpl} = stub(standardRoutes({
    ['POST ' + RESOURCE]: ({init}) => new Promise((resolve, reject) => {
      started.resolve()
      if (init.signal.aborted) reject(Error('aborted'))
      else init.signal.addEventListener('abort', () => reject(Error('aborted')), {once: true})
    }),
  }))
  const pending = discoverAuth({resource: RESOURCE, signal: controller.signal}, opts(fetchImpl))
  await started.promise
  controller.abort()
  await assert.rejects(pending, {code: 'aborted', message: 'aborted'})
})
