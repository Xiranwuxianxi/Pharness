// W16 adversarial extra tests for route.mjs (spec: SPEC-W14.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickMember } from './route.mjs';

const NOW = 1700000000000;

function mk(over = {}) {
  return {
    id: 'x', kind: 'cli', scenes: ['work'], tags: [], authorized: true, neutralCapable: false,
    quota: { exhausted: false, resetAt: null }, ...over,
  };
}
function deepFreeze(o) {
  if (o && typeof o === 'object') { Object.values(o).forEach(deepFreeze); Object.freeze(o); }
  return o;
}
const run = (members, extra = {}) => pickMember({ members, scene: 'work', now: NOW, ...extra });

// ---- quota edges ----
test('resetAt === now exactly -> eligible', () => {
  const r = run([mk({ id: 'a', quota: { exhausted: true, resetAt: NOW } })]);
  assert.deepEqual(r, { chosen: 'a', ranked: ['a'], reasons: { a: 'ok' } });
});

test('resetAt now-1 -> eligible', () => {
  assert.equal(run([mk({ id: 'a', quota: { exhausted: true, resetAt: NOW - 1 } })]).reasons.a, 'ok');
});

test('resetAt now+1 -> cooldown', () => {
  assert.equal(run([mk({ id: 'a', quota: { exhausted: true, resetAt: NOW + 1 } })]).reasons.a, 'quota_cooldown');
});

test('exhausted false with future resetAt -> resetAt ignored, eligible', () => {
  const r = run([mk({ id: 'a', quota: { exhausted: false, resetAt: NOW + 999999 } })]);
  assert.equal(r.reasons.a, 'ok');
  assert.equal(r.chosen, 'a');
});

test('reset-passed member ranks normally (no penalty)', () => {
  const r = run([
    mk({ id: 'b', quota: { exhausted: false, resetAt: null } }),
    mk({ id: 'a', quota: { exhausted: true, resetAt: NOW - 5 } }),
  ]);
  assert.deepEqual(r.ranked, ['a', 'b']);
});

// ---- needNeutral / empty ----
test('needNeutral with all-neutral members -> ranked by kind, preferred, id', () => {
  const members = [
    mk({ id: 'h1', kind: 'http', neutralCapable: true, tags: ['preferred'] }),
    mk({ id: 'c2', kind: 'cli', neutralCapable: true }),
    mk({ id: 'a2', kind: 'acp', neutralCapable: true }),
    mk({ id: 'c1', kind: 'cli', neutralCapable: true }),
    mk({ id: 'c9', kind: 'cli', neutralCapable: true, tags: ['x', 'preferred'] }),
    mk({ id: 'a1', kind: 'acp', neutralCapable: true }),
  ];
  const r = run(members, { needNeutral: true });
  assert.deepEqual(r.ranked, ['c9', 'c1', 'c2', 'a1', 'a2', 'h1']);
  assert.equal(r.chosen, 'c9');
  assert.ok(Object.values(r.reasons).every((v) => v === 'ok'));
});

test('empty members -> chosen null, ranked [], reasons {}', () => {
  assert.deepEqual(run([]), { chosen: null, ranked: [], reasons: {} });
  assert.deepEqual(run([], { needNeutral: true }), { chosen: null, ranked: [], reasons: {} });
});

test('neutral_required beats quota codes', () => {
  const r = run([mk({ id: 'a', quota: { exhausted: true, resetAt: null } })], { needNeutral: true });
  assert.equal(r.reasons.a, 'neutral_required');
});

// ---- validation / spec-silent ----
test('AMBIGUOUS: duplicate ids -> actual throws bad_member', () => {
  // AMBIGUOUS: spec silent on duplicate ids; impl rejects them as bad_member.
  assert.throws(() => run([mk({ id: 'a' }), mk({ id: 'a', kind: 'acp' })]), { message: 'bad_member' });
});

test('member with extra fields -> ignored', () => {
  const r = run([mk({ id: 'a', extra: 1, priority: 99, quota: { exhausted: false, resetAt: null, foo: 'bar' } })]);
  assert.deepEqual(r, { chosen: 'a', ranked: ['a'], reasons: { a: 'ok' } });
});

test('scenes empty array -> valid member, scene_mismatch', () => {
  const r = run([mk({ id: 'a', scenes: [] })]);
  assert.deepEqual(r, { chosen: null, ranked: [], reasons: { a: 'scene_mismatch' } });
});

test('tags with non-string entries -> bad_member', () => {
  for (const tags of [[1], ['preferred', null], [undefined], [{}], [['preferred']]]) {
    assert.throws(() => run([mk({ id: 'a', tags })]), { message: 'bad_member' });
  }
});

test('scenes with non-string entries -> bad_member', () => {
  assert.throws(() => run([mk({ id: 'a', scenes: ['work', 7] })]), { message: 'bad_member' });
});

test('sparse members array (hole) -> bad_member', () => {
  const arr = [mk({ id: 'a' })];
  arr.length = 2;
  assert.throws(() => run(arr), { message: 'bad_member' });
});

test('quota resetAt non-integer -> bad_member', () => {
  for (const resetAt of [1.5, '1', undefined, NaN, Infinity]) {
    assert.throws(() => run([mk({ id: 'a', quota: { exhausted: true, resetAt } })]), { message: 'bad_member' });
  }
});

test('AMBIGUOUS: non-boolean needNeutral -> bad_options', () => {
  // AMBIGUOUS: spec gives no error code for invalid needNeutral; impl throws bad_options.
  assert.throws(() => run([mk()], { needNeutral: 'yes' }), { message: 'bad_options' });
});

test('AMBIGUOUS: invalid member and invalid scene together -> bad_member checked first', () => {
  // AMBIGUOUS: validation order unspecified.
  assert.throws(() => pickMember({ members: [{}], scene: '', now: 0 }), { message: 'bad_member' });
});

test("'Preferred' (wrong case) is not preferred", () => {
  const r = run([mk({ id: 'b', tags: ['Preferred'] }), mk({ id: 'a' })]);
  assert.deepEqual(r.ranked, ['a', 'b']);
});

test("id '__proto__' becomes own key in reasons", () => {
  const r = run([mk({ id: '__proto__' })]);
  assert.ok(Object.hasOwn(r.reasons, '__proto__'));
  assert.equal(r.reasons['__proto__'], 'ok');
  assert.equal(r.chosen, '__proto__');
});

test('id ordering is code-unit lexicographic (uppercase before lowercase)', () => {
  const r = run([mk({ id: 'b' }), mk({ id: 'B' }), mk({ id: 'a' })]);
  assert.deepEqual(r.ranked, ['B', 'a', 'b']);
});

// ---- stress / immutability ----
test('100 members: deterministic ranking independent of input order, frozen inputs', () => {
  const kinds = ['cli', 'acp', 'http'];
  const build = () => Array.from({ length: 100 }, (_, i) => mk({
    id: `m${String(i).padStart(3, '0')}`,
    kind: kinds[(i * 7) % 3],
    tags: i % 5 === 0 ? ['preferred'] : [],
    authorized: i % 11 !== 0,
    scenes: i % 13 === 0 ? ['other'] : ['work'],
    neutralCapable: i % 2 === 0,
    quota: i % 17 === 0 ? { exhausted: true, resetAt: null }
      : i % 19 === 0 ? { exhausted: true, resetAt: NOW + 1 }
      : i % 23 === 0 ? { exhausted: true, resetAt: NOW } : { exhausted: false, resetAt: null },
  }));
  const fwd = deepFreeze(build());
  const rev = deepFreeze(build().reverse());
  const snapshot = JSON.stringify(fwd);
  const r1 = pickMember(deepFreeze({ members: fwd, scene: 'work', now: NOW }));
  const r2 = pickMember(deepFreeze({ members: rev, scene: 'work', now: NOW }));
  const r3 = pickMember({ members: fwd, scene: 'work', now: NOW });
  assert.deepEqual(r1.ranked, r2.ranked);
  assert.deepEqual(r1, r3);
  assert.equal(r1.chosen, r1.ranked[0]);
  assert.equal(Object.keys(r1.reasons).length, 100);
  assert.equal(JSON.stringify(fwd), snapshot);
  // verify ranking invariant independently
  const rank = { cli: 0, acp: 1, http: 2 };
  const byId = new Map(fwd.map((m) => [m.id, m]));
  for (let i = 1; i < r1.ranked.length; i++) {
    const a = byId.get(r1.ranked[i - 1]); const b = byId.get(r1.ranked[i]);
    const key = (m) => [rank[m.kind], m.tags.includes('preferred') ? 0 : 1, m.id];
    const ka = key(a); const kb = key(b);
    assert.ok(ka[0] < kb[0] || (ka[0] === kb[0] && (ka[1] < kb[1] || (ka[1] === kb[1] && ka[2] < kb[2]))));
  }
  // every eligible member has reason ok and vice versa
  const okIds = Object.entries(r1.reasons).filter(([, v]) => v === 'ok').map(([k]) => k).sort();
  assert.deepEqual([...r1.ranked].sort(), okIds);
  assert.equal(r1.reasons.m023, 'ok'); // resetAt === now
  assert.equal(r1.reasons.m019, 'quota_cooldown');
  assert.equal(r1.reasons.m017, 'quota_exhausted');
  assert.equal(r1.reasons.m011, 'unauthorized');
  assert.equal(r1.reasons.m013, 'scene_mismatch');
});

test('frozen inputs with needNeutral do not throw', () => {
  const opts = deepFreeze({ members: [mk({ id: 'a', neutralCapable: true })], scene: 'work', now: NOW, needNeutral: true });
  assert.equal(pickMember(opts).chosen, 'a');
});
