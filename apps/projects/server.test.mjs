// 网页版：和应用、命令行连同一个后台，功能一样；只在本机，凭一次性打开链接登录。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {request} from 'node:http'
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {memoryBox,openStore} from './store.mjs'
import {connect,startDaemon} from './daemon.mjs'
import {createWeb,PAGES} from './web.mjs'
import {createChanges} from './changes.mjs'

const quiet={secrets:memoryBox(),members:()=>({}),discover:async()=>({agents:[]}),noFetch:true,searchProvider:null,botAuto:false,permanentAuto:false,browserAct:null}
function folder(t){const dir=mkdtempSync(join(process.env.PH_TEST_TMP||realpathSync.native(tmpdir()),'pharness-web-')),stops=[];t.after(async()=>{for(const f of stops.reverse())await f();rmSync(dir,{recursive:true,force:true,maxRetries:20,retryDelay:100})});return {dir,db:join(dir,'p.sqlite'),stops}}
const hit=(port,path,{method='GET',headers={},body}={})=>new Promise((ok,no)=>{const q=request({host:'127.0.0.1',port,path,method,headers,agent:false},async r=>{const parts=[];for await(const x of r)parts.push(x);ok({status:r.statusCode,headers:r.headers,body:Buffer.concat(parts)})});q.on('error',no);q.end(body)})
/** 像浏览器那样用打开链接登录，返回能发请求的函数。 */
async function visit(link){
 const url=new URL(link),port=Number(url.port),base={origin:url.origin,'content-type':'application/json'}
 const signed=await hit(port,'/login',{method:'POST',headers:base,body:JSON.stringify({ticket:url.hash.slice(3)})}),token=JSON.parse(signed.body).result
 return {port,base,token,signed:JSON.parse(signed.body),raw:msg=>hit(port,'/api',{method:'POST',headers:{...base,authorization:'Bearer '+token},body:JSON.stringify(msg)}),async call(msg){return JSON.parse((await this.raw(msg)).body)}}
}

test('页面：固定清单、响应头、只认本机地址；清单和目录里的文件一致',async t=>{
 const {db,stops}=folder(t),d=await startDaemon({db,options:quiet});stops.push(d.stop)
 for(const name of PAGES){
  const r=await hit(d.port,name==='index.html'?'/':'/'+name)
  assert.equal(r.status,200,name);assert.deepEqual(r.body,readFileSync(new URL('./public/'+name,import.meta.url)))
  assert.match(r.headers['content-security-policy'],/default-src 'self'.*frame-ancestors 'none'/)
  assert.equal(r.headers['cache-control'],'no-store');assert.equal(r.headers['x-content-type-options'],'nosniff')
 }
 const files=readdirSync(new URL('./public/',import.meta.url),{recursive:true,withFileTypes:true}).filter(x=>x.isFile()).map(x=>(x.parentPath.replace(/\\/g,'/').endsWith('/avatars')?'avatars/':'')+x.name)
 assert.deepEqual([...PAGES].sort(),files.sort())
 for(const path of ['/index.html','/../service.mjs','/service.mjs','/constructor','/app.js?x=1','/avatars/bot-7.svg','/avatars/../../service.mjs','/daemon.json','/web.json'])assert.equal((await hit(d.port,path)).status,403,path)
 assert.equal((await hit(d.port,'/',{headers:{host:'example.org'}})).status,403)
 const moved=await hit(d.port,'/',{headers:{host:'localhost:'+d.port}});assert.equal(moved.status,302);assert.equal(moved.headers.location,'http://127.0.0.1:'+d.port+'/')
})

test('登录：没登录、口令不对、用过的、别的网站来的都进不去',async t=>{
 const {db,dir,stops}=folder(t),d=await startDaemon({db,options:quiet});stops.push(d.stop)
 const link=d.link(),web=await visit(link);assert.ok((await web.call({op:'state',scope:'standalone'})).result)
 assert.ok((await visit(link)).signed.error,'链接只能用一次')
 const post=(headers,path='/api',body='{"op":"state"}')=>hit(d.port,path,{method:'POST',headers,body}),good={...web.base,authorization:'Bearer '+web.token}
 for(const headers of [web.base,{...web.base,authorization:'Bearer x'},{...web.base,authorization:'Bearer '+d.token}]){const r=await post(headers);assert.equal(r.status,401);assert.equal(JSON.parse(r.body).code,'web_login')}
 for(const bad of [{origin:'http://example.org'},{origin:'null'},{'content-type':'text/plain'},{host:'example.org'}])assert.equal((await post({...good,...bad})).status,403,JSON.stringify(bad))
 const {origin,...noOrigin}=good;assert.equal((await post(noOrigin)).status,403)
 // 网页的登录不能拿去当命令行的令牌用。
 assert.equal((await post({authorization:'Bearer '+web.token},'/rpc')).status,403)
 for(const body of ['{','null','{"x":1}'])assert.ok(JSON.parse((await post(good,'/api',body)).body).error)
 assert.equal(readFileSync(join(dir,'web.json'),'utf8').includes(web.token),false,'磁盘上只有摘要')
})

test('口令两分钟过期，登录三十天不用就失效；重开后登录和地址都还在',async t=>{
 const {dir,db,stops}=folder(t);let clock=1e12
 const web=createWeb({dir,run:async()=>'1',explain:e=>({error:e.message}),now:()=>clock});web.listening(9)
 const call=(w,url,headers,body)=>new Promise(ok=>{const res={setHeader(){},writeHead(s){this.status=s;return this},write(){},end(x){ok({status:this.status??200,body:x})}};w.handle({method:'POST',url,headers:{host:'127.0.0.1:9',origin:'http://127.0.0.1:9','content-type':'application/json',...headers},resume(){},setEncoding(){},async *[Symbol.asyncIterator](){yield body}},res)})
 const old=web.link().split('#k=')[1];clock+=2*60_000+1;assert.match((await call(web,'/login',{},JSON.stringify({ticket:old}))).body,/过期/)
 const token=JSON.parse((await call(web,'/login',{},JSON.stringify({ticket:web.link().split('#k=')[1]}))).body).result,auth={authorization:'Bearer '+token}
 clock+=20*86400_000;assert.equal((await call(web,'/api',auth,'{"op":"x"}')).status,200)
 const again=createWeb({dir,run:async()=>'1',explain:e=>({error:e.message}),now:()=>clock});assert.deepEqual(again.ports,[9])
 clock+=20*86400_000;assert.equal((await call(again,'/api',auth,'{"op":"x"}')).status,200,'一直在用就一直有效')
 clock+=31*86400_000;assert.equal((await call(again,'/api',auth,'{"op":"x"}')).status,401)
 rmSync(join(dir,'web.json'))
 const first=await startDaemon({db,options:quiet}),seen=await visit(first.link());await first.stop()
 const next=await startDaemon({db,options:quiet});stops.push(next.stop);assert.equal(next.port,first.port);assert.ok((await seen.call({op:'state'})).result)
})

test('换过端口：早先打开的页面用旧地址照样能用',async t=>{
 const {db,stops}=folder(t),one=await startDaemon({db,options:quiet}),tab=await visit(one.link());await one.stop()
 const two=await startDaemon({db,options:quiet,port:0});stops.push(two.stop);assert.notEqual(two.port,tab.port)
 assert.ok((await tab.call({op:'state'})).result,'旧页面自己接上');assert.equal((await hit(tab.port,'/')).status,200)
 assert.equal((await hit(tab.port,'/api',{method:'POST',headers:{...tab.base,origin:'http://127.0.0.1:'+two.port,authorization:'Bearer '+tab.token},body:'{"op":"state"}'})).status,403,'两个地址各认各的来源')
 assert.equal(new URL(two.link()).port,String(two.port))
})

test('功能和应用一样全：模型、Bot、授权、工作台、连接器、备份都能用',async t=>{
 const {db,dir,stops}=folder(t),d=await startDaemon({db,options:quiet});stops.push(d.stop);const web=await visit(d.link()),site=join(dir,'site');mkdirSync(site)
 const ok=async msg=>{const r=await web.call(msg);assert.equal(r.error,undefined,msg.op+' '+r.error);return r.result}
 const project=(await ok({op:'add',path:site}))??1,chat=await ok({op:'newStandalone'})
 assert.ok(Array.isArray((await ok({op:'modelInfo'})).models))
 await ok({op:'botCreate',name:'晨报'});const {bots}=await ok({op:'botState'});assert.equal(bots.length,1);await ok({op:'botPause',id:bots[0].id,paused:true})
 await ok({op:'setPermission',permission:'ask'});await ok({op:'draft',chat,text:'网页草稿'});await ok({op:'backupExport'});await ok({op:'mcpServers'});await ok({op:'companionState'})
 const p=(await ok({op:'state',scope:'project'})).projects[0].id;assert.ok(p)
 const made=await ok({op:'wbCreate',project:p,path:'a.txt',kind:'file'});assert.notEqual(made?.ok,false,JSON.stringify(made))
 const u=await ok({op:'hostUsage'});assert.ok(u.host&&u.memory>1e6)
 const commands=await ok({op:'commandList'});assert.ok(JSON.stringify(commands).includes('"web"'))
})

test('同一个后台：命令行改的，网页立刻看到；网页改的，命令行也看到',async t=>{
 const {db,stops}=folder(t),d=await startDaemon({db,options:quiet});stops.push(d.stop);const web=await visit(d.link()),cli=await connect(db)
 const {at}=(await web.call({op:'changes'})).result,waiting=web.call({op:'changes',since:at}),t0=Date.now()
 const chat=await cli.handle({op:'newStandalone'});const next=(await waiting).result;assert.notEqual(next.at,at);assert.ok(Date.now()-t0<5000)
 assert.ok((await web.call({op:'state',scope:'standalone'})).result.chats.some(x=>x.id===chat))
 await web.call({op:'rename',chat,title:'网页起的名字'});assert.equal((await cli.handle({op:'state',scope:'standalone'})).chats.find(x=>x.id===chat).title,'网页起的名字')
 const linked=await cli.handle({op:'webLink',open:false});assert.equal(linked.address,'http://127.0.0.1:'+d.port);assert.ok((await visit(linked.url)).token)
})

test('变化提醒：没有变化就等着，关掉时放行，内存库不出错',async t=>{
 const {db,stops}=folder(t),store=openStore(db),feed=createChanges(db,{every:30,hold:200});stops.push(()=>{feed.close();store.close()})
 const {at}=await feed.wait();const t0=Date.now();assert.equal((await feed.wait(at)).at,at);assert.ok(Date.now()-t0>=150,'没有变化时等到时间到')
 store.call({op:'state'});assert.equal((await feed.wait(at)).at,at,'只读不算变化')
 store.call({op:'newStandalone'});const b=(await feed.wait(at)).at;assert.notEqual(b,at)
 const long=createChanges(db,{hold:60000}),x=(await long.wait()).at,pending=long.wait(x);long.close();assert.equal((await pending).at,x)
 const mem=createChanges(':memory:',{hold:20});assert.ok((await mem.wait((await mem.wait()).at)).at);mem.close()
})

test('npm start：没有后台就自己开一个并给出打开链接，已有后台就用现成的',{timeout:60000},async t=>{
 const {db,stops}=folder(t),run=()=>{const c=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],{env:{...process.env,PORT:'0',PHARNESS_DB:db},stdio:['ignore','pipe','inherit']});stops.push(async()=>{if(c.exitCode===null&&c.signalCode===null){const end=once(c,'exit');c.kill();await end}});return c}
 const one=run(),link=String((await once(one.stdout,'data'))[0]).trim(),web=await visit(link);assert.ok((await web.call({op:'state'})).result)
 const two=run(),second=String((await once(two.stdout,'data'))[0]).trim();assert.equal(new URL(second).port,new URL(link).port);await once(two,'exit');assert.ok((await visit(second)).token)
 assert.ok(existsSync(join(db,'..','daemon.json')))
})

test('v0.21 M1b HTTP cached items and runs preserve envelopes and observe external writes and deletion',async t=>{
 const {db,stops}=folder(t),store=openStore(db),bot=store.bots.create({name:'First'}).id,other=store.bots.create({name:'Other'}).id
 const {id:item}=store.bots.createItem({bot,title:'Before'}),d=await startDaemon({db,options:quiet});stops.push(()=>store.close(),d.stop)
 const web=await visit(d.link()),{id:run}=store.bots.startRun({bot,kind:'manual',started:1})
 const send=async body=>{const r=await web.raw(body);assert.equal(r.status,200);assert.equal(r.headers['cache-control'],'no-store');return String(r.body)},read=async(op,args={})=>JSON.parse(await send({op,bot,...args}))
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
