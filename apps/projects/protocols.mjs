export const PROTOCOLS = Object.freeze(['openai', 'responses', 'anthropic', 'gemini', 'ollama'])

const endpoints = {
  openai: '/chat/completions', responses: '/responses', anthropic: '/messages', ollama: '/api/chat',
}
const modelPaths = { anthropic: '/models?limit=1000', gemini: '/models?pageSize=1000', ollama: '/api/tags' }
const list = value => Array.isArray(value) ? value : []
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const stripSlashes = value => value.replace(/\/+$/, '')
const modelName = value => value.replace(/^models\//, '')

export function guessProtocol(base) {
  let url
  try {
    url = new URL(/^[a-z][\w+.-]*:\/\//i.test(base) ? base : `http://${base}`)
  } catch {
    return 'openai'
  }
  const path = stripSlashes(url.pathname.toLowerCase())
  if (url.hostname === 'api.anthropic.com' || /\/anthropic(?:\/v1)?$/.test(path)) return 'anthropic'
  if (url.hostname === 'generativelanguage.googleapis.com' && !path.includes('/openai')) return 'gemini'
  if (url.port === '11434' && !path.includes('/v1')) return 'ollama'
  return 'openai'
}

export function cleanBase(protocol, base) {
  const [address] = base.trim().split(/[?#]/, 1)
  const [, origin, pathname] = /^(\w[\w+.-]*:\/\/[^/]+)(.*)$/.exec(address) ?? [null, '', address]
  const suffix = /\/(?:models\/[^/]+:(?:streamGenerateContent|generateContent)|chat\/completions|api\/(?:chat|tags)|models|responses|messages)$/i
  const path = stripSlashes(stripSlashes(pathname).replace(suffix, ''))
  const defaultPath = protocol === 'anthropic' ? '/v1' : protocol === 'gemini' ? '/v1beta' : ''
  return origin + (path || defaultPath)
}

function headersFor(protocol, key) {
  if (protocol === 'anthropic') {
    return { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
  }
  if (!key) return {}
  return protocol === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` }
}

function textOf(content) {
  if (typeof content === 'string') return content
  return list(content).filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('')
}

function jsonOrText(value) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}

function toolArguments(value) {
  if (value == null || value === '') return {}
  const parsed = jsonOrText(value)
  if (!record(parsed)) throw new TypeError('Tool arguments must be a JSON object')
  return parsed
}

function argumentString(value) {
  return typeof value === 'string' ? value : JSON.stringify(value ?? {})
}

function messageParts(content, makeText, makeImage) {
  if (typeof content === 'string') return content ? [makeText(content)] : []
  return list(content).flatMap(part => {
    if (part?.type === 'text' && part.text) return [makeText(part.text)]
    if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') return [makeImage(part.image_url)]
    return []
  })
}

function inlineImage(url) {
  const match = /^data:(image\/[\w.+-]+);base64,([a-z0-9+/]+={0,2})$/i.exec(url)
  if (!match) throw new TypeError('Expected a base64 image data URL')
  return { mimeType: match[1], data: match[2] }
}

function appendTurn(turns, role, key, parts) {
  if (!parts.length) return
  const previous = turns.at(-1)
  if (previous?.role === role) previous[key].push(...parts)
  else turns.push({ role, [key]: parts })
}

const schemaKeys = new Set([
  'type', 'format', 'title', 'description', 'nullable', 'enum', 'required', 'propertyOrdering',
  'minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength', 'pattern',
  'minProperties', 'maxProperties', 'default', 'example',
])

function geminiSchema(schema) {
  if (!record(schema)) return {}
  const out = Object.fromEntries(Object.entries(schema).filter(([key]) => schemaKeys.has(key)))
  if (Array.isArray(out.type)) {
    const types = out.type.filter(type => type !== 'null')
    if (types.length !== out.type.length) out.nullable = true
    if (types.length === 1) out.type = types[0]
    else {
      delete out.type
      if (types.length) out.anyOf = types.map(type => ({ type }))
    }
  }
  if (record(schema.properties)) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, geminiSchema(value)]))
  }
  if (record(schema.items)) out.items = geminiSchema(schema.items)
  if (Array.isArray(schema.anyOf)) out.anyOf = schema.anyOf.map(geminiSchema)
  return out
}

function syntheticId(protocol, index) {
  return `call_${protocol}_${index}`
}

function geminiId(id) {
  // 只回传服务端发过的关联 ID。
  return id && !/^call_gemini_\d+(?:_\d+)?$/.test(id) ? { id } : {}
}

function toolName(message, names) {
  const name = names.get(message.tool_call_id)
  if (!name) throw new TypeError('Tool result has no matching function call')
  return name
}

function encodeResponses(body, messages, instructions, functions) {
  const input = []
  for (const message of messages) {
    if (message.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: message.tool_call_id,
        output: typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '') })
      continue
    }
    if (message.role === 'user') {
      const content = typeof message.content === 'string' ? message.content : messageParts(message.content,
        text => ({ type: 'input_text', text }),
        ({ url, detail }) => ({ type: 'input_image', image_url: url, detail: detail ?? 'auto' }))
      if (content.length) input.push({ role: 'user', content })
    } else if (message.role === 'assistant') {
      const content = textOf(message.content)
      if (content) input.push({ role: 'assistant', content })
      for (const call of list(message.tool_calls)) {
        input.push({ type: 'function_call', call_id: call.id, name: call.function.name,
          arguments: argumentString(call.function.arguments) })
      }
    }
  }
  return {
    model: body.model, input, store: false,
    ...(instructions && { instructions }),
    ...(body.stream !== undefined && { stream: body.stream }),
    // 低于 16 会被拒绝。
    ...(body.max_tokens !== undefined && { max_output_tokens: Math.max(16, body.max_tokens) }),
    ...(body.reasoning_effort && { reasoning: { effort: body.reasoning_effort } }),
    ...(functions.length && { tools: functions.map(tool => ({ ...tool, type: 'function', strict: tool.strict ?? false })),
      ...(body.tool_choice === 'auto' && { tool_choice: 'auto' }) }),
  }
}

function encodeAnthropic(body, messages, system, functions) {
  const turns = []
  for (const message of messages) {
    const parts = messageParts(message.content, text => ({ type: 'text', text }), ({ url }) => {
      if (/^https?:\/\//i.test(url)) return { type: 'image', source: { type: 'url', url } }
      const { mimeType, data } = inlineImage(url)
      return { type: 'image', source: { type: 'base64', media_type: mimeType, data } }
    })
    if (message.role === 'tool') {
      const content = typeof message.content === 'string' ? message.content : parts
      appendTurn(turns, 'user', 'content', [{ type: 'tool_result', tool_use_id: message.tool_call_id, content }])
    } else if (message.role === 'user' || message.role === 'assistant') {
      for (const call of list(message.tool_calls)) {
        parts.push({ type: 'tool_use', id: call.id, name: call.function.name, input: toolArguments(call.function.arguments) })
      }
      appendTurn(turns, message.role, 'content', parts)
    }
  }
  return {
    model: body.model, messages: turns, max_tokens: body.max_tokens ?? 4096,
    ...(system && { system }),
    ...(body.stream !== undefined && { stream: body.stream }),
    ...(functions.length && {
      tools: functions.map(({ name, description, parameters }) => ({ name,
        ...(description !== undefined && { description }), input_schema: parameters ?? { type: 'object' } })),
      ...(body.tool_choice === 'auto' && { tool_choice: { type: 'auto' } }),
    }),
  }
}

function encodeGemini(body, messages, system, functions) {
  const contents = []
  const names = new Map()
  for (const message of messages) {
    if (message.role === 'tool') {
      const name = toolName(message, names)
      const output = jsonOrText(message.content)
      const response = record(output) ? output : { output: output === undefined ? '' : output }
      appendTurn(contents, 'user', 'parts', [{ functionResponse: { name, response, ...geminiId(message.tool_call_id) } }])
      continue
    }
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const parts = messageParts(message.content, text => ({ text }), ({ url }) => ({ inlineData: inlineImage(url) }))
    for (const call of list(message.tool_calls)) {
      const { name, arguments: args } = call.function
      names.set(call.id, name)
      const signature = call.extra_content?.google?.thought_signature
      parts.push({ functionCall: { name, args: toolArguments(args), ...geminiId(call.id) },
        ...(typeof signature === 'string' && { thoughtSignature: signature }) })
    }
    appendTurn(contents, message.role === 'assistant' ? 'model' : 'user', 'parts', parts)
  }
  return {
    contents,
    ...(system && { systemInstruction: { parts: [{ text: system }] } }),
    ...(body.max_tokens !== undefined && { generationConfig: { maxOutputTokens: body.max_tokens } }),
    ...(functions.length && { tools: [{ functionDeclarations: functions.map(({ name, description, parameters }) => ({
      name, ...(description !== undefined && { description }), ...(parameters && { parameters: geminiSchema(parameters) }),
    })) }], ...(body.tool_choice === 'auto' && { toolConfig: { functionCallingConfig: { mode: 'AUTO' } } }) }),
  }
}

function encodeOllama(body, functions) {
  const names = new Map()
  const messages = list(body.messages).map(message => {
    const output = { role: message.role, content: textOf(message.content) }
    const images = list(message.content).filter(part => part?.type === 'image_url')
      .map(part => inlineImage(part.image_url?.url).data)
    if (images.length) output.images = images
    const calls = list(message.tool_calls)
    if (calls.length) output.tool_calls = calls.map(call => {
      const { name, arguments: args } = call.function
      names.set(call.id, name)
      return { function: { name, arguments: toolArguments(args) } }
    })
    if (message.role === 'tool') output.tool_name = toolName(message, names)
    return output
  })
  // Ollama 默认开启流式，须显式传入调用端的选择。
  return { model: body.model, messages, stream: body.stream ?? false,
    ...(body.max_tokens !== undefined && { options: { num_predict: body.max_tokens } }),
    ...(functions.length && { tools: functions.map(({ name, description, parameters }) => ({
      type: 'function', function: { name, ...(description !== undefined && { description }), ...(parameters && { parameters }) },
    })) }),
  }
}

export function encodeChat(protocol, body, key) {
  if (!PROTOCOLS.includes(protocol)) throw new TypeError(`Unknown protocol: ${protocol}`)
  const headers = headersFor(protocol, key)
  const path = protocol === 'gemini'
    ? `/models/${encodeURIComponent(modelName(body.model))}:${body.stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`
    : endpoints[protocol]
  if (protocol === 'openai') return { path, headers, body }
  const messages = list(body.messages).filter(message => message?.role && message.role !== 'system')
  const system = list(body.messages).filter(message => message?.role === 'system').map(message => textOf(message.content))
    .filter(Boolean).join('\n\n')
  const tools = list(body.tools).filter(tool => tool?.type === 'function' && tool.function?.name).map(tool => tool.function)
  if (protocol === 'responses') body = encodeResponses(body, messages, system, tools)
  else if (protocol === 'anthropic') body = encodeAnthropic(body, messages, system, tools)
  else if (protocol === 'gemini') body = encodeGemini(body, messages, system, tools)
  else body = encodeOllama(body, tools)
  return { path, headers, body }
}

function assertNoError(json, event) {
  const response = json?.response
  const raw = json?.error ?? response?.error
    ?? (event === 'error' || json?.type === 'error' || json?.type === 'response.error' ? json : undefined)
  if (raw == null) return
  const error = new Error(typeof raw === 'string' ? raw : raw.message ?? 'Provider error')
  error.providerError = raw
  const status = [raw.status, raw.status_code, raw.code, json.status, json.status_code, json.code, response?.status, response?.status_code]
    .find(value => Number.isFinite(value) || (typeof value === 'string' && /^\d+$/.test(value)))
  if (status !== undefined) error.status = Number(status)
  throw error
}

const finite = value => Number.isFinite(value) ? value : undefined

function normalizedUsage(protocol, usage) {
  let prompt, completion, cached, creation
  switch (protocol) {
    case 'openai':
      prompt = usage?.prompt_tokens
      completion = usage?.completion_tokens
      cached = usage?.prompt_tokens_details?.cached_tokens
      break
    case 'responses':
      prompt = usage?.input_tokens
      completion = usage?.output_tokens
      cached = usage?.input_tokens_details?.cached_tokens
      break
    case 'anthropic':
      prompt = usage?.input_tokens
      completion = usage?.output_tokens
      cached = usage?.cache_read_input_tokens
      creation = usage?.cache_creation_input_tokens
      break
    case 'gemini':
      prompt = usage?.promptTokenCount
      completion = usage?.candidatesTokenCount
      cached = usage?.cachedContentTokenCount
      break
    case 'ollama':
      prompt = usage?.prompt_eval_count
      completion = usage?.eval_count
      break
  }
  if (![prompt, completion, cached, creation].some(Number.isFinite)) return null
  return { prompt_tokens: (finite(prompt) ?? 0) + (protocol === 'anthropic' ? (finite(cached) ?? 0) + (finite(creation) ?? 0) : 0),
    completion_tokens: finite(completion) ?? 0,
    ...(Number.isFinite(cached) && { prompt_tokens_details: { cached_tokens: cached } }) }
}

function chatResult(protocol, text, calls, usage) {
  const message = { role: 'assistant', content: text || null }
  const valid = calls.filter(call => typeof call.name === 'string' && call.name)
  const reserved = new Set(valid.map(call => call.id).filter(id => typeof id === 'string' && id))
  const used = new Set()
  if (valid.length) message.tool_calls = valid.map(({ id, name, args, extra }, index) => {
    if (typeof id !== 'string' || !id || used.has(id)) {
      const base = syntheticId(protocol, index)
      id = base
      for (let suffix = 1; reserved.has(id) || used.has(id); suffix++) id = `${base}_${suffix}`
    }
    used.add(id)
    return { id, type: 'function', function: { name, arguments: argumentString(args) }, ...(extra && { extra_content: extra }) }
  })
  return { choices: [{ message }], usage: normalizedUsage(protocol, usage) }
}

function openaiCall(call) {
  return { id: call?.id, name: call?.function?.name, args: call?.function?.arguments, extra: call?.extra_content }
}

function responsesCall(call) {
  // 输出项 ID 不能作为工具结果的 call_id。
  return { id: call.call_id, name: call.name, args: call.arguments }
}

function geminiCall(part) {
  const { id, name, args } = part.functionCall
  const signature = part.thoughtSignature
  return { id, name, args, extra: typeof signature === 'string' ? { google: { thought_signature: signature } } : undefined }
}

function firstChoice(choices) {
  return list(choices).find(choice => choice?.index === 0) ?? list(choices)[0]
}

function responseText(item) {
  return list(item?.content).filter(part => part?.type === 'output_text' && typeof part.text === 'string')
    .map(part => part.text).join('')
}

function geminiParts(json) {
  return list(firstChoice(json?.candidates)?.content?.parts)
}

export function decodeChat(protocol, json) {
  assertNoError(json)
  let text = '', calls = [], usage = json?.usage
  if (protocol === 'openai') {
    const message = firstChoice(json?.choices)?.message
    text = textOf(message?.content)
    calls = list(message?.tool_calls).map(openaiCall)
  } else if (protocol === 'responses') {
    for (const item of list(json?.output)) {
      if (item?.type === 'message') text += responseText(item)
      if (item?.type === 'function_call') calls.push(responsesCall(item))
    }
    if (!text && typeof json?.output_text === 'string') text = json.output_text
  } else if (protocol === 'anthropic') {
    for (const part of list(json?.content)) {
      if (part?.type === 'text' && typeof part.text === 'string') text += part.text
      if (part?.type === 'tool_use') calls.push({ id: part.id, name: part.name, args: part.input })
    }
  } else if (protocol === 'gemini') {
    for (const part of geminiParts(json)) {
      if (!part?.thought && typeof part?.text === 'string') text += part.text
      if (record(part?.functionCall)) calls.push(geminiCall(part))
    }
    usage = json?.usageMetadata
  } else if (protocol === 'ollama') {
    text = textOf(json?.message?.content)
    calls = list(json?.message?.tool_calls).map(openaiCall)
    usage = json
  }
  const out=chatResult(protocol,text,calls,usage)
  if((protocol==='anthropic'&&json?.stop_reason==='max_tokens')||
    (protocol==='gemini'&&firstChoice(json?.candidates)?.finishReason==='MAX_TOKENS')||
    (protocol==='responses'&&json?.incomplete_details?.reason==='max_output_tokens')||
    (protocol==='ollama'&&json?.done_reason==='length')||
    (protocol==='openai'&&firstChoice(json?.choices)?.finish_reason==='length'))out.choices[0].finish_reason='length'
  return out
}

function streamTool(calls, index) {
  if (!calls.has(index)) calls.set(index, {})
  return calls.get(index)
}

function appendArguments(call, delta) {
  if (typeof delta !== 'string') return
  call.args = (call.hasArgumentDeltas ? call.args : '') + delta
  call.hasArgumentDeltas = true
}

function streamResponses(json, type, state) {
  const { calls, append, responseItems } = state
  if (type === 'response.output_text.delta') append(json.delta)
  if ((type === 'response.output_item.added' || type === 'response.output_item.done') && json.item?.type === 'function_call') {
    const item = json.item
    const linkedIndex = responseItems.get(item.id)
    const index = json.output_index ?? linkedIndex ?? item.id ?? calls.size
    if (item.id != null) responseItems.set(item.id, index)
    if (linkedIndex != null && linkedIndex !== index && calls.has(linkedIndex)) {
      calls.set(index, calls.get(linkedIndex))
      calls.delete(linkedIndex)
    }
    const call = streamTool(calls, index)
    const itemCall = responsesCall(item)
    call.id = itemCall.id ?? call.id
    call.name = itemCall.name ?? call.name
    if (itemCall.args != null && (!call.hasArgumentDeltas || (type.endsWith('.done') && itemCall.args))) {
      call.args = itemCall.args
      call.hasArgumentDeltas = false
    }
  }
  if (type === 'response.function_call_arguments.delta' || type === 'response.function_call_arguments.done') {
    const index = json.output_index ?? responseItems.get(json.item_id) ?? json.item_id ?? 0
    if (json.item_id != null) responseItems.set(json.item_id, index)
    const call = streamTool(calls, index)
    if (type.endsWith('.delta')) appendArguments(call, json.delta)
    else if (typeof json.arguments === 'string') call.args = json.arguments
  }
  if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') {
    const output = list(json.response?.output)
    const finalText = output.filter(item => item?.type === 'message').map(responseText).join('') || json.response?.output_text
    if (typeof finalText === 'string' && finalText.startsWith(state.text)) append(finalText.slice(state.text.length))
    const finalCalls = output.filter(item => item?.type === 'function_call').map(responsesCall)
    if (finalCalls.length) {
      calls.clear()
      for (const [index, call] of finalCalls.entries()) calls.set(index, call)
    }
    state.captureUsage(json.response?.usage)
    return true
  }
  return false
}

function streamEvent(protocol, json, event, state) {
  assertNoError(json, event)
  if (!record(json)) return false
  const { calls, append, captureUsage } = state
  if (protocol === 'openai') {
    const choice = list(json.choices).find(choice => choice?.index === 0 || choice?.index == null)
    const delta = choice?.delta
    append(textOf(delta?.content))
    for (const [position, part] of list(delta?.tool_calls).entries()) {
      if (!record(part)) continue
      const call = streamTool(calls, part.index ?? position)
      if (part.id) call.id = part.id
      if (part.function?.name) call.name = (call.name ?? '') + part.function.name
      if (part.extra_content) call.extra = part.extra_content
      appendArguments(call, part.function?.arguments)
    }
    captureUsage(json.usage)
  } else if (protocol === 'responses') {
    return streamResponses(json, json.type ?? event, state)
  } else if (protocol === 'anthropic') {
    const type = json.type ?? event
    if (type === 'message_start') captureUsage(json.message?.usage)
    if (type === 'message_delta') captureUsage(json.usage)
    if (type === 'content_block_start') {
      const part = json.content_block
      if (part?.type === 'text') append(part.text)
      if (part?.type === 'tool_use') {
        Object.assign(streamTool(calls, json.index ?? calls.size), { id: part.id, name: part.name, args: part.input })
      }
    }
    if (type === 'content_block_delta') {
      if (json.delta?.type === 'text_delta') append(json.delta.text)
      if (json.delta?.type === 'input_json_delta') {
        appendArguments(streamTool(calls, json.index ?? 0), json.delta.partial_json)
      }
    }
    return type === 'message_stop'
  } else if (protocol === 'gemini') {
    for (const part of geminiParts(json)) {
      if (!part?.thought) append(part?.text)
      if (record(part?.functionCall)) calls.set(calls.size, geminiCall(part))
    }
    captureUsage(json.usageMetadata)
  } else if (protocol === 'ollama') {
    append(textOf(json.message?.content))
    for (const part of list(json.message?.tool_calls)) {
      const call = openaiCall(part)
      if (call.name) calls.set(calls.size, call)
    }
    captureUsage({ prompt_eval_count: json.prompt_eval_count, eval_count: json.eval_count })
    return json.done === true
  }
  return false
}

function abortError() {
  return new DOMException('The operation was aborted', 'AbortError')
}

function checkAbort(signal) {
  if (signal?.aborted) throw abortError()
}

function readChunk(read, signal) {
  if (!signal) return read()
  let abort
  return new Promise((resolve, reject) => {
    abort = () => reject(abortError())
    signal.addEventListener('abort', abort, { once: true })
    checkAbort(signal)
    Promise.resolve(read()).then(resolve, reject)
  }).finally(() => signal.removeEventListener('abort', abort))
}

function stopReading(close) {
  // 迭代器可能仍在等待数据，取消时不能等待它返回。
  try { Promise.resolve(close()).catch(() => {}) } catch {}
}

export async function decodeStream(protocol, stream, { onDelta, signal, maxBytes = 4194304 } = {}) {
  checkAbort(signal)
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Invalid maxBytes')
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const state = {
    text: '', calls: new Map(), responseItems: new Map(), usage: Object.create(null),
    append(delta) {
      if (typeof delta !== 'string' || !delta) return
      checkAbort(signal)
      state.text += delta
      onDelta?.(delta, state.text)
      checkAbort(signal)
    },
    captureUsage(usage) {
      for (const [key, value] of Object.entries(usage ?? {})) {
        if (value != null) state.usage[key] = value
      }
    },
  }
  let bytes = 0, partial = '', highSurrogate = '', skipLF = false
  let event = '', data = [], stopped = false, ended = false

  function decodeBytes(chunk) {
    bytes += chunk.byteLength
    if (bytes > maxBytes) throw new RangeError(`Stream exceeds maxBytes (${maxBytes})`)
    return decoder.decode(chunk, { stream: true })
  }

  function dispatch(payload, eventName) {
    if (payload.trim() === '[DONE]') stopped = true
    else if (payload.trim()) stopped = streamEvent(protocol, JSON.parse(payload), eventName, state)
  }

  function flushEvent() {
    if (data.length) dispatch(data.join('\n'), event)
    event = ''
    data = []
  }

  function line(value) {
    checkAbort(signal)
    if (protocol === 'ollama') dispatch(value)
    else if (!value) flushEvent()
    else if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, ''))
    else if (value.startsWith('event:')) event = value.slice(6).replace(/^ /, '')
  }

  function consume(text) {
    if (!text || stopped) return
    let start = skipLF && text[0] === '\n' ? 1 : 0
    skipLF = false
    const breaks = /\r\n|[\r\n]/g
    breaks.lastIndex = start
    for (let match; !stopped && (match = breaks.exec(text));) {
      line(partial + text.slice(start, match.index))
      partial = ''
      start = breaks.lastIndex
      skipLF = start === text.length && match[0] === '\r'
    }
    if (!stopped) partial += text.slice(start)
  }

  const reader = typeof stream?.getReader === 'function' ? stream.getReader() : null
  const iterator = reader ? null : stream[Symbol.asyncIterator]()
  const read = reader ? () => reader.read() : () => iterator.next()
  try {
    while (!stopped) {
      const { value, done } = await readChunk(read, signal)
      checkAbort(signal)
      if (done) {
        ended = true
        consume(decodeBytes(encoder.encode(highSurrogate)) + decoder.decode())
        if (partial && !stopped) line(partial)
        if (!stopped && protocol !== 'ollama') flushEvent()
        break
      }
      if (typeof value === 'string') {
        let chunk = highSurrogate + value
        const last = chunk.charCodeAt(chunk.length - 1)
        highSurrogate = last >= 0xD800 && last <= 0xDBFF ? chunk.slice(-1) : ''
        if (highSurrogate) chunk = chunk.slice(0, -1)
        consume(decodeBytes(encoder.encode(chunk)))
      } else {
        if (highSurrogate) consume(decodeBytes(encoder.encode(highSurrogate)))
        highSurrogate = ''
        consume(decodeBytes(value))
      }
      checkAbort(signal)
    }
    checkAbort(signal)
    const entries = [...state.calls]
    if (entries.every(([index]) => typeof index === 'number')) entries.sort(([a], [b]) => a - b)
    return chatResult(protocol, state.text, entries.map(([, call]) => call), state.usage)
  } finally {
    if (!ended) stopReading(reader ? () => reader.cancel() : () => iterator.return?.())
    reader?.releaseLock()
  }
}

export function modelsRequest(protocol, key) {
  return { path: modelPaths[protocol] ?? '/models', headers: headersFor(protocol, key) }
}

export function modelContextWindow(model){
 const fields=['context_length','context_window','max_context_length','max_model_len','inputTokenLimit',
   'contextWindow','maxContextLength','maxContextWindow','contextLength','context_size','input_token_limit',
   'max_input_tokens','maxInputTokens','max_sequence_length','num_ctx']
 for(const group of [model,model?.top_provider,model?.limits,model?.top_provider?.limits,model?.details]){
   for(const field of fields){
     const raw=group?.[field]
     const n=typeof raw==='string'&&/^\d+$/.test(raw.trim())?Number(raw):raw
     if(Number.isSafeInteger(n)&&n>0)return n
   }
 }
 return null
}

export function decodeModels(protocol, json) {
  assertNoError(json)
  const models = list(protocol === 'gemini' || protocol === 'ollama' ? json?.models : json?.data)
  const data = []
  for (const model of models) {
    const id = protocol === 'gemini' || protocol === 'ollama' ? model?.name : model?.id
    if (typeof id !== 'string' || !id) continue
    if (protocol === 'gemini' && !list(model.supportedGenerationMethods).includes('generateContent')) continue
    const length = modelContextWindow(model)
    data.push({ id: protocol === 'gemini' ? modelName(id) : id,
      ...(Number.isFinite(length) && { context_length: length }),
      ...(model.capabilities != null && { capabilities: model.capabilities }) })
  }
  return { data }
}
