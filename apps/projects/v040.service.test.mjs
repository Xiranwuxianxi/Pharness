import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { service } from './service.mjs'
import { memoryBox } from './store.mjs'
import { createInteractiveBrowser } from './browser-act.mjs'

function makeEnv(t, extra = {}) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'pharness-v040-'))
  const projDir = join(root, 'workspace')
  mkdirSync(projDir, { recursive: true })
  const api = service(undefined, join(root, 'app.sqlite'), {
    botAuto: false,
    permanentAuto: false,
    modelProbe: false,
    noFetch: true,
    searchProvider: null,
    secrets: memoryBox(),
    memoryRoot: join(root, 'memory'),
    members: () => ({}),
    ...extra,
  })
  t.after(async () => {
    await api.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, projDir, api, call: (op, a = {}) => api.handle({ op, ...a }) }
}

test('v0.4.0 workbench search, create, rename, and delete RPCs run through service()', async t => {
  const { call, projDir } = makeEnv(t)
  writeFileSync(join(projDir, 'seed.js'), 'export const alpha = 42\n')
  await call('setPermission', { permission: 'full' })
  const project = await call('add', { path: projDir })

  const created = await call('wbCreate', { project, path: 'src/hello.ts', kind: 'file', content: 'export const alpha = 99\n' })
  assert.equal(created.ok, true)
  assert.equal(created.path, 'src/hello.ts')

  const hits = await call('wbSearch', { project, query: 'alpha' })
  assert.equal(hits.ok, true)
  assert.equal(hits.matches.length, 2)

  const renamed = await call('wbRename', { project, from: 'src/hello.ts', to: 'src/greet.ts' })
  assert.equal(renamed.ok, true)
  assert.equal(renamed.to, 'src/greet.ts')

  const deleted = await call('wbDelete', { project, path: 'src/greet.ts' })
  assert.equal(deleted.ok, true)
  assert.equal(deleted.deleted, 'src/greet.ts')
})

test('v0.4.0 IM loop routes, auto-execution, high-risk hold, and approval RPCs work end-to-end', async t => {
  const replies = []
  const { call } = makeEnv(t, {
    imRunTask: async task => 'Completed: ' + task.text,
    imSendReply: async req => { replies.push(req); return { ok: true } },
  })

  const { route } = await call('imRouteSet', {
    channelId: 'ops-1',
    mode: 'auto',
    agent: 'api-auto',
    replyWebhook: 'https://hooks.example.com/im/reply',
  })
  assert.equal(route.mode, 'auto')

  const safe = await call('imTaskIngest', {
    event: { channelId: 'ops-1', platform: 'slack', eventId: 'e-1', sender: 'u1', text: 'Check build status' },
  })
  assert.equal(safe.duplicated, false)
  for (let i = 0; i < 60; i++) {
    const { tasks } = await call('imTaskList', { channelId: 'ops-1' })
    if (tasks[0]?.status === 'done' && tasks[0]?.replyStatus === 'sent') break
    await new Promise(r => setTimeout(r, 10))
  }
  const afterSafe = (await call('imTaskList', { channelId: 'ops-1' })).tasks[0]
  assert.equal(afterSafe.status, 'done')
  assert.equal(afterSafe.replyStatus, 'sent')
  assert.equal(replies.length, 1)

  const risky = await call('imTaskIngest', {
    event: { channelId: 'ops-1', platform: 'slack', eventId: 'e-2', sender: 'u1', text: 'Please rm -rf /tmp/build' },
  })
  assert.equal(risky.task.status, 'needs_confirm')

  const approved = await call('imTaskApprove', { id: risky.task.id })
  assert.equal(approved.task.status, 'done')

  const acked = await call('imTaskAck', { id: risky.task.id })
  assert.equal(acked.task.status, 'acked')
})

test('v0.4.0 OAuth status, host outboundSend secret scrubbing, browserAct RPCs, and enterpriseStatus work', async t => {
  const pageState = {
    url: 'https://docs.example.com/form',
    title: 'Docs Search',
    text: 'Search documentation pages',
    elements: [
      { tag: 'input', type: 'search', name: 'q', label: 'Search query', value: '' },
      { tag: 'button', type: 'button', label: 'Filter', buttonText: 'Filter' },
    ],
  }
  const fakeDriver = {
    async navigate(url) { pageState.url = url },
    async evaluate(_fn, args) {
      if (args.op === 'inspect') return pageState
      if (args.op === 'snapshot') {
        return {
          ...pageState,
          scrollY: 0,
          viewportHeight: 800,
          pageHeight: 1600,
          elements: pageState.elements.map(e => ({ ...e, valuePreview: e.value || '' })),
        }
      }
      if (args.op === 'fill') { pageState.elements[args.index].value = args.value; return { ok: true } }
      if (args.op === 'click') { pageState.text = 'Filtered results'; return { ok: true } }
      return { ok: true }
    },
    async close() {},
  }
  const browserAct = createInteractiveBrowser({
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    driver: fakeDriver,
  })

  const { call } = makeEnv(t, {
    browserAct,
    runtimeSecrets: { extapi: 'supersecretvalue12345' },
    enterpriseHooks: { policyHook: () => 'needs_human' },
    fetch: async (url, init) => {
      return new Response('echo header=' + (init?.headers?.['x-api-key'] || '') + ' url=' + url, {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      })
    },
  })

  const ent = await call('enterpriseStatus')
  assert.equal(ent.active, true)

  const st = await call('oauthStatus', { slug: 'github' })
  assert.equal(st.configured, false)

  const out = await call('outboundSend', {
    url: 'https://api.example.com/v1/ping',
    headers: { 'x-api-key': '{{SECRET:extapi}}' },
    allowedSecrets: [{ name: 'extapi', origins: ['https://api.example.com'], header: 'x-api-key' }],
  })
  assert.equal(out.status, 200)
  assert.equal(out.bodyText.includes('supersecretvalue12345'), false)
  assert.equal(out.bodyText.includes('[REDACTED]'), true)

  const snap = await call('browserSnapshot', { url: 'https://docs.example.com/form' })
  assert.equal(snap.elements.length, 2)
  const filled = await call('browserFill', { ref: 'e1', value: 'pharness', snapshotId: snap.snapshotId })
  assert.equal(filled.ok, true)
  const clicked = await call('browserClick', { ref: 'e2', snapshotId: filled.snapshot.snapshotId })
  assert.equal(clicked.ok, true)
  assert.equal(clicked.snapshot.text, 'Filtered results')
})
