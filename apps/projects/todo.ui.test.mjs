import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runCardHtml,todoListHtml} from './public/app.js'
import {setLangValue} from './public/i18n.js'

// 这一批只做界面：清单、进度和勾选都走后端已有的 chatRuns.todo / todoToggle，不新增生产能力。
const strip=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:])\/\/.*$/gm,'$1')

test('no list, or a list that is not usable, renders nothing at all',()=>{
  setLangValue('en')
  for(const bad of [undefined,null,[],{},[null],[{title:''}],[{title:'   '}],[{title:7}]])
    assert.equal(todoListHtml(bad),'',JSON.stringify(bad)+' 不应渲染任何东西')
  // 混进非法项时只丢那一项，合法项照常显示。
  const mixed=todoListHtml([{title:'ok'},null,{title:'  '},'x'])
  assert.match(mixed,/0\/1 done/)
  assert.equal((mixed.match(/<li/g)||[]).length,1)
})

test('the list shows host progress and the three states, and titles stay text',()=>{
  setLangValue('en')
  const html=todoListHtml([{title:'读文件',status:'completed'},{title:'跑测试',status:'in_progress'},{title:'写报告',status:'pending'}])
  assert.match(html,/1\/3 done/)
  assert.match(html,/todo-done/)
  assert.match(html,/todo-active/)
  assert.match(html,/todo-pending/)
  assert.ok(html.includes('读文件')&&html.includes('跑测试')&&html.includes('写报告'))
  const evil=todoListHtml([{title:'<img src=x onerror=alert(1)>',status:'pending'}])
  assert.equal(evil.includes('<img'),false)
  assert.ok(evil.includes('&lt;img src=x onerror=alert(1)&gt;'))
  setLangValue('zh')
  assert.match(todoListHtml([{title:'a',status:'completed'},{title:'b',status:'pending'}]),/已完成 1\/2/)
})

test('a live run offers the real toggle per item; a finished run is read-only',()=>{
  setLangValue('en')
  const items=[{title:'a',status:'completed'},{title:'b',status:'in_progress'},{title:'c',status:'pending'}]
  const live=todoListHtml(items,{run:42,live:true})
  assert.equal((live.match(/data-go="todoToggle"/g)||[]).length,3)
  for(const [i,id] of ['42:0','42:1','42:2'].entries())assert.ok(live.includes('data-id="'+id+'"'),id)
  assert.equal((live.match(/aria-pressed="true"/g)||[]).length,1,'只有已完成的那项是按下状态')
  const done=todoListHtml(items,{run:42,live:false})
  assert.equal(/data-go=/.test(done),false,'已结束的 run 不提供任何动作')
  assert.equal(/<button/.test(done),false)
})

test('the run card carries the list while live and when finished, and stays clean without one',()=>{
  setLangValue('en')
  const todo=[{title:'检查改动',status:'in_progress'}]
  const liveCard=runCardHtml({id:9,status:'running'},[{type:'tool_started',data:{name:'read_file'}}],{live:true,todo})
  assert.match(liveCard,/data-role="todo"/)
  assert.match(liveCard,/data-go="todoToggle"/)
  const doneCard=runCardHtml({id:9,status:'completed',steps:2},[{type:'tool_finished',data:{name:'read_file',ok:true}}],{todo})
  assert.match(doneCard,/data-role="todo"/)
  assert.equal(/data-go="todoToggle"/.test(doneCard),false,'历史卡片只读')
  // 没有清单时不占主界面。
  assert.equal(/run-todo/.test(runCardHtml({id:9,status:'running'},[],{live:true})),false)
  assert.equal(/run-todo/.test(runCardHtml({id:9,status:'completed',steps:1},[])),false)
  // 本机助手只看到边界，不显示清单。
  assert.equal(/run-todo/.test(runCardHtml({id:9,status:'completed',visibility:'boundary_only',executor:'codex',started:1,ended:2000},[],{todo})),false)
  // 等待批准的命令优先，清单不抢位置。
  const ask=runCardHtml({id:9,status:'running'},[],{live:true,commandAsk:{run:9,program:'node',args:['--test']},todo})
  assert.equal(/run-todo/.test(ask),false)
})

test('界面接线：只走已有的 todoToggle，不引入新的后端能力',()=>{
  const app=strip(readFileSync(new URL('./public/app.js',import.meta.url),'utf8'))
  const i18n=readFileSync(new URL('./public/i18n.js',import.meta.url),'utf8')
  assert.ok(app.includes("op:'todoToggle'"),'勾选要走真实的 todoToggle')
  assert.ok(app.includes("case 'todoToggle':"),'点击要接到 handler')
  assert.ok(/keepRaw=\[[^\]]*'todoToggle'/.test(app),'复合 id 必须按原样字符串传下去')
  assert.ok(app.includes('todo:new Map()'),'界面要按 run 保存清单')
  assert.equal((app.match(/Array\.isArray\((?:x|r)\??\.todo\)/g)||[]).length,4,'active、轮询、最后一条消息与展开卡片四处都要读清单')
  assert.ok(app.includes('todo:runInfo.todo.get(run.id)||[]'),'重绘时要把清单交给 run card')
  // 没有为这一批新增任何后端 op。
  for(const op of ['todoWrite','todoSet','todoAdd','todoRemove','todoClear'])assert.equal(app.includes("op:'"+op+"'"),false,op+' 不应存在')
  assert.equal(i18n.split("'todo.progress'").length-1,2,'todo.progress 需要英文和中文各一条')
})
