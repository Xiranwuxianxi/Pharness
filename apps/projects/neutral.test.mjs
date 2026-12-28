import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neutralize } from './neutral.mjs';

const base = (o) => ({ title: '', doneMeans: '', note: '', forbidden: [], ...o });

test('vector 1: project + path, longest wins, not suspicious', () => {
  const r = neutralize(base({
    forbidden: [{ value: 'Pharness', kind: 'project' }, { value: 'E:\\Opc\\Pharness', kind: 'path' }],
    title: 'Fix Pharness bug',
    note: 'in E:\\Opc\\Pharness\\src',
  }));
  assert.equal(r.title, 'Fix project-1 bug');
  assert.equal(r.note, 'in path-1\\src');
  assert.equal(r.replacements, 2);
  assert.equal(r.suspicious, false);
});

test('vector 2: person case-insensitive', () => {
  const r = neutralize(base({ forbidden: [{ value: 'Alice', kind: 'person' }], note: 'alice and ALICE' }));
  assert.equal(r.note, 'person-1 and person-1');
  assert.equal(r.replacements, 2);
});

test('path is case-sensitive', () => {
  const r = neutralize(base({ forbidden: [{ value: 'src/Lib', kind: 'path' }], note: 'src/Lib src/lib' }));
  assert.equal(r.note, 'path-1 src/lib');
  assert.equal(r.replacements, 1);
});

test('vector 3: drive path suspicious with empty forbidden', () => {
  const r = neutralize(base({ note: 'see C:\\temp\\x' }));
  assert.equal(r.suspicious, true);
  assert.equal(r.replacements, 0);
  assert.equal(r.note, 'see C:\\temp\\x');
});

test('vector 4: longest wins', () => {
  const r = neutralize(base({
    forbidden: [{ value: 'Ab', kind: 'project' }, { value: 'AbC', kind: 'project' }],
    title: 'AbC and Ab',
  }));
  assert.equal(r.title, 'project-2 and project-1');
  assert.equal(r.replacements, 2);
});

test('vector 5: URL detection', () => {
  assert.equal(neutralize(base({ note: 'https://example.com/x' })).suspicious, true);
  assert.equal(neutralize(base({ title: 'http://h' })).suspicious, true);
  assert.equal(neutralize(base({ note: 'plain text only' })).suspicious, false);
});

test('POSIX home and UNC detection', () => {
  assert.equal(neutralize(base({ note: 'at /Users/bob/x' })).suspicious, true);
  assert.equal(neutralize(base({ doneMeans: 'at /home/bob' })).suspicious, true);
  assert.equal(neutralize(base({ note: '\\\\server\\share' })).suspicious, true);
  assert.equal(neutralize(base({ note: 'x \\\\srv01\\s' })).suspicious, true);
  assert.equal(neutralize(base({ note: '/usr/local/bin a\\b' })).suspicious, false);
});

test('suspicious checked after replacement', () => {
  const r = neutralize(base({ forbidden: [{ value: 'C:\\secret', kind: 'path' }], note: 'C:\\secret' }));
  assert.equal(r.note, 'path-1');
  assert.equal(r.suspicious, false);
});

test('vector 6: errors', () => {
  assert.throws(() => neutralize(base({ title: 1 })), { message: 'bad_text' });
  assert.throws(() => neutralize(base({ doneMeans: null })), { message: 'bad_text' });
  assert.throws(() => neutralize({ title: 'a', doneMeans: 'b', forbidden: [] }), { message: 'bad_text' });
  assert.throws(() => neutralize(null), { message: 'bad_text' });
  assert.throws(() => neutralize(base({ forbidden: 'x' })), { message: 'bad_forbidden' });
  assert.throws(() => neutralize(base({ forbidden: undefined })), { message: 'bad_forbidden' });
  assert.throws(() => neutralize(base({ forbidden: [null] })), { message: 'bad_forbidden' });
  assert.throws(() => neutralize(base({ forbidden: [{ value: '', kind: 'project' }] })), { message: 'bad_forbidden' });
  assert.throws(() => neutralize(base({ forbidden: [{ value: 'x', kind: 'org' }] })), { message: 'bad_forbidden' });
  assert.throws(() => neutralize(base({ forbidden: [{ value: 5, kind: 'repo' }] })), { message: 'bad_forbidden' });
});

test('vector 7: stability and frozen inputs', () => {
  const forbidden = Object.freeze([
    Object.freeze({ value: 'Acme', kind: 'project' }),
    Object.freeze({ value: 'acme-web', kind: 'repo' }),
  ]);
  const input = Object.freeze({ title: 'Acme acme-web', doneMeans: 'ACME', note: 'x', forbidden });
  const a = neutralize(input);
  const b = neutralize(input);
  assert.deepEqual(a, b);
  assert.deepEqual(a, {
    title: 'project-1 repo-1', doneMeans: 'project-1', note: 'x', replacements: 3, suspicious: false,
  });
  assert.equal(input.title, 'Acme acme-web');
});

test('multi-kind numbering stable across fields', () => {
  const r = neutralize({
    forbidden: [
      { value: 'Zed', kind: 'person' },
      { value: 'Foo', kind: 'project' },
      { value: 'foo-repo', kind: 'repo' },
      { value: 'Bar', kind: 'project' },
      { value: 'Amy', kind: 'person' },
      { value: '/srv/x', kind: 'path' },
    ],
    title: 'Bar Foo',
    doneMeans: 'Amy Zed foo-repo',
    note: '/srv/x Bar',
  });
  assert.equal(r.title, 'project-2 project-1');
  assert.equal(r.doneMeans, 'person-2 person-1 repo-1');
  assert.equal(r.note, 'path-1 project-2');
  assert.equal(r.replacements, 7);
});

test('overlap single pass: tokens never re-replaced', () => {
  const r = neutralize(base({
    forbidden: [{ value: 'abc', kind: 'project' }, { value: 'project', kind: 'repo' }, { value: '-1', kind: 'person' }],
    title: 'abc',
  }));
  assert.equal(r.title, 'project-1');
  assert.equal(r.replacements, 1);
  const r2 = neutralize(base({ forbidden: [{ value: 'aa', kind: 'project' }], note: 'aaaaa' }));
  assert.equal(r2.note, 'project-1project-1a');
  assert.equal(r2.replacements, 2);
});

test('100 forbidden values stress deterministic', () => {
  const forbidden = [];
  const kinds = ['project', 'repo', 'person', 'path'];
  for (let i = 0; i < 100; i++) forbidden.push({ value: `Name${i}x`, kind: kinds[i % 4] });
  const words = forbidden.map((f) => f.value);
  const text = words.join(' ') + ' ' + words.slice().reverse().join(',');
  const input = { title: text, doneMeans: text.toUpperCase(), note: text, forbidden };
  const a = neutralize(input);
  const b = neutralize(structuredClone(input));
  assert.deepEqual(a, b);
  // ci kinds (75) match in upper-cased doneMeans twice each; path (25) does not.
  assert.equal(a.replacements, 200 + 200 + 150);
  assert.ok(!/Name\d+x/.test(a.title));
  assert.ok(a.title.startsWith('project-1 repo-1 person-1 path-1 project-2'));
  assert.ok(a.title.includes('path-25'));
});
