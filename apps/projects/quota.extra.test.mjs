// W16 adversarial extra tests for quota.mjs (spec: SPEC-W13.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuotaError as p } from './quota.mjs';

const NOW = 1700000000000; // 2023-11-14T22:13:20Z
const DAY = 86400000;
const DAY_START = 1699920000000; // 2023-11-14T00:00:00Z
const NONE = { exhausted: false, resetAt: null, kind: 'none', retryable: false };

// ---- Known pattern gaps ----
test("AMBIGUOUS: bare 'quota exceeded' is not in W13 patterns -> actual none", () => {
  // AMBIGUOUS: spec W13 patterns do not include 'quota exceeded'; actual behavior = none (known gap).
  assert.deepEqual(p('Error: quota exceeded', { now: NOW }), NONE);
});

test("'exceeded your quota' (no 'current') -> quota, no reset", () => {
  // Covered by /exceeded your (current )?quota/.
  assert.deepEqual(p('You exceeded your quota.', { now: NOW }),
    { exhausted: true, resetAt: null, kind: 'quota', retryable: false });
  assert.deepEqual(p('You exceeded your current quota.', { now: NOW }),
    { exhausted: true, resetAt: null, kind: 'quota', retryable: false });
});

test("AMBIGUOUS: 'credit balance is too low' -> actual none", () => {
  // AMBIGUOUS: Anthropic-style credit message not in W13 credit pattern; actual = none (known gap).
  assert.deepEqual(p('Your credit balance is too low to access the API.', { now: NOW }), NONE);
});

// ---- Mixed ----
test('credits + duration -> credits wins, resetAt null, not retryable', () => {
  assert.deepEqual(p('Out of credits. Resets in 5m.', { now: NOW }),
    { exhausted: true, resetAt: null, kind: 'credits', retryable: false });
});

test('credits + rate limit + quota -> credits', () => {
  assert.equal(p('429 rate limit; quota reached; add credits', { now: NOW }).kind, 'credits');
});

test('quota + clock without now -> bad_clock', () => {
  assert.throws(() => p('usage limit hit, try again at 2:58 PM'), { message: 'bad_clock' });
  assert.throws(() => p('usage limit hit, try again at 2:58 PM', {}), { message: 'bad_clock' });
  assert.throws(() => p('usage limit hit, try again at 2:58 PM', { now: null }), { message: 'bad_clock' });
});

test('quota + duration without now -> resetAt = duration (now defaults 0)', () => {
  assert.equal(p('quota reached. Resets in 1m').resetAt, 60000);
});

test('12:00 AM -> next midnight UTC', () => {
  const r = p('usage limit. try again at 12:00 AM', { now: NOW });
  assert.equal(r.resetAt, DAY_START + DAY);
  assert.equal(r.retryable, true);
});

test('12:00 PM -> next noon UTC (already passed today -> tomorrow)', () => {
  assert.equal(p('usage limit. try again at 12:00 PM', { now: NOW }).resetAt, DAY_START + DAY + 12 * 3600000);
});

test('12:00 AM exactly at now (midnight) -> +24h', () => {
  assert.equal(p('usage limit. try again at 12:00 AM', { now: DAY_START }).resetAt, DAY_START + DAY);
});

test('12:00 PM one ms before noon -> today noon', () => {
  const noon = DAY_START + 12 * 3600000;
  assert.equal(p('usage limit. try again at 12:00 PM', { now: noon - 1 }).resetAt, noon);
});

test('11:59 PM later today -> same day', () => {
  assert.equal(p('usage limit. try again at 11:59 PM', { now: NOW }).resetAt, DAY_START + (23 * 60 + 59) * 60000);
});

test('lowercase am/pm and no space before meridiem', () => {
  assert.equal(p('usage limit. try again at 2:58pm', { now: NOW }).resetAt, 1700060280000);
});

test("AMBIGUOUS: invalid clock '13:00 PM' -> resetAt null, still bare-phrase quota", () => {
  // AMBIGUOUS: spec silent on invalid clock values; actual = exhausted quota, resetAt null, not retryable.
  assert.deepEqual(p('try again at 13:00 PM', { now: NOW }),
    { exhausted: true, resetAt: null, kind: 'quota', retryable: false });
  // AMBIGUOUS: still throws bad_clock without now because the pattern matched.
  assert.throws(() => p('try again at 13:00 PM'), { message: 'bad_clock' });
});

test("'Resets in 0s' with quota -> resetAt = now, retryable", () => {
  assert.deepEqual(p('quota reached. Resets in 0s', { now: NOW }),
    { exhausted: true, resetAt: NOW, kind: 'quota', retryable: true });
});

test("AMBIGUOUS: bare 'Resets in 0s' (no quota phrase) -> kind quota", () => {
  // AMBIGUOUS: spec rule 7 implies none when no quota phrase; impl treats bare reset phrase as quota.
  assert.deepEqual(p('Resets in 0s', { now: NOW }),
    { exhausted: true, resetAt: NOW, kind: 'quota', retryable: true });
});

test('multiple duration phrases -> first wins', () => {
  assert.equal(p('quota reached. Resets in 5m. Try again in 10s.', { now: NOW }).resetAt, NOW + 300000);
  assert.equal(p('quota reached. Try again in 10s. Resets in 5m.', { now: NOW }).resetAt, NOW + 10000);
});

test('AMBIGUOUS: first duration overflows -> resetAt null, later valid duration not used', () => {
  // AMBIGUOUS: rule 9 "ignore that match (resetAt null)"; impl does not fall back to later matches.
  assert.equal(p('quota reached. Resets in 1001h. Try again in 30s.', { now: NOW }).resetAt, null);
});

test('AMBIGUOUS: overflowing duration + clock -> resetAt null (duration still wins)', () => {
  // AMBIGUOUS: rules 6 vs 9 interplay unspecified; impl yields null rather than clock time.
  const r = p('quota reached. Resets in 1001h. try again at 2:58 PM', { now: NOW });
  assert.equal(r.resetAt, null);
  assert.equal(r.retryable, false);
});

test('h boundary: 1000h accepted', () => {
  assert.equal(p('quota reached. Resets in 1000h', { now: NOW }).resetAt, NOW + 1000 * 3600000);
});

test('bare 90s -> s>59 overflow -> resetAt null (spec-literal rule 9)', () => {
  assert.equal(p('Rate limit. Try again in 90s', { now: NOW }).resetAt, null);
});

test("AMBIGUOUS: '2h 30m' with space -> only 2h parsed", () => {
  // AMBIGUOUS: grammar has no whitespace between components; actual = 2h only.
  assert.equal(p('quota reached. Resets in 2h 30m', { now: NOW }).resetAt, NOW + 2 * 3600000);
});

test('uppercase duration phrase works (case-insensitive)', () => {
  assert.equal(p('QUOTA REACHED. RESETS IN 1H2M3S', { now: NOW }).resetAt, NOW + 3723000);
});

test('tab between "in" and number accepted (\\s+)', () => {
  assert.equal(p('quota reached. Resets in\t5m', { now: NOW }).resetAt, NOW + 300000);
});

test('ANSI codes surrounding phrases do not break recognition', () => {
  const r = p('\x1b[31mquota reached\x1b[0m. Resets in 5m\x1b[0m', { now: NOW });
  assert.deepEqual(r, { exhausted: true, resetAt: NOW + 300000, kind: 'quota', retryable: true });
});

test('AMBIGUOUS: ANSI code inside phrase breaks match', () => {
  // AMBIGUOUS: spec silent on ANSI stripping; actual = no stripping.
  assert.deepEqual(p('quota\x1b[1m reached', { now: NOW }), NONE);
  // ANSI between "in" and number: duration not found; quota still detected.
  assert.deepEqual(p('quota reached. Resets in \x1b[1m5m', { now: NOW }),
    { exhausted: true, resetAt: null, kind: 'quota', retryable: false });
});

test('100KB text performance + correctness', () => {
  const big = 'x'.repeat(100 * 1024) + ' quota reached. Resets in 5m ' + 'y'.repeat(100 * 1024);
  const t0 = performance.now();
  const r = p(big, { now: NOW });
  const dt = performance.now() - t0;
  assert.equal(r.resetAt, NOW + 300000);
  assert.ok(dt < 500, `took ${dt}ms`);
});

test('100KB pathological digits/spaces does not blow up', () => {
  const t0 = performance.now();
  const r1 = p('resets in ' + '9'.repeat(100 * 1024), { now: NOW });
  const r2 = p('resets in' + ' '.repeat(100 * 1024) + 'x', { now: NOW });
  const r3 = p('resets in 1'.repeat(10000), { now: NOW });
  const dt = performance.now() - t0;
  assert.ok(dt < 2000, `took ${dt}ms`);
  assert.equal(r1.kind, 'none'); // no unit -> no duration
  assert.equal(r2.kind, 'none');
  assert.equal(r3.kind, 'none');
});

test('non-string text throws bad_text', () => {
  for (const v of [undefined, null, 0, 5, true, {}, [], ['429'], new String('429'), Symbol('x'), () => '429']) {
    assert.throws(() => p(v, { now: NOW }), { message: 'bad_text' });
  }
});

test('AMBIGUOUS: non-integer now -> bad_clock even without clock pattern', () => {
  // AMBIGUOUS: spec only defines bad_clock for missing now with clock pattern.
  assert.throws(() => p('hello', { now: 1.5 }), { message: 'bad_clock' });
  assert.throws(() => p('hello', { now: '1700000000000' }), { message: 'bad_clock' });
});

// ---- Rate limit ----
test('rate_limit with reset duration -> retryable, resetAt set', () => {
  assert.deepEqual(p('Too many requests. Resets in 1m30s', { now: NOW }),
    { exhausted: true, resetAt: NOW + 90000, kind: 'rate_limit', retryable: true });
  assert.deepEqual(p('rate-limit hit; try again in 2s', { now: NOW }),
    { exhausted: true, resetAt: NOW + 2000, kind: 'rate_limit', retryable: true });
});

test('rate_limit with clock -> resetAt clock', () => {
  assert.equal(p('429: try again at 2:58 PM', { now: NOW }).resetAt, 1700060280000);
});

test("AMBIGUOUS: '429' inside success-looking sentence -> rate_limit false positive", () => {
  // AMBIGUOUS: rule 3 /429/ is unanchored; actual = rate_limit exhausted (false positive).
  assert.deepEqual(p('Success: processed 1429 records, all good.', { now: NOW }),
    { exhausted: true, resetAt: null, kind: 'rate_limit', retryable: true });
});

test('quota beats rate limit', () => {
  assert.equal(p('429 RESOURCE_EXHAUSTED', { now: NOW }).kind, 'quota');
});

test('frozen opts not mutated; deterministic', () => {
  const opts = Object.freeze({ now: NOW });
  const a = p('usage limit. try again at 2:58 PM', opts);
  const b = p('usage limit. try again at 2:58 PM', opts);
  assert.deepEqual(a, b);
  assert.deepEqual(opts, { now: NOW });
});
