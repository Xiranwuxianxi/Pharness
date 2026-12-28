import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePackage,
  decideDispatch,
  transition,
  budgetCharge,
} from './dispatch.mjs';

const NOW = 1700000000000;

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

const LEGAL_STATES = new Set([
  'planned', 'approved', 'dispatched', 'collecting',
  'verified', 'needs_you', 'done', 'canceled',
]);

// ---- validatePackage ----

test('validatePackage: legal package ok', () => {
  const r = validatePackage(validPkg());
  assert.deepEqual(r, { ok: true, errors: [] });
  assert.equal(validatePackage(validPkg({ title: 'x'.repeat(120), brief: '', materials: [], depth: 2 })).ok, true);
  assert.equal(validatePackage(validPkg({ brief: 'b'.repeat(1500), scene: 'ask', isolation: 'full' })).ok, true);
  // Code-point length: 61 emoji is 61 code points (122 UTF-16 units) and must pass ≤120.
  assert.equal(validatePackage(validPkg({ title: '😀'.repeat(61) })).ok, true);
  assert.equal(validatePackage(validPkg({ title: '😀'.repeat(120) })).ok, true);
  assert.deepEqual(validatePackage(validPkg({ title: '😀'.repeat(121) })).errors, ['bad_title']);
  assert.equal(validatePackage(validPkg({ brief: '😀'.repeat(1500) })).ok, true);
  assert.deepEqual(validatePackage(validPkg({ brief: '😀'.repeat(1501) })).errors, ['bad_brief']);
  assert.equal(validatePackage(validPkg({ materials: ['😀'.repeat(300)] })).ok, true);
  assert.deepEqual(validatePackage(validPkg({ materials: ['😀'.repeat(301)] })).errors, ['bad_materials']);
  assert.equal(validatePackage(validPkg({ scene: 'check', isolation: 'neutral', depth: 1 })).ok, true);
  assert.equal(validatePackage(validPkg({ scene: 'plan' })).ok, true);
  assert.equal(validatePackage(validPkg({ scene: 'review' })).ok, true);
});

test('validatePackage: bad_package for non-object', () => {
  for (const bad of [null, undefined, 1, 'x', true, [], [{ title: 'a' }]]) {
    assert.deepEqual(validatePackage(bad), { ok: false, errors: ['bad_package'] });
  }
});

test('validatePackage: each field error code', () => {
  assert.deepEqual(validatePackage(validPkg({ title: '' })).errors, ['bad_title']);
  assert.deepEqual(validatePackage(validPkg({ title: 't'.repeat(121) })).errors, ['bad_title']);
  assert.deepEqual(validatePackage(validPkg({ title: 1 })).errors, ['bad_title']);
  assert.deepEqual(validatePackage(validPkg({ brief: 'b'.repeat(1501) })).errors, ['bad_brief']);
  assert.deepEqual(validatePackage(validPkg({ brief: null })).errors, ['bad_brief']);
  assert.deepEqual(validatePackage(validPkg({ scene: 'chat' })).errors, ['bad_scene']);
  assert.deepEqual(validatePackage(validPkg({ isolation: 'sandbox' })).errors, ['bad_isolation']);
  assert.deepEqual(validatePackage(validPkg({ materials: 'x' })).errors, ['bad_materials']);
  assert.deepEqual(validatePackage(validPkg({ materials: [1] })).errors, ['bad_materials']);
  assert.deepEqual(validatePackage(validPkg({ materials: ['m'.repeat(301)] })).errors, ['bad_materials']);
  assert.deepEqual(validatePackage(validPkg({ depth: 3 })).errors, ['bad_depth']);
  assert.deepEqual(validatePackage(validPkg({ depth: -1 })).errors, ['bad_depth']);
  assert.deepEqual(validatePackage(validPkg({ depth: 1.5 })).errors, ['bad_depth']);
  assert.deepEqual(validatePackage(validPkg({ root: 0 })).errors, ['bad_root']);
  assert.deepEqual(validatePackage(validPkg({ root: -2 })).errors, ['bad_root']);
  assert.deepEqual(validatePackage(validPkg({ attempt: 0 })).errors, ['bad_attempt']);
  assert.deepEqual(validatePackage(validPkg({ attempt: -1 })).errors, ['bad_attempt']);
  assert.deepEqual(validatePackage(validPkg({ attempt: 1.2 })).errors, ['bad_attempt']);
  assert.deepEqual(validatePackage(validPkg({ root: -1 })).errors, ['bad_root']);
});

test('validatePackage: materials over 20 rejected', () => {
  const materials = Array.from({ length: 21 }, (_, i) => `m${i}`);
  assert.deepEqual(validatePackage(validPkg({ materials })).errors, ['bad_materials']);
  const ok20 = Array.from({ length: 20 }, (_, i) => `m${i}`);
  assert.equal(validatePackage(validPkg({ materials: ok20 })).ok, true);
  const item300 = ['x'.repeat(300)];
  assert.equal(validatePackage(validPkg({ materials: item300 })).ok, true);
});

test('validatePackage: errors collected in spec order', () => {
  const r = validatePackage({});
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors, [
    'bad_title', 'bad_brief', 'bad_scene', 'bad_isolation',
    'bad_materials', 'bad_depth', 'bad_root', 'bad_attempt',
  ]);
});

test('validatePackage: 8KB boundary', () => {
  const base = validPkg({ brief: '' });
  const overhead = JSON.stringify({ ...base, pad: '' }).length;
  const padLen = 8192 - overhead;
  assert.ok(padLen > 0);
  const at = { ...base, pad: 'p'.repeat(padLen) };
  assert.equal(JSON.stringify(at).length, 8192);
  assert.deepEqual(validatePackage(at), { ok: true, errors: [] });

  const over = { ...base, pad: 'p'.repeat(padLen + 1) };
  assert.equal(JSON.stringify(over).length, 8193);
  assert.deepEqual(validatePackage(over), { ok: false, errors: ['bad_size'] });
});

test('validatePackage: stringify throw counts as bad_size', () => {
  const pkg = validPkg();
  pkg.self = pkg;
  const r = validatePackage(pkg);
  assert.equal(r.ok, false);
  assert.ok(r.errors.includes('bad_size'));
});

// ---- decideDispatch ----

test('decideDispatch: full decision paths', () => {
  assert.deepEqual(decideDispatch(okDecide()), { action: 'auto', reason: 'ok' });
  assert.deepEqual(decideDispatch(okDecide({ rule: 'approve' })), { action: 'approve', reason: 'approval' });
  assert.deepEqual(decideDispatch(okDecide({ rule: 'deny' })), { action: 'deny', reason: 'deny' });
  assert.deepEqual(decideDispatch(okDecide({ paused: true })), { action: 'hold', reason: 'paused' });
  assert.deepEqual(decideDispatch(okDecide({ depth: 2 })), { action: 'hold', reason: 'depth_limit' });
  assert.deepEqual(decideDispatch(okDecide({ budgetUsed: 10 })), { action: 'hold', reason: 'budget_limit' });
  assert.deepEqual(decideDispatch(okDecide({ memberEligible: false })), { action: 'hold', reason: 'no_member' });
  assert.deepEqual(
    decideDispatch(okDecide({ needNeutral: true, neutralVerified: false })),
    { action: 'hold', reason: 'neutral_unverified' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ needNeutral: true, neutralVerified: true })),
    { action: 'auto', reason: 'ok' },
  );
});

test('decideDispatch: defaults maxDepth=2 budgetLimit=10', () => {
  assert.deepEqual(decideDispatch(okDecide({ depth: 1 })), { action: 'auto', reason: 'ok' });
  assert.deepEqual(decideDispatch(okDecide({ depth: 2 })), { action: 'hold', reason: 'depth_limit' });
  assert.deepEqual(decideDispatch(okDecide({ budgetUsed: 9 })), { action: 'auto', reason: 'ok' });
  assert.deepEqual(decideDispatch(okDecide({ budgetUsed: 10 })), { action: 'hold', reason: 'budget_limit' });
  assert.deepEqual(
    decideDispatch(okDecide({ maxDepth: 3, depth: 2 })),
    { action: 'auto', reason: 'ok' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ budgetLimit: 3, budgetUsed: 3 })),
    { action: 'hold', reason: 'budget_limit' },
  );
});

test('decideDispatch: paused beats deny; depth beats budget; neutral beats approve', () => {
  assert.deepEqual(
    decideDispatch(okDecide({ paused: true, rule: 'deny' })),
    { action: 'hold', reason: 'paused' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({ depth: 2, budgetUsed: 10 })),
    { action: 'hold', reason: 'depth_limit' },
  );
  assert.deepEqual(
    decideDispatch(okDecide({
      rule: 'approve', needNeutral: true, neutralVerified: false,
    })),
    { action: 'hold', reason: 'neutral_unverified' },
  );
});

test('decideDispatch: bad_input', () => {
  for (const bad of [null, undefined, 1, 'x', []]) {
    assert.deepEqual(decideDispatch(bad), { action: 'hold', reason: 'bad_input' });
  }
  assert.deepEqual(decideDispatch(okDecide({ rule: 'maybe' })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ paused: 1 })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ depth: 1.5 })), { action: 'hold', reason: 'bad_input' });
  // Negative depth/budgetUsed/budgetLimit are bad_input (was previously treated as a legal integer).
  assert.deepEqual(decideDispatch(okDecide({ depth: -1 })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ budgetUsed: -1 })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ budgetLimit: -1 })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ budgetUsed: '0' })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ budgetLimit: 10.2 })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ memberEligible: 'yes' })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ needNeutral: 0 })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ neutralVerified: null })), { action: 'hold', reason: 'bad_input' });
  assert.deepEqual(decideDispatch(okDecide({ maxDepth: 2.5 })), { action: 'hold', reason: 'bad_input' });
  const missing = okDecide();
  delete missing.rule;
  assert.deepEqual(decideDispatch(missing), { action: 'hold', reason: 'bad_input' });
});

// ---- transition ----

test('transition: happy-path table', () => {
  assert.deepEqual(transition({ state: 'planned', event: 'approve', now: NOW }), { state: 'approved', reason: 'ok' });
  assert.deepEqual(transition({ state: 'planned', event: 'auto', now: NOW }), { state: 'dispatched', reason: 'ok' });
  assert.deepEqual(transition({ state: 'approved', event: 'dispatch', now: NOW }), { state: 'dispatched', reason: 'ok' });
  assert.deepEqual(transition({ state: 'dispatched', event: 'result', now: NOW }), { state: 'collecting', reason: 'ok' });
  assert.deepEqual(transition({ state: 'collecting', event: 'checks_pass', now: NOW }), { state: 'verified', reason: 'ok' });
  assert.deepEqual(
    transition({ state: 'collecting', event: 'checks_fail', now: NOW }),
    { state: 'needs_you', reason: 'checks_failed' },
  );
  assert.deepEqual(transition({ state: 'verified', event: 'accept', now: NOW }), { state: 'done', reason: 'ok' });
  assert.deepEqual(transition({ state: 'verified', event: 'reject', now: NOW }), { state: 'needs_you', reason: 'ok' });
  assert.deepEqual(transition({ state: 'needs_you', event: 'answer', now: NOW }), { state: 'approved', reason: 'ok' });
  assert.deepEqual(transition({ state: 'needs_you', event: 'close', now: NOW }), { state: 'canceled', reason: 'ok' });
  assert.deepEqual(transition({ state: 'planned', event: 'close', now: NOW }), { state: 'canceled', reason: 'ok' });
  assert.deepEqual(transition({ state: 'approved', event: 'close', now: NOW }), { state: 'canceled', reason: 'ok' });
});

test('transition: illegal combinations stay put', () => {
  const cases = [
    ['planned', 'dispatch'],
    ['planned', 'result'],
    ['approved', 'approve'],
    ['approved', 'auto'],
    ['approved', 'result'],
    ['dispatched', 'approve'],
    ['dispatched', 'checks_pass'],
    ['collecting', 'result'],
    ['collecting', 'dispatch'],
    ['verified', 'dispatch'],
    ['needs_you', 'dispatch'],
    ['needs_you', 'result'],
    ['dispatched', 'close'],
    ['collecting', 'close'],
    ['verified', 'close'],
  ];
  for (const [state, event] of cases) {
    assert.deepEqual(transition({ state, event, now: NOW }), { state, reason: 'bad_transition' });
  }
});

test('transition: now must be integer > 0', () => {
  for (const now of [undefined, 0, -1, 1.5, '1', NaN, Infinity, null]) {
    assert.deepEqual(
      transition({ state: 'planned', event: 'approve', now }),
      { state: 'planned', reason: 'bad_input' },
    );
  }
  assert.deepEqual(transition(null), { state: undefined, reason: 'bad_input' });
});

test('transition: pause from any non-terminal sets paused', () => {
  for (const state of ['planned', 'approved', 'dispatched', 'collecting', 'verified', 'needs_you']) {
    assert.deepEqual(
      transition({ state, event: 'pause', now: NOW }),
      { state: 'needs_you', reason: 'paused', paused: true },
    );
  }
});

test('transition: paused=true discards every event except resume', () => {
  const paused = transition({ state: 'dispatched', event: 'pause', now: NOW });
  assert.equal(paused.paused, true);
  // Unified late-discard: no longer limited to result/checks_*; answer is also dropped.
  for (const event of [
    'approve', 'auto', 'dispatch', 'result', 'checks_pass', 'checks_fail',
    'accept', 'reject', 'answer', 'close', 'pause',
  ]) {
    assert.deepEqual(
      transition({ state: paused.state, event, now: NOW + 1, paused: true }),
      { state: 'needs_you', reason: 'paused_late', paused: true },
      `paused + ${event}`,
    );
  }
  assert.deepEqual(
    transition({ state: paused.state, event: 'resume', now: NOW + 2, paused: true }),
    { state: 'needs_you', reason: 'resumed', paused: false },
  );
  // Without the paused flag, needs_you + result is an illegal combo.
  assert.deepEqual(
    transition({ state: 'needs_you', event: 'result', now: NOW }),
    { state: 'needs_you', reason: 'bad_transition' },
  );
});

test('transition: resume only legal when paused=true', () => {
  for (const state of ['planned', 'approved', 'dispatched', 'collecting', 'verified', 'needs_you', 'done', 'canceled']) {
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

test('transition: paused full event matrix', () => {
  const states = [
    'planned', 'approved', 'dispatched', 'collecting',
    'verified', 'needs_you', 'done', 'canceled',
  ];
  const events = [
    'approve', 'auto', 'dispatch', 'result', 'checks_pass', 'checks_fail',
    'accept', 'reject', 'answer', 'close', 'pause', 'resume',
  ];
  for (const state of states) {
    for (const event of events) {
      const expected = event === 'resume'
        ? { state, reason: 'resumed', paused: false }
        : { state, reason: 'paused_late', paused: true };
      assert.deepEqual(
        transition({ state, event, now: NOW, paused: true }),
        expected,
        `${state} + ${event} while paused`,
      );
    }
  }
});

test('transition: terminal states irreversible, pause also rejected', () => {
  for (const state of ['done', 'canceled']) {
    for (const event of ['approve', 'auto', 'dispatch', 'result', 'checks_pass', 'checks_fail', 'accept', 'reject', 'answer', 'close', 'pause']) {
      assert.deepEqual(
        transition({ state, event, now: NOW }),
        { state, reason: 'bad_transition' },
      );
    }
  }
});

test('transition: single-flight rejects second dispatch', () => {
  assert.deepEqual(
    transition({ state: 'dispatched', event: 'dispatch', now: NOW }),
    { state: 'dispatched', reason: 'bad_transition' },
  );
  assert.deepEqual(
    transition({ state: 'collecting', event: 'dispatch', now: NOW }),
    { state: 'collecting', reason: 'bad_transition' },
  );
});

// ---- budgetCharge ----

test('budgetCharge: dispatch/retry/approve all count', () => {
  for (const kind of ['dispatch', 'retry', 'approve']) {
    assert.deepEqual(budgetCharge({ used: 0, limit: 10, kind }), { ok: true, used: 1, reason: 'ok' });
  }
});

test('budgetCharge: at cap rejected, used unchanged', () => {
  assert.deepEqual(
    budgetCharge({ used: 10, limit: 10, kind: 'dispatch' }),
    { ok: false, used: 10, reason: 'budget_limit' },
  );
  assert.deepEqual(
    budgetCharge({ used: 9, limit: 10, kind: 'retry' }),
    { ok: true, used: 10, reason: 'ok' },
  );
});

test('budgetCharge: continue/retry does not reset', () => {
  let used = 0;
  const limit = 10;
  for (const kind of ['dispatch', 'approve', 'retry', 'dispatch', 'retry']) {
    const r = budgetCharge({ used, limit, kind });
    assert.equal(r.ok, true);
    assert.equal(r.used, used + 1);
    used = r.used;
  }
  assert.equal(used, 5);
  const again = budgetCharge({ used, limit, kind: 'retry' });
  assert.deepEqual(again, { ok: true, used: 6, reason: 'ok' });
});

test('budgetCharge: bad_input', () => {
  assert.deepEqual(budgetCharge(null), { ok: false, used: 0, reason: 'bad_input' });
  assert.deepEqual(budgetCharge({ used: 0, limit: 10, kind: 'pause' }), { ok: false, used: 0, reason: 'bad_input' });
  assert.deepEqual(budgetCharge({ used: 1.5, limit: 10, kind: 'dispatch' }), { ok: false, used: 0, reason: 'bad_input' });
  assert.deepEqual(budgetCharge({ used: 1, limit: '10', kind: 'dispatch' }), { ok: false, used: 1, reason: 'bad_input' });
  // used < 0 or limit <= 0 is bad_input (was previously charged / budget_limit).
  assert.deepEqual(budgetCharge({ used: -1, limit: 10, kind: 'dispatch' }), { ok: false, used: -1, reason: 'bad_input' });
  assert.deepEqual(budgetCharge({ used: 0, limit: 0, kind: 'dispatch' }), { ok: false, used: 0, reason: 'bad_input' });
  assert.deepEqual(budgetCharge({ used: 0, limit: -1, kind: 'retry' }), { ok: false, used: 0, reason: 'bad_input' });
});

// ---- purity / determinism / random walk ----

test('same inputs yield same outputs', () => {
  const pkg = validPkg();
  assert.deepEqual(validatePackage(pkg), validatePackage(pkg));
  const d = okDecide({ rule: 'approve' });
  assert.deepEqual(decideDispatch(d), decideDispatch(d));
  const t = { state: 'planned', event: 'auto', now: NOW };
  assert.deepEqual(transition(t), transition(t));
  const b = { used: 3, limit: 10, kind: 'retry' };
  assert.deepEqual(budgetCharge(b), budgetCharge(b));
});

test('non-frozen inputs are not mutated', () => {
  const pkg = validPkg({ materials: ['a', 'b'] });
  const pkgSnap = clone(pkg);
  validatePackage(pkg);
  assert.deepEqual(pkg, pkgSnap);

  const d = okDecide();
  const dSnap = clone(d);
  decideDispatch(d);
  assert.deepEqual(d, dSnap);

  const t = { state: 'planned', event: 'approve', now: NOW };
  const tSnap = clone(t);
  transition(t);
  assert.deepEqual(t, tSnap);

  const b = { used: 2, limit: 10, kind: 'approve' };
  const bSnap = clone(b);
  budgetCharge(b);
  assert.deepEqual(b, bSnap);
});

test('frozen inputs accepted', () => {
  const pkg = deepFreeze(validPkg());
  assert.equal(validatePackage(pkg).ok, true);
  assert.equal(decideDispatch(deepFreeze(okDecide())).action, 'auto');
  assert.equal(transition(deepFreeze({ state: 'planned', event: 'approve', now: NOW })).state, 'approved');
  assert.equal(budgetCharge(deepFreeze({ used: 0, limit: 1, kind: 'dispatch' })).used, 1);
});

test('1000 random events keep state legal', () => {
  const events = [
    'approve', 'auto', 'dispatch', 'result', 'checks_pass', 'checks_fail',
    'accept', 'reject', 'answer', 'close', 'pause', 'resume', 'noop',
  ];
  let seed = 20261227;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };

  let state = 'planned';
  let paused = false;
  for (let i = 0; i < 1000; i++) {
    const event = events[Math.floor(rnd() * events.length)];
    const input = { state, event, now: NOW + i, paused };
    const snap = clone(input);
    const r = transition(input);
    assert.deepEqual(input, snap);
    assert.ok(LEGAL_STATES.has(r.state), `illegal state ${r.state} after ${event} from ${state}`);
    assert.equal(typeof r.reason, 'string');
    if (r.reason === 'paused') {
      assert.equal(r.paused, true);
      paused = true;
    } else if (r.reason === 'paused_late') {
      assert.equal(r.state, state);
      assert.equal(r.paused, true);
      paused = true;
    } else if (r.reason === 'resumed') {
      assert.equal(r.state, state);
      assert.equal(r.paused, false);
      paused = false;
    } else if (r.reason === 'ok' || r.reason === 'checks_failed') {
      paused = false;
    }
    state = r.state;
    const again = transition({ state: snap.state, event: snap.event, now: snap.now, paused: snap.paused });
    assert.deepEqual(again, r);
  }
});
