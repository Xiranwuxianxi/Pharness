import {test} from 'node:test'
import assert from 'node:assert/strict'
import {classify, QUOTA_REASONS} from './classify.mjs'
import {openStore} from './store.mjs'
import {withQuota} from './cast.mjs'
import {
  FAILOVER_KINDS, isFailoverEligible, selectFallbackSeats, runWithFailover, pickNextApiPlan
} from './quota-failover.mjs'

const now = 10_000
const clock = () => now
const members = {
  a: {kind: 'http', provider: 'Alpha', url: 'https://api.example/v1/chat/completions'},
  alias: {kind: 'http', provider: 'alpha', base: 'https://api.example/v1/'},
  b: {kind: 'codex'},
  c: {kind: 'claude'},
  d: {kind: 'acp'}
}
const ready = {available: true, probe: false}
const quota = {status: () => ready}
const options = {primaryId: 'a', members, quota, clock}
const event = (from, to, kind) => ({
  from, to, kind, reason: QUOTA_REASONS[kind], exhausted: ['quota', 'credits'].includes(kind), at: now
})

test('eligibility requires account exhaustion or an enabled rate limit', () => {
  assert.deepEqual(FAILOVER_KINDS, ['quota', 'credits', 'rate_limit'])
  assert.ok(Object.isFrozen(FAILOVER_KINDS))
  for (const kind of ['credits', 'quota']) {
    for (const confidence of ['explicit', 'inferred']) {
      assert.equal(isFailoverEligible({kind, exhausted: true, confidence}), true)
    }
    assert.equal(isFailoverEligible({kind, exhausted: false}), false)
    assert.equal(isFailoverEligible({kind, exhausted: true, confidence: 'none'}), false)
  }
  for (const kind of ['auth', 'network', 'unknown', 'abort', 'none']) {
    assert.equal(isFailoverEligible({kind, exhausted: true}), false)
  }
  assert.equal(isFailoverEligible(null), false)
  assert.equal(isFailoverEligible({kind: 'rate_limit', exhausted: false}), true)
  assert.equal(isFailoverEligible({kind: 'rate_limit'}, {includeRateLimit: false}), false)
})

test('primary success preserves the value and has no switches or trail', async () => {
  const value = {text: 'quota exceeded'}
  const calls = []
  const result = await runWithFailover({...options, run(id) { calls.push(id); return value }})
  assert.deepEqual(calls, ['a'])
  assert.deepEqual(result, {value, seatUsed: 'a', switched: false, trail: []})
  assert.equal(result.value, value)
})

test('quota failure skips the highest priority alias in the same normalized domain', async () => {
  const calls = [], events = []
  const result = await runWithFailover({
    ...options, priority: ['alias', 'c'], onSwitch: e => events.push(e),
    async run(id) {
      calls.push(id)
      if (id === 'a') throw new Error('insufficient_quota')
      return 'done'
    }
  })
  assert.deepEqual(calls, ['a', 'c'])
  assert.deepEqual(events, [event('a', 'c', 'quota')])
  assert.deepEqual(result, {value: 'done', seatUsed: 'c', switched: true, trail: events})
})

test('real quota_ledger skips exhausted primary and permits a controlled probe at reset', async t => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const {quota} = store
  quota.noteResult('alias', classify({text: 'quota reached resets in 5s', now}), ['alias', 'a'], now)
  const calls = []
  const first = await runWithFailover({...options, quota, run: id => calls.push(id)})
  assert.deepEqual(calls, ['b'])
  assert.deepEqual(first.trail, [event('a', 'b', 'quota')])
  const later = () => now + 5000
  const second = await runWithFailover({...options, quota, clock: later, run(id, meta) {
    assert.equal(meta.probe, true)
    return withQuota(id, ({probe}) => probe, {members, quota, clock: later})
  }})
  assert.equal(second.value, true)
  assert.equal(second.seatUsed, 'a')
  assert.equal(quota.status('alias', [], later()).exhausted, false)
})

test('unavailable noneligible primary stops without dispatch', async () => {
  for (const kind of ['auth', 'network', 'unknown', 'rate_limit']) {
    const calls = []
    await assert.rejects(runWithFailover({
      ...options, includeRateLimit: false, quota: {status: () => ({available: false, kind})},
      run: id => calls.push(id)
    }), /unavailable/)
    assert.deepEqual(calls, [])
  }
})

test('new cooldowns are checked between attempts, even after the primary was skipped', async () => {
  const calls = []
  const result = await runWithFailover({
    ...options,
    quota: {status(id) {
      if (id === 'a') return {available: false, kind: 'rate_limit', exhausted: false}
      if (id === 'c' && calls.length) return {available: false}
      return ready
    }},
    run(id) {
      calls.push(id)
      if (id === 'b') throw new Error('quota exceeded')
      return 'done'
    }
  })
  assert.deepEqual(calls, ['b', 'd'])
  assert.deepEqual(result.trail, [event('a', 'b', 'rate_limit'), event('b', 'd', 'quota')])
})

test('credits and rate limits exclude all peers, including peers of a fallback', async () => {
  const calls = []
  const result = await runWithFailover({
    ...options, members: {...members, twin: members.b}, priority: ['b', 'twin'],
    run(id) {
      calls.push(id)
      if (id === 'a') throw new Error('out of credits')
      if (id === 'b') throw Object.assign(new Error('busy'), {httpStatus: 429})
      return id
    }
  })
  assert.deepEqual(calls, ['a', 'b', 'c'])
  assert.equal(result.seatUsed, 'c')
  assert.deepEqual(result.trail, [event('a', 'b', 'credits'), event('b', 'c', 'rate_limit')])
})

for (const [label, error, extra] of [
  ['disabled rate limit', new Error('too many requests'), {includeRateLimit: false}],
  ['auth', new Error('invalid API key: quota exceeded')],
  ['network', new Error('ECONNRESET 429')],
  ['unknown', new Error('try again in 5s')],
  ['policy skip', Object.assign(new Error('quota exceeded'), {quotaSkip: true})],
  ['AbortError', new DOMException('quota exceeded', 'AbortError')],
  ['ABORT_ERR', Object.assign(new Error('quota exceeded'), {code: 'ABORT_ERR'})]
]) test(label + ' propagates unchanged without retry or switch', async () => {
  const calls = [], events = []
  await assert.rejects(runWithFailover({
    ...options, ...extra, onSwitch: e => events.push(e), run(id) { calls.push(id); throw error }
  }), thrown => thrown === error)
  assert.deepEqual(calls, ['a'])
  assert.deepEqual(events, [])
})

test('abort before dispatch, during dispatch, or in telemetry stops immediately', async () => {
  for (const when of ['before', 'success', 'failure', 'switch']) {
    const controller = new AbortController()
    const calls = []
    if (when === 'before') controller.abort()
    await assert.rejects(runWithFailover({
      ...options, signal: controller.signal, onSwitch: () => controller.abort(),
      run(id, {signal}) {
        calls.push(id)
        assert.equal(signal, controller.signal)
        if (when !== 'switch') controller.abort()
        if (when !== 'success') throw new Error('quota exceeded')
      }
    }), error => error === controller.signal.reason)
    assert.deepEqual(calls, when === 'before' ? [] : ['a'])
  }
})

test('invalid input is rejected before dispatch', async () => {
  for (const primaryId of ['', '  ', null, 42]) {
    await assert.rejects(runWithFailover({...options, primaryId, run: assert.fail}), /primaryId/)
  }
  await assert.rejects(runWithFailover({...options, run: 1}), /run/)
  for (const maxSwitches of [-1, 1.5, NaN, Infinity, '2']) {
    await assert.rejects(runWithFailover({...options, maxSwitches, run: assert.fail}), /maxSwitches/)
  }
})

test('switch budget includes preflight skips and is capped at sixteen', async () => {
  const pool = Object.fromEntries(Array.from({length: 20}, (_, i) => ['s' + i, {kind: 'acp'}]))
  for (const [maxSwitches, limit] of [[0, 0], [1, 1], [undefined, 3], [100, 16]]) {
    const calls = [], events = []
    await assert.rejects(runWithFailover({
      ...options, members: pool, maxSwitches,
      quota: {status: id => id === 'a' ? {available: false, kind: 'quota', exhausted: true} : ready},
      onSwitch: e => events.push(e), run(id) { calls.push(id); throw new Error('quota exceeded') }
    }), error => error.failoverTrail.length === limit + 1 && error.failoverTrail.at(-1).to === null)
    assert.equal(calls.length, limit)
    assert.equal(events.length, limit)
  }
})

test('last error survives exhaustion and metadata never copies provider output or private fields', async () => {
  const privateText = 'sk-sensitive /private/path C:\\secret\\file prompt=private'
  const last = Object.assign(new Error(privateText), {
    quotaResult: {kind: 'credits', exhausted: true, reason: privateText, token: privateText}
  })
  const events = []
  await assert.rejects(runWithFailover({
    ...options, excludeIds: ['c', 'd'], onSwitch: e => events.push(e),
    run(id) { if (id === 'a') throw new Error('quota exceeded ' + privateText); throw last }
  }), error => {
    assert.equal(error, last)
    assert.deepEqual(error.failoverTrail, [event('a', 'b', 'quota'), event('b', null, 'credits')])
    assert.doesNotMatch(JSON.stringify(error.failoverTrail), /sensitive|private|secret|prompt/)
    return true
  })
  assert.deepEqual(events, [event('a', 'b', 'quota')])
})

test('no available fallback preserves the first failure and redacts unsafe identifiers', async () => {
  const error = new Error('out of credits')
  await assert.rejects(runWithFailover({
    ...options, primaryId: '/private/path', quota: {status: id => ({available: id === '/private/path'})},
    run() { throw error }
  }), thrown => thrown === error)
  assert.deepEqual(error.failoverTrail, [event('[redacted]', null, 'credits')])
})

test('injected classification and failing telemetry cannot inject data into the trail', async () => {
  const result = await runWithFailover({
    ...options, classifyError: () => ({kind: 'quota', confidence: 'inferred', exhausted: true, reason: '/secret'}),
    run(id) { if (id !== 'c') throw new Error('opaque'); return 42 },
    onSwitch(e) {
      if (e.from === 'a') e.reason = '/secret'
      return Promise.reject(new Error('telemetry unavailable'))
    }
  })
  assert.equal(result.value, 42)
  assert.deepEqual(result.trail, [event('a', 'b', 'quota'), event('b', 'c', 'quota')])
})

test('selection orders explicit priority, normal seats, then probes, preserving ties', () => {
  const pool = {...members, e: {kind: 'acp'}, f: {kind: 'acp'}, g: {kind: 'acp'}}
  const quota = {status(id, peers, at) {
    assert.equal(at, now)
    assert.deepEqual(peers, [id])
    if (id === 'g') return {available: 1}
    return {available: true, probe: ['b', 'c'].includes(id)}
  }}
  const seats = selectFallbackSeats({...options, members: pool, quota, now, priority: ['c', 'e'], excludeIds: ['f']})
  assert.deepEqual(seats.map(s => s.id), ['c', 'e', 'd', 'b'])
  assert.equal(seats[0].probe, true)
  assert.deepEqual(seats[0].status, {available: true, probe: true})
  const remaining = selectFallbackSeats({...options, excludeDomains: [seats[0].domainKey]})
  assert.deepEqual(remaining.map(s => s.id), ['b', 'd'])
})

test('injected domain keys group peers for status lookup and allow explicit exclusions', () => {
  const domainOf = id => ({a: 'one', alias: 'one', b: 'two', c: 'two', d: 'three'})[id]
  const seats = selectFallbackSeats({
    ...options, domainOf, excludePrimaryDomain: false, excludeDomains: ['two'], excludeIds: ['d'],
    quota: {status(id, peers) { assert.deepEqual(peers, ['a', 'alias']); return ready }}
  })
  assert.deepEqual(seats, [{id: 'alias', domainKey: 'one', probe: false, status: ready}])
})

const plans = Object.freeze([
  {id: 'one', provider: 'Alpha', baseUrl: 'https://api.example/v1'},
  {id: 'two', provider: 'alpha', baseUrl: 'https://API.example/v1/'},
  {id: 'three', provider: 'beta', baseUrl: 'https://api.example/v1', priority: 2},
  {id: 'four', provider: 'alpha', baseUrl: 'https://other.example/v1', priority: 1}
].map(Object.freeze))

test('API picks original objects by ascending priority then config order, respecting exclusions', () => {
  assert.equal(pickNextApiPlan({plans}), plans[3])
  assert.equal(pickNextApiPlan({plans, currentId: 'four', excludeIds: ['three']}), plans[0])
  assert.equal(pickNextApiPlan({plans, currentId: 'one', excludeIds: ['three', 'four']}), plans[1])
  assert.equal(pickNextApiPlan({}), null)
})

test('API skips exhausted current and other failed domains even if a peer appears first', () => {
  const pool = plans.slice(0, 3)
  assert.equal(pickNextApiPlan({plans: pool, currentId: 'one', statusById: {
    one: {exhausted: true, resetAt: null}, three: {available: false}
  }}), null)
  assert.equal(pickNextApiPlan({plans: pool, excludeIds: ['two'], statusById: {
    two: {exhausted: true}, three: {cooldownUntil: now + 1}
  }, now}), null)
  assert.equal(pickNextApiPlan({plans, currentId: 'one', statusById: {
    one: {exhausted: true}, four: {available: false}
  }}), plans[2])
})

test('API cooldown and reset expire at the boundary but explicit unavailability still wins', () => {
  const statusById = {
    one: {exhausted: true, resetAt: now},
    three: {available: false, resetAt: now - 10},
    four: {cooldownUntil: now + 1}
  }
  assert.equal(pickNextApiPlan({plans, statusById, now: now - 1}), null)
  assert.equal(pickNextApiPlan({plans, statusById, now}), plans[0])
  assert.equal(pickNextApiPlan({plans, statusById, now: now + 1}), plans[3])
})

test('API rate limit rotation can be disabled for an active current limit', () => {
  const pool = {plans, currentId: 'one', now, statusById: {one: {kind: 'rate_limit', cooldownUntil: now + 1}}}
  assert.equal(pickNextApiPlan(pool), plans[3])
  assert.equal(pickNextApiPlan({...pool, includeRateLimit: false}), null)
  assert.equal(pickNextApiPlan({...pool, currentId: 'three', excludeIds: ['four'], includeRateLimit: false}), null)
})
