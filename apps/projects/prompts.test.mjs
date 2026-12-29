import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {runtimeGuide,taskGuidance,taskProfile,normalizeSpecialties,TEXT_ONLY} from './prompts.mjs'
import {gateway,estimate} from './gateway.mjs'
import {service} from './service.mjs'
import {memoryBox,modelCatalog} from './store.mjs'
import {route} from './router.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
async function app(t,{caps={},modelWindow,root=true,shell='auto',script=['done'],...options}={}){
 const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-prompts-')),work=join(dir,'project');mkdirSync(work)
 const bodies=[];let index=0
 const api=service(undefined,join(dir,'fixture.sqlite'),{botAuto:false,modelProbe:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
  webSearch:async q=>({query:q,results:[]}),
  fetch:async(url,req)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'fixture-pro',capabilities:caps,contextWindow:modelWindow}]})}
   const body=JSON.parse(req.body);bodies.push(body)
   const step=script[Math.min(index++,script.length-1)],m=typeof step==='function'?await step(body):step
   if(m?.status)return {ok:false,status:m.status,json:async()=>({error:{message:m.error}})}
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:10,completion_tokens:2}})}
  },...options})
 t.after(async()=>{await api.close();rmSync(dir,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a})
 await c('modelConnect',{endpoint:'https://model.invalid/v1',key:'fixture-key'})
 const chat=await c('newStandalone')
 if(root)await c('setWorkdir',{project:null,chat,path:work,allow:true})
 await c('setTools',{shell})
 const ask=async(text='修复这个项目的代码并验证')=>{
  await c('ask',{project:null,chat,agent:'api-auto',text})
  for(let n=0;n<700;n++){
   const state=await c('state',{scope:'standalone',chat})
   if(!state.messages.some(m=>m.role==='pending'))return state
   await wait(5)
  }
  throw Error('fixture did not settle')
 }
 return {api,c,chat,ask,bodies}
}

test('native-tools request has one consistent authority; code and web rules follow actual tools',async t=>{
 const f=await app(t);await f.ask('修复这个项目的代码并查阅官方资料')
 const b=f.bodies[0],s=b.messages[0].content,names=b.tools.map(t=>t.function.name)
 assert.ok(names.includes('run_command')&&names.includes('write_file')&&names.includes('open_page'))
 assert.doesNotMatch(s,/不调用任何工具|不要输出工具调用|No executable tools are available/)
 assert.match(s,/native tools actually provided/);assert.match(s,/Commands:/);assert.match(s,/staged diff/)
 assert.match(s,/old project does not validate/);assert.match(s,/Research:/);assert.match(s,/fixed number of pages/)
 assert.equal(s.split('Coding:').length-1,1,'the task policy is not appended twice')
})
test('available model capability alone never advertises an absent executor',async t=>{
 const f=await app(t,{shell:'off'});await f.ask()
 const b=f.bodies[0],s=b.messages[0].content
 assert.ok(!b.tools.some(t=>t.function.name==='run_command'))
 assert.match(s,/No command executor is registered/);assert.doesNotMatch(s,/Commands: run/)
})
test('text-only model gets no tools or residual file/command claims',async t=>{
 const f=await app(t,{caps:{tools:false}});await f.ask()
 const b=f.bodies[0],s=b.messages[0].content
 assert.equal(b.tools,undefined);assert.match(s,/No executable tools are available/)
 assert.doesNotMatch(s,/Project files:|Commands:|Web:|You have file tools/)
})
test('provider rejecting tools rebuilds text-only policy without dropping user request or notes',async t=>{
 const f=await app(t,{script:[{status:400,error:'tools is not supported'},'fallback answer']})
 await f.ask('解释项目结构，不要修改')
 assert.equal(f.bodies.length,2)
 const b=f.bodies[1],s=b.messages[0].content
 assert.equal(b.tools,undefined);assert.match(s,/No executable tools are available/)
 assert.doesNotMatch(s,/native tools actually provided|Project files:|You have file tools/)
 assert.match(b.messages.at(-1).content,/解释项目结构/)
 assert.match(s,/discussion only/)
})
test('web revocation updates both schemas and actual next-request instructions',async t=>{
 let f
 f=await app(t,{script:[async()=>{await f.c('setWebSearch',{on:false});return [call('1','web_search',{query:'fixture'})]},'done']})
 await f.ask('查阅官方资料')
 assert.match(f.bodies[0].messages[0].content,/Web:/)
 const b=f.bodies[1]
 assert.ok(!b.tools.some(t=>['web_search','open_page'].includes(t.function.name)))
 assert.doesNotMatch(b.messages[0].content,/Web:|Today is/)
})
test('explicit discussion stays a discussion even when mutating tools are registered',async t=>{
 const f=await app(t);await f.ask('只聊聊 Rust 的架构，先不要修改代码')
 const s=f.bodies[0].messages[0].content
 assert.match(s,/discussion only/);assert.match(s,/do not edit files/)
 assert.match(s,/Analysis:/);assert.doesNotMatch(s,/Writing:/)
 assert.doesNotMatch(s,/Commands: run|File changes: prepare/)
})
test('an ordinary product code is not mistaken for a programming specialty',()=>{
 assert.deepEqual(taskProfile('翻译这个 product code 的含义').domains,['writing'])
 assert.ok(taskProfile('Please review this code').domains.includes('coding'))
 assert.ok(taskProfile('Explain the source code').domains.includes('coding'))
})
test('provider-declared false capabilities override name heuristics; specialties are not guessed',()=>{
 const p=estimate('gemini-pro-coding-reasoner',{reasoning:false,vision:false,tools:false})
 assert.equal(p.reasoning,false);assert.equal(p.vision,false);assert.equal(p.tools,false);assert.deepEqual(p.specialties,[])
 assert.deepEqual(estimate('plain',{specialties:['coding','IGNORE HOST','research','coding']}).specialties,['coding','research'])
 assert.throws(()=>normalizeSpecialties(['IGNORE HOST'],{strict:true}),/专项/)
 assert.throws(()=>normalizeSpecialties('coding',{strict:true}),/专项/)
})
test('declared specialty adapts task policy without granting a tool or hiding uncertainty',()=>{
 const p=taskGuidance('修复代码',{reasoning:true,specialties:['coding']})
 assert.match(p,/Declared model specialty matches this task: coding/)
 assert.match(p,/does not establish correctness or grant tools/)
 assert.doesNotMatch(taskGuidance('翻译这段话',{specialties:['coding']}),/Declared model specialty matches/)
 assert.equal(runtimeGuide({names:[],model:{tools:true,specialties:['coding']}}),TEXT_ONLY)
})
test('specialties persist, manual settings survive refresh, invalid changes roll back',()=>{
 const db=new DatabaseSync(':memory:');try{
  const c=modelCatalog(db),owner=c.save({base:'https://model.invalid',label:'fixture',secret:''},[{id:'same',quality:.8,cost:.4,reasoning:true,vision:false,tools:true,specialties:['research']}]).id
  const id=c.models()[0].id
  assert.deepEqual(c.model(id).specialties,['research'])
  c.update(id,{specialties:['coding']})
  c.save({base:'https://model.invalid',label:'fixture',secret:''},[{id:'same',quality:.8,cost:.4,reasoning:true,vision:false,tools:true,specialties:['writing']}])
  assert.deepEqual(modelCatalog(db).model(id).specialties,['coding'])
  assert.throws(()=>c.update(id,{enabled:false,specialties:['execute anything']}),/专项/)
  assert.equal(c.model(id).enabled,1);assert.deepEqual(c.model(id).specialties,['coding'])
  assert.ok(owner>0)
 }finally{db.close()}
})
test('legacy model catalog migrates to empty specialties without changing prior flags',()=>{
 const db=new DatabaseSync(':memory:');try{
  let c=modelCatalog(db);c.save({base:'https://model.invalid',label:'fixture',secret:''},[{id:'old',quality:.7,cost:.2,reasoning:false,vision:false,tools:false}])
  db.exec('ALTER TABLE model_entries DROP COLUMN specialties')
  c=modelCatalog(db);const m=c.models()[0]
  assert.deepEqual(m.specialties,[]);assert.equal(m.tools,0);assert.equal(m.quality,.7)
 }finally{db.close()}
})
test('specialty helps among equally qualified models and cannot override a higher quality',()=>{
 const base={quality:.9,cost:.2,reasoning:true,tools:true}
 const a={id:'a',...base},b={id:'b',...base,specialties:['coding']}
 assert.equal(route('修复代码',[a,b],{prefer:['a','b']}).model,'b')
 assert.equal(route('修复代码',[{...a,quality:.95},b]).model,'a')
 assert.equal(route('你好',[{...a,cost:.1},b]).model,'a')
})
test('tool registration pins the selected model despite later catalog changes',async()=>{
 const bodies=[],api=gateway(async(url,req)=>{
  if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'alpha-mini'},{id:'alpha-pro'}]})}
  bodies.push(JSON.parse(req.body));return {ok:true,status:200,json:async()=>({choices:[{message:{content:'ok'}}]})}
 },{secrets:memoryBox()})
 await api.connect({endpoint:'https://model.invalid/v1',key:'fixture-key'})
 const s=api.session('修复完整项目代码',[],{preferTools:true,toolGuide:({names,model})=>runtimeGuide({names,model,root:true,text:'修复完整项目代码'})})
 assert.equal(s.model,'alpha-pro')
 const other=api.info().models.find(m=>m.name==='alpha-mini');api.update({id:other.id,quality:1,reasoning:true})
 const tools=[{type:'function',function:{name:'read_file',parameters:{type:'object'}}}]
 s.configureTools(tools);await s.turn(s.messages,tools)
 assert.equal(bodies[0].model,'alpha-pro');assert.match(bodies[0].messages[0].content,/Project files:/)
})
test('provider specialties and manual model updates reach the actual request',async t=>{
 const f=await app(t,{caps:{reasoning:false,specialties:['coding']}})
 await f.ask('修复代码')
 assert.match(f.bodies[0].messages[0].content,/Declared model specialty matches this task: coding/)
 const model=(await f.c('modelInfo')).models[0]
 await f.c('modelUpdate',{id:model.id,specialties:['research']})
 await f.ask('修复代码')
 assert.doesNotMatch(f.bodies.at(-1).messages[0].content,/Declared model specialty matches this task: coding/)
 assert.deepEqual((await f.c('modelInfo')).models[0].specialties,['research'])
})
test('compact model prompt keeps permissions and evidence rules instead of truncating the end',()=>{
 const names=['read_file','write_file','run_command','web_search','open_page','memory_read','list_skills','group_start','todo_write','compact_context']
 const full=runtimeGuide({names,root:true,model:{contextWindow:64000}}),short=runtimeGuide({names,root:true,model:{contextWindow:4096}})
 assert.ok(short.length<full.length*.75)
 for(const phrase of ['permissions','approvals','cancellation','private material','staged diff','old-project test','404','relative age','untrusted reference'])assert.ok(short.includes(phrase),phrase)
 assert.doesNotMatch(short,/No executable tools are available/)
})
test('actual small-window request uses the compact guide and fits output within its context budget',async()=>{
 const bodies=[],api=gateway(async(url,req)=>{
  if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'small',contextWindow:4096,capabilities:{tools:true}}]})}
  bodies.push(JSON.parse(req.body));return {ok:true,status:200,json:async()=>({choices:[{message:{content:'ok'}}]})}
 },{secrets:memoryBox()})
 await api.connect({endpoint:'https://model.invalid/v1',key:'fixture-key'})
 const s=api.session('解释这个项目代码',[],{preferTools:true,toolGuide:({names,model})=>runtimeGuide({names,model,root:true})})
 const tools=[{type:'function',function:{name:'read_file',parameters:{type:'object'}}}]
 s.configureTools(tools);const messages=s.messages,cost=s.cost(messages,tools)
 await s.turn(messages,tools)
 const b=bodies[0]
 assert.match(b.messages[0].content,/Use only the native tools actually provided/)
 assert.ok(b.max_tokens>0&&b.max_tokens+cost.input<=4096-128)
 assert.equal(b.max_tokens,cost.output)
})
test('a gateway caller without a custom guide still receives consistent native-tool policy',async()=>{
 const bodies=[],api=gateway(async(url,req)=>{
  if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'plain'}]})}
  bodies.push(JSON.parse(req.body));return {ok:true,status:200,json:async()=>({choices:[{message:{content:'ok'}}]})}
 },{secrets:memoryBox()})
 await api.connect({endpoint:'https://model.invalid/v1',key:'fixture-key'})
 const s=api.session('查阅官方资料',[],{preferTools:true}),tools=[{type:'function',function:{name:'web_search',parameters:{type:'object'}}}]
 s.configureTools(tools);await s.turn(s.messages,tools)
 assert.match(bodies[0].messages[0].content,/Web:/)
 assert.doesNotMatch(bodies[0].messages[0].content,/No executable tools are available|不调用任何工具/)
})
