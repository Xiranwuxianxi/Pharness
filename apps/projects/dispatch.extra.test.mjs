// Adversarial extra tests for dispatch.mjs against impl-dispatch-grok.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePackage,
  decideDispatch,
  transition,
  budgetCharge,
} from './dispatch.mjs';

const NOW = 1700000000000;

const STATES = [
  'planned', 'approved', 'dispatched', 'collecting',
  'verified', 'needs_you', 'done', 'canceled',
];
const EVENTS = [
  'approve', 'auto', 'dispatch', 'result', 'checks_pass', 'checks_fail',
  'accept', 'reject', 'answer', 'close', 'pause', 'resume',
];
const LEGAL_STATES = new Set(STATES);
const TERMINAL = new Set(['done', 'canceled']);

function validPkg(over = {}) {
  return {
    title: 'Ship login fix',
    brief: 'Reproduce then patch.',
    scene: 'work',
    isolation: 'minimal',
    materials: ['note-a'],
    depth: 0,
    root: 1,
    attempt: 1,
    ...over,
  };
}

function okDecide(over = {}) {
  return {
    rule: 'allow',
    paused: false,
    depth: 0,
    budgetUsed: 0,
    memberEligible: true,
    needNeutral: false,
    neutralVerified: false,
    ...over,
  };
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function deepFreeze(o) {
  if (o && typeof o === 'object') {
    Object.values(o).forEach(deepFreeze);
    Object.freeze(o);
  }
  return o;
}

function expectedTransition(state, event) {
  if (TERMINAL.has(state)) return { state, reason: 'bad_transition' };
  if (event === 'pause') return { state: 'needs_you', reason: 'paused', paused: true };
  // resume is only legal while paused=true; unpaused resume is illegal.
  if (event === 'resume') return { state, reason: 'bad_transition' };
  if (state === 'planned' && event === 'approve') return { state: 'approved', reason: 'ok' };
  if (state === 'planned' && event === 'auto') return { state: 'dispatched', reason: 'ok' };
  if (state === 'approved' && event === 'dispatch') return { state: 'dispatched', reason: 'ok' };
  if (state === 'dispatched' && event === 'result') return { state: 'collecting', reason: 'ok' };
  if (state === 'collecting' && event === 'checks_pass') return { state: 'verified', reason: 'ok' };
  if (state === 'collecting' && event === 'checks_fail') return { state: 'needs_you', reason: 'checks_failed' };
  if (state === 'verified' && event === 'accept') return { state: 'done', reason: 'ok' };
  if (state === 'verified' && event === 'reject') return { state: 'needs_you', reason: 'ok' };
  if (state === 'needs_you' && event === 'answer') return { state: 'approved', reason: 'ok' };
  if (state === 'needs_you' && event === 'close') return { state: 'canceled', reason: 'ok' };
  if ((state === 'planned' || state === 'approved') && event === 'close') {
    return { state: 'canceled', reason: 'ok' };
  }
  return { state, reason: 'bad_transition' };
}

// ---- 1. transition matrix / now / extra props ----

test('transition: full state x event matrix matches contract', () => {
  for (const state of STATES) {
    for (const event of EVENTS) {
      assert.deepEqual(
        transition({ state, event, now: NOW }),
        expectedTransition(state, event),
        `${state} + ${event}`,
      );
    }
  }
});

test('transition: terminal x pause stays terminal', () => {
  for (const state of ['done', 'canceled']) {
    assert.deepEqual(
      transition({ state, event: 'pause', now: NOW }),
      { state, reason: 'bad_transition' },
    );
  }
});

test('transition: after pause, late result/checks_* discarded when paused:true', () => {
  const paused = transition({ state: 'dispatched', event: 'pause', now: NOW });
  assert.deepEqual(paused, { state: 'needs_you', reason: 'paused', paused: true });
  for (const event of ['result', 'checks_pass', 'checks_fail']) {
    assert.deepEqual(
      transition({ state: paused.state, event, now: NOW + 1, paused: true }),
      { state: 'needs_you', reason: 'paused_late', paused: true },
    );
  }
});

test('transition: omitted paused defaults false; without paused, needs_you+result is illegal', () => {
  // Signature is {state,event,now,paused}; paused defaults to false. Integration must pass item.paused.
  const paused = transition({ state: 'collecting', event: 'pause', now: NOW });
  assert.equal(paused.state, 'needs_you');
  for (const event of ['result', 'checks_pass', 'checks_fail']) {
    assert.deepEqual(
      transition({ state: 'needs_you', event, now: NOW + 2 }),
      { state: 'needs_you', reason: 'bad_transition' },
    );
  }
});

test('transition: paused=true discards every non-resume event on every state', () => {
  // Unified late-discard: paused=true no longer depends on event type; terminal is not special.
  for (const state of STATES) {
    for (const event of EVENTS.filter((e) => e !== 'resume')) {
      assert.deepEqual(
        transition({ state, event, now: NOW, paused: true }),
        { state, reason: 'paused_late', paused: true },
        `${state} + ${event} while paused`,
      );
    }
    assert.deepEqual(
      transition({ state, event: 'resume', now: NOW, paused: true }),
      { state, reason: 'resumed', paused: false },
      `${state} + resume while paused`,
    );
  }
});

test('transition: paused=true also discards previously legal answer/close/approve', () => {
  // Correction: paused used to let non-late legal events fire and drop paused.
  // needs_you+answer under pause is now discarded like every other event.
  assert.deepEqual(
    transition({ state: 'needs_you', event: 'answer', now: NOW, paused: true }),
    { state: 'needs_you', reason: 'paused_late', paused: true },
  );
  assert.deepEqual(
    transition({ state: 'needs_you', event: 'close', now: NOW, paused: true }),
    { state: 'needs_you', reason: 'paused_late', paused: true },
  );
  assert.deepEqual(
    transition({ state: 'planned', event: 'approve', now: NOW, paused: true }),
    { state: 'planned', reason: 'paused_late', paused: true },
  );
});

test('transition: resume only legal when paused=true', () => {
  for (const state of STATES) {
    assert.deepEqual(
      transition({ state, event: 'resume', now: NOW }),
      { state, reason: 'bad_transition' },
    );
    assert.deepEqual(
      transition({ state, event: 'resume', now: NOW, paused: false }),
      { state, reason: 'bad_transition' },
    );
    assert.deepEqual(
      transition({ state, event: 'resume', now: NOW, paused: true }),
      { state, reason: 'resumed', paused: false },
    );
  }
});

test('transition: single-flight window rejects dispatch while in flight', () => {
  for (const state of ['dispatched', 'collecting']) {
    assert.deepEqual(
      transition({ state, event: 'dispatch', now: NOW }),
      { state, reason: 'bad_transition' },
    );
    // paused=true discards dispatch as paused_late (was bad_transition).
    assert.deepEqual(
      transition({ state, event: 'dispatch', now: NOW, paused: true }),
      { state, reason: 'paused_late', paused: true },
    );
  }
});

test('transition: illegal now 0 / negative / float / -0', () => {
  for (const now of [0, -1, -99, 1.5, 0.1, -0]) {
    assert.deepEqual(
      transition({ state: 'planned', event: 'approve', now }),
      { state: 'planned', reason: 'bad_input' },
      `now=${now}`,
    );
  }
  assert.deepEqual(
    transition({ state: 'planned', event: 'approve', now: 1 }),
    { state: 'approved', reason: 'ok' },
  );
});

test('AMBIGUOUS: now = 2^53 accepted because Number.isInteger is true', () => {
  // AMBIGUOUS: spec says integer > 0; silent on Number.isSafeInteger.
  assert.equal(Number.isInteger(2 ** 53), true);
  assert.deepEqual(
    transition({ state: 'planned', event: 'approve', now: 2 ** 53 }),
    { state: 'approved', reason: 'ok' },
  );
});

test('transition: injected extra input properties do not leak into the result', () => {
  const input = {
    state: 'planned',
    event: 'approve',
    now: NOW,
    extra: 1,
    pausedFlag: true,
    nested: { leak: true },
  };
  const snap = clone(input);
  const r = transition(input);
  assert.deepEqual(input, snap);
  assert.deepEqual(r, { state: 'approved', reason: 'ok' });
  assert.deepEqual(Object.keys(r).sort(), ['reason', 'state']);
  assert.equal(Object.hasOwn(r, 'extra'), false);
  assert.equal(Object.hasOwn(r, 'nested'), false);
});

test('transition: non-string state with extra properties stays put and is not copied', () => {
  const state = { name: 'planned', extra: true };
  const r = transition({ state, event: 'approve', now: NOW });
  assert.equal(r.reason, 'bad_transition');
  assert.equal(r.state, state);
  assert.deepEqual(Object.keys(r).sort(), ['reason', 'state']);
});

// ---- 2. decideDispatch pairwise priority ----

test('decideDispatch: pairwise priority paused>deny>depth>budget>no_member>neutral>approve', () => {
  const gates = {
    paused: { paused: true },
    deny: { rule: 'deny' },
    depth: { depth: 2 },
    budget: { budgetUsed: 10 },
    no_member: { memberEligible: false },
    neutral: { needNeutral: true, neutralVerified: false },
    approve: { rule: 'approve' },
  };
  const winner = {
    paused: { action: 'hold', reason: 'paused' },
    deny: { action: 'deny', reason: 'deny' },
    depth: { action: 'hold', reason: 'depth_limit' },
    budget: { action: 'hold', reason: 'budget_limit' },
    no_member: { action: 'hold', reason: 'no_member' },
    neutral: { action: 'hold', reason: 'neutral_unverified' },
    approve: { action: 'approve', reason: 'approval' },
  };
  const order = ['paused', 'deny', 'depth', 'budget', 'no_member', 'neutral', 'approve'];
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      const hi = order[i];
      const lo = order[j];
      if (hi === 'deny' && lo === 'approve') continue; // rule is a single field
      const over = { ...gates[hi], ...gates[lo] };
      assert.deepEqual(
        decideDispatch(okDecide(over)),
        winner[hi],
        `${hi} should beat ${lo}`,
      );
    }
  }
});

test('decideDispatch: all lower gates active still lose to paused then deny', () => {
  assert.deepEqual(
    decideDispatch(okDecide({
      paused: true,
      rule: 'deny',
      depth: 2,
      budgetUsed: 10,
      memberEligible: false,
      needNeutral: true,
      neutralVerified: false,
    })),
    { action: 'hold', reason: 'paused' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({
      rule: 'deny',
      depth: 2,
      budgetUsed: 10,
      memberEligible: false,
      needNeutral: true,
      neutralVerified: false,
    })),
    { action: 'deny', reason: 'deny' },
  );
});

test('decideDispatch: custom maxDepth', () => {
  assert.deepEqual(
    decideDispatch(okDecide({ maxDepth: 1, depth: 0 })),
    { action: 'auto', reason: 'ok' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ maxDepth: 1, depth: 1 })),
    { action: 'hold', reason: 'depth_limit' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ maxDepth: 3, depth: 2 })),
    { action: 'auto', reason: 'ok' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ maxDepth: 3, depth: 3 })),
    { action: 'hold', reason: 'depth_limit' },
  );
});

test('decideDispatch: budgetLimit 0 holds even at used 0', () => {
  assert.deepEqual(
    decideDispatch(okDecide({ budgetLimit: 0, budgetUsed: 0 })),
    { action: 'hold', reason: 'budget_limit' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ budgetLimit: 0, budgetUsed: 0, paused: true })),
    { action: 'hold', reason: 'paused' },
  );
});

test('decideDispatch: maxDepth 0 still holds; negative depth/budgetUsed/budgetLimit are bad_input', () => {
  // Correction: negative depth/budgetUsed used to pass as integers and auto-dispatch.
  assert.deepEqual(
    decideDispatch(okDecide({ maxDepth: 0, depth: 0 })),
    { action: 'hold', reason: 'depth_limit' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ depth: -1 })),
    { action: 'hold', reason: 'bad_input' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ budgetUsed: -1 })),
    { action: 'hold', reason: 'bad_input' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ budgetLimit: -1 })),
    { action: 'hold', reason: 'bad_input' },
  );
});

// ---- 3. validatePackage boundaries ----

test('validatePackage: 8192 boundary -1 / 0 / +1', () => {
  const base = validPkg({ brief: '' });
  const overhead = JSON.stringify({ ...base, pad: '' }).length;
  for (const [delta, ok] of [[-1, true], [0, true], [1, false]]) {
    const pkg = { ...base, pad: 'p'.repeat(8192 - overhead + delta) };
    assert.equal(JSON.stringify(pkg).length, 8192 + delta);
    const r = validatePackage(pkg);
    assert.equal(r.ok, ok, `size ${8192 + delta}`);
    if (!ok) assert.deepEqual(r.errors, ['bad_size']);
  }
});

test('validatePackage: materials 20 ok / 21 rejected; title 120 ok / 121 rejected', () => {
  const m20 = Array.from({ length: 20 }, (_, i) => `m${i}`);
  const m21 = Array.from({ length: 21 }, (_, i) => `m${i}`);
  assert.equal(validatePackage(validPkg({ materials: m20 })).ok, true);
  assert.deepEqual(validatePackage(validPkg({ materials: m21 })).errors, ['bad_materials']);
  assert.equal(validatePackage(validPkg({ title: 't'.repeat(120) })).ok, true);
  assert.deepEqual(validatePackage(validPkg({ title: 't'.repeat(121) })).errors, ['bad_title']);
});

test('validatePackage: BMP Unicode title length counts code points', () => {
  assert.equal([...'测'].length, 1);
  assert.equal(validatePackage(validPkg({ title: '测'.repeat(120) })).ok, true);
  assert.deepEqual(
    validatePackage(validPkg({ title: '测'.repeat(121) })).errors,
    ['bad_title'],
  );
});

test('validatePackage: astral title/brief/materials length uses code points', () => {
  // Correction: length used UTF-16 units, so 61 emoji (122 units) was rejected.
  // Code-point count: 61 emoji passes; 120 passes; 121 is rejected.
  const sixtyOne = '😀'.repeat(61);
  const oneTwenty = '😀'.repeat(120);
  const oneTwentyOne = '😀'.repeat(121);
  assert.equal(sixtyOne.length, 122);
  assert.equal([...sixtyOne].length, 61);
  assert.equal(validatePackage(validPkg({ title: sixtyOne })).ok, true);
  assert.equal([...oneTwenty].length, 120);
  assert.equal(validatePackage(validPkg({ title: oneTwenty })).ok, true);
  assert.equal([...oneTwentyOne].length, 121);
  assert.deepEqual(validatePackage(validPkg({ title: oneTwentyOne })).errors, ['bad_title']);
  assert.equal(validatePackage(validPkg({ brief: '😀'.repeat(1500) })).ok, true);
  assert.deepEqual(validatePackage(validPkg({ brief: '😀'.repeat(1501) })).errors, ['bad_brief']);
  assert.equal(validatePackage(validPkg({ materials: ['😀'.repeat(300)] })).ok, true);
  assert.deepEqual(
    validatePackage(validPkg({ materials: ['😀'.repeat(301)] })).errors,
    ['bad_materials'],
  );
});

test('validatePackage: negative depth/root/attempt rejected', () => {
  assert.deepEqual(validatePackage(validPkg({ depth: -1 })).errors, ['bad_depth']);
  assert.deepEqual(validatePackage(validPkg({ root: -1 })).errors, ['bad_root']);
  assert.deepEqual(validatePackage(validPkg({ attempt: -1 })).errors, ['bad_attempt']);
});

test('AMBIGUOUS: extra package fields are ignored when required fields are valid', () => {
  // AMBIGUOUS: spec lists the package shape; silent on unknown keys. Impl ignores them.
  // Size still counts the serialized extra keys.
  assert.deepEqual(
    validatePackage(validPkg({ pad: 'x', extraField: 1, note: true })),
    { ok: true, errors: [] },
  );
});

test('validatePackage: __proto__ own key does not pollute Object.prototype', () => {
  const raw = JSON.stringify(validPkg()).replace(/}$/, ',"__proto__":{"polluted":true}}');
  const pkg = JSON.parse(raw);
  assert.equal(Object.prototype.hasOwnProperty.call(pkg, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(pkg), Object.prototype);
  const before = Object.prototype.polluted;
  const r = validatePackage(pkg);
  assert.equal(Object.prototype.polluted, before);
  assert.equal(({}).polluted, undefined);
  // AMBIGUOUS: extra keys ignored, so a valid package with own __proto__ still ok.
  assert.deepEqual(r, { ok: true, errors: [] });
});

test('validatePackage: assigning __proto__ on the package object does not pollute globals', () => {
  const pkg = validPkg();
  pkg.__proto__ = { pollutedAssign: true };
  const r = validatePackage(pkg);
  assert.equal(Object.prototype.pollutedAssign, undefined);
  assert.equal(({}).pollutedAssign, undefined);
  assert.equal(r.ok, true);
});

// ---- 4. budgetCharge ----

test('budgetCharge: limit 0 / negative is bad_input and keeps used', () => {
  // Correction: limit<=0 used to return budget_limit.
  for (const kind of ['dispatch', 'retry', 'approve']) {
    assert.deepEqual(
      budgetCharge({ used: 0, limit: 0, kind }),
      { ok: false, used: 0, reason: 'bad_input' },
    );
    assert.deepEqual(
      budgetCharge({ used: 0, limit: -3, kind }),
      { ok: false, used: 0, reason: 'bad_input' },
    );
  }
});

test('budgetCharge: used float / limit float / illegal kind → bad_input', () => {
  assert.deepEqual(
    budgetCharge({ used: 1.5, limit: 10, kind: 'dispatch' }),
    { ok: false, used: 0, reason: 'bad_input' },
  );
  assert.deepEqual(
    budgetCharge({ used: 1, limit: 10.2, kind: 'retry' }),
    { ok: false, used: 1, reason: 'bad_input' },
  );
  for (const kind of ['pause', 'Dispatch', '', 'charge', null, 1]) {
    const used = 3;
    const r = budgetCharge({ used, limit: 10, kind });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad_input');
    assert.equal(r.used, used);
  }
});

test('budgetCharge: negative used is bad_input', () => {
  // Correction: negative used used to be incremented.
  assert.deepEqual(
    budgetCharge({ used: -1, limit: 10, kind: 'dispatch' }),
    { ok: false, used: -1, reason: 'bad_input' },
  );
  assert.deepEqual(
    budgetCharge({ used: -1, limit: 0, kind: 'retry' }),
    { ok: false, used: -1, reason: 'bad_input' },
  );
});

// ---- 5. determinism / freeze / 1000 legal-event walk ----

test('frozen inputs accepted and not mutated', () => {
  const pkg = deepFreeze(validPkg({ materials: ['a', 'b'] }));
  assert.equal(validatePackage(pkg).ok, true);

  const d = deepFreeze(okDecide({ rule: 'approve' }));
  assert.deepEqual(decideDispatch(d), { action: 'approve', reason: 'approval' });

  const t = deepFreeze({ state: 'planned', event: 'approve', now: NOW, extra: 1 });
  assert.deepEqual(transition(t), { state: 'approved', reason: 'ok' });

  const b = deepFreeze({ used: 0, limit: 1, kind: 'dispatch' });
  assert.deepEqual(budgetCharge(b), { ok: true, used: 1, reason: 'ok' });
});

test('1000 random legal event names keep state in the legal set', () => {
  let seed = 20261227;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };

  let state = 'planned';
  let paused = false;
  for (let i = 0; i < 1000; i++) {
    const event = EVENTS[Math.floor(rnd() * EVENTS.length)];
    const input = deepFreeze({ state, event, now: NOW + i, paused });
    const r = transition(input);
    assert.ok(LEGAL_STATES.has(r.state), `illegal ${r.state} after ${state}+${event}`);
    assert.equal(typeof r.reason, 'string');
    const again = transition({ state, event, now: NOW + i, paused });
    assert.deepEqual(again, r);
    if (r.reason === 'paused' || r.reason === 'paused_late') paused = true;
    else if (r.reason === 'resumed' || r.reason === 'ok' || r.reason === 'checks_failed') paused = false;
    state = r.state;
  }
});
