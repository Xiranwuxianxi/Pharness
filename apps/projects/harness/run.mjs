// 共享执行循环：模型请求 → 工具调用 → 结果回传 → 继续，直到交付、取消或到达上限。
// 不依赖 Bot、数据库或界面；模型调用、工具和事件都由调用方注入。
import {createHash} from 'node:crypto'
import {classifyRunError,createBudget,createProgressGuard,parseToolCalls} from './contracts.mjs'

const CLOSING='The tool budget for this run is used up. Answer now with what you have. Say plainly what is still missing or unverified.'
const STUCK='The last tool calls repeated without progress. Do not repeat them. Answer with what you have and say what is missing.'
const NARROW='\n[Host note: the last few steps returned nothing new. Narrow the question, or answer with what you have and name the missing material. The remaining budget does not change.]'
const FOLDED='[Earlier steps were shortened to make room. What was done so far; open something again if you need its full text]\n'
// 局部打转：先封锁这条调用并要求换路，换路后仍无进展才收尾。
const PIVOT='\n[Loop guard: repeated call detected without new progress. Do not retry this same action; switch to an alternative method or proceed to other remaining work.]'
const BLOCKED='[Loop guard: this exact tool call already repeated without progress. Stop retrying it—pivot to a different approach, work on remaining tasks, or state the blocker plainly.]'
// 连续空转：不收尾，停下这条路，换一个方向继续做。
const REDIRECT='[Host note: the last several steps brought nothing new, so this approach is not working. Stop it. Say in one line what you tried and why it failed, then pick a clearly different approach (another source, tool, file, or part of the task) and keep working toward the same goal. There is no step limit. Finish only when the goal is met, or when what is missing can only come from the user.]'
const canceled=()=>Object.assign(Error('Canceled'),{name:'AbortError'})
const late=()=>Object.assign(Error('Deadline'),{deadline:true})
// 查得越多，前面的长结果越占位置：超过额度就把较早的缩短，最近几条保持完整。
function shorten(thread,cost,max,keep=4,specs=[]){
 if(!max||cost(thread,specs).input<=max)return
 const tools=thread.filter(m=>m.role==='tool');for(const m of tools.slice(0,-keep)){
  if(m.content.length>900&&!m.content.startsWith(FOLDED))m.content=m.content.slice(0,700)+'\n[earlier result shortened; open it again if you need the rest]'
  if(cost(thread,specs).input<=max)return
 }
}
// 步骤太多、缩短也装不下时，把最早的几步合成一条：只留做过什么，任务原文和最近几步不动。
function fold(thread,base,cost,max,specs,lines,keep=3){
 if(!max||cost(thread,specs).input<=max)return
 for(;;){
  const starts=[];for(let i=base;i<thread.length;i++)if(thread[i].role==='assistant'&&thread[i].tool_calls?.length)starts.push(i)
  if(starts.length<=keep+1)return
  // 一次多收一些，免得每一步都改动前文。
  const cut=starts[Math.max(2,Math.min(starts.length-keep,Math.ceil(starts.length/2)))],old=thread.slice(base,cut),first=thread[starts[0]].tool_calls[0]
  for(const m of old){
   if(m.role!=='assistant')continue
   for(const c of m.tool_calls??[]){
    const r=old.find(x=>x.role==='tool'&&x.tool_call_id===c.id)?.content??''
    if(!r.startsWith(FOLDED))lines.push('- '+(c.function.name+' '+c.function.arguments).slice(0,160)+' → '+r.replace(/\s+/g,' ').slice(0,120))
   }
  }
  // 只留最近的几十条，总共不超过三千字。
  let size=0,from=lines.length;while(from>0&&lines.length-from<40&&(size+=lines[from-1].length)<=3000)from--
  lines.splice(0,from)
  thread.splice(base,cut-base,{role:'assistant',content:null,tool_calls:[first]},{role:'tool',tool_call_id:first.id,content:FOLDED+lines.join('\n')})
  if(cost(thread,specs).input<=max*0.7)return
 }
}
// 单步等待同时受用户取消与截止时间约束：对方不响应中断也会按时返回，迟到的结果一律不用。
async function within(work,{signal,until,now}){
 if(signal?.aborted)throw canceled()
 const left=until-now();if(left<=0)throw late()
 const own=new AbortController();let timer,cancel
 try{
  const gone=new Promise((_,reject)=>{
   const end=e=>{reject(e);own.abort(e)}
   cancel=()=>end(canceled());signal?.addEventListener('abort',cancel,{once:true})
   timer=setTimeout(()=>end(late()),Math.min(left,2147483647))
  })
  const value=await Promise.race([gone,(async()=>work(own.signal))()])
  if(signal?.aborted)throw canceled()
  if(now()>=until)throw late()
  return value
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel)}
}
export const RUN_LIMITS=Object.freeze({maxSteps:12,maxMs:300000,closeMs:60000,maxTokens:300000})
/** 对话与任务的默认值：不限步数、总时间和用量。只有单次请求有时限；空转时换方向，连续换了 redirects 次仍没有任何新结果才收尾。 */
export const OPEN_LIMITS=Object.freeze({maxSteps:Infinity,maxMs:Infinity,closeMs:60000,maxTokens:0,turnMs:600000,toolMs:7200000,redirects:5})

/**
 * turn(messages,tools,{signal}) → {message:{content,tool_calls},usage}
 * emit(type,data)：先记录意图再执行，结果随后记录；抛错会中止本次运行。
 * 总时限 maxMs 含收尾预留 closeMs：查资料最多用到 maxMs-closeMs，剩下的时间只用来作答。
 * maxTokens 为整次运行累计上限（0 为不限）：每次请求前按 cost() 的估算预留，返回后按实际用量结算；
 * 服务商没给有效用量时按估算计入，并标记 usage.estimated。
 * 已发出却被中断、或结果不明的请求，服务商可能照样计费：按“估算输入＋最大输出”计入，并记 usage.interrupted 次数。
 * redirects：空转时最多连续换几次方向再收尾（0 为直接收尾）；拿到新结果就重新计数。turnMs、toolMs 为单次模型请求与单个工具的时限。
 * plain()：服务商不接受工具参数时改用的消息；仍在同一次运行的时限与用量内完成。
 * onTool({phase:'call'|'result',id,name,args?,ok?,code?,text?})：只给调用方内存的诊断回调。
 * 事件与数据库仍然只存白名单字段；模型原文、工具反馈原文只交给回调，回调抛错不影响运行。
 * 返回 {status,text,reason,steps,sources,usage}；status 为 completed|failed|canceled。
 */
export async function runLoop({turn,tools,messages,plain,signal,emit=()=>{},limits={},cost=()=>({input:0,output:0}),now=Date.now,onTool=null}){
 const L={...RUN_LIMITS,maxTokens:0,turnMs:Infinity,toolMs:Infinity,redirects:0,...limits},closeMs=Math.min(L.closeMs,Math.floor(L.maxMs/3)),begun=now(),end=begun+L.maxMs,workEnd=end-closeMs
 const budget=createBudget({maxSteps:L.maxSteps,maxMs:L.maxMs-closeMs,maxTokens:L.maxTokens,now}),guard=createProgressGuard()
 const thread=[...messages],sources=[],offered=()=>(tools.available?.()??tools.specs).map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}))
 // pivoting：已要求换路、之后还没拿到新证据；此时直接作答仍按 no_progress 记原因。
 let input=0,output=0,estimated=false,interrupted=0,closing='',empty=false,textOnly=false,pivoting=false,base=thread.length,redirects=0,redirect=false,slow=0
 const folded=[],room=()=>typeof L.maxContext==='function'?L.maxContext():L.maxContext
 // 空转：还能换方向就换，换够了才收尾。
 const spinning=()=>{if(redirect)return;if(redirects<L.redirects){redirects++;redirect=true;pivoting=true;guard.turn()}else closing='no_progress'}
 const whole=v=>Number.isSafeInteger(v)&&v>=0
 const add=(i,o)=>{input+=i;output+=o;budget.tokens(i+o)}
 const usage=()=>({input,output,...(estimated?{estimated:true}:{}),...(interrupted?{interrupted}:{})}),done=(status,text,reason='')=>({status,text,reason,steps:budget.snapshot().steps,sources,usage:usage()})
 const stop=()=>{if(signal?.aborted)throw canceled()}
 try{
  for(;;){
   stop()
   // 上限或原地打转：再给一次不带工具的机会，让模型交出已有结果，而不是直接丢弃。
   if(!closing){
    // 留出一次收尾请求的用量；不够再查一轮就直接收尾。
    const next=cost(thread,textOnly?[]:offered()),why=budget.check()||(L.maxTokens&&input+output+2*(next.input+next.output)>L.maxTokens?'tokens':'')
    if(why)closing=why
   }
   if(closing)thread.push({role:'user',content:closing==='no_progress'?STUCK:CLOSING})
   shorten(thread,cost,L.maxThread)
   const specs=closing||textOnly?[]:offered()
   // 再不缩短模型就装不下了：只留最近一条完整。中途加的工具也占位置，所以按这一步真正要发的算。
   shorten(thread,cost,room(),1,specs)
   fold(thread,base,cost,room(),specs,folded)
   const need=cost(thread,specs)
   if(L.maxTokens&&input+output+need.input+need.output>L.maxTokens)return done('failed','','tokens')
   emit('model_waiting',{turn:thread.filter(m=>m.role==='assistant').length+1,...(closing?{closing}:{})})
   let reply
   // 计时器可能早响一毫秒，所以按“被哪个时限截断”判断总时间到没到，不再看时钟。
   const last=closing?end:workEnd,until=Math.min(last,now()+L.turnMs)
   try{reply=await within(s=>turn(thread,specs,{signal:s}),{signal,until,now});slow=0}
   catch(e){
    // 服务商明确拒绝（4xx）才算没有用量。
    if(!(e?.status>=400&&e.status<500)){estimated=true;interrupted++;add(need.input,need.output)}
    if(e?.toolsUnsupported&&specs.length&&plain&&!signal?.aborted&&!budget.snapshot().steps){
     emit('tools_unsupported',{});thread.splice(0,thread.length,...plain());base=thread.length;textOnly=true;continue
    }
    if(!e?.deadline)throw e
    if(closing||now()>=end)return done('failed','','time')
    emit('model_timeout',{})
    // 只是这一次请求太久：再试一次；连续两次才收尾。
    if(until>=last||now()>=workEnd||++slow>1)closing='time'
    continue
   }
   const u=reply?.usage
   if(whole(u?.prompt_tokens)&&u.prompt_tokens>0&&whole(u.completion_tokens))add(u.prompt_tokens,u.completion_tokens)
   else{estimated=true;add(need.input,Math.min(need.output,cost([reply?.message??{}],[]).input))}
   const message=reply?.message??{},text=typeof message.content==='string'?message.content.trim():'',{calls}=closing||textOnly?{calls:[]}:parseToolCalls(message,{maxArgs:L.maxArgs})
   if(!calls.length){
    if(text)return done('completed',text,closing||(pivoting?'no_progress':'')||(textOnly?'tools_unsupported':''))
    // 空回复只重试一次。
    if(empty||closing)return done('failed','','invalid_response')
    empty=true;continue
   }
   // 每个调用都要有配对的结果，否则下一次请求会被提供方拒绝；重复编号改用新编号。
   const used=new Set(),paired=calls.map((c,i)=>{let id=c.id,n=i;while(used.has(id))id=c.id+'_'+(++n);used.add(id);return {...c,id}})
   thread.push({role:'assistant',content:text||null,tool_calls:paired.map(c=>({id:c.id,type:'function',function:{name:c.name||'invalid',arguments:c.args?JSON.stringify(c.args):'{}'},...(c.extra?{extra_content:c.extra}:{})}))})
   for(const call of paired){
    stop()
    const over=closing||budget.check()
    let result
    const trace={}
    if(over)result={ok:false,code:'not_run',text:''}
    else{
     budget.step()
     // 无法执行的调用只记“被拒绝”，不先声称已开始。
     const version=tools.evidenceVersion?.()??''
     // 已被封锁的调用（同一证据版本下原地打转过）不再执行；证据版本变了才放行。
     const code=call.error||(specs.some(s=>s.function.name===call.name)?'':'unknown_tool')||(guard.isBlocked(call.name,call.args??{},version)?'loop_blocked':'')
     if(code)emit('tool_rejected',{id:call.id,name:call.name,code,nameLength:call.nameLength})
     else emit('tool_started',{id:call.id,name:call.name,args:call.args})
     if(onTool)try{onTool({phase:'call',id:call.id,name:call.name,args:call.args})}catch{}
     // 被拒绝的调用也要给出可恢复的反馈：缺的是哪项能力，而不是一个光秃秃的 unknown_tool。
     const rejected=code==='bad_json'||code==='args_too_long'?'The arguments were cut off or invalid. Send less at once; write long files in parts with append.':code==='unknown_tool'?(tools.explainUnavailable?.(call.name)??''):code==='loop_blocked'?BLOCKED:''
     const until=Math.min(workEnd,now()+L.toolMs)
     try{result=code?{ok:false,code,text:rejected}:await within(s=>tools.run(call.name,call.args,{signal:s,trace}),{signal,until,now})}
     catch(e){
      if(e?.deadline){result={ok:false,code:'timeout',text:''};if(until>=workEnd||now()>=workEnd)closing='time'}
      else{
       // 取消时也留下结果，说明查询是否已经发出。
       if(signal?.aborted)try{emit('tool_result',{id:call.id,name:call.name,ok:false,code:'canceled',...trace})}catch{}
       throw e
      }
     }
     // 搜索结果只是候选：只有真正打开的页面和读过的文件才进来源。
     if(result.opened!==false)for(const s of result.source??[])if(!sources.includes(s)&&sources.length<100)sources.push(s)
     // 按结果内容判断有没有新证据：换路径、换说法但拿到同样的内容不算推进。
     const digest=createHash('sha256').update(result.ok?'ok\n'+(result.text??''):'fail\n'+call.name+'\n'+(result.code??'')).digest('hex')
     const novelty=guard.fresh(digest)
     if(!novelty&&code!=='loop_blocked')redirects=0
     if(novelty==='no_progress'&&!closing)spinning()
     if(novelty==='narrow')trace.note=NARROW
     if(!code)emit('tool_result',{fresh:!novelty,id:call.id,name:call.name,ok:!!result.ok,code:result.code??'',source:(result.source??[]).slice(0,20),truncated:!!result.truncated,chars:(result.text??'').length,egress:trace.egress,cancel:trace.cancel,url:trace.url,via:trace.via})
     if(onTool)try{onTool({phase:'result',id:call.id,name:call.name,ok:!!result.ok,code:result.code??'',text:result.text??''})}catch{}
     if(!novelty&&code!=='loop_blocked')pivoting=false
     if(!closing&&!redirect){
      // 还剩至少两步时才换路：一步执行新方向，一步留作余量；被封锁的调用本身不再换路。
      const verdict=guard.note(call.name,call.args??{},!!result.ok,result.code,{digest,version:tools.evidenceVersion?.()??version},
       {allowPivot:code!=='loop_blocked'&&budget.snapshot().steps<L.maxSteps-1})
      if(verdict==='pivot'){
       pivoting=true;trace.note=(trace.note??'')+PIVOT
       emit('loop_pivot',{name:call.name,steps:budget.snapshot().steps})
      }else if(verdict)spinning()
     }
    }
    thread.push({role:'tool',tool_call_id:call.id,content:(result.ok?result.text||'(empty result)':'Tool failed: '+(result.code||'failed')+(result.text?'\n'+result.text:''))+(trace?.note??'')})
   }
   // 每个调用都有了结果再插话，配对不会乱。
   if(redirect){
    redirect=false
    if(!closing){thread.push({role:'user',content:REDIRECT});emit('loop_redirect',{count:redirects,steps:budget.snapshot().steps})}
   }
  }
 }catch(e){
  if(signal?.aborted||e?.name==='AbortError')return done('canceled','','canceled')
  return {...done('failed','',classifyRunError(e)),error:e}
 }
}
