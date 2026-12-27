import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateEndpoint, decideNotify, redact } from './policy.mjs';

// ---------- validateEndpoint ----------

test('validateEndpoint: fixed vectors', () => {
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/robot/send?access_token=X'), { ok: true });
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook/abc'), { ok: true });
  assert.deepEqual(validateEndpoint('c', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=K'), { ok: true });
  assert.deepEqual(validateEndpoint('a', 'http://oapi.dingtalk.com/robot/send'), { ok: false, reason: 'bad_protocol' });
  assert.deepEqual(validateEndpoint('a', 'https://127.0.0.1/robot/send'), { ok: false, reason: 'bad_host' });
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com.evil.com/robot/send'), { ok: false, reason: 'bad_host' });
  assert.deepEqual(validateEndpoint('a', 'https://u:p@oapi.dingtalk.com/robot/send'), { ok: false, reason: 'userinfo' });
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com:8443/robot/send'), { ok: false, reason: 'bad_port' });
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/other'), { ok: false, reason: 'bad_path' });
});

test('validateEndpoint: bad_input', () => {
  for (const [p, u] of [
    ['d', 'https://oapi.dingtalk.com/robot/send'],
    ['A', 'https://oapi.dingtalk.com/robot/send'],
    ['__proto__', 'https://oapi.dingtalk.com/robot/send'],
    [null, 'https://oapi.dingtalk.com/robot/send'],
    ['a', 42],
    ['a', undefined],
    ['a', 'not a url'],
    ['a', ''],
  ]) {
    assert.deepEqual(validateEndpoint(p, u), { ok: false, reason: 'bad_input' }, `${p} ${u}`);
  }
  assert.doesNotThrow(() => validateEndpoint());
});

test('validateEndpoint: case-insensitive host, port 443, lark, other b/c', () => {
  assert.deepEqual(validateEndpoint('a', 'https://OAPI.DingTalk.COM/robot/send'), { ok: true });
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com:443/robot/send'), { ok: true });
  assert.deepEqual(validateEndpoint('b', 'https://open.larksuite.com/open-apis/bot/v2/hook/x'), { ok: true });
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook'), { ok: false, reason: 'bad_path' });
  assert.deepEqual(validateEndpoint('c', 'https://oapi.dingtalk.com/cgi-bin/webhook/send'), { ok: false, reason: 'bad_host' });
  assert.deepEqual(validateEndpoint('a', 'https://[::1]/robot/send'), { ok: false, reason: 'bad_host' });
  assert.deepEqual(validateEndpoint('a', 'https://u@oapi.dingtalk.com/robot/send'), { ok: false, reason: 'userinfo' });
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/robot/../x/robot/send'), { ok: false, reason: 'bad_path' });
});

test('validateEndpoint (W5): exact paths for a/c, single non-empty segment for b', () => {
  const BP = { ok: false, reason: 'bad_path' };
  for (const p of ['/robot/send.evil', '/robot/sendevil', '/robot/send/extra', '/robot/send2', '/robot/send/']) {
    assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com' + p), BP, p);
  }
  for (const p of ['/cgi-bin/webhook/sendX', '/cgi-bin/webhook/send/', '/cgi-bin/webhook/send.evil', '/cgi-bin/webhook/send2']) {
    assert.deepEqual(validateEndpoint('c', 'https://qyapi.weixin.qq.com' + p), BP, p);
  }
  for (const p of ['/open-apis/bot/v2/hook/', '/open-apis/bot/v2/hook/abc/def', '/open-apis/bot/v2/hookX/abc', '/open-apis/bot/v2/hook/abc/']) {
    assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn' + p), BP, p);
  }
  // Query strings and fragments do not affect pathname checks.
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/robot/send?access_token=X#frag'), { ok: true });
  assert.deepEqual(validateEndpoint('a', 'https://oapi.dingtalk.com/robot/send#/extra'), { ok: true });
  assert.deepEqual(validateEndpoint('b', 'https://open.feishu.cn/open-apis/bot/v2/hook/abc?x=/y#/z'), { ok: true });
  assert.deepEqual(validateEndpoint('c', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=K#f'), { ok: true });
});

test('validateEndpoint: check order', () => {
  // protocol before userinfo/port/host/path
  assert.equal(validateEndpoint('a', 'http://u:p@evil.com:8080/x').reason, 'bad_protocol');
  // userinfo before port/host/path
  assert.equal(validateEndpoint('a', 'https://u:p@evil.com:8080/x').reason, 'userinfo');
  // port before host/path
  assert.equal(validateEndpoint('a', 'https://evil.com:8080/x').reason, 'bad_port');
  // host before path
  assert.equal(validateEndpoint('a', 'https://evil.com/x').reason, 'bad_host');
});

// ---------- decideNotify ----------

const base = () => ({
  enabled: true, rule: 'allow', eventType: 'needs_you', allowedEvents: ['needs_you'],
  dedupeKey: 'k1', seenDedupe: [], lastSentAt: 0, sentHour: 0, sentDay: 0, now: 1700000000000,
});
const d = (over) => decideNotify({ ...base(), ...over });

test('decideNotify: fixed vectors', () => {
  assert.deepEqual(d({}), { action: 'send', reason: 'ok' });
  assert.deepEqual(d({ rule: 'approve' }), { action: 'queue', reason: 'approval' });
  assert.deepEqual(d({ rule: 'deny' }), { action: 'skip', reason: 'deny' });
  assert.deepEqual(d({ seenDedupe: ['k1'] }), { action: 'skip', reason: 'dup' });
  assert.deepEqual(d({ lastSentAt: 1700000000000 - 30000 }), { action: 'skip', reason: 'cooldown' });
  assert.deepEqual(d({ sentHour: 10 }), { action: 'skip', reason: 'hour_limit' });
  assert.deepEqual(d({ sentDay: 30 }), { action: 'skip', reason: 'day_limit' });
  assert.deepEqual(d({ enabled: false }), { action: 'skip', reason: 'disabled' });
  assert.deepEqual(d({ eventType: 'other' }), { action: 'skip', reason: 'event' });
});

test('decideNotify: bad_input', () => {
  const bad = { action: 'skip', reason: 'bad_input' };
  assert.deepEqual(decideNotify(), bad);
  assert.deepEqual(decideNotify(null), bad);
  assert.deepEqual(decideNotify('x'), bad);
  for (const over of [
    { enabled: 'true' }, { enabled: undefined },
    { rule: 'ALLOW' }, { rule: undefined },
    { eventType: '' }, { eventType: 1 },
    { allowedEvents: 'needs_you' }, { allowedEvents: [1] },
    { dedupeKey: '' }, { dedupeKey: null },
    { seenDedupe: null }, { seenDedupe: [null] },
    { lastSentAt: -1 }, { lastSentAt: 1.5 }, { lastSentAt: '0' },
    { sentHour: -1 }, { sentDay: 0.5 },
    { now: 0 }, { now: -5 }, { now: NaN }, { now: undefined },
    { cooldownMs: -1 }, { hourMax: 'x' }, { dayMax: 1.2 },
  ]) {
    assert.deepEqual(d(over), bad, JSON.stringify(over));
  }
  // bad_input beats everything else
  assert.deepEqual(d({ enabled: false, rule: 'deny', now: 0 }), bad);
  const throwing = new Proxy({}, { get() { throw new Error('boom'); } });
  assert.deepEqual(decideNotify(throwing), bad);
});

test('decideNotify: decision-order precedence', () => {
  assert.equal(d({ enabled: false, rule: 'deny' }).reason, 'disabled');
  assert.equal(d({ rule: 'deny', seenDedupe: ['k1'] }).reason, 'deny');
  assert.equal(d({ rule: 'deny', eventType: 'other' }).reason, 'deny');
  assert.equal(d({ eventType: 'other', seenDedupe: ['other'], dedupeKey: 'other' }).reason, 'event');
  assert.equal(d({ seenDedupe: ['k1'], lastSentAt: 1700000000000 }).reason, 'dup');
  assert.equal(d({ lastSentAt: 1700000000000, sentHour: 10, sentDay: 30 }).reason, 'cooldown');
  assert.equal(d({ sentHour: 10, sentDay: 30 }).reason, 'hour_limit');
  assert.deepEqual(d({ rule: 'approve', sentDay: 30 }), { action: 'skip', reason: 'day_limit' });
});

test('decideNotify: cooldown boundary', () => {
  const now = 1700000000000;
  assert.equal(d({ lastSentAt: now - 60000 }).reason, 'ok');
  assert.equal(d({ lastSentAt: now - 59999 }).reason, 'cooldown');
  assert.equal(d({ lastSentAt: now - 1000, cooldownMs: 1000 }).reason, 'ok');
  assert.equal(d({ lastSentAt: now - 999, cooldownMs: 1000 }).reason, 'cooldown');
});

test('decideNotify: hour/day boundaries', () => {
  assert.equal(d({ sentHour: 9 }).reason, 'ok');
  assert.equal(d({ sentHour: 10 }).reason, 'hour_limit');
  assert.equal(d({ sentDay: 29 }).reason, 'ok');
  assert.equal(d({ sentDay: 30 }).reason, 'day_limit');
  assert.equal(d({ sentHour: 2, hourMax: 2 }).reason, 'hour_limit');
  assert.equal(d({ sentDay: 4, dayMax: 5 }).reason, 'ok');
});

// ---------- redact ----------

test('redact: fixed vector', () => {
  const r = redact('key sk-ABCD1234efgh and path C:\\Users\\x\\y end');
  assert.equal(r.hits, 2);
  assert.ok(!r.redacted.includes('sk-ABCD1234efgh'));
  assert.ok(!r.redacted.includes('C:\\Users'));
  assert.equal(r.redacted, 'key [redacted] and path [redacted] end');
});

test('redact: non-string input', () => {
  for (const v of [undefined, null, 1, {}, []]) assert.deepEqual(redact(v), { redacted: '', hits: 0 });
});

test('redact: each pattern', () => {
  assert.deepEqual(redact('SK-abcdefgh'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(redact('sk-short'), { redacted: 'sk-short', hits: 0 });
  assert.deepEqual(redact('Authorization: Bearer abc.def-ghi_jk'), { redacted: 'Authorization: [redacted]', hits: 1 });
  assert.deepEqual(redact('BEARER\tabcdefgh'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(redact('bearer abc'), { redacted: 'bearer abc', hits: 0 });
  assert.deepEqual(redact('url?TOKEN=abcdef next'), { redacted: 'url?[redacted] next', hits: 1 });
  assert.deepEqual(redact('token=abcde'), { redacted: 'token=abcde', hits: 0 });
  assert.deepEqual(redact('Password:hunter22'), { redacted: '[redacted]', hits: 1 });
  // W5: optional whitespace after the separator is now allowed.
  assert.deepEqual(redact('secret:xxxxxx and secret: spaced'), { redacted: '[redacted] and [redacted]', hits: 2 });
  assert.deepEqual(redact('secret: short'), { redacted: 'secret: short', hits: 0 });
  assert.deepEqual(redact('password: hunter22'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(redact('see d:/data/file.txt'), { redacted: 'see [redacted]', hits: 1 });
  assert.deepEqual(redact('visit https://example.com/a'), { redacted: 'visit https://example.com/a', hits: 0 });
});

test('redact: private key block incl. END line', () => {
  const key = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc def\n-----END RSA PRIVATE KEY-----';
  const r = redact(`before\n${key}\nafter`);
  assert.equal(r.redacted, 'before\n[redacted]\nafter');
  assert.equal(r.hits, 1);
  assert.ok(!r.redacted.includes('END'));
  assert.ok(!r.redacted.includes('PRIVATE KEY'));
  const r2 = redact('-----BEGIN PRIVATE KEY-----\nAAA\n-----END PRIVATE KEY-----');
  assert.deepEqual(r2, { redacted: '[redacted]', hits: 1 });
});

test('redact: hex 31 untouched, 32 redacted', () => {
  const h31 = 'a'.repeat(16) + '0123456789abcde';
  const h32 = h31 + 'F';
  assert.equal(h31.length, 31);
  assert.equal(h32.length, 32);
  assert.deepEqual(redact(`id ${h31} end`), { redacted: `id ${h31} end`, hits: 0 });
  assert.deepEqual(redact(`id ${h32} end`), { redacted: 'id [redacted] end', hits: 1 });
  // not standalone -> untouched
  assert.equal(redact(`x${h32}`).hits, 0);
});

test('redact: ordinary prose incl. CJK untouched', () => {
  for (const s of [
    '今天的构建已经完成，请查看结果。需要你确认一下部署时间：明天上午。',
    'The quick brown fox jumps over the lazy dog: nothing secret here.',
    '任务 W3：校验端点、发送策略与脱敏。',
    '',
  ]) {
    assert.deepEqual(redact(s), { redacted: s, hits: 0 });
  }
});

test('redact: idempotence', () => {
  const samples = [
    'key sk-ABCD1234efgh and path C:\\Users\\x\\y end',
    'Bearer abcdefghijk token=123456 password:qwerty secret:zzzzzz',
    '-----BEGIN EC PRIVATE KEY-----\nxx yy\n-----END EC PRIVATE KEY----- then ' + 'f'.repeat(40),
    'password:-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----',
    'mixed 中文 sk-aaaaaaaaaa 路径 E:\\测试\\文件.txt',
    'nothing to see',
    '[redacted] already',
  ];
  for (const s of samples) {
    const once = redact(s);
    const twice = redact(once.redacted);
    assert.equal(twice.redacted, once.redacted, s);
    assert.equal(twice.hits, 0, s);
  }
  assert.ok(!redact(samples[3]).redacted.includes('abc'));
});

test('redact (W5): glued drive paths caught, URL schemes spared, key patterns allow whitespace', () => {
  assert.deepEqual(redact('fileC:\\Users\\alice\\secret.txt'), { redacted: 'file[redacted]', hits: 1 });
  assert.deepEqual(redact('C:/Users/x'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(redact('https://example.com/x'), { redacted: 'https://example.com/x', hits: 0 });
  assert.deepEqual(redact('see http://a.b/c and ftp://x/y'), { redacted: 'see http://a.b/c and ftp://x/y', hits: 0 });
  assert.deepEqual(redact('password: hunter22'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(redact('token= abcdef'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(redact('secret:\t\tabcdefgh'), { redacted: '[redacted]', hits: 1 });
  assert.deepEqual(redact('password: hunt2'), { redacted: 'password: hunt2', hits: 0 });
  // Idempotence after each new pattern.
  for (const s of ['fileC:\\Users\\alice\\secret.txt', 'C:/Users/x', 'password: hunter22', 'token= abcdef',
    'secret:\t\tabcdefgh', 'x https://example.com/x yC:\\a\\b']) {
    const once = redact(s);
    const twice = redact(once.redacted);
    assert.equal(twice.redacted, once.redacted, s);
    assert.equal(twice.hits, 0, s);
  }
});
