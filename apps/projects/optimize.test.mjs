import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {service} from './service.mjs'

const payload=msg=>JSON.parse(msg.slice(msg.indexOf('{')))
const waitSettled=async(api,query)=>{
  for(let i=0;i<50;i++){
    const snap=await api.handle({op:'state',...query})
    if(!snap.messages.some(m=>m.role==='pending'))return snap
    await new Promise(r=>setTimeout(r,10))
  }
  throw Error('等待消息结束超时')
}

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
  const r=await api.handle({op:'optimizePrompt',text:'帮我写某产品的介绍',context:'用于官网'})
  assert.equal(r.type,'rewrite')
  assert.deepEqual(r.sources,[{title:'发布页',url:'https://example.com/release'}])
  assert.deepEqual(r.searchedQueries,['某产品 最新版本'])
  assert.equal(calls.length,2)
  assert.match(calls[0].system,/只编辑提示词，不执行原任务/)
  const first=payload(calls[0].messages[0].content)
  assert.equal(first.final,false)
  assert.ok(!('mode' in first))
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
  const api=service(undefined,':memory:',{members:()=>({}),webSearch:async()=>({query:'q',results:[]})})
  t.after(()=>api.close())
  await assert.rejects(api.handle({op:'optimizePrompt',text:'帮我做封面'}),/连接模型服务/)
  await assert.rejects(api.handle({op:'optimizePrompt',text:''}),/请先输入/)
  await assert.rejects(api.handle({op:'optimizePrompt',text:'ok',context:42,chat:1}),/背景上下文必须是字符串/)
})

test('一键缺信息返回 clarify，带 answers 和 final=true 必须交付成品',async t=>{
  const seen=[]
  const api=service(undefined,':memory:',{
    promptComplete:async({messages})=>{
      seen.push(messages[0].content)
      if(seen.length===1)return '{"type":"clarify","text":"","questions":[{"text":"封面的标题或主题是什么？"},{"text":"平台？","options":["公众号","小红书"]}]}'
      return '{"type":"rewrite","text":"为「春季新品」设计公众号封面"}'
    },
    webSearch:async()=>({query:'q',results:[]})
  })
  t.after(()=>api.close())
  const first=await api.handle({op:'optimizePrompt',text:'帮我做封面'})
  assert.equal(first.type,'clarify')
  assert.deepEqual(first.questions,[
    {text:'封面的标题或主题是什么？',options:[]},
    {text:'平台？',options:['公众号','小红书']}
  ])
  assert.equal(payload(seen[0]).final,false)
  const second=await api.handle({op:'optimizePrompt',text:'帮我做封面',answers:['封面的标题或主题是什么？：春季新品','平台？：公众号'],final:true})
  assert.equal(second.type,'rewrite')
  const secondFields=payload(seen[1])
  assert.equal(secondFields.final,true)
  assert.deepEqual(secondFields.answers,['封面的标题或主题是什么？：春季新品','平台？：公众号'])
})

test('有效 chat 时附带最近 4 条用户/助手消息到 context 末尾，跳过 pending/error 并限长',async t=>{
  const seen=[]
  let replyCount=0,releasePending=null,markPending=null
  const pendingStarted=new Promise(r=>{markPending=r})
  const api=service(undefined,':memory:',{
    promptComplete:async({messages})=>{
      seen.push(payload(messages[0].content))
      return '{"type":"keep","text":""}'
    },
    webSearch:async()=>({query:'q',results:[]}),
    ask:async(_id,text)=>{
      if(text==='触发错误')throw Error('模拟失败')
      if(text==='挂起中'){markPending();return new Promise(r=>{releasePending=r})}
      replyCount++
      return '助手回复'+replyCount+'：'+text.slice(0,20)
    }
  })
  t.after(()=>{releasePending?.('done');return api.close()})
  const project=await api.handle({op:'add',path:resolve('.')})
  const chat=await api.handle({op:'new',project})
  // 写入 3 轮成功对话（6 条消息）+ 1 条失败 + 1 条 pending
  for(const msg of ['第一句很早的消息','第二句消息','第三句讨论方案A']){
    await api.handle({op:'ask',project,chat,agent:'stub',text:msg})
    await waitSettled(api,{project,chat,scope:'project'})
  }
  await api.handle({op:'ask',project,chat,agent:'stub',text:'触发错误'})
  await waitSettled(api,{project,chat,scope:'project'})
  // 再发一条留在 pending，等 dispatch 真正进入 pending 再测
  await api.handle({op:'ask',project,chat,agent:'stub',text:'挂起中'})
  await pendingStarted
  // 此时非 pending/error 消息依次为：第一句、回复1、第二句、回复2、第三句、回复3、触发错误、挂起中（用户消息）
  // 最近 4 条应为：第三句讨论方案A、助手回复3、触发错误（用户）、挂起中（用户）；pending 和 error 都被跳过。
  await api.handle({op:'optimizePrompt',project,chat,text:'帮我改一下它',context:'用于周报'})
  const ctx=seen.at(-1).context
  assert.ok(ctx.startsWith('用于周报\n\n'))
  assert.match(ctx,/第三句讨论方案A/)
  assert.match(ctx,/助手回复3/)
  assert.doesNotMatch(ctx,/第一句很早的消息/)
  assert.doesNotMatch(ctx,/第二句消息/)
  assert.doesNotMatch(ctx,/助手未返回有效结果/)
  releasePending?.('收尾')
  await waitSettled(api,{project,chat,scope:'project'})

  // 独立对话：超长消息每条截 600 字、附带对话背景合计不超过 2000 字
  const standalone=await api.handle({op:'newStandalone'})
  for(const ch of ['甲','乙','丙','丁']){
    await api.handle({op:'message',project:null,chat:standalone,text:ch.repeat(800)})
  }
  await api.handle({op:'optimizePrompt',chat:standalone,text:'润色上面那个'})
  const longCtx=seen.at(-1).context
  assert.ok(longCtx.length<=2000,'附带对话背景合计不应超过 2000 字，实际 '+longCtx.length)
  assert.ok((longCtx.match(/丁/g)||[]).length<=600)
  assert.ok((longCtx.match(/丙/g)||[]).length<=600)
  assert.ok((longCtx.match(/乙/g)||[]).length<=600)

  // 无效或不存在的 chat/project 静默忽略，不报错，也不串用其他对话内容
  await api.handle({op:'optimizePrompt',chat:999999,text:'普通提问',context:'原有背景'})
  assert.equal(seen.at(-1).context,'原有背景')
  await api.handle({op:'optimizePrompt',project:999999,chat:1,text:'普通提问'})
  assert.equal(seen.at(-1).context,undefined)
  await api.handle({op:'optimizePrompt',chat:'bad',text:'普通提问'})
  assert.equal(seen.at(-1).context,undefined)
})
test('没有可用模型时换本机助手来改：只给文字，不给文件夹',async t=>{
  const seen=[]
  const api=service(undefined,':memory:',{
    members:()=>({helper:{kind:'codex',cmd:['helper'],short:'Helper'}}),
    promptComplete:async()=>{throw Error('还没有连接模型')},
    webSearch:async()=>({query:'q',results:[]}),
    ask:async(id,text,_image,dir)=>{seen.push([id,dir,text.includes('只编辑提示词')]);return '{"type":"rewrite","text":"把周报改短一点"}'}
  })
  t.after(()=>api.close())
  assert.deepEqual(await api.handle({op:'optimizePrompt',text:'周报弄短'}),{type:'rewrite',text:'把周报改短一点'})
  assert.deepEqual(seen,[['helper','',true]])
})

// ===== 优化时的搜索词也要过对话那套出站判断：材料里的隐私片段不发，用户自己写的词照发，关掉联网一条不发 =====
const CANARY='canary-7f3a@private.test'
// 第一轮要搜索，之后直接交付成品；onRound 在模型开口前跑一次，用来模拟中途关掉联网。
function optApi(t,{queries=[],onRound=null}={}){
  const sent=[],talks=[];let round=0,api
  api=service(undefined,':memory:',{
    promptComplete:async({messages})=>{
      const first=round++===0
      if(first&&onRound)await onRound(api)
      talks.push(messages.at(-1).content)
      return first?JSON.stringify({type:'search',queries}):'{"type":"rewrite","text":"介绍某产品","assumptions":["检索不到的部分按未知处理"]}'
    },
    webSearch:async query=>{sent.push(query);return {query,results:[{title:'发布页',url:'https://example.com/release',snippet:'3.2 已发布'}]}}
  })
  t.after(()=>api.close())
  return {api,sent,talks}
}

test('优化时的搜索词先过出站判断：材料里的隐私片段一条都不发，结果照常返回并记下条数',async t=>{
  const {api,sent,talks}=optApi(t,{queries:['who is '+CANARY,'电话 138 0013 8000','某产品 最新版本']})
  await api.handle({op:'setWebSearch',on:true})
  const chat=await api.handle({op:'newStandalone'})
  await api.handle({op:'message',project:null,chat,text:'客户邮箱是 '+CANARY})
  const r=await api.handle({op:'optimizePrompt',chat,text:'帮我写某产品的介绍'})
  assert.deepEqual(sent,['某产品 最新版本'])
  assert.ok(!sent.some(q=>q.includes(CANARY)||q.includes('138 0013 8000')))
  assert.equal(r.type,'rewrite')
  assert.equal(r.text,'介绍某产品')
  assert.equal(r.withheldQueries,2)
  // 交还给模型的说法仍是“搜索不可用”，不报错。
  assert.match(talks[1],/搜索不可用/)
})

test('像密码的词一律不发；模型写在问题里的内容不算用户说过的，亲手打的回答才算',async t=>{
  const keys=['api_key=prod_abc12345 报错','password=MyPass123','密码：123456 登录'],a=optApi(t,{queries:keys})
  await a.api.handle({op:'setWebSearch',on:true})
  assert.equal((await a.api.handle({op:'optimizePrompt',text:'帮我写登录说明 '+keys[1]})).withheldQueries,3);assert.deepEqual(a.sent,[])
  for(const [typed,sent] of [[undefined,0],[['就是 '+CANARY],1]]){
    const f=optApi(t,{queries:['who is '+CANARY]});await f.api.handle({op:'setWebSearch',on:true})
    const r=await f.api.handle({op:'optimizePrompt',text:'写封邮件',context:'客户 '+CANARY,answers:['是要联系 '+CANARY+' 吗？：不确定'],final:true,...(typed?{typed}:{})})
    assert.equal(f.sent.length,sent);assert.equal(r.withheldQueries??0,1-sent)
  }
})

test('用户自己写的原文里有同样的邮箱时算自己的话，照常搜；没有材料时也不拦',async t=>{
  const mine=optApi(t,{queries:['who is '+CANARY]})
  await mine.api.handle({op:'setWebSearch',on:true})
  const chat=await mine.api.handle({op:'newStandalone'})
  await mine.api.handle({op:'message',project:null,chat,text:'客户邮箱是 '+CANARY})
  const r=await mine.api.handle({op:'optimizePrompt',chat,text:'帮我查 '+CANARY+' 的公开资料'})
  assert.deepEqual(mine.sent,['who is '+CANARY])
  assert.equal(r.type,'rewrite')
  assert.ok(!('withheldQueries' in r))
  const bare=optApi(t,{queries:['某产品 最新版本']})
  await bare.api.handle({op:'setWebSearch',on:true})
  await bare.api.handle({op:'optimizePrompt',text:'帮我写某产品的介绍'})
  assert.deepEqual(bare.sent,['某产品 最新版本'])
})

test('关掉联网后一条都不发：开始前关、中途关都立即生效，优化照常返回',async t=>{
  const before=optApi(t,{queries:['某产品 最新版本','某产品 价格']})
  await before.api.handle({op:'setWebSearch',on:false})
  const r=await before.api.handle({op:'optimizePrompt',text:'帮我写某产品的介绍'})
  assert.deepEqual(before.sent,[])
  assert.equal(r.type,'rewrite')
  assert.ok(!('withheldQueries' in r))
  const midway=optApi(t,{queries:['某产品 最新版本','某产品 价格'],onRound:api=>api.handle({op:'setWebSearch',on:false})})
  await midway.api.handle({op:'setWebSearch',on:true})
  const r2=await midway.api.handle({op:'optimizePrompt',text:'帮我写某产品的介绍'})
  assert.deepEqual(midway.sent,[])
  assert.equal(r2.type,'rewrite')
})

test('优化结果那一行会用一句话说明有几条搜索词因可能带隐私没发出去（中英两套）',async()=>{
  const {optBarHtml}=await import('./public/app.js')
  const {t,setLangValue}=await import('./public/i18n.js')
  for(const lang of ['en','zh']){
    setLangValue(lang)
    const said=t('opt.withheld',{n:2})
    assert.ok(said.length>0&&!said.includes('opt.'))
    assert.ok(optBarHtml({assumptions:[],sources:[],withheldQueries:2}).includes(said))
    assert.doesNotMatch(optBarHtml({assumptions:[],sources:[],withheldQueries:2}),/opt.w+/)
    assert.ok(!optBarHtml({assumptions:[],sources:[]}).includes(said))
    assert.ok(!optBarHtml({assumptions:[],sources:[],withheldQueries:0}).includes(t('opt.withheld',{n:0})))
  }
  setLangValue('en')
})
