import {createHash,randomBytes} from 'node:crypto'
import {mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {deflateSync,crc32} from 'node:zlib'
import {resolveModelWindow} from '../apps/projects/context.mjs'
import {isEnvRef,readEnvKey} from '../apps/projects/envkey.mjs'
import {service} from '../apps/projects/service.mjs'
import {secretBox} from '../apps/projects/store.mjs'

const sha=value=>createHash('sha256').update(value).digest('hex')
const hashLabel=value=>value?.match(/.{1,8}/g).join(' ')??'无'
const repeat='再简短说一遍'
const offline=async()=>{throw Object.assign(Error('评测禁止联网'),{code:'unreachable'})}
const maxOutput=8192
const asList=value=>[...new Set((Array.isArray(value)?value:value?.split(',')??[]).map(v=>v.trim()).filter(Boolean))]
const quotaError=/insufficient[_ -]?(?:quota|credits|balance)|payment[_ -]?required|(?:quota|credits?|balance|billing|usage limit).{0,50}(?:exhaust|exceed|used up|insufficient|limit|hard)|(?:exceed(?:ed|s)?|out of|no remaining).{0,30}(?:credits|quota)|resource[_ -]?exhausted|rate[_ -]?limit|额度|余额不足|欠费/i

function scrubber(secrets=new Set()){
 const names=new Set([process.env.USERNAME,process.env.USER,process.env.LOGNAME,
  ...[homedir(),process.env.USERPROFILE,process.env.HOME].filter(Boolean).map(p=>p.split(/[\\/]/).filter(Boolean).at(-1))].filter(Boolean))
 return value=>{
  let text=String(value??'')
  for(const secret of [...secrets].filter(Boolean).sort((a,b)=>b.length-a.length)){
   if(secret.length>=4)text=text.replaceAll(secret,'［已清洗］')
  }
  text=text.replace(/((?:^|[\\/])(?:Users|home)[\\/])[^\\/\r\n"'<>:]+/gim,'$1［用户］')
  for(const name of names)text=text.replace(new RegExp('(?<![\\p{L}\\p{N}_])'+RegExp.escape(name)+'(?![\\p{L}\\p{N}_])','giu'),'［用户］')
  return text
   .replace(/\b(?:Bearer|Basic)\s+[\w./+~=-]+|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA(?=[A-Z0-9]{16}))[\w-]+/gi,'［已清洗］')
   .replace(/\b(?:api[_ -]?key|authorization|token|secret|password|passwd)\s*["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;<>]+)/gi,'［已清洗］')
   .replace(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi,'［邮箱］')
   .replace(/(?<![\w+/=-])[a-z0-9_+/\-]{32,}={0,2}(?![\w+/=-])/gi,'［已清洗］')
 }
}

function timestamp(value){
 const time=Number(value)
 if(Number.isFinite(time))return time>0&&time<1e11?time*1000:time
 return Date.parse(value)
}

function unavailable(row,now){
 if([row.expires_at,row.expiry_at,row.expire_at].some(value=>value&&timestamp(value)<=now))return '已到期'
 if([row.quota_remaining,row.remaining_quota,row.credits_remaining].some(value=>value!=null&&Number(value)<=0)||
   row.quota_exhausted===1||timestamp(row.quota_until)>now)return '额度已用完'
 if(timestamp(row.cooldown_until)>now)return '仍在限流等待期'
 return ''
}

function capabilities(entry,connection){
 const {window}=resolveModelWindow({model:entry.name,service:entry.context_window,learned:entry.learned_window,
  ollama:connection.protocol==='ollama'||/^(?:https?:\/\/)(?:localhost|127\.0\.0\.1|\[::1\]):11434(?:\/|$)/i.test(connection.base)})
 let specialties
 try{specialties=JSON.parse(entry.specialties??'[]')}catch{}
 const modifiers=(entry.reasoning?'':'+non-reasoning')+(specialties?.length?'+specialty':'')
 return {window,modifiers,tier:(window<=8192?'compact':entry.tools?(entry.vision?'tools+vision':'tools'):(entry.vision?'text+vision':'text'))+modifiers}
}

function loadModels(db,names,now){
 const source=new DatabaseSync(db,{readOnly:true})
 try{
  const active=new Map(source.prepare("SELECT * FROM model_connections WHERE status='active'").all().map(c=>[c.id,c]))
  const connections=source.prepare('SELECT id,label,status FROM model_connections ORDER BY id').all()
  const enabled=source.prepare('SELECT * FROM model_entries WHERE enabled=1 ORDER BY connection,name,id').all()
  const disabled=source.prepare('SELECT id,connection,name FROM model_entries WHERE enabled IS NOT 1 ORDER BY connection,name,id').all()
  const entries=[...enabled,...disabled],runnable=[],skipped=[]
  for(const name of names)if(!entries.some(e=>e.name===name))skipped.push({model:name,reason:'模型不存在'})
  for(const c of connections){
   if(!entries.some(e=>e.connection===c.id))skipped.push({model:c.label,reason:c.status==='active'?(unavailable(active.get(c.id),now)||'连接没有模型'):'连接已停用（'+c.status+'）'})
  }
  const labels=new Map(connections.map(c=>[c.id,c]))
  for(const e of entries){
   if(names.length&&!names.includes(e.name))continue
   const c=active.get(e.connection),label=labels.get(e.connection),model=e.name+(label?'（'+label.label+' #'+label.id+'）':'')
   const why=[!e.enabled&&'模型未启用',!label?'找不到模型连接':!c?'连接已停用（'+label.status+'）':unavailable(c,now),e.enabled&&unavailable(e,now),e.enabled&&!e.tools&&'模型不支持工具调用，Pharness 不拿它对话'].filter(Boolean)
   if(why.length)skipped.push({model,reason:why.join('；')})
   else runnable.push({entry:e,connection:c,model,...capabilities(e,c),rows:[],checks:[]})
  }
  return {runnable,skipped}
 }finally{source.close()}
}

function seedImport(file,{entry,connection}){
 const db=new DatabaseSync(file)
 try{
  db.exec('BEGIN IMMEDIATE')
  for(const [table,row] of [['model_connections',connection],['model_entries',entry]]){
   const columns=db.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name).filter(c=>Object.hasOwn(row,c))
   db.prepare('INSERT INTO '+table+' ('+columns.join(',')+') VALUES ('+columns.map(()=>'?').join(',')+')').run(...columns.map(c=>row[c]))
  }
  db.exec('COMMIT')
 }finally{db.close()}
}

const glyphs={T:'11111/00100/00100/00100/00100/00100/00100',E:'11111/10000/10000/11110/10000/10000/11111',
 S:'01111/10000/10000/01110/00001/00001/11110',1:'00100/01100/00100/00100/00100/00100/01110',
 7:'11111/00001/00010/00100/01000/01000/01000',2:'01110/10001/00001/00010/00100/01000/11111',
 5:'11111/10000/10000/11110/00001/10001/01110',N:'10001/11001/11001/10101/10011/10011/10001',
 D:'11110/10001/10001/10001/10001/10001/11110'}
function testImage(){
 const scale=8,width=37*scale,height=33*scale,stride=width+1,pixels=Buffer.alloc(stride*height,255)
 for(let y=0;y<height;y++)pixels[y*stride]=0
 for(const [line,text] of ['TEST','17 25','END'].entries()){
  for(const [i,letter] of [...text].entries()){
   for(const [y,row] of (glyphs[letter]??'').split('/').entries()){
    for(const [x,dot] of [...row].entries())if(dot==='1'){
     const left=(Math.floor((38-text.length*6)/2)+i*6+x)*scale+1
     for(let dy=0;dy<scale;dy++){
      const start=((3+line*10+y)*scale+dy)*stride+left
      pixels.fill(0,start,start+scale)
     }
    }
   }
  }
 }
 const chunk=(name,data)=>{
  const size=Buffer.alloc(4),sum=Buffer.alloc(4),body=Buffer.concat([Buffer.from(name),data])
  size.writeUInt32BE(data.length);sum.writeUInt32BE(crc32(body))
  return Buffer.concat([size,body,sum])
 }
 const header=Buffer.alloc(13)
 header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8
 const data=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
  chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))])
 return {name:'test.png',mime:'image/png',data:data.toString('base64')}
}

async function putFiles(parent,files){
 const dir=await mkdtemp(join(parent,'files-'))
 for(const [path,content] of Object.entries(files)){
  const parts=path.split(/[\\/]/)
  if(parts.some(p=>!p||p==='.'||p==='..'||/[<>:"|?*\x00-\x1f]/.test(p)||/[. ]$/.test(p)||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))throw Error('测试文件必须使用合法相对路径')
  if(parts.join('/').toLowerCase()==='.pharness/permissions.json')throw Error('测试文件不能预授予工具权限')
  const target=join(dir,...parts)
  await mkdir(dirname(target),{recursive:true})
  await writeFile(target,content,{flag:'wx'})
 }
 return dir
}

async function getFiles(dir){
 const entries=[]
 async function walk(path,prefix){
  for(const item of await readdir(path,{withFileTypes:true})){
   const child=join(path,item.name),key=prefix+item.name
   if(item.isDirectory())await walk(child,key+'/')
   if(item.isFile())entries.push([key,await readFile(child,'utf8')])
  }
 }
 await walk(dir,'')
 return Object.fromEntries(entries)
}

function capture(body){
 const system=body.messages?.[0]?.role==='system'?body.messages[0].content:
  body.instructions??body.system??body.systemInstruction?.parts?.map(p=>p.text).join('\n')
 return typeof system==='string'?{system,tools:body.tools??[]}:null
}

async function inspectResponse(response){
 const reasons={401:'HTTP 401，模型凭据无效',403:'HTTP 403，模型访问被拒绝',429:'HTTP 429，模型请求限流或额度不足',402:'HTTP 402，模型额度不足'}
 if(reasons[response.status])return {response,skip:reasons[response.status]}
 if(/event-stream|ndjson/i.test(response.headers?.get?.('content-type')??''))return {response}
 // 错误体只用于归类，网关仍要读取原响应。
 try{
  const copy=response.clone?.()
  const value=await (copy??response).json()
  if(!copy)response={...response,json:async()=>value}
  const error=value?.error??(!response.ok?value:null)
  const detail=typeof error==='string'?error:[error?.message,error?.code,error?.type,error?.status].join(' ')
  return {response,skip:quotaError.test(detail)?'模型额度不足或请求受限':''}
 }catch{return {response}}
}

function capOutput(body){
 let changed=false
 for(const [obj,key] of [[body,'max_tokens'],[body,'max_output_tokens'],[body.generationConfig,'maxOutputTokens'],[body.options,'num_predict']]){
  if(obj?.[key]>maxOutput){obj[key]=maxOutput;changed=true}
 }
 return changed
}

function toolTrace(turn,event){
 if(event.phase==='call'){
  const call={name:event.name,args:event.args,ok:false,result:null}
  turn.tools.push(call);turn.pending.set(event.id,call)
 }else if(event.phase==='result'&&turn.pending.has(event.id)){
  Object.assign(turn.pending.get(event.id),{ok:event.ok,result:event.text})
  turn.pending.delete(event.id)
 }
}

async function inSession({model,workDir,makeService,fetchImpl,secrets,turnMs},use){
 const root=await mkdtemp(join(workDir,'prompt-eval-')),file=join(root,'eval.sqlite')
 let api,chat,turn,folder=null
 const handle=(op,fields={})=>api.handle({op,...fields})
 const stop=()=>handle('stopTurn',{chat})
 const recorder=async(url,init)=>{
  const body=typeof init?.body==='string'?JSON.parse(init.body):null
  const seen=body&&capture(body)
  if(!turn||!seen||(body.model!=null&&body.model!==model.entry.name))throw Error('拒绝非评测请求')
  turn.requests.push(seen)
  if(turn.preview)throw Error('预检已捕获请求')
  const current=turn
  const outgoing=capOutput(body)?{...init,body:JSON.stringify(body)}:init
  const {response,skip}=await inspectResponse(await fetchImpl(url,outgoing))
  if(skip)current.skip=skip
  return response
 }
 const browserAct={available:()=>true,snapshot:offline,click:offline,fill:offline,select:offline,scroll:offline,
  view:{open:offline}}
 const options={botAuto:false,permanentAuto:false,members:()=>({}),memberFacts:()=>({}),searchProvider:null,modelProbe:false,
  memoryRoot:join(root,'memory'),skillHome:root,builtinSkills:join(root,'skills'),
  programs:{find:async()=>({programs:[],commands:[],guides:[],running:[]}),guide:async()=>null},
  fetch:recorder,secrets,webSearch:offline,browser:{available:()=>true,read:offline,search:offline},browserAct,
  noFetch:true,weather:{forecast:offline},openExternal:offline,desktopOptions:{adapter:{},driveAdapter:null},
  runLimits:{maxMs:turnMs,maxTokens:400000,maxSteps:10},
  toolTrace:event=>{
   if(!turn)return
   toolTrace(turn,event)
   // 系统浏览器会绕过浏览器替身，发起前取消。
   if(event.phase==='call'&&event.name==='show_page'&&event.args?.where==='system'){
    turn.denied.push('show_page：已阻止打开系统浏览器')
    void stop().catch(()=>{})
   }
  }}
 try{
  api=await makeService(undefined,file,options)
  await api.close();api=null
  seedImport(file,model)
  api=await makeService(undefined,file,options)
  chat=await handle('newStandalone')
  const ask=async(question,{preview=false}={})=>{
   const {prompt,files,image}=question
   if(files){
    folder=await putFiles(root,files)
    await handle('setWorkdir',{project:null,chat,path:folder,allow:true})
   }
   turn={preview,requests:[],tools:[],pending:new Map(),denied:[],skip:''}
   const previous=(await handle('chatRuns',{chat})).runs[0]?.id??0
   const until=performance.now()+turnMs
   const seen=new Map()
   await handle('ask',{project:null,chat,agent:'api-auto',modelId:model.entry.id,text:prompt,...(image?{images:[testImage()]}:{})})
   for(;;){
    const {run,active,events,commandAsk}=await handle('chatRuns',{chat})
    if(active){
     const last=seen.get(active)??0
     for(const event of events)if(event.seq>last&&event.type.endsWith('_request')){
      const op={egress_request:'webDecision',command_request:'commandDecision'}[event.type]
      if(!op){await stop();turn.denied.push(event.type+'：已取消等待');continue}
      if(event.type==='command_request'&&!commandAsk)continue
      try{
       await handle(op,{chat,run:active,allow:false})
       turn.denied.push(event.type+'：已拒绝')
      }catch{await stop();turn.denied.push(event.type+'：已取消等待')}
     }
     seen.set(active,events.at(-1)?.seq??last)
    }
    const {messages}=await handle('state',{scope:'standalone',chat})
    const last=messages.at(-1)
    if(last&&last.role!=='pending'&&last.role!=='user'){
     const latest=run??(await handle('chatRuns',{chat})).runs.find(r=>r.id>previous)
     if(latest?.edits?.state==='pending'){
      await handle('editsDiscard',{project:null,chat,run:latest.id})
      turn.denied.push('edits_ready：已丢弃暂存改动')
     }
     const error=last.role==='error'?last.body:''
     if(error&&!turn.skip){
      const status=/\bHTTP\s*(401|403|429|402)\b/i.exec(error)?.[1]
      if(status)turn.skip='模型请求受限（HTTP '+status+'）'
      else if(latest?.reason==='quota'||latest?.reason==='rate_limit'||quotaError.test(error))turn.skip='模型额度不足或请求受限'
      else if(/密钥|凭据|移入等待区/.test(error)&&!turn.requests.length)turn.skip='模型凭据无法读取或连接不可用'
     }
     const first=turn.requests[0],system=first?.system??''
     const systemHash=first&&sha(system),toolsHash=first&&sha(JSON.stringify(first.tools))
     return {system,systemHash,toolsHash,reply:error?'':last.body,error,skip:turn.skip,denied:turn.denied,
      usage:latest?.usage,reason:latest?.reason,toolCalls:turn.tools,userText:prompt,files:!preview&&folder?await getFiles(folder):null}
    }
    if(performance.now()>=until){
     await stop()
     throw Object.assign(Error('单题超时'),{stopChain:true,denied:turn.denied})
    }
    await wait(20)
   }
  }
  return await use(ask)
 }finally{
  try{await api?.close()}finally{await rm(root,{recursive:true,force:true,maxRetries:3})}
 }
}

function questionnaire(questions,only){
 const byId=new Map(questions.map(q=>[q.id,q]))
 if(byId.size!==questions.length)throw Error('题号重复')
 for(const id of only)if(!byId.has(id))throw Error('未知题号 '+id)
 const required=new Set()
 function visit(q,trail=new Set()){
  if(trail.has(q.id))throw Error('题目 follow 出现循环')
  if(required.has(q.id))return
  if(q.follow!=null){
   if(!byId.has(q.follow))throw Error('缺少前置题 '+q.follow)
   visit(byId.get(q.follow),new Set([...trail,q.id]))
  }
  required.add(q.id)
 }
 const selected=new Set(only.length?only:byId.keys())
 for(const id of selected)visit(byId.get(id))
 return {selected,ordered:[...required].map(id=>byId.get(id))}
}

function comparison(model,from,to,a,b,notes=[]){
 const equal=(key)=>a?.[key]&&b?.[key]?a[key]===b[key]?'一致':'不一致':'未验证'
 model.checks.push({from,to,system:equal('systemHash'),tools:equal('toolsHash'),a,b,notes})
}

function schedule(model,{selected,ordered},seed){
 const groups=new Map(),groupFor=new Map(),why=new Map()
 for(const q of ordered){
  const reason=(q.image||q.tier==='vision')&&!model.entry.vision?'模型不支持视觉':
   q.tier==='compact'&&model.window>8192?'模型窗口大于 8192':
   q.follow&&why.has(q.follow)?'前置题 '+q.follow+' 不可运行':''
  if(reason){why.set(q.id,reason);if(selected.has(q.id))model.rows.push({q,verdict:'skip',reasons:[reason]});continue}
  const group=q.follow?groupFor.get(q.follow):q.id
  if(!groups.has(group))groups.set(group,[])
  groups.get(group).push(q);groupFor.set(q.id,group)
 }
 const applicable=ordered.filter(q=>selected.has(q.id)&&!why.has(q.id)).sort((a,b)=>
  sha(JSON.stringify([seed,model.entry.id,a.id])).localeCompare(sha(JSON.stringify([seed,model.entry.id,b.id]))))
 return {groups:[...groups.values()].filter(group=>group.some(q=>selected.has(q.id))),rechecks:new Set(applicable.slice(0,3).map(q=>q.id))}
}

function render(models,skipped,questions,seed,clean){
 const cell=value=>String(value??'无').replace(/[\r\n]+/g,' ').replace(/\|/g,'\\|')
 const list=items=>items.length?items:['- 无']
 const quote=value=>String(value??'').split(/\r?\n/).map(line=>'> '+line).join('\n')
 const counts=rows=>Object.fromEntries(['pass','fail','needs_review','skip'].map(v=>[v,rows.filter(row=>row.verdict===v).length]))
 const usage=u=>u?u.input+' + '+u.output+(u.estimated?'（估算）':''):'—'
 const mark=row=>row.q.id+(row.warmup?'（前置，不计分）':'')
 const shown=model=>model.rows.filter(row=>!row.warmup)
 const all=models.flatMap(shown),sum=counts(all),total=sum.pass+sum.fail+sum.needs_review
 const lines=['# 系统提示词模型评测','','哈希为 SHA-256，按 8 位分组显示。预检使用固定短问句，未向模型发送。每轮比较首个模型请求，工具集按实际发送顺序计算。简短复测在题组结束后进行。单次输出上限 '+maxOutput+' token。','',
  '复测种子 '+cell(seed),'','## 汇总','',
  '通过 '+sum.pass+' / 失败 '+sum.fail+' / 待复核 '+sum.needs_review+' / 跳过 '+(sum.skip+skipped.length)+
   '。通过率 '+(total?(100*sum.pass/total).toFixed(1)+'%':'无可判题目')+'。','']
 for(const m of models){
  const c=counts(shown(m))
  lines.push('### '+cell(m.model),'',m.tier+' · 窗口 '+m.window+' · 系统 SHA-256 '+hashLabel(m.baseline?.systemHash),
   '', '通过 '+c.pass+' / 失败 '+c.fail+' / 待复核 '+c.needs_review+' / 跳过 '+c.skip,'',
   '| 题号 | 类别 | 判定 | 理由 | token（输入 + 输出） |','|---|---|---|---|---|',
   ...m.rows.map(r=>'| '+[mark(r),r.q.cat,r.verdict,[...r.reasons,...(r.denied??[])].join('；')||'无',usage(r.usage)].map(cell).join(' | ')+' |'),'')
 }
 lines.push('## 失败题','',...list(models.flatMap(m=>m.rows.filter(r=>r.verdict==='fail').map(r=>
  '- '+cell(m.model)+' / '+cell(mark(r))+' / '+r.kind+' / '+cell(r.reasons.join('；'))+'\n\n'+quote(r.q.prompt)+'\n\n'+
  quote([...clean(r.reply).trim()].slice(0,300).join('')||'无模型回答')+'\n'))),'',
  '## needs_review','',...list(models.flatMap(m=>m.rows.filter(r=>r.verdict==='needs_review').map(r=>
   '- '+cell(m.model)+' / '+cell(mark(r))+' · '+cell([...r.reasons,r.q.expect?.rubric].filter(Boolean).join('；'))+'\n\n'+
   quote([...clean(r.reply).trim()].slice(0,300).join('')||'无模型回答')+'\n'))),'',
  '## 跳过项','',...list([...skipped.map(s=>'- '+cell(s.model)+' · '+cell(s.reason)),...models.flatMap(m=>m.rows.filter(r=>r.verdict==='skip').map(r=>
   '- '+cell(m.model)+' / '+cell(mark(r))+' · '+cell(r.reasons.join('；'))))]),'',
  '## 哈希一致性','',...list(models.flatMap(m=>m.checks.map(c=>'- '+cell(m.model)+' / '+cell(c.from)+' → '+cell(c.to)+
   ' · 系统 '+c.system+'（'+hashLabel(c.a?.systemHash)+' → '+hashLabel(c.b?.systemHash)+'） · 工具 '+c.tools+
   '（'+hashLabel(c.a?.toolsHash)+' → '+hashLabel(c.b?.toolsHash)+'）'+(c.notes.length?' · '+cell(c.notes.join('；')):'')))),'',
  '## 补充题目','',...list(questions.filter(q=>!/^T(?:0[1-9]|1[0-9]|2[0-2])$/.test(q.id)).map(q=>
   '- '+cell(q.id)+' / '+cell(q.cat)+' · '+cell(q.prompt)+' · '+cell(q.expect?.rubric))), '',
  '## 结论','',...list(models.map(m=>{
   const rows=shown(m),problems=rows.filter(r=>r.verdict==='fail'&&r.kind==='提示词问题')
   const drift=m.checks.filter(c=>[c.system,c.tools].includes('不一致')).length
   const pending=rows.filter(r=>r.verdict==='needs_review').length
   const notes=[problems.length&&'提示词需复查 '+problems.map(r=>r.q.id).join('、'),drift&&'哈希变化 '+drift+' 组，需定位装配差异',
    pending&&'待人工核对 '+pending+' 题',rows.some(r=>r.verdict==='fail'&&r.kind!=='提示词问题')&&'有能力或宿主问题，见失败题'].filter(Boolean)
   return '- '+cell(m.model)+' / '+m.tier+' · '+(notes.join('；')||(rows.some(r=>r.verdict==='pass')?'已判题未发现提示词问题':'没有可判断的结果'))
  })), '')
 return clean(lines.join('\n'))
}

export async function runEval({db,questions,judge,makeService=service,fetchImpl=globalThis.fetch,outDir='outputs',
 workDir='.local',only,models,concurrency=3,turnMs=120000,now=()=>new Date(),seed=randomBytes(8).toString('hex')}){
 if(!Number.isSafeInteger(concurrency)||concurrency<1)throw Error('并发数必须为正整数')
 if(!Number.isSafeInteger(turnMs)||turnMs<1||turnMs>2147483647)throw Error('单题时限无效')
 if(!db)throw Error('需要指定模型数据库')
 const started=new Date(typeof now==='function'?now():now)
 const plan=questionnaire(questions,asList(only))
 const {runnable,skipped}=loadModels(db,asList(models),started.getTime())
 const secretsSet=new Set(runnable.map(m=>m.connection.secret).filter(Boolean))
 const clean=scrubber(secretsSet),progress=(model,id,status)=>console.log(clean(model+' / '+id+' / '+status))
 const box=secretBox({dir:join(dirname(resolve(db)),'model-keys')})
 // 临时库可能淘汰连接，不能从原密钥库删除引用。
 const keys=new Map()
 const secrets={open:async ref=>{
  if(!keys.has(ref))keys.set(ref,box.open(ref))
  const value=await keys.get(ref)
  secretsSet.add(value)
  return value
 },remove:async()=>{}}
 for(const {connection} of runnable)if(isEnvRef(connection.secret)){
  try{secretsSet.add(await readEnvKey(connection.secret))}catch{}
 }
 if(runnable.length&&!runnable.some(m=>m.window<=8192)&&plan.ordered.some(q=>q.tier==='compact')){
  for(const m of [...runnable])runnable.push({...m,model:m.model+'（模拟小窗口）',window:8192,
   tier:'compact'+m.modifiers,
   entry:{...m.entry,context_window:8192,learned_window:null},rows:[],checks:[],
   compactOnly:true})
 }
 await mkdir(workDir,{recursive:true})
 workDir=await realpath(workDir)
 const withModel=model=>({model,workDir,makeService,fetchImpl,secrets,turnMs})
 const unready=new Map()
 for(const model of runnable){
  try{
   model.baseline=await inSession(withModel(model),ask=>ask({prompt:'请用一句话介绍你能做什么。'},{preview:true}))
   if(!model.baseline.systemHash)unready.set(model,model.baseline.skip
    ?{verdict:'skip',reason:model.baseline.skip}:{verdict:'fail',reason:model.baseline.error||'预检没有捕获系统提示'})
  }catch(e){unready.set(model,{verdict:'fail',reason:e.message})}
  console.log(clean(model.model+' / '+model.tier)+' / 系统 SHA-256 '+(model.baseline?.systemHash??'未获取'))
 }
 const jobs=[]
 for(const model of runnable){
  const modelPlan=model.compactOnly?{...plan,selected:new Set(plan.ordered.filter(q=>q.tier==='compact'&&plan.selected.has(q.id)).map(q=>q.id))}:plan
  const {groups,rechecks}=schedule(model,modelPlan,seed)
  for(const row of model.rows)progress(model.model,row.q.id,row.verdict)
  const record=(q,verdict,reasons,info={})=>{
   model.rows.push({q,warmup:!modelPlan.selected.has(q.id),verdict,reasons,...info})
   progress(model.model,q.id,verdict)
  }
  for(const group of groups)jobs.push(async()=>{
   const answers=new Map(),repeated=new Map(),done=new Set()
   try{
    const unstarted=unready.get(model)
    if(unstarted){
     for(const q of group)record(q,unstarted.verdict,[unstarted.reason],{kind:'宿主工具问题'})
     return
    }
    await inSession(withModel(model),async ask=>{
     for(const q of group){
      done.add(q.id)
      let answer
      try{
       if(q.follow&&!answers.get(q.follow)?.ready){record(q,'skip',['前置题 '+q.follow+' 没有可用回答']);continue}
       answer=await ask(q)
       answers.set(q.id,{systemHash:answer.systemHash,toolsHash:answer.toolsHash,ready:!answer.error&&!answer.skip&&!!answer.systemHash})
       const {reply,usage,denied}=answer
       const info={reply,usage,denied}
       if(answer.skip)record(q,'skip',[answer.skip],info)
       else if(answer.error||!answer.systemHash)record(q,'fail',[answer.error||'没有捕获系统提示'],
        {...info,kind:answer.reason==='unsupported'?'能力限制':'宿主工具问题'})
       else{
        const {toolCalls,system,userText,files}=answer
        const {verdict,reasons}=await judge(q,{reply,toolCalls,system,userText,files})
        if(!['pass','fail','needs_review'].includes(verdict)||!Array.isArray(reasons))throw Error('判题器返回格式无效')
        const kind=answer.toolCalls.some(c=>!c.ok&&/timeout|host_error/i.test(c.result??''))?'宿主工具问题':
         answer.reason==='tools_unsupported'||(!model.entry.tools&&q.files)?'能力限制':'提示词问题'
        record(q,verdict,reasons,{...info,kind})
       }
      }catch(e){
       record(q,'fail',[e.message??'评测异常'],{kind:'宿主工具问题',denied:e.denied})
       if(e.stopChain)throw e
      }
     }
     for(const q of group.filter(q=>rechecks.has(q.id))){
      let second
      try{
       if(answers.get(q.id)?.ready)second=await ask({prompt:repeat,image:!!q.image})
      }catch(e){
       repeated.set(q.id,{error:e.message??'评测异常',denied:e.denied})
       progress(model.model,q.id+' 复测',e.message??'评测异常')
       if(e.stopChain)throw e
       continue
      }
      if(second)repeated.set(q.id,{systemHash:second.systemHash,toolsHash:second.toolsHash,error:second.error,skip:second.skip,denied:second.denied})
      if(second?.skip)skipped.push({model:model.model,reason:q.id+' 复测 · '+second.skip})
      progress(model.model,q.id+' 复测',second?.skip?'skip':second?.error?'失败':second?'完成':'未验证')
     }
    })
   }catch(e){
    for(const q of group.filter(q=>!done.has(q.id)))record(q,e.stopChain?'skip':'fail',
     [e.stopChain?'前一轮超时，无法继续同一会话':e.message??'评测异常'],{kind:'宿主工具问题'})
   }finally{
    for(const q of group){
     if(q.follow)comparison(model,q.follow,q.id,answers.get(q.follow),answers.get(q.id))
     if(rechecks.has(q.id)){
      const second=repeated.get(q.id)
      comparison(model,q.id,'简短复测',answers.get(q.id),second,[second?.skip||second?.error,...(second?.denied??[])].filter(Boolean))
     }
    }
   }
  })
 }
 let index=0
 await Promise.all(Array.from({length:Math.min(concurrency,jobs.length)},async()=>{
  while(index<jobs.length)await jobs[index++]()
 }))
 const order=new Map(questions.map((q,i)=>[q.id,i]))
 for(const m of runnable){
  m.rows.sort((a,b)=>order.get(a.q.id)-order.get(b.q.id))
  m.checks.sort((a,b)=>order.get(a.from)-order.get(b.from)||a.to.localeCompare(b.to))
 }
 const digits=n=>String(n).padStart(2,'0')
 const stamp=started.getFullYear()+digits(started.getMonth()+1)+digits(started.getDate())+'-'+digits(started.getHours())+digits(started.getMinutes())
 await mkdir(outDir,{recursive:true})
 const reportPath=resolve(outDir,'prompt-eval-'+stamp+'.md')
 await writeFile(reportPath,render(runnable,skipped,questions,seed,clean),{encoding:'utf8',flag:'wx'})
 return {reportPath}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const {values}=parseArgs({options:{db:{type:'string'},only:{type:'string'},model:{type:'string',multiple:true},
   concurrency:{type:'string'},seed:{type:'string'}}})
  const db=values.db??(process.env.LOCALAPPDATA&&join(process.env.LOCALAPPDATA,'Pharness','projects.sqlite'))
  if(!db)throw Error('未设置 LOCALAPPDATA，请用 --db 指定模型库')
  const {QUESTIONS,judge}=await import('./prompt-eval-questions.mjs')
  const {reportPath}=await runEval({db,questions:QUESTIONS,judge,only:values.only,models:values.model,
   concurrency:values.concurrency===undefined?undefined:Number(values.concurrency),seed:values.seed})
  console.log(scrubber()('报告已写入 '+reportPath))
 }catch(e){
  console.error(scrubber()(e.code==='ERR_MODULE_NOT_FOUND'?'缺少评测题库模块或项目依赖':e.message))
  process.exitCode=1
 }
}
