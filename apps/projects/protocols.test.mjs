import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROTOCOLS, cleanBase, decodeChat, decodeModels, decodeStream, encodeChat, guessProtocol, modelsRequest } from './protocols.mjs'

const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }
const schema = { type: 'object', additionalProperties: false, properties: {
  area: { type: ['string', 'null'], additionalProperties: false }, additionalProperties: { type: 'number' },
  places: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { zip: { type: 'string' } } } },
} }
const functions = ['weather', 'clock'].map(name => ({ type: 'function', function: { name, description: name, parameters: schema } }))
const args = [{ area: '斯旺西' }, { area: '伦敦' }]
const results = ['{"ok":true}', '十二点']
const unanswered = { choices: [{ message: { role: 'assistant', content: null } }], usage: null }
const usage = { prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 2 } }
const ollamaUsage = { prompt_tokens: 10, completion_tokens: 3 }
const user = { role: 'user', content: '你好' }
const base = { model: 'sample', messages: [{ role: 'system', content: '规则' }, user], max_tokens: 100, reasoning_effort: 'low' }
const key = 'example-secret'
const signature = 'opaque+/== '

const headers = {
  openai: { Authorization: `Bearer ${key}` }, responses: { Authorization: `Bearer ${key}` },
  anthropic: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, gemini: { 'x-goog-api-key': key },
  ollama: { Authorization: `Bearer ${key}` },
}
const paths = { openai: '/chat/completions', responses: '/responses', anthropic: '/messages',
  gemini: '/models/sample:generateContent', ollama: '/api/chat' }
const usages = {
  openai: { usage },
  responses: { usage: { input_tokens: 10, output_tokens: 3, input_tokens_details: { cached_tokens: 2 } } },
  anthropic: { usage: { input_tokens: 4, output_tokens: 3, cache_creation_input_tokens: 4, cache_read_input_tokens: 2 } },
  gemini: { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, cachedContentTokenCount: 2 } },
  ollama: { prompt_eval_count: 10, eval_count: 3 },
}

const responseText = text => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
const geminiParts = (...parts) => ({ candidates: [{ content: { role: 'model', parts } }] })
const textReplies = {
  openai: { choices: [{ message: { content: '你好🌍', reasoning_content: '隐藏' } }] },
  responses: { output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: '隐藏' }] }, responseText('你好🌍')] },
  anthropic: { content: [{ type: 'thinking', thinking: '隐藏' }, { type: 'text', text: '你好🌍' }] },
  gemini: geminiParts({ text: '隐藏', thought: true }, { text: '你好🌍' }),
  ollama: { message: { content: '你好🌍', thinking: '隐藏' } },
}
const toolNames = functions.map(tool => tool.function.name)
const openaiTool = (index, id) => ({ id, type: 'function', function: { name: toolNames[index], arguments: JSON.stringify(args[index]) } })
const responsesTool = index => ({ id: `fc_${index}`, type: 'function_call', call_id: `call_${index}`,
  name: toolNames[index], arguments: JSON.stringify(args[index]) })
const anthropicTool = index => ({ type: 'tool_use', id: `toolu_${index}`, name: toolNames[index], input: args[index] })
const geminiTool = index => ({ functionCall: { ...(index === 1 && { id: 'provider-clock' }), name: toolNames[index], args: args[index] },
  ...(index === 0 && { thoughtSignature: signature }) })
const ollamaTool = index => ({ function: { name: toolNames[index], arguments: args[index] } })
const toolReplies = {
  openai: { choices: [{ message: { content: null, tool_calls: [openaiTool(0, 'first'), openaiTool(1)] } }] },
  responses: { output: [responsesTool(0), responsesTool(1)] },
  anthropic: { content: [anthropicTool(0), anthropicTool(1)] },
  gemini: geminiParts(geminiTool(0), geminiTool(1)),
  ollama: { message: { content: '', tool_calls: [ollamaTool(0), ollamaTool(1)] } },
}

function history(message) {
  return [user, message, ...message.tool_calls.map(({ id }, index) => ({ role: 'tool', tool_call_id: id, content: results[index] }))]
}

function verifyToolReply(reply) {
  const message = reply.choices[0].message
  assert.equal(message.content, null)
  assert.deepEqual(message.tool_calls.map(call => call.function.name), toolNames)
  assert.deepEqual(message.tool_calls.map(call => JSON.parse(call.function.arguments)), args)
  assert.equal(new Set(message.tool_calls.map(call => call.id)).size, 2)
  assert.ok(message.tool_calls.every(call => typeof call.id === 'string' && call.id && call.type === 'function'))
  return message
}

function verifyToolHistory(protocol, reply) {
  const message = verifyToolReply(reply)
  const request = encodeChat(protocol, { ...base, messages: history(message), tools: functions, tool_choice: 'auto' }).body
  const [first, second] = message.tool_calls
  if (protocol === 'openai') {
    assert.deepEqual(request.messages, history(message))
    assert.equal(request.tool_choice, 'auto')
  } else if (protocol === 'responses') {
    assert.deepEqual(request.input.slice(1), [responsesTool(0), responsesTool(1)].map(({ id, ...item }) => item)
      .concat(results.map((output, index) => ({ type: 'function_call_output', call_id: `call_${index}`, output }))))
    assert.deepEqual(request.tools[0], { ...functions[0].function, type: 'function', strict: false })
    assert.equal(request.tool_choice, 'auto')
  } else if (protocol === 'anthropic') {
    assert.deepEqual(request.messages.slice(1), [
      { role: 'assistant', content: [anthropicTool(0), anthropicTool(1)] },
      { role: 'user', content: results.map((content, index) => ({ type: 'tool_result', tool_use_id: `toolu_${index}`, content })) },
    ])
    assert.deepEqual(request.tools[0], { name: 'weather', description: 'weather', input_schema: schema })
    assert.deepEqual(request.tool_choice, { type: 'auto' })
  } else if (protocol === 'gemini') {
    assert.deepEqual(first.extra_content, { google: { thought_signature: signature } })
    assert.equal(second.id, 'provider-clock')
    assert.deepEqual(request.contents.slice(1), [
      { role: 'model', parts: [geminiTool(0), geminiTool(1)] },
      { role: 'user', parts: [{ functionResponse: { name: 'weather', response: { ok: true } } },
        { functionResponse: { id: 'provider-clock', name: 'clock', response: { output: '十二点' } } }] },
    ])
    assert.deepEqual(request.tools[0].functionDeclarations[0].parameters, { type: 'object', properties: {
      area: { type: 'string', nullable: true }, additionalProperties: { type: 'number' },
      places: { type: 'array', items: { type: 'object', properties: { zip: { type: 'string' } } } },
    } })
    assert.deepEqual(request.toolConfig, { functionCallingConfig: { mode: 'AUTO' } })
  } else {
    assert.deepEqual(request.messages.slice(1), [
      { role: 'assistant', content: '', tool_calls: [ollamaTool(0), ollamaTool(1)] },
      ...results.map((content, index) => ({ role: 'tool', tool_name: toolNames[index], content })),
    ])
    assert.deepEqual(request.tools, functions)
  }
}

const responseEvent = (type, fields) => ({ type: `response.${type}`, ...fields })
const anthropicDelta = (index, delta) => ({ type: 'content_block_delta', index, delta })
const openaiDelta = delta => ({ choices: [{ index: 0, delta }] })
const textEvents = {
  openai: [openaiDelta({ reasoning_content: '隐藏' }), openaiDelta({ content: '你' }), openaiDelta({ content: '好🌍' }),
    { choices: [], ...usages.openai }],
  responses: [responseEvent('reasoning_text.delta', { delta: '隐藏' }), responseEvent('output_text.delta', { delta: '你' }),
    responseEvent('output_text.delta', { delta: '好🌍' }), responseEvent('completed', { response: { ...textReplies.responses, ...usages.responses } })],
  anthropic: [{ type: 'message_start', message: { usage: { ...usages.anthropic.usage, output_tokens: 0 } } },
    anthropicDelta(0, { type: 'thinking_delta', thinking: '隐藏' }), anthropicDelta(1, { type: 'text_delta', text: '你' }),
    anthropicDelta(1, { type: 'text_delta', text: '好🌍' }), { type: 'message_delta', usage: { output_tokens: 3 } }, { type: 'message_stop' }],
  gemini: [geminiParts({ thought: true, text: '隐藏' }, { text: '你' }), { ...geminiParts({ text: '好🌍' }), ...usages.gemini }],
  ollama: [{ message: { content: '你', thinking: '隐藏' }, done: false }, { message: { content: '好🌍' } }, { done: true, ...usages.ollama }],
}
const toolEvents = {
  openai: [openaiDelta({ tool_calls: [{ index: 1, ...openaiTool(1) }] }),
    openaiDelta({ tool_calls: [{ index: 0, id: 'first', function: { name: 'weather', arguments: '{"area":' } }] }),
    openaiDelta({ tool_calls: [{ index: 0, function: { arguments: '"斯旺西"}' } }] })],
  responses: [responseEvent('output_item.added', { output_index: 1, item: { ...responsesTool(0), arguments: '' } }),
    responseEvent('function_call_arguments.delta', { item_id: 'fc_0', delta: '{"area":' }),
    responseEvent('output_item.added', { output_index: 2, item: { ...responsesTool(1), arguments: '' } }),
    responseEvent('function_call_arguments.delta', { output_index: 2, delta: JSON.stringify(args[1]) }),
    responseEvent('function_call_arguments.delta', { output_index: 1, delta: '"斯旺西"}' }),
    responseEvent('completed', { response: usages.responses })],
  anthropic: [0, 1].flatMap(index => [
    { type: 'content_block_start', index, content_block: { ...anthropicTool(index), input: {} } },
    anthropicDelta(index, { type: 'input_json_delta', partial_json: '{"area":' }),
    anthropicDelta(index, { type: 'input_json_delta', partial_json: JSON.stringify(args[index].area) + '}' }),
    { type: 'content_block_stop', index },
  ]).concat({ type: 'message_stop' }),
  gemini: [geminiParts(geminiTool(0)), geminiParts(geminiTool(1))],
  ollama: [0, 1].map(index => ({ message: { tool_calls: [{ function: { index: 0, ...ollamaTool(index).function } }] } })),
}

function serialize(protocol, events) {
  if (protocol === 'ollama') return events.map(event => JSON.stringify(event)).join('\r\n')
  return ': keepalive\r\n\r\n' + events.map(event => {
    const name = event.type ? `event: ${event.type}\r\n` : ''
    return `${name}data: ${JSON.stringify(event)}\r\n\r\n`
  }).join('') + (protocol === 'openai' ? 'data: [DONE]\r\n\r\n' : '')
}

async function* bytes(payload) {
  for (const byte of Buffer.from(payload)) yield Uint8Array.of(byte)
}

const modelPaths = {
  openai: '/models', responses: '/models', anthropic: '/models?limit=1000', gemini: '/models?pageSize=1000', ollama: '/api/tags',
}
const modelFixtures = {
  gemini: { models: [{ name: 'models/sample', inputTokenLimit: 1024, supportedGenerationMethods: ['generateContent'] },
    { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }, null] },
  ollama: { models: [{ name: 'sample', context_length: 1024 }, { model: 'ignore' }] },
}

for (const protocol of PROTOCOLS) {
  test(`${protocol} 普通请求和回复`, () => {
    const request = encodeChat(protocol, base, key)
    assert.equal(request.path, paths[protocol])
    assert.deepEqual(request.headers, headers[protocol])
    assert.deepEqual(encodeChat(protocol, base, '').headers, protocol === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {})
    const { body } = request
    if (protocol === 'openai') assert.deepEqual(body, base)
    if (protocol === 'responses') assert.deepEqual(body, { model: 'sample', input: [user], instructions: '规则',
      max_output_tokens: 100, store: false, reasoning: { effort: 'low' } })
    if (protocol === 'anthropic') assert.deepEqual(body, { model: 'sample', messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
      system: '规则', max_tokens: 100 })
    if (protocol === 'gemini') assert.deepEqual(body, { contents: [{ role: 'user', parts: [{ text: '你好' }] }],
      systemInstruction: { parts: [{ text: '规则' }] }, generationConfig: { maxOutputTokens: 100 } })
    if (protocol === 'ollama') assert.deepEqual(body, { model: 'sample', messages: base.messages, stream: false,
      options: { num_predict: 100 } })
    const reply = decodeChat(protocol, textReplies[protocol])
    assert.deepEqual(reply, { choices: [{ message: { role: 'assistant', content: '你好🌍' } }], usage: null })
  })

  test(`${protocol} 图片`, () => {
    const content = [{ type: 'text', text: '图' }, image]
    const body = encodeChat(protocol, { model: 'sample', messages: [{ role: 'user', content }] }).body
    if (protocol === 'openai') assert.deepEqual(body.messages[0].content, content)
    if (protocol === 'responses') assert.deepEqual(body.input[0].content, [
      { type: 'input_text', text: '图' }, { type: 'input_image', image_url: image.image_url.url, detail: 'auto' },
    ])
    if (protocol === 'anthropic') assert.deepEqual(body.messages[0].content, [
      { type: 'text', text: '图' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } },
    ])
    if (protocol === 'gemini') assert.deepEqual(body.contents[0].parts, [{ text: '图' }, { inlineData: { mimeType: 'image/png', data: 'YQ==' } }])
    if (protocol === 'ollama') assert.deepEqual(body.messages[0], { role: 'user', content: '图', images: ['YQ=='] })
  })

  test(`${protocol} 两个调用和两个工具结果往返`, () => {
    const reply = decodeChat(protocol, toolReplies[protocol])
    assert.deepEqual(reply, decodeChat(protocol, structuredClone(toolReplies[protocol])))
    verifyToolHistory(protocol, reply)
  })

  test(`${protocol} 正文流与用量`, async () => {
    const onDeltaCalls = []
    const reply = await decodeStream(protocol, bytes(serialize(protocol, textEvents[protocol])), {
      onDelta: (delta, full) => onDeltaCalls.push([delta, full]),
    })
    assert.deepEqual(onDeltaCalls, [['你', '你'], ['好🌍', '你好🌍']])
    const expected = decodeChat(protocol, { ...textReplies[protocol], ...usages[protocol] })
    assert.deepEqual(expected.usage, protocol === 'ollama' ? ollamaUsage : usage)
    assert.deepEqual(reply, expected)
  })

  test(`${protocol} 工具调用流`, async () => {
    const reply = await decodeStream(protocol, bytes(serialize(protocol, toolEvents[protocol])), {
      onDelta: () => assert.fail('工具参数不得触发正文回调'),
    })
    verifyToolHistory(protocol, reply)
    assert.deepEqual(reply.choices, decodeChat(protocol, toolReplies[protocol]).choices)
  })

  test(`${protocol} 空回复、坏数据和错误`, async () => {
    assert.deepEqual(decodeChat(protocol, null), unanswered)
    assert.deepEqual(decodeChat(protocol, { content: [null, { type: 'text', text: 9 }], choices: [null], output: [null] }), unanswered)
    const error = { message: 'bad request', status: 'INVALID_ARGUMENT', code: 400 }
    const matches = caught => {
      assert.equal(caught.message, error.message)
      assert.equal(caught.status, 400)
      assert.deepEqual(caught.providerError, error)
      return true
    }
    assert.throws(() => decodeChat(protocol, { error }), matches)
    await assert.rejects(decodeStream(protocol, bytes(serialize(protocol, [{ error }]))), matches)
    const malformed = protocol === 'ollama' ? 'x\n' : 'data: x\n\n'
    await assert.rejects(decodeStream(protocol, bytes(malformed)), SyntaxError)
  })

  test(`${protocol} 模型列表`, () => {
    assert.deepEqual(modelsRequest(protocol, key), { path: modelPaths[protocol], headers: headers[protocol] })
    const model = { id: 'sample', context_length: 1024, capabilities: ['vision'] }
    const fixture = modelFixtures[protocol] ?? { data: [model, null, { id: '' }] }
    const expected = fixture.data ? model : { id: 'sample', context_length: 1024 }
    assert.deepEqual(decodeModels(protocol, fixture), { data: [expected] })
    assert.deepEqual(decodeModels(protocol, null), { data: [] })
  })
}

test('协议猜测、基础地址清理与 Gemini 流式路径', () => {
  assert.ok(Object.isFrozen(PROTOCOLS))
  assert.deepEqual(PROTOCOLS, ['openai', 'responses', 'anthropic', 'gemini', 'ollama'])
  for (const [base, protocol] of [
    ['https://api.anthropic.com/v1', 'anthropic'], ['https://host/p/anthropic/v1/', 'anthropic'],
    ['https://host/p/anthropic', 'anthropic'], ['https://generativelanguage.googleapis.com/v1beta', 'gemini'],
    ['https://generativelanguage.googleapis.com/v1beta/openai/', 'openai'], ['http://localhost:11434/api/chat', 'ollama'],
    ['http://[::1]:11434/v1/chat/completions', 'openai'], ['https://api.openai.com/v1', 'openai'], ['http://:', 'openai'],
  ]) assert.equal(guessProtocol(base), protocol)
  for (const [protocol, base, expected] of [
    ['anthropic', 'https://api.anthropic.com/messages/', 'https://api.anthropic.com/v1'],
    ['anthropic', 'https://host/anthropic/v1/models?limit=12', 'https://host/anthropic/v1'],
    ['gemini', 'https://host/models/sample:generateContent/', 'https://host/v1beta'],
    ['gemini', 'https://host/v1/models/sample:streamGenerateContent?alt=sse', 'https://host/v1'],
    ['responses', 'https://host/v1/responses/', 'https://host/v1'],
    ['openai', 'https://host/v1/chat/completions///', 'https://host/v1'],
    ['ollama', 'http://localhost:11434/api/chat/', 'http://localhost:11434'],
    ['ollama', 'http://localhost:11434/api/tags', 'http://localhost:11434'],
  ]) assert.equal(cleanBase(protocol, base), expected)
  assert.equal(encodeChat('gemini', { ...base, model: 'models/sample', stream: true }, key).path,
    '/models/sample:streamGenerateContent?alt=sse')
  assert.equal(encodeChat('gemini', { ...base, model: 'x?secret=7' }, key).path, '/models/x%3Fsecret%3D7:generateContent')
})

test('Anthropic 合并相邻角色并把工具结果放在后续正文前', () => {
  const message = verifyToolReply(decodeChat('anthropic', toolReplies.anthropic))
  const messages = [user, user, ...history(message).slice(1), user]
  const body = encodeChat('anthropic', { model: 'sample', messages }).body
  assert.ok(body.max_tokens > 0)
  assert.deepEqual(body.messages.map(turn => turn.role), ['user', 'assistant', 'user'])
  assert.deepEqual(body.messages[0].content.map(part => part.type), ['text', 'text'])
  assert.deepEqual(body.messages[2].content.map(part => part.type), ['tool_result', 'tool_result', 'text'])
})

test('安全拦截、拒绝和零用量', async () => {
  const blocked = { promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }
  assert.deepEqual(decodeChat('gemini', blocked), unanswered)
  assert.deepEqual(await decodeStream('gemini', bytes(serialize('gemini', [blocked]))), unanswered)
  assert.deepEqual(decodeChat('responses', { output: [{ type: 'message', content: [{ type: 'refusal', refusal: '隐藏' }] }] }), unanswered)
  assert.deepEqual(decodeChat('anthropic', { usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 } }).usage,
    { prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } })
})

test('生成的 ID 不覆盖已有 ID 或重复 ID', () => {
  const calls = [openaiTool(0), openaiTool(0, 'call_openai_0'), openaiTool(1, 'call_openai_0')]
  const json = { choices: [{ message: { tool_calls: calls } }] }
  const getIds = () => decodeChat('openai', json).choices[0].message.tool_calls.map(call => call.id)
  const ids = getIds()
  assert.deepEqual(getIds(), ids)
  assert.equal(new Set(ids).size, calls.length)
  assert.equal(ids[1], calls[1].id)
})

test('SSE 多行数据、跨字符串块的代理对与精确字节上限', async () => {
  const payload = 'data: {\ndata: "choices":[{"delta":{"content":"🌍"}}]}\n\n'
  const size = Buffer.byteLength(payload)
  const split = payload.indexOf('🌍') + 1
  async function* chunks() { yield payload.slice(0, split); yield payload.slice(split) }
  assert.equal((await decodeStream('openai', chunks(), { maxBytes: size })).choices[0].message.content, '🌍')
  await assert.rejects(decodeStream('openai', chunks(), { maxBytes: size - 1 }), RangeError)
})

test('取消等待中的 ReadableStream 并释放读锁', { timeout: 1000 }, async () => {
  const controller = new AbortController()
  let cancelled = false
  const stream = new ReadableStream({ cancel() { cancelled = true } })
  const result = decodeStream('openai', stream, { signal: controller.signal })
  controller.abort(new Error('caller reason'))
  await assert.rejects(result, error => error instanceof DOMException && error.name === 'AbortError')
  assert.equal(cancelled, true)
  assert.equal(stream.locked, false)
})

test('取消等待中的异步迭代器时不等清理完成', { timeout: 1000 }, async () => {
  const controller = new AbortController()
  let returned = false
  const stream = { [Symbol.asyncIterator]: () => ({
    next: () => new Promise(() => {}),
    return: () => { returned = true; return new Promise(() => {}) },
  }) }
  const result = decodeStream('ollama', stream, { signal: controller.signal })
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(returned, true)
})

test('回调取消后，同一数据块里的后续正文也不交付', async () => {
  const controller = new AbortController()
  async function* stream() { yield serialize('openai', textEvents.openai) }
  const seen = []
  await assert.rejects(decodeStream('openai', stream(), { signal: controller.signal,
    onDelta(delta) { seen.push(delta); controller.abort() },
  }), { name: 'AbortError' })
  assert.deepEqual(seen, ['你'])
})

test('Responses 嵌套错误和 Ollama 字符串错误保留原值', async () => {
  const error = { message: 'unavailable', type: 'server_error' }
  const failure = responseEvent('failed', { response: { error } })
  await assert.rejects(decodeStream('responses', bytes(serialize('responses', [failure]))), { providerError: error })
  await assert.rejects(decodeStream('ollama', bytes('{"error":"missing model","status":404}')),
    { message: 'missing model', providerError: 'missing model', status: 404 })
})

test('Responses 以完成事件补齐正文和调用，并立即结束读取', { timeout: 1000 }, async () => {
  const response = { ...usages.responses, output: [responseText('好'), responsesTool(0), responsesTool(1)] }
  const payload = serialize('responses', [responseEvent('completed', { response })])
  let cancelled = false
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from(payload)) },
    cancel() { cancelled = true },
  })
  const deltas = []
  assert.deepEqual(await decodeStream('responses', stream, { onDelta: (delta, full) => deltas.push([delta, full]) }),
    decodeChat('responses', response))
  assert.deepEqual(deltas, [['好', '好']])
  assert.equal(cancelled, true)
  assert.equal(stream.locked, false)
})

test('缺少 Responses call_id 时生成稳定 ID，不误用输出项 ID', () => {
  const json = { output: [{ ...responsesTool(0), call_id: undefined }] }
  const first = decodeChat('responses', json).choices[0].message.tool_calls[0].id
  assert.notEqual(first, json.output[0].id)
  assert.equal(decodeChat('responses', structuredClone(json)).choices[0].message.tool_calls[0].id, first)
})
