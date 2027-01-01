import {acpPermission} from './access.mjs'
import {startProcess, killTree, timeoutError, cancelledError, AUTH_RE, bridgeScript, bridgeEnv} from './assistants-process.mjs'
import {outputLimit, outputWarning, safeError, utf8Prefix, WIRE_LIMIT} from './cast-output.mjs'

// ACP uses newline-delimited JSON-RPC. Each call owns its process and session.
export async function callAcp({cmd, env, cwd, prompt, model = '', effort = '', firm = false, timeoutMs = 120000, signal, strict = false, copyWrite = false, bridge}) {
  if (signal?.aborted) throw cancelledError()
  const mcpServers = bridge ? [{name: 'pharness', command: process.execPath, args: [bridgeScript],
    env: Object.entries(bridgeEnv(bridge)).map(([name, value]) => ({name, value}))}] : []
  const child = startProcess(cmd, {cwd, env})
  let sequence = 0, session = '', stderr = '', failure, finished = false
  const limit = outputLimit(env)
  let parts = [], size = 0, cut = false, previous = '', previousCut = false
  const pending = new Map()
  function fail(error) {
    failure ||= error
    for (const item of pending.values()) item.reject(failure)
    pending.clear()
  }
  function send(message) {
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n')
  }
  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      if (failure) return reject(failure)
      const id = ++sequence
      pending.set(id, {resolve, reject})
      try { send({id, method, params}) } catch (e) { fail(e) }
    }).then(message => {
      if (message.error !== undefined) {
        const e = message.error
        const raw = [e?.message, typeof e?.data === 'string' ? e.data : e?.data?.details || e?.data?.detail || e?.data?.reason].filter(Boolean).join('\n') || JSON.stringify(e)
        const detail = safeError(raw.slice(0, 2048) + (raw.length > 2048 ? '\n' + raw.slice(-2048) : ''))
        const auth = AUTH_RE.test(detail) || /\b401\b/.test(detail) || e?.code === -32000 && !/quota|limit|exhausted|配额|额度|\b(?:402|429)\b/i.test(detail)
        throw Object.assign(Error((auth ? '助手需要登录，请先在终端登录：' : 'ACP 请求失败：') + detail), {model: activeModel})
      }
      return message.result || {}
    })
  }
  function onMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return
    const method = message.method, params = message.params || {}
    if (method === 'session/update' && !failure && (!params.sessionId || params.sessionId === session)) {
      const u = params.update || {}
      if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && !cut) {
        const text = String(u.content.text ?? ''), kept = utf8Prefix(text, limit - size)
        if (kept) parts.push(kept)
        size += Buffer.byteLength(kept); cut = kept !== text
      } else if (u.sessionUpdate === 'tool_call') {
        const segment = parts.join('').trim()
        if (segment) { previous = segment; previousCut = cut }
        parts = []; size = 0; cut = false
      }
    } else if (method === 'session/request_permission' && Object.hasOwn(message, 'id')) {
      const name = params.toolCall?.name ?? params.toolCall?.title
      const bridged = bridge && typeof name === 'string' && /^mcp__pharness__[a-z0-9_-]+$/i.test(name)
      const edit = copyWrite && ['edit', 'write', 'delete', 'move'].includes(params.toolCall?.kind)
      const option = acpPermission(bridged || edit ? {...params, toolCall: {...params.toolCall, kind: 'read'}} : params, strict)
      const allowed = !failure && (!params.sessionId || params.sessionId === session) && option
      send({id: message.id, result: {outcome: allowed ? {outcome: 'selected', optionId: option.optionId} : {outcome: 'cancelled'}}})
    } else if (method && Object.hasOwn(message, 'id')) {
      send({id: message.id, error: {code: -32601, message: 'Method not offered by this client'}})
    } else if (!method && pending.has(message.id)) {
      const item = pending.get(message.id)
      pending.delete(message.id); item.resolve(message)
    }
  }
  let lineParts = [], lineSize = 0, skipping = false, activeModel = ''
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    let start = 0, end
    // 单条协议帧的内存护栏独立于回答上限。
    while ((end = chunk.indexOf('\n', start)) >= 0) {
      const piece = chunk.slice(start, end)
      const line = !skipping && lineSize + piece.length <= WIRE_LIMIT ? lineParts.join('') + piece : ''
      start = end + 1; lineParts = []; lineSize = 0; skipping = false
      let message
      try { message = JSON.parse(line) } catch { continue }
      try { onMessage(message) } catch (e) { fail(e) }
    }
    if (!skipping && start < chunk.length) {
      lineSize += chunk.length - start
      if (lineSize > WIRE_LIMIT) { lineParts = []; skipping = true }
      else lineParts.push(chunk.slice(start))
    }
  })
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096) })
  child.once('error', fail)
  child.stdin.on('error', fail)
  const exited = () => {
    if (!finished) fail(Error('ACP 助手中途退出：' + safeError(stderr || '助手未返回有效结果，请检查本机助手状态。')))
  }
  child.once('close', exited)
  child.stdout.once('end', exited)
  const timer = setTimeout(() => fail(timeoutError()), timeoutMs)
  const abort = () => fail(cancelledError())
  signal?.addEventListener('abort', abort, {once: true})
  if (signal?.aborted) abort()
  try {
    await rpc('initialize', {protocolVersion: 1, clientCapabilities: {fs: {readTextFile: false, writeTextFile: false}, terminal: false}, clientInfo: {name: 'pharness', version: '0.14'}})
    const opened = await rpc('session/new', {cwd, mcpServers})
    session = opened.sessionId
    if (typeof session !== 'string' || !session) throw Error('ACP 未返回会话编号')
    const categories = {model: ['model'], effort: ['thought_level', 'effort', 'reasoning_effort']}
    function offered(what) {
      const option = (opened.configOptions || []).find(o => categories[what].includes(o.category) || categories[what].includes(o.id))
      const flatten = items => items.flatMap(item => item.options ? flatten(item.options) : [item])
      const choices = option ? flatten(option.options || []) : what === 'model' ? (opened.models?.availableModels || []).map(m => ({value: m.modelId, name: m.name})) : []
      return {option, choices}
    }
    const selectedModel = offered('model').option?.currentValue || opened.models?.currentModelId
    if (typeof selectedModel === 'string') activeModel = selectedModel
    if (prompt === null) {
      finished = true
      return {model: activeModel, models: offered('model').choices.map(c => c.value).filter(v => typeof v === 'string')}
    }
    async function pick(what, value) {
      const {option, choices} = offered(what)
      const low = value.toLowerCase()
      let hits = choices.filter(c => c.value === value || c.name === value)
      if (!hits.length) hits = choices.filter(c => String(c.value).toLowerCase() === low || String(c.name).toLowerCase() === low)
      if (!hits.length) hits = choices.filter(c => String(c.value).toLowerCase().includes(low))
      // 自定义供应商可能不出现在模型清单里，完整名称由助手确认。
      const full = what === 'model' && !hits.length && /^[^\s/]+\/\S+$/.test(value)
      if (hits.length !== 1 && !full) throw Error('ACP 模型或推理深度不在可选列表中')
      const selected = hits[0]?.value ?? value
      const set = option
        ? await rpc('session/set_config_option', {sessionId: session, configId: option.id, value: selected})
        : await rpc('session/set_model', {sessionId: session, modelId: selected})
      const actual = (set.configOptions || []).find(o => o.id === option?.id)?.currentValue ?? set.models?.currentModelId
      if (full && actual !== undefined && actual !== selected) throw Error('ACP 模型或推理深度不在可选列表中')
      if (what === 'model') activeModel = typeof actual === 'string' ? actual : selected
    }
    if (model) await pick('model', model)
    if (effort && effort !== 'none' && (firm || offered('effort').choices.some(c => c.value === effort))) {
      try { await pick('effort', effort) } catch (e) { if (firm || failure) throw e }
    }
    const result = await rpc('session/prompt', {sessionId: session, prompt: [{type: 'text', text: prompt}]})
    if (failure) throw failure
    const current = parts.join('').trim(), answer = current || previous
    if (!answer) throw Object.assign(Error('The ACP assistant returned no answer. Check the assistant in a terminal for details.' +
      (result.stopReason && result.stopReason !== 'end_turn' ? ' ' + safeError(result.stopReason) : '')), {model: activeModel})
    finished = true
    const problems = result.stopReason != null && result.stopReason !== 'end_turn' ? ['The assistant stopped before completing its answer (' + safeError(result.stopReason) + ').'] : []
    if (current ? cut : previousCut) problems.push(outputWarning(limit))
    return {answer, session, model: activeModel, problems}
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abort)
    const completed = finished
    finished = true
    if (session && !completed) {
      // Give the peer a bounded chance to receive cancellation before forcefully reaping it.
      try { send({method: 'session/cancel', params: {sessionId: session}}); await new Promise(done => { child.once('close', done); setTimeout(done, 500) }) } catch {}
    }
    fail(failure || cancelledError())
    await killTree(child)
  }
}
