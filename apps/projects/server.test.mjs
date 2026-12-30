import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {request} from 'node:http'
import {readFileSync,mkdtempSync,rmSync,realpathSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from './store.mjs'

test('The browser server keeps its pages, headers and request checks',async t=>{
 const child=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],
   {env:{...process.env,PORT:'0',PHARNESS_TEST_DB:':memory:'},stdio:['ignore','pipe','inherit']})
 t.after(()=>child.kill())
 const [first]=await once(child.stdout,'data'),origin=String(first).trim(),host=new URL(origin).host
 const send=(method,path,headers={},body)=>new Promise((done,fail)=>{
   const req=request(origin,{method,path,headers},async res=>{
     const parts=[];for await(const part of res)parts.push(part)
     done({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)})
   })
   req.on('error',fail);req.end(body)
 })
 for(const [path,name,type] of [['/','index.html','text/html'],['/style.css','style.css','text/css'],['/app.js','app.js','text/javascript'],['/knowledge.js','knowledge.js','text/javascript'],['/i18n.js','i18n.js','text/javascript'],['/backend-en.js','backend-en.js','text/javascript'],...[1,2,3,4,5,6].map(n=>['/avatars/bot-'+n+'.svg','avatars/bot-'+n+'.svg','image/svg+xml'])]){
   const page=await send('GET',path)
   assert.equal(page.status,200)
   assert.equal(page.headers['content-type'],type+'; charset=utf-8')
   assert.match(page.headers['content-security-policy'],/default-src 'self'.*frame-ancestors 'none'/)
   assert.equal(page.headers['cache-control'],'no-store')
   assert.equal(page.headers['x-content-type-options'],'nosniff')
   assert.deepEqual(page.body,readFileSync(new URL('./public/'+name,import.meta.url)))
 }
 for(const path of ['/index.html','/../server.mjs','/constructor','/app.js?x=1','/avatars/bot-7.svg','/avatars/../server.mjs','/classify.mjs','/quota.mjs','/dispatch.mjs','/neutral.mjs','/route.mjs'])assert.equal((await send('GET',path)).status,403,path)
 assert.equal((await send('GET','/',{host:'example.org'})).status,403)
 const good={origin,host,'content-type':'application/json'},state='{"op":"state"}'
 assert.ok(JSON.parse((await send('POST','/api',good,state)).body).result.projects.length)
 for(const bad of [{origin:'http://example.org'},{'content-type':'text/plain'},{host:'example.org'}])
   assert.equal((await send('POST','/api',{...good,...bad},state)).status,403)
 for(const op of ['ask','groupStart','groupTurn','permissionGet','permissionGrant','permissionRevoke','permissionClear','kbSuggest','kbPoll','modelInfo','modelConnect','quotaRetry','dispatchApprove','dispatchDeny','dispatchResume','dispatchRun','crewPlan','crewApprove','crewStop','stopTurn','webDecision','webSignIn','editsDiff','editsReview','editsApply','editsUndo','editsDiscard','crewRetry','crewDiff','crewMerge','crewUndo','crewDiscard','crewAccept','crewAnswer'])
   assert.equal(JSON.parse((await send('POST','/api',good,JSON.stringify({op}))).body).error,'调用本机助手请使用桌面版')
 // Bot 2.0：会运行 Bot、读写目录或修改 Bot 的命令在浏览器版一律拒绝；只读命令保留。
 for(const op of ['botCreate','botUpdate','botDelete','botPause','botScheduleAdd','botScheduleUpdate','botScheduleRemove','botRunNow','botTask','botRetry','botRunReview','botMemoryAppend','botMemoryHistory','botMemoryRestore','botCheckNow','botProposalStart','botProposalDismiss','botTick'])
   assert.equal(JSON.parse((await send('POST','/api',good,JSON.stringify({op,bot:1,id:1,run:1,brief:'x',text:'x',name:'x',at:1,schedule:1}))).body).error,'调用本机助手请使用桌面版',op)
 const botState=JSON.parse((await send('POST','/api',good,'{"op":"botState"}')).body)
 const seats=JSON.parse((await send('POST','/api',good,'{"op":"seats"}')).body)
 assert.ok(Array.isArray(seats.result.members))
 for(const m of seats.result.members)assert.deepEqual(Object.keys(m).sort(),['access','card','id','kind','label','quota'])
 assert.deepEqual(botState.result.bots,[])
 assert.ok(Number.isSafeInteger(botState.result.version))
 assert.deepEqual(JSON.parse((await send('POST','/api',good,'{"op":"botState"}')).body),botState)
 assert.equal(JSON.parse((await send('POST','/api',good,'{"op":"botDetail","bot":1}')).body).error,'Bot 不存在')
 assert.deepEqual(JSON.parse((await send('POST','/api',good,'{"op":"botRuns","bot":1}')).body),{result:{runs:[]}})
 assert.equal(JSON.parse((await send('POST','/api',good,'{"op":"botRun","id":1}')).body).error,'运行记录不存在')
 // 拦截依赖显式清单，不是前缀匹配。
 for(const op of ['botItemCreate','botItemUpdate','botItemRun','botItemAnswer','botItemAccept','botItemClose','botItemReopen','botItemPause','botRulesUpdate','botLessonAccept','botLessonDismiss','botWatch','botWatchDismiss','botNotifySave','botNotifyRemove','botNotifyTest','botNotifySend','botTemplatesUpdate'])
   assert.equal(JSON.parse((await send('POST','/api',good,JSON.stringify({op,bot:1,id:1}))).body).error,'调用本机助手请使用桌面版',op)
 for(const op of ['botItems','botItem','botDetail','botEvents','dispatch','dispatchRunExtra','botItemCreateX','botWatchExtra','botNotifySaveX','botTemplatesUpdateX','botReport'])
   assert.notEqual(JSON.parse((await send('POST','/api',good,JSON.stringify({op,bot:1,id:1}))).body).error,'调用本机助手请使用桌面版',op)
 assert.notEqual(JSON.parse((await send('POST','/api',good,'{"op":"botStateExtra"}')).body).error,'调用本机助手请使用桌面版')
 // 长期任务与伙伴：写、推进、认领和记账在浏览器版一律拒绝，只读入口保留（真实 HTTP 请求，不是源码正则）。
 for(const op of ['permanentCreate','permanentTick','permanentPause','permanentResume','permanentStop','permanentNote','permanentMark','permanentClaim','permanentLease','permanentRelease','permanentReleaseMine','permanentRecover','permanentStep','permanentBlock','companionOpen','companionIndexAdd','companionReport','companionSeen'])
   assert.equal(JSON.parse((await send('POST','/api',good,JSON.stringify({op,job:1,chat:1,note:'x',title:'x',goal:'x',budget:20000,maxSteps:5,attended:true,pid:1,leaseMs:1000,kind:'progress',usage:{},running:1,reason:'x',body:'x',ref:'x'}))).body).error,'调用本机助手请使用桌面版',op)
 for(const op of ['permanentList','permanentGet','permanentDue','companionState','companionIndex','companionReports'])
   assert.notEqual(JSON.parse((await send('POST','/api',good,JSON.stringify({op,job:1,chat:1,query:'x',limit:5}))).body).error,'调用本机助手请使用桌面版',op)
 // 授权、备份、外部服务器与连接器：浏览器版同样拒绝。
 for(const op of ['commandDecision','backupExport','backupApply','mcpSave','mcpRemove','mcpRefresh','connectorInstall','connectOpen','connectSubmit','connectCancel','connectReopen'])
   assert.equal(JSON.parse((await send('POST','/api',good,JSON.stringify({op,chat:1,run:1,allow:true,name:'x',slug:'x',token:'x',text:'x'}))).body).error,'调用本机助手请使用桌面版',op)
 // 只读入口仍然可用：拦截依赖显式清单。
 for(const op of ['backupPreview','botRun','botReport','mcpServers','connectorList'])
   assert.notEqual(JSON.parse((await send('POST','/api',good,JSON.stringify({op,id:1,bot:1,text:'{}'}))).body).error,'调用本机助手请使用桌面版',op)
})

test('The browser server never starts the Bot or permanent scheduler and requires the evidence module at startup',()=>{
 const source=readFileSync(new URL('./server.mjs',import.meta.url),'utf8')
 assert.match(source,/service\(initial,process\.env\.PHARNESS_TEST_DB\|\|process\.env\.PHARNESS_DB\|\|undefined,\{botAuto:false,permanentAuto:false,taskAuto:false\}\)/)
 assert.match(source,/for\(const name of \[[^\]]*'evidence\.mjs'[^\]]*\]\)readFileSync/)
 assert.doesNotMatch(source,/\['\/evidence\.mjs'/,'backend modules are never served as pages')
})

test('v0.21 M1b HTTP cached items and runs preserve envelopes and observe external writes and deletion',async t=>{
 const root=mkdtempSync(join(process.env.PH_TEST_TMP||realpathSync.native(tmpdir()),'pharness-http-cache-')),file=join(root,'db.sqlite')
 const store=openStore(file),bot=store.bots.create({name:'First'}).id,other=store.bots.create({name:'Other'}).id
 const {id:item}=store.bots.createItem({bot,title:'Before'})
 const child=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],
   {env:{...process.env,PORT:'0',PHARNESS_TEST_DB:file},stdio:['ignore','pipe','inherit']})
 t.after(async()=>{const stopped=once(child,'close');child.kill();await stopped;store.close();rmSync(root,{recursive:true,force:true})})
 const [first]=await once(child.stdout,'data'),origin=String(first).trim(),host=new URL(origin).host
 const {id:run}=store.bots.startRun({bot,kind:'manual',started:1})
 const send=body=>new Promise((done,fail)=>{
   const req=request(origin,{method:'POST',path:'/api',headers:{origin,host,'content-type':'application/json'}},async res=>{
     let text='';for await(const part of res)text+=part
     assert.equal(res.statusCode,200);assert.equal(res.headers['cache-control'],'no-store');done(text)
   })
   req.on('error',fail);req.end(JSON.stringify(body))
 })
 const read=async(op,args={})=>JSON.parse(await send({op,bot,...args}))
 const items=await send({op:'botItems',bot}),runs=await send({op:'botRuns',bot,limit:1})
 assert.equal(await send({op:'botItems',bot}),items);assert.equal(await send({op:'botRuns',bot,limit:1}),runs)
 assert.equal(JSON.parse(items).result.items[0].title,'Before')
 assert.equal(JSON.parse(runs).result.runs[0].status,'running')
 assert.deepEqual(await read('botItems',{bot:other}),{result:{items:[]}})
 assert.deepEqual(await read('botRuns',{bot:other}),{result:{runs:[]}})
 store.bots.updateItem(item,{title:'After',paused:1})
 store.bots.finishRun(run,{status:'done',ended:2,summary:'Settled'})
 assert.equal((await read('botItems')).result.items[0].title,'After')
 assert.equal((await read('botItems')).result.items[0].paused,1)
 assert.equal((await read('botRuns',{limit:1})).result.runs[0].summary,'Settled')
 assert.equal((await read('botItem',{id:item})).result.item.title,'After')
 store.bots.remove(bot)
 assert.deepEqual(await read('botRuns'),{result:{runs:[]}})
 assert.deepEqual(await read('botItems'),{error:'Bot 不存在'})
})
