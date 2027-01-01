import {test} from 'node:test'
import assert from 'node:assert/strict'
import {knownWindow} from './model-windows.mjs'

test('non-string and empty names return null',()=>{
 for(const name of [null,undefined,1,true,{},[],'', '   ','\n'])assert.equal(knownWindow(name),null)
})

test('known official windows',()=>{
 assert.equal(knownWindow('gpt-6.3-astra'),1050000)
 assert.equal(knownWindow('gpt-5.4-mini'),400000)
 assert.equal(knownWindow('agnes-3.0-flash'),524288)
 assert.equal(knownWindow('gpt-4.1'),1047576)
 assert.equal(knownWindow('claude-sonnet-5-6'),1000000)
 assert.equal(knownWindow('claude-haiku-4-5'),200000)
 assert.equal(knownWindow('gemini-4-carbon'),1048576)
 assert.equal(knownWindow('deepseek-flash'),1048576)
 assert.equal(knownWindow('qwen-plus'),1000000)
 assert.equal(knownWindow('glm-5.4'),1000000)
 assert.equal(knownWindow('glm-5'),200000)
 assert.equal(knownWindow('kimi-k3'),1048576)
 assert.equal(knownWindow('kimi-k2.6'),262144)
 assert.equal(knownWindow('minimax-m4'),1000000)
 assert.equal(knownWindow('doubao-seed-2-1-pro-260915'),1048576)
 assert.equal(knownWindow('hy4'),1000000)
 assert.equal(knownWindow('step-5'),1000000)
 assert.equal(knownWindow('grok-4.7'),500000)
 assert.equal(knownWindow('grok-4.3'),1000000)
 assert.equal(knownWindow('mistral-large-4'),1000000)
 assert.equal(knownWindow('llama-4-scout'),10000000)
 assert.equal(knownWindow('llama-4-maverick'),1000000)
})

test('prefix, case, free tag, latest and preview',()=>{
 assert.equal(knownWindow('OpenAI/GPT-4o'),128000)
 assert.equal(knownWindow('  GPT-5.5  '),1050000)
 assert.equal(knownWindow('deepseek/deepseek-v4-pro:free'),1048576)
 assert.equal(knownWindow('grok-4.7-latest'),500000)
 assert.equal(knownWindow('qwen-plus-latest'),1000000)
 assert.equal(knownWindow('step-5-preview'),1000000)
 assert.equal(knownWindow('models/gemini-4-neon'),1048576)
 assert.equal(knownWindow('anthropic.claude-sonnet-5-6'),1000000)
 assert.equal(knownWindow('global.anthropic.claude-opus-4-6-v1'),1000000)
})

test('date suffix uses the snapshot, unknown dates do not inherit a different window',()=>{
 assert.equal(knownWindow('gpt-5.5-2026-04-23'),1050000)
 assert.equal(knownWindow('gpt-4o-2024-11-20'),128000)
 assert.equal(knownWindow('qwen-plus-2025-12-01'),1000000)
 assert.equal(knownWindow('qwen-plus-2025-07-14'),131072)
 assert.equal(knownWindow('qwen-plus-2025-04-28'),131072)
 assert.equal(knownWindow('qwen-plus-2026-01-01'),null)
 assert.equal(knownWindow('doubao-seed-2-1-pro-260628'),262144)
 assert.equal(knownWindow('doubao-seed-2-1-pro-260915'),1048576)
 assert.equal(knownWindow('doubao-seed-2-1-pro-261231'),null)
})

test('new versions do not match an older model',()=>{
 assert.equal(knownWindow('glm-5'),200000)
 assert.equal(knownWindow('glm-5.4'),1000000)
 assert.equal(knownWindow('glm-5.5'),null)
 assert.equal(knownWindow('grok-4'),null)
 assert.equal(knownWindow('grok-4.7'),500000)
 assert.equal(knownWindow('grok-4.8'),null)
 assert.equal(knownWindow('x-4'),null)
 assert.equal(knownWindow('x-4.5'),null)
 assert.equal(knownWindow('gpt-6.4-astra'),null)
 assert.equal(knownWindow('claude-sonnet-5-7'),null)
})

test('size written in the name wins when the model is not in the table',()=>{
 assert.equal(knownWindow('moonshot-v1-32k'),32768)
 assert.equal(knownWindow('vendor/some-model-128k:free'),131072)
 assert.equal(knownWindow('custom-1m'),1048576)
 assert.equal(knownWindow('CUSTOM-8K'),8192)
 assert.equal(knownWindow('llama-3.3-70b'),null)
 assert.equal(knownWindow('gpt-4.1'),1047576)
})

test('long unknown names stay unmatched',()=>{
 const long='unknown-'+'a'.repeat(400)
 const t=Date.now()
 assert.equal(knownWindow(long),null)
 assert.equal(knownWindow('z'.repeat(180)+'-32k'),32768)
 assert.ok(Date.now()-t<1000)
})

test('a dated snapshot falls back to its alias and DeepSeek V4.1 Flash versions are known',()=>{
 assert.equal(knownWindow('gpt-5.5-2027-01-02'),1050000)
 assert.equal(knownWindow('alibaba-cn/deepseek-v4.1-flash-1017'),1048576)
 assert.equal(knownWindow('deepseek-v4.1-flash-9999'),null)
 assert.equal(knownWindow('qwen-plus-2024-01-01'),null)
})
