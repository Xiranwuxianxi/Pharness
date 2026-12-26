import {route} from './router.mjs'

function profile({id,capabilities={}}){
 if(typeof id!=='string'||!id.trim()||/embed|rerank|moderation|whisper|tts|image-gen|dall-e|^sora|transcri|audio|realtime/i.test(id))return []
 const fast=/mini|flash|nano|haiku|lite|small|instant|[1-8]b\b/i.test(id)
 const deep=/reason|opus|pro\b|thinking|o[134]\b|deepseek-r|[7-9]\db\b/i.test(id)
 return [{id,reasoning:!!capabilities.reasoning||deep,vision:!!capabilities.vision||/vision|gpt-4o|gemini/i.test(id),tools:!!capabilities.tools||/gpt|claude|gemini|qwen|deepseek/i.test(id),
   quality:fast ? 0.48:deep ? 0.96:0.73,cost:fast ? 0.12:deep ? 0.9:0.46}]
}

function address(input){
 const url=new URL(input)
 const loop=['127.0.0.1','localhost','[::1]'].includes(url.hostname)
 if(url.protocol!=='https:'&&!(loop&&url.protocol==='http:'))throw Error('请使用 HTTPS 或本机回环地址')
 if(url.password||url.username||url.search||url.hash)throw Error('请将凭据单独放在密钥栏')
 return url.href.replace(/\/+$/,'').replace(/\/(models|chat\/completions)$/,'')
}
export function gateway(send=fetch){
 let config,last
 const info=()=>({endpoint:config?.base||'',count:config?.models.length||0,last})
 async function http({base,key},path,body){
   const response=await send(base+path,{method:body?'POST':'GET',headers:{...(key?{Authorization:'Bearer '+key}:{}),'Content-Type':'application/json'},
     redirect:'error',signal:AbortSignal.timeout(body?90000:12000),body:body?JSON.stringify(body):undefined})
   if(!response.ok)throw Error('模型服务 HTTP '+response.status)
   return response.json()
 }
 async function connect({endpoint,key}){
   const next={base:address(endpoint),key:String(key||'').trim()}
   const result=await http(next,'/models')
   next.models=(result?.data||[]).flatMap(profile)
   if(!next.models.length)throw Error('未发现可用的文本模型，请确认接口兼容 /models')
   config=next;last=undefined
   return info()
 }
 async function answer(text,history=[]){
   const target=config
   if(!target)throw Error('请先连接模型服务')
   const choice=route(text,target.models)
   if(!target.models.some(m=>m.id===choice.model))throw Error('没有合适的文本模型')
   const context=[]
   let left=8000
   for(const m of history.slice(-8).reverse()){
     if(m.role==='pending'||m.role==='error')continue
     if(m.body.length>left)break
     context.unshift({role:m.role==='user'?'user':'assistant',content:m.body});left-=m.body.length
   }
   const body={model:choice.model,messages:[{role:'system',content:choice.system+' 仅回答文本。不要声称已执行任何未执行的操作。'},...context,{role:'user',content:text}],max_tokens:choice.maxTokens}
   const start=Date.now(),response=await http(target,'/chat/completions',body)
   const value=response?.choices?.[0]?.message?.content
   if(typeof value!=='string'||!value.trim())throw Error('模型没有返回文本')
   const u=response.usage||{}
   if(target===config)last={model:choice.model,level:choice.level,reason:choice.reason,limit:choice.maxTokens,
    input:u.prompt_tokens??null,output:u.completion_tokens??null,cached:u.prompt_tokens_details?.cached_tokens??u.prompt_cache_hit_tokens??null,ms:Date.now()-start}
   return {model:choice.model,text:value}
 }
 return {connect,answer,info,disconnect(){config=undefined;last=undefined}}
}
