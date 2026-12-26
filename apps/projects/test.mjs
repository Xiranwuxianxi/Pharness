import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from './store.mjs'
import {service} from './service.mjs'
import {setImmediate as tick} from 'node:timers/promises'
import {execFileSync} from 'node:child_process'

// 临时根目录必须先规范化（macOS /var 符号链接、Windows 8.3 短名），
// 与 store.mjs 的 realpathSync.native 规范化保持一致；可用 PH_TEST_TMP 覆盖。
const TMP_BASE = process.env.PH_TEST_TMP || realpathSync.native(tmpdir())

// Every case uses its own real SQLite file and two same-named directories.
function fixture(t, seed = false) {
  const root = mkdtempSync(join(TMP_BASE, 'pharness-test-'))
  const file = join(root, 'app data', 'test.sqlite')
  const a = join(root, 'A', '共享 目录')
  const b = join(root, 'B', '共享 目录')
  let db
  t.after(() => {
    db?.close()
    rmSync(root, {recursive: true, force: true})
  })
  for (const path of [a,b]) mkdirSync(path, {recursive: true})
  const initial = seed ? a : undefined
  db = openStore(file, initial)
  const call = (op, args = {}) => db.call({op, ...args})
  return {
    file, a, b, call,
    add: path => call('add', {path}),
    state: (project, args) => call('state', {project, ...args}),
    agent: (...args) => db.record(...args),
    restart() {
      db.close()
      db = undefined
      db = openStore(file, initial)
    },
  }
}

test('Import validates folders, deduplicates canonical paths and separates same-named projects', t => {
  const {a,b,file,add,state} = fixture(t)
  assert.deepEqual(state().projects, [])
  for (const path of [file, 'relative', join(a, 'missing')]) assert.throws(() => add(path))
  const p = add(a)
  const q = add(b)
  assert.notEqual(p,q)
  assert.equal(state().current.id,q)
  assert.equal(add(a + '/.'),p)
  assert.equal(state().current.id,p)
  assert.deepEqual(state().projects.map(x => x.name), ['共享 目录','共享 目录'])
  assert.equal(state().tasks.length,0)
})

test('Opening a store with an initial folder registers it once without seeding sample tasks', t => {
  const {b,add,state,restart} = fixture(t, true)
  const first = state()
  assert.equal(first.projects.length,1)
  assert.equal(first.current.id,first.projects[0].id)
  assert.deepEqual(first.tasks,[])
  assert.equal(first.projects[0].pending,0)
  restart()
  assert.equal(state().projects.length,1)
  assert.deepEqual(state().tasks,[])
  const other = add(b)
  assert.deepEqual(state().tasks,[])
  assert.deepEqual(state(other).tasks,[])
})

test('Chat reads, writes, agent replies and task references cannot cross project boundaries', t => {
  const {a,b,add,state,call,agent} = fixture(t)
  const p = add(a)
  const c = call('new',{project:p})
  call('message',{project:p,chat:c,text:'项目甲'})
  const id = call('task',{project:p,title:'私有任务',status:0,priority:0,link:c})
  const q = add(b)
  const d = call('new',{project:q})
  call('message',{project:q,chat:d,text:'项目乙'})
  const before = state(p)
  for (const op of ['open','pin','rename','archive','delete','draft','message']) {
    assert.throws(() => call(op,{project:q,chat:c,title:'不允许',text:'不允许'}))
  }
  assert.throws(() => agent(q,c,'agent','不允许'))
  const task = {project:q,title:'不允许',priority:1,status:2}
  assert.throws(() => call('task',{...task,link:c}))
  assert.throws(() => call('task',{...task,id}))
  call('removeTask',{project:q,id})
  assert.deepEqual(state(p),before)
  assert.deepEqual(state(q).tasks,[])
  assert.deepEqual(state(q,{query:'项目甲'}).chats,[])
  assert.deepEqual(state(q).messages.map(m => m.body),['项目乙'])
})

test('Tasks retain status, priority, notes and references after restart, with correct pending counts', t => {
  const {a,add,call,state,restart} = fixture(t)
  const project = add(a)
  const chat = call('new',{project})
  const attrs = {project,title:'验证迁移',note:'重启后仍存在',priority:2,status:0,link:chat}
  const id = call('task',attrs)
  const second = call('task',{...attrs,title:'低优先',priority:0})
  call('task',{...attrs,id,status:1})
  call('task',{...attrs,id:second,priority:0,status:2})
  restart()
  assert.equal(state().projects[0].pending,1)
  assert.deepEqual(state().tasks.map(x => [x.id,x.priority,x.status,x.chat,x.note]),[
    [id,2,1,chat,attrs.note],[second,0,2,chat,attrs.note],
  ])
  for (const bad of [{title:' '},{priority:3},{status:-1}]) {
    assert.throws(() => call('task',{...attrs,id,...bad}))
  }
  assert.equal(state().tasks[0].status,1)
  call('removeTask',{project,id})
  assert.equal(state().projects[0].pending,0)
  assert.equal(state().thread.id,chat)
})

test('Drafts, selected conversations, names, pin order and agent replies survive restarts', t => {
  const {a,b,add,call,state,restart,agent} = fixture(t)
  const project = add(a)
  const chat = call('new',{project})
  call('rename',{project,chat,title:'设计评审'})
  call('pin',{project,chat})
  call('message',{project,chat,text:'请核查\n目录'})
  agent(project,chat,'agent','Review OK')
  call('draft',{project,chat,text:'草稿一'})
  const next = call('new',{project})
  call('draft',{project,chat:next,text:'草稿二'})
  const q = add(b)
  call('new',{project:q})
  call('select',{project})
  restart()
  assert.equal(state().current.id,project)
  assert.equal(state().thread.id,next)
  assert.equal(state().thread.draft,'草稿二')
  assert.equal(state().chats[0].id,chat)
  call('open',{project,chat})
  assert.equal(state().thread.title,'设计评审')
  assert.equal(state().thread.draft,'草稿一')
  assert.deepEqual(state().messages.map(m => [m.role,m.body]),[['user','请核查\n目录'],['agent','Review OK']])
  assert.throws(() => call('message',{project,chat,text:'   '}))
  assert.equal(state().thread.draft,'草稿一')
  call('message',{project,chat,text:'第三条'})
  assert.equal(state().thread.draft,'')
  assert.equal(state().messages.length,3)
})

test('Search matches literal contents and titles. Archive excludes results and blocks new input', t => {
  const {a,add,call,state,agent,restart} = fixture(t)
  const project = add(a)
  const chat = call('new',{project})
  call('message',{project,chat,text:'标题行\n隐藏在第二行 100%'})
  agent(project,chat,'agent','Check_One')
  const original = state().messages
  call('new',{project})
  for (const query of ['标题行','第二行','%','_','cHeCk_oNe']) {
    assert.deepEqual(state(project,{query}).chats.map(c => c.id),[chat])
  }
  assert.deepEqual(state(project,{query:"' OR 1=1 --"}).chats,[])
  assert.equal(state(project,{query:'not found'}).thread,null)
  assert.deepEqual(state(project,{query:'not found'}).messages,[])
  assert.equal(state(project,{chat}).thread.id,chat)
  call('archive',{project,chat})
  restart()
  assert.deepEqual(state(project,{query:'第二行'}).chats,[])
  assert.deepEqual(state(project,{query:'第二行',archived:true}).messages,original)
  for (const op of ['draft','message']) assert.throws(() => call(op,{project,chat,text:'拒绝追加'}))
  call('archive',{project,chat})
  call('open',{project,chat})
  assert.deepEqual(state().messages,original)
})

test('Fork copies only the selected prefix. Deleting a source unlinks tasks and preserves the branch', t => {
  const {a,file,add,call,state,restart} = fixture(t)
  const project = add(a)
  const chat = call('new',{project})
  for (const text of ['一','二','三']) call('message',{project,chat,text})
  const message = state().messages[1].id
  call('task',{project,title:'关联任务',status:1,priority:2,link:chat})
  const fork = call('fork',{project,chat,message})
  assert.notEqual(fork,chat)
  assert.equal(state().thread.id,fork)
  assert.deepEqual(state().messages.map(m => m.body),['一','二'])
  assert.throws(() => call('fork',{project,chat:fork,message}))
  assert.equal(state().chats.length,2)
  call('message',{project,chat:fork,text:'分支新增'})
  call('open',{project,chat})
  assert.deepEqual(state().messages.map(m => m.body),['一','二','三'])
  call('delete',{project,chat})
  assert.equal(state().current.current,fork)
  restart()
  assert.equal(state().thread.id,fork)
  assert.deepEqual(state().messages.map(m => m.body),['一','二','分支新增'])
  assert.equal(state().tasks[0].chat,null)
  assert.equal(state().tasks[0].title,'关联任务')
  const db = new DatabaseSync(file,{readOnly:true})
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM messages WHERE chat=?').get(chat).n,0)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  } finally { db.close() }
})

test('Moving a project preserves history. Relinking to an occupied directory cannot merge projects', t => {
  const {a,b,add,call,state,restart} = fixture(t)
  const project = add(a)
  const chat = call('new',{project})
  call('message',{project,chat,text:'保留'})
  add(b)
  const moved = a+'-moved'
  renameSync(a,moved)
  assert.throws(() => call('relink',{project,path:b}),/已绑定/)
  assert.equal(state(project).messages[0].body,'保留')
  call('relink',{project,path:moved})
  restart()
  assert.equal(add(moved),project)
  assert.equal(state().current.name,'共享 目录-moved')
  assert.equal(state().projects.length,2)
  assert.equal(state().thread.id,chat)
  assert.equal(state().messages[0].body,'保留')
})

function fakeService(t,ask){
  let closed=false,api
  const close=()=>{if(!closed&&api){api.close();closed=true}}
  t.after(close)
  const f=fixture(t)
  const project=f.add(f.a)
  const chat=f.call('new',{project})
  api=service(undefined,f.file,{ask})
  return {...f,project,chat,close,send:(args={})=>api.handle({op:'ask',project,chat,agent:'dsh',text:'检查',...args})}
}

test('Background replies replace their pending slot, even after switching projects', async t=>{
  const gate=Promise.withResolvers()
  let calls=0
  const f=fakeService(t,async (id,text)=>{calls++;assert.equal(id,'dsh');assert.equal(text,'检查');return gate.promise})
  assert.deepEqual(await f.send(),{pending:true})
  const pending=f.state().messages
  assert.deepEqual(pending.map(x=>x.role),['user','pending'])
  await assert.rejects(f.send(),/正在回复/)
  assert.deepEqual(f.state().messages,pending)
  const other=f.add(f.b)
  const otherChat=f.call('new',{project:other})
  await assert.rejects(f.send({chat:otherChat}),/当前项目/)
  f.restart()
  assert.equal(f.state(f.project).messages.at(-1).role,'pending')
  await tick()
  assert.equal(calls,1)
  gate.resolve('完整结果')
  await tick()
  assert.equal(f.state().current.id,other)
  assert.deepEqual(f.state().messages,[])
  const reply=f.state(f.project).messages.at(-1)
  assert.equal(reply.id,pending[1].id)
  assert.equal(reply.role,'dsh')
  assert.equal(reply.body,'完整结果')
})

test('A hard exit leaves an interrupted message on next open instead of retrying',t=>{
  const f=fixture(t)
  const project=f.add(f.a)
  const chat=f.call('new',{project})
  const script=`
    import {openStore} from ${JSON.stringify(new URL('./store.mjs',import.meta.url).href)}
    const db=openStore(process.argv[1])
    db.begin({project:${project},chat:${chat},agent:'dsh',text:'检查'})
    process.exit(0)
  `
  execFileSync(process.execPath,['--input-type=module','-e',script,f.file],{windowsHide:true})
  assert.equal(f.state().messages.at(-1).role,'pending')
  f.restart()
  assert.equal(f.state().messages.at(-1).role,'error')
  assert.match(f.state().messages.at(-1).body,/中断/)
})

test('Archived chats block dispatch. CLI errors become safe history messages',async t=>{
  const f=fakeService(t,async ()=>{throw Error('EPERM C:/Users/secret/token API key=abcdefg')})
  const chat={project:f.project,chat:f.chat}
  f.call('archive',chat)
  await assert.rejects(f.send(),/归档/)
  assert.deepEqual(f.state(f.project,{archived:true}).messages,[])
  f.call('archive',chat)
  await f.send()
  await tick()
  const reply=f.state().messages.at(-1)
  assert.equal(reply.role,'error')
  assert.match(reply.body,/权限/)
  assert.doesNotMatch(reply.body,/Users|secret|abcdefg/)
})

test('Closing with a pending request never replays it or accepts a late reply',async t=>{
  const gate=Promise.withResolvers()
  let calls=0
  const f=fakeService(t,()=>{calls++;return gate.promise})
  await f.send()
  await tick()
  f.close()
  f.restart()
  gate.resolve('过期返回')
  await tick()
  assert.equal(calls,1)
  assert.equal(f.state().messages.at(-1).role,'error')
  assert.match(f.state().messages.at(-1).body,/中断/)
})

test('Deleting the source and forking while pending cannot strand or redirect a reply',async t=>{
  const gate=Promise.withResolvers()
  const f=fakeService(t,()=>gate.promise)
  await f.send()
  await tick()
  const source={project:f.project,chat:f.chat}
  const fork=f.call('fork',{...source,message:f.state().messages.at(-1).id})
  f.call('delete',source)
  gate.resolve('忽略')
  await tick()
  assert.equal(f.state().thread.id,fork)
  assert.deepEqual(f.state().messages.map(m=>m.role),['user'])
})
