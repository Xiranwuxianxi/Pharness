import {quotaPeers} from './cast.mjs'
import {classify, QUOTA_REASONS} from './classify.mjs'

export const FAILOVER_KINDS = Object.freeze(['quota', 'credits', 'rate_limit'])

export function isFailoverEligible(classification, {includeRateLimit = true} = {}) {
  if (!FAILOVER_KINDS.includes(classification?.kind)) return false
  if (classification.kind === 'rate_limit') return includeRateLimit === true
  const {exhausted, confidence} = classification
  return exhausted === true && (confidence === undefined || confidence === 'explicit' || confidence === 'inferred')
}

// A resolver can supply quotaPeers-style lists or a shared key per seat.
function seatDomain(id, members, domainOf) {
  const domain = domainOf(id, members)
  if (typeof domain === 'string' && domain) {
    const peers = Object.keys(members).filter(key => domainOf(key, members) === domain)
    return {domainKey: domain, peers}
  }
  const peers = Array.isArray(domain) && domain.length ? domain : [id]
  return {domainKey: JSON.stringify(peers.toSorted()), peers}
}

export function selectFallbackSeats({
  primaryId, members = {}, quota, now = Date.now(), priority = [], excludeIds = [],
  excludeDomains = [], excludePrimaryDomain = true, domainOf = quotaPeers
}) {
  const excluded = new Set(excludeIds)
  const blocked = new Set(excludeDomains)
  if (excludePrimaryDomain && primaryId) blocked.add(seatDomain(primaryId, members, domainOf).domainKey)
  const seats = []
  for (const id of Object.keys(members)) {
    if (!id || id === primaryId || excluded.has(id)) continue
    const {domainKey, peers} = seatDomain(id, members, domainOf)
    if (blocked.has(domainKey)) continue
    const status = quota.status(id, peers, now)
    if (status?.available === true) seats.push({id, domainKey, probe: status.probe === true, status})
  }
  const rank = id => {
    const index = priority.indexOf(id)
    return index < 0 ? priority.length : index
  }
  // Stable sort preserves configuration order within each tier.
  return seats.sort((a, b) => rank(a.id) - rank(b.id) || Number(a.probe) - Number(b.probe))
}

function classifyFailure(error, now) {
  if (error?.quotaResult) return error.quotaResult
  const text = String(error?.message ?? error ?? '')
  const httpStatus = error?.httpStatus ?? error?.status ?? error?.statusCode ?? /\bHTTP (\d{3})\b/.exec(text)?.[1]
  return classify({text, exitCode: 1, httpStatus, now})
}

function checkAbort(signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
}

function trailId(id) {
  // Use cast's public seat identifier grammar, never a URL, path or credential.
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) && !/^sk[-_]/i.test(id) ? id : '[redacted]'
}

function withTrail(error, trail) {
  try {
    error.failoverTrail = trail
    return error
  } catch {
    // Frozen errors and primitive rejections cannot carry metadata directly.
    return Object.assign(new Error('Seat failed', {cause: error}), {failoverTrail: trail})
  }
}

// run(id, {signal, probe}) owns dispatch, including ask/withQuota's ledger updates.
// A switch describes the failed attempt and the next seat. A terminal failure has to=null.
export async function runWithFailover({
  primaryId, members = {}, quota, run, priority = [], excludeIds = [], maxSwitches = 3,
  includeRateLimit = true, clock = Date.now, signal, onSwitch, classifyError = classifyFailure
}) {
  if (typeof primaryId !== 'string' || !primaryId.trim()) throw new TypeError('Invalid primaryId')
  if (typeof run !== 'function') throw new TypeError('Invalid run')
  if (!Number.isInteger(maxSwitches) || maxSwitches < 0) throw new RangeError('Invalid maxSwitches')
  const limit = Math.min(maxSwitches, 16)
  const trail = []
  const blocked = new Set()
  checkAbort(signal)
  const primary = seatDomain(primaryId, members, quotaPeers)
  let seat = {
    id: primaryId, domainKey: primary.domainKey,
    status: quota.status(primaryId, primary.peers, clock())
  }

  while (true) {
    checkAbort(signal)
    const {id, domainKey, status} = seat
    let failure, result
    if (status.available === false) {
      result = status
      failure = new Error('Primary seat unavailable')
    } else {
      try {
        const value = await run(id, {signal, probe: status.probe === true})
        checkAbort(signal)
        return {value, seatUsed: id, switched: id !== primaryId, trail}
      } catch (error) {
        if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error
        checkAbort(signal)
        failure = error
        result = error?.quotaSkip ? null : await classifyError(error, clock())
        checkAbort(signal)
      }
    }

    const at = clock()
    const eligible = isFailoverEligible(result, {includeRateLimit})
    blocked.add(domainKey)
    const next = eligible && trail.length < limit ? selectFallbackSeats({
      primaryId, members, quota, now: at, priority, excludeIds, excludeDomains: blocked,
      excludePrimaryDomain: false
    })[0] : null
    const kind = FAILOVER_KINDS.includes(result?.kind) || ['auth', 'network'].includes(result?.kind)
      ? result.kind : 'unknown'
    const event = Object.freeze({
      from: trailId(id), to: next ? trailId(next.id) : null, kind,
      reason: QUOTA_REASONS[kind], exhausted: result?.exhausted === true, at
    })
    trail.push(event)
    if (!next) throw withTrail(failure, trail)
    try { await onSwitch?.(event) } catch { /* Telemetry is best effort. */ }
    seat = next
  }
}

function planDomain({provider, baseUrl}) {
  let base = String(baseUrl ?? '').trim().replace(/\/+$/, '')
  if (URL.canParse(base)) {
    const url = new URL(base)
    base = url.origin + url.pathname.replace(/\/(?:chat\/completions|responses)\/?$/, '').replace(/\/+$/, '')
  }
  return JSON.stringify([String(provider ?? '').trim().toLowerCase(), base])
}

export function pickNextApiPlan({
  plans = [], statusById = {}, currentId = '', now = Date.now(), excludeIds = [], includeRateLimit = true
} = {}) {
  const excluded = new Set([currentId, ...excludeIds])
  const blocked = new Set()
  // Inspect even excluded plans before picking, since a later entry can block an earlier alias.
  for (const plan of plans) {
    if (!Object.hasOwn(statusById, plan.id)) continue
    const status = statusById[plan.id]
    if (!status) continue
    const exhausted = status.exhausted === true && (status.resetAt == null || status.resetAt > now)
    if (status.available === false || exhausted || status.cooldownUntil > now) {
      if (plan.id === currentId && status.kind === 'rate_limit' && !includeRateLimit) return null
      blocked.add(planDomain(plan))
    }
  }
  const rank = plan => Number.isFinite(plan.priority) ? plan.priority : Infinity
  let next = null
  for (const plan of plans) {
    if (!plan.id || excluded.has(plan.id) || blocked.has(planDomain(plan))) continue
    if (!next || rank(plan) < rank(next)) next = plan
  }
  return next
}
