// Multi-agent debate dialog: topic + rounds, preset pills, an editable roster that
// mixes installed external CLI seats (kind 'seat') with custom personas (kind 'model'),
// run/cancel, and a structured result view. Zero dependencies, CSP-safe: no inline
// styles, no style elements, no remote resources; visuals live in debate-ui.css.
// Every dynamic value that reaches innerHTML goes through `esc`.
// All user-facing text goes through `tr`: the injected `t()` first, then the local
// en/zh fallback tables below (the only place Han characters may appear).

export const DEBATE_OPS = Object.freeze({presets: 'debatePresets', agents: 'agents', run: 'debateRun'})
export const DEBATE_MIN = 2
export const DEBATE_MAX = 6
export const DEBATE_TOPIC_MAX = 4000
export const DEBATE_NAME_MAX = 40
export const DEBATE_FIELD_MAX = 300
export const DEBATE_AUTO_REF = 'api-auto'

export const DEBATE_TEXT_EN = Object.freeze({
  'debate.title': 'Multi-agent debate',
  'debate.topic.label': 'Question or idea',
  'debate.topic.placeholder': 'Describe the plan, decision or claim to examine…',
  'debate.topic.count': '{count} / {max}',
  'debate.rounds.label': 'Rounds',
  'debate.rounds.2': 'Independent proposals + cross critique + synthesis',
  'debate.rounds.1': 'Quick proposals + synthesis',
  'debate.presets.label': 'Presets',
  'debate.presets.empty': 'No presets available.',
  'debate.roster.label': 'Participants ({count} / {max})',
  'debate.roster.empty': 'No participants yet. Pick a preset or add agents below.',
  'debate.roster.remove': 'Remove',
  'debate.roster.removeOne': 'Remove {name}',
  'debate.roster.full': 'At most {max} participants.',
  'debate.roster.tooFew': 'At least {min} participants are needed.',
  'debate.roster.duplicate': '{name} is already in the list.',
  'debate.kind.seat': 'Local agent',
  'debate.kind.model': 'Custom persona',
  'debate.persona.title': 'New custom persona',
  'debate.persona.name': 'Name',
  'debate.persona.role': 'Role',
  'debate.persona.stance': 'Stance / perspective',
  'debate.persona.add': '+ New custom persona',
  'debate.persona.needName': 'Enter a name for the persona.',
  'debate.persona.noModel': 'No API model is configured, so custom personas may fail to answer.',
  'debate.seat.title': 'Installed external agent',
  'debate.seat.pick': 'Choose an agent',
  'debate.seat.role': 'Role (optional)',
  'debate.seat.stance': 'Stance (optional)',
  'debate.seat.add': '+ Add local external agent',
  'debate.seat.none': 'No installed external agents were found.',
  'debate.seat.offline': 'Could not load the local agent list.',
  'debate.seat.needPick': 'Choose an agent first.',
  'debate.loading': 'Loading…',
  'debate.run': 'Start debate',
  'debate.running': 'Debating…',
  'debate.cancel': 'Cancel',
  'debate.cancelled': 'Cancelled. Late results will be ignored.',
  'debate.needTopic': 'Enter a question or idea first.',
  'debate.topicTooLong': 'The topic is limited to {max} characters.',
  'debate.done': 'Debate finished.',
  'debate.failed': 'Debate failed: {message}',
  'debate.synthesis.title': 'Synthesis',
  'debate.synthesis.failed': 'The synthesis could not be produced.',
  'debate.insert': 'Insert into current chat',
  'debate.inserted': 'Inserted into the chat.',
  'debate.round1.title': 'Round 1: independent proposals',
  'debate.round2.title': 'Round 2: cross critique',
  'debate.turn.failed': 'Failed ({code})',
  'debate.stats': '{total} calls · {ok} succeeded · {fail} failed',
  'debate.md.title': 'Multi-agent debate: {topic}',
  'debate.md.failed': '(failed)',
})

export const DEBATE_TEXT_ZH = Object.freeze({
  'debate.title': '多 Agent 论证',
  'debate.topic.label': '问题或想法',
  'debate.topic.placeholder': '描述要检验的方案、决策或观点……',
  'debate.topic.count': '{count} / {max}',
  'debate.rounds.label': '轮次',
  'debate.rounds.2': '独立立论 + 交叉挑刺 + 综合',
  'debate.rounds.1': '快速立论 + 综合',
  'debate.presets.label': '预设',
  'debate.presets.empty': '暂无可用预设。',
  'debate.roster.label': '参与者（{count} / {max}）',
  'debate.roster.empty': '还没有参与者。选择一个预设，或在下方添加。',
  'debate.roster.remove': '移除',
  'debate.roster.removeOne': '移除 {name}',
  'debate.roster.full': '最多 {max} 个参与者。',
  'debate.roster.tooFew': '至少需要 {min} 个参与者。',
  'debate.roster.duplicate': '{name} 已在列表中。',
  'debate.kind.seat': '本机 Agent',
  'debate.kind.model': '自定义人设',
  'debate.persona.title': '新建自定义角色',
  'debate.persona.name': '名称',
  'debate.persona.role': '角色',
  'debate.persona.stance': '立场/视角',
  'debate.persona.add': '+ 新建自定义角色',
  'debate.persona.needName': '请填写角色名称。',
  'debate.persona.noModel': '尚未配置 API 模型，自定义人设可能无法作答。',
  'debate.seat.title': '本机外部 Agent',
  'debate.seat.pick': '选择 Agent',
  'debate.seat.role': '角色（可选）',
  'debate.seat.stance': '立场（可选）',
  'debate.seat.add': '+ 加入本机外部 Agent',
  'debate.seat.none': '未发现已安装的本机外部 Agent。',
  'debate.seat.offline': '无法获取本机 Agent 列表。',
  'debate.seat.needPick': '请先选择一个 Agent。',
  'debate.loading': '加载中…',
  'debate.run': '开始论证',
  'debate.running': '论证中…',
  'debate.cancel': '取消',
  'debate.cancelled': '已取消，之后返回的结果将被忽略。',
  'debate.needTopic': '请先填写问题或想法。',
  'debate.topicTooLong': '主题最多 {max} 个字符。',
  'debate.done': '论证完成。',
  'debate.failed': '论证失败：{message}',
  'debate.synthesis.title': '综合结论',
  'debate.synthesis.failed': '未能生成综合结论。',
  'debate.insert': '插入到当前对话',
  'debate.inserted': '已插入到对话。',
  'debate.round1.title': '第 1 轮：各方独立主张',
  'debate.round2.title': '第 2 轮：交叉挑刺',
  'debate.turn.failed': '调用失败（{code}）',
  'debate.stats': '共调用 {total} 次 · 成功 {ok} · 失败 {fail}',
  'debate.md.title': '多 Agent 论证：{topic}',
  'debate.md.failed': '（调用失败）',
})

export const debateEscape = v => String(v ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]))

function fill(str, vars) {
  if (!vars) return str
  return str.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k) => (Object.hasOwn(vars, k) && vars[k] != null ? String(vars[k]) : m))
}

/** Injected t() wins; a miss (non-string, empty or the key itself) falls back to the local tables. */
export function debateTranslator(t, lang = 'zh') {
  return (key, vars) => {
    if (typeof t === 'function') {
      try { const s = t(key, vars); if (typeof s === 'string' && s && s !== key) return fill(s, vars) } catch {}
    }
    const code = typeof lang === 'function' ? lang() : lang
    const text = code === 'en' ? DEBATE_TEXT_EN[key] : DEBATE_TEXT_ZH[key]
    return fill(text ?? DEBATE_TEXT_EN[key] ?? key, vars)
  }
}

const oneLine = (v, max) => String(v ?? '').replace(/[\0-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const memberId = m => m.kind + '\0' + m.ref + '\0' + m.name

/** Normalize a roster entry to exactly the fields the server accepts. Returns null when unusable. */
export function debateMember(input) {
  const kind = input?.kind === 'seat' ? 'seat' : input?.kind === 'model' ? 'model' : null
  if (!kind) return null
  const ref = oneLine(input.ref || (kind === 'model' ? DEBATE_AUTO_REF : ''), 120)
  if (!ref) return null
  const name = oneLine(input.name, DEBATE_NAME_MAX) || ref.slice(0, DEBATE_NAME_MAX)
  return {kind, ref, name, role: oneLine(input.role, DEBATE_FIELD_MAX), stance: oneLine(input.stance, DEBATE_FIELD_MAX)}
}

/** External seats from an `agents` RPC reply: everything except the API auto-router. */
export function debateSeats(reply) {
  const list = Array.isArray(reply?.agents) ? reply.agents : Array.isArray(reply) ? reply : []
  const out = []
  const seen = new Set()
  for (const a of list) {
    const id = typeof a?.id === 'string' ? a.id.trim() : ''
    if (!id || id === DEBATE_AUTO_REF || seen.has(id)) continue
    seen.add(id)
    out.push({id, label: oneLine(a.label, DEBATE_NAME_MAX) || id.slice(0, DEBATE_NAME_MAX)})
  }
  return out
}

const kindBadge = (kind, tr, esc) =>
  `<span class="debate-badge debate-badge-${kind === 'seat' ? 'seat' : 'model'}">${esc(tr(kind === 'seat' ? 'debate.kind.seat' : 'debate.kind.model'))}</span>`

function turnCardHtml(turn, tr, esc) {
  const m = turn?.member ?? {}
  const role = m.role ? `<span class="debate-card-role">${esc(m.role)}</span>` : ''
  const body = turn?.ok === false
    ? `<span class="debate-badge debate-badge-fail" role="status">${esc(tr('debate.turn.failed', {code: turn.errorCode || 'agent_failed'}))}</span>`
    : `<div class="debate-text">${esc(turn?.text)}</div>`
  return `<article class="debate-card${turn?.ok === false ? ' debate-card-failed' : ''}">`
    + `<header class="debate-card-head"><strong class="debate-card-name">${esc(m.name)}</strong>${kindBadge(m.kind, tr, esc)}${role}</header>`
    + body + '</article>'
}

/** Structured result: synthesis card, round 1 proposals, round 2 critiques, stats footer. */
export function debateResultHtml(result, tr, esc = debateEscape) {
  if (!result) return ''
  const syn = result.synthesis ?? {}
  const synBody = syn.ok === false
    ? `<span class="debate-badge debate-badge-fail" role="status">${esc(tr('debate.synthesis.failed'))}</span>`
    : `<div class="debate-text">${esc(syn.text)}</div>`
  const proposals = Array.isArray(result.proposals) ? result.proposals : []
  const critiques = Array.isArray(result.critiques) ? result.critiques : []
  const s = result.stats ?? {}
  let html = '<section class="debate-results" data-debate-results>'
    + `<div class="debate-synthesis"><div class="debate-section-head"><h3 class="debate-h">${esc(tr('debate.synthesis.title'))}</h3>`
    + `<button type="button" class="debate-btn debate-btn-primary" data-debate-insert>${esc(tr('debate.insert'))}</button></div>${synBody}</div>`
    + `<h3 class="debate-h">${esc(tr('debate.round1.title'))}</h3>`
    + `<div class="debate-grid" data-debate-proposals>${proposals.map(p => turnCardHtml(p, tr, esc)).join('')}</div>`
  if (critiques.length > 0) {
    html += `<h3 class="debate-h">${esc(tr('debate.round2.title'))}</h3>`
      + `<div class="debate-grid" data-debate-critiques>${critiques.map(p => turnCardHtml(p, tr, esc)).join('')}</div>`
  }
  html += `<footer class="debate-stats" data-debate-stats>${esc(tr('debate.stats', {total: s.totalCalls ?? 0, ok: s.succeeded ?? 0, fail: s.failed ?? 0}))}</footer>`
  return html + '</section>'
}

/** Plain markdown summary for the chat composer (no HTML is generated). */
export function debateSummaryMarkdown(result, tr) {
  if (!result) return ''
  const line = (turn) => {
    const m = turn?.member ?? {}
    const who = '**' + oneLine(m.name, DEBATE_NAME_MAX) + '**' + (m.role ? ' (' + oneLine(m.role, DEBATE_FIELD_MAX) + ')' : '')
    const text = turn?.ok === false ? tr('debate.md.failed') : String(turn?.text ?? '').trim()
    return '- ' + who + ': ' + text.replace(/\n/g, '\n  ')
  }
  const out = ['## ' + tr('debate.md.title', {topic: oneLine(result.topic, 200)}), '', '### ' + tr('debate.synthesis.title'), '']
  out.push(result.synthesis?.ok === false ? tr('debate.synthesis.failed') : String(result.synthesis?.text ?? '').trim(), '')
  const proposals = Array.isArray(result.proposals) ? result.proposals : []
  if (proposals.length) out.push('### ' + tr('debate.round1.title'), '', ...proposals.map(line), '')
  const critiques = Array.isArray(result.critiques) ? result.critiques : []
  if (critiques.length) out.push('### ' + tr('debate.round2.title'), '', ...critiques.map(line), '')
  const s = result.stats ?? {}
  out.push('_' + tr('debate.stats', {total: s.totalCalls ?? 0, ok: s.succeeded ?? 0, fail: s.failed ?? 0}) + '_')
  return out.join('\n')
}

const errorMessage = err => oneLine(err?.message ?? err?.code ?? err ?? 'unknown', 300) || 'unknown'

export function createDebateController({rpc, t, escapeHtml, lang = 'zh', onStatus, onInsert, project = null, chat = null} = {}) {
  const tr = debateTranslator(t, lang)
  const esc = v => (typeof escapeHtml === 'function' ? escapeHtml : debateEscape)(String(v ?? ''))
  const state = {
    project, chat, topic: '', rounds: 2, members: [], presets: [], activePreset: '',
    seats: [], seatsError: false, hasModel: true, loading: false,
    draft: {name: '', role: '', stance: '', seat: '', seatRole: '', seatStance: ''},
    running: false, runId: 0, result: null, error: '', notice: '',
  }
  let root = null
  let handlers = null

  const status = (msg, kind = 'info') => { try { onStatus?.(msg, kind) } catch {} }
  const warn = msg => { state.notice = msg; status(msg, 'error'); render() }
  const canRun = () => !state.running && state.topic.trim().length > 0 && state.members.length >= DEBATE_MIN && state.members.length <= DEBATE_MAX

  function presetsHtml() {
    if (state.loading && !state.presets.length) return `<p class="debate-muted">${esc(tr('debate.loading'))}</p>`
    if (!state.presets.length) return `<p class="debate-muted">${esc(tr('debate.presets.empty'))}</p>`
    return state.presets.map(p => `<button type="button" class="debate-pill${p.id === state.activePreset ? ' debate-pill-active' : ''}"`
      + ` data-debate-preset="${esc(p.id)}" aria-pressed="${p.id === state.activePreset}" title="${esc(p.description)}"${state.running ? ' disabled' : ''}>${esc(p.label)}</button>`).join('')
  }

  function rosterHtml() {
    if (!state.members.length) return `<p class="debate-muted">${esc(tr('debate.roster.empty'))}</p>`
    return '<ul class="debate-roster">' + state.members.map((m, i) => '<li class="debate-member">'
      + `<div class="debate-member-main"><strong class="debate-member-name">${esc(m.name)}</strong>${kindBadge(m.kind, tr, esc)}`
      + (m.role ? `<span class="debate-member-role">${esc(m.role)}</span>` : '') + '</div>'
      + (m.stance ? `<div class="debate-member-stance">${esc(m.stance)}</div>` : '')
      + `<div class="debate-member-ref">${esc(m.ref)}</div>`
      + `<button type="button" class="debate-btn debate-btn-ghost" data-debate-remove="${i}" aria-label="${esc(tr('debate.roster.removeOne', {name: m.name}))}"${state.running ? ' disabled' : ''}>${esc(tr('debate.roster.remove'))}</button>`
      + '</li>').join('') + '</ul>'
  }

  function personaHtml() {
    const d = state.draft
    const full = state.members.length >= DEBATE_MAX || state.running
    return '<fieldset class="debate-add"><legend class="debate-legend">' + esc(tr('debate.persona.title')) + '</legend>'
      + `<input class="debate-input" data-debate-field="name" maxlength="${DEBATE_NAME_MAX}" placeholder="${esc(tr('debate.persona.name'))}" aria-label="${esc(tr('debate.persona.name'))}" value="${esc(d.name)}">`
      + `<input class="debate-input" data-debate-field="role" maxlength="${DEBATE_FIELD_MAX}" placeholder="${esc(tr('debate.persona.role'))}" aria-label="${esc(tr('debate.persona.role'))}" value="${esc(d.role)}">`
      + `<input class="debate-input" data-debate-field="stance" maxlength="${DEBATE_FIELD_MAX}" placeholder="${esc(tr('debate.persona.stance'))}" aria-label="${esc(tr('debate.persona.stance'))}" value="${esc(d.stance)}">`
      + `<button type="button" class="debate-btn" data-debate-add-persona${full ? ' disabled' : ''}>${esc(tr('debate.persona.add'))}</button>`
      + (state.hasModel ? '' : `<p class="debate-muted debate-warn">${esc(tr('debate.persona.noModel'))}</p>`)
      + '</fieldset>'
  }

  function seatHtml() {
    const d = state.draft
    let body
    if (state.loading && !state.seats.length) body = `<p class="debate-muted">${esc(tr('debate.loading'))}</p>`
    else if (state.seatsError) body = `<p class="debate-muted debate-warn">${esc(tr('debate.seat.offline'))}</p>`
    else if (!state.seats.length) body = `<p class="debate-muted">${esc(tr('debate.seat.none'))}</p>`
    else {
      const full = state.members.length >= DEBATE_MAX || state.running
      body = `<select class="debate-input" data-debate-field="seat" aria-label="${esc(tr('debate.seat.pick'))}">`
        + `<option value="">${esc(tr('debate.seat.pick'))}</option>`
        + state.seats.map(s => `<option value="${esc(s.id)}"${s.id === d.seat ? ' selected' : ''}>${esc(s.label)}</option>`).join('') + '</select>'
        + `<input class="debate-input" data-debate-field="seatRole" maxlength="${DEBATE_FIELD_MAX}" placeholder="${esc(tr('debate.seat.role'))}" aria-label="${esc(tr('debate.seat.role'))}" value="${esc(d.seatRole)}">`
        + `<input class="debate-input" data-debate-field="seatStance" maxlength="${DEBATE_FIELD_MAX}" placeholder="${esc(tr('debate.seat.stance'))}" aria-label="${esc(tr('debate.seat.stance'))}" value="${esc(d.seatStance)}">`
        + `<button type="button" class="debate-btn" data-debate-add-seat${full ? ' disabled' : ''}>${esc(tr('debate.seat.add'))}</button>`
    }
    return '<fieldset class="debate-add"><legend class="debate-legend">' + esc(tr('debate.seat.title')) + '</legend>' + body + '</fieldset>'
  }

  function html() {
    const opt = n => `<option value="${n}"${state.rounds === n ? ' selected' : ''}>${esc(tr('debate.rounds.' + n))}</option>`
    return `<div class="debate-dialog" data-debate-root${state.running ? ' aria-busy="true"' : ''}>`
      + `<h2 class="debate-title">${esc(tr('debate.title'))}</h2>`
      + '<section class="debate-section">'
      + `<label class="debate-label">${esc(tr('debate.topic.label'))}`
      + `<textarea class="debate-topic" data-debate-topic maxlength="${DEBATE_TOPIC_MAX}" rows="4" placeholder="${esc(tr('debate.topic.placeholder'))}"${state.running ? ' readonly' : ''}>${esc(state.topic)}</textarea></label>`
      + `<label class="debate-label debate-inline">${esc(tr('debate.rounds.label'))}`
      + `<select class="debate-input" data-debate-rounds${state.running ? ' disabled' : ''}>${opt(2)}${opt(1)}</select></label>`
      + '</section>'
      + `<section class="debate-section"><div class="debate-label">${esc(tr('debate.presets.label'))}</div><div class="debate-pills">${presetsHtml()}</div></section>`
      + `<section class="debate-section"><div class="debate-label">${esc(tr('debate.roster.label', {count: state.members.length, max: DEBATE_MAX}))}</div>${rosterHtml()}`
      + `<div class="debate-adders">${personaHtml()}${seatHtml()}</div></section>`
      + '<section class="debate-actions">'
      + `<button type="button" class="debate-btn debate-btn-primary" data-debate-run${canRun() ? '' : ' disabled'}>${esc(tr(state.running ? 'debate.running' : 'debate.run'))}</button>`
      + `<button type="button" class="debate-btn" data-debate-cancel${state.running ? '' : ' disabled'}>${esc(tr('debate.cancel'))}</button>`
      + (state.running ? '<span class="debate-spinner" aria-hidden="true"></span>' : '')
      + '</section>'
      + (state.notice ? `<p class="debate-notice" role="status">${esc(state.notice)}</p>` : '')
      + (state.error ? `<p class="debate-error" role="alert">${esc(state.error)}</p>` : '')
      + debateResultHtml(state.result, tr, esc)
      + '</div>'
  }

  function render() {
    if (root) root.innerHTML = html()
  }

  // Keep the run button in sync while typing without re-rendering (which would lose focus).
  function syncRun() {
    const btn = root?.querySelector?.('[data-debate-run]')
    if (btn) btn.disabled = !canRun()
  }

  function add(member) {
    if (state.running) return false
    const m = debateMember(member)
    if (!m) return false
    if (state.members.length >= DEBATE_MAX) { warn(tr('debate.roster.full', {max: DEBATE_MAX})); return false }
    if (state.members.some(x => memberId(x) === memberId(m))) { warn(tr('debate.roster.duplicate', {name: m.name})); return false }
    state.members.push(m)
    state.notice = ''
    render()
    return true
  }

  const api = {
    state,
    html,
    render,
    tr,
    mount(container) {
      if (root) api.dispose()
      root = container
      handlers = {click: onClick, input: onInput, change: onInput}
      for (const [k, fn] of Object.entries(handlers)) root.addEventListener?.(k, fn)
      render()
      return api
    },
    dispose() {
      state.runId++
      state.running = false
      if (root) {
        for (const [k, fn] of Object.entries(handlers ?? {})) root.removeEventListener?.(k, fn)
        root.innerHTML = ''
      }
      root = null
      handlers = null
    },
    async open({initialTopic = '', project: p, chat: c} = {}) {
      state.runId++
      Object.assign(state, {running: false, result: null, error: '', notice: '', loading: true, seatsError: false})
      if (p !== undefined) state.project = p
      if (c !== undefined) state.chat = c
      state.topic = String(initialTopic ?? '').slice(0, DEBATE_TOPIC_MAX)
      render()
      const [presets, agents] = await Promise.allSettled([rpc({op: DEBATE_OPS.presets}), rpc({op: DEBATE_OPS.agents})])
      state.loading = false
      state.presets = presets.status === 'fulfilled' && Array.isArray(presets.value?.presets)
        ? presets.value.presets.filter(x => x && typeof x.id === 'string' && Array.isArray(x.members)) : []
      if (agents.status === 'fulfilled') {
        state.seats = debateSeats(agents.value)
        const list = Array.isArray(agents.value?.agents) ? agents.value.agents : []
        state.hasModel = list.some(a => a?.id === DEBATE_AUTO_REF)
      } else {
        state.seats = []
        state.seatsError = true
        state.hasModel = true // unknown; do not warn on a guess
      }
      if (!state.members.length && state.presets.length) api.loadPreset(state.presets[0].id)
      else render()
      return api
    },
    loadPreset(id) {
      if (state.running) return false
      const preset = state.presets.find(p => p.id === id)
      if (!preset) return false
      state.members = preset.members.map(debateMember).filter(Boolean).slice(0, DEBATE_MAX)
      state.activePreset = preset.id
      state.notice = ''
      render()
      return true
    },
    addPersona({name, role, stance} = state.draft) {
      if (!oneLine(name, DEBATE_NAME_MAX)) { warn(tr('debate.persona.needName')); return false }
      const ok = add({kind: 'model', ref: DEBATE_AUTO_REF, name, role, stance})
      if (ok) {
        Object.assign(state.draft, {name: '', role: '', stance: ''})
        state.activePreset = ''
        render()
      }
      return ok
    },
    addSeat(id = state.draft.seat, {role = state.draft.seatRole, stance = state.draft.seatStance} = {}) {
      const seat = state.seats.find(s => s.id === id)
      if (!seat) { warn(tr('debate.seat.needPick')); return false }
      const ok = add({kind: 'seat', ref: seat.id, name: seat.label || seat.id, role, stance})
      if (ok) {
        Object.assign(state.draft, {seat: '', seatRole: '', seatStance: ''})
        state.activePreset = ''
        render()
      }
      return ok
    },
    removeMember(index) {
      if (state.running) return false
      const i = Number(index)
      if (!Number.isInteger(i) || i < 0 || i >= state.members.length) return false
      state.members.splice(i, 1)
      state.activePreset = ''
      render()
      return true
    },
    setTopic(v) { state.topic = String(v ?? '').slice(0, DEBATE_TOPIC_MAX); syncRun() },
    setRounds(v) { state.rounds = Number(v) === 1 ? 1 : 2 },
    async run() {
      if (state.running) return null
      const topic = state.topic.trim()
      if (!topic) { warn(tr('debate.needTopic')); return null }
      if (topic.length > DEBATE_TOPIC_MAX) { warn(tr('debate.topicTooLong', {max: DEBATE_TOPIC_MAX})); return null }
      if (state.members.length < DEBATE_MIN) { warn(tr('debate.roster.tooFew', {min: DEBATE_MIN})); return null }
      if (state.members.length > DEBATE_MAX) { warn(tr('debate.roster.full', {max: DEBATE_MAX})); return null }
      const id = ++state.runId
      Object.assign(state, {running: true, result: null, error: '', notice: ''})
      render()
      const members = state.members.map(({kind, ref, name, role, stance}) => ({kind, ref, name, role, stance}))
      try {
        const result = await rpc({op: DEBATE_OPS.run, topic, rounds: state.rounds, members, project: state.project, chat: state.chat})
        if (id !== state.runId) return null
        state.running = false
        state.result = result ?? null
        status(tr('debate.done'), 'ok')
      } catch (err) {
        if (id !== state.runId) return null
        state.running = false
        state.error = tr('debate.failed', {message: errorMessage(err)})
        status(state.error, 'error')
      }
      render()
      return state.result
    },
    cancel() {
      if (!state.running) return false
      state.runId++
      state.running = false
      state.notice = tr('debate.cancelled')
      status(state.notice, 'info')
      render()
      return true
    },
    summary() { return debateSummaryMarkdown(state.result, tr) },
    insert() {
      if (!state.result) return false
      onInsert?.(api.summary())
      status(tr('debate.inserted'), 'ok')
      return true
    },
  }

  const hit = (target, attr) => target?.closest?.('[' + attr + ']') ?? null

  function onClick(e) {
    const target = e?.target
    let el
    if ((el = hit(target, 'data-debate-preset'))) api.loadPreset(el.getAttribute('data-debate-preset'))
    else if ((el = hit(target, 'data-debate-remove'))) api.removeMember(el.getAttribute('data-debate-remove'))
    else if (hit(target, 'data-debate-add-persona')) api.addPersona()
    else if (hit(target, 'data-debate-add-seat')) api.addSeat()
    else if (hit(target, 'data-debate-run')) api.run()
    else if (hit(target, 'data-debate-cancel')) api.cancel()
    else if (hit(target, 'data-debate-insert')) api.insert()
  }

  function onInput(e) {
    const target = e?.target
    if (!target?.hasAttribute) return
    if (target.hasAttribute('data-debate-topic')) api.setTopic(target.value)
    else if (target.hasAttribute('data-debate-rounds')) api.setRounds(target.value)
    else if (target.hasAttribute('data-debate-field')) {
      const key = target.getAttribute('data-debate-field')
      if (Object.hasOwn(state.draft, key)) state.draft[key] = String(target.value ?? '')
    }
  }

  return api
}
