// 免登录的公开搜索：Parallel 与 Exa 官方提供的匿名入口，当场现查，不存旧结果。只发搜索词，不带用户信息。
// 匿名有次数限制：被限时先歇着（连着被限就歇久一点），用另一家；对方返回的提示文字不交给模型。
import {createHttpMcpClient} from './mcp-http.mjs'
import {pageUrl} from './browser.mjs'

const line=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n)
const day=v=>{const t=Date.parse(v??'');return Number.isFinite(t)?new Date(t).toISOString().slice(0,10):''}
// 摘录多是 Markdown：只留文字，不让链接和图片地址占满摘要。
const prose=s=>line(String(s??'').replace(/!\[[^\]]*\]\([^)]*\)/g,' ').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/^\s*#+\s*/gm,''),600)
const row=(title,url,date,text)=>{const u=pageUrl(url);return u&&{title:line(title,200)||u.hostname,url:u.href,date:day(date),snippet:prose(text)}}

export function parseParallel(text){
 let data;try{data=JSON.parse(text)}catch{return []}
 return (Array.isArray(data?.results)?data.results:[]).map(x=>row(x?.title,x?.url,x?.publish_date,Array.isArray(x?.excerpts)?x.excerpts.join('\n'):'')).filter(Boolean)
}
export function parseExa(text){
 return String(text??'').split(/^(?=Title: .*\r?\nURL: \S+\r?\nPublished: )/m).map(part=>{
  const head=/^Title: (.*)\r?\nURL: (\S+)/.exec(part);if(!head)return null
  const body=part.slice(head[0].length),at=body.search(/^(?:Highlights|Text|Summary):/m)
  return row(head[1],head[2],/^Published: (\S+)/m.exec(at<0?body:body.slice(0,at))?.[1],at<0?'':body.slice(at).replace(/^\w+:\s*/,''))
 }).filter(Boolean)
}
export const FREE_SOURCES=[
 {name:'parallel',url:'https://search.parallel.ai/mcp',tool:'web_search',// 编号每次新生成，对方没法把几次搜索连起来。
  args:(q,_n,session)=>({objective:q,search_queries:[q],session_id:session}),parse:parseParallel},
 {name:'exa',url:'https://mcp.exa.ai/mcp',tool:'web_search_exa',args:(q,n)=>({query:q,objective:q,numResults:n}),parse:parseExa},
]
const LIMITED=/rate.?limit|too many requests|quota/i

/**
 * 两家同时问。先回来的够用时，只再等另一家一小会儿；一家限次或出错不影响另一家。
 * 返回 {lists:[{name,results}],attempts}，全都失败时 lists 为空。
 */
export function createFreeSearch({sources=FREE_SOURCES,http={},now=Date.now,timeoutMs=8000,graceMs=1500,restMs=10000}={}){
 const clients=new Map(),rest=new Map(),strikes=new Map()
 async function one(s,query,{limit,signal}){
  if((rest.get(s.name)??0)>now())throw Object.assign(Error('rate_limited'),{code:'rate_limited'})
  let client=clients.get(s.name)
  if(!client){client=createHttpMcpClient({name:s.name,url:s.url},{timeoutMs,callTimeoutMs:timeoutMs,textMax:200000,...http});client.busy=0;clients.set(s.name,client)}
  client.busy++
  try{
   const r=await client.call(s.tool,s.args(query,limit,crypto.randomUUID()),{signal})
   if(!r.ok)throw Object.assign(Error('failed'),{code:LIMITED.test(r.text)?'rate_limited':'failed'})
   strikes.delete(s.name)
   return s.parse(r.text).slice(0,limit)
  }catch(e){
   if(signal?.aborted&&signal.reason?.name!=='TimeoutError')throw e
   const code=e?.status===429||LIMITED.test(e?.message)?'rate_limited':String(e?.code??'failed')
   if(code==='rate_limited'){const n=strikes.get(s.name)??0;strikes.set(s.name,n+1);rest.set(s.name,now()+Math.min(restMs*2**n,600000))}
   // 会话可能过期了，下次重新连；别的查询还在用旧会话时，等它们结束再关。
   else if(clients.get(s.name)===client)clients.delete(s.name)
   throw Object.assign(Error(code),{code})
  }finally{if(!--client.busy&&clients.get(s.name)!==client)client.close().catch(()=>{})}
 }
 async function search(query,{limit=8,signal}={}){
  const q=line(query,300),lists=[],attempts=[];if(!q)return {lists,attempts}
  const stop=new AbortController(),any=AbortSignal.any([stop.signal,AbortSignal.timeout(timeoutMs),...(signal?[signal]:[])])
  let enough,timer;const soon=new Promise(r=>{enough=r})
  const jobs=sources.map(s=>one(s,q,{limit,signal:any}).then(results=>{
   if(stop.signal.aborted)return
   attempts.push({via:s.name,why:results.length?'ok':'empty'})
   if(results.length)lists.push({name:s.name,results})
   if(results.length>=3)timer??=setTimeout(enough,graceMs)
  },e=>{if(!stop.signal.aborted)attempts.push({via:s.name,why:any.aborted&&!signal?.aborted?'timeout':e.code??'failed'})}))
  try{await Promise.race([Promise.all(jobs),soon])}finally{clearTimeout(timer);stop.abort()}
  if(signal?.aborted)throw signal.reason
  return {lists,attempts}
 }
 return {search,close(){for(const c of clients.values())c.close().catch(()=>{});clients.clear()}}
}

// 同一网页的不同写法算一条：协议、www、末尾斜杠、跟踪参数都不算区别。ref、from 可能指不同版本，保留。
export function sameKey(url){
 const u=pageUrl(url);if(!u)return ''
 for(const k of [...u.searchParams.keys()])if(/^(?:utm_.*|spm|fbclid|gclid)$/i.test(k))u.searchParams.delete(k)
 return u.hostname.replace(/^(?:www|m)\./,'')+u.pathname.replace(/\/+$/,'')+u.search
}
const FRESH=/最新|最近|近期|今天|今日|昨天|本周|本月|今年|现在|目前|实时|新闻|价格|行情|股价|汇率|天气|比分|\b(?:latest|recent|today|yesterday|this (?:week|month|year)|now|current|news|price|release)\b/i
const OFFICIAL=/(?:^|\.)(?:gov|edu)(?:\.[a-z]{2})?$/
/**
 * 合并几家的结果：按各家的名次计分，几家都找到的排前面；问新鲜事时，日期新的加分、旧的减分；官方网站略加分。
 * 同一网站最多两条，免得一家占满。
 */
export function fuseResults(query,lists,{limit=8,now=Date.now()}={}){
 const found=new Map(),fresh=FRESH.test(query)||String(query).includes(String(new Date(now).getFullYear()))
 for(const {name,results,weight=1} of lists)for(const [i,x] of results.entries()){
  const key=sameKey(x?.url);if(!key)continue
  const points=weight/(10+i),old=found.get(key)
  if(!old){found.set(key,{item:{...x},score:points,from:new Set([name])});continue}
  if(!old.from.has(name)){old.score+=points;old.from.add(name)}
  if(!old.item.date&&x.date)old.item.date=x.date
  if(String(x.snippet??'').length>String(old.item.snippet??'').length)old.item.snippet=x.snippet
 }
 const rows=[...found.values()]
 for(const r of rows){
  let host='';try{host=new URL(r.item.url).hostname}catch{}
  const official=OFFICIAL.test(host);if(official)r.score*=1.25
  const age=fresh&&r.item.date?(now-Date.parse(r.item.date))/86400000:null
  // 标成将来的日期不可信（留两天给时区差），不加分。
  // 官方网页标的常是首次发布日期，内容一直在更新，旧日期不减分。
  if(age!=null&&age>=-2)r.score*=age<=7?1.5:age<=60?1.25:official?1:age>730?.6:age>365?.8:1
 }
 rows.sort((a,b)=>b.score-a.score)
 const sites=new Map(),out=[],spare=[]
 for(const r of rows){
  const site=sameKey(r.item.url).split(/[/?]/)[0],n=sites.get(site)??0
  sites.set(site,n+1);(n<2?out:spare).push({...r.item,from:[...r.from]})
 }
 // 别的网站凑不满时，再用同站的补。
 return [...out,...spare].slice(0,limit)
}
