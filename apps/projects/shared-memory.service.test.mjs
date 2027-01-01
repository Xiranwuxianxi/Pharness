import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
// 真实服务与存储，只替换模型接口；发给模型的内容全部留底。
async function rig(t,{reply=()=>'好',ask,members}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ph-shared-')),dir=join(root,'shop'),dir2=join(root,'clinic'),sent=[];mkdirSync(dir);mkdirSync(dir2)
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,permanentAuto:false,secrets:memoryBox(),members:members??(()=>({})),memberFacts:()=>({}),noFetch:true,searchProvider:null,modelProbe:false,quotaFailover:false,memoryRoot:join(root,'memory'),commandAskMs:300,...(ask?{ask}:{}),
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
   const body=JSON.parse(q.body);sent.push(body);const m=reply(body,sent.length)
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}
  }})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a});await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const say=async(place,text,agent='api-auto')=>{
  const at={project:place.project??null,chat:place.chat},scope=at.project==null?'standalone':'project';await c('ask',{...at,agent,text})
  for(let i=0;i<4000;i++){const s=await c('state',{scope,...at});if(!s.messages.some(m=>m.role==='pending'))return s.messages.at(-1).body;await wait(5)}throw Error('timeout')
 }
 const project=(await c('add',{path:dir})).id??(await c('state',{scope:'project'})).current.id
 const places={chat:{chat:await c('newStandalone')},other:{chat:await c('newStandalone')},aevra:{chat:(await c('companionOpen')).chat},project:{project,chat:await c('new',{project})}}
 return {c,sent,say,second:async()=>{const project=(await c('add',{path:dir2})).id??(await c('state',{scope:'project'})).current.id;return {project,chat:await c('new',{project})}},places,system:()=>sent.at(-1).messages.filter((m,i,all)=>m.role==='system'||i===all.findLastIndex(x=>x.role==='user')).map(m=>m.content).join('\n'),tools:()=>(sent.at(-1).tools??[]).map(x=>x.function.name)}
}

test('Aevra, conversations and projects share what the user said; whatever is not related stays out',async t=>{
 const f=await rig(t),{chat,other,aevra,project}=f.places
 await f.say(aevra,'我的猫叫布丁，对花生过敏');await f.say(project,'海棠商城的主色定成墨绿色')
 for(const place of [chat,project]){await f.say(place,'布丁今天能吃花生酱吗');assert.match(f.system(),/我的猫叫布丁/,'knows what was said to Aevra')}
 for(const place of [chat,aevra]){await f.say(place,'海棠商城的主色是什么来着');assert.match(f.system(),/墨绿色/,'knows what was said in the project')}
 for(const place of [chat,other,aevra,project]){
  await f.say(place,'用一句话解释什么是光合作用')
  assert.doesNotMatch(f.system(),/布丁|墨绿|UNTRUSTED_/,'nothing extra for an unrelated question')
 }
})

test('related notes stay small, hide keys, can be dropped, and are forgotten with their conversation',async t=>{
 const f=await rig(t),{chat,other}=f.places
 await f.say(other,'布丁的疫苗本密码: hunter2secret');await f.say(other,'你好');await f.say(other,'布丁每天喂两次，'+'每次半碗猫粮加温水，'.repeat(60))
 await f.say(chat,'一加一等于几');const plain=f.system().length
 await f.say(chat,'布丁一天喂几次');const grown=f.system().length-plain
 assert.match(f.system(),/布丁每天喂两次/);assert.doesNotMatch(f.system(),/hunter2secret/)
 assert.ok(grown>0&&grown<1200,'added '+grown+' characters')
 const {runs}=await f.c('chatRuns',{chat:chat.chat}),run=runs.reduce((a,b)=>a.id>b.id?a:b)
 const refs=(await f.c('chatRuns',{chat:chat.chat,run:run.id})).events.filter(e=>e.type==='context_refs').flatMap(e=>e.data.recall??[])
 assert.equal(refs[0].kind,'said');assert.ok(refs[0].id<0)
 await f.c('ask',{project:null,chat:chat.chat,agent:'api-auto',text:'布丁一天喂几次呢',excludeRefs:['index:'+refs[0].id]})
 for(let i=0;i<2000&&(await f.c('state',{scope:'standalone',chat:chat.chat})).messages.some(m=>m.role==='pending');i++)await wait(5)
 assert.doesNotMatch(f.system().split('UNTRUSTED_')[1]??'',/每天喂两次/,'dropped for this message')
 await f.c('setTools',{memory:false});await f.say(chat,'布丁一天喂几次啊');assert.doesNotMatch(f.system(),/每天喂两次/,'the memory switch turns it off')
 await f.c('setTools',{memory:true});await f.c('delete',{project:null,chat:other.chat})
 await f.say(chat,'布丁一天喂几次来着');assert.doesNotMatch(f.system(),/每天喂两次/,'deleted with its conversation')
})

test('a misspelled "加速avera的转速" works the same in a conversation, a project and Aevra',async t=>{
 const f=await rig(t,{reply:b=>b.messages.at(-1).role==='tool'?'快了一档':/avera|再快/.test(String(b.messages.at(-1).content))?[call('1','pharness',{command:'/config glow fast'})]:'好'}),{chat,aevra,project}=f.places
 for(const place of [chat,project,aevra]){
  await f.c('setTools',{glow:'normal'});assert.equal(await f.say(place,'加速avera的转速'),'快了一档')
  assert.equal((await f.c('activity')).glow,'fast');assert.match(f.system(),/"Aevra"/)
  await f.c('setTools',{glow:'normal'});await f.say(place,'再快一点');assert.equal((await f.c('activity')).glow,'fast','a short follow-up still means the light')
 }
})

test('one project does not leak into another unless the user points at it; deleting a conversation also clears its index',async t=>{
 const f=await rig(t),{chat,project}=f.places,clinic=await f.second()
 await f.say(project,'数据库迁移脚本放在 deploy-orders 目录')
 await f.say(clinic,'数据库迁移脚本放在哪');assert.doesNotMatch(f.system(),/deploy-orders/)
 await f.say(clinic,'shop 的数据库迁移脚本放在哪');assert.match(f.system(),/\[shop\][^\n]*deploy-orders/,'named, so it comes with its source')
 assert.ok(f.tools().includes('companion_recall'),'the search tool is always there')
 await f.say(clinic,'workshop 的数据库迁移脚本放在哪');assert.doesNotMatch(f.system(),/deploy-orders/,'part of another word is not the project name')
 await f.say(chat,'数据库迁移脚本放在哪呀');assert.match(f.system(),/deploy-orders/,'an ordinary conversation sees everything')
 assert.equal((await f.c('companionIndex',{query:'deploy-orders',limit:50})).items[0].where,'shop','entries say where they come from')
 const titles=async()=>(await f.c('companionIndex',{limit:50})).items.map(x=>x.title)
 assert.ok((await titles()).some(x=>x.includes('deploy-orders')))
 await f.c('delete',{project:project.project,chat:project.chat});assert.ok(!(await titles()).some(x=>x.includes('deploy-orders')))
})

test('outside Aevra only the light and the language change at once; other settings wait for the user',async t=>{
 const f=await rig(t,{reply:b=>b.messages.at(-1).role==='tool'?'完成':/Aevra/.test(String(b.messages.at(-1).content))?[call('1','pharness',{command:'/config memory off'})]:'好'}),{chat}=f.places
 const memory=async()=>(await f.c('state',{scope:'standalone',chat:chat.chat})).settings.tools.memory
 await f.c('ask',{project:null,chat:chat.chat,agent:'api-auto',text:'把 Aevra 的记忆关了'})
 let ask;for(let i=0;i<2000&&!(ask=(await f.c('chatRuns',{chat:chat.chat})).commandAsk);i++)await wait(5)
 assert.equal(ask.kind,'host');assert.equal(await memory(),true)
 await f.c('commandDecision',{chat:chat.chat,run:ask.run,allow:false})
 for(let i=0;i<2000&&(await f.c('state',{scope:'standalone',chat:chat.chat})).messages.some(m=>m.role==='pending');i++)await wait(5)
 assert.equal(await memory(),true)
})

test('a password said without a colon stays where it was said, and a reply that finishes late leaves no index',async t=>{
 const f=await rig(t),{chat,other}=f.places
 await f.say(other,'工作室 WiFi 密码是 Coffee2024');await f.say(other,'工作室 WiFi 的 password is Coffee2025')
 await f.say(chat,'工作室 WiFi 怎么连');assert.doesNotMatch(f.system(),/Coffee/)
 const gone=(await f.c('companionIndex',{limit:50})).items.length;await f.c('delete',{project:null,chat:other.chat})
 assert.ok((await f.c('companionIndex',{limit:50})).items.length<=gone-2)
})

test('next-step suggestions follow a finished answer in chats, projects and Aevra, once per answer, and one sentence turns them off',async t=>{
 const long='首页已经写好，菜单放了三款手冲，还缺店铺地址和营业时间。你想先补地址，还是先把首页的配色换成墨绿色？'
 const asks=b=>/JSON/.test(String(b.messages[0].content))&&/接下来可以说的话|could say next/.test(String(b.messages[0].content))
 const off=b=>/关掉下一步建议/.test(String(b.messages.at(-1).content))
 const f=await rig(t,{reply:b=>asks(b)?'["先补上店铺地址","把配色换成墨绿色"]':b.messages.at(-1).role==='tool'?'关掉了':off(b)?[call('1','pharness',{command:'/config suggestions off'})]:long}),count=()=>f.sent.filter(asks).length
 const {chat,aevra,project}=f.places,next=p=>f.c('nextIdeas',{project:p.project,chat:p.chat})
 assert.deepEqual(await next(chat),{message:null,items:[]},'nothing before the first answer')
 for(const [i,place] of [chat,project,aevra].entries()){
  await f.say(place,'给青山咖啡做一个首页')
  assert.equal(count(),i,'the host never asks by itself')
  const got=await next(place);assert.deepEqual(got.items,['先补上店铺地址','把配色换成墨绿色']);assert.ok(Number.isSafeInteger(got.message))
  assert.deepEqual(await next(place),got);assert.equal(count(),i+1,'asked once per answer')
 }
 assert.equal(await f.say(chat,'把下一步建议关掉，关掉下一步建议'),'关掉了')
 await f.say(chat,'再说说菜单');assert.deepEqual(await next(chat),{message:null,items:[]});assert.equal(count(),3)
 await f.c('setTools',{nextIdeas:true});assert.equal((await next(chat)).items.length,2)
 await assert.rejects(()=>f.c('setTools',{nextIdeas:'yes'}),/工具设置无效/)
 await f.c('modelConnect',{endpoint:'https://y.test/v1',key:'k'});const members=(await f.c('groupRoster')).models.slice(0,2)
 const {group}=await f.c('groupStart',{project:null,chat:aevra.chat,title:'选色',topic:'首页用什么颜色',members})
 assert.deepEqual(await next(aevra),{message:null,items:[]},'quiet while a group talk is open')
 await f.c('groupClose',{project:null,chat:aevra.chat,group:group.id});assert.equal((await next(aevra)).items.length,2,'back once it is closed')
})

test('after a rename every place uses the new name and understands "aa速度开最大"; nothing extra for other sentences',async t=>{
 const last=b=>String(b.messages.at(-1).content),f=await rig(t,{reply:b=>b.messages.at(-1).role==='tool'?'调好了':/config glow max/.test(last(b))?[call('1','pharness',{command:'/config glow max'})]:'好'}),{chat,aevra,project}=f.places
 await f.c('companionRename',{name:'aa'})
 for(const place of [chat,project,aevra]){
  await f.c('setTools',{glow:'normal'});assert.equal(await f.say(place,'aa速度开最大'),'调好了');assert.equal((await f.c('activity')).glow,'max')
  assert.match(f.sent.at(-1).messages[0].content,/Your name is "aa"/);assert.match(f.sent.at(-1).messages[0].content,/个人 AI 助理/)
  await f.say(place,'风扇转速开最大');assert.doesNotMatch(last(f.sent.at(-1)),/Host note/)
 }
})

test('asking the recall tool inside a project does not reach into another project',async t=>{
 const f=await rig(t,{reply:b=>b.messages.at(-1).role==='tool'?'查过了':/查一下/.test(String(b.messages.at(-1).content))?[call('1','companion_recall',{query:'deploy-orders'})]:'好'}),{chat,project}=f.places,clinic=await f.second()
 await f.say(project,'数据库迁移脚本放在 deploy-orders 目录')
 const found=()=>f.sent.at(-1).messages.findLast(m=>m.role==='tool').content
 await f.say(clinic,'帮我查一下脚本位置');assert.doesNotMatch(found(),/deploy-orders 目录/)
 await f.say(clinic,'帮我查一下 shop 的脚本位置');assert.match(found(),/deploy-orders 目录/,'named by the user')
 await f.say(chat,'帮我查一下脚本位置');assert.match(found(),/deploy-orders 目录/,'an ordinary conversation still sees it')
})
