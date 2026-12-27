import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stableHash, appendOnly } from './diffkit.mjs';

const HEX8 = /^[0-9a-f]{8}$/;

function deepFreeze(o) {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

// ---- Fixed vectors ----

test('V1: key order independence', () => {
  assert.equal(stableHash({ a: 1, b: 'x' }), stableHash({ b: 'x', a: 1 }));
});

test('V2: value change changes hash', () => {
  assert.notEqual(stableHash({ a: 1 }), stableHash({ a: 2 }));
});

test('V3: undefined properties omitted', () => {
  assert.equal(stableHash({ a: undefined, b: 1 }), stableHash({ b: 1 }));
});

test('V4: undefined array slot equals null', () => {
  assert.equal(stableHash([1, undefined, 2]), stableHash([1, null, 2]));
});

test('V5: NaN stable, -0 equals 0', () => {
  assert.equal(stableHash(NaN), stableHash(NaN));
  assert.equal(stableHash(-0), stableHash(0));
});

test('V6: nested key permutations at all levels', () => {
  const base = stableHash({ x: { k: [1, { z: true }] } });
  assert.equal(stableHash({ x: { k: [1, { z: true }] } }), base);
  const a = { y: 2, x: { m: 'q', k: [1, { z: true, w: null }] } };
  const b = { x: { k: [1, { w: null, z: true }], m: 'q' }, y: 2 };
  assert.equal(stableHash(a), stableHash(b));
  // array order matters
  assert.notEqual(stableHash({ x: { k: [{ z: true }, 1] } }), base);
});

test('V7: simple append', () => {
  assert.deepEqual(
    appendOnly([{ id: 1, body: 'a' }], [{ id: 1, body: 'a' }, { id: 2, body: 'b' }]),
    { append: true, newIds: [2] },
  );
});

test('V8: prefix edit is not append', () => {
  assert.deepEqual(
    appendOnly([{ id: 1, body: 'a' }], [{ id: 1, body: 'EDIT' }, { id: 2, body: 'b' }]),
    { append: false, newIds: [] },
  );
});

test('V9: empty cases', () => {
  assert.deepEqual(appendOnly([], []), { append: false, newIds: [] });
  assert.deepEqual(appendOnly([], [{ id: 5, body: 'n' }]), { append: true, newIds: [5] });
});

test('V10: errors', () => {
  assert.throws(() => stableHash(() => 1), { message: 'bad_value' });
  assert.throws(() => stableHash(new Date()), { message: 'bad_value' });
  assert.throws(() => stableHash({ d: new Date() }), { message: 'bad_value' });
  assert.throws(() => stableHash(new Map()), { message: 'bad_value' });
  assert.throws(() => stableHash(Symbol('s')), { message: 'bad_value' });
  class K { constructor() { this.a = 1; } }
  assert.throws(() => stableHash(new K()), { message: 'bad_value' });
  assert.throws(() => stableHash({ f() {} }), { message: 'bad_value' });

  const c = { a: 1 };
  c.self = c;
  assert.throws(() => stableHash(c), { message: 'circular' });
  const arr = [1];
  arr.push(arr);
  assert.throws(() => stableHash(arr), { message: 'circular' });

  assert.throws(() => appendOnly('x', []), { message: 'bad_input' });
  assert.throws(() => appendOnly([], null), { message: 'bad_input' });
  assert.throws(() => appendOnly([{ body: 'a' }], [{ id: 1, body: 'a' }]), { message: 'bad_input' });
  assert.throws(() => appendOnly([], [{ id: 1.5, body: 'a' }]), { message: 'bad_input' });
  assert.throws(() => appendOnly([], [{ id: 1, body: 2 }]), { message: 'bad_input' });
  assert.throws(() => appendOnly([], [{ id: 1, body: 'a', role: 3 }]), { message: 'bad_input' });
  assert.throws(() => appendOnly([], [null]), { message: 'bad_input' });
});

// ---- Additional requirements ----

test('shared (non-circular) references are allowed', () => {
  const s = { v: 1 };
  assert.equal(stableHash({ a: s, b: s }), stableHash({ a: { v: 1 }, b: { v: 1 } }));
});

test('hash output format', () => {
  const values = [null, undefined, 0, -0, 1, 1.5, NaN, Infinity, -Infinity, '', 'x', true, false,
    [], {}, [1, 2], { a: 1 }, { x: { k: [1, { z: true }] } }, '中文', Object.create(null)];
  for (const v of values) assert.match(stableHash(v), HEX8);
});

test('distinctness across vectors and type tokens', () => {
  const values = [null, 0, 1, -1, 1.5, NaN, Infinity, -Infinity, '', '0', 'NaN', 'Inf', 'null',
    true, false, 'true', [], {}, [null], [0], { a: 1 }, { a: 2 }, { a: '1' }, { b: 1 },
    { a: 1, b: 'x' }, [1, null, 2], [1, 2], { x: { k: [1, { z: true }] } },
    { x: { k: [1, { z: false }] } }];
  const hashes = values.map(stableHash);
  assert.equal(new Set(hashes).size, values.length);
});

test('deterministic and number semantics', () => {
  assert.equal(stableHash({ n: 1.25 }), stableHash({ n: 1.25 }));
  assert.equal(stableHash(Infinity), stableHash(Infinity));
  assert.notEqual(stableHash(Infinity), stableHash(-Infinity));
  assert.equal(stableHash(null), stableHash(undefined));
});

test('deep nesting key permutation', () => {
  function build(depth, reverse) {
    let node = { leaf: depth, arr: [depth, { q: 'v' }] };
    for (let d = depth - 1; d >= 0; d--) {
      const entries = [['child', node], ['id', d], ['name', 'n' + d], ['flag', d % 2 === 0]];
      if (reverse) entries.reverse();
      node = Object.fromEntries(entries);
    }
    return node;
  }
  const h1 = stableHash(build(50, false));
  const h2 = stableHash(build(50, true));
  assert.equal(h1, h2);
  const changed = build(50, true);
  let n = changed;
  for (let i = 0; i < 49; i++) n = n.child;
  n.child.leaf = 999;
  assert.notEqual(stableHash(changed), h1);
});

test('1000-message prefix + 1 appended', () => {
  const prev = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, body: 'm' + i, role: i % 2 ? 'user' : 'assistant' }));
  const next = prev.map((m) => ({ ...m })).concat([{ id: 1001, body: 'new' }]);
  const r = appendOnly(prev, next);
  assert.equal(r.append, true);
  assert.equal(r.newIds.length, 1);
  assert.deepEqual(r.newIds, [1001]);
  const edited = next.map((m) => ({ ...m }));
  edited[500].body = 'x';
  assert.deepEqual(appendOnly(prev, edited), { append: false, newIds: [] });
});

test('delete, reorder, role change, equal arrays, shorter next', () => {
  const prev = [{ id: 1, body: 'a' }, { id: 2, body: 'b', role: 'user' }];
  assert.deepEqual(appendOnly(prev, [{ id: 2, body: 'b', role: 'user' }, { id: 3, body: 'c' }, { id: 4, body: 'd' }]), { append: false, newIds: [] });
  assert.deepEqual(appendOnly(prev, [{ id: 2, body: 'b', role: 'user' }, { id: 1, body: 'a' }, { id: 3, body: 'c' }]), { append: false, newIds: [] });
  assert.deepEqual(appendOnly(prev, [{ id: 1, body: 'a' }, { id: 2, body: 'b', role: 'bot' }, { id: 3, body: 'c' }]), { append: false, newIds: [] });
  assert.deepEqual(appendOnly(prev, prev.map((m) => ({ ...m }))), { append: false, newIds: [] });
  assert.deepEqual(appendOnly(prev, [{ id: 1, body: 'a' }]), { append: false, newIds: [] });
  // missing role equals empty-string role
  assert.deepEqual(appendOnly([{ id: 1, body: 'a' }], [{ id: 1, body: 'a', role: '' }, { id: 2, body: 'b' }]), { append: true, newIds: [2] });
});

test('non-mutation of inputs (frozen objects)', () => {
  const obj = deepFreeze({ b: [1, { d: 2, c: undefined }], a: 'x' });
  const h = stableHash(obj);
  assert.match(h, HEX8);
  assert.deepEqual(Object.keys(obj), ['b', 'a']);
  const prev = deepFreeze([{ id: 1, body: 'a' }]);
  const next = deepFreeze([{ id: 1, body: 'a' }, { id: 2, body: 'b' }]);
  assert.deepEqual(appendOnly(prev, next), { append: true, newIds: [2] });
  assert.equal(next.length, 2);
  assert.equal(prev.length, 1);
});
