import test from 'node:test'
import assert from 'node:assert/strict'
import {onDemand} from './ondemand.mjs'

const spec=(name,n=600)=>({name,description:'d'.repeat(n),parameters:{type:'object',properties:{}}})
const kit=(names)=>{
 const calls=[]
 const specs=names.map(n=>typeof n==='string'?spec(n):spec(...n))
 return {calls,specs,run:async(name,args)=>{calls.push(name);return {ok:true,code:'ok',text:name,source:[]}},available:()=>specs,revokeWeb:()=>0,evidenceVersion:()=>'v',explainUnavailable:n=>n+' missing'}
}
const ALL=['open_page','web_search','delegate_tasks','connect_service','manage_work','project_tasks','group_roster','group_start','memory_list','memory_read','memory_write','memory_search','list_skills','read_skill','todo_write','compact_context']
const names=t=>t.available().map(s=>s.name)

test('平时只带常用工具，其余收进一个短工具箱',()=>{
 const t=onDemand(kit(ALL),{text:'今天北京天气怎么样'})
 assert.deepEqual(names(t),['open_page','web_search','delegate_tasks','more_tools'])
 assert.ok(JSON.stringify(t.specs.at(-1)).length<1100)
 assert.deepEqual(t.used(),[])
})
test('话里提到就直接带上',()=>{
 const has=(text,name)=>names(onDemand(kit(ALL),{text})).includes(name)
 for(const [text,name] of [['每天早上九点提醒我喝水','manage_work'],['以后都用中文回答我','memory_write'],['拉个群让他们聊聊','group_start'],['帮我做一份 PPT','read_skill'],['remember that I like tea','memory_write'],['看看后台跑得怎么样了','project_tasks']])assert.ok(has(text,name),text)
 for(const text of ['你好','翻译这句话：good morning','1+1 等于几'])assert.ok(!ALL.slice(3).some(n=>has(text,n)),text)
})
test('只是打招呼时连文件和命令也先收着，正经说事一直带着',()=>{
 const inner=kit([...ALL,'read_file','run_command','pharness'])
 assert.deepEqual(names(onDemand(inner,{text:'你好',light:true})),['open_page','web_search','delegate_tasks','more_tools'])
 assert.ok(['read_file','run_command','pharness'].every(n=>names(onDemand(inner,{text:'看看这个'})).includes(n)))
})
test('模型来要就给，下一步就能用；要错了会说明',async()=>{
 const inner=kit(ALL),t=onDemand(inner,{text:'你好'})
 assert.equal((await t.run('more_tools',{kits:['nope']})).ok,false)
 const got=await t.run('more_tools',{kits:['schedule','group']})
 assert.match(got.text,/manage_work.*group_start/)
 assert.ok(names(t).includes('manage_work')&&names(t).includes('group_start')&&!names(t).includes('connect_service'))
 assert.deepEqual(t.used().sort(),['group','schedule']);assert.deepEqual(inner.calls,[])
})
test('直接叫收着的工具照常执行，之后一直带着；真没有的才说没有',async()=>{
 const inner=kit(ALL),t=onDemand(inner,{text:'你好'})
 assert.ok(t.reachable('connect_service')&&!t.reachable('run_command'))
 await t.run('connect_service',{});assert.deepEqual(inner.calls,['connect_service'])
 assert.ok(names(t).includes('connect_service'))
 assert.equal(t.explainUnavailable('run_command'),'run_command missing')
})
test('上一轮用过的接着带；本来就没几个工具时不多绕一步',()=>{
 assert.ok(names(onDemand(kit(ALL),{text:'好的',recent:['schedule']})).includes('manage_work'))
 assert.deepEqual(names(onDemand(kit(['open_page',['todo_write',200]]),{text:'你好'})),['open_page','todo_write'])
})
test('接入的服务很多时按服务收起，点名就带；少的时候原样带',()=>{
 const many=['open_page',...Array.from({length:12},(_,i)=>'mcp__fei-shu__tool'+i),['mcp__maps__route',900]]
 const quiet=onDemand(kit(many),{text:'你好'})
 assert.deepEqual(names(quiet),['open_page','more_tools'])
 assert.match(quiet.specs.at(-1).description,/fei-shu \(connected server, 12 tools: tool0/)
 assert.equal(names(onDemand(kit(many),{text:'用 Fei Shu 发消息'})).filter(n=>n.startsWith('mcp__fei')).length,12)
 assert.ok(names(onDemand(kit(['open_page','mcp__maps__route']),{text:'你好'})).includes('mcp__maps__route'))
})
test('用户中途关掉的能力，收起来的那份也跟着没有',()=>{
 const inner=kit(ALL);inner.available=()=>inner.specs.filter(s=>s.name!=='web_search')
 assert.ok(!names(onDemand(inner,{text:'你好'})).includes('web_search'))
})
