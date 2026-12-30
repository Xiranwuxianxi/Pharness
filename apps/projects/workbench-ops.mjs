// Workbench search and file-ops primitives. Same path security as workbench.mjs:
// relative POSIX paths under an authorized root; links, junctions, hardlinks,
// traversal, ignored dirs and sensitive names are refused. Not a process sandbox.
import {constants} from 'node:fs';
import {lstat, mkdir, open, opendir, realpath, rename, rmdir, unlink} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';
import {IGNORED_DIRS, isSensitive} from './evidence.mjs';
import {checkAncestors} from './copykit.mjs';

export const WORKBENCH_OPS_LIMITS = Object.freeze({
  maxBytes: 524288, maxQuery: 200, maxResults: 100, maxFiles: 2000, maxScan: 20000, previewChars: 200
});

const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const fold = s => s.normalize('NFC').toLowerCase();
const ignored = new Set([...IGNORED_DIRS].map(fold));
const fail = code => { throw Object.assign(Error(code), {code}); };
const stat = p => lstat(p, {bigint: true});
const samePath = (a, b) => process.platform === 'win32' ? fold(a) === fold(b) : a === b;
const same = (a, b) => ['dev', 'ino', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs'].every(k => a[k] === b[k]);
const identity = (a, b) => ['dev', 'ino', 'mode'].every(k => a[k] === b[k]);
const EXTRA_SENSITIVE = /^(?:\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.gitmodules|\.gitconfig|\.git-credentials|authorized_keys|known_hosts|id_ecdsa.*|id_dsa.*|.*\.keystore|.*\.jks)$/i;
const sensitiveName = p => isSensitive(p) || p.split('/').some(s => EXTRA_SENSITIVE.test(s));
const ignoredPath = p => p.split('/').some(s => ignored.has(fold(s)));
const badSegment = p => !p || p === '.' || p === '..' || p.length > 255 || /[\x00-\x1f\x7f-\x9f<>:"|?*\\]/.test(p) || /[. ]$/.test(p) ||
  /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\s*\.|$)/i.test(p);
const regular = st => st.isFile() && !st.isSymbolicLink() && st.nlink === 1n;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

function limit(value, fallback) {
  const v = value ?? fallback;
  if (!Number.isSafeInteger(v) || v < 1) fail('bad_limits');
  return v;
}

function flag(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail('bad_args');
  return value;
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

function decode(bytes) {
  if (bytes.includes(0)) fail('binary');
  try { return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); } catch { fail('binary'); }
}

function encodeText(content, maxBytes) {
  if (typeof content !== 'string') fail('bad_args');
  if (content.includes('\0')) fail('binary');
  if (!content.isWellFormed()) fail('bad_content');
  const bytes = Buffer.from(content, 'utf8');
  if (bytes.length > maxBytes) fail('too_large');
  return bytes;
}

// Read a regular single-link file. Search callers skip failures; editors throw.
async function readRegular(record, maxBytes) {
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

async function tryReadText(record, maxBytes) {
  try { return decode(await readRegular(record, maxBytes)); } catch { return null; }
}

function previewOf(line) {
  const trimmed = line.trim();
  const chars = Array.from(trimmed);
  return chars.length <= WORKBENCH_OPS_LIMITS.previewChars ? trimmed : chars.slice(0, WORKBENCH_OPS_LIMITS.previewChars).join('');
}

function hits(haystack, needle, caseSensitive) {
  return caseSensitive ? haystack.includes(needle) : fold(haystack).includes(fold(needle));
}

function sortMatches(matches) {
  matches.sort((a, b) =>
    order(fold(a.path), fold(b.path)) || order(a.path, b.path) ||
    (a.kind === b.kind ? 0 : a.kind === 'filename' ? -1 : 1) ||
    a.line - b.line);
}

function sortNames(entries) {
  entries.sort((a, b) => a.kind !== b.kind ? (a.kind === 'dir' ? -1 : 1) : order(fold(a.name), fold(b.name)) || order(a.name, b.name));
}

async function listSafe(abs) {
  const names = [];
  for await (const entry of await opendir(abs)) {
    if (names.length >= WORKBENCH_OPS_LIMITS.maxScan) break;
    names.push(entry.name);
  }
  const out = [];
  for (const name of names) {
    if (badSegment(name)) continue;
    let st;
    try { st = await stat(join(abs, name)); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push({name, kind: 'dir', st});
    else if (regular(st)) out.push({name, kind: 'file', st});
  }
  sortNames(out);
  return out;
}

function checkQuery(query) {
  if (typeof query !== 'string' || !query || query.length > WORKBENCH_OPS_LIMITS.maxQuery || CONTROL.test(query)) fail('bad_args');
  return query;
}

/**
 * Recursively search eligible files under relPath. Filename hits and, unless
 * filenameOnly, UTF-8 content line hits. Binary and oversized files are skipped.
 */
export async function searchWorkbench(root, query, {path = '', maxResults = WORKBENCH_OPS_LIMITS.maxResults,
  maxFiles = WORKBENCH_OPS_LIMITS.maxFiles, caseSensitive = false, filenameOnly = false} = {}) {
  const q = checkQuery(query);
  const maxHit = limit(maxResults, WORKBENCH_OPS_LIMITS.maxResults);
  const maxScanFiles = limit(maxFiles, WORKBENCH_OPS_LIMITS.maxFiles);
  const sensitiveCase = flag(caseSensitive, false), namesOnly = flag(filenameOnly, false);
  const base = await baseOf(root), rel = relOf(path, {allowRoot: true});
  const start = await locate(base, rel);
  const matches = [];
  let scannedFiles = 0, truncated = false, stopped = false;

  const add = match => {
    if (matches.length >= maxHit) { truncated = true; stopped = true; return false; }
    matches.push(match);
    return true;
  };

  async function considerFile(fileRel, name, parentChain, st) {
    if (stopped) return;
    if (scannedFiles >= maxScanFiles) { truncated = true; stopped = true; return; }
    scannedFiles++;
    if (hits(name, q, sensitiveCase)) {
      if (!add({path: fileRel, kind: 'filename', line: 0, preview: name})) return;
    }
    if (namesOnly || stopped) return;
    if (st.size > BigInt(WORKBENCH_OPS_LIMITS.maxBytes)) return;
    const text = await tryReadText({target: join(base, ...fileRel.split('/')), chain: parentChain, st}, WORKBENCH_OPS_LIMITS.maxBytes);
    if (text == null) return;
    const lines = text.split(/\r\n|\n|\r/);
    if (lines.length && lines.at(-1) === '' && /(?:\r\n|\n|\r)$/.test(text)) lines.pop();
    for (let i = 0; i < lines.length; i++) {
      if (!hits(lines[i], q, sensitiveCase)) continue;
      if (!add({path: fileRel, kind: 'content', line: i + 1, preview: previewOf(lines[i])})) return;
    }
  }

  async function walk(dirRel, chain) {
    if (stopped) return;
    const abs = dirRel ? join(base, ...dirRel.split('/')) : base;
    let entries;
    try { entries = await listSafe(abs); } catch { return; }
    for (const entry of entries) {
      if (stopped) return;
      const childRel = dirRel ? dirRel + '/' + entry.name : entry.name;
      if (sensitiveName(childRel) || ignoredPath(childRel)) continue;
      if (entry.kind === 'dir') {
        if (hits(entry.name, q, sensitiveCase)) {
          if (!add({path: childRel, kind: 'filename', line: 0, preview: entry.name})) return;
        }
        const childAbs = join(abs, entry.name);
        let st;
        try { st = await stat(childAbs); } catch { continue; }
        if (st.isSymbolicLink() || !st.isDirectory() || !identity(entry.st, st)) continue;
        if (!samePath(await realpath(childAbs), childAbs)) continue;
        await walk(childRel, chain.concat([[childAbs, st]]));
      } else {
        await considerFile(childRel, entry.name, chain.concat([[join(abs, entry.name), entry.st]]), entry.st);
      }
    }
  }

  if (start.st.isFile()) {
    if (!regular(start.st)) fail(start.st.nlink !== 1n ? 'link' : 'not_file');
    const name = rel.split('/').pop();
    await considerFile(rel, name, start.chain, start.st);
  } else if (start.st.isDirectory()) {
    await walk(rel, start.chain);
  } else fail('not_found');

  sortMatches(matches);
  await recheck(start.chain);
  return {query: q, matches, scannedFiles, truncated};
}

// Create missing intermediate directories, verifying each segment is a real dir.
async function ensureParents(base, rel) {
  const parts = rel.split('/'), chain = [[base, await stat(base)]];
  let current = base;
  for (let i = 0; i < parts.length - 1; i++) {
    current = join(current, parts[i]);
    let st;
    try { st = await stat(current); } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      if (e.code === 'ENOTDIR') fail('not_found');
      await recheck(chain);
      try { await mkdir(current); } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      try { st = await stat(current); } catch { fail('changed'); }
    }
    if (st.isSymbolicLink()) fail('link');
    if (!st.isDirectory()) fail('not_directory');
    if (!samePath(await realpath(current), current)) fail('outside_root');
    chain.push([current, st]);
  }
  await recheck(chain);
  return {parent: current, chain, name: parts.at(-1), target: join(current, parts.at(-1))};
}

async function destMissing(target) {
  try {
    const st = await stat(target);
    if (st.isSymbolicLink()) fail('link');
    fail('exists');
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
}

/** Create a new file or directory, including missing safe parent directories. */
export async function createWorkbenchEntry(root, relPath, {kind = 'file', content = ''} = {}) {
  if (kind !== 'file' && kind !== 'dir') fail('bad_args');
  const base = await baseOf(root), rel = relOf(relPath);
  const bytes = kind === 'file' ? encodeText(content, WORKBENCH_OPS_LIMITS.maxBytes) : null;
  const slot = await ensureParents(base, rel);
  await destMissing(slot.target);
  if (kind === 'dir') {
    try { await mkdir(slot.target); } catch (e) {
      if (e.code === 'EEXIST') fail('exists');
      throw e;
    }
    const st = await stat(slot.target);
    if (st.isSymbolicLink() || !st.isDirectory()) fail('changed');
    await recheck(slot.chain);
    return {path: rel, kind: 'dir', size: 0};
  }
  let handle, wrote = false;
  try {
    handle = await open(slot.target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o644);
  } catch (e) {
    if (e.code === 'EEXIST') fail('exists');
    throw e;
  }
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    wrote = true;
  } finally {
    await handle.close();
    if (!wrote) await unlink(slot.target).catch(() => {});
  }
  const st = await stat(slot.target);
  if (!regular(st) || st.size !== BigInt(bytes.length)) fail('changed');
  await recheck(slot.chain);
  return {path: rel, kind: 'file', size: bytes.length};
}

function assertMovable(st) {
  if (st.isSymbolicLink()) fail('link');
  if (st.isDirectory()) return 'dir';
  if (st.isFile() && st.nlink !== 1n) fail('link');
  if (!regular(st)) fail('not_file');
  return 'file';
}

/** Rename a file or directory inside the root. Destination must not already exist. */
export async function renameWorkbenchEntry(root, fromRel, toRel) {
  const base = await baseOf(root);
  const normFrom = relOf(fromRel), normTo = relOf(toRel);
  if (normFrom === normTo) fail('bad_args');
  if (fold(normTo) !== fold(normFrom) && fold(normTo).startsWith(fold(normFrom) + '/')) fail('outside_root');
  const source = await locate(base, normFrom);
  assertMovable(source.st);
  const slot = await ensureParents(base, normTo);
  let destSt = null;
  try { destSt = await stat(slot.target); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (destSt) {
    if (destSt.isSymbolicLink()) fail('link');
    const sameEntry = destSt.dev === source.st.dev && destSt.ino === source.st.ino;
    if (!sameEntry) fail('exists');
  }
  await recheck(source.chain);
  await recheck(slot.chain);
  await rename(source.target, slot.target);
  const moved = await stat(slot.target);
  if (moved.isSymbolicLink() || !identity(source.st, moved)) fail('changed');
  return {from: normFrom, to: normTo};
}

/** Delete a regular single-link file or an empty directory. Never recursive. */
export async function deleteWorkbenchEntry(root, relPath) {
  const base = await baseOf(root), rel = relOf(relPath);
  const record = await locate(base, rel);
  const kind = assertMovable(record.st);
  await recheck(record.chain);
  if (kind === 'file') {
    await unlink(record.target);
  } else {
    try { await rmdir(record.target); } catch (e) {
      if (e.code === 'ENOTEMPTY' || e.code === 'EEXIST') fail('not_empty');
      // Windows can report EPERM when the directory is not empty.
      if (e.code === 'EPERM' || e.code === 'EBUSY') {
        const again = await stat(record.target).catch(() => null);
        if (again && again.isDirectory()) fail('not_empty');
      }
      throw e;
    }
  }
  return {deleted: rel, kind};
}
