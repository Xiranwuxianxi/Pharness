import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHookRequest } from './notify.mjs';

const secret = 'SECtest123';
const now = 1700000000000;
const webhook = 'https://example.com/hook?key=K';
const text = 'hello';
const base = { secret, now, webhook, text };

const throwsMsg = (fn, msg) => assert.throws(fn, (e) => e instanceof Error && e.message === msg);

// Fixed vectors
test('vector a', () => {
  const r = buildHookRequest({ ...base, platform: 'a' });
  assert.equal(
    r.url,
    'https://example.com/hook?key=K&timestamp=1700000000&sign=7fCUxQL00TYiw2wM%2F5r2AGdFYNyPxJOB3cKbGE1L6IY%3D'
  );
  assert.deepEqual(r.body, { msgtype: 'text', text: { content: 'hello' } });
});

test('vector b', () => {
  const r = buildHookRequest({ ...base, platform: 'b' });
  assert.equal(r.url, webhook);
  assert.deepEqual(r.body, {
    timestamp: '1700000000',
    sign: 'eHRRCyLH7Z4IJQSJlfwertHZThRUYVu2hTUH02xPXYU=',
    msg_type: 'text',
    content: { text: 'hello' },
  });
});

test('vector c', () => {
  const r = buildHookRequest({ ...base, platform: 'c' });
  assert.equal(r.url, webhook);
  assert.deepEqual(r.body, { msgtype: 'text', text: { content: 'hello' } });
});

// Errors
test('bad_platform', () => {
  throwsMsg(() => buildHookRequest({ ...base, platform: 'd' }), 'bad_platform');
  throwsMsg(() => buildHookRequest({ ...base, platform: undefined }), 'bad_platform');
});

test('bad_webhook: http://', () => {
  throwsMsg(() => buildHookRequest({ ...base, platform: 'c', webhook: 'http://example.com/hook' }), 'bad_webhook');
});

test('bad_webhook: garbage', () => {
  throwsMsg(() => buildHookRequest({ ...base, platform: 'c', webhook: 'not a url' }), 'bad_webhook');
});

test('bad_text: empty, whitespace, 2001 chars', () => {
  throwsMsg(() => buildHookRequest({ ...base, platform: 'c', text: '' }), 'bad_text');
  throwsMsg(() => buildHookRequest({ ...base, platform: 'c', text: '   \n\t ' }), 'bad_text');
  throwsMsg(() => buildHookRequest({ ...base, platform: 'c', text: 'x'.repeat(2001) }), 'bad_text');
});

test('bad_title: 101 chars', () => {
  throwsMsg(() => buildHookRequest({ ...base, platform: 'a', title: 't'.repeat(101) }), 'bad_title');
  throwsMsg(() => buildHookRequest({ ...base, platform: 'c', title: 't'.repeat(101) }), 'bad_title');
});

test('bad_title: title on b', () => {
  throwsMsg(() => buildHookRequest({ ...base, platform: 'b', title: 'T' }), 'bad_title');
});

test('missing_secret on a and b', () => {
  throwsMsg(() => buildHookRequest({ ...base, platform: 'a', secret: '' }), 'missing_secret');
  throwsMsg(() => buildHookRequest({ ...base, platform: 'a', secret: undefined }), 'missing_secret');
  throwsMsg(() => buildHookRequest({ ...base, platform: 'b', secret: '' }), 'missing_secret');
  throwsMsg(() => buildHookRequest({ ...base, platform: 'b', secret: undefined }), 'missing_secret');
});

test('c ignores secret', () => {
  const r = buildHookRequest({ ...base, platform: 'c', secret: undefined });
  assert.deepEqual(r.body, { msgtype: 'text', text: { content: 'hello' } });
});

// Boundaries
test('text 2000 chars OK', () => {
  const t = 'x'.repeat(2000);
  const r = buildHookRequest({ ...base, platform: 'c', text: t });
  assert.equal(r.body.text.content, t);
});

test('title 100 chars OK', () => {
  const t = 't'.repeat(100);
  const r = buildHookRequest({ ...base, platform: 'a', title: t });
  assert.equal(r.body.markdown.title, t);
});

// Trimming
test('trimming text', () => {
  for (const platform of ['a', 'c']) {
    const r = buildHookRequest({ ...base, platform, text: '  hello  ' });
    assert.equal(r.body.text.content, 'hello');
  }
  const rb = buildHookRequest({ ...base, platform: 'b', text: '  hello  ' });
  assert.equal(rb.body.content.text, 'hello');
});

test('trimming title', () => {
  const r = buildHookRequest({ ...base, platform: 'a', title: '  T  ' });
  assert.equal(r.body.markdown.title, 'T');
});

// Separator
test('a without ? uses ?', () => {
  const r = buildHookRequest({ ...base, platform: 'a', webhook: 'https://example.com/hook' });
  assert.equal(
    r.url,
    'https://example.com/hook?timestamp=1700000000&sign=7fCUxQL00TYiw2wM%2F5r2AGdFYNyPxJOB3cKbGE1L6IY%3D'
  );
});

test('a with ? uses &', () => {
  const r = buildHookRequest({ ...base, platform: 'a' });
  assert.ok(r.url.startsWith('https://example.com/hook?key=K&timestamp='));
});

// Markdown shapes
test('a markdown with title', () => {
  const r = buildHookRequest({ ...base, platform: 'a', title: 'Alert' });
  assert.deepEqual(r.body, { msgtype: 'markdown', markdown: { title: 'Alert', text: 'hello' } });
});

test('c markdown with title', () => {
  const r = buildHookRequest({ ...base, platform: 'c', title: 'Alert' });
  assert.equal(r.url, webhook);
  assert.deepEqual(r.body, { msgtype: 'markdown', markdown: { content: 'hello' } });
});

// Purity
test('purity: identical args deep-equal', () => {
  for (const platform of ['a', 'b', 'c']) {
    const args = { ...base, platform };
    assert.deepEqual(buildHookRequest(args), buildHookRequest({ ...args }));
  }
});

test('body is JSON-serializable', () => {
  const r = buildHookRequest({ ...base, platform: 'a', title: 'X' });
  assert.deepEqual(JSON.parse(JSON.stringify(r.body)), r.body);
});

// ---------- W5: webhook normalization ----------
test('W5: fragment + query combo on a — fragment stripped, sign lands in query (same vector)', () => {
  const r = buildHookRequest({ ...base, platform: 'a', webhook: webhook + '#frag' });
  assert.equal(
    r.url,
    'https://example.com/hook?key=K&timestamp=1700000000&sign=7fCUxQL00TYiw2wM%2F5r2AGdFYNyPxJOB3cKbGE1L6IY%3D'
  );
});

test('W5: b/c return trimmed, fragment-free webhook', () => {
  assert.equal(buildHookRequest({ ...base, platform: 'b', webhook: ' ' + webhook + '#x ' }).url, webhook);
  assert.equal(buildHookRequest({ ...base, platform: 'c', webhook: '\t' + webhook + '#x\n' }).url, webhook);
});

test('W5: embedded control char → bad_webhook', () => {
  throwsMsg(() => buildHookRequest({ ...base, platform: 'c', webhook: 'https://example.com/ho\nok' }), 'bad_webhook');
  throwsMsg(() => buildHookRequest({ ...base, platform: 'a', webhook: 'https://exa\tmple.com/hook' }), 'bad_webhook');
});