import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {service} from './service.mjs'
const initial=fileURLToPath(new URL('../../',import.meta.url))
// Backend resources are required at startup, and are never added to the HTTP page whitelist.
for(const name of ['assistants-process.mjs','assistants-acp.mjs','assistants-http.mjs'])readFileSync(new URL('./'+name,import.meta.url))
const api=service(initial,process.env.PHARNESS_TEST_DB||undefined)
// The page set is fixed and small, so read it once. Restart to pick up edits.
const pages=new Map([['/','index.html','text/html'],['/style.css','style.css','text/css'],['/app.js','app.js','text/javascript'],
 ['/knowledge.js','knowledge.js','text/javascript'],['/i18n.js','i18n.js','text/javascript'],['/backend-en.js','backend-en.js','text/javascript'],
 ...[1,2,3,4,5,6].map(n=>['/avatars/bot-'+n+'.svg','avatars/bot-'+n+'.svg','image/svg+xml'])].map(([url,name,type])=>[url,{type:type+'; charset=utf-8',body:readFileSync(new URL('./public/'+name,import.meta.url))}]))
const server=createServer(async(req,res)=>{
 const host='127.0.0.1:'+server.address().port
 res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
 res.setHeader('Cache-Control','no-store')
 res.setHeader('X-Content-Type-Options','nosniff')
 if(req.headers.host!==host){res.writeHead(403).end();return}
 const page=req.method==='GET'&&pages.get(req.url)
 if(page){
   res.setHeader('Content-Type',page.type)
   return res.end(page.body)
 }
 if(req.method!=='POST'||req.url!=='/api'||req.headers.origin!=='http://'+host||req.headers['content-type']!=='application/json'){
   res.writeHead(403).end();return
 }
 res.setHeader('Content-Type','application/json')
 try{
   let body='';req.setEncoding('utf8')
   for await(const part of req){body+=part;if(body.length>8500000)throw Error('请求过大')}
   const msg=JSON.parse(body)
   if(['ask','kbSuggest','kbPoll'].includes(msg.op)||String(msg.op).startsWith('model'))throw Error('调用本机助手请使用桌面版')
   const result=await api.handle(msg)
   res.end(JSON.stringify({result:result??null}))
 }catch(e){res.end(JSON.stringify({error:e.message}))}
})
server.listen(Number(process.env.PORT||0),'127.0.0.1',()=>{
 const url='http://127.0.0.1:'+server.address().port
 console.log(url)
 if(process.argv.includes('--open')){
   const [cmd,args]=process.platform==='win32'?['rundll32.exe',['url.dll,FileProtocolHandler',url]]:process.platform==='darwin'?['open',[url]]:['xdg-open',[url]]
   execFile(cmd,args,{windowsHide:true},e=>{if(e)console.log('Open '+url)})
 }
})
