import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {capabilityCard,fingerprint} from './capabilities.mjs'
import {agentCardText,botActions,botAgentOptions} from './public/app.js'

const card=o=>capabilityCard({kind:'claude',launch:'ok',fp:'f1',now:1000,...o})
test('without evidence nothing is claimed; evidence expires when the program changes',()=>{
 let c=card();assert.deepEqual([c.facts.account,c.facts.answered.read,c.block,c.note],['unknown',null,null,'untested'])
 const evidence={read:{at:'2026-12-28',fp:'f1'}};c=card({evidence});assert.deepEqual([c.facts.account,c.facts.answered.read,c.note],['ok','2026-12-28',null])
 c=card({evidence,fp:'f2'});assert.deepEqual([c.facts.account,c.facts.answered.read,c.facts.answered.stale],['unknown',null,true])
 c=card({evidence:{chat:{at:'2026-12-28',fp:'f1'}}});assert.equal(c.note,'untested','an ordinary chat answer does not prove the read-only mode')
 for(const x of [null,'x',{read:{at:5,fp:'f1'}},{read:{at:'2026-12-28',fp:''}}])assert.equal(card({evidence:x}).facts.answered.read,null)
 const f=o=>fingerprint({kind:'codex',files:[['a',1,2]],platform:'win32',...o});assert.equal(f(),f());for(const o of [{kind:'claude'},{model:'m'},{files:[['a',1,3]]},{platform:'linux'}])assert.notEqual(f(o),f())
})
test('one blocker is shown at a time, earliest stage first',()=>{
 const spent={exhausted:true,kind:'quota',resetAt:5000,cooldownUntil:4000}
 assert.equal(card({launch:'missing',quota:spent}).block.code,'missing');assert.equal(card({launch:'broken',kind:'agy'}).block.code,'broken')
 assert.equal(card({kind:'agy',quota:spent}).block.code,'unsupported');assert.deepEqual(card({quota:spent}).block,{code:'exhausted',action:'wait',until:5000})
 assert.equal(card({quota:{...spent,resetAt:500,cooldownUntil:null}}).block,null,'a passed reset no longer blocks')
 assert.equal(card({quota:{kind:'auth',cooldownUntil:4000}}).block.code,'login');assert.equal(card({quota:{kind:'network',cooldownUntil:4000}}).block.code,'cooldown')
 assert.equal(card({kind:'acp'}).note,'needs_human')
})
test('an assistant with no key is said to have none, and one on another model stays usable',()=>{
 assert.deepEqual(card({kind:'http',key:false}).block,{code:'key',action:'choose_other'});assert.equal(card({launch:'missing',key:false}).block.code,'missing')
 const c=card({kind:'acp',using:'M4'});assert.deepEqual([c.block,c.facts.using],[null,'M4'])
})
test('the assistant list and seats carry cards, and a broken facts source degrades to unknown',async t=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-cap-'));let facts=()=>({main:{launch:'broken',fp:''}})
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({main:{kind:'claude',provider:'a',cmd:['C:/secret/claude.exe']}}),memberFacts:()=>facts(),ask:async()=>'x'})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const seat=async()=>(await api.handle({op:'seats'})).members[0];let m=await seat();assert.equal(m.card.block.code,'broken');assert.equal(JSON.stringify(m).includes('secret'),false)
 facts=()=>{throw Error('x')};m=await seat();assert.deepEqual([m.card.facts.launch,m.card.block],['unknown',null])
})
test('the picker groups assistants, keeps an unavailable choice visible and never lets a Bot pick an unsafe one',()=>{
 const agy={id:'agy',label:'<b>G</b>',card:capabilityCard({kind:'agy',launch:'ok'})},cl={id:'claude',label:'Claude',card:capabilityCard({kind:'claude',launch:'ok'})}
 const html=botAgentOptions('claude',[agy,cl]);assert.equal((html.match(/<optgroup/g)||[]).length,2);assert.match(html,/value="agy" disabled/);assert.match(html,/value="claude" selected/);assert.equal(html.includes('<b>G'),false)
 assert.match(botAgentOptions('agy',[agy]),/value="agy" selected>/);assert.match(botAgentOptions('gone',[cl]),/value="gone" selected>/)
 assert.ok(agentCardText(agy).length>10);assert.equal(agentCardText({id:'x'}),'')
})
test('an empty or failed scan is not remembered; a failure keeps the last known list',async()=>{
 let n=0,fail=false;const ui=botActions({rpc:async()=>{if(fail)throw Error('offline');return {agents:++n===1?[]:[{id:'a',label:'A'}]}},tell(){},ask:async()=>'',dialog:()=>null})
 assert.equal((await ui.loadAgents()).length,0);assert.equal((await ui.loadAgents()).length,1);await ui.loadAgents();assert.equal(n,2,'a found list is reused')
 fail=true;assert.equal((await ui.loadAgents(true)).length,1);fail=false;await ui.loadAgents();assert.equal(n,3,'and the next open scans again')
})
