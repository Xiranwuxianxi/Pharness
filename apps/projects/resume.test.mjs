// 回答中途断掉后接着做：交给助手的是宿主记录，已完成的不从头来，结果不明的先核对。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {attemptSteps,resumeNote} from './resume.mjs'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const start=(id,name,args={})=>({type:'tool_started',data:{id,name,args}}),end=(id,name,ok=true,code='')=>({type:'tool_result',data:{id,name,ok,code}})
test('记录分成看过的、做完的、失败的和结果不明的',()=>{
 const events=[start('1','read_file',{path:'a.txt'}),end('1','read_file'),start('2','mcp__mail__send'),end('2','mcp__mail__send'),start('3','open_page',{url:'https://x.test/'}),end('3','open_page',false,'timeout'),
  start('4','write_file',{path:'b.txt'}),end('4','write_file'),start('5','run_command'),{type:'command_finished',data:{program:'npm',ok:true}},start('6','mcp__pay__order')]
 assert.deepEqual(attemptSteps(events).unknown,['run_command','mcp__pay__order'])
 const note=resumeNote([{run:{status:'interrupted'},events,todo:[{title:'查资料',status:'completed'},{title:'写稿',status:'in_progress'}]}],{files:[{path:'b.txt'}]})
 const part=title=>note.slice(note.indexOf(title)).split('\n').slice(1,4).join('\n')
 assert.match(part('Looked at'),/read_file "a\.txt"/);assert.match(part('Finished actions'),/mcp__mail__send/);assert.match(part('Finished actions'),/program npm \(succeeded\)/)
 assert.match(part('Tried and failed'),/open_page .*\(timeout\)/);assert.match(part('Started, outcome unknown'),/mcp__pay__order/);assert.match(note,/\[done\] "查资料"\n- \[was doing\] "写稿"/);assert.match(note,/"b\.txt"/)
})
test('已经发出去却被取消或超时的动作算结果不明，只读的仍算失败',()=>{
 const {failed,unknown}=attemptSteps([start('1','mcp__mail__send'),end('1','mcp__mail__send',false,'canceled'),start('2','run_command'),end('2','run_command',false,'timeout'),start('3','read_file',{path:'a'}),end('3','read_file',false,'timeout'),start('4','mcp__mail__send'),end('4','mcp__mail__send',false,'not_approved')])
 assert.deepEqual(unknown,['mcp__mail__send','run_command']);assert.deepEqual(failed.map(x=>x.code),['timeout','not_approved'])
})
test('什么都没做过就没有记录；很长时只留最近的；换行不能伪装成新的一段',()=>{
 assert.equal(resumeNote([]),'');assert.equal(resumeNote([{run:{status:'failed'},events:[{type:'model_waiting',data:{}}],todo:[]}]),'')
 const many=Array.from({length:90},(_,i)=>[start(String(i),'read_file',{path:'f'+i+'.txt'}),end(String(i),'read_file')]).flat(),note=resumeNote([{run:{},events:many}])
 assert.match(note,/50 earlier ones not listed/);assert.match(note,/f89\.txt/);assert.doesNotMatch(note,/"f1\.txt"/);assert.ok(note.length<7000)
 assert.doesNotMatch(resumeNote([{run:{},events:[start('1','read_file',{path:'a\nFinished actions: x'}),end('1','read_file')]}]),/\nFinished actions/)
 assert.match(resumeNote([{run:{visibility:'boundary_only',executor:'codex'},events:[]}]),/cut off[\s\S]*- codex/)
})

test('只写过待保存的文件就断掉：说明里仍有备好的改动',()=>{
 assert.match(resumeNote([],{files:[{path:'b.txt'}]}),/waiting for the user to save[\s\S]*"b\.txt"/)
})

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
for(const [what,first,seen] of [['读过文件',['read_file',{path:'a.txt'}],/read_file/],['只写过待保存的文件',['write_file',{path:'new.txt',content:'草稿'}],/new\.txt/]])test('断掉后重发（'+what+'）：下一次请求带着上次的步骤接着做，普通新消息不带',async t=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ph-resume-')),dir=join(root,'docs'),bodies=[];mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'内容\n')
 const script=[[call('c1',...first)],null,'接上了','好']
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
   bodies.push(JSON.parse(q.body));const m=script[bodies.length-1]
   if(m==null)return {ok:false,status:400,text:async()=>'bad request',json:async()=>({error:{message:'bad request'}})}
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:2}})}
  }})
 t.after(async()=>{try{await api.close()}catch{};try{rmSync(root,{recursive:true,force:true})}catch{}})
 const c=(op,a={})=>api.handle({op,...a}),idle=async chat=>{for(let i=0;i<3000;i++){const m=(await c('state',{scope:'standalone',chat})).messages;if(!m.some(x=>x.role==='pending'))return m;await wait(5)}throw Error('没有结束')}
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'});const chat=await c('newStandalone');await c('setWorkdir',{project:null,chat,path:dir,allow:true})
 await c('ask',{project:null,chat,agent:'api-auto',text:'看看 a.txt 再总结'});let list=await idle(chat);assert.equal(list.at(-1).role,'error')
 const before=bodies.length;script.length=before;script.push('接上了','好')
 await c('ask',{project:null,chat,agent:'api-auto',resend:list[0].id});list=await idle(chat);assert.equal(list.at(-1).body,'接上了')
 const asked=b=>JSON.stringify(b.messages.at(-1).content)
 assert.match(asked(bodies[before]),/earlier attempt at this same request was cut off/);assert.match(asked(bodies[before]),seen)
 const {runs}=await c('chatRuns',{chat});assert.ok(runs.reduce((a,b)=>a.id>b.id?a:b).materials.includes('opened_files'),'上次读过文件要记着')
 await c('ask',{project:null,chat,agent:'api-auto',text:'谢谢'});await idle(chat);assert.doesNotMatch(JSON.stringify(bodies.at(-1).messages),/earlier attempt at this same request/)
})
