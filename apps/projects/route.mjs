// W14 · Member routing decision (pure module). No I/O, timers or randomness.

const KIND_RANK = Object.freeze({ cli: 0, acp: 1, http: 2 });

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStringArray = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string');

function validMember(m) {
  if (!isPlainObject(m)) return false;
  if (typeof m.id !== 'string' || m.id.length === 0) return false;
  if (typeof m.kind !== 'string' || !Object.hasOwn(KIND_RANK, m.kind)) return false;
  if (!isStringArray(m.scenes) || !isStringArray(m.tags)) return false;
  if (typeof m.authorized !== 'boolean' || typeof m.neutralCapable !== 'boolean') return false;
  const q = m.quota;
  if (!isPlainObject(q) || typeof q.exhausted !== 'boolean') return false;
  if (!(q.resetAt === null || Number.isSafeInteger(q.resetAt))) return false;
  return true;
}

function reasonFor(m, scene, now, needNeutral) {
  if (m.authorized !== true) return 'unauthorized';
  if (!m.scenes.includes(scene)) return 'scene_mismatch';
  if (needNeutral && m.neutralCapable !== true) return 'neutral_required';
  if (m.quota.exhausted === true) {
    if (m.quota.resetAt === null) return 'quota_exhausted';
    if (m.quota.resetAt > now) return 'quota_cooldown';
  }
  return 'ok';
}

function compare(a, b) {
  const k = KIND_RANK[a.kind] - KIND_RANK[b.kind];
  if (k !== 0) return k;
  const pa = a.tags.includes('preferred') ? 0 : 1;
  const pb = b.tags.includes('preferred') ? 0 : 1;
  if (pa !== pb) return pa - pb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function pickMember(options) {
  if (!isPlainObject(options)) throw new Error('bad_options');
  const { members, scene, now } = options;
  const needNeutral = options.needNeutral === undefined ? false : options.needNeutral;
  if (typeof needNeutral !== 'boolean') throw new Error('bad_options');

  if (!Array.isArray(members)) throw new Error('bad_members');
  const seen = new Set();
  for (const m of members) {
    if (!validMember(m) || seen.has(m.id)) throw new Error('bad_member');
    seen.add(m.id);
  }
  if (typeof scene !== 'string' || scene.length === 0) throw new Error('bad_scene');
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error('bad_now');

  const reasons = {};
  const eligible = [];
  for (const m of members) {
    const r = reasonFor(m, scene, now, needNeutral);
    // defineProperty so ids like '__proto__' become own keys, not prototype writes.
    Object.defineProperty(reasons, m.id, { value: r, enumerable: true, writable: true, configurable: true });
    if (r === 'ok') eligible.push(m);
  }
  // Sort a shallow copy; input array and members are never mutated.
  const ranked = eligible.slice().sort(compare).map((m) => m.id);
  return { chosen: ranked.length > 0 ? ranked[0] : null, ranked, reasons };
}
