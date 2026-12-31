// Workbench backend: safe primitives for the built-in IDE (file tree, code editor, terminal panel).
// Pure Node, no external deps. Every path is relative to a user-authorized root; links, junctions,
// hardlinks, traversal, ignored dirs and sensitive names are refused. Not a process sandbox.
import {createHash, randomBytes} from 'node:crypto';
import {constants} from 'node:fs';
import {chmod, lstat, open, opendir, realpath, rename, unlink} from 'node:fs/promises';
import {extname, isAbsolute, join, resolve} from 'node:path';
import {IGNORED_DIRS, isSensitive} from './evidence.mjs';
import {checkAncestors} from './copykit.mjs';
import {classify, parseCommand} from './harness/shell.mjs';

export const WORKBENCH_LIMITS = Object.freeze({maxEntries: 300, maxScan: 20000, maxBytes: 524288, maxCommandLength: 4096});

const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const fold = s => s.normalize('NFC').toLowerCase();
const ignored = new Set([...IGNORED_DIRS].map(fold));
const fail = code => { throw Object.assign(Error(code), {code}); };
const stat = p => lstat(p, {bigint: true});
const samePath = (a, b) => process.platform === 'win32' ? fold(a) === fold(b) : a === b;
const same = (a, b) => ['dev', 'ino', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs'].every(k => a[k] === b[k]);
const identity = (a, b) => ['dev', 'ino', 'mode'].every(k => a[k] === b[k]);
const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const EXTRA_SENSITIVE = /^(?:\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.gitmodules|\.gitconfig|\.git-credentials|authorized_keys|known_hosts|id_ecdsa.*|id_dsa.*|.*\.keystore|.*\.jks)$/i;
const sensitiveName = p => isSensitive(p) || p.split('/').some(s => EXTRA_SENSITIVE.test(s));
const ignoredPath = p => p.split('/').some(s => ignored.has(fold(s)));
const badSegment = p => !p || p === '.' || p === '..' || p.length > 255 || /[\x00-\x1f\x7f-\x9f<>:"|?*\\]/.test(p) || /[. ]$/.test(p) ||
  /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\s*\.|$)/i.test(p);

function limit(value, fallback) {
  const v = value ?? fallback;
  if (!Number.isSafeInteger(v) || v < 1) fail('bad_limits');
  return v;
}

// Relative POSIX-style path; '' means the root itself (only when allowed).
function relOf(raw, {allowRoot = false} = {}) {
  if (typeof raw !== 'string' || raw.length > 1024) fail('bad_args');
  if (!raw) { if (allowRoot) return ''; fail('bad_args'); }
  if (/^[\\/]/.test(raw) || /^[a-z]:/i.test(raw) || isAbsolute(raw)) fail('outside_root');
  const parts = raw.replace(/\\/g, '/').split('/');
  if (parts.some(badSegment)) fail('outside_root');
  const rel = parts.join('/');
  if (sensitiveName(rel)) fail('sensitive');
  if (ignoredPath(rel)) fail('excluded');
  return rel;
}

async function baseOf(root) {
  if (typeof root !== 'string' || !isAbsolute(root) || root.startsWith('\\\\') || root.startsWith('//') ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(root))) fail('bad_root');
  const base = resolve(root);
  try { await checkAncestors(base); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') fail('not_found');
    if (e.code === 'unsafe_directory') fail('bad_root');
    throw e;
  }
  return base;
}

// Walk every component with lstat: no symlinks/junctions, intermediates must be dirs, realpath must match.
async function locate(base, rel, {allowMissing = false} = {}) {
  const parts = rel ? rel.split('/') : [], chain = [[base, await stat(base)]];
  let current = base;
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    let st;
    try { st = await stat(current); } catch (e) {
      if (e.code === 'ENOENT' && allowMissing && i === parts.length - 1) {
        await recheck(chain);
        return {target: current, chain, st: null};
      }
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') fail('not_found');
      throw e;
    }
    if (st.isSymbolicLink()) fail('link');
    if (i < parts.length - 1 && !st.isDirectory()) fail('not_found');
    chain.push([current, st]);
  }
  if (!samePath(await realpath(current), current)) fail('outside_root');
  return {target: current, chain, st: chain.at(-1)[1]};
}

async function recheck(chain) {
  for (const [p, st] of chain) {
    const next = await stat(p).catch(() => fail('changed'));
    if (next.isSymbolicLink() || !identity(st, next)) fail('changed');
  }
  const last = chain.at(-1)[0];
  if (!samePath(await realpath(last), last)) fail('outside_root');
}

const regular = st => st.isFile() && !st.isSymbolicLink() && st.nlink === 1n;

// Read the exact bytes of a regular, unlinked file without following links.
async function readBytes(record, maxBytes) {
  const {target, st} = record;
  if (st.isFile() && st.nlink !== 1n) fail('link');
  if (!regular(st)) fail('not_file');
  if (st.size > BigInt(maxBytes)) fail('too_large');
  const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    if (!same(st, await handle.stat({bigint: true}))) fail('changed');
    await recheck(record.chain);
    const size = Number(st.size), bytes = Buffer.alloc(size + 1);
    let used = 0;
    while (used < bytes.length) {
      const {bytesRead} = await handle.read(bytes, used, bytes.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used !== size || !same(st, await handle.stat({bigint: true})) || !same(st, await stat(target))) fail('changed');
    await recheck(record.chain);
    return bytes.subarray(0, used);
  } finally { await handle.close(); }
}

function decode(bytes) {
  if (bytes.includes(0)) fail('binary');
  // ignoreBOM keeps a leading BOM in the text so a save round-trips byte for byte.
  try { return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); } catch { fail('binary'); }
}

function countLines(text) {
  if (!text) return 0;
  const breaks = (text.match(/\r\n|\r|\n/g) || []).length;
  return /(?:\r\n|\r|\n)$/.test(text) ? breaks : breaks + 1;
}

const LANGUAGES = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript',
  json: 'json', jsonc: 'json', json5: 'json', md: 'markdown', markdown: 'markdown', html: 'html', htm: 'html', css: 'css', scss: 'scss', less: 'less',
  py: 'python', pyi: 'python', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cs: 'csharp', rb: 'ruby', php: 'php', sh: 'shell', bash: 'shell', zsh: 'shell',
  ps1: 'powershell', psm1: 'powershell', bat: 'bat', cmd: 'bat', sql: 'sql', yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', cfg: 'ini',
  xml: 'xml', svg: 'xml', vue: 'vue', svelte: 'svelte', lua: 'lua', dart: 'dart', r: 'r', scala: 'scala', txt: 'plaintext', csv: 'csv', log: 'plaintext'
};
const NAMED = {dockerfile: 'dockerfile', makefile: 'makefile', gnumakefile: 'makefile', cmakelists: 'cmake', 'cmakelists.txt': 'cmake',
  '.gitignore': 'ignore', '.dockerignore': 'ignore', '.editorconfig': 'ini', license: 'plaintext', readme: 'plaintext'};
const extOf = name => extname(name).slice(1).toLowerCase();
/** Editor language id from a file name; 'plaintext' when unknown. */
export function detectLanguage(path) {
  const name = String(path).split(/[\\/]/).pop(), lower = name.toLowerCase();
  return NAMED[lower] ?? LANGUAGES[extOf(name)] ?? 'plaintext';
}

/** One directory level, sorted dirs-first then by name. The array carries a non-enumerable `truncated` flag. */
export async function listTree(root, relDir = '', {maxEntries = WORKBENCH_LIMITS.maxEntries} = {}) {
  const max = limit(maxEntries, WORKBENCH_LIMITS.maxEntries), base = await baseOf(root), rel = relOf(relDir, {allowRoot: true});
  const record = await locate(base, rel);
  if (!record.st.isDirectory()) fail('not_directory');
  const names = [];
  for await (const entry of await opendir(record.target)) {
    if (names.length >= WORKBENCH_LIMITS.maxScan) fail('max_entries');
    names.push(entry.name);
  }
  const out = [];
  for (const name of names) {
    if (badSegment(name)) continue;
    const path = rel ? rel + '/' + name : name;
    if (sensitiveName(path) || ignoredPath(path)) continue;
    let st;
    try { st = await stat(join(record.target, name)); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push({name, path, kind: 'dir', size: 0, ext: '', sensitive: false});
    else if (regular(st)) out.push({name, path, kind: 'file', size: Number(st.size), ext: extOf(name), sensitive: false});
  }
  await recheck(record.chain);
  out.sort((a, b) => a.kind !== b.kind ? (a.kind === 'dir' ? -1 : 1) : order(fold(a.name), fold(b.name)) || order(a.name, b.name));
  const result = out.slice(0, max);
  Object.defineProperty(result, 'truncated', {value: out.length > max});
  return result;
}

// Preview raster files only through the same path, link and concurrent-change
// checks as the editor. The renderer never receives a filesystem URL.
const imageTypes = new Map(Object.entries({
  png:'png', jpg:'jpeg', jpeg:'jpeg', gif:'gif', webp:'webp', bmp:'bmp', avif:'avif', ico:'x-icon'
}));
/** 这个相对路径能不能给用户看：敏感文件和依赖、构建目录都不算。 */
export const allowedPath = path => { try { return !!relOf(path) } catch { return false } };
/** 核对过边界和链接之后的真实路径。 */
export const filePath = async (root, relPath) => (await locate(await baseOf(root), relOf(relPath))).target;
/** 网页预览要的原始内容。 */
export const readFileBytes = async (root, relPath, max) => readBytes(await locate(await baseOf(root), relOf(relPath)), max);
export async function readWorkbenchFile(root, relPath) {
  const rel = relOf(relPath), type = imageTypes.get(extOf(rel));
  if (!type) return readCodeFile(root, rel);
  const record = await locate(await baseOf(root), rel);
  const bytes = await readBytes(record, 8 * 1024 * 1024);
  return {path: rel, size: bytes.length, image: 'data:image/' + type + ';base64,' + bytes.toString('base64')};
}

/** Read a UTF-8 text file for the editor. Hash is sha256 of the exact on-disk bytes. */
export async function readCodeFile(root, relPath, {maxBytes = WORKBENCH_LIMITS.maxBytes} = {}) {
  const max = limit(maxBytes, WORKBENCH_LIMITS.maxBytes), base = await baseOf(root), rel = relOf(relPath);
  const bytes = await readBytes(await locate(base, rel), max), content = decode(bytes);
  return {path: rel, content, hash: sha256(bytes), size: bytes.length, lineCount: countLines(content), language: detectLanguage(rel), truncated: false};
}

/** Atomic save with optimistic concurrency: a stale expectedHash throws 'conflict' and nothing is written. */
export async function writeCodeFile(root, relPath, content, {expectedHash = null, maxBytes = WORKBENCH_LIMITS.maxBytes} = {}) {
  const max = limit(maxBytes, WORKBENCH_LIMITS.maxBytes), base = await baseOf(root), rel = relOf(relPath);
  if (typeof content !== 'string') fail('bad_args');
  if (content.includes('\0')) fail('binary');
  if (!content.isWellFormed()) fail('bad_content');
  if (expectedHash !== null && (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash))) fail('bad_hash');
  const bytes = Buffer.from(content, 'utf8');
  if (bytes.length > max) fail('too_large');
  const record = await locate(base, rel, {allowMissing: true});
  const verify = async () => {
    const now = await stat(record.target).catch(e => e.code === 'ENOENT' ? null : Promise.reject(e));
    if (!now) { if (expectedHash !== null) fail('conflict'); if (record.st) fail('changed'); return null; }
    if (now.isSymbolicLink() || (now.isFile() && now.nlink !== 1n)) fail('link');
    if (!regular(now)) fail('not_file');
    if (!record.st || !identity(record.st, now)) fail('changed');
    if (expectedHash !== null) {
      const current = await readBytes({target: record.target, chain: record.chain, st: now}, Number.MAX_SAFE_INTEGER);
      if (sha256(current) !== expectedHash) fail('conflict');
    }
    return now;
  };
  const existing = await verify();
  const dir = record.chain.at(-1 - (record.st ? 1 : 0))[0], temp = join(dir, `.pharness-${randomBytes(8).toString('hex')}.tmp`);
  const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o644);
  let moved = false;
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally { await handle.close(); }
    if (existing && process.platform !== 'win32') await chmod(temp, Number(existing.mode & 0o777n));
    await recheck(record.chain.slice(0, record.st ? -1 : undefined));
    await verify();
    await rename(temp, record.target);
    moved = true;
  } finally { if (!moved) await unlink(temp).catch(() => {}); }
  return {path: rel, hash: sha256(bytes), size: bytes.length, lineCount: countLines(content)};
}

// Split a command line into argv without any shell: whitespace separates, '...' is literal,
// "..." allows \" and \\ escapes. Unquoted shell operators are refused instead of interpreted.
function splitArgs(line) {
  const argv = [];
  let cur = '', has = false, quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "'") { if (ch === "'") quote = ''; else cur += ch; continue; }
    if (quote === '"') {
      if (ch === '"') quote = '';
      else if (ch === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) cur += line[++i];
      else cur += ch;
      continue;
    }
    if (ch === ' ' || ch === '\t') { if (has) argv.push(cur); cur = ''; has = false; continue; }
    if (ch === "'" || ch === '"') { quote = ch; has = true; continue; }
    if (/[;&|<>`$(){}\n\r]/.test(ch)) return {error: 'metachar'};
    cur += ch; has = true;
  }
  if (quote) return {error: 'unbalanced_quote'};
  if (has) argv.push(cur);
  return {argv};
}

/** Classify a terminal line for the UI: action is 'allow' (runs directly), 'ask' (needs approval) or 'deny'. Never executes anything. */
export function classifyTerminalInput(commandLine, {platform = process.platform} = {}) {
  const deny = (reason, argv = [], program = '', key = '') => ({argv, action: 'deny', key, program, reason});
  if (typeof commandLine !== 'string') return deny('bad_args');
  if (commandLine.length > WORKBENCH_LIMITS.maxCommandLength) return deny('too_long');
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(commandLine.replace(/\r?\n$/, ''))) return deny('control_char');
  const split = splitArgs(commandLine.replace(/\r?\n$/, '').trim());
  if (split.error) return deny(split.error);
  if (!split.argv.length) return deny('empty');
  let argv;
  try { argv = parseCommand(split.argv); } catch (e) { return deny(e.code || 'bad_args', split.argv); }
  const {decision, key, program, reason} = classify(argv, {platform});
  return {argv, action: decision, key, program, reason};
}
