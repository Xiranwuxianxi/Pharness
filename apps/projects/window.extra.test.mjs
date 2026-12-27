// Adversarial extra tests for window.mjs against SPEC-W11.md (Task W12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeWindow } from './window.mjs';

// Independent oracle written straight from the SPEC-W11 formulas.
function oracle({ total, itemHeight, viewportHeight, scrollTop, overscan = 3 }) {
  if (total === 0) return { start: 0, end: 0, offsetY: 0, totalHeight: 0, visibleCount: 0 };
  const totalHeight = total * itemHeight;
  const clamped = Math.min(Math.max(scrollTop, 0), Math.max(0, totalHeight - viewportHeight));
  const firstVisible = Math.floor(clamped / itemHeight);
  const visibleCount = Math.min(total - firstVisible, Math.ceil(viewportHeight / itemHeight) + 1);
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(total, firstVisible + visibleCount + overscan);
  return { start, end, offsetY: start * itemHeight, totalHeight, visibleCount };
}

const base = { total: 1000, itemHeight: 40, viewportHeight: 600 };
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof Error && e.message === code);

// ---------- fractional scrollTop ----------

test('fractional scrollTop 0.5 floors to firstVisible 0', () => {
  const r = computeWindow({ ...base, scrollTop: 0.5 });
  assert.deepEqual(r, oracle({ ...base, scrollTop: 0.5 }));
  assert.equal(r.start, 0);
  assert.equal(r.end, 19);
});

test('fractional scrollTop 39.999 still firstVisible 0; 40 flips to 1', () => {
  const a = computeWindow({ ...base, scrollTop: 39.999, overscan: 0 });
  const b = computeWindow({ ...base, scrollTop: 40, overscan: 0 });
  assert.equal(a.start, 0);
  assert.equal(b.start, 1);
  assert.ok(b.start >= a.start && b.end >= a.end);
});

test('fractional sweep across boundaries is monotonic and matches oracle', () => {
  let prev = null;
  for (let s = 0; s <= 200; s += 0.25) {
    for (const d of [-1e-9, 0, 1e-9]) {
      const st = Math.max(0, s + d);
      const r = computeWindow({ ...base, scrollTop: st });
      assert.deepEqual(r, oracle({ ...base, scrollTop: st }));
      if (prev && st >= prev.st) {
        assert.ok(r.start >= prev.r.start, `start regressed at ${st}`);
        assert.ok(r.end >= prev.r.end, `end regressed at ${st}`);
      }
      prev = { st, r };
    }
  }
});

test('fractional offsetY is still integer multiple of itemHeight', () => {
  const r = computeWindow({ ...base, scrollTop: 1234.567 });
  assert.equal(r.offsetY, r.start * 40);
  assert.ok(Number.isInteger(r.offsetY));
});

// ---------- viewport larger than content ----------

test('viewportHeight > totalHeight: visibleCount=total, start 0, end total', () => {
  for (const scrollTop of [0, 1, 100, 1e9]) {
    const r = computeWindow({ total: 7, itemHeight: 10, viewportHeight: 1000, scrollTop });
    assert.deepEqual(r, { start: 0, end: 7, offsetY: 0, totalHeight: 70, visibleCount: 7 });
  }
});

test('viewportHeight == totalHeight exactly: maxScroll 0', () => {
  const r = computeWindow({ total: 10, itemHeight: 10, viewportHeight: 100, scrollTop: 50 });
  assert.deepEqual(r, { start: 0, end: 10, offsetY: 0, totalHeight: 100, visibleCount: 10 });
});

// ---------- large totals ----------

test('itemHeight 1, total 1e6, scrollTop near/at/beyond max: end<=total, finite', () => {
  const o = { total: 1e6, itemHeight: 1, viewportHeight: 100 };
  for (const scrollTop of [999899, 999899.5, 999900, 999901, 1e6, 1e12]) {
    const r = computeWindow({ ...o, scrollTop });
    assert.deepEqual(r, oracle({ ...o, scrollTop }));
    assert.ok(r.end <= 1e6);
    assert.ok(r.start >= 0 && r.start <= r.end);
    assert.ok(Number.isFinite(r.offsetY));
    assert.equal(r.totalHeight, 1e6);
  }
  const atMax = computeWindow({ ...o, scrollTop: 1e12 });
  assert.deepEqual(atMax, { start: 999897, end: 1e6, offsetY: 999897, totalHeight: 1e6, visibleCount: 100 });
});

test('AMBIGUOUS: total*itemHeight beyond MAX_SAFE_INTEGER still yields end<=total', () => {
  // AMBIGUOUS: spec does not bound total*itemHeight; only checking sane invariants.
  const r = computeWindow({ total: 2 ** 50, itemHeight: 64, viewportHeight: 1000, scrollTop: 1e300 });
  assert.ok(r.end <= 2 ** 50);
  assert.ok(r.start <= r.end);
});

// ---------- overscan ----------

test('overscan larger than total clamps to start 0, end total', () => {
  for (const scrollTop of [0, 50, 1e6]) {
    const r = computeWindow({ total: 5, itemHeight: 20, viewportHeight: 40, scrollTop, overscan: 1000 });
    assert.equal(r.start, 0);
    assert.equal(r.end, 5);
    assert.equal(r.offsetY, 0);
  }
});

test('end - start <= visibleCount + 2*overscan for many overscans', () => {
  for (const overscan of [0, 1, 3, 17, 500]) {
    for (const scrollTop of [0, 333, 20000, 39400]) {
      const r = computeWindow({ ...base, scrollTop, overscan });
      assert.ok(r.end - r.start <= r.visibleCount + 2 * overscan);
    }
  }
});

// ---------- exact boundaries ----------

test('scrollTop exactly k*itemHeight -> firstVisible k (overscan 0)', () => {
  for (const k of [0, 1, 2, 10, 250, 984, 985]) {
    const r = computeWindow({ ...base, scrollTop: k * 40, overscan: 0 });
    assert.equal(r.start, k, `k=${k}`);
  }
});

test('k*itemHeight minus epsilon -> firstVisible k-1', () => {
  for (const k of [1, 2, 10, 250]) {
    const r = computeWindow({ ...base, scrollTop: k * 40 - 0.001, overscan: 0 });
    assert.equal(r.start, k - 1);
  }
});

// ---------- clamping ----------

test('negative scrollTop is an error (bad_scroll), not clamped', () => {
  for (const s of [-1, -0.0001, -Infinity]) {
    throwsCode(() => computeWindow({ ...base, scrollTop: s }), 'bad_scroll');
  }
});

test('AMBIGUOUS: -0 scrollTop accepted as 0', () => {
  // AMBIGUOUS: -0 < 0 is false, so it passes validation; spec silent.
  const r = computeWindow({ ...base, scrollTop: -0 });
  assert.equal(r.start, 0);
});

test('scrollTop == totalHeight clamps to maxScroll', () => {
  const r = computeWindow({ ...base, scrollTop: 40000 });
  const m = computeWindow({ ...base, scrollTop: 39400 });
  assert.deepEqual(r, m);
  assert.equal(r.start, 982);
  assert.equal(r.end, 1000);
});

test('NaN / Infinity / non-number scrollTop -> bad_scroll', () => {
  for (const s of [NaN, Infinity, '0', null, undefined, 0n]) {
    throwsCode(() => computeWindow({ ...base, scrollTop: s }), 'bad_scroll');
  }
});

test('all error codes with edge values', () => {
  throwsCode(() => computeWindow(null), 'bad_options');
  throwsCode(() => computeWindow(undefined), 'bad_options');
  throwsCode(() => computeWindow(42), 'bad_options');
  throwsCode(() => computeWindow('x'), 'bad_options');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, total: -1 }), 'bad_total');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, total: 1.5 }), 'bad_total');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, total: NaN }), 'bad_total');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, itemHeight: 0 }), 'bad_item_height');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, itemHeight: 2.5 }), 'bad_item_height');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, viewportHeight: 0 }), 'bad_viewport');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, viewportHeight: -5 }), 'bad_viewport');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, overscan: -1 }), 'bad_overscan');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, overscan: 1.5 }), 'bad_overscan');
  throwsCode(() => computeWindow({ ...base, scrollTop: 0, overscan: null }), 'bad_overscan');
});

test('AMBIGUOUS: array argument -> bad_options', () => {
  // AMBIGUOUS: spec says "non-object/null"; arrays are objects in JS. Impl rejects.
  throwsCode(() => computeWindow([]), 'bad_options');
});

test('AMBIGUOUS: total 0 still validates other fields', () => {
  // AMBIGUOUS: spec silent on validation order vs total=0 short-circuit.
  throwsCode(() => computeWindow({ total: 0, itemHeight: 0, viewportHeight: 1, scrollTop: 0 }), 'bad_item_height');
});

// ---------- purity ----------

test('frozen input accepted and not mutated; repeated calls identical', () => {
  const input = Object.freeze({ ...base, scrollTop: 1234.5, overscan: 2 });
  const snap = JSON.stringify(input);
  const a = computeWindow(input);
  const b = computeWindow(input);
  assert.deepEqual(a, b);
  assert.notEqual(a, b, 'fresh result object per call');
  assert.equal(JSON.stringify(input), snap);
});

test('result has exactly the five spec keys', () => {
  const r = computeWindow({ ...base, scrollTop: 0 });
  assert.deepEqual(Object.keys(r).sort(), ['end', 'offsetY', 'start', 'totalHeight', 'visibleCount']);
});

test('10k scroll positions: monotonic start/end and oracle-equal', () => {
  const o = { total: 10000, itemHeight: 37, viewportHeight: 731, overscan: 4 };
  const maxScroll = 10000 * 37 - 731;
  let prev = { start: -1, end: -1 };
  for (let i = 0; i < 10000; i++) {
    const scrollTop = (i * (maxScroll + 500)) / 9999; // includes fractional + beyond-max
    const r = computeWindow({ ...o, scrollTop });
    assert.deepEqual(r, oracle({ ...o, scrollTop }));
    assert.ok(r.start >= prev.start && r.end >= prev.end, `regressed at i=${i}`);
    assert.ok(r.end <= o.total && r.start >= 0);
    prev = r;
  }
  assert.equal(prev.end, 10000);
});
