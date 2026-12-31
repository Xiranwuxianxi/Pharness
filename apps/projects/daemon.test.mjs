// 后台服务：只听本机、要令牌、拒绝浏览器、单实例、断线重连，以及进程被强行结束后的恢复。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,readFileSync,existsSync,statSync,utimesSync,writeFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {request} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {connect,infoPath,readInfo,spawnDaemon,startDaemon} from './daemon.mjs'
import {hostControl,loadSession,projectAt,saveSession} from './client.mjs'
import {memoryBox} from './store.mjs'

const quiet={secrets:memoryBox(),members:()=>({}),discover:async()=>({agents:[]}),noFetch:true,searchProvider:null,botAuto:false,permanentAuto:false}
function folder(t){const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-daemon-'));const stops=[];t.after(async()=>{for(const f of stops)await f();rmSync(dir,{recursive:true,force:true,maxRetries:20,retryDelay:100})});return {dir,db:join(dir,'p.sqlite'),stops}}
const post=(port,{headers={},body='{"op":"daemonStatus"}',method='POST',path='/rpc'}={})=>new Promise((ok,no)=>{const q=request({host:'127.0.0.1',port,path,method,headers},r=>{let s='';r.on('data',x=>s+=x);r.on('end',()=>ok({status:r.statusCode,body:s}))});q.on('error',no);q.end(body)})

test('鉴权：没有令牌、令牌不对、带 Origin、Host 不是本机、路径或方法不对都拒绝',async t=>{
 const {db,stops}=folder(t),d=await startDaemon({db,options:quiet});stops.push(d.stop);const auth={authorization:'Bearer '+d.token}
 assert.equal((await post(d.port,{headers:auth})).status,200)
 for(const headers of [{},{authorization:'Bearer x'},{authorization:'Bearer '+d.token+'x'},{...auth,origin:'http://127.0.0.1:'+d.port},{...auth,origin:'null'},{...auth,host:'evil.test:'+d.port}])assert.equal((await post(d.port,{headers})).status,403,JSON.stringify(headers))
 assert.equal((await post(d.port,{headers:auth,path:'/x'})).status,403);assert.equal((await post(d.port,{headers:auth,method:'GET',body:''})).status,403)
 assert.ok(JSON.parse((await post(d.port,{headers:auth,body:'{'})).body).error);assert.equal(d.api.close.length>=0,true)
 if(process.platform!=='win32')assert.equal(statSync(infoPath(db)).mode&0o077,0)
})
test('单实例：同一份数据第二个启动被拒；停止后信息文件清掉，可以再启动',async t=>{
 const {db}=folder(t),d=await startDaemon({db,options:quiet});await assert.rejects(startDaemon({db,options:quiet}),{code:'already_running'})
 const api=await connect(db);assert.equal(api.remote,true);assert.equal((await api.handle({op:'daemonStatus'})).pid,process.pid);await assert.rejects(api.handle({op:'taskGet',id:9}),{code:'not_found',safe:true})
 await d.stop();assert.equal(existsSync(infoPath(db)),false);assert.equal(await connect(db),null);await assert.rejects(api.handle({op:'state'}),{code:'host_unreachable'})
 const again=await startDaemon({db,options:quiet});await again.stop()
})
test('真实进程：启动、重复启动复用同一个、数据共享、停止后进程退出',{timeout:60000},async t=>{
 const {db,dir,stops}=folder(t),a=await spawnDaemon(db),host=hostControl(db);stops.push(()=>host.stop())
 const b=await spawnDaemon(db);assert.equal(a.info.pid,b.info.pid);assert.notEqual(a.info.pid,process.pid)
 mkdirSync(join(dir,'web'));await a.handle({op:'add',path:join(dir,'web')});assert.equal((await b.handle({op:'state',scope:'standalone'})).projects.length,1)
 const s=await host.status();assert.equal(s.running,true);assert.ok(s.memory>1e6)
 assert.deepEqual(await host.stop(),{stopped:true});assert.equal((await host.status()).running,false);assert.throws(()=>process.kill(a.info.pid,0));assert.equal(readFileSync(join(dir,'daemon.log'),'utf8').includes(a.info.token??'Bearer'),false)
})
test('真实进程：被强行结束后，残留的信息和锁不挡路，重新启动数据还在',{timeout:60000},async t=>{
 const {db,dir,stops}=folder(t),a=await spawnDaemon(db);stops.push(()=>hostControl(db).stop());mkdirSync(join(dir,'web'));await a.handle({op:'add',path:join(dir,'web')})
 process.kill(a.info.pid,'SIGKILL');for(let i=0;i<600&&readInfo(db);i++)await new Promise(r=>setTimeout(r,50))
 assert.equal(await connect(db),null);const b=await spawnDaemon(db);assert.notEqual(b.info.pid,a.info.pid);assert.equal((await b.handle({op:'state',scope:'standalone'})).projects.length,1)
})
test('客户端：记住的选择与当前目录对应的项目',t=>{
 const {db,dir}=folder(t),deep=join(dir,'web','src');mkdirSync(deep,{recursive:true});assert.deepEqual(loadSession(db),{})
 saveSession(db,{project:3,agent:'claude',model:2,modelName:'M',theme:'ember'});assert.deepEqual(loadSession(db),{project:3,agent:'claude',model:2,modelName:'M',theme:'ember'})
 const P=[{id:1,path:dir},{id:2,path:join(dir,'web')}];assert.equal(projectAt(P,deep).id,2);assert.equal(projectAt(P,dir).id,1);assert.equal(projectAt(P,tmpdir()),null)
 assert.equal(projectAt([{id:4,path:join(dir,'we')}],deep),null,'名字前缀相同不算在里面')
})
test('残留的锁和信息文件，进程号又被别的程序用上：端口没人答话就接管',async t=>{
 const {db,stops}=folder(t);writeFileSync(infoPath(db),JSON.stringify({version:1,pid:process.ppid,port:9,token:'x'}));writeFileSync(infoPath(db)+'.lock',String(process.ppid))
 await assert.rejects(startDaemon({db,options:quiet}),{code:'already_running'},'刚建的锁先给对方启动时间')
 const old=new Date(Date.now()-86400000);utimesSync(infoPath(db)+'.lock',old,old);const d=await startDaemon({db,options:quiet});stops.push(d.stop);assert.ok(await connect(db))
 assert.equal(readFileSync(infoPath(db)+'.lock','utf8'),String(process.pid))
})
test('打开应用：接手命令行开着的后台，旧连接自己跟过去；第二个应用不抢；退出后还回来',{timeout:180000},async t=>{
 const {dir,stops}=folder(t),home=join(dir,'Pharness');mkdirSync(home);mkdirSync(join(dir,'Library','Application Support'),{recursive:true})
 const env={...process.env,LOCALAPPDATA:dir,XDG_DATA_HOME:dir,HOME:dir},data=process.platform==='darwin'?join(dir,'Library','Application Support','Pharness'):home,db=join(data,'projects.sqlite')
 const cli=await spawnDaemon(db,{env});stops.push(()=>hostControl(db).stop().catch(()=>{}));assert.equal((await cli.handle({op:'daemonStatus'})).kind,'daemon')
 const open=()=>{const c=spawn(process.execPath,[fileURLToPath(new URL('./service.mjs',import.meta.url)),'--desktop'],{env,stdio:['pipe','ignore','inherit']});stops.push(()=>{c.kill()});return c}
 const until=async f=>{for(let i=0;i<1000&&!await f();i++)await new Promise(r=>setTimeout(r,50));assert.ok(await f(),existsSync(join(data,'daemon.log'))?readFileSync(join(data,'daemon.log'),'utf8'):'no log')}
 const app=open();await until(()=>readInfo(db)?.pid===app.pid)
 const s=await cli.handle({op:'daemonStatus'});assert.equal(s.kind,'desktop');assert.equal(s.pid,app.pid);await assert.rejects(cli.handle({op:'daemonStop'}),{code:'desktop_host'})
 const two=open();two.stdin.write('{"op":"state"}\n');await new Promise(r=>setTimeout(r,1500));assert.equal(readInfo(db).pid,app.pid);two.stdin.end();await once(two,'exit')
 const gone=once(app,'exit');app.stdin.end();await gone
 await until(()=>{const i=readInfo(db);return i&&i.pid!==app.pid});assert.equal((await cli.handle({op:'daemonStatus'})).kind,'daemon')
})
test('没有命令行后台：网页正在用时关掉应用，网页不断；没人用网页时应用关掉就全停',{timeout:180000},async t=>{
 const {dir,stops}=folder(t),data=process.platform==='darwin'?join(dir,'Library','Application Support','Pharness'):join(dir,'Pharness');mkdirSync(data,{recursive:true})
 const env={...process.env,LOCALAPPDATA:dir,XDG_DATA_HOME:dir,HOME:dir},db=join(data,'projects.sqlite');stops.push(()=>hostControl(db).stop().catch(()=>{}))
 const open=async()=>{const c=spawn(process.execPath,[fileURLToPath(new URL('./service.mjs',import.meta.url)),'--desktop'],{env,stdio:['pipe','ignore','inherit']});stops.push(()=>{c.kill()});for(let i=0;i<1000&&readInfo(db)?.pid!==c.pid;i++)await new Promise(r=>setTimeout(r,50));assert.equal(readInfo(db).pid,c.pid);return c}
 const shut=async c=>{const gone=once(c,'exit');c.stdin.end();await gone}
 await shut(await open());await new Promise(r=>setTimeout(r,2500));assert.equal(readInfo(db),null)
 const app=await open(),cli=await connect(db),url=new URL((await cli.handle({op:'webLink',open:false})).url),headers={origin:url.origin,'content-type':'application/json'}
 const send=(path,body,more={})=>fetch(url.origin+path,{method:'POST',headers:{...headers,...more},body:JSON.stringify(body)}).then(r=>r.json())
 const auth={authorization:'Bearer '+(await send('/login',{ticket:url.hash.slice(3)})).result};assert.ok((await send('/api',{op:'state'},auth)).result)
 await shut(app);let r=null;for(let i=0;i<1000&&!r?.result;i++){await new Promise(x=>setTimeout(x,50));r=await send('/api',{op:'state'},auth).catch(()=>null)}
 assert.ok(r?.result,'同一个网页接着能用');assert.equal((await cli.handle({op:'daemonStatus'})).temporary,true)
})
