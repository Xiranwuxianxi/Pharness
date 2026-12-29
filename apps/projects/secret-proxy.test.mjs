import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createSecretInjector} from './secret-proxy.mjs'

const OPENAI_VALUE = 'sk-live-REALSECRET-0123456789abcdef'
const GITHUB_VALUE = 'ghp_REALGITHUBTOKEN_9876543210'
const QUERY_VALUE = 'q/key+with=specials&more'

const OPENAI = {
  placeholder: 'PHARNESS_SECRET_OPENAI',
  value: OPENAI_VALUE,
  origins: ['https://api.openai.example'],
  header: 'Authorization',
  prefix: 'Bearer ',
}
const GITHUB = {
  placeholder: 'PHARNESS_SECRET_GITHUB',
  value: GITHUB_VALUE,
  origins: ['https://api.github.example', 'https://uploads.github.example'],
  header: 'X-GitHub-Token',
  pathPrefix: '/repos',
}
const QUERY = {
  placeholder: 'PHARNESS_SECRET_QUERYKEY',
  value: QUERY_VALUE,
  origins: ['https://maps.example:8443'],
}

const ALL_VALUES = [OPENAI_VALUE, GITHUB_VALUE, QUERY_VALUE, encodeURIComponent(QUERY_VALUE)]

function assertNoSecret(text) {
  for (const v of ALL_VALUES) {
    assert.ok(!String(text).includes(v), 'secret value leaked into text')
  }
}

function assertCode(fn, code) {
  assert.throws(fn, err => {
    assert.equal(err.code, code)
    assertNoSecret(err.message)
    assertNoSecret(err.stack)
    return true
  })
}

test('injects a header-scoped secret only for its approved origin and normalizes header names', () => {
  const inj = createSecretInjector([OPENAI])
  const out = inj.inject({
    url: 'https://api.openai.example/v1/chat',
    headers: {Authorization: 'Bearer PHARNESS_SECRET_OPENAI', 'Content-Type': 'application/json'},
  })
  assert.deepEqual(out, {
    url: 'https://api.openai.example/v1/chat',
    headers: {authorization: `Bearer ${OPENAI_VALUE}`, 'content-type': 'application/json'},
    injected: ['PHARNESS_SECRET_OPENAI'],
  })
})

test('prefix comparison is case-insensitive on the scheme but exact in shape', () => {
  const inj = createSecretInjector([OPENAI])
  const ok = inj.inject({url: 'https://api.openai.example/', headers: {AUTHORIZATION: 'bearer PHARNESS_SECRET_OPENAI'}})
  assert.equal(ok.headers.authorization, `bearer ${OPENAI_VALUE}`)
  for (const bad of ['PHARNESS_SECRET_OPENAI', 'Token PHARNESS_SECRET_OPENAI', 'Bearer PHARNESS_SECRET_OPENAI extra']) {
    assertCode(() => inj.inject({url: 'https://api.openai.example/', headers: {authorization: bad}}), 'secret_placement_denied')
  }
})

test('requests without placeholders pass through unchanged', () => {
  const inj = createSecretInjector([OPENAI])
  const out = inj.inject({url: 'https://elsewhere.example/a?b=1', headers: {Accept: 'text/plain'}})
  assert.deepEqual(out, {url: 'https://elsewhere.example/a?b=1', headers: {accept: 'text/plain'}, injected: []})
  assert.deepEqual(inj.inject({url: 'https://elsewhere.example/'}).headers, {})
})

test('refuses placeholders aimed at unapproved origins, plain http, ports, subdomains, and lookalikes', () => {
  const inj = createSecretInjector([OPENAI, QUERY])
  const auth = {authorization: 'Bearer PHARNESS_SECRET_OPENAI'}
  for (const url of [
    'https://evil.example/v1/chat',
    'http://api.openai.example/v1/chat',
    'https://api.openai.example:8443/v1/chat',
    'https://sub.api.openai.example/v1',
    'https://api.openai.example.evil.example/v1',
    'https://api.openai.examplf/v1',
  ]) {
    assertCode(() => inj.inject({url, headers: auth}), 'secret_origin_denied')
  }
  assertCode(() => inj.inject({url: 'https://maps.example/geo?key=PHARNESS_SECRET_QUERYKEY'}), 'secret_origin_denied')
  assertCode(() => inj.inject({url: 'https://evil.example/?k=PHARNESS_SECRET_QUERYKEY'}), 'secret_origin_denied')
})

test('pathPrefix restricts injection to matching paths on a segment boundary', () => {
  const inj = createSecretInjector([GITHUB])
  const h = {'x-github-token': 'PHARNESS_SECRET_GITHUB'}
  for (const url of ['https://api.github.example/repos', 'https://api.github.example/repos/a/b', 'https://uploads.github.example/repos/x']) {
    assert.equal(inj.inject({url, headers: h}).headers['x-github-token'], GITHUB_VALUE)
  }
  for (const url of [
    'https://api.github.example/',
    'https://api.github.example/user',
    'https://api.github.example/repository',
    'https://api.github.example/repos-evil/x',
    'https://api.github.example/repos/../user',
    'https://api.github.example/x/repos',
  ]) {
    assertCode(() => inj.inject({url, headers: h}), 'secret_origin_denied')
  }
})

test('header-scoped bindings refuse the placeholder in other headers or in the URL', () => {
  const inj = createSecretInjector([OPENAI])
  assertCode(() => inj.inject({url: 'https://api.openai.example/', headers: {'x-other': 'PHARNESS_SECRET_OPENAI'}}), 'secret_placement_denied')
  assertCode(() => inj.inject({url: 'https://api.openai.example/?t=PHARNESS_SECRET_OPENAI'}), 'secret_placement_denied')
})

test('unscoped bindings inject into URL query (percent-encoded) and any header', () => {
  const inj = createSecretInjector([QUERY])
  const out = inj.inject({
    url: 'https://maps.example:8443/geo?key=PHARNESS_SECRET_QUERYKEY&q=1#frag',
    headers: {'X-Api-Key': 'PHARNESS_SECRET_QUERYKEY'},
  })
  assert.equal(out.url, `https://maps.example:8443/geo?key=${encodeURIComponent(QUERY_VALUE)}&q=1#frag`)
  assert.equal(new URL(out.url).searchParams.get('key'), QUERY_VALUE)
  assert.equal(out.headers['x-api-key'], QUERY_VALUE)
  assert.deepEqual(out.injected, ['PHARNESS_SECRET_QUERYKEY'])
})

test('multiple bindings inject together and each keeps its own origin scope', () => {
  const inj = createSecretInjector([OPENAI, GITHUB, QUERY])
  assert.deepEqual(inj.placeholders, ['PHARNESS_SECRET_OPENAI', 'PHARNESS_SECRET_GITHUB', 'PHARNESS_SECRET_QUERYKEY'])
  const gh = inj.inject({url: 'https://api.github.example/repos/a', headers: {'X-GitHub-Token': 'PHARNESS_SECRET_GITHUB'}})
  assert.deepEqual(gh.injected, ['PHARNESS_SECRET_GITHUB'])
  // Mixing an approved placeholder with one not approved here refuses the whole request.
  assertCode(() => inj.inject({
    url: 'https://api.github.example/repos/a',
    headers: {'x-github-token': 'PHARNESS_SECRET_GITHUB', authorization: 'Bearer PHARNESS_SECRET_OPENAI'},
  }), 'secret_origin_denied')
  // A binding approved for two origins shares one placeholder across both.
  const both = createSecretInjector([{...QUERY, origins: ['https://a.example', 'https://b.example']}])
  assert.equal(both.inject({url: 'https://b.example/?k=PHARNESS_SECRET_QUERYKEY'}).url.includes('PHARNESS'), false)
})

test('unknown placeholder-like tokens are left untouched', () => {
  const inj = createSecretInjector([OPENAI])
  const out = inj.inject({url: 'https://x.example/', headers: {'x-a': 'PHARNESS_SECRET_UNKNOWN'}})
  assert.deepEqual(out.injected, [])
  assert.equal(out.headers['x-a'], 'PHARNESS_SECRET_UNKNOWN')
  // A longer token that merely starts with a known placeholder is not a match.
  const out2 = inj.inject({url: 'https://evil.example/', headers: {authorization: 'Bearer PHARNESS_SECRET_OPENAI_X'}})
  assert.equal(out2.headers.authorization, 'Bearer PHARNESS_SECRET_OPENAI_X')
})

test('raw secret values are refused toward unapproved destinations', () => {
  const inj = createSecretInjector([OPENAI, QUERY])
  assertCode(() => inj.inject({url: 'https://evil.example/', headers: {authorization: `Bearer ${OPENAI_VALUE}`}}), 'secret_origin_denied')
  assertCode(() => inj.inject({url: `https://evil.example/?x=${encodeURIComponent(QUERY_VALUE)}`}), 'secret_origin_denied')
})

test('refuses placeholders hidden in userinfo or percent-encoded form', () => {
  const inj = createSecretInjector([QUERY])
  assertCode(() => inj.inject({url: 'https://PHARNESS_SECRET_QUERYKEY@maps.example:8443/'}), 'secret_placement_denied')
  assertCode(() => inj.inject({url: 'https://maps.example:8443/?k=PHARNESS%5FSECRET_QUERYKEY'}), 'secret_placement_denied')
})

test('rejects malformed request URLs and headers', () => {
  const inj = createSecretInjector([OPENAI])
  assertCode(() => inj.inject({url: 'not a url'}), 'secret_url_invalid')
  assertCode(() => inj.inject({}), 'secret_url_invalid')
  assertCode(() => inj.inject({url: 'https://x.example/', headers: {'bad name': 'v'}}), 'secret_header_invalid')
  assertCode(() => inj.inject({url: 'https://x.example/', headers: {a: 'v\r\nx: y'}}), 'secret_header_invalid')
  assertCode(() => inj.inject({url: 'https://x.example/', headers: {Accept: 'a', accept: 'b'}}), 'secret_header_invalid')
  assertCode(() => inj.inject({url: 'https://x.example/', headers: {a: {}}}), 'secret_header_invalid')
  assertCode(() => inj.inject({url: 'https://x.example/', headers: ['a', 'b']}), 'secret_header_invalid')
  const fromHeaders = inj.inject({url: 'https://api.openai.example/', headers: new Headers({Authorization: 'Bearer PHARNESS_SECRET_OPENAI'})})
  assert.equal(fromHeaders.headers.authorization, `Bearer ${OPENAI_VALUE}`)
})

test('binding validation: placeholder, value, origins, header, prefix, pathPrefix', () => {
  const base = {placeholder: 'PHARNESS_SECRET_VALID', value: 'v', origins: ['https://api.example.com']}
  assert.ok(createSecretInjector([base]))
  assert.ok(createSecretInjector([{...base, origins: ['https://api.example.com:8443'], header: 'x-key', prefix: 'Token ', pathPrefix: '/v1/'}]))
  const bad = [
    {placeholder: 'SHORT'},
    {placeholder: 'PHARNESS_SECRET_'},
    {placeholder: 'PHARNESS_SECRET_ABC'},
    {placeholder: 'PHARNESS_SECRET_HAS SPACE'},
    {placeholder: 'PHARNESS_SECRET_TAB\tX'},
    {placeholder: 'OTHER_PREFIX_ABCDEFGHIJ'},
    {placeholder: 42},
    {value: ''},
    {value: 'x'.repeat(4001)},
    {value: 'line\nbreak'},
    {value: 'nul\u0000'},
    {value: 'has PHARNESS_SECRET_NESTED inside'},
    {value: 7},
    {origins: []},
    {origins: 'https://api.example.com'},
    {origins: ['http://api.example.com']},
    {origins: ['https://user:pw@api.example.com']},
    {origins: ['https://api.example.com/']},
    {origins: ['https://api.example.com/path']},
    {origins: ['https://api.example.com?q=1']},
    {origins: ['https://api.example.com#h']},
    {origins: ['https://API.example.com']},
    {origins: ['https://api.example.com:443']},
    {origins: ['https://*.example.com']},
    {origins: ['wss://api.example.com']},
    {header: 'Host'},
    {header: 'content-length'},
    {header: 'Transfer-Encoding'},
    {header: 'CONNECTION'},
    {header: 'bad header'},
    {header: 'x:y'},
    {header: ''},
    {prefix: 'Bearer '},
    {header: 'authorization', prefix: 'Bearer\n'},
    {pathPrefix: 'v1'},
    {pathPrefix: '/v1/../admin'},
    {pathPrefix: '/v1?x'},
    {pathPrefix: '/v1%2f'},
    {pathPrefix: '/a b'},
  ]
  for (const patch of bad) {
    assertCode(() => createSecretInjector([{...base, ...patch}]), 'secret_binding_invalid')
  }
  assertCode(() => createSecretInjector([]), 'secret_binding_invalid')
  assertCode(() => createSecretInjector('nope'), 'secret_binding_invalid')
  assertCode(() => createSecretInjector([null]), 'secret_binding_invalid')
  assertCode(() => createSecretInjector([base, {...base, value: 'other'}]), 'secret_binding_invalid')
})

test('binding validation errors never echo the secret value', () => {
  const secret = 'TOP-SECRET-VALUE-should-not-appear'
  for (const patch of [{origins: ['http://x.example']}, {header: 'Host'}, {value: `${secret}\n`}]) {
    assert.throws(() => createSecretInjector([{placeholder: 'PHARNESS_SECRET_VALID', value: secret, origins: ['https://x.example'], ...patch}]), err => {
      assert.ok(!err.message.includes(secret))
      assert.ok(!err.stack.includes(secret))
      return true
    })
  }
})

test('scrub() redacts leaked real values (raw and URL-encoded) without throwing', () => {
  const inj = createSecretInjector([OPENAI, GITHUB, QUERY])
  const leaked = `401 for Bearer ${OPENAI_VALUE}; token=${GITHUB_VALUE}; url=?key=${encodeURIComponent(QUERY_VALUE)}; again ${OPENAI_VALUE}`
  const clean = inj.scrub(leaked)
  assertNoSecret(clean)
  assert.equal(clean, '401 for Bearer PHARNESS_SECRET_OPENAI; token=PHARNESS_SECRET_GITHUB; url=?key=PHARNESS_SECRET_QUERYKEY; again PHARNESS_SECRET_OPENAI')
  assert.equal(inj.scrub('nothing here'), 'nothing here')
  assert.equal(inj.scrub(undefined), '')
  assert.equal(inj.scrub(null), '')
  assert.equal(inj.scrub(12), '12')
  assert.equal(inj.scrub({toString() { throw new Error('boom') }}), '')
  assert.equal(inj.scrub(new Error(`failed ${GITHUB_VALUE}`)), 'Error: failed PHARNESS_SECRET_GITHUB')
})

test('scrub() replaces the longest overlapping value first', () => {
  const inj = createSecretInjector([
    {placeholder: 'PHARNESS_SECRET_SHORT', value: 'abc123', origins: ['https://a.example']},
    {placeholder: 'PHARNESS_SECRET_LONGER', value: 'abc123-extended', origins: ['https://a.example']},
  ])
  assert.equal(inj.scrub('x abc123-extended y abc123'), 'x PHARNESS_SECRET_LONGER y PHARNESS_SECRET_SHORT')
})

test('injector object exposes no secret values', () => {
  const inj = createSecretInjector([OPENAI, GITHUB, QUERY])
  assert.ok(Object.isFrozen(inj))
  assertNoSecret(JSON.stringify(inj))
  assertNoSecret(JSON.stringify(Object.getOwnPropertyNames(inj).map(k => String(inj[k]))))
})

test('secret-proxy.mjs and its test contain only ASCII text', () => {
  for (const file of ['./secret-proxy.mjs', './secret-proxy.test.mjs']) {
    const text = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
    assert.ok(/^[\x00-\x7f]*$/.test(text), `${file} must be ASCII-only`)
  }
})
