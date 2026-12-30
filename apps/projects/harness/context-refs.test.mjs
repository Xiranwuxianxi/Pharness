import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from '../service.mjs'
import {memoryBox} from '../store.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})

function make(root,db,script){
  const bodies=[];let turn=0
  const api=service(undefined,db,{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
    memoryRoot:join(root,'memory'),modelProbe:false,commandAskMs:2000,
    fetch:async(url,q)=>{
      if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
      bodies.push(JSON.parse(q.body))
      const m=script[turn++%script.length]
      return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:2}})}
    }})
  const c=(op,a={})=>api.handle({op,...a})
  const idle=async chat=>{for(let i=0;i<6000;i++){const m=(await c('state',{scope:'standalone',chat})).messages;if(!m.some(x=>x.role==='pending'))return m;await wait(5)}throw Error('run never settled')}
  const lastRun=async chat=>{const {runs}=await c('chatRuns',{chat});return runs.reduce((a,b)=>(a.id>b.id?a:b))}
  const eventsOf=async chat=>(await c('chatRuns',{chat,run:(await lastRun(chat)).id})).events
  const refsOf=async chat=>(await eventsOf(chat)).filter(e=>e.type==='context_refs').map(e=>e.data??{})
  return {api,c,bodies,idle,lastRun,eventsOf,refsOf}
}

async function boot(t,script){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-refs-')),dir=join(root,'docs'),db=join(root,'t.sqlite')
  mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'内容\n')
  const f=make(root,db,script)
  t.after(async()=>{try{await f.api.close()}catch{};try{rmSync(root,{recursive:true,force:true})}catch{}})
  await f.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
  const chat=await f.c('newStandalone')
  await f.c('setWorkdir',{project:null,chat,path:dir,allow:true})
  return {...f,dir,chat,ask:(text,extra={})=>f.c('ask',{project:null,chat,agent:'api-auto',text,...extra})}
}

test('a run records which summary it actually carried, without storing the summary text',async t=>{
  const f=await boot(t,['第一轮答复','第二轮答复'])
  await f.ask('第一轮问题');await f.idle(f.chat)
  const summary='这段对话的摘要：用户在做启动超时排查。'
  await f.c('saveSummary',{project:null,chat:f.chat,summary,covered:1})
  f.bodies.length=0
  await f.ask('第二轮问题');await f.idle(f.chat)

  const refs=await f.refsOf(f.chat)
  assert.equal(refs.length,1)
  assert.equal(refs[0].summaryChars,summary.length,'记下摘要长度')
  assert.equal(typeof refs[0].summaryCovered,'number')
  // 事件里只有事实，不带摘要正文。
  assert.equal(JSON.stringify(refs).includes(summary.slice(0,12)),false,'摘要正文不进事件')
  // 而这一轮请求确实带上了摘要。
  assert.ok(JSON.stringify(f.bodies.at(-1).messages).includes(summary.slice(0,12)),'本轮确实注入了摘要')
})

test('excluding the summary for one turn drops it from that request only',async t=>{
  const f=await boot(t,['第一轮答复','第二轮答复'])
  await f.ask('第一轮问题');await f.idle(f.chat)
  const summary='这段对话的摘要：用户在做启动超时排查。'
  await f.c('saveSummary',{project:null,chat:f.chat,summary,covered:1})

  f.bodies.length=0
  await f.ask('这轮不要摘要',{excludeRefs:['summary']});await f.idle(f.chat)
  assert.equal(JSON.stringify(f.bodies.at(-1).messages).includes(summary.slice(0,12)),false,'被剔除的这一轮不带摘要')
  const [dropped]=await f.refsOf(f.chat)
  assert.equal(dropped.excluded,1)
  assert.equal(dropped.summaryTitle,undefined,'没有摘要就不报告摘要')

  f.bodies.length=0
  await f.ask('下一轮照常');await f.idle(f.chat)
  assert.ok(JSON.stringify(f.bodies.at(-1).messages).includes(summary.slice(0,12)),'剔除只影响那一次')
})

test('a malformed exclusion is refused before anything is written',async t=>{
  const f=await boot(t,['答复'])
  const before=(await f.c('state',{scope:'standalone',chat:f.chat})).messages.length
  for(const bad of [['../etc/passwd'],['index:0'],['index:abc'],[42],'summary',new Array(21).fill('summary'),[null]]){
    await assert.rejects(()=>f.ask('不该留下记录',{excludeRefs:bad}),/参考剔除参数无效/,JSON.stringify(bad))
  }
  const after=(await f.c('state',{scope:'standalone',chat:f.chat})).messages.length
  assert.equal(after,before,'被拒的请求不留下任何消息')
})

test('the companion index entries actually used are recorded, and an excluded one is left out',async t=>{
  const f=await boot(t,[[call('r1','companion_recall',{query:'排查',limit:10})],'伙伴答复'])
  const {chat}=await f.c('companionOpen')
  await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
  await f.c('companionIndexAdd',{kind:'note',ref:'n1',title:'超时排查笔记',summary:'把 3000 改成 10000'})
  await f.c('companionIndexAdd',{kind:'task',ref:'t1',title:'整理发布清单',summary:'核对安装包与排查记录'})
  const {items}=await f.c('companionIndex',{query:'',limit:20})
  const target=items.find(x=>x.title==='超时排查笔记')
  assert.ok(Number.isSafeInteger(target.id),'索引条目带 id')

  await f.c('ask',{project:null,chat,agent:'api-auto',text:'我之前查过什么？'});await f.idle(chat)
  const used=(await f.refsOf(chat)).flatMap(r=>r.recall??[])
  assert.deepEqual(used.map(x=>x.title).sort(),['整理发布清单','超时排查笔记'].sort(),'两条都实际带进了上下文')
  for(const x of used){assert.deepEqual(Object.keys(x).sort(),['at','id','kind','title'],'只留标题与时间，不留正文')}
  assert.ok(JSON.stringify(used).includes('超时排查笔记')&&!JSON.stringify(used).includes('把 3000 改成 10000'))

  f.bodies.length=0
  await f.c('ask',{project:null,chat,agent:'api-auto',text:'再看一次',excludeRefs:['index:'+target.id]});await f.idle(chat)
  const kept=(await f.refsOf(chat)).flatMap(r=>r.recall??[])
  assert.deepEqual(kept.map(x=>x.title),['整理发布清单'],'被剔除的条目不再进入上下文')
  const toolText=JSON.stringify(f.bodies.at(-1).messages)
  assert.equal(toolText.includes('超时排查笔记'),false,'工具结果里也没有被剔除的条目')
  assert.ok(toolText.includes('整理发布清单'))
})
