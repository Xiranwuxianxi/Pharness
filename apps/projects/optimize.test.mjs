import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {service} from './service.mjs'

// service 层离线测试：注入 promptComplete/webSearch 或模拟模型服务，不联网、不派发助手。
test('optimizePrompt 透传结果与搜索来源，不产生对话消息或 pending',async t=>{
  const calls=[]
  const api=service(undefined,':memory:',{
    promptComplete:async({system,messages})=>{
      calls.push({system,messages})
      return calls.length===1?'{"type":"search","queries":["某产品 最新版本"]}'
        :'{"type":"rewrite","text":"介绍某产品（最新版本 3.2）","assumptions":["检索确认最新版本为 3.2"]}'
    },
    webSearch:async(query,{limit})=>({query,results:[{title:'发布页',url:'https://example.com/release',snippet:'3.2 已发布'}]})
  })
  t.after(()=>api.close())
  const project=await api.handle({op:'add',path:resolve('.')})
  const chat=await api.handle({op:'new',project})
  await api.handle({op:'draft',project,chat,text:'原始草稿'})
  const r=await api.handle({op:'optimizePrompt',text:'帮我写某产品的介绍',context:'用于官网',mode:'one_click'})
  assert.equal(r.type,'rewrite')
  assert.deepEqual(r.sources,[{title:'发布页',url:'https://example.com/release'}])
  assert.deepEqual(r.searchedQueries,['某产品 最新版本'])
  assert.equal(calls.length,2)
  assert.match(calls[0].system,/只编辑提示词，不执行原任务/)
  const snap=await api.handle({op:'state',project,chat})
  assert.equal(snap.messages.length,0)
  assert.ok(!snap.messages.some(m=>m.role==='pending'))
  // 优化不改动草稿；替换由前端采用时走 draft op
  assert.equal(snap.thread.draft,'原始草稿')
})

test('optimizePrompt 默认走已连接模型网关的 complete',async t=>{
  const bodies=[]
  const api=service(undefined,':memory:',{
    fetch:async(url,init)=>{
      if(url.endsWith('/models'))return {ok:true,json:async()=>({data:[{id:'alpha-mini'},{id:'alpha-pro'}]})}
      bodies.push(JSON.parse(init.body))
      return {ok:true,json:async()=>({choices:[{message:{content:'{"type":"keep","text":""}'}}]})}
    },
    webSearch:async()=>{throw Error('本用例不应触发搜索')}
  })
  t.after(()=>api.close())
  await api.handle({op:'modelConnect',endpoint:'https://example.org/v1',key:'k'})
  const r=await api.handle({op:'optimizePrompt',text:'MacBook 怎么切中英文输入法？'})
  assert.deepEqual(r,{type:'keep',text:''})
  assert.equal(bodies.length,1)
  assert.match(bodies[0].messages[0].content,/提示词编辑/)
  assert.equal(bodies[0].messages[0].role,'system')
  assert.equal(bodies[0].model,'alpha-pro')
})

test('optimizePrompt 无模型连接与非法输入返回中文错误',async t=>{
  const api=service(undefined,':memory:',{webSearch:async()=>({query:'q',results:[]})})
  t.after(()=>api.close())
  await assert.rejects(api.handle({op:'optimizePrompt',text:'帮我做封面'}),/连接模型服务/)
  await assert.rejects(api.handle({op:'optimizePrompt',text:''}),/请先输入/)
  await assert.rejects(api.handle({op:'optimizePrompt',text:'ok',mode:'错误模式'}),/one_click/)
})

test('clarify 模式经 service 返回 questions，answers 可累积',async t=>{
  const seen=[]
  const api=service(undefined,':memory:',{
    promptComplete:async({messages})=>{
      seen.push(messages[0].content)
      return seen.length===1?'{"type":"clarify","text":"","questions":["封面的标题或主题是什么？"]}'
        :'{"type":"rewrite","text":"为「春季新品」设计公众号封面"}'
    },
    webSearch:async()=>({query:'q',results:[]})
  })
  t.after(()=>api.close())
  const first=await api.handle({op:'optimizePrompt',text:'帮我做封面',mode:'clarify'})
  assert.equal(first.type,'clarify')
  assert.deepEqual(first.questions,[{text:'封面的标题或主题是什么？',options:[]}])
  const second=await api.handle({op:'optimizePrompt',text:'帮我做封面',mode:'clarify',answers:['主题是春季新品']})
  assert.equal(second.type,'rewrite')
  assert.match(seen[1],/春季新品/)
})