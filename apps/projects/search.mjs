// 搜索服务：可插拔。配置了 Key 的接口优先（结果稳定，不受本机网络和验证页影响）；没有时由调用方改用本机浏览器。
// 设计参考 OpenWorker（MIT License，Copyright (c) 2024 Andrew Ng）的 web search providers，见 third_party/openworker。
// 本文件是独立实现。Key 只从环境变量读取，不写入数据库：SERPER_API_KEY、BRAVE_API_KEY、TAVILY_API_KEY、EXA_API_KEY、FIRECRAWL_API_KEY。
import {pageUrl} from './browser.mjs'

const TIMEOUT=20000
const clean=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n)
function rows(list,map,limit){
 const seen=new Set(),out=[]
 for(const r of list??[]){
  const x=map(r),u=pageUrl(x?.url)
  if(!u||seen.has(u.href))continue
  seen.add(u.href);out.push({title:clean(x.title,200)||u.href,url:u.href,snippet:clean(x.snippet,400)})
  if(out.length>=limit)break
 }
 return out
}
async function call(url,init,{fetchImpl=fetch,signal}={}){
 let response
 try{response=await fetchImpl(url,{...init,redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(TIMEOUT)]):AbortSignal.timeout(TIMEOUT)})}
 catch(e){if(signal?.aborted)throw e;throw Object.assign(Error('search_unreachable'),{code:'search_unreachable'})}
 if(!response?.ok)throw Object.assign(Error('search_http_'+response?.status),{code:'search_failed'})
 try{return await response.json()}catch{throw Object.assign(Error('search_bad_json'),{code:'search_failed'})}
}
const json=(body,extra={})=>({method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(body)})

export const PROVIDERS={
 // Google 结果（Serper）。设 SERPER_ENGINE=bing 改为 Bing 结果。
 serper:{name:'serper',label:'Google',env:'SERPER_API_KEY',
  async search(key,query,{limit=8,fetchImpl,signal}={}){
   const bing=String(process.env.SERPER_ENGINE??'').toLowerCase()==='bing'
   const r=await call('https://google.serper.dev/search',json({q:query,num:limit,...(bing?{engine:'bing'}:{})},{'X-API-KEY':key}),{fetchImpl,signal})
   return rows(r?.organic,x=>({title:x?.title,url:x?.link,snippet:x?.snippet}),limit)
  }},
 brave:{name:'brave',label:'Brave Search',env:'BRAVE_API_KEY',
  async search(key,query,{limit=8,fetchImpl,signal}={}){
   const r=await call('https://api.search.brave.com/res/v1/web/search?q='+encodeURIComponent(query)+'&count='+limit,{method:'GET',headers:{'X-Subscription-Token':key,Accept:'application/json'}},{fetchImpl,signal})
   return rows(r?.web?.results,x=>({title:x?.title,url:x?.url,snippet:x?.description}),limit)
  }},
 tavily:{name:'tavily',label:'Tavily',env:'TAVILY_API_KEY',
  async search(key,query,{limit=8,fetchImpl,signal}={}){
   const r=await call('https://api.tavily.com/search',json({api_key:key,query,max_results:limit}),{fetchImpl,signal})
   return rows(r?.results,x=>({title:x?.title,url:x?.url,snippet:x?.content}),limit)
  },
  async fetch(key,url,{fetchImpl,signal}={}){
   const r=await call('https://api.tavily.com/extract',json({urls:[url]},{Authorization:'Bearer '+key}),{fetchImpl,signal})
   const hit=(r?.results??[]).find(x=>x?.raw_content)
   if(!hit)throw Object.assign(Error('no_content'),{code:'no_content'})
   return String(hit.raw_content)
  }},
 exa:{name:'exa',label:'Exa',env:'EXA_API_KEY',
  async search(key,query,{limit=8,fetchImpl,signal}={}){
   const r=await call('https://api.exa.ai/search',json({query,type:'auto',numResults:limit,contents:{highlights:true}},{'x-api-key':key}),{fetchImpl,signal})
   return rows(r?.results,x=>({title:x?.title,url:x?.url,snippet:(x?.highlights??[]).join(' ')}),limit)
  },
  async fetch(key,url,{fetchImpl,signal}={}){
   const r=await call('https://api.exa.ai/contents',json({urls:[url],text:true},{'x-api-key':key}),{fetchImpl,signal})
   const hit=(r?.results??[]).find(x=>x?.text)
   if(!hit)throw Object.assign(Error('no_content'),{code:'no_content'})
   return String(hit.text)
  }},
 firecrawl:{name:'firecrawl',label:'Firecrawl',env:'FIRECRAWL_API_KEY',
  async search(key,query,{limit=8,fetchImpl,signal}={}){
   const r=await call('https://api.firecrawl.dev/v2/search',json({query,limit},{Authorization:'Bearer '+key}),{fetchImpl,signal})
   return rows(r?.data?.web,x=>({title:x?.title,url:x?.url,snippet:x?.description}),limit)
  },
  async fetch(key,url,{fetchImpl,signal}={}){
   const r=await call('https://api.firecrawl.dev/v2/scrape',json({url,formats:['markdown']},{Authorization:'Bearer '+key}),{fetchImpl,signal})
   if(!r?.data?.markdown)throw Object.assign(Error('no_content'),{code:'no_content'})
   return String(r.data.markdown)
  }},
}
/** 按固定顺序取第一个配置了 Key 的服务；都没有则返回 null。 */
export function activeProvider(env=process.env){
 for(const name of ['serper','brave','tavily','exa','firecrawl']){
  const p=PROVIDERS[name],key=String(env[p.env]??'').trim()
  if(key)return {...p,key}
 }
 return null
}
