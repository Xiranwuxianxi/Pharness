import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {callAcp} from './assistants-acp.mjs'
import {listHttpModels} from './assistants-http.mjs'
import {cancelledError,runProcess,timeoutError} from './assistants-process.mjs'
import {classify} from './classify.mjs'
import {safeError} from './cast-output.mjs'

const effortSuffix=/-(low|medium|high|xhigh|max)$/i
const depth=model=>effortSuffix.exec(model)?.[1]?.toLowerCase()||''
const family=model=>model.toLowerCase().replace(/,thinking$/,'').replace(effortSuffix,'')
const provider=model=>model.includes('/')?model.split('/')[0].toLowerCase():''
const free=model=>/[-:]free$/i.test(model)
const paid=model=>/(?:^|[-_:])(?:pay|paid|premium|extra)(?:$|[-_:])/i.test(model)
const quotaKinds=new Set(['quota','credits','rate_limit'])

export function classifyCastFailure(error,now){
  const text=[error?.message,error?.stderr,error?.stdout].filter(Boolean).join('\n')
  const httpStatus=error?.httpStatus??/\bHTTP (\d{3})\b/.exec(text)?.[1]
  const result=error?.quotaResult||classify({text,httpStatus,exitCode:1,now})
  if(result.kind!=='unknown')return result
  if(/\b(?:invalid|expired)\b.{0,12}\b(?:api[ -]?key|credentials)|需要登录/i.test(text))return classify({text:'invalid api key',exitCode:1,now})
  const extra=Number(httpStatus)===402||/payment required|insufficient (?:balance|funds)|out of (?:credit|credits)|欠费|配额(?:不足|耗尽|用尽)/i.test(text)?'insufficient_credits':
    /(?:session|weekly|daily|monthly|5-hour) limit (?:reached|exceeded)|(?:hit|reached|exceeded) (?:your |the )?(?:weekly|daily|monthly|5-hour|session) limit|resource[_ ]exhausted/i.test(text)?'quota exceeded':''
  return extra?classify({text:extra+'\n'+text,httpStatus,exitCode:1,now}):result
}

async function listed(member,{env,cwd,signal,timeoutMs}){
  if(member.kind==='acp')return (await callAcp({cmd:member.cmd,env,cwd,prompt:null,signal,timeoutMs,strict:true})).models
  if(member.kind==='http')return listHttpModels({member,env,signal,timeoutMs})
  if(member.kind==='claude')return ['opus','sonnet','haiku','fable']
  if(member.kind==='codex'){
    const cache=JSON.parse(readFileSync(join(env.CODEX_HOME||join(homedir(),'.codex'),'models_cache.json'),'utf8'))
    return (cache.models||[]).filter(m=>m.visibility==='list').map(m=>m.slug)
  }
  if(member.kind==='agy'){
    const result=await runProcess({args:[...member.cmd,'models'],cwd,env,signal,timeoutMs})
    if(result.code!==0)return []
    return result.stdout.split(/\r?\n/).map(line=>/^([a-z0-9][\w.-]*)\t/i.exec(line)?.[1]).filter(Boolean)
  }
  return []
}

export function automaticModels(models,used,kind){
  const clean=models.filter(m=>typeof m==='string'&&m.trim()&&!/^(?:default|auto)$/i.test(m)&&!paid(m))
  const home=provider(used),providers=new Set(clean.map(provider))
  return clean.filter(m=>free(m)||kind!=='http'&&(home?provider(m)===home:providers.size===1))
    .sort((a,b)=>Number(depth(b)===depth(used))-Number(depth(a)===depth(used)))
}

export async function runWithModelFallback({member,env,cwd,signal,timeoutMs,clock=Date.now,run,list=listed}){
  const deadline=performance.now()+timeoutMs
  const remaining=()=>{
    if(signal?.aborted)throw cancelledError()
    const ms=Math.floor(deadline-performance.now())
    if(ms<1)throw timeoutError()
    return ms
  }
  let first,initial=member.model||''
  try{return await run(initial,timeoutMs,false)}catch(error){
    if(signal?.aborted)throw cancelledError()
    if(error?.refused||['ABORT_ERR','ETIMEDOUT'].includes(error?.code)||error?.name==='AbortError')throw error
    const quota=classifyCastFailure(error,clock())
    if(!quotaKinds.has(quota.kind))throw error
    first=Object.assign(error,{quotaResult:quota})
    initial=error.model||initial
  }
  const seen=new Set([family(initial),family(member.model||'')]),tried=[]
  let nonQuota
  async function tryModels(models){
    for(const candidate of models){
      const model=candidate.trim(),key=family(model)
      if(seen.has(key))continue
      seen.add(key)
      const left=remaining()
      tried.push(model)
      try{
        const result=await run(model,left,true)
        return {...result,model:result.model||model,switchedFrom:initial}
      }catch(error){
        if(signal?.aborted)throw cancelledError()
        if(error?.refused||['ABORT_ERR','ETIMEDOUT'].includes(error?.code)||error?.name==='AbortError')throw error
        const status=classifyCastFailure(error,clock())
        if(status.kind==='auth'||status.kind==='network')throw error
        if(!quotaKinds.has(status.kind))nonQuota??=error
        else if(!status.exhausted)nonQuota??=Object.assign(error,{quotaResult:status})
      }
    }
  }
  const explicit=await tryModels(member.fallbacks||[])
  if(explicit)return explicit
  let models=[]
  const probeMs=Math.min(remaining(),60000)
  try{models=await list(member,{env,cwd,signal,timeoutMs:probeMs})}catch(error){
    if(signal?.aborted)throw cancelledError()
    if(classifyCastFailure(error,clock()).kind==='auth')throw error
  }
  const automatic=await tryModels(automaticModels(models,initial,member.kind))
  if(automatic)return automatic
  remaining()
  if(nonQuota)throw nonQuota
  if(tried.length)first.message+='\nOther eligible models also reached usage limits: '+tried.map(safeError).join(', ')+'.'
  throw first
}
