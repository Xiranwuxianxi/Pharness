import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'

test('Model discovery through service keeps history inside the selected project',async t=>{
 const calls=[]
 const api=service(undefined,':memory:',{fetch:async (url,init)=>{
   if(url.endsWith('/models'))return {ok:true,json:async()=>({data:[{id:'alpha-mini'},{id:'alpha-pro'}]})}
   calls.push(JSON.parse(init.body))
   return {ok:true,json:async()=>({choices:[{message:{content:'已完成'}}],usage:{prompt_tokens:7}})}
 }})
 t.after(()=>api.close())
 const handle=a=>api.handle(a)
 await handle({op:'modelConnect',endpoint:'https://example.org/v1',key:'example'})
 const project=await handle({op:'add',path:resolve('.')})
 const chat=await handle({op:'new',project})
 await handle({op:'message',project,chat,text:'先前的问题'})
 await handle({op:'ask',agent:'api-auto',project,chat,text:'你好'})
 const other=await handle({op:'add',path:resolve('apps')})
 await handle({op:'new',project:other})
 for(let i=0;i<3000&&!calls.length;i++)await wait(10)
 await wait(10)
 assert.equal(calls.length,1)
 assert.equal(calls[0].model,'alpha-mini')
 assert.deepEqual(calls[0].messages.slice(1).map(x=>x.content.replace(/^\(Today is [^)]*\)\n\n/,'')),['先前的问题','你好'])
 assert.equal((await handle({op:'state',project,chat})).messages.at(-1).body,'已完成')
 assert.equal((await handle({op:'state',project:other})).messages.length,0)
})

test('Full capture, OCR, classification, verification and independent vault persistence',async t=>{
 const parent=resolve(process.env.PH_TEST_TMP||'.local')
 mkdirSync(parent,{recursive:true})
 const root=mkdtempSync(join(parent,'pharness-it-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const db=join(root,'project.db'),defaultVault=join(root,'Vault')
 const image='data:image/png;base64,'+readFileSync('src-tauri/icons/icon.png').toString('base64')
 const api=service(undefined,db,{defaultVault,recognize:async()=> '人工智能 测试图片'})
 let published
 try{
   const item=await api.handle({op:'kbCapture',source:'手工制作的测试图',image})
   assert.equal(item.topic,'人工智能')
   await assert.rejects(api.handle({op:'kbPublish',id:item.id,verified:false,evidence:'test'}))
   published=await api.handle({op:'kbPublish',id:item.id,verified:true,evidence:'逐字比对原图'})
   assert.match(readFileSync(published.path,'utf8'),/人工智能/)
   assert.equal(readFileSync(published.imagePath).toString('base64'),image.split(',')[1])
 }finally{api.close()}
 const second=service(undefined,db,{defaultVault:join(root,'Other')})
 try{
   const state=await second.handle({op:'kbState'})
   assert.equal(state.vault,defaultVault)
   assert.equal(state.items[0].status,'published')
 }finally{second.close()}
})

test('Saved connections and models survive a restart, route immediately and never store the key in SQLite',async t=>{
 const parent=resolve(process.env.PH_TEST_TMP||'.local')
 mkdirSync(parent,{recursive:true})
 const root=mkdtempSync(join(parent,'pharness-models-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const db=join(root,'project.db')
 // 模拟系统钥匙串：跨“重启”共享，保存后数据库只出现引用。
 const vault=new Map()
 const secrets={async seal(p){const r='fake:'+(vault.size+1);vault.set(r,p);return r},async open(r){return vault.get(r)},async remove(r){vault.delete(r)}}
 const server={models:['alpha-mini','alpha-pro'],chat:200,calls:[]}
 const fetch=async(url,init)=>{
   server.calls.push({url,auth:init.headers.Authorization,body:init.body&&JSON.parse(init.body)})
   if(url.endsWith('/models'))return {ok:true,json:async()=>({data:server.models.map(id=>({id}))})}
   return {ok:server.chat===200,status:server.chat,json:async()=>({choices:[{message:{content:'持久化回复'}}]})}
 }
 const first=service(undefined,db,{fetch,secrets})
 try{
   const r=await first.handle({op:'modelConnect',endpoint:'https://example.org/v1',key:'sk-persist-secret'})
   assert.equal(r.count,2)
   await first.handle({op:'modelAdd',name:'my-custom'})
 }finally{first.close()}
 const raw=readFileSync(db).toString('latin1')+(()=>{try{return readFileSync(db+'-wal').toString('latin1')}catch{return ''}})()
 assert.doesNotMatch(raw,/sk-persist-secret/)
 server.calls.length=0
 const second=service(undefined,db,{fetch,secrets})
 try{
 const info=await second.handle({op:'modelInfo'})
 assert.equal(server.calls.length,0)
 assert.deepEqual(info.models.map(m=>m.name).sort(),['alpha-mini','alpha-pro','my-custom'])
 assert.equal(info.models.find(m=>m.name==='my-custom').source,'manual')
 assert.equal(info.connections[0].hasKey,true)
 assert.doesNotMatch(JSON.stringify(info),/sk-persist-secret|fake:/)
 const project=await second.handle({op:'add',path:resolve('.')})
 const chat=await second.handle({op:'new',project})
 await second.handle({op:'ask',agent:'api-auto',project,chat,text:'你好'})
 for(let i=0;i<3000&&(await second.handle({op:'state',project,chat})).messages.at(-1).role==='pending';i++)await wait(10)
 assert.equal((await second.handle({op:'state',project,chat})).messages.at(-1).body,'持久化回复')
 assert.equal(server.calls.at(-1).auth,'Bearer sk-persist-secret')
 // 刷新：消失的自动发现模型删除，手动模型保留
 server.models=['alpha-mini']
 const refreshed=await second.handle({op:'modelRefresh'})
 assert.deepEqual(refreshed.models.map(m=>m.name).sort(),['alpha-mini','my-custom'])
 // 401：对话里写入脱敏错误，连接整组移入等待区，密钥保留
 server.chat=401
 await second.handle({op:'ask',agent:'api-auto',project,chat,text:'再问一次'})
 for(let i=0;i<3000&&(await second.handle({op:'state',project,chat})).messages.at(-1).role==='pending';i++)await wait(10)
 const failed=(await second.handle({op:'state',project,chat})).messages.at(-1)
 assert.equal(failed.role,'error')
 assert.match(failed.body,/等待区/)
 assert.doesNotMatch(failed.body,/sk-persist-secret/)
 const expired=await second.handle({op:'modelInfo'})
 assert.equal(expired.connections[0].status,'expired')
 assert.equal(expired.connections[0].retired.reason,'key')
 assert.equal(expired.count,0)
 assert.equal(vault.size,1,'密钥保留，删除连接时才清掉')
 await second.handle({op:'modelDisconnect'})
 assert.equal((await second.handle({op:'modelInfo'})).total,0)
 assert.equal(vault.size,0)
 }finally{second.close()}
})
