// 免密钥公开检索：GitHub 仓库搜索、npm registry 搜索、维基百科。只走官方文档写明的接口和请求头。
// 不伪装浏览器，不跟随跳转，响应超过 1MB 丢弃；403/429 记下原因后放弃，不重试轰炸。
import {pageUrl,scoreHit} from './browser.mjs'

const UA='Pharness'
const MAX_BYTES=1024*1024
const GITHUB_MODIFIER=new Set(['mcp','server','servers','connect','connection','official','homepage','website','docs','documentation','download','install','the','and','for','with'])
const SOFTWARE=/github|npm|api|sdk|cli|mcp|repo|repository|package|library|framework|browser|agent|plugin|extension|开源|仓库|软件|工具|项目|接口|浏览器|插件|框架|类库/i

const clean=(v,n)=>String(v??'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,n)
const header=(headers,name)=>{
 if(!headers)return ''
 if(typeof headers.get==='function')return String(headers.get(name)??'')
 const key=Object.keys(headers).find(k=>k.toLowerCase()===name.toLowerCase())
 return key?String(headers[key]??''):''
}
function httpsUrl(raw){
 const u=pageUrl(raw)
 return u&&u.protocol==='https:'?u:null
}
function siteOf(url){
 try{return new URL(url).hostname.replace(/^www\./i,'').toLowerCase()}catch{return ''}
}
function abortSignal(signal,timeoutMs){
 const timeout=AbortSignal.timeout(Math.max(1,timeoutMs))
 return signal?AbortSignal.any([signal,timeout]):timeout
}
async function readBody(response){
 const declared=Number(header(response.headers,'content-length'))
 if(Number.isFinite(declared)&&declared>MAX_BYTES)throw Object.assign(Error('too_large'),{code:'too_large'})
 if(typeof response.text==='function'){
  const text=await response.text()
  if(text.length>MAX_BYTES)throw Object.assign(Error('too_large'),{code:'too_large'})
  return text
 }
 if(typeof response.json==='function'){
  const data=await response.json(),text=JSON.stringify(data)
  if(text.length>MAX_BYTES)throw Object.assign(Error('too_large'),{code:'too_large'})
  return text
 }
 throw Object.assign(Error('unreadable'),{code:'unreadable'})
}
async function getJson(url,headers,{fetchImpl,signal,timeoutMs}){
 let response
 try{
  response=await fetchImpl(url,{method:'GET',headers,redirect:'error',signal:abortSignal(signal,timeoutMs)})
 }catch(e){
  if(signal?.aborted)throw e
  const why=e?.name==='TimeoutError'||e?.name==='AbortError'?'timeout':/redirect/i.test(String(e?.message??e))?'redirect':'unreachable'
  throw Object.assign(Error(why),{code:why})
 }
 const status=Number(response?.status??0)
 if(status===403||status===429)throw Object.assign(Error('http_'+status),{code:'http_'+status})
 if(!response?.ok)throw Object.assign(Error('http_'+(status||'error')),{code:'http_'+(status||'error')})
 let text
 try{text=await readBody(response)}catch(e){
  if(e?.code==='too_large')throw e
  throw Object.assign(Error('unreadable'),{code:'unreadable'})
 }
 try{return JSON.parse(text)}catch{throw Object.assign(Error('bad_json'),{code:'bad_json'})}
}

export function looksLikeSoftware(query){
 const q=String(query??'')
 if(SOFTWARE.test(q))return true
 if(/@[a-z0-9._-]+\/[a-z0-9._-]+/i.test(q)||/\b[a-z0-9]+(?:-[a-z0-9]+){1,}\b/i.test(q))return true
 const words=q.toLowerCase().match(/[a-z][a-z0-9+._-]{1,}/g)??[]
 return words.length>=1&&words.length<=4&&words.every(w=>w.length<=24)&&!/\b(weather|news|today|price|recipe)\b/i.test(q)
}
export function githubKeywords(query){
 const words=[]
 for(const m of String(query??'').toLowerCase().matchAll(/[a-z][a-z0-9+._-]{1,}/g)){
  const w=m[0].replace(/^[^a-z0-9]+|[^a-z0-9]+$/g,'')
  if(w.length<2||GITHUB_MODIFIER.has(w)||words.includes(w))continue
  words.push(w)
 }
 return words
}
function reduceKeywords(words){
 if(words.length<=1)return []
 const core=words.filter(w=>!/^(browser|agent|api|tool|app|web|ai)$/.test(w))
 if(core.length&&core.length<words.length)return core
 return words.slice(0,-1)
}
function wikiLang(query){return /[\u4e00-\u9fff]/.test(query)?'zh':'en'}
function day(value){
 const t=Date.parse(value)
 return Number.isFinite(t)?new Date(t).toISOString().slice(0,10):''
}

async function searchGithub(query,{limit,fetchImpl,signal,timeoutMs,attempts}){
 const words=githubKeywords(query)
 if(!words.length){attempts.push({via:'github',why:'no_english_keywords'});return []}
 const headers={Accept:'application/vnd.github+json','User-Agent':UA,'X-GitHub-Api-Version':'2022-11-28'}
 const run=async q=>{
  const data=await getJson('https://api.github.com/search/repositories?q='+encodeURIComponent(q)+'&per_page='+limit,headers,{fetchImpl,signal,timeoutMs})
  const out=[]
  for(const item of data?.items??[]){
   const u=httpsUrl(item?.html_url)
   if(!u)continue
   const stars=Number(item?.stargazers_count),updated=day(item?.updated_at)
   const bits=[]
   if(Number.isFinite(stars))bits.push('★ '+stars)
   if(updated)bits.push('updated '+updated)
   if(item?.description)bits.push(clean(item.description,280))
   out.push({title:clean(item?.full_name,200)||u.href,url:u.href,stars:Number.isFinite(stars)?stars:0,snippet:clean(bits.join(' · '),400),source:'github'})
   if(out.length>=limit)break
  }
  return out
 }
 try{
  let rows=await run(words.join(' '))
  if(!rows.length){
   const fewer=reduceKeywords(words)
   if(fewer.length){
    attempts.push({via:'github',why:'retry_fewer_keywords'})
    rows=await run(fewer.join(' '))
   }
  }
  if(!rows.length)attempts.push({via:'github',why:'empty'})
  else attempts.push({via:'github',why:'ok'})
  return rows
 }catch(e){
  if(signal?.aborted)throw e
  attempts.push({via:'github',why:String(e?.code??'failed')})
  return []
 }
}

async function searchNpm(query,{limit,fetchImpl,signal,timeoutMs,attempts}){
 const words=githubKeywords(query)
 const text=words.join(' ')||String(query??'').trim()
 if(!text){attempts.push({via:'npm',why:'empty_query'});return []}
 try{
  const data=await getJson('https://registry.npmjs.org/-/v1/search?text='+encodeURIComponent(text)+'&size='+limit,{Accept:'application/json','User-Agent':UA},{fetchImpl,signal,timeoutMs})
  const out=[]
  for(const row of data?.objects??[]){
   const pkg=row?.package??row
   const name=clean(pkg?.name,200)
   const href=pkg?.links?.npm||(name?'https://www.npmjs.com/package/'+name:'')
   const u=httpsUrl(href)
   if(!u)continue
   const updated=day(pkg?.date)
   const bits=[]
   if(pkg?.version)bits.push('v'+clean(pkg.version,40))
   if(updated)bits.push('updated '+updated)
   if(pkg?.description)bits.push(clean(pkg.description,280))
   out.push({title:name||u.href,url:u.href,snippet:clean(bits.join(' · '),400),source:'npm'})
   if(out.length>=limit)break
  }
  attempts.push({via:'npm',why:out.length?'ok':'empty'})
  return out
 }catch(e){
  if(signal?.aborted)throw e
  attempts.push({via:'npm',why:String(e?.code??'failed')})
  return []
 }
}

async function searchWiki(query,{limit,fetchImpl,signal,timeoutMs,attempts}){
 const lang=wikiLang(query)
 try{
  const data=await getJson('https://'+lang+'.wikipedia.org/w/api.php?action=query&list=search&srsearch='+encodeURIComponent(query)+'&srlimit='+limit+'&format=json&utf8=1',{Accept:'application/json','User-Agent':UA},{fetchImpl,signal,timeoutMs})
  const out=[]
  for(const item of data?.query?.search??[]){
   const title=clean(item?.title,200)
   if(!title)continue
   const u=httpsUrl('https://'+lang+'.wikipedia.org/wiki/'+encodeURIComponent(title.replace(/ /g,'_')))
   if(!u)continue
   out.push({title,url:u.href,snippet:clean(item?.snippet,400),source:'wikipedia'})
   if(out.length>=limit)break
  }
  attempts.push({via:'wikipedia',why:out.length?'ok':'empty'})
  return out
 }catch(e){
  if(signal?.aborted)throw e
  attempts.push({via:'wikipedia',why:String(e?.code??'failed')})
  return []
 }
}

/** 多个来源按相关度合并：同一网址只留一条，同一站点最多 3 条，一个词都没命中的丢掉。 */
export function mergeResults(query,lists,limit=6){
 const max=Math.max(1,Math.min(20,Math.floor(Number(limit))||6)),seen=new Set(),sites=new Map(),scored=[]
 let i=0
 for(const list of lists??[]){
  const rows=Array.isArray(list)?list:list?.results
  for(const row of rows??[]){
   const u=pageUrl(row?.url)
   if(!u||seen.has(u.href))continue
   const info=scoreHit(query,{...row,url:u.href})
   if(info.terms.length&&info.distinct===0)continue
   // 百科正文里什么词都可能出现，标题对不上就不是在讲它。
   if(row?.source==='wikipedia'&&!info.distinctive.some(w=>String(row.title).toLowerCase().includes(w)))continue
   seen.add(u.href)
   // 名字都像时，用的人多的多半才是正主。
   scored.push({i:i++,score:info.score+Math.round(Math.log10(1+(Number(row?.stars)||0))*8),item:{title:clean(row?.title,200)||u.href,url:u.href,snippet:clean(row?.snippet,400),...(row?.source?{source:String(row.source).slice(0,40)}:{}),...(row?.stars?{stars:row.stars}:{})}})
  }
 }
 scored.sort((a,b)=>b.score-a.score||a.i-b.i)
 const out=[]
 for(const x of scored){
  const site=siteOf(x.item.url)
  const n=sites.get(site)??0
  if(n>=3)continue
  sites.set(site,n+1)
  out.push(x.item)
  if(out.length>=max)break
 }
 return out
}

/**
 * 并行询问免密钥公开接口。
 * GitHub 与 npm 只在查询像软件、工具、项目或 API 时才问。
 */
export async function openSearch(query,{limit=6,signal,fetchImpl=fetch,timeoutMs=8000}={}){
 const q=String(query??'').trim().slice(0,200)
 const max=Math.max(1,Math.min(20,Math.floor(Number(limit))||6))
 const attempts=[]
 if(!q)return {query:q,results:[],attempts:[{via:'query',why:'empty'}]}
 if(signal?.aborted)throw signal.reason
 const software=looksLikeSoftware(q)
 if(!software){
  attempts.push({via:'github',why:'skipped_not_software'})
  attempts.push({via:'npm',why:'skipped_not_software'})
 }
 const jobs=[searchWiki(q,{limit:max,fetchImpl,signal,timeoutMs,attempts})]
 if(software){
  jobs.push(searchGithub(q,{limit:max,fetchImpl,signal,timeoutMs,attempts}))
  jobs.push(searchNpm(q,{limit:max,fetchImpl,signal,timeoutMs,attempts}))
 }
 const lists=await Promise.all(jobs)
 return {query:q,results:mergeResults(q,lists,max),attempts}
}
