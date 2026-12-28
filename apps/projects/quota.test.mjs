import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuotaError } from './quota.mjs';

const now = 1700000000000; // 2023-11-14T22:13:20Z
const NONE = { exhausted: false, resetAt: null, kind: 'none', retryable: false };

test('vector 1: out of credits', () => {
  const r = parseQuotaError('ERROR: Your workspace is out of credits. Add credits to continue.', { now });
  assert.deepEqual(r, { exhausted: true, resetAt: null, kind: 'credits', retryable: false });
});

test('vector 2: individual quota with 116h20m7s reset', () => {
  const r = parseQuotaError(
    'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 116h20m7s.',
    { now },
  );
  assert.deepEqual(r, {
    exhausted: true,
    resetAt: now + (116 * 3600 + 20 * 60 + 7) * 1000,
    kind: 'quota',
    retryable: true,
  });
});

test('vector 3: third-party quota with 5h59m50s reset', () => {
  const r = parseQuotaError('Third-party quota reached. ... Resets in 5h59m50s.', { now });
  assert.deepEqual(r, {
    exhausted: true,
    resetAt: now + (5 * 3600 + 59 * 60 + 50) * 1000,
    kind: 'quota',
    retryable: true,
  });
});

test('vector 4: insufficient_quota JSON', () => {
  const r = parseQuotaError('{"type":"insufficient_quota","code":"insufficient_quota"}', { now });
  assert.deepEqual(r, { exhausted: true, resetAt: null, kind: 'quota', retryable: false });
});

test('vector 5: usage limit with clock time 2:58 PM', () => {
  const r = parseQuotaError('You\u2019ve hit your usage limit. ... try again at 2:58 PM.', { now });
  assert.equal(Date.parse('2023-11-15T14:58:00Z'), 1700060280000);
  assert.deepEqual(r, { exhausted: true, resetAt: 1700060280000, kind: 'quota', retryable: true });
});

test('vector 6: 429 Too Many Requests', () => {
  const r = parseQuotaError('429 Too Many Requests', { now });
  assert.deepEqual(r, { exhausted: true, resetAt: null, kind: 'rate_limit', retryable: true });
});

test('vector 7: rate limit with 30s retry', () => {
  const r = parseQuotaError('Rate limit reached. Try again in 30s.', { now });
  assert.deepEqual(r, { exhausted: true, resetAt: now + 30000, kind: 'rate_limit', retryable: true });
});

test('vector 8: no match', () => {
  assert.deepEqual(parseQuotaError('hello world', { now }), NONE);
  assert.deepEqual(parseQuotaError('hello world'), NONE);
  assert.deepEqual(parseQuotaError(''), NONE);
});

test('vector 9: duration overflow ignored, quota still exhausted', () => {
  const r = parseQuotaError('Resets in 1001h', { now });
  assert.deepEqual(r, { exhausted: true, resetAt: null, kind: 'quota', retryable: false });
  const r2 = parseQuotaError('Individual quota reached. Resets in 1001h', { now });
  assert.deepEqual(r2, { exhausted: true, resetAt: null, kind: 'quota', retryable: false });
  // boundary 1000h is accepted
  assert.equal(parseQuotaError('quota reached. Resets in 1000h', { now }).resetAt, now + 1000 * 3600000);
  // minute / second overflow
  assert.equal(parseQuotaError('quota reached. Resets in 1h60m', { now }).resetAt, null);
  assert.equal(parseQuotaError('quota reached. Resets in 1h59m60s', { now }).resetAt, null);
  assert.equal(parseQuotaError('quota reached. Resets in 60s', { now }).resetAt, null);
});

test('vector 10: errors', () => {
  assert.throws(() => parseQuotaError(5), { message: 'bad_text' });
  assert.throws(() => parseQuotaError(null), { message: 'bad_text' });
  assert.throws(() => parseQuotaError(undefined), { message: 'bad_text' });
  assert.throws(() => parseQuotaError('usage limit, try again at 2:58 PM'), { message: 'bad_clock' });
  assert.throws(() => parseQuotaError('usage limit, try again at 2:58 PM', {}), { message: 'bad_clock' });
  assert.throws(() => parseQuotaError('x', { now: 1.5 }), { message: 'bad_clock' });
  assert.throws(() => parseQuotaError('x', { now: '1700000000000' }), { message: 'bad_clock' });
});

test('now optional for durations (defaults to 0)', () => {
  assert.equal(parseQuotaError('Rate limit. Try again in 30s.').resetAt, 30000);
  assert.equal(parseQuotaError('quota reached. Resets in 2m5s.').resetAt, 125000);
  assert.equal(parseQuotaError('quota reached. resets in 1h').resetAt, 3600000);
});

test('precedence: credits > quota > rate_limit', () => {
  const a = parseQuotaError('429: out of credits', { now });
  assert.deepEqual(a, { exhausted: true, resetAt: null, kind: 'credits', retryable: false });
  const b = parseQuotaError('429 Too Many Requests: insufficient_quota', { now });
  assert.equal(b.kind, 'quota');
  assert.equal(b.retryable, false);
  const c = parseQuotaError('Add credits. quota reached. Resets in 5s', { now });
  assert.deepEqual(c, { exhausted: true, resetAt: null, kind: 'credits', retryable: false });
});

test('case-insensitive recognition', () => {
  assert.equal(parseQuotaError('resource_exhausted').kind, 'quota');
  assert.equal(parseQuotaError('You EXCEEDED YOUR CURRENT QUOTA').kind, 'quota');
  assert.equal(parseQuotaError('exceeded your quota').kind, 'quota');
  assert.equal(parseQuotaError('RATE-LIMITED').kind, 'rate_limit');
  assert.equal(parseQuotaError('ratelimit').kind, 'rate_limit');
  assert.equal(parseQuotaError('TOO MANY REQUESTS').kind, 'rate_limit');
});

test('duration and clock both present: duration wins', () => {
  const r = parseQuotaError('usage limit. Resets in 10m. Or try again at 2:58 PM', { now });
  assert.equal(r.resetAt, now + 600000);
  const r2 = parseQuotaError('usage limit. try again at 2:58 PM, try again in 45s', { now });
  assert.equal(r2.resetAt, now + 45000);
});

test('12AM / 12PM edges', () => {
  // 12:30 AM -> 00:30 UTC next day (now is 22:13 UTC)
  const am = parseQuotaError('usage limit, try again at 12:30 AM', { now });
  assert.equal(am.resetAt, Date.parse('2023-11-15T00:30:00Z'));
  // 12:00 PM -> 12:00 UTC next day
  const pm = parseQuotaError('usage limit, try again at 12:00 PM', { now });
  assert.equal(pm.resetAt, Date.parse('2023-11-15T12:00:00Z'));
  // 11:59 PM -> same day, after now
  const late = parseQuotaError('usage limit, try again at 11:59 pm', { now });
  assert.equal(late.resetAt, Date.parse('2023-11-14T23:59:00Z'));
  // midnight base: 12AM at exactly 00:00 -> +24h
  const mid = Date.parse('2023-11-14T00:00:00Z');
  assert.equal(parseQuotaError('try again at 12:00 AM', { now: mid }).resetAt, mid + 86400000);
});

test('clock exactly now -> +24h', () => {
  const t = Date.parse('2023-11-14T14:58:00Z');
  const r = parseQuotaError('usage limit, try again at 2:58 PM', { now: t });
  assert.equal(r.resetAt, t + 86400000);
  // one ms before -> same day
  assert.equal(parseQuotaError('usage limit, try again at 2:58 PM', { now: t - 1 }).resetAt, t);
});

test('invalid clock values yield resetAt null', () => {
  assert.equal(parseQuotaError('usage limit, try again at 13:00 PM', { now }).resetAt, null);
  assert.equal(parseQuotaError('usage limit, try again at 0:10 AM', { now }).resetAt, null);
  assert.equal(parseQuotaError('usage limit, try again at 1:60 AM', { now }).resetAt, null);
});

test('rate limit with clock reset', () => {
  const r = parseQuotaError('Too many requests; try again at 2:58PM', { now });
  assert.deepEqual(r, { exhausted: true, resetAt: 1700060280000, kind: 'rate_limit', retryable: true });
});

test('non-mutation of options', () => {
  const opts = Object.freeze({ now });
  const before = JSON.stringify(opts);
  parseQuotaError('usage limit, try again at 2:58 PM', opts);
  assert.equal(JSON.stringify(opts), before);
  const o2 = { now, extra: [1] };
  parseQuotaError('Rate limit. Try again in 30s.', o2);
  assert.deepEqual(o2, { now, extra: [1] });
});

test('determinism: repeated calls give equal, fresh results', () => {
  const text = 'Individual quota reached. Resets in 116h20m7s.';
  const a = parseQuotaError(text, { now });
  const b = parseQuotaError(text, { now });
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
  a.resetAt = 0;
  assert.equal(parseQuotaError(text, { now }).resetAt, now + (116 * 3600 + 20 * 60 + 7) * 1000);
});
