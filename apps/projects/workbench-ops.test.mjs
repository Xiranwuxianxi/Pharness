import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, link, lstat} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {searchWorkbench, createWorkbenchEntry, renameWorkbenchEntry, deleteWorkbenchEntry, WORKBENCH_OPS_LIMITS} from './workbench-ops.mjs';

async function fixture(t) {
  const parent = realpathSync.native(tmpdir());
  const dir = await mkdtemp(join(parent, 'pharness-wb-ops-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

async function tree(t, files) {
  const dir = await fixture(t);
  for (const [path, body] of Object.entries(files)) {
    const abs = join(dir, ...path.split('/'));
    await mkdir(join(abs, '..'), {recursive: true});
    if (body !== null) await writeFile(abs, body);
  }
  return dir;
}

const code = c => e => e.code === c;

async function trySymlink(t, target, path, type) {
  try { await symlink(target, path, type); return true; } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip('symlinks need privilege here'); return false; }
    throw e;
  }
}

test('searchWorkbench finds filename and content matches with stable sort', async t => {
  const dir = await tree(t, {
    'src/alpha.js': 'const needle = 1;\nno hit\nNEEDLE again\n',
    'src/beta.txt': 'plain\n',
    'readme.md': 'Needle in docs\n',
    'needle-name.txt': 'nothing here\n'
  });
  const out = await searchWorkbench(dir, 'needle');
  assert.equal(out.query, 'needle');
  assert.equal(out.truncated, false);
  assert.ok(out.scannedFiles >= 4);
  const kinds = out.matches.map(m => [m.path, m.kind, m.line, m.preview]);
  assert.deepEqual(kinds, [
    ['needle-name.txt', 'filename', 0, 'needle-name.txt'],
    ['readme.md', 'content', 1, 'Needle in docs'],
    ['src/alpha.js', 'content', 1, 'const needle = 1;'],
    ['src/alpha.js', 'content', 3, 'NEEDLE again']
  ]);
  const again = await searchWorkbench(dir, 'needle');
  assert.deepEqual(again.matches, out.matches);
});

test('searchWorkbench honors caseSensitive, filenameOnly and path scope', async t => {
  const dir = await tree(t, {
    'src/Alpha.js': 'Needle\nneedle\n',
    'src/other.js': 'needle\n',
    'top.txt': 'needle\n'
  });
  const sensitive = await searchWorkbench(dir, 'Needle', {caseSensitive: true, path: 'src'});
  assert.deepEqual(sensitive.matches.map(m => [m.path, m.kind, m.line]), [
    ['src/Alpha.js', 'content', 1]
  ]);
  const names = await searchWorkbench(dir, 'alpha', {filenameOnly: true});
  assert.deepEqual(names.matches, [{path: 'src/Alpha.js', kind: 'filename', line: 0, preview: 'Alpha.js'}]);
  const scoped = await searchWorkbench(dir, 'needle', {path: 'src\\other.js'});
  assert.deepEqual(scoped.matches.map(m => m.path), ['src/other.js']);
});

test('searchWorkbench skips ignored, sensitive, binary, oversized and hardlinked files', async t => {
  const dir = await tree(t, {
    'keep.js': 'findme\n',
    'node_modules/pkg.js': 'findme\n',
    '.git/HEAD': 'findme\n',
    '.env': 'findme\n',
    'id_rsa': 'findme\n',
    '.ssh/config': 'findme\n',
    'blob.bin': Buffer.from([0x66, 0x69, 0x6e, 0x64, 0x6d, 0x65, 0x00]),
    'huge.txt': 'findme\n' + 'x'.repeat(WORKBENCH_OPS_LIMITS.maxBytes),
    'pair.txt': 'findme\n'
  });
  await link(join(dir, 'pair.txt'), join(dir, 'pair2.txt'));
  const out = await searchWorkbench(dir, 'findme');
  assert.deepEqual(out.matches.map(m => m.path), ['keep.js']);
  assert.equal(out.matches[0].kind, 'content');
});

test('searchWorkbench truncates on maxResults and maxFiles', async t => {
  const files = {};
  for (let i = 0; i < 6; i++) files['f' + i + '.txt'] = 'hit\nhit\n';
  const dir = await tree(t, files);
  const byHits = await searchWorkbench(dir, 'hit', {maxResults: 3});
  assert.equal(byHits.matches.length, 3);
  assert.equal(byHits.truncated, true);
  const byFiles = await searchWorkbench(dir, 'zzz', {maxFiles: 2, filenameOnly: true});
  assert.equal(byFiles.scannedFiles, 2);
  assert.equal(byFiles.truncated, true);
  assert.deepEqual(byFiles.matches, []);
});

test('searchWorkbench rejects bad query, limits, root and traversal', async t => {
  const dir = await tree(t, {'a.txt': 'x'});
  await assert.rejects(searchWorkbench(dir, ''), code('bad_args'));
  await assert.rejects(searchWorkbench(dir, 'q'.repeat(201)), code('bad_args'));
  await assert.rejects(searchWorkbench(dir, 'a\0b'), code('bad_args'));
  await assert.rejects(searchWorkbench(dir, 'a\nb'), code('bad_args'));
  await assert.rejects(searchWorkbench(dir, 12), code('bad_args'));
  await assert.rejects(searchWorkbench(dir, 'x', {maxResults: 0}), code('bad_limits'));
  await assert.rejects(searchWorkbench(dir, 'x', {maxFiles: -1}), code('bad_limits'));
  await assert.rejects(searchWorkbench(dir, 'x', {caseSensitive: 1}), code('bad_args'));
  await assert.rejects(searchWorkbench('relative/root', 'x'), code('bad_root'));
  await assert.rejects(searchWorkbench(dir, 'x', {path: '../x'}), code('outside_root'));
  await assert.rejects(searchWorkbench(dir, 'x', {path: 'node_modules'}), code('excluded'));
  await assert.rejects(searchWorkbench(dir, 'x', {path: '.ssh'}), code('sensitive'));
  await assert.rejects(searchWorkbench(dir, 'x', {path: 'missing'}), code('not_found'));
});

test('searchWorkbench skips symlink dirs and refuses a linked start path', async t => {
  const dir = await tree(t, {'real/a.js': 'token\n', 'ok.js': 'token\n'});
  const outside = await tree(t, {'leak.txt': 'token\n'});
  if (!await trySymlink(t, outside, join(dir, 'jump'), 'junction')) return;
  const out = await searchWorkbench(dir, 'token');
  assert.deepEqual([...new Set(out.matches.map(m => m.path))].sort(), ['ok.js', 'real/a.js']);
  await assert.rejects(searchWorkbench(dir, 'token', {path: 'jump'}), code('link'));
});

test('createWorkbenchEntry writes a UTF-8 file and creates missing parents', async t => {
  const dir = await fixture(t);
  const created = await createWorkbenchEntry(dir, 'src/lib/new.js', {content: 'export const n = 1;\n'});
  assert.deepEqual(created, {path: 'src/lib/new.js', kind: 'file', size: 20});
  assert.equal(await readFile(join(dir, 'src', 'lib', 'new.js'), 'utf8'), 'export const n = 1;\n');
  const empty = await createWorkbenchEntry(dir, 'empty.txt');
  assert.deepEqual(empty, {path: 'empty.txt', kind: 'file', size: 0});
});

test('createWorkbenchEntry creates a directory and refuses collisions', async t => {
  const dir = await tree(t, {'taken.txt': 'x'});
  const made = await createWorkbenchEntry(dir, 'pkg/mod', {kind: 'dir'});
  assert.deepEqual(made, {path: 'pkg/mod', kind: 'dir', size: 0});
  assert.equal((await lstat(join(dir, 'pkg', 'mod'))).isDirectory(), true);
  await assert.rejects(createWorkbenchEntry(dir, 'taken.txt', {content: 'y'}), code('exists'));
  await assert.rejects(createWorkbenchEntry(dir, 'pkg/mod', {kind: 'dir'}), code('exists'));
  await assert.rejects(createWorkbenchEntry(dir, 'taken.txt/child', {content: 'z'}), code('not_directory'));
});

test('createWorkbenchEntry refuses unsafe paths, bad content and existing links', async t => {
  const dir = await fixture(t);
  await assert.rejects(createWorkbenchEntry(dir, '../x.js', {content: 'x'}), code('outside_root'));
  await assert.rejects(createWorkbenchEntry(dir, '.env', {content: 'x'}), code('sensitive'));
  await assert.rejects(createWorkbenchEntry(dir, 'node_modules/x.js', {content: 'x'}), code('excluded'));
  await assert.rejects(createWorkbenchEntry(dir, 'a.js', {kind: 'socket'}), code('bad_args'));
  await assert.rejects(createWorkbenchEntry(dir, 'a.js', {content: 'a\0b'}), code('binary'));
  await assert.rejects(createWorkbenchEntry(dir, 'a.js', {content: 'bad\ud800'}), code('bad_content'));
  await assert.rejects(createWorkbenchEntry(dir, 'a.js', {content: 'x'.repeat(WORKBENCH_OPS_LIMITS.maxBytes + 1)}), code('too_large'));
  await assert.rejects(createWorkbenchEntry(dir, 'a.js', {content: Buffer.from('x')}), code('bad_args'));
  const outside = await tree(t, {'t.txt': 'outside'});
  if (!await trySymlink(t, outside, join(dir, 'j'), 'junction')) return;
  await assert.rejects(createWorkbenchEntry(dir, 'j/new.txt', {content: 'pwn'}), code('link'));
  assert.deepEqual(await readdir(outside), ['t.txt']);
});

test('renameWorkbenchEntry moves a file and creates missing destination parents', async t => {
  const dir = await tree(t, {'src/a.js': 'hello\n'});
  const moved = await renameWorkbenchEntry(dir, 'src/a.js', 'dst/b.js');
  assert.deepEqual(moved, {from: 'src/a.js', to: 'dst/b.js'});
  assert.equal(await readFile(join(dir, 'dst', 'b.js'), 'utf8'), 'hello\n');
  await assert.rejects(readFile(join(dir, 'src', 'a.js')), e => e.code === 'ENOENT');
});

test('renameWorkbenchEntry refuses exists, same path, traversal and nested self-move', async t => {
  const dir = await tree(t, {'a.txt': 'a', 'b.txt': 'b', 'dir/c.txt': 'c'});
  await assert.rejects(renameWorkbenchEntry(dir, 'a.txt', 'b.txt'), code('exists'));
  await assert.rejects(renameWorkbenchEntry(dir, 'a.txt', 'a.txt'), code('bad_args'));
  await assert.rejects(renameWorkbenchEntry(dir, 'a.txt', '../x.txt'), code('outside_root'));
  await assert.rejects(renameWorkbenchEntry(dir, 'dir', 'dir/nested'), code('outside_root'));
  await assert.rejects(renameWorkbenchEntry(dir, '.env', 'x.txt'), code('sensitive'));
  await assert.rejects(renameWorkbenchEntry(dir, 'missing.txt', 'z.txt'), code('not_found'));
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'a');
  assert.equal(await readFile(join(dir, 'b.txt'), 'utf8'), 'b');
});

test('deleteWorkbenchEntry removes a file or empty directory and refuses non-empty dirs', async t => {
  const dir = await tree(t, {'gone.txt': 'x', 'empty': null, 'full/keep.txt': 'y'});
  await mkdir(join(dir, 'empty'), {recursive: true});
  assert.deepEqual(await deleteWorkbenchEntry(dir, 'gone.txt'), {deleted: 'gone.txt', kind: 'file'});
  await assert.rejects(readFile(join(dir, 'gone.txt')), e => e.code === 'ENOENT');
  assert.deepEqual(await deleteWorkbenchEntry(dir, 'empty'), {deleted: 'empty', kind: 'dir'});
  await assert.rejects(deleteWorkbenchEntry(dir, 'full'), code('not_empty'));
  assert.equal(await readFile(join(dir, 'full', 'keep.txt'), 'utf8'), 'y');
});

test('deleteWorkbenchEntry refuses root, sensitive, hardlink and missing paths', async t => {
  const dir = await tree(t, {'a.txt': 'x', 'b.txt': 'y', '.env': 'K=1'});
  await link(join(dir, 'a.txt'), join(dir, 'a2.txt'));
  await assert.rejects(deleteWorkbenchEntry(dir, ''), code('bad_args'));
  await assert.rejects(deleteWorkbenchEntry(dir, '.env'), code('sensitive'));
  await assert.rejects(deleteWorkbenchEntry(dir, 'node_modules'), code('excluded'));
  await assert.rejects(deleteWorkbenchEntry(dir, 'a.txt'), code('link'));
  await assert.rejects(deleteWorkbenchEntry(dir, 'missing.txt'), code('not_found'));
  await assert.rejects(deleteWorkbenchEntry(dir, '../x'), code('outside_root'));
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'x');
});

async function tryLink(target, path, type) {
  try { await symlink(target, path, type); return true; } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') return false;
    throw e;
  }
}

test('file ops refuse symlink targets and linked ancestors', async t => {
  const dir = await fixture(t), outside = await tree(t, {'t.txt': 'outside'});
  let checked = false;
  if (await tryLink(outside, join(dir, 'j'), 'junction')) {
    checked = true;
    await assert.rejects(renameWorkbenchEntry(dir, 'j', 'k'), code('link'));
    await assert.rejects(deleteWorkbenchEntry(dir, 'j/t.txt'), code('link'));
    await assert.rejects(createWorkbenchEntry(dir, 'j/new.txt', {content: 'pwn'}), code('link'));
    assert.equal(await readFile(join(outside, 't.txt'), 'utf8'), 'outside');
  }
  if (await tryLink(join(outside, 't.txt'), join(dir, 'f.txt'), 'file')) {
    checked = true;
    await assert.rejects(deleteWorkbenchEntry(dir, 'f.txt'), code('link'));
    await assert.rejects(renameWorkbenchEntry(dir, 'f.txt', 'g.txt'), code('link'));
  }
  if (!checked) t.skip('symlinks need privilege here');
});
