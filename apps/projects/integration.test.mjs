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
 for(let i=0;i<40&&!calls.length;i++)await wait(10)
 await wait(10)
 assert.equal(calls.length,1)
 assert.equal(calls[0].model,'alpha-mini')
 assert.deepEqual(calls[0].messages.slice(1).map(x=>x.content),['先前的问题','你好'])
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
