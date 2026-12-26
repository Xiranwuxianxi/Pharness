import {test} from 'node:test'
import assert from 'node:assert/strict'
import {gateway} from './gateway.mjs'
test('model discovery, bounded context, cache accounting and memory-only key',async()=>{
 const calls=[]
 const api=gateway(async(url,req)=>{
   calls.push({url,req})
   return {ok:true,json:async()=>url.endsWith('/models')?{data:[{id:'embedding'},{id:'alpha-mini'},{id:'alpha-pro'}]}:
    {choices:[{message:{content:'ok'}}],usage:{prompt_tokens:40,completion_tokens:5,prompt_tokens_details:{cached_tokens:32}}}}
 })
 await assert.rejects(api.connect({endpoint:'http://example.org/v1'}))
 await api.connect({endpoint:'https://example.org/v1/',key:'test-secret'})
 assert.equal(api.info().count,2)
 const result=await api.answer('帮我解释递归函数',Array.from({length:30},(_,i)=>({role:'user',body:'record '+i})))
 assert.equal(result.text,'ok')
 assert.equal(calls.length,2)
 assert.equal(calls[1].url,'https://example.org/v1/chat/completions')
 assert.equal(calls[1].req.redirect,'error')
 assert.equal(calls[1].req.headers.Authorization,'Bearer test-secret')
 assert.equal(JSON.parse(calls[1].req.body).messages.length,10)
 assert.equal(api.info().last.cached,32)
 assert.ok(!JSON.stringify(api.info()).includes('test-secret'))
 api.disconnect();await assert.rejects(api.answer('hi'))
})
