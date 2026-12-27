// Adversarial extra tests for cache.mjs against SPEC-W7.md (Task W12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCache } from './cache.mjs';

const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof Error && e.message === code);
function clock(start = 1000) {
  const c = { t: start };
  c.now = () => c.t;
  return c;
}

// ---------- TTL boundary ----------

test('TTL boundary: now == expiry is expired (>=), now == expiry-1 is live', () => {
  const k = clock();
  const c = createCache({ ttlMs: 1, now: k.now });
  c.set('a', 1);
  assert.equal(c.get('a'), 1); // t=1000, expiry 1001
  k.t = 1001;
  assert.equal(c.get('a'), undefined);
  assert.deepEqual(c.stats(), { hits: 1, misses: 1, evictions: 0, expirations: 1 });
  assert.equal(c.size, 0, 'expired entry purged on get');
});

test('TTL boundary for setTagged entries is identical', () => {
  const k = clock();
  const c = createCache({ ttlMs: 50, now: k.now });
  c.setTagged('a', 'x', 2);
  k.t = 1049;
  assert.equal(c.get('a'), 'x');
  k.t = 1050;
  assert.equal(c.get('a'), undefined);
});

test('ttlMs 0 never expires even at huge time', () => {
  const k = clock();
  const c = createCache({ now: k.now });
  c.set('a', 1);
  k.t = Number.MAX_SAFE_INTEGER;
  assert.equal(c.get('a'), 1);
});

// ---------- LRU ----------

test('LRU: get vs set interleaving gives exact eviction order', () => {
  const k = clock();
  const c = createCache({ max: 3, now: k.now });
  c.set('a', 1).set('b', 2).set('c', 3); // order a b c
  c.get('a'); // b c a
  c.set('b', 22); // c a b
  c.get('c'); // a b c
  c.set('d', 4); // evict a -> b c d
  assert.equal(c.size, 3);
  c.set('e', 5); // evict b -> c d e
  assert.equal(c.get('a'), undefined);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('c'), 3);
  assert.equal(c.get('d'), 4);
  assert.equal(c.get('e'), 5);
  assert.equal(c.stats().evictions, 2);
});

test('LRU: missed get does not change order; updating existing key at capacity evicts nothing', () => {
  const k = clock();
  const c = createCache({ max: 2, now: k.now });
  c.set('a', 1).set('b', 2);
  c.get('zzz'); // miss
  c.set('a', 11); // update, order b a
  assert.equal(c.stats().evictions, 0);
  c.set('c', 3); // evict b
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a'), 11);
});

test('LRU: setTagged refreshes recency like set', () => {
  const k = clock();
  const c = createCache({ max: 2, now: k.now });
  c.set('a', 1).set('b', 2);
  c.setTagged('a', 1, 0);
  c.set('c', 3);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a'), 1);
});

test('LRU: expired-but-stored entry still occupies a slot and is evicted by LRU (counts as eviction)', () => {
  // AMBIGUOUS: spec silent whether evicting an expired entry is an eviction or an expiration.
  const k = clock();
  const c = createCache({ max: 1, ttlMs: 10, now: k.now });
  c.set('a', 1);
  k.t = 2000;
  c.set('b', 2);
  assert.deepEqual(c.stats(), { hits: 0, misses: 0, evictions: 1, expirations: 0 });
});

// ---------- tagged/untagged ----------

test('setTagged then plain set on same key -> untagged; invalidateVersion skips it', () => {
  // Spec choice: plain set overwrites the entry fully, clearing the version tag.
  const k = clock();
  const c = createCache({ now: k.now });
  c.setTagged('k', 'v1', 1);
  c.set('k', 'v2');
  assert.equal(c.invalidateVersion(100), 0);
  assert.equal(c.get('k'), 'v2');
});

test('plain set then setTagged -> tagged and invalidatable', () => {
  const k = clock();
  const c = createCache({ now: k.now });
  c.set('k', 'v1');
  c.setTagged('k', 'v2', 1);
  c.invalidateVersion(2);
  assert.equal(c.get('k'), undefined);
});

test('invalidateVersion(0): version 0 survives (strictly lower)', () => {
  const k = clock();
  const c = createCache({ now: k.now });
  c.setTagged('z', 'zero', 0);
  c.invalidateVersion(0);
  assert.equal(c.get('z'), 'zero');
  c.invalidateVersion(1);
  assert.equal(c.get('z'), undefined);
});

test('invalidateVersion does not touch stats', () => {
  const k = clock();
  const c = createCache({ now: k.now });
  c.setTagged('a', 1, 1).setTagged('b', 2, 2);
  c.invalidateVersion(5);
  assert.deepEqual(c.stats(), { hits: 0, misses: 0, evictions: 0, expirations: 0 });
  assert.equal(c.size, 0);
});

test('AMBIGUOUS: invalidateVersion return value = number removed (incl. expired)', () => {
  // AMBIGUOUS: spec gives no return value for invalidateVersion.
  const k = clock();
  const c = createCache({ ttlMs: 10, now: k.now });
  c.setTagged('a', 1, 1).setTagged('b', 2, 1).setTagged('c', 3, 9);
  k.t = 5000;
  assert.equal(c.invalidateVersion(5), 2);
});

test('invalidateVersion validates version', () => {
  const c = createCache({ now: () => 0 });
  for (const v of [-1, 1.5, NaN, '1', null, undefined]) throwsCode(() => c.invalidateVersion(v), 'bad_version');
});

// ---------- stats ----------

test('stats exact under mixed hits/misses/evictions/expirations; clear keeps stats', () => {
  const k = clock();
  const c = createCache({ max: 2, ttlMs: 100, now: k.now });
  c.set('a', 1).set('b', 2);
  c.get('a'); // hit 1
  c.get('x'); // miss 1
  c.set('c', 3); // evict b (eviction 1)
  c.get('b'); // miss 2
  k.t = 1100;
  c.get('a'); // expired: miss 3, exp 1
  c.get('a'); // absent now: miss 4
  c.set('d', 4); // size: c,d -> no eviction (a removed)
  c.set('e', 5); // evict c (eviction 2)
  c.get('d'); // hit 2
  assert.deepEqual(c.stats(), { hits: 2, misses: 4, evictions: 2, expirations: 1 });
  c.clear();
  assert.equal(c.size, 0);
  assert.deepEqual(c.stats(), { hits: 2, misses: 4, evictions: 2, expirations: 1 });
  c.get('d');
  assert.equal(c.stats().misses, 5);
});

test('AMBIGUOUS: stats() returns a snapshot; mutating it does not affect counters', () => {
  // AMBIGUOUS: spec does not say whether stats() is live or a copy.
  const c = createCache({ now: () => 0 });
  const s = c.stats();
  s.hits = 999;
  assert.equal(c.stats().hits, 0);
});

// ---------- delete ----------

test('delete expired -> false, no expirations increment', () => {
  const k = clock();
  const c = createCache({ ttlMs: 10, now: k.now });
  c.set('a', 1);
  k.t = 1010;
  assert.equal(c.delete('a'), false);
  assert.deepEqual(c.stats(), { hits: 0, misses: 0, evictions: 0, expirations: 0 });
});

test('AMBIGUOUS: delete of expired entry still removes it from storage (size drops)', () => {
  // AMBIGUOUS: spec says false is returned, silent on whether the stale entry is dropped.
  const k = clock();
  const c = createCache({ ttlMs: 10, now: k.now });
  c.set('a', 1);
  k.t = 1010;
  c.delete('a');
  assert.equal(c.size, 0);
});

test('delete live -> true then false; absent -> false; validates key', () => {
  const c = createCache({ now: () => 0 });
  c.set('a', null);
  assert.equal(c.delete('a'), true);
  assert.equal(c.delete('a'), false);
  assert.equal(c.delete('nope'), false);
  throwsCode(() => c.delete(''), 'bad_key');
  throwsCode(() => c.delete(1), 'bad_key');
});

// ---------- max 1 ----------

test('max 1: every set of a new key evicts previous; size<=1', () => {
  const c = createCache({ max: 1, now: () => 0 });
  for (let i = 0; i < 50; i++) {
    c.set('k' + i, i);
    assert.equal(c.size, 1);
  }
  assert.equal(c.stats().evictions, 49);
  assert.equal(c.get('k49'), 49);
  assert.equal(c.get('k48'), undefined);
  c.set('k49', 'again');
  assert.equal(c.stats().evictions, 49, 'same key update is not an eviction');
});

// ---------- 10k lazy expiry ----------

test('10k sets with ttl: size counts stored entries; expiry only purged on get', () => {
  const k = clock();
  const c = createCache({ max: 20000, ttlMs: 5, now: k.now });
  for (let i = 0; i < 10000; i++) c.set('k' + i, i);
  k.t = 1_000_000;
  assert.equal(c.size, 10000, 'size does not purge');
  assert.deepEqual(c.stats(), { hits: 0, misses: 0, evictions: 0, expirations: 0 });
  for (let i = 0; i < 100; i++) assert.equal(c.get('k' + i), undefined);
  assert.equal(c.size, 9900);
  assert.equal(c.stats().expirations, 100);
  assert.equal(c.stats().misses, 100);
});

// ---------- values / references ----------

test('null, 0, false, NaN values stored and returned; object by reference', () => {
  const c = createCache({ now: () => 0 });
  const obj = { a: 1 };
  c.set('n', null).set('z', 0).set('f', false).set('o', obj).set('nan', NaN);
  assert.equal(c.get('n'), null);
  assert.equal(c.get('z'), 0);
  assert.equal(c.get('f'), false);
  assert.equal(c.get('o'), obj);
  assert.ok(Number.isNaN(c.get('nan')));
  assert.equal(c.stats().hits, 5);
});

test('AMBIGUOUS: prototype-ish keys are ordinary keys', () => {
  // AMBIGUOUS: spec silent; Map-backed impl should treat them as plain strings.
  const c = createCache({ now: () => 0 });
  assert.equal(c.get('__proto__'), undefined);
  c.set('__proto__', 1).set('constructor', 2);
  assert.equal(c.get('__proto__'), 1);
  assert.equal(c.get('constructor'), 2);
});

// ---------- errors ----------

test('error codes: bad_options', () => {
  throwsCode(() => createCache(null), 'bad_options');
  throwsCode(() => createCache(5), 'bad_options');
  throwsCode(() => createCache('x'), 'bad_options');
  // AMBIGUOUS: arrays are objects in JS; impl rejects them.
  throwsCode(() => createCache([]), 'bad_options');
});

test('error codes: bad_max / bad_ttl / bad_clock', () => {
  const now = () => 0;
  for (const max of [0, -1, 1.5, NaN, Infinity, '2', null]) throwsCode(() => createCache({ max, now }), 'bad_max');
  for (const ttlMs of [-1, 0.5, NaN, Infinity, '10', null]) throwsCode(() => createCache({ ttlMs, now }), 'bad_ttl');
  throwsCode(() => createCache(), 'bad_clock');
  throwsCode(() => createCache({}), 'bad_clock');
  throwsCode(() => createCache({ now: 123 }), 'bad_clock');
  throwsCode(() => createCache({ now: null }), 'bad_clock');
});

test('AMBIGUOUS: validation order max -> ttl -> clock', () => {
  // AMBIGUOUS: spec does not define precedence when several options are bad.
  throwsCode(() => createCache({ max: 0, ttlMs: -1 }), 'bad_max');
  throwsCode(() => createCache({ ttlMs: -1 }), 'bad_ttl');
});

test('error codes: bad_key / bad_value / bad_version on methods', () => {
  const c = createCache({ now: () => 0 });
  for (const key of ['', 5, null, undefined, {}, Symbol('s')]) {
    throwsCode(() => c.get(key), 'bad_key');
    throwsCode(() => c.set(key, 1), 'bad_key');
    throwsCode(() => c.setTagged(key, 1, 1), 'bad_key');
  }
  throwsCode(() => c.set('a', undefined), 'bad_value');
  throwsCode(() => c.setTagged('a', undefined, 1), 'bad_value');
  for (const v of [-1, 1.5, NaN, '1', null, undefined]) throwsCode(() => c.setTagged('a', 1, v), 'bad_version');
  assert.equal(c.size, 0, 'failed calls store nothing');
  assert.deepEqual(c.stats(), { hits: 0, misses: 0, evictions: 0, expirations: 0 }, 'failed get counts nothing');
});

test('AMBIGUOUS: setTagged validation order key -> value -> version', () => {
  // AMBIGUOUS: spec silent on precedence.
  const c = createCache({ now: () => 0 });
  throwsCode(() => c.setTagged('', undefined, -1), 'bad_key');
  throwsCode(() => c.setTagged('a', undefined, -1), 'bad_value');
});

test('determinism: identical sequences produce identical stats/results', () => {
  const run = () => {
    const k = clock();
    const c = createCache({ max: 16, ttlMs: 30, now: k.now });
    const out = [];
    for (let i = 0; i < 2000; i++) {
      k.t += i % 7;
      const key = 'k' + ((i * 31) % 40);
      if (i % 3 === 0) c.setTagged(key, i, i % 5);
      else if (i % 3 === 1) out.push(c.get(key));
      else c.set(key, i);
      if (i % 97 === 0) c.invalidateVersion(i % 5);
    }
    return { out, stats: c.stats(), size: c.size };
  };
  assert.deepEqual(run(), run());
});
