import test from 'node:test'
import assert from 'node:assert/strict'
import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto'
import {
  createConnectorSecrets,
  MAX_TOKEN_LENGTH,
  SECRET_ERROR_CODES
} from './connector-secrets.mjs'

function makeHarness({startTime = 1_700_000_000_000} = {}) {
  const key = randomBytes(32)
  let current = startTime
  let persisted = null
  let decryptCalls = 0

  const encrypt = async plaintext => {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return [iv, tag, body].map(part => part.toString('base64url')).join('.')
  }

  const decrypt = async encoded => {
    decryptCalls += 1
    const parts = encoded.split('.')
    if (parts.length !== 3) throw new Error('malformed:' + encoded)
    const [ivB64, tagB64, bodyB64] = parts
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'))
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'))
    const plain = Buffer.concat([
      decipher.update(Buffer.from(bodyB64, 'base64url')),
      decipher.final()
    ])
    return plain.toString('utf8')
  }

  const load = async () => (persisted === null ? null : structuredClone(persisted))
  const save = async data => {
    persisted = structuredClone(data)
  }

  const vault = createConnectorSecrets({
    encrypt,
    decrypt,
    load,
    save,
    now: () => current
  })

  return {
    vault,
    setTime(ts) {
      current = ts
    },
    getPersisted() {
      return persisted
    },
    setPersisted(val) {
      persisted = val
    },
    getDecryptCalls() {
      return decryptCalls
    }
  }
}

test('createConnectorSecrets fails closed on missing or invalid dependencies', () => {
  const noop = async () => {}
  assert.throws(() => createConnectorSecrets(), err => err.code === SECRET_ERROR_CODES.bad_args)
  assert.throws(() => createConnectorSecrets(null), err => err.code === SECRET_ERROR_CODES.bad_args)
  assert.throws(
    () => createConnectorSecrets({decrypt: noop, load: noop, save: noop}),
    err => err.code === SECRET_ERROR_CODES.bad_args
  )
  assert.throws(
    () => createConnectorSecrets({encrypt: noop, load: noop, save: noop}),
    err => err.code === SECRET_ERROR_CODES.bad_args
  )
  assert.throws(
    () => createConnectorSecrets({encrypt: noop, decrypt: noop, save: noop}),
    err => err.code === SECRET_ERROR_CODES.bad_args
  )
  assert.throws(
    () => createConnectorSecrets({encrypt: noop, decrypt: noop, load: noop}),
    err => err.code === SECRET_ERROR_CODES.bad_args
  )
  assert.throws(
    () => createConnectorSecrets({encrypt: noop, decrypt: noop, load: noop, save: noop, now: 'nope'}),
    err => err.code === SECRET_ERROR_CODES.bad_args
  )
})

test('setBearer encrypts before persisting and never leaks plaintext or ciphertext in status', async () => {
  const h = makeHarness()
  const secret = 'ghp_superSecretBearerValue_1234567890'
  const returned = await h.vault.setBearer('github', secret)

  const rawJson = JSON.stringify(h.getPersisted())
  assert.equal(rawJson.includes(secret), false)
  assert.equal(rawJson.includes('superSecretBearerValue'), false)

  const storedCipher = h.getPersisted().github.ciphertext
  assert.ok(typeof storedCipher === 'string' && storedCipher.length > 0)

  const status = await h.vault.status('github')
  assert.deepEqual(status, {
    slug: 'github',
    configured: true,
    kind: 'bearer',
    expiresAt: null,
    expired: false,
    scope: null
  })
  assert.deepEqual(returned, status)
  assert.equal(h.getDecryptCalls(), 0)

  const list = await h.vault.listStatus()
  const statusJson = JSON.stringify({status, list})
  assert.equal(statusJson.includes(secret), false)
  assert.equal(statusJson.includes(storedCipher), false)

  const fetched = await h.vault.get('github')
  assert.deepEqual(fetched, {kind: 'bearer', token: secret})
  assert.equal(h.getDecryptCalls(), 1)
})

test('setOauth stores encrypted bundle, returns safe metadata, and computes expiry and needsRefresh skew math', async () => {
  const t0 = 1_700_000_000_000
  const h = makeHarness({startTime: t0})
  const accessToken = 'ya29.access_secret_token_alpha'
  const refreshToken = '1//refresh_secret_token_beta'
  const expiresAt = t0 + 120_000
  const scope = 'repo read:user'

  await h.vault.setOauth('google-drive', {accessToken, refreshToken, expiresAt, scope})

  const rawJson = JSON.stringify(h.getPersisted())
  assert.equal(rawJson.includes(accessToken), false)
  assert.equal(rawJson.includes(refreshToken), false)
  assert.equal(rawJson.includes('access_secret_token'), false)
  assert.equal(rawJson.includes('refresh_secret_token'), false)

  const status = await h.vault.status('google-drive')
  assert.deepEqual(status, {
    slug: 'google-drive',
    configured: true,
    kind: 'oauth',
    expiresAt,
    expired: false,
    scope
  })
  assert.equal(JSON.stringify(status).includes(accessToken), false)
  assert.equal(JSON.stringify(status).includes(refreshToken), false)
  assert.equal(JSON.stringify(status).includes(h.getPersisted()['google-drive'].ciphertext), false)
  assert.equal(h.getDecryptCalls(), 0)

  assert.equal(await h.vault.needsRefresh('google-drive'), false)
  assert.equal(await h.vault.needsRefresh('google-drive', 119_999), false)
  assert.equal(await h.vault.needsRefresh('google-drive', 120_000), true)

  // Move to 1ms before default 60s refresh window
  h.setTime(expiresAt - 60_001)
  assert.equal(await h.vault.needsRefresh('google-drive'), false)
  assert.equal((await h.vault.status('google-drive')).expired, false)

  // Move to exact default 60s refresh window boundary
  h.setTime(expiresAt - 60_000)
  assert.equal(await h.vault.needsRefresh('google-drive'), true)
  assert.equal((await h.vault.status('google-drive')).expired, false)

  // Move to exact expiry
  h.setTime(expiresAt)
  assert.equal((await h.vault.status('google-drive')).expired, true)
  assert.equal(await h.vault.needsRefresh('google-drive', 0), true)

  // Fetch returns full decrypted bundle
  const fetched = await h.vault.get('google-drive')
  assert.deepEqual(fetched, {
    kind: 'oauth',
    accessToken,
    refreshToken,
    expiresAt,
    scope
  })
})

test('needsRefresh returns false for bearer, unconfigured, and oauth without expiresAt', async () => {
  const h = makeHarness()
  await h.vault.setBearer('slack', 'xoxb-123456')
  await h.vault.setOauth('notion', {accessToken: 'ntn_abc123'})

  assert.equal(await h.vault.needsRefresh('missing'), false)
  assert.equal(await h.vault.needsRefresh('slack'), false)
  assert.equal(await h.vault.needsRefresh('notion'), false)
  assert.deepEqual(await h.vault.status('missing'), {
    slug: 'missing',
    configured: false,
    kind: null,
    expiresAt: null,
    expired: false,
    scope: null
  })
  assert.equal(await h.vault.get('missing'), null)
  assert.deepEqual(await h.vault.get('notion'), {
    kind: 'oauth',
    accessToken: 'ntn_abc123',
    refreshToken: null,
    expiresAt: null,
    scope: null
  })
})

test('listStatus returns sorted safe metadata for all configured slugs', async () => {
  const h = makeHarness({startTime: 1000})
  await h.vault.setBearer('slack', 'xoxb-secret-one')
  await h.vault.setBearer('airtable', 'pat-secret-two')
  await h.vault.setOauth('linear', {
    accessToken: 'lin-secret-three',
    expiresAt: 500,
    scope: 'read'
  })

  const list = await h.vault.listStatus()
  assert.deepEqual(
    list.map(item => item.slug),
    ['airtable', 'linear', 'slack']
  )
  assert.equal(list[1].expired, true)
  const serialized = JSON.stringify(list)
  assert.equal(serialized.includes('xoxb-secret-one'), false)
  assert.equal(serialized.includes('pat-secret-two'), false)
  assert.equal(serialized.includes('lin-secret-three'), false)
  assert.equal(h.getDecryptCalls(), 0)
})

test('remove deletes entry, persists update, and is idempotent', async () => {
  const h = makeHarness()
  await h.vault.setBearer('github', 'ghp_one')
  await h.vault.setBearer('slack', 'xoxb_two')

  assert.equal(await h.vault.remove('github'), true)
  assert.equal(await h.vault.remove('github'), false)
  assert.equal(await h.vault.get('github'), null)
  assert.equal((await h.vault.status('github')).configured, false)
  assert.deepEqual(Object.keys(h.getPersisted()), ['slack'])
})

test('corrupt ciphertext or tampered payload returns secret_corrupt without leaking raw bytes', async () => {
  const h = makeHarness()
  await h.vault.setBearer('github', 'ghp_topsecret_token')

  const badCipher = 'tampered_raw_bytes_XYZ_999'
  const store = h.getPersisted()
  store.github.ciphertext = badCipher
  h.setPersisted(store)

  await assert.rejects(
    () => h.vault.get('github'),
    err => {
      assert.equal(err.code, SECRET_ERROR_CODES.secret_corrupt)
      assert.equal(err.message, SECRET_ERROR_CODES.secret_corrupt)
      assert.equal(err.message.includes(badCipher), false)
      assert.equal(err.message.includes('XYZ_999'), false)
      assert.equal(err.cause, undefined)
      return true
    }
  )

  // Non-object persisted store
  h.setPersisted('raw_corrupt_payload_bytes')
  await assert.rejects(
    () => h.vault.status('github'),
    err => err.code === SECRET_ERROR_CODES.secret_corrupt && !err.message.includes('raw_corrupt')
  )
  await assert.rejects(
    () => h.vault.listStatus(),
    err => err.code === SECRET_ERROR_CODES.secret_corrupt
  )

  // Mismatched metadata vs decrypted bundle
  const h2 = makeHarness({startTime: 1000})
  await h2.vault.setOauth('linear', {
    accessToken: 'lin_tok',
    expiresAt: 5000,
    scope: 'read'
  })
  const tampered = h2.getPersisted()
  tampered.linear.expiresAt = 999999
  h2.setPersisted(tampered)
  await assert.rejects(
    () => h2.vault.get('linear'),
    err => err.code === SECRET_ERROR_CODES.secret_corrupt
  )
})

test('invalid decrypted JSON or kind mismatch returns secret_corrupt', async () => {
  const makeCustom = decryptResult =>
    createConnectorSecrets({
      encrypt: async s => `enc:${s}`,
      decrypt: async () => decryptResult,
      load: async () => ({github: {v: 1, kind: 'bearer', ciphertext: 'opaque'}}),
      save: async () => {}
    })

  await assert.rejects(
    () => makeCustom('not-json-secret-fragment').get('github'),
    err => err.code === SECRET_ERROR_CODES.secret_corrupt && !err.message.includes('fragment')
  )
  await assert.rejects(
    () => makeCustom(JSON.stringify({kind: 'oauth', accessToken: 'abc'})).get('github'),
    err => err.code === SECRET_ERROR_CODES.secret_corrupt
  )
  await assert.rejects(
    () => makeCustom(JSON.stringify({kind: 'bearer', token: ''})).get('github'),
    err => err.code === SECRET_ERROR_CODES.secret_corrupt
  )
})

test('invalid slug, token, oauth bundle, and skewMs are rejected with bad_args', async () => {
  const h = makeHarness()

  for (const badSlug of ['', 'UPPER', '-dash', 'has space', 'bad/slug', 'a'.repeat(30), '__proto__', 'constructor', 'prototype', null, 123]) {
    await assert.rejects(
      () => h.vault.setBearer(badSlug, 'valid-token'),
      err => err.code === SECRET_ERROR_CODES.bad_args
    )
    await assert.rejects(
      () => h.vault.get(badSlug),
      err => err.code === SECRET_ERROR_CODES.bad_args
    )
    await assert.rejects(
      () => h.vault.status(badSlug),
      err => err.code === SECRET_ERROR_CODES.bad_args
    )
    await assert.rejects(
      () => h.vault.remove(badSlug),
      err => err.code === SECRET_ERROR_CODES.bad_args
    )
  }

  for (const badToken of ['', '   ', 'line\nbreak', 'tab\there', 'nul\0char', 'del\x7fchar', 'x'.repeat(MAX_TOKEN_LENGTH + 1), null, 42]) {
    await assert.rejects(
      () => h.vault.setBearer('github', badToken),
      err => err.code === SECRET_ERROR_CODES.bad_args
    )
  }

  // Exact boundary token length is accepted
  await h.vault.setBearer('github', 'a'.repeat(MAX_TOKEN_LENGTH))
  assert.equal((await h.vault.get('github')).token.length, MAX_TOKEN_LENGTH)

  // Invalid OAuth bundles
  for (const badBundle of [
    null,
    [],
    {},
    {accessToken: 'ok', refreshToken: 'bad\ntoken'},
    {accessToken: 'ok', expiresAt: -1},
    {accessToken: 'ok', expiresAt: NaN},
    {accessToken: 'ok', expiresAt: 'tomorrow'},
    {accessToken: 'ok', scope: 'bad\rscope'},
    {accessToken: 'ok', scope: 123}
  ]) {
    await assert.rejects(
      () => h.vault.setOauth('linear', badBundle),
      err => err.code === SECRET_ERROR_CODES.bad_args
    )
  }

  await assert.rejects(
    () => h.vault.needsRefresh('linear', -1),
    err => err.code === SECRET_ERROR_CODES.bad_args
  )
})

test('storage and encryption failures fail closed with secret_store_error without leaking raw messages', async () => {
  const failingLoad = createConnectorSecrets({
    encrypt: async s => s,
    decrypt: async s => s,
    load: async () => {
      throw new Error('disk_secret_path_leak')
    },
    save: async () => {}
  })
  await assert.rejects(
    () => failingLoad.status('github'),
    err => err.code === SECRET_ERROR_CODES.secret_store_error && !err.message.includes('leak')
  )

  const failingSave = createConnectorSecrets({
    encrypt: async s => 'cipher:' + s,
    decrypt: async s => s,
    load: async () => ({}),
    save: async () => {
      throw new Error('save_secret_leak')
    }
  })
  await assert.rejects(
    () => failingSave.setBearer('github', 'tok_abc'),
    err => err.code === SECRET_ERROR_CODES.secret_store_error && !err.message.includes('leak')
  )

  const failingEncrypt = createConnectorSecrets({
    encrypt: async () => {
      throw new Error('encrypt_secret_leak')
    },
    decrypt: async s => s,
    load: async () => ({}),
    save: async () => {}
  })
  await assert.rejects(
    () => failingEncrypt.setBearer('github', 'tok_abc'),
    err => err.code === SECRET_ERROR_CODES.secret_store_error && !err.message.includes('leak')
  )

  const emptyEncrypt = createConnectorSecrets({
    encrypt: async () => '',
    decrypt: async s => s,
    load: async () => ({}),
    save: async () => {}
  })
  await assert.rejects(
    () => emptyEncrypt.setBearer('github', 'tok_abc'),
    err => err.code === SECRET_ERROR_CODES.secret_store_error
  )
})

test('concurrent writes are serialized without losing entries', async () => {
  let state = {}
  const vault = createConnectorSecrets({
    encrypt: async s => `enc:${Buffer.from(s).toString('base64')}`,
    decrypt: async c => Buffer.from(c.slice(4), 'base64').toString('utf8'),
    load: async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
      return structuredClone(state)
    },
    save: async next => {
      await new Promise(resolve => setTimeout(resolve, 5))
      state = structuredClone(next)
    }
  })

  await Promise.all([
    vault.setBearer('github', 'tok_1'),
    vault.setBearer('slack', 'tok_2'),
    vault.setBearer('linear', 'tok_3')
  ])

  const list = await vault.listStatus()
  assert.deepEqual(
    list.map(x => x.slug),
    ['github', 'linear', 'slack']
  )
})
