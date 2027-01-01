import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {DICT, setLangValue, t} from './public/i18n.js'

const source = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8')
// 更新相关的常量与状态、设置区与横幅、轮询，以及「更新并重新打开」这段点击处理，都取自真实源码。
const consts = source.slice(source.indexOf('const UPDATE_POLL_MS='), source.indexOf('const statusLabels='))
const block = source.slice(source.indexOf('function updateReleaseLink(u){'), source.indexOf('// ===== 已归档对话'))
const quitCase = source.slice(source.indexOf("case 'updateQuit':{"), source.indexOf("case 'chatPerm':"))

const escape = v => String(v ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]))
const RELEASE = 'https://github.com/Xiranwuxianxi/Pharness/releases'
const base = {supported: true, installMode: 'exit', enabled: true, phase: 'idle', current: '0.1.0', latest: null,
  lastChecked: 0, skipped: null, approved: null, error: null, lastInstalled: null, progress: null, busy: false}
const ready = patch => ({...base, phase: 'ready', lastChecked: 1000,
  latest: {version: '0.2.0', notes: 'Notes', releaseUrl: RELEASE + '/tag/v0.2.0'}, ...patch})

// 在一个沙箱里跑真实源码：document、计时器、rpc 和 window.__TAURI__ 都换成可控的假实现。
function harness({status = () => base, desktop = true, inApp = true, visible = true, tauri = true} = {}) {
  const timers = new Map(), calls = [], invokes = []
  let timerId = 0
  // 数的是页面真正被改写的次数。
  const renders = {banner: 0, section: 0}
  const painted = name => { const el = {_html: undefined}; let html = ''; Object.defineProperty(el, 'innerHTML', {get: () => html, set(v) { html = v; renders[name]++ }, enumerable: true}); return el }
  const nodes = {
    'settings': {open: true},
    'update-section': painted('section'),
    'update-banner': Object.assign(painted('banner'), {hidden: true}),
  }
  const document = {visibilityState: visible ? 'visible' : 'hidden', getElementById: id => nodes[id]}
  const window = tauri ? {__TAURI__: {core: {invoke: async (cmd, args) => { invokes.push([cmd, args]) }}}} : {}
  const sandbox = {
    t, escape, document, window, renders, calls,
    $: id => document.getElementById(id),
    formatBytes: n => n + ' B',
    fmt: ms => String(ms),
    desktop, inApp,
    async rpc(msg) { calls.push(structuredClone(msg)); return structuredClone(await status(msg)) },
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, {fn, ms}); return id },
    clearTimeout(id) { timers.delete(id) },
  }
  runInNewContext(`
   ${consts}
   ${block}
   async function runQuit(){switch('updateQuit'){${quitCase}}}
   globalThis.api={
    updateSectionHtml,updateBannerInfo,updateStatusText,renderUpdateBanner,renderUpdateSection,
    applyUpdateStatus,loadUpdateStatus,syncUpdatePolling,pollUpdateStatus,stopUpdatePolling,teardownUpdatePolling,runQuit,
    get state(){return updateState},set state(v){updateState=v},
    get checking(){return updateChecking},set checking(v){updateChecking=v},
    get quitting(){return updateQuitting},get polled(){return updatePolled},
    get bannerError(){return updateBannerError},get stopped(){return updateStopped},
    get timer(){return updatePollTimer},
   }
  `, sandbox)
  const api = sandbox.api
  return {
    api, renders, calls, invokes, nodes,
    section: () => nodes['update-section'].innerHTML,
    banner: () => nodes['update-banner'].innerHTML,
    pending: () => [...timers.values()],
    async fire() {
      const [id, timer] = [...timers][timers.size - 1]
      timers.delete(id)
      await timer.fn()
      await new Promise(resolve => setImmediate(resolve))
    },
  }
}

test('polling: one read about 20 s after startup, then every 60 s, faster while checking or downloading', async ctx => {
  ctx.after(() => setLangValue('en'))
  const h = harness({status: () => base})
  await h.api.loadUpdateStatus()
  assert.deepEqual(h.calls, [{op: 'updateStatus'}])
  assert.deepEqual(h.pending().map(x => x.ms), [20_000], 'first read after startup comes about 20 s later')
  await h.fire()
  assert.equal(h.calls.length, 2)
  assert.deepEqual(h.pending().map(x => x.ms), [60_000], 'steady state reads once a minute')
  // 正在检查或下载时沿用较快的间隔。
  for (const phase of ['checking', 'downloading']) {
    const busy = harness({status: () => ({...base, phase})})
    await busy.api.loadUpdateStatus()
    assert.deepEqual(busy.pending().map(x => x.ms), [5000], phase)
  }
  const manual = harness()
  manual.api.checking = true
  manual.api.syncUpdatePolling()
  assert.deepEqual(manual.pending().map(x => x.ms), [5000], 'a manual check keeps the fast interval')
  // 窗口隐藏时不排程；可见时照旧读取。
  const hidden = harness({visible: false})
  await hidden.api.loadUpdateStatus()
  assert.deepEqual(hidden.pending(), [])
  const shown = harness()
  shown.api.syncUpdatePolling()
  assert.equal(shown.pending().length, 1)
  shown.api.teardownUpdatePolling()
  assert.deepEqual(shown.pending(), [], 'pagehide stops the timer')
  // 旧的五分钟间隔已经不存在。
  assert.equal(source.includes('300_000'), false)
  assert.match(source, /if\(desktop&&!updateStopped\)loadUpdateStatus\(\)\.then\(syncUpdatePolling\)/, 'visible again reads the status')
  assert.match(source, /renderUpdateSection\(\)\s*\n\s*if\(desktop\)loadUpdateStatus\(\)/, 'opening settings reads the status once')
})

test('polling: an unchanged status is not repainted', async () => {
  const h = harness({status: () => ready()})
  await h.api.loadUpdateStatus()
  assert.deepEqual(h.renders, {banner: 1, section: 1}, 'the first status paints')
  await h.fire()
  assert.equal(h.calls.length, 2)
  assert.deepEqual(h.renders, {banner: 1, section: 1}, 'the same status again paints nothing')
  await h.api.loadUpdateStatus()
  assert.deepEqual(h.renders, {banner: 1, section: 1})
  // 结果变了才重绘。
  await h.api.applyUpdateStatus({...ready(), phase: 'idle', latest: null})
  assert.deepEqual(h.renders, {banner: 2, section: 2})
  // 提示条上的错误文字被清掉时也要补画一次。
  const failed = harness({tauri: false})
  failed.api.state = ready()
  await failed.api.runQuit()
  assert.ok(failed.banner().includes(escape(t('update.quitFailed'))))
  const before = {...failed.renders}
  await failed.api.applyUpdateStatus({...ready(), phase: 'idle', latest: null})
  assert.ok(failed.renders.banner > before.banner, 'clearing the error repaints')
})

test('update settings: hourly note, accurate wording with automatic updates off, and the not-checked-yet text', ctx => {
  ctx.after(() => setLangValue('en'))
  for (const [lang, hourly, off, idle, exitNote] of [
    ['zh', '每小时自动检查一次', '关闭后仍会检查，只是不自动下载。', '启动后会自动检查', '正常退出时自动安装，不会重新打开。'],
    ['en', 'Checks automatically every hour', 'Checks still run with this off; updates are not downloaded automatically.',
      'Checks automatically after startup', 'Installed automatically when you quit; the app will not reopen.'],
  ]) {
    setLangValue(lang)
    const on = harness()
    on.api.state = {...base, enabled: true}
    const html = on.api.updateSectionHtml()
    assert.ok(html.includes(escape(hourly)), lang + ': hourly note next to the switch')
    assert.ok(!html.includes(escape(off)), lang + ': no off note while automatic updates are on')
    assert.ok(html.includes(escape(idle)), lang + ': not checked yet says it checks by itself')
    const off2 = harness()
    off2.api.state = {...base, enabled: false}
    const offHtml = off2.api.updateSectionHtml()
    assert.ok(offHtml.includes(escape(hourly)) && offHtml.includes(escape(off)), lang + ': off still checks, only no download')
    assert.ok(/id="update-enabled"(?! checked)/.test(offHtml))
    const r = harness()
    r.api.state = ready()
    assert.ok(r.api.updateSectionHtml().includes(escape(exitNote)), lang + ': a normal quit installs without reopening')
    assert.ok(DICT.en['update.autoCheckNote'] && DICT.zh['update.autoCheckNote'] && DICT.en['update.autoOffNote'] && DICT.zh['update.autoOffNote'])
  }
})

test('update and reopen: quit_app asks for a relaunch and both button and banner say so', async ctx => {
  ctx.after(() => setLangValue('en'))
  for (const [lang, button, busy] of [
    ['zh', '更新并重新打开', '正在更新，装好后会自动重新打开…'],
    ['en', 'Update and reopen', 'Updating… it will reopen automatically when done.'],
  ]) {
    setLangValue(lang)
    const h = harness({status: () => ready()})
    h.api.state = ready()
    h.api.renderUpdateBanner(); h.api.renderUpdateSection()
    assert.ok(h.banner().includes(escape(button)) && h.section().includes(escape(button)), lang + ': button text')
    assert.ok(!h.banner().includes(escape(busy)))
    await h.api.runQuit()
    assert.equal(JSON.stringify(h.invokes), JSON.stringify([['quit_app', {relaunch: true}]]), lang + ': relaunch is requested')
    assert.equal(h.api.quitting, true)
    assert.ok(h.banner().includes(escape(busy)), lang + ': banner text after the click')
    assert.ok(h.section().includes(escape(busy)), lang + ': settings text after the click')
    assert.ok(/data-go="updateQuit"[^>]* disabled/.test(h.banner()), lang + ': the button is disabled meanwhile')
    // 点不动第二次。
    await h.api.runQuit()
    assert.equal(h.invokes.length, 1)
  }
  // 退出失败时恢复原状并说明。
  const broken = harness({tauri: false})
  broken.api.state = ready()
  await broken.api.runQuit()
  assert.equal(broken.api.quitting, false)
  assert.ok(broken.banner().includes(escape(t('update.quitFailed'))))
})

test('notInstalled: banner and settings explain it, link the release page and keep the update button usable', ctx => {
  ctx.after(() => setLangValue('en'))
  for (const [lang, text] of [
    ['zh', '上次没有装上新版本。可以再试一次，或下载安装包手动安装。'],
    ['en', 'The new version was not installed last time. You can try again, or download the installer and install it manually.'],
  ]) {
    setLangValue(lang)
    const link = '<a href="' + escape(RELEASE + '/tag/v0.2.0') + '" target="_blank" rel="noreferrer">'
    // 已下载好新版：横幅和设置区都说明，更新按钮照常可用。
    const h = harness()
    h.api.state = ready({notInstalled: true})
    h.api.renderUpdateBanner(); h.api.renderUpdateSection()
    assert.ok(h.banner().includes(escape(text)) && h.section().includes(escape(text)), lang + ': not installed text')
    assert.ok(h.banner().includes(link) && h.section().includes(link), lang + ': release page link')
    assert.ok(h.banner().includes('data-go="updateQuit"') && h.section().includes('data-go="updateQuit"'), lang + ': update button stays')
    assert.ok(!/data-go="updateQuit"[^>]* disabled/.test(h.banner()) && !/data-go="updateQuit"[^>]* disabled/.test(h.section()))
    // 没有新版信息时也照样提示。
    const bare = harness()
    bare.api.state = {...base, notInstalled: true}
    bare.api.renderUpdateBanner(); bare.api.renderUpdateSection()
    assert.ok(bare.banner().includes(escape(text)) && bare.section().includes(escape(text)), lang + ': shown without a version')
    const plain = '<a href="' + escape(RELEASE) + '" target="_blank" rel="noreferrer">'
    assert.ok(bare.banner().includes(plain) && bare.section().includes(plain), lang + ': link falls back to the release page')
    assert.ok(bare.banner().includes('data-go="updateNow"'), lang + ': update button stays')
    // 字段不存在按 false 处理。
    for (const missing of [{}, {notInstalled: false}, {notInstalled: 'yes'}, {notInstalled: null}]) {
      const m = harness()
      m.api.state = {...base, ...missing}
      m.api.renderUpdateBanner()
      assert.equal(m.banner(), '', lang + ': no notice without the flag ' + JSON.stringify(missing))
      assert.equal(m.api.updateBannerInfo(m.api.state), null)
    }
  }
})

test('the browser build without __TAURI__ still hides the in-app quit button and never throws', async ctx => {
  ctx.after(() => setLangValue('en'))
  const web = harness({inApp: false, tauri: false, status: () => ready()})
  web.api.state = ready()
  web.api.renderUpdateBanner()
  assert.ok(!web.banner().includes('data-go="updateQuit"'), 'no quit-and-update outside the app window')
  assert.ok(web.banner().includes('data-go="updateDismiss"'))
  await web.api.runQuit()
  assert.equal(web.api.quitting, false)
  assert.ok(web.banner().includes(escape(t('update.quitFailed'))))
  // 没有窗口（非桌面）时不显示任何更新界面。
  const none = harness({desktop: false, inApp: false, tauri: false})
  none.api.state = ready({notInstalled: true})
  assert.equal(none.api.updateBannerInfo(none.api.state), null)
  assert.equal(none.api.updateSectionHtml(), '')
  none.api.renderUpdateBanner()
  assert.equal(none.nodes['update-banner'].hidden, true)
})

test('update copy: both languages carry the new keys with matching placeholders', () => {
  const keys = ['update.autoCheckNote', 'update.autoOffNote', 'update.notInstalled', 'update.quitBtn', 'update.quittingBtn',
    'update.status.idle', 'update.readyExitNote']
  const varsOf = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
  for (const key of keys) {
    assert.ok(Object.hasOwn(DICT.en, key) && Object.hasOwn(DICT.zh, key), 'missing ' + key)
    assert.deepEqual(varsOf(DICT.en[key]), varsOf(DICT.zh[key]), key)
    assert.equal(/\p{Script=Han}/u.test(DICT.en[key]), false, key)
  }
  assert.equal(DICT.zh['update.quitBtn'], '更新并重新打开')
  assert.equal(DICT.en['update.quitBtn'], 'Update and reopen')
  assert.equal(DICT.zh['update.status.idle'], '启动后会自动检查')
})
