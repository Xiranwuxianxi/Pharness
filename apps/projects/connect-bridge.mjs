import {randomBytes, timingSafeEqual} from 'node:crypto'
import {createServer} from 'node:http'

const host='127.0.0.1'
const maxRequest=1024*1024
const maxText=200*1024

function reply(res,status,body){
 if(res.destroyed||res.writableEnded)return
 res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
 res.end(JSON.stringify(body))
}
const fail=(res,status,error)=>reply(res,status,{error})
function limitText(text){
 const bytes=Buffer.from(text)
 return bytes.length<=maxText?text:new TextDecoder().decode(bytes.subarray(0,maxText),{stream:true})
}

export function createConnectBridge({list,call,now=Date.now}){
 let current,closed=false

 async function handle({server,sessions},req,res){
  const controller=new AbortController()
  const abort=()=>controller.abort()
  res.once('close',abort)
  let session
  try{
   res.setHeader('Date',new Date(now()).toUTCString())
   if(req.headers.origin!==undefined||req.headers.host!==host+':'+server.address()?.port||req.headersDistinct.host?.length!==1)
    return fail(res,403,'Forbidden')

   const match=/^Bearer ([a-f0-9]{64})$/i.exec(req.headers.authorization||'')
   if(match){
    const supplied=Buffer.from(match[1],'ascii')
    for(const entry of sessions.values()){
     if(timingSafeEqual(supplied,entry.secret))session=entry
    }
   }
   if(!session)return fail(res,401,'Unauthorized')
   if(req.method!=='POST')return fail(res,405,'Method not allowed')
   if(req.url!=='/tools'&&req.url!=='/call')return fail(res,404,'Not found')
   if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')
    return fail(res,415,'Expected application/json')

   session.calls.add(controller)
   controller.signal.addEventListener('abort',()=>fail(res,401,'Unauthorized'),{once:true})
   const tooLarge=()=>{
    res.setHeader('Connection','close')
    req.resume()
    return fail(res,413,'Request too large')
   }
   if(Number(req.headers['content-length'])>maxRequest)return tooLarge()
   const chunks=[]
   let size=0
   for await(const chunk of req.iterator({destroyOnReturn:false})){
    size+=chunk.length
    if(size>maxRequest)return tooLarge()
    chunks.push(chunk)
   }
   if(controller.signal.aborted)return
   let body
   try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}
   catch{return fail(res,400,'Invalid JSON')}

   if(req.url==='/tools'){
    const tools=await list(session.scope)
    if(!controller.signal.aborted){
     const json=JSON.stringify({tools})
     if(Buffer.byteLength(json)>maxText)return fail(res,500,'Tool list too large')
     res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
     res.end(json)
    }
    return
   }
   if(typeof body?.name!=='string'||!body.name||!body.args||typeof body.args!=='object'||Array.isArray(body.args))
    return fail(res,400,'Invalid tool call')
   const {ok,text}=await call(session.scope,body.name,body.args,{signal:controller.signal})
   if(!controller.signal.aborted)reply(res,200,{ok:ok===true,text:limitText(text)})
  }catch{
   if(!controller.signal.aborted)fail(res,500,'Bridge request failed')
  }finally{
   session?.calls.delete(controller)
   res.removeListener('close',abort)
  }
 }

 function start(){
  const state={sessions:new Map()}
  state.server=createServer((req,res)=>handle(state,req,res))
  state.ready=new Promise((resolve,reject)=>{
   state.server.once('error',reject)
   state.server.listen(0,host,()=>resolve('http://'+host+':'+state.server.address().port))
  })
  return state
 }

 function stop(state){
  current=undefined
  const shutdown=()=>new Promise(resolve=>{
   state.server.close(()=>resolve())
   state.server.closeAllConnections()
  })
  return state.server.listening?shutdown():state.ready.then(shutdown,()=>{})
 }

 function release(token){
  const state=current,session=state?.sessions.get(token)
  if(!session)return
  state.sessions.delete(token)
  for(const controller of session.calls)controller.abort()
  if(!state.sessions.size)return stop(state)
 }

 return {
  async open(scope){
   if(closed)throw Error('Bridge is closed')
   const state=current??=start()
   const token=randomBytes(32).toString('hex')
   state.sessions.set(token,{scope,secret:Buffer.from(token,'ascii'),calls:new Set()})
   try{
    const url=await state.ready
    if(!state.sessions.has(token))throw Error('Bridge is closed')
    return {url,token}
   }catch(e){
    release(token)
    throw e
   }
  },
  release,
  async close(){
   closed=true
   if(current)await Promise.all([...current.sessions.keys()].map(release))
  }
 }
}
