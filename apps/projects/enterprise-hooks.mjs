// Optional Enterprise extension registry. Unconfigured hooks add no timers and
// keep no background state. A faulty hook must never crash the core app, and a
// policy hook may only tighten a decision, never weaken it.
import {redact} from './evidence.mjs';

const ID = /^[A-Za-z0-9._:-]{1,64}$/;
const CONTEXT_KEYS = ['tenantId', 'actorId', 'workspaceId'];
const DECISIONS = new Set(['allow', 'needs_human', 'unsupported', 'deny']);
const SECRET_LOOKING = /(?:secret|password|passwd|token|credential|api[_-]?key|private|bearer)|^sk-/i;
const RANK = Object.freeze({allow: 0, needs_human: 1, unsupported: 2, deny: 3});

const fail = code => { throw Object.assign(Error(code), {code}); };

function configured(hook) {
  return hook != null;
}

function safeId(value) {
  if (typeof value !== 'string' || !ID.test(value)) return false;
  if (SECRET_LOOKING.test(value)) return false;
  if (redact(value) !== value) return false;
  return true;
}

function isThenable(value) {
  return value != null && typeof value.then === 'function';
}

function scrub(value, depth = 0) {
  if (depth > 8) return null;
  if (typeof value === 'string') return redact(value);
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value;
  if (Array.isArray(value)) return value.slice(0, 64).map(item => scrub(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (typeof key !== 'string' || !key || key.length > 80) continue;
      try { out[key] = scrub(item, depth + 1); } catch { /* drop hostile getters */ }
    }
    return out;
  }
  return undefined;
}

function tighten(baseDecision, next) {
  if (!DECISIONS.has(next)) return baseDecision;
  return RANK[next] > RANK[baseDecision] ? next : baseDecision;
}

/**
 * Build an optional Enterprise hook set. All three hooks default to null, which
 * makes every method a cheap pass-through.
 */
export function createEnterpriseHooks({contextProvider = null, policyHook = null, auditSink = null} = {}) {
  const hooks = {contextProvider, policyHook, auditSink};

  function isActive() {
    return configured(hooks.contextProvider) || configured(hooks.policyHook) || configured(hooks.auditSink);
  }

  function enrichContext(base = {}) {
    if (!configured(hooks.contextProvider)) return base;
    const out = base && typeof base === 'object' && !Array.isArray(base) ? {...base} : {};
    if (typeof hooks.contextProvider !== 'function') return out;
    let extra;
    try { extra = hooks.contextProvider(out); } catch { return out; }
    if (isThenable(extra) || !extra || typeof extra !== 'object' || Array.isArray(extra)) return out;
    for (const key of CONTEXT_KEYS) {
      let value;
      try { value = extra[key]; } catch { continue; }
      if (safeId(value)) out[key] = value;
    }
    return out;
  }

  function evaluatePolicy({kind, policy, toolName = '', attended = true, baseDecision} = {}) {
    if (!DECISIONS.has(baseDecision)) fail('bad_args');
    if (!configured(hooks.policyHook)) return baseDecision;
    if (typeof hooks.policyHook !== 'function') return baseDecision;
    let next;
    try {
      next = hooks.policyHook({kind, policy, toolName, attended, baseDecision});
    } catch {
      return baseDecision;
    }
    if (isThenable(next)) return baseDecision;
    if (next && typeof next === 'object' && typeof next.decision === 'string') next = next.decision;
    return tighten(baseDecision, next);
  }

  function recordAudit(entry) {
    if (!configured(hooks.auditSink)) return false;
    if (typeof hooks.auditSink !== 'function') return false;
    let safeEntry;
    try {
      const source = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {value: entry};
      safeEntry = scrub(source) || {};
      const prior = safeEntry.context && typeof safeEntry.context === 'object' && !Array.isArray(safeEntry.context)
        ? safeEntry.context : {};
      safeEntry.context = enrichContext(prior);
    } catch {
      return false;
    }
    try {
      const result = hooks.auditSink(safeEntry);
      if (isThenable(result)) Promise.resolve(result).then(() => {}, () => {});
      return true;
    } catch {
      return false;
    }
  }

  return {isActive, enrichContext, evaluatePolicy, recordAudit};
}
