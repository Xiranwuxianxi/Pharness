import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {gateway,parseChatStream} from './gateway.mjs'

const A='https://a.example/v1',B='https://b.example/v1'
const prompt={system:'rule',messages:[{role:'user',content:'hello'}]}
const usage={prompt_tokens:42,completion_tokens:2,prompt_tokens_details:{cached_tokens:10}}
const event=value=>'data: '+JSON.stringify(value)+'\r\n\r\n'
const delta=fields=>event({choices:[{delta:fields}]})
const token=content=>delta({content})
const done='data: [DONE]\n\n'
const sse=body=>new Response(body,{headers:{'Content-Type':'text/event-stream; charset=utf-8'}})
const reply=content=>({choices:[{message:{role:'assistant',content}}],usage})
function observer(){
 const events=[]
 return {events,onDelta:(...args)=>events.push(args)}
}
async function setup(chat,bases=[A]){
 const calls=[]
 const api=gateway(async(url,req)=>{
   if(url.endsWith('/models'))return Response.json({data:[{id:url.startsWith(A)?'alpha-mini':'beta-mini'}]})
   const body=JSON.parse(req.body)
   calls.push({url,body})
   return chat(body,url)
 })
 for(const endpoint of bases)await api.connect({endpoint})
 return {api,calls}
}

test('answer decodes split UTF-8 and CRLF, stops at DONE and records the final usage',async()=>{
 const bytes=Buffer.from(': keep-alive\r\nevent: message\r\n'+delta({role:'assistant',content:''})+
   token('你')+token('好！')+event({choices:[],usage})+done+token('ignored'))
 const {api,calls}=await setup(()=>sse(new ReadableStream({
   start(controller){
     for(const byte of bytes)controller.enqueue(Uint8Array.of(byte))
     controller.close()
   }
 })))
 const {events,onDelta}=observer()
 const result=await api.answer('hi',{onDelta})
 assert.deepEqual(result,{model:'alpha-mini',text:'你好！',usage})
 assert.deepEqual(events,[['你','你'],['好！','你好！']])
 assert.equal(calls[0].body.stream,true)
 const {model,provider,input,output,cached}=api.info().last
 assert.deepEqual({model,provider,input,output,cached},{model:'alpha-mini',provider:'a.example/v1',input:42,output:2,cached:10})
})

test('parseChatStream accepts Node byte and string chunks and flushes an unterminated final line',async()=>{
 const body=Readable.from([Buffer.from('data: '),token('a').slice(6).replaceAll('\r',''),token('b').trimEnd()])
 const {events,onDelta}=observer()
 assert.deepEqual(await parseChatStream(body,{onDelta}),{message:{role:'assistant',content:'ab'},usage:null})
 assert.deepEqual(events,[['a','a'],['b','ab']])
})

test('DONE finishes without waiting for EOF and releases the Web stream reader',{timeout:2000},async()=>{
 let canceled=false
 const body=new ReadableStream({
   start(source){source.enqueue(Buffer.from(token('ok')+done))},
   cancel(){canceled=true}
 })
 assert.equal((await parseChatStream(body)).message.content,'ok')
 assert.equal(canceled,true)
 assert.equal(body.locked,false)
})

test('session.turn assembles interleaved tool calls in index order with no text events',async()=>{
 const tools=['lookup','read'].map(name=>({type:'function',function:{name}}))
 const {api,calls}=await setup(()=>sse(
   delta({content:null,tool_calls:[
     {index:1,id:'b',type:'function',function:{name:'read',arguments:'{"path":'}},
     {index:0,id:'a',type:'function',function:{name:'look',arguments:'{"q":"'}}
   ]})+
   delta({tool_calls:[{index:0,function:{name:'up',arguments:'中文"}'}}]})+
   delta({tool_calls:[{index:1,function:{arguments:'"a.txt"}'}}]})+
   event({choices:[],usage})+done))
 const {events,onDelta}=observer()
 const session=api.session('check')
 const result=await session.turn(session.messages,tools,{onDelta})
 assert.deepEqual(result.message,{role:'assistant',content:'',tool_calls:[
   {id:'a',type:'function',function:{name:'lookup',arguments:'{"q":"中文"}'}},
   {id:'b',type:'function',function:{name:'read',arguments:'{"path":"a.txt"}'}}
 ]})
 assert.deepEqual(result.usage,usage)
 assert.deepEqual(events,[])
 assert.equal(calls[0].body.stream,true)
 assert.deepEqual(calls[0].body.tools,tools)
 assert.equal(calls[0].body.tool_choice,'auto')
})

test('JSON and headerless responses emit once and legacy calls omit stream entirely',async()=>{
 for(const respond of [()=>Response.json(reply('ok')),()=>({ok:true,json:async()=>reply('ok')})]){
   const {api,calls}=await setup(respond)
   const {events,onDelta}=observer()
   const history=[{role:'user',body:'earlier'}]
   assert.deepEqual(await api.answer('hi',history),{model:'alpha-mini',text:'ok'})
   assert.equal((await api.answer('hi',history,{onDelta})).text,'ok')
   assert.deepEqual(calls[1].body,{...calls[0].body,stream:true})
   assert.equal(calls[1].body.messages[1].content,'earlier')
   assert.deepEqual(events,[['ok','ok']])
   await api.complete({...prompt,onDelta:true})
   const session=api.session('hi')
   await session.turn(session.messages,[])
   for(const i of [0,2,3])assert.ok(!('stream' in calls[i].body))
 }
})

test('400 mentioning stream retries once on the same connection with the original payload',async()=>{
 for(const reject of [()=>Response.json({error:{param:'stream',message:'unsupported'}},{status:400}),
   ()=>new Response('Streaming is unsupported',{status:400})]){
   const {api,calls}=await setup(body=>body.stream?reject():Response.json(reply('plain')),[A,B])
   const {events,onDelta}=observer()
   assert.equal((await api.complete({...prompt,onDelta})).text,'plain')
   assert.deepEqual(events,[['plain','plain']])
   assert.deepEqual(calls.map(c=>c.url),[A+'/chat/completions',A+'/chat/completions'])
   assert.deepEqual(calls[0].body,{...calls[1].body,stream:true})
   assert.ok(!('stream' in calls[1].body))
 }
})

test('unrelated 400 errors and a failed non-streaming retry are final',async()=>{
 for(const [message,count] of [['invalid parameter',1],['upstream error',1],['unsupported stream',2]]){
   const {api,calls}=await setup(()=>Response.json({error:{message}},{status:400}))
   await assert.rejects(api.answer('hi',{onDelta:()=>{}}),{safe:true,status:400})
   assert.equal(calls.length,count)
 }
})

for(const status of [429,402]){
 test('HTTP '+status+' switches providers and marks only the first nonempty delta',async()=>{
   const {api,calls}=await setup((body,url)=>url.startsWith(A)
     ?Response.json({error:{message:'slow down'}},{status})
     :sse(delta({role:'assistant'})+token('b')+token('!')+done),[A,B])
   const {events,onDelta}=observer()
   assert.equal((await api.answer('hi',[],{onDelta})).text,'b!')
   assert.deepEqual(calls.map(c=>c.body.model),['alpha-mini','beta-mini'])
   assert.ok(calls.every(c=>c.body.stream===true))
   assert.deepEqual(events,[['b','b',{reset:true}],['!','b!']])
   assert.equal(api.info().last.provider,'b.example/v1')
 })
}

test('complete discards partial text on in-stream quota failure, including for JSON fallback',async()=>{
 for(const backup of [()=>sse(token('new')+done),()=>Response.json(reply('new'))]){
   const {api}=await setup((body,url)=>url.startsWith(A)
     ?sse(token('partial')+event({error:{status:429,code:'insufficient_quota'}})+done)
     :backup(),[A,B])
   const {events,onDelta}=observer()
   assert.equal((await api.complete({...prompt,onDelta})).text,'new')
   assert.deepEqual(events,[['partial','partial'],['new','new',{reset:true}]])
   assert.equal(api.info().last.provider,'b.example/v1')
 }
})

test('abort interrupts a pending Web stream read and never switches providers',{timeout:2000},async()=>{
 const controller=new AbortController()
 let canceled=false
 const {api,calls}=await setup(()=>sse(new ReadableStream({
   start(source){source.enqueue(Buffer.from(token('first')))},
   cancel(){canceled=true}
 })),[A,B])
 const onDelta=()=>setImmediate(()=>controller.abort('stop'))
 await assert.rejects(api.answer('hi',[],{onDelta},controller.signal),{name:'AbortError'})
 assert.equal(canceled,true)
 assert.equal(calls.length,1)
 assert.equal(api.info().last,undefined)
})

test('abort from an observer stops additional deltas in the same chunk',async()=>{
 const controller=new AbortController()
 const events=[]
 const onDelta=text=>{events.push(text);controller.abort()}
 await assert.rejects(parseChatStream(Readable.from([token('a')+token('b')+done]),{signal:controller.signal,onDelta}),{name:'AbortError'})
 assert.deepEqual(events,['a'])
})

test('abort interrupts a stalled async iterator and an already aborted signal never reads',{timeout:2000},async()=>{
 const controller=new AbortController()
 let reads=0
 const body={
   [Symbol.asyncIterator](){return this},
   next(){
     reads++
     setImmediate(()=>controller.abort())
     return new Promise(()=>{})
   }
 }
 for(let i=0;i<2;i++)await assert.rejects(parseChatStream(body,{signal:controller.signal}),{name:'AbortError'})
 assert.equal(reads,1)
})

test('throwing and rejecting observers cannot break SSE or JSON replies',async()=>{
 for(const respond of [()=>sse(token('o')+token('k')+done),()=>Response.json(reply('ok'))]){
   const {api}=await setup(respond)
   for(const onDelta of [()=>{throw Error('observer')},async()=>{throw Error('observer')}]){
     assert.equal((await api.answer('hi',{onDelta})).text,'ok')
     assert.equal((await api.complete({...prompt,onDelta})).text,'ok')
   }
 }
})

test('parser limits total bytes across chunks and keeps malformed data out of errors',async()=>{
 const chunk=Buffer.alloc(1024*1024,32)
 await assert.rejects(parseChatStream(Readable.from([chunk,chunk,chunk,chunk,'x'])),{code:'SSE_TOO_LARGE',limitBytes:4*1024*1024})
 await assert.rejects(parseChatStream(Readable.from(['data: private-content\n'])),e=>e.safe&&!e.message.includes('private-content'))
})
