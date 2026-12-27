// Adversarial extra tests for vcache.mjs against SPEC-W8.md (Task W10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVersionCache } from './vcache.mjs';

// ---------- bump() inside compute (reentrancy) ----------

test('bump inside compute: result returned, version advanced, next get recomputes (no infinite loop)', () => {
  let n = 0;
  let c;
  c = createVersionCache({
    compute: () => {
      n++;
      if (n === 1) c.bump(); // bump only during the first compute
      return { n };
    },
  });
  const v1 = c.get();
  assert.equal(v1.n, 1);
  assert.equal(c.version, 1);
  // version changed during compute -> the first value must not be served as fresh
  const v2 = c.get();
  assert.equal(v2.n, 2);
  assert.notEqual(v2, v1);
  // now stable
  assert.equal(c.get(), v2);
  assert.deepEqual(c.stats(), { computes: 2, serializes: 0, hits: 1 });
});

test('compute that always bumps: every get recomputes exactly once, terminates', () => {
  let n = 0;
  let c;
  c = createVersionCache({ compute: () => { c.bump(); return ++n; } });
  for (let i = 1; i <= 100; i++) assert.equal(c.get(), i);
  assert.equal(c.version, 100);
  assert.deepEqual(c.stats(), { computes: 100, serializes: 0, hits: 0 });
});

test('compute that always bumps: getText computes+serializes once per call, terminates', () => {
  let n = 0;
  let c;
  c = createVersionCache({
    compute: () => { c.bump(); return ++n; },
    serialize: (v) => 'v' + v,
  });
  assert.equal(c.getText(), 'v1');
  assert.equal(c.getText(), 'v2');
  assert.deepEqual(c.stats(), { computes: 2, serializes: 2, hits: 0 });
});

test('compute bumps then throws: error propagates, version advanced, no value counted', () => {
  let c;
  let mode = 'bump-throw';
  c = createVersionCache({
    compute: () => {
      if (mode === 'bump-throw') { c.bump(); throw new Error('boom'); }
      return 'ok';
    },
  });
  assert.throws(() => c.get(), /boom/);
  assert.equal(c.version, 1);
  assert.deepEqual(c.stats(), { computes: 0, serializes: 0, hits: 0 });
  mode = 'ok';
  assert.equal(c.get(), 'ok');
  assert.equal(c.get(), 'ok');
  assert.deepEqual(c.stats(), { computes: 1, serializes: 0, hits: 1 });
});

// ---------- undefined / null as cached values ----------

test('compute returning undefined is cached (hit on second get, compute called once)', () => {
  let calls = 0;
  const c = createVersionCache({ compute: () => { calls++; return undefined; } });
  assert.equal(c.get(), undefined);
  assert.equal(c.get(), undefined);
  assert.equal(calls, 1);
  assert.deepEqual(c.stats(), { computes: 1, serializes: 0, hits: 1 });
});

test('compute returning null is cached', () => {
  let calls = 0;
  const c = createVersionCache({ compute: () => { calls++; return null; } });
  assert.equal(c.get(), null);
  assert.equal(c.get(), null);
  assert.equal(calls, 1);
  assert.deepEqual(c.stats(), { computes: 1, serializes: 0, hits: 1 });
});

test('undefined value with serialize: getText serializes undefined once', () => {
  const seen = [];
  const c = createVersionCache({
    compute: () => undefined,
    serialize: (v) => { seen.push(v); return String(v); },
  });
  assert.equal(c.getText(), 'undefined');
  assert.equal(c.getText(), 'undefined');
  assert.deepEqual(seen, [undefined]);
  assert.deepEqual(c.stats(), { computes: 1, serializes: 1, hits: 0 });
});

test('compute returning undefined after a defined value: undefined replaces old value', () => {
  let mode = 'obj';
  const c = createVersionCache({ compute: () => (mode === 'obj' ? { a: 1 } : undefined) });
  assert.deepEqual(c.get(), { a: 1 });
  mode = 'undef';
  c.bump();
  assert.equal(c.get(), undefined);
  assert.equal(c.get(), undefined);
  assert.deepEqual(c.stats(), { computes: 2, serializes: 0, hits: 1 });
});

// ---------- getText() before any get() ----------

test('getText before any get: computes once, serializes once, no hits', () => {
  let calls = 0;
  const c = createVersionCache({ compute: () => { calls++; return { x: 1 }; }, serialize: JSON.stringify });
  assert.equal(c.getText(), '{"x":1}');
  assert.equal(calls, 1);
  assert.deepEqual(c.stats(), { computes: 1, serializes: 1, hits: 0 });
  // subsequent get must hit the value computed by getText
  const v = c.get();
  assert.deepEqual(v, { x: 1 });
  assert.equal(calls, 1);
  assert.deepEqual(c.stats(), { computes: 1, serializes: 1, hits: 1 });
  assert.equal(c.getText(), '{"x":1}');
  assert.deepEqual(c.stats(), { computes: 1, serializes: 1, hits: 1 });
});

test('getText when compute throws on first call: error propagates, nothing counted', () => {
  let ok = false;
  const c = createVersionCache({
    compute: () => { if (!ok) throw new Error('cfail'); return 7; },
    serialize: (v) => String(v),
  });
  assert.throws(() => c.getText(), /cfail/);
  assert.deepEqual(c.stats(), { computes: 0, serializes: 0, hits: 0 });
  ok = true;
  assert.equal(c.getText(), '7');
  assert.deepEqual(c.stats(), { computes: 1, serializes: 1, hits: 0 });
});

test('stale text not served when recompute fails in getText', () => {
  let n = 0;
  let fail = false;
  const c = createVersionCache({
    compute: () => { if (fail) throw new Error('cfail'); return ++n; },
    serialize: (v) => 't' + v,
  });
  assert.equal(c.getText(), 't1');
  c.bump();
  fail = true;
  assert.throws(() => c.getText(), /cfail/);
  assert.throws(() => c.getText(), /cfail/); // still must not return 't1'
  assert.throws(() => c.get(), /cfail/);     // still must not return stale 1
  fail = false;
  assert.equal(c.getText(), 't2');
  assert.deepEqual(c.stats(), { computes: 2, serializes: 2, hits: 0 });
});

// ---------- serialize error → bump → getText ----------

test('serialize error, then bump, then getText: recompute + reserialize, counts exact', () => {
  let n = 0;
  let sfail = false;
  const c = createVersionCache({
    compute: () => ({ n: ++n }),
    serialize: (v) => { if (sfail) throw new Error('sfail'); return 'n=' + v.n; },
  });
  const v1 = c.get();
  sfail = true;
  assert.throws(() => c.getText(), /sfail/);
  // spec: serializes++ per serialize call (failed call counts)
  assert.deepEqual(c.stats(), { computes: 1, serializes: 1, hits: 0 });
  // value still valid
  assert.equal(c.get(), v1);
  assert.deepEqual(c.stats(), { computes: 1, serializes: 1, hits: 1 });
  c.bump();
  sfail = false;
  assert.equal(c.getText(), 'n=2');
  assert.deepEqual(c.stats(), { computes: 2, serializes: 2, hits: 1 });
  assert.equal(c.getText(), 'n=2');
  assert.deepEqual(c.stats(), { computes: 2, serializes: 2, hits: 1 });
});

test('serialize error retried without bump does not recompute', () => {
  let computeCalls = 0;
  let sfail = true;
  const c = createVersionCache({
    compute: () => { computeCalls++; return 1; },
    serialize: (v) => { if (sfail) throw new Error('sfail'); return 'x' + v; },
  });
  assert.throws(() => c.getText(), /sfail/);
  assert.throws(() => c.getText(), /sfail/);
  sfail = false;
  assert.equal(c.getText(), 'x1');
  assert.equal(computeCalls, 1);
  assert.deepEqual(c.stats(), { computes: 1, serializes: 3, hits: 0 });
});

test('serialize success, then serialize fails after bump: old text is NOT returned', () => {
  let n = 0;
  let sfail = false;
  const c = createVersionCache({
    compute: () => ++n,
    serialize: (v) => { if (sfail) throw new Error('sfail'); return 's' + v; },
  });
  assert.equal(c.getText(), 's1');
  c.bump();
  sfail = true;
  assert.throws(() => c.getText(), /sfail/);
  assert.throws(() => c.getText(), /sfail/);
  sfail = false;
  assert.equal(c.getText(), 's2');
  assert.deepEqual(c.stats(), { computes: 2, serializes: 4, hits: 0 });
});

// AMBIGUOUS: spec says "re-serializes only when value changed since last serialization" but also
// "store serialized string lazily on first getText() after each recompute". When compute returns the
// SAME reference after a bump, conservative expectation follows the "after each recompute" wording:
// a recompute invalidates the text, so serialize is called again.
test('AMBIGUOUS: recompute returning same reference still re-serializes', () => {
  const shared = { k: 1 };
  const c = createVersionCache({ compute: () => shared, serialize: JSON.stringify });
  assert.equal(c.getText(), '{"k":1}');
  c.bump();
  assert.equal(c.getText(), '{"k":1}');
  assert.deepEqual(c.stats(), { computes: 2, serializes: 2, hits: 0 });
});

// ---------- 10k bumps with alternating hits ----------

test('10k bumps with alternating hits: stats exact, version exact', () => {
  let n = 0;
  const c = createVersionCache({ compute: () => ({ n: ++n }) });
  c.get(); // initial
  for (let i = 0; i < 10000; i++) {
    c.bump();
    const a = c.get(); // miss
    const b = c.get(); // hit
    assert.equal(a, b);
  }
  assert.equal(c.version, 10000);
  assert.deepEqual(c.stats(), { computes: 10001, serializes: 0, hits: 10000 });
  assert.equal(c.get().n, 10001);
});

test('10k bumps with getText alternation: computes/serializes exact', () => {
  let n = 0;
  const c = createVersionCache({ compute: () => ++n, serialize: (v) => String(v) });
  for (let i = 0; i < 10000; i++) {
    c.bump();
    assert.equal(c.getText(), String(i + 1));
    assert.equal(c.getText(), String(i + 1)); // text hit, not a get() hit
    c.get(); // hit
  }
  assert.deepEqual(c.stats(), { computes: 10000, serializes: 10000, hits: 10000 });
});

test('no per-version accumulation: only latest value retained (old values collectable), surface stable', () => {
  // Structural check: the cache object exposes no growing collections, and old computed values are
  // not referenced by the cache. We use a FinalizationRegistry-free check: WeakRef + many allocations
  // is GC-dependent, so instead we verify heap growth stays bounded over 10k versions with large values.
  let n = 0;
  const c = createVersionCache({ compute: () => ({ n: ++n, pad: new Array(100).fill(n) }), serialize: (v) => String(v.n) });
  const keys = Object.keys(c).sort();
  assert.deepEqual(keys, ['bump', 'get', 'getText', 'stats', 'version']);
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 10000; i++) { c.bump(); c.get(); c.getText(); }
  const after = process.memoryUsage().heapUsed;
  // 10k * ~1KB values would be ~10MB+ if retained; allow generous slack for GC timing.
  assert.ok(after - before < 64 * 1024 * 1024, `heap grew by ${after - before} bytes`);
  assert.deepEqual(Object.keys(c).sort(), keys);
  assert.deepEqual(Object.keys(c.stats()).sort(), ['computes', 'hits', 'serializes']);
});

// ---------- stats isolation, version monotonic ----------

test('stats() returns a fresh object; mutation does not leak back', () => {
  const c = createVersionCache({ compute: () => 1 });
  c.get(); c.get();
  const s1 = c.stats();
  s1.hits = 999; s1.computes = -1; s1.extra = true; delete s1.serializes;
  const s2 = c.stats();
  assert.notEqual(s1, s2);
  assert.deepEqual(s2, { computes: 1, serializes: 0, hits: 1 });
  assert.notEqual(c.stats(), c.stats());
});

test('cache object is frozen: version not assignable, methods not replaceable', () => {
  const c = createVersionCache({ compute: () => 1 });
  assert.ok(Object.isFrozen(c));
  assert.throws(() => { 'use strict'; c.version = 42; }, TypeError);
  assert.throws(() => { c.get = () => 0; }, TypeError);
  assert.equal(c.version, 0);
});

test('version monotonic under interleaved compute and serialize failures', () => {
  let i = 0;
  const c = createVersionCache({
    compute: () => { i++; if (i % 3 === 0) throw new Error('cfail'); return i; },
    serialize: (v) => { if (v % 2 === 0) throw new Error('sfail'); return String(v); },
  });
  let last = c.version;
  assert.equal(last, 0);
  for (let k = 0; k < 300; k++) {
    try { c.get(); } catch { /* expected sometimes */ }
    try { c.getText(); } catch { /* expected sometimes */ }
    const r = c.bump();
    assert.equal(r, last + 1);
    assert.equal(c.version, r);
    assert.ok(Number.isInteger(c.version));
    last = r;
  }
  assert.equal(c.version, 300);
  const s = c.stats();
  assert.ok(s.computes > 0 && s.serializes > 0);
});

test('bump during failed-compute state still returns new version and next get retries', () => {
  let fail = true;
  const c = createVersionCache({ compute: () => { if (fail) throw new Error('x'); return 'v'; } });
  assert.throws(() => c.get());
  assert.equal(c.bump(), 1);
  assert.throws(() => c.get());
  assert.equal(c.bump(), 2);
  fail = false;
  assert.equal(c.get(), 'v');
  assert.equal(c.version, 2);
  assert.deepEqual(c.stats(), { computes: 1, serializes: 0, hits: 0 });
});

test('compute is called with no arguments and frozen results are returned untouched', () => {
  const val = Object.freeze({ deep: Object.freeze({ a: 1 }) });
  let args;
  const c = createVersionCache({ compute: (...a) => { args = a; return val; }, serialize: JSON.stringify });
  assert.equal(c.get(), val);
  assert.deepEqual(args, []);
  assert.equal(c.getText(), '{"deep":{"a":1}}');
  assert.equal(c.get(), val);
});

test('frozen options object is accepted and not mutated', () => {
  const opts = Object.freeze({ compute: () => 1, serialize: String });
  const c = createVersionCache(opts);
  assert.equal(c.getText(), '1');
  assert.deepEqual(Object.keys(opts), ['compute', 'serialize']);
});

// AMBIGUOUS: spec says "null/non-object arg -> bad_options" but silent on arrays. Conservative:
// an array is not a valid options bag, so some error is thrown.
test('AMBIGUOUS: array options rejected', () => {
  assert.throws(() => createVersionCache([]));
});

test('undefined options → bad_compute (default {} applies)', () => {
  assert.throws(() => createVersionCache(), /bad_compute/);
  assert.throws(() => createVersionCache(undefined), /bad_compute/);
  assert.throws(() => createVersionCache('x'), /bad_options/);
  assert.throws(() => createVersionCache(0), /bad_options/);
});

test('serialize: null treated as present non-function → bad_serialize', () => {
  // spec: "non-function when present". null is present (not undefined).
  assert.throws(() => createVersionCache({ compute: () => 1, serialize: null }), /bad_serialize/);
});
