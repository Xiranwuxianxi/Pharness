// Adversarial extra tests for digest.mjs (SPEC-W2.md). Do not "fix" failures by editing the module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest } from './digest.mjs';

const DAY = 86400000;
const NOW = 1700000000000;
const FROM7 = NOW - 7 * DAY;
const err = (msg) => (e) => e instanceof Error && e.message === msg;
const run = (created, data = {}) => ({ type: 'run_end', created, data });

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

test('output has exactly the specified keys', () => {
  const d = buildDigest({ events: [], now: NOW });
  assert.deepEqual(Object.keys(d).sort(), [
    'activeItems', 'asks', 'budgetEvents', 'decisions', 'items', 'lessons', 'runs', 'skipped', 'topItems', 'truncated', 'window',
  ]);
  assert.deepEqual(d.window, { from: FROM7, to: NOW, days: 7 });
});

// ---------- window boundaries ----------
test('created exactly at window.from and window.to kept; from-1 and now+1 excluded (not skipped)', () => {
  const d = buildDigest({
    now: NOW,
    events: [run(FROM7, { item: 1 }), run(NOW, { item: 2 }), run(FROM7 - 1, { item: 3 }), run(NOW + 1, { item: 4 })],
  });
  assert.equal(d.runs.total, 2);
  assert.deepEqual(d.topItems, [{ item: 1, runs: 1 }, { item: 2, runs: 1 }]);
  assert.equal(d.skipped, 0, 'out-of-window valid entries are not "skipped"');
});

test('windowDays 1 and 31 valid with matching boundaries', () => {
  for (const w of [1, 31]) {
    const from = NOW - w * DAY;
    const d = buildDigest({ now: NOW, windowDays: w, events: [run(from), run(from - 1)] });
    assert.deepEqual(d.window, { from, to: NOW, days: w });
    assert.equal(d.runs.total, 1);
  }
});

test('windowDays invalid → bad_window', () => {
  for (const w of [0, 32, 1.5, -1, NaN, '7', null, Infinity]) {
    assert.throws(() => buildDigest({ events: [], now: NOW, windowDays: w }), err('bad_window'), String(w));
  }
});

test('windowDays undefined → default 7', () => {
  assert.equal(buildDigest({ events: [], now: NOW, windowDays: undefined }).window.days, 7);
});

test('events non-array → bad_events', () => {
  for (const ev of [undefined, null, {}, 'abc', { length: 0 }, new Set()]) {
    assert.throws(() => buildDigest({ events: ev, now: NOW }), err('bad_events'));
  }
});

test('now non-integer → bad_now', () => {
  for (const n of [undefined, null, 1.5, NaN, '1700000000000', Infinity]) {
    assert.throws(() => buildDigest({ events: [], now: n }), err('bad_now'), String(n));
  }
});

test('missing args object throws bad_now, not TypeError', () => {
  // AMBIGUOUS: unspecified; conservative = spec error code rather than a crash.
  assert.throws(() => buildDigest(), err('bad_now'));
});

test('error precedence: bad_now, then bad_window, then bad_events (spec listing order)', () => {
  // AMBIGUOUS: spec lists the three errors in one rule without explicit precedence; listing order assumed.
  assert.throws(() => buildDigest({ events: null, now: 1.5, windowDays: 0 }), err('bad_now'));
  assert.throws(() => buildDigest({ events: null, now: NOW, windowDays: 0 }), err('bad_window'));
});

// ---------- invalid entry skipping ----------
test('data null / array / string / number / missing → skipped', () => {
  const d = buildDigest({
    now: NOW,
    events: [
      { type: 'ask', created: NOW, data: null },
      { type: 'ask', created: NOW, data: [] },
      { type: 'ask', created: NOW, data: 'x' },
      { type: 'ask', created: NOW, data: 1 },
      { type: 'ask', created: NOW },
      { type: 'ask', created: NOW, data: {} },
    ],
  });
  assert.equal(d.skipped, 5);
  assert.equal(d.asks, 1);
});

test('created float / NaN / string / Infinity / null → skipped', () => {
  const d = buildDigest({
    now: NOW,
    events: [
      run(NOW - 0.5), run(NaN), run(String(NOW)), run(Infinity), run(null), run(undefined), run(NOW - 1),
    ],
  });
  assert.equal(d.skipped, 6);
  assert.equal(d.runs.total, 1);
});

test('non-object entries and bad types skipped (null, array, string, number, wrong-case type)', () => {
  const d = buildDigest({
    now: NOW,
    events: [null, undefined, [], 'run_end', 5, { type: 'RUN_END', created: NOW, data: {} }, { type: 'Run_end', created: NOW, data: {} }],
  });
  assert.equal(d.skipped, 7);
  assert.equal(d.runs.total, 0);
});

test('sparse array holes are skipped', () => {
  // eslint-disable-next-line no-sparse-arrays
  const d = buildDigest({ now: NOW, events: [, run(NOW), ,] });
  assert.equal(d.runs.total, 1);
  assert.equal(d.skipped, 2);
});

test('invalid entry far outside window still counted as skipped', () => {
  // AMBIGUOUS: rule 1 (window) is listed before rule 2 (skip). Conservative reading: validity is checked for
  // every entry, so an invalid entry is "skipped" regardless of its created value.
  const d = buildDigest({ now: NOW, events: [{ type: 'bogus', created: 1, data: {} }] });
  assert.equal(d.skipped, 1);
});

// ---------- lessons exact strings ----------
test('lesson status exact-string matching: "Accepted", " accepted", "PENDING" not counted', () => {
  const L = (status) => ({ type: 'lesson', created: NOW, data: { status } });
  const d = buildDigest({
    now: NOW,
    events: [L('Accepted'), L(' accepted'), L('accepted '), L('PENDING'), L('Dismissed'), L(undefined), L('accepted'), L('pending'), L('dismissed')],
  });
  assert.deepEqual(d.lessons, { accepted: 1, pending: 1, dismissed: 1 });
  assert.equal(d.skipped, 0);
});

test('run status exact strings; other values count only to total', () => {
  const d = buildDigest({
    now: NOW,
    events: [run(NOW, { status: 'OK' }), run(NOW, { status: 'Failed' }), run(NOW, {}), run(NOW, { status: 'ok' }), run(NOW, { status: 'failed' })],
  });
  assert.deepEqual(d.runs, { total: 5, ok: 1, failed: 1 });
});

test('status entries: only exact "done" / "needs_you"', () => {
  const S = (to) => ({ type: 'status', created: NOW, data: { to } });
  const d = buildDigest({ now: NOW, events: [S('Done'), S('needs-you'), S('needsYou'), S('done'), S('needs_you')] });
  assert.deepEqual(d.items, { done: 1, needsYou: 1 });
});

// ---------- items / topItems ----------
test('activeItems / topItems ignore non-integer item values', () => {
  const d = buildDigest({
    now: NOW,
    events: [
      run(NOW, { item: 1 }), run(NOW, { item: '1' }), run(NOW, { item: 1.5 }), run(NOW, { item: NaN }),
      run(NOW, { item: null }), run(NOW, { item: Infinity }), run(NOW, { item: [1] }), run(NOW, { item: 1.0 }),
    ],
  });
  assert.equal(d.runs.total, 8);
  assert.equal(d.activeItems, 1);
  assert.deepEqual(d.topItems, [{ item: 1, runs: 2 }]);
});

test('items from non-run_end entries do not count toward activeItems/topItems', () => {
  const d = buildDigest({
    now: NOW,
    events: [{ type: 'status', created: NOW, data: { item: 7, to: 'done' } }, { type: 'ask', created: NOW, data: { item: 8 } }],
  });
  assert.equal(d.activeItems, 0);
  assert.deepEqual(d.topItems, []);
});

test('topItems: runs desc, then item asc (numeric, incl. negatives and 0), capped at 5', () => {
  const events = [];
  const counts = { 10: 2, 2: 2, [-3]: 2, 0: 1, 100: 3, 9: 1, 1: 1 };
  for (const [item, n] of Object.entries(counts)) for (let i = 0; i < n; i++) events.push(run(NOW, { item: Number(item) }));
  const d = buildDigest({ now: NOW, events });
  assert.equal(d.activeItems, 7);
  assert.deepEqual(d.topItems, [
    { item: 100, runs: 3 },
    { item: -3, runs: 2 },
    { item: 2, runs: 2 },
    { item: 10, runs: 2 },
    { item: 0, runs: 1 },
  ]);
});

test('topItems tie order is numeric, not lexicographic (2 before 10)', () => {
  const d = buildDigest({ now: NOW, events: [run(NOW, { item: 10 }), run(NOW, { item: 2 })] });
  assert.deepEqual(d.topItems.map((x) => x.item), [2, 10]);
});

// ---------- truncation ----------
test('5001 entries: oldest dropped, truncated true', () => {
  const events = [];
  for (let i = 0; i < 5001; i++) events.push(run(NOW - i, { item: i === 5000 ? 999999 : 1 }));
  const d = buildDigest({ now: NOW, events });
  assert.equal(d.truncated, true);
  assert.equal(d.runs.total, 5000);
  assert.equal(d.activeItems, 1, 'the oldest entry (item 999999) was the one dropped');
});

test('5001 entries with oldest placed FIRST in array: still the oldest is dropped', () => {
  const events = [run(NOW - 10000, { item: 42 })];
  for (let i = 0; i < 5000; i++) events.push(run(NOW, { item: 1 }));
  const d = buildDigest({ now: NOW, events });
  assert.equal(d.truncated, true);
  assert.deepEqual(d.topItems, [{ item: 1, runs: 5000 }]);
});

test('5001 entries all with equal created: stable — the LAST (index 5000) is dropped', () => {
  const events = [];
  for (let i = 0; i < 5001; i++) events.push(run(NOW, { item: i === 5000 ? 7 : i === 0 ? 3 : 1 }));
  const d = buildDigest({ now: NOW, events });
  assert.equal(d.truncated, true);
  assert.equal(d.runs.total, 5000);
  const items = d.topItems.map((x) => x.item);
  assert.ok(items.includes(3), 'first entry kept');
  assert.ok(!items.includes(7), 'last tied entry dropped');
});

test('tie at the cut line among mixed created values keeps earlier original index', () => {
  // 4999 newer entries, then two entries tied at the oldest timestamp: index 4999 kept, index 5000 dropped.
  const events = [];
  for (let i = 0; i < 4999; i++) events.push(run(NOW, { item: 1 }));
  events.push(run(NOW - 5, { item: 50 }));
  events.push(run(NOW - 5, { item: 60 }));
  const d = buildDigest({ now: NOW, events });
  const items = d.topItems.map((x) => x.item);
  assert.ok(items.includes(50));
  assert.ok(!items.includes(60));
});

test('exactly 5000 entries → truncated false; invalid/out-of-window entries do not count toward 5000', () => {
  const events = [];
  for (let i = 0; i < 5000; i++) events.push(run(NOW));
  events.push(run(NOW + 1), { type: 'bogus', created: NOW, data: {} });
  const d = buildDigest({ now: NOW, events });
  assert.equal(d.truncated, false);
  assert.equal(d.runs.total, 5000);
  assert.equal(d.skipped, 1);
});

test('truncation applies to counters of all types (asks dropped when oldest)', () => {
  const events = [{ type: 'ask', created: NOW - 100, data: {} }];
  for (let i = 0; i < 5000; i++) events.push({ type: 'decision', created: NOW, data: {} });
  const d = buildDigest({ now: NOW, events });
  assert.equal(d.asks, 0);
  assert.equal(d.decisions, 5000);
});

// ---------- immutability / purity ----------
test('deep-frozen inputs: no throw, identical result to unfrozen; input not reordered', () => {
  const mk = () => {
    const ev = [];
    for (let i = 0; i < 5003; i++) ev.push(run(NOW - (i % 7), { item: i % 9, status: i % 2 ? 'ok' : 'failed' }));
    ev.push({ type: 'lesson', created: NOW, data: { status: 'pending' } }, null, { type: 'x', created: 1, data: {} });
    return ev;
  };
  const plain = mk();
  const frozen = deepFreeze(mk());
  const snapshot = JSON.stringify(frozen);
  const a = buildDigest(deepFreeze({ events: frozen, now: NOW, windowDays: 7 }));
  assert.deepEqual(a, buildDigest({ events: plain, now: NOW }));
  assert.equal(JSON.stringify(frozen), snapshot);
});

test('purity: repeated calls deep-equal; result objects not shared between calls', () => {
  const events = [run(NOW, { item: 1, status: 'ok' })];
  const a = buildDigest({ events, now: NOW });
  const b = buildDigest({ events, now: NOW });
  assert.deepEqual(a, b);
  a.runs.total = 99;
  a.topItems.push({ item: 0, runs: 0 });
  assert.deepEqual(buildDigest({ events, now: NOW }), b);
  assert.deepEqual(JSON.parse(JSON.stringify(b)), b);
});
