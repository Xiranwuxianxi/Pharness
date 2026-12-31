import {test} from 'node:test'
import assert from 'node:assert/strict'
import {automaticModels,runWithModelFallback} from './cast-fallback.mjs'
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
     await assert.rejects(runWithModelFallback({member,timeoutMs:1000,list:()=>assert.fail('unexpected model discovery'),run:async model=>{
       tried.push(model)
       if(firstQuota&&tried.length===1)throw quotaError()
       throw failure
     }}),e=>e===failure)
     assert.equal(tried.length,firstQuota?2:1)
   }
 }
})

test('a non-quota fallback failure does not exhaust the member',async()=>{
 const member={kind:'acp',model:'main',fallbacks:['unsupported']}
 await assert.rejects(runWithModelFallback({member,timeoutMs:1000,list:async()=>[],run:async model=>{
  if(model==='main')throw quotaError()
  throw Error('Model is unsupported')
 }}),/unsupported/)
})
