import test from 'node:test'
import assert from 'node:assert/strict'
import {fitTools} from './fit-tools.mjs'

const kit=names=>{
 const calls=[],specs=names.map(name=>({name,description:'d',parameters:{type:'object',properties:{}}}))
 return {calls,specs,run:async name=>{calls.push(name);return {ok:true,code:'ok',text:name,source:[]}},available:()=>specs,revokeWeb:()=>0,evidenceVersion:()=>'v',explainUnavailable:n=>n+' missing'}
}
const ALL=['open_page','web_search','read_file','run_command','on_this_computer','delegate_tasks','connect_service','manage_work','group_roster','group_start','memory_search','read_skill','todo_write','compact_context','mcp__maps__route']
const names=t=>t.available().map(s=>s.name)

test('装得下就全给，顺序不变，没有要工具的工具',async()=>{
 const inner=kit(ALL),t=fitTools(inner,()=>true)
 assert.deepEqual(names(t),ALL);assert.deepEqual(t.specs.map(s=>s.name),ALL)
 await t.run('manage_work',{});assert.deepEqual(inner.calls,['manage_work'])
 assert.equal(t.evidenceVersion(),'v');assert.equal(t.explainUnavailable('x'),'x missing')
})
test('小窗口装不下时按固定顺序整组收起，每次结果一样，看电脑和上网留到最后',()=>{
 const pick=n=>names(fitTools(kit(ALL),specs=>specs.length<=n))
 assert.deepEqual(pick(8),pick(8))
 assert.ok(!pick(13).some(n=>n.startsWith('group_')),'整组一起收')
 const few=pick(4);assert.ok(few.length<=4&&few.includes('web_search')&&few.includes('open_page')&&few.includes('read_file'),few.join())
})
test('用户中途关掉的能力立刻没有',()=>{
 const inner=kit(ALL);inner.available=()=>inner.specs.filter(s=>s.name!=='web_search')
 assert.ok(!names(fitTools(inner)).includes('web_search'))
})
