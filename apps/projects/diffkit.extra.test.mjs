// Adversarial extra tests for diffkit.mjs against SPEC-W9.md (Task W10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stableHash, appendOnly } from './diffkit.mjs';

const HEX8 = /^[0-9a-f]{8}$/;

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// Reference FNV-1a over canonical JSON-like string, to cross-check one vector independently.
function refFnv(str) {
  let h = 0x811c9dc5;
  for (const b of Buffer.from(str, 'utf8')) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

// ================= stableHash =================

test('stableHash: key permutation at 5 levels deep is hash-equal', () => {
  const a = { a: { b: { c: { d: { e: 1, f: 2 }, g: 3 }, h: 4 }, i: 5 }, j: 6 };
  const b = { j: 6, a: { i: 5, b: { h: 4, c: { g: 3, d: { f: 2, e: 1 } } } } };
  assert.equal(stableHash(a), stableHash(b));
  const c = structuredClone(a); c.a.b.c.d.e = 99;
  assert.notEqual(stableHash(a), stableHash(c));
});

test('stableHash: key permutation inside arrays inside objects at depth 5', () => {
  const a = { l1: [{ l3: { l4: [{ x: 1, y: 2 }] , z: 0 } }] };
  const b = { l1: [{ l3: { z: 0, l4: [{ y: 2, x: 1 }] } }] };
  assert.equal(stableHash(a), stableHash(b));
});

test('stableHash: array order matters', () => {
  assert.notEqual(stableHash([1, 2, 3]), stableHash([3, 2, 1]));
  assert.notEqual(stableHash([{ a: 1 }, { b: 2 }]), stableHash([{ b: 2 }, { a: 1 }]));
  assert.notEqual(stableHash({ k: [1, 2] }), stableHash({ k: [2, 1] }));
});

test("stableHash: numeric string vs number distinct ('1' vs 1)", () => {
  assert.notEqual(stableHash('1'), stableHash(1));
  assert.notEqual(stableHash({ a: '1' }), stableHash({ a: 1 }));
  assert.notEqual(stableHash(['1']), stableHash([1]));
  assert.notEqual(stableHash('true'), stableHash(true));
  assert.notEqual(stableHash('null'), stableHash(null));
  assert.notEqual(stableHash('NaN'), stableHash(NaN));
  assert.notEqual(stableHash('Inf'), stableHash(Infinity));
  assert.notEqual(stableHash('0'), stableHash(-0));
});

test('stableHash: empty object vs empty array distinct; nested too', () => {
  assert.notEqual(stableHash({}), stableHash([]));
  assert.notEqual(stableHash({ a: {} }), stableHash({ a: [] }));
  assert.notEqual(stableHash([{}]), stableHash([[]]));
  assert.notEqual(stableHash({}), stableHash(null));
  assert.notEqual(stableHash([]), stableHash(''));
});

test('stableHash: very long strings (100k) deterministic and sensitive to last char', () => {
  const s = 'ab'.repeat(50000);
  const h1 = stableHash(s);
  const h2 = stableHash('ab'.repeat(50000));
  assert.equal(h1, h2);
  assert.match(h1, HEX8);
  assert.notEqual(h1, stableHash(s.slice(0, -1) + 'c'));
  assert.equal(stableHash({ big: s }), stableHash({ big: s }));
  // independent cross-check of the canonical form for a string
  assert.equal(h1, refFnv(JSON.stringify(s)));
});

test('stableHash: unicode/emoji keys and values deterministic and permutation-stable', () => {
  const a = { '😀': '值', 'é': '🚀🚀', '中文': { 'ß': 'ΩΩ' } };
  const b = { '中文': { 'ß': 'ΩΩ' }, 'é': '🚀🚀', '😀': '值' };
  assert.equal(stableHash(a), stableHash(b));
  assert.match(stableHash(a), HEX8);
  assert.notEqual(stableHash({ '😀': 1 }), stableHash({ '😁': 1 }));
  // NFC vs NFD are different strings → different hashes
  assert.notEqual(stableHash('é'), stableHash('e\u0301'));
});

test('stableHash: lone surrogates are distinct (no lossy U+FFFD collapse)', () => {
  assert.notEqual(stableHash('\ud800'), stableHash('\ud801'));
  assert.notEqual(stableHash('\ud800'), stableHash('\ufffd'));
  assert.notEqual(stableHash({ '\udc00': 1 }), stableHash({ '\udc01': 1 }));
});

test('stableHash: -0 vs 0 equal at every position', () => {
  assert.equal(stableHash(-0), stableHash(0));
  assert.equal(stableHash([-0]), stableHash([0]));
  assert.equal(stableHash({ a: -0 }), stableHash({ a: 0 }));
});

test('stableHash: NaN token stable and distinct from other numbers/null', () => {
  assert.equal(stableHash(NaN), stableHash(NaN));
  assert.equal(stableHash(NaN), stableHash(Number('x')));
  assert.equal(stableHash({ a: NaN }), stableHash({ a: 0 / 0 }));
  assert.notEqual(stableHash(NaN), stableHash(null));
  assert.notEqual(stableHash(NaN), stableHash(0));
  assert.notEqual(stableHash(Infinity), stableHash(-Infinity));
  assert.notEqual(stableHash(Infinity), stableHash(NaN));
  // canonical token per spec
  assert.equal(stableHash(NaN), refFnv('NaN'));
  assert.equal(stableHash(Infinity), refFnv('Inf'));
  assert.equal(stableHash(-Infinity), refFnv('-Inf'));
});

test('stableHash: floats use String(n)', () => {
  assert.equal(stableHash(0.1), refFnv('0.1'));
  assert.equal(stableHash(1e21), refFnv('1e+21'));
  assert.notEqual(stableHash(0.1 + 0.2), stableHash(0.3));
});

test('stableHash: shared (non-circular) references do not throw circular', () => {
  const x = { v: 1 };
  assert.doesNotThrow(() => stableHash({ a: x, b: x }));
  assert.doesNotThrow(() => stableHash([x, x, [x]]));
  assert.equal(stableHash({ a: x, b: x }), stableHash({ a: { v: 1 }, b: { v: 1 } }));
});

test('stableHash: deep circular detection', () => {
  const o = { a: { b: { c: {} } } };
  o.a.b.c.back = o;
  assert.throws(() => stableHash(o), /circular/);
  const arr = [1, [2]];
  arr[1].push(arr);
  assert.throws(() => stableHash(arr), /circular/);
});

test('stableHash: non-plain values rejected with bad_value', () => {
  for (const v of [new Map(), new Set(), new Date(0), /x/, new Number(1), new String('s'),
    Symbol('s'), () => 1, { f() {} }.f, new (class A {})(), { a: new Map() }, [new Date()]]) {
    assert.throws(() => stableHash(v), /bad_value/);
  }
});

test('stableHash: null-prototype object accepted, equal to plain', () => {
  const o = Object.create(null); o.b = 2; o.a = 1;
  assert.equal(stableHash(o), stableHash({ a: 1, b: 2 }));
});

test('stableHash: undefined property omitted; sparse/undefined array slot is null', () => {
  assert.equal(stableHash({ a: undefined }), stableHash({}));
  // eslint-disable-next-line no-sparse-arrays
  assert.equal(stableHash([1, , 3]), stableHash([1, null, 3]));
});

// AMBIGUOUS: spec lists undefined as a supported type but only defines it inside objects/arrays.
// Conservative: top-level undefined hashes like null (consistent with array-slot rule), no throw.
test('AMBIGUOUS: top-level undefined hashes equal to null', () => {
  assert.equal(stableHash(undefined), stableHash(null));
});

// AMBIGUOUS: BigInt is not listed among supported types; conservative: it throws.
test('AMBIGUOUS: bigint rejected', () => {
  assert.throws(() => stableHash(10n));
});

test('stableHash: frozen deep input accepted, purity (two calls equal, input unchanged)', () => {
  const input = deepFreeze({ z: [1, { y: 'q', x: [NaN, -0] }], a: { b: null } });
  const snapshot = JSON.stringify(input);
  const h1 = stableHash(input);
  const h2 = stableHash(input);
  assert.equal(h1, h2);
  assert.equal(JSON.stringify(input), snapshot);
  assert.match(h1, HEX8);
});

// ================= appendOnly =================

const E = (id, body, role) => (role === undefined ? { id, body } : { id, body, role });

test('appendOnly: role mismatch in prefix → false', () => {
  assert.deepEqual(
    appendOnly([E(1, 'a', 'user')], [E(1, 'a', 'assistant'), E(2, 'b')]),
    { append: false, newIds: [] },
  );
  assert.deepEqual(
    appendOnly([E(1, 'a', 'user')], [E(1, 'a'), E(2, 'b')]),
    { append: false, newIds: [] },
  );
});

test("appendOnly: role absent vs '' are equal", () => {
  assert.deepEqual(appendOnly([E(1, 'a')], [E(1, 'a', ''), E(2, 'b')]), { append: true, newIds: [2] });
  assert.deepEqual(appendOnly([E(1, 'a', '')], [E(1, 'a'), E(2, 'b')]), { append: true, newIds: [2] });
  assert.deepEqual(appendOnly([{ id: 1, body: 'a', role: undefined }], [E(1, 'a', ''), E(2, 'b')]),
    { append: true, newIds: [2] });
});

test('appendOnly: id float / string / NaN / Infinity → bad_input (prev and next)', () => {
  for (const id of [1.5, '1', NaN, Infinity, null, undefined, 1n]) {
    assert.throws(() => appendOnly([{ id, body: 'a' }], [E(1, 'a'), E(2, 'b')]), /bad_input/);
    assert.throws(() => appendOnly([E(1, 'a')], [E(1, 'a'), { id, body: 'b' }]), /bad_input/);
  }
});

test('appendOnly: integer-valued float 1.0 and negative / zero ids are valid integers', () => {
  assert.deepEqual(appendOnly([{ id: 1.0, body: 'a' }], [E(1, 'a'), E(0, 'b'), E(-3, 'c')]),
    { append: true, newIds: [0, -3] });
});

test('appendOnly: body non-string → bad_input', () => {
  for (const body of [1, null, undefined, {}, ['a'], true, new String('a')]) {
    assert.throws(() => appendOnly([{ id: 1, body }], [E(1, 'a'), E(2, 'b')]), /bad_input/);
    assert.throws(() => appendOnly([], [{ id: 1, body }]), /bad_input/);
  }
});

test('appendOnly: role non-string → bad_input', () => {
  for (const role of [1, {}, true]) {
    assert.throws(() => appendOnly([], [{ id: 1, body: 'a', role }]), /bad_input/);
  }
});

// AMBIGUOUS: role: null — spec says "role optional string"; null is neither absent nor a string.
// Conservative: reject as malformed.
test('AMBIGUOUS: role null → bad_input', () => {
  assert.throws(() => appendOnly([], [{ id: 1, body: 'a', role: null }]), /bad_input/);
});

test('appendOnly: malformed containers → bad_input', () => {
  for (const bad of [null, undefined, {}, 'abc', { length: 1, 0: E(1, 'a') }]) {
    assert.throws(() => appendOnly(bad, [E(1, 'a')]), /bad_input/);
    assert.throws(() => appendOnly([], bad), /bad_input/);
  }
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => appendOnly([], [E(1, 'a'), , E(3, 'c')]), /bad_input/);
  assert.throws(() => appendOnly([], [null]), /bad_input/);
  assert.throws(() => appendOnly([], [[1, 'a']]), /bad_input/);
});

test('appendOnly: validation happens even when result would be false by length', () => {
  // prev longer than next but next malformed → still bad_input
  assert.throws(() => appendOnly([E(1, 'a'), E(2, 'b')], [{ id: 'x', body: 'a' }]), /bad_input/);
});

test('appendOnly: prev longer than next → false', () => {
  assert.deepEqual(appendOnly([E(1, 'a'), E(2, 'b')], [E(1, 'a')]), { append: false, newIds: [] });
  assert.deepEqual(appendOnly([E(1, 'a')], []), { append: false, newIds: [] });
});

test('appendOnly: delete / reorder / id change in prefix → false', () => {
  const prev = [E(1, 'a'), E(2, 'b')];
  assert.deepEqual(appendOnly(prev, [E(2, 'b'), E(1, 'a'), E(3, 'c')]), { append: false, newIds: [] });
  assert.deepEqual(appendOnly(prev, [E(1, 'a'), E(3, 'c'), E(4, 'd')]), { append: false, newIds: [] });
  assert.deepEqual(appendOnly(prev, [E(1, 'a'), E(9, 'b'), E(3, 'c')]), { append: false, newIds: [] });
  assert.deepEqual(appendOnly(prev, [E(1, 'a'), E(2, 'b '), E(3, 'c')]), { append: false, newIds: [] });
});

// AMBIGUOUS: spec is silent on duplicate ids in the appended part (or duplicating a prefix id).
// Conservative expectation = actual behavior: no uniqueness check, ids reported verbatim in order.
test('AMBIGUOUS: duplicate ids in appended part are allowed and reported verbatim', () => {
  assert.deepEqual(appendOnly([E(1, 'a')], [E(1, 'a'), E(2, 'b'), E(2, 'c')]), { append: true, newIds: [2, 2] });
  assert.deepEqual(appendOnly([E(1, 'a')], [E(1, 'a'), E(1, 'dup')]), { append: true, newIds: [1] });
});

test('appendOnly: extra fields on entries are ignored for comparison', () => {
  assert.deepEqual(
    appendOnly([{ id: 1, body: 'a', meta: 1 }], [{ id: 1, body: 'a', meta: 2 }, E(2, 'b')]),
    { append: true, newIds: [2] },
  );
});

test('appendOnly: 10k prefix + 1 appended under 1s', () => {
  const prev = Array.from({ length: 10000 }, (_, i) => E(i, 'm' + i, i % 2 ? 'user' : undefined));
  const next = [...prev.map((e) => ({ ...e })), E(10000, 'new')];
  const t0 = performance.now();
  const r = appendOnly(prev, next);
  const dt = performance.now() - t0;
  assert.deepEqual(r, { append: true, newIds: [10000] });
  assert.ok(dt < 1000, `took ${dt}ms`);
});

test('appendOnly: 10k prefix with edit at last prefix index → false, under 1s', () => {
  const prev = Array.from({ length: 10000 }, (_, i) => E(i, 'm' + i));
  const next = [...prev.slice(0, 9999), E(9999, 'changed'), E(10000, 'x')];
  const t0 = performance.now();
  assert.deepEqual(appendOnly(prev, next), { append: false, newIds: [] });
  assert.ok(performance.now() - t0 < 1000);
});

test('appendOnly: frozen inputs accepted, not mutated, purity (deep-equal results, fresh arrays)', () => {
  const prev = deepFreeze([E(1, 'a', 'user')]);
  const next = deepFreeze([E(1, 'a', 'user'), E(2, 'b'), E(3, 'c', '')]);
  const snapP = JSON.stringify(prev);
  const snapN = JSON.stringify(next);
  const r1 = appendOnly(prev, next);
  const r2 = appendOnly(prev, next);
  assert.deepEqual(r1, { append: true, newIds: [2, 3] });
  assert.deepEqual(r1, r2);
  assert.notEqual(r1.newIds, r2.newIds);
  r1.newIds.push(99);
  assert.deepEqual(appendOnly(prev, next).newIds, [2, 3]);
  assert.equal(JSON.stringify(prev), snapP);
  assert.equal(JSON.stringify(next), snapN);
});

test('appendOnly: false results do not share a mutable newIds array across calls', () => {
  const r1 = appendOnly([], []);
  r1.newIds.push(1);
  assert.deepEqual(appendOnly([], []), { append: false, newIds: [] });
});
