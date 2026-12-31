// 终端界面：渲染逐行可测；控制器用假模型的真实服务层驱动，不需要真终端。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {createDecoder,createTui} from './tui.mjs'
import {THEMES,clean,clip,colorDepth,inputLines,markdown,painter,render,suggest,visible,wrap} from './tui-view.mjs'
import {commandList} from './commands.mjs'

const CTX={ui:{},t:(zh,en)=>en}
const base={rows:30,cols:120,lang:'en',entries:[],tasks:[],panel:true,input:'',cursor:0,scroll:0,frame:1,now:1e6,concurrency:4,modelCount:1,agentCount:2,host:true,agent:'auto',projectName:'demo'}
const task=(id,status,more={})=>({id,title:'任务 '+id,status,reason:'',projectName:'demo',usedAgent:'claude',agent:'auto',started:9e5,ended:status==='done'?1e6:null,...more})
const plain=r=>r.lines.map(l=>l.replace(/\x1b\[[0-9;]*m/g,'')).join('\n')

test('渲染：各种窗口大小、主题与状态下行数和宽度都不越界',()=>{
 const entries=[{role:'user',body:'中文与 English 混排 '.repeat(20)},{role:'x',name:'Agent',body:'# 标题\n- 项\n```js\n'+'x'.repeat(300)+'\n```\n**粗**`码`'},{role:'error',body:'坏了'},{role:'note',body:'a\nb'}]
 for(const [cols,rows] of [[24,10],[40,12],[60,20],[80,24],[120,30],[220,60]])for(const name of Object.keys(THEMES))for(const depth of [0,8,24])
  for(const more of [{},{entries,running:{agent:'a',what:'read',since:0}},{entries,tasks:[task(1,'running'),task(2,'waiting',{reason:'folder_access'}),task(3,'done')],input:'多行\n输入'.repeat(9),cursor:3},{ask:{text:'x'.repeat(200),more:'/very/long',count:3,modal:true}},{menu:suggest('/',1,CTX,{lang:'zh'}),input:'/',cursor:1},{secret:'Key',input:'abc',cursor:3}]){
   const r=render({...base,cols,rows,...more},painter(name,depth)),tag=JSON.stringify([cols,rows,name,depth,Object.keys(more)])
   assert.equal(r.lines.length,Math.max(10,rows),tag);for(const l of r.lines)assert.ok(visible(l)<=cols,tag+' '+visible(l))
   if(r.cursor)assert.ok(r.cursor.row<rows&&r.cursor.col<cols,tag)
  }
})
test('渲染：不可信文字里的转义序列、控制符和双向控制符都不会到终端',()=>{
 const evil='a\x1b]0;title\x07b\x1b[2Jc\x1b]52;c;aGk=\x1b\\d\u202ee\x9b31mf\rg'
 assert.equal(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/.test(clean(evil)),false)
 const r=render({...base,projectName:evil,agent:evil,entries:[{role:'user',body:evil},{role:'x',name:evil,body:evil},{role:'note',body:evil}],tasks:[task(1,'running',{title:evil,projectName:evil})],ask:{text:evil,count:1}},painter('aurora',24)).lines.join('')
 assert.equal(/[\x00-\x1a\x1c-\x1f\x7f-\x9f\u202e]/.test(r.replace(/\x1b\[[0-9;]*m/g,'')),false);assert.equal(/\x1b(?!\[[0-9;]*m)/.test(r),false)
})
test('渲染：保密输入只显示圆点；没有颜色时选中行仍可辨认',()=>{
 const r=plain(render({...base,secret:'Key',input:'sk-abc',cursor:6},painter('aurora',24)));assert.equal(r.includes('sk-abc'),false);assert.match(r,/•{6}/)
 assert.match(render({...base,menu:suggest('/mo',3,CTX)},painter('mono',24)).lines.join(''),/\x1b\[7m/)
 assert.equal(colorDepth({NO_COLOR:'1',COLORTERM:'truecolor'}),0);assert.equal(colorDepth({TERM:'dumb'}),0);assert.equal(colorDepth({COLORTERM:'truecolor'}),24)
})
test('文字：折行、截断与光标位置按显示宽度算',()=>{
 for(const l of wrap('中文字符 with words and-a-very-long-token-that-must-break',10))assert.ok(visible(l)<=10)
 assert.equal(wrap('hello world again',11)[0],'hello world');assert.equal(visible(clip('中文中文',5)),5)
 assert.deepEqual(inputLines('中文',2,10),{lines:['中文'],row:0,col:4});assert.equal(inputLines('a\nb',3,10).row,1)
 assert.match(markdown('**a** `b`',20,painter('mono',0)).join(''),/a b/)
})
test('提示：命令、可选值与文件；不可用的命令带原因',()=>{
 assert.equal(suggest('/mod',4,CTX).items[0].label.startsWith('/model'),true)
 assert.deepEqual(suggest('/thinking ',10,CTX).items.map(x=>x.label),['auto','low','medium','high'])
 const f=suggest('看 @app',6,{},{files:['src/app.js','app/','readme.md']});assert.deepEqual(f.items.map(x=>x.label),['app/','src/app.js']);assert.equal(f.from,2)
 assert.match(suggest('/theme',6,{t:(zh,en)=>en}).items[0].off,/terminal/i);assert.equal(suggest('普通文字',4,{}),null)
 assert.equal(suggest('/',1,CTX).items.length,40>commandList().length?commandList().length:40)
})
test('按键：拆分数据块、粘贴多行不触发发送',()=>{
 const got=[],d=createDecoder((k,v)=>got.push(k==='key'?'<'+v+'>':v))
 d('ab\x1b[');d('A中');d('\x1b[200~x\ny\r');d('z\x1b[20');d('1~\r');d('\x1b');d('\x1b\r');d('l1\rl2');d('\x03')
 assert.deepEqual(got,['ab','<up>','中','x\ny\nz','<enter>','<esc>','<newline>','l1','<newline>','l2','<ctrl-c>'])
})

function rig(t,answer=()=>'模型的回答'){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-tui-')),dir=join(root,'web');mkdirSync(dir);writeFileSync(join(dir,'index.html'),'<h1>hi</h1>')
 const seen=[],api=service(undefined,join(root,'t.sqlite'),{botAuto:false,taskAuto:false,secrets:memoryBox(),members:()=>({}),discover:async()=>({agents:[]}),noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,
  fetch:async(url,q)=>{if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})};const body=JSON.parse(q.body);seen.push(body);const m=await answer(body,q.signal);return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}}})
 let out='';const history=[],box={handle:m=>api.handle(m),remote:true},tui=createTui({api:box,db:':memory:',lang:'en',depth:0,size:()=>({cols:110,rows:32}),write:x=>{out+=x},history,cwd:root})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const screen=()=>plain(tui.frame()),until=async(re,ms=8000)=>{for(const end=Date.now()+ms;;){await tui.refresh();const x=screen();if(re.test(x))return x;if(Date.now()>end)assert.fail('等不到 '+re+'\n'+x);await new Promise(r=>setTimeout(r,20))}}
 return {root,dir,api,tui,seen,history,screen,until,out:()=>out,call:(op,a={})=>api.handle({op,...a}),type:v=>{tui.text(v);return tui.key('enter')}}
}
test('对话：发送、显示回答、命令输出与历史',async t=>{
 const f=rig(t);await f.call('modelConnect',{endpoint:'https://x.test/v1',key:'k'});await f.tui.start()
 assert.match(f.screen(),/PHARNESS/);await f.type('你好');const x=await f.until(/模型的回答/);assert.match(x,/❯ {2}你好/)
 await f.type('/status');assert.match(f.screen(),/Conversation/)
 f.tui.key('up');assert.equal(f.tui.state.input,'/status');f.tui.key('up');assert.equal(f.tui.state.input,'你好');f.tui.key('down');f.tui.key('down');assert.equal(f.tui.state.input,'')
 await f.type('/nope');assert.match(f.screen(),/Unknown command/)
 await f.type('/new');assert.equal(f.tui.state.entries.length,0);assert.equal((await f.call('searchChats',{query:''})).length,1)
})
test('会话选择器按当前语言显示标题，自定义标题原样显示',async t=>{
 const f=rig(t),chat=await f.call('newStandalone'),branch=await f.call('newStandalone')
 await f.call('rename',{chat:branch,title:'分支 · 新对话'})
 await f.tui.start()
 await f.tui.key('ctrl-o')
 assert.match(f.screen(),/#\d+ New chat/)
 assert.match(f.screen(),/#\d+ Branch · New chat/)
 f.tui.text('Branch')
 assert.equal(f.tui.state.menu.items.length,1)
 await f.tui.key('enter')
 assert.equal(f.tui.state.chat,branch)
 const title='后台服务已经在运行'
 await f.type('/rename '+title)
 assert.match(f.screen(),/后台服务已经在运行/)
 assert.doesNotMatch(f.screen(),/The background service is already running/)
 await f.type('/config language zh')
 await f.tui.key('ctrl-o')
 assert.ok(f.tui.state.menu.items.some(x=>x.label==='#'+chat+' 新对话'))
 assert.ok(f.tui.state.menu.items.some(x=>x.label==='#'+branch+' '+title))
})
test('命令面板：补全、必填参数、选择器与保密输入',async t=>{
 const f=rig(t);await f.call('add',{path:f.dir});await f.tui.start()
 f.tui.text('/proj');assert.match(f.screen(),/▸ \/project/);f.tui.key('tab');assert.match(f.tui.state.input,/^\/project/);f.tui.key('delete-line')
 f.tui.text('/remember');f.tui.key('enter');assert.equal(f.tui.state.input,'/remember ');f.tui.key('delete-line')
 await f.type('/project');assert.equal(f.tui.state.menu.pick,'project');f.tui.text('web');assert.equal(f.tui.state.menu.items.length,1);await f.tui.key('enter');assert.equal(f.tui.state.projectName,'web')
 f.tui.text('看 @ind');await f.until(/index\.html/);f.tui.key('tab');assert.equal(f.tui.state.input,'看 @index.html ');f.tui.key('delete-line')
 f.tui.text('/login https://x.test/v1');const done=f.tui.key('enter');await f.until(/Hidden input/);f.tui.text('sk-secret-1');assert.equal(f.screen().includes('sk-secret-1'),false);f.tui.key('enter');await done
 assert.equal((await f.call('modelInfo')).connections.length,1);assert.equal(f.out().includes('sk-secret-1'),false);assert.deepEqual(f.history.filter(x=>/login|secret/.test(x)),[])
})
test('批准：Ctrl+Y 才算批准，正在打字不会误按；拒绝也有效',async t=>{
 let n=0;const f=rig(t,()=>n++%2?'做完了':[{id:'1',type:'function',function:{name:'run_command',arguments:JSON.stringify({command:['mytool','x']})}}])
 await f.call('modelConnect',{endpoint:'https://x.test/v1',key:'k'});await f.call('setTools',{shell:'ask'});const p=await f.call('add',{path:f.dir});await f.call('projectPermission',{project:Number(p),permission:'full'})
 await f.tui.start();f.tui.context.set({project:Number(p)});await f.type('跑一下');await f.until(/Needs your approval/);f.tui.text('yes');assert.equal(f.tui.state.input,'yes');assert.equal((await f.call('approvals')).length,1)
 await f.tui.key('ctrl-n');assert.equal((await f.call('approvals')).length,0);await f.until(/做完了/)
})
test('中断与排队：执行中再发会排队，Esc 停止当前回合并清空队列',async t=>{
 const f=rig(t,(b,signal)=>new Promise((ok,no)=>{signal?.addEventListener('abort',()=>no(Object.assign(Error('aborted'),{name:'AbortError'})),{once:true})}))
 await f.call('modelConnect',{endpoint:'https://x.test/v1',key:'k'});await f.tui.start();await f.type('慢慢做');await f.until(/Esc interrupts/);f.type('下一件');assert.equal(f.tui.state.queued,1)
 await f.tui.key('esc');for(let i=0;i<1500&&f.tui.state.running;i++){await f.tui.refresh();await new Promise(r=>setTimeout(r,20))}
 assert.equal(f.tui.state.running,null);assert.equal(f.tui.state.queued,0)
 f.tui.key('ctrl-c');assert.equal(f.tui.closed,false);f.tui.key('ctrl-c');assert.equal(f.tui.closed,true)
})
test('上下文用量：顶栏优先用 view 的上限，没有 view 时退回 status',async t=>{
 const f=rig(t);await f.call('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=Number(await f.call('newStandalone'))
 await f.tui.start();f.tui.context.set({chat});await f.tui.refresh()
 assert.equal(typeof f.tui.state.context?.budget,'number')
 const c=f.tui.context,orig=c.api.handle
 c.api.handle=async m=>{const r=await orig(m);return m.op==='state'&&r?.context?{...r,context:{...r.context,view:{model:'gpt-test',window:400000,windowSource:'known',limit:400000,auto:true,used:200000,parts:[{key:'messages',tokens:200000}],compacting:false,compactedAt:null}}}:r}
 await f.tui.refresh()
 assert.deepEqual(f.tui.state.context,{used:200000,budget:400000});assert.match(f.screen(),/50%/)
})
