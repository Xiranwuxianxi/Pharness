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
// 模拟兼容 OpenAI 的服务：模型列表、/models 状态、对话状态与额度错误都可改。
function fakeServer(models=['alpha-mini','alpha-pro']){
 const s={models,calls:[],modelStatus:200,chatStatus:200,error:undefined}
 s.fetch=async(url,req)=>{
  s.calls.push({url,req,body:req.body?JSON.parse(req.body):null})
  if(url.endsWith('/models'))return {ok:s.modelStatus===200,status:s.modelStatus,json:async()=>({data:s.models.map(id=>({id}))})}
  return {ok:s.chatStatus===200,status:s.chatStatus,headers:{get:()=>null},
   json:async()=>({error:s.error,choices:[{message:{content:'ok'}}],usage:{prompt_tokens:40,completion_tokens:5}})}
 }
 return s
}
const names=info=>info.models.map(m=>m.name).sort()
const conn=(api,id=1)=>api.info().connections.find(c=>c.id===id)

test('导入时可以只选一部分模型，之后的刷新不再把没选过的模型加回来',async()=>{
 const s=fakeServer(['alpha-mini','alpha-pro','beta-max'])
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 const probe=await api.test({endpoint:'https://example.org/v1',key:'k'})
 assert.deepEqual(probe.models.map(m=>m.name).sort(),['alpha-mini','alpha-pro','beta-max'])
 assert.equal(probe.models.length,3)
 const r=await api.connect({endpoint:'https://example.org/v1',key:'k',models:['alpha-mini']})
 assert.deepEqual(names(r),['alpha-mini'])
 assert.equal(conn(api).pickAll,false)
 // 服务新增模型：只导入所选的连接不会自动加回来。
 s.models=['alpha-mini','alpha-pro','gamma']
 const again=await api.refresh({connection:r.connection})
 assert.deepEqual(names(again),['alpha-mini'])
 // 服务上已经不存在的那一个单独删掉，同组其他模型不受影响。
 s.models=['alpha-pro']
 const pruned=await api.refresh({connection:r.connection})
 assert.deepEqual(names(pruned),[])
 assert.equal(conn(api).status,'active')
 // 重新导入并全选：整组回来。
 const all=await api.connect({endpoint:'https://example.org/v1',key:'k'})
 assert.deepEqual(names(all),['alpha-pro'])
 assert.equal(conn(api).pickAll,true)
})

test('没有选中任何模型时不动已保存的列表',async()=>{
 const s=fakeServer(['alpha-mini'])
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k'})
 const before=api.info()
 await assert.rejects(api.connect({endpoint:'https://example.org/v1',key:'k',models:['nope']}),e=>e.safe&&/没有选中/.test(e.message))
 assert.deepEqual(names(api.info()),names(before))
 await assert.rejects(api.connect({endpoint:'https://example.org/v1',key:'k',models:[1]}),/选择的模型列表不正确/)
})

test('凭据失效：整组移入等待区，密钥保留，可一键恢复',async()=>{
 const s=fakeServer(['alpha-mini','alpha-pro'])
 const v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 await api.connect({endpoint:'https://example.org/v1',key:'sk-keep-me'})
 s.chatStatus=401
 await assert.rejects(api.answer('你好'),e=>e.safe&&e.expired&&/等待区/.test(e.message)&&!/sk-keep-me/.test(e.message))
 const c=conn(api)
 assert.equal(c.status,'expired')
 assert.equal(c.hasKey,true,'密钥保留')
 assert.equal(c.retired.reason,'key')
 assert.equal(c.retired.dismissed,false)
 assert.equal(v.map.size,1,'钥匙串条目仍在')
 assert.equal(api.info().count,0,'停用后不参与路由')
 // 停用期间刷新被拒绝，且不打服务。
 const before=s.calls.length
 await assert.rejects(api.refresh(),/等待区/)
 assert.equal(s.calls.length,before)
 // 一键恢复：密钥还在就能整组回来。
 s.chatStatus=200
 const r=await api.restore({connection:c.id})
 assert.equal(conn(api).status,'active')
 assert.equal(conn(api).retired,null)
 assert.deepEqual(names(r),['alpha-mini','alpha-pro'])
 await api.answer('你好')
 assert.equal(s.calls.at(-1).req.headers.Authorization,'Bearer sk-keep-me')
})

test('额度用完：移入等待区并记下原因，恢复前不会自动回到路由',async()=>{
 const s=fakeServer(['alpha-mini'])
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k'})
 s.chatStatus=429
 s.error={code:'insufficient_quota',message:'quota exhausted'}
 await assert.rejects(api.answer('你好'),e=>e.safe&&/额度已用完/.test(e.message))
 const c=conn(api)
 assert.equal(c.status,'expired')
 assert.equal(c.retired.reason,'quota')
 assert.equal(c.hasKey,true)
 assert.equal(api.info().count,0)
 // 额度没回来时点恢复：能列出模型也不能恢复，必须真发一次请求确认。
 await assert.rejects(api.restore({connection:c.id}),e=>e.safe&&/额度还没恢复/.test(e.message))
 assert.equal(conn(api).status,'expired')
})

test('试探只提示、不自动恢复；不再询问后不再试探',async()=>{
 const s=fakeServer(['alpha-mini'])
 const api=gateway(s.fetch,{secrets:fakeVault().box})
 await api.connect({endpoint:'https://example.org/v1',key:'k'})
 s.chatStatus=429
 s.error={code:'insufficient_quota'}
 await assert.rejects(api.answer('你好'),e=>e.safe)
 assert.equal(conn(api).status,'expired')
 // 额度还没回来：试探失败，连接仍在等待区。
 let probe=await api.probeRetired({now:Date.now()+3600000})
 assert.deepEqual(probe.ready,[])
 assert.equal(conn(api).status,'expired')
 // 额度回来了：只记下“可以恢复”，不自动恢复。
 s.chatStatus=200
 s.error=undefined
 probe=await api.probeRetired({now:Date.now()+3600000})
 assert.equal(probe.ready.length,1)
 const c=conn(api)
 assert.equal(c.status,'expired','不自动恢复')
 assert.ok(c.retired.readyAt>0)
 // 已经提示过就不再重复试探。
 assert.deepEqual((await api.probeRetired({now:Date.now()+7200000})).ready,[])
 // 不再询问：不再试探。
 api.dismiss({connection:c.id})
 assert.equal(conn(api).retired.dismissed,true)
 assert.deepEqual((await api.probeRetired({now:Date.now()+7200000})).ready,[])
 // 用户自己去等待区点恢复。
 const r=await api.restore({connection:c.id})
 assert.equal(conn(api).status,'active')
 assert.deepEqual(names(r),['alpha-mini'])
})

test('恢复时可以同时换一个 Key；旧的密钥引用被清掉',async()=>{
 const s=fakeServer(['alpha-mini'])
 const v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 await api.connect({endpoint:'https://example.org/v1',key:'sk-old'})
 s.modelStatus=401
 await assert.rejects(api.refresh(),e=>e.safe&&e.expired)
 assert.equal(v.map.size,1)
 s.modelStatus=200
 await api.restore({connection:1,key:'sk-new'})
 assert.equal(v.map.size,1)
 assert.equal(v.removed.length,1)
 await api.answer('你好')
 assert.equal(s.calls.at(-1).req.headers.Authorization,'Bearer sk-new')
})

test('删除连接时密钥才彻底清掉',async()=>{
 const s=fakeServer(['alpha-mini'])
 const v=fakeVault()
 const api=gateway(s.fetch,{secrets:v.box})
 await api.connect({endpoint:'https://example.org/v1',key:'sk-gone'})
 s.chatStatus=401
 await assert.rejects(api.answer('你好'),e=>e.safe)
 await api.disconnect({connection:1})
 assert.equal(v.map.size,0)
 assert.equal(api.info().total,0)
})
