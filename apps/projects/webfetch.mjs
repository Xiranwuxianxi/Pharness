// 直接读取网页正文：一次普通 HTTP 请求，把 HTML 转成纯文本，并取出页面上的链接。
// 不执行网页里的脚本，所以很快；需要脚本才能显示的页面由调用方改用浏览器。
// 地址检查参考 OpenWorker（MIT License，Copyright (c) 2024 Andrew Ng）的 URL guard，见 third_party/openworker：
// 只允许公开地址，每一跳都重新检查，并固定连接到检查过的那个 IP，避免域名在检查后改指向本机。
import http from 'node:http'
import https from 'node:https'
import {lookup} from 'node:dns/promises'
import {isIP} from 'node:net'
import {brotliDecompressSync,gunzipSync,inflateSync} from 'node:zlib'
import {innerAddress,pageUrl} from './browser.mjs'

export const USER_AGENT='Pharness/0.1 (+desktop)'
const MAX_REDIRECTS=5
const fail=(code,message=code)=>{throw Object.assign(Error(message),{code})}

function once(url,pin,{timeoutMs,maxBytes,signal}){
 return new Promise((resolve,reject)=>{
  const lib=url.protocol==='https:'?https:http,family=isIP(pin)
  const req=lib.request({protocol:url.protocol,hostname:url.hostname,port:url.port||undefined,path:url.pathname+url.search,method:'GET',servername:url.hostname,
   headers:{Host:url.host,'User-Agent':USER_AGENT,Accept:'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8','Accept-Language':'zh-CN,zh;q=0.9,en;q=0.8','Accept-Encoding':'gzip, deflate, br'},
   // 只连检查过的地址；域名仍用于 Host、证书校验和 SNI。
   lookup:(name,opts,cb)=>opts?.all?cb(null,[{address:pin,family}]):cb(null,pin,family)},res=>{
    const parts=[];let size=0
    const done=()=>{
     const enc=String(res.headers['content-encoding']??'').toLowerCase(),type=Buffer.concat(parts)
     let body
     try{body=enc==='gzip'?gunzipSync(type):enc==='deflate'?inflateSync(type):enc==='br'?brotliDecompressSync(type):type}catch{return reject(Object.assign(Error('unreadable'),{code:'unreadable'}))}
     resolve({status:res.statusCode,headers:res.headers,body:body.toString('utf8')})
    }
    res.on('data',d=>{size+=d.length;if(size>maxBytes){req.destroy();reject(Object.assign(Error('too_large'),{code:'too_large'}))}else parts.push(d)})
    res.on('end',done);res.on('error',e=>reject(Object.assign(Error(e.message),{code:'unreachable'})))
   })
  const stop=()=>{req.destroy();reject(Object.assign(Error('timeout'),{code:'timeout'}))}
  const timer=setTimeout(stop,timeoutMs)
  req.on('error',e=>{clearTimeout(timer);reject(Object.assign(Error(e.code||e.message),{code:'unreachable'}))})
  req.on('close',()=>clearTimeout(timer))
  signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason)},{once:true})
  req.end()
 })
}

/** 返回 {url,status,type,body}；只接受公开地址，重定向逐跳检查。 */
export async function fetchText(raw,{timeoutMs=20000,maxBytes=3*1024*1024,resolve=lookup,signal}={}){
 let url=pageUrl(raw)
 if(!url)fail('bad_url')
 for(let hop=0;hop<=MAX_REDIRECTS;hop++){
  if(signal?.aborted)throw signal.reason
  const host=url.hostname.replace(/^\[|\]$/g,'')
  let pin=host
  if(!isIP(host)){
   let list
   try{list=await resolve(host,{all:true})}catch{fail('unreachable')}
   // 只要有一个地址落在本机或内网，就整体拒绝。
   if(!list.length||list.some(x=>innerAddress(x.address)))fail('bad_url')
   pin=list[0].address
  }else if(innerAddress(host))fail('bad_url')
  const r=await once(url,pin,{timeoutMs,maxBytes,signal})
  if(![301,302,303,307,308].includes(r.status))return {url:url.href,status:r.status,type:String(r.headers['content-type']??''),body:r.body}
  const to=r.headers.location
  if(!to)return {url:url.href,status:r.status,type:String(r.headers['content-type']??''),body:r.body}
  let next
  try{next=pageUrl(new URL(to,url).href)}catch{next=null}
  if(!next)fail('bad_url')
  url=next
 }
 fail('unreachable')
}

const ENTITIES={nbsp:' ',amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",'#39':"'"}
const decode=s=>s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(whole,name)=>{const k=name.toLowerCase();if(k[0]==='#'){const n=k[1]==='x'?parseInt(k.slice(2),16):parseInt(k.slice(1),10);return Number.isInteger(n)&&n>0&&n<=0x10ffff?String.fromCodePoint(n):whole}return ENTITIES[k]??whole})
/** HTML 转纯文本：去掉脚本、样式和标签，保留段落换行。 */
export function htmlToText(html){
 return decode(String(html??'')
  .replace(/<!--[\s\S]*?-->/g,' ').replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi,' ')
  .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi,'\n').replace(/<[^>]+>/g,' '))
  .replace(/[ \t\u00a0]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim()
}
export const htmlTitle=html=>decode((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(String(html??''))?.[1]??'').replace(/<[^>]+>/g,' ')).replace(/\s+/g,' ').trim().slice(0,200)
/** 页面上的链接：[文字, 绝对地址]，去重，只留 http/https。 */
export function htmlLinks(html,base){
 const out=[],seen=new Set()
 for(const m of String(html??'').matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))[^>]*>([\s\S]*?)<\/a>/gi)){
  const text=htmlToText(m[4]).replace(/\n/g,' ').slice(0,120)
  // href 可以带引号，也可以是标准合法的不加引号写法（href=/docs/page）；空值直接跳过。
  const raw=(m[1]??m[2]??m[3]??'').trim()
  if(!raw)continue
  let u
  try{u=new URL(decode(raw),base)}catch{continue}
  if(!['http:','https:'].includes(u.protocol))continue
  u.hash=''
  if(!text||u.href.length>2000||seen.has(u.href)||u.href===base)continue
  seen.add(u.href);out.push([text,u.href])
  if(out.length>=150)break
 }
 return out
}
