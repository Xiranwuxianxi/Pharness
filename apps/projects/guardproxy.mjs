// 本机守卫代理：给外部启动的浏览器用（例如 agent-browser）。
// 浏览器发出的每个请求（导航、跳转、子资源）都先到这里；目标不是公开地址就拒绝，
// 放行时固定连到检查过的那个 IP。浏览器自己不做地址判断，所以每一跳都拦得住。
// 只监听 127.0.0.1，并且要求口令，其他程序连不上也用不了。
import {randomBytes} from 'node:crypto'
import {lookup} from 'node:dns/promises'
import http from 'node:http'
import net,{isIP} from 'node:net'
import {innerAddress} from './browser.mjs'

const INNER_NAME=/(^|\.)(localhost|local|internal|lan|home|test|invalid|onion)$/
/** 守卫自己的探测页：浏览器若绕过代理直接连到本机，就会读到这行字，调用方据此判定守卫失效。 */
export const MARKER='PHARNESS_GUARD_PROBE'
/** 目标主机是否公开：返回可以连接的地址 {address,family}，不公开或查不到就返回 null。 */
export async function publicTarget(host,{resolve=lookup}={}){
  host=String(host??'').replace(/^\[|\]$/g,'').toLowerCase()
  if(!host)return null
  if(isIP(host))return innerAddress(host)?null:{address:host,family:isIP(host)}
  if(!host.includes('.')||INNER_NAME.test(host))return null
  let list
  try{list=await resolve(host,{all:true})}catch{return null}
  // 只要有一个地址落在本机或内网，就整体拒绝。
  if(!list?.length||list.some(x=>innerAddress(x.address)))return null
  return {address:list[0].address,family:isIP(list[0].address)}
}

/**
 * 启动守卫代理。upstream 给了地址时，先检查目标，再把连接交给上游代理（用户需要代理才能出门时用）。
 * 返回 {listen, close, url, blocked}：listen() 解析出端口，url() 是带口令的代理地址，blocked 是被拒绝的次数。
 */
export function createGuard({resolve=lookup,connect=net.connect,upstream=null,onBlocked=()=>{}}={}){
  const token=randomBytes(18).toString('hex'),want='Basic '+Buffer.from('pharness:'+token).toString('base64')
  let blocked=0,port=0
  const refuse=(host,why)=>{blocked++;try{onBlocked({host:String(host).slice(0,200),why})}catch{}}
  const authed=req=>req.headers['proxy-authorization']===want
  const deny=(res,code,text)=>{res.writeHead(code,{'Content-Type':'text/plain','Connection':'close'});res.end(text)}
  const server=http.createServer((req,res)=>{
    if(req.url.startsWith('/__pharness/probe')){res.writeHead(200,{'Content-Type':'text/plain','Connection':'close'});return res.end(MARKER)}
    if(!authed(req)){res.writeHead(407,{'Proxy-Authenticate':'Basic realm="pharness"','Connection':'close'});return res.end()}
    let u
    try{u=new URL(req.url)}catch{return deny(res,400,'bad request')}
    if(u.protocol!=='http:')return deny(res,400,'only http')
    publicTarget(u.hostname,{resolve}).then(pin=>{
     if(!pin){refuse(u.hostname,'not public');return deny(res,403,'refused')}
     const up=upstream
      ?http.request({host:up.hostname,port:up.port,method:req.method,path:req.url,headers:{...req.headers,host:u.host}})
      :http.request({host:pin.address,family:pin.family,port:u.port||80,method:req.method,path:u.pathname+u.search,headers:{...req.headers,host:u.host,connection:'close'}})
     up.on('response',r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)})
     up.on('error',()=>deny(res,502,'upstream failed'))
     req.on('error',()=>up.destroy())
     req.pipe(up)
    }).catch(()=>deny(res,502,'failed'))
  })
  server.on('connect',(req,client,head)=>{
   const reply=(code,text)=>{try{client.write('HTTP/1.1 '+code+' '+text+'\r\nConnection: close\r\n\r\n')}catch{}client.end()}
   if(!authed(req))return reply(407,'Proxy Authentication Required')
   let u
   try{u=new URL('http://'+req.url)}catch{return reply(400,'Bad Request')}
   const host=u.hostname.replace(/^\[|\]$/g,''),port=Number(u.port)||443
   if(!/^\d{1,5}$/.test(String(port))||port<1||port>65535)return reply(400,'Bad Request')
   publicTarget(host,{resolve}).then(pin=>{
    if(!pin){refuse(host,'not public');return reply(403,'Forbidden')}
    const open=()=>{
     const up=connect(port,pin.address,()=>{
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if(head?.length)up.write(head)
      up.pipe(client);client.pipe(up)
     })
     up.on('error',()=>client.end());client.on('error',()=>up.end())
    }
    if(!upstream)return open()
    // 上游代理：先由它连到目标，再把隧道接过来。
    const up=connect(Number(upstream.port)||8080,upstream.hostname,()=>{
     up.write('CONNECT '+host+':'+port+' HTTP/1.1\r\nHost: '+host+':'+port+'\r\n'+(upstream.auth?'Proxy-Authorization: Basic '+upstream.auth+'\r\n':'')+'\r\n')
     let buf=''
     const onData=d=>{
      buf+=d.toString('latin1')
      const i=buf.indexOf('\r\n\r\n')
      if(i<0)return
      up.off('data',onData)
      if(!/^HTTP\/1\.[01] 2\d\d/.test(buf)){refuse(host,'upstream refused');return reply(502,'Bad Gateway')}
      const rest=Buffer.from(buf.slice(i+4),'latin1')
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if(rest.length)client.write(rest)
      if(head?.length)up.write(head)
      up.pipe(client);client.pipe(up)
     }
     up.on('data',onData)
    })
    up.on('error',()=>client.end());client.on('error',()=>up.end())
   }).catch(()=>reply(502,'Bad Gateway'))
  })
  server.on('clientError',(_,socket)=>{try{socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')}catch{}})
  return {
   server,
   get blocked(){return blocked},
   listen:()=>new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',()=>{port=server.address().port;yes(port)})}),
   url:()=>'http://pharness:'+token+'@127.0.0.1:'+port,
   close:()=>new Promise(yes=>{if(!server.listening)return yes();server.closeAllConnections?.();server.close(()=>yes())}),
  }
}

/** 读出上游代理地址（PHARNESS_GUARD_UPSTREAM），没有就返回 null。 */
export function upstreamFrom(env=process.env){
  const raw=String(env.PHARNESS_GUARD_UPSTREAM??'').trim()
  if(!raw)return null
  let u
  try{u=new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)?raw:'http://'+raw)}catch{return null}
  if(!['http:','https:'].includes(u.protocol)||!u.hostname)return null
  return {hostname:u.hostname,port:Number(u.port)||(u.protocol==='https:'?443:80),auth:u.username?Buffer.from(decodeURIComponent(u.username)+':'+decodeURIComponent(u.password)).toString('base64'):''}
}
