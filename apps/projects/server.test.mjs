import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {request} from 'node:http'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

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
 for(const path of ['/index.html','/../server.mjs','/constructor','/app.js?x=1','/avatars/bot-7.svg','/avatars/../server.mjs'])assert.equal((await send('GET',path)).status,403,path)
 assert.equal((await send('GET','/',{host:'example.org'})).status,403)
 const good={origin,host,'content-type':'application/json'},state='{"op":"state"}'
 assert.ok(JSON.parse((await send('POST','/api',good,state)).body).result.projects.length)
 for(const bad of [{origin:'http://example.org'},{'content-type':'text/plain'},{host:'example.org'}])
   assert.equal((await send('POST','/api',{...good,...bad},state)).status,403)
 for(const op of ['ask','kbSuggest','kbPoll','modelInfo','modelConnect'])
   assert.equal(JSON.parse((await send('POST','/api',good,JSON.stringify({op}))).body).error,'调用本机助手请使用桌面版')
 // Bot 2.0：会运行 Bot、读写目录或修改 Bot 的命令在浏览器版一律拒绝；只读命令保留。
 for(const op of ['botCreate','botUpdate','botDelete','botPause','botScheduleAdd','botScheduleUpdate','botScheduleRemove','botRunNow','botTask','botRetry','botRunReview','botMemoryAppend','botMemoryHistory','botMemoryRestore','botCheckNow','botProposalStart','botProposalDismiss','botTick'])
   assert.equal(JSON.parse((await send('POST','/api',good,JSON.stringify({op,bot:1,id:1,run:1,brief:'x',text:'x',name:'x',at:1,schedule:1}))).body).error,'调用本机助手请使用桌面版',op)
 const botState=JSON.parse((await send('POST','/api',good,'{"op":"botState"}')).body)
 assert.deepEqual(botState.result.bots,[])
 assert.ok(Number.isSafeInteger(botState.result.version))
 assert.deepEqual(JSON.parse((await send('POST','/api',good,'{"op":"botState"}')).body),botState)
 assert.equal(JSON.parse((await send('POST','/api',good,'{"op":"botDetail","bot":1}')).body).error,'Bot 不存在')
 assert.deepEqual(JSON.parse((await send('POST','/api',good,'{"op":"botRuns","bot":1}')).body),{result:{runs:[]}})
 assert.equal(JSON.parse((await send('POST','/api',good,'{"op":"botRun","id":1}')).body).error,'运行记录不存在')
 // 拦截依赖显式清单，不是前缀匹配。
 for(const op of ['botItemCreate','botItemUpdate','botItemRun','botItemAnswer','botItemAccept','botItemClose','botItemReopen','botItemPause','botRulesUpdate','botLessonAccept','botLessonDismiss','botWatch','botWatchDismiss','botNotifySave','botNotifyRemove','botNotifyTest','botNotifySend','botTemplatesUpdate'])
   assert.equal(JSON.parse((await send('POST','/api',good,JSON.stringify({op,bot:1,id:1}))).body).error,'调用本机助手请使用桌面版',op)
 for(const op of ['botItems','botItem','botDetail','botEvents','botItemCreateX','botWatchExtra','botNotifySaveX','botTemplatesUpdateX','botReport'])
   assert.notEqual(JSON.parse((await send('POST','/api',good,JSON.stringify({op,bot:1,id:1}))).body).error,'调用本机助手请使用桌面版',op)
 assert.notEqual(JSON.parse((await send('POST','/api',good,'{"op":"botStateExtra"}')).body).error,'调用本机助手请使用桌面版')
})

test('The browser server never starts the Bot scheduler and requires the evidence module at startup',()=>{
 const source=readFileSync(new URL('./server.mjs',import.meta.url),'utf8')
 assert.match(source,/service\(initial,process\.env\.PHARNESS_TEST_DB\|\|undefined,\{botAuto:false\}\)/)
 assert.match(source,/for\(const name of \[[^\]]*'evidence\.mjs'[^\]]*\]\)readFileSync/)
 assert.doesNotMatch(source,/\['\/evidence\.mjs'/,'backend modules are never served as pages')
})
