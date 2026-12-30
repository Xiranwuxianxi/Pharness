import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {looksLikeWork,normalizeWork,parseWorkBlock,resolveWhen,workBlockGuide,workDescription} from './workorder.mjs'
import {workCardHtml} from './public/app.js'
import {setLangValue} from './public/i18n.js'

test('参数缺一不可，类型不对就拒绝；相对时间换成一次性时间',()=>{
 for(const bad of [null,{},{action:'x'},{action:'schedule',when:'daily 09:00'},{action:'schedule',brief:'x'},{action:'update',id:1},{action:'pause'},{action:'pause',id:'1'},{action:'note'},{action:'schedule',when:'daily 09:00',brief:'x'.repeat(2001)}])
  assert.throws(()=>normalizeWork(bad),{code:'bad_args'})
 assert.equal(resolveWhen('in 2h',0),'once 1970-01-01T02:00:00.000Z')
 assert.equal(resolveWhen('daily 09:00',0),'daily 09:00')
})
test('代码块：只认结尾那一个，任何一件不合格就一件都不做并如实标出',()=>{
 const block=a=>'好。\n```pharness-work\n'+JSON.stringify({actions:a})+'\n```'
 const ok=parseWorkBlock(block([{action:'schedule',when:'daily 09:00',brief:'看新闻'}]))
 assert.equal(ok.text,'好。');assert.equal(ok.actions.length,1)
 assert.deepEqual(parseWorkBlock(block([{action:'schedule',when:'daily 09:00',brief:'a'},{action:'nope'}])),{actions:null,text:'好。',error:true})
 assert.equal(parseWorkBlock('普通回答').error,false)
})
test('只有像在交代以后的事才附说明；笔记与工作项只出现在 Bot 对话',()=>{
 for(const s of ['每周一早上总结改动','两小时后提醒我','把那个任务暂停','remind me tomorrow','长期跟进这个仓库'])assert.ok(looksLikeWork(s),s)
 for(const s of ['解释一下这个函数','写一首诗','what is a closure'])assert.ok(!looksLikeWork(s),s)
 assert.doesNotMatch(workDescription({}),/work_item/);assert.match(workDescription({bot:true}),/work_item/)
 assert.doesNotMatch(workBlockGuide({}),/work_item/)
})
test('卡片转义，删除后只剩标记，等待授权时给出按钮',()=>{
 setLangValue('zh')
 const c={kind:'schedule',id:1,title:'<b>x</b>'},live={id:1,bot:2,label:'<img>',description:'每天',enabled:true,nextAt:1,brief:'<script>',botName:'<i>',needsAccess:true,folder:'C:/a'}
 const html=workCardHtml(c,live)
 assert.doesNotMatch(html,/<img>|<script>|<i>/)
 assert.match(html,/data-work="allow"/);assert.match(html,/data-work="pause"/)
 assert.match(workCardHtml(c,{...live,enabled:false}),/data-work="resume"/)
 const gone=workCardHtml(c,{gone:true});assert.doesNotMatch(gone,/data-work|<b>x/);assert.match(gone,/已删除/)
})

const call=(id,args)=>({id,type:'function',function:{name:'manage_work',arguments:JSON.stringify(args)}})
async function app(t,{script=['ok'],ask=()=>'ok',members,model='gpt-test'}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-work-')),dir=join(root,'demo');mkdirSync(dir)
 const f={bodies:[],asks:[],clock:Date.UTC(2026,11,30,1,0),script,turn:0}
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,permanentAuto:false,builtinSkills:false,secrets:memoryBox(),noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,botDailyLimit:50,
  botClock:()=>f.clock,...(members?{members:()=>members}:{members:()=>({})}),ask:async(id,text,image,cwd,meta)=>{f.asks.push({id,text,meta});return ask({id,text,meta})},
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:model,...(/^plain/.test(model)?{capabilities:{tools:false}}:{})}]})}
   f.bodies.push(JSON.parse(q.body));const step=f.script[Math.min(f.turn++,f.script.length-1)],v=typeof step==='function'?await step():step
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof v==='string'?{content:v}:{content:null,tool_calls:v}}],usage:{prompt_tokens:5,completion_tokens:1}})}
  }})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a})
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const until=async fn=>{for(let i=0;i<1500;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout')}
 const state=(scope,chat,project=null)=>c('state',scope==='standalone'?{scope,chat}:{project,chat})
 const say=async(at,text,agent='api-auto')=>{await c('ask',{...at.ids,agent,text});return until(async()=>{const s=await at.state();return !s.messages.some(m=>m.role==='pending')&&s})}
 const standalone=async()=>{const chat=await c('newStandalone');return {ids:{project:null,chat},state:()=>state('standalone',chat)}}
 const inBot=async bot=>({ids:{project:null,chat:bot},state:()=>state('standalone',bot)})
 return Object.assign(f,{c,dir,say,until,standalone,inBot,tool:n=>f.bodies[n].messages.filter(m=>m.role==='tool').map(m=>m.content).join('\n'),names:n=>(f.bodies[n].tools??[]).map(x=>x.function.name)})
}

test('项目对话里说一句：建好任务、记住说明和项目、回一张卡片；到点按自己的说明只读运行',async t=>{
 const f=await app(t,{script:[[call('1',{action:'schedule',title:'周报',when:'weekly mon 09:00',brief:'总结上周的改动'})],'已安排','周报内容']})
 const project=Number(await f.c('add',{path:f.dir}))
 const chat=Number(await f.c('new',{project})),at={ids:{project,chat},state:()=>f.c('state',{project,chat})}
 const s=await f.say(at,'每周一早上 9 点总结上周改动')
 assert.ok(f.names(0).includes('manage_work'))
 const m=s.messages.at(-1),card=JSON.parse(m.cards)[0],live=s.cards['schedule:'+card.id]
 assert.equal(live.rule,'weekly mon 09:00');assert.equal(live.brief,'总结上周的改动');assert.equal(live.project,project)
 assert.match(live.botName,/定时任务/);assert.equal(live.needsAccess,true,'文件夹要用户自己点允许')
 assert.match(f.tool(1),/press the allow button/)
 f.clock=live.nextAt
 const tick=await f.c('botTick');assert.equal(tick.started.length,1)
 const run=await f.until(async()=>{const r=(await f.c('botRuns',{bot:live.bot})).runs[0];return r.status!=='running'&&r})
 assert.equal(run.status,'done',run.error)
 const sent=JSON.stringify(f.bodies.at(-1).messages)
 assert.match(sent,/总结上周的改动/)
 assert.ok(!f.names(f.bodies.length-1).some(n=>['manage_work','delegate_tasks','write_file','edit_file','run_command'].includes(n)),'无人值守仍然只读')
 // 同一项目第二条任务复用同一个代管 Bot
 f.script=[[call('2',{action:'schedule',title:'日报',when:'daily 18:00',brief:'今天做了什么'})],'好'];f.turn=0
 const s2=await f.say(at,'每天 18 点写日报')
 const c2=JSON.parse(s2.messages.at(-1).cards)[0];assert.equal(s2.cards['schedule:'+c2.id].bot,live.bot)
 await f.c('botUpdate',{id:live.bot,allow:true})
 assert.equal((await at.state()).cards['schedule:'+c2.id].needsAccess,false)
})

test('在对话里改、暂停、恢复、删除；别处的任务碰不到；重复安排只建一条',async t=>{
 const f=await app(t),at=await f.standalone()
 const make=[call('1',{action:'schedule',title:'喝水',when:'every 2h',brief:'提醒喝水'}),call('2',{action:'schedule',title:'喝水',when:'every 2h',brief:'提醒喝水'})]
 f.script=[make,'好'];let s=await f.say(at,'每两小时提醒我喝水')
 const id=JSON.parse(s.messages.at(-1).cards)[0].id
 assert.equal(Object.keys(s.cards).length,1)
 const turn=async(args,text='改一下任务')=>{f.script=[[call('9',args)],'好'];f.turn=0;f.bodies.length=0;const r=await f.say(at,text);return {s:r,out:f.tool(1)}}
 let r=await turn({action:'update',id,when:'daily 08:00',brief:'早上提醒喝水'})
 assert.equal(r.s.cards['schedule:'+id].rule,'daily 08:00');assert.equal(r.s.cards['schedule:'+id].brief,'早上提醒喝水')
 r=await turn({action:'pause',id});assert.equal(r.s.cards['schedule:'+id].enabled,false)
 r=await turn({action:'resume',id});assert.equal(r.s.cards['schedule:'+id].enabled,true)
 r=await turn({action:'schedule',when:'每周一',brief:'x'});assert.match(r.out,/无效/)
 const other=await f.c('botCreate',{name:'别的'}),foreign=(await f.c('botScheduleAdd',{bot:other.id,rule:'daily 09:00'})).id
 r=await turn({action:'delete',id:foreign});assert.match(r.out,/没有找到/)
 r=await turn({action:'note',brief:'记住我'});assert.match(r.out,/bad_args/)
 r=await turn({action:'delete',id});assert.deepEqual(r.s.cards['schedule:'+id],{gone:true})
})

test('Bot 对话：笔记、工作项和长期任务也能一句话交代',async t=>{
 const f=await app(t),bot=(await f.c('botCreate',{name:'助理'})).id,at=await f.inBot(bot)
 f.script=[[call('1',{action:'note',brief:'周报用表格'}),call('2',{action:'work_item',title:'整理文档',brief:'补齐说明',done_means:'每个模块都有说明'}),call('3',{action:'long_task',brief:'一直完善文档'})],'都安排了']
 const s=await f.say(at,'记住周报用表格，再帮我把文档这件事做完')
 assert.match(f.tool(1),/Saved to this Bot/)
 const kinds=JSON.parse(s.messages.at(-1).cards).map(c=>c.kind).sort()
 assert.deepEqual(kinds,['long_task','work_item'])
 assert.match(s.bot.memory,/周报用表格/)
})

test('没文件夹、没联网，或模型不支持工具时，说一句照样能建任务',async t=>{
 const f=await app(t,{script:[[call('1',{action:'schedule',when:'daily 09:00',title:'早报',brief:'看新闻'})],'好了']})
 await f.c('setWebSearch',{on:false})
 const chat=await f.standalone(),s=await f.say(chat,'每天早上9点看新闻')
 assert.ok(f.bodies[0].tools.some(x=>x.function.name==='manage_work'));assert.equal(s.messages.at(-1).body,'好了')
 const g=await app(t,{model:'plain-model',script:['好。\n```pharness-work\n{"actions":[{"action":"schedule","when":"daily 09:00","title":"早报","brief":"看新闻"}]}\n```']})
 const c2=await g.standalone(),s2=await g.say(c2,'每天早上9点看新闻')
 assert.equal(g.bodies[0].tools,undefined);assert.match(JSON.stringify(g.bodies[0].messages),/pharness-work/)
 assert.doesNotMatch(s2.messages.at(-1).body,/pharness-work/);assert.ok(s2.cards||s2.messages.at(-1).cards)
})
test('本机助手：用代码块安排，用户看不到代码块；不合格时明说没有安排',async t=>{
 let reply='好的，每天 9 点。\n```pharness-work\n{"actions":[{"action":"schedule","title":"早报","when":"daily 09:00","brief":"整理早报"}]}\n```'
 const f=await app(t,{members:{helper:{kind:'codex',short:'Helper'}},ask:()=>reply}),at=await f.standalone()
 let s=await f.say(at,'每天 9 点给我早报','helper')
 assert.equal(s.messages.at(-1).body,'好的，每天 9 点。')
 assert.equal(Object.values(s.cards)[0].rule,'daily 09:00')
 assert.match(JSON.stringify(f.asks[0].meta),/pharness-work/)
 reply='好。\n```pharness-work\n{"actions":[{"action":"schedule"}]}\n```'
 s=await f.say(at,'每天再提醒我一次','helper');assert.match(s.messages.at(-1).body,/没有安排成功/)
 reply='一个普通回答';await f.say(at,'解释一下闭包','helper');assert.doesNotMatch(JSON.stringify(f.asks.at(-1).meta),/pharness-work/)
})

test('同一个 Bot 几条任务撞在一起：排队一条接一条，不互相跳过；排队时暂停或删除就不再跑',async t=>{
 let release;const gate=()=>new Promise(r=>{release=()=>r('done')})
 const f=await app(t,{script:[gate]}),bot=(await f.c('botCreate',{name:'助理'})).id,ids=[]
 for(const label of ['一','二','三','四'])ids.push((await f.c('botScheduleAdd',{bot,rule:'daily 10:00',label,brief:'做'+label})).id)
 const runs=async()=>(await f.c('botRuns',{bot})).runs
 f.clock=(await f.c('botState')).bots.find(b=>b.id===bot).schedules[0].nextAt
 assert.equal((await f.c('botTick')).started.length,1)
 await f.until(()=>release)
 await f.c('botScheduleUpdate',{id:ids[2],enabled:false})
 await f.c('botScheduleRemove',{id:ids[3]})
 assert.equal((await f.c('botTick')).started.length,0,'还在做第一条')
 release();release=null
 await f.until(async()=>(await runs())[0].status==='done')
 f.clock+=1000
 assert.equal((await f.c('botTick')).started.length,1,'接着做第二条，不受冷却影响')
 await f.until(()=>release);release()
 await f.until(async()=>(await runs())[0].status==='done')
 f.clock+=120000
 assert.equal((await f.c('botTick')).started.length,0)
 const all=await runs()
 assert.equal(all.length,2);assert.ok(all.every(r=>r.status==='done'))
})
test('只跑一次的任务撞上别的任务又遇到暂停：恢复后补上，不会消失；跑完一次的任务不会把自己当成还在跑',async t=>{
 let release;const gate=()=>new Promise(r=>{release=()=>r('done')})
 const f=await app(t,{script:[gate]}),bot=(await f.c('botCreate',{name:'助理'})).id
 const at=f.clock+3600000
 await f.c('botScheduleAdd',{bot,rule:'once '+new Date(at).toISOString(),label:'甲',brief:'做甲'})
 await f.c('botScheduleAdd',{bot,rule:'once '+new Date(at).toISOString(),label:'乙',brief:'做乙'})
 const runs=async()=>(await f.c('botRuns',{bot})).runs
 f.clock=at+1
 assert.equal((await f.c('botTick')).started.length,1);await f.until(()=>release)
 await f.c('botPause',{id:bot,paused:true});release();release=null
 await f.until(async()=>(await runs())[0].status==='done')
 f.clock+=1000;assert.equal((await f.c('botTick')).started.length,0,'暂停期间不跑')
 await f.c('botPause',{id:bot,paused:false})
 f.clock+=1000;assert.equal((await f.c('botTick')).started.length,1,'恢复后补上')
 await f.until(()=>release);release()
 await f.until(async()=>{const all=await runs();return all.length===2&&all.every(r=>r.status==='done')})
})

test('一个外部服务器连不上，不影响这一轮对话',async t=>{
 const f=await app(t,{script:['照常回答']})
 await f.c('mcpSave',{name:'broken',command:'pharness-no-such-command',args:[],enabled:true})
 const s=await f.say(await f.standalone(),'你好')
 assert.equal(s.messages.at(-1).body,'照常回答')
})
