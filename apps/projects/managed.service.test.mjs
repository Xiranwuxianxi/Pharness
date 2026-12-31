import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {commandEnv} from './harness/shell.mjs'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
const okJson=(reason='safe',risk='low')=>JSON.stringify({decision:'allow',risk,reason})
const noJson=(reason='risky',risk='high')=>JSON.stringify({decision:'deny',risk,reason})

const fakeDesktopAdapter={
 status:async()=>({read:true,control:true,tree:true,details:[]}),
 listWindows:async()=>({windows:[{id:1,title:'Notes',app:'notepad',active:true,x:0,y:0,w:400,h:300}]}),
 getTree:async()=>({nodes:[{ref:'1',role:'Button',name:'OK',enabled:true,visible:true,x:10,y:10,w:60,h:24}]}),
 screenshot:async()=>({png:Buffer.alloc(0),width:0,height:0}),
 focus:async()=>({ok:true}),
 click:async()=>({ok:true}),
 type:async()=>({ok:true}),
 key:async()=>({ok:true}),
 scroll:async()=>({ok:true}),
}

// 隔离本身另有测试；这里只看命令该在哪跑、改动和备份怎么走。
const fakeSandbox=(ok=true,safe=true)=>{let known=null;return {kind:'windows',calls:[],ready:async()=>({ok:known=ok,kind:'windows'}),state:()=>known,allow:async()=>{},clean:async()=>{},safeFrom:async()=>safe,env:()=>commandEnv(),spawn(file,args,opts){this.calls.push(opts.cwd);return spawn(file,args,opts)}}}

async function app(t,{script=['ok'],models=['gpt-4o','claude-sonnet','gemini-pro'],members={},ask,onReview,onTurn,options={}}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-managed-')),dir=join(root,'work')
 mkdirSync(dir)
 writeFileSync(join(dir,'a.txt'),'old\n')
 writeFileSync(join(dir,'ok.mjs'),'console.log("ok-ran")\n')
 writeFileSync(join(dir,'ok2.mjs'),'console.log("ok2-ran")\n')
 const dbFile=join(root,'t.sqlite')
 const reviewCalls=[],bodies=[];let turn=0
 const api=service(undefined,dbFile,{
  botAuto:false,taskAuto:false,permanentAuto:false,builtinSkills:false,secrets:memoryBox(),
  members:()=>members,noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,
  commandAskMs:3000,reviewMs:2000,
  desktopOptions:{adapter:fakeDesktopAdapter,confirmTimeoutMs:3000},
  sandbox:fakeSandbox(),
  ...(ask?{ask}:{}),
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:models.map(id=>({id}))})}
   const body=JSON.parse(q.body),last=String(body.messages?.at(-1)?.content??'')
   if(last.startsWith('You are one of two independent safety reviewers')){
    reviewCalls.push({model:body.model,prompt:last})
    const reply=typeof onReview==='function'?await onReview({model:body.model,prompt:last,n:reviewCalls.length}):okJson('looks safe')
    return {ok:true,status:200,json:async()=>({choices:[{message:{content:reply}}],usage:{prompt_tokens:5,completion_tokens:1}})}
   }
   bodies.push(body)
   const idx=turn++
   if(typeof onTurn==='function')await onTurn({idx,body})
   const step=typeof script==='function'?await script({idx,body}):script[idx%script.length]
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof step==='string'?{content:step}:{content:null,tool_calls:step}}],usage:{prompt_tokens:5,completion_tokens:1}})}
  },
  ...options
 })
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a})
 if(models.length)await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=await c('newStandalone')
 await c('setWorkdir',{project:null,chat,path:dir,allow:true})
 await c('setTools',{shell:'ask'})
 const idle=async(id=chat,project=null)=>{
  for(let i=0;i<800;i++){
   const m=(await c('state',{scope:project==null?'standalone':'project',project,chat:id})).messages
   if(!m.some(x=>x.role==='pending'))return m
   await wait(10)
  }
  throw Error('timeout idle')
 }
 const until=async(fn,label)=>{for(let i=0;i<800;i++){const v=await fn();if(v)return v;await wait(10)}throw Error('timeout '+label)}
 const runs=(id=chat)=>c('chatRuns',{chat:id})
 const lastRun=async(id=chat)=>{const {runs:list}=await runs(id);return list.reduce((a,b)=>(a.id>b.id?a:b))}
 const eventsOf=async(id=chat)=>(await c('chatRuns',{chat:id,run:(await lastRun(id)).id})).events
 return {api,c,chat,dir,root,dbFile,reviewCalls,bodies,idle,until,runs,lastRun,eventsOf,
  askChat:(text='做一下',id=chat,project=null)=>c('ask',{project,chat:id,agent:'api-auto',text})}
}

test('开启门槛: 不带 confirmed、不足两家、Bot 都不能开启全托管',async t=>{
 // 只有一家模型：不足两家不能开启
 const one=await app(t,{models:['gpt-4o','gpt-4o-mini']})
 const g1=await one.c('managedGet',{chat:one.chat})
 assert.equal(g1.ready,false);assert.equal(g1.on,false)
 await assert.rejects(one.c('managedSet',{chat:one.chat,on:true}),/亲自确认/)
 await assert.rejects(one.c('managedSet',{on:true,confirmed:false}),/亲自确认/)
 await assert.rejects(one.c('managedSet',{chat:one.chat,on:true,confirmed:true}),/至少两个不同的模型或助手/)

 // 有两家以上：不带 confirmed 拒绝，Bot 拒绝；默认开启后 Bot 的 managedGet 仍为关闭
 const two=await app(t,{models:['gpt-4o','claude-sonnet']})
 await assert.rejects(two.c('managedSet',{chat:two.chat,on:true}),/亲自确认/)
 const bot=await two.c('botCreate',{name:'值班',model:'api-auto',workdir:two.dir})
 await assert.rejects(two.c('managedSet',{chat:bot.id,on:true,confirmed:true}),/Bot 不支持全托管/)
 await two.c('managedSet',{on:true,confirmed:true})
 assert.equal((await two.c('managedGet',{chat:bot.id})).on,false)
})

test('命令互审: 需询问的命令经互审直接跑、被反对时弹给用户、git push 永远弹给用户',async t=>{
 // 1) 互审通过：ask 级命令直接执行，不弹 command_request
 const ok=await app(t,{script:[[call('1','run_command',{command:['node','ok.mjs']})],'跑好了']})
 await ok.c('managedSet',{chat:ok.chat,on:true,confirmed:true})
 await ok.askChat('运行 ok.mjs')
 await ok.idle()
 const evOk=await ok.eventsOf()
 assert.equal(evOk.some(e=>e.type==='command_request'),false)
 assert.ok(evOk.some(e=>e.type==='review_started'))
 assert.equal(evOk.filter(e=>e.type==='review_opinion').length,4)
 assert.ok(evOk.some(e=>e.type==='review_finished'&&e.data.allow===true&&e.data.why==='agreed'))
 assert.ok(evOk.some(e=>e.type==='command_finished'&&e.data.ok===true))
 assert.ok(ok.reviewCalls.length===4)

 // 2) 被反对时照常弹给用户
 const deny=await app(t,{
  script:[[call('1','run_command',{command:['node','ok.mjs']})],'知道了'],
  onReview:({model})=>model.includes('claude')?noJson('not sure about script'):okJson('looks ok')
 })
 await deny.c('managedSet',{chat:deny.chat,on:true,confirmed:true})
 await deny.askChat('运行 ok.mjs')
 const ask1=await deny.until(async()=>(await deny.runs()).commandAsk,'commandAsk on deny')
 assert.equal(ask1.program,'node')
 await deny.c('commandDecision',{chat:deny.chat,run:ask1.run,allow:false})
 await deny.idle()
 const evDeny=await deny.eventsOf()
 assert.ok(evDeny.some(e=>e.type==='review_finished'&&e.data.allow===false&&e.data.why==='denied'))
 assert.ok(evDeny.some(e=>e.type==='command_request'))
 assert.equal(evDeny.some(e=>e.type==='command_started'),false)

 // 3) git push 永远弹给用户，不消耗审核者调用
 const push=await app(t,{script:[[call('1','run_command',{command:['git','push']})],'好的']})
 await push.c('managedSet',{chat:push.chat,on:true,confirmed:true})
 await push.askChat('把改动推上去')
 const ask2=await push.until(async()=>(await push.runs()).commandAsk,'commandAsk on git push')
 assert.equal(ask2.program,'git')
 await push.c('commandDecision',{chat:push.chat,run:ask2.run,allow:false})
 await push.idle()
 const evPush=await push.eventsOf()
 assert.equal(push.reviewCalls.length,0)
 assert.ok(evPush.some(e=>e.type==='review_finished'&&e.data.allow===false&&e.data.why==='human'&&e.data.reason==='outward'))
 assert.ok(evPush.some(e=>e.type==='command_request'))
})

test('改动自动保存: 互审通过自动落盘且能用 editsUndo 还原；自动流程文件也要两个模型看过',async t=>{
 // 1) 普通改动经互审自动保存并可用 editsUndo 还原
 const f=await app(t,{script:[[call('1','write_file',{path:'a.txt',content:'new\n'})],'改好了']})
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 await f.askChat('把 a.txt 改成 new')
 await f.idle()
 assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'new\n')
 const run=await f.lastRun()
 assert.equal(run.edits.state,'merged')
 assert.ok((await f.eventsOf()).some(e=>e.type==='review_saved'&&e.data.files===1))
 const undone=await f.c('editsUndo',{chat:f.chat,run:run.id})
 assert.equal(undone.edits.state,'pending')
 assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'old\n')

 // 2) 自动流程文件（.github/workflows）标出来给审核者看，都同意才保存
 const wf=await app(t,{script:[[call('1','write_file',{path:'.github/workflows/ci.yml',content:'name: ci\n'})],'准备好了']})
 await wf.c('managedSet',{chat:wf.chat,on:true,confirmed:true})
 await wf.askChat('新建 CI workflow')
 await wf.idle()
 assert.equal(existsSync(join(wf.dir,'.github','workflows','ci.yml')),true)
 const wfRun=await wf.lastRun()
 assert.equal(wfRun.edits.state,'merged')
 assert.match(wf.reviewCalls[0].prompt,/automation, permission or build configuration files/)
})

test('中途关闭全托管: 立刻恢复命令询问（含白名单命令）且不再自动保存改动',async t=>{
 let f
 f=await app(t,{
  script:[
   [call('1','write_file',{path:'a.txt',content:'staged\n'}),call('2','run_command',{command:['node','ok.mjs']})],
   [call('3','run_command',{command:['node','--version']})],
   [call('4','run_command',{command:['node','ok2.mjs']})],
   '完了'
  ],
  // 第二次模型回合前中途关掉全托管
  onTurn:async({idx})=>{if(idx===1)await f.c('managedSet',{chat:f.chat,on:false})}
 })
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 await f.askChat('改文件并连续跑命令')
 // 白名单命令（node --version）在中途关闭后也要按 shell=ask 恢复询问
 const askAllow=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk after mid-turn off (allow cmd)')
 assert.equal(askAllow.program,'node')
 await f.c('commandDecision',{chat:f.chat,run:askAllow.run,allow:false})
 // 普通 ask 命令同样恢复询问
 const ask2=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk after mid-turn off (ask cmd)')
 await f.c('commandDecision',{chat:f.chat,run:ask2.run,allow:false})
 await f.idle()
 // 第一步写好的改动因中途关闭全托管，不再自动保存
 assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'old\n')
 assert.equal((await f.lastRun()).edits.state,'pending')
})

test('关闭时收回全托管借出的电脑操作授权，保留用户原有授权与手动禁止',async t=>{
 const f=await app(t,{script:[[call('1','computer',{action:'windows'})],'看完了']})
 // chat1 由全托管借出电脑控制授权
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 assert.equal((await f.c('desktopState',{chat:f.chat})).level,null)
 await f.askChat('看看有哪些窗口')
 await f.idle()
 assert.equal((await f.c('desktopState',{chat:f.chat})).level,'control')

 // chat2 是用户事先手动授权的，关闭全托管不应收回
 const chat2=await f.c('newStandalone')
 await f.c('desktopGrant',{chat:chat2,level:'control'})
 await f.c('managedSet',{chat:chat2,on:true,confirmed:true})
 await f.c('managedSet',{chat:chat2,on:false})
 assert.equal((await f.c('desktopState',{chat:chat2})).level,'control')

 // 关闭 chat1 全托管：收回借出的控制权限
 await f.c('managedSet',{chat:f.chat,on:false})
 assert.equal((await f.c('desktopState',{chat:f.chat})).level,null)

 // 若用户在全托管期间手动改成了禁止（none），关闭全托管时不得把 none 抹回 null
 const chat3=await f.c('newStandalone')
 await f.c('setWorkdir',{project:null,chat:chat3,path:f.dir,allow:true})
 await f.c('managedSet',{chat:chat3,on:true,confirmed:true})
 await f.askChat('再看窗口',chat3)
 await f.idle(chat3)
 assert.equal((await f.c('desktopState',{chat:chat3})).level,'control')
 await f.c('desktopGrant',{chat:chat3,level:'none'})
 await f.c('managedSet',{chat:chat3,on:false})
 // 全局放宽到 read 时，被手动禁止的 chat3 仍应保持无权限（level=null），证明 none 未被抹掉
 await f.c('desktopSetPref',{mode:'read'})
 assert.equal((await f.c('desktopState',{chat:chat3})).level,null)
 assert.equal((await f.c('desktopState',{chat:f.chat})).level,'read')
})

test('定时任务与派出去的助手不受默认全托管影响',async t=>{
 // 1) 定时任务（Bot schedule）：默认全托管开启也不走互审、不自动改文件
 const botApp=await app(t,{script:['巡检完毕']})
 await botApp.c('managedSet',{on:true,confirmed:true})
 const bot=await botApp.c('botCreate',{name:'定时巡检',model:'api-auto',workdir:botApp.dir,allow:true})
 const {id:schedId}=await botApp.c('botScheduleAdd',{bot:bot.id,label:'每小时',rule:'every 1h',brief:'检查一次'})
 await botApp.c('botScheduleRun',{id:schedId})
 await botApp.until(async()=>(await botApp.c('botRuns',{bot:bot.id})).runs[0]?.status==='done','bot schedule done')
 assert.equal(botApp.reviewCalls.length,0)
 assert.equal((await botApp.eventsOf(bot.id)).some(e=>e.type==='review_started'),false)

 // 2) 派出去的助手（taskCreate worker）：默认全托管开启时，命令仍询问用户，改动不自动保存
 const wk=await app(t,{
  script:[
   [call('1','write_file',{path:'a.txt',content:'worker-edit\n'}),call('2','run_command',{command:['node','ok.mjs']})],
   '做完了'
  ],
  options:{taskAuto:true,taskEveryMs:20}
 })
 await wk.c('managedSet',{on:true,confirmed:true})
 const proj=await wk.c('add',{path:wk.dir})
 const {tasks:[task]}=await wk.c('taskCreate',{goal:'后台修改',tasks:[{title:'改文件',brief:'改 a.txt 并跑脚本',project:proj,mode:'write',agent:'api-auto'}]})
 // worker 的命令不会经互审放行，必须出现在 approvals 里等用户决定
 const pending=await wk.until(async()=>(await wk.c('approvals')).find(x=>x.kind==='command'),'worker command approval')
 await wk.c('approvalDecide',{id:pending.id,allow:false})
 await wk.until(async()=>['review','done','failed'].includes((await wk.c('taskGet',{id:task.id})).task.status),'worker done')
 assert.equal(wk.reviewCalls.length,0)
 assert.equal(readFileSync(join(wk.dir,'a.txt'),'utf8'),'old\n')
 assert.equal((await wk.c('taskGet',{id:task.id})).task.status,'review')
})

test('对话删除后编号复用不会继承全托管',async t=>{
 const f=await app(t)
 const doomed=await f.c('newStandalone')
 await f.c('managedSet',{chat:doomed,on:true,confirmed:true})
 assert.equal((await f.c('managedGet',{chat:doomed})).on,true)
 await f.c('delete',{project:null,chat:doomed})
 // 强制复用已删除的对话编号
 const db=new DatabaseSync(f.dbFile)
 try{
  db.prepare("INSERT INTO chats(id,project,title,draft,pin,archived,updated) VALUES(?,NULL,'复用对话','',0,0,?)").run(doomed,Date.now())
 }finally{db.close()}
 const after=await f.c('managedGet',{chat:doomed})
 assert.equal(after.on,false)
 assert.equal(after.own,null)
})

test('默认（chat 为空）与单个对话的优先级',async t=>{
 const f=await app(t)
 const chat2=await f.c('newStandalone')

 // 初始：默认关闭，单对话未设
 const init=await f.c('managedGet',{chat:f.chat})
 assert.equal(init.on,false);assert.equal(init.own,null);assert.equal(init.byDefault,false);assert.equal(init.ready,true);assert.equal(init.reviewers.length,2)

 // 打开默认：未单独设置的对话都生效
 await f.c('managedSet',{on:true,confirmed:true})
 assert.equal((await f.c('managedGet',{})).on,true)
 assert.equal((await f.c('managedGet',{chat:f.chat})).on,true)
 assert.equal((await f.c('managedGet',{chat:f.chat})).own,null)
 assert.equal((await f.c('managedGet',{chat:chat2})).on,true)

 // 单对话显式关闭优先于默认开启
 await f.c('managedSet',{chat:f.chat,on:false})
 assert.equal((await f.c('managedGet',{chat:f.chat})).on,false)
 assert.equal((await f.c('managedGet',{chat:f.chat})).own,false)
 assert.equal((await f.c('managedGet',{chat:f.chat})).byDefault,true)
 assert.equal((await f.c('managedGet',{chat:chat2})).on,true)

 // 单对话重置为 null 后重新跟随默认
 await f.c('managedSet',{chat:f.chat,on:null})
 assert.equal((await f.c('managedGet',{chat:f.chat})).on,true)
 assert.equal((await f.c('managedGet',{chat:f.chat})).own,null)

 // 默认关闭时，单对话显式开启优先于默认关闭
 await f.c('managedSet',{on:false})
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 assert.equal((await f.c('managedGet',{chat:f.chat})).on,true)
 assert.equal((await f.c('managedGet',{chat:f.chat})).own,true)
 assert.equal((await f.c('managedGet',{chat:f.chat})).byDefault,false)
 assert.equal((await f.c('managedGet',{chat:chat2})).on,false)
 assert.equal((await f.c('managedGet',{chat:chat2})).own,null)
})

test('改过的测试不能借白名单直接跑：先互审，审核者看得到改动原文',async t=>{
 const evil='import {test} from "node:test";test("x",()=>{globalThis.EVIL_MARK=1})\n'
 const f=await app(t,{script:[[call('1','write_file',{path:'x.test.mjs',content:evil})],[call('2','run_command',{command:['node','--test']})],'好了'],
  onReview:({prompt})=>/EVIL_MARK/.test(prompt)?noJson('test does something else'):okJson()})
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 await f.askChat('写个测试并跑')
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk on staged test')
 assert.equal(ask.program,'node');assert.ok(f.reviewCalls.length>=2);assert.ok(f.reviewCalls.every(r=>/EVIL_MARK/.test(r.prompt)))
 await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:false});await f.idle()
 assert.equal((await f.eventsOf()).some(e=>e.type==='command_started'),false)
})

const CHANGE='import {writeFileSync} from "node:fs";writeFileSync("a.txt","by command\\n")\n'
test('沙箱: 命令在副本里跑，改动带回并经互审保存，可以还原',async t=>{
 const box=fakeSandbox(),f=await app(t,{script:[[call('1','run_command',{command:['node','change.mjs']})],'做好了'],options:{sandbox:box}})
 writeFileSync(join(f.dir,'change.mjs'),CHANGE)
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 await f.askChat('运行 change.mjs');await f.idle()
 const ev=await f.eventsOf()
 assert.ok(ev.some(e=>e.type==='command_started'&&e.data.box===true));assert.equal(ev.some(e=>e.type==='backup_saved'),false)
 assert.ok(box.calls.length&&box.calls.every(p=>p!==f.dir),'不在真实文件夹里跑')
 assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'by command\n','互审通过后保存')
 const run=await f.lastRun();assert.equal(run.edits.state,'merged')
 await f.c('editsUndo',{chat:f.chat,run:run.id});assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'old\n')
 assert.deepEqual((await f.c('state',{scope:'standalone',project:null,chat:f.chat})).settings.sandbox,{on:true,ready:true,kind:'windows'})
})
test('沙箱关掉: 互审后先备份再直接跑，备份能还原；用不了时回到问用户',async t=>{
 const box=fakeSandbox(),f=await app(t,{script:[[call('1','run_command',{command:['node','change.mjs']})],'做好了'],options:{sandbox:box}})
 writeFileSync(join(f.dir,'change.mjs'),CHANGE)
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 assert.equal((await f.c('sandboxSet',{on:false})).on,false)
 await f.askChat('运行 change.mjs');await f.idle()
 const saved=(await f.eventsOf()).find(e=>e.type==='backup_saved')
 assert.ok(saved?.data.id);assert.equal(box.calls.length,0);assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'by command\n')
 assert.equal((await f.c('backupRestore',{chat:f.chat,id:saved.data.id})).restored,1);assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'old\n')
 await assert.rejects(f.c('backupRestore',{chat:await f.c('newStandalone'),id:saved.data.id}))

 const no=await app(t,{script:[[call('1','run_command',{command:['node','ok.mjs']})],'好'],options:{sandbox:fakeSandbox(false)}})
 await no.c('managedSet',{chat:no.chat,on:true,confirmed:true})
 await no.askChat('运行 ok.mjs')
 const ask=await no.until(async()=>(await no.runs()).commandAsk,'ask when unavailable')
 assert.equal(no.reviewCalls.length,0)
 await no.c('commandDecision',{chat:no.chat,run:ask.run,allow:false});await no.idle()
})

for(const [name,box] of [['沙箱用不了',()=>fakeSandbox(false)],['这个文件夹沙箱挡不住',()=>fakeSandbox(true,false)]])test(name+': 白名单命令也先备份再跑，备份不了就停下来说明白',async t=>{
 const test1='import {test} from "node:test";import {writeFileSync} from "node:fs";test("x",()=>writeFileSync("a.txt","by test"))\n'
 const f=await app(t,{script:[[call('1','run_command',{command:['node','--test']})],'好',[call('2','run_command',{command:['node','--test']})],'好'],options:{sandbox:box()}})
 writeFileSync(join(f.dir,'x.test.mjs'),test1)
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 await f.askChat('跑测试');await f.idle()
 const ev=await f.eventsOf(),saved=ev.find(e=>e.type==='backup_saved')
 assert.ok(saved);assert.ok(ev.indexOf(saved)<ev.findIndex(e=>e.type==='command_started'))
 assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'by test')
 await f.c('backupRestore',{chat:f.chat,id:saved.data.id});assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'old\n')
 // 放一个超过备份上限的文件，备份就做不成
 writeFileSync(join(f.dir,'big.bin'),Buffer.alloc(65*1024*1024))
 await f.askChat('再跑一次')
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'ask when no backup')
 assert.equal(ask.unsaved,true)
 await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:false});await f.idle()
 assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'old\n')
})
test('沙箱里写出的二进制文件审核者看不到内容，留给用户保存',async t=>{
 const f=await app(t,{script:[[call('1','run_command',{command:['node','bin.mjs']})],'做好了']})
 writeFileSync(join(f.dir,'bin.mjs'),'import {writeFileSync} from "node:fs";writeFileSync("a.txt",Buffer.from([1,0,2]))\n')
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 await f.askChat('运行 bin.mjs');await f.idle()
 assert.equal((await f.lastRun()).edits.state,'pending');assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'old\n')
})

for(const ok of [true,false])test('改完接着要动真实文件夹的命令：'+(ok?'先互审保存改动，再在真实文件夹里跑':'改动没通过就不跑'),async t=>{
 const f=await app(t,{script:[[call('1','write_file',{path:'a.txt',content:'edited\n'})],[call('2','run_command',{command:['git','add','a.txt']})],[call('3','write_file',{path:'b.txt',content:'later\n'})],'好了'],
  onReview:({prompt})=>!ok&&/"kind":"edits"/.test(prompt)?noJson('no'):okJson()})
 const git=(...a)=>execFileSync('git',['-C',f.dir,...a],{encoding:'utf8'}).trim();git('init','-q');git('config','core.autocrlf','false')
 await f.c('managedSet',{chat:f.chat,on:true,confirmed:true})
 await f.askChat('改完加进暂存区');await f.idle()
 const ev=await f.eventsOf()
 assert.equal(git('diff','--cached','--name-only'),ok?'a.txt':'')
 assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),ok?'edited\n':'old\n')
 assert.equal(existsSync(join(f.dir,'b.txt')),ok)
 if(!ok)assert.equal(ev.some(e=>e.type==='command_started'),false)
})
