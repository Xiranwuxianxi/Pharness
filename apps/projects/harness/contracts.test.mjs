import {test} from 'node:test'
import assert from 'node:assert/strict'
import {RUN_STATES,nextState,parseToolCalls,checkArgs,createBudget,createProgressGuard,classifyRunError,trimToolText} from './contracts.mjs'

const call=(id,args='{}',name='read_file')=>({id,type:'function',function:{name,arguments:args}})
test('state matrix rejects illegal transitions and every terminal late event',()=>{
 const expected={queued:{start:'running',cancel:'canceled',interrupt:'interrupted'},
  running:{ask:'awaiting_human',complete:'completed',fail:'failed',cancel:'canceled',interrupt:'interrupted'},
  awaiting_human:{resume:'running',cancel:'canceled'},interrupted:{resume:'running',cancel:'canceled'}}
 assert.deepEqual(RUN_STATES,['queued','running','awaiting_human','completed','failed','canceled','interrupted'])
 for(const state of [...RUN_STATES,'missing','__proto__'])for(const event of ['start','ask','resume','complete','fail','cancel','interrupt','toString'])
  assert.equal(nextState(state,event),Object.hasOwn(expected,state)&&Object.hasOwn(expected[state],event)?expected[state][event]:null)
})
test('tool calls preserve provider IDs, reserve future IDs and produce stable missing IDs',()=>{
 const message={tool_calls:[call(undefined),call('harness_call_1'),call('a','{"path":"中文 文件.txt"}'),call('a'),null]}
 const {calls}=parseToolCalls(message)
 assert.deepEqual(parseToolCalls(message).calls,calls)
 assert.equal(calls[0].id,'harness_call_1_')
 assert.equal(calls[1].id,'harness_call_1')
 assert.equal(calls[2].args.path,'中文 文件.txt')
 assert.equal(calls[3].id,'a');assert.equal(calls[3].error,'duplicate_id')
 assert.equal(calls[4].error,'bad_shape');assert.ok(calls[4].id)
 assert.deepEqual(parseToolCalls({content:'text'}),{calls:[]})
 assert.deepEqual(parseToolCalls(null),{calls:[]})
 assert.equal(parseToolCalls({tool_calls:{}}).calls[0].error,'bad_shape')
})
test('each malformed or excess call still has one response slot',()=>{
 const raw=[call('bad','{'),call('array','[]'),call('null','null'),call('long','{"x":123}'),call('deep','{"a":{"b":{}}}'),call('shape'),call('extra')]
 raw[5].type='other'
 const result=parseToolCalls({tool_calls:raw},{maxCalls:6,maxArgs:14,maxDepth:2})
 assert.deepEqual(result.calls.map(c=>c.error),['bad_json','bad_shape','bad_shape','','args_too_deep','bad_shape','too_many'])
 assert.equal(result.calls.length,raw.length)
 assert.equal(parseToolCalls({tool_calls:[call('x','{}')]},{maxArgs:1}).calls[0].error,'args_too_long')
 assert.equal(parseToolCalls({tool_calls:[call('x','{"__proto__":{"x":1}}')]}).calls[0].error,'bad_shape')
 assert.equal(parseToolCalls({tool_calls:[call('x','{"constructor":1}')]}).calls[0].error,'bad_shape')
 const malicious=Object.defineProperty({},'function',{get(){throw Error('secret')}})
 assert.doesNotThrow(()=>parseToolCalls({tool_calls:[malicious]}))
 assert.equal(parseToolCalls({tool_calls:[malicious]}).calls[0].error,'bad_shape')
})
test('schema subset validates nested objects, arrays, Unicode lengths and numeric bounds',()=>{
 const schema={type:'object',required:['name','values','enabled'],additionalProperties:false,properties:{
  name:{type:'string',minLength:2,maxLength:3,enum:['中😀','abc']},enabled:{type:'boolean'},
  values:{type:'array',maxItems:2,items:{type:'object',required:['i','n'],additionalProperties:false,
   properties:{i:{type:'integer',minimum:1,maximum:3},n:{type:'number',minimum:0,maximum:1}}}}}}
 const good={name:'中😀',enabled:false,values:[{i:1,n:0.5}]}
 assert.deepEqual(checkArgs(schema,good),{ok:true,errors:[]})
 for(const value of [{...good,name:'a'},{...good,name:'abcde'},{...good,enabled:1},{...good,values:[{i:1.5,n:2}]},
  {...good,values:[{i:0,n:-1}]},{...good,values:[{}, {}, {}]},{...good,extra:true},{name:'abc',values:[]}]){
  const result=checkArgs(schema,value);assert.equal(result.ok,false);assert.ok(result.errors.length);assert.ok(result.errors.every(s=>s.length<40))
 }
 assert.equal(checkArgs({type:'object'},[]).ok,false)
 assert.equal(checkArgs({type:'number'},Infinity).ok,false)
 assert.equal(checkArgs({type:'unknown'},1).ok,false)
 assert.equal(checkArgs({type:'array',items:{type:'boolean'}},[true,false]).ok,true)
})
test('schema checking rejects prototype keys, inherited properties, accessors and cycles',()=>{
 const schema={type:'object',required:['path'],properties:{path:{type:'string'}}}
 for(const value of [JSON.parse('{"path":"x","__proto__":{}}'),JSON.parse('{"path":"x","nested":{"prototype":1}}'),
  Object.create({path:'x'}),Object.defineProperty({},'path',{enumerable:true,get(){throw Error('must not run')}})]){
  assert.equal(checkArgs(schema,value).ok,false)
 }
 const cycle={path:'x'};cycle.x=cycle
 assert.equal(checkArgs(schema,cycle).ok,false)
 assert.equal({}.polluted,undefined)
 assert.equal(checkArgs(schema,Object.assign(Object.create(null),{path:'x'})).ok,true)
})
test('budgets grant exactly the step limit, accumulate tokens and use monotonic elapsed time',()=>{
 let clock=100
 const b=createBudget({maxSteps:2,maxMs:10,maxTokens:5,now:()=>clock})
 assert.equal(b.check(),'');assert.equal(b.step(),'');assert.equal(b.step(),'');assert.equal(b.step(),'steps')
 assert.equal(b.snapshot().steps,2)
 const tokens=createBudget({maxTokens:5,now:()=>clock})
 assert.equal(tokens.tokens(4),'');assert.equal(tokens.tokens(-10),'');assert.equal(tokens.tokens(NaN),'')
 assert.equal(tokens.tokens(1),'tokens');assert.equal(tokens.snapshot().tokens,5)
 const timed=createBudget({maxMs:10,now:()=>clock})
 clock=109;assert.equal(timed.check(),'');clock=110;assert.equal(timed.check(),'time')
 clock=101;assert.equal(timed.check(),'time')
 assert.equal(createBudget({maxMs:0,now:()=>0}).check(),'time')
 assert.equal(createBudget({maxSteps:0,now:()=>0}).check(),'steps')
 const unlimited=createBudget({now:()=>0});assert.equal(unlimited.tokens(10000000),'')
})
test('progress uses canonical arguments, consecutive identical failures and three successes',()=>{
 const guard=createProgressGuard()
 assert.equal(guard.note('read',{a:1,b:2},false,'missing'),'')
 assert.equal(guard.note('read',{b:2,a:1},false,'missing'),'no_progress')
 assert.equal(guard.note('read',{a:1,b:2},false,'other'),'')
 assert.equal(guard.note('other',{},false,'other'),'')
 assert.equal(guard.note('read',{a:1,b:2},false,'other'),'')
 assert.equal(guard.note('read',{},true,''),'')
 assert.equal(guard.note('other',{},true,''),'')
 assert.equal(guard.note('read',{},true,''),'')
 assert.equal(guard.note('read',{},true,''),'no_progress')
 assert.equal(createProgressGuard({maxSame:1}).note('x',{},false,'bad'),'no_progress')
})
test('a tripped signature is blocked at its evidence version, pivots once when allowed, then stops',()=>{
 // 默认不换路：返回值与从前一致，但触发的调用同样被封锁。
 const plain=createProgressGuard()
 assert.equal(plain.note('read',{a:1},false,'missing',{version:'v1'}),'')
 assert.equal(plain.isBlocked('read',{a:1}),false)
 assert.equal(plain.note('read',{a:1},false,'missing',{version:'v1'}),'no_progress')
 assert.equal(plain.isBlocked('read',{a:1}),true);assert.equal(plain.pivotsLeft,1)
 // 允许换路：第一次触发换路，换路次数用完后再触发才收尾。
 const g=createProgressGuard({allowPivot:true})
 assert.equal(g.note('read',{a:1,b:2},false,'missing',{version:'v1'}),'')
 assert.equal(g.note('read',{b:2,a:1},false,'missing',{version:'v1'}),'pivot')
 assert.deepEqual([g.isBlocked('read',{b:2,a:1}),g.isBlocked('read',{a:1}),g.isBlocked('other',{a:1,b:2}),g.pivotsLeft],[true,false,false,0])
 assert.equal(g.isBlocked('read',{a:1,b:2},'v2'),false,'another evidence version is not blocked')
 assert.equal(g.note('list',{},true,'',{digest:'d',version:'v1'}),'')
 assert.equal(g.note('list',{},true,'',{digest:'d',version:'v1'}),'')
 assert.equal(g.note('list',{},true,'',{digest:'d',version:'v1'}),'no_progress')
 // 证据版本变了：自动解封。
 assert.equal(g.note('edit',{path:'x'},true,'',{digest:'e',version:'v2'}),'')
 assert.equal(g.isBlocked('read',{a:1,b:2}),false);assert.equal(g.isBlocked('list',{}),false)
 // 逐次开关与换路次数上限。
 const h=createProgressGuard({maxPivots:2})
 assert.equal(h.note('x',{},false,'bad',{},{allowPivot:true}),'');assert.equal(h.note('x',{},false,'bad',{},{allowPivot:true}),'pivot')
 assert.equal(h.note('y',{},false,'bad',{},{allowPivot:false}),'');assert.equal(h.note('y',{},false,'bad',{},{allowPivot:false}),'no_progress')
 assert.equal(h.note('z',{},false,'bad',{},{allowPivot:true}),'');assert.equal(h.note('z',{},false,'bad',{},{allowPivot:true}),'pivot')
 assert.equal(h.pivotsLeft,0)
 assert.equal(createProgressGuard({allowPivot:true,maxPivots:0}).note('x',{},false,'bad'),'')
 assert.equal(createProgressGuard({allowPivot:true,maxPivots:0,maxSame:1}).note('x',{},false,'bad'),'no_progress')
})
test('error classification emits only safe categories with deterministic precedence',()=>{
 for(const [e,want] of [[{name:'AbortError'},'canceled'],[{code:'ETIMEDOUT'},'timeout'],[{httpStatus:401},'auth'],
  [{httpStatus:429,code:'insufficient_quota'},'quota'],[{httpStatus:429},'rate_limit'],[{code:'ECONNRESET'},'network'],
  [{name:'SyntaxError'},'invalid_response'],[{code:'auth'},'auth'],[{code:'ENETUNREACH'},'network'],
  [{httpStatus:403,code:'content_filter'},'policy'],[{httpStatus:404},'unsupported'],
  [{message:'secret detail'},'unknown'],[null,'unknown'],[{message:'无法连接模型服务'},'network'],[{message:'模型没有返回文本'},'invalid_response']])
  assert.equal(classifyRunError(e),want)
})
test('text trimming counts code points and always marks truncation',()=>{
 assert.deepEqual(trimToolText('中文😀',3),{text:'中文😀',truncated:false,total:3})
 const r=trimToolText('😀'.repeat(30),15)
 assert.equal(r.text,'😀'.repeat(4)+'[truncated]');assert.equal(r.total,30);assert.equal(r.truncated,true)
 assert.equal(Array.from(r.text).length,15)
 assert.equal(trimToolText('x',0).text,'[truncated]')
})
