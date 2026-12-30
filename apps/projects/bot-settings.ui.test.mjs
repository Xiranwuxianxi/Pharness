import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  botActions, botPageHtml, botPageSchedulesHtml, botSettingsPaneHtml, botWorkItemsHtml,
} from './public/app.js'
import {LANGS, getLang, setLangValue, t} from './public/i18n.js'

const esc = s => String(s).replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]))

function fixtureBot(patch = {}) {
  return {
    id: 1, name: 'Daily', instructions: 'Keep it short', model: 'api-auto', paused: 0, workdir: 'D:\\work',
    role: 'Helper', memory: 'Old notes', rules: {'run.continue': 'allow'}, notify: {configured: false},
    schedules: [
      {id: 21, enabled: 1, gate: 'workdir_changed', label: 'Morning <plan>', description: 'weekdays 09:00', rule: 'weekdays 09:00', nextAt: 1000, timezone: 'Asia/Shanghai'},
    ],
    pendingLessons: [], templates: [], ...patch,
  }
}

function paneState(bot) {
  return {
    view: 'standalone', current: null, projects: [], settings: {lang: 'en', permission: 'ask'}, messages: [], summary: null, context: null,
    thread: {id: bot.id, title: 'Daily', kind: 'bot', archived: 0, draft: '', pin: 0, workdir: bot.workdir, access: {dir: bot.workdir, mode: 'ask', decision: 'allow'}},
    bot: {bot: bot.id, name: 'Daily', instructions: bot.instructions, model: bot.model, paused: 0, workdir: bot.workdir, role: bot.role, memory: bot.memory},
  }
}

function harness(bots, extra = {}) {
  const calls = [], told = []
  const rpc = async msg => {
    calls.push(msg)
    if (msg.op === 'botState') return {version: 1, bots}
    if (msg.op === 'botRuns') return {runs: []}
    if (msg.op === 'botItems') return {items: [], ...(extra.items || {})}
    if (msg.op === 'seats') return {members: []}
    if (msg.op === 'dispatch') return {items: []}
    if (msg.op === 'botItemCreate') return {item: {id: 12, ...msg}}
    if (msg.op === 'draft') return {ok: true}
    throw Error('unexpected ' + msg.op)
  }
  const ui = botActions({rpc, tell: m => told.push(m), ask: async () => true, dialog: () => null, refresh: async () => {}, pageBot: () => 1})
  return {ui, calls, told}
}

function fakeDocument(box) {
  const nodes = new Map([['draft', box], ['saving', {textContent: ''}], ['toast', {textContent: '', hidden: true}]])
  return {
    hidden: false, visibilityState: 'visible',
    getElementById: id => nodes.get(id) || null,
    querySelector: sel => sel === '[data-go=save]' ? {disabled: false} : null,
    querySelectorAll: () => [],
  }
}

test('Bot settings default shows basic, folder access and schedules; advanced fold keeps every original form', ctx => {
  ctx.after(() => setLangValue('en'))
  for (const {id} of LANGS) {
    setLangValue(id)
    const bot = fixtureBot()
    const html = botSettingsPaneHtml(paneState(bot), bot, {busy: new Set(), seats: {members: []}, agents: [], watch: null, report: null, history: {versions: []}})
    const basic = html.indexOf('class="bot-basic"')
    const access = html.indexOf('data-bot-access="1"')
    const sched = html.indexOf('data-bot-scheds="1"')
    const fold = html.indexOf('<details class="bot-fold" data-bot-details="set-more-1"')
    assert.ok(basic >= 0 && access > basic && sched > access && fold > sched, 'basic, access, schedules, then advanced')
    assert.equal(html.includes('data-bot-details="set-sched-'), false, 'schedules are not folded')
    assert.equal(html.includes('data-bot-details="set-memo-'), false, 'notes are not their own fold')
    assert.ok(html.slice(fold).startsWith('<details class="bot-fold" data-bot-details="set-more-1">'), 'advanced is closed by default')
    assert.equal(html.slice(fold, fold + 120).includes(' open'), false, 'advanced does not open without a breaker')
    const before = html.slice(0, fold), adv = html.slice(fold)
    assert.ok(before.includes('data-bot-sched-list') || before.includes('class="bot-sched-list"'))
    for (const marker of ['data-bot-form="memory"', 'data-bot-form="role"', 'data-bot-form="rules"', 'data-bot-form="notify"', 'data-bot-form="pageSchedule"', 'data-bot-report="1"', 'data-bot-watch="1"', 'data-bot-duty="1"', 'data-bot-seats']) {
      assert.ok(adv.includes(marker), 'advanced still contains ' + marker)
      assert.equal(before.includes(marker), false, 'default view does not show ' + marker)
    }
    assert.ok(adv.includes(esc(t('bot.memorySayHint'))), 'notes hint beside manual notes')
    assert.ok(adv.includes(esc(t('bot.advanced'))))
  }
})

test('schedule items keep three actions, gate moves into More, and the add form moves into advanced', ctx => {
  ctx.after(() => setLangValue('en'))
  for (const {id} of LANGS) {
    setLangValue(id)
    const bot = fixtureBot()
    const sched = botPageSchedulesHtml(bot)
    assert.ok(sched.includes('data-bot="schedToggle"') && sched.includes('data-bot="schedEdit"') && sched.includes('data-bot="schedRemove"'))
    const actionsStart = sched.indexOf('<div class="bot-sched-actions">')
    const actionsEnd = sched.indexOf('</div>', actionsStart)
    const actions = sched.slice(actionsStart, actionsEnd)
    assert.equal((actions.match(/<button/g) || []).length, 3, 'only three main buttons')
    assert.equal(actions.includes('schedGate'), false, 'gate is not a main action')
    const gatePos = sched.indexOf('data-bot="schedGate"')
    assert.ok(gatePos > actionsEnd, 'gate button is not one of the three main actions')
    const more = sched.indexOf('<details class="bot-sched-more"')
    assert.ok(more > actionsEnd && more < gatePos, 'gate lives inside the item details')
    assert.match(sched.slice(more), new RegExp('^<details class="bot-sched-more"[^>]*><summary>' + esc(t('bot.itemMore')) + '</summary>'))
    assert.ok(sched.includes(esc(t('bot.schedSayHint'))))
    assert.match(sched, /data-bot="sayInChat" data-bid="1" data-say="[^"]*"[^>]*>/)
    assert.ok(sched.includes('>' + esc(t('bot.sayInChat')) + '</button>'))
    assert.equal(sched.includes('data-bot-form="pageSchedule"'), false, 'no add form under the list')
    const pane = botSettingsPaneHtml(paneState(bot), bot, {busy: new Set(), seats: {members: []}})
    const advanced = pane.slice(pane.indexOf('data-bot-details="set-more-1"'))
    assert.ok(advanced.includes('data-bot-form="pageSchedule"'), 'add form lives in advanced')
  }
})

test('advanced shows a count badge for breaker or pending notes and opens only for a breaker', ctx => {
  ctx.after(() => setLangValue('en'))
  setLangValue('zh')
  const pendingOnly = fixtureBot({pendingLessons: [{id: 1, run: 5, data: {text: 'Prefer <tests>'}}]})
  const pendingHtml = botSettingsPaneHtml(paneState(pendingOnly), pendingOnly, {busy: new Set()})
  const pendingFold = pendingHtml.slice(pendingHtml.indexOf('data-bot-details="set-more-1"'))
  assert.match(pendingFold.slice(0, 200), /<b class="bot-count">1<\/b>/)
  assert.equal(pendingFold.slice(0, 120).includes(' open'), false, 'pending notes do not auto-open advanced')
  assert.ok(pendingFold.includes('Prefer &lt;tests&gt;'))

  const broken = fixtureBot({schedules: [{id: 21, enabled: 0, fails: 3, label: 'Broken', rule: 'daily 09:00'}], pendingLessons: [{id: 2, run: 6, data: {text: 'Note'}}]})
  const brokenHtml = botSettingsPaneHtml(paneState(broken), broken, {busy: new Set()})
  const brokenFold = brokenHtml.slice(brokenHtml.indexOf('data-bot-details="set-more-1"'))
  assert.match(brokenFold.slice(0, 160), /data-bot-details="set-more-1" open>/)
  assert.match(brokenFold.slice(0, 220), /<b class="bot-count">2<\/b>/)
  const sched = botPageSchedulesHtml(broken)
  assert.ok(sched.includes(esc(t('bot.breakerHelp'))))
  assert.ok(sched.includes(esc(t('bot.breakerTag'))))
})

test('say-in-chat switches to chat, appends to an existing draft, focuses it and never sends', async ctx => {
  ctx.after(() => { if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc; setLangValue('en') })
  setLangValue('zh')
  const prevDoc = globalThis.document
  const box = {value: '已经写的草稿', focused: false, selectionStart: 0, selectionEnd: 0, focus() { this.focused = true }}
  globalThis.document = fakeDocument(box)
  const bot = fixtureBot()
  const h = harness([bot])
  await h.ui.load()
  assert.equal(await h.ui.click({dataset: {bot: 'sayInChat', bid: '1', say: t('bot.schedSayDraft')}}), true)
  assert.equal(h.ui.tab(1), 'chat')
  assert.equal(box.value, '已经写的草稿\n\n' + t('bot.schedSayDraft'), 'append after existing draft')
  assert.equal(box.focused, true)
  assert.equal(h.calls.some(c => ['message', 'send', 'ask', 'chat'].includes(c.op)), false, 'no auto send')

  box.value = '已有内容'
  box.focused = false
  assert.equal(await h.ui.click({dataset: {bot: 'schedEdit', bid: '21'}}), true)
  assert.equal(box.value, '已有内容\n\n' + t('bot.schedEditDraft', {name: 'Morning <plan>'}))
  assert.equal(box.focused, true)
  assert.equal(h.calls.some(c => ['message', 'send', 'ask', 'chat'].includes(c.op)), false, 'no auto send')
})

test('work items empty state offers say-in-chat and the item form keeps advanced fields submittable', async ctx => {
  ctx.after(() => setLangValue('en'))
  for (const {id} of LANGS) {
    setLangValue(id)
    const empty = botWorkItemsHtml(1, {items: []})
    assert.ok(empty.includes(esc(t('bot.itemsEmpty'))))
    assert.match(empty, /data-bot="sayInChat" data-bid="1" data-say="[^"]*"/)
    assert.ok(empty.includes('>' + esc(t('bot.sayInChat')) + '</button>'))
    assert.ok(empty.includes(esc(t('bot.itemSayDraft'))))
    assert.equal(empty.includes('item-new-'), false, 'no new item form restored in the task page')

    const item = {id: 10, bot: 1, status: 'planned', title: 'Item <x>', note: 'n <n>', done_means: 'd <d>', kind: 'goal', checks: [{type: 'git_clean'}], budget: {autoDailyMax: 3}, paused: 0}
    const page = botWorkItemsHtml(1, {items: [item]}, {editor: 10, templates: [{name: 'T', source: 'user'}]})
    const formStart = page.indexOf('data-bot-form="item"')
    const adv = page.indexOf('<details class="bot-item-advanced"')
    assert.ok(formStart >= 0 && adv > formStart, 'item form has an advanced details')
    const before = page.slice(formStart, adv), after = page.slice(adv, page.indexOf('</form>', adv))
    for (const name of ['title', 'note', 'done_means']) {
      assert.ok(before.includes('name="' + name + '"'), name + ' is basic')
      assert.equal(after.includes('name="' + name + '"'), false, name + ' is not duplicated')
    }
    for (const name of ['kind', 'checks', 'budget', 'preset']) {
      assert.ok(after.includes('name="' + name + '"'), name + ' is inside advanced')
      assert.equal(before.includes('name="' + name + '"'), false, name + ' is not shown by default')
    }
    assert.equal(after.slice(0, 140).includes(' open'), false, 'advanced fields start folded')
  }
  setLangValue('en')
  const h = harness([fixtureBot()])
  await h.ui.load()
  const fields = {
    '[name=title]': {value: 'Fix <bug>'}, '[name=kind]': {value: 'goal'},
    '[name=note]': {value: ' Note '}, '[name=done_means]': {value: ' Done '},
    '[name=checks]': {value: 'git_clean'}, '[name=budget]': {value: '4'},
    '[data-item-error]': {textContent: '', hidden: true},
  }
  const alias = sel => { const m = /^\[name="?([^"\]]+)"?\]$/.exec(sel); return m ? (fields['[name=' + m[1] + ']'] || null) : (fields[sel] || null) }
  const form = {dataset: {botForm: 'item', bid: '1'}, querySelector: alias}
  assert.equal(await h.ui.submit(form), true)
  assert.deepEqual(h.calls.find(c => c.op === 'botItemCreate'), {
    op: 'botItemCreate', bot: 1, title: 'Fix <bug>', kind: 'goal', checks: [{type: 'git_clean'}],
    note: 'Note', done_means: 'Done', budget: {autoDailyMax: 4},
  })
})

test('all user content in settings, schedule list and work items is escaped', ctx => {
  ctx.after(() => setLangValue('en'))
  setLangValue('zh')
  const evil = '<img src=x onerror=alert(1)>'
  const bot = fixtureBot({
    instructions: evil, role: evil, memory: evil,
    schedules: [{id: 21, enabled: 0, fails: 3, label: 'Job ' + evil, description: 'daily ' + evil, rule: 'daily 09:00', paths: ['src/' + evil]}],
    pendingLessons: [{id: 1, run: 2, data: {text: 'Lesson ' + evil}}],
    notify: {configured: true, provider: 'feishu', name: 'IM ' + evil, hasSecret: true, enabled: true, lastStatus: 'sent'},
  })
  const html = botSettingsPaneHtml(paneState(bot), bot, {busy: new Set(), seats: {members: []}}) +
    botWorkItemsHtml(1, {items: [{id: 9, bot: 1, status: 'planned', title: 'T ' + evil, note: evil, paused: 0, checks: []}]}, {editor: 9})
  assert.equal(html.includes('<img src=x'), false, 'raw tag never rendered')
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(html.includes(esc(t('bot.breakerTag'))))
})
