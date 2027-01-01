import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,utimesSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createSession,encodeRequest,lastJson,shouldTriggerWinEsc} from './desktop/win.mjs'
import {EventEmitter} from 'node:events'
import {crc32,deflateSync} from 'node:zlib'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {openStore} from './store.mjs'
import {service} from './service.mjs'
import {castEnv} from './cast.mjs'
import {assessRisk,desktop,detectDesktopHandoff,expandPlaceholders,sanitizeText} from './desktop.mjs'
import {decodePng,encodePng,redactRects} from './desktop/png.mjs'

// 临时根目录必须先规范化（macOS /var 符号链接、Windows 8.3 短名），
// 与产品代码的 realpathSync.native 规范化保持一致；可用 PH_TEST_TMP 覆盖。
const TMP_BASE=process.env.PH_TEST_TMP||realpathSync.native(tmpdir())

// 全部离线：假适配器提供窗口、界面树与合成截图，不接触真实桌面。
const PHONE='13812345678',CARD='6222021234567890123',ID='11010519491231002X'
const GUARDED=/本地安全策略拦截/,UNAUTHORIZED=/尚未授权桌面访问/,STOPPED=/已停止桌面操控/,CANCELLED=/已取消/
const WIN={id:7,title:'记事本 '+PHONE,app:'notepad',pid:1,x:100,y:50,w:80,h:60,active:true}
const node=(ref,role,name,value,x,y,w,h,extra={})=>({ref,parent:ref==='0'?null:'0',role,name,value,password:false,enabled:true,x,y,w,h,...extra})
const NODES=[
 node('0','Window','记事本','',100,50,80,60),
 node('1','Edit','口令','',110,60,20,8,{password:true}),
 node('2','Text','电话 '+PHONE,'',140,60,20,8),
 node('3','Text','说明','住址是幸福路 9 号',110,80,20,8),
 node('4','Edit','备注','有内容',140,80,20,8),
 node('5','Edit','空输入框','',110,95,20,8),
 node('6','Button','确定','',140,95,10,8),
 node('7','Button','删除全部','',155,95,10,8)]
// 每个像素颜色都不同且不为黑，便于确认原像素没有残留。
function picture(width=80,height=60){
 const data=Buffer.alloc(width*height*4)
 for(let i=0;i<width*height;i++)data.set([1+i%251,1+Math.floor(i/251)%251,200,255],i*4)
 return {width,height,data}
}
function fake(patch={}){
 const calls=[]
 const state={calls,windows:[{...WIN}],nodes:NODES.map(n=>({...n})),tree:true,png:encodePng(picture()),...patch}
 const act=name=>args=>{calls.push([name,args]);if(state.error)throw state.error;return state.reply??{ok:true}}
 state.adapter={platform:'test',status:()=>({read:true,control:true,tree:state.tree,details:[]}),
   listWindows:()=>({windows:state.windows}),
   getTree(args){calls.push(['getTree',args]);if(state.treeError)throw state.treeError;return {nodes:state.nodes,truncated:state.truncated}},
   screenshot(args){calls.push(['screenshot',args]);return {png:state.png,width:80,height:60}},
   ocr(args){calls.push(['ocr',args]);if(state.ocrError)throw state.ocrError;return {words:state.ocr??[]}},
   focus:act('focus'),click:act('click'),type:act('type'),key:act('key'),scroll:act('scroll'),stop(){state.stops=(state.stops||0)+1}}
 state.did=name=>calls.filter(c=>c[0]===name).map(c=>c[1])
 state.last=name=>state.did(name).at(-1)
 return state
}
function setup(t,{level='control',fake:patch,...options}={}){
 const root=mkdtempSync(join(TMP_BASE,'pharness-desk-'))
 const store=openStore(':memory:'),f=fake(patch)
 const api=desktop(store,{adapter:f.adapter,dataDir:root,confirmTimeoutMs:5000,...options})
 t.after(async()=>{await api.close();try{store.close()}catch{};rmSync(root,{recursive:true,force:true})})
 const chat=Number(store.call({op:'newStandalone'}))
 if(level)store.call({op:'desktopGrantSet',chat,level})
 return {root,store,api,f,chat,captures:join(root,'desktop','captures'),
   run:(op,args,c=chat)=>api.call(c,op,args),rpc:(op,args={})=>api.handle({op,...args}),
   audits:()=>store.call({op:'desktopAuditList'}).items,last:()=>store.call({op:'desktopAuditList',limit:1}).items[0]}
}
async function until(read){
 for(let i=0;i<6000;i++){const value=await read();if(value)return value;await wait(5)}
 throw Error('等待超时')
}
const pendingItem=s=>until(async()=>(await s.rpc('desktopPending',{chat:s.chat})).items[0])

test('v2 数据库升级到 v4 保留设置；中途失败整体回滚；重复打开不重复迁移',t=>{
 const root=mkdtempSync(join(TMP_BASE,'pharness-v3-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const build=(file,extra='')=>{
   openStore(file).close()
   const db=new DatabaseSync(file)
   db.exec(`DROP TABLE desktop_grants;DROP TABLE desktop_audit;DROP TABLE desktop_profile;DROP TABLE prefs;
     CREATE TABLE prefs(id INTEGER PRIMARY KEY,active INTEGER,permission TEXT NOT NULL DEFAULT 'ask',view TEXT NOT NULL DEFAULT 'project',standalone INTEGER);
     INSERT INTO prefs(id,permission,view) VALUES(1,'full','standalone');${extra}PRAGMA user_version=2;`)
   db.close()
 }
 const read=(file,fn)=>{const db=new DatabaseSync(file,{readOnly:true});try{return fn(db)}finally{db.close()}}
 const version=db=>db.prepare('PRAGMA user_version').get().user_version
 const file=join(root,'ok.sqlite')
 build(file)
 for(let i=0;i<2;i++){
   const store=openStore(file)
   assert.deepEqual(store.call({op:'desktopPrefs'}),{desktop:'ask',risk:'guard',image:'redacted',drive:'off',onboarded:false,closeAction:'minimize',grants:[],profile:[]})
   assert.equal(store.call({op:'state'}).settings.permission,'full')
   store.close()
 }
 assert.equal(read(file,version),4)
 // 同名视图占位，使建表后的建索引失败。
 const broken=join(root,'broken.sqlite')
 build(broken,'CREATE VIEW desktop_audit AS SELECT 1 AS id;')
 assert.throws(()=>openStore(broken))
 read(broken,db=>{
   assert.equal(version(db),2)
   assert.ok(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name.startsWith('desktop')))
   assert.equal(db.prepare('SELECT permission FROM prefs').get().permission,'full')
 })
})

test('偏好与引导状态：默认值、逐项更新、非法值不生效',async t=>{
 const s=setup(t)
 assert.equal((await s.rpc('desktopState')).onboarded,false)
 assert.deepEqual(await s.rpc('desktopSetPref',{onboarded:true}),{mode:'ask',risk:'guard',image:'redacted',drive:'off',onboarded:true,closeAction:'minimize'})
 assert.deepEqual(await s.rpc('desktopSetPref',{risk:'ask',image:'off'}),{mode:'ask',risk:'ask',image:'off',drive:'off',onboarded:true,closeAction:'minimize'})
 assert.deepEqual(await s.rpc('desktopSetPref'),{mode:'ask',risk:'ask',image:'off',drive:'off',onboarded:true,closeAction:'minimize'})
 for(const bad of [{onboarded:'yes'},{onboarded:1},{mode:'full'},{risk:null},{image:''},{mode:'read',risk:'x'},{drive:'maybe'}])
   await assert.rejects(s.rpc('desktopSetPref',bad),/桌面操控设置无效/)
 await assert.rejects(s.rpc('desktopSetPref',{closeAction:'hide'}),/关闭行为设置无效/)
 assert.deepEqual(await s.rpc('desktopSetPref',{closeAction:'quit'}),{mode:'ask',risk:'ask',image:'off',drive:'off',onboarded:true,closeAction:'quit'})
 assert.equal((await s.rpc('desktopState')).closeAction,'quit')
 assert.equal((await s.rpc('desktopState')).mode,'ask')
})

test('授权：默认需允许，只读不能操作，提权后直接执行，撤销与关闭后拒绝',async t=>{
 const s=setup(t,{level:null}),ref={windowId:7,ref:'6'}
 const state=await s.rpc('desktopState',{chat:s.chat})
 assert.deepEqual([state.mode,state.level,state.stopped,state.pending,state.capabilities.tree],['ask',null,false,0,true])
 await assert.rejects(s.run('listWindows'),UNAUTHORIZED)
 assert.deepEqual([s.last().op,s.last().decision],['listWindows','denied'])
 assert.deepEqual(await s.rpc('desktopGrant',{chat:s.chat,level:'read'}),{chat:s.chat,level:'read'})
 assert.equal((await s.run('listWindows')).windows.length,1)
 assert.equal((await s.run('status')).level,'read')
 for(const op of ['focus','click','type','key','scroll'])await assert.rejects(s.run(op,ref),/只有只读权限/)
 await s.rpc('desktopGrant',{chat:s.chat,level:'control'})
 s.f.reply={ok:true,via:'uia',extra:'内部信息'}
 assert.deepEqual(await s.run('click',ref),{ok:true,via:'uia'})
 assert.deepEqual([s.last().risk,s.last().decision],['control','allowed'])
 assert.deepEqual((await s.rpc('desktopPending',{chat:s.chat})).items,[])
 await assert.rejects(s.run('launch'),/未知桌面操作/)
 assert.equal(s.last().decision,'failed')
 await s.rpc('desktopGrant',{chat:s.chat,level:null})
 await assert.rejects(s.run('click',ref),UNAUTHORIZED)
 // 全局默认级别免去逐个授权，单独授权可以提高级别。
 await s.rpc('desktopSetPref',{mode:'read'})
 await s.run('listWindows')
 await assert.rejects(s.run('click',ref),/只有只读权限/)
 await s.rpc('desktopGrant',{chat:s.chat,level:'control'})
 await s.run('click',ref)
 await s.rpc('desktopSetPref',{mode:'off'})
 await assert.rejects(s.run('listWindows'),/桌面操控已关闭/)
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).level,null)
 assert.equal(s.f.did('click').length,2)
})

test('独立对话与项目对话同等支持；删除对话后授权随之清除；不存在的对话被拒绝',async t=>{
 const s=setup(t,{level:null})
 const project=Number(s.store.call({op:'add',path:s.root}))
 const inProject=Number(s.store.call({op:'new',project}))
 for(const [chat,scope] of [[s.chat,{}],[inProject,{project}]]){
   await assert.rejects(s.run('listWindows',{},chat),UNAUTHORIZED)
   await s.rpc('desktopGrant',{chat,level:'control'})
   assert.equal((await s.run('listWindows',{},chat)).windows.length,1)
   assert.equal(s.last().chat,chat)
   s.store.call({op:'delete',chat,...scope})
   assert.ok(!s.store.call({op:'desktopPrefs'}).grants.some(g=>g.chat===chat))
   await assert.rejects(s.run('listWindows',{},chat),/当前对话不存在/)
 }
 for(const chat of [999,0,null,undefined,'1',1.5])await assert.rejects(s.rpc('desktopGrant',{chat,level:'read'}),/当前对话不存在/)
 const chat=Number(s.store.call({op:'newStandalone'}))
 for(const level of ['full',undefined,''])await assert.rejects(s.rpc('desktopGrant',{chat,level}),/授权级别无效/)
})

test('assessRisk 规则',()=>{
 const risk=(op,args={},element,windowInfo={title:'文档',app:'notepad'})=>assessRisk({op,args,element,windowInfo}).risk
 for(const op of ['status','listWindows','getTree','screenshot','profileList'])assert.equal(risk(op,{},null,{title:'设置'}),'read')
 assert.equal(risk('type',{ref:'1',text:'x'},{password:true}),'block')
 for(const text of ['请支付','我的密码是','Password: 1','OTP 1234'])assert.equal(risk('type',{ref:'1',text}),'guard',text)
 for(const text of ['你好','{{身份证}} {{ password }}'])assert.equal(risk('type',{ref:'1',text}),'control',text)
 assert.equal(risk('type',{text:'第一行\n第二行'}),'guard')
 assert.equal(risk('type',{ref:'1',text:'第一行\n第二行'}),'control')
 for(const name of ['删除全部','Pay now','确认订单'])assert.equal(risk('click',{},{name}),'guard',name)
 assert.equal(risk('click',{},{name:'确定'}),'control')
 for(const windowInfo of [{title:'Windows 设置'},{title:'x',app:'powershell'},{title:'某某银行'}])
   for(const op of ['focus','click','type','key','scroll'])assert.equal(risk(op,{ref:'1',text:'x',key:'a'},{name:'确定'},windowInfo),'guard')
 for(const key of ['Enter','return','DELETE','backspace'])assert.equal(risk('key',{key}),'guard',key)
 assert.equal(risk('key',{key:'s',modifiers:['Ctrl']}),'guard')
 assert.equal(risk('key',{key:'tab',modifiers:['alt']}),'control')
 assert.equal(risk('key',{key:'a',modifiers:['shift']}),'control')
 // 不能代替用户操作 Pharness 自己的授权与确认按钮。
 for(const windowInfo of [{title:'Pharness',app:'x'},{title:'y',app:'pharness'}])assert.equal(risk('click',{},{name:'确定'},windowInfo),'block')
 assert.equal(risk('click',{},null,null),'control')
})

test('密码框在任何设置下都阻止，且不留下输入内容',async t=>{
 const s=setup(t)
 for(const risk of ['guard','ask','allow']){
   await s.rpc('desktopSetPref',{risk})
   await assert.rejects(s.run('type',{windowId:7,ref:'1',text:'hunter2'}),/密码框不允许自动输入/)
   assert.deepEqual([s.last().risk,s.last().decision],['block','blocked'])
 }
 assert.equal(s.f.did('type').length,0)
 s.f.error=Object.assign(Error('x'),{code:'password_field'})
 await assert.rejects(s.run('type',{windowId:7,text:'hunter2'}),/密码框不允许自动输入，已阻止/)
 assert.deepEqual([s.last().risk,s.last().decision],['block','blocked'])
 s.f.error=Object.assign(Error('x'),{code:'secure_desktop'})
 await assert.rejects(s.run('click',{windowId:7,ref:'6'}),/系统安全桌面/)
 assert.deepEqual([s.last().risk,s.last().decision],['block','blocked'])
 assert.doesNotMatch(JSON.stringify(s.audits()),/hunter2/)
})

test('默认策略自动拦截高危动作：不挂起、不执行、有审计；allow 直接执行',async t=>{
 const s=setup(t),long='请支付'+'一'.repeat(60)
 const risky=[['type',{windowId:7,ref:'5',text:long}],['key',{windowId:7,key:'enter'}],['click',{windowId:7,ref:'7'}],['click',{windowId:7,x:156,y:96}]]
 await s.run('getTree',{windowId:7})
 for(const [op,args] of risky){
   await assert.rejects(s.run(op,args),GUARDED)
   assert.deepEqual([s.last().op,s.last().risk,s.last().decision],[op,'guard','blocked'])
   assert.deepEqual((await s.rpc('desktopPending',{chat:s.chat})).items,[])
   assert.equal(s.f.did(op).length,0)
 }
 const typed=s.audits().find(x=>x.op==='type')
 assert.equal(typed.detail,long.slice(0,40)+'…')
 await s.rpc('desktopSetPref',{risk:'allow'})
 for(const [op,args] of risky)await s.run(op,args)
 assert.deepEqual([s.last().risk,s.last().decision],['guard','allowed'])
 await s.rpc('desktopSetPref',{risk:'guard'})
 s.f.windows=[{...WIN,title:'Windows 设置'}]
 await assert.rejects(s.run('click',{windowId:7,ref:'6'}),GUARDED)
 await assert.rejects(s.run('scroll',{windowId:7,direction:'down',amount:1}),GUARDED)
})

test('虚拟目标：focus 选定后续操作的窗口，按对话隔离，从不落到用户的前台窗口',async t=>{
 const other={...WIN,id:8,title:'草稿',active:false},s=setup(t,{fake:{windows:[{...WIN,title:'用户正在用'},other]}})
 for(const [op,args] of [['key',{key:'a'}],['type',{text:'x'}],['scroll',{direction:'down',amount:1}],['click',{x:101,y:51}],['click',{ref:'6'}]])
   await assert.rejects(s.run(op,args),/没有可操作的目标窗口/)
 assert.equal(s.last().decision,'failed')
 assert.deepEqual(await s.run('focus',{windowId:8}),{ok:true})
 await s.run('key',{key:'A',modifiers:['Shift']})
 assert.deepEqual(s.f.last('key'),{windowId:8,key:'a',modifiers:['shift']})
 await s.run('type',{text:'你好'})
 assert.deepEqual(s.f.last('type'),{windowId:8,text:'你好'})
 await s.run('scroll',{direction:'down',amount:2})
 assert.deepEqual(s.f.last('scroll'),{windowId:8,direction:'down',amount:2})
 await s.run('click',{x:101,y:51})
 // 坐标点击前重新读取界面树，命中的控件作为 expect 交给适配器核对。
 assert.deepEqual(s.f.last('click'),{windowId:8,x:101,y:51,expect:{role:'Window',name:'记事本'}})
 await s.run('screenshot')
 assert.equal(s.f.last('screenshot').windowId,8)
 // 明确给出的窗口优先；控件编号跟随最近读取的界面树。
 await s.run('key',{key:'a',windowId:7})
 assert.equal(s.f.last('key').windowId,7)
 await s.run('getTree',{windowId:7})
 await s.run('click',{ref:'6'})
 assert.equal(s.f.last('click').windowId,7)
 // 另一个对话没有选过目标。
 const chat=Number(s.store.call({op:'newStandalone'}))
 await s.rpc('desktopGrant',{chat,level:'control'})
 await assert.rejects(s.run('key',{key:'a'},chat),/没有可操作的目标窗口/)
 await s.run('getTree',{windowId:7},chat)
 await s.run('key',{key:'a'},chat)
 assert.equal(s.f.last('key').windowId,7)
 await assert.rejects(s.run('key',{key:'a',windowId:99}),/窗口不存在或已关闭/)
})

test('坐标点击：每次重新读取界面树判断命中控件，并把 expect 交给适配器核对',async t=>{
 const s=setup(t)
 // 没读过树：先读树，再按命中的「确定」判断风险，expect 带给适配器。
 assert.deepEqual(await s.run('click',{windowId:7,x:145,y:99}),{ok:true})
 assert.deepEqual(s.f.did('getTree'),[{windowId:7}])
 assert.deepEqual(s.f.last('click'),{windowId:7,x:145,y:99,expect:{role:'Button',name:'确定'}})
 // 缓存过期：界面已把这个位置换成「删除全部」，必须按新树拦截，不能按旧缓存放行。
 s.f.nodes=NODES.map(n=>n.ref==='6'?{...n,name:'删除全部'}:{...n})
 await assert.rejects(s.run('click',{windowId:7,x:145,y:99}),GUARDED)
 assert.equal(s.f.did('click').length,1)
 assert.equal(s.f.did('getTree').length,2)
 // 不可用或隐藏的控件不作为命中，与适配器的选取规则一致；面积相同取树中靠后的那个。
 s.f.nodes=[...NODES.map(n=>({...n})),node('8','Button','删除全部','',140,95,10,8,{enabled:false}),node('9','Button','删除全部','',140,95,10,8,{visible:false})]
 await s.run('click',{windowId:7,x:145,y:99})
 assert.deepEqual(s.f.last('click').expect,{role:'Button',name:'确定'})
 s.f.nodes=[...NODES.map(n=>({...n})),node('8','Text','确定的标签','',140,95,10,8)]
 await s.run('click',{windowId:7,x:145,y:99})
 assert.deepEqual(s.f.last('click').expect,{role:'Text',name:'确定的标签'})
 // 坐标处没有任何控件：expect 为 null，表示调用方没有确认过控件。
 s.f.nodes=[]
 await s.run('click',{windowId:7,x:145,y:99})
 assert.equal(s.f.last('click').expect,null)
 assert.ok(Object.hasOwn(s.f.last('click'),'expect'))
 // 读树失败：不退回之前缓存的树，只按窗口标题判断，同样告诉适配器没有确认过控件。
 s.f.nodes=NODES.map(n=>({...n}))
 await s.run('getTree',{windowId:7})
 s.f.treeError=Error('读树失败')
 await s.run('click',{windowId:7,x:156,y:96})
 assert.equal(s.f.last('click').expect,null)
 assert.deepEqual([s.last().risk,s.last().decision],['control','allowed'])
 s.f.treeError=Object.assign(Error('x'),{code:'secure_desktop'})
 await assert.rejects(s.run('click',{windowId:7,x:145,y:99}),/系统安全桌面/)
 s.f.treeError=null
 // 按控件编号的路径保持原有行为。
 await s.run('click',{windowId:7,ref:'6'})
 assert.deepEqual(s.f.last('click'),{windowId:7,ref:'6',expect:{role:'Button',name:'确定'}})
})

test('坐标点击：适配器核对 expect 不一致时拒绝，desktop 不把操作当成成功',async t=>{
 const s=setup(t)
 // 模拟读树之后界面变化：适配器实际选中的控件已是「删除全部」。
 const actual={role:'Button',name:'删除全部'},acted=[]
 s.f.adapter.click=async args=>{
   s.f.calls.push(['click',args])
   if(args.expect===null||args.expect?.role!==actual.role||args.expect?.name!==actual.name)
     throw Object.assign(Error('界面可能已变化，目标控件与读取界面树时不一致，请重新读取界面树后再操作'),{code:'stale_ref'})
   acted.push(args)
   return {ok:true,via:'atspi'}
 }
 await assert.rejects(s.run('click',{windowId:7,x:145,y:99}),e=>/^界面可能已变化/.test(e.message)&&!e.code)
 assert.deepEqual([s.last().op,s.last().decision],['click','failed'])
 assert.deepEqual(acted,[])
 assert.deepEqual(s.f.last('click').expect,{role:'Button',name:'确定'})
})

test('风险按目标窗口判断，并在每个动作后重新读取窗口标题',async t=>{
 const s=setup(t,{fake:{windows:[{...WIN},{...WIN,id:8,title:'Windows PowerShell',active:false}]}})
 await assert.rejects(s.run('key',{key:'a',windowId:8}),GUARDED)
 await assert.rejects(s.run('focus',{windowId:8}),GUARDED)
 await assert.rejects(s.run('key',{key:'a'}),/没有可操作的目标窗口/)
 await assert.rejects(s.run('type',{windowId:7,text:'dir\n'}),GUARDED)
 await s.run('type',{windowId:7,text:'dir'})
 s.f.windows=[{...WIN,title:'某某银行'}]
 await assert.rejects(s.run('type',{windowId:7,text:'dir'}),GUARDED)
})

test('只有一套虚拟输入：不同对话的操作依次执行，排队中的操作在停止后不再执行',async t=>{
 const s=setup(t),chat=Number(s.store.call({op:'newStandalone'})),gates=[]
 await s.rpc('desktopGrant',{chat,level:'control'})
 let running=0,most=0
 s.f.adapter.key=async args=>{
   most=Math.max(most,++running)
   await new Promise(done=>gates.push(done))
   running--;s.f.calls.push(['key',args]);return {ok:true}
 }
 const jobs=['a','b','c'].map((key,i)=>s.run('key',{windowId:7,key},i===1?chat:s.chat))
 for(let i=0;i<2;i++){await until(()=>gates.length>i);await wait(20);assert.equal(gates.length,i+1);if(!i)gates[i]()}
 await s.rpc('desktopStop')
 gates[1]()
 const results=await Promise.allSettled(jobs)
 assert.deepEqual(results.map(r=>r.status),['fulfilled','fulfilled','rejected'])
 assert.match(results[2].reason.message,STOPPED)
 assert.deepEqual([most,s.f.did('key').map(x=>x.key)],[1,['a','b']])
 // 前一个动作失败不影响后面的动作。
 await s.rpc('desktopResume')
 s.f.adapter.key=async()=>{throw Error('x')}
 const failed=s.run('key',{windowId:7,key:'a'}),next=s.run('scroll',{windowId:7,direction:'up',amount:1})
 await assert.rejects(failed)
 assert.deepEqual(await next,{ok:true})
})

test('逐次确认：允许后执行，拒绝与超时取消',async t=>{
 const s=setup(t,{confirmTimeoutMs:400}),key={windowId:7,key:'enter'}
 await s.rpc('desktopSetPref',{risk:'ask'})
 let job=s.run('key',key),item=await pendingItem(s)
 assert.deepEqual([item.kind,item.op,item.windowTitle],['action','key','记事本 138••••5678'])
 assert.deepEqual(Object.keys(item).sort(),['createdAt','detail','id','kind','op','summary','textPreview','via','windowTitle'])
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).pending,1)
 await assert.rejects(s.rpc('desktopDecide',{id:item.id,allow:'yes'}),/参数无效/)
 assert.deepEqual(await s.rpc('desktopDecide',{id:item.id,allow:true}),{ok:true})
 assert.deepEqual(await job,{ok:true})
 assert.deepEqual([s.last().risk,s.last().decision],['guard','confirmed'])
 assert.deepEqual(s.f.last('key'),{windowId:7,key:'enter',modifiers:[]})
 await assert.rejects(s.rpc('desktopDecide',{id:item.id,allow:true}),/待确认操作已失效/)

 job=s.run('click',{windowId:7,ref:'7'});job.catch(()=>{});item=await pendingItem(s)
 assert.equal(item.summary,'点击「删除全部」')
 await s.rpc('desktopDecide',{id:item.id,allow:false})
 await assert.rejects(job,CANCELLED)
 assert.equal(s.last().decision,'cancelled')
 await assert.rejects(s.run('click',{windowId:7,ref:'7'}),CANCELLED)
 assert.equal(s.last().decision,'cancelled')
 assert.equal(s.f.did('click').length,0)
 // 等待期间撤销授权，允许也不再执行。
 job=s.run('click',{windowId:7,ref:'7'});job.catch(()=>{});item=await pendingItem(s)
 await s.rpc('desktopGrant',{chat:s.chat,level:'read'})
 await s.rpc('desktopDecide',{id:item.id,allow:true})
 await assert.rejects(job,CANCELLED)
 assert.equal(s.f.did('click').length,0)
 // 每次取消只写一条审计。
 assert.equal(s.audits().filter(x=>x.decision==='cancelled').length,3)
})

test('停止：取消待确认、中断适配器并拒绝后续调用，恢复后可用',async t=>{
 const s=setup(t)
 await s.rpc('desktopSetPref',{risk:'ask'})
 const job=s.run('key',{windowId:7,key:'enter'});job.catch(()=>{});await pendingItem(s)
 assert.deepEqual(await s.rpc('desktopStop'),{stopped:true})
 await assert.rejects(job,CANCELLED)
 assert.equal(s.f.did('key').length,0)
 await assert.rejects(s.run('listWindows'),STOPPED)
 assert.equal((await s.rpc('desktopState')).stopped,true)
 assert.ok(s.f.stops)
 assert.deepEqual(await s.rpc('desktopResume'),{stopped:false})
 await s.run('listWindows')
 // 助手也可以停止，未授权的对话同样有效，但不能自己恢复。
 await s.rpc('desktopGrant',{chat:s.chat,level:null})
 assert.deepEqual(await s.run('stop'),{stopped:true})
 assert.deepEqual([s.last().op,s.last().risk,s.last().decision],['stop','read','allowed'])
 await s.rpc('desktopResume')
 // 截图途中停止，画面不再交给助手。
 await s.rpc('desktopGrant',{chat:s.chat,level:'read'})
 s.f.adapter.screenshot=async()=>{await s.rpc('desktopStop');return {png:s.f.png,width:80,height:60}}
 await assert.rejects(s.run('screenshot',{windowId:7}),STOPPED)
})

test('png：四种颜色类型与五种过滤器解码正确，编解码往返一致，拒绝不支持的格式',()=>{
 const width=7,height=10,channelsOf={0:1,2:3,4:2,6:4}
 // 独立实现的编码端：逐行使用 0 到 4 号过滤器。
 function build(type,{depth=8,interlace=0}={}){
   const n=channelsOf[type]??1,stride=width*n,pixels=Buffer.alloc(stride*height),lines=[]
   for(let i=0;i<pixels.length;i++)pixels[i]=(i*37+i*i*11)%256
   for(let y=0;y<height;y++){
     const filter=y%5,line=Buffer.alloc(stride+1);line[0]=filter
     for(let i=0;i<stride;i++){
       const at=(row,k)=>row<0||k<0?0:pixels[row*stride+k]
       const a=at(y,i-n),b=at(y-1,i),c=i<n?0:at(y-1,i-n),p=a+b-c
       const paeth=[a,b,c].reduce((best,v)=>Math.abs(p-v)<Math.abs(p-best)?v:best)
       line[i+1]=pixels[y*stride+i]-[0,a,b,(a+b)>>1,paeth][filter]
     }
     lines.push(line)
   }
   const chunk=(name,body)=>{
     const head=Buffer.alloc(8),tail=Buffer.alloc(4);head.writeUInt32BE(body.length);head.write(name,4)
     tail.writeUInt32BE(crc32(Buffer.concat([Buffer.from(name),body])));return Buffer.concat([head,body,tail])
   }
   const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=depth;header[9]=type;header[12]=interlace
   const packed=deflateSync(Buffer.concat(lines))
   // 拆成两个 IDAT，并带一段附加文本。
   return {pixels,n,png:Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('tEXt',Buffer.from('k\0secret')),
     chunk('IDAT',packed.subarray(0,20)),chunk('IDAT',packed.subarray(20)),chunk('IEND',Buffer.alloc(0))])}
 }
 for(const type of [0,2,4,6]){
   const {pixels,n,png}=build(type),image=decodePng(png)
   for(let i=0;i<width*height;i++){
     const s=[...pixels.subarray(i*n,i*n+n)]
     assert.deepEqual([...image.data.subarray(i*4,i*4+4)],type===0?[s[0],s[0],s[0],255]:type===2?[...s,255]:type===4?[s[0],s[0],s[0],s[1]]:s)
   }
   const again=encodePng(image)
   assert.deepEqual(decodePng(again),image)
   assert.ok(!again.includes('secret'))
 }
 for(const png of [build(2,{depth:16}).png,build(2,{interlace:1}).png,build(3).png,Buffer.from('not a png'),build(6).png.subarray(0,60)])
   assert.throws(()=>decodePng(png),{code:'unsupported_png'})
})

test('redactRects：区域内全黑、区域外不变、越界裁剪、图外不计数',()=>{
 const image=picture(),before=Buffer.from(image.data)
 const {png,redactions}=redactRects(encodePng(image),[{x:5,y:5,w:10,h:10},{x:-5,y:55,w:10,h:50},{x:200,y:0,w:5,h:5},{x:0,y:0,w:0,h:3}])
 assert.equal(redactions,2)
 const after=decodePng(png)
 for(let y=0;y<60;y++)for(let x=0;x<80;x++){
   const at=(y*80+x)*4,covered=x>=5&&x<15&&y>=5&&y<15||x<5&&y>=55
   assert.equal(after.data.readUInt32BE(at),covered?0x000000ff:before.readUInt32BE(at),x+','+y)
 }
})

test('默认截图：四类敏感区域涂黑后直接发送，原图只留本地',async t=>{
 const s=setup(t,{level:'read',redactPad:0})
 await s.rpc('desktopProfileSet',{name:'address',value:'幸福路 9 号'})
 const shot=await s.run('screenshot',{windowId:7})
 assert.deepEqual([shot.sent,shot.redacted,shot.redactions,shot.windowTitle,shot.width,shot.height],[true,true,4,'记事本 138••••5678',80,60])
 assert.deepEqual((await s.rpc('desktopPending',{chat:s.chat})).items,[])
 const original=decodePng(s.f.png),image=decodePng(Buffer.from(shot.image.data,'base64')),lost=new Set(),kept=new Set()
 const inside=(x,y)=>['1','2','3','4'].some(ref=>{const n=NODES[ref];return x>=n.x-100&&x<n.x-100+n.w&&y>=n.y-50&&y<n.y-50+n.h})
 for(let y=0;y<60;y++)for(let x=0;x<80;x++){
   const at=(y*80+x)*4,color=original.data.readUInt32BE(at)
   assert.equal(image.data.readUInt32BE(at),inside(x,y)?0x000000ff:color)
   if(inside(x,y))lost.add(color);else kept.add(image.data.readUInt32BE(at))
 }
 for(const color of lost)assert.ok(!kept.has(color))
 const file=join(s.captures,shot.captureId+'.png')
 assert.deepEqual(readFileSync(file),s.f.png)
 if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600)
 const audit=JSON.stringify(s.last())
 assert.match(audit,/涂黑 4 处/)
 assert.ok(!audit.includes(PHONE)&&!audit.includes(shot.image.data.slice(0,40)))

 const local=await s.rpc('desktopCapture',{id:shot.captureId})
 assert.deepEqual([local.width,local.height,local.dataUrl],[80,60,'data:image/png;base64,'+s.f.png.toString('base64')])
 for(const id of ['../ipc','',null,shot.captureId+'.png','-'.repeat(36)])await assert.rejects(s.rpc('desktopCapture',{id}),/截图编号无效/)
 await assert.rejects(s.rpc('desktopCapture',{id:'00000000-0000-4000-8000-000000000000'}),/截图不存在或已清理/)
})

test('截图坐标按缩放换算并外扩；不填窗口时取当前窗口；刚输入的内容也会涂黑',async t=>{
 const s=setup(t,{fake:{nodes:[NODES[0],NODES[5]],png:encodePng(picture(160,120))}})
 assert.equal((await s.run('screenshot')).redactions,0)
 assert.equal(s.f.last('screenshot').windowId,7)
 // 先前读过的树里输入框是空的，之后有了内容。
 await s.run('getTree',{windowId:7})
 s.f.nodes=[NODES[0],{...NODES[5],value:'新内容'}]
 const shot=await s.run('screenshot')
 assert.equal(shot.redactions,1)
 const image=decodePng(Buffer.from(shot.image.data,'base64'))
 const black=(x,y)=>image.data.readUInt32BE((y*160+x)*4)===0x000000ff
 // 控件相对窗口为 (10,45) 20x8，两倍缩放后外扩 4 像素。
 assert.ok(black(16,86)&&black(63,109))
 assert.ok(!black(15,90)&&!black(64,90)&&!black(30,85)&&!black(30,110))
})

test('截图选项 off 与 full；无法定位或格式不支持时不发图',async t=>{
 const s=setup(t,{level:'read'})
 await s.rpc('desktopSetPref',{image:'off'})
 let shot=await s.run('screenshot',{windowId:7})
 assert.deepEqual([shot.sent,shot.redacted,'image' in shot],[false,false,false])
 await s.rpc('desktopSetPref',{image:'full'})
 shot=await s.run('screenshot',{windowId:7})
 assert.deepEqual([shot.sent,shot.redacted,shot.image.data],[true,false,s.f.png.toString('base64')])
 assert.match(shot.warning,/原图发送/)
 await s.rpc('desktopSetPref',{image:'redacted'})
 const sixteen=Buffer.from(s.f.png);sixteen[24]=16
 const {x:_,...noPosition}=NODES[1]
 for(const [patch,note] of [
   [{treeError:Error('boom')},/无法定位/],[{nodes:[]},/无法定位/],[{truncated:true},/无法定位/],
   [{windows:[]},/无法定位/],[{nodes:[noPosition]},/无法定位/],[{png:sixteen},/格式无法脱敏/]]){
   const old={...s.f};Object.assign(s.f,patch)
   shot=await s.run('screenshot',{windowId:7})
   assert.deepEqual([shot.sent,shot.redacted,'image' in shot],[false,false,false])
   assert.match(shot.note,note)
   assert.equal(s.last().decision,'allowed')
   Object.assign(s.f,{treeError:undefined,truncated:undefined},old)
 }
 assert.equal((await s.run('screenshot',{windowId:7})).sent,true)
 const blind=setup(t,{level:'read',fake:{tree:false}})
 assert.equal((await blind.run('screenshot',{windowId:7})).sent,false)
})

test('本地截图按时间只保留最近若干张',async t=>{
 const s=setup(t,{level:'read',maxCaptures:2}),ids=[]
 for(let i=0;i<4;i++){
   const {captureId}=await s.run('screenshot',{windowId:7})
   ids.push(captureId)
   utimesSync(join(s.captures,captureId+'.png'),1000+i,1000+i)
 }
 assert.deepEqual(readdirSync(s.captures).sort(),ids.slice(2).map(x=>x+'.png').sort())
})

test('sanitizeText 掩码',()=>{
 assert.equal(sanitizeText('证件 '+ID),'证件 '+'•'.repeat(14)+'002X')
 for(const card of [CARD,'6222 0212 3456 7890 123','6222-0212-3456-7890'])assert.equal(sanitizeText('卡 '+card+' 完'),'卡 ••••'+card.replace(/\D/g,'').slice(-4)+' 完')
 assert.equal(sanitizeText('电话'+PHONE+'。'),'电话138••••5678。')
 assert.equal(sanitizeText('zhang.san@example.com'),'z•••@example.com')
 assert.equal(sanitizeText('住幸福路 9 号，幸福路',['幸福路','幸福路 9 号','是']),'住•••，•••')
 assert.equal(sanitizeText('甲\r\n乙',{a:'甲\n乙'}),'•••')
 for(const same of ['订单 2026-12-26','123456',null,undefined,5,''])assert.equal(sanitizeText(same,['是']),same)
})

test('窗口标题与界面树返回前已脱敏，资料夹值不出现',async t=>{
 const s=setup(t,{level:'read'})
 await s.rpc('desktopProfileSet',{name:'address',value:'幸福路 9 号'})
 s.f.nodes[1].value='适配器误报的密码'
 const list=JSON.stringify(await s.run('listWindows')),{nodes}=await s.run('getTree',{windowId:7,maxDepth:50,maxNodes:9999})
 assert.match(list,/138••••5678/)
 assert.deepEqual([nodes[1].password,nodes[1].value,nodes[2].name,nodes[3].value],[true,'','电话 138••••5678','住址是•••'])
 for(const hidden of [PHONE,'幸福路','误报'])assert.ok(!(list+JSON.stringify(nodes)+JSON.stringify(s.audits())).includes(hidden))
 // 超出上限会让编号与适配器解析时对不上，因此在这里收紧。
 assert.deepEqual(s.f.last('getTree'),{windowId:7,maxDepth:6,maxNodes:200})
})

test('资料夹与占位符：只有适配器收到真实值',async t=>{
 const s=setup(t),secret='张三$&'
 assert.deepEqual(await s.rpc('desktopProfileSet',{name:'name',value:'旧值'}),{names:['name']})
 await s.rpc('desktopProfileSet',{name:'name',value:secret})
 assert.deepEqual(await s.rpc('desktopProfileSet',{name:'身份证',value:ID}),{names:['name','身份证']})
 assert.deepEqual(await s.run('profileList'),{names:['name','身份证']})
 for(const name of ['','a b','x'.repeat(41),'a{',null])await assert.rejects(s.rpc('desktopProfileSet',{name,value:'v'}),/字段名只能包含/)
 for(const value of ['x'.repeat(2001),5])await assert.rejects(s.rpc('desktopProfileSet',{name:'n',value}),/不能超过 2000 字/)
 const target={windowId:7,ref:'5'}
 await s.run('type',{...target,text:'你好 {{name}}，{{ 身份证 }}'})
 assert.equal(s.f.last('type').text,'你好 '+secret+'，'+ID)
 assert.equal(s.last().detail,'你好 {{name}}，{{ 身份证 }}')
 assert.equal(s.last().risk,'control')
 const count=s.f.did('type').length
 await assert.rejects(s.run('type',{...target,text:'{{missing}}'}),/本地资料夹中没有字段：missing/)
 await assert.rejects(s.run('type',{...target,text:'{{name}}'.repeat(21)}),/占位符过多/)
 for(const text of ['',5,'x'.repeat(10001)])await assert.rejects(s.run('type',{...target,text}),/参数无效/)
 assert.equal(s.f.did('type').length,count)
 assert.throws(()=>expandPlaceholders('{{constructor}}',{}),/没有字段/)
 // 风险按原文判断：资料夹里的值含敏感词也不拦截，否则拦截结果会透露内容。
 await s.rpc('desktopProfileSet',{name:'bank',value:'招商银行卡'})
 await s.run('type',{...target,text:'{{bank}}'})
 assert.deepEqual([s.f.last('type').text,s.last().risk],['招商银行卡','control'])
 await s.rpc('desktopProfileDelete',{name:'bank'})
 // 待确认内容同样只显示占位符。
 await s.rpc('desktopSetPref',{risk:'ask'})
 const job=s.run('type',{...target,text:'支付给 {{name}}'}),item=await pendingItem(s)
 assert.match(item.textPreview,/\{\{name\}\}/)
 await s.rpc('desktopDecide',{id:item.id,allow:true});await job
 assert.equal(s.f.last('type').text,'支付给 '+secret)
 const seen=JSON.stringify([item,s.audits(),await s.rpc('desktopState'),await s.rpc('desktopProfileList'),s.store.call({op:'desktopPrefs'})])
 for(const hidden of [secret,ID])assert.ok(!seen.includes(hidden))
 assert.deepEqual(await s.rpc('desktopProfileDelete',{name:'name'}),{names:['身份证']})
})

test('控件编号：自动补取界面树并核对目标；参数错误与适配器错误只给安全消息',async t=>{
 const s=setup(t)
 await s.run('click',{windowId:7,ref:'6'})
 assert.deepEqual(s.f.last('click'),{windowId:7,ref:'6',expect:{role:'Button',name:'确定'}})
 // 没写窗口时使用本对话最近读取的窗口。
 await s.run('click',{ref:'6'})
 assert.equal(s.f.last('click').windowId,7)
 for(const [op,args] of [['click',{}],['click',{x:1}],['click',{x:'1',y:2}],['focus',{}],['getTree',{}],['key',{}],['key',{key:'a',modifiers:'ctrl'}],
   ['scroll',{direction:'in',amount:1}],['scroll',{direction:'up',amount:0}],['click',[]],['getTree',{windowId:{}}]])
   await assert.rejects(s.run(op,args),/参数无效/,op)
 for(const [error,message] of [[Object.assign(Error('界面已变化，请重新读取界面树'),{code:'stale_ref'}),/^界面已变化/],
   [Error('spawn C:\\Users\\me\\x.ps1 ENOENT'),/^桌面操作失败。$/],[Error('失败：C:\\Users\\me'),/^桌面操作失败。$/]]){
   s.f.error=error
   await assert.rejects(s.run('click',{windowId:7,ref:'6'}),e=>message.test(e.message)&&!e.code)
   assert.equal(s.last().decision,'failed')
 }
 const broken=setup(t,{adapter:{status(){}}})
 assert.deepEqual((await broken.rpc('desktopState')).capabilities,{read:false,control:false,tree:false,details:['当前平台桌面适配不可用']})
 await assert.rejects(broken.run('listWindows'),/当前平台桌面适配不可用/)
})

test('审计：校验、截断、倒序、上限与清空',async t=>{
 const s=setup(t),add=patch=>s.store.call({op:'desktopAuditAdd',chat:s.chat,action:'click',risk:'read',decision:'allowed',...patch})
 for(const bad of [{risk:'x'},{decision:'ok'},{action:''},{action:'x'.repeat(41)},{chat:'1'}])assert.throws(()=>add(bad),/桌面审计记录无效/)
 add({target:'标'.repeat(200),detail:'文'.repeat(3000),chat:null})
 assert.deepEqual([s.last().target.length,s.last().detail.length,s.last().chat],[120,2000,null])
 for(let i=0;i<1001;i++)add({detail:String(i)})
 const {items}=await s.rpc('desktopAudit',{limit:5000})
 assert.equal(items.length,1000)
 assert.deepEqual([items[0].detail,items.at(-1).detail],['1000','1'])
 assert.equal((await s.rpc('desktopAudit',{limit:3})).items.length,3)
 assert.equal((await s.rpc('desktopAudit')).items.length,200)
 assert.deepEqual(await s.rpc('desktopAuditClear'),{cleared:1000})
 assert.deepEqual((await s.rpc('desktopAudit')).items,[])
})

test('本机入口：校验令牌、对话与大小，关闭时清理文件',async t=>{
 const s=setup(t,{level:null}),{port}=await s.api.startIpc(),file=join(s.root,'desktop','ipc.json')
 assert.deepEqual(await s.api.startIpc(),{port})
 const ipc=JSON.parse(readFileSync(file,'utf8'))
 assert.deepEqual([ipc.port,ipc.pid,ipc.token.length],[port,process.pid,48])
 const post=async(body,headers={},path='/desktop',method='POST')=>{
   const r=await fetch('http://127.0.0.1:'+port+path,{method,body:method==='GET'?undefined:typeof body==='string'?body:JSON.stringify(body),
     headers:{authorization:'Bearer '+ipc.token,'content-type':'application/json','x-pharness-chat':String(s.chat),...headers}})
   return {status:r.status,...await r.json()}
 }
 const list={op:'listWindows'}
 await s.rpc('desktopGrant',{chat:s.chat,level:'read'})
 for(const authorization of ['','Bearer '+'0'.repeat(48),ipc.token])assert.equal((await post(list,{authorization})).status,401)
 assert.equal((await post(list,{},'/')).status,404)
 assert.equal((await post(list,{},'/desktop','GET')).status,405)
 assert.equal((await post(list,{'content-type':'text/plain'})).status,415)
 assert.equal((await post('{')).status,400)
 for(const chat of ['','0','-1','1.5','x'])assert.equal((await post(list,{'x-pharness-chat':chat})).status,400)
 assert.equal((await post({op:'type',args:{text:'x'.repeat(210*1024)}})).status,413)
 assert.equal(s.audits().length,0)
 assert.equal((await post(list)).result.windows.length,1)
 assert.match((await post(list,{'x-pharness-chat':'999'})).error,/当前对话不存在/)
 await s.rpc('desktopGrant',{chat:s.chat,level:null})
 assert.match((await post(list)).error,UNAUTHORIZED)
 await s.api.close()
 assert.ok(!existsSync(file))
 await assert.rejects(post(list))
 await assert.rejects(s.run('listWindows'),/已关闭/)
})

test('关闭时文件属于其他进程则保留',async t=>{
 const s=setup(t)
 await s.api.startIpc()
 const file=join(s.root,'desktop','ipc.json')
 writeFileSync(file,'{"pid":1}')
 await s.api.close()
 assert.ok(existsSync(file))
})

// 以子进程方式运行 MCP 服务，按 id 收集回复。
function mcp(t,env){
 const child=spawn(process.execPath,[fileURLToPath(new URL('./desktop-mcp.mjs',import.meta.url))],{env:{...process.env,PHARNESS_CHAT:'',...env},stdio:['pipe','pipe','ignore']})
 t.after(()=>child.kill())
 const replies=[];let text=''
 child.stdout.setEncoding('utf8')
 child.stdout.on('data',part=>{text+=part;const lines=text.split('\n');text=lines.pop();replies.push(...lines.map(x=>JSON.parse(x)))})
 let next=1
 const send=line=>child.stdin.write(line+'\n')
 return {child,replies,send,async ask(method,params){
   const id=next++
   send(JSON.stringify({jsonrpc:'2.0',id,method,params}))
   const reply=await until(()=>replies.find(x=>x.id===id))
   return reply.result??reply
 },tool(name,args){return this.ask('tools/call',{name,arguments:args})}}
}

test('MCP：握手、工具列表与协议错误不依赖桌面服务',async t=>{
 const client=mcp(t,{PHARNESS_IPC_FILE:join(TMP_BASE,'pharness-none','ipc.json'),PHARNESS_CHAT:'1'})
 const hello=await client.ask('initialize',{protocolVersion:'2025-03-26'})
 assert.deepEqual(hello,{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'pharness-desktop',version:'0.11.0'}})
 assert.equal((await client.ask('initialize')).protocolVersion,'2024-11-05')
 client.send('{"jsonrpc":"2.0","method":"notifications/initialized"}')
 assert.deepEqual(await client.ask('ping'),{})
 const {tools}=await client.ask('tools/list')
 assert.deepEqual(tools.map(x=>x.name),['desktop_status','list_windows','get_ui_tree','screenshot','profile_fields','focus_window','click','type_text','press_key','scroll','stop_desktop'])
 for(const tool of tools)assert.ok(/\p{Script=Han}/u.test(tool.description)&&tool.inputSchema.type==='object')
 const offline=await client.tool('list_windows')
 assert.deepEqual(offline,{isError:true,content:[{type:'text',text:'桌面服务未运行，请从桌面版 Pharness 启动'}]})
 assert.equal((await client.ask('resources/list')).error.code,-32601)
 assert.equal((await client.tool('nope')).error.code,-32602)
 client.send('{bad')
 assert.equal((await until(()=>client.replies.find(x=>x.id===null))).error.code,-32700)
 client.child.stdin.end()
 assert.equal((await once(client.child,'exit'))[0],0)
})

test('service 与 MCP 全链路：前端命令、授权、截图、输入与关闭',async t=>{
 const root=mkdtempSync(join(TMP_BASE,'pharness-desk-svc-')),f=fake()
 const api=service('',join(root,'db.sqlite'),{desktopOptions:{adapter:f.adapter,capturesDir:join(root,'shots'),confirmTimeoutMs:5000}})
 let open=true
 t.after(async()=>{if(open)await api.close();rmSync(root,{recursive:true,force:true})})
 const rpc=(op,args={})=>api.handle({op,...args}),chat=Number(await rpc('newStandalone'))
 assert.equal((await rpc('desktopState',{chat})).mode,'ask')
 assert.equal((await rpc('desktopPrefs')).desktop,'ask')
 assert.equal((await rpc('desktopSetPref',{onboarded:true})).onboarded,true)
 await rpc('desktopProfileSet',{name:'name',value:'张三丰'})
 await assert.rejects(rpc('desktopProfileValues'),/未知命令/)
 await api.startIpc()
 const ipcFile=join(root,'desktop','ipc.json'),client=mcp(t,{PHARNESS_IPC_FILE:ipcFile,PHARNESS_CHAT:String(chat)})
 const denied=await client.tool('click',{x:101,y:51})
 assert.ok(denied.isError&&UNAUTHORIZED.test(denied.content[0].text))
 assert.equal(f.calls.length,0)
 await rpc('desktopGrant',{chat,level:'control'})
 assert.deepEqual(JSON.parse((await client.tool('profile_fields')).content[0].text),{names:['name']})
 const shot=await client.tool('screenshot',{windowId:7})
 assert.deepEqual([shot.content[1].type,shot.content[1].mimeType],['image','image/png'])
 const meta=JSON.parse(shot.content[0].text)
 assert.deepEqual([meta.redacted,'image' in meta],[true,false])
 assert.equal(decodePng(Buffer.from(shot.content[1].data,'base64')).width,80)
 assert.ok(existsSync(join(root,'shots',meta.captureId+'.png')))
 assert.deepEqual(JSON.parse((await client.tool('type_text',{windowId:7,ref:'5',text:'{{name}}'})).content[0].text),{ok:true})
 assert.equal(f.last('type').text,'张三丰')
 assert.match((await client.tool('press_key',{windowId:7,key:'enter'})).content[0].text,GUARDED)
 // 令牌不符或没有对话编号时不执行。
 const forged=join(root,'forged.json');writeFileSync(forged,JSON.stringify({...JSON.parse(readFileSync(ipcFile,'utf8')),token:'0'.repeat(48)}))
 const before=f.calls.length
 assert.ok((await mcp(t,{PHARNESS_IPC_FILE:forged,PHARNESS_CHAT:String(chat)}).tool('screenshot')).isError)
 assert.ok((await mcp(t,{PHARNESS_IPC_FILE:ipcFile}).tool('screenshot')).isError)
 assert.equal(f.calls.length,before)
 assert.deepEqual(JSON.parse((await client.tool('stop_desktop')).content[0].text),{stopped:true})
 assert.match((await client.tool('list_windows')).content[0].text,STOPPED)
 await rpc('desktopResume')
 // 关闭服务会取消待确认，且取消记录已写入数据库。
 await rpc('desktopSetPref',{risk:'ask'})
 const job=api.callDesktop(chat,'key',{windowId:7,key:'enter'});job.catch(()=>{})
 await until(async()=>(await rpc('desktopPending',{chat})).items.length)
 open=false
 await api.close()
 await assert.rejects(job,CANCELLED)
 assert.ok(!existsSync(ipcFile))
 const db=new DatabaseSync(join(root,'db.sqlite'),{readOnly:true})
 try{assert.equal(db.prepare('SELECT decision FROM desktop_audit ORDER BY id DESC').get().decision,'cancelled')}finally{db.close()}
})

test('派发助手时带上对话与项目编号',async t=>{
 const alone=castEnv({chat:3,project:null}),inProject=castEnv({chat:3,project:8})
 assert.deepEqual([alone.PHARNESS_CHAT,alone.PHARNESS_PROJECT,inProject.PHARNESS_PROJECT,castEnv().PHARNESS_CHAT],['3','','8',''])
 const root=mkdtempSync(join(TMP_BASE,'pharness-desk-env-')),seen=[]
 const api=service('',join(root,'db.sqlite'),{ask:async(...args)=>{seen.push(args);return '好'}})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const chat=await api.handle({op:'newStandalone'})
 await api.handle({op:'ask',chat,agent:'dsh',text:'你好'})
 await until(()=>seen.length)
 assert.deepEqual([Number(seen[0][4].chat),seen[0][4].project??null],[Number(chat),null])
})

test('Windows 适配器不含占用用户键鼠或切换前台窗口的调用',()=>{
 for(const file of ['win.ps1','win.mjs'])
   // \b 让 SetForegroundWindow 只匹配它自己；LockSetForegroundWindow 是临时禁止别的程序抢前台，不是切换前台。
   assert.doesNotMatch(readFileSync(new URL('./desktop/'+file,import.meta.url),'utf8'),
     /SendInput|SetCursorPos|mouse_event|keybd_event|\bSetForegroundWindow\b|ShowWindow|BringWindowToTop|SetWindowPos|SwitchToThisWindow|CopyFromScreen|SetFocus|SendKeys|Clipboard/i,file)
})

test('Windows 脚本带 BOM 且使用 LF，否则中文消息在 PowerShell 5.1 下会乱码',()=>{
 const bytes=readFileSync(new URL('./desktop/win.ps1',import.meta.url))
 assert.equal(bytes.subarray(0,3).toString('hex'),'efbbbf')
 assert.ok(!bytes.includes('\r'))
})

test('脱敏细则：多敏感串同句掩码、证件/卡号/手机/邮箱边界与资料夹值规则',()=>{
 // 具体形式与边界：手机号前 3 后 4、身份证（含小写 x 与纯数字）只留后 4、16-19 位银行卡只留后 4、邮箱首字符+•••
 assert.equal(sanitizeText('手机 13812345678 / 19900001111'),'手机 138••••5678 / 199••••1111')
 assert.equal(sanitizeText('非手机 12812345678 与 138123456789'),'非手机 12812345678 与 138123456789')
 assert.equal(sanitizeText('证件 11010519491231002x 与 110105199001011234'),'证件 ••••••••••••••002x 与 ••••••••••••••1234')
 assert.equal(sanitizeText('卡号 6222021234567890 / 62220212345678901 / 6222 0212 3456 7890 123'),'卡号 ••••7890 / ••••8901 / ••••0123')
 assert.equal(sanitizeText('十五位 123456789012345 不误伤'),'十五位 123456789012345 不误伤')
 assert.equal(sanitizeText('联系 alice+tag@sub.example.co 与 b@x.cn'),'联系 a•••@sub.example.co 与 b•••@x.cn')
 // 同一段文本包含多个敏感串与资料夹值时全部掩码，不残留原值。
 const mixed='电话13812345678和19987654321，证件11010519491231002x，卡6222-0212-3456-7890，邮箱foo.bar@a.cn与bob@b.org，密语AlphaSecret'
 const masked=sanitizeText(mixed,['AlphaSecret'])
 assert.equal(masked,'电话138••••5678和199••••4321，证件••••••••••••••002x，卡••••7890，邮箱f•••@a.cn与b•••@b.org，密语•••')
 for(const raw of ['13812345678','19987654321','11010519491231002x','6222-0212-3456-7890','foo.bar@a.cn','bob@b.org','AlphaSecret'])
   assert.ok(!masked.includes(raw),raw)
 // 资料夹值：完全相等、包含、区分大小写、带首尾空白时原串与去空白串都掩码；空值/纯空白/单字/非字符串不误伤正常文字。
 assert.equal(sanitizeText('AlphaSecret',['AlphaSecret']),'•••')
 assert.equal(sanitizeText('前缀AlphaSecret后缀',['AlphaSecret']),'前缀•••后缀')
 assert.equal(sanitizeText('AlphaSecret alphasecret',['AlphaSecret']),'••• alphasecret')
 assert.equal(sanitizeText('住址：幸福路9号 /  幸福路9号  ',['  幸福路9号  ']),'住址：••• /•••')
 assert.equal(sanitizeText('a 的 正常文本 123',['','   ','a','的','  a  ',null,undefined,123]),'a 的 正常文本 123')
})

test('窗口标题与界面树全类型脱敏：证件、卡号、手机号、邮箱与资料夹值',async t=>{
 const email='user.name@corp.test',secret='机密代号9527'
 const richWin={...WIN,title:`财务 ${PHONE} ${ID} ${CARD} ${email} ${secret}`}
 const richNodes=[
   node('0','Window',richWin.title,'',100,50,80,60),
   node('1','Edit','密码框','raw-pwd-999',110,60,20,8,{password:true}),
   node('2','Text',`联系 ${email} ${secret}`,`卡 ${CARD} 证 ${ID}`,140,60,20,8),
   node('3','Edit','电话',`主号 ${PHONE} 备号 19911112222`,110,80,20,8)]
 const s=setup(t,{level:'read',fake:{windows:[richWin],nodes:richNodes}})
 await s.rpc('desktopProfileSet',{name:'code',value:secret})
 const {windows}=await s.run('listWindows')
 const {nodes}=await s.run('getTree',{windowId:7})
 assert.equal(windows[0].title,'财务 138••••5678 ••••••••••••••002X ••••0123 u•••@corp.test •••')
 assert.deepEqual([nodes[1].password,nodes[1].value],[true,''])
 assert.equal(nodes[2].name,'联系 u•••@corp.test •••')
 assert.equal(nodes[2].value,'卡 ••••0123 证 ••••••••••••••002X')
 assert.equal(nodes[3].value,'主号 138••••5678 备号 199••••2222')
 const dump=JSON.stringify([windows,nodes,s.audits()])
 for(const raw of [PHONE,'19911112222',ID,CARD,email,secret,'raw-pwd-999'])assert.ok(!dump.includes(raw),raw)
})

test('口令框与自身窗口防护：放行高危时仍阻止且不留痕，普通输入框与点击不受影响',async t=>{
 const pharnessWin={...WIN,id:9,title:'Pharness',app:'pharness.exe',active:false}
 const s=setup(t,{fake:{windows:[{...WIN},pharnessWin]}})
 await s.rpc('desktopProfileSet',{name:'pwd',value:'MyRealPass!99'})
 s.f.nodes[1].value='适配器自带密码'
 const {nodes}=await s.run('getTree',{windowId:7})
 assert.deepEqual([nodes[1].password,nodes[1].value],[true,''])
 // desktop_risk=allow 下向口令框输入（普通文本与占位符）仍被阻止，适配器不调用，审计不留原文或展开值。
 await s.rpc('desktopSetPref',{risk:'allow'})
 for(const text of ['plain-secret','{{pwd}}']){
   await assert.rejects(s.run('type',{windowId:7,ref:'1',text}),/密码框不允许自动输入/)
   assert.deepEqual([s.last().risk,s.last().decision,s.last().detail],['block','blocked',''])
 }
 assert.equal(s.f.did('type').length,0)
 // Pharness 自身窗口在 allow 档同样被阻止，且输入内容不入审计。
 await assert.rejects(s.run('click',{windowId:9,ref:'6'}),/不能操作 Pharness 自己的窗口/)
 assert.deepEqual([s.last().risk,s.last().decision],['block','blocked'])
 await assert.rejects(s.run('type',{windowId:9,ref:'5',text:'self-secret'}),/不能操作 Pharness 自己的窗口/)
 assert.deepEqual([s.last().risk,s.last().decision,s.last().detail],['block','blocked',''])
 assert.equal(s.f.did('click').length,0)
 assert.equal(s.f.did('type').length,0)
 // 口令框之外的普通输入框（按 ref 点击/输入、按坐标点击）不受影响。
 assert.deepEqual(await s.run('click',{windowId:7,ref:'5'}),{ok:true})
 assert.deepEqual(await s.run('click',{windowId:7,x:115,y:98}),{ok:true})
 assert.deepEqual(await s.run('type',{windowId:7,ref:'5',text:'正常备注'}),{ok:true})
 assert.equal(s.f.did('click').length,2)
 assert.equal(s.f.last('type').text,'正常备注')
 assert.deepEqual([s.last().risk,s.last().decision],['control','allowed'])
 const auditDump=JSON.stringify(s.audits())
 for(const hidden of ['plain-secret','MyRealPass!99','self-secret','适配器自带密码'])assert.ok(!auditDump.includes(hidden),hidden)
})

test('风险策略三档矩阵：四类高危操作在 guard/ask/allow 下的行为与审计结论',async t=>{
 const riskyWin={...WIN,id:8,title:'Windows 设置',active:false}
 const s=setup(t,{confirmTimeoutMs:150,fake:{windows:[{...WIN},riskyWin]}})
 const cases=[
   ['click',{windowId:7,ref:'7'}],
   ['type',{windowId:7,ref:'5',text:'验证码是 8848'}],
   ['key',{windowId:7,key:'backspace'}],
   ['key',{windowId:7,key:'s',modifiers:['ctrl']}],
   ['click',{windowId:8,ref:'6'}]]
 // 1. guard：全部拦截，不挂起、不调用适配器、审计为 blocked。
 for(const [op,args] of cases){
   await assert.rejects(s.run(op,args),GUARDED)
   assert.deepEqual([s.last().op,s.last().risk,s.last().decision],[op,'guard','blocked'])
   assert.deepEqual((await s.rpc('desktopPending',{chat:s.chat})).items,[])
 }
 for(const op of ['click','type','key'])assert.equal(s.f.did(op).length,0)
 // 2. ask：普通控制动作不挂起；四类高危动作挂起且未决前不写审计，允许写 confirmed，拒绝与超时写 cancelled。
 await s.rpc('desktopSetPref',{risk:'ask'})
 assert.deepEqual(await s.run('click',{windowId:7,ref:'6'}),{ok:true})
 assert.deepEqual([s.last().risk,s.last().decision],['control','allowed'])
 assert.deepEqual(await s.run('key',{windowId:7,key:'tab',modifiers:['alt']}),{ok:true})
 assert.deepEqual([s.last().risk,s.last().decision],['control','allowed'])
 for(const [op,args] of cases){
   const beforeAudits=s.audits().length,beforeCalls=s.f.did(op).length
   const job=s.run(op,args),item=await pendingItem(s)
   assert.equal(item.op,op)
   assert.equal(s.audits().length,beforeAudits)
   assert.equal(s.f.did(op).length,beforeCalls)
   await s.rpc('desktopDecide',{id:item.id,allow:true})
   assert.deepEqual(await job,{ok:true})
   assert.equal(s.f.did(op).length,beforeCalls+1)
   assert.deepEqual([s.last().op,s.last().risk,s.last().decision],[op,'guard','confirmed'])
 }
 // ask 下拒绝与超时分别写 cancelled，且适配器不被调用。
 const denyCalls=s.f.did('key').length
 const deniedJob=s.run('key',{windowId:7,key:'backspace'});deniedJob.catch(()=>{})
 await s.rpc('desktopDecide',{id:(await pendingItem(s)).id,allow:false})
 await assert.rejects(deniedJob,CANCELLED)
 assert.deepEqual([s.last().op,s.last().risk,s.last().decision],['key','guard','cancelled'])
 await assert.rejects(s.run('click',{windowId:8,ref:'6'}),CANCELLED)
 assert.deepEqual([s.last().op,s.last().risk,s.last().decision],['click','guard','cancelled'])
 assert.equal(s.f.did('key').length,denyCalls)
 // 3. allow：四类高危动作全部直接执行，不挂起，每条审计均为 guard/allowed。
 await s.rpc('desktopSetPref',{risk:'allow'})
 for(const [op,args] of cases){
   const beforeCalls=s.f.did(op).length
   assert.deepEqual(await s.run(op,args),{ok:true})
   assert.equal(s.f.did(op).length,beforeCalls+1)
   assert.deepEqual([s.last().op,s.last().risk,s.last().decision],[op,'guard','allowed'])
 }
 assert.deepEqual((await s.rpc('desktopPending',{chat:s.chat})).items,[])
})

test('审计与待确认预览脱敏：敏感文本只留前 40 字、占位符不展开、资料夹列表只返字段名',async t=>{
 const s=setup(t),real='绝密卡号99887766'
 await s.rpc('desktopProfileSet',{name:'secret',value:real})
 const list=await s.rpc('desktopProfileList')
 assert.deepEqual(Object.keys(list),['names'])
 assert.deepEqual(list,{names:['secret']})
 assert.deepEqual(await s.run('profileList'),{names:['secret']})
 const longSensitive='验证码通知：'+'甲'.repeat(45)+'TAIL_LEAK'
 const longTemplate='请支付给 {{secret}}，说明：'+'乙'.repeat(45)+'TAIL_HIDE'
 // ask 模式下：待确认的 textPreview、detail 与落库审计都只保留前 40 字加省略号，占位符不展开。
 await s.rpc('desktopSetPref',{risk:'ask'})
 for(const [text,expectedSent] of [[longSensitive,longSensitive],[longTemplate,longTemplate.replace('{{secret}}',real)]]){
   const job=s.run('type',{windowId:7,ref:'5',text}),item=await pendingItem(s)
   const head=Array.from(text).slice(0,40).join('')+'…'
   assert.equal(item.textPreview,head)
   assert.equal(item.detail,head)
   await s.rpc('desktopDecide',{id:item.id,allow:true})
   await job
   assert.equal(s.f.last('type').text,expectedSent)
   assert.equal(s.last().detail,head)
 }
 // allow 模式下敏感文本审计同样只留前 40 字，占位符仍保留原文。
 await s.rpc('desktopSetPref',{risk:'allow'})
 await s.run('type',{windowId:7,ref:'5',text:longTemplate})
 assert.equal(s.last().detail,Array.from(longTemplate).slice(0,40).join('')+'…')
 assert.equal(s.f.last('type').text,longTemplate.replace('{{secret}}',real))
 const leaked=JSON.stringify([s.audits(),list,await s.rpc('desktopState'),s.store.call({op:'desktopPrefs'})])
 for(const hidden of [real,'TAIL_LEAK','TAIL_HIDE'])assert.ok(!leaked.includes(hidden),hidden)
})

test('截图涂黑边界：多区域与区外保原色、越界裁剪、零/负尺寸忽略、非 PNG 与非法坐标不发图',async t=>{
 // 在原始 PNG 中注入 tEXt 元数据，确认涂黑重编码后不会泄露附加块。
 const basePng=encodePng(picture())
 const textBody=Buffer.from('Comment\0PNG_META_SECRET')
 const textHead=Buffer.alloc(8),textTail=Buffer.alloc(4)
 textHead.writeUInt32BE(textBody.length,0);textHead.write('tEXt',4,'latin1')
 textTail.writeUInt32BE(crc32(Buffer.concat([Buffer.from('tEXt'),textBody])),0)
 const pngWithMeta=Buffer.concat([basePng.subarray(0,-12),textHead,textBody,textTail,basePng.subarray(-12)])
 const multiNodes=[
   node('0','Window','窗','',100,50,80,60),
   node('1','Edit','密码','',105,55,10,8,{password:true}),
   node('2','Text','邮箱 u@a.cn','',96,48,10,8), // 部分越界：裁剪为 (0..6, 0..6)
   node('3','TextField','表单','已填值',130,65,12,8),
   node('4','Document','文档','正文',150,80,10,8),
   node('5','Edit','宽为零','有值',120,90,0,8),
   node('6','Edit','高为零','有值',120,90,8,0),
   node('7','Edit','负尺寸','有值',120,90,-5,8),
   node('8','Edit','完全越界','有值',300,300,10,10)]
 const s=setup(t,{level:'read',redactPad:0,fake:{nodes:multiNodes,png:pngWithMeta}})
 const shot=await s.run('screenshot',{windowId:7})
 assert.deepEqual([shot.sent,shot.redacted,shot.redactions],[true,true,4])
 const outBuf=Buffer.from(shot.image.data,'base64')
 assert.ok(!outBuf.includes('PNG_META_SECRET'))
 const orig=decodePng(pngWithMeta),out=decodePng(outBuf)
 const covered=(x,y)=>(x>=5&&x<15&&y>=5&&y<13)||(x>=0&&x<6&&y>=0&&y<6)||(x>=30&&x<42&&y>=15&&y<23)||(x>=50&&x<60&&y>=30&&y<38)
 for(let y=0;y<60;y++)for(let x=0;x<80;x++){
   const at=(y*80+x)*4
   assert.equal(out.data.readUInt32BE(at),covered(x,y)?0x000000ff:orig.data.readUInt32BE(at),x+','+y)
 }
 // 非 PNG 数据、非法坐标（NaN/Infinity）、窗口零尺寸均不发图。
 for(const [patch,note] of [
   [{png:Buffer.from('NOT_A_PNG_PAYLOAD')},/格式无法脱敏/],
   [{nodes:[multiNodes[0],{...multiNodes[1],x:Number.NaN}]},/无法定位/],
   [{nodes:[multiNodes[0],{...multiNodes[1],y:Number.POSITIVE_INFINITY}]},/无法定位/],
   [{windows:[{...WIN,w:0}]},/无法定位/]]){
   const old={windows:s.f.windows,nodes:s.f.nodes,png:s.f.png}
   Object.assign(s.f,patch)
   const bad=await s.run('screenshot',{windowId:7})
   assert.deepEqual([bad.sent,bad.redacted,'image' in bad],[false,false,false])
   assert.match(bad.note,note)
   Object.assign(s.f,old)
 }
 // 本地落盘的非 PNG 截图读取时返回安全中文错误。
 const badShot=await s.run('screenshot',{windowId:7})
 writeFileSync(join(s.captures,badShot.captureId+'.png'),Buffer.from('corrupted'))
 await assert.rejects(s.rpc('desktopCapture',{id:badShot.captureId}),/截图文件已损坏/)
})

test('MCP 安全边界：工具顺序与严格 schema、未授权返回中文错误不崩溃、令牌错误拒绝、未发图无 image 块',async t=>{
 const root=mkdtempSync(join(TMP_BASE,'pharness-desk-mcp-')),f=fake()
 const api=service('',join(root,'db.sqlite'),{desktopOptions:{adapter:f.adapter,capturesDir:join(root,'shots')}})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const rpc=(op,args={})=>api.handle({op,...args}),chat=Number(await rpc('newStandalone'))
 await api.startIpc()
 const ipcFile=join(root,'desktop','ipc.json')
 const client=mcp(t,{PHARNESS_IPC_FILE:ipcFile,PHARNESS_CHAT:String(chat)})
 // 工具列表顺序固定，且每个工具 schema 禁用额外属性。
 const {tools}=await client.ask('tools/list')
 assert.deepEqual(tools.map(x=>x.name),['desktop_status','list_windows','get_ui_tree','screenshot','profile_fields','focus_window','click','type_text','press_key','scroll','stop_desktop'])
 for(const spec of tools)assert.equal(spec.inputSchema.additionalProperties,false,spec.name)
 // 未授权对话调用读写工具均返回 isError+中文消息，不抛 JSON-RPC 异常，进程保持可用。
 for(const [name,args] of [
   ['desktop_status',{}],['list_windows',{}],['get_ui_tree',{windowId:7}],['screenshot',{windowId:7}],['profile_fields',{}],
   ['focus_window',{windowId:7}],['click',{windowId:7,ref:'6'}],['type_text',{windowId:7,ref:'5',text:'hi'}],
   ['press_key',{windowId:7,key:'a'}],['scroll',{windowId:7,direction:'down',amount:1}]]){
   const res=await client.tool(name,args)
   assert.equal(res.isError,true,name)
   assert.match(res.content[0].text,UNAUTHORIZED,name)
 }
 assert.equal(f.calls.length,0)
 assert.deepEqual(await client.ask('ping'),{})
 // 畸形非通知包返回 -32600，响应包忽略，不影响后续调用。
 assert.equal((await client.ask(undefined)).error.code,-32600)
 client.send('{"jsonrpc":"2.0","id":999,"result":{}}')
 assert.deepEqual(await client.ask('ping'),{})
 // IPC token 不匹配时返回中文校验失败错误，不调用适配器，MCP 进程不退出。
 const forged=join(root,'forged.json')
 writeFileSync(forged,JSON.stringify({...JSON.parse(readFileSync(ipcFile,'utf8')),token:'f'.repeat(48)}))
 const badClient=mcp(t,{PHARNESS_IPC_FILE:forged,PHARNESS_CHAT:String(chat)})
 await rpc('desktopGrant',{chat,level:'read'})
 const rejected=await badClient.tool('list_windows')
 assert.deepEqual(rejected,{isError:true,content:[{type:'text',text:'桌面服务校验失败'}]})
 assert.equal(f.calls.length,0)
 assert.deepEqual(await badClient.ask('ping'),{})
 // 截图未发送图像（image=off）时只返回文本元数据，不附带 image 块。
 await rpc('desktopSetPref',{image:'off'})
 const noImg=await client.tool('screenshot',{windowId:7})
 assert.equal(noImg.isError,undefined)
 assert.equal(noImg.content.length,1)
 assert.equal(JSON.parse(noImg.content[0].text).sent,false)
})

test('只读/停止/恢复与删对话清理：停止后读写全拒、恢复后复通、删对话清授权并取消待确认而保留审计',async t=>{
 const s=setup(t,{level:'read'})
 // 只读级别下五类只读操作全部可用，五类操作类 op 全部被拒并写入 denied 审计、不调适配器。
 assert.equal((await s.run('status')).level,'read')
 assert.equal((await s.run('listWindows')).windows.length,1)
 assert.equal((await s.run('getTree',{windowId:7})).nodes.length,NODES.length)
 assert.equal((await s.run('screenshot',{windowId:7})).sent,true)
 assert.deepEqual(await s.run('profileList'),{names:[]})
 const controlOps=[['focus',{windowId:7}],['click',{windowId:7,ref:'6'}],['type',{windowId:7,ref:'5',text:'hi'}],
   ['key',{windowId:7,key:'a'}],['scroll',{windowId:7,direction:'down',amount:1}]]
 for(const [op,args] of controlOps){
   await assert.rejects(s.run(op,args),/只有只读权限/)
   assert.deepEqual([s.last().op,s.last().decision],[op,'denied'])
 }
 for(const [op] of controlOps)assert.equal(s.f.did(op).length,0)
 // 提权后调用 desktopStop：全部只读与控制操作均被拒绝且不调适配器；恢复后读写均恢复正常。
 await s.rpc('desktopGrant',{chat:s.chat,level:'control'})
 await s.rpc('desktopStop')
 const callsBeforeStop=s.f.calls.length
 const readOps=[['status',{}],['listWindows',{}],['getTree',{windowId:7}],['screenshot',{windowId:7}],['profileList',{}]]
 for(const [op,args] of [...readOps,...controlOps]){
   await assert.rejects(s.run(op,args),STOPPED,op)
   assert.deepEqual([s.last().op,s.last().decision],[op,'denied'])
 }
 assert.equal(s.f.calls.length,callsBeforeStop)
 await s.rpc('desktopResume')
 assert.equal((await s.run('listWindows')).windows.length,1)
 assert.deepEqual(await s.run('click',{windowId:7,ref:'6'}),{ok:true})
 assert.deepEqual(await s.run('type',{windowId:7,ref:'5',text:'ok'}),{ok:true})
 // 删除对话：级联删除 desktop_grants，取消该对话挂起的待确认操作（即使点击允许也不执行），审计记录按表结构保留直至手动清空。
 const chat2=Number(s.store.call({op:'newStandalone'}))
 await s.rpc('desktopGrant',{chat:chat2,level:'control'})
 await s.run('listWindows',{},chat2)
 await s.rpc('desktopSetPref',{risk:'ask'})
 const pendingJob=s.run('key',{windowId:7,key:'enter'},chat2);pendingJob.catch(()=>{})
 const item=await until(async()=>(await s.rpc('desktopPending',{chat:chat2})).items[0])
 s.store.call({op:'delete',chat:chat2})
 assert.ok(!s.store.call({op:'desktopPrefs'}).grants.some(g=>g.chat===chat2))
 await assert.rejects(s.rpc('desktopPending',{chat:chat2}),/当前对话不存在/)
 await s.rpc('desktopDecide',{id:item.id,allow:true})
 await assert.rejects(pendingJob,CANCELLED)
 assert.equal(s.f.did('key').length,0)
 assert.ok(s.audits().some(x=>x.chat===chat2))
 assert.ok((await s.rpc('desktopAuditClear')).cleared>0)
 assert.deepEqual((await s.rpc('desktopAudit')).items,[])
})

test('常驻桌面会话按 id 认领结果，超时或崩溃后重启，停止时清理',async t=>{
 const children=[]
 const spawnChild=()=>{
  const child=new EventEmitter()
  child.stdin={write:s=>{child.written=(child.written||'')+s;return true},on(){}}
  child.stdout=new EventEmitter();child.stdout.setEncoding=()=>{}
  child.kill=()=>{child.killed=true}
  children.push(child)
  return child
 }
 const session=createSession({spawnChild})
 // 一次会话处理多个请求；结果可以乱序回来，也可能被拆成半行。
 const a=session.ask('status',{},1000),b=session.ask('listWindows',{},1000)
 const reqs=children[0].written.trim().split('\n').map(l=>JSON.parse(l))
 assert.equal(reqs.length,2);assert.equal(reqs[0].op,'status');assert.equal(reqs[1].op,'listWindows')
 assert.match(reqs[0].id+'',/^\d+$/)
 children[0].stdout.emit('data','{"id":'+reqs[1].id+',"ok":true,"wind')
 children[0].stdout.emit('data','ows":[]}\n')
 assert.deepEqual(await b,{id:reqs[1].id,ok:true,windows:[]})
 children[0].stdout.emit('data','{"id":'+reqs[0].id+',"read":true}\n')
 assert.equal((await a).read,true)
 assert.equal(session.starts,1,'同一个会话处理多个请求')
 // 超时：整个会话作废并杀掉进程，下一次请求重新启动。
 await assert.rejects(session.ask('getTree',{},20),e=>e.code==='timeout')
 assert.equal(children[0].killed,true)
 session.ask('status',{},1000).catch(()=>{})
 assert.equal(session.starts,2,'超时后重新启动')
 // 崩溃：挂起的请求如实失败，不假装成功。
 const pending=session.ask('status',{},1000)
 children[1].emit('close',1)
 await assert.rejects(pending,e=>e.code==='stopped')
 // 停止：清掉自己启动的会话进程。
 session.ask('status',{},1000).catch(()=>{})
 session.stop()
 assert.equal(children[2].killed,true)
 assert.equal(session.alive,false)
})

test('桌面请求把非 ASCII 全部转义，结果解析容忍 BOM 与杂音',()=>{
 const line=encodeRequest({op:'type',text:'你好 A'})
 assert.equal(line.endsWith('\n'),true)
 assert.equal(/[\u007f-\uffff]/.test(line),false,'没有裸的非 ASCII 字符')
 assert.deepEqual(JSON.parse(line),{op:'type',text:'你好 A'})
 assert.deepEqual(lastJson('\uFEFF{"id":1,"ok":true}\n'),{id:1,ok:true})
 assert.deepEqual(lastJson('警告\n{"id":2}\n'),{id:2})
 assert.equal(lastJson('没有 JSON'),undefined)
})

test('截图涂黑：文字识别出的敏感词并入涂黑，普通词不动',async t=>{
 // 画布上的卡号：界面树里没有对应节点，只有文字识别能看到。
 const s=setup(t,{level:'read',redactPad:0,fake:{ocr:[{text:CARD,x:65,y:5,w:12,h:6},{text:'普通文字',x:2,y:55,w:8,h:4}]}})
 await s.rpc('desktopProfileSet',{name:'address',value:'幸福路 9 号'})
 const shot=await s.run('screenshot',{windowId:7})
 assert.deepEqual([shot.sent,shot.redacted,shot.redactions],[true,true,5],'四类界面敏感区域加一处画布卡号')
 const image=decodePng(Buffer.from(shot.image.data,'base64')),original=decodePng(s.f.png)
 for(let y=5;y<11;y++)for(let x=65;x<77;x++)assert.equal(image.data.readUInt32BE((y*80+x)*4),0x000000ff,'卡号位置涂黑')
 for(let y=55;y<59;y++)for(let x=2;x<10;x++)assert.equal(image.data.readUInt32BE((y*80+x)*4),original.data.readUInt32BE((y*80+x)*4),'普通文字保持原样')
 assert.equal(s.f.did('ocr').length,1)
})

test('截图涂黑：文字识别不可用时照旧按界面树结果发图，不因此拒绝',async t=>{
 const s=setup(t,{level:'read',redactPad:0,fake:{ocrError:Object.assign(new Error('系统没有可用的文字识别语言包'),{code:'ocr_unavailable'})}})
 await s.rpc('desktopProfileSet',{name:'address',value:'幸福路 9 号'})
 const shot=await s.run('screenshot',{windowId:7})
 assert.deepEqual([shot.sent,shot.redacted,shot.redactions],[true,true,4])
})

test('界面树缓存：同一窗口短时间复用，输入动作之后重新读取',async t=>{
 const s=setup(t,{level:'control'})
 await s.run('getTree',{windowId:7})
 await s.run('getTree',{windowId:7})
 assert.equal(s.f.did('getTree').length,1,'第二次读命中缓存')
 await s.run('click',{windowId:7,ref:'6'})
 await s.run('getTree',{windowId:7})
 // 动作之前核对是不是登录页读一次，动作之后再读一次。
 assert.equal(s.f.did('getTree').length,3,'动作之后重新读取')
})

test('填表计划：只给占位符，密码与验证码类字段列在跳过里',async t=>{
 const FILL=[
  node('0','Window','表单','',100,50,80,60),
  node('1','Edit','姓名','',110,60,20,8),
  node('2','Edit','手机号','',140,60,20,8),
  node('3','Edit','密码','',110,80,20,8,{password:true}),
  node('4','Edit','验证码','',140,80,20,8),
  node('5','Edit','备注','',110,95,20,8)]
 const s=setup(t,{level:'read',fake:{nodes:FILL}})
 await s.rpc('desktopProfileSet',{name:'name',value:'张三'})
 await s.rpc('desktopProfileSet',{name:'phone',value:PHONE})
 const r=await s.run('formPlan',{windowId:7})
 assert.deepEqual(r.plan.map(p=>[p.ref,p.placeholder]),[['1','{{name}}'],['2','{{phone}}']])
 assert.deepEqual(r.skipped.map(x=>[x.ref,x.reason]),[['3','password'],['4','sensitive_field']])
 const text=JSON.stringify(r)
 assert.ok(!text.includes('张三')&&!text.includes(PHONE),'计划里没有真实值')
})

test('快指令：只解析唯一明确的短句，复合句与未知句交给模型',async t=>{
 const s=setup(t,{level:'read'})
 assert.deepEqual(await s.run('reflex',{input:'向下滚 5'}),{fast:true,op:'scroll',args:{direction:'down',amount:5}})
 assert.deepEqual(await s.run('reflex',{input:'回到顶部'}),{fast:true,op:'key',args:{key:'home',modifiers:['ctrl']}})
 assert.deepEqual(await s.run('reflex',{input:'把这段话翻译成英文然后发出去'}),{fast:false,reason:'no_match'})
 assert.deepEqual(await s.run('reflex',{input:'向下滚 5 然后点击确定'}),{fast:false,reason:'no_match'})
 assert.deepEqual(await s.run('reflex',{input:'点击 #3'}),{fast:false,reason:'unsupported',op:'click_mark'})
 assert.equal(s.f.did('scroll').length+s.f.did('key').length,0,'解析不执行任何动作')
})

test('截图标记：脱敏图上按界面树与文字识别给可点控件编号，涂黑区域不编号',async t=>{
 const s=setup(t,{level:'read',redactPad:0,fake:{ocr:[{text:'提交',x:65,y:5,w:12,h:6},{text:CARD,x:2,y:55,w:8,h:4}]}})
 await s.rpc('desktopProfileSet',{name:'address',value:'幸福路 9 号'})
 const shot=await s.run('screenshot',{windowId:7,markImage:true})
 assert.equal(shot.sent,true)
 assert.equal(shot.redactions,5)
 assert.deepEqual(shot.marks.map(m=>m.id),shot.marks.map((_,i)=>i+1),'编号从 1 连续')
 // 口令、电话、说明三处被涂黑，不编号；确定按钮照常编号；文字识别的「提交」也在。
 assert.ok(!shot.marks.some(m=>['1','2','3'].includes(String(m.ref))),'涂黑区域不编号')
 assert.ok(shot.marks.some(m=>m.ref==='6'&&m.source==='uia'))
 assert.ok(shot.marks.some(m=>m.source==='ocr'&&m.label==='提交'))
 assert.ok(!shot.marks.some(m=>m.label.includes(CARD)),'敏感文字不进入编号')
 assert.ok(!JSON.stringify(shot.marks).includes(PHONE))
 // 涂黑仍然生效：口令框位置是纯黑；编号边框改写了「确定」按钮的边角像素。
 const image=decodePng(Buffer.from(shot.image.data,'base64')),original=decodePng(s.f.png)
 assert.equal(image.data.readUInt32BE((12*80+12)*4),0x000000ff)
 assert.notEqual(image.data.readUInt32BE((45*80+40)*4),original.data.readUInt32BE((45*80+40)*4),'编号图上有边框')
 // 不请求编号图时，发出的脱敏图不被标注改写。
 const plain=await s.run('screenshot',{windowId:7})
 assert.equal(plain.marks.length,shot.marks.length)
 const plainImg=decodePng(Buffer.from(plain.image.data,'base64'))
 assert.equal(plainImg.data.readUInt32BE((45*80+40)*4),original.data.readUInt32BE((45*80+40)*4),'默认图不画边框')
 assert.notEqual(plain.image.data,shot.image.data)
 assert.match(JSON.stringify(s.last()),/涂黑 5 处，标记 \d+ 个/)
})

const driveFake=()=>{
 const calls=[]
 const adapter={platform:'test-drive',
  click:a=>{calls.push(['click',a]);return {via:'drive',focused:true}},
  type:a=>{calls.push(['type',a]);return {via:'drive',focused:true}},
  key:a=>{calls.push(['key',a]);return {via:'drive',focused:true}},
  scroll:a=>{calls.push(['scroll',a]);return {via:'drive',focused:true}},
  stop(){}}
 return {adapter,calls,last:()=>calls.at(-1)}
}

test('接管输入：默认关闭；开启后每次都要在场确认，物理输入走独立适配器，硬禁不因此放宽',async t=>{
 const drive=driveFake()
 const s=setup(t,{level:'control',driveAdapter:drive.adapter})
 // 默认关闭：照旧后台执行，后台适配器收不到 mode，审计 via 为空。
 assert.deepEqual(await s.run('key',{windowId:7,key:'a'}),{ok:true})
 assert.deepEqual(s.f.last('key'),{windowId:7,key:'a',modifiers:[]})
 assert.equal(s.last().via,'')
 assert.equal(drive.calls.length,0)
 // 开启后：即使风险策略是 allow，也要人在场确认；确认之前不执行。
 await s.rpc('desktopSetPref',{drive:'on',risk:'allow'})
 const job=s.run('key',{windowId:7,key:'a'})
 const item=await pendingItem(s)
 assert.equal(item.via,'drive')
 assert.equal(drive.calls.length,0,'确认之前不执行')
 assert.deepEqual(await s.rpc('desktopDecide',{id:item.id,allow:true}),{ok:true})
 assert.deepEqual(await job,{ok:true,via:'drive'})
 assert.deepEqual(drive.last(),['key',{windowId:7,key:'a',modifiers:[],mode:'drive'}])
 assert.equal(s.f.did('key').length,1,'后台适配器没有被调用')
 assert.deepEqual([s.last().via,s.last().decision],['drive','confirmed'])
 // 密码框照旧硬禁：接管不绕过，被拦截的操作也不会记成接管。
 await assert.rejects(s.run('type',{windowId:7,ref:'1',text:'abc'}),/密码框/)
 assert.equal(drive.calls.length,1)
 assert.equal(s.last().via,'')
 // 高危动作照旧受本地策略约束：guard 设置下不因接管而放行。
 await s.rpc('desktopSetPref',{risk:'guard'})
 await assert.rejects(s.run('key',{windowId:7,key:'enter'}),/本地安全策略拦截/)
 assert.equal(drive.calls.length,1)
 // 无人确认时超时取消，不执行。
 await s.rpc('desktopSetPref',{risk:'allow'})
 const late=s.run('key',{windowId:7,key:'b'})
 await pendingItem(s)
 await assert.rejects(late,/未确认/)
 assert.equal(drive.calls.length,1)
 // 关闭后回到后台路径。
 await s.rpc('desktopSetPref',{drive:'off'})
 assert.deepEqual(await s.run('key',{windowId:7,key:'c'}),{ok:true})
 assert.equal(drive.calls.length,1)
 assert.equal(s.f.did('key').length,2)
})

test('接管输入：没有实现时直接拒绝，不会退回后台路径冒充接管',async t=>{
 const s=setup(t,{level:'control',driveAdapter:null})
 await s.rpc('desktopSetPref',{drive:'on',risk:'allow'})
 await assert.rejects(s.run('key',{windowId:7,key:'a'}),/没有接管输入的实现/)
 assert.equal(s.f.did('key').length,0)
 assert.equal(s.last().via,'')
 assert.equal((await s.rpc('desktopPending',{chat:s.chat})).items.length,0,'不会先问用户再失败')
})

test('接管输入：按控件编号操作时先换算成屏幕坐标，定位不了就拒绝',async t=>{
 const drive=driveFake()
 const s=setup(t,{level:'control',driveAdapter:drive.adapter})
 await s.rpc('desktopSetPref',{drive:'on',risk:'allow'})
 await s.run('getTree',{windowId:7})
 // 控件 2 的窗口坐标是 140,60,20x8，窗口在 100,50：屏幕中心应为 250,114。
 const job=s.run('click',{windowId:7,ref:'2'})
 const item=await pendingItem(s)
 await s.rpc('desktopDecide',{id:item.id,allow:true})
 assert.deepEqual(await job,{ok:true,via:'drive'})
 assert.deepEqual(drive.last(),['click',{windowId:7,ref:'2',expect:{role:'Text',name:'电话 '+PHONE},mode:'drive',x:250,y:114}])
 // 直接给坐标时不换算。
 const direct=s.run('scroll',{windowId:7,direction:'down',amount:2,x:300,y:200})
 const item2=await pendingItem(s)
 await s.rpc('desktopDecide',{id:item2.id,allow:true})
 await direct
 assert.deepEqual(drive.last(),['scroll',{windowId:7,direction:'down',amount:2,x:300,y:200,mode:'drive'}])
 // 没有坐标也没有窗口信息时拒绝，不猜位置。
 const noWindow=s.run('click',{windowId:9,ref:'2'})
 await assert.rejects(noWindow,/窗口不存在/)
 assert.equal(drive.calls.length,2)
})

test('登录、密码、两步验证与人机验证判定：命中真实场景，不误报正文和单个登录按钮',()=>{
 const hit=(windowInfo,nodes=[])=>detectDesktopHandoff({windowInfo,nodes})?.reason??null
 // 登录页：账号 + 密码框 + 登录按钮；或邮箱 + 登录按钮；或扫码登录；或明确登录窗口标题。
 assert.equal(hit({title:'GitHub'},[
  node('0','Window','GitHub','',0,0,400,300),
  node('1','Edit','Username','',10,40,200,24),
  node('2','Edit','Password','',10,70,200,24,{password:true}),
  node('3','Button','Sign in','',10,110,80,28),
 ]),'login')
 assert.equal(hit({title:'示例站点'},[
  node('0','Window','示例站点','',0,0,400,300),
  node('1','Edit','邮箱','',10,40,200,24),
  node('2','Button','登录','',10,80,80,28),
 ]),'login')
 assert.equal(hit({title:'微信登录'},[
  node('0','Window','微信登录','',0,0,300,360),
  node('1','Text','请使用手机扫码登录','',10,200,200,20),
 ]),'login')
 // 纯密码解锁对话框（唯一输入框是密码框，或标题明确要求输入密码）。
 assert.equal(hit({title:'保险箱'},[
  node('0','Window','保险箱','',0,0,300,200),
  node('1','Edit','主密码','',10,40,200,24,{password:true}),
  node('2','Button','确定','',10,80,60,24),
 ]),'password')
 assert.equal(hit({title:'Enter Password'},[]),'password')
 // 两步验证：短信验证码 / 动态码输入框、发送验证码按钮、两步验证标题。
 assert.equal(hit({title:'账户'},[
  node('0','Window','账户','',0,0,400,300),
  node('1','Edit','短信验证码','',10,40,160,24),
  node('2','Button','验证','',180,40,60,24),
 ]),'two_factor')
 assert.equal(hit({title:'Two-factor authentication'},[
  node('0','Window','Two-factor authentication','',0,0,400,300),
  node('1','Edit','6-digit code','',10,40,160,24),
 ]),'two_factor')
 // 人机验证：标题、勾选框、滑块提示、图形验证码。
 assert.equal(hit({title:'Just a moment...'},[
  node('0','Window','Just a moment...','',0,0,400,300),
  node('1','CheckBox','Verify you are human','',10,40,200,24),
 ]),'captcha')
 assert.equal(hit({title:'安全验证'},[
  node('0','Window','安全验证','',0,0,320,240),
  node('1','Text','向右滑动完成拼图验证','',10,80,200,20),
 ]),'captcha')
 assert.equal(hit({title:'提交表单'},[
  node('0','Window','提交表单','',0,0,400,300),
  node('1','Edit','图形验证码','',10,40,120,24),
  node('2','Button','换一张','',140,40,60,24),
 ]),'captcha')

 // ---- 误报样例：以下情况都不得暂停 ----
 // 1. 普通页面右上角只有一个“登录”按钮和搜索框。
 assert.equal(hit({title:'首页 - 百科'},[
  node('0','Window','首页 - 百科','',0,0,800,600),
  node('1','Edit','搜索','',100,10,300,24),
  node('2','Button','登录','',700,10,60,24),
  node('3','Text','今日推荐','',20,60,100,20),
 ]),null)
 // 2. 正文/文档/输入框内容里提到“密码”“验证码”“登录”，但没有对应控件角色。
 assert.equal(hit({title:'记事本'},[
  node('0','Window','记事本','',0,0,600,400),
  node('1','Document','正文','忘记密码请联系管理员，输入验证码后再登录。',10,30,580,300),
  node('2','Text','如果忘记密码或收不到短信验证码，请查看下方帮助文档并联系技术支持处理。','',10,340,560,20),
  node('3','Button','保存','',10,370,60,24),
 ]),null)
 // 3. 编辑器/文档窗口标题里包含“密码”“登录”字样，没有密码框和验证码控件。
 assert.equal(hit({title:'密码管理指南.md - 记事本'},[
  node('0','Window','密码管理指南.md - 记事本','',0,0,600,400),
  node('1','Edit','编辑区','密码要定期更换',10,30,580,300),
  node('2','Button','保存','',10,350,60,24),
 ]),null)
 // 4. 隐藏的密码框不触发。
 assert.equal(hit({title:'商城首页'},[
  node('0','Window','商城首页','',0,0,800,600),
  node('1','Edit','密码','',10,10,100,24,{password:true,visible:false}),
  node('2','Edit','搜索商品','',100,10,300,24),
  node('3','Button','登录','',700,10,60,24),
 ]),null)
 // 5. 聊天窗口里的正文消息提到验证码。
 assert.equal(hit({title:'聊天记录'},[
  node('0','Window','聊天记录','',0,0,500,400),
  node('1','Text','对方说：刚收到验证码不要发给陌生人，注意防诈骗','',10,40,400,20),
  node('2','Edit','输入消息','',10,340,360,24),
  node('3','Button','发送','',380,340,60,24),
 ]),null)
 // 6. 普通设置页只有一个“修改密码”链接。
 assert.equal(hit({title:'个人资料'},[
  node('0','Window','个人资料','',0,0,500,400),
  node('1','Edit','昵称','小明',10,40,200,24),
  node('2','Hyperlink','修改密码','',10,80,80,20),
  node('3','Button','保存','',10,120,60,24),
 ]),null)
 // 7. 可滚动普通表单把上方普通输入框滚出视口（visible:false 但仍有尺寸）时，下方口令框不误判为纯密码解锁窗。
 assert.equal(hit({title:'服务配置'},[
  node('0','Window','服务配置','',0,0,480,360),
  node('1','text','输入框','',20,-20,400,32,{visible:false}),
  node('2','password text','口令','',20,18,400,32,{password:true,visible:true}),
  node('3','push button','测试按钮','',20,60,100,28),
 ]),null)
 // 8. 滚动出视口的是账号输入框时，仍属于登录页，不能漏判。
 assert.equal(hit({title:'服务配置'},[
  node('0','Window','服务配置','',0,0,480,360),
  node('1','text','用户名','',20,-20,400,32,{visible:false}),
  node('2','password text','口令','',20,18,400,32,{password:true,visible:true}),
 ]),'login')
 // 9. 零尺寸或禁用的隐藏输入框不算有效普通输入，纯密码解锁窗照常暂停。
 assert.equal(hit({title:'保险箱'},[
  node('0','Window','保险箱','',0,0,300,200),
  node('1','Edit','隐藏占位','',0,0,0,0,{visible:false}),
  node('2','Edit','禁用输入','',10,10,100,24,{visible:false,enabled:false}),
  node('3','Edit','主密码','',10,40,200,24,{password:true,visible:true}),
  node('4','Button','确定','',10,80,60,24),
 ]),'password')
})

test('可滚动表单：滚出普通输入框后不误触发密码暂停，后续带坐标滚动照常送达',async t=>{
 const formWin={...WIN,id:19,title:'测试表单'}
 const beforeScroll=[
  node('0','window','测试表单','',0,0,480,360),
  node('1','text','输入框','',20,24,420,32,{visible:true}),
  node('2','password text','口令','',20,64,420,32,{password:true,visible:true}),
  node('3','push button','测试按钮','',20,110,100,28,{visible:true}),
 ]
 const afterScroll=[
  node('0','window','测试表单','',0,0,480,360),
  node('1','text','输入框','',20,-30,420,32,{visible:false}),
  node('2','password text','口令','',20,10,420,32,{password:true,visible:true}),
  node('3','push button','测试按钮','',20,56,100,28,{visible:true}),
 ]
 const s=setup(t,{level:'control',fake:{windows:[formWin],nodes:beforeScroll,reply:{ok:true,via:'atspi'}}})
 const s1=await s.run('scroll',{windowId:19,direction:'down',amount:2})
 assert.deepEqual(s1,{ok:true,via:'atspi'})
 s.f.nodes=afterScroll
 const tree=await s.run('getTree',{windowId:19})
 assert.equal(tree.paused,undefined)
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).handoff,null)
 const s2=await s.run('scroll',{windowId:19,direction:'down',amount:2,x:230,y:40})
 assert.deepEqual(s2,{ok:true,via:'atspi'})
 assert.equal(s.f.did('scroll').length,2)
})

test('登录和验证码暂停：登录窗口不执行动作，读树带提示且仍脱敏，继续或界面恢复后才能做',async t=>{
 const loginWin={...WIN,id:12,title:'登录 - 示例账号 '+PHONE}
 const loginNodes=[
  node('0','Window',loginWin.title,'',100,50,300,200),
  node('1','Edit','账号','alice@example.com',120,80,180,24),
  node('2','Edit','密码','raw-secret',120,115,180,24,{password:true}),
  node('3','Button','登录','',120,150,80,28),
 ]
 const s=setup(t,{level:'control',fake:{windows:[loginWin],nodes:loginNodes}})
 // 读到界面树后：仍按脱敏规则返回，同时标记暂停并写入对话可见状态。
 const tree=await s.run('getTree',{windowId:12})
 assert.equal(tree.paused,true)
 assert.equal(tree.needsHuman,true)
 assert.equal(tree.handoff.reason,'login')
 assert.match(tree.handoff.message,/请你来完成/)
 assert.ok(!JSON.stringify(tree).includes(PHONE)&&!JSON.stringify(tree).includes('raw-secret'))
 assert.equal(tree.nodes[2].value,'')
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).handoff?.reason,'login')
 // 点击、输入、按键都不执行动作，返回“请你来完成”。
 for(const [op,args] of [['click',{windowId:12,ref:'3'}],['type',{windowId:12,ref:'1',text:'bob'}],['key',{windowId:12,key:'a'}]]){
  const res=await s.run(op,args)
  assert.equal(res.ok,false,op)
  assert.equal(res.paused,true,op)
  assert.equal(res.needsHuman,true,op)
  assert.match(res.message,/请你来完成/,op)
 }
 assert.equal(s.f.did('click').length+s.f.did('type').length+s.f.did('key').length,0,'暂停期间零动作执行')
 // 密码框本身在任何情况下仍直接阻止。
 await assert.rejects(s.run('type',{windowId:12,ref:'2',text:'abc'}),/密码框不允许自动输入/)
 // 用户点“继续”后：状态清除，可以执行下一步。
 assert.deepEqual(await s.rpc('desktopContinue',{chat:s.chat}),{ok:true,handoff:null})
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).handoff,null)
 assert.deepEqual(await s.run('click',{windowId:12,ref:'3'}),{ok:true})
 assert.equal(s.f.did('click').length,1)
 // 若界面接着跳到人机验证（原因改变），必须再次停下。
 s.f.windows=[{...loginWin,title:'安全验证'}]
 s.f.nodes=[node('0','Window','安全验证','',100,50,300,200),node('1','Text','向右滑动完成拼图验证','',120,100,200,24),node('2','Button','提交','',120,150,80,28)]
 const cap=await s.run('click',{windowId:12,ref:'2'})
 assert.equal(cap.paused,true);assert.equal(cap.reason,'captcha')
 assert.equal(s.f.did('click').length,1)
 // 用户未点“继续”，但手动完成验证后界面已无验证特征：下一次操作自动放行并清掉提示。
 s.f.windows=[{...loginWin,title:'工作台 - 示例应用'}]
 s.f.nodes=[node('0','Window','工作台 - 示例应用','',100,50,300,200),node('1','Button','新建','',120,150,80,28)]
 assert.deepEqual(await s.run('click',{windowId:12,ref:'1'}),{ok:true})
 assert.equal(s.f.did('click').length,2)
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).handoff,null)
})

test('误报样例不暂停：普通页面只有登录按钮或正文提及密码时正常执行动作',async t=>{
 const pageWin={...WIN,id:15,title:'首页 - 百科'}
 const pageNodes=[
  node('0','Window','首页 - 百科','',100,50,600,400),
  node('1','Edit','搜索','',120,70,240,24),
  node('2','Button','登录','',520,70,60,24),
  node('3','Document','正文','忘记密码请联系管理员。',120,120,400,200),
 ]
 const s=setup(t,{level:'control',fake:{windows:[pageWin],nodes:pageNodes}})
 const tree=await s.run('getTree',{windowId:15})
 assert.equal(tree.paused,undefined)
 assert.deepEqual(await s.run('type',{windowId:15,ref:'1',text:'hello'}),{ok:true})
 assert.equal(s.f.did('type').length,1)
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).handoff,null)
})

test('登录暂停：同一窗口换成登录页后，按旧界面发来的按键、输入和点击都停下，滚动也停',async t=>{
 const win={...WIN,id:21,title:'GitHub'},work=[node('0','Window','GitHub','',100,50,300,200),node('1','Edit','搜索','',120,80,180,24),node('3','Button','新建','',120,150,80,28)]
 const login=[node('0','Window','GitHub','',100,50,300,200),node('1','Edit','用户名','',120,80,180,24),node('2','Edit','密码','',120,115,180,24,{password:true}),node('3','Button','Sign in','',120,150,80,28)]
 for(const [op,args] of [['key',{key:'a'}],['type',{text:'x'}],['type',{ref:'1',text:'x'}],['click',{ref:'3'}],['click',{x:130,y:160}]]){
  const s=setup(t,{level:'control',fake:{windows:[win],nodes:work}})
  await s.run('getTree',{windowId:21});s.f.nodes=login
  const r=await s.run(op,{windowId:21,...args})
  assert.deepEqual([r.ok,r.reason],[false,'login'],op+JSON.stringify(args));assert.equal(s.f.did(op).length,0)
  assert.equal((await s.run('scroll',{windowId:21,direction:'down',amount:3})).paused,true)
  assert.equal(s.f.did('scroll').length,0)
 }
})

test('登录暂停：按键前读不到窗口时不拿旧内容当现状',async t=>{
 const s=setup(t,{level:'control'});await s.run('getTree',{windowId:7})
 s.f.adapter.getTree=async()=>{throw Error('read failed')}
 await assert.rejects(s.run('key',{windowId:7,key:'a'}),/重新读取/);assert.equal(s.f.did('key').length,0)
 // 从来读不到内容的程序仍可按窗口标题判断后操作。
 assert.equal((await s.run('key',{windowId:7,key:'a'})).ok,true)
})

test('登录暂停：点继续时已经登录好就不留放行，下次登录页照样停；还在那一页才放行，久了也失效',async t=>{
 const win={...WIN,id:22,title:'GitHub'},work=[node('0','Window','GitHub','',100,50,300,200),node('3','Button','新建','',120,150,80,28)]
 const login=[node('0','Window','GitHub','',100,50,300,200),node('1','Edit','用户名','',120,80,180,24),node('2','Edit','密码','',120,115,180,24,{password:true}),node('3','Button','Sign in','',120,150,80,28)]
 let clock=Date.now()
 const s=setup(t,{level:'control',now:()=>clock,fake:{windows:[win],nodes:login}})
 assert.equal((await s.run('getTree',{windowId:22})).paused,true)
 s.f.nodes=work;await s.rpc('desktopContinue',{chat:s.chat});s.f.nodes=login
 assert.equal((await s.run('key',{windowId:22,key:'a'})).reason,'login','已经离开过，重新暂停')
 await s.rpc('desktopContinue',{chat:s.chat})
 assert.equal((await s.run('key',{windowId:22,key:'a'})).ok,true,'还在登录页时点继续，照用户的意思接着做')
 clock+=360000;assert.equal((await s.run('key',{windowId:22,key:'a'})).reason,'login','隔久了重新问')
})

test('Esc 监听：中途断掉时状态照实显示，下一步操作会重新装上',async t=>{
 let alive=true,starts=0
 const s=setup(t,{level:'control',turnActive:()=>true})
 s.f.adapter.watchEsc=()=>{starts++;alive=true;return {supported:true,active:true,stop(){},alive:()=>alive}}
 const esc=async()=>(await s.rpc('desktopState',{chat:s.chat})).esc.available
 await s.run('key',{windowId:7,key:'a'});assert.equal(await esc(),true)
 alive=false;assert.equal(await esc(),false)
 await s.run('key',{windowId:7,key:'a'});assert.deepEqual([starts,await esc()],[2,true])
})

test('Esc 收回控制：仅操作期间监听，按下后立即取消排队与在途动作，操作结束后监听停止',async t=>{
 let triggerEsc=null,starts=0,stops=0,active=false
 const gates=[]
 const s=setup(t,{level:'control',escTailMs:0})
 s.f.adapter.watchEsc=onEsc=>{
  starts++;active=true;triggerEsc=onEsc
  return {supported:true,active:true,stop(){if(active){active=false;stops++}}}
 }
 // 空闲时不监听，也不会因为旧回调停止。
 assert.equal(starts,0)
 // 单次操作：期间监听开启，结束后立刻停止，不留后台监听。
 await s.run('key',{windowId:7,key:'a'})
 assert.equal(starts,1);assert.equal(stops,1);assert.equal(active,false)
 // 空闲状态下误触旧回调不会触发停止。
 triggerEsc?.()
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).stopped,false)

 // 排队与在途动作：按下 Esc 立即走 stop()，取消后续排队动作并拒绝之后的所有操作，直到恢复。
 s.f.adapter.key=async args=>{
  await new Promise(done=>gates.push(done))
  s.f.calls.push(['key',args])
  return {ok:true}
 }
 const j1=s.run('key',{windowId:7,key:'a'}),j2=s.run('key',{windowId:7,key:'b'})
 await until(()=>gates.length===1)
 const during=await s.rpc('desktopState',{chat:s.chat})
 assert.equal(during.operating,true)
 assert.deepEqual([during.esc.supported,during.esc.active,during.esc.available],[true,true,true])
 // 模拟实体 Esc 按下。
 triggerEsc()
 assert.equal(active,false,'收回后立刻停监听')
 assert.ok(s.f.stops>=1,'适配器收到 stop 中断')
 gates[0]()
 const res=await Promise.allSettled([j1,j2])
 assert.equal(res[1].status,'rejected')
 assert.match(res[1].reason.message,STOPPED)
 assert.deepEqual(s.f.did('key').map(x=>x.key),['a','a'],'排队的 b 没有执行')
 const after=await s.rpc('desktopState',{chat:s.chat})
 assert.equal(after.stopped,true)
 assert.equal(after.stoppedBy,'esc')
 assert.equal(after.operating,false)
 await assert.rejects(s.run('listWindows'),STOPPED)
 // 恢复后清除 stoppedBy，恢复可用。
 assert.deepEqual(await s.rpc('desktopResume'),{stopped:false})
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).stoppedBy,'')
})

test('Esc 收回控制：同一轮回答里两步之间仍在监听，这一轮结束后停止监听',async t=>{
 let triggerEsc=null,starts=0,stops=0,active=false,turn=true
 const asked=[]
 const s=setup(t,{level:'control',escTailMs:30,turnActive:chat=>{asked.push(chat);return turn}})
 s.f.adapter.watchEsc=onEsc=>{
  starts++;active=true;triggerEsc=onEsc
  return {supported:true,active:true,stop(){if(active){active=false;stops++}}}
 }
 await s.run('key',{windowId:7,key:'a'})
 await wait(120)
 assert.equal(active,true,'模型在想下一步时仍在监听')
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).operating,true)
 assert.ok(asked.length>0&&asked.every(x=>x===s.chat),'按正在操作的对话判断这一轮是否结束')
 // 第二步沿用同一个监听，不重复安装。
 await s.run('key',{windowId:7,key:'b'})
 assert.equal(starts,1)
 // 这一轮回答结束：监听自动停，旧回调不再起作用。
 turn=false
 await until(()=>!active)
 assert.equal(stops,1)
 triggerEsc()
 const idle=await s.rpc('desktopState',{chat:s.chat})
 assert.deepEqual([idle.stopped,idle.operating],[false,false])
 // 新一轮：在两步之间按 Esc，立刻收回控制，下一步不执行。
 turn=true
 await s.run('key',{windowId:7,key:'c'})
 assert.equal(starts,2)
 triggerEsc()
 const after=await s.rpc('desktopState',{chat:s.chat})
 assert.deepEqual([after.stopped,after.stoppedBy,after.operating,active],[true,'esc',false,false])
 await assert.rejects(s.run('key',{windowId:7,key:'d'}),STOPPED)
 assert.deepEqual(s.f.did('key').map(x=>x.key),['a','b','c'])
})

test('Esc 监听：一轮回答长时间没有新操作时也会停止监听',async t=>{
 let active=false
 const s=setup(t,{level:'control',escTailMs:20,escTurnMs:60,turnActive:()=>true})
 s.f.adapter.watchEsc=()=>{active=true;return {supported:true,active:true,stop(){active=false}}}
 await s.run('key',{windowId:7,key:'a'})
 assert.equal(active,true)
 await until(()=>!active)
 assert.equal((await s.rpc('desktopState',{chat:s.chat})).operating,false)
})

test('登录识别：标题里只是提到登录或验证的普通窗口不暂停，真正的登录窗口会暂停',async t=>{
 const check=async title=>{
  const win={...WIN,id:16,title}
  const s=setup(t,{level:'control',fake:{windows:[win],nodes:[node('0','Window',title,'',100,50,300,200),node('1','Button','新建','',120,150,80,28)]}})
  return (await s.run('getTree',{windowId:16})).handoff?.reason||''
 }
 for(const title of ['Login issue #12','身份验证流程设计','登录页改版讨论 - 飞书','登录页设计','Login test','login.mjs - Visual Studio Code'])assert.equal(await check(title),'',title)
 for(const title of ['Sign in to GitHub · GitHub','登录 - 知乎','支付宝登录','身份验证'])assert.equal(await check(title),title==='身份验证'?'two_factor':'login',title)
})

test('Esc 监听：注入的 Esc 不触发、监听失败不影响操作且如实报告、不支持平台如实报告',async t=>{
 // Windows 低级钩子过滤规则：仅物理 Esc 按下（无 LLKHF_INJECTED / LLKHF_LOWER_IL_INJECTED 标记）才触发。
 assert.equal(shouldTriggerWinEsc(0x0100,0x1B,0x00),true,'物理 Esc 按下触发')
 assert.equal(shouldTriggerWinEsc(0x0104,0x1B,0x00),true,'SysKeyDown 物理 Esc 触发')
 assert.equal(shouldTriggerWinEsc(0x0100,0x1B,0x10),false,'SendInput/keybd_event 注入的 Esc 不触发')
 assert.equal(shouldTriggerWinEsc(0x0100,0x1B,0x02),false,'低完整性注入的 Esc 不触发')
 assert.equal(shouldTriggerWinEsc(0x0101,0x1B,0x00),false,'按键抬起不触发')
 assert.equal(shouldTriggerWinEsc(0x0100,0x0D,0x00),false,'非 Esc 键不触发')

 // AI 自己发出的 key('esc') 不应触发收回控制。
 const sSelf=setup(t,{level:'control',escTailMs:0})
 let escStopped=0
 sSelf.f.adapter.watchEsc=()=>({supported:true,active:true,stop(){escStopped++}})
 assert.deepEqual(await sSelf.run('key',{windowId:7,key:'esc'}),{ok:true})
 assert.equal((await sSelf.rpc('desktopState',{chat:sSelf.chat})).stopped,false)
 assert.equal(escStopped,1)

 // 监听启动失败：不能影响电脑操作本身，但状态如实反映 Esc 不可用。
 const sFail=setup(t,{level:'control'})
 sFail.f.adapter.watchEsc=()=>{throw Error('hook_failed')}
 assert.deepEqual(await sFail.run('key',{windowId:7,key:'a'}),{ok:true})
 const stFail=await sFail.rpc('desktopState',{chat:sFail.chat})
 assert.equal(stFail.esc.supported,true)
 assert.equal(stFail.esc.available,false)

 // 不支持的平台：接口如实返回不支持。
 const sNo=setup(t,{level:'control'})
 sNo.f.adapter.watchEsc=()=>({supported:false,active:false,reason:'unsupported',stop(){}})
 assert.deepEqual(await sNo.run('key',{windowId:7,key:'a'}),{ok:true})
 const stNo=await sNo.rpc('desktopState',{chat:sNo.chat})
 assert.equal(stNo.esc.supported,false)
 assert.equal(stNo.esc.available,false)
 assert.equal(stNo.esc.reason,'unsupported')
})

test('win.mjs：钩子刚装好就按 Esc 不会丢；常驻进程换过之后监听算断掉',async()=>{
 const {createAdapter}=await import('./desktop/win.mjs'),{EventEmitter}=await import('node:events'),children=[]
 let early=false
 const spawnChild=()=>{
  const c=new EventEmitter();c.stdout=new EventEmitter();c.stderr=new EventEmitter();c.kill=()=>c.emit('close')
  c.stdin={on(){},end(){},write(b){for(const line of String(b).trim().split('\n')){
   let q;try{q=JSON.parse(line)}catch{q=JSON.parse(Buffer.from(line,'base64').toString('utf8'))}
   const out=x=>c.stdout.emit('data',JSON.stringify(x)+'\n')
   queueMicrotask(()=>{if(q.op==='watchEscStart'&&early)out({event:'esc'});out({id:q.id,...(q.op==='watchEscStart'?{active:true}:{ok:true})})})
  }}}
  children.push(c);return c
 }
 const a=createAdapter({spawnChild});let hits=0
 const w=await a.watchEsc(()=>{hits++});assert.deepEqual([w.active,w.alive(),hits],[true,true,0])
 children[0].emit('close');assert.equal(w.alive(),false);w.stop()
 early=true;const w2=await a.watchEsc(()=>{hits++});assert.deepEqual([w2.active,hits],[false,1],'按一次只收回一次')
 a.stop()
})

test('win.mjs 常驻会话：异步 esc 事件单独回调，不干扰按 id 匹配的请求回复',async()=>{
 const children=[]
 const spawnChild=()=>{
  const child=new EventEmitter()
  child.stdin={write:s=>{child.written=(child.written||'')+s;return true},on(){}}
  child.stdout=new EventEmitter();child.stdout.setEncoding=()=>{}
  child.kill=()=>{child.killed=true}
  children.push(child)
  return child
 }
 const events=[]
 const session=createSession({spawnChild,onEvent:e=>events.push(e)})
 const job=session.ask('status',{},1000)
 const req=JSON.parse(children[0].written.trim())
 children[0].stdout.emit('data','{"event":"esc"}\n{"id":'+req.id+',"read":true}\n')
 assert.equal((await job).read,true)
 assert.deepEqual(events,[{event:'esc'}])
 session.stop()
})
