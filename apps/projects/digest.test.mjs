import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest } from './digest.mjs';

const NOW = 1700000000000;
const FROM = 1699395200000;

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function fixedEvents() {
  return [
    { type: 'run_end', created: 1699999999000, data: { item: 1, status: 'ok' } },
    { type: 'run_end', created: 1699999998000, data: { item: 1, status: 'failed' } },
    { type: 'run_end', created: 1699999997000, data: { item: 2, status: 'ok' } },
    { type: 'status', created: 1699999996000, data: { item: 1, to: 'done' } },
    { type: 'status', created: 1699999995000, data: { item: 2, to: 'needs_you' } },
    { type: 'lesson', created: 1699999994000, data: { status: 'accepted' } },
    { type: 'ask', created: 1699999993000, data: { item: 2 } },
    { type: 'run_end', created: 1699000000000, data: { item: 9, status: 'ok' } },
    { type: 'bogus', created: 1699999992000, data: {} },
    { type: 'run_end', created: 'x', data: { item: 3 } },
  ];
}

const EMPTY = {
  window: { from: FROM, to: NOW, days: 7 },
  runs: { total: 0, ok: 0, failed: 0 },
  items: { done: 0, needsYou: 0 },
  decisions: 0,
  budgetEvents: 0,
  lessons: { accepted: 0, pending: 0, dismissed: 0 },
  asks: 0,
  activeItems: 0,
  topItems: [],
  skipped: 0,
  truncated: false,
};

test('fixed vector deep-equal', () => {
  assert.deepEqual(buildDigest({ events: fixedEvents(), now: NOW, windowDays: 7 }), {
    window: { from: 1699395200000, to: 1700000000000, days: 7 },
    runs: { total: 3, ok: 2, failed: 1 },
    items: { done: 1, needsYou: 1 },
    decisions: 0,
    budgetEvents: 0,
    lessons: { accepted: 1, pending: 0, dismissed: 0 },
    asks: 1,
    activeItems: 2,
    topItems: [{ item: 1, runs: 2 }, { item: 2, runs: 1 }],
    skipped: 2,
    truncated: false,
  });
});

test('windowDays defaults to 7', () => {
  assert.deepEqual(
    buildDigest({ events: fixedEvents(), now: NOW }),
    buildDigest({ events: fixedEvents(), now: NOW, windowDays: 7 }),
  );
});

test('throws bad_now', () => {
  for (const now of [undefined, '1', 1.5, NaN, null]) {
    assert.throws(() => buildDigest({ events: [], now }), { message: 'bad_now' });
  }
});

test('throws bad_window for 0, 32, 1.5', () => {
  for (const windowDays of [0, 32, 1.5, '7']) {
    assert.throws(() => buildDigest({ events: [], now: NOW, windowDays }), {
      message: 'bad_window',
    });
  }
});

test('throws bad_events', () => {
  for (const events of [undefined, null, {}, 'x']) {
    assert.throws(() => buildDigest({ events, now: NOW }), { message: 'bad_events' });
  }
});

test('window edges: from kept, now kept, now+1 excluded', () => {
  const ev = (created) => ({ type: 'ask', created, data: {} });
  assert.equal(buildDigest({ events: [ev(FROM)], now: NOW }).asks, 1);
  assert.equal(buildDigest({ events: [ev(NOW)], now: NOW }).asks, 1);
  assert.equal(buildDigest({ events: [ev(NOW + 1)], now: NOW }).asks, 0);
  assert.equal(buildDigest({ events: [ev(FROM - 1)], now: NOW }).asks, 0);
});

test('empty events -> all zero', () => {
  assert.deepEqual(buildDigest({ events: [], now: NOW }), EMPTY);
});

test('invalid entries are skipped', () => {
  const events = [
    null,
    42,
    'str',
    [],
    { type: 'ask', created: NOW, data: null },
    { type: 'ask', created: NOW, data: [] },
    { type: 'ask', created: NOW + 0.5, data: {} },
    { type: 'nope', created: NOW, data: {} },
    { created: NOW, data: {} },
  ];
  const d = buildDigest({ events, now: NOW });
  assert.equal(d.skipped, events.length);
  assert.equal(d.asks, 0);
});

test('truncation: 5001 valid entries -> 5000 most recent kept', () => {
  // oldest entry is an 'ask'; the rest are run_end. Oldest must be dropped.
  const events = [];
  for (let i = 0; i < 5000; i++) {
    events.push({ type: 'run_end', created: NOW - i, data: { item: 1, status: 'ok' } });
  }
  events.push({ type: 'ask', created: NOW - 5000, data: {} });
  const d = buildDigest({ events, now: NOW });
  assert.equal(d.truncated, true);
  assert.equal(d.runs.total, 5000);
  assert.equal(d.asks, 0);

  // exactly 5000 -> not truncated
  const d2 = buildDigest({ events: events.slice(0, 5000), now: NOW });
  assert.equal(d2.truncated, false);
  assert.equal(d2.runs.total, 5000);
});

test('truncation ties keep original order', () => {
  const events = [];
  for (let i = 0; i < 5000; i++) events.push({ type: 'decision', created: NOW, data: {} });
  events.push({ type: 'budget', created: NOW, data: {} });
  const d = buildDigest({ events, now: NOW });
  assert.equal(d.truncated, true);
  assert.equal(d.decisions, 5000);
  assert.equal(d.budgetEvents, 0);
});

test('non-mutation: deep-frozen inputs succeed', () => {
  const events = deepFreeze(fixedEvents());
  const args = deepFreeze({ events, now: NOW, windowDays: 7 });
  const before = JSON.stringify(events);
  const d = buildDigest(args);
  assert.equal(d.runs.total, 3);
  assert.equal(JSON.stringify(events), before);
});

test('purity: two calls deep-equal and JSON-serializable', () => {
  const events = fixedEvents();
  const a = buildDigest({ events, now: NOW });
  const b = buildDigest({ events, now: NOW });
  assert.deepEqual(a, b);
  assert.deepEqual(JSON.parse(JSON.stringify(a)), a);
});

test('topItems tie-break and cap at 5', () => {
  const events = [];
  // items 7..1 each with 1 run (inserted descending), item 9 with 3 runs
  for (let item = 7; item >= 1; item--) {
    events.push({ type: 'run_end', created: NOW, data: { item } });
  }
  for (let i = 0; i < 3; i++) events.push({ type: 'run_end', created: NOW, data: { item: 9 } });
  events.push({ type: 'run_end', created: NOW, data: { item: '5' } }); // non-integer ignored
  events.push({ type: 'run_end', created: NOW, data: {} }); // missing item ignored
  const d = buildDigest({ events, now: NOW });
  assert.deepEqual(d.topItems, [
    { item: 9, runs: 3 },
    { item: 1, runs: 1 },
    { item: 2, runs: 1 },
    { item: 3, runs: 1 },
    { item: 4, runs: 1 },
  ]);
  assert.equal(d.activeItems, 8);
  assert.equal(d.runs.total, 12);
  assert.equal(d.runs.ok, 0);
  assert.equal(d.runs.failed, 0);
});

test('lessons and status: other values ignored', () => {
  const events = [
    { type: 'lesson', created: NOW, data: { status: 'pending' } },
    { type: 'lesson', created: NOW, data: { status: 'dismissed' } },
    { type: 'lesson', created: NOW, data: { status: 'Accepted' } },
    { type: 'status', created: NOW, data: { to: 'running' } },
  ];
  const d = buildDigest({ events, now: NOW });
  assert.deepEqual(d.lessons, { accepted: 0, pending: 1, dismissed: 1 });
  assert.deepEqual(d.items, { done: 0, needsYou: 0 });
});
