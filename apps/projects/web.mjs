// 网页版：页面和桌面版是同一份，请求交给同一个后台，能做的事也一样。
// 只在本机提供。页面本身公开，动数据必须先登录：打开链接里带一枚一次性口令，页面自己拿它换登录，用户不用输。
// 登录凭据存在页面自己的存储里、随请求头发送，不用 Cookie：Cookie 会被同一台机器上其他端口的网页服务收到。
import {createHash,randomBytes} from 'node:crypto'
import {readFileSync,renameSync,writeFileSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

const TICKET_MS=2*60_000,SESSION_MS=30*86400_000,DAY=86400_000,MAX_SESSIONS=20,MAX_BODY=8_500_000
const TYPES={html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml'}
export const PAGES=Object.freeze(['index.html','style.css','workbench-ui.css','debate-ui.css','ops-ui.css','shell.css','app.js','workbench-ui.js','debate-ui.js','ops-ui.js','slash-ui.js','reply.js','skill-hub.js','connect-ui.js','web-ui.js','providers.js','brand-icons.js','icons.js','knowledge.js','i18n.js','backend-en.js',
 ...[1,2,3,4,5,6].map(n=>'avatars/bot-'+n+'.svg')])
const ROUTES=new Map(PAGES.map(name=>[name==='index.html'?'/':'/'+name,name]))
const hash=v=>createHash('sha256').update(String(v)).digest('base64url')
const token=()=>randomBytes(32).toString('base64url')
const flat=e=>Object.assign(Error(e),{safe:true})

/** run(msg) 执行一次请求并返回结果的 JSON 文本；explain(e) 把错误变成可以给用户看的 {error,...}。 */
export function createWeb({dir,run,explain,now=Date.now}){
 const file=join(dir,'web.json'),tickets=new Map(),sessions=new Map()
 // old：以前用过的地址。端口换过之后，早先打开的页面和收藏还找得到这里。
 let port=null,old=[],used=0
 try{
  const saved=JSON.parse(readFileSync(file,'utf8'))
  if(Number.isSafeInteger(saved.port))port=saved.port
  if(Array.isArray(saved.old))old=saved.old.filter(Number.isSafeInteger).slice(0,2)
  for(const [k,at] of Object.entries(saved.sessions??{}))if(Number.isFinite(at)&&now()-at<SESSION_MS)sessions.set(k,at)
 }catch{}
 // 磁盘上只有凭据的摘要，拿到这个文件也登录不了。
 const save=()=>{try{const temp=file+'.'+process.pid+'.tmp';writeFileSync(temp,JSON.stringify({port,old,sessions:Object.fromEntries(sessions)}),{mode:0o600});renameSync(temp,file)}catch{}}
 function link(){
  for(const [k,until] of tickets)if(until<now())tickets.delete(k)
  const k=token();tickets.set(hash(k),now()+TICKET_MS)
  return 'http://127.0.0.1:'+port+'/#k='+k
 }
 function login(ticket){
  const k=hash(ticket),until=tickets.get(k);tickets.delete(k)
  if(!until||until<now())throw flat('这个打开链接已经用过或过期了')
  const t=token();sessions.set(hash(t),now())
  for(const [old] of [...sessions].sort((a,b)=>b[1]-a[1]).slice(MAX_SESSIONS))sessions.delete(old)
  save();return t
 }
 function known(header){
  const k=hash(String(header??'').replace(/^Bearer /,'')),at=sessions.get(k)
  if(!at)return false
  if(now()-at>SESSION_MS){sessions.delete(k);save();return false}
  if(now()-at>DAY){sessions.set(k,now());save()}
  return true
 }
 async function handle(req,res){
  const at=req.socket?.localPort??port,host='127.0.0.1:'+at,deny=()=>{req.resume();res.writeHead(403).end()}
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer')
  // 手敲 localhost 的转到固定地址，登录才认得出来。
  if(req.method==='GET'&&req.url==='/'&&req.headers.host==='localhost:'+at)return void res.writeHead(302,{Location:'http://'+host+'/'}).end()
  if(req.headers.host!==host)return deny()
  const page=req.method==='GET'&&ROUTES.get(req.url)
  if(page){
   try{const body=await readFile(new URL('./public/'+page,import.meta.url));res.setHeader('Content-Type',TYPES[page.split('.').pop()]+'; charset=utf-8');res.end(body)}
   catch{res.writeHead(404).end()}
   return
  }
  // 别的网站的网页发不出带这个 Origin 的请求。
  if(req.method!=='POST'||!['/api','/login'].includes(req.url)||req.headers.origin!=='http://'+host||req.headers['content-type']!=='application/json')return deny()
  res.setHeader('Content-Type','application/json')
  if(req.url==='/api'&&!known(req.headers.authorization)){req.resume();return void res.writeHead(401).end(JSON.stringify({error:'请从应用里或用 pharness web 打开网页版',code:'web_login'}))}
  used=now()
  // 等模型或测试可能超过几分钟：定期送一个空白，避免浏览器当成断线。
  let body='';const alive=setInterval(()=>res.write(' '),20000);alive.unref?.()
  try{
   req.setEncoding('utf8');for await(const part of req){body+=part;if(body.length>MAX_BODY)throw flat('请求过大')}
   let msg;try{msg=JSON.parse(body)}catch{throw flat('请求格式无效')}
   if(req.url==='/login')res.end(JSON.stringify({result:login(msg?.ticket)}))
   else{if(typeof msg?.op!=='string')throw flat('请求格式无效');res.end('{"result":'+await run(msg)+'}')}
  }catch(e){res.end(JSON.stringify(explain(e)))}
  finally{clearInterval(alive)}
 }
 return {handle,link,get ports(){return [port,...old].filter(Boolean)},usedAt:()=>used,listening(p){if(p===port)return;old=[port,...old].filter(x=>x&&x!==p).slice(0,2);port=p;save()}}
}
