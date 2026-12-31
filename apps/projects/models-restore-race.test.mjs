import {test} from 'node:test'
import assert from 'node:assert/strict'
import {gateway} from './gateway.mjs'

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
const resp=(status,value)=>({ok:status===200,status,headers:{get:()=>null},json:async()=>value})
// 模拟兼容 OpenAI 的服务；hold 可以扣住下一次 /models 响应，用来制造“请求还在等”的现场。
function server(names=['alpha-mini','alpha-pro']){
 const s={names,chatStatus:200,error:undefined,hold:null,calls:[]}
 s.fetch=async(url,req)=>{
  s.calls.push({url,req})
  if(url.endsWith('/models')){
   if(s.hold){const h=s.hold;s.hold=null;h.enter();return await h.result}
   return resp(200,{data:s.names.map(id=>({id}))})
  }
  return s.chatStatus===200
   ?resp(200,{choices:[{message:{content:'ok'}}],usage:{prompt_tokens:1,completion_tokens:1}})
   :resp(s.chatStatus,{error:s.error})
 }
 return s
}
function hold(s){
 let enter,release
 const entered=new Promise(r=>{enter=r}),result=new Promise(r=>{release=r})
 s.hold={enter,result}
 return {entered,release}
}
const names=info=>info.models.map(m=>m.name).sort()
const conn=(api,id=1)=>api.info().connections.find(c=>c.id===id)
const retire=async(api,s)=>{s.chatStatus=401;await assert.rejects(api.answer('你好'),e=>e.safe&&e.expired);s.chatStatus=200}

test('恢复保留导入范围：所选模型在服务上全部消失时，不导入没选过的模型',async()=>{
 const s=server(),v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 const r=await api.connect({endpoint:'https://scope.test/v1',key:'k',models:['alpha-mini']})
 assert.deepEqual(names(api.info()),['alpha-mini'])
 await retire(api,s)
 assert.equal(conn(api,r.connection).status,'expired')
 s.names=['alpha-pro']
 const out=await api.restore({connection:r.connection})
 assert.deepEqual(names(out),[],'没选过的模型不能因为原来的选择都没了就导进来')
 const c=conn(api,r.connection)
 assert.equal(c.status,'active','连接本身仍然恢复')
 assert.equal(c.retired,null)
 assert.equal(c.pickAll,false)
 assert.equal(c.hasKey,true,'密钥保留')
 assert.equal(v.map.size,1)
})

test('恢复保留导入范围：所选模型只剩一部分时，只恢复还在的那几个',async()=>{
 const s=server(['alpha-mini','alpha-pro','beta-max'])
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 const r=await api.connect({endpoint:'https://scope.test/v1',key:'k',models:['alpha-mini','alpha-pro']})
 await retire(api,s)
 s.names=['alpha-pro','gamma']
 const out=await api.restore({connection:r.connection})
 assert.deepEqual(names(out),['alpha-pro'])
 assert.ok(!names(api.info()).includes('gamma'))
})

test('恢复请求等待期间删除连接：迟到的成功响应不得重建连接',async()=>{
 const s=server(),v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 const r=await api.connect({endpoint:'https://delete.test/v1',key:'k'})
 await retire(api,s)
 const h=hold(s)
 const pending=api.restore({connection:r.connection})
 await h.entered
 await api.disconnect({connection:r.connection})
 assert.equal(api.info().connections.length,0)
 h.release(resp(200,{data:s.names.map(id=>({id}))}))
 await assert.rejects(pending,e=>e.safe&&/已被删除或变更/.test(e.message))
 assert.equal(api.info().connections.length,0,'删除后必须保持不存在')
 assert.equal(api.info().models.length,0)
 assert.equal(v.map.size,0,'不留孤儿密钥')
})

test('恢复时带了新 Key、等待期间连接被删除：不重建连接，也不留孤儿密钥',async()=>{
 const s=server(),v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 const r=await api.connect({endpoint:'https://delete.test/v1',key:'k'})
 await retire(api,s)
 const h=hold(s)
 const pending=api.restore({connection:r.connection,key:'sk-new'})
 await h.entered
 await api.disconnect({connection:r.connection})
 h.release(resp(200,{data:s.names.map(id=>({id}))}))
 await assert.rejects(pending,e=>e.safe)
 assert.equal(api.info().connections.length,0)
 assert.equal(v.map.size,0,'新封的密钥必须一起清掉')
})

test('恢复请求等待期间连接被重新导入：迟到的结果作废，不覆盖新密钥',async()=>{
 const s=server(),v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 const r=await api.connect({endpoint:'https://change.test/v1',key:'sk-old'})
 await retire(api,s)
 const h=hold(s)
 const pending=api.restore({connection:r.connection})
 await h.entered
 await api.connect({endpoint:'https://change.test/v1',key:'sk-new'})
 const before=api.info()
 h.release(resp(200,{data:s.names.map(id=>({id}))}))
 await assert.rejects(pending,e=>e.safe&&/已被删除或变更/.test(e.message))
 assert.deepEqual(names(api.info()),names(before),'迟到的恢复不得改写已导入的列表')
 await api.answer('你好')
 assert.equal(s.calls.at(-1).req.headers.Authorization,'Bearer sk-new','新密钥必须仍然生效')
})

test('迟到的失败恢复不得把已经恢复的连接打回等待区',async()=>{
 const s=server(),v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 const r=await api.connect({endpoint:'https://change.test/v1',key:'sk-old'})
 await retire(api,s)
 const h=hold(s)
 const pending=api.restore({connection:r.connection})
 await h.entered
 await api.connect({endpoint:'https://change.test/v1',key:'sk-new'})
 h.release(resp(401,{error:{message:'synthetic'}}))
 await assert.rejects(pending,e=>e.safe)
 const c=conn(api,r.connection)
 assert.equal(c.status,'active','已恢复的连接不能被过时的失败结果停用')
 assert.equal(c.retired,null)
})

test('旧试探在手动恢复成功后返回失败：不得把已恢复的连接重新停用',async()=>{
 const s=server(),v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 const r=await api.connect({endpoint:'https://probe.test/v1',key:'k'})
 await retire(api,s)
 const h=hold(s)
 const pending=api.probeRetired({now:Date.now()+86400000})
 await h.entered
 await api.restore({connection:r.connection})
 h.release(resp(503,{error:{message:'synthetic temporary failure'}}))
 const out=await pending
 assert.deepEqual(out.ready,[])
 const c=conn(api,r.connection)
 assert.equal(c.status,'active','过时的试探结果必须作废')
 assert.equal(c.retired,null)
})

test('旧试探在用户点“不再询问”后返回：不得改状态',async()=>{
 const s=server(),v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 const r=await api.connect({endpoint:'https://probe.test/v1',key:'k'})
 await retire(api,s)
 const h=hold(s)
 const pending=api.probeRetired({now:Date.now()+86400000})
 await h.entered
 api.dismiss({connection:r.connection})
 h.release(resp(200,{data:s.names.map(id=>({id}))}))
 const out=await pending
 assert.deepEqual(out.ready,[],'过时结果不能再提示')
 const c=conn(api,r.connection)
 assert.equal(c.retired.dismissed,true)
 assert.equal(c.retired.readyAt,0)
})

test('旧试探在连接被删除后返回：不得重建连接或留下废弃记录',async()=>{
 const s=server(),v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 const r=await api.connect({endpoint:'https://probe.test/v1',key:'k'})
 await retire(api,s)
 const h=hold(s)
 const pending=api.probeRetired({now:Date.now()+86400000})
 await h.entered
 await api.disconnect({connection:r.connection})
 h.release(resp(503,{error:{message:'synthetic'}}))
 await pending
 assert.equal(api.info().connections.length,0)
 assert.equal(v.map.size,0)
})
