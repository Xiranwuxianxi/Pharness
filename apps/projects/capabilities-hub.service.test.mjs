import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {BACKUP_TABLES} from './backup.mjs'

// 能力中心的服务接线：Skill 三态只改状态行、模型看不到被收起的 Skill、MCP 表只给真实连接状态。
const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})

async function app(t,script){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-hub-'))
 const skills=join(root,'skills')
 for(const [name,desc,body] of [['alpha','Alpha skill','Alpha body'],['beta','Beta skill','Beta body']]){
  mkdirSync(join(skills,name),{recursive:true})
  writeFileSync(join(skills,name,'SKILL.md'),'---\nname: '+name+'\ndescription: '+desc+'\n---\n\n'+body)
 }
 const prev=process.env.PHARNESS_SKILL_DIRS
 process.env.PHARNESS_SKILL_DIRS=skills
 const bodies=[];let turn=0
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,builtinSkills:false,secrets:memoryBox(),members:()=>({}),
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
   bodies.push(JSON.parse(q.body))
   const step=script[Math.min(turn++,script.length-1)]
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof step==='string'?{content:step}:{content:null,tool_calls:step}}],usage:{prompt_tokens:5,completion_tokens:1}})}
  },
  noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false})
 t.after(async()=>{
  await api.close()
  if(prev===undefined)delete process.env.PHARNESS_SKILL_DIRS;else process.env.PHARNESS_SKILL_DIRS=prev
  rmSync(root,{recursive:true,force:true})
 })
 const c=(op,a={})=>api.handle({op,...a})
 const until=async(fn,l)=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout '+l)}
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=await c('newStandalone')
 await c('setWorkdir',{project:null,chat,path:root,allow:true})
 const say=async(text='x')=>{
  await c('ask',{project:null,chat,agent:'api-auto',text})
  return until(async()=>{const m=(await c('state',{scope:'standalone',chat})).messages;return !m.some(x=>x.role==='pending')&&m.at(-1)},'reply')
 }
 return {c,root,skills,chat,say,bodies,tools:n=>bodies[n].messages.filter(m=>m.role==='tool').map(m=>m.content)}
}

test('能力中心列出三列 Skill，闲置按 20 天算，刚看到的不算闲置',async t=>{
 const f=await app(t,['ok'])
 const view=await f.c('skillsView')
 assert.equal(view.idleDays,20)
 assert.deepEqual(view.active.map(s=>s.name).sort(),['alpha','beta'])
 assert.equal(view.staged.length,0)
 assert.equal(view.discarded.length,0)
 assert.equal(view.stale.length,0,'第一次看到的时间就是现在，不该提醒')
 assert.ok(view.active.every(s=>Number.isFinite(s.firstSeenAt)&&s.lastUsedAt==null))
 assert.ok(view.estimatedActiveTokens>0,'启用列的 token 估算要能算出来')
 // 第二次打开不会改写第一次看到的时间。
 const again=await f.c('skillsView')
 assert.deepEqual(again.active.map(s=>s.firstSeenAt).sort(),view.active.map(s=>s.firstSeenAt).sort())
})

test('暂存的 Skill 对模型等同不存在，磁盘文件一个字节都不动，恢复后照常可用',async t=>{
 const f=await app(t,[[call('1','list_skills',{}),call('2','read_skill',{name:'alpha'})],'ok',
  [call('3','list_skills',{}),call('4','read_skill',{name:'alpha'})],'ok',
  [call('5','list_skills',{}),call('6','read_skill',{name:'alpha'})],'ok'])
 await f.say('看看有什么技能')
 const first=f.tools(1)
 assert.match(first[0],/alpha/)
 assert.match(first[1],/Alpha body/)
 const used=(await f.c('skillsView')).active.find(s=>s.name==='alpha')
 assert.ok(Number.isFinite(used.lastUsedAt),'只有真正读到正文才算用过')

 await f.c('skillMove',{name:'alpha',to:'staged'})
 const view=await f.c('skillsView')
 assert.deepEqual(view.active.map(s=>s.name),['beta'])
 assert.deepEqual(view.staged.map(s=>s.name),['alpha'])
 assert.ok(existsSync(join(f.skills,'alpha','SKILL.md')),'暂存不删文件')
 assert.match(readFileSync(join(f.skills,'alpha','SKILL.md'),'utf8'),/Alpha body/,'正文原样保留')

 await f.say('再看一次')
 const second=f.tools(3)
 assert.equal(/alpha/.test(second[0]),false,'暂存的不进模型列表')
 assert.match(second[1],/skill_not_found/)

 await f.c('skillMove',{name:'alpha',to:'active'})
 await f.say('再看一次')
 const third=f.tools(5)
 assert.match(third[0],/alpha/)
 assert.match(third[1],/Alpha body/)
})

test('推迟提醒有上限，移动目标与不存在的技能都被拒绝',async t=>{
 const f=await app(t,['ok'])
 await f.c('skillsView')
 await assert.rejects(f.c('skillSnooze',{name:'alpha',days:91}),/1 到 90/)
 await assert.rejects(f.c('skillSnooze',{name:'alpha',days:0}),/1 到 90/)
 const view=await f.c('skillSnooze',{name:'alpha'})
 assert.ok(view.active.find(s=>s.name==='alpha').snoozedUntil>Date.now())
 await assert.rejects(f.c('skillMove',{name:'alpha',to:'nowhere'}),/技能移动无效/)
 await assert.rejects(f.c('skillMove',{name:'missing',to:'staged'}),/技能不存在/)
 // 已移除只是软隐藏：文件仍在，状态行记录在。
 await f.c('skillMove',{name:'beta',to:'discarded'})
 assert.ok(existsSync(join(f.skills,'beta','SKILL.md')))
 assert.deepEqual((await f.c('skillsView')).discarded.map(s=>s.name),['beta'])
})

test('MCP 表只给真实连接状态，任何返回里都不出现密钥',async t=>{
 const f=await app(t,['ok'])
 await f.c('mcpSave',{name:'local',command:'node',args:['--version'],enabled:true})
 const rows=await f.c('mcpList')
 assert.equal(rows.length,1)
 assert.deepEqual(Object.keys(rows[0]).sort(),['authKind','category','configured','enabled','hint','name','service','status','title','titleZh','toolCount','transport'])
 assert.equal(rows[0].status,'untested','从没连过就不给结论')
 assert.equal(rows[0].transport,'stdio')
 assert.equal(rows[0].authKind,'none')

 await f.c('mcpSave',{transport:'http',name:'cx-remote',url:'https://example.com/mcp',token:'tok-secret-123',enabled:true})
 const all=await f.c('mcpList')
 assert.equal(JSON.stringify(all).includes('tok-secret-123'),false,'令牌不进任何字段')
 assert.equal(all.find(r=>r.name==='cx-remote').authKind,'bearer')
 assert.equal(all.find(r=>r.name==='cx-remote').transport,'streamable-http')

 await f.c('mcpToggle',{name:'local',enabled:false})
 assert.equal((await f.c('mcpList')).find(r=>r.name==='local').status,'disabled')
 // 断开只清本进程内存里的连接，不改启用状态。
 const after=await f.c('mcpDisconnect',{name:'cx-remote'})
 assert.equal(after.find(r=>r.name==='cx-remote').enabled,true)
})

test('Skill 状态进备份且不带正文，连接器密钥不进备份',async t=>{
 assert.ok(BACKUP_TABLES.includes('skill_state'))
 assert.equal(BACKUP_TABLES.includes('connector_secrets'),false)
 const f=await app(t,['ok'])
 await f.c('skillsView')
 await f.c('skillMove',{name:'alpha',to:'staged'})
 await f.c('mcpSave',{transport:'http',name:'cx-remote',url:'https://example.com/mcp',token:'tok-secret-123',enabled:true})
 const backup=await f.c('backupExport')
 const dump=typeof backup?.text==='string'?backup.text:JSON.stringify(backup)
 assert.match(dump,/"skill_state"/)
 assert.equal(dump.includes('Alpha body'),false,'备份里没有 SKILL.md 正文')
 assert.equal(dump.includes('tok-secret-123'),false,'备份里没有令牌')
 assert.equal(/connector_secrets/.test(dump),false,'机器绑定的密钥表不进备份')
})

test('能力中心的写类操作只在桌面版可用',async t=>{
 const source=readFileSync(new URL('./server.mjs',import.meta.url),'utf8')
 const block=source.slice(source.indexOf('const DESKTOP_ONLY'),source.indexOf('const DESKTOP_ONLY')+4000)
 for(const op of ['skillMove','skillSnooze','mcpDisconnect'])assert.ok(block.includes("'"+op+"'"),op+' 应当在桌面专属集合里')
 for(const op of ['skillsView','skillPreview','mcpList'])assert.equal(block.includes("'"+op+"'"),false,op+' 是只读，浏览器版也要能用')
})
