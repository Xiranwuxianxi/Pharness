export const RUN_STATES=Object.freeze(['queued','running','awaiting_human','completed','failed','canceled','interrupted'])
const transitions={queued:{start:'running',cancel:'canceled',interrupt:'interrupted'},
 running:{ask:'awaiting_human',complete:'completed',fail:'failed',cancel:'canceled',interrupt:'interrupted'},
 awaiting_human:{resume:'running',cancel:'canceled'},interrupted:{resume:'running',cancel:'canceled'}}
export function nextState(state,event){
 return Object.hasOwn(transitions,state)&&Object.hasOwn(transitions[state],event)?transitions[state][event]:null
}
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v))
const forbidden=new Set(['__proto__','prototype','constructor'])
const limit=(n,fallback)=>Number.isSafeInteger(n)&&n>=0?n:fallback
// 步数与时间可以写 Infinity：不设上限。
const open=(n,fallback)=>n===Infinity?n:limit(n,fallback)
function inspect(value,maxDepth=64){
 const seen=new Set()
 function visit(v,depth){
  if(v===null||['string','boolean'].includes(typeof v))return
  if(typeof v==='number'&&Number.isFinite(v))return
  if(typeof v!=='object'||(!Array.isArray(v)&&!object(v))||seen.has(v))throw Error('bad_shape')
  if(depth>maxDepth)throw Error('args_too_deep')
  seen.add(v)
  for(const key of Object.keys(v)){
   const d=Object.getOwnPropertyDescriptor(v,key)
   if(forbidden.has(key)||!d||!Object.hasOwn(d,'value'))throw Error('bad_shape')
   visit(d.value,depth+1)
  }
  seen.delete(v)
 }
 visit(value,1)
}
function stable(value){
 inspect(value)
 const sort=v=>Array.isArray(v)?v.map(sort):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])])):v
 return JSON.stringify(sort(value))
}
export function parseToolCalls(message,options={}){
 let raw
 try{raw=message?.tool_calls}catch{return {calls:[]}}
 if(raw==null)return {calls:[]}
 if(!Array.isArray(raw))raw=[null]
 // 一次最多回应 16 个调用；编号和名称过长的不原样带回，避免撑大请求与记录。
 raw=raw.slice(0,16)
 const maxCalls=limit(options?.maxCalls,8),maxArgs=limit(options?.maxArgs,16000),maxDepth=limit(options?.maxDepth,8)
 const reserved=new Set(),used=new Set()
 for(const call of raw){try{if(typeof call?.id==='string'&&call.id.trim())reserved.add(call.id)}catch{}}
 const calls=[]
 for(let i=0;i<raw.length;i++){
  let id='',name='',args=null,error='',nameLength=0,extra=null
  try{
   const c=raw[i]
   if(typeof c?.id==='string'&&c.id.trim()&&c.id.length<=200)id=c.id
   if(typeof c?.function?.name==='string')name=c.function.name
   // 有的服务要求把它给的签名原样带回下一轮。
   if(object(c?.extra_content)&&JSON.stringify(c.extra_content).length<=64000)extra=c.extra_content
   if(name.length>128){nameLength=name.length;name='';error='name_too_long'}
   if(!error&&id&&used.has(id))error='duplicate_id'
   if(id)used.add(id)
   if(!error&&i>=maxCalls)error='too_many'
   if(!error&&(!object(c)||c.type!=='function'||!object(c.function)||!name.trim()||typeof c.function.arguments!=='string'))error='bad_shape'
   if(!error){
    const text=c.function.arguments
    if(text.length>maxArgs)error='args_too_long'
    else{
     try{args=JSON.parse(text)}catch{error='bad_json'}
     if(!error){if(!object(args))error='bad_shape';else inspect(args,maxDepth)}
    }
   }
  }catch(e){error=e?.message==='args_too_deep'?'args_too_deep':'bad_shape'}
  if(!id){
   id='harness_call_'+(i+1)
   while(reserved.has(id)||used.has(id))id+='_'
   used.add(id)
  }
  calls.push({id,name,args:error?null:args,error,...(extra?{extra}:{}),...(nameLength?{nameLength}:{})})
 }
 return {calls}
}
/** errors 是固定说法；details 多带一个位置，给模型照着改，只含参数名，不含参数内容。 */
export function checkArgs(schema,args){
 const errors=[],details=[],path=[]
 const add=(s,extra='')=>{
  if(errors.length<16&&!errors.includes(s))errors.push(s)
  const d=(path.join('.')||'arguments')+': '+s+extra;if(details.length<6&&!details.includes(d))details.push(d)
 }
 try{
  inspect(args)
  function check(s,v,depth=0){
   if(depth>64||!object(s)){add('Invalid schema');return}
   const valid={object:()=>object(v),array:()=>Array.isArray(v),string:()=>typeof v==='string',
    integer:()=>Number.isInteger(v),number:()=>typeof v==='number'&&Number.isFinite(v),boolean:()=>typeof v==='boolean'}
   if(!Object.hasOwn(valid,s.type)){add('Unsupported type');return}
   if(!valid[s.type]()){add('Wrong type');return}
   if(s.enum!==undefined&&(!Array.isArray(s.enum)||!s.enum.some(x=>stable(x)===stable(v))))add('Not in enum')
   if(s.type==='object'){
    const props=object(s.properties)?s.properties:Object.create(null)
    for(const key of s.required??[])if(!Object.hasOwn(v,key))add('Missing required property',' '+key)
    for(const key of Object.keys(v)){
     if(Object.hasOwn(props,key)){path.push(key);check(props[key],v[key],depth+1);path.pop()}
     else if(s.additionalProperties===false)add('Unexpected property')
    }
   }
   if(s.type==='string'){
    const n=Array.from(v).length
    if(s.minLength!==undefined&&n<s.minLength)add('String too short')
    if(s.maxLength!==undefined&&n>s.maxLength)add('String too long',' (at most '+s.maxLength+')')
   }
   if(s.type==='number'||s.type==='integer'){
    if(s.minimum!==undefined&&v<s.minimum)add('Number too small')
    if(s.maximum!==undefined&&v>s.maximum)add('Number too large')
   }
   if(s.type==='array'){
    if(s.minItems!==undefined&&v.length<s.minItems)add('Too few items',' (at least '+s.minItems+')')
    if(s.maxItems!==undefined&&v.length>s.maxItems)add('Too many items',' (at most '+s.maxItems+')')
    if(s.items)for(const item of v)check(s.items,item,depth+1)
   }
  }
  check(schema,args)
 }catch{add('Invalid data')}
 return {ok:errors.length===0,errors,...(details.length?{details}:{})}
}
export function createBudget({maxSteps=12,maxMs=300000,maxTokens=0,now=Date.now}={}){
 maxSteps=open(maxSteps,12);maxMs=open(maxMs,300000);maxTokens=limit(maxTokens,0)
 let steps=0,tokens=0,elapsedMs=0
 const start=now()
 const elapsed=()=>elapsedMs=Math.max(elapsedMs,Number(now())-start||0)
 const check=()=>steps>=maxSteps?'steps':elapsed()>=maxMs?'time':maxTokens>0&&tokens>=maxTokens?'tokens':''
 return {step(){const reason=check();if(!reason)steps++;return reason},
  tokens(n){if(Number.isFinite(n)&&n>0)tokens+=Math.ceil(n);return check()},check,
  snapshot:()=>({steps,tokens,elapsedMs:elapsed(),maxSteps,maxMs,maxTokens})}
}
/**
 * 重复检测：同样的参数，或换了参数却得到已经见过的结果，都不算新证据。
 * fresh(digest) 返回 ''（有新内容）| 'stale'（没有）| 'narrow'（连续 3 步没有，提醒收窄）| 'no_progress'（连续 5 步，停止查找）。
 */
/**
 * note(name,args,ok,code,evidence,{allowPivot}) 返回 ''（继续）| 'pivot'（这条调用原地打转：已封锁，换条路走）| 'no_progress'（收尾）。
 * 触发重复阈值时，该 (name,args) 在当时的证据版本下被封锁：isBlocked(name,args[,version]) 为 true，
 * 证据版本一变（别的工具改了文件）自动解封。默认不换路，行为与从前一致；allowPivot 打开且还有换路次数（maxPivots）时
 * 先返回 'pivot'，换路次数用完后再触发才返回 'no_progress'。
 */
export function createProgressGuard({maxSame=2,narrowAt=3,stopAt=5,maxPivots=1,allowPivot=false}={}){
 maxSame=Math.max(1,limit(maxSame,2));maxPivots=limit(maxPivots,1)
 let last='',count=0,lastTag='',pivots=0,version=''
 const successes=new Map(),results=new Set(),blocked=new Map()
 let dry=0
 const keyOf=(name,args)=>{try{return stable([name,args])}catch{return null}}
 // 触发阈值：封锁这条调用；能换路就换路，否则收尾。
 const trip=(key,options)=>{
  blocked.set(key,version)
  if((options?.allowPivot??allowPivot)&&pivots<maxPivots){pivots++;return 'pivot'}
  return 'no_progress'
 }
 return {fresh(digest){
  if(!results.has(digest)){results.add(digest);dry=0;return ''}
  dry++
  return dry>=stopAt?'no_progress':dry===narrowAt?'narrow':'stale'
  // evidence：{digest, version}。同样的调用在结果内容或证据版本变了之后是一次新的尝试，不沿用旧计数；
  // 内容与版本都没变时照旧有界停止，防止原地打转。
 },note(name,args,ok,code,evidence,options){
  const key=keyOf(name,args)
  if(key===null)return 'no_progress'
  version=String(evidence?.version??'')
  const tag=version+'\n'+(evidence?.digest??'')
  if(ok){
   last='';count=0
   const prev=successes.get(key)
   const n=prev&&prev.tag===tag?prev.n+1:1
   successes.set(key,{n,tag})
   return n>=3?trip(key,options):''
  }
  const failKey=stable([key,code??''])
  if(failKey!==last){last=failKey;count=0;lastTag=''}
  if(tag!==lastTag){lastTag=tag;count=0}
  count++
  return count>=maxSame?trip(key,options):''
 },isBlocked(name,args,at=version){
  const key=keyOf(name,args)
  return key!==null&&blocked.has(key)&&blocked.get(key)===String(at??'')
 },
 // 已经要求换了方向：重新开始计数。试过的死路仍然封着，见过的结果仍然不算新证据。
 turn(){dry=0;pivots=0;last='';count=0},get pivotsLeft(){return maxPivots-pivots}}
}
export function classifyRunError(e){
 try{
  const text=[e?.name,e?.code,e?.message].filter(v=>typeof v==='string').join(' ').toLowerCase(),status=Number(e?.httpStatus??e?.status)
  if(/aborterror|abort_err|cancel(?:ed|led)?|取消/.test(text))return 'canceled'
  if(/timeouterror|etimedout|timeout|timed out|超时/.test(text)||status===408||status===504)return 'timeout'
  if(/quota|insufficient_quota|billing|credit|余额|额度/.test(text)||status===402)return 'quota'
  if(status===401||/authentication|\bauth(?:[_ -]?error)?\b|unauthori[sz]ed|invalid[_ -]?(?:api[_ -]?)?key|凭据|密钥/.test(text))return 'auth'
  if(status===429||/rate[_ -]?limit|too many requests/.test(text))return 'rate_limit'
  if(/policy|content[_ -]?filter|moderation|safety|策略/.test(text))return 'policy'
  if(status===403)return 'auth'
  if([404,405,501].includes(status)||/unsupported|not supported|不支持/.test(text))return 'unsupported'
  if(/syntaxerror|invalid[_ -]?response|invalid json|parse|malformed|空回复|没有返回文本|无法解析/.test(text))return 'invalid_response'
  if(/network|fetch failed|econn|enetunreach|ehostunreach|enotfound|eai_again|连接|网络/.test(text))return 'network'
 }catch{}
 return 'unknown'
}
export function trimToolText(text,max=12000){
 const chars=Array.from(String(text??'')),total=chars.length,mark='[truncated]'
 max=limit(max,12000)
 if(total<=max)return {text:chars.join(''),truncated:false,total}
 // The explicit marker is the minimum output even when max is smaller than it.
 return {text:chars.slice(0,Math.max(0,max-mark.length)).join('')+mark,truncated:true,total}
}
