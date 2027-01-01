import {test} from 'node:test'
import assert from 'node:assert/strict'
import {automaticModels,modelLabel,readyModels,runWithModelFallback} from './cast-fallback.mjs'
import {withQuota} from './cast.mjs'
import {runWithFailover} from './quota-failover.mjs'

const quotaError=()=>Error('quota exceeded')

test('explicit order wins, effort variants dedupe, and unsafe automatic candidates stay out',async()=>{
 const tried=[]
 const member={kind:'acp',model:'home/main-high',fallbacks:['home/main-low','chosen/one-high','chosen/one-low']}
 const list=async()=>['other/standard','other/demo-free','home/pay','home/next-low','home/next-high']
 const result=await runWithModelFallback({member,timeoutMs:1000,list,run:async(model,left,fallback)=>{
   tried.push([model,fallback]);assert.ok(left>0&&left<=1000)
   if(model!=='other/demo-free')throw quotaError()
   return {answer:'ok',model:'other/demo-free-actual'}
 }})
 assert.deepEqual(tried,[['home/main-high',false],['chosen/one-high',true],['home/next-high',true],['other/demo-free',true]])
 assert.equal(result.switchedFrom,'home/main-high');assert.equal(result.model,'other/demo-free-actual')
 assert.deepEqual(automaticModels(['home/a-low','home/a-high','home/b-pay','other/demo-free','other/a'],'home/main-high','acp'),['home/a-high','home/a-low','other/demo-free'])
 assert.deepEqual(automaticModels(['home/chat','home/demo-free','other/paid'],'home/main','http'),['home/demo-free'])
})

test('success on an explicit fallback does not start discovery or record a member quota failure',async()=>{
 const ledger=[]
 const quota={begin:()=>({probe:false,token:1}),noteResult:(_id,result)=>ledger.push(result.kind)}
 const member={kind:'http',model:'main',fallbacks:['next']},members={one:member}
 const answer=await withQuota('one',()=>runWithModelFallback({member,timeoutMs:1000,list:()=>assert.fail('unneeded probe'),run:async model=>{
  if(model==='main')throw quotaError()
  return {answer:'ok'}
 }}),{quota,members})
 assert.equal(answer.model,'next');assert.deepEqual(ledger,['none'])
})

test('exhausted models reach the existing cross-member failover only after local retries',async()=>{
 const log=[]
 const members={first:{kind:'acp',model:'home/main',fallbacks:['home/second']},next:{kind:'acp'}}
 const quota={begin:()=>({probe:false,token:1}),status:()=>({available:true}),noteResult:(id,result)=>log.push([id,result.kind])}
 const result=await runWithFailover({primaryId:'first',quota,members,run:id=>withQuota(id,()=>id==='first'
  ?runWithModelFallback({member:members.first,timeoutMs:1000,list:async()=>['home/third'],run:async model=>{log.push(model);throw quotaError()}})
  :Promise.resolve('from next'),{quota,members})})
 assert.equal(result.value,'from next')
 assert.deepEqual(log,['home/main','home/second','home/third',['first','quota'],['next','none']])
})

test('login, cancellation and timeout stop model attempts immediately',async()=>{
 const member={kind:'acp',model:'home/main',fallbacks:['home/alt','home/last']}
 for(const failure of [Error('HTTP 401 invalid API key'),Object.assign(Error('quota timeout'),{code:'ETIMEDOUT'}),Object.assign(Error('quota canceled'),{code:'ABORT_ERR'})]){
   for(const firstQuota of [false,true]){
     const tried=[]
     await assert.rejects(runWithModelFallback({member,timeoutMs:1000,list:async()=>['home/alt','home/last'],run:async model=>{
       tried.push(model)
       if(firstQuota&&tried.length===1)throw quotaError()
       throw failure
     }}),e=>e===failure)
     assert.equal(tried.length,firstQuota?2:1)
   }
 }
})

test('a default model that needs a sign-in gives way to one that already works',async()=>{
 const models=['["account","v4"]','["bailian","qwen-image"]','["bailian","qwen-chat"]','["keyed","M4"]','["keyed","M4-mini"]','["official","other"]']
 assert.deepEqual(readyModels(models,'["official","main"]'),['["account","v4"]','["bailian","qwen-chat"]','["keyed","M4"]'],'one chat model per other provider')
 assert.deepEqual(readyModels(['home/main','home/a-free','home/b','x/y-pay','default'],'home/main'),['home/a-free'])
 assert.deepEqual(readyModels(['k1','k2'],'k1'),[],'without providers nothing suggests another model would work')
 assert.equal(modelLabel('["keyed","M4"]'),'M4');assert.equal(modelLabel('home/a'),'a')
 const login=Error('HTTP 401 invalid API key'),tried=[],member={kind:'acp'}
 const run=ok=>async(model,_left,fallback)=>{tried.push([model,fallback]);if(model===ok)return {answer:'ok'};throw model===''?Object.assign(login,{model:'["official","main"]'}):Error('HTTP 401 no key')}
 const got=await runWithModelFallback({member,timeoutMs:60000,list:async()=>models,run:run('["keyed","M4"]')})
 assert.deepEqual([got.model,got.switchedFrom,got.reason],['["keyed","M4"]','["official","main"]','login'])
 assert.deepEqual(tried.map(x=>x[0]),['','["account","v4"]','["bailian","qwen-chat"]','["keyed","M4"]'])
 await assert.rejects(runWithModelFallback({member,timeoutMs:60000,list:async()=>models,run:run('none')}),e=>e===login,'the first reason is the one worth showing')
 await assert.rejects(runWithModelFallback({member,timeoutMs:60000,list:async()=>{throw Error('no list')},run:run('none')}),e=>e===login)
 await assert.rejects(runWithModelFallback({member:{kind:'http',model:''},timeoutMs:60000,list:()=>assert.fail('one key, one provider'),run:run('none')}),e=>e===login)
})

test('a spent plan is not tried model by model; the other providers already set up come next',async()=>{
 const plan=n=>'["plan","m'+n+'"]',models=[1,2,3,4,5,6].map(plan).concat('["plan","auto"]','["keyed","M4"]'),tried=[]
 const got=await runWithModelFallback({member:{kind:'acp',model:'m1'},timeoutMs:60000,clock:()=>1000,list:async()=>models,run:async model=>{
  tried.push(model);if(model==='["keyed","M4"]')return {answer:'ok'}
  throw Object.assign(quotaError(),{model:model==='m1'?plan(1):model})
 }})
 assert.deepEqual(tried,['m1',plan(2),plan(3),'["keyed","M4"]']);assert.deepEqual([got.switchedFrom,got.reason,got.until],[plan(1),'quota',null])
})

test('a remembered model goes first and a dead one falls back to the default',async()=>{
 const tried=[],member={kind:'acp'},base={member,timeoutMs:60000,ready:'keyed/m',list:()=>assert.fail('unneeded probe')}
 let got=await runWithModelFallback({...base,run:async model=>{tried.push(model);return {answer:'ok'}}})
 assert.deepEqual(tried,['keyed/m']);assert.equal(got.model,'keyed/m');assert.equal(Object.hasOwn(got,'switchedFrom'),false)
 tried.length=0
 got=await runWithModelFallback({...base,run:async(model,_left,fallback)=>{tried.push([model,fallback]);if(model)throw Error('gone');return {answer:'ok'}}})
 assert.deepEqual(tried,[['keyed/m',false],['',true]]);assert.equal(got.model,undefined)
 const stop=Object.assign(Error('x'),{code:'ETIMEDOUT'})
 await assert.rejects(runWithModelFallback({...base,run:async()=>{throw stop}}),e=>e===stop)
})

test('a non-quota fallback failure does not exhaust the member',async()=>{
 const member={kind:'acp',model:'main',fallbacks:['unsupported']}
 await assert.rejects(runWithModelFallback({member,timeoutMs:1000,list:async()=>[],run:async model=>{
  if(model==='main')throw quotaError()
  throw Error('Model is unsupported')
 }}),/unsupported/)
})

test('a backup that needs a sign-in does not end the search while another provider of the same assistant works',async()=>{
 const member={kind:'acp',model:'home/main',fallbacks:['home/alt']},tried=[]
 const got=await runWithModelFallback({member,timeoutMs:5000+1000,list:async()=>['home/alt','home/last','keyed/M4'],run:async model=>{
  tried.push(model);if(model==='home/main')throw quotaError();if(model==='home/alt')throw Error('HTTP 401 invalid API key');return {answer:'ok'}
 }})
 assert.deepEqual(tried,['home/main','home/alt','keyed/M4']);assert.deepEqual([got.switchedFrom,got.reason],['home/main','quota'])
})
test('a remembered model that breaks is forgotten, also when it times out',async()=>{
 let dropped=0;const late=Object.assign(Error('timeout'),{code:'ETIMEDOUT'})
 await assert.rejects(runWithModelFallback({member:{kind:'acp',model:''},ready:'keyed/M4',dropReady:()=>dropped++,timeoutMs:1000,list:async()=>[],run:async()=>{throw late}}),e=>e===late)
 assert.equal(dropped,1)
})
