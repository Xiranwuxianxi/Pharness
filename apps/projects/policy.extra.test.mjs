// Adversarial extra tests for policy.mjs (SPEC-W3.md, updated for SPEC-W5.md fixes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateEndpoint, decideNotify, redact } from './policy.mjs';

const OK = { ok: true };
const bad = (reason) => ({ ok: false, reason });
const A = 'https://oapi.dingtalk.com/robot/send';

// =================== validateEndpoint ===================
test('validateEndpoint: trailing-dot host is not an exact match → bad_host', () => {
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com./robot/send'), bad('bad_host'));
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn./open-apis/bot/v2/hook/x'), bad('bad_host'));
});

test('validateEndpoint: uppercase host accepted (case-insensitive)', () => {
  assert.deepEqual(validateEndpoint('a', 'https://OAPI.DingTalk.COM/robot/send'), OK);
  assert.deepEqual(validateEndpoint('c', 'HTTPS://QYAPI.WEIXIN.QQ.COM/cgi-bin/webhook/send'), OK);
});

test('validateEndpoint: path is case-sensitive (/ROBOT/SEND → bad_path)', () => {
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/ROBOT/SEND'), bad('bad_path'));
});

test('validateEndpoint: percent-encoded host decodes to the whitelisted host → ok', () => {
  // AMBIGUOUS: spec says "parse with new URL" then compare hostname. WHATWG URL percent-decodes the host, so the
  // parsed hostname IS oapi.dingtalk.com and the request would go to the legitimate host. Literal reading kept.
  assert.deepEqual(validateEndpoint('a', 'https://oapi%2Edingtalk.com/robot/send'), OK);
  assert.deepEqual(validateEndpoint('a', 'https://%6Fapi.dingtalk.com/robot/send'), OK);
});

test('validateEndpoint: explicit :443 accepted; :0443, :80, :444 rejected', () => {
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com:443/robot/send'), OK);
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com:0443/robot/send'), OK); // normalizes to default
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com:80/robot/send'), bad('bad_port'));
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com:444/robot/send'), bad('bad_port'));
});

test('validateEndpoint (W5): path lookalikes on a and c → bad_path (exact match)', () => {
  for (const p of ['/robot/send.evil', '/robot/sendevil', '/robot/send/extra', '/robot/send2', '/robot/send/', '/robot/send;x']) {
    assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com' + p), bad('bad_path'), p);
  }
  for (const p of ['/cgi-bin/webhook/sendX', '/cgi-bin/webhook/send/x', '/cgi-bin/webhook/send.evil', '/cgi-bin/webhook/send/']) {
    assert.deepEqual(validateEndpoint('c', 'https://qyapi.weixin.qq.com' + p), bad('bad_path'), p);
  }
  // Exact paths with query/fragment still ok.
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/robot/send?access_token=X&y=/robot/sendevil'), OK);
  assert.deepEqual(validateEndpoint('c', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send#/extra'), OK);
});

test('validateEndpoint (W5): b requires exactly one non-empty segment after /hook/', () => {
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook'), bad('bad_path'));
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hookX/abc'), bad('bad_path'));
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook/'), bad('bad_path')); // empty id
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook/abc/def'), bad('bad_path'));
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook/abc/'), bad('bad_path'));
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook//'), bad('bad_path'));
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook/abc-123_X'), OK);
  assert.deepEqual(validateEndpoint('b', 'https://open.larksuite.com/open-apis/bot/v2/hook/abc?q=/a/b#/c/d'), OK);
  // Dot-segment normalization happens before the check.
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook/abc/../def'), OK);
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook/abc/..'), bad('bad_path'));
});

test('validateEndpoint: dot-segments are normalized before prefix check', () => {
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/robot/send/../../evil'), bad('bad_path'));
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/robot/send/%2e%2e/%2e%2e/evil'), bad('bad_path'));
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/x/../robot/send'), OK);
});

test('validateEndpoint: userinfo variants', () => {
  assert.deepEqual(validateEndpoint('a', 'https://u:@oapi.dingtalk.com/robot/send'), bad('userinfo'));
  assert.deepEqual(validateEndpoint('a', 'https://u@oapi.dingtalk.com/robot/send'), bad('userinfo'));
  assert.deepEqual(validateEndpoint('a', 'https://:p@oapi.dingtalk.com/robot/send'), bad('userinfo'));
  // AMBIGUOUS: bare "@" yields empty username AND password after parsing → nothing "present". Literal reading: ok.
  assert.deepEqual(validateEndpoint('a', 'https://@oapi.dingtalk.com/robot/send'), OK);
});

test('validateEndpoint: userinfo lookalike host (whitelisted name in userinfo) → userinfo, not ok', () => {
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com@evil.com/robot/send'), bad('userinfo'));
});

test('validateEndpoint: IP literals never match (IPv4, IPv6, decimal, hex IPv4)', () => {
  for (const h of ['[::1]', '[::ffff:7f00:1]', '127.0.0.1', '2130706433', '0x7f000001']) {
    assert.deepEqual(validateEndpoint('a', `https://${h}/robot/send`), bad('bad_host'), h);
  }
});

test('validateEndpoint: b alternate host open.larksuite.com accepted; cross-platform hosts rejected', () => {
  assert.deepEqual(validateEndpoint('b', 'https://open.larksuite.com/open-apis/bot/v2/hook/x'), OK);
  assert.deepEqual(validateEndpoint('a', 'https://open.larksuite.com/robot/send'), bad('bad_host'));
  assert.deepEqual(validateEndpoint('c', 'https://oapi.dingtalk.com/cgi-bin/webhook/send'), bad('bad_host'));
  assert.deepEqual(validateEndpoint('b', 'https://feishu.cn/open-apis/bot/v2/hook/x'), bad('bad_host'));
  assert.deepEqual(validateEndpoint('b', 'https://x.open.feishu.cn/open-apis/bot/v2/hook/x'), bad('bad_host'));
});

test('validateEndpoint: IDN homograph host rejected', () => {
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.c\u043em/robot/send'), bad('bad_host'));
});

test('validateEndpoint: check order pairwise', () => {
  assert.deepEqual(validateEndpoint('a', 'http://u:p@evil.com:1/x'), bad('bad_protocol'));
  assert.deepEqual(validateEndpoint('a', 'https://u:p@evil.com:1/x'), bad('userinfo'));
  assert.deepEqual(validateEndpoint('a', 'https://evil.com:1/x'), bad('bad_port'));
  assert.deepEqual(validateEndpoint('a', 'https://evil.com/x'), bad('bad_host'));
});

test('validateEndpoint: bad_input cases never throw', () => {
  for (const [p, u] of [['A', A], ['d', A], [null, A], [undefined, A], ['a', null], ['a', undefined], ['a', new URL(A)], ['a', ''], ['a', 'not a url'], ['a', 'https://']]) {
    let r;
    assert.doesNotThrow(() => { r = validateEndpoint(p, u); });
    assert.deepEqual(r, bad('bad_input'), `${p} ${u}`);
  }
  assert.deepEqual(validateEndpoint(), bad('bad_input'));
});

test('validateEndpoint: non-https schemes → bad_protocol', () => {
  for (const s of ['http', 'ftp', 'wss', 'file', 'javascript']) {
    const r = validateEndpoint('a', `${s}://oapi.dingtalk.com/robot/send`);
    assert.deepEqual(r, bad('bad_protocol'), s);
  }
});

// =================== decideNotify ===================
const BASE = Object.freeze({
  enabled: true, rule: 'allow', eventType: 'needs_you', allowedEvents: ['needs_you'], dedupeKey: 'k1',
  seenDedupe: [], lastSentAt: 0, sentHour: 0, sentDay: 0, now: 1700000000000,
});
const d = (o = {}) => decideNotify({ ...BASE, ...o });
const S = (reason) => ({ action: 'skip', reason });

test('decideNotify: precedence chain pairwise', () => {
  const NOW = BASE.now;
  // bad_input beats everything
  assert.deepEqual(d({ enabled: false, rule: 'deny', sentHour: -1 }), S('bad_input'));
  // disabled + deny → disabled
  assert.deepEqual(d({ enabled: false, rule: 'deny' }), S('disabled'));
  // deny + event mismatch → deny
  assert.deepEqual(d({ rule: 'deny', eventType: 'other' }), S('deny'));
  // deny + dup → deny
  assert.deepEqual(d({ rule: 'deny', seenDedupe: ['k1'] }), S('deny'));
  // event + dup → event
  assert.deepEqual(d({ eventType: 'other', seenDedupe: ['k1'] }), S('event'));
  // dup + cooldown → dup
  assert.deepEqual(d({ seenDedupe: ['k1'], lastSentAt: NOW }), S('dup'));
  // cooldown + hour_limit → cooldown
  assert.deepEqual(d({ lastSentAt: NOW - 1, sentHour: 10 }), S('cooldown'));
  // hour_limit + day_limit → hour_limit
  assert.deepEqual(d({ sentHour: 10, sentDay: 30 }), S('hour_limit'));
  // day_limit + approve → day_limit
  assert.deepEqual(d({ sentDay: 30, rule: 'approve' }), S('day_limit'));
  // disabled + every other failing condition → disabled
  assert.deepEqual(d({ enabled: false, eventType: 'x', seenDedupe: ['k1'], lastSentAt: NOW, sentHour: 99, sentDay: 99 }), S('disabled'));
});

test('decideNotify: exact cooldown boundary (elapsed === cooldownMs passes; -1 ms skips)', () => {
  const NOW = BASE.now;
  assert.deepEqual(d({ lastSentAt: NOW - 60000 }), { action: 'send', reason: 'ok' });
  assert.deepEqual(d({ lastSentAt: NOW - 59999 }), S('cooldown'));
  assert.deepEqual(d({ lastSentAt: NOW - 5000, cooldownMs: 5000 }), { action: 'send', reason: 'ok' });
  assert.deepEqual(d({ lastSentAt: NOW, cooldownMs: 0 }), { action: 'send', reason: 'ok' });
});

test('decideNotify: sentHour 9 passes, 10 skips; sentDay 29 passes, 30 skips; custom maxima', () => {
  assert.deepEqual(d({ sentHour: 9 }), { action: 'send', reason: 'ok' });
  assert.deepEqual(d({ sentHour: 10 }), S('hour_limit'));
  assert.deepEqual(d({ sentDay: 29 }), { action: 'send', reason: 'ok' });
  assert.deepEqual(d({ sentDay: 30 }), S('day_limit'));
  assert.deepEqual(d({ sentHour: 2, hourMax: 3 }), { action: 'send', reason: 'ok' });
  assert.deepEqual(d({ sentHour: 0, hourMax: 0 }), S('hour_limit'));
});

test('decideNotify: lastSentAt > now (negative elapsed) → cooldown', () => {
  // Literal spec: now - lastSentAt < cooldownMs → negative number < 60000 → cooldown.
  assert.deepEqual(d({ lastSentAt: BASE.now + 1000000 }), S('cooldown'));
});

test('decideNotify: seenDedupe / allowedEvents containing non-strings → bad_input', () => {
  assert.deepEqual(d({ seenDedupe: ['k1', 1] }), S('bad_input'));
  assert.deepEqual(d({ seenDedupe: [null] }), S('bad_input'));
  assert.deepEqual(d({ allowedEvents: ['needs_you', {}] }), S('bad_input'));
  assert.deepEqual(d({ seenDedupe: 'k1' }), S('bad_input'));
});

test('decideNotify: wrong types for each required field → bad_input', () => {
  const cases = [
    { enabled: 'true' }, { enabled: 1 }, { enabled: undefined }, { rule: 'ALLOW' }, { rule: '' }, { eventType: '' },
    { eventType: 5 }, { allowedEvents: 'needs_you' }, { dedupeKey: '' }, { dedupeKey: 1 }, { lastSentAt: -1 },
    { lastSentAt: 1.5 }, { lastSentAt: '0' }, { sentHour: -1 }, { sentHour: 0.5 }, { sentDay: NaN }, { now: 0 },
    { now: -5 }, { now: 1.5 }, { now: '1700000000000' },
  ];
  for (const c of cases) assert.deepEqual(d(c), S('bad_input'), JSON.stringify(c));
});

test('decideNotify: enabled false is "disabled", not bad_input (boolean type is valid)', () => {
  assert.deepEqual(d({ enabled: false }), S('disabled'));
});

test('decideNotify: explicitly supplied invalid optional limits → bad_input', () => {
  // AMBIGUOUS: spec rule 1 lists only required fields; behavior for e.g. cooldownMs:'x' is unspecified.
  // Conservative: reject as bad_input rather than silently compare against garbage (implementation does this).
  assert.deepEqual(d({ cooldownMs: 'x' }), S('bad_input'));
  assert.deepEqual(d({ hourMax: -1 }), S('bad_input'));
  assert.deepEqual(d({ dayMax: 1.5 }), S('bad_input'));
  assert.deepEqual(d({ cooldownMs: null }), S('bad_input'));
});

test('decideNotify: unsafe-integer now (2**53) → bad_input', () => {
  // AMBIGUOUS: spec says "integer"; 2**53 is Number.isInteger but not safe. Conservative: reject.
  assert.deepEqual(d({ now: 2 ** 53 }), S('bad_input'));
});

test('decideNotify: non-object / null / array / throwing getter input → bad_input, never throws', () => {
  for (const x of [undefined, null, 5, 'x', [], () => {}]) {
    assert.deepEqual(decideNotify(x), S('bad_input'));
  }
  const evil = { ...BASE };
  Object.defineProperty(evil, 'now', { get() { throw new Error('boom'); }, enumerable: true });
  let r;
  assert.doesNotThrow(() => { r = decideNotify(evil); });
  assert.deepEqual(r, S('bad_input'));
  const prox = new Proxy({}, { get() { throw new Error('boom'); } });
  assert.doesNotThrow(() => { r = decideNotify(prox); });
  assert.deepEqual(r, S('bad_input'));
});

test('decideNotify: approve path → queue/approval only after all gates pass', () => {
  assert.deepEqual(d({ rule: 'approve' }), { action: 'queue', reason: 'approval' });
  assert.deepEqual(d({ rule: 'approve', seenDedupe: ['k1'] }), S('dup'));
});

test('decideNotify: input not mutated', () => {
  const inp = structuredClone({ ...BASE, seenDedupe: ['z'] });
  const snap = JSON.stringify(inp);
  decideNotify(inp);
  assert.equal(JSON.stringify(inp), snap);
  assert.equal('cooldownMs' in inp, false);
});

// =================== redact ===================
const R = (s) => redact(s);

test('redact: uppercase "SK-" prefix redacted', () => {
  assert.deepEqual(R('key SK-ABCDEFGH end'), { redacted: 'key [redacted] end', hits: 1 });
  assert.deepEqual(R('key Sk-abcdefgh end'), { redacted: 'key [redacted] end', hits: 1 });
});

test('redact: sk- with 7 chars untouched; 8 chars redacted', () => {
  assert.deepEqual(R('sk-ABCDEFG'), { redacted: 'sk-ABCDEFG', hits: 0 });
  assert.deepEqual(R('sk-ABCDEFGH'), { redacted: '[redacted]', hits: 1 });
});

test('redact: Bearer mixed case + any whitespace', () => {
  assert.deepEqual(R('Authorization: BeArEr abc.def_gh-1'), { redacted: 'Authorization: [redacted]', hits: 1 });
  assert.deepEqual(R('BEARER\tabcdefgh'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('bearer\nabcdefgh'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('Bearer abcdefg'), { redacted: 'Bearer abcdefg', hits: 0 });
});

test('redact: token= with 5 chars untouched, 6 chars redacted; keys case-insensitive', () => {
  assert.deepEqual(R('token=12345'), { redacted: 'token=12345', hits: 0 });
  assert.deepEqual(R('token=123456'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('TOKEN=abcdef'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('Password:hunter2'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('SECRET:xyzxyz'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('secret:xyzxy'), { redacted: 'secret:xyzxy', hits: 0 });
});

test('redact (W5): "password: value" with whitespace after the separator is redacted', () => {
  assert.deepEqual(R('password: hunter22'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('PASSWORD:   hunter22 rest'), { redacted: '[redacted] rest', hits: 1 });
  assert.deepEqual(R('token=\tabcdef'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('secret: abcde'), { redacted: 'secret: abcde', hits: 0 }); // 5 chars after space
  assert.deepEqual(R('password:  '), { redacted: 'password:  ', hits: 0 });
});

test('redact: hex 31 untouched, 32 redacted, uppercase hex redacted, glued to word not standalone', () => {
  const h31 = '0123456789abcdef0123456789abcde';
  const h32 = h31 + 'f';
  assert.deepEqual(R(`x ${h31} y`), { redacted: `x ${h31} y`, hits: 0 });
  assert.deepEqual(R(`x ${h32} y`), { redacted: 'x [redacted] y', hits: 1 });
  assert.deepEqual(R(h32.toUpperCase()), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R(`g${h32}`), { redacted: `g${h32}`, hits: 0 });
});

test('redact: private key block with extra text between BEGIN and END → one hit, nothing leaked', () => {
  const block = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nsome extra notes here\n\nAAAA==\n-----END RSA PRIVATE KEY-----';
  const r = R(`before\n${block}\nafter`);
  assert.deepEqual(r, { redacted: 'before\n[redacted]\nafter', hits: 1 });
});

test('redact: two private key blocks are redacted separately (lazy match)', () => {
  const b = '-----BEGIN PRIVATE KEY-----\nX\n-----END PRIVATE KEY-----';
  assert.deepEqual(R(`${b} middle text ${b}`), { redacted: '[redacted] middle text [redacted]', hits: 2 });
});

test('redact: Windows path with spaces after drive', () => {
  // Only the non-whitespace run after "C:\" is part of the match per spec.
  assert.deepEqual(R('open C:\\Program Files\\x now'), { redacted: 'open [redacted] Files\\x now', hits: 1 });
  // "C:\" followed directly by a space has no ≥1 non-whitespace char → not a match.
  assert.deepEqual(R('drive C:\\ is full'), { redacted: 'drive C:\\ is full', hits: 0 });
  assert.deepEqual(R('d:/data/file.txt'), { redacted: '[redacted]', hits: 1 });
});

test('redact (W5): Windows path glued to a preceding word char is redacted; URL schemes spared', () => {
  assert.deepEqual(R('fileC:\\Users\\alice\\secret.txt'), { redacted: 'file[redacted]', hits: 1 });
  assert.deepEqual(R('x_D:/data/y'), { redacted: 'x_[redacted]', hits: 1 });
  assert.deepEqual(R('C:/Users/x'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('https://example.com/x'), { redacted: 'https://example.com/x', hits: 0 });
  assert.deepEqual(R('file://host/share'), { redacted: 'file://host/share', hits: 0 });
  // "C://x" is excluded by (?!/) as well (scheme-like shape).
  assert.deepEqual(R('C://x'), { redacted: 'C://x', hits: 0 });
});

test('redact (W5): idempotence after each new pattern', () => {
  for (const x of [
    'fileC:\\Users\\alice\\secret.txt', 'C:/Users/x', 'password: hunter22', 'token=\tabcdef',
    'secret:   zzzzzzzz', 'see https://example.com/x and fileD:\\a then password: pppppp',
  ]) {
    const once = R(x).redacted;
    const twice = R(once);
    assert.equal(twice.redacted, once, x);
    assert.equal(twice.hits, 0, x);
  }
});

test('redact: idempotence over a battery of inputs (second pass identical, 0 hits)', () => {
  const inputs = [
    'key sk-ABCD1234efgh and path C:\\Users\\x\\y end',
    'Bearer abcdefghijk token=zzzzzz password:pppppp secret:ssssss',
    '-----BEGIN EC PRIVATE KEY-----\nabc\n-----END EC PRIVATE KEY----- tail',
    'secret:-----BEGIN PRIVATE KEY-----\nA B\n-----END PRIVATE KEY-----',
    'C:\\-----BEGIN PRIVATE KEY-----\nA\n-----END PRIVATE KEY-----',
    '0123456789abcdef0123456789abcdef sk-xxxxxxxx',
    'token=[redacted] [redacted]',
    'https://example.com/a?token=abcdefgh',
    '混合文本 sk-ABCDEFGH 中文 Bearer 12345678',
  ];
  for (const x of inputs) {
    const once = R(x).redacted;
    const twice = R(once);
    assert.equal(twice.redacted, once, x);
    assert.equal(twice.hits, 0, x);
  }
});

test('redact: already-redacted placeholder text yields 0 hits', () => {
  assert.deepEqual(R('[redacted] and [redacted]'), { redacted: '[redacted] and [redacted]', hits: 0 });
});

test('redact: CJK prose and ordinary English untouched', () => {
  const prose = [
    '今天天气很好，我们去公园散步吧。会议定在下午三点，请准时参加。',
    '密码学是一门有趣的学科；令牌、秘密、钥匙这些词本身不应被替换。',
    'The token bucket algorithm limits rate. Secrets of success: patience.',
    'Visit https://example.com/path for details: it works.',
    'Ratio 3:1 and time 10:30, see section A: overview.',
  ];
  for (const p of prose) assert.deepEqual(R(p), { redacted: p, hits: 0 }, p);
});

test('redact: non-string inputs → {redacted:"", hits:0}', () => {
  for (const x of [undefined, null, 0, 123, true, {}, [], ['sk-ABCDEFGH'], new String('sk-ABCDEFGH'), Symbol('s'), () => 'x']) {
    let r;
    assert.doesNotThrow(() => { r = redact(x); });
    assert.deepEqual(r, { redacted: '', hits: 0 });
  }
});

test('redact: empty string → unchanged, 0 hits', () => {
  assert.deepEqual(R(''), { redacted: '', hits: 0 });
});

test('redact: overlapping candidates counted once per replacement', () => {
  assert.deepEqual(R('Bearer sk-ABCDEFGHIJ'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(R('token=0123456789abcdef0123456789abcdef'), { redacted: '[redacted]', hits: 1 });
});
