import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {loadCases,offline,replayCase} from './run.mjs'
import {caseFromRun} from '../harness/casefile.mjs'
import {service} from '../service.mjs'
import {memoryBox} from '../store.mjs'

const cases=loadCases()
test('every recorded failure has an origin and is replayed, covered by a named test, or marked as needing a real run',()=>{
 assert.equal(new Set(cases.map(c=>c.id)).size,cases.length)
 for(const c of cases){
  assert.ok(c.from&&c.title,c.id);assert.equal([offline(c),!!c.coveredBy,!!c.needs].filter(Boolean).length,1,c.id)
  if(c.coveredBy)assert.ok(readFileSync(new URL('../'+c.coveredBy.file,import.meta.url),'utf8').split('\n').some(l=>/^\s*test\(/.test(l)&&l.includes(c.coveredBy.test)),c.id+' names a test that exists')
  if(offline(c))assert.ok(Object.keys(c.expect).length,c.id)
 }
})
for(const c of cases.filter(offline))test('replay: '+c.id,async()=>{const r=await replayCase(c,{service,memoryBox},{settleMs:60000});assert.deepEqual(r.problems,[],JSON.stringify(r.seen))})

test('an exported failure keeps structure and drops text, paths, queries and unknown tool names',()=>{
 const run={origin:'chat',executor:'api-auto',model:'m',visibility:'native_tools',status:'failed',reason:'time',steps:2,started:10,ended:60,sources:['SECRET/a.txt'],materials:['opened_files']}
 const text=JSON.stringify(caseFromRun(run,[{type:'tool_started',created:20,data:{id:'SECRET',name:'read_file',args:{path:'SECRET'}}},{type:'tool_result',created:30,data:{name:'read_file',ok:true,source:['SECRET'],chars:5}},{type:'tool_rejected',created:35,data:{name:'SECRET',code:'unknown_tool'}},{type:'egress_request',created:40,data:{query:'SECRET',destination:'bing'}}],{platform:'p',arch:'a',node:'1'}))
 assert.equal(text.includes('SECRET'),false);const v=JSON.parse(text);assert.deepEqual(v.events.map(e=>[e.type,e.at]),[['tool_started',10],['tool_result',20],['tool_rejected',25],['egress_request',30]]);assert.equal(v.run.sources,1);assert.equal(v.events[2].name,'(unknown tool)')
})
