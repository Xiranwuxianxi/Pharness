import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {AVATARS,parseModerator,nextByRoundRobin,normalizeRoster,pickAvatar} from './group.mjs'

async function app(t,{moderator='理由充分。\nNEXT: {pick}',seatReply='本机助手的意见',modelReply='模型的看法',options={}}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-group-'))
 const asked=[],bodies=[]
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),noFetch:true,searchProvider:null,
  memoryRoot:join(root,'memory'),modelProbe:false,
  members:()=>({codex:{kind:'cli',short:'小码'}}),
  ask:async(id,text,image,dir,meta)=>{asked.push({id,text,dir,policy:meta?.policy});return seatReply},
  groupModel:async(member,prompt)=>{asked.push({id:'model:'+member.ref,text:prompt,policy:'read'});return modelReply},
  promptComplete:async()=>moderator.replace('{pick}','model:'+modelId),
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
   bodies.push(JSON.parse(q.body))
   return {ok:true,status:200,json:async()=>({choices:[{message:{content:'好'}}],usage:{prompt_tokens:5,completion_tokens:1}})}
  },
  ...options})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a})
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=await c('newStandalone')
 const roster=await c('groupRoster')
 const modelId=Number(roster.models[0].ref)
 return {c,chat,roster,asked,bodies,modelId,
  start:(extra={})=>c('groupStart',{project:null,chat,title:'接口评审',topic:'把群聊跑通',
    members:[{kind:'model',ref:String(modelId),name:'阿尔法'},{kind:'seat',ref:'codex',name:'小码'}],...extra}),
  get:g=>c('groupGet',{project:null,chat,group:g}),
  turn:g=>c('groupTurn',{project:null,chat,group:g})}
}

test('roster only offers usable models and local assistants, with the shared avatar set',async t=>{
 const f=await app(t)
 assert.deepEqual(f.roster.seats.map(s=>s.ref),['codex'])
 assert.equal(f.roster.models.length,1)
 assert.equal(f.roster.avatars.length,AVATARS.length)
 assert.ok(f.roster.avatars.every(a=>a.id&&a.color&&a.path))
})

test('the agent can open a group chat and the host records the opening note',async t=>{
 const f=await app(t)
 const view=await f.start()
 assert.equal(view.group.title,'接口评审')
 assert.equal(view.group.moderator,'host')
 assert.deepEqual(view.members.map(m=>m.name),['阿尔法','小码'])
 assert.ok(view.members.every(m=>AVATARS.some(a=>a.id===m.avatar)))
 assert.equal(view.messages.length,1)
 assert.equal(view.messages[0].speaker,'host')
 const list=await f.c('groupList',{project:null,chat:f.chat})
 assert.equal(list.length,1)
 assert.equal(list[0].members,2)
})

test('a group chat refuses members that are not usable models or assistants',async t=>{
 const f=await app(t)
 await assert.rejects(()=>f.start({members:[{kind:'model',ref:'999',name:'幽灵'},{kind:'seat',ref:'codex',name:'小码'}]}),/不在可用的模型或助手里/)
 await assert.rejects(()=>f.start({members:[{kind:'seat',ref:'codex',name:'小码'}]}),/至少需要两个成员/)
})

test('the moderator picks the next speaker and that member answers read-only',async t=>{
 const f=await app(t)
 const view=await f.start()
 const after=await f.turn(view.group.id)
 const last=after.messages.at(-1)
 assert.equal(last.speaker,'model:'+f.modelId)
 assert.equal(last.name,'阿尔法')
 assert.equal(last.body,'模型的看法')
 assert.equal(after.messages.length,2)
})

test('a local assistant can be the one who speaks',async t=>{
 const f=await app(t,{moderator:'让本机助手说。\nNEXT: seat:codex'})
 const view=await f.start()
 const after=await f.turn(view.group.id)
 assert.equal(after.messages.at(-1).speaker,'seat:codex')
 assert.equal(after.messages.at(-1).body,'本机助手的意见')
 // 群聊发言一律只读：本机助手拿到的是 read 策略，没有命令、网络和写文件。
 assert.equal(f.asked.find(a=>a.id==='codex')?.policy,'read')
})

test('a designated member moderates instead of the host',async t=>{
 const f=await app(t,{moderator:'NEXT: model:{pick}'})
 const view=await f.start({moderator:'seat:codex'})
 assert.equal(view.group.moderator,'seat:codex')
 const after=await f.turn(view.group.id)
 // 主持人自己先说了一段（由本机助手通道发出），再点名下一位。
 assert.equal(after.messages.at(-2).speaker,'seat:codex')
 assert.equal(after.messages.at(-1).speaker,'model:'+f.modelId)
})

test('DONE ends the discussion without another speaker',async t=>{
 const f=await app(t,{moderator:'已经聊完了。\nDONE'})
 const view=await f.start()
 const after=await f.turn(view.group.id)
 assert.equal(after.done,true)
 assert.equal(after.messages.length,2)
 assert.equal(after.messages.at(-1).speaker,'host')
})

test('an unusable moderator choice falls back to the member who spoke least',async t=>{
 const f=await app(t,{moderator:'随便聊聊'})
 const view=await f.start()
 const after=await f.turn(view.group.id)
 assert.equal(after.messages.at(-1).speaker,'model:'+f.modelId)
})

test('the owner can speak, close the group, and a closed group takes no more turns',async t=>{
 const f=await app(t)
 const view=await f.start()
 await f.c('groupSay',{project:null,chat:f.chat,group:view.group.id,body:'你们先各自说说'})
 const said=await f.get(view.group.id)
 assert.equal(said.messages.at(-1).speaker,'owner')
 await f.c('groupClose',{project:null,chat:f.chat,group:view.group.id})
 await assert.rejects(()=>f.turn(view.group.id),/群聊已结束/)
 await assert.rejects(()=>f.c('groupSay',{project:null,chat:f.chat,group:view.group.id,body:'还在吗'}),/群聊已结束/)
})

test('成员写成名字或带前缀的编号都认得；主持人写错就由 Pharness 主持',async t=>{
 const f=await app(t,{})
 const m=f.roster.models[0]
 const view=await f.start({moderator:'主持人',members:[{kind:'seat',ref:'seat:codex'},{ref:m.name}]})
 assert.deepEqual(view.members.map(x=>x.kind),['seat','model']);assert.equal(view.group.moderator,'host')
 await assert.rejects(f.start({members:[{kind:'seat',ref:m.ref},{kind:'seat',ref:'codex'}]}),/不在可用/,'写明是助手就不能换成模型')
})

test('a group chat belongs to its conversation and cannot be read from another one',async t=>{
 const f=await app(t)
 const view=await f.start()
 const other=await f.c('newStandalone')
 await assert.rejects(()=>f.c('groupGet',{project:null,chat:other,group:view.group.id}),/群聊不存在/)
 assert.equal((await f.c('groupList',{project:null,chat:other})).length,0)
})

test('an attended turn offers the group tools; nothing is created without a call',async t=>{
 const f=await app(t)
 await f.c('ask',{project:null,chat:f.chat,agent:'api-auto',text:'拉个群让他们聊聊'})
 for(let i=0;i<6000;i++){const st=await f.c('state',{scope:'standalone',chat:f.chat});if(!st.messages.some(m=>m.role==='pending'))break;await new Promise(r=>setTimeout(r,5))}
 const names=(f.bodies[0]?.tools??[]).map(x=>x.function?.name??x.name)
 assert.ok(names.includes('group_roster'))
 assert.ok(names.includes('group_start'))
 // 工具表里带群聊入口，但没人调用就不会凭空建群。
 assert.equal((await f.c('groupList',{project:null,chat:f.chat})).length,0)
})

test('pure helpers: roster limits, avatars, moderator parsing and round robin',()=>{
 const roster=normalizeRoster([{kind:'model',ref:'1',name:'甲'},{kind:'model',ref:'1',name:'甲'},{kind:'seat',ref:'codex',name:'乙'}])
 assert.equal(roster.length,2)
 assert.equal(pickAvatar('甲'),pickAvatar('甲'))
 assert.throws(()=>normalizeRoster(Array.from({length:21},(_,i)=>({kind:'model',ref:String(i),name:'成员'+i}))),/最多/)
 const members=[{kind:'model',ref:'1',name:'甲'},{kind:'seat',ref:'codex',name:'乙'}]
 assert.equal(parseModerator('NEXT: seat:codex',members).speaker.ref,'codex')
 assert.equal(parseModerator('下一位是乙',members).speaker.name,'乙')
 assert.equal(parseModerator('NEXT: 不存在的人',members).speaker,null)
 assert.equal(parseModerator('DONE',members).done,true)
 const spoken=[{speaker:'model:1'}]
 assert.equal(nextByRoundRobin(members,spoken).ref,'codex')
})
