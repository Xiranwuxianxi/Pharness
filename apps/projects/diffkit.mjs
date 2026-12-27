// diffkit.mjs — stable hash + append-only detection. Pure, zero dependencies.

function isPlainObject(v) {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function numToken(n) {
  if (Number.isNaN(n)) return 'NaN';
  if (n === Infinity) return 'Inf';
  if (n === -Infinity) return '-Inf';
  if (Object.is(n, -0)) return '0';
  return String(n);
}

function serialize(v, ancestors) {
  if (v === null || v === undefined) return 'null';
  const t = typeof v;
  if (t === 'string') return JSON.stringify(v);
  if (t === 'number') return numToken(v);
  if (t === 'boolean') return v ? 'true' : 'false';
  if (t !== 'object') throw new Error('bad_value'); // function, symbol, bigint
  if (ancestors.has(v)) throw new Error('circular');
  if (Array.isArray(v)) {
    if (Object.getPrototypeOf(v) !== Array.prototype) throw new Error('bad_value');
    ancestors.add(v);
    const parts = [];
    for (let i = 0; i < v.length; i++) parts.push(serialize(v[i], ancestors));
    ancestors.delete(v);
    return '[' + parts.join(',') + ']';
  }
  if (!isPlainObject(v)) throw new Error('bad_value');
  if (Object.getOwnPropertySymbols(v).length > 0) throw new Error('bad_value');
  ancestors.add(v);
  const keys = Object.keys(v).sort();
  const parts = [];
  for (const k of keys) {
    const val = v[k];
    if (val === undefined) continue;
    parts.push(JSON.stringify(k) + ':' + serialize(val, ancestors));
  }
  ancestors.delete(v);
  return '{' + parts.join(',') + '}';
}

function fnv1a32(str) {
  const bytes = new TextEncoder().encode(str);
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function stableHash(value) {
  return fnv1a32(serialize(value, new Set()));
}

function validEntry(e) {
  return (
    e !== null &&
    typeof e === 'object' &&
    !Array.isArray(e) &&
    Number.isInteger(e.id) &&
    typeof e.body === 'string' &&
    (e.role === undefined || typeof e.role === 'string')
  );
}

function validate(list) {
  if (!Array.isArray(list)) throw new Error('bad_input');
  for (let i = 0; i < list.length; i++) {
    if (!validEntry(list[i])) throw new Error('bad_input');
  }
}

export function appendOnly(prev, next) {
  validate(prev);
  validate(next);
  const no = { append: false, newIds: [] };
  if (next.length <= prev.length) return no;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a.id !== b.id || a.body !== b.body || (a.role ?? '') !== (b.role ?? '')) return no;
  }
  return { append: true, newIds: next.slice(prev.length).map((e) => e.id) };
}
