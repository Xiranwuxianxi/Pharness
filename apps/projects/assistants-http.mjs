import {timeoutError, cancelledError, MAX_OUTPUT} from './assistants-process.mjs'
import {safeError} from './cast-output.mjs'

// OpenAI-compatible /chat/completions members. No child process is ever started here.
const SYSTEM = 'You are an HTTP assistant in a local pool of collaborating assistants. You have no file or command tools. ' +
  'Answer directly using only the task and context provided. Never claim to have read files, run commands or taken actions you did not take. ' +
  'State clearly where you are unsure.'
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const ERROR_BODY_CHARS = 4096

// Returns the full /chat/completions URL, or throws one of the gateway's user-facing messages.
export function chatEndpoint(input) {
  let url
  try { url = new URL(String(input ?? '').trim()) } catch { throw Error('请输入完整的 API 基础地址') }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) throw Error('请使用 HTTPS 或本机回环地址')
  if (url.username || url.password || url.search || url.hash) throw Error('请将凭据单独放在密钥栏')
  const base = url.href.replace(/\/+$/, '')
  return /\/chat\/completions$/.test(base) ? base : base + '/chat/completions'
}

function apiKey(member, env) {
  const value = member.key_env ? env[member.key_env] : env.OPENAI_API_KEY || env.API_KEY
  return typeof value === 'string' ? value.trim() : ''
}

function maxTokens(value) {
  return Number.isInteger(value) && value > 0 ? Math.min(value, 8192) : 4096
}

// Reads at most `limit` bytes. Larger bodies are cut short instead of buffered.
async function readBody(res, limit) {
  if (!res.body) return {text: '', over: false}
  const reader = res.body.getReader(), decoder = new TextDecoder()
  let text = '', bytes = 0, over = false
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) { over = true; break }
      text += decoder.decode(value, {stream: true})
    }
    text += decoder.decode()
  } finally {
    if (over) try { await reader.cancel() } catch {}
  }
  return {text, over}
}

function detailOf(text) {
  let detail = text
  try {
    const data = JSON.parse(text)
    const error = data?.error
    detail = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : typeof data?.message === 'string' ? data.message : text
  } catch {}
  return String(detail).slice(0, ERROR_BODY_CHARS)
}

function answerOf(data) {
  const choice = Array.isArray(data?.choices) ? data.choices[0] : undefined
  let content = choice?.message?.content
  if (Array.isArray(content)) content = content.map(part => typeof part === 'string' ? part : part?.type === 'text' && typeof part.text === 'string' ? part.text : '').join('')
  if (typeof content !== 'string' || !content.trim()) content = choice?.text
  return typeof content === 'string' ? content.trim() : ''
}

export async function callHttp({member, env = process.env, prompt, timeoutMs = 120000, signal}) {
  if (signal?.aborted) throw cancelledError()
  const endpoint = chatEndpoint(member.url)
  const model = typeof member.model === 'string' ? member.model.trim() : ''
  if (!model) throw Error('助手配置格式无效，请检查 config.json')
  const key = apiKey(member, env)
  const headers = {'Content-Type': 'application/json', Accept: 'application/json'}
  if (key) headers.Authorization = 'Bearer ' + key
  const body = JSON.stringify({
    model,
    messages: [{role: 'system', content: SYSTEM}, {role: 'user', content: prompt}],
    max_tokens: maxTokens(member.max_tokens),
    stream: false
  })
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = signal ? AbortSignal.any([timeout, signal]) : timeout
  // Never echo the key, headers or request body; the key is also stripped from server-provided text.
  const scrub = text => {
    let out = String(text ?? '').replace(/\s+/g, ' ').trim()
    if (key) out = out.split(key).join('***')
    return safeError(out).replace(/\s+/g, ' ')
  }
  const interrupted = e => {
    if (signal?.aborted) return cancelledError()
    if (timeout.aborted) return timeoutError()
    return e
  }
  try {
    let res
    try {
      res = await fetch(endpoint, {method: 'POST', headers, body, redirect: 'error', signal: combined})
    } catch (e) {
      const stopped = interrupted(e)
      if (stopped !== e) throw stopped
      const cause = e?.cause?.code || e?.cause?.message || e?.message || ''
      throw Error('HTTP 助手请求失败：' + scrub(cause))
    }
    if (!res.ok) {
      const {text} = await readBody(res, ERROR_BODY_CHARS * 4)
      const detail = scrub(detailOf(text.slice(0, ERROR_BODY_CHARS)))
      throw Error('HTTP 助手请求失败：HTTP ' + res.status + (detail && detail !== '未知错误' ? ' ' + detail : ''))
    }
    // JSON escaping can inflate the body, so allow headroom before the answer itself is measured.
    const {text, over} = await readBody(res, MAX_OUTPUT * 4)
    if (over) throw Error('助手输出过长，进程已被终止')
    let data
    try { data = JSON.parse(text) } catch { throw Error('助手未返回有效结果，请检查本机助手状态。') }
    const answer = answerOf(data)
    if (!answer) throw Error('助手未返回有效结果，请检查本机助手状态。')
    if (Buffer.byteLength(answer) > MAX_OUTPUT) throw Error('助手输出过长，进程已被终止')
    return {answer, problems: []}
  } catch (e) {
    throw interrupted(e)
  }
}
