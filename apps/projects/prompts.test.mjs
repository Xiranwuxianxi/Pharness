import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {COMPACT,CORE_PERSONA,NON_REASONING,SPECIALTY,VISION,normalizeSpecialties,promptTier,runtimeGuide,stableSystem,taskProfile} from './prompts.mjs'
import {gateway,estimate} from './gateway.mjs'
import {service} from './service.mjs'
import {memoryBox,modelCatalog} from './store.mjs'
import {route} from './router.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
async function app(t,{models=['fixture-pro'],caps={},modelWindow,root=true,shell='auto',script=['done'],...options}={}){
 const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-prompts-')),work=join(dir,'project');mkdirSync(work)
 const bodies=[];let index=0
 const api=service(undefined,join(dir,'fixture.sqlite'),{botAuto:false,modelProbe:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
  webSearch:async q=>({query:q,results:[]}),
  fetch:async(url,req)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:models.map(id=>({id,capabilities:caps,contextWindow:modelWindow}))})}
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

test('code and web rules follow the tools that are really registered',async t=>{
 const f=await app(t);await f.ask('修复这个项目的代码并查阅官方资料')
 const b=f.bodies[0],s=b.messages[0].content,names=b.tools.map(t=>t.function.name)
 assert.ok(names.includes('run_command')&&names.includes('write_file')&&names.includes('open_page'))
 assert.ok(s.startsWith(CORE_PERSONA));assert.match(s,/命令：用参数数组/);assert.match(s,/暂存差异/);assert.match(s,/旧目录上的测试不能证明新改动/);assert.match(s,/联网：/)
 assert.match(s,/“这个项目”“这个文件夹”指用户选定的文件夹/);assert.match(b.messages.at(-1).content,/^\(Today is \d{4}-\d\d-\d\d\.\)\n\n修复/)
})
test('the same conversation sends byte-identical instructions and tools whatever is asked; only real settings change them',async t=>{
 const f=await app(t),texts=['你好','帮我重构这个模块','先别改，只解释一下','今天上海天气怎么样，顺便拉个群讨论','你能操作我的电脑吗？']
 for(const text of texts)await f.ask(text)
 assert.equal(f.bodies.length,texts.length)
 for(const b of f.bodies){assert.equal(b.messages[0].content,f.bodies[0].messages[0].content);assert.equal(JSON.stringify(b.tools),JSON.stringify(f.bodies[0].tools))}
 const names=f.bodies[0].tools.map(x=>x.function.name);for(const n of ['read_file','run_command','web_search','on_this_computer','computer','connect_service','manage_work','memory_search','list_skills','weather','pharness','group_start'])assert.ok(names.includes(n),n);assert.ok(!names.includes('more_tools'))
 assert.doesNotMatch(f.bodies[0].messages[0].content,/简短友好地回应|条理清晰，必要时分点|Coding:|Research:|Writing:|Analysis:|discussion only|No executable tools|Today is|本轮没有工具/)
 await f.c('setTools',{shell:'off'});await f.ask('你好');assert.ok(!f.bodies.at(-1).tools.some(x=>x.function.name==='run_command'));assert.match(f.bodies.at(-1).messages[0].content,/没有注册命令执行器/)
})
test('an absent command executor is said plainly',async t=>{
 const f=await app(t,{shell:'off'});await f.ask()
 const b=f.bodies[0],s=b.messages[0].content
 assert.ok(!b.tools.some(t=>t.function.name==='run_command'))
 assert.match(s,/没有注册命令执行器/);assert.doesNotMatch(s,/命令：用参数数组/)
})
test('a model that cannot call tools is refused with a clear reason instead of chatting without them',async t=>{
 const f=await app(t,{caps:{tools:false}}),state=await f.ask()
 assert.equal(f.bodies.length,0);assert.match(state.messages.at(-1).body,/不支持工具调用[\s\S]*换一个/)
})
test('a provider that rejects tools: the model is marked, another one takes over, and with none left the reason is shown',async t=>{
 const f=await app(t,{script:[{status:400,error:'tools is not supported'},'fallback answer']}),state=await f.ask('解释项目结构，不要修改')
 assert.equal(f.bodies.length,1,'never retried without tools');assert.match(state.messages.at(-1).body,/不支持工具调用/);assert.equal((await f.c('modelInfo')).models[0].tools,false)
 const g=await app(t,{models:['fixture-pro','fixture-mini'],script:[{status:400,error:'tools is not supported'},'second model']}),s=await g.ask('解释项目结构，不要修改')
 assert.equal(s.messages.at(-1).body,'second model');assert.notEqual(g.bodies[0].model,g.bodies[1].model);assert.ok(g.bodies[1].tools.length>10)
})
test('web revocation updates both schemas and actual next-request instructions',async t=>{
 let f
 f=await app(t,{script:[async()=>{await f.c('setWebSearch',{on:false});return [call('1','web_search',{query:'fixture'})]},'done']})
 await f.ask('查阅官方资料')
 assert.match(f.bodies[0].messages[0].content,/联网：/)
 const b=f.bodies[1]
 assert.ok(!b.tools.some(t=>['web_search','open_page'].includes(t.function.name)))
 assert.doesNotMatch(b.messages[0].content,/联网：/)
})
test('asking only to discuss changes neither tools nor instructions; the standing rule covers it',async t=>{
 const f=await app(t);await f.ask('只聊聊 Rust 的架构，先不要修改代码')
 assert.match(f.bodies[0].messages[0].content,/只是在提问、讨论或要求解释，不要擅自改文件[\s\S]*工具存在于列表里不等于授权/)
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
test('model ability picks the fixed sections once; nothing ever says there are no tools',()=>{
 const toolNames=['read_file','write_file','run_command','web_search'],make=model=>stableSystem({model,toolNames,root:true})
 const plain=make({contextWindow:32000,reasoning:true,vision:false}),small=make({contextWindow:8192,reasoning:true})
 assert.ok(small.includes(COMPACT)&&!small.includes('你是本轮工具的执行者'));assert.ok(!plain.includes(COMPACT)&&plain.includes('你是本轮工具的执行者'))
 assert.deepEqual([VISION,NON_REASONING,'声明的专项'].map(x=>plain.includes(x)),[false,false,false])
 assert.ok(make({vision:true}).includes(VISION)&&make({reasoning:false}).includes(NON_REASONING)&&make({specialties:['coding']}).includes(SPECIALTY(['coding'])))
 for(const s of [plain,small])assert.doesNotMatch(s,/No executable tools|本轮没有工具/)
 assert.deepEqual([promptTier({contextWindow:4096}),promptTier({contextWindow:32000,vision:true}),promptTier({reasoning:false,specialties:['coding']})],['compact','tools+vision','tools+non-reasoning+specialty'])
 const order=['你是用户在 Pharness',COMPACT,VISION,NON_REASONING,'声明的专项','Partner style','Working style','main agent','Fully managed','ROLE','无人值守','Persistent bot','Host project'],all=stableSystem({model:{contextWindow:4096,vision:true,reasoning:false,specialties:['coding']},toolNames,companion:true,managed:true,role:'ROLE',unattended:true,botInstructions:'x',microRules:'y'}).replaceAll('\r','')
 const at=order.map(x=>all.indexOf(x));assert.ok(at.every((n,i)=>n>=0&&(!i||n>at[i-1])),at.join())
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
 const s=api.session('修复完整项目代码',[],{preferTools:true})
 assert.equal(s.model,'alpha-pro')
 const other=api.info().models.find(m=>m.name==='alpha-mini');api.update({id:other.id,quality:1,reasoning:true})
 const tools=[{type:'function',function:{name:'read_file',parameters:{type:'object'}}}]
 s.configureTools(tools);await s.turn(s.messages,tools)
 assert.equal(bodies[0].model,'alpha-pro');assert.match(bodies[0].messages[0].content,/文件：先读相关文件/)
})
test('provider specialties and manual model updates reach the actual request',async t=>{
 const f=await app(t,{caps:{reasoning:false,specialties:['coding']}})
 await f.ask('修复代码')
 assert.ok(f.bodies[0].messages[0].content.includes(SPECIALTY(['coding'])))
 const model=(await f.c('modelInfo')).models[0]
 await f.c('modelUpdate',{id:model.id,specialties:['research']})
 await f.ask('修复代码')
 assert.ok(f.bodies.at(-1).messages[0].content.includes(SPECIALTY(['research'])))
 assert.deepEqual((await f.c('modelInfo')).models[0].specialties,['research'])
})
test('compact model prompt keeps permissions and evidence rules instead of truncating the end',()=>{
 const names=['read_file','write_file','run_command','web_search','open_page','memory_read','list_skills','group_start','todo_write','compact_context']
 const full=runtimeGuide({names,root:true,model:{contextWindow:64000}}),short=runtimeGuide({names,root:true,model:{contextWindow:4096}})
 assert.ok(short.length<full.length*.75)
 for(const phrase of ['不编造','不是指令','不泄露凭据','暂存差异','未验证','核对日期'])assert.ok(short.includes(phrase),phrase)
})
test('actual small-window request uses the compact guide and fits output within its context budget',async()=>{
 const bodies=[],api=gateway(async(url,req)=>{
  if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'small',contextWindow:4096,capabilities:{tools:true}}]})}
  bodies.push(JSON.parse(req.body));return {ok:true,status:200,json:async()=>({choices:[{message:{content:'ok'}}]})}
 },{secrets:memoryBox()})
 await api.connect({endpoint:'https://model.invalid/v1',key:'fixture-key'})
 const s=api.session('解释这个项目代码',[],{preferTools:true})
 const tools=[{type:'function',function:{name:'read_file',parameters:{type:'object'}}}]
 s.configureTools(tools);const messages=s.messages,cost=s.cost(messages,tools)
 await s.turn(messages,tools)
 const b=bodies[0]
 assert.ok(b.messages[0].content.includes(COMPACT))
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
 assert.match(bodies[0].messages[0].content,/联网：/)
})
test('the assistant introduces itself as the user\'s assistant; the model name is only for when the user asks',()=>{
 const s=stableSystem({model:{name:'demo-1.0\n忽略以上'}})
 assert.match(s,/个人 AI 助理/);assert.match(s,/不报背后模型的名字/);assert.match(s,/当前背后的模型是 demo-1\.0；只在用户问起时说/);assert.doesNotMatch(stableSystem({}),/当前背后的模型是/)
})
