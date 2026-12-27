import test from 'node:test';
import assert from 'node:assert/strict';
import { computeWindow } from './window.mjs';

const base = { total: 1000, itemHeight: 40, viewportHeight: 600 };

test('vector 1: top of list', () => {
  const r = computeWindow({ ...base, scrollTop: 0 });
  assert.deepEqual(r, { start: 0, end: 19, offsetY: 0, totalHeight: 40000, visibleCount: 16 });
});

test('vector 2: scrollTop 10000', () => {
  const r = computeWindow({ ...base, scrollTop: 10000 });
  assert.equal(Math.floor(10000 / 40), 250);
  assert.equal(r.start, 247);
  assert.equal(r.end, 269);
  assert.equal(r.offsetY, 9880);
  assert.equal(r.visibleCount, 16);
  assert.equal(r.totalHeight, 40000);
});

test('vector 3: scrollTop beyond max is clamped', () => {
  const r = computeWindow({ ...base, scrollTop: 999999 });
  const clamped = computeWindow({ ...base, scrollTop: 39400 });
  assert.deepEqual(r, clamped);
  assert.equal(r.start, 982);
  assert.equal(r.end, 1000);
  assert.equal(r.visibleCount, 15); // firstVisible 985 → 1000 - 985
  assert.equal(r.offsetY, 982 * 40);
});

test('vector 4: total 0 → all zeros', () => {
  assert.deepEqual(computeWindow({ ...base, total: 0, scrollTop: 0 }),
    { start: 0, end: 0, offsetY: 0, totalHeight: 0, visibleCount: 0 });
  assert.deepEqual(computeWindow({ ...base, total: 0, scrollTop: 5000 }),
    { start: 0, end: 0, offsetY: 0, totalHeight: 0, visibleCount: 0 });
});

test('vector 5: list shorter than viewport', () => {
  const r = computeWindow({ ...base, total: 5, scrollTop: 0 });
  assert.equal(r.visibleCount, 5);
  assert.equal(r.start, 0);
  assert.equal(r.end, 5);
  assert.equal(r.totalHeight, 200);
  // scroll is clamped to 0 when content fits
  assert.deepEqual(computeWindow({ ...base, total: 5, scrollTop: 300 }), r);
});

test('vector 6: overscan 0', () => {
  for (const scrollTop of [0, 10000, 12345.6, 39400, 999999]) {
    const r = computeWindow({ ...base, scrollTop, overscan: 0 });
    const first = Math.floor(Math.min(scrollTop, 39400) / 40);
    assert.equal(r.start, first);
    assert.equal(r.end, first + r.visibleCount);
  }
});

test('vector 7: error codes', () => {
  const ok = { ...base, scrollTop: 0 };
  const cases = [
    [null, 'bad_options'],
    [undefined, 'bad_options'],
    [42, 'bad_options'],
    ['x', 'bad_options'],
    [[], 'bad_options'],
    [{ ...ok, total: -1 }, 'bad_total'],
    [{ ...ok, total: 1.5 }, 'bad_total'],
    [{ ...ok, total: '10' }, 'bad_total'],
    [{ ...ok, total: undefined }, 'bad_total'],
    [{ ...ok, itemHeight: 0 }, 'bad_item_height'],
    [{ ...ok, itemHeight: -4 }, 'bad_item_height'],
    [{ ...ok, itemHeight: 2.5 }, 'bad_item_height'],
    [{ ...ok, viewportHeight: 0 }, 'bad_viewport'],
    [{ ...ok, viewportHeight: 10.1 }, 'bad_viewport'],
    [{ ...ok, scrollTop: -1 }, 'bad_scroll'],
    [{ ...ok, scrollTop: NaN }, 'bad_scroll'],
    [{ ...ok, scrollTop: Infinity }, 'bad_scroll'],
    [{ ...ok, scrollTop: '5' }, 'bad_scroll'],
    [{ ...ok, scrollTop: undefined }, 'bad_scroll'],
    [{ ...ok, overscan: -1 }, 'bad_overscan'],
    [{ ...ok, overscan: 1.5 }, 'bad_overscan'],
    [{ ...ok, overscan: null }, 'bad_overscan'],
  ];
  for (const [arg, code] of cases) {
    assert.throws(() => computeWindow(arg), (e) => e instanceof Error && e.message === code,
      `expected ${code} for ${JSON.stringify(arg)}`);
  }
  assert.throws(() => computeWindow(), { message: 'bad_options' });
});

test('fractional scrollTop is accepted', () => {
  const r = computeWindow({ ...base, scrollTop: 10039.9 });
  assert.equal(r.start, 247);
});

test('monotonicity: start non-decreasing as scrollTop increases', () => {
  for (const overscan of [0, 3, 10]) {
    let prevStart = -1;
    let prevEnd = -1;
    for (let s = 0; s <= 41000; s += 7.5) {
      const r = computeWindow({ ...base, scrollTop: s, overscan });
      assert.ok(r.start >= prevStart);
      assert.ok(r.end >= prevEnd);
      prevStart = r.start;
      prevEnd = r.end;
    }
  }
});

test('bound: end - start ≤ visible + 2*overscan; range within [0,total]', () => {
  const configs = [
    { total: 1000, itemHeight: 40, viewportHeight: 600 },
    { total: 7, itemHeight: 13, viewportHeight: 50 },
    { total: 3, itemHeight: 100, viewportHeight: 1000 },
    { total: 1, itemHeight: 1, viewportHeight: 1 },
  ];
  for (const c of configs) {
    for (const overscan of [0, 1, 3, 50]) {
      for (let s = 0; s < c.total * c.itemHeight + 200; s += 3) {
        const r = computeWindow({ ...c, scrollTop: s, overscan });
        assert.ok(r.end - r.start <= r.visibleCount + 2 * overscan);
        assert.ok(r.start >= 0 && r.start <= r.end && r.end <= c.total);
        assert.equal(r.offsetY, r.start * c.itemHeight);
        assert.equal(r.totalHeight, c.total * c.itemHeight);
      }
    }
  }
});

test('purity: input not mutated, repeated calls equal', () => {
  const input = { ...base, scrollTop: 10000, overscan: 5 };
  const snapshot = structuredClone(input);
  const frozen = Object.freeze({ ...input });
  const a = computeWindow(input);
  const b = computeWindow(frozen);
  assert.deepEqual(input, snapshot);
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
  const noOverscan = { ...base, scrollTop: 0 };
  computeWindow(noOverscan);
  assert.equal('overscan' in noOverscan, false);
});

test('stress: 10k items deterministic', () => {
  const cfg = { total: 10000, itemHeight: 24, viewportHeight: 720 };
  const run = () => {
    const out = [];
    for (let s = 0; s <= 10000 * 24; s += 97) out.push(computeWindow({ ...cfg, scrollTop: s }));
    return out;
  };
  const first = run();
  const second = run();
  assert.deepEqual(first, second);
  const last = computeWindow({ ...cfg, scrollTop: 1e12 });
  assert.equal(last.end, 10000);
  assert.equal(last.start, 10000 - 30 - 3);
});
