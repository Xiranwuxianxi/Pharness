import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, link} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {listTree, readCodeFile, writeCodeFile, classifyTerminalInput, detectLanguage, WORKBENCH_LIMITS} from './workbench.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');

async function fixture(t) {
  // Canonical temp base: Windows 8.3 names and macOS /var -> /private/var fail the realpath check.
  const parent = realpathSync.native(tmpdir());
  const dir = await mkdtemp(join(parent, 'pharness-workbench-'));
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

// ---------- listTree ----------

test('listTree sorts dirs first, then names case-insensitively, with full entry shape', async t => {
  const dir = await tree(t, {'b.js': 'x', 'A.md': 'yy', 'src/x.ts': '', 'Lib/y.py': '', 'c': 'z'});
  const out = await listTree(dir);
  assert.deepEqual(out.map(e => e.path), ['Lib', 'src', 'A.md', 'b.js', 'c']);
  assert.deepEqual(out[2], {name: 'A.md', path: 'A.md', kind: 'file', size: 2, ext: 'md', sensitive: false});
  assert.deepEqual(out[0], {name: 'Lib', path: 'Lib', kind: 'dir', size: 0, ext: '', sensitive: false});
  assert.equal(out.truncated, false);
  assert.deepEqual(await listTree(dir), out, 'deterministic');
});

test('listTree lists a subdirectory with forward-slash paths and accepts backslashes', async t => {
  const dir = await tree(t, {'src/a/b.js': '1', 'src/z.js': '2'});
  assert.deepEqual((await listTree(dir, 'src')).map(e => e.path), ['src/a', 'src/z.js']);
  assert.deepEqual((await listTree(dir, 'src\\a')).map(e => e.path), ['src/a/b.js']);
});

test('listTree skips ignored dirs and sensitive files', async t => {
  const dir = await tree(t, {'node_modules/x.js': '', '.git/HEAD': '', 'dist/a': '', '.env': 'K=1', '.env.local': '',
    'id_rsa': '', 'server.pem': '', 'my-secret.txt': '', '.ssh/config': '', 'keep.js': '', 'store.jks': ''});
  assert.deepEqual((await listTree(dir)).map(e => e.path), ['keep.js']);
});

test('listTree enforces maxEntries and flags truncation', async t => {
  const dir = await tree(t, {'a': '', 'b': '', 'c': '', 'd': ''});
  const out = await listTree(dir, '', {maxEntries: 2});
  assert.deepEqual(out.map(e => e.name), ['a', 'b']);
  assert.equal(out.truncated, true);
  await assert.rejects(listTree(dir, '', {maxEntries: 0}), code('bad_limits'));
});

test('listTree rejects traversal, absolute paths, ignored/sensitive dirs and non-directories', async t => {
  const dir = await tree(t, {'f.txt': '', 'node_modules/a': '', '.ssh/k': ''});
  for (const bad of ['..', '../x', 'a/../..', './f', '/etc', '\\x', 'C:/Windows', 'c:x', 'con', 'a\0b'])
    await assert.rejects(listTree(dir, bad), code('outside_root'), bad);
  await assert.rejects(listTree(dir, 'node_modules'), code('excluded'));
  await assert.rejects(listTree(dir, '.ssh'), code('sensitive'));
  await assert.rejects(listTree(dir, 'f.txt'), code('not_directory'));
  await assert.rejects(listTree(dir, 'missing'), code('not_found'));
  await assert.rejects(listTree('relative/root'), code('bad_root'));
  await assert.rejects(listTree(join(dir, 'nope')), code('not_found'));
});

test('listTree skips symlinked/junction dirs and refuses to descend through them', async t => {
  const dir = await tree(t, {'real/a.js': '', 'ok.js': ''}), outside = await tree(t, {'leak.txt': 'secret'});
  if (!await trySymlink(t, outside, join(dir, 'jump'), 'junction')) return;
  assert.deepEqual((await listTree(dir)).map(e => e.path), ['real', 'ok.js']);
  await assert.rejects(listTree(dir, 'jump'), code('link'));
  await assert.rejects(readCodeFile(dir, 'jump/leak.txt'), code('link'));
});

test('listTree refuses a root that is itself a link', async t => {
  const outside = await tree(t, {'a': ''}), dir = await fixture(t);
  if (!await trySymlink(t, outside, join(dir, 'root'), 'junction')) return;
  await assert.rejects(listTree(join(dir, 'root')), code('bad_root'));
});

test('listTree omits hardlinked files', async t => {
  const dir = await tree(t, {'a.txt': 'x', 'b.txt': 'y'});
  await link(join(dir, 'a.txt'), join(dir, 'a2.txt'));
  assert.deepEqual((await listTree(dir)).map(e => e.name), ['b.txt']);
});

// ---------- readCodeFile ----------

test('readCodeFile returns UTF-8 content, sha256 of bytes, size, lines and language', async t => {
  const body = 'const x = "\u4f60\u597d";\nexport default x;\n';
  const dir = await tree(t, {'src/main.mjs': body});
  const r = await readCodeFile(dir, 'src/main.mjs');
  assert.deepEqual(r, {path: 'src/main.mjs', content: body, hash: sha(Buffer.from(body)), size: Buffer.byteLength(body),
    lineCount: 2, language: 'javascript', truncated: false});
});

test('readCodeFile line counting and BOM round-trip', async t => {
  const dir = await tree(t, {'a.txt': '', 'b.txt': 'one', 'c.txt': 'a\r\nb\rc', 'd.txt': '\ufeffhi\n'});
  assert.equal((await readCodeFile(dir, 'a.txt')).lineCount, 0);
  assert.equal((await readCodeFile(dir, 'b.txt')).lineCount, 1);
  assert.equal((await readCodeFile(dir, 'c.txt')).lineCount, 3);
  const d = await readCodeFile(dir, 'd.txt');
  assert.equal(d.content, '\ufeffhi\n');
  assert.equal(d.hash, sha(await readFile(join(dir, 'd.txt'))));
});

test('readCodeFile rejects binary (NUL byte) and invalid UTF-8', async t => {
  const dir = await tree(t, {'data.bin': Buffer.from([0x61, 0x00, 0x62]), 'bad.txt': Buffer.from([0x61, 0xc3, 0x28]), 'png.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00])});
  for (const f of ['data.bin', 'bad.txt', 'png.png']) await assert.rejects(readCodeFile(dir, f), code('binary'), f);
});

test('readCodeFile rejects oversized files, directories, sensitive files and traversal', async t => {
  const dir = await tree(t, {'big.txt': 'x'.repeat(100), 'd/x': '', '.env': 'A=1', 'cfg/credentials.json': '{}', 'node_modules/p/i.js': ''});
  await assert.rejects(readCodeFile(dir, 'big.txt', {maxBytes: 99}), code('too_large'));
  assert.equal((await readCodeFile(dir, 'big.txt', {maxBytes: 100})).size, 100);
  await assert.rejects(readCodeFile(dir, 'd'), code('not_file'));
  await assert.rejects(readCodeFile(dir, '.env'), code('sensitive'));
  await assert.rejects(readCodeFile(dir, 'cfg/credentials.json'), code('sensitive'));
  await assert.rejects(readCodeFile(dir, 'node_modules/p/i.js'), code('excluded'));
  await assert.rejects(readCodeFile(dir, '../outside.txt'), code('outside_root'));
  await assert.rejects(readCodeFile(dir, join(dir, 'big.txt')), code('outside_root'));
  await assert.rejects(readCodeFile(dir, ''), code('bad_args'));
  await assert.rejects(readCodeFile(dir, 'nope.js'), code('not_found'));
});

test('readCodeFile rejects hardlinks', async t => {
  const dir = await tree(t, {'a.txt': 'x'});
  await link(join(dir, 'a.txt'), join(dir, 'b.txt'));
  await assert.rejects(readCodeFile(dir, 'a.txt'), code('link'));
  await assert.rejects(readCodeFile(dir, 'b.txt'), code('link'));
});

test('readCodeFile rejects file symlinks', async t => {
  const dir = await fixture(t), outside = await tree(t, {'s.txt': 'secret'});
  if (!await trySymlink(t, join(outside, 's.txt'), join(dir, 'l.txt'), 'file')) return;
  await assert.rejects(readCodeFile(dir, 'l.txt'), code('link'));
});

test('detectLanguage maps extensions and well-known names', () => {
  assert.equal(detectLanguage('a/b.TS'), 'typescript');
  assert.equal(detectLanguage('x.py'), 'python');
  assert.equal(detectLanguage('Dockerfile'), 'dockerfile');
  assert.equal(detectLanguage('src/Makefile'), 'makefile');
  assert.equal(detectLanguage('README.md'), 'markdown');
  assert.equal(detectLanguage('x.unknownext'), 'plaintext');
  assert.equal(detectLanguage('noext'), 'plaintext');
});

// ---------- writeCodeFile ----------

test('writeCodeFile creates a file atomically and leaves no temp files', async t => {
  const dir = await tree(t, {'src/keep.js': ''});
  const r = await writeCodeFile(dir, 'src/new.js', 'a\nb\n');
  assert.deepEqual(r, {path: 'src/new.js', hash: sha(Buffer.from('a\nb\n')), size: 4, lineCount: 2});
  assert.equal(await readFile(join(dir, 'src', 'new.js'), 'utf8'), 'a\nb\n');
  assert.deepEqual((await readdir(join(dir, 'src'))).sort(), ['keep.js', 'new.js']);
});

test('writeCodeFile save round-trip with matching expectedHash succeeds', async t => {
  const dir = await tree(t, {'m.py': 'print(1)\n'});
  const read = await readCodeFile(dir, 'm.py');
  const w = await writeCodeFile(dir, 'm.py', 'print(2)\n', {expectedHash: read.hash});
  assert.equal(await readFile(join(dir, 'm.py'), 'utf8'), 'print(2)\n');
  assert.equal((await readCodeFile(dir, 'm.py')).hash, w.hash);
  assert.deepEqual(await readdir(dir), ['m.py']);
});

test('writeCodeFile stale expectedHash throws conflict and writes nothing', async t => {
  const dir = await tree(t, {'m.js': 'v1'});
  const {hash} = await readCodeFile(dir, 'm.js');
  await writeFile(join(dir, 'm.js'), 'v2 by someone else');
  await assert.rejects(writeCodeFile(dir, 'm.js', 'mine', {expectedHash: hash}), code('conflict'));
  assert.equal(await readFile(join(dir, 'm.js'), 'utf8'), 'v2 by someone else');
  assert.deepEqual(await readdir(dir), ['m.js']);
});

test('writeCodeFile expectedHash on a missing file is a conflict; bad hash format is rejected', async t => {
  const dir = await fixture(t);
  await assert.rejects(writeCodeFile(dir, 'gone.js', 'x', {expectedHash: sha('x')}), code('conflict'));
  await assert.rejects(writeCodeFile(dir, 'a.js', 'x', {expectedHash: 'abc'}), code('bad_hash'));
  await assert.rejects(writeCodeFile(dir, 'a.js', 'x', {expectedHash: sha('x').toUpperCase()}), code('bad_hash'));
  assert.deepEqual(await readdir(dir), []);
});

test('writeCodeFile without expectedHash overwrites', async t => {
  const dir = await tree(t, {'a.txt': 'old'});
  await writeCodeFile(dir, 'a.txt', 'new');
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'new');
});

test('writeCodeFile refuses traversal, absolute, sensitive, ignored and missing parents', async t => {
  const dir = await fixture(t);
  for (const bad of ['../x.js', 'a/../../x.js', '/tmp/x.js', 'C:\\x.js', 'nul.txt', 'a./b'])
    await assert.rejects(writeCodeFile(dir, bad, 'x'), code('outside_root'), bad);
  for (const s of ['.env', 'conf/.env.production', 'id_ed25519', 'k.key', '.ssh/config', '.npmrc'])
    await assert.rejects(writeCodeFile(dir, s, 'x'), code('sensitive'), s);
  await assert.rejects(writeCodeFile(dir, '.git/config', 'x'), code('excluded'));
  await assert.rejects(writeCodeFile(dir, 'no/such/dir.js', 'x'), code('not_found'));
  assert.deepEqual(await readdir(dir), []);
});

test('writeCodeFile refuses oversized, non-string, NUL and lone-surrogate content', async t => {
  const dir = await fixture(t);
  await assert.rejects(writeCodeFile(dir, 'a.txt', 'x'.repeat(11), {maxBytes: 10}), code('too_large'));
  await assert.rejects(writeCodeFile(dir, 'a.txt', '\u4f60'.repeat(4), {maxBytes: 10}), code('too_large'));
  await assert.rejects(writeCodeFile(dir, 'a.txt', Buffer.from('x')), code('bad_args'));
  await assert.rejects(writeCodeFile(dir, 'a.txt', 'a\0b'), code('binary'));
  await assert.rejects(writeCodeFile(dir, 'a.txt', 'bad\ud800'), code('bad_content'));
  assert.deepEqual(await readdir(dir), []);
});

test('writeCodeFile refuses hardlinked targets and leaves both links intact', async t => {
  const dir = await tree(t, {'a.txt': 'orig'});
  await link(join(dir, 'a.txt'), join(dir, 'b.txt'));
  await assert.rejects(writeCodeFile(dir, 'b.txt', 'pwn'), code('link'));
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'orig');
});

test('writeCodeFile refuses writing through junction/symlinked dirs', async t => {
  const dir = await fixture(t), outside = await tree(t, {'t.txt': 'outside'});
  if (!await trySymlink(t, outside, join(dir, 'j'), 'junction')) return;
  await assert.rejects(writeCodeFile(dir, 'j/t.txt', 'pwn'), code('link'));
  await assert.rejects(writeCodeFile(dir, 'j/new.txt', 'pwn'), code('link'));
  assert.equal(await readFile(join(outside, 't.txt'), 'utf8'), 'outside');
  assert.deepEqual(await readdir(outside), ['t.txt']);
});

test('writeCodeFile refuses symlinked files', async t => {
  const dir = await fixture(t), outside = await tree(t, {'t.txt': 'outside'});
  if (!await trySymlink(t, join(outside, 't.txt'), join(dir, 'f.txt'), 'file')) return;
  await assert.rejects(writeCodeFile(dir, 'f.txt', 'pwn'), code('link'));
  assert.equal(await readFile(join(outside, 't.txt'), 'utf8'), 'outside');
});

// ---------- classifyTerminalInput ----------

test('classifyTerminalInput auto-allows read-only and test commands', () => {
  for (const [line, key] of [['npm test', 'npm test'], ['git status', 'git status'], ['node --test a.test.mjs', 'node --test'],
    ['git log --oneline -n 5', 'git log'], ['python -m pytest -q', 'python -m'], ['cargo test', 'cargo test']]) {
    const r = classifyTerminalInput(line, {platform: 'linux'});
    assert.equal(r.action, 'allow', line);
    assert.equal(r.key, key, line);
  }
  const r = classifyTerminalInput('  NPM.CMD   test  ', {platform: 'win32'});
  assert.deepEqual([r.argv, r.action, r.program], [['npm', 'test'], 'allow', 'npm']);
});

test('classifyTerminalInput asks for state-changing or unlisted commands', () => {
  for (const line of ['npm install lodash', 'git push origin main', 'git commit -m "msg here"', 'npm run start', 'cargo run', 'mytool --flag', 'python script.py'])
    assert.equal(classifyTerminalInput(line, {platform: 'linux'}).action, 'ask', line);
  const r = classifyTerminalInput('git commit -m "two words"', {platform: 'linux'});
  assert.deepEqual(r.argv, ['git', 'commit', '-m', 'two words']);
  assert.equal(r.key, 'git commit');
});

test('classifyTerminalInput denies dangerous programs, flags and paths', () => {
  const cases = {'rm -rf src': 'program', 'powershell -c dir': 'program', 'curl http://x': 'program', 'bash': 'program',
    'node -e 1': 'flag', 'python -c 1': 'flag', 'git diff --ext-diff': 'flag', 'npm test ../../x': 'path', 'git log /etc': 'path', 'git show ~/x': 'path'};
  for (const [line, reason] of Object.entries(cases)) {
    const r = classifyTerminalInput(line, {platform: 'linux'});
    assert.equal(r.action, 'deny', line);
    assert.equal(r.reason, reason, line);
  }
});

test('classifyTerminalInput refuses shell operators instead of interpreting them', () => {
  for (const line of ['npm test; rm -rf /', 'git status && curl x', 'npm test | tee x', 'echo $(whoami)', 'echo `id`', 'cat < x', 'npm test > out', 'a\nb', 'x $HOME'])
    assert.deepEqual([classifyTerminalInput(line, {platform: 'linux'}).action, classifyTerminalInput(line, {platform: 'linux'}).reason], ['deny', 'metachar'], line);
  // Quoted operators are literal argv text; on Windows they are still denied because cmd.exe would forward them.
  const lin = classifyTerminalInput("git log --grep 'a|b'", {platform: 'linux'});
  assert.deepEqual([lin.action, lin.argv.at(-1)], ['allow', 'a|b']);
  assert.equal(classifyTerminalInput('git log --grep "a|b"', {platform: 'win32'}).reason, 'metachar');
});

test('classifyTerminalInput rejects malformed input without throwing', () => {
  assert.equal(classifyTerminalInput('').reason, 'empty');
  assert.equal(classifyTerminalInput('   ').reason, 'empty');
  assert.equal(classifyTerminalInput(null).reason, 'bad_args');
  assert.equal(classifyTerminalInput('git log "open').reason, 'unbalanced_quote');
  assert.equal(classifyTerminalInput('git\x07log').reason, 'control_char');
  assert.equal(classifyTerminalInput('x'.repeat(WORKBENCH_LIMITS.maxCommandLength + 1)).reason, 'too_long');
  assert.equal(classifyTerminalInput('./bin/../evil!! x').reason, 'bad_program');
  assert.equal(classifyTerminalInput(Array(30).fill('a').join(' ')).reason, 'bad_args');
  assert.equal(classifyTerminalInput('npm test\n', {platform: 'linux'}).action, 'allow', 'trailing newline from Enter is tolerated');
});
