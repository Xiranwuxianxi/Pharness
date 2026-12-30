import {acpPermission} from './access.mjs'
import {startProcess, killTree, timeoutError, cancelledError, MAX_OUTPUT, AUTH_RE, bridgeScript, bridgeEnv} from './assistants-process.mjs'
import {safeError} from './cast-output.mjs'

// ACP uses newline-delimited JSON-RPC. Each call owns its process and session.
export async function callAcp({cmd, env, cwd, prompt, model = '', effort = '', firm = false, timeoutMs = 120000, signal, strict = false, bridge}) {
  if (signal?.aborted) throw cancelledError()
  const mcpServers = bridge ? [{name: 'pharness', command: process.execPath, args: [bridgeScript],
    env: Object.entries(bridgeEnv(bridge)).map(([name, value]) => ({name, value}))}] : []
  const child = startProcess(cmd, {cwd, env})
  let sequence = 0, session = '', buffer = '', stderr = '', bytes = 0, parts = [''], failure, finished = false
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
        throw Error((e?.code === -32000 || AUTH_RE.test(detail) ? '助手需要登录，请先在终端登录：' : 'ACP 请求失败：') + detail)
      }
      return message.result || {}
    })
  }
  function onMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return
    const method = message.method, params = message.params || {}
    if (method === 'session/update' && !failure && (!params.sessionId || params.sessionId === session)) {
      const u = params.update || {}
      if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') parts[parts.length - 1] += String(u.content.text ?? '')
      else if (u.sessionUpdate === 'tool_call') parts.push('')
    } else if (method === 'session/request_permission' && Object.hasOwn(message, 'id')) {
      const name = params.toolCall?.name ?? params.toolCall?.title
      const bridged = bridge && typeof name === 'string' && /^mcp__pharness__[a-z0-9_-]+$/i.test(name)
      const option = acpPermission(bridged ? {...params, toolCall: {...params.toolCall, kind: 'read'}} : params, strict)
      const allowed = !failure && (!params.sessionId || params.sessionId === session) && option
      send({id: message.id, result: {outcome: allowed ? {outcome: 'selected', optionId: option.optionId} : {outcome: 'cancelled'}}})
    } else if (method && Object.hasOwn(message, 'id')) {
      send({id: message.id, error: {code: -32601, message: 'Method not offered by this client'}})
    } else if (!method && pending.has(message.id)) {
      const item = pending.get(message.id)
      pending.delete(message.id); item.resolve(message)
    }
  }
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    bytes += Buffer.byteLength(chunk)
    if (bytes > MAX_OUTPUT) { fail(Error('助手输出过长，进程已被终止')); return }
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
      let message
      try { message = JSON.parse(line) } catch { continue }
      try { onMessage(message) } catch (e) { fail(e) }
    }
  })
  child.stderr.on('data', chunk => {
    bytes += Buffer.byteLength(chunk); stderr = (stderr + chunk).slice(-4096)
    if (bytes > MAX_OUTPUT) fail(Error('助手输出过长，进程已被终止'))
  })
  child.once('error', fail)
  child.stdin.on('error', fail)
  const exited = () => {
    if (!finished) fail(Error('ACP 助手中途退出：' + safeError(stderr || '助手未返回有效结果，请检查本机助手状态。')))
  }
  child.once('exit', exited)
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
    async function pick(what, value) {
      const {option, choices} = offered(what)
      const low = value.toLowerCase()
      let hits = choices.filter(c => c.value === value || c.name === value)
      if (!hits.length) hits = choices.filter(c => String(c.value).toLowerCase() === low || String(c.name).toLowerCase() === low)
      if (!hits.length) hits = choices.filter(c => String(c.value).toLowerCase().includes(low))
      if (hits.length !== 1) throw Error('ACP 模型或推理深度不在可选列表中')
      if (option) await rpc('session/set_config_option', {sessionId: session, configId: option.id, value: hits[0].value})
      else await rpc('session/set_model', {sessionId: session, modelId: hits[0].value})
    }
    if (model) await pick('model', model)
    if (effort && effort !== 'none' && (firm || offered('effort').choices.some(c => c.value === effort))) {
      try { await pick('effort', effort) } catch (e) { if (firm || failure) throw e }
    }
    const result = await rpc('session/prompt', {sessionId: session, prompt: [{type: 'text', text: prompt}]})
    if (failure) throw failure
    const answer = parts.map(s => s.trim()).findLast(Boolean) || ''
    if (!answer) throw Error('助手未返回有效结果，请检查本机助手状态。')
    finished = true
    return {answer, session, problems: result.stopReason != null && result.stopReason !== 'end_turn' ? [String(result.stopReason)] : []}
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abort)
    const completed = finished
    finished = true
    if (session && !completed) {
      // Give the peer a bounded chance to receive cancellation before forcefully reaping it.
      try { send({method: 'session/cancel', params: {sessionId: session}}); await new Promise(done => setTimeout(done, 100)) } catch {}
    }
    fail(failure || cancelledError())
    await killTree(child)
  }
}
