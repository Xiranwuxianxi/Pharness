// policy.mjs — endpoint validation, send policy, redaction.
// Pure module: no I/O, no clocks, no randomness, no third-party deps.

const HOSTS = new Map([
  ['a', ['oapi.dingtalk.com']],
  ['b', ['open.feishu.cn', 'open.larksuite.com']],
  ['c', ['qyapi.weixin.qq.com']],
]);

const B_HOOK_PREFIX = '/open-apis/bot/v2/hook/';

// Exact path rules (query string / fragment never reach pathname).
function pathOk(platform, pathname) {
  if (platform === 'a') return pathname === '/robot/send';
  if (platform === 'c') return pathname === '/cgi-bin/webhook/send';
  // platform b: prefix + exactly one non-empty segment.
  if (!pathname.startsWith(B_HOOK_PREFIX)) return false;
  const rest = pathname.slice(B_HOOK_PREFIX.length);
  return rest.length > 0 && !rest.includes('/');
}

function fail(reason) {
  return { ok: false, reason };
}

export function validateEndpoint(platform, url) {
  try {
    if (typeof platform !== 'string' || !HOSTS.has(platform) || typeof url !== 'string') {
      return fail('bad_input');
    }
    let u;
    try {
      u = new URL(url);
    } catch {
      return fail('bad_input');
    }
    if (u.protocol !== 'https:') return fail('bad_protocol');
    if (u.username !== '' || u.password !== '') return fail('userinfo');
    if (u.port !== '' && u.port !== '443') return fail('bad_port');
    const host = u.hostname.toLowerCase();
    if (!HOSTS.get(platform).includes(host)) return fail('bad_host');
    if (!pathOk(platform, u.pathname)) return fail('bad_path');
    return { ok: true };
  } catch {
    return fail('bad_input');
  }
}

const RULES = new Set(['allow', 'approve', 'deny']);

const isNonNegInt = (v) => Number.isSafeInteger(v) && v >= 0;
const isNonEmptyStr = (v) => typeof v === 'string' && v.length > 0;
const isStrArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

function skip(reason) {
  return { action: 'skip', reason };
}

export function decideNotify(input) {
  try {
    if (input === null || typeof input !== 'object') return skip('bad_input');
    const {
      enabled, rule, eventType, allowedEvents, dedupeKey, seenDedupe,
      lastSentAt, sentHour, sentDay, now,
    } = input;
    const cooldownMs = input.cooldownMs === undefined ? 60000 : input.cooldownMs;
    const hourMax = input.hourMax === undefined ? 10 : input.hourMax;
    const dayMax = input.dayMax === undefined ? 30 : input.dayMax;

    if (
      typeof enabled !== 'boolean' ||
      typeof rule !== 'string' || !RULES.has(rule) ||
      !isNonEmptyStr(eventType) ||
      !isStrArray(allowedEvents) ||
      !isNonEmptyStr(dedupeKey) ||
      !isStrArray(seenDedupe) ||
      !isNonNegInt(lastSentAt) ||
      !isNonNegInt(sentHour) ||
      !isNonNegInt(sentDay) ||
      !(Number.isSafeInteger(now) && now > 0) ||
      // Conservative: explicitly supplied limits must also be sane.
      !isNonNegInt(cooldownMs) ||
      !isNonNegInt(hourMax) ||
      !isNonNegInt(dayMax)
    ) {
      return skip('bad_input');
    }

    if (enabled !== true) return skip('disabled');
    if (rule === 'deny') return skip('deny');
    if (!allowedEvents.includes(eventType)) return skip('event');
    if (seenDedupe.includes(dedupeKey)) return skip('dup');
    if (now - lastSentAt < cooldownMs) return skip('cooldown');
    if (sentHour >= hourMax) return skip('hour_limit');
    if (sentDay >= dayMax) return skip('day_limit');
    if (rule === 'approve') return { action: 'queue', reason: 'approval' };
    return { action: 'send', reason: 'ok' };
  } catch {
    return skip('bad_input');
  }
}

const REPLACEMENT = '[redacted]';

// Phase 1: private key blocks (may contain whitespace, so handled first and
// independently so that a preceding "password:" cannot split the block).
const PRIVATE_KEY_RE =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi;

// Phase 2: single alternation so each span is counted once.
const SECRET_RE = new RegExp(
  [
    String.raw`(?:token=|password:|secret:)\s*\S{6,}`,
    String.raw`bearer\s+[A-Za-z0-9._-]{8,}`,
    String.raw`sk-[A-Za-z0-9_-]{8,}`,
    String.raw`\b[0-9a-f]{32,}\b`,
    // Drive path: no lookbehind, so paths glued to word chars ("fileC:\x")
    // are caught; (?!/) spares URL schemes ("https://" -> "s://").
    String.raw`[A-Za-z]:[\\/](?!/)\S+`,
  ].join('|'),
  'gi',
);

export function redact(text) {
  try {
    if (typeof text !== 'string') return { redacted: '', hits: 0 };
    let hits = 0;
    const count = () => {
      hits += 1;
      return REPLACEMENT;
    };
    const redacted = text.replace(PRIVATE_KEY_RE, count).replace(SECRET_RE, count);
    return { redacted, hits };
  } catch {
    return { redacted: '', hits: 0 };
  }
}
