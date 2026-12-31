import {test} from 'node:test'
import assert from 'node:assert/strict'
import {gateway} from './gateway.mjs'
import {openStore} from './store.mjs'

const secrets=()=>{const m=new Map();let n=0;return {async seal(v){const r='r'+(++n);m.set(r,v);return r},async open(r){return m.get(r)},async remove(r){m.delete(r)}}}
const reply=(json,status=200)=>new Response(JSON.stringify(json),{status,headers:{'content-type':'application/json'}})
const sse=lines=>new Response(lines.map(x=>'data: '+JSON.stringify(x)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}})
// 每种官方接口各自的模型列表、整段回复和流式回复；地址不对一律 404。
const SERVICES={
 responses:{base:'https://a.example/v1',list:'/models',chat:'/responses',models:{data:[{id:'m1'}]},
  whole:{output:[{type:'message',content:[{type:'output_text',text:'好的'}]}],usage:{input_tokens:7,output_tokens:2}},
  stream:[{type:'response.output_text.delta',delta:'好'},{type:'response.output_text.delta',delta:'的'},{type:'response.completed',response:{output:[],usage:{input_tokens:7,output_tokens:2}}}],auth:h=>h.Authorization==='Bearer k1'},
 anthropic:{base:'https://b.example/v1',list:'/models?limit=1000',chat:'/messages',models:{data:[{id:'m1'}]},
  whole:{content:[{type:'text',text:'好的'}],usage:{input_tokens:7,output_tokens:2}},
  stream:[{type:'message_start',message:{usage:{input_tokens:7}}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'好的'}},{type:'message_delta',usage:{output_tokens:2}},{type:'message_stop'}],auth:h=>h['x-api-key']==='k1'&&!!h['anthropic-version']},
 gemini:{base:'https://c.example/v1beta',list:'/models?pageSize=1000',chat:'/models/m1:',models:{models:[{name:'models/m1',supportedGenerationMethods:['generateContent']}]},
  whole:{candidates:[{content:{parts:[{text:'好的'}]}}],usageMetadata:{promptTokenCount:7,candidatesTokenCount:2}},
  stream:[{candidates:[{content:{parts:[{text:'好的'}]}}],usageMetadata:{promptTokenCount:7,candidatesTokenCount:2}}],auth:h=>h['x-goog-api-key']==='k1'},
 ollama:{base:'http://127.0.0.1:9999',list:'/api/tags',chat:'/api/chat',models:{models:[{name:'m1'}]},
  whole:{message:{content:'好的'},done:true,prompt_eval_count:7,eval_count:2},auth:h=>h.Authorization==='Bearer k1'}
}
function serve(kind){
 const s=SERVICES[kind],calls=[]
 return {calls,fetch:async(url,req)=>{
  const body=req.body?JSON.parse(req.body):null;calls.push({url,body,headers:req.headers})
  if(!url.startsWith(s.base)||!s.auth(req.headers))return reply({error:{message:'no'}},404)
  const path=url.slice(s.base.length)
  if(!body)return path===s.list?reply(s.models):reply({},404)
  if(!path.startsWith(s.chat))return reply({},404)
  const live=body.stream||path.includes('stream')
  return live&&s.stream?sse(s.stream):reply(s.whole)
 }}
}

for(const kind of Object.keys(SERVICES)){
 test(kind+' 协议：列模型、整段回复、流式回复都能用',async()=>{
  const s=serve(kind),api=gateway(s.fetch,{secrets:secrets()})
  const seen=await api.test({endpoint:SERVICES[kind].base,key:'k1',protocol:kind})
  assert.equal(seen.protocol,kind);assert.equal(seen.count,1)
  const info=await api.connect({endpoint:SERVICES[kind].base,key:'k1',protocol:kind})
  assert.equal(info.connections[0].protocol,kind);assert.deepEqual(info.models.map(m=>m.name),['m1'])
  const r=await api.complete({system:'s',messages:[{role:'user',content:'你好'}]})
  assert.equal(r.text,'好的')
  let streamed='';await api.complete({system:'s',messages:[{role:'user',content:'你好'}],onDelta:d=>{streamed+=d}})
  assert.equal(streamed,'好的')
  assert.equal(api.info().last.input,7)
  assert.ok(s.calls.every(c=>!c.url.includes('k1')),'密钥不进网址')
 })
}

test('自动识别：按地址猜，猜错了换一种协议再问',async()=>{
 for(const kind of ['anthropic','gemini','ollama']){
  const s=serve(kind),api=gateway(s.fetch,{secrets:secrets()})
  const info=await api.connect({endpoint:SERVICES[kind].base,key:'k1',protocol:'auto'})
  assert.equal(info.connections[0].protocol,kind,kind)
 }
})

test('都连不上时报第一种协议的错；不认识的协议直接拒绝；没说协议就沿用原来的',async()=>{
 const api=gateway(async()=>reply({error:{message:'bad key'}},401),{secrets:secrets()})
 await assert.rejects(api.connect({endpoint:'https://x.example/v1',key:'k1',protocol:'auto'}),/401|密钥|Key/i)
 await assert.rejects(api.connect({endpoint:'https://x.example/v1',key:'k1',protocol:'soap'}),/不支持这种接口协议/)
 const s=serve('anthropic'),kept=gateway(s.fetch,{secrets:secrets()})
 await kept.connect({endpoint:SERVICES.anthropic.base,key:'k1',protocol:'anthropic'})
 assert.equal((await kept.connect({endpoint:SERVICES.anthropic.base})).connections[0].protocol,'anthropic')
 assert.equal((await kept.refresh({})).connections[0].protocol,'anthropic')
})

test('协议跟着连接存进数据库',async()=>{
 const store=openStore(':memory:')
 try{
  const s=serve('gemini'),api=gateway(s.fetch,{secrets:secrets(),catalog:store.models})
  await api.connect({endpoint:SERVICES.gemini.base,key:'k1',protocol:'gemini'})
  assert.equal(store.models.connections()[0].protocol,'gemini')
 }finally{store.close()}
})
