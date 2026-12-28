// Dispatch package validation, decision, state machine, and budget (pure, deterministic, no I/O).

const SCENES = new Set(['ask', 'check', 'plan', 'review', 'work']);
const ISOLATIONS = new Set(['full', 'minimal', 'neutral']);
const RULES = new Set(['allow', 'approve', 'deny']);
const KINDS = new Set(['dispatch', 'retry', 'approve']);
const STATES = new Set([
  'planned', 'approved', 'dispatched', 'collecting',
  'verified', 'needs_you', 'done', 'canceled',
]);
const TERMINAL = new Set(['done', 'canceled']);
const MAX_PKG_CHARS = 8192;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isInteger(v);
const isPosInt = (v) => Number.isInteger(v) && v > 0;
const cpLen = (s) => [...s].length;

function pkgSize(pkg) {
  try {
    const s = JSON.stringify(pkg);
    return typeof s === 'string' ? s.length : MAX_PKG_CHARS + 1;
  } catch {
    return MAX_PKG_CHARS + 1;
  }
}

export function validatePackage(pkg) {
  if (!isPlainObject(pkg)) return { ok: false, errors: ['bad_package'] };

  const errors = [];
  if (typeof pkg.title !== 'string' || cpLen(pkg.title) < 1 || cpLen(pkg.title) > 120) {
    errors.push('bad_title');
  }
  if (typeof pkg.brief !== 'string' || cpLen(pkg.brief) > 1500) {
    errors.push('bad_brief');
  }
  if (typeof pkg.scene !== 'string' || !SCENES.has(pkg.scene)) {
    errors.push('bad_scene');
  }
  if (typeof pkg.isolation !== 'string' || !ISOLATIONS.has(pkg.isolation)) {
    errors.push('bad_isolation');
  }
  if (
    !Array.isArray(pkg.materials) ||
    pkg.materials.length > 20 ||
    !pkg.materials.every((m) => typeof m === 'string' && cpLen(m) <= 300)
  ) {
    errors.push('bad_materials');
  }
  if (!isInt(pkg.depth) || pkg.depth < 0 || pkg.depth > 2) {
    errors.push('bad_depth');
  }
  if (!isPosInt(pkg.root)) errors.push('bad_root');
  if (!isPosInt(pkg.attempt)) errors.push('bad_attempt');
  if (pkgSize(pkg) > MAX_PKG_CHARS) errors.push('bad_size');

  return { ok: errors.length === 0, errors };
}

export function decideDispatch(input) {
  if (!isPlainObject(input)) return { action: 'hold', reason: 'bad_input' };

  const rule = input.rule;
  const paused = input.paused;
  const depth = input.depth;
  const maxDepth = input.maxDepth === undefined ? 2 : input.maxDepth;
  const budgetUsed = input.budgetUsed;
  const budgetLimit = input.budgetLimit === undefined ? 10 : input.budgetLimit;
  const memberEligible = input.memberEligible;
  const needNeutral = input.needNeutral;
  const neutralVerified = input.neutralVerified;

  if (
    typeof rule !== 'string' || !RULES.has(rule) ||
    typeof paused !== 'boolean' ||
    !isInt(depth) || depth < 0 ||
    !isInt(maxDepth) ||
    !isInt(budgetUsed) || budgetUsed < 0 ||
    !isInt(budgetLimit) || budgetLimit < 0 ||
    typeof memberEligible !== 'boolean' ||
    typeof needNeutral !== 'boolean' ||
    typeof neutralVerified !== 'boolean'
  ) {
    return { action: 'hold', reason: 'bad_input' };
  }

  if (paused) return { action: 'hold', reason: 'paused' };
  if (rule === 'deny') return { action: 'deny', reason: 'deny' };
  if (depth >= maxDepth) return { action: 'hold', reason: 'depth_limit' };
  if (budgetUsed >= budgetLimit) return { action: 'hold', reason: 'budget_limit' };
  if (!memberEligible) return { action: 'hold', reason: 'no_member' };
  if (needNeutral && !neutralVerified) return { action: 'hold', reason: 'neutral_unverified' };
  if (rule === 'approve') return { action: 'approve', reason: 'approval' };
  return { action: 'auto', reason: 'ok' };
}

function stay(state, reason, paused) {
  return paused === true ? { state, reason, paused: true } : { state, reason };
}

function go(state, reason) {
  return { state, reason };
}

export function transition(input) {
  const orig = isPlainObject(input) ? input.state : undefined;
  if (!isPlainObject(input)) return { state: orig, reason: 'bad_input' };

  const { state, event, now } = input;
  if (!isPosInt(now)) return { state, reason: 'bad_input' };
  if (input.paused !== undefined && typeof input.paused !== 'boolean') {
    return { state, reason: 'bad_input' };
  }

  // paused defaults to false; integration must pass item.paused.
  const paused = input.paused === true;

  // paused=true: resume restores; every other event is discarded as paused_late.
  if (paused) {
    if (event === 'resume') return { state, reason: 'resumed', paused: false };
    return { state, reason: 'paused_late', paused: true };
  }

  if (typeof state !== 'string' || !STATES.has(state)) {
    return stay(state, 'bad_transition', paused);
  }

  // Terminal states ignore every event, including pause and late results.
  if (TERMINAL.has(state)) return stay(state, 'bad_transition', paused);

  if (event === 'pause') {
    return { state: 'needs_you', reason: 'paused', paused: true };
  }

  // resume is only legal while paused=true.
  if (event === 'resume') return stay(state, 'bad_transition', paused);

  if (state === 'planned' && event === 'approve') return go('approved', 'ok');
  if (state === 'planned' && event === 'auto') return go('dispatched', 'ok');
  if (state === 'approved' && event === 'dispatch') return go('dispatched', 'ok');
  if (state === 'dispatched' && event === 'result') return go('collecting', 'ok');
  if (state === 'collecting' && event === 'checks_pass') return go('verified', 'ok');
  if (state === 'collecting' && event === 'checks_fail') return go('needs_you', 'checks_failed');
  if (state === 'verified' && event === 'accept') return go('done', 'ok');
  if (state === 'verified' && event === 'reject') return go('needs_you', 'ok');
  if (state === 'needs_you' && event === 'answer') return go('approved', 'ok');
  if (state === 'needs_you' && event === 'close') return go('canceled', 'ok');
  if ((state === 'planned' || state === 'approved') && event === 'close') {
    return go('canceled', 'ok');
  }

  // Includes single-flight: dispatched/collecting + dispatch.
  return stay(state, 'bad_transition', paused);
}

export function budgetCharge(input) {
  if (!isPlainObject(input)) {
    return { ok: false, used: 0, reason: 'bad_input' };
  }
  const { used, limit, kind } = input;
  if (
    !isInt(used) || used < 0 ||
    !isInt(limit) || limit <= 0 ||
    typeof kind !== 'string' || !KINDS.has(kind)
  ) {
    return { ok: false, used: isInt(used) ? used : 0, reason: 'bad_input' };
  }
  // Continue / retry never reset; every listed kind increments.
  if (used + 1 > limit) return { ok: false, used, reason: 'budget_limit' };
  return { ok: true, used: used + 1, reason: 'ok' };
}
