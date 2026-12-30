// Operations panel. Only the host's public fields are rendered.
export const OPS_TEXT_EN = Object.freeze({
  'ops.updated': 'Updated {time}',
  'ops.events': 'Recent switches',
  'ops.active': 'Active listeners',
  'ops.queue': 'Queued messages',
  'ops.pending': 'Awaiting approval',
  'ops.total': 'Total tokens',
  'ops.input': 'Input',
  'ops.output': 'Output',
  'ops.calls': 'Calls',
  'ops.worktrees': 'Working directories',
  'ops.managedCount': 'Managed branches',
  'ops.failover': 'Auto-failover',
  'ops.tokens': 'Token usage',
  'ops.webhook': 'Inbound IM tasks',
  'ops.worktree': 'Worktree isolation',
  'ops.tokSummary': 'Total {total} · Input {input} · Output {output} · Cached {cached} · {calls} calls',
  'ops.tokEmpty': 'No token usage recorded yet.',
  'ops.tokByModel': 'By model',
  'ops.tokReset': 'Reset stats',
  'ops.tokResetConfirm': 'Clear cumulative token usage counters',
  'ops.refresh': 'Refresh',
  'ops.loading': 'Loading…',
  'ops.failed': 'Could not finish this request. Refresh and try again.',
  'ops.pill': 'Auto-switched: {from} → {to}',
  'ops.exhausted': 'No available plan',
  'ops.noSwitch': 'No recent switches. When tokens run out, Pharness automatically switches to another available plan or agent.',
  'ops.quota': 'Quota exhausted',
  'ops.credits': 'Out of credits',
  'ops.rate_limit': 'Rate limited',
  'ops.local': 'Only listens on 127.0.0.1. Use port 0 to pick an available port.',
  'ops.channel': 'Channel ID',
  'ops.platform': 'Platform',
  'ops.port': 'Port',
  'ops.secret': 'Signing secret',
  'ops.start': 'Start receiving',
  'ops.advanced': 'Advanced',
  'ops.stop': 'Stop',
  'ops.noChannels': 'No listeners yet.',
  'ops.counts': 'Received {received} · Dropped {dropped}',
  'ops.drain': 'Fetch pending messages',
  'ops.noMessages': 'No pending messages.',
  'ops.adopt': 'Run in conversation',
  'ops.imMode': 'Auto-dispatch mode',
  'ops.imReplyUrl': 'Reply webhook (HTTPS)',
  'ops.imSaveRoute': 'Save route',
  'ops.imApprove': 'Approve & run',
  'ops.imReject': 'Reject',
  'ops.imRetry': 'Retry',
  'ops.imAck': 'Archive',
  'ops.fallback': 'For non-Git folders, Pharness automatically uses small incremental copies for isolation. No setup needed.',
  'ops.id': 'Worktree ID',
  'ops.create': 'Create worktree',
  'ops.managed': 'Managed',
  'ops.detached': 'Detached HEAD',
  'ops.preview': 'View changes',
  'ops.clean': 'No changed files.',
  'ops.remove': 'Clean up',
  'ops.confirm': 'Remove this worktree and delete its merged branch',
})

export const OPS_TEXT_ZH = Object.freeze({
  'ops.updated': '更新于 {time}',
  'ops.events': '最近切换记录',
  'ops.active': '监听中',
  'ops.queue': '待接收消息',
  'ops.pending': '待确认任务',
  'ops.total': '累计 Token',
  'ops.input': '输入',
  'ops.output': '输出',
  'ops.calls': '调用次数',
  'ops.worktrees': '工作目录',
  'ops.managedCount': '受管分支',
  'ops.failover': '额度自动切换',
  'ops.tokens': 'Token 用量',
  'ops.webhook': 'IM 任务',
  'ops.worktree': '隔离分支',
  'ops.tokSummary': '总计 {total} · 输入 {input} · 输出 {output} · 缓存 {cached} · {calls} 次调用',
  'ops.tokEmpty': '暂无 Token 用量记录。',
  'ops.tokByModel': '按模型汇总',
  'ops.tokReset': '重置统计',
  'ops.tokResetConfirm': '清空累计 Token 计数',
  'ops.refresh': '刷新',
  'ops.loading': '加载中…',
  'ops.failed': '操作未完成，请刷新后重试。',
  'ops.pill': '已自动切换：{from} → {to}',
  'ops.exhausted': '暂无可用套餐',
  'ops.noSwitch': '暂无切换记录。额度用尽时，Pharness 会自动切换到其他可用套餐或智能体。',
  'ops.quota': '额度用尽',
  'ops.credits': '余额用尽',
  'ops.rate_limit': '触发限流',
  'ops.local': '仅监听本机 127.0.0.1。端口填 0 可自动选择可用端口。',
  'ops.channel': '通道 ID',
  'ops.platform': '平台',
  'ops.port': '端口',
  'ops.secret': '签名密钥',
  'ops.start': '开始接收',
  'ops.advanced': '高级',
  'ops.stop': '停止',
  'ops.noChannels': '暂无监听通道。',
  'ops.counts': '已接收 {received} · 已丢弃 {dropped}',
  'ops.drain': '拉取待处理消息',
  'ops.noMessages': '暂无待处理消息。',
  'ops.adopt': '转入对话执行',
  'ops.imMode': '自动派单策略',
  'ops.imReplyUrl': '回发 Webhook (HTTPS)',
  'ops.imSaveRoute': '保存路由',
  'ops.imApprove': '批准执行',
  'ops.imReject': '拒绝',
  'ops.imRetry': '重试',
  'ops.imAck': '归档',
  'ops.fallback': '无需额外配置，非 Git 目录自动使用增量隔离小副本。',
  'ops.id': '隔离分支 ID',
  'ops.create': '创建隔离分支',
  'ops.managed': '受管',
  'ops.detached': '分离的 HEAD',
  'ops.preview': '查看改动',
  'ops.clean': '暂无文件改动。',
  'ops.remove': '清理',
  'ops.confirm': '移除工作树并删除已合并的分支',
})

const tabs = ['failover', 'tokens', 'webhook', 'worktree']
const platforms = ['feishu', 'slack', 'wecom', 'dingtalk', 'discord', 'github', 'custom']
const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}

function helpers(t, escapeHtml, lang) {
  const locale = () => (typeof lang === 'function' ? lang() : lang) === 'en' ? 'en' : 'zh'
  const esc = value => {
    const s = String(value ?? '')
    // Some host escapers only handle text nodes. Attributes also need quotes escaped.
    const encoded = escapeHtml?.(s)
    if (typeof encoded === 'string' && !/[<>"']/.test(encoded)) return encoded
    return s.replace(/[&<>"']/g, ch => entities[ch])
  }
  const tr = (key, vars = {}) => {
    let text
    try { text = t?.(key) } catch {}
    if (typeof text !== 'string' || !text || text === key) {
      text = (locale() === 'en' ? OPS_TEXT_EN : OPS_TEXT_ZH)[key] ?? key
    }
    return text.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(vars, name) ? vars[name] : match)
  }
  const time = at => {
    if (at == null) return ''
    const date = new Date(at)
    return Number.isFinite(date.getTime()) ? date.toLocaleString(locale()) : ''
  }
  const seat = value => typeof value === 'string' ? value
    : [value?.host, value?.connection].filter(Boolean).join(' / ') || '—'
  const route = event => ({
    from: seat(event?.from),
    to: event?.to == null ? tr('ops.exhausted') : seat(event.to),
  })
  return {esc, tr, time, route}
}

export function renderFailoverPillHtml(events, {t, escapeHtml, lang = 'zh', now = Date.now()} = {}) {
  if (!Array.isArray(events) || !events.length) return ''
  const {tr, esc, route} = helpers(t, escapeHtml, lang)
  // The hub log is newest first. An exhausted pool is not a successful switch.
  const latest = events[0]
  const at = typeof latest?.at === 'number' ? latest.at : Number(latest?.at)
  if (Number.isFinite(at) && now - at > 30 * 60 * 1000) return ''
  const seats = route(latest)
  const label = latest?.to == null ? seats.to : tr('ops.pill', seats)
  const reason = ['quota', 'credits', 'rate_limit'].includes(latest?.kind) ? tr('ops.' + latest.kind) : ''
  return `<button type="button" class="ops-pill" data-go="ops" data-ops-open="failover">
    <span>${esc(label)}</span>${reason ? `<small>${esc(reason)}</small>` : ''}
  </button>`
}

export function createOpsController({rpc, t, escapeHtml, lang = 'zh', onStatus, onAdoptTask} = {}) {
  const {esc, tr, time, route} = helpers(t, escapeHtml, lang)
  const label = (key, vars) => esc(tr('ops.' + key, vars))
  const note = key => `<p class="ops-note">${label(key)}</p>`
  let root, view
  let messages = []

  function metrics(items) {
    return '<dl class="ops-metrics">' + items.map(([key, value]) =>
      '<div><dt>' + label(key) + '</dt><dd>' + esc(Number(value || 0).toLocaleString()) + '</dd></div>').join('') + '</dl>'
  }

  function failoverHtml(events = []) {
    if (!Array.isArray(events) || !events.length) return '<div class="ops-empty">' + note('noSwitch') + '</div>'
    return `<ul class="ops-list">${events.map(event => {
      const {from, to} = route(event)
      return `<li class="ops-row">
        <strong>${esc(from)} → ${esc(to)}</strong>
        <span class="ops-badge" data-kind="${esc(event.kind)}">${['quota','credits','rate_limit'].includes(event.kind) ? label(event.kind) : esc(event.kind)}</span>
        <time class="ops-meta">${esc(time(event.at))}</time>
      </li>`
    }).join('')}</ul>`
  }

  function webhookHtml({channels = [], tasks: persistedTasks = []}) {
    const rows = channels.map(ch => `<li class="ops-row">
      <div class="ops-detail">
        <strong>${esc(ch.id)}</strong> · ${esc(ch.platform)}
        <span class="ops-badge">${esc(ch.status)}</span>
        <code>127.0.0.1:${esc(ch.port)}${esc(ch.path)}</code>
        <span class="ops-meta">${label('counts', {received: ch.receivedCount ?? 0, dropped: ch.droppedCount ?? 0})}</span>
      </div>
      ${['running', 'starting', 'active'].includes(ch.status)
        ? `<button type="button" data-ops-wh-stop="${esc(ch.id)}">${label('stop')}</button>` : ''}
    </li>`).join('')
    const tasks = messages.map((event, i) => `<li class="ops-row">
      <div class="ops-detail">
        <span class="ops-meta">${esc(event.channelId)} · ${esc(event.sender)} · ${esc(time(event.receivedAt))}</span>
        <p class="ops-message">${esc(event.text)}</p>
      </div>
      ${onAdoptTask ? `<button type="button" data-ops-wh-adopt="${esc(i)}">${label('adopt')}</button>` : ''}
    </li>`).join('')
    const loopRows = (Array.isArray(persistedTasks) ? persistedTasks : []).map(tItem => `<li class="ops-row">
      <div class="ops-detail">
        <strong>#${esc(tItem.id)}</strong> · ${esc(tItem.channelId)}
        <span class="ops-badge">${esc(tItem.status)}</span>
        ${tItem.replyStatus && tItem.replyStatus !== 'none' ? `<span class="ops-meta">reply:${esc(tItem.replyStatus)}</span>` : ''}
        <p class="ops-message">${esc(tItem.text)}</p>
        ${tItem.resultSummary ? `<p class="ops-meta">${esc(tItem.resultSummary)}</p>` : ''}
      </div>
      ${['needs_confirm', 'pending'].includes(tItem.status)
        ? `<button type="button" data-ops-im-approve="${esc(tItem.id)}">${label('imApprove')}</button><button type="button" data-ops-im-reject="${esc(tItem.id)}">${label('imReject')}</button>` : ''}
      ${tItem.status === 'failed' ? `<button type="button" data-ops-im-retry="${esc(tItem.id)}">${label('imRetry')}</button>` : ''}
      ${['done', 'failed', 'rejected'].includes(tItem.status) ? `<button type="button" data-ops-im-ack="${esc(tItem.id)}">${label('imAck')}</button>` : ''}
    </li>`).join('')
    return `${note('local')}
      <form class="ops-form" method="dialog" data-ops-wh-start autocomplete="off">
        <label>${label('channel')}<input name="id" required maxlength="32" pattern="[a-z0-9][a-z0-9_\\-]{0,31}"></label>
        <label>${label('secret')}<input name="secret" type="password" maxlength="4000" autocomplete="new-password" required></label>
        <label>${label('platform')}<select name="platform">${platforms.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('')}</select></label>
        <details class="ops-advanced">
          <summary>${label('advanced')}</summary>
          <label>${label('port')}<input name="port" type="number" min="0" max="65535" value="0" required></label>
        </details>
        <button class="ops-primary" type="submit">${label('start')}</button>
      </form>
      <form class="ops-form" method="dialog" data-ops-im-route autocomplete="off">
        <label>${label('channel')}<input name="channelId" required maxlength="32" pattern="[a-z0-9][a-z0-9_\\-]{0,31}"></label>
        <label>${label('imMode')}<select name="mode"><option value="auto">auto</option><option value="confirm">confirm</option><option value="queue">queue</option></select></label>
        <label>${label('imReplyUrl')}<input name="replyWebhook" type="url" maxlength="2000"></label>
        <button type="submit">${label('imSaveRoute')}</button>
      </form>
      ${rows ? `<ul class="ops-list">${rows}</ul>` : note('noChannels')}
      ${loopRows ? `<ul class="ops-list">${loopRows}</ul>` : ''}
      <button type="button" data-ops-wh-drain>${label('drain')}</button>
      ${tasks ? `<ul class="ops-list">${tasks}</ul>` : view.drained ? note('noMessages') : ''}`
  }

  function diffHtml(files = []) {
    if (!files.length) return note('clean')
    return `<ul class="ops-files">${files.map(file =>
      `<li><code>${esc(file.status)}</code> ${esc(file.path)}</li>`).join('')}</ul>`
  }

  function worktreeHtml({git, worktrees = []}) {
    if (!git) return note('fallback')
    return `<form class="ops-form" method="dialog" data-ops-wt-create>
        <label>${label('id')}<input name="id" required maxlength="49" pattern="[a-z0-9][a-z0-9\\-]{0,48}" placeholder="review-1"></label>
        <button class="ops-primary" type="submit">${label('create')}</button>
      </form>
      <ul class="ops-list">${worktrees.map((wt, index) => {
        const branch = wt.branch?.replace(/^refs\/heads\//, '')
        const id = wt.managed && branch?.match(/^pharness-wt-([a-z0-9][a-z0-9-]{0,48})$/)?.[1]
        return `<li class="ops-row">
          <div class="ops-detail">
            <strong>${esc(branch || tr('ops.detached'))}</strong>
            ${id ? `<span class="ops-badge">${label('managed')}</span>` : ''}
            <code>${esc(wt.path)}</code>
          </div>
          <button type="button" data-ops-wt-diff="${esc(index)}">${label('preview')}</button>
          ${id ? `<details class="ops-remove">
            <summary>${label('remove')}</summary>
            <button type="button" data-ops-wt-remove="${esc(id)}">${label('confirm')}</button>
          </details>` : ''}
          ${view.preview && view.preview.path === wt.path ? diffHtml(view.preview.files) : ''}
        </li>`
      }).join('')}</ul>`
  }

  function tokensHtml(data = {}) {
    const tot = data?.totals || {}
    const models = Array.isArray(data?.byModel) ? data.byModel : []
    const summary = label('tokSummary', {
      total: Number(tot.totalTokens || 0).toLocaleString(),
      input: Number(tot.inputTokens || 0).toLocaleString(),
      output: Number(tot.outputTokens || 0).toLocaleString(),
      cached: Number(tot.cachedTokens || 0).toLocaleString(),
      calls: Number(tot.calls || 0).toLocaleString(),
    })
    return metrics([['total',tot.totalTokens],['input',tot.inputTokens],['output',tot.outputTokens],['calls',tot.calls]]) +
      `<p class="ops-note">${summary}</p>
      ${models.length ? `<h3>${label('tokByModel')}</h3><ul class="ops-list">${models.map(m => `<li class="ops-row">
        <div class="ops-detail">
          <strong>${esc(m.model)}</strong>${m.provider ? ` · <span class="ops-meta">${esc(m.provider)}</span>` : ''}
          <progress max="${Math.max(1,Number(tot.totalTokens)||0)}" value="${Number(m.totalTokens)||0}" aria-label="${esc(m.model)}"></progress>
          <span class="ops-meta">${label('tokSummary', {
            total: Number(m.totalTokens || 0).toLocaleString(),
            input: Number(m.inputTokens || 0).toLocaleString(),
            output: Number(m.outputTokens || 0).toLocaleString(),
            cached: Number(m.cachedTokens || 0).toLocaleString(),
            calls: Number(m.calls || 0).toLocaleString(),
          })}</span>
        </div>
      </li>`).join('')}</ul>` : note('tokEmpty')}
      <details class="ops-remove"><summary>${label('tokReset')}</summary><button type="button" data-ops-tok-reset>${label('tokResetConfirm')}</button></details>`
  }

  function paint({keepForm = false} = {}) {
    const forms = keepForm ? [...(root.querySelectorAll?.('.ops-form') || [])] : []
    const {tab, data, error} = view
    let body = ''
    if (data) {
      if (tab === 'failover') body = metrics([['events', data.failoverEvents?.length], ['active', data.webhooks?.filter(ch => ['active','running'].includes(ch.status)).length], ['queue', data.webhookQueueSize]]) + failoverHtml(data.failoverEvents)
      if (tab === 'tokens') body = tokensHtml(data)
      if (tab === 'webhook') body = metrics([['active',data.channels?.filter(ch => ['active','running'].includes(ch.status)).length],['queue',data.queueSize],['pending',data.tasks?.filter(task => ['pending','needs_confirm'].includes(task.status)).length]]) + webhookHtml(data)
      if (tab === 'worktree') body = (data.git ? metrics([['worktrees',data.worktrees?.length],['managedCount',data.worktrees?.filter(wt => wt.managed).length]]) : '') + worktreeHtml(data)
    } else if (!error) {
      body = note('loading')
    }
    root.innerHTML = `<section class="ops-panel">
      <div class="ops-tabs">${tabs.map(name =>
        `<button type="button" data-ops-tab="${esc(name)}" aria-pressed="${esc(name === tab)}">${label(name)}</button>`
      ).join('')}
      </div>
      <div class="ops-content">
      <div class="ops-toolbar">
        <strong>${label(tab)}</strong>
        <small role="status">${view.updated ? label('updated',{time:view.updated}) : ''}</small>
        <button type="button" data-ops-refresh ${view.busy ? 'disabled' : ''}><span aria-hidden="true">↻</span>${label(view.busy ? 'loading' : 'refresh')}</button>
      </div>
      ${error ? `<p class="ops-error" role="status">${label('failed')}</p>` : ''}
      <fieldset class="ops-body">${body}</fieldset></div>
    </section>`
    // Keep unfinished input on preview, drain and retry without serializing any fields.
    root.querySelectorAll?.('.ops-form').forEach((target, i) => { if (forms[i]) target.replaceWith(forms[i]) })
  }

  // Keep responses tied to the tab and project that issued the request.
  async function run(action) {
    const current = view
    if (current.busy) return
    current.busy = true
    current.error = false
    const refresh = root.querySelector?.('[data-ops-refresh]')
    if (refresh) { refresh.disabled = true; refresh.textContent = tr('ops.loading') }
    const panel = root.querySelector?.('.ops-body')
    if (panel) panel.disabled = true
    try {
      await action(current)
    } catch {
      // Transport errors can include request data. Never display them.
      current.error = true
    } finally {
      current.busy = false
      if (view === current) {
        paint({keepForm: !current.resetForm})
        current.resetForm = false
        if (current.error) onStatus?.(tr('ops.failed'), 'error')
      }
    }
  }

  async function load(current) {
    const {tab, repoDir} = current
    if (tab === 'failover') current.data = await rpc({op: 'hubStatus'})
    if (tab === 'tokens') current.data = await rpc({op: 'tokenStats', days: 30})
    if (tab === 'webhook') current.data = await rpc({op: 'imWebhookList'})
    if (tab === 'worktree') current.data = repoDir ? await rpc({op: 'wtList', repoDir}) : {git: false}
    current.updated = new Date().toLocaleTimeString()
    current.preview = null
  }

  function open({tab = 'failover', repoDir = ''} = {}) {
    if (!root) return
    view = {tab: tabs.includes(tab) ? tab : 'failover', repoDir: repoDir?.trim() || ''}
    paint()
    return run(load)
  }

  function mutate(request) {
    return run(async current => {
      await rpc(request)
      current.resetForm = request.op === 'imWebhookStart' || request.op === 'wtCreate'
      if (view === current) await load(current)
    })
  }

  function submit(event) {
    const form = event.target
    event.preventDefault()
    const fields = form.elements
    if (view.tab === 'webhook' && form.hasAttribute('data-ops-im-route')) {
      const channelId = fields.namedItem('channelId').value.trim()
      const mode = fields.namedItem('mode').value
      const replyWebhook = fields.namedItem('replyWebhook')?.value?.trim() || null
      return mutate({op: 'imRouteSet', channelId, mode, replyWebhook})
    }
    const id = fields.namedItem('id').value.trim()
    if (view.tab === 'webhook' && form.hasAttribute('data-ops-wh-start')) {
      const password = fields.namedItem('secret')
      const secret = password.value
      password.value = ''
      return mutate({op: 'imWebhookStart', id, platform: fields.namedItem('platform').value,
        port: Number(fields.namedItem('port').value), secret})
    }
    if (view.tab === 'worktree' && form.hasAttribute('data-ops-wt-create')) {
      return mutate({op: 'wtCreate', repoDir: view.repoDir, id})
    }
  }

  function click(event) {
    const button = event.target.closest('button')
    if (!button) return
    const d = button.dataset
    const {tab, repoDir, data} = view
    if (d.opsRefresh != null) return run(load)
    if (d.opsTab && d.opsTab !== tab) return open({tab: d.opsTab, repoDir})
    if (tab === 'tokens' && d.opsTokReset != null) return mutate({op: 'tokenReset'})
    if (tab === 'webhook') {
      if (d.opsWhStop) return mutate({op: 'imWebhookStop', id: d.opsWhStop})
      if (d.opsImApprove) return mutate({op: 'imTaskApprove', id: Number(d.opsImApprove)})
      if (d.opsImReject) return mutate({op: 'imTaskReject', id: Number(d.opsImReject)})
      if (d.opsImRetry) return mutate({op: 'imTaskRetry', id: Number(d.opsImRetry)})
      if (d.opsImAck) return mutate({op: 'imTaskAck', id: Number(d.opsImAck)})
      // Draining consumes the host queue. Keep earlier messages across tab changes.
      const inbox = messages
      if (d.opsWhDrain != null) return run(async current => {
        const {events} = await rpc({op: 'imWebhookDrain', limit: 20})
        inbox.push(...events)
        current.drained = true
      })
      if (d.opsWhAdopt != null && onAdoptTask && inbox[d.opsWhAdopt]) return run(async () => {
        await onAdoptTask(inbox[d.opsWhAdopt])
        inbox.splice(Number(d.opsWhAdopt), 1)
      })
    }
    if (tab === 'worktree' && data?.git) {
      const wt = data.worktrees?.[d.opsWtDiff]
      if (wt) return run(async current => {
        const {files} = await rpc({op: 'wtDiff', wtPath: wt.path})
        current.preview = {path: wt.path, files}
      })
      const id = d.opsWtRemove
      if (id) {
        const managed = data.worktrees.find(item =>
          item.managed && item.branch?.replace(/^refs\/heads\//, '') === 'pharness-wt-' + id)
        if (managed) return mutate({op: 'wtRemove', repoDir, id, wtPath: managed.path})
      }
    }
  }

  function dispose() {
    if (!root) return
    root.removeEventListener('click', click)
    root.removeEventListener('submit', submit)
    root.innerHTML = ''
    messages = []
    root = view = null
  }

  function mount(container) {
    dispose()
    root = container
    root.addEventListener('click', click)
    root.addEventListener('submit', submit)
    view = {tab: 'failover', repoDir: '', data: {}}
    paint()
    return controller
  }

  const controller = {mount, dispose, open}
  return controller
}
