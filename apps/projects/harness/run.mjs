// 共享执行循环：模型请求 → 工具调用 → 结果回传 → 继续，直到交付、取消或到达上限。
// 不依赖 Bot、数据库或界面；模型调用、工具和事件都由调用方注入。
import {classifyRunError,createBudget,createProgressGuard,parseToolCalls} from './contracts.mjs'

const CLOSING='The tool budget for this run is used up. Answer now with what you have. Say plainly what is still missing or unverified.'
const STUCK='The last tool calls repeated without progress. Do not repeat them. Answer with what you have and say what is missing.'
const canceled=()=>Object.assign(Error('Canceled'),{name:'AbortError'})

/**
 * turn(messages,tools,{signal}) → {message:{content,tool_calls},usage}
 * emit(type,data)：先记录意图再执行，结果随后记录；抛错会中止本次运行。
 * 返回 {status,text,reason,steps,sources,usage}；status 为 completed|failed|canceled。
 */
export async function runLoop({turn,tools,messages,signal,emit=()=>{},limits={},now=Date.now}){
 const budget=createBudget({maxSteps:12,maxMs:300000,maxTokens:0,now,...limits}),guard=createProgressGuard()
 const thread=[...messages],sources=[],specs=tools.specs.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}))
 let input=0,output=0,closing='',empty=false
 const usage=()=>({input,output}),done=(status,text,reason='')=>({status,text,reason,steps:budget.snapshot().steps,sources,usage:usage()})
 const stop=()=>{if(signal?.aborted)throw canceled()}
 try{
  for(;;){
   stop()
   // 上限或原地打转：再给一次不带工具的机会，让模型交出已有结果，而不是直接丢弃。
   if(!closing){const why=budget.check();if(why)closing=why}
   if(closing)thread.push({role:'user',content:closing==='no_progress'?STUCK:CLOSING})
   emit('model_waiting',{turn:thread.filter(m=>m.role==='assistant').length+1,...(closing?{closing}:{})})
   const reply=await turn(thread,closing?[]:specs,{signal})
   stop()
   input+=Number(reply?.usage?.prompt_tokens)||0;output+=Number(reply?.usage?.completion_tokens)||0
   budget.tokens((Number(reply?.usage?.prompt_tokens)||0)+(Number(reply?.usage?.completion_tokens)||0))
   const message=reply?.message??{},text=typeof message.content==='string'?message.content.trim():'',{calls}=closing?{calls:[]}:parseToolCalls(message)
   if(!calls.length){
    if(text)return done('completed',text,closing)
    // 空回复只重试一次。
    if(empty||closing)return done('failed','','invalid_response')
    empty=true;continue
   }
   // 每个调用都要有配对的结果，否则下一次请求会被提供方拒绝；重复编号改用新编号。
   const used=new Set(),paired=calls.map((c,i)=>{let id=c.id,n=i;while(used.has(id))id=c.id+'_'+(++n);used.add(id);return {...c,id}})
   thread.push({role:'assistant',content:text||null,tool_calls:paired.map(c=>({id:c.id,type:'function',function:{name:c.name||'invalid',arguments:c.args?JSON.stringify(c.args):'{}'}}))})
   for(const call of paired){
    stop()
    const over=closing||budget.check()
    let result
    if(over)result={ok:false,code:'not_run',text:''}
    else{
     budget.step()
     emit('tool_started',{id:call.id,name:call.name,args:call.args})
     result=call.error?{ok:false,code:call.error,text:''}:await tools.run(call.name,call.args,{signal})
     stop()
     for(const s of result.source??[])if(!sources.includes(s)&&sources.length<100)sources.push(s)
     emit('tool_result',{id:call.id,name:call.name,ok:!!result.ok,code:result.code??'',source:(result.source??[]).slice(0,20),truncated:!!result.truncated,chars:(result.text??'').length})
     if(guard.note(call.name,call.args??{},!!result.ok,result.code))closing='no_progress'
    }
    thread.push({role:'tool',tool_call_id:call.id,content:result.ok?result.text||'(empty result)':'Tool failed: '+(result.code||'failed')+(result.text?'\n'+result.text:'')})
   }
  }
 }catch(e){
  if(signal?.aborted||e?.name==='AbortError')return done('canceled','','canceled')
  return {...done('failed','',classifyRunError(e)),error:e}
 }
}
