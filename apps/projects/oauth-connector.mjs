// Host-only OAuth coordinator. Only the vault persists credential material.
import {SLUG_RE} from './connectors.mjs'
import {
  createPkcePair, validateOauthEndpoint, normalizeScopes, buildAuthorizeUrl,
  startLoopbackCallback as listenLoopbackCallback,
  exchangeCode as exchangeAuthorizationCode, refreshAccessToken, revokeToken,
} from './oauth-pkce.mjs'
import {discoverAuth, registerClient} from './oauth-discovery.mjs'

const SAFE_CODES = new Set([
  'bad_args', 'aborted', 'browser_open_failed', 'secret_store_error', 'secret_corrupt',
  'oauth_blocked', 'oauth_denied', 'oauth_failed', 'oauth_timeout', 'oauth_unavailable',
  'oauth_bad_response', 'oauth_redirect_refused', 'oauth_expired', 'oauth_needs_client',
])

function error(code) {
  return Object.assign(new Error(code), {code})
}

// Never propagate provider error payloads, abort reasons, or storage exceptions.
function safeError(err) {
  return error(SAFE_CODES.has(err?.code) ? err.code : 'oauth_failed')
}

function checkSlug(slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug) || slug === 'constructor' || slug === 'prototype') {
    throw error('bad_args')
  }
}

function checkActive(signal) {
  if (signal?.aborted) throw error('aborted')
}

// Scope is public in the vault. Reject provider responses that echo credentials there.
function publicScope(scope, ...sensitive) {
  if (!scope) return null
  if (sensitive.some(value => value && (scope === value || (value.length >= 8 && scope.includes(value))))) {
    throw error('oauth_bad_response')
  }
  return scope
}

async function waitFor(promise, signal) {
  const abort = Promise.withResolvers()
  const onAbort = () => abort.reject(error('aborted'))
  signal.addEventListener('abort', onAbort, {once: true})
  if (signal.aborted) onAbort()
  try {
    return await Promise.race([promise, abort.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

function publicStatus(slug, entry) {
  const configured = entry?.configured === true
  const oauth = configured && entry.kind === 'oauth'
  return {
    slug, configured, kind: configured ? (oauth ? 'oauth' : 'bearer') : null,
    expiresAt: oauth && Number.isFinite(entry.expiresAt) ? entry.expiresAt : null,
    expired: oauth && entry.expired === true,
    scope: oauth && typeof entry.scope === 'string' ? entry.scope : null,
  }
}

export function createOauthConnectorManager({
  connectorSecrets, metaStore = null, clientSecrets = null, openExternal = null, fetchImpl = fetch, guard,
  allowLoopbackForTests = false, callbackTimeoutMs = 180_000, refreshSkewMs = 60_000, now = Date.now,
} = {}) {
  if (!connectorSecrets) throw error('bad_args')
  const metadata = metaStore ?? new Map()
  const options = {guard, allowLoopbackForTests, fetchImpl}
  const logins = new Map()
  const resolutions = new Map()
  const writes = new Map()

  // Serialize local changes per connector. Network calls never hold this queue.
  async function exclusive(slug, operation) {
    const previous = writes.get(slug) ?? Promise.resolve()
    const next = previous.then(operation, operation)
    writes.set(slug, next)
    try {
      return await next
    } finally {
      if (writes.get(slug) === next) writes.delete(slug)
    }
  }

  function cancelLogin(slug) {
    checkSlug(slug)
    const controller = logins.get(slug)
    controller?.abort()
    return Boolean(controller)
  }

  function cancelResolution(slug) {
    const pending = resolutions.get(slug)
    resolutions.delete(slug)
    pending?.controller.abort()
  }

  // clientSecret belongs to a client the user registered; it lives in the encrypted vault, never in metadata.
  async function completeLogin({slug, active, listener, pkce, config, clientSecret = '', extra = {}}) {
    const {redirectUri} = listener
    const openBrowser = async () => {
      const fullUrl = await buildAuthorizeUrl({
        authorizationEndpoint: config.authorizeUrl, clientId: config.clientId, redirectUri,
        state: pkce.state, challenge: pkce.challenge, scopes: config.scopes, resource: config.resource, extra,
      }, options)
      checkActive(active)
      try {
        await openExternal?.(fullUrl)
      } catch {
        throw error('browser_open_failed')
      }
    }
    const [{code}] = await waitFor(Promise.all([listener.waitForCode(), openBrowser()]), active)
    const result = await waitFor(exchangeAuthorizationCode({
      tokenEndpoint: config.tokenUrl, clientId: config.clientId, clientSecret, code,
      redirectUri, verifier: pkce.verifier, resource: config.resource,
    }, {...options, signal: active, nowMs: now()}), active)
    const {accessToken, refreshToken, expiresAt} = result
    const scope = publicScope(result.scope || config.scopes.join(' '), accessToken, refreshToken, code, pkce.verifier)
    return await exclusive(slug, async () => {
      checkActive(active)
      cancelResolution(slug)
      const previous = await connectorSecrets.get(slug)
      const previousConfig = await metadata.get(slug)
      checkActive(active)
      await connectorSecrets.setOauth(slug, {accessToken, refreshToken, expiresAt, scope})
      try {
        checkActive(active)
        if (clientSecret) await clientSecrets.set(slug, clientSecret)
        else await clientSecrets?.remove(slug)
        await metadata.set(slug, config)
        checkActive(active)
      } catch (err) {
        // Keep a failed re-login from pairing credentials with the wrong endpoints.
        await connectorSecrets.remove(slug)
        if (await metadata.get(slug) !== previousConfig) {
          if (previousConfig) await metadata.set(slug, previousConfig)
          else await metadata.delete(slug)
        }
        if (previous?.kind === 'bearer') await connectorSecrets.setBearer(slug, previous.token)
        else if (previous) await connectorSecrets.setOauth(slug, previous)
        throw err
      }
      return {slug, configured: true, kind: 'oauth', expiresAt, expired: false, scope}
    })
  }

  async function login({
    slug, authorizeUrl, tokenUrl, revokeUrl = null, clientId, scopes = [], resource = null, signal,
  } = {}) {
    checkSlug(slug)
    checkActive(signal)
    if (typeof clientId !== 'string' || !clientId.trim()) throw error('bad_args')
    const controller = new AbortController()
    const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    cancelLogin(slug)
    logins.set(slug, controller)
    let listener
    async function endpoint(raw) {
      const url = await waitFor(validateOauthEndpoint(raw, options), active)
      for (const key of new URL(url).searchParams.keys()) {
        if (/^(access_token|refresh_token|client_secret|code|code_verifier|id_token)$/i.test(key)) {
          throw error('oauth_blocked')
        }
      }
      return url
    }
    try {
      const config = {
        authorizeUrl: await endpoint(authorizeUrl),
        tokenUrl: await endpoint(tokenUrl),
        revokeUrl: revokeUrl === null ? null : await endpoint(revokeUrl),
        clientId: clientId.trim(),
        scopes: normalizeScopes(scopes),
        resource: resource === null ? null : await endpoint(resource),
      }
      checkActive(active)
      const pkce = createPkcePair()
      listener = await listenLoopbackCallback({
        expectedState: pkce.state, timeoutMs: callbackTimeoutMs, signal: active,
      })
      checkActive(active)
      return await completeLogin({slug, active, listener, pkce, config})
    } catch (err) {
      checkActive(active)
      throw safeError(err)
    } finally {
      controller.abort()
      listener?.close()
      if (logins.get(slug) === controller) logins.delete(slug)
    }
  }

  async function loginRemote({slug, resource, clientName = 'Pharness', client = null, scopes = null, extra = {}, signal} = {}) {
    checkSlug(slug)
    if (client && (typeof client.id !== 'string' || !client.id.trim() || (client.secret && !clientSecrets))) throw error('bad_args')
    checkActive(signal)
    const controller = new AbortController()
    const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    cancelLogin(slug)
    logins.set(slug, controller)
    let listener
    async function endpoint(raw) {
      const url = await waitFor(validateOauthEndpoint(raw, options), active)
      for (const key of new URL(url).searchParams.keys()) {
        if (/^(access_token|refresh_token|client_secret|code|code_verifier|id_token)$/i.test(key)) {
          throw error('oauth_blocked')
        }
      }
      return url
    }
    try {
      const pkce = createPkcePair()
      listener = await listenLoopbackCallback({
        expectedState: pkce.state, timeoutMs: callbackTimeoutMs, signal: active,
      })
      checkActive(active)
      const discovered = await waitFor(discoverAuth({resource, signal: active, registered: !!client}, options), active)
      checkActive(active)
      const wanted = scopes ?? discovered.scopes
      const {clientId} = client ? {clientId: client.id} : await waitFor(registerClient({
        registrationUrl: discovered.registrationUrl,
        redirectUri: listener.redirectUri,
        clientName,
        scopes: wanted,
        signal: active,
      }, options), active)
      checkActive(active)
      const config = {
        authorizeUrl: await endpoint(discovered.authorizeUrl),
        tokenUrl: await endpoint(discovered.tokenUrl),
        revokeUrl: discovered.revokeUrl === null ? null : await endpoint(discovered.revokeUrl),
        clientId: clientId.trim(),
        scopes: normalizeScopes(wanted),
        resource: await endpoint(discovered.resource),
        ...(client?.secret ? {confidential: true} : {}),
      }
      checkActive(active)
      return await completeLogin({slug, active, listener, pkce, config, clientSecret: client?.secret || '', extra})
    } catch (err) {
      checkActive(active)
      throw safeError(err)
    } finally {
      controller.abort()
      listener?.close()
      if (logins.get(slug) === controller) logins.delete(slug)
    }
  }

  async function resolve(slug, signal) {
    const {entry, config} = await exclusive(slug, async () => {
      checkActive(signal)
      const entry = await connectorSecrets.get(slug)
      if (entry?.kind !== 'oauth' || !await connectorSecrets.needsRefresh(slug, refreshSkewMs)) {
        return {entry}
      }
      const config = await metadata.get(slug)
      if (!entry.refreshToken || !config) throw error('oauth_expired')
      return {entry, config}
    })
    checkActive(signal)
    if (!entry) return null
    if (entry.kind === 'bearer') return entry.token
    if (!config) return entry.accessToken
    const clientSecret = config.confidential ? await clientSecrets?.get(slug) : ''
    if (config.confidential && !clientSecret) throw error('oauth_expired')
    const fresh = await refreshAccessToken({
      tokenEndpoint: config.tokenUrl, clientId: config.clientId, clientSecret,
      refreshToken: entry.refreshToken, resource: config.resource,
    }, {...options, signal, nowMs: now()})
    await exclusive(slug, async () => {
      checkActive(signal)
      await connectorSecrets.setOauth(slug, {
        accessToken: fresh.accessToken, refreshToken: fresh.refreshToken ?? entry.refreshToken,
        expiresAt: fresh.expiresAt,
        scope: publicScope(fresh.scope || entry.scope, fresh.accessToken, fresh.refreshToken, entry.refreshToken),
      })
    })
    return fresh.accessToken
  }

  // Only host transports may call this method. Each waiter can abort independently.
  async function resolveAccessToken(slug, {signal} = {}) {
    checkSlug(slug)
    checkActive(signal)
    let pending = resolutions.get(slug)
    if (!pending) {
      const controller = new AbortController()
      pending = {controller, waiters: 0, promise: resolve(slug, controller.signal)}
      resolutions.set(slug, pending)
    }
    pending.waiters++
    const shared = pending.controller.signal
    try {
      return await waitFor(pending.promise, signal ? AbortSignal.any([signal, shared]) : shared)
    } catch (err) {
      throw safeError(err)
    } finally {
      if (--pending.waiters === 0 && resolutions.get(slug) === pending) cancelResolution(slug)
    }
  }

  async function disconnect(slug, {revokeRemote = true, signal} = {}) {
    checkSlug(slug)
    cancelLogin(slug)
    cancelResolution(slug)
    try {
      const remote = await exclusive(slug, async () => {
        let revocation
        if (revokeRemote && !signal?.aborted) {
          try {
            const config = await metadata.get(slug)
            if (config?.revokeUrl) {
              const entry = await connectorSecrets.get(slug)
              if (entry?.kind === 'oauth') {
                revocation = {
                  revocationEndpoint: config.revokeUrl, clientId: config.clientId,
                  token: entry.refreshToken || entry.accessToken,
                  tokenTypeHint: entry.refreshToken ? 'refresh_token' : 'access_token',
                }
              }
            }
          } catch {} // Unreadable credentials must still be removable.
        }
        await connectorSecrets.remove(slug)
        await clientSecrets?.remove(slug)
        await metadata.delete(slug)
        return revocation
      })
      if (remote) {
        try { await revokeToken(remote, {...options, signal}) } catch {}
      }
      return {slug, configured: false}
    } catch (err) {
      throw safeError(err)
    }
  }

  async function status(slug) {
    checkSlug(slug)
    try {
      return publicStatus(slug, await connectorSecrets.status(slug))
    } catch (err) {
      throw safeError(err)
    }
  }

  async function listStatuses(slugs) {
    try {
      if (slugs === undefined) {
        if (connectorSecrets.listStatus) {
          const entries = await connectorSecrets.listStatus()
          return entries.map(entry => publicStatus(entry.slug, entry))
        }
        slugs = metadata.list ? await metadata.list() : [...metadata.keys()]
      }
      if (!Array.isArray(slugs)) throw error('bad_args')
      return await Promise.all(slugs.map(status))
    } catch (err) {
      throw safeError(err)
    }
  }

  return {login, loginRemote, cancelLogin, resolveAccessToken, disconnect, status, listStatuses}
}
