// Read-only copy planning primitives used by workcopy.mjs. Not a process sandbox.
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat, open, opendir, realpath} from 'node:fs/promises';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {IGNORED_DIRS, isSensitive} from './evidence.mjs';

const DEFAULTS = Object.freeze({maxFiles: 2000, maxTotalBytes: 32 * 1024 * 1024,
  maxFileBytes: 4 * 1024 * 1024, maxEntries: 20000, maxDepth: 32});
const ignored = new Set([...IGNORED_DIRS].map(s => s.toLowerCase()));
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const fold = s => s.normalize('NFC').toLowerCase();
const fail = code => { throw Object.assign(Error(code), {code}); };

function limits(options) {
  const out = {...DEFAULTS};
  for (const key of Object.keys(out)) {
    const value = options[key] ?? out[key];
    if (!Number.isSafeInteger(value) || value < 0) fail('bad_limits');
    out[key] = value;
  }
  return out;
}

function pathOf(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 1024) fail('unsafe_path');
  const path = raw.replace(/\\/g, '/');
  const parts = path.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[\x00-\x1f\x7f<>:"|?*]/.test(part) ||
        /[. ]$/.test(part) || part.length > 255 ||
        /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i.test(part)) fail('unsafe_path');
  }
  return path;
}

function excluded(path) {
  return path.split('/').some(p => ignored.has(fold(p)) ||
    /^(?:\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.gitmodules|\.gitconfig|\.git-credentials|authorized_keys|known_hosts|id_ecdsa.*|id_dsa.*|.*\.keystore|.*\.jks)$/i.test(p)) || isSensitive(path);
}

// Check prefixes too: A/x and a/y collide on Windows, even without a full-path duplicate.
function registry() {
  const names = new Map(), types = new Map();
  return (path, type) => {
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/'), key = fold(prefix);
      if (names.has(key) && names.get(key) !== prefix) fail('path_collision');
      names.set(key, prefix);
      const kind = i < parts.length ? 'dir' : type;
      if (types.has(key) && types.get(key) !== kind) fail('path_type_collision');
      types.set(key, kind);
    }
  };
}

const stat = path => lstat(path, {bigint: true});
const sameStat = (a, b) => ['dev', 'ino', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs']
  .every(key => a[key] === b[key]);
const regular = st => st.isFile() && !st.isSymbolicLink() && st.nlink === 1n;

// Reject a link/junction in the root itself OR any existing ancestor.
export async function checkAncestors(abs) {
  let path = abs;
  for (;;) {
    const st = await stat(path);
    if (st.isSymbolicLink() || !st.isDirectory()) fail('unsafe_directory');
    const parent = dirname(path);
    if (parent === path) break;
    path = parent;
  }
  const actual = await realpath(abs);
  if ((process.platform === 'win32' ? fold(actual) !== fold(abs) : actual !== abs)) fail('unsafe_directory');
}

async function scan(root, opts) {
  if (typeof root !== 'string' || !isAbsolute(root)) fail('absolute_root_required');
  // `only` narrows the scope to listed relative files (e.g. what Git tracks); everything else is never visited.
  const only = opts.only ? new Set(opts.only) : null, dirs = new Set();
  if (only) for (const path of only) for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) dirs.add(path.slice(0, i));
  const base = resolve(root), config = limits(opts), files = [], skipped = [], records = new Map();
  const register = registry();
  let totalBytes = 0, visited = 0;
  await checkAncestors(base);
  async function walk(abs, rel, depth) {
    await checkAncestors(abs);
    const before = await stat(abs), entries = [];
    for await (const entry of await opendir(abs)) {
      if (++visited > config.maxEntries) fail('max_entries');
      entries.push(entry.name);
    }
    entries.sort(order);
    for (const name of entries) {
      // Backslashes in a POSIX filename are not separators and cannot be represented safely.
      if (only && !only.has(rel ? rel + '/' + name : name) && !dirs.has(rel ? rel + '/' + name : name)) continue;
      if (name.includes('\\')) fail('unsafe_path');
      const path = pathOf(rel ? rel + '/' + name : name), target = join(abs, name);
      if (excluded(path)) { skipped.push({path, reason: 'excluded'}); continue; }
      const st = await stat(target);
      if (st.isSymbolicLink()) { skipped.push({path, reason: 'link'}); continue; }
      if (st.isDirectory()) {
        register(path, 'dir');
        if (depth >= config.maxDepth) fail('max_depth');
        await walk(target, path, depth + 1);
      } else if (regular(st)) {
        register(path, 'file');
        if (st.size > BigInt(config.maxFileBytes)) fail('max_file_bytes');
        if (files.length >= config.maxFiles) fail('max_files');
        if (st.size > BigInt(config.maxTotalBytes - totalBytes)) fail('max_total_bytes');
        const size = Number(st.size);
        files.push({path, size}); records.set(path, st); totalBytes += size;
      } else skipped.push({path, reason: st.isFile() ? 'hardlink' : 'special'});
    }
    if (!sameStat(before, await stat(abs))) fail('source_changed');
  }
  await walk(base, '', 0);
  files.sort((a, b) => order(a.path, b.path));
  skipped.sort((a, b) => order(a.path, b.path));
  return {base, config, records, plan: {files, totalBytes, skipped}};
}

/** List eligible regular files; never copy bytes. Any limit failure rejects the entire plan. */
export async function planCopy(root, options = {}) {
  return (await scan(root, options)).plan;
}

/** Complete snapshot of the same eligible scope; no caller-supplied list or partial snapshots. */
export async function snapshot(root, options = {}) {
  const scanned = await scan(root, options), out = Object.create(null);
  for (const {path, size} of scanned.plan.files) {
    const abs = join(scanned.base, ...path.split('/'));
    await checkAncestors(dirname(abs));
    const before = await stat(abs);
    if (!regular(before) || !sameStat(before, scanned.records.get(path))) fail('source_changed');
    const handle = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      if (!sameStat(before, await handle.stat({bigint: true}))) fail('source_changed');
      const hash = createHash('sha256'), buffer = Buffer.alloc(64 * 1024);
      let bytes = 0;
      for (;;) {
        const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, size - bytes + 1), bytes);
        if (!bytesRead) break;
        bytes += bytesRead;
        if (bytes > size) fail('source_changed');
        hash.update(buffer.subarray(0, bytesRead));
      }
      if (bytes !== size || !sameStat(before, await handle.stat({bigint: true})) ||
          !sameStat(before, await stat(abs))) fail('source_changed');
      await checkAncestors(dirname(abs));
      out[path] = {sha256: hash.digest('hex'), size};
    } finally { await handle.close(); }
  }
  const after = await scan(root, options);
  if (JSON.stringify(after.plan) !== JSON.stringify(scanned.plan) ||
      [...scanned.records].some(([p, st]) => !after.records.has(p) || !sameStat(st, after.records.get(p)))) fail('source_changed');
  return out;
}

function readSnapshot(input, register) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(input))) fail('bad_snapshot');
  const out = new Map();
  for (const raw of Object.keys(input).sort(order)) {
    const descriptor = Object.getOwnPropertyDescriptor(input, raw);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail('bad_snapshot');
    const path = pathOf(raw), entry = descriptor.value;
    if (excluded(path)) fail('excluded_path');
    register(path, 'file');
    if (out.has(path)) fail('path_collision');
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        ![null, Object.prototype].includes(Object.getPrototypeOf(entry))) fail('bad_snapshot');
    const hash = Object.getOwnPropertyDescriptor(entry, 'sha256'), size = Object.getOwnPropertyDescriptor(entry, 'size');
    if (!hash || !Object.hasOwn(hash, 'value') || typeof hash.value !== 'string' ||
        !/^[a-f0-9]{64}$/.test(hash.value) || !size || !Object.hasOwn(size, 'value') ||
        !Number.isSafeInteger(size.value) || size.value < 0) fail('bad_snapshot');
    out.set(path, {sha256: hash.value, size: size.value});
  }
  return out;
}
const equal = (a, b) => a === undefined ? b === undefined :
  b !== undefined && a.sha256 === b.sha256 && a.size === b.size;
function differences(before, after) {
  const added = [], modified = [], deleted = [];
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort(order)) {
    if (!before.has(path)) added.push(path);
    else if (!after.has(path)) deleted.push(path);
    else if (!equal(before.get(path), after.get(path))) modified.push(path);
  }
  return {added, modified, deleted};
}

export function compareSnapshots(before, after) {
  const register = registry();
  return differences(readSnapshot(before, register), readSnapshot(after, register));
}

/** Advice only. clean means every proposed path still matches baseline in current.
 * Even current == copy is a conflict if current != baseline: renew review explicitly.
 * Invalid paths/collisions reject the entire input, including unchanged entries.
 */
export function mergePlan(baseline, copy, current) {
  const register = registry();
  const base = readSnapshot(baseline, register), next = readSnapshot(copy, register), now = readSnapshot(current, register);
  const delta = differences(base, next), changes = [];
  for (const kind of ['added', 'modified', 'deleted']) for (const path of delta[kind]) {
    changes.push({path, kind, status: equal(base.get(path), now.get(path)) ? 'clean' : 'conflict',
      baseline: base.get(path) ?? null, copy: next.get(path) ?? null, current: now.get(path) ?? null});
  }
  changes.sort((a, b) => order(a.path, b.path));
  return {status: changes.some(c => c.status === 'conflict') ? 'conflict' : 'clean', changes};
}
