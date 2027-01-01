import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {gateway,PROGRESS_GUIDE,CONTEXT_TOO_LONG} from './gateway.mjs'
import {estimateTokens} from './context.mjs'
import {BACKEND_EN} from './public/backend-en.js'
import {modelCatalog,openStore,fileBox,secretBox,dpapiBox,processStartMs} from './store.mjs'

// 临时根目录必须先规范化（macOS /var 符号链接、Windows 8.3 短名），
// 与产品代码的 realpathSync.native 规范化保持一致；可用 PH_TEST_TMP 覆盖。
const TMP_BASE=process.env.PH_TEST_TMP||realpathSync.native(tmpdir())

// 模拟钥匙串：引用与明文分开保存，记录删除。
function fakeVault(){
 const map=new Map(),removed=[]
 let n=0
 return {map,removed,box:{
   async seal(plain){const ref='fake:'+(++n);map.set(ref,plain);return ref},
   async open(ref){if(!map.has(ref))throw Error('missing');return map.get(ref)},
   async remove(ref){if(ref){removed.push(ref);map.delete(ref)}}
 }}
}
// 模拟兼容 OpenAI 的服务：可随时修改模型列表和返回状态。
function fakeServer(models=['alpha-mini','alpha-pro']){
 const s={models,calls:[],modelStatus:200,chatStatus:200,offline:false,promptTokens:40}
 s.fetch=async(url,req)=>{
   if(s.offline)throw Error('getaddrinfo ENOTFOUND')
   s.calls.push({url,req,body:req.body?JSON.parse(req.body):null})
   if(url.endsWith('/models'))return {ok:s.modelStatus===200,status:s.modelStatus,json:async()=>({data:s.models.map(id=>({id}))})}
   return {ok:s.chatStatus===200,status:s.chatStatus,json:async()=>({error:s.error,choices:[{message:{content:'ok'}}],usage:{prompt_tokens:s.promptTokens,completion_tokens:5,prompt_tokens_details:{cached_tokens:32}}})}
 }
 return s
}
const names=info=>info.models.map(m=>m.name).sort()

test('token calibration is model-specific, sliding, bounded and resets with the gateway',async()=>{
 const s=fakeServer(['alpha-mini']),api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k'})
 const history=[{role:'user',body:'!'.repeat(100)}]
 assert.equal(api.context('hi',history).meta.used,104)
 s.promptTokens=1e9
 await api.answer('hi',history)
 assert.equal(api.context('hi',history).meta.used,304)
 s.promptTokens=1
 await api.answer('hi',history)
 assert.equal(api.context('hi',history).meta.used,254)
 api.add({name:'beta-mini',quality:0.5,cost:0})
 assert.equal(api.context('hi',history).meta.used,104,'a different model starts uncalibrated')
 s.promptTokens=undefined
 await api.answer('hi',history)
 assert.equal(api.context('hi',history).meta.used,104,'missing usage cannot skew calibration')
 const fresh=gateway(s.fetch,{secrets:fakeVault().box})
 await fresh.connect({endpoint:'https://example.org/v1',key:'k'})
 assert.equal(fresh.context('hi',history).meta.used,104)
})

test('contextWindow caps history after system/output/input reservations; current input is never cropped',async()=>{
 const s=fakeServer(['alpha-mini']),send=s.fetch
 s.fetch=async(url,req)=>url.endsWith('/models')?{ok:true,json:async()=>({data:[{id:'alpha-mini',contextWindow:2200}]})}:send(url,req)
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k'})
 const history=[{role:'user',body:'!'.repeat(10000)}]
 const input='current input 中文',opts={budget:32000}
 const context=api.context(input,history,opts)
 assert.ok(context.meta.budget<2200 && context.meta.budget>0)
 assert.ok(context.meta.messageTruncated)
 await api.answer(input,history,opts)
 const body=s.calls.at(-1).body
 assert.deepEqual(body.messages.at(-1),{role:'user',content:input})
 assert.equal(body.messages[1].content,context.messages[0].body)
 assert.ok(body.messages.reduce((n,m)=>n+estimateTokens(m.content),0)+body.max_tokens<=2200)
 // User history budgets still take priority. A current input that cannot fit
 // must fail explicitly rather than being cropped or sent with an invalid limit.
 assert.equal(api.context('hi',history,{budget:100}).view.limit,100)
 assert.equal(api.context('hi',history,{budget:100}).meta.budget,0)
 const before=s.calls.length
 await assert.rejects(api.answer('!'.repeat(10000),history,{budget:1}),e=>e.safe&&e.contextLength&&e.message===CONTEXT_TOO_LONG)
 assert.equal(s.calls.length,before,'an over-window request is rejected without spending a model call')
})

test('context length errors are safe, actionable and translated; unrelated errors keep HTTP semantics',async()=>{
 const s=fakeServer(['alpha-mini']),api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k'})
 for(const error of [{code:'context_length_exceeded',message:'private-key text',max_context_length:65536},{type:'context_window_exceeded',max_context_length:65536},{message:'maximum context length is 65,536 tokens'},{message:'prompt is too long; limited to 65536 tokens'}]){
  s.chatStatus=400;s.error=error
  await assert.rejects(api.answer('hi'),e=>e.safe&&e.contextLength&&e.message===CONTEXT_TOO_LONG)
 }
 s.chatStatus=413;s.error=undefined
 await assert.rejects(api.complete({system:'rule',messages:[{role:'user',content:'hi'}]}),e=>e.message===CONTEXT_TOO_LONG)
 assert.match(BACKEND_EN[CONTEXT_TOO_LONG],/summary.*shorten/i)
 s.chatStatus=400;s.error={code:'invalid_parameter'}
 await assert.rejects(api.answer('hi'),e=>e.safe&&e.message==='模型服务 HTTP 400')
})

test('v0.20 direct and project answers carry the same progress contract before reference data',async()=>{
 const s=fakeServer(),api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k-progress'})
 for(const options of [{},{context:{summary:'old',messages:[]}},{instructions:'user rule',reference:'<<<UNTRUSTED_fixture\nnotes\nfixtureUNTRUSTED>>>'}]){
  await api.answer('continue',[],options)
  const [system,...rest]=s.calls.at(-1).body.messages.map(m=>m.content)
  assert.ok(system.includes(PROGRESS_GUIDE))
  // 参考资料跟着当前这句走，不进系统提示。
  if(options.reference){assert.doesNotMatch(system,/UNTRUSTED_/);assert.match(rest.at(-1),/<<<UNTRUSTED_[\s\S]*continue$/)}
 }
 await api.disconnect()
})

test('model discovery, bounded context, cache accounting and no key in info',async()=>{
 const s=fakeServer(['embedding','alpha-mini','alpha-pro','qwen-image-3.0-pro','wan2.7-image-pro','wan3.0-video','happywan','qwen-audio-3.0-asr-flash'])
 const v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 await assert.rejects(api.connect({endpoint:'http://example.org/v1'}))
 await api.connect({endpoint:'https://example.org/v1/',key:'test-secret'})
 assert.deepEqual(names(api.info()),['alpha-mini','alpha-pro'])
 assert.equal(api.info().count,2)
 const result=await api.answer('帮我解释递归函数',Array.from({length:30},(_,i)=>({role:'user',body:'record '+i})))
 assert.equal(result.text,'ok')
 assert.equal(s.calls.length,2)
 assert.equal(s.calls[1].url,'https://example.org/v1/chat/completions')
 assert.equal(s.calls[1].req.redirect,'error')
 assert.equal(s.calls[1].req.headers.Authorization,'Bearer test-secret')
 assert.equal(s.calls[1].body.messages.length,32,'token 够用时 30 条历史全部带上')
 assert.equal(api.info().last.cached,32)
 assert.ok(!JSON.stringify(api.info()).includes('test-secret'))
 await api.disconnect()
 assert.equal(api.info().connections.length,0)
 assert.equal(v.map.size,0)
 await assert.rejects(api.answer('hi'),/连接模型服务/)
})

test('answer sends assembled context summary as untrusted reference',async()=>{
 const s=fakeServer(['alpha-mini','alpha-pro'])
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k-context'})
 const result=await api.answer('现在问',[],{context:{summary:'旧摘要要点',messages:[
  {role:'user',body:'旧问题'},{role:'assistant',body:'旧回答'}]}})
 assert.equal(result.text,'ok')
 const body=s.calls.at(-1).body
 assert.doesNotMatch(body.messages[0].content,/旧摘要要点|Summary of earlier/)
 assert.match(body.messages[1].content,/Summary of earlier conversation[\s\S]*旧摘要要点[\s\S]*旧问题$/)
 // 伙伴型人格准则随系统提示一起发送：温暖但客观、不奉承、指出不足并给下一步。
 assert.match(body.messages[0].content,/Partner style/)
 assert.match(body.messages[0].content,/never invent facts/)
 assert.match(body.messages[0].content,/echo chamber/)
 assert.equal(body.messages[1].role,'user')
 assert.deepEqual(body.messages.slice(2),[
  {role:'assistant',content:'旧回答'},
  {role:'user',content:'现在问'},
 ])
})

test('refresh reconciles discovered models, keeps manual ones and survives offline failures',async()=>{
 const s=fakeServer(['alpha-mini','alpha-pro'])
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k1'})
 const manual=api.add({name:'custom-x',quality:'0.8',reasoning:true})
 assert.deepEqual(names(manual),['alpha-mini','alpha-pro','custom-x'])
 const custom=manual.models.find(m=>m.name==='custom-x')
 assert.equal(custom.source,'manual')
 assert.equal(custom.quality,0.8)
 assert.throws(()=>api.add({name:'custom-x'}),/同名/)
 assert.throws(()=>api.add({name:'bad',quality:2}),/0 到 1/)
 s.models=['alpha-mini','beta-flash']
 const r=await api.refresh()
 assert.equal(r.added,1)
 assert.equal(r.removed,1)
 assert.deepEqual(names(api.info()),['alpha-mini','beta-flash','custom-x'])
 assert.equal(api.info().models.find(m=>m.name==='beta-flash').source,'discovered')
 s.offline=true
 await assert.rejects(api.refresh(),e=>e.safe&&/保留本地列表/.test(e.message))
 await assert.rejects(api.connect({endpoint:'https://example.org/v1',key:'k2'}),/无法连接/)
 s.offline=false
 s.modelStatus=500
 await assert.rejects(api.refresh(),/HTTP 500/)
 assert.deepEqual(names(api.info()),['alpha-mini','beta-flash','custom-x'])
 s.modelStatus=200
 s.models=[]
 await assert.rejects(api.refresh(),/保留本地列表/)
 assert.equal(api.info().total,3)
 // 手动删除与停用
 const after=api.remove({id:custom.id})
 assert.deepEqual(names(after),['alpha-mini','beta-flash'])
 assert.throws(()=>api.remove({id:custom.id}),/不存在/)
 const mini=after.models.find(m=>m.name==='alpha-mini')
 api.update({id:mini.id,enabled:false})
 s.calls.length=0
 await api.answer('你好')
 assert.equal(s.calls[0].body.model,'beta-flash')
 assert.equal(api.info().count,1)
})

test('401/403 retires the whole connection with the key kept and stops routing; 404 drops only that model',async()=>{
 const s=fakeServer(['alpha-mini','alpha-pro'])
 const v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 await api.connect({endpoint:'https://example.org/v1',key:'sk-very-secret'})
 s.chatStatus=404
 await assert.rejects(api.answer('你好'),e=>e.safe&&/alpha-mini.*已从本地列表移除/.test(e.message))
 // 只删服务上已经不存在的那一个，同组其他模型与连接不受影响。
 assert.deepEqual(names(api.info()),['alpha-pro'])
 assert.equal(api.info().connections[0].status,'active')
 s.chatStatus=401
 await assert.rejects(api.answer('你好'),e=>{
   assert.ok(e.safe&&e.expired)
   assert.match(e.message,/等待区/)
   assert.doesNotMatch(e.message,/sk-very-secret/)
   return true
 })
 const info=api.info()
 assert.equal(info.connections[0].status,'expired')
 assert.equal(info.connections[0].hasKey,true,'密钥保留，否则无法一键恢复')
 assert.equal(info.connections[0].retired.reason,'key')
 assert.equal(info.count,0)
 assert.equal(info.total,1)
 assert.equal(v.map.size,1)
 assert.deepEqual(v.removed,[])
 const before=s.calls.length
 await assert.rejects(api.answer('你好'),/等待区/)
 await assert.rejects(api.refresh(),/等待区/)
 assert.equal(s.calls.length,before)
 // 重新导入 Key 后恢复
 s.chatStatus=200
 await api.connect({endpoint:'https://example.org/v1',key:'sk-new'})
 assert.equal(api.info().connections[0].status,'active')
 assert.equal(api.info().connections[0].retired,null)
 assert.equal(api.info().count,2)
 await api.answer('你好')
 assert.equal(s.calls.at(-1).req.headers.Authorization,'Bearer sk-new')
 // 403 刷新同样移入等待区
 s.modelStatus=403
 await assert.rejects(api.refresh(),/HTTP 403/)
 assert.equal(api.info().connections[0].status,'expired')
})

test('a rejected new key or failed import never discards the saved list',async()=>{
 const s=fakeServer(['alpha-mini'])
 const v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 await api.connect({endpoint:'https://example.org/v1',key:'good'})
 s.modelStatus=401
 await assert.rejects(api.connect({endpoint:'https://example.org/v1',key:'wrong'}),/未改动/)
 assert.equal(api.info().connections[0].status,'active')
 assert.deepEqual([...v.map.values()],['good'])
 s.modelStatus=200
 // 留空 Key 沿用已保存的
 s.models=['alpha-mini','alpha-pro']
 await api.connect({endpoint:'https://example.org/v1/models'})
 assert.equal(s.calls.at(-1).req.headers.Authorization,'Bearer good')
 assert.equal(api.info().total,2)
 assert.equal(api.info().connections.length,1)
})

test('same-named models on two providers route to their own connection',async()=>{
 const calls=[]
 const send=async(url,req)=>{
   calls.push({url,auth:req.headers.Authorization,body:req.body&&JSON.parse(req.body)})
   const a=url.startsWith('https://a.example')
   if(url.endsWith('/models'))return {ok:true,json:async()=>({data:a?[{id:'shared-pro'}]:[{id:'shared-pro'},{id:'cheap-mini'}]})}
   return {ok:true,json:async()=>({choices:[{message:{content:a?'A':'B'}}]})}
 }
 const api=gateway(send,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://a.example/v1',key:'ka'})
 await api.connect({endpoint:'https://b.example/v1',key:'kb'})
 const info=api.info()
 assert.equal(info.connections.length,2)
 assert.equal(info.models.filter(m=>m.name==='shared-pro').length,2)
 const b=info.connections.find(c=>c.base.includes('b.example'))
 api.update({id:info.models.find(m=>m.name==='cheap-mini').id,enabled:false})
 api.update({id:info.models.find(m=>m.name==='shared-pro'&&m.connection===b.id).id,quality:0.99})
 const r=await api.answer('请证明这个算法的复杂度，并深入分析权衡')
 assert.equal(r.text,'B')
 assert.equal(calls.at(-1).auth,'Bearer kb')
 assert.equal(calls.at(-1).body.model,'shared-pro')
 assert.match(api.info().last.reason,/@b\.example/)
 await api.disconnect({connection:b.id})
 assert.deepEqual(api.info().connections.map(c=>c.label),['a.example/v1'])
 const again=await api.answer('请证明这个算法的复杂度，并深入分析权衡')
 assert.equal(again.text,'A')
 assert.equal(calls.at(-1).auth,'Bearer ka')
})

test('同等模型均衡轮换并记住使用次数，重启后继续轮换',async t=>{
 const root=mkdtempSync(join(TMP_BASE,'pharness-rotate-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const file=join(root,'db.sqlite')
 const send=async(url,req)=>{
   if(url.endsWith('/models'))return {ok:true,json:async()=>({data:[{id:'twin-a'},{id:'twin-b'}]})}
   return {ok:true,json:async()=>({choices:[{message:{content:JSON.parse(req.body).model}}]})}
 }
 const vault=fakeVault()
 const store=openStore(file)
 const api=gateway(send,{catalog:store.models,secrets:vault.box})
 await api.connect({endpoint:'https://example.org/v1',key:'k'})
 for(const m of api.info().models)api.update({id:m.id,cost:0.2,quality:0.5,reasoning:false,vision:false,tools:false})
 const picks=[]
 for(let i=0;i<5;i++)picks.push((await api.answer('你好')).text)
 assert.deepEqual(picks,['twin-a','twin-b','twin-a','twin-b','twin-a'])
 const usage=store.models.usage()
 assert.deepEqual(usage.map(u=>u.uses).sort(),[2,3])
 store.close()
 // 重开后使用记录仍在：下一位应轮到使用次数较少的 twin-b。
 const reopened=openStore(file)
 const api2=gateway(send,{catalog:reopened.models,secrets:vault.box})
 assert.equal((await api2.answer('你好')).text,'twin-b')
 reopened.close()
})

test('legacy databases open without a version error and gain the model tables',t=>{
 const root=mkdtempSync(join(TMP_BASE,'pharness-model-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const file=join(root,'old.sqlite')
 const old=new DatabaseSync(file)
 old.exec(`CREATE TABLE projects(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL UNIQUE,name TEXT NOT NULL,current INTEGER);
   INSERT INTO projects(path,name) VALUES('/x','x'); PRAGMA user_version=1;`)
 old.close()
 const store=openStore(file)
 store.models.save({base:'https://example.org/v1',label:'example',secret:'fake:1'},[{id:'alpha-mini',quality:0.5,cost:0.1}])
 assert.equal(store.call({op:'state'}).projects.length,1)
 store.close()
 const raw=new DatabaseSync(file,{readOnly:true})
 try{
   assert.equal(raw.prepare('PRAGMA user_version').get().user_version,4)
   assert.equal(raw.prepare('SELECT count(*) AS n FROM model_entries').get().n,1)
 }finally{raw.close()}
 const reopened=openStore(file)
 assert.equal(reopened.models.models()[0].name,'alpha-mini')
 reopened.models.drop(reopened.models.connections()[0].id)
 assert.equal(reopened.models.models().length,0)
 reopened.close()
})

test('file fallback stores keys outside SQLite with owner-only permissions',async t=>{
 const root=mkdtempSync(join(TMP_BASE,'pharness-keys-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const box=fileBox(join(root,'keys'))
 const ref=await box.seal('密钥-测试')
 assert.match(ref,/^file:[0-9a-f-]{36}$/)
 assert.equal(await box.open(ref),'密钥-测试')
 if(process.platform!=='win32')assert.equal(statSync(join(root,'keys',ref.slice(5))).mode&0o777,0o600)
 await box.remove(ref)
 await assert.rejects(box.open(ref))
 await assert.rejects(box.open('file:../../etc/passwd'),/无效/)
 const fallback=secretBox({dir:join(root,'keys'),platform:'sunos'})
 const kind=await fallback.kind()
 assert.ok(['file','secret-tool'].includes(kind))
})

test('Windows DPAPI protects keys for the current user',{skip:process.platform!=='win32'},async()=>{
  const box=dpapiBox()
  const ref=await box.seal('sk-测试"$密钥')
  assert.match(ref,/^dpapi:/)
  assert.ok(!ref.includes('sk-'))
  assert.equal(await box.open(ref),'sk-测试"$密钥')
})

// 装了大模块（如 Azure）的电脑，PowerShell 找命令要把前面的模块目录全扫一遍，会卡到超时。
// 这里在最前面放一个同名的假模块：先扫到它就会失败，说明没有先找系统自带的。
test('Windows key storage and process times use the system PowerShell modules first',{skip:process.platform!=='win32'},async t=>{
 const root=mkdtempSync(join(tmpdir(),'pharness-psmodule-')),old=process.env.PSModulePath
 t.after(()=>{if(old===undefined)delete process.env.PSModulePath;else process.env.PSModulePath=old;rmSync(root,{recursive:true,force:true})})
 mkdirSync(join(root,'Aaa'));writeFileSync(join(root,'Aaa','Aaa.psm1'),'function Get-Process { throw "wrong module" }\nfunction Add-Type { throw "wrong module" }\nExport-ModuleMember -Function Get-Process,Add-Type\n')
 process.env.PSModulePath=root+';'+(old??'')
 const box=dpapiBox();assert.equal(await box.open(await box.seal('k')),'k')
 assert.ok(Math.abs(processStartMs(process.pid)-(Date.now()-process.uptime()*1000))<5000)
})

test('complete sends a custom system prompt and multi-turn messages with clamped max_tokens',async()=>{
 const s=fakeServer(['alpha-mini','alpha-pro'])
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k-complete'})
 const r=await api.complete({system:'你是提示词编辑，只输出 JSON。',messages:[
   {role:'user',content:'第一问'},{role:'assistant',content:'{"type":"search","queries":["q"]}'},{role:'user',content:'搜索结果如下'}],maxTokens:99999})
 assert.equal(r.text,'ok')
 assert.equal(r.model,'alpha-pro')
 const body=s.calls.at(-1).body
 assert.equal(s.calls.at(-1).url,'https://example.org/v1/chat/completions')
 assert.equal(body.messages.length,4)
 assert.deepEqual(body.messages[0],{role:'system',content:'你是提示词编辑，只输出 JSON。'})
 assert.deepEqual(body.messages.slice(1).map(m=>m.role),['user','assistant','user'])
 assert.equal(body.max_tokens,8192)
 assert.match(api.info().last.reason,/^提示词优化；/)
 const low=await api.complete({system:'s',messages:[{role:'user',content:'u'}],maxTokens:1})
 assert.equal(low.text,'ok')
 assert.equal(s.calls.at(-1).body.max_tokens,256)
 // answer 的既有行为不受影响：仍走自己的系统提示词与上下文
 await api.answer('你好')
 const answerBody=s.calls.at(-1).body
 assert.match(answerBody.messages[0].content,/个人 AI 助理/)
 assert.match(answerBody.messages[0].content,/回应语言跟随用户/)
 assert.match(answerBody.messages[0].content,/Partner style/)
 assert.equal(answerBody.messages.at(-1).content,'你好')
})

test('complete validates system, messages and total length before any network call',async()=>{
 const s=fakeServer(['alpha-pro'])
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k'})
 const before=s.calls.length
 const msg=[{role:'user',content:'u'}]
 await assert.rejects(api.complete({system:'',messages:msg}),/系统提示词/)
 await assert.rejects(api.complete({system:'长'.repeat(80001),messages:msg}),/80000/)
 await assert.rejects(api.complete({system:'s',messages:[]}),/消息列表/)
 await assert.rejects(api.complete({system:'s',messages:'不是数组'}),/消息列表/)
 await assert.rejects(api.complete({system:'s',messages:Array.from({length:21},()=>({role:'user',content:'u'}))}),/20/)
 await assert.rejects(api.complete({system:'s',messages:[{role:'system',content:'u'}]}),/消息格式/)
 await assert.rejects(api.complete({system:'s',messages:[{role:'user',content:'  '}]}),/消息格式/)
 await assert.rejects(api.complete({system:'s',messages:[{role:'user',content:'长'.repeat(120001)}]}),/120000/)
 assert.equal(s.calls.length,before)
})

test('complete without models, 401 retirement and 404 removal reuse the gateway rules',async()=>{
 const empty=gateway(fakeServer().fetch,{secrets:fakeVault().box})
 await assert.rejects(empty.complete({system:'s',messages:[{role:'user',content:'u'}]}),/连接模型服务/)
 const s=fakeServer(['alpha-mini','alpha-pro'])
 const v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 await api.connect({endpoint:'https://example.org/v1',key:'sk-complete-secret'})
 const msg=[{role:'user',content:'u'}]
 s.chatStatus=404
 await assert.rejects(api.complete({system:'s',messages:msg}),e=>e.safe&&/已从本地列表移除/.test(e.message))
 assert.deepEqual(names(api.info()),['alpha-mini'])
 s.chatStatus=401
 await assert.rejects(api.complete({system:'s',messages:msg}),e=>{
   assert.ok(e.safe&&e.expired)
   assert.doesNotMatch(e.message,/sk-complete-secret/)
   return true
 })
 assert.equal(api.info().connections[0].status,'expired')
 assert.equal(api.info().connections[0].hasKey,true,'密钥保留')
 assert.equal(v.map.size,1)
})

test('modelTest 探测地址与 Key：返回模型数，不保存连接、模型或密钥，失败不改动已保存内容',async()=>{
 const s=fakeServer(['embedding','alpha-mini','alpha-pro'])
 const v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 const r=await api.test({endpoint:'https://example.org/v1/',key:'sk-probe'})
 assert.equal(r.ok,true)
 assert.equal(r.count,2)
 assert.deepEqual(r.sample,['alpha-mini','alpha-pro'])
 // 完整清单给界面勾选导入：只给名字与能力，不含密钥。
 assert.deepEqual(r.models.map(m=>m.name),['alpha-mini','alpha-pro'])
 assert.ok(r.models.every(m=>!('key' in m)&&!('secret' in m)))
 assert.equal(s.calls.length,1)
 assert.equal(s.calls[0].url,'https://example.org/v1/models')
 assert.equal(s.calls[0].req.headers.Authorization,'Bearer sk-probe')
 assert.equal(api.info().connections.length,0)
 assert.equal(api.info().models.length,0)
 assert.equal(v.map.size,0)
 assert.equal(v.removed.length,0)
 await api.connect({endpoint:'https://example.org/v1',key:'saved'})
 const before=api.info()
 // 401/403 只报错，不让已保存连接过期，也不改动模型列表。
 s.modelStatus=401
 await assert.rejects(api.test({endpoint:'https://example.org/v1',key:'wrong'}),e=>e.safe&&e.status===401&&/401/.test(e.message)&&!e.expired&&!/wrong/.test(e.message))
 assert.deepEqual(api.info(),before)
 assert.deepEqual([...v.map.values()],['saved'])
 // Key 栏留空沿用已保存的 Key 测试；输入新 Key 也不写入钥匙串。
 s.modelStatus=200
 const reused=await api.test({endpoint:'https://example.org/v1'})
 assert.equal(reused.ok,true)
 assert.equal(s.calls.at(-1).req.headers.Authorization,'Bearer saved')
 await api.test({endpoint:'https://example.org/v1',key:'another'})
 assert.equal(s.calls.at(-1).req.headers.Authorization,'Bearer another')
 assert.deepEqual([...v.map.values()],['saved'])
 // 空模型列表、网络失败与格式校验。
 s.models=[]
 await assert.rejects(api.test({endpoint:'https://example.org/v1'}),/未发现可用的文本模型/)
 s.models=['alpha-mini']
 s.offline=true
 await assert.rejects(api.test({endpoint:'https://example.org/v1'}),e=>e.safe&&/无法连接模型服务/.test(e.message))
 s.offline=false
 await assert.rejects(api.test({endpoint:'http://example.org/v1'}),/HTTPS 或本机回环地址/)
 await assert.rejects(api.test({endpoint:'not a url'}),/完整的 API 基础地址/)
 await assert.rejects(api.test({endpoint:'https://example.org/v1',key:'bad\nkey'}),/API Key 格式不正确/)
 assert.deepEqual(api.info(),before)
})

test('discovered and learned context windows survive reopening and service discovery wins on refresh',async t=>{
 const root=mkdtempSync(join(TMP_BASE,'pharness-windows-')),file=join(root,'db.sqlite')
 let db=openStore(file),listed=[{id:'alpha-mini'},{id:'wide-mini',top_provider:{limits:{max_model_len:900000}}}]
 const requests=[]
 const fetch=async(url,req)=>{
  if(!req.body)return Response.json({data:listed})
  requests.push(JSON.parse(req.body))
  if(requests.length===1)return Response.json({error:{message:"This model's maximum context length is 16,384 tokens. You requested 75000 tokens."}},{status:400})
  return Response.json({choices:[{message:{content:'ok'}}]})
 }
 const secrets=fakeVault().box
 let api=gateway(fetch,{catalog:db.models,secrets})
 t.after(()=>{db.close();rmSync(root,{recursive:true,force:true})})
 const info=await api.connect({endpoint:'https://windows.example/v1',key:'k'})
 const small=info.models.find(m=>m.name==='alpha-mini').id,large=info.models.find(m=>m.name==='wide-mini').id
 const history=Array.from({length:301},(_,id)=>({id,role:'user',body:'!'.repeat(230)}))
 assert.equal(api.context('hi',history,{modelId:small}).view.windowSource,'default')
 assert.equal(api.context('hi',history,{modelId:large}).view.limit,400000)
 assert.equal((await api.answer('hi',history,{modelId:small})).text,'ok')
 assert.equal(requests.length,2)
 assert.ok(requests[1].messages.length<requests[0].messages.length)
 db.close()
 db=openStore(file)
 api=gateway(fetch,{catalog:db.models,secrets})
 const learned=api.context('hi',history,{modelId:small})
 assert.equal(learned.view.window,16384)
 assert.equal(learned.view.windowSource,'learned')
 const wide=api.context('hi',history,{modelId:large})
 assert.equal(wide.view.window,900000)
 assert.equal(wide.view.windowSource,'service')
 assert.equal(wide.messages.length,history.length)
 assert.deepEqual(wide.messages.map(m=>m.id),history.map(m=>m.id))
 assert.equal(wide.view.used,wide.view.parts.reduce((n,p)=>n+p.tokens,0))
 listed=[{id:'alpha-mini',context_length:256000},listed[1]]
 await api.refresh({connection:info.connection})
 assert.equal(api.context('hi',history,{modelId:small}).view.window,256000)
 assert.equal(api.context('hi',history,{modelId:small}).view.windowSource,'service')
})

test('unknown overflow learns about half the rejected request and retries once',async()=>{
 const requests=[]
 const fetch=async(url,req)=>{
  if(!req.body)return Response.json({data:[{id:'alpha-mini'}]})
  requests.push(JSON.parse(req.body))
  return requests.length===1
    ?new Response('prompt is too long',{status:413})
    :Response.json({choices:[{message:{content:'ok'}}]})
 }
 const api=gateway(fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://windows.example/v1',key:'k'})
 const history=Array.from({length:80},()=>({role:'user',body:'!'.repeat(800)}))
 await api.answer('hi',history)
 assert.equal(requests.length,2)
 const first=requests[0]
 const used=first.messages.reduce((n,m)=>n+estimateTokens(m.content)+4,0)+first.max_tokens
 const {window,windowSource}=api.context('hi',history).view
 assert.equal(windowSource,'learned')
 assert.equal(window,Math.floor(used/2))
})

test('a short message rejected as too long never shrinks the saved window',async()=>{
 let calls=0
 const fetch=async(url,req)=>{
  if(!req.body)return Response.json({data:[{id:'alpha-mini'}]})
  calls++
  return new Response('prompt is too long',{status:413})
 }
 const api=gateway(fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://windows.example/v1',key:'k'})
 await assert.rejects(api.answer('hi'))
 assert.ok(calls<=2)
 const {window,windowSource}=api.context('hi').view
 assert.deepEqual([window,windowSource],[128000,'default'])
})

test('long instructions still leave room for the latest history',async()=>{
 const sent=[]
 const fetch=async(url,req)=>{
  if(!req.body)return Response.json({data:[{id:'alpha-mini',context_length:8000}]})
  sent.push(JSON.parse(req.body))
  return Response.json({choices:[{message:{content:'ok'}}]})
 }
 const api=gateway(fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://windows.example/v1',key:'k'})
 const history=[{id:1,role:'user',body:'早先说的事'},{id:2,role:'assistant',body:'记下了'}]
 await api.answer('接着说',history,{instructions:'规则'.repeat(2550)})
 assert.deepEqual(sent[0].messages.slice(1).map(m=>m.content),['早先说的事','记下了','接着说'])
})

test('an old model catalog can be opened in both directions without a user_version bump',()=>{
 const db=new DatabaseSync(':memory:')
 try{
  let catalog=modelCatalog(db)
  catalog.save({base:'https://old.test',label:'old',secret:''},[{id:'old',quality:0.5,cost:0.5}])
  const version=db.prepare('PRAGMA user_version').get().user_version
  db.exec('ALTER TABLE model_entries DROP COLUMN context_window; ALTER TABLE model_entries DROP COLUMN learned_window')
  catalog=modelCatalog(db)
  assert.equal(catalog.models()[0].name,'old')
  assert.equal(catalog.models()[0].context_window,null)
  db.prepare("INSERT INTO model_entries(connection,name,quality,cost,reasoning,vision,tools,source,created,updated) VALUES(1,'legacy-insert',0,0,0,0,0,'manual',1,1)").run()
  assert.equal(catalog.models().find(m=>m.name==='legacy-insert').learned_window,null)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,version)
 }finally{db.close()}
})
