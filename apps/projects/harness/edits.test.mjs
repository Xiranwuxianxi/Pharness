import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from '../service.mjs'
import {memoryBox} from '../store.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
const plan=tasks=>'我分两路查。\n```pharness-plan\n'+JSON.stringify({tasks})+'\n```',done='```pharness-worker\n{"outcome":"done","summary":"查到了"}\n```'
async function app(t,script,options={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-edits-')),dir=join(root,'docs');mkdirSync(dir)
 const file=(n,v)=>v===undefined?readFileSync(join(dir,n),'utf8'):writeFileSync(join(dir,n),v),bodies=[];let turn=0
 const api=service(undefined,join(root,'t.sqlite'),{...options,botAuto:false,secrets:memoryBox(),members:()=>({}),
  fetch:async(url,q)=>{if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})};bodies.push(JSON.parse(q.body));const step=script[Math.min(turn++,script.length-1)],m=typeof step==='function'?step(bodies.at(-1)):step;return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}},...options})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a}),until=async(fn,l)=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout '+l)}
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=await c('newStandalone');await c('setWorkdir',{project:null,chat,path:dir,allow:true})
 const say=async(text='x',id=chat)=>{await c('ask',{project:null,chat:id,agent:'api-auto',text});return until(async()=>{const m=(await c('state',{scope:'standalone',chat:id})).messages;return !m.some(x=>x.role==='pending')&&m.at(-1)},'reply')}
 return {c,dir,file,bodies,chat,say,until,run:async(id=chat)=>(await c('chatRuns',{chat:id})).runs[0],tools:n=>bodies[n].messages.filter(m=>m.role==='tool').map(m=>m.content)}
}
test('files are created, edited, moved and deleted only after one click on the reviewed diff; undo restores them',async t=>{
 const f=await app(t,[[call('1','write_file',{path:'新/计划.md',content:'# 计划\n'}),call('2','edit_file',{path:'a.txt',old:'two',new:'2'}),call('3','move_file',{from:'b.txt',to:'c.txt'}),call('4','delete_file',{path:'d.txt'}),call('5','read_file',{path:'a.txt'}),call('6','list_files',{depth:3})],'准备好了'])
 f.file('a.txt','one\r\ntwo\r\n');f.file('b.txt','B');f.file('d.txt','D');await f.say()
 const seen=f.tools(1);assert.match(seen[0],/Staged change 1/);assert.match(seen[4],/2: 2/);assert.match(seen[5],/新\/计划\.md/);assert.equal(/\bb\.txt|d\.txt/.test(seen[5].split('data')[1]),false,'the model sees the folder as changed')
 assert.deepEqual(readdirSync(f.dir).sort(),['a.txt','b.txt','d.txt']);assert.equal(f.file('a.txt'),'one\r\ntwo\r\n','nothing is written before the click')
 const run=await f.run();assert.equal(run.edits.state,'pending');assert.equal(run.edits.files.length,5);const base={chat:f.chat,run:run.id},d=await f.c('editsDiff',base);assert.equal(d.complete,true)
 await assert.rejects(f.c('editsApply',{...base,hash:'x'}),/重新查看/);await assert.rejects(f.c('editsApply',{...base,chat:f.chat+1,hash:d.hash}));assert.equal(existsSync(join(f.dir,'新')),false)
 assert.equal((await f.c('editsApply',{...base,hash:d.hash})).edits.state,'merged');assert.equal(f.file('a.txt'),'one\r\n2\r\n','line endings are kept');assert.equal(f.file('新/计划.md'),'# 计划\n');assert.deepEqual(readdirSync(f.dir).sort(),['a.txt','c.txt','新'])
 await assert.rejects(f.c('editsApply',{...base,hash:d.hash}),/已处理/);await f.c('editsUndo',base);assert.deepEqual(readdirSync(f.dir).sort(),['a.txt','b.txt','d.txt']);assert.equal(f.file('a.txt'),'one\r\ntwo\r\n')
})
test('a file the user changed meanwhile is never overwritten; discarded changes disappear',async t=>{
 const f=await app(t,[[call('1','edit_file',{path:'a.txt',old:'x',new:'y'})],'ok']);f.file('a.txt','x');await f.say();const run=await f.run(),base={chat:f.chat,run:run.id},d=await f.c('editsDiff',base);f.file('a.txt','mine')
 await assert.rejects(f.c('editsApply',{...base,hash:d.hash}),/没有覆盖/);assert.equal(f.file('a.txt'),'mine');assert.equal((await f.run()).edits.state,'pending');await f.c('editsDiscard',base);await assert.rejects(f.c('editsApply',{...base,hash:d.hash}),/已处理/)
})
test('a follow-up request continues the same unsaved change',async t=>{
 const f=await app(t,[[call('1','write_file',{path:'n.md',content:'一'})],'ok',[call('2','write_file',{path:'n.md',content:'二',append:true}),call('3','read_file',{path:'n.md'})],'ok']);await f.say();const first=await f.run();await f.say('再加一行');const run=await f.run()
 assert.match(f.tools(3).at(-1),/1: 一二/);const d=await f.c('editsDiff',{chat:f.chat,run:run.id});assert.deepEqual(d.files.map(x=>[x.path,x.kind]),[['n.md','added']]);await assert.rejects(f.c('editsApply',{chat:f.chat,run:first.id,hash:d.hash}),/已处理/)
})
test('protected, outside, binary, ambiguous and hidden content is refused',async t=>{
 const f=await app(t,[[call('1','write_file',{path:'../x.txt',content:'x'}),call('2','write_file',{path:'.env',content:'x'}),call('3','edit_file',{path:'a.txt',old:'a',new:'b'}),call('4','edit_file',{path:'a.txt',old:'zz',new:'b'}),call('5','write_file',{path:'s.txt',content:'new'}),call('6','edit_file',{path:'bin.dat',old:'a',new:'b'}),call('7','move_file',{from:'a.txt',to:'s.txt'})],'ok'])
 f.file('a.txt','a a');f.file('s.txt','password=abc\nok');writeFileSync(join(f.dir,'bin.dat'),Buffer.from([97,0,98]));await f.say();const codes=f.tools(1).map(x=>x.split('\n')[0]);assert.deepEqual(codes,['outside_root','sensitive','not_unique','no_match','sensitive','not_text','exists'].map(x=>'Tool failed: '+x));assert.equal((await f.run()).edits,null)
})
test('a Bot decides to split by itself: workers start without a click and the report arrives in the chat',async t=>{
 const asks=[],f=await app(t,['直接回答'],{members:()=>({boss:{kind:'claude',provider:'a'},w1:{kind:'codex',provider:'b'}}),ask:async(id,text,i,d,meta)=>{asks.push({id,text,guide:meta.context?.instructions??''});return id==='boss'&&asks.length===1?plan([{key:'a',title:'甲',brief:'查甲',scene:'check'},{key:'b',title:'乙',brief:'查乙',scene:'check'}]):/read-only worker/.test(text)?'ok\n'+done:'汇总：两项都查到了'}})
 const bot=(await f.c('botCreate',{name:'B',model:'boss'})).id,first=await f.say('同时查甲和乙',bot);assert.match(asks[0].guide,/never ask the user to choose/);assert.equal(first.body.includes('pharness-plan'),false);assert.match(first.body,/我分两路查/)
 const {items:[item]}=await f.until(async()=>{const r=await f.c('botItems',{bot});return r.items?.[0]?.crew?.state==='reported'&&r},'crew');assert.deepEqual(item.crew.tasks.map(x=>x.state),['done','done']);assert.equal(item.status,'done','nothing is left for the user to click');const m=(await f.c('state',{scope:'standalone',chat:bot})).messages;assert.match(m.at(-1).body,/汇总/)
 // 简单问题不拆；用户明确禁止派发时不给拆分选项
 const g=await app(t,['直接回答'],{members:()=>({boss:{kind:'claude'},w1:{kind:'codex'}}),ask:async(id,text,i,d,meta)=>meta.context.instructions.includes('never ask the user to choose')?'能拆':'不能拆'}),b2=(await g.c('botCreate',{name:'B',model:'boss'})).id
 assert.equal((await g.say('你好',b2)).body,'能拆');assert.equal((await g.c('botItems',{bot:b2})).items.length,0);await g.c('botRulesUpdate',{bot:b2,rules:{'agent.dispatch':'deny'}});assert.equal((await g.say('你好',b2)).body,'不能拆')
})
test('a worker that is out of credits is replaced automatically, and the reason is stated plainly',async t=>{
 const tried=[],f=await app(t,['x'],{members:()=>({boss:{kind:'claude',provider:'a'},w1:{kind:'codex',provider:'b'}}),ask:async(id,text,i,d,meta)=>{
  if(/read-only worker/.test(text)){tried.push(id);if(id==='w1')throw Object.assign(Error('ERROR: Your workspace is out of credits. Add credits to continue.'),{started:true});return 'ok\n'+done}
  return meta.context?.instructions?.includes('never ask the user to choose')&&!tried.length?plan([{key:'a',title:'甲',brief:'查甲',scene:'check',seat:'w1'},{key:'b',title:'乙',brief:'查乙',scene:'check',seat:'boss'}]):'汇总'}})
 const bot=(await f.c('botCreate',{name:'B',model:'boss'})).id;await f.say('分头查',bot);const item=await f.until(async()=>{const x=(await f.c('botItems',{bot})).items[0];return x?.crew?.state==='reported'&&x},'crew')
 assert.deepEqual(item.crew.tasks.map(x=>[x.key,x.state,x.seat]),[['a','done','boss'],['b','done','boss']]);assert.equal(tried.filter(x=>x==='w1').length,1)
 await f.c('ask',{project:null,chat:f.chat,agent:'w1',text:'x',noFailover:true}).catch(()=>{});const m=await f.until(async()=>{const l=(await f.c('state',{scope:'standalone',chat:f.chat})).messages.at(-1);return l?.role==='error'&&l},'error').catch(()=>null);assert.match(m.body,/换一个助手/)
})
test('a cut-off plan is never shown to the user; it is planned again in its own turn',async t=>{
 let n=0;const f=await app(t,['x'],{members:()=>({boss:{kind:'claude',provider:'a'},w1:{kind:'codex',provider:'b'}}),ask:async(id,text)=>/read-only worker/.test(text)?'ok\n'+done:++n===1?'我来分工。\n```pharness-plan\n{"tasks":[{"key":"a","ti':n===2?plan([{key:'a',title:'甲',brief:'查甲',scene:'check'}]):'汇总'}),bot=(await f.c('botCreate',{name:'B',model:'boss'})).id
 await f.say('分头查',bot);await f.until(async()=>(await f.c('botItems',{bot})).items[0]?.crew?.state==='reported','crew')
 const bodies=(await f.c('state',{scope:'standalone',chat:bot})).messages.map(m=>m.body)
 assert.equal(bodies.some(b=>b.includes('pharness-plan')),false)
 assert.equal(bodies.includes('我来分工。'),true)
})

test('a staged change that touches CI, lock files or permission config is flagged, not blocked',async t=>{
 const f=await app(t,[[call('1','write_file',{path:'package.json',content:'{"name":"x"}'}),call('2','write_file',{path:'notes.md',content:'hi'})],'好了'])
 await f.say()
 const run=await f.run(),base={chat:f.chat,run:run.id}
 const d=await f.c('editsDiff',base)
 assert.deepEqual(d.risky,['package.json'],'只有高敏感路径被标记')
 assert.equal(run.edits.state,'pending','照常暂存，不被拦下')
 const {events}=await f.c('chatRuns',{chat:f.chat,run:run.id})
 const ready=events.filter(e=>e.type==='edits_ready').at(-1)
 const data=typeof ready.data==='string'?JSON.parse(ready.data):ready.data
 assert.deepEqual(data.risky,['package.json'],'事件里也带着标记')
})

test('差异卡可以发起一次独立只读复核：只给意见，不写文件、不采用、不改状态',async t=>{
 const seen=[]
 const f=await app(t,[[call('1','edit_file',{path:'a.txt',old:'two',new:'2'})]],{
  promptComplete:async args=>{seen.push(args);return '{"verdict":"concerns","findings":[{"path":"a.txt","issue":"没有配套测试","severity":"warn"}],"summary":"建议补一条断言"}'},
 })
 f.file('a.txt','one\ntwo\n');await f.say()
 const run=await f.run(),base={chat:f.chat,run:run.id}
 const out=await f.c('editsReview',base)
 assert.equal(out.ok,true)
 assert.equal(out.review.verdict,'concerns')
 assert.equal(out.review.findings[0].path,'a.txt')
 assert.equal(seen.length,1,'一次点击只发一次请求')
 assert.match(seen[0].system,/untrusted data to review/)
 assert.match(seen[0].messages[0].content,/a\.txt/)
 // 只读：文件夹没被动过，改动仍然是待采用，差异哈希和复核意见绑定。
 assert.equal(f.file('a.txt'),'one\ntwo\n')
 assert.equal((await f.run()).edits.state,'pending')
 const d=await f.c('editsDiff',base)
 assert.equal(out.hash,d.hash)
 // 复核不代替批准：仍然要点一次才写入。
 await f.c('editsApply',{...base,hash:d.hash})
 assert.equal(f.file('a.txt'),'one\n2\n')
})

test('复核失败如实返回，不编造结论',async t=>{
 const f=await app(t,[[call('1','edit_file',{path:'a.txt',old:'two',new:'2'})]],{promptComplete:async()=>'模型今天不想输出 JSON'})
 f.file('a.txt','one\ntwo\n');await f.say()
 const base={chat:f.chat,run:(await f.run()).id}
 const unparsed=await f.c('editsReview',base)
 assert.equal(unparsed.ok,false)
 assert.equal(unparsed.reason,'unparsed')
 assert.equal(unparsed.review,null)
 assert.equal(f.file('a.txt'),'one\ntwo\n')

 const g=await app(t,[[call('1','edit_file',{path:'a.txt',old:'two',new:'2'})]],{promptComplete:async()=>{throw Error('额度用完了')}})
 g.file('a.txt','one\ntwo\n');await g.say()
 const failed=await g.c('editsReview',{chat:g.chat,run:(await g.run()).id})
 assert.equal(failed.ok,false)
 assert.match(failed.reason,/额度用完了/)
 assert.equal(failed.review,null)
 assert.equal((await g.run()).edits.state,'pending')
})
