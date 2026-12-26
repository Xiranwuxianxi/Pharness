import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {request} from 'node:http'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

test('The browser server keeps its pages, headers and request checks',async t=>{
 const child=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],
   {env:{...process.env,PORT:'0',PHARNESS_TEST_DB:':memory:'},stdio:['ignore','pipe','inherit']})
 t.after(()=>child.kill())
 const [first]=await once(child.stdout,'data'),origin=String(first).trim(),host=new URL(origin).host
 const send=(method,path,headers={},body)=>new Promise((done,fail)=>{
   const req=request(origin,{method,path,headers},async res=>{
     const parts=[];for await(const part of res)parts.push(part)
     done({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)})
   })
   req.on('error',fail);req.end(body)
 })
 for(const [path,name,type] of [['/','index.html','text/html'],['/style.css','style.css','text/css'],['/app.js','app.js','text/javascript'],['/knowledge.js','knowledge.js','text/javascript'],['/i18n.js','i18n.js','text/javascript'],['/backend-en.js','backend-en.js','text/javascript'],...[1,2,3,4,5,6].map(n=>['/avatars/bot-'+n+'.svg','avatars/bot-'+n+'.svg','image/svg+xml'])]){
   const page=await send('GET',path)
   assert.equal(page.status,200)
   assert.equal(page.headers['content-type'],type+'; charset=utf-8')
   assert.match(page.headers['content-security-policy'],/default-src 'self'.*frame-ancestors 'none'/)
   assert.equal(page.headers['cache-control'],'no-store')
   assert.equal(page.headers['x-content-type-options'],'nosniff')
   assert.deepEqual(page.body,readFileSync(new URL('./public/'+name,import.meta.url)))
 }
 for(const path of ['/index.html','/../server.mjs','/constructor','/app.js?x=1','/avatars/bot-7.svg','/avatars/../server.mjs'])assert.equal((await send('GET',path)).status,403,path)
 assert.equal((await send('GET','/',{host:'example.org'})).status,403)
 const good={origin,host,'content-type':'application/json'},state='{"op":"state"}'
 assert.ok(JSON.parse((await send('POST','/api',good,state)).body).result.projects.length)
 for(const bad of [{origin:'http://example.org'},{'content-type':'text/plain'},{host:'example.org'}])
   assert.equal((await send('POST','/api',{...good,...bad},state)).status,403)
 for(const op of ['ask','kbSuggest','kbPoll','modelInfo','modelConnect'])
   assert.equal(JSON.parse((await send('POST','/api',good,JSON.stringify({op}))).body).error,'调用本机助手请使用桌面版')
})
