// 随包自带的小服务：企业微信群机器人、钉钉群机器人、HubSpot，以及本机 OpenViking 的转接。
// 密钥只从环境变量来，去处写死成官方地址；出错的话里不带地址，因为机器人地址本身就含密钥。
import {createHmac} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'

const MAX_REPLY=2_000_000
const str=(description,extra={})=>({type:'string',description,...extra})
const tool=(name,description,properties,required,readOnlyHint)=>({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint,destructiveHint:false,openWorldHint:true}})
const SEND=tool('send_message','Send one real message to the group this robot belongs to. It cannot read the chat. If delivery is uncertain, ask the user before sending again.',
 {content:str('Message body'),format:{type:'string',enum:['text','markdown'],default:'text'},title:str('Title shown in the DingTalk notification for markdown messages')},['content'],false)
const COMPANIES=tool('list_companies','Read one page of HubSpot companies. Pass next_after as after to get the next page.',{limit:{type:'integer',minimum:1,maximum:100,default:20},after:str('Cursor from the previous page')},[],true)
const CONTACTS=tool('search_contacts','Search HubSpot contacts by name, email, phone or company.',{query:str('Words to look for'),limit:{type:'integer',minimum:1,maximum:100,default:20}},['query'],true)
const ADD_CONTACT=tool('create_contact','Create one real HubSpot contact. Search first to avoid duplicates.',Object.fromEntries(['email','firstname','lastname','phone','company','jobtitle'].map(k=>[k,str(k)])),['email'],false)

const fail=message=>Object.assign(Error(message),{safe:true})
const bytes=s=>Buffer.byteLength(s,'utf8')

export function createServiceTools(provider,{env=process.env,fetch:go=fetch,now=Date.now}={}){
 const need=k=>{const v=String(env[k]??'').trim();if(!v)throw fail(k+' is not set.');return v}
 async function request(url,init={}){
  let res
  try{res=await go(url,{redirect:'error',signal:AbortSignal.timeout(20000),...init})}
  catch{throw fail('Network request failed. If this was a send or create, it may still have gone through; check before trying again.')}
  if(!res.ok){await res.body?.cancel?.().catch?.(()=>{});throw fail('The service answered HTTP '+res.status+'. Check the key and its permissions.')}
  const text=await res.text()
  if(text.length>MAX_REPLY)throw fail('The reply is too large.')
  try{return JSON.parse(text)}catch{throw fail('The service returned an unreadable reply.')}
 }
 const post=(url,body,headers={})=>request(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)})
 async function send({content,format='text',title='Notification'}){
  const text=String(content??''),markdown=format==='markdown',ding=provider==='dingtalk-bot'
  const limit=markdown&&!ding?4096:2048
  if(!text.trim()||bytes(text)>limit)throw fail('The message must be 1 to '+limit+' bytes; split longer text.')
  let url,body
  if(ding){
   const secret=need('DINGTALK_SECRET'),at=String(now())
   const sign=createHmac('sha256',secret).update(at+'\n'+secret).digest('base64')
   url='https://oapi.dingtalk.com/robot/send?'+new URLSearchParams({access_token:need('DINGTALK_TOKEN'),timestamp:at,sign})
   body=markdown?{msgtype:'markdown',markdown:{title:String(title).slice(0,100)||'Notification',text}}:{msgtype:'text',text:{content:text}}
  }else{
   url='https://qyapi.weixin.qq.com/cgi-bin/webhook/send?'+new URLSearchParams({key:need('WECOM_KEY')})
   body=markdown?{msgtype:'markdown',markdown:{content:text}}:{msgtype:'text',text:{content:text}}
  }
  const r=await post(url,body)
  if(r?.errcode!==0)throw fail('The robot refused the message (code '+(Number.isInteger(r?.errcode)?r.errcode:'unknown')+'). Check the key and the robot\'s security settings.')
  return {sent:true}
 }
 const hub=(path,init={})=>request('https://api.hubapi.com'+path,{...init,headers:{'content-type':'application/json',authorization:'Bearer '+need('HUBSPOT_TOKEN')}})
 const size=n=>Math.min(100,Math.max(1,Math.trunc(Number(n))||20))
 const calls={
  send_message:send,
  list_companies:async({limit,after})=>{
   const q=new URLSearchParams({limit:String(size(limit)),properties:'name,domain,industry,phone,city,country',archived:'false',...(after?{after:String(after).slice(0,512)}:{})})
   const r=await hub('/crm/v3/objects/companies?'+q)
   return {companies:r.results??[],next_after:r.paging?.next?.after??null}
  },
  search_contacts:async({query,limit})=>{
   const r=await hub('/crm/v3/objects/contacts/search',{method:'POST',body:JSON.stringify({query:String(query??'').slice(0,200),limit:size(limit),properties:['email','firstname','lastname','phone','company','jobtitle']})})
   return {total:r.total??0,contacts:r.results??[]}
  },
  create_contact:async args=>{
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(args.email??'')))throw fail('A valid email is required.')
   const properties=Object.fromEntries(Object.entries(args).filter(([,v])=>String(v??'').trim()).map(([k,v])=>[k,String(v).slice(0,1000)]))
   const r=await hub('/crm/v3/objects/contacts',{method:'POST',body:JSON.stringify({properties})})
   if(!r.id)throw fail('HubSpot did not confirm the new contact.')
   return {id:r.id}
  }
 }
 const TOOLS={'wecom-bot':[SEND],'dingtalk-bot':[SEND],hubspot:[COMPANIES,CONTACTS,ADD_CONTACT]}
 const tools=TOOLS[provider]
 if(!tools)throw fail('Unknown service.')
 return {tools,async call(name,args){
  const t=tools.find(x=>x.name===name)
  if(!t)throw fail('Unknown tool.')
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(t.inputSchema.properties,k))||t.inputSchema.required.some(k=>args[k]===undefined))throw fail('The arguments do not match this tool.')
  return calls[name](args)
 }}
}

/** OpenViking 在本机以明文 http 提供服务；目录只收 https，所以由这里原样转接，去处只能是本机。 */
export function createOpenViking({env=process.env,fetch:go=fetch,url='http://127.0.0.1:1933/mcp'}={}){
 let session='',version=''
 return async function relay(message){
  const key=String(env.OPENVIKING_KEY??'').trim()
  let res
  try{res=await go(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),body:JSON.stringify(message),
   headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...(key?{authorization:'Bearer '+key}:{}),...(session?{'mcp-session-id':session}:{}),...(version?{'mcp-protocol-version':version}:{})}})}
  catch{throw fail('OpenViking is not running on this computer (port 1933).')}
  session=res.headers.get('mcp-session-id')||session
  if(message.id===undefined){await res.body?.cancel?.().catch?.(()=>{});return null}
  if(!res.ok)throw fail(res.status===401||res.status===403?'OpenViking refused the key.':'OpenViking answered HTTP '+res.status+'.')
  const text=await res.text()
  if(text.length>MAX_REPLY)throw fail('The reply is too large.')
  const all=/event-stream/.test(res.headers.get('content-type')??'')
   ?text.split(/\r?\n\r?\n/).map(b=>b.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('\n')).filter(Boolean):[text]
  for(const part of all){let v;try{v=JSON.parse(part)}catch{continue}if(v?.id===message.id){if(message.method==='initialize')version=v.result?.protocolVersion??'';return v}}
  throw fail('OpenViking returned an unreadable reply.')
 }
}

export function runServiceMcp(provider,{input=process.stdin,output=process.stdout,...options}={}){
 const write=m=>output.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n')
 const relay=provider==='openviking'?createOpenViking(options):null,service=relay?null:createServiceTools(provider,options)
 const said=e=>e?.safe?e.message:'The request failed.'
 async function answer(line){
  let m
  try{m=JSON.parse(line)}catch{return write({id:null,error:{code:-32700,message:'Parse error.'}})}
  if(!m||typeof m!=='object'||typeof m.method!=='string')return write({id:null,error:{code:-32600,message:'Invalid request.'}})
  if(relay){
   try{const r=await relay(m);if(r)output.write(JSON.stringify(r)+'\n')}
   catch(e){if(m.id!==undefined)write({id:m.id,error:{code:-32000,message:said(e)}})}
   return
  }
  if(m.id===undefined)return
  if(m.method==='initialize')return write({id:m.id,result:{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'pharness-'+provider,version:'1.0.0'}}})
  if(m.method==='ping')return write({id:m.id,result:{}})
  if(m.method==='tools/list')return write({id:m.id,result:{tools:service.tools}})
  if(m.method!=='tools/call')return write({id:m.id,error:{code:-32601,message:'Method not found.'}})
  try{write({id:m.id,result:{content:[{type:'text',text:JSON.stringify(await service.call(m.params?.name,m.params?.arguments??{}))}]}})}
  catch(e){write({id:m.id,result:{isError:true,content:[{type:'text',text:said(e)}]}})}
 }
 let rest='',queue=Promise.resolve()
 const take=line=>{if(line.trim())queue=queue.then(()=>answer(line)).catch(()=>{})}
 input.setEncoding('utf8')
 input.on('data',part=>{const lines=(rest+part).split('\n');rest=lines.pop();lines.forEach(take)})
 return new Promise(done=>input.on('end',()=>{take(rest);queue.then(done)}))
}

if(import.meta.main??(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href))
 runServiceMcp(process.argv[2]).then(()=>process.stdout.write('',()=>process.exit(0)))
