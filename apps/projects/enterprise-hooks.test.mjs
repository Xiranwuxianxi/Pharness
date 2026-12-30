import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEnterpriseHooks} from './enterprise-hooks.mjs';
import {redact} from './evidence.mjs';

test('unconfigured hooks are inactive and add no work', () => {
  const hooks = createEnterpriseHooks();
  assert.equal(hooks.isActive(), false);
  const base = {chat: 'c1'};
  assert.equal(hooks.enrichContext(base), base);
  assert.equal(hooks.evaluatePolicy({kind: 'codex', policy: 'read', baseDecision: 'allow'}), 'allow');
  assert.equal(hooks.recordAudit({action: 'read'}), false);
});

test('isActive is true when any single hook is configured', () => {
  assert.equal(createEnterpriseHooks({contextProvider: () => ({})}).isActive(), true);
  assert.equal(createEnterpriseHooks({policyHook: () => 'deny'}).isActive(), true);
  assert.equal(createEnterpriseHooks({auditSink: () => {}}).isActive(), true);
});

test('enrichContext merges only validated tenant, actor and workspace ids', () => {
  const hooks = createEnterpriseHooks({
    contextProvider: () => ({
      tenantId: 'acme.prod',
      actorId: 'user:42',
      workspaceId: 'ws-9',
      extra: 'drop-me'
    })
  });
  const base = {chat: 'c1'};
  const out = hooks.enrichContext(base);
  assert.notEqual(out, base);
  assert.deepEqual(out, {chat: 'c1', tenantId: 'acme.prod', actorId: 'user:42', workspaceId: 'ws-9'});
  assert.deepEqual(base, {chat: 'c1'});
});

test('enrichContext drops invalid and secret-looking identity values', () => {
  const hooks = createEnterpriseHooks({
    contextProvider: () => ({
      tenantId: 'bad id',
      actorId: 'sk-abcdefghijklmnopqrstuvwxyz',
      workspaceId: 'token',
      password: 'nope'
    })
  });
  assert.deepEqual(hooks.enrichContext({ok: true}), {ok: true});
  const long = createEnterpriseHooks({contextProvider: () => ({tenantId: 'a'.repeat(65), actorId: '', workspaceId: 'ok_1'})});
  assert.deepEqual(long.enrichContext({}), {workspaceId: 'ok_1'});
});

test('enrichContext survives a throwing or non-object provider', () => {
  const boom = createEnterpriseHooks({contextProvider: () => { throw Error('nope'); }});
  assert.deepEqual(boom.enrichContext({a: 1}), {a: 1});
  const bad = createEnterpriseHooks({contextProvider: () => 'tenant'});
  assert.deepEqual(bad.enrichContext({a: 1}), {a: 1});
});

test('evaluatePolicy returns the base decision when no policy hook is set', () => {
  const hooks = createEnterpriseHooks();
  for (const decision of ['allow', 'needs_human', 'unsupported', 'deny']) {
    assert.equal(hooks.evaluatePolicy({kind: 'http', policy: 'read', baseDecision: decision}), decision);
  }
  assert.throws(() => hooks.evaluatePolicy({baseDecision: 'maybe'}), e => e.code === 'bad_args');
});

test('evaluatePolicy lets a hook tighten allow to needs_human or deny', () => {
  const tighter = createEnterpriseHooks({
    policyHook: ({toolName, attended}) => toolName === 'write' || !attended ? 'deny' : 'needs_human'
  });
  assert.equal(tighter.evaluatePolicy({kind: 'codex', policy: 'copy_edit', toolName: 'read', attended: true, baseDecision: 'allow'}), 'needs_human');
  assert.equal(tighter.evaluatePolicy({kind: 'codex', policy: 'copy_edit', toolName: 'write', attended: true, baseDecision: 'allow'}), 'deny');
  const toDeny = createEnterpriseHooks({policyHook: () => 'deny'});
  assert.equal(toDeny.evaluatePolicy({kind: 'claude', policy: 'read', baseDecision: 'needs_human'}), 'deny');
});

test('evaluatePolicy never lets a hook weaken deny, unsupported or needs_human', () => {
  const weaken = createEnterpriseHooks({policyHook: () => 'allow'});
  assert.equal(weaken.evaluatePolicy({kind: 'cli', policy: 'read', baseDecision: 'deny'}), 'deny');
  assert.equal(weaken.evaluatePolicy({kind: 'cli', policy: 'copy_edit', baseDecision: 'unsupported'}), 'unsupported');
  assert.equal(weaken.evaluatePolicy({kind: 'acp', policy: 'read', attended: false, baseDecision: 'needs_human'}), 'needs_human');
  const half = createEnterpriseHooks({policyHook: () => 'needs_human'});
  assert.equal(half.evaluatePolicy({kind: 'cli', policy: 'read', baseDecision: 'deny'}), 'deny');
  assert.equal(half.evaluatePolicy({kind: 'cli', policy: 'copy_edit', baseDecision: 'unsupported'}), 'unsupported');
});

test('evaluatePolicy keeps the base decision when the hook throws or returns junk', () => {
  const boom = createEnterpriseHooks({policyHook: () => { throw Error('bad'); }});
  assert.equal(boom.evaluatePolicy({kind: 'codex', policy: 'read', baseDecision: 'allow'}), 'allow');
  const junk = createEnterpriseHooks({policyHook: () => 'permit'});
  assert.equal(junk.evaluatePolicy({kind: 'codex', policy: 'read', baseDecision: 'needs_human'}), 'needs_human');
});

test('recordAudit is a no-op without a sink and redacts secrets when configured', () => {
  assert.equal(createEnterpriseHooks().recordAudit({note: 'password=hunter2'}), false);
  const seen = [];
  const hooks = createEnterpriseHooks({
    contextProvider: () => ({tenantId: 't1', actorId: 'a1', workspaceId: 'w1'}),
    auditSink: entry => { seen.push(entry); }
  });
  assert.equal(hooks.recordAudit({action: 'save', note: 'password=hunter2', tokenLine: 'api_key=abcd'}), true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].action, 'save');
  assert.equal(seen[0].note, redact('password=hunter2'));
  assert.equal(seen[0].tokenLine, redact('api_key=abcd'));
  assert.deepEqual(seen[0].context, {tenantId: 't1', actorId: 'a1', workspaceId: 'w1'});
  assert.equal(JSON.stringify(seen[0]).includes('hunter2'), false);
});

test('recordAudit swallows sink throws and rejected promises', async () => {
  const throwing = createEnterpriseHooks({auditSink: () => { throw Error('disk'); }});
  assert.equal(throwing.recordAudit({action: 'x'}), false);
  let rejected = false;
  const asyncSink = createEnterpriseHooks({
    auditSink: () => Promise.reject(Error('later')).catch(err => { rejected = true; throw err; })
  });
  assert.equal(asyncSink.recordAudit({action: 'y'}), true);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(rejected, true);
});
