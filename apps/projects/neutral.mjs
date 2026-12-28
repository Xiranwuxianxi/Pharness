// Task-package neutralizer: pure, deterministic, zero deps.

const KINDS = ['project', 'repo', 'person', 'path'];

const SUSPICIOUS = [
  /[A-Za-z]:[\\/]/,                          // Windows drive path
  /^\\\\|\\\\[A-Za-z0-9_.-]+\\/,             // UNC
  /\/(Users|home)\/[A-Za-z0-9_.-]+/,         // POSIX home
  /https?:\/\/[^\s/]+/,                      // URL with host
];

function buildEntries(forbidden) {
  if (!Array.isArray(forbidden)) throw new Error('bad_forbidden');
  const counters = Object.create(null);
  const tokenByKey = new Map();
  const entries = [];
  forbidden.forEach((f, order) => {
    if (f === null || typeof f !== 'object') throw new Error('bad_forbidden');
    const { value, kind } = f;
    if (typeof value !== 'string' || value.length === 0) throw new Error('bad_forbidden');
    if (typeof kind !== 'string' || !KINDS.includes(kind)) throw new Error('bad_forbidden');
    const ci = kind !== 'path';
    const needle = ci ? value.toLowerCase() : value;
    // Duplicate (same kind + equivalent value) reuses the first token.
    const key = kind + '\u0000' + needle;
    let token = tokenByKey.get(key);
    if (token === undefined) {
      counters[kind] = (counters[kind] || 0) + 1;
      token = `${kind}-${counters[kind]}`;
      tokenByKey.set(key, token);
    }
    entries.push({ len: value.length, needle, ci, token, order });
  });
  // Longest first; ties keep forbidden-array order (earliest entry wins).
  entries.sort((a, b) => b.len - a.len || a.order - b.order);
  return entries;
}

function replaceField(text, entries) {
  if (entries.length === 0) return { out: text, count: 0 };
  let out = '';
  let count = 0;
  let i = 0;
  while (i < text.length) {
    let hit = null;
    for (const e of entries) {
      if (i + e.len > text.length) continue;
      const seg = text.slice(i, i + e.len);
      if ((e.ci ? seg.toLowerCase() : seg) === e.needle) { hit = e; break; }
    }
    if (hit) {
      out += hit.token;
      i += hit.len;
      count++;
    } else {
      out += text[i];
      i++;
    }
  }
  return { out, count };
}

export function neutralize(input) {
  if (input === null || typeof input !== 'object') throw new Error('bad_text');
  const { title, doneMeans, note, forbidden } = input;
  for (const t of [title, doneMeans, note]) {
    if (typeof t !== 'string') throw new Error('bad_text');
  }
  const entries = buildEntries(forbidden);
  const r = {};
  let replacements = 0;
  for (const [name, text] of [['title', title], ['doneMeans', doneMeans], ['note', note]]) {
    const { out, count } = replaceField(text, entries);
    r[name] = out;
    replacements += count;
  }
  const suspicious = [r.title, r.doneMeans, r.note].some((s) => SUSPICIOUS.some((re) => re.test(s)));
  return { title: r.title, doneMeans: r.doneMeans, note: r.note, replacements, suspicious };
}
