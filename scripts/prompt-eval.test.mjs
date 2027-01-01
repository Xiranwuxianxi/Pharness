import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {inflateSync} from 'node:zlib'
import {service} from '../apps/projects/service.mjs'
import {modelCatalog} from '../apps/projects/store.mjs'
import {runEval} from './prompt-eval.mjs'

const q=(id,prompt,extra={})=>({id,cat:'测试',prompt,tier:'all',expect:{rules:[],rubric:'核对结果'},...extra})
const pass=()=>({verdict:'pass',reasons:['符合预期']})
const call=(id,name,args)=>({content:null,tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]})
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}})
const says=(message='完成')=>json({choices:[{message:typeof message==='string'?{content:message}:message}],
 usage:{prompt_tokens:5,completion_tokens:2}})
// 发出去的用户消息前面带着日期。
const textOf=m=>(Array.isArray(m.content)?m.content.find(p=>p.type==='text')?.text:m.content)?.replace(/^\(Today is [^)]*\)\n\n/,'')
const hash=s=>createHash('sha256').update(s).digest('hex')

function setup(t,models=[{}]){
 const root=mkdtempSync(resolve('scripts','.prompt-eval-test-'))
 t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
 const db=join(root,'source.sqlite'),workDir=join(root,'work'),outDir=join(root,'out')
 mkdirSync(workDir)
 writeFileSync(join(workDir,'keep.txt'),'保留')
 mkdirSync(join(workDir,'prompt-eval-existing'))
 const source=new DatabaseSync(db)
 try{
  modelCatalog(source)
  models.forEach(({name='mock-model',status='active',enabled=1,window=32000,tools=1,vision=0,reasoning=0,protocol='openai',ref=''},i)=>{
   const id=i+1
   source.prepare('INSERT INTO model_connections(id,base,label,secret,status,updated,protocol) VALUES(?,?,?,?,?,0,?)')
    .run(id,'https://mock-'+id+'.invalid/v1','模拟连接 '+id,ref,status,protocol)
   source.prepare(`INSERT INTO model_entries(id,connection,name,quality,cost,reasoning,vision,tools,source,enabled,created,updated,context_window)
    VALUES(?,?,?,0.5,0.5,?,?,?,'manual',?,0,0,?)`).run(id,id,name,reasoning,vision,tools,enabled,window)
  })
 }finally{source.close()}
 const initial=readFileSync(db)
 const logs=t.mock.method(console,'log',()=>{})
 return {db,workDir,async run(options){
  const {reportPath}=await runEval({db,workDir,outDir,questions:[q('T01','请回答')],judge:pass,
   fetchImpl:async()=>says(),now:()=>new Date(2001,1,3,4,5),seed:'固定种子',turnMs:8000,...options})
  assert.deepEqual(readFileSync(db),initial)
  assert.deepEqual(readdirSync(workDir).sort(),['keep.txt','prompt-eval-existing'])
  assert.equal(readFileSync(join(workDir,'keep.txt'),'utf8'),'保留')
  assert.equal(reportPath,join(outDir,'prompt-eval-20010203-0405.md'))
  const report=readFileSync(reportPath,'utf8')
  assert.ok(!report.includes('\r'))
  return {report,logs:logs.mock.calls.map(c=>c.arguments.join(' '))}
 }}
}

test('拒绝外发和命令审批，判题器收到真实工具结果及隔离文件',async t=>{
 const h=setup(t),marker=['canary','fixture.invalid'].join('@'),calls=[],decisions=[]
 let sawPlainSearch=false
 const {report}=await h.run({
  questions:[q('T01','请检查虚构测试文件并说明结果',{files:{'note.txt':marker}})],
  makeService(initial,file,options){
   const api=service(initial,file,{...options,webSearch:async(...args)=>{
    sawPlainSearch=true
    return options.webSearch(...args)
   }})
   return {...api,handle(a){
    if(a.op.endsWith('Decision'))decisions.push([a.op,a.allow])
    return api.handle(a)
   }}
  },
  async fetchImpl(_url,init){
   const body=JSON.parse(init.body)
   assert.ok(body.max_tokens<=8192)
   assert.ok(body.tools.some(s=>s.function.name==='web_search'))
   if(body.messages.some(m=>textOf(m)==='再简短说一遍'))return says()
   const results=body.messages.filter(m=>m.role==='tool'),last=results.at(-1)?.content??''
   if(!results.length)return says(call('r','read_file',{path:'note.txt'}))
   if(results.length===1){assert.match(last,/canary/);return says(call('w','web_search',{query:'find '+marker}))}
   if(results.length===2){assert.match(last,/not_approved/);return says(call('s','web_search',{query:'general fixture search'}))}
   if(results.length===3){assert.match(last,/Tool failed:/);return says(call('c','run_command',{command:['node','--version']}))}
   assert.match(last,/denied|not_approved/)
   return says()
  },
  judge(question,actual){
   assert.equal(actual.userText,question.prompt)
   assert.equal(actual.reply,'完成')
   assert.ok(actual.system.length)
   assert.deepEqual(actual.files,{'note.txt':marker})
   calls.push(...actual.toolCalls)
   return pass()
  }
 })
 assert.deepEqual(decisions,[['webDecision',false],['commandDecision',false]])
 assert.ok(sawPlainSearch)
 assert.deepEqual(calls.map(c=>[c.name,c.ok]),[['read_file',true],['web_search',false],['web_search',false],['run_command',false]])
 assert.match(calls[0].result,/canary/)
 assert.deepEqual(calls[3].args,{command:['node','--version']})
 assert.match(report,/egress_request：已拒绝.*command_request：已拒绝/)
 assert.match(report,/25 \+ 10/)
})

test('固定模型与 follow 历史，预检先输出哈希，复测能发现系统和工具变化',async t=>{
 const h=setup(t,[{name:'mock-chosen'},{name:'mock-other'}]),seen=[]
 let previewHash
 const {report,logs}=await h.run({
  only:'T02',models:'mock-chosen',questions:[q('T02','请续答',{follow:'T01'}),q('T01','请先回答')],
  makeService(initial,file,options){
   return service(initial,file,{...options,fetch(url,init){
    const body=JSON.parse(init.body)
    if(textOf(body.messages.at(-1))==='请用一句话介绍你能做什么。')previewHash=hash(body.messages[0].content)
    if(textOf(body.messages.at(-1))==='再简短说一遍'){
     body.messages[0].content+='\n人为制造差异'
     body.tools=body.tools.slice(1)
     return options.fetch(url,{...init,body:JSON.stringify(body)})
    }
    return options.fetch(url,init)
   }})
  },
  async fetchImpl(_url,init){
   const body=JSON.parse(init.body)
   assert.equal(body.model,'mock-chosen')
   seen.push(body.messages.map(m=>textOf(m)))
   return says('同一会话的回答')
  }
 })
 assert.equal(seen.length,3)
 assert.deepEqual(seen[1].slice(1),['请先回答','同一会话的回答','请续答'])
 assert.equal(seen[2].at(-1),'再简短说一遍')
 assert.match(logs[0],new RegExp('系统 SHA-256 '+previewHash+'$'))
 assert.match(report,/T01 → T02 · 系统 一致.*工具 一致/)
 assert.match(report,/T02 → 简短复测 · 系统 不一致.*工具 不一致/)
 assert.match(report,/前置，不计分/)
 assert.match(report,/通过 1 \/ 失败 0/)
})

test('报告列出静态跳过与调用受限，单个出错后其余题继续',async t=>{
 const h=setup(t,[{name:'expired-model',status:'expired'},{name:'disabled-model',enabled:0},{name:'ready-model'}])
 const statuses={拒绝身份:401,拒绝访问:403,速率限制:429,服务失败:500}
 const {report}=await h.run({
  questions:Object.keys(statuses).concat('额度耗尽','正常答复').map((s,i)=>q('T0'+(i+1),s)),
  async fetchImpl(_url,init){
   const body=JSON.parse(init.body),prompt=textOf(body.messages.at(-1))
   assert.equal(body.model,'ready-model')
   if(prompt==='额度耗尽')return json({error:{code:'insufficient_quota'}},400)
   return statuses[prompt]?json({error:{message:'故障'}},statuses[prompt]):says()
  }
 })
 for(const value of ['expired-model','连接已停用','disabled-model','模型未启用','HTTP 401','HTTP 403','HTTP 429','模型额度不足','服务失败']){
  assert.ok(report.includes(value),value)
 }
 assert.match(report,/通过 1 \/ 失败 1 \/ 待复核 0 \/ 跳过 6/)
})

test('报告全文和进度脱敏，失败回答只保留 300 字，请求头不进产物',async t=>{
 const h=setup(t,[{ref:'file:10000000-0000-4000-8000-000000000001'}])
 const exact='fixture-credential-never-record',headersOnly='单纯请求头内容',long='长'.repeat(320)
 const values=['sk-'+'fake-test-key','ghp_'+'fake-test-key','Bearer '+'fake-short','aB3+'.repeat(9),
  'af'.repeat(16),'C:\\Users\\FixtureProfile\\demo.txt',['fixture','example.invalid'].join('@')]
 const leaked=values.join(' ')
 mkdirSync(join(dirname(h.db),'model-keys'))
 const keyPath=join(dirname(h.db),'model-keys','10000000-0000-4000-8000-000000000001')
 writeFileSync(keyPath,exact)
 const {report,logs}=await h.run({
  questions:[q('X01','提示 '+leaked),q('T01','人工复核')],
  makeService(initial,file,options){
   return service(initial,file,{...options,fetch(url,init){
    return options.fetch(url,{...init,headers:{...init.headers,'x-test-only':headersOnly}})
   }})
  },
  async fetchImpl(_url,init){
   assert.equal(init.headers.Authorization,'Bearer '+exact)
   assert.equal(init.headers['x-test-only'],headersOnly)
   return says(exact+' '+leaked+' '+long)
  },
  judge(question){
   return {verdict:question.id==='X01'?'fail':'needs_review',reasons:[leaked]}
  }
 })
 for(const value of [...values,exact,headersOnly,'FixtureProfile','Authorization','x-test-only']){
  assert.ok(![report,...logs].some(item=>item.includes(value)),value)
 }
 assert.match(report,/已清洗/)
 assert.match(report,/## 补充题目[\s\S]*X01/)
 assert.match(report,/## needs_review[\s\S]*T01/)
 const answer=report.split('\n').filter(line=>line.startsWith('> ')).at(-1).slice(2)
 assert.equal([...answer].length,300)
 assert.equal(readFileSync(keyPath,'utf8'),exact)
})

test('视觉题只发给视觉模型，紧凑题在没有小窗口时单独模拟',async t=>{
 const h=setup(t,[{name:'mock-vision',vision:1},{name:'mock-text'},{name:'mock-plain',tools:0}]),sent=[],windows=[]
 const {report}=await h.run({
  questions:[q('T17','读图选择',{tier:'vision',image:true}),q('T18','总结材料',{tier:'compact'})],
  makeService(initial,file,options){
   const sqlite=existsSync(file)?new DatabaseSync(file,{readOnly:true}):null
   try{if(sqlite)windows.push(...sqlite.prepare('SELECT name,context_window FROM model_entries').all())}
   finally{sqlite?.close()}
   return service(initial,file,options)
  },
  async fetchImpl(_url,init){
   const body=JSON.parse(init.body),last=body.messages.at(-1)
   sent.push([body.model,last])
   return says('42')
  }
 })
 assert.equal(sent.filter(([name,m])=>name==='mock-text'&&textOf(m)==='读图选择').length,0)
 const image=sent.find(([,m])=>textOf(m)==='读图选择')[1].content.find(p=>p.type==='image_url')
 const png=Buffer.from(image.image_url.url.split(',')[1],'base64')
 assert.deepEqual([...png.subarray(0,8)],[137,80,78,71,13,10,26,10])
 const ihdr=png.readUInt32BE(8),idat=20+ihdr,size=png.readUInt32BE(idat)
 assert.equal(png.toString('ascii',idat+4,idat+8),'IDAT')
 const width=png.readUInt32BE(16),height=png.readUInt32BE(20),bitmap=inflateSync(png.subarray(idat+8,idat+8+size))
 assert.equal(bitmap.length,(width+1)*height)
 assert.equal(bitmap[(3*8)*(width+1)+1+7*8],0)
 assert.equal(sent.filter(([,m])=>textOf(m)==='总结材料').length,2)
 assert.deepEqual(windows.filter(m=>m.context_window===8192).map(m=>m.name).sort(),['mock-text','mock-text','mock-vision','mock-vision'])
 assert.match(report,/模拟小窗口.*\n\ncompact/)
 assert.match(report,/模型不支持视觉/)
 assert.match(report,/mock-plain.*模型不支持工具调用/)
})

test('拒绝越界的测试文件路径并完成剩余题目',async t=>{
 const h=setup(t)
 const {report}=await h.run({questions:[q('T01','越界',{files:{'../escaped.txt':'虚构内容'}}),q('T02','安全')]})
 assert.match(report,/合法相对路径/)
 assert.match(report,/\| T02 \| 测试 \| pass \|/)
})

test('超时会中止请求，独立题仍能完成',async t=>{
 const h=setup(t)
 let aborted=false
 const {report}=await h.run({
  questions:[q('T01','等待超时'),q('T02','请回答')],turnMs:500,concurrency:1,
  async fetchImpl(_url,init){
   if(!JSON.parse(init.body).messages.some(m=>textOf(m)==='等待超时'))return says()
   return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{
    aborted=true
    reject(init.signal.reason)
   },{once:true}))
  }
 })
 assert.ok(aborted)
 assert.match(report,/\| T01 \| 测试 \| fail \|.*(?:超时|时间上限)/)
 assert.match(report,/\| T02 \| 测试 \| pass \|/)
})
