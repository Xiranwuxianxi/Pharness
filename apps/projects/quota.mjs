// Quota / rate-limit error text parser (pure, deterministic, no I/O, injected clock).

const DAY_MS = 24 * 60 * 60 * 1000;

const CREDITS_RE = /out of credits|add credits/i;
const QUOTA_RE = /insufficient_quota|quota reached|usage limit|RESOURCE_EXHAUSTED|exceeded your (current )?quota/i;
const RATE_RE = /rate.?limit|too many requests|429/i;

// Duration grammar, shared by "reset(s) in" and "try again in".
// Alternatives (in order): XhYmZs / XmYs / Xs. First occurrence in the text wins.
const DURATION_RE =
  /(?:resets?|try again) in\s+(?:(\d+)h(?:(\d+)m)?(?:(\d+)s)?|(\d+)m(?:(\d+)s)?|(\d+)s)/i;
const CLOCK_RE = /try again at\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i;

function fail(code) {
  throw new Error(code);
}

function num(s) {
  return s === undefined ? 0 : Number(s);
}

// Returns { found: boolean, ms: number|null }.
function parseDuration(text) {
  const m = DURATION_RE.exec(text);
  if (!m) return { found: false, ms: null };
  let h = 0;
  let min = 0;
  let s = 0;
  if (m[1] !== undefined) {
    h = num(m[1]);
    min = num(m[2]);
    s = num(m[3]);
  } else if (m[4] !== undefined) {
    min = num(m[4]);
    s = num(m[5]);
  } else {
    s = num(m[6]);
  }
  if (h > 1000 || min > 59 || s > 59) return { found: true, ms: null };
  return { found: true, ms: ((h * 60 + min) * 60 + s) * 1000 };
}

// Next occurrence (UTC arithmetic) of the clock time strictly after now, or null if invalid.
function parseClock(match, now) {
  const hour12 = Number(match[1]);
  const minute = Number(match[2]);
  if (hour12 < 1 || hour12 > 12 || minute > 59) return null;
  const pm = match[3].toUpperCase() === 'PM';
  const hour24 = (hour12 % 12) + (pm ? 12 : 0); // 12AM -> 0, 12PM -> 12
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
  let at = dayStart + (hour24 * 60 + minute) * 60 * 1000;
  while (at <= now) at += DAY_MS;
  return at;
}

export function parseQuotaError(text, opts = {}) {
  if (typeof text !== 'string') fail('bad_text');
  const options = opts === null || opts === undefined ? {} : opts;
  const rawNow = options.now;
  const hasNow = rawNow !== undefined && rawNow !== null;
  if (hasNow && !Number.isSafeInteger(rawNow)) fail('bad_clock');

  const clockMatch = CLOCK_RE.exec(text);
  if (clockMatch && !hasNow) fail('bad_clock');
  const now = hasNow ? rawNow : 0;

  // Reset time: a duration (even an invalid/overflowing one) takes precedence over a clock time.
  const duration = parseDuration(text);
  let resetAt = null;
  if (duration.found) {
    resetAt = duration.ms === null ? null : now + duration.ms;
  } else if (clockMatch) {
    resetAt = parseClock(clockMatch, now);
  }
  const hasResetPhrase = duration.found || clockMatch !== null;

  if (CREDITS_RE.test(text)) {
    return { exhausted: true, resetAt: null, kind: 'credits', retryable: false };
  }
  if (QUOTA_RE.test(text)) {
    return { exhausted: true, resetAt, kind: 'quota', retryable: resetAt !== null };
  }
  if (RATE_RE.test(text)) {
    return { exhausted: true, resetAt, kind: 'rate_limit', retryable: true };
  }
  if (hasResetPhrase) {
    // A bare reset/retry phrase implies exhaustion; classified as quota (conservative).
    return { exhausted: true, resetAt, kind: 'quota', retryable: resetAt !== null };
  }
  return { exhausted: false, resetAt: null, kind: 'none', retryable: false };
}
