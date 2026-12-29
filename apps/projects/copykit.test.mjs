import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink, link, lstat} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, relative, isAbsolute} from 'node:path';
import {planCopy, snapshot, compareSnapshots, mergePlan} from './copykit.mjs';

async function fixture(t) {
  // Canonical temp base: macOS /var -> /private/var, Windows 8.3 names (RUNNER~1) fail copykit's realpath check.
  const parent = realpathSync.native(resolve(tmpdir()));
  const dir = await mkdtemp(join(parent, 'pharness-copykit-'));
  t.after(async () => {
    const rel = relative(parent, resolve(dir));
    assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel));
    assert.ok(!(await lstat(dir)).isSymbolicLink());
    await rm(dir, {recursive: true, force: true});
  });
  return dir;
}
const entry = text => ({sha256: createHash('sha256').update(text).digest('hex'), size: Buffer.byteLength(text)});
const snap = entries => Object.fromEntries(Object.entries(entries).map(([p, text]) => [p, entry(text)]));
const code = expected => error => error.code === expected;

test('planCopy lists sorted regular files and SHA-256 snapshot preserves exact bytes', async t => {
  const dir = await fixture(t);
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, 'z.txt'), Buffer.from([0, 255, 10]));
  await writeFile(join(dir, 'src', 'a.mjs'), '你好\n');
  await writeFile(join(dir, '__proto__'), 'ordinary');
  const plan = await planCopy(dir);
  assert.deepEqual(plan.files.map(f => f.path), ['__proto__', 'src/a.mjs', 'z.txt']);
  assert.equal(plan.totalBytes, 18);
  const result = await snapshot(dir);
  assert.equal(Object.getPrototypeOf(result), null);
  assert.deepEqual(result.__proto__, entry('ordinary'));
  assert.deepEqual(result['z.txt'], {sha256: createHash('sha256').update(Buffer.from([0, 255, 10])).digest('hex'), size: 3});
  assert.deepEqual(result['src/a.mjs'], entry('你好\n'));
  assert.deepEqual(await readFile(join(dir, 'src', 'a.mjs'), 'utf8'), '你好\n');
});

test('exclude names case-insensitively at any segment, including .git files and secret directories', async t => {
  const dir = await fixture(t);
  const names = ['.GIT', '.env', '.env.local', '.npmrc', 'a.PEM', 'secret.txt', 'credentials.json',
    'id_rsa', 'id_ecdsa', '.gitmodules', '.gitconfig', '.git-credentials', 'signing.jks'];
  for (const name of names) await writeFile(join(dir, name), 'DO NOT READ');
  for (const name of ['NODE_MODULES', 'target', '.ssh', '.aws', 'nested-secret']) {
    await mkdir(join(dir, name));
    await writeFile(join(dir, name, 'payload.txt'), 'DO NOT READ');
  }
  await writeFile(join(dir, 'safe.txt'), 'ok');
  const plan = await planCopy(dir);
  assert.deepEqual(plan.files, [{path: 'safe.txt', size: 2}]);
  assert.equal(plan.skipped.length, names.length + 5);
  assert.deepEqual(Object.keys(await snapshot(dir)), ['safe.txt']);
  for (const path of ['.git/config', 'src/.ENV/a', 'node_modules/a', '.ssh/a', '.git']) {
    assert.throws(() => mergePlan({}, snap({[path]: 'x'}), {}), code('excluded_path'));
  }
});

test('junction/directory symlink escape is skipped; a linked root or ancestor is rejected', async t => {
  const dir = await fixture(t), source = join(dir, 'source'), outside = join(dir, 'outside');
  await mkdir(source); await mkdir(outside); await mkdir(join(outside, 'sub'));
  await writeFile(join(outside, 'escape.txt'), 'outside');
  await writeFile(join(source, 'safe.txt'), 'inside');
  const junction = join(source, 'escape');
  // Windows junctions do not require symbolic-link privilege. Never silently skip this test.
  await symlink(outside, junction, process.platform === 'win32' ? 'junction' : 'dir');
  assert.ok((await lstat(junction)).isSymbolicLink());
  assert.deepEqual((await planCopy(source)).skipped, [{path: 'escape', reason: 'link'}]);
  assert.deepEqual(Object.keys(await snapshot(source)), ['safe.txt']);
  await assert.rejects(planCopy(junction), code('unsafe_directory'));
  await assert.rejects(snapshot(join(junction, 'sub')), code('unsafe_directory'));
  assert.equal(await readFile(join(outside, 'escape.txt'), 'utf8'), 'outside');
});

test('hardlinks are skipped so a copy plan cannot share an inode with the source', async t => {
  const dir = await fixture(t);
  await writeFile(join(dir, 'a'), 'shared');
  await link(join(dir, 'a'), join(dir, 'b'));
  assert.deepEqual((await planCopy(dir)).files, []);
  assert.deepEqual((await planCopy(dir)).skipped.map(s => s.reason), ['hardlink', 'hardlink']);
});

test('all limits reject the whole plan/snapshot rather than silently truncate', async t => {
  const dir = await fixture(t);
  await writeFile(join(dir, 'a'), '1234'); await writeFile(join(dir, 'b'), '5678');
  for (const [options, expected] of [
    [{maxFiles: 1}, 'max_files'], [{maxFileBytes: 3}, 'max_file_bytes'],
    [{maxTotalBytes: 7}, 'max_total_bytes'], [{maxEntries: 1}, 'max_entries'],
  ]) for (const fn of [planCopy, snapshot]) await assert.rejects(fn(dir, options), code(expected));
  assert.equal((await planCopy(dir, {maxFiles: 2, maxFileBytes: 4, maxTotalBytes: 8})).totalBytes, 8);
  for (const value of [-1, NaN, Infinity, 1.5, '2', Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(planCopy(dir, {maxFiles: value}), code('bad_limits'));
  }
  await mkdir(join(dir, 'sub'));
  await assert.rejects(snapshot(dir, {maxDepth: 0}), code('max_depth'));
  await assert.rejects(planCopy('relative/root'), code('absolute_root_required'));
});

test('zero byte files and zero budgets have explicit semantics', async t => {
  const dir = await fixture(t);
  assert.deepEqual((await planCopy(dir, {maxFiles: 0, maxTotalBytes: 0})).files, []);
  await writeFile(join(dir, 'empty'), '');
  assert.deepEqual((await snapshot(dir, {maxFileBytes: 0, maxTotalBytes: 0})).empty, entry(''));
  await assert.rejects(planCopy(dir, {maxFiles: 0}), code('max_files'));
});

test('Windows relative separators normalize; unsafe Windows/POSIX paths fail on every host', () => {
  assert.deepEqual(compareSnapshots({}, snap({'src\\ok.txt': 'x'})), {added: ['src/ok.txt'], modified: [], deleted: []});
  const bad = ['', '.', '..', '../x', 'a/../x', 'a/./x', '/abs', '\\root', 'C:\\x', 'C:x',
    '\\\\server\\share\\x', '//server/share', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', 'a//b', 'a/',
    'a:stream', 'a/b::$DATA', 'CON', 'con.txt', 'PRN', 'AUX', 'NUL', 'COM1.log', 'lpt9',
    'COM¹.txt', 'LPT²', 'con .txt', 'CONIN$', 'CONOUT$.txt', 'CLOCK$', 'a/NUL/x',
    'a.', 'a ', 'a\0b', 'a\nb', 'a?b', 'a*b', 'a<b', 'a|b', 'a"b'];
  for (const path of bad) {
    const input = snap({[path]: 'x'});
    for (const pos of [0, 1, 2]) {
      const args = [{}, {}, {}]; args[pos] = input;
      assert.throws(() => mergePlan(...args), code('unsafe_path'), JSON.stringify(path));
    }
    assert.throws(() => compareSnapshots(input, {}), code('unsafe_path'));
  }
});

test('case, Unicode, separator and file/directory collisions reject the entire input', () => {
  for (const input of [snap({'A.txt': 'a', 'a.txt': 'b'}), snap({'A/x': 'a', 'a/y': 'b'}),
    snap({'café': 'a', 'cafe\u0301': 'b'}), snap({'a/b': 'a', 'a\\b': 'b'}), snap({'a': 'a', 'a/b': 'b'})]) {
    assert.throws(() => mergePlan({}, input, {}), /path_(?:type_)?collision/);
  }
  assert.throws(() => mergePlan(snap({'A/x': 'x'}), snap({'A/x': 'y'}), snap({'a/y': 'z'})), code('path_collision'));
  assert.throws(() => mergePlan(snap({a: 'x'}), snap({'a/b': 'y'}), snap({a: 'x'})), code('path_type_collision'));
});

test('filesystem case collision is detected on case-sensitive filesystems', async t => {
  const dir = await fixture(t);
  await writeFile(join(dir, 'A.txt'), 'a');
  try { await writeFile(join(dir, 'a.txt'), 'b', {flag: 'wx'}); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    // Windows normally cannot create this pair. Pure snapshot collision tests above still run.
    assert.equal(process.platform === 'win32' || process.platform === 'darwin', true);
    t.diagnostic('Case-sensitive filename pair unavailable (EEXIST); pure snapshot collision assertions still ran.');
    return;
  }
  t.diagnostic('Case-sensitive filename pair created; testing filesystem collision rejection.');
  await assert.rejects(planCopy(dir), code('path_collision'));
});

test('compareSnapshots gives deterministic added/modified/deleted and notices same-size edits', () => {
  const before = snap({'z': 'old', 'm': 'aaa', 'unchanged': 'same'});
  const after = snap({'b': 'new', 'unchanged': 'same', 'm': 'bbb', 'a': 'new'});
  assert.deepEqual(compareSnapshots(before, after), {added: ['a', 'b'], modified: ['m'], deleted: ['z']});
  assert.deepEqual(compareSnapshots(before, before), {added: [], modified: [], deleted: []});
  assert.equal(mergePlan(before, before, after).status, 'clean');
});

test('three-way plan reports modifications, additions and deletions; unrelated current edits survive', () => {
  const base = snap({modify: 'old', remove: 'old', unrelated: 'old'});
  const copy = snap({modify: 'new', add: 'new', unrelated: 'old'});
  const current = snap({modify: 'old', remove: 'old', unrelated: 'user edit', extra: 'user addition'});
  const untouched = JSON.stringify([base, copy, current]);
  const plan = mergePlan(base, copy, current);
  assert.equal(plan.status, 'clean');
  assert.deepEqual(plan.changes.map(c => [c.path, c.kind, c.status]),
    [['add', 'added', 'clean'], ['modify', 'modified', 'clean'], ['remove', 'deleted', 'clean']]);
  assert.equal(JSON.stringify([base, copy, current]), untouched);
});

test('concurrent create/edit/delete and even already-identical current content require renewed review', () => {
  const cases = [
    [{}, {a: 'copy'}, {a: 'user'}],
    [{a: 'base'}, {a: 'copy'}, {a: 'user'}],
    [{a: 'base'}, {a: 'copy'}, {}],
    [{a: 'base'}, {}, {a: 'user'}],
    [{a: 'base'}, {}, {}],
    [{a: 'base'}, {a: 'copy'}, {a: 'copy'}],
  ];
  for (const args of cases) {
    const plan = mergePlan(...args.map(snap));
    assert.equal(plan.status, 'conflict');
    assert.equal(plan.changes[0].status, 'conflict');
  }
});

test('real original changes after baseline are detected without writing back', async t => {
  const dir = await fixture(t), original = join(dir, 'original'), copy = join(dir, 'copy');
  await mkdir(original); await mkdir(copy);
  await writeFile(join(original, 'a'), 'base'); await writeFile(join(copy, 'a'), 'copy');
  const baseline = await snapshot(original), proposed = await snapshot(copy);
  await writeFile(join(original, 'a'), 'user');
  const current = await snapshot(original);
  assert.equal(mergePlan(baseline, proposed, current).status, 'conflict');
  assert.equal(await readFile(join(original, 'a'), 'utf8'), 'user');
  assert.equal(await readFile(join(copy, 'a'), 'utf8'), 'copy');
});

test('untrusted snapshot structures, metadata and accessors fail closed', () => {
  for (const input of [null, [], new Map(), {a: null}, {a: {size: 1, sha256: 'not-a-hash'}},
    {a: {...entry('x'), size: -1}}, {a: {...entry('x'), size: Infinity}}, {a: {...entry('x'), size: 1.5}}]) {
    assert.throws(() => compareSnapshots({}, input), code('bad_snapshot'));
  }
  const accessor = Object.defineProperty({}, 'a', {enumerable: true, get() { throw Error('getter executed'); }});
  assert.throws(() => compareSnapshots({}, accessor), code('bad_snapshot'));
  const metadata = Object.defineProperty({size: 1}, 'sha256', {get() { throw Error('getter executed'); }});
  assert.throws(() => mergePlan({}, {a: metadata}, {}), code('bad_snapshot'));
  const coercion = {toString() { throw Error('coercion executed'); }};
  assert.throws(() => compareSnapshots({}, {a: {size: 1, sha256: coercion}}), code('bad_snapshot'));
});
