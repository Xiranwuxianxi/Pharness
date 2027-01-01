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
// 模型编号有两种写法：“供应商/模型”，或 DeepSeek Harness 的 ["供应商","模型"]。
const pair=model=>{if(model.startsWith('['))try{const v=JSON.parse(model);if(Array.isArray(v)&&v.length>1&&v.every(x=>typeof x==='string'))return v}catch{}return null}
const provider=model=>pair(model)?.[0].toLowerCase()??(model.includes('/')?model.split('/')[0].toLowerCase():'')
/** 给人看的模型名：去掉供应商和写法上的括号。 */
export const modelLabel=model=>pair(String(model))?.at(-1)??String(model).split('/').at(-1)
const free=model=>/[-:]free$/i.test(modelLabel(model))
// 只会画图、听写、翻译之类的模型不能拿来回答。
const special=model=>/image|video|audio|tts|asr|realtime|ocr|embed|rerank|speech|whisper|wan\d|happywan|decision|intent|character|(?:^|[-_])mt(?:[-_]|$)/i.test(modelLabel(model))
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

/** 给提示用：JSON 写法只留模型名，其余原样。 */
export const plainModel=model=>pair(String(model))?.at(-1)??String(model)

export function automaticModels(models,used,kind){
  const clean=models.filter(m=>typeof m==='string'&&m.trim()&&!/^(?:default|auto)$/i.test(modelLabel(m))&&!paid(m)&&!special(m))
  const home=provider(used),providers=new Set(clean.map(provider))
  return clean.filter(m=>free(m)||kind!=='http'&&(home?provider(m)===home:providers.size===1))
    .sort((a,b)=>Number(depth(b)===depth(used))-Number(depth(a)===depth(used)))
}

/** 这个模型要登录或没额度时，同一位助手里还能直接用的：先免费的，再从别的供应商各挑一个（用户已配好密钥或登录过）。出问题的那家不再试，除非是它的免费模型。 */
export function readyModels(models,used){
  const clean=models.filter(m=>typeof m==='string'&&m.trim()&&!/^(?:default|auto)$/i.test(modelLabel(m))&&!paid(m)&&!special(m)&&m!==used)
  const home=provider(used),each=new Map()
  for(const m of clean)if(!free(m)&&provider(m)&&provider(m)!==home&&!each.has(provider(m)))each.set(provider(m),m)
  return [...clean.filter(free).slice(0,2),...each.values()].slice(0,6)
}

/** ready 是上次换成功、记下来的模型：直接从它开始，用不了再走原来的路。 */
export async function runWithModelFallback({member,env,cwd,signal,timeoutMs,clock=Date.now,run,list=listed,ready='',dropReady=()=>{}}){
  const deadline=performance.now()+timeoutMs
  const remaining=()=>{
    if(signal?.aborted)throw cancelledError()
    const ms=Math.floor(deadline-performance.now())
    if(ms<1)throw timeoutError()
    return ms
  }
  const stop=error=>error?.refused||['ABORT_ERR','ETIMEDOUT'].includes(error?.code)||error?.name==='AbortError'
  let retry=false
  if(ready)try{const result=await run(ready,timeoutMs,false,true);return {...result,model:result.model||ready,kept:true}}catch(error){
    if(signal?.aborted)throw cancelledError()
    // 记住的那个坏了就忘掉，下次不再先撞它。
    dropReady()
    if(stop(error))throw error
    retry=true
  }
  // 原来的模型用不了，就看这位助手还有没有能直接用的（已配好密钥，或免费）；一个都没有才把原来的原因告诉用户。
  async function elsewhere(models,used,reason,skip=()=>false){
    for(const model of readyModels(models,used)){
      if(skip(model))continue
      if(signal?.aborted)throw cancelledError()
      if(deadline-performance.now()<5000)break // 剩下的时间不够答一句
      try{const result=await run(model,remaining(),true);return {...result,model:result.model||model,switchedFrom:used,...reason}}
      catch(e){if(signal?.aborted)throw cancelledError();if(stop(e))throw e}
    }
  }
  let first,initial=member.model||''
  try{return await run(initial,retry?remaining():timeoutMs,retry)}catch(error){
    if(signal?.aborted)throw cancelledError()
    if(error?.refused||['ABORT_ERR','ETIMEDOUT'].includes(error?.code)||error?.name==='AbortError')throw error
    const quota=classifyCastFailure(error,clock())
    if(quota.kind==='auth'&&member.kind==='acp'){
      let models=[]
      try{models=await list(member,{env,cwd,signal,timeoutMs:Math.min(remaining(),60000)})}catch{remaining();throw error}
      const got=await elsewhere(models,error.model||initial,{reason:'login'},m=>m===ready)
      if(got)return got
      throw error
    }
    if(!quotaKinds.has(quota.kind))throw error
    first=Object.assign(error,{quotaResult:quota})
    initial=error.model||initial
  }
  const seen=new Set([family(initial),family(member.model||'')]),tried=[]
  let nonQuota,down=false
  async function tryModels(models){
    for(const candidate of models){
      const model=candidate.trim(),key=family(model)
      if(seen.has(key))continue
      seen.add(key)
      const left=remaining()
      tried.push(model)
      try{
        const result=await run(model,left,true)
        return {...result,model:result.model||model,switchedFrom:initial,...(member.kind==='acp'?{reason:'quota',until:first.quotaResult.resetAt??null}:{})}
      }catch(error){
        if(signal?.aborted)throw cancelledError()
        if(error?.refused||['ABORT_ERR','ETIMEDOUT'].includes(error?.code)||error?.name==='AbortError')throw error
        const status=classifyCastFailure(error,clock())
        // 要登录或连不上：这一家不再试，看同一位助手有没有别家可用。
        if(status.kind==='auth'||status.kind==='network'){if(member.kind!=='acp')throw error;nonQuota??=error;down=true;return}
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
  // 同一家多半共用一份额度：再试两个就够，别把整张清单撞一遍。
  const near=automaticModels(models,initial,member.kind),same=near.filter(m=>provider(m)===provider(initial)&&!free(m)&&!seen.has(family(m)))
  const automatic=!down&&await tryModels(near.filter(m=>!same.includes(m)||!provider(initial)||same.indexOf(m)<2))
  if(automatic)return automatic
  if(member.kind==='acp'){
    const got=await elsewhere(models,initial,{reason:'quota',until:first.quotaResult.resetAt??null},m=>m===ready||seen.has(family(m)))
    if(got)return got
  }
  remaining()
  if(nonQuota)throw nonQuota
  if(tried.length)first.message+='\nOther eligible models also reached usage limits: '+tried.map(safeError).join(', ')+'.'
  throw first
}
