import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVersionCache } from './vcache.mjs';

test('vector 1: basic hit/miss and bump', () => {
  let n = 0;
  const c = createVersionCache({ compute: () => ({ n: ++n }) });
  const a = c.get();
  assert.equal(a.n, 1);
  const b = c.get();
  assert.equal(b.n, 1);
  assert.equal(b, a);
  assert.equal(c.stats().hits, 1);
  assert.equal(c.stats().computes, 1);
  assert.equal(c.bump(), 1);
  assert.equal(c.get().n, 2);
  assert.deepEqual(c.stats(), { computes: 2, serializes: 0, hits: 1 });
});

test('vector 2: reference identity when unchanged', () => {
  const c = createVersionCache({ compute: () => ({ k: [1, 2] }) });
  const a = c.get();
  assert.ok(c.get() === a);
  assert.ok(c.get() === a);
});

test('vector 3: compute error after good value -> retried, not stale', () => {
  let fail = false;
  let n = 0;
  const c = createVersionCache({
    compute: () => {
      if (fail) throw new Error('boom');
      return { n: ++n };
    },
  });
  const v1 = c.get();
  assert.equal(v1.n, 1);
  fail = true;
  c.bump();
  assert.throws(() => c.get(), /boom/);
  assert.throws(() => c.get(), /boom/); // still retrying, never serves stale V1
  fail = false;
  const v2 = c.get();
  assert.notEqual(v2, v1);
  assert.equal(v2.n, 2);
  assert.equal(c.get(), v2);
  assert.deepEqual(c.stats(), { computes: 2, serializes: 0, hits: 1 });
});

test('vector 3b: compute error without bump also marks stale', () => {
  let fail = false;
  let n = 0;
  const c = createVersionCache({
    compute: () => {
      if (fail) throw new Error('boom');
      return { n: ++n };
    },
  });
  c.get();
  c.bump();
  fail = true;
  assert.throws(() => c.get());
  fail = false;
  assert.equal(c.get().n, 2);
});

test('vector 4: compute error with no prior value', () => {
  let calls = 0;
  let fail = true;
  const c = createVersionCache({
    compute: () => {
      calls++;
      if (fail) throw new Error('nope');
      return { ok: true };
    },
  });
  assert.throws(() => c.get(), /nope/);
  assert.equal(c.stats().computes, 0);
  assert.throws(() => c.get(), /nope/);
  assert.equal(calls, 2);
  assert.equal(c.stats().computes, 0);
  assert.equal(c.stats().hits, 0);
  fail = false;
  assert.deepEqual(c.get(), { ok: true });
  assert.equal(c.stats().computes, 1);
});

test('vector 5: serialize lazily and only on change', () => {
  let x = 1;
  const c = createVersionCache({ compute: () => ({ x }), serialize: (v) => JSON.stringify(v) });
  assert.equal(c.getText(), '{"x":1}');
  assert.equal(c.getText(), '{"x":1}');
  assert.equal(c.stats().serializes, 1);
  c.bump();
  x = 2;
  assert.equal(c.getText(), '{"x":2}');
  assert.equal(c.stats().serializes, 2);
  assert.equal(c.stats().computes, 2);
});

test('serialize is lazy: get() alone never serializes', () => {
  const c = createVersionCache({ compute: () => ({ a: 1 }), serialize: (v) => JSON.stringify(v) });
  c.get();
  c.bump();
  c.get();
  assert.equal(c.stats().serializes, 0);
  assert.equal(c.getText(), '{"a":1}');
  assert.equal(c.stats().serializes, 1);
});

test('vector 6: getText without serialize throws no_serialize', () => {
  const c = createVersionCache({ compute: () => 1 });
  assert.throws(() => c.getText(), { message: 'no_serialize' });
  assert.equal(c.stats().computes, 0);
});

test('vector 7: serialize throws -> value stays cached, getText retries', () => {
  let failSer = true;
  let serCalls = 0;
  const c = createVersionCache({
    compute: () => ({ y: 7 }),
    serialize: (v) => {
      serCalls++;
      if (failSer) throw new Error('ser');
      return JSON.stringify(v);
    },
  });
  const v = c.get();
  assert.throws(() => c.getText(), /ser/);
  assert.equal(c.get(), v); // hit, no recompute
  assert.equal(c.stats().computes, 1);
  assert.equal(c.stats().hits, 1);
  failSer = false;
  assert.equal(c.getText(), '{"y":7}');
  assert.equal(serCalls, 2);
  assert.equal(c.getText(), '{"y":7}');
  assert.equal(serCalls, 2);
  assert.deepEqual(c.stats(), { computes: 1, serializes: 2, hits: 1 });
});

test('vector 8: option validation errors', () => {
  assert.throws(() => createVersionCache(null), { message: 'bad_options' });
  assert.throws(() => createVersionCache(5), { message: 'bad_options' });
  assert.throws(() => createVersionCache('x'), { message: 'bad_options' });
  assert.throws(() => createVersionCache(), { message: 'bad_compute' });
  assert.throws(() => createVersionCache({}), { message: 'bad_compute' });
  assert.throws(() => createVersionCache({ compute: 5 }), { message: 'bad_compute' });
  assert.throws(() => createVersionCache({ compute: () => 1, serialize: 5 }), {
    message: 'bad_serialize',
  });
  assert.throws(() => createVersionCache({ compute: () => 1, serialize: null }), {
    message: 'bad_serialize',
  });
});

test('vector 9: version monotonic; stats fresh object', () => {
  let fail = false;
  const c = createVersionCache({
    compute: () => {
      if (fail) throw new Error('f');
      return {};
    },
  });
  assert.equal(c.version, 0);
  assert.equal(c.bump(), 1);
  assert.equal(c.bump(), 2);
  c.get();
  fail = true;
  assert.equal(c.bump(), 3);
  assert.throws(() => c.get());
  assert.equal(c.bump(), 4); // bump in failed state still works
  assert.equal(c.version, 4);

  const s1 = c.stats();
  const s2 = c.stats();
  assert.notEqual(s1, s2);
  s1.computes = 999;
  s1.hits = 999;
  s1.serializes = 999;
  assert.deepEqual(c.stats(), { computes: 1, serializes: 0, hits: 0 });
});

test('1000 bumps + gets -> computes 1001, hits 0', () => {
  let n = 0;
  const c = createVersionCache({ compute: () => ({ n: ++n }) });
  c.get();
  for (let i = 0; i < 1000; i++) {
    c.bump();
    c.get();
  }
  assert.deepEqual(c.stats(), { computes: 1001, serializes: 0, hits: 0 });
  assert.equal(c.version, 1000);
  assert.equal(c.get().n, 1001);
});

test('interleaved hit/miss counts exact', () => {
  const c = createVersionCache({ compute: () => ({}) });
  let expHits = 0;
  let expComputes = 0;
  let stale = true;
  for (let i = 0; i < 300; i++) {
    if (i % 7 === 0) {
      c.bump();
      stale = true;
    }
    const gets = (i % 3) + 1;
    for (let g = 0; g < gets; g++) {
      c.get();
      if (stale) {
        expComputes++;
        stale = false;
      } else {
        expHits++;
      }
    }
  }
  assert.deepEqual(c.stats(), { computes: expComputes, serializes: 0, hits: expHits });
});

test('no mutation of computed objects', () => {
  const src = { a: 1, nested: { b: [1, 2, 3] } };
  const snapshot = JSON.stringify(src);
  const c = createVersionCache({ compute: () => src, serialize: (v) => JSON.stringify(v) });
  assert.equal(c.get(), src);
  c.getText();
  c.bump();
  c.get();
  c.getText();
  assert.equal(JSON.stringify(src), snapshot);
  assert.ok(!Object.isFrozen(src));
});

test('options object is not mutated', () => {
  const opts = { compute: () => 1, serialize: String };
  const keys = Object.keys(opts);
  createVersionCache(opts).getText();
  assert.deepEqual(Object.keys(opts), keys);
});

test('bump inside compute leaves result stale for next get', () => {
  let n = 0;
  let c;
  c = createVersionCache({
    compute: () => {
      n++;
      if (n === 1) c.bump();
      return { n };
    },
  });
  assert.equal(c.get().n, 1);
  assert.equal(c.get().n, 2);
  assert.equal(c.get().n, 2);
});
