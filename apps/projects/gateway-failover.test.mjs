import {test} from 'node:test'
import assert from 'node:assert/strict'
import {gateway,CONTEXT_TOO_LONG} from './gateway.mjs'

function fakeVault(){
 const map=new Map()
 let n=0
 return {async seal(plain){const ref='fake:'+(++n);map.set(ref,plain);return ref},
   async open(ref){if(!map.has(ref))throw Error('missing');return map.get(ref)},
   async remove(ref){map.delete(ref)}}
}

// 多个兼容 OpenAI 的服务：按基础地址分别设定聊天返回。
function fakeHosts(plan){
 const s={calls:[],plan}
 s.fetch=async(url,req)=>{
   const base=Object.keys(s.plan).find(b=>url.startsWith(b+'/'))
   const h=s.plan[base]
   s.calls.push({url,base,auth:req.headers.Authorization,body:req.body?JSON.parse(req.body):null})
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:h.models.map(id=>({id}))})}
   if(h.chat)return h.chat(req)
   const status=h.status??200
   return {ok:status===200,status,headers:{get:()=>null},
     json:async()=>({error:h.error,choices:[{message:{content:h.reply??base}}],usage:{prompt_tokens:10,completion_tokens:2}})}
 }
 s.chats=()=>s.calls.filter(c=>c.url.endsWith('/chat/completions')).map(c=>c.base)
 return s
}

const A='https://a.example/v1',A2='https://a.example/v2',B='https://b.example/v1'
const SECRETS=['sk-primary-secret','sk-alias-secret','sk-backup-secret']

async function setup(plan,opts={}){
 const s=fakeHosts(plan)
 const events=[]
 const api=gateway(s.fetch,{secrets:fakeVault(),onPlanSwitch:e=>{events.push(e)},...opts})
 const keys={[A]:SECRETS[0],[A2]:SECRETS[1],[B]:SECRETS[2]}
 for(const base of Object.keys(plan))await api.connect({endpoint:base,key:keys[base]})
 s.calls.length=0
 return {s,api,events}
}
const idOf=(api,base)=>api.info().connections.find(c=>c.base===base).id

test('402 insufficient_quota on the primary switches to a connection on another base URL and succeeds',async()=>{
 const {s,api,events}=await setup({
   [A]:{models:['alpha-mini'],status:402,error:{code:'insufficient_quota',message:'key sk-primary-secret has no balance'}},
   [B]:{models:['beta-mini'],reply:'from-b'}})
 const r=await api.answer('你好')
 assert.equal(r.text,'from-b')
 assert.deepEqual(s.chats(),[A,B])
 assert.equal(s.calls.at(-1).auth,'Bearer '+SECRETS[2])
 assert.equal(events.length,1)
 assert.equal(api.info().last.provider,'b.example/v1')
 // 额度用完的连接照旧移入等待区（原因为额度），下一次直接走备用连接。
 const a=api.info().connections.find(c=>c.base===A)
 assert.equal(a.status,'expired')
 assert.equal(a.retired.reason,'quota')
 assert.equal((await api.answer('再来')).text,'from-b')
 assert.deepEqual(s.chats(),[A,B,B])
 // complete 也走同一套换连接规则。
 const {s:s2,api:api2}=await setup({
   [A]:{models:['alpha-pro'],status:429,error:{type:'insufficient_quota'}},
   [B]:{models:['beta-pro'],reply:'from-b'}})
 const c=await api2.complete({system:'s',messages:[{role:'user',content:'u'}]})
 assert.equal(c.text,'from-b')
 assert.deepEqual(s2.chats(),[A,B])
 assert.match(api2.info().last.reason,/^提示词优化；/)
 assert.equal(api2.info().last.provider,'b.example/v1')
})

test('an alias on the same provider domain as the exhausted connection is skipped',async()=>{
 const {s,api,events}=await setup({
   [A]:{models:['alpha-mini'],status:402},
   [A2]:{models:['alias-mini'],reply:'from-a2'},
   [B]:{models:['beta-mini'],reply:'from-b'}})
 // 让主连接的模型质量最高，保证第一次一定选中它。
 for(const m of api.info().models)api.update({id:m.id,quality:m.connection===idOf(api,A)?0.99:0.5,cost:0.1,reasoning:false,vision:false,tools:false})
 const r=await api.answer('请证明这个算法的复杂度，并深入分析权衡')
 assert.equal(r.text,'from-b')
 assert.deepEqual(s.chats(),[A,B])
 assert.equal(events[0].to.connection,idOf(api,B))
 // 没有别的服务商可选时，才退到同域名下未试过的别名。
 const {s:s2,api:api2}=await setup({
   [A]:{models:['alpha-mini'],status:402},
   [A2]:{models:['alias-mini'],reply:'from-a2'}})
 for(const m of api2.info().models)api2.update({id:m.id,quality:m.connection===idOf(api2,A)?0.99:0.5,cost:0.1,reasoning:false,vision:false,tools:false})
 assert.equal((await api2.answer('请证明这个算法的复杂度，并深入分析权衡')).text,'from-a2')
 assert.deepEqual(s2.chats(),[A,A2])
})

test('onPlanSwitch receives only sanitized identifiers',async()=>{
 const {api,events}=await setup({
   [A]:{models:['alpha-mini'],status:402,error:{code:'insufficient_quota',message:'raw body with sk-primary-secret'}},
   [B]:{models:['beta-mini']}})
 const before=Date.now()
 await api.answer('你好')
 assert.equal(events.length,1)
 const e=events[0]
 assert.deepEqual(Object.keys(e).sort(),['at','exhausted','from','kind','reason','to'])
 assert.deepEqual(e.from,{connection:idOf(api,A),host:'a.example'})
 assert.deepEqual(e.to,{connection:idOf(api,B),host:'b.example'})
 assert.equal(e.reason,'quota')
 assert.equal(e.kind,'quota')
 assert.equal(e.exhausted,true)
 assert.ok(e.at>=before&&e.at<=Date.now())
 const text=JSON.stringify(e)
 for(const secret of SECRETS)assert.ok(!text.includes(secret))
 assert.doesNotMatch(text,/Bearer|Authorization|raw body|\/v1|https?:/)
 assert.ok(Object.isFrozen(e))
})

test('rate limits switch with a non-exhausted rate_limit event',async()=>{
 const {s,api,events}=await setup({
   [A]:{models:['alpha-mini'],status:429,error:{message:'slow down'}},
   [B]:{models:['beta-mini'],reply:'from-b'}})
 assert.equal((await api.answer('你好')).text,'from-b')
 assert.deepEqual(s.chats(),[A,B])
 assert.equal(events[0].kind,'rate_limit')
 assert.equal(events[0].reason,'rate_limit')
 assert.equal(events[0].exhausted,false)
 // 请求过频不会把连接移入等待区。
 assert.equal(api.info().connections.find(c=>c.base===A).status,'active')
})

test('a throwing or rejecting onPlanSwitch does not break failover',async()=>{
 for(const onPlanSwitch of [()=>{throw Error('listener boom')},async()=>{throw Error('async boom')}]){
   const {s,api}=await setup({
     [A]:{models:['alpha-mini'],status:402},
     [B]:{models:['beta-mini'],reply:'from-b'}},{onPlanSwitch})
   assert.equal((await api.answer('你好')).text,'from-b')
   assert.deepEqual(s.chats(),[A,B])
 }
})

test('401 and 400 context length errors are not failed over',async()=>{
 const {s,api,events}=await setup({
   [A]:{models:['alpha-mini'],status:401},
   [B]:{models:['beta-mini'],reply:'from-b'}})
 for(const m of api.info().models)api.update({id:m.id,quality:m.connection===idOf(api,A)?0.99:0.5,cost:0.1,reasoning:false,vision:false,tools:false})
 await assert.rejects(api.answer('请证明这个算法的复杂度，并深入分析权衡'),e=>e.safe&&e.expired&&e.status===401)
 assert.deepEqual(s.chats(),[A])
 assert.equal(events.length,0)

 const {s:s2,api:api2,events:events2}=await setup({
   [A]:{models:['alpha-mini'],status:400,error:{code:'context_length_exceeded'}},
   [B]:{models:['beta-mini'],reply:'from-b'}})
 for(const m of api2.info().models)api2.update({id:m.id,quality:m.connection===idOf(api2,A)?0.99:0.5,cost:0.1,reasoning:false,vision:false,tools:false})
 await assert.rejects(api2.answer('请证明这个算法的复杂度，并深入分析权衡'),e=>e.contextLength&&e.message===CONTEXT_TOO_LONG)
 s2.plan[A].error={code:'invalid_parameter'}
 await assert.rejects(api2.answer('请证明这个算法的复杂度，并深入分析权衡'),e=>e.status===400)
 assert.deepEqual(s2.chats(),[A,A,A])
 assert.equal(events2.length,0)
})

test('a named model is never silently swapped even when its connection is exhausted',async()=>{
 const {s,api,events}=await setup({
   [A]:{models:['alpha-mini'],status:402},
   [B]:{models:['beta-mini'],reply:'from-b'}})
 const pinned=api.info().models.find(m=>m.name==='alpha-mini').id
 await assert.rejects(api.answer('你好',[],{modelId:pinned}),e=>e.quota)
 assert.deepEqual(s.chats(),[A])
 assert.equal(events.length,0)
})

test('AbortSignal aborts cleanly without switching',async()=>{
 const controller=new AbortController()
 const {s,api,events}=await setup({
   [A]:{models:['alpha-mini'],chat:req=>new Promise((_,reject)=>{
     req.signal.addEventListener('abort',()=>reject(Object.assign(Error('aborted'),{name:'AbortError'})),{once:true})
     setTimeout(()=>controller.abort(),5)
   })},
   [B]:{models:['beta-mini'],reply:'from-b'}})
 for(const m of api.info().models)api.update({id:m.id,quality:m.connection===idOf(api,A)?0.99:0.5,cost:0.1,reasoning:false,vision:false,tools:false})
 await assert.rejects(api.answer('请证明这个算法的复杂度，并深入分析权衡',[],{},controller.signal),e=>e.name==='AbortError')
 assert.deepEqual(s.chats(),[A])
 assert.equal(events.length,0)
 assert.equal(api.info().connections.find(c=>c.base===A).status,'active')
})
