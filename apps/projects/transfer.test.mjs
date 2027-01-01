import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname,isAbsolute} from 'node:path'
import {Readable,Writable} from 'node:stream'
import {service,serve} from './service.mjs'
import {openStore,memoryBox} from './store.mjs'
import {BACKUP_TABLES,BACKUP_FILE_MAX_BYTES,BACKUP_MAX_FILES,buildBackup,parseBackup} from './backup.mjs'

const TMP_BASE=process.env.PH_TEST_TMP||realpathSync.native(tmpdir())
const KEY='transfer-test-private-key'
const fakeFetch=async()=>({ok:true,status:200,json:async()=>({data:[{id:'alpha-mini'}]})})
function fixture(t,options={}){
 const root=mkdtempSync(join(TMP_BASE,'ph-transfer-')),file=join(root,'data','projects.sqlite')
 const notes=join(root,'notes'),memory=join(root,'memory'),projectPath=join(root,'project')
 mkdirSync(projectPath)
 const secrets=options.secrets||memoryBox()
 const api=service(undefined,file,{memoryRoot:memory,defaultVault:notes,secrets,fetch:fakeFetch,appVersion:'test-1',...options})
 // Remove the generated protocol file so a fresh target has no file conflicts.
 rmSync(join(memory,'00_protocol','README.md'),{force:true})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:50})})
 const call=(op,args={})=>api.handle({op,...args})
 const sql=fn=>{const db=new DatabaseSync(file);try{return fn(db)}finally{db.close()}}
 const rows=table=>sql(db=>db.prepare('SELECT * FROM '+table+' ORDER BY 1').all().map(r=>({...r})))
 return {root,file,notes,memory,projectPath,secrets,api,call,sql,rows}
}
function put(path,content){mkdirSync(dirname(path),{recursive:true});writeFileSync(path,content)}
const pack=(data={},files=[],options={})=>JSON.stringify(buildBackup({data,files,...options}))
const exported=async f=>parseBackup((await f.call('backupExport')).text)
async function seed(f){
 const project=await f.call('add',{path:f.projectPath})
 const chat=await f.call('new',{project})
 const solo=await f.call('newStandalone')
 await f.call('message',{project,chat,text:'project message'})
 await f.call('message',{chat:solo,text:'standalone message'})
 const task=await f.call('task',{project,title:'transfer task',note:'task note',priority:2,status:1,link:chat})
 await f.call('saveSummary',{project,chat,summary:'saved summary',source:solo,sourceTitle:'solo'})
 await f.call('kbCapture',{title:'knowledge',text:'source material',source:'local reference',topic:'notes'})
 await f.call('setPermission',{permission:'none'})
 f.sql(db=>{
   db.prepare('UPDATE chats SET draft=?,pin=1,archived=1,workdir=? WHERE id=?').run('draft',f.projectPath,chat)
   db.prepare('INSERT INTO chat_grants VALUES(?,?,?,?)').run(chat,f.projectPath,1,1)
   db.prepare('INSERT INTO desktop_grants VALUES(?,?,?)').run(chat,'read',1)
   db.prepare('INSERT INTO desktop_profile VALUES(?,?,?)').run('shared','source value',1)
   db.prepare('INSERT INTO desktop_audit(chat,ts,op,risk,decision,target,detail) VALUES(?,?,?,?,?,?,?)').run(chat,1,'capture','read','allowed','screen','detail')
   db.prepare('UPDATE kb_items SET summary=?,evidence=?,path=?,imagePath=?').run('kb summary','evidence','note.md','image.png')
 })
 return {project,chat,solo,task}
}

test('export and empty import preserve IDs, content, bindings, files and a redacted pre-import backup',async t=>{
 const source=fixture(t),target=fixture(t)
 await seed(source)
 await source.call('modelConnect',{endpoint:'https://example.org/v1',key:KEY})
 put(join(source.notes,'Pharness','nested','note.md'),'# note')
 put(join(source.notes,'Pharness','image.png'),Buffer.from([0,255,100]))
 put(join(source.notes,'private.md'),'must stay outside backup')
 put(join(source.memory,'10_user','profile.md'),'# profile')
 put(join(source.memory,'10_user','nested','ignored.md'),'nested memory excluded')
 put(join(source.memory,'10_user','ignored.txt'),'not markdown')
 const out=await source.call('backupExport'),backup=parseBackup(out.text)
 assert.match(out.filename,/^Pharness-backup-\d{8}-\d{6}\.json$/)
 assert.equal(backup.options.includeKeys,false)
 assert.equal(out.text.includes(KEY),false)
 assert.deepEqual(backup.files.map(f=>f.path),['notes/Pharness/image.png','notes/Pharness/nested/note.md','memory/10_user/profile.md'])
 const preview=await target.call('backupPreview',{text:out.text})
 assert.equal(preview.empty,true)
 assert.deepEqual(preview.conflicts,[])
 assert.deepEqual(Object.keys(preview.summary.tables),BACKUP_TABLES)
 assert.equal(preview.summary.files,3)
 assert.equal(preview.summary.appVersion,'test-1')
 const result=await target.call('backupApply',{text:out.text})
 assert.equal(result.remapped,false)
 assert.equal(result.imported.projects,1)
 assert.deepEqual(result.files,{written:3,overwritten:0,skipped:0})
 for(const table of ['projects','chats','messages','tasks','prefs','chat_grants','desktop_grants','chat_summaries','desktop_audit','desktop_profile','kb_items','model_connections','model_entries'])
   assert.deepEqual(target.rows(table),backup.data[table],table)
 assert.equal(target.rows('kb_vault')[0].path,target.notes)
 assert.equal(target.rows('ph_memory')[0].root,target.memory)
 assert.equal(readFileSync(join(target.notes,'Pharness','nested','note.md'),'utf8'),'# note')
 assert.deepEqual(readFileSync(join(target.notes,'Pharness','image.png')),Buffer.from([0,255,100]))
 assert.equal(readFileSync(join(target.memory,'10_user','profile.md'),'utf8'),'# profile')
 assert.ok(isAbsolute(result.preImportBackup)&&existsSync(result.preImportBackup))
 const before=parseBackup(readFileSync(result.preImportBackup,'utf8'))
 assert.deepEqual(before.data.projects,[])
 assert.equal(before.options.includeKeys,false)
 assert.equal(readFileSync(result.preImportBackup,'utf8').includes(KEY),false)
})

for(const nonempty of [false,true])test(`backup restores group and run history into a ${nonempty?'nonempty':'fresh'} database`,async t=>{
 const source=fixture(t,{permanentAuto:false}),target=fixture(t,{permanentAuto:false})
 const seedHistory=async f=>{
  const {project,chat,solo}=await seed(f)
  await f.call('modelConnect',{endpoint:'https://'+(f===source?'source':'target')+'.example.org/v1',key:KEY})
  const model=f.rows('model_entries')[0].id,message=f.rows('messages')[0].id
  const db=openStore(f.file)
  try{
   const group=db.call({op:'groupCreate',project,chat,title:'Review',moderator:'model:'+model,
    members:[{kind:'model',ref:model,name:'Reviewer'},{kind:'seat',ref:'codex',name:'Local'}]})
   db.call({op:'groupSay',project,chat,group,speaker:'model:'+model,name:'Reviewer',body:'Review finished'})
   const job=db.call({op:'permanentCreate',project,chat,title:'Follow-up',goal:'Check references'}).id
   db.call({op:'permanentNote',job,note:'Two sources checked'})
   f.sql(sql=>{
    sql.prepare("INSERT INTO bot_runs(id,bot,kind,status,started) VALUES(1,?,'manual','done',1)").run(solo)
    sql.prepare("INSERT INTO bot_items(id,bot,title,created,updated) VALUES(1,?,'Follow-up',1,1)").run(solo)
    sql.prepare('UPDATE permanent_jobs SET last_message=?,running=1,owner_pid=123,owner_start=456,lease_until=789 WHERE id=?').run(message,job)
   })
   const run=db.runs.start({chat,message,botRun:1,item:1,origin:'project',budget:{maxMs:5000}})
   db.runs.event(run,'tool_started',{name:'open_url',args:{url:'https://example.org/page?api_key='+KEY,content:KEY}})
   db.runs.event(run,'tool_result',{name:'open_url',ok:true,source:['https://example.org/page']})
   // 本机先有几条别的记录，两边编号必然错开。
   if(f===target)for(let i=0;i<3;i++)db.call({op:'companionIndexAdd',kind:'note',ref:'n'+i,title:'Local '+i})
   db.call({op:'companionIndexAdd',kind:'run',ref:String(run),chat,title:'Finished run'})
   const entry=f.rows('companion_index').find(x=>x.kind==='run').id
   db.runs.event(run,'context_refs',{recall:[{id:-f.rows('messages')[1].id,kind:'said',title:'Earlier statement'},{id:entry,kind:'run',title:'Finished run'}]})
   db.runs.event(run,'backup_saved',{id:'old-folder-snapshot',files:3})
   db.runs.todo(run,chat,[{text:'Check source',status:'done'}])
   db.runs.finish(run,{status:'completed',steps:2,sources:['https://example.org/page']})
   const active=db.runs.start({chat,message,origin:'project',budget:{maxMs:5000}})
   db.runs.edits(active,{state:'pending',copy:'old-machine-copy'})
   f.sql(sql=>sql.prepare('UPDATE harness_runs SET owner_pid=123,owner_start=456 WHERE id=?').run(active))
   return {project,chat,solo,model,message,group,job,run}
  }finally{db.close()}
 }
 const old=await seedHistory(source)
 if(nonempty)await seedHistory(target)
 const {text}=await source.call('backupExport')
 const preview=await target.call('backupPreview',{text})
 assert.equal(preview.summary.tables.group_members,2)
 assert.equal(preview.summary.tables.harness_events,4)
 assert.equal(preview.summary.tables.permanent_events,2)
 assert.equal(text.includes(KEY),false)
 assert.equal(text.includes('old-machine-copy'),false)
 const result=await target.call('backupApply',{text})
 assert.equal(result.remapped,nonempty)
 assert.equal(result.imported.harness_runs,2)
 const project=target.rows('projects').find(p=>p.path===source.projectPath).id
 const chat=target.rows('chats').find(c=>c.project===project).id
 const message=target.rows('messages').find(m=>m.chat===chat).id
 const model=target.rows('model_entries').at(-1).id
 const group=target.rows('group_chats').find(g=>g.chat===chat)
 const view=await target.call('groupGet',{project,chat,group:group.id})
 assert.equal(group.project,project)
 assert.equal(group.status,'closed')
 assert.equal(group.moderator,'model:'+model)
 assert.deepEqual(view.members.map(m=>[m.kind,m.ref,m.name]),[['model',String(model),'Reviewer'],['seat','codex','Local']])
 assert.deepEqual(view.messages.map(m=>[m.speaker,m.body]),[['model:'+model,'Review finished']])
 await assert.rejects(target.call('groupTurn',{project,chat,group:group.id}),/群聊已结束/)
 const [run,active]=target.rows('harness_runs').filter(r=>r.chat===chat)
 for(const [id,original] of [[project,old.project],[chat,old.chat],[message,old.message],[model,old.model],[group.id,old.group],[run.id,old.run]])
  assert.equal(id!==original,nonempty)
 assert.equal(run.message,message)
 assert.equal(run.steps,2)
 assert.deepEqual(JSON.parse(run.sources),['https://example.org/page'])
 assert.equal(run.bot_run,target.rows('bot_runs').at(-1).id)
 assert.equal(run.item,target.rows('bot_items').at(-1).id)
 const events=target.rows('harness_events').filter(e=>e.run===run.id).sort((a,b)=>a.seq-b.seq)
 assert.equal(JSON.parse(events[0].data).args.url,'[redacted]')
 assert.equal(JSON.stringify(events).includes(KEY),false)
 assert.deepEqual(JSON.parse(events[1].data).source,JSON.parse(run.sources))
 const soloMessage=target.rows('messages').at(-1).id
 assert.equal(JSON.parse(events[2].data).recall[0].id,-soloMessage)
 assert.deepEqual(JSON.parse(events[3].data),{files:3})
 const todo=target.rows('run_todos').find(r=>r.run===run.id)
 assert.equal(todo.chat,chat)
 assert.deepEqual(JSON.parse(todo.items),[{text:'Check source',status:'done'}])
 assert.equal(active.status,'interrupted')
 assert.ok(active.ended>0)
 assert.deepEqual([active.owner_pid,active.owner_start,active.deadline,active.edits],[null,null,null,null])
 const job=target.rows('permanent_jobs').find(j=>j.chat===chat)
 assert.deepEqual([job.project,job.last_message,job.running,job.owner_pid,job.owner_start,job.lease_until],[project,message,0,0,null,0])
 assert.equal(job.id!==old.job,nonempty)
 assert.equal(job.status,'paused','正在进行的长期任务导入后要等用户点继续')
 const index=target.rows('companion_index').find(x=>x.kind==='run'&&x.chat===chat)
 assert.equal(index.ref,String(run.id));assert.equal(index.title,'Finished run')
 assert.deepEqual(JSON.parse(events[2].data).recall[1],{id:index.id,kind:'run',title:'Finished run'})
 assert.deepEqual(target.rows('permanent_events').filter(e=>e.job===job.id).map(e=>e.type),['created','note'])
 assert.equal(JSON.parse(target.rows('permanent_events').find(e=>e.job===job.id&&e.type==='note').data).note,'Two sources checked')
 assert.deepEqual(target.sql(db=>db.prepare('PRAGMA foreign_key_check').all()),[])
})

test('importing into a used database keeps neighbours apart and maps models of a connection the user kept',async t=>{
 const f=fixture(t,{permanentAuto:false})
 const mine=await f.call('newStandalone')
 await f.call('modelConnect',{endpoint:'https://same.example.org/v1',key:KEY})
 const local=f.rows('model_entries')[0]
 f.sql(db=>{for(let i=1;i<=2;i++){db.prepare("INSERT INTO harness_runs(id,chat,origin,status,started) VALUES(?,?,'chat','completed',1)").run(i,mine);db.prepare("INSERT INTO companion_index(kind,ref,title,summary,at,chat) VALUES('run',?,?,'',1,?)").run(String(i),'Mine '+i,mine)}})
 const raw={format:'pharness-backup',version:1,schemaVersion:4,data:{
  chats:[{id:1,title:'Incoming',updated:1}],
  model_connections:[{id:7,label:'Same',base:f.rows('model_connections')[0].base,status:'active',created:1,updated:1}],
  model_entries:[{id:40,connection:7,name:local.name,source:'manual',enabled:1,updated:1},{id:41,connection:7,name:'not-here',source:'manual',enabled:1,updated:1}],
  group_chats:[{id:1,chat:1,title:'Imported',moderator:'model:40',created:1,updated:1}],
  group_members:[{grp:1,seat:0,kind:'model',ref:'40',name:'A',avatar:'',created:1}],
  group_messages:[{id:1,grp:1,speaker:'model:40',name:'A',avatar:'',body:'one',created:1},{id:2,grp:1,speaker:'model:'+local.id+'9',name:'Gone',avatar:'',body:'two',created:1}],
  harness_runs:[1,2,3].map(id=>({id,chat:1,origin:'chat',status:'completed',started:1})),
  companion_index:[1,2,3,9].map(id=>({id,kind:'run',ref:String(id),title:'Theirs '+id,summary:'',at:1,chat:1})),
  permanent_jobs:[{id:1,chat:1,title:'Job',goal:'Continue',status:'active',running:1,created:1,updated:1,next_at:1}],
 }}
 await f.call('backupApply',{text:JSON.stringify(raw)})
 const chat=f.rows('chats').find(c=>c.title==='Incoming').id
 const runs=f.rows('harness_runs').filter(r=>r.chat===chat).map(r=>String(r.id)),index=f.rows('companion_index')
 assert.deepEqual(index.filter(x=>x.chat===mine).map(x=>[x.ref,x.title]),[['1','Mine 1'],['2','Mine 2']])
 const theirs=index.filter(x=>x.chat===chat)
 assert.deepEqual(theirs.slice(0,3).map(x=>x.ref),runs);assert.match(theirs[3].ref,/^imported:/)
 assert.equal(f.rows('model_entries').length,1,'保留本机连接时不往里加模型')
 assert.deepEqual(f.rows('group_members').map(x=>x.ref),[String(local.id)])
 assert.deepEqual(f.rows('group_messages').map(x=>x.speaker),['model:'+local.id,'model:imported'])
 assert.deepEqual(f.rows('permanent_jobs').map(x=>[x.status,x.running]),[['paused',0]])
})

test('old packages without the history tables still import',async t=>{
 const f=fixture(t)
 const raw={format:'pharness-backup',version:1,schemaVersion:4,data:{chats:[{id:17,title:'Old chat',updated:1}]}}
 const result=await f.call('backupApply',{text:JSON.stringify(raw)})
 assert.equal(result.imported.chats,1)
 assert.equal(result.imported.harness_runs,0)
 assert.equal(f.rows('chats')[0].id,17)
})

test('history import skips missing required links and clears missing optional links',async t=>{
 const f=fixture(t)
 await f.call('newStandalone')
 const raw={format:'pharness-backup',version:1,schemaVersion:4,data:{
  chats:[{id:1,title:'Incoming',updated:1}],
  group_chats:[{id:1,chat:1,project:99,title:'Imported',moderator:'model:99',created:1,updated:1},{id:2,chat:99}],
  group_members:[{grp:1,seat:0,kind:'model',ref:'99'},{grp:2,seat:0}],
  group_messages:[{id:1,grp:1,speaker:'model:99',name:'Old model',body:'Keep the transcript',created:1},{id:2,grp:2}],
  harness_runs:[{id:1,chat:1,message:99,bot_run:99,item:99,origin:'chat',status:'completed',started:1},{id:2,chat:99}],
  harness_events:[{run:1,seq:1,type:'tool_started',data:JSON.stringify({name:'read_file',args:{content:KEY}}),created:1},{run:2,seq:1}],
  run_todos:[{run:1,chat:99},{run:2,chat:1}],
  permanent_jobs:[{id:1,chat:1,project:99,last_message:99,title:'Job',goal:'Continue',created:1,updated:1,next_at:1}],
  permanent_events:[{job:99,seq:1}],
 }}
 const result=await f.call('backupApply',{text:JSON.stringify(raw)})
 for(const table of ['group_chats','group_messages','harness_runs','harness_events','permanent_events'])
  assert.equal(result.skipped[table],1,table)
 assert.equal(result.skipped.group_members,2)
 assert.equal(result.skipped.run_todos,2)
 assert.equal(f.rows('group_members').length,0)
 assert.deepEqual(f.rows('group_chats').map(r=>[r.project,r.moderator]),[[null,'host']])
 assert.equal(f.rows('group_messages')[0].body,'Keep the transcript')
 assert.deepEqual(f.rows('harness_runs').map(r=>[r.message,r.bot_run,r.item]),[[null,null,null]])
 assert.deepEqual(f.rows('permanent_jobs').map(r=>[r.project,r.last_message]),[[null,null]])
 assert.equal((await f.call('backupExport')).text.includes(KEY),false)
})

test('large event histories favor newer runs and keep the latest permanent progress',async t=>{
 const f=fixture(t,{permanentAuto:false})
 const chat=await f.call('newStandalone')
 f.sql(db=>{
  const run=db.prepare("INSERT INTO harness_runs(chat,origin,status,started) VALUES(?,'chat','completed',?)")
  run.run(chat,1);run.run(chat,3);run.run(chat,2)
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10001)
   INSERT INTO harness_events SELECT 1,i,'model_waiting','{"turn":1}',1 FROM n;
   INSERT INTO harness_events VALUES(2,1,'model_waiting','{"turn":2}',1),(3,1,'model_waiting','{"turn":3}',1);`)
  db.prepare("INSERT INTO permanent_jobs(chat,title,goal,next_at,created,updated) VALUES(?,'Job','Continue',1,1,1)").run(chat)
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10001)
   INSERT INTO permanent_events SELECT 1,i,'note','{"note":"progress"}',i FROM n;`)
 })
 const {data}=await exported(f)
 assert.equal(data.harness_events.length,10000)
 assert.ok(data.harness_events.some(e=>e.run===2))
 assert.ok(data.harness_events.some(e=>e.run===3))
 assert.ok(data.harness_events.some(e=>e.run===1&&e.seq===10001))
 assert.equal(data.permanent_events.length,10000)
 assert.ok(data.permanent_events.some(e=>e.seq===10001))
})

test('includeKeys decrypts only on request and imports model secrets as new references',async t=>{
 const secrets=memoryBox(),source=fixture(t,{secrets}),target=fixture(t,{secrets})
 await source.call('modelConnect',{endpoint:'https://example.org/v1',key:KEY})
 const normal=await source.call('backupExport')
 assert.equal(normal.text.includes(KEY),false)
 assert.equal(parseBackup(normal.text).data.model_connections[0].secret,'')
 const withKeys=await source.call('backupExport',{includeKeys:true})
 assert.ok(withKeys.text.includes(KEY))
 await target.call('backupApply',{text:withKeys.text})
 const secret=target.rows('model_connections')[0].secret
 assert.notEqual(secret,KEY)
 assert.notEqual(secret,source.rows('model_connections')[0].secret)
 assert.equal(await secrets.open(secret),KEY)
 // Failed decryption leaves an empty field and never breaks the export.
 source.sql(db=>db.exec("UPDATE model_connections SET secret='missing-reference'"))
 assert.equal(parseBackup((await source.call('backupExport',{includeKeys:true})).text).data.model_connections[0].secret,'')
})

test('nonempty imports remap all dependent IDs and preserve local settings and profiles',async t=>{
 const source=fixture(t),target=fixture(t)
 const ids=await seed(source)
 // Exercise numeric/string foreign keys together, bots and nullable references.
 const backup=await exported(source)
 backup.data.chats.find(c=>c.id===ids.chat).kind='bot'
 backup.data.bot_config=[{bot:ids.chat,name:'bot',instructions:'instruction',model:'api-auto',paused:1,workdir:null,created:1}]
 backup.data.bot_schedules=[{id:1,bot:String(ids.chat),label:'schedule',rule:'every 1h',timezone:'UTC',enabled:1,next_at:null,last_at:null,created:1}]
 backup.data.bot_channels=[{id:1,bot:ids.chat,kind:'in_app',name:'channel',config:'{}',secret:'must be cleared',enabled:1,created:1}]
 backup.data.bot_runs=[{id:1,bot:ids.chat,schedule:'1',kind:'manual',status:'done',started:1,ended:2,error:'',summary:'done'}]
 backup.data.tasks[0].project=String(ids.project)
 backup.data.messages[0].chat=String(ids.chat)
 await seed(target)
 target.sql(db=>{
   db.prepare('UPDATE desktop_profile SET value=?').run('target value')
   db.prepare('INSERT INTO bot_schedules(id,bot,rule,created) VALUES(?,?,?,?)').run(1,1,'every 2h',1)
   db.prepare('INSERT INTO bot_channels(id,bot,kind,name,created) VALUES(?,?,?,?,?)').run(1,1,'in_app','old',1)
   db.prepare('INSERT INTO bot_runs(id,bot,kind,status,started) VALUES(?,?,?,?,?)').run(1,1,'manual','done',1)
 })
 const old=await exported(target),result=await target.call('backupApply',{text:JSON.stringify(backup)})
 assert.equal(result.remapped,true)
 assert.equal(result.imported.chats,2)
 const project=target.rows('projects').find(p=>p.path===source.projectPath)
 const chat=target.rows('chats').find(c=>c.project===project.id)
 const solo=target.rows('chats').find(c=>c.project===null&&c.id!==2)
 const task=target.rows('tasks').find(t=>t.project===project.id)
 assert.notEqual(project.id,ids.project)
 assert.notEqual(chat.id,ids.chat)
 assert.notEqual(task.id,ids.task)
 assert.equal(chat.kind,'bot')
 assert.equal(task.chat,chat.id)
 assert.equal(target.rows('messages').find(m=>m.id>2&&m.body==='project message').chat,chat.id)
 assert.equal(target.rows('chat_grants').find(g=>g.path===source.projectPath).chat,chat.id)
 assert.equal(target.rows('desktop_grants').find(g=>g.chat===chat.id).level,'read')
 assert.equal(target.rows('chat_summaries').find(s=>s.chat===chat.id).source,solo.id)
 assert.equal(target.rows('desktop_audit').find(a=>a.id>1).chat,chat.id)
 assert.equal(target.rows('bot_config')[0].bot,chat.id)
 const schedule=target.rows('bot_schedules').find(s=>s.bot===chat.id)
 assert.notEqual(schedule.id,1)
 assert.equal(target.rows('bot_runs').find(r=>r.bot===chat.id).schedule,schedule.id)
 assert.equal(target.rows('bot_channels').find(c=>c.bot===chat.id).secret,'')
 for(const table of ['projects','chats','messages','tasks'])assert.deepEqual(target.rows(table).filter(r=>r.id<=old.data[table].length),old.data[table],table)
 assert.deepEqual(target.rows('prefs'),old.data.prefs)
 assert.equal(target.rows('desktop_profile')[0].value,'target value')
 assert.equal(target.rows('kb_items').length,2)
 assert.deepEqual(target.sql(db=>db.prepare('PRAGMA foreign_key_check').all()),[])
})

for(const nonempty of [false,true])test(`pending imports become errors and can continue in a ${nonempty?'nonempty':'empty'} store`,t=>{
 const source=openStore(':memory:'),target=openStore(':memory:')
 t.after(()=>{source.close();target.close()})
 const chat=source.call({op:'newStandalone'})
 const pending=source.begin({project:null,chat,agent:'local-agent',text:'in flight'})
 const incoming=source.exportTables()
 let active,owned
 if(nonempty){
  active=target.call({op:'newStandalone'})
  owned=target.begin({project:null,chat:active,agent:'local-agent',text:'target in flight'})
 }
 const before=target.exportTables().messages
 const result=target.importTables({data:incoming})
 assert.equal(result.remapped,nonempty)
 const data=target.exportTables(),imported=data.chats.find(row=>row.id!==active)
 const message=data.messages.find(row=>row.chat===imported.id&&row.role==='error')
 assert.ok(message)
 assert.equal(message.body,'上次调用已中断，未自动重发。')
 assert.equal(message.created,incoming.messages.find(row=>row.id===pending).created)
 assert.deepEqual(data.messages.filter(row=>row.chat===active),before)
 assert.deepEqual(source.exportTables(),incoming)
 // An imported message never acquires ownership, even if its source ID was owned elsewhere.
 target.finish(null,imported.id,message.id,'local-agent','foreign reply')
 assert.equal(target.exportTables().messages.find(row=>row.id===message.id).role,'error')
 const next=target.begin({project:null,chat:imported.id,agent:'local-agent',text:'continue'})
 target.finish(null,imported.id,next,'local-agent','continued')
 assert.equal(target.exportTables().messages.find(row=>row.id===next).body,'continued')
 if(nonempty){
  assert.throws(()=>target.begin({project:null,chat:active,agent:'local-agent',text:'overlap'}),/正在回复/)
  target.finish(null,active,owned,'local-agent','original finished')
  assert.equal(target.exportTables().messages.find(row=>row.id===owned).body,'original finished')
 }
})

test('notify dedupe collisions after remapping retain INSERT OR IGNORE behavior',t=>{
 const store=openStore(':memory:')
 t.after(()=>store.close())
 const bot=store.bots.create({name:'Local'}).id
 store.bots.createItem({bot,title:'Local item'})
 const data=buildBackup({data:{
  chats:[{id:1,project:null,title:'Imported',kind:'bot',updated:1}],
  bot_config:[{bot:1,name:'Imported',created:1}],bot_items:[{id:1,bot:1,title:'Imported item',created:1,updated:1}],
  bot_events:[1,2].map(id=>({id,bot:1,item:1,type:'notify',data:'{"status":"sent"}',dedupe:`notify:${id}:run.failed:2026-12-27`,created:1})),
 }}).data
 const result=store.importTables({data}),events=store.exportTables().bot_events
 assert.equal(result.imported.bot_events,1);assert.equal(result.skipped.bot_events,1)
 assert.equal(events.length,1)
 assert.equal(events[0].dedupe,`notify:${events[0].item}:run.failed:2026-12-27`)
})

test('legacy packages without item/event tables or newer optional columns still import',async t=>{
 const f=fixture(t)
 const data={chats:[{id:1,project:null,title:'Legacy',kind:'bot',updated:1}],
  messages:[{id:1,chat:1,role:'pending',body:'local-agent',created:1}],
  bot_config:[{bot:1,name:'Legacy',created:1}],bot_schedules:[{id:1,bot:1,rule:'every 1h',created:1}],
  bot_runs:[{id:1,bot:1,schedule:1,kind:'manual',status:'running',started:1}]}
 const pkg=buildBackup({data})
 delete pkg.data.bot_items;delete pkg.data.bot_events
 await f.call('backupApply',{text:JSON.stringify(pkg)})
 assert.equal(f.rows('messages')[0].role,'error')
 const run=f.rows('bot_runs')[0]
 assert.equal(run.status,'failed');assert.ok(run.ended);assert.equal(run.error,'import_interrupted')
 assert.equal(run.item,null);assert.equal(run.review,null)
 assert.deepEqual(f.rows('bot_items'),[]);assert.deepEqual(f.rows('bot_events'),[])
 assert.deepEqual(f.rows('pending_jobs'),[])
 assert.deepEqual(f.sql(db=>db.prepare('PRAGMA foreign_key_check').all()),[])
})

test('project decisions default to keep, skip dependent records and overwrite using the existing project ID',async t=>{
 const source=fixture(t),target=fixture(t)
 const ids=await seed(source)
 const existing=await target.call('add',{path:source.projectPath})
 const backup=await exported(source)
 backup.data.projects[0].name='imported name';backup.data.projects[0].permission='ask'
 const text=JSON.stringify(backup)
 assert.ok((await target.call('backupPreview',{text})).conflicts.some(c=>c.kind==='project'&&c.key===source.projectPath))
 for(const decisions of [undefined,[],{['project:'+source.projectPath]:'invalid'}]){
   const result=await target.call('backupApply',{text,decisions})
   assert.equal(result.skipped.projects,1)
   assert.equal(result.skipped.tasks,1)
   assert.equal(result.skipped.chat_grants,1)
   assert.equal(target.rows('chats').filter(c=>c.project===existing).length,0)
 }
 const result=await target.call('backupApply',{text,decisions:{['project:'+source.projectPath]:'overwrite'}})
 assert.equal(result.updated.projects,1)
 assert.equal(result.imported.projects,0)
 assert.equal(target.rows('projects')[0].id,existing)
 assert.equal(target.rows('projects')[0].name,'imported name')
 assert.equal(target.rows('projects')[0].permission,'ask')
 assert.equal(target.rows('tasks')[0].project,existing)
 assert.ok(target.rows('chats').some(c=>c.project===existing))
 assert.equal(ids.project,existing)
})

test('file conflicts use normalized keys and overwrite only on an explicit choice',async t=>{
 const f=fixture(t)
 put(join(f.notes,'Pharness','a.md'),'old')
 const text=pack({},[{path:'notes/Pharness/a.md',content:'new'}])
 const preview=await f.call('backupPreview',{text})
 assert.deepEqual(preview.conflicts,[{kind:'file',key:'notes/Pharness/a.md'}])
 const kept=await f.call('backupApply',{text})
 assert.deepEqual(kept.files,{written:0,overwritten:0,skipped:1})
 assert.equal(readFileSync(join(f.notes,'Pharness','a.md'),'utf8'),'old')
 const result=await f.call('backupApply',{text,decisions:{'file:notes/Pharness/a.md':'overwrite'}})
 assert.deepEqual(result.files,{written:0,overwritten:1,skipped:0})
 assert.equal(readFileSync(join(f.notes,'Pharness','a.md'),'utf8'),'new')
 assert.deepEqual(readdirSync(join(f.notes,'Pharness')),['a.md'])
})

test('connection and entry decisions reuse IDs, preserve an absent key and update entry metadata',async t=>{
 const source=fixture(t),target=fixture(t)
 for(const f of [source,target])await f.call('modelConnect',{endpoint:'https://example.org/v1',key:KEY})
 const backup=await exported(source),base=backup.data.model_connections[0].base
 const oldConnection=target.rows('model_connections')[0],oldEntry=target.rows('model_entries')[0]
 Object.assign(backup.data.model_connections[0],{label:'imported',updated:123})
 Object.assign(backup.data.model_entries[0],{quality:0.123,cost:0.987,reasoning:1,vision:1,tools:1,edited:1,source:'manual',enabled:0,updated:123})
 const text=JSON.stringify(backup)
 const preview=await target.call('backupPreview',{text})
 assert.ok(preview.conflicts.some(c=>c.kind==='connection'&&c.key===base))
 assert.ok(preview.conflicts.some(c=>c.kind==='entry'&&c.key===base+' / alpha-mini'))
 const keep=await target.call('backupApply',{text})
 assert.equal(keep.skipped.connections,1)
 assert.equal(keep.skipped.entries,1)
 assert.deepEqual(target.rows('model_entries'),[oldEntry])
 const decisions={['connection:'+base]:'overwrite'}
 const entryKeep=await target.call('backupApply',{text,decisions})
 assert.equal(entryKeep.skipped.entries,1)
 assert.deepEqual(target.rows('model_entries'),[oldEntry])
 decisions['entry:'+base+' / alpha-mini']='overwrite'
 const overwritten=await target.call('backupApply',{text,decisions})
 assert.equal(overwritten.updated.connections,1)
 assert.equal(overwritten.updated.entries,1)
 const connection=target.rows('model_connections')[0],entry=target.rows('model_entries')[0]
 assert.equal(connection.id,oldConnection.id)
 assert.equal(connection.secret,oldConnection.secret)
 assert.equal(connection.status,'active')
 assert.equal(connection.label,'imported')
 assert.equal(entry.id,oldEntry.id)
 assert.equal(entry.quality,0.123)
 assert.equal(entry.cost,0.987)
 assert.equal(entry.source,'manual')
 assert.equal(entry.enabled,0)
})

test('corrupt and future packages fail preview and apply before any backup or database write',async t=>{
 const f=fixture(t);await seed(f)
 const before=await exported(f)
 for(const text of ['', '{',pack({},[],{schemaVersion:5}),JSON.stringify({...buildBackup({data:{}}),version:2})]){
   for(const op of ['backupPreview','backupApply'])await assert.rejects(f.call(op,{text}),/导出包/)
   assert.deepEqual((await exported(f)).data,before.data)
   assert.equal(existsSync(join(dirname(f.file),'backups')),false)
 }
})

test('missing project paths are reported and still imported',async t=>{
 const f=fixture(t),path=join(f.root,'missing-project')
 const text=pack({projects:[{id:17,path,name:'missing',permission:'none',current:null}]})
 assert.deepEqual((await f.call('backupPreview',{text})).missingPaths,[{path,name:'missing'}])
 const result=await f.call('backupApply',{text})
 assert.deepEqual(result.missingPaths,[{path,name:'missing'}])
 assert.equal(f.rows('projects')[0].id,17)
})

test('invalid transfer shapes and traversal paths fail before files, rows or snapshots are written',async t=>{
 const f=fixture(t),data={projects:[{id:1,path:f.projectPath,name:'incoming',permission:'full'}]}
 for(const path of ['notes/other/a.md','notes/Pharness','memory/other/a.md','memory/10_user/nested/a.md','memory/00_protocol/a.txt']){
   await assert.rejects(f.call('backupApply',{text:pack(data,[{path,content:'bad'}])}),{message:'导出包文件路径无效'})
   assert.deepEqual(f.rows('projects'),[])
   assert.equal(existsSync(join(dirname(f.file),'backups')),false)
 }
 const raw=buildBackup({data})
 raw.files=[{path:'notes/Pharness/../outside.md',content:'bad',encoding:'utf8'}]
 for(const op of ['backupPreview','backupApply'])await assert.rejects(f.call(op,{text:JSON.stringify(raw)}),/导出包文件路径无效/)
 assert.deepEqual(readdirSync(f.notes),[])
})

test('pre-import snapshots contain the old rows and use distinct names without replacing an existing file',async t=>{
 const f=fixture(t);await seed(f)
 await f.call('modelConnect',{endpoint:'https://example.org/v1',key:KEY})
 const before=await exported(f),paths=[]
 for(let i=0;i<3;i++){
   const result=await f.call('backupApply',{text:pack()})
   assert.match(result.preImportBackup,/pre-import-\d{8}-\d{6}(?:-\d+)?\.json$/)
   paths.push(result.preImportBackup)
   const pkg=parseBackup(readFileSync(result.preImportBackup,'utf8'))
   assert.deepEqual(pkg.data.projects,before.data.projects)
   assert.deepEqual(pkg.data.chats,before.data.chats)
   assert.equal(pkg.data.model_connections[0].secret,'')
   assert.equal(readFileSync(result.preImportBackup,'utf8').includes(KEY),false)
 }
 assert.equal(new Set(paths).size,3)
})

test('empty import preserves bot IDs, clears missing optional references and replaces only portable settings',async t=>{
 const source=fixture(t),target=fixture(t),ids=await seed(source)
 target.sql(db=>{
   db.exec("INSERT INTO prefs(id,permission,lang) VALUES(1,'full','en')")
   db.exec("INSERT INTO desktop_profile VALUES('local-only','old',1)")
 })
 const channelRef=await source.secrets.seal('channel value')
 const notifyValue=JSON.stringify({url:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private',secret:''})
 const notifyRef=await source.secrets.seal(notifyValue)
 assert.notEqual(channelRef,'channel value');assert.equal(await source.secrets.open(channelRef),'channel value')
 assert.notEqual(notifyRef,notifyValue);assert.equal(await source.secrets.open(notifyRef),notifyValue)
 source.sql(db=>{
  db.prepare('INSERT INTO bot_channels(id,bot,kind,name,secret,enabled,created) VALUES(?,?,?,?,?,?,?)').run(41,ids.chat,'in_app','channel',channelRef,0,1)
  db.prepare('INSERT INTO bot_config(bot,name,created,notify,notify_secret) VALUES(?,?,?,?,?)').run(ids.chat,'bot',1,JSON.stringify({provider:'wecom',name:'IM',enabled:true}),notifyRef)
 })
 const backup=parseBackup((await source.call('backupExport',{includeKeys:true})).text)
 backup.data.chats[0].kind='bot'
 backup.data.prefs[0].future_column='ignored'
 backup.data.tasks[0].chat=9999
 backup.data.chat_summaries[0].source=9999
 backup.data.desktop_audit[0].chat=9999
 backup.data.bot_schedules=[{id:40,bot:ids.chat,rule:'every 1h',created:1}]
 backup.data.bot_runs=[{id:42,bot:ids.chat,schedule:40,kind:'manual',status:'done',started:1},
   {id:43,bot:ids.chat,schedule:9999,kind:'manual',status:'done',started:1}]
 backup.data.messages.push({id:999,chat:9999,role:'user',body:'orphan',created:1})
 backup.data.pending_jobs=[{message:1,owner_pid:123}]
 const result=await target.call('backupApply',{text:JSON.stringify(backup)})
 assert.equal(result.remapped,false)
 assert.equal(result.skipped.messages,1)
 assert.equal(target.rows('bot_config')[0].bot,ids.chat)
 assert.equal(target.rows('bot_schedules')[0].id,40)
 assert.equal(target.rows('bot_channels')[0].id,41)
 assert.notEqual(target.rows('bot_channels')[0].secret,'channel value')
 assert.equal(await target.secrets.open(target.rows('bot_channels')[0].secret),'channel value')
 assert.notEqual(target.rows('bot_config')[0].notify_secret,notifyValue)
 assert.equal(await target.secrets.open(target.rows('bot_config')[0].notify_secret),notifyValue)
 assert.equal(target.rows('bot_runs')[0].id,42)
 assert.equal(target.rows('bot_runs')[0].schedule,40)
 assert.equal(target.rows('bot_runs')[1].schedule,null)
 assert.equal(target.rows('tasks')[0].chat,null)
 assert.equal(target.rows('chat_summaries')[0].source,null)
 assert.equal(target.rows('desktop_audit')[0].chat,null)
 assert.deepEqual(target.rows('pending_jobs'),[])
 assert.deepEqual(target.rows('desktop_profile'),backup.data.desktop_profile)
 assert.equal(target.rows('prefs')[0].permission,'none')
 assert.deepEqual(target.sql(db=>db.prepare('PRAGMA foreign_key_check').all()),[])
})

test('v0.19 both bot secret references round trip only with includeKeys and preserve enabled flags',async t=>{
 const source=fixture(t),bot=(await source.call('botCreate',{name:'Secrets'})).id
 const channelValue='portable-channel-key',notifyValue=JSON.stringify({url:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private',secret:''})
 const channelRef=await source.secrets.seal(channelValue),notifyRef=await source.secrets.seal(notifyValue)
 assert.notEqual(channelRef,channelValue);assert.equal(await source.secrets.open(channelRef),channelValue)
 assert.notEqual(notifyRef,notifyValue);assert.equal(await source.secrets.open(notifyRef),notifyValue)
 source.sql(db=>{
  db.prepare('INSERT INTO bot_channels(bot,kind,name,secret,enabled,created) VALUES(?,?,?,?,?,?)').run(bot,'telegram','Channel',channelRef,0,1)
  db.prepare('UPDATE bot_config SET notify=?,notify_secret=? WHERE bot=?').run(JSON.stringify({provider:'wecom',name:'Hook',enabled:true}),notifyRef,bot)
 })
 for(const includeKeys of [true,false]){
  const target=fixture(t),{text}=await source.call('backupExport',{includeKeys}),pkg=parseBackup(text)
  assert.equal(pkg.data.bot_channels[0].secret,includeKeys?channelValue:'')
  assert.equal(pkg.data.bot_config[0].notify_secret,includeKeys?notifyValue:'')
  await target.call('backupApply',{text})
  const channel=target.rows('bot_channels')[0],config=target.rows('bot_config')[0]
  assert.equal(channel.enabled,0);assert.equal(JSON.parse(config.notify).enabled,true)
  if(includeKeys){
   assert.notEqual(channel.secret,channelValue);assert.equal(await target.secrets.open(channel.secret),channelValue)
   assert.notEqual(config.notify_secret,notifyValue);assert.equal(await target.secrets.open(config.notify_secret),notifyValue)
  }else{assert.equal(channel.secret,'');assert.equal(config.notify_secret,'')}
 }
})

test('v0.19 unreadable bot secrets are cleared on export without disabling metadata',async t=>{
 const source=fixture(t,{secrets:{...memoryBox(),open:async()=>{throw Error('unreadable private detail')}}})
 const bot=(await source.call('botCreate',{name:'Unreadable'})).id
 source.sql(db=>{
  db.prepare('INSERT INTO bot_channels(bot,kind,name,secret,enabled,created) VALUES(?,?,?,?,?,?)').run(bot,'telegram','Channel','bad-ref',1,1)
  db.prepare('UPDATE bot_config SET notify=?,notify_secret=? WHERE bot=?').run(JSON.stringify({provider:'wecom',name:'IM',enabled:true}),'bad-ref',bot)
 })
 for(const includeKeys of [true,false]){
  const {text}=await source.call('backupExport',{includeKeys}),pkg=parseBackup(text)
  assert.equal(pkg.data.bot_channels[0].secret,'');assert.equal(pkg.data.bot_channels[0].enabled,1)
  assert.equal(pkg.data.bot_config[0].notify_secret,'');assert.equal(JSON.parse(pkg.data.bot_config[0].notify).enabled,true)
  assert.ok(!text.includes('unreadable private detail'))
 }
})

test('a failed individual file does not prevent later files or database records from importing',async t=>{
 const f=fixture(t)
 mkdirSync(join(f.notes,'Pharness','directory.md'),{recursive:true})
 const result=await f.call('backupApply',{text:pack({projects:[{id:1,path:f.projectPath,name:'incoming',permission:'none'}]},[
   {path:'notes/Pharness/directory.md',content:'cannot replace directory'},
   {path:'notes/Pharness/directory.md/child.md',content:'valid child'},
   {path:'notes/Pharness/last.md',content:'valid last file'},
 ])})
 assert.deepEqual(result.files,{written:2,overwritten:0,skipped:1})
 assert.equal(result.warnings.length,1)
 assert.equal(f.rows('projects').length,1)
 assert.equal(readFileSync(join(f.notes,'Pharness','last.md'),'utf8'),'valid last file')
})

test('database errors roll the whole merge back and no imported files are written',async t=>{
 const f=fixture(t),data={projects:[{id:8,path:f.projectPath,name:'valid',permission:'ask'}],
   chats:[{id:9,project:8,title:'valid',kind:'bot',updated:1}],
   messages:[{id:10,chat:9,role:'pending',body:'local-agent',created:1}],
   bot_config:[{bot:9,name:'valid',created:1}],
   bot_runs:[{id:11,bot:9,item:12,kind:'manual',status:'running',started:1}],
   bot_items:[{id:12,bot:9,title:null,status:'working',created:1,updated:1}]}
 await assert.rejects(f.call('backupApply',{text:pack(data,[{path:'notes/Pharness/a.md',content:'not written'}])}))
 for(const table of ['projects','chats','messages','bot_config','bot_runs','bot_items','pending_jobs'])assert.deepEqual(f.rows(table),[],table)
 assert.equal(existsSync(join(f.notes,'Pharness','a.md')),false)
 assert.equal(readdirSync(join(dirname(f.file),'backups')).length,1)
})

test('failure to create the pre-import snapshot prevents database changes',async t=>{
 const f=fixture(t)
 put(join(dirname(f.file),'backups'),'blocked by a file')
 await assert.rejects(f.call('backupApply',{text:pack({projects:[{id:1,path:f.projectPath,name:'incoming',permission:'ask'}]})}),{message:'无法创建导入前备份'})
 assert.deepEqual(f.rows('projects'),[])
})

test('unavailable bindings use existing local fallback folders or warn and skip',async t=>{
 const f=fixture(t)
 f.sql(db=>db.exec('DELETE FROM kb_vault; DELETE FROM ph_memory;'))
 const files=[{path:'notes/Pharness/a.md',content:'note'},{path:'memory/30_tasks/active/a.md',content:'task'}]
 const text=pack({},files)
 const skipped=await f.call('backupApply',{text})
 assert.equal(skipped.files.skipped,2)
 assert.equal(skipped.warnings.length,2)
 for(const warning of skipped.warnings){assert.ok(warning.length<=300);assert.equal(warning.includes(f.root),false)}
 const dataDir=dirname(f.file)
 mkdirSync(join(dataDir,'notes'));mkdirSync(join(dataDir,'memory'))
 const written=await f.call('backupApply',{text})
 assert.equal(written.files.written,2)
 assert.deepEqual(written.warnings,[])
 assert.equal(readFileSync(join(dataDir,'memory','30_tasks','active','a.md'),'utf8'),'task')
 assert.deepEqual(f.rows('kb_vault'),[])
})

test('symlink directories are excluded from export and rejected per file on import',async t=>{
 const f=fixture(t),outside=join(f.root,'outside')
 mkdirSync(outside)
 put(join(outside,'external.md'),'untouched')
 mkdirSync(join(f.notes,'Pharness'))
 symlinkSync(outside,join(f.notes,'Pharness','linked'),process.platform==='win32'?'junction':'dir')
 symlinkSync(outside,join(f.memory,'10_user','linked'),process.platform==='win32'?'junction':'dir')
 const backup=await exported(f)
 assert.deepEqual(backup.files,[])
 const result=await f.call('backupApply',{text:pack({},[
   {path:'notes/Pharness/linked/external.md',content:'attack'},
   {path:'notes/Pharness/safe.md',content:'safe'},
 ]),decisions:{'file:notes/Pharness/linked/external.md':'overwrite'}})
 assert.deepEqual(result.files,{written:1,overwritten:0,skipped:1})
 assert.equal(result.warnings.length,1)
 assert.equal(readFileSync(join(outside,'external.md'),'utf8'),'untouched')
})

test('store export tolerates absent optional tables and backupRoots returns empty bindings',t=>{
 const root=mkdtempSync(join(TMP_BASE,'ph-transfer-store-')),store=openStore(join(root,'db.sqlite'))
 t.after(()=>{store.close();rmSync(root,{recursive:true,force:true})})
 assert.deepEqual(store.backupRoots(),{notes:'',memory:''})
 const data=store.exportTables()
 assert.deepEqual(Object.keys(data),BACKUP_TABLES)
 assert.deepEqual(data.kb_items,[])
 assert.deepEqual(data.kb_vault,[])
})

test('export limits reject an oversized file and too many files without writing backups',async t=>{
 const f=fixture(t),path=join(f.notes,'Pharness','big.txt')
 put(path,Buffer.alloc(BACKUP_FILE_MAX_BYTES+1))
 await assert.rejects(f.call('backupExport'),{message:'导出文件过大'})
 rmSync(path)
 for(let i=0;i<=BACKUP_MAX_FILES;i++)writeFileSync(join(dirname(path),i+'.md'),'')
 await assert.rejects(f.call('backupExport'),{message:'导出文件过多'})
 assert.equal(existsSync(join(dirname(f.file),'backups')),false)
})

test('serve serializes all three backup operations on the same lane',async()=>{
 const calls=[],answers=[]
 let release
 const gate=new Promise(done=>{release=done})
 const api={async handle(a){calls.push(a.op);if(a.op==='backupExport')await gate;return a.op},close(){}}
 const input=Readable.from(['backupExport','backupPreview','backupApply'].map((op,id)=>JSON.stringify({id,msg:{op}})+'\n'))
 const output=new Writable({write(chunk,encoding,done){answers.push(JSON.parse(chunk));done()}})
 const running=serve(api,input,output)
 await new Promise(done=>setImmediate(done))
 assert.deepEqual(calls,['backupExport'])
 release();await running
 assert.deepEqual(calls,['backupExport','backupPreview','backupApply'])
 assert.equal(answers.length,3)
})

test('backup includes both model windows and overwrites them only with newer included data',async t=>{
 const source=fixture(t,{fetch:async()=>Response.json({data:[{id:'alpha-mini',context_window:384000}]})})
 const target=fixture(t)
 await source.call('modelConnect',{endpoint:'https://example.org/v1',key:KEY})
 source.sql(db=>db.prepare('UPDATE model_entries SET learned_window=?').run(22222))
 const {text}=await source.call('backupExport')
 const pkg=parseBackup(text),row=pkg.data.model_entries[0]
 assert.deepEqual([row.context_window,row.learned_window],[384000,22222])
 await target.call('backupApply',{text})
 assert.deepEqual(target.rows('model_entries').map(m=>[m.context_window,m.learned_window]),[[384000,22222]])
 const decisions={'connection:https://example.org/v1':'overwrite','entry:https://example.org/v1 / alpha-mini':'overwrite'}
 row.context_window=512000
 row.learned_window=33333
 await target.call('backupApply',{text:JSON.stringify(pkg),decisions})
 assert.deepEqual(target.rows('model_entries').map(m=>[m.context_window,m.learned_window]),[[512000,33333]])
 delete row.context_window
 delete row.learned_window
 await target.call('backupApply',{text:JSON.stringify(pkg),decisions})
 assert.deepEqual(target.rows('model_entries').map(m=>[m.context_window,m.learned_window]),[[512000,33333]])
})
