// W16 adversarial extra tests for neutral.mjs (spec: SPEC-W15.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neutralize } from './neutral.mjs';

const n = (forbidden, fields = {}) =>
  neutralize({ title: '', doneMeans: '', note: '', forbidden, ...fields });

function deepFreeze(o) {
  if (o && typeof o === 'object') { Object.values(o).forEach(deepFreeze); Object.freeze(o); }
  return o;
}

test('forbidden value appearing inside replacement token is not re-replaced', () => {
  const r = n([{ value: 'Acme', kind: 'project' }, { value: 'project', kind: 'repo' }, { value: '1', kind: 'person' }],
    { title: 'Acme' });
  assert.equal(r.title, 'project-1');
  assert.equal(r.replacements, 1);
});

test('token text in original input IS replaced (only originals scanned)', () => {
  const r = n([{ value: 'project', kind: 'repo' }], { title: 'project-1' });
  assert.equal(r.title, 'repo-1-1');
  assert.equal(r.replacements, 1);
});

test('overlapping same-kind values: longest wins at same start', () => {
  const r = n([{ value: 'foo', kind: 'repo' }, { value: 'foobar', kind: 'repo' }, { value: 'foob', kind: 'repo' }],
    { title: 'foobarx foobx foox' });
  assert.equal(r.title, 'repo-2x repo-3x repo-1x');
  assert.equal(r.replacements, 3);
});

test('overlap at different starts: leftmost match consumed (single pass)', () => {
  const r = n([{ value: 'bcd', kind: 'repo' }, { value: 'abc', kind: 'repo' }], { title: 'abcd' });
  assert.equal(r.title, 'repo-2d');
  assert.equal(r.replacements, 1);
});

test('AMBIGUOUS: Unicode case folding — ß vs SS not matched; Kelvin sign K matches k', () => {
  // AMBIGUOUS: spec says case-insensitive without defining Unicode folding; impl uses toLowerCase.
  const r1 = n([{ value: 'Straße', kind: 'person' }], { note: 'STRASSE strasse Straße STRAßE' });
  assert.equal(r1.note, 'STRASSE strasse person-1 person-1');
  assert.equal(r1.replacements, 2);
  const r2 = n([{ value: 'kim', kind: 'person' }], { note: '\u212Aim' });
  assert.equal(r2.note, 'person-1');
  const r3 = n([{ value: 'ÉLODIE', kind: 'person' }], { note: 'élodie' });
  assert.equal(r3.note, 'person-1');
});

test('path kind is case-sensitive', () => {
  const r = n([{ value: 'E:\\Opc', kind: 'path' }], { note: 'e:\\opc E:\\Opc' });
  assert.equal(r.note, 'e:\\opc path-1');
  assert.equal(r.suspicious, true); // remaining e:\ is a drive path
});

test('path value with trailing backslash', () => {
  const r = n([{ value: 'E:\\Opc\\', kind: 'path' }], { note: 'in E:\\Opc\\src and E:\\Opc' });
  assert.equal(r.note, 'in path-1src and E:\\Opc');
  assert.equal(r.replacements, 1);
  assert.equal(r.suspicious, true); // unreplaced 'E:\Opc' (no trailing backslash) still matches drive regex
  const r2 = n([{ value: 'E:\\Opc\\', kind: 'path' }], { note: 'in E:\\Opc\\src' });
  assert.equal(r2.note, 'in path-1src');
  assert.equal(r2.suspicious, false);
});

test('forbidden empty string value -> bad_forbidden', () => {
  assert.throws(() => n([{ value: '', kind: 'project' }]), { message: 'bad_forbidden' });
});

test('other malformed forbidden -> bad_forbidden', () => {
  for (const f of [null, undefined, 'x', {}, [null], ['x'], [{ value: 'a' }], [{ value: 'a', kind: 'org' }],
    [{ value: 1, kind: 'repo' }], [{ value: 'a', kind: 'Repo' }]]) {
    assert.throws(() => n(f), { message: 'bad_forbidden' });
  }
});

test('suspicious scan runs on replaced text only (fully-forbidden path clears)', () => {
  const r = n([{ value: 'C:\\Users\\bob', kind: 'path' }], { note: 'see C:\\Users\\bob' });
  assert.equal(r.note, 'see path-1');
  assert.equal(r.suspicious, false);
});

test('suspicious: POSIX home replaced -> clean', () => {
  const r = n([{ value: '/home/alice', kind: 'path' }], { doneMeans: 'cd /home/alice/x' });
  assert.equal(r.doneMeans, 'cd path-1/x');
  assert.equal(r.suspicious, false);
});

test('AMBIGUOUS: URL host replaced by token still counts as URL with host', () => {
  // AMBIGUOUS: spec scans replaced text; token 'project-1' is a valid host, so suspicious stays true.
  const r = n([{ value: 'acme.internal', kind: 'project' }], { note: 'https://acme.internal/x' });
  assert.equal(r.note, 'https://project-1/x');
  assert.equal(r.suspicious, true);
});

test('suspicious in doneMeans/title also detected', () => {
  assert.equal(n([], { title: '\\\\server\\share' }).suspicious, true);
  assert.equal(n([], { doneMeans: 'x /Users/bob' }).suspicious, true);
  assert.equal(n([], { doneMeans: 'plain text' }).suspicious, false);
});

test('100 forbidden values: deterministic, numbering per kind', () => {
  const kinds = ['project', 'repo', 'person', 'path'];
  const forbidden = Array.from({ length: 100 }, (_, i) => ({ value: `Tok${String(i).padStart(3, '0')}x`, kind: kinds[i % 4] }));
  const text = forbidden.map((f) => f.value).join(' ');
  const input = deepFreeze({ title: text, doneMeans: text.toLowerCase(), note: text, forbidden });
  const a = neutralize(input);
  const b = neutralize(input);
  assert.deepEqual(a, b);
  const expected = forbidden.map((f, i) => `${f.kind}-${Math.floor(i / 4) + 1}`).join(' ');
  assert.equal(a.title, expected);
  assert.equal(a.note, expected);
  // lowercase: paths (case-sensitive) remain lowercase originals
  const expectedLower = forbidden.map((f, i) => (f.kind === 'path' ? f.value.toLowerCase() : `${f.kind}-${Math.floor(i / 4) + 1}`)).join(' ');
  assert.equal(a.doneMeans, expectedLower);
  assert.equal(a.replacements, 100 + 100 + 75);
});

test('newlines and tabs preserved', () => {
  const r = n([{ value: 'Acme', kind: 'project' }],
    { title: 'a\tAcme\tb', doneMeans: 'line1\nAcme\r\nline3\n', note: '\n\t\n' });
  assert.equal(r.title, 'a\tproject-1\tb');
  assert.equal(r.doneMeans, 'line1\nproject-1\r\nline3\n');
  assert.equal(r.note, '\n\t\n');
});

test('forbidden value containing newline matched literally', () => {
  const r = n([{ value: 'a\nb', kind: 'repo' }], { note: 'xa\nby A\nB' });
  assert.equal(r.note, 'xrepo-1y repo-1');
});

test('AMBIGUOUS: duplicate forbidden entries share a token', () => {
  // AMBIGUOUS: spec silent on duplicates; impl reuses first token (case-insensitive key for non-path).
  const r = n([{ value: 'Acme', kind: 'project' }, { value: 'ACME', kind: 'project' }, { value: 'Beta', kind: 'project' }],
    { title: 'acme Beta' });
  assert.equal(r.title, 'project-1 project-2');
});

test('AMBIGUOUS: same value under two kinds -> earlier array entry wins', () => {
  // AMBIGUOUS: spec silent on cross-kind ties of equal length.
  const r = n([{ value: 'Alice', kind: 'person' }, { value: 'Alice', kind: 'project' }], { title: 'Alice' });
  assert.equal(r.title, 'person-1');
});

test('regex metacharacters in values treated literally', () => {
  const r = n([{ value: 'a.b*c', kind: 'repo' }], { title: 'aXbbc a.b*c' });
  assert.equal(r.title, 'aXbbc repo-1');
});

test('AMBIGUOUS: null/non-object input -> bad_text; missing forbidden -> bad_forbidden', () => {
  // AMBIGUOUS: spec does not define error for non-object argument.
  assert.throws(() => neutralize(null), { message: 'bad_text' });
  assert.throws(() => neutralize('x'), { message: 'bad_text' });
  assert.throws(() => neutralize({ title: '', doneMeans: '', note: '' }), { message: 'bad_forbidden' });
  assert.throws(() => neutralize({ title: 1, doneMeans: '', note: '', forbidden: 'bad' }), { message: 'bad_text' });
});

test('frozen input not mutated', () => {
  const forbidden = [{ value: 'Acme', kind: 'project' }];
  const input = deepFreeze({ title: 'Acme', doneMeans: 'x', note: 'y', forbidden });
  const snap = JSON.stringify(input);
  neutralize(input);
  assert.equal(JSON.stringify(input), snap);
});
