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
const A = (o = {}) => mk({ id: 'a', kind: 'cli', ...o });
const B = (o = {}) => mk({ id: 'b', kind: 'acp', tags: ['preferred'], neutralCapable: true, ...o });

function deepFreeze(o) {
  if (o && typeof o === 'object') { Object.values(o).forEach(deepFreeze); Object.freeze(o); }
  return o;
}

// ---- Fixed vectors ----
test('V1: cli beats acp even with preferred tag', () => {
  const r = pickMember({ members: [A(), B()], scene: 'work', now: NOW });
  assert.deepEqual(r, { chosen: 'a', ranked: ['a', 'b'], reasons: { a: 'ok', b: 'ok' } });
});

test('V2: a unauthorized -> b', () => {
  const r = pickMember({ members: [A({ authorized: false }), B()], scene: 'work', now: NOW });
  assert.equal(r.chosen, 'b');
  assert.equal(r.reasons.a, 'unauthorized');
  assert.deepEqual(r.ranked, ['b']);
});

test('V3: a quota exhausted with resetAt null -> quota_exhausted', () => {
  const r = pickMember({ members: [A({ quota: { exhausted: true, resetAt: null } }), B()], scene: 'work', now: NOW });
  assert.equal(r.reasons.a, 'quota_exhausted');
  assert.equal(r.chosen, 'b');
});

test('V4: cooldown vs reset passed (resetAt === now is eligible)', () => {
  const r1 = pickMember({ members: [A({ quota: { exhausted: true, resetAt: NOW + 1000 } }), B()], scene: 'work', now: NOW });
  assert.equal(r1.reasons.a, 'quota_cooldown');
  assert.equal(r1.chosen, 'b');
  const r2 = pickMember({ members: [A({ quota: { exhausted: true, resetAt: NOW } }), B()], scene: 'work', now: NOW });
  assert.equal(r2.reasons.a, 'ok');
  assert.equal(r2.chosen, 'a');
  const r3 = pickMember({ members: [A({ quota: { exhausted: true, resetAt: NOW - 1 } }), B()], scene: 'work', now: NOW });
  assert.equal(r3.reasons.a, 'ok');
});

test('V5: needNeutral filters, no fallback', () => {
  const r = pickMember({ members: [A(), B()], scene: 'work', now: NOW, needNeutral: true });
  assert.equal(r.chosen, 'b');
  assert.equal(r.reasons.a, 'neutral_required');
  assert.deepEqual(r.ranked, ['b']);
  const r2 = pickMember({ members: [A(), B({ neutralCapable: false })], scene: 'work', now: NOW, needNeutral: true });
  assert.equal(r2.chosen, null);
  assert.deepEqual(r2.ranked, []);
  assert.deepEqual(r2.reasons, { a: 'neutral_required', b: 'neutral_required' });
});

test('V6: unknown scene -> all scene_mismatch', () => {
  const r = pickMember({ members: [A(), B()], scene: 'review', now: NOW });
  assert.deepEqual(r, { chosen: null, ranked: [], reasons: { a: 'scene_mismatch', b: 'scene_mismatch' } });
});

test('V7: kind ranking http/acp/cli ids z/m/a', () => {
  const r = pickMember({
    members: [mk({ id: 'z', kind: 'http' }), mk({ id: 'm', kind: 'acp' }), mk({ id: 'a', kind: 'cli' })],
    scene: 'work', now: NOW,
  });
  assert.deepEqual(r.ranked, ['a', 'm', 'z']);
  assert.equal(r.chosen, 'a');
  // cli first regardless of id
  const r2 = pickMember({
    members: [mk({ id: 'a', kind: 'http' }), mk({ id: 'b', kind: 'acp' }), mk({ id: 'z', kind: 'cli' })],
    scene: 'work', now: NOW,
  });
  assert.deepEqual(r2.ranked, ['z', 'b', 'a']);
});

test('V8: errors', () => {
  const ok = { members: [A()], scene: 'work', now: NOW };
  for (const bad of [null, undefined, 1, 'x', [], true]) {
    assert.throws(() => pickMember(bad), { message: 'bad_options' });
  }
  assert.throws(() => pickMember({ ...ok, needNeutral: 'yes' }), { message: 'bad_options' });
  for (const members of [undefined, null, {}, 'a', 3]) {
    assert.throws(() => pickMember({ ...ok, members }), { message: 'bad_members' });
  }
  const badMembers = [
    null, 5, [], mk({ id: '' }), mk({ id: 3 }), (({ id, ...rest }) => rest)(mk()),
    mk({ kind: 'grpc' }), mk({ kind: undefined }), mk({ scenes: 'work' }), mk({ scenes: [1] }),
    mk({ tags: null }), mk({ tags: [null] }), mk({ authorized: 'true' }), mk({ neutralCapable: 1 }),
    mk({ quota: null }), mk({ quota: [] }), mk({ quota: { exhausted: 'no', resetAt: null } }),
    mk({ quota: { exhausted: true, resetAt: 1.5 } }), mk({ quota: { exhausted: true } }),
    mk({ quota: { exhausted: false, resetAt: '1' } }),
  ];
  for (const m of badMembers) {
    assert.throws(() => pickMember({ ...ok, members: [A(), m] }), { message: 'bad_member' });
  }
  assert.throws(() => pickMember({ ...ok, members: [A(), A()] }), { message: 'bad_member' }, 'duplicate id');
  for (const scene of [undefined, '', 3, null, ['work']]) {
    assert.throws(() => pickMember({ ...ok, scene }), { message: 'bad_scene' });
  }
  for (const now of [undefined, 0, -1, 1.5, '1', NaN, Infinity, null]) {
    assert.throws(() => pickMember({ ...ok, now }), { message: 'bad_now' });
  }
});

// ---- Precedence ----
test('precedence: unauthorized beats everything', () => {
  const r = pickMember({
    members: [A({ authorized: false, scenes: ['other'], quota: { exhausted: true, resetAt: null } })],
    scene: 'work', now: NOW, needNeutral: true,
  });
  assert.equal(r.reasons.a, 'unauthorized');
  const r2 = pickMember({ members: [A({ authorized: false, quota: { exhausted: true, resetAt: NOW + 5 } })], scene: 'work', now: NOW });
  assert.equal(r2.reasons.a, 'unauthorized');
});

test('precedence: scene_mismatch beats neutral and quota', () => {
  const r = pickMember({
    members: [A({ scenes: ['x'], quota: { exhausted: true, resetAt: null } })],
    scene: 'work', now: NOW, needNeutral: true,
  });
  assert.equal(r.reasons.a, 'scene_mismatch');
});

test('precedence: neutral_required beats quota codes', () => {
  const r = pickMember({
    members: [A({ quota: { exhausted: true, resetAt: null } }), mk({ id: 'c', quota: { exhausted: true, resetAt: NOW + 1 } })],
    scene: 'work', now: NOW, needNeutral: true,
  });
  assert.deepEqual(r.reasons, { a: 'neutral_required', c: 'neutral_required' });
});

test('needNeutral false/default does not require neutral', () => {
  const r = pickMember({ members: [A()], scene: 'work', now: NOW, needNeutral: false });
  assert.equal(r.chosen, 'a');
});

// ---- Ranking tie-breaks ----
test('tie-break: preferred within kind, then id ascending', () => {
  const r = pickMember({
    members: [
      mk({ id: 'd', kind: 'acp' }), mk({ id: 'c', kind: 'acp', tags: ['preferred'] }),
      mk({ id: 'b', kind: 'acp' }), mk({ id: 'e', kind: 'acp', tags: ['x', 'preferred'] }),
    ],
    scene: 'work', now: NOW,
  });
  assert.deepEqual(r.ranked, ['c', 'e', 'b', 'd']);
});

test('tie-break: id order is code-unit lexicographic', () => {
  const r = pickMember({
    members: ['b', 'B', 'a10', 'a2', 'a'].map((id) => mk({ id })),
    scene: 'work', now: NOW,
  });
  assert.deepEqual(r.ranked, ['B', 'a', 'a10', 'a2', 'b']);
});

test('empty members -> null', () => {
  assert.deepEqual(pickMember({ members: [], scene: 'work', now: NOW }), { chosen: null, ranked: [], reasons: {} });
});

// ---- Purity ----
test('frozen inputs are accepted and not mutated', () => {
  const opts = deepFreeze({ members: [mk({ id: 'z', kind: 'http' }), B(), A()], scene: 'work', now: NOW });
  const snapshot = JSON.stringify(opts);
  const r = pickMember(opts);
  assert.deepEqual(r.ranked, ['a', 'b', 'z']);
  assert.equal(JSON.stringify(opts), snapshot);
  assert.deepEqual(opts.members.map((m) => m.id), ['z', 'b', 'a']);
});

test('special ids become own keys in reasons', () => {
  const r = pickMember({ members: [mk({ id: '__proto__' }), mk({ id: 'constructor' })], scene: 'work', now: NOW });
  assert.deepEqual(Object.keys(r.reasons), ['__proto__', 'constructor']);
  assert.equal(Object.getPrototypeOf(r.reasons), Object.prototype);
});

// ---- Stress ----
function genMembers(n, seed) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const kinds = ['cli', 'acp', 'http'];
  const out = [];
  for (let i = 0; i < n; i++) {
    const exhausted = rnd() < 0.3;
    const rr = rnd();
    out.push({
      id: `m${String(i).padStart(3, '0')}`,
      kind: kinds[Math.floor(rnd() * 3)],
      scenes: rnd() < 0.8 ? ['work', 'chat'] : ['chat'],
      tags: rnd() < 0.3 ? ['preferred'] : [],
      authorized: rnd() < 0.85,
      neutralCapable: rnd() < 0.5,
      quota: { exhausted, resetAt: rr < 0.33 ? null : rr < 0.66 ? NOW + 1000 : NOW - 1000 },
    });
  }
  return out;
}

test('100-member stress: deterministic, order-independent, reasons complete', () => {
  const members = deepFreeze(genMembers(100, 42));
  for (const needNeutral of [false, true]) {
    const r1 = pickMember({ members, scene: 'work', now: NOW, needNeutral });
    const r2 = pickMember({ members, scene: 'work', now: NOW, needNeutral });
    assert.deepEqual(r1, r2);
    const reversed = members.slice().reverse();
    const r3 = pickMember({ members: reversed, scene: 'work', now: NOW, needNeutral });
    assert.deepEqual(r3.ranked, r1.ranked);
    assert.equal(r3.chosen, r1.chosen);

    // reasons covers every input id exactly once
    const keys = Object.keys(r1.reasons);
    assert.equal(keys.length, 100);
    assert.deepEqual(keys.slice().sort(), members.map((m) => m.id).sort());

    // ranked == ok ids, correctly ordered
    const okIds = keys.filter((k) => r1.reasons[k] === 'ok');
    assert.deepEqual(r1.ranked.slice().sort(), okIds.sort());
    const byId = new Map(members.map((m) => [m.id, m]));
    const rank = { cli: 0, acp: 1, http: 2 };
    for (let i = 1; i < r1.ranked.length; i++) {
      const p = byId.get(r1.ranked[i - 1]), c = byId.get(r1.ranked[i]);
      const kp = [rank[p.kind], p.tags.includes('preferred') ? 0 : 1, p.id];
      const kc = [rank[c.kind], c.tags.includes('preferred') ? 0 : 1, c.id];
      assert.ok(kp[0] < kc[0] || (kp[0] === kc[0] && (kp[1] < kc[1] || (kp[1] === kc[1] && kp[2] < kc[2]))));
    }
    assert.equal(r1.chosen, r1.ranked.length ? r1.ranked[0] : null);

    // every eligible member satisfies all filters
    for (const id of r1.ranked) {
      const m = byId.get(id);
      assert.ok(m.authorized && m.scenes.includes('work'));
      if (needNeutral) assert.ok(m.neutralCapable);
      if (m.quota.exhausted) assert.ok(m.quota.resetAt !== null && m.quota.resetAt <= NOW);
    }
  }
});
