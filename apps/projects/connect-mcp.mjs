const offline='Pharness tool bridge is unavailable. Start the assistant from Pharness and try again.'
const token=process.env.PHARNESS_BRIDGE_TOKEN
const rpcError=(code,message)=>Object.assign(Error(message),{rpc:code})

async function request(path,body){
 const signal=AbortSignal.timeout(300000)
 try{
  const url=new URL(process.env.PHARNESS_BRIDGE_URL)
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||!token)
   throw Error(offline)
  const payload=JSON.stringify(body)
  return await new Promise((resolve,reject)=>{
   // 令牌只发送给本机，跳过全局代理。
   const req=post(new URL(path,url),{method:'POST',agent:false,signal,headers:{
    Authorization:'Bearer '+token,'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)
   }},res=>{
    if(res.statusCode!==200){
     res.destroy()
     reject(Error(offline))
     return
    }
    let json=''
    res.setEncoding('utf8').on('data',chunk=>json+=chunk)
    res.on('end',()=>{try{resolve(JSON.parse(json))}catch(e){reject(e)}})
    res.on('error',reject)
   })
   req.on('error',reject)
   req.end(payload)
  })
 }catch{
  throw rpcError(-32603,signal.aborted?'Pharness tool bridge timed out after 5 minutes.':offline)
 }
}

async function dispatch({method,params}){
 switch(method){
  case 'initialize':return {protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'pharness',version:'1.0.0'}}
  case 'ping':return {}
  case 'tools/list':return request('/tools',{})
  case 'tools/call':{
   const name=params?.name,args=params?.arguments??{}
   if(typeof name!=='string'||!name||typeof args!=='object'||Array.isArray(args))
    throw rpcError(-32602,'Invalid tool call')
   const {ok,text}=await request('/call',{name,args})
   return {...(ok?{}:{isError:true}),content:[{type:'text',text}]}
  }
 }
 throw rpcError(-32601,'Method not found')
}

function write(message){
 // 有的客户端按 Unicode 行分隔符断行，先转义再写。
 const line=JSON.stringify({jsonrpc:'2.0',...message}).replace(/[\u2028\u2029]/g,c=>c==='\u2028'?'\\u2028':'\\u2029')
 process.stdout.write((token?line.replaceAll(token,'[redacted]'):line)+'\n')
}
async function answer(line){
 let msg
 try{msg=JSON.parse(line)}catch{return write({id:null,error:{code:-32700,message:'Parse error'}})}
 if(msg?.jsonrpc!=='2.0'||typeof msg.method!=='string')
  return write({id:msg?.id??null,error:{code:-32600,message:'Invalid request'}})
 if(msg.id===undefined)return
 try{write({id:msg.id,result:await dispatch(msg)})}
 catch(e){write({id:msg.id,error:{code:e.rpc||-32603,message:e.rpc?e.message:'Internal error'}})}
}

// JSON 字符串可以包含 Unicode 行分隔符，只按换行拆包。
let rest=''
process.stdin.setEncoding('utf8')
process.stdin.on('data',part=>{
 const lines=(rest+part).split('\n')
 rest=lines.pop()
 for(const line of lines)if(line.trim())answer(line)
})
process.stdin.on('end',()=>process.exit(0))
process.stdin.on('error',()=>process.exit(0))
process.stdout.on('error',()=>process.exit(0))
import {request as post} from 'node:http'

