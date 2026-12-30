import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {debateTopic} from './debate.mjs'
import {service} from './service.mjs'

test('debate requires a request, not a mention or an unrelated creation task',()=>{
  for(const text of ['自动建','自动建一个目录','帮我实现多 Agent 论证功能','不要找其他agent论证','什么是多 Agent 论证','请解释一下多 Agent 论证'])assert.equal(debateTopic(text),'',text)
  for(const text of ['自动建一个多 Agent 论证：用不用缓存？','找其他agent一起来论证这个方案','请让几个智能体讨论数据库选型'])assert.ok(debateTopic(text),text)
  assert.equal(debateTopic('自动建',[{role:'user',body:'选哪种缓存？'},{role:'helper',body:'要找其他 agent 一起来论证吗？'}]),'选哪种缓存？')
})

function setup(t,opts={}){
  const calls=[]
  const api=service(undefined,':memory:',{botAuto:false,permanentAuto:false,modelProbe:false,noFetch:true,
    members:()=>({a:{kind:'claude'},b:{kind:'codex'},c:{kind:'cli'}}),
    ask:async(id,text,image,dir,meta)=>{calls.push({id,text,dir,meta});return id+'的意见'},...opts})
  t.after(()=>api.close())
  const rpc=(op,args={})=>api.handle({op,...args})
  async function send(chat,text,agent='a'){
    await rpc('ask',{agent,chat,project:null,text})
    for(let i=0;i<3000;i++){
      const msg=(await rpc('state',{scope:'standalone',chat})).messages.at(-1)
      if(msg.role!=='pending')return msg
      await wait(10)
    }
    throw Error('timeout')
  }
  return {calls,rpc,send}
}

test('explicit invitation uses two real reviewers, cross review and host in the same chat',async t=>{
  const {rpc,send,calls}=setup(t)
  const chat=await rpc('newStandalone')
  const msg=await send(chat,'找其他 agent 一起论证：是否使用缓存？')
  assert.equal(msg.role,'pharness-debate',msg.body)
  assert.match(msg.body,/a的意见[\s\S]*b的意见[\s\S]*c的意见/)
  assert.deepEqual(calls.map(c=>c.id),['b','c','b','c','a'])
  assert.ok(calls.every(c=>c.meta.policy==='read'&&c.meta.signal&&c.dir===''))
  assert.match(calls[2].text,/c的意见/)
  await send(chat,'自动建一个空文件夹')
  assert.equal(calls.length,6)
  assert.equal(calls[5].meta.policy,'chat')
})

test('auto debate in API mode addresses distinct model IDs and excludes the companion',async t=>{
  const requests=[]
  const {rpc,send}=setup(t,{members:()=>({}),fetch:async(url,req)=>{
    if(url.endsWith('/models'))return Response.json({data:[{id:'gpt-a'},{id:'gpt-b'}]})
    const body=JSON.parse(req.body)
    requests.push(body.model)
    return Response.json({choices:[{message:{content:'model answer'}}]})
  }})
  await rpc('modelConnect',{endpoint:'https://example.test/v1',key:'test'})
  const msg=await send(await rpc('newStandalone'),'请用多 Agent 论证：本地部署可行吗？','api-auto')
  assert.equal(msg.role,'pharness-debate',msg.body)
  assert.equal(requests.length,5)
  assert.equal(new Set(requests.slice(0,2)).size,2)
  await send((await rpc('companionOpen')).chat,'请用多 Agent 论证同一个问题','api-auto')
  assert.equal(requests.length,6)
})
