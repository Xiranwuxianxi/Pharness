// Lifecycle host for inbound IM webhook listeners. Pure Node.js, zero deps.
// Starts/stops/inspects loopback-only listeners per named channel and buffers
// verified inbound task events in a bounded FIFO queue. Signing secrets live
// only inside the listener closure: they are never stored on channel records,
// returned from status calls, logged, or copied into error messages.
import {createServer} from 'node:http'
import {createWebhookReceiver} from './im-webhook.mjs'

export const IM_HOST_ERROR_CODES = Object.freeze({
  bad_args: 'bad_args',
  bad_channel_id: 'bad_channel_id',
  bad_platform: 'bad_platform',
  bad_path: 'bad_path',
  bad_port: 'bad_port',
  non_loopback: 'non_loopback',
  missing_secret: 'missing_secret',
  secret_unavailable: 'secret_unavailable',
  channel_exists: 'channel_exists',
  channel_stopped: 'channel_stopped',
  port_in_use: 'port_in_use',
  port_denied: 'port_denied',
  listen_failed: 'listen_failed',
  stop_failed: 'stop_failed',
  queue_full: 'queue_full',
})

export const LOOPBACK_HOST = '127.0.0.1'
export const DEFAULT_MAX_QUEUE = 100
export const MAX_DRAIN = 1000
export const OVERFLOW_POLICIES = Object.freeze(['drop-oldest', 'reject'])
export const PLATFORMS = Object.freeze(['generic', 'custom', 'slack', 'github', 'feishu', 'dingtalk', 'wecom', 'discord'])

const CHANNEL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/
const PATH_RE = /^\/[A-Za-z0-9._~/-]{0,200}$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const MAX_SECRET = 4000
const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype'])

function makeError(code) {
  const err = new Error(code)
  err.name = 'ImWebhookHostError'
  err.code = code
  return err
}

function sanitizeListenError(err) {
  const code = err && typeof err.code === 'string' ? err.code : ''
  if (code === 'EADDRINUSE') return IM_HOST_ERROR_CODES.port_in_use
  if (code === 'EACCES' || code === 'EPERM') return IM_HOST_ERROR_CODES.port_denied
  if (code === 'non_loopback') return IM_HOST_ERROR_CODES.non_loopback
  return IM_HOST_ERROR_CODES.listen_failed
}

function validateChannelId(id) {
  if (typeof id !== 'string' || !CHANNEL_ID_RE.test(id) || RESERVED_IDS.has(id)) {
    throw makeError(IM_HOST_ERROR_CODES.bad_channel_id)
  }
  return id
}

function validatePlatform(platform) {
  const p = platform == null ? 'generic' : platform
  if (typeof p !== 'string' || !PLATFORMS.includes(p)) throw makeError(IM_HOST_ERROR_CODES.bad_platform)
  return p
}

function validateHost(host) {
  // Fail closed: only the IPv4 loopback literal is accepted as a bind host.
  if (host == null) return LOOPBACK_HOST
  if (host !== LOOPBACK_HOST) throw makeError(IM_HOST_ERROR_CODES.non_loopback)
  return host
}

function validatePort(port) {
  const p = port == null ? 0 : port
  if (typeof p !== 'number' || !Number.isInteger(p) || p < 0 || p > 65535) {
    throw makeError(IM_HOST_ERROR_CODES.bad_port)
  }
  return p
}

function validatePath(path, id) {
  if (path == null) return '/im/' + id
  if (typeof path !== 'string' || !PATH_RE.test(path) || path.split('/').includes('..')) {
    throw makeError(IM_HOST_ERROR_CODES.bad_path)
  }
  return path
}

function validSecretString(value) {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_SECRET &&
    value.trim().length > 0 &&
    !CONTROL_CHAR_RE.test(value)
}

function writeJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
  })
  res.end(buf)
}

/**
 * Default listener factory: wraps im-webhook.mjs createWebhookReceiver in a
 * loopback HTTP server that only accepts requests on the configured path.
 */
export function createDefaultListener({provider, path, secret, onTask, now} = {}) {
  const receiver = createWebhookReceiver({handlers: {[provider]: {secret}}, onTask, now})
  let server = null

  async function start({host, port}) {
    if (host !== LOOPBACK_HOST) throw makeError(IM_HOST_ERROR_CODES.non_loopback)
    if (server) throw makeError(IM_HOST_ERROR_CODES.channel_exists)
    const srv = createServer((req, res) => {
      const pathname = String(req.url || '/').split('?')[0]
      if (pathname !== path) {
        req.resume()
        writeJson(res, 404, {error: 'not_found'})
        return
      }
      receiver.handler(req, res)
    })
    server = srv
    try {
      await new Promise((resolve, reject) => {
        srv.once('error', reject)
        srv.listen(port, host, () => {
          srv.off('error', reject)
          resolve()
        })
      })
    } catch (err) {
      server = null
      throw err
    }
    const addr = srv.address()
    return {host: addr.address, port: addr.port}
  }

  async function close() {
    if (!server) return
    const current = server
    server = null
    current.closeAllConnections?.()
    await new Promise(resolve => current.close(() => resolve()))
  }

  return {start, close}
}

async function resolveSecret({secret, secretKey, secrets}) {
  if (secret != null) {
    if (!validSecretString(secret)) throw makeError(IM_HOST_ERROR_CODES.missing_secret)
    return secret
  }
  if (secretKey == null) throw makeError(IM_HOST_ERROR_CODES.missing_secret)
  if (typeof secretKey !== 'string' || secretKey.length === 0) throw makeError(IM_HOST_ERROR_CODES.bad_args)
  if (!secrets || typeof secrets.get !== 'function') throw makeError(IM_HOST_ERROR_CODES.missing_secret)
  let entry
  try {
    entry = await secrets.get(secretKey)
  } catch {
    throw makeError(IM_HOST_ERROR_CODES.secret_unavailable)
  }
  if (entry == null) throw makeError(IM_HOST_ERROR_CODES.missing_secret)
  const value = entry.kind === 'bearer' ? entry.token : (entry.kind === 'oauth' ? entry.accessToken : undefined)
  if (!validSecretString(value)) throw makeError(IM_HOST_ERROR_CODES.missing_secret)
  return value
}

function publicChannel(rec) {
  return {
    id: rec.id,
    platform: rec.platform,
    status: rec.status,
    host: rec.host,
    port: rec.port,
    path: rec.path,
    receivedCount: rec.receivedCount,
    droppedCount: rec.droppedCount,
    lastEventAt: rec.lastEventAt,
    error: rec.error,
  }
}

/**
 * Create the in-memory lifecycle host for inbound IM webhook channels.
 * createListener({id, platform, provider, path, secret, onTask, now}) must return
 * {start({host, port}) -> Promise<{host, port}>, close() -> Promise<void>}.
 */
export function createImWebhookHost({
  createListener = createDefaultListener,
  secrets = null,
  onEvent = null,
  now = Date.now,
  maxQueue = DEFAULT_MAX_QUEUE,
  overflow = 'drop-oldest',
} = {}) {
  if (typeof createListener !== 'function' || typeof now !== 'function') throw makeError(IM_HOST_ERROR_CODES.bad_args)
  if (onEvent !== null && typeof onEvent !== 'function') throw makeError(IM_HOST_ERROR_CODES.bad_args)
  if (!Number.isInteger(maxQueue) || maxQueue < 1 || maxQueue > 100000) throw makeError(IM_HOST_ERROR_CODES.bad_args)
  if (!OVERFLOW_POLICIES.includes(overflow)) throw makeError(IM_HOST_ERROR_CODES.bad_args)

  const channels = new Map()
  const queue = []

  function clock() {
    const t = now()
    return typeof t === 'number' && Number.isFinite(t) ? t : Date.now()
  }

  function enqueue(rec, task) {
    rec.receivedCount += 1
    rec.lastEventAt = clock()
    if (queue.length >= maxQueue) {
      if (overflow === 'reject') {
        rec.droppedCount += 1
        throw makeError(IM_HOST_ERROR_CODES.queue_full)
      }
      const dropped = queue.shift()
      const owner = channels.get(dropped.channelId)
      if (owner) owner.droppedCount += 1
    }
    // Only normalized, secret-free fields are kept.
    const entry = Object.freeze({
      channelId: rec.id,
      platform: rec.platform,
      id: String(task?.id ?? ''),
      provider: String(task?.provider ?? ''),
      sender: String(task?.sender ?? ''),
      channel: String(task?.channel ?? ''),
      text: String(task?.text ?? ''),
      receivedAt: typeof task?.receivedAt === 'number' ? task.receivedAt : rec.lastEventAt,
    })
    queue.push(entry)
    if (onEvent) {
      try { onEvent(entry) } catch {}
    }
  }

  async function startChannel({id, platform, host, port, secretKey, secret, path} = {}) {
    const channelId = validateChannelId(id)
    const plat = validatePlatform(platform)
    const bindHost = validateHost(host)
    const bindPort = validatePort(port)
    const bindPath = validatePath(path, channelId)

    const existing = channels.get(channelId)
    if (existing && (existing.status === 'starting' || existing.status === 'running' || existing.status === 'stopping')) {
      throw makeError(IM_HOST_ERROR_CODES.channel_exists)
    }
    const rec = existing ?? {
      id: channelId,
      receivedCount: 0,
      droppedCount: 0,
      lastEventAt: null,
    }
    Object.assign(rec, {
      platform: plat,
      status: 'starting',
      host: bindHost,
      port: null,
      path: bindPath,
      error: null,
      listener: null,
      pending: null,
    })
    channels.set(channelId, rec)
    const gen = (rec.gen ?? 0) + 1
    rec.gen = gen

    const run = (async () => {
      let resolved
      try {
        resolved = await resolveSecret({secret, secretKey, secrets})
      } catch (err) {
        rec.status = 'error'
        rec.error = err.code
        throw makeError(err.code)
      }
      if (rec.gen !== gen || rec.status !== 'starting') throw makeError(IM_HOST_ERROR_CODES.channel_stopped)

      let listener
      try {
        listener = createListener({
          id: channelId,
          platform: plat,
          provider: plat === 'custom' ? 'generic' : plat,
          path: bindPath,
          secret: resolved,
          onTask: task => enqueue(rec, task),
          now: clock,
        })
        if (!listener || typeof listener.start !== 'function' || typeof listener.close !== 'function') {
          throw makeError(IM_HOST_ERROR_CODES.listen_failed)
        }
      } catch (err) {
        rec.status = 'error'
        rec.error = sanitizeListenError(err)
        throw makeError(rec.error)
      }
      resolved = null

      let bound
      try {
        bound = await listener.start({host: bindHost, port: bindPort})
      } catch (err) {
        await Promise.resolve().then(() => listener.close()).catch(() => {})
        rec.status = 'error'
        rec.error = sanitizeListenError(err)
        throw makeError(rec.error)
      }

      if (rec.gen !== gen || rec.status !== 'starting') {
        // stopChannel raced us; tear down immediately.
        await Promise.resolve().then(() => listener.close()).catch(() => {})
        throw makeError(IM_HOST_ERROR_CODES.channel_stopped)
      }
      const boundPort = Number(bound?.port)
      rec.listener = listener
      rec.port = Number.isInteger(boundPort) ? boundPort : bindPort
      rec.status = 'running'
      return publicChannel(rec)
    })()
    rec.pending = run
    try {
      return await run
    } finally {
      if (rec.pending === run) rec.pending = null
    }
  }

  async function stopChannel(id) {
    const channelId = validateChannelId(id)
    const rec = channels.get(channelId)
    if (!rec || rec.status === 'stopped' || rec.status === 'error') return false
    if (rec.status === 'stopping') {
      await rec.stopping
      return false
    }
    rec.status = 'stopping'
    const pending = rec.pending
    const listener = rec.listener
    rec.stopping = (async () => {
      if (pending) await pending.catch(() => {})
      try {
        if (listener) await listener.close()
        rec.error = null
      } catch {
        rec.error = IM_HOST_ERROR_CODES.stop_failed
      }
      rec.listener = null
      rec.port = null
      rec.status = 'stopped'
    })()
    await rec.stopping
    rec.stopping = null
    return true
  }

  async function stopAll() {
    const ids = [...channels.keys()]
    const results = await Promise.allSettled(ids.map(cid => stopChannel(cid)))
    return results.filter(r => r.status === 'fulfilled' && r.value === true).length
  }

  function listChannels() {
    return [...channels.values()]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(publicChannel)
  }

  function drainQueue(limit = 20) {
    if (!Number.isInteger(limit) || limit < 0) throw makeError(IM_HOST_ERROR_CODES.bad_args)
    const n = Math.min(limit, MAX_DRAIN, queue.length)
    return queue.splice(0, n)
  }

  function queueSize() {
    return queue.length
  }

  return Object.freeze({startChannel, stopChannel, stopAll, listChannels, drainQueue, queueSize})
}
