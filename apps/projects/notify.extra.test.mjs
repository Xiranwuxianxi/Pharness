// Adversarial extra tests for notify.mjs (SPEC.md, updated for SPEC-W5.md fixes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { buildHookRequest } from './notify.mjs';

const SECRET = 'SECtest123';
const NOW = 1700000000000;
const HOOK = 'https://example.com/hook?key=K';
const base = (o = {}) => ({ platform: 'a', secret: SECRET, webhook: HOOK, text: 'hello', now: NOW, ...o });
const err = (msg) => (e) => e instanceof Error && e.message === msg;
const signA = (secret, ts) => createHmac('sha256', secret).update(ts + '\n' + secret, 'utf8').digest('base64');
const signB = (secret, ts) => createHmac('sha256', ts + '\n' + secret).update('', 'utf8').digest('base64');

// ---------- platform ----------
test('platform is case-sensitive: "A", "B", "C" rejected', () => {
  for (const p of ['A', 'B', 'C', ' a', 'a ', 'ab', '']) {
    assert.throws(() => buildHookRequest(base({ platform: p })), err('bad_platform'), JSON.stringify(p));
  }
});

test('non-string platform rejected', () => {
  for (const p of [undefined, null, 1, 0, true, ['a'], { toString: () => 'a' }, new String('a')]) {
    assert.throws(() => buildHookRequest(base({ platform: p })), err('bad_platform'));
  }
});

test('missing args object → bad_platform (not TypeError)', () => {
  // AMBIGUOUS: spec does not say what happens with no argument; conservative = validation Error, not a crash.
  assert.throws(() => buildHookRequest(), err('bad_platform'));
  assert.throws(() => buildHookRequest({}), err('bad_platform'));
});

test('validation order: bad_platform before bad_webhook/bad_text', () => {
  assert.throws(() => buildHookRequest({ platform: 'x', webhook: 'nope', text: '' }), err('bad_platform'));
  assert.throws(() => buildHookRequest(base({ webhook: 'http://x', text: '' })), err('bad_webhook'));
  assert.throws(() => buildHookRequest(base({ text: '', title: '' })), err('bad_text'));
  assert.throws(() => buildHookRequest(base({ title: '', secret: '' })), err('bad_title'));
});

// ---------- webhook ----------
test('webhook with trailing-dot host is https → accepted, url built verbatim', () => {
  const w = 'https://example.com./hook';
  const r = buildHookRequest(base({ platform: 'c', webhook: w }));
  assert.equal(r.url, w);
});

test('uppercase scheme HTTPS:// parses as https: → accepted; url is the original string unchanged (c)', () => {
  const w = 'HTTPS://EXAMPLE.COM/hook';
  assert.equal(buildHookRequest(base({ platform: 'c', webhook: w })).url, w);
  const ra = buildHookRequest(base({ webhook: w }));
  assert.ok(ra.url.startsWith(w + '?timestamp=1700000000&sign='));
});

test('webhook (W5) surrounded by whitespace is trimmed for all platforms', () => {
  const w = '  https://example.com/hook  ';
  assert.equal(buildHookRequest(base({ platform: 'c', webhook: w })).url, 'https://example.com/hook');
  assert.equal(buildHookRequest(base({ platform: 'b', webhook: '\n\t' + HOOK + ' \r\n' })).url, HOOK);
  assert.ok(buildHookRequest(base({ webhook: w })).url.startsWith('https://example.com/hook?timestamp=1700000000&sign='));
});

test('webhook (W5) with embedded control chars → bad_webhook', () => {
  for (const w of ['https://exa\nmple.com/ho\tok', 'https://example.com/ho\tok', 'https://example.com/a\rb',
    'https://example.com/\u0000x', 'https://example.com/\u001fx']) {
    assert.throws(() => buildHookRequest(base({ platform: 'c', webhook: w })), err('bad_webhook'), JSON.stringify(w));
  }
  // Only whitespace → empty after trim → bad_webhook.
  assert.throws(() => buildHookRequest(base({ webhook: '   ' })), err('bad_webhook'));
  // 0x7f (DEL) is not < 0x20 and is not rejected by this rule.
  assert.equal(buildHookRequest(base({ platform: 'c', webhook: 'https://example.com/a\u007fb' })).url, 'https://example.com/a\u007fb');
});

test('explicit :443 port accepted', () => {
  const w = 'https://example.com:443/hook';
  assert.equal(buildHookRequest(base({ platform: 'c', webhook: w })).url, w);
});

test('non-https protocols and non-strings → bad_webhook', () => {
  for (const w of ['http://example.com', 'ftp://example.com', 'wss://example.com', 'https:', '//example.com', '', undefined, null, 42]) {
    assert.throws(() => buildHookRequest(base({ webhook: w })), err('bad_webhook'), String(w));
  }
});

test('URL object instead of string → bad_webhook', () => {
  // AMBIGUOUS: a URL object "parses via new URL()". Conservative: only strings accepted (implementation does this).
  assert.throws(() => buildHookRequest(base({ webhook: new URL(HOOK) })), err('bad_webhook'));
});

// ---------- text / title boundaries ----------
test('text exactly 2000 after trim OK; 2001 after trim fails', () => {
  const t2000 = '   ' + 'x'.repeat(2000) + '\n\t ';
  assert.equal(buildHookRequest(base({ text: t2000 })).body.text.content.length, 2000);
  assert.throws(() => buildHookRequest(base({ text: ' ' + 'x'.repeat(2001) + ' ' })), err('bad_text'));
});

test('text with only newlines / unicode whitespace → bad_text', () => {
  for (const t of ['\n\n\n', '\r\n', '\t\n ', '\u3000\u00a0', '\ufeff']) {
    assert.throws(() => buildHookRequest(base({ text: t })), err('bad_text'), JSON.stringify(t));
  }
});

test('non-string text → bad_text', () => {
  for (const t of [undefined, null, 5, ['hello'], new String('hello')]) {
    assert.throws(() => buildHookRequest(base({ text: t })), err('bad_text'));
  }
});

test('title exactly 100 after trim OK; 101 fails', () => {
  const r = buildHookRequest(base({ title: '  ' + 't'.repeat(100) + '  ' }));
  assert.equal(r.body.markdown.title, 't'.repeat(100));
  assert.throws(() => buildHookRequest(base({ title: 't'.repeat(101) })), err('bad_title'));
});

test('title empty / whitespace / non-string → bad_title', () => {
  for (const t of ['', '   ', '\n', 5, false, {}]) {
    assert.throws(() => buildHookRequest(base({ title: t })), err('bad_title'), JSON.stringify(t));
  }
});

test('title null → bad_title', () => {
  // AMBIGUOUS: "optional. If present" — is null "present"? Conservative: only undefined means absent.
  assert.throws(() => buildHookRequest(base({ title: null })), err('bad_title'));
});

// ---------- platform b / c specifics ----------
test('platform b with a valid title → bad_title', () => {
  assert.throws(() => buildHookRequest(base({ platform: 'b', title: 'T' })), err('bad_title'));
});

test('platform b with title AND missing secret → bad_title first', () => {
  // AMBIGUOUS: b-title rule lives in the platform section; ordering vs missing_secret (rule 5) unspecified.
  // Conservative: title validation (rule 4) precedes secret (rule 5).
  assert.throws(() => buildHookRequest(base({ platform: 'b', title: 'T', secret: '' })), err('bad_title'));
});

test('platform c markdown body has NO title field', () => {
  const r = buildHookRequest(base({ platform: 'c', title: 'Hi', text: ' body ' }));
  assert.deepEqual(r.body, { msgtype: 'markdown', markdown: { content: 'body' } });
  assert.equal(Object.hasOwn(r.body.markdown, 'title'), false);
  assert.equal(Object.hasOwn(r.body.markdown, 'text'), false);
});

test('platform c ignores any secret value, even invalid types', () => {
  for (const s of [undefined, '', null, 123, {}]) {
    const r = buildHookRequest(base({ platform: 'c', secret: s }));
    assert.deepEqual(r, { url: HOOK, body: { msgtype: 'text', text: { content: 'hello' } } });
  }
});

test('missing_secret for non-string / empty secret on a and b', () => {
  for (const p of ['a', 'b']) {
    for (const s of [undefined, '', null, 1, ['x']]) {
      assert.throws(() => buildHookRequest(base({ platform: p, secret: s })), err('missing_secret'));
    }
  }
});

test('b body exact shape and sign recomputed independently', () => {
  const r = buildHookRequest(base({ platform: 'b' }));
  assert.deepEqual(r, {
    url: HOOK,
    body: { timestamp: '1700000000', sign: signB(SECRET, '1700000000'), msg_type: 'text', content: { text: 'hello' } },
  });
  assert.equal(r.body.sign, 'eHRRCyLH7Z4IJQSJlfwertHZThRUYVu2hTUH02xPXYU=');
});

// ---------- platform a URL building ----------
test('a (W5): webhook with "?" and "#fragment" — fragment stripped, sign appended to query', () => {
  const w = 'https://example.com/hook?key=K#frag';
  const r = buildHookRequest(base({ webhook: w }));
  const sign = signA(SECRET, '1700000000');
  assert.equal(r.url, 'https://example.com/hook?key=K&timestamp=1700000000&sign=' + encodeURIComponent(sign));
  assert.equal(new URL(r.url).searchParams.get('sign'), sign);
  assert.equal(new URL(r.url).hash, '');
});

test('a (W5): "?" only inside fragment no longer counts — fragment stripped, "?" used', () => {
  const w = 'https://example.com/hook#a?b';
  const r = buildHookRequest(base({ webhook: w }));
  assert.ok(r.url.startsWith('https://example.com/hook?timestamp=1700000000&sign='), r.url);
  assert.ok(!r.url.includes('#'));
});

test('a (W5): whitespace + query + fragment combo', () => {
  const r = buildHookRequest(base({ webhook: '  https://example.com/hook?key=K#x?y=z  ' }));
  assert.equal(r.url, 'https://example.com/hook?key=K&timestamp=1700000000&sign=' + encodeURIComponent(signA(SECRET, '1700000000')));
});

test('b/c (W5): fragment stripped, query kept; bare "#" stripped', () => {
  assert.equal(buildHookRequest(base({ platform: 'b', webhook: HOOK + '#frag' })).url, HOOK);
  assert.equal(buildHookRequest(base({ platform: 'c', webhook: HOOK + '#a#b' })).url, HOOK);
  assert.equal(buildHookRequest(base({ platform: 'c', webhook: HOOK + '#' })).url, HOOK);
});

test('a: webhook ending with bare "?" → "&" appended (literal formula)', () => {
  const w = 'https://example.com/hook?';
  assert.ok(buildHookRequest(base({ webhook: w })).url.startsWith('https://example.com/hook?&timestamp='));
});

test('a: sign URL-encoding of "+", "/" and "=" is correct', () => {
  let sawPlus = false, sawSlash = false, sawEq = false;
  for (let i = 0; i < 400 && !(sawPlus && sawSlash && sawEq); i++) {
    const now = NOW + i * 1000;
    const ts = String(Math.floor(now / 1000));
    const sign = signA(SECRET, ts);
    const r = buildHookRequest(base({ now, webhook: 'https://example.com/hook' }));
    const expected = sign.replace(/\+/g, '%2B').replace(/\//g, '%2F').replace(/=/g, '%3D');
    assert.equal(r.url, `https://example.com/hook?timestamp=${ts}&sign=${expected}`);
    // Round trip through URLSearchParams must recover the exact base64 sign (no "+"→space corruption).
    assert.equal(new URL(r.url).searchParams.get('sign'), sign);
    if (sign.includes('+')) sawPlus = true;
    if (sign.includes('/')) sawSlash = true;
    if (sign.includes('=')) sawEq = true;
  }
  assert.ok(sawPlus && sawSlash && sawEq, 'vectors covering +, / and = were exercised');
});

test('a: non-ASCII secret / text handled as UTF-8', () => {
  const r = buildHookRequest(base({ secret: '密钥🔑', text: '  你好  ' }));
  const sign = signA('密钥🔑', '1700000000');
  assert.ok(r.url.endsWith('&sign=' + encodeURIComponent(sign)));
  assert.deepEqual(r.body, { msgtype: 'text', text: { content: '你好' } });
});

// ---------- now ----------
test('now = 0 → timestamp "0"', () => {
  assert.equal(buildHookRequest(base({ platform: 'b', now: 0 })).body.timestamp, '0');
});

test('negative now → floor semantics ("-1", "-1", "-2")', () => {
  assert.equal(buildHookRequest(base({ platform: 'b', now: -1 })).body.timestamp, '-1');
  assert.equal(buildHookRequest(base({ platform: 'b', now: -1000 })).body.timestamp, '-1');
  assert.equal(buildHookRequest(base({ platform: 'b', now: -1001 })).body.timestamp, '-2');
});

test('now floors sub-second ms: 1700000000999 → "1700000000"', () => {
  assert.equal(buildHookRequest(base({ platform: 'b', now: 1700000000999 })).body.timestamp, '1700000000');
});

test('non-integer now throws an Error (actual message: bad_now — not in spec)', () => {
  // AMBIGUOUS: spec says now is an "optional integer" but defines no error code. Conservative: reject rather than
  // silently sign with a bogus timestamp. Implementation throws Error('bad_now'); documented, not spec-mandated.
  for (const n of [1.5, NaN, Infinity, '1700000000000', null, 2 ** 53]) {
    assert.throws(() => buildHookRequest(base({ now: n })), (e) => e instanceof Error && e.message === 'bad_now', String(n));
  }
});

test('now omitted → uses Date.now() (timestamp within test window)', () => {
  const lo = Math.floor(Date.now() / 1000);
  const ts = Number(buildHookRequest(base({ platform: 'b', now: undefined })).body.timestamp);
  const hi = Math.floor(Date.now() / 1000);
  assert.ok(ts >= lo && ts <= hi);
});

// ---------- purity ----------
test('purity: 100 repeated calls deep-equal; inputs not mutated; outputs not shared', () => {
  for (const p of ['a', 'b', 'c']) {
    const args = Object.freeze(base({ platform: p, title: p === 'b' ? undefined : ' T ' }));
    const first = buildHookRequest(args);
    for (let i = 0; i < 100; i++) assert.deepEqual(buildHookRequest(args), first);
    const again = buildHookRequest(args);
    assert.notEqual(again.body, first.body);
    JSON.parse(JSON.stringify(first)); // serializable
    assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
  }
});
