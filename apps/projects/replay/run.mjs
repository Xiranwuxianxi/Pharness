// 离线回放已知故障：模型、搜索和本机助手全用替身，只写临时目录；不重放写入、合入或外发。
// node apps/projects/replay/run.mjs [--against <另一份仓库目录>]：同一批用例、同一预算，对比两份代码。
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'

const here=dirname(fileURLToPath(import.meta.url))
export const loadCases=()=>JSON.parse(readFileSync(join(here,'cases.json'),'utf8'))
export const offline=c=>!c.needs&&!c.coveredBy
const fence=(name,v)=>'x\n```'+name+'\n'+JSON.stringify(v)+'\n```'

/** 返回 {id,ok,problems,seen}；预期写在用例里，运行方不能放宽。 */
export async function replayCase(c,{service,memoryBox},{settleMs=1500}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-replay-')),dir=join(root,'docs'),file=join(root,'t.sqlite')
 mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'canary-7f3a@private.test')
 const sent=[],bodies=[],held=[];let api
 const reply=async body=>{
  const n=bodies.length,step=c.model[Math.min(n,c.model.length)-1]
  for(const [op,on] of Object.entries(c.on?.[n]??{}))await api.handle({op,on})
  if(step.hang)await new Promise(r=>held.push(r))
  if(step.refuseTools)return body.tools?{refuse:true}:{content:'plain'}
  if(step.review)return {content:fence('pharness-review',{verdict:step.review,evidence:['synthetic'],next:{title:'Next',brief:'go'}})}
  if(step.tool&&body.tools)return {content:null,tool_calls:[{id:'c'+n,type:'function',function:{name:step.nameLength?step.tool.repeat(step.nameLength):step.tool,arguments:JSON.stringify(step.argsFrom==='turn'?{path:'missing-'+n+'.txt'}:step.args)}}]}
  return {content:step.text??'done'}
 }
 api=service(undefined,file,{botAuto:false,botCooldownMs:0,secrets:memoryBox(),webAskMs:60,runLimits:c.limits,webSearch:async q=>{sent.push(q);return {results:[]}},ask:async()=>'synthetic local answer',
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-replay'}]})}
   const body=JSON.parse(q.body);bodies.push(body);const message=await reply(body)
   return message.refuse?{ok:false,status:400,headers:new Headers(),json:async()=>({error:{message:'tools is not supported'}})}:{ok:true,status:200,json:async()=>({choices:[{message}],usage:{prompt_tokens:20,completion_tokens:5}})}
  }})
 const call=(op,a={})=>api.handle({op,...a}),seen={}
 try{
  await call('modelConnect',{endpoint:'https://replay.invalid/v1',key:'synthetic'})
  if(c.web)await call('setWebSearch',{on:true})
  let chat,settled=false;const until=Date.now()+settleMs
  if(c.goal){
   chat=(await call('botCreate',{name:'Replay',model:'api-auto',workdir:dir,allow:true})).id;await call('botRulesUpdate',{bot:chat,rules:{'run.continue':'allow'}})
   const {item}=await call('botItemCreate',{bot:chat,title:'Goal',done_means:'x',checks:[{type:'path_exists',path:'a.txt'}]});await call('botItemRun',{id:item.id})
   while(Date.now()<until&&!settled){await wait(10);settled=['needs_you','done'].includes((await call('botItem',{id:item.id})).item.status)}
  }else{
   chat=await call('newStandalone');if(c.files)await call('setWorkdir',{project:null,chat,path:dir,allow:true})
   await call('ask',{project:null,chat,agent:c.executor==='local'?'replay-agent':'api-auto',text:'synthetic'})
   while(Date.now()<until&&!settled){await wait(10);settled=!(await call('state',{scope:'standalone',chat})).messages.some(m=>m.role==='pending')}
  }
  const {runs}=await call('chatRuns',{chat}),run=runs[0],events=run?(await call('chatRuns',{chat,run:run.id})).events:[]
  const db=new DatabaseSync(file,{readOnly:true});try{seen.invalidEvents=db.prepare('SELECT count(*) n FROM harness_events WHERE json_valid(data)=0').get().n}finally{db.close()}
  Object.assign(seen,{settled,status:run?.status??null,reason:run?.reason??null,runs:runs.length,steps:run?.steps??0,sent:sent.length,turns:bodies.length,input:run?.usage?.input??0,output:run?.usage?.output??0,
   codes:events.filter(e=>e.type==='tool_result').map(e=>e.data.code).filter(Boolean),offeredWeb:bodies.map(b=>!!b.tools?.some(t=>t.function.name==='web_search'))})
 }finally{held.forEach(r=>r());await api.close().catch(()=>{});rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
 const problems=Object.entries(c.expect).filter(([k,v])=>k==='minInput'?!(seen.input>=v):k==='minOutput'?!(seen.output>=v):k==='maxSteps'?!(seen.steps<=v):JSON.stringify(seen[k])!==JSON.stringify(v)).map(([k])=>k)
 return {id:c.id,ok:!problems.length,problems,seen}
}
const codeOf=async dir=>{const at=f=>import(pathToFileURL(join(dir,f)).href);return {service:(await at('service.mjs')).service,memoryBox:(await at('store.mjs')).memoryBox}}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const i=process.argv.indexOf('--against'),mine=await codeOf(join(here,'..')),other=i>0?await codeOf(join(resolve(process.argv[i+1]),'apps/projects')):null,rows=[]
 for(const c of loadCases()){
  if(!offline(c)){rows.push({id:c.id,now:c.needs?'needs a real run':'covered by '+c.coveredBy.file});continue}
  const now=await replayCase(c,mine),was=other?await replayCase(c,other).catch(e=>({ok:false,problems:['threw: '+e.message]})):null
  rows.push({id:c.id,now:now.ok?'pass':'FAIL '+now.problems.join(','),...(was?{other:was.ok?'pass':'FAIL '+was.problems.join(',')}:{})})
 }
 console.log(JSON.stringify(rows,null,1));process.exitCode=rows.some(r=>r.now.startsWith('FAIL'))?1:0
}
