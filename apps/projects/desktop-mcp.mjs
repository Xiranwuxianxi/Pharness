import {readFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {storagePath} from './store.mjs'

// Pharness 桌面操控的 MCP 服务：标准输入输出上的行分隔 JSON-RPC 2.0。
// 本进程不接触桌面，只把工具调用转给桌面版 Pharness；授权、风险判断与脱敏都在那边完成。
const ipcFile=process.env.PHARNESS_IPC_FILE||join(dirname(storagePath()),'desktop','ipc.json')
const OFFLINE='桌面服务未运行，请从桌面版 Pharness 启动'
const NOTE='只在已授权的 Pharness 对话中可用；返回的是本机处理后的信息。所有动作在后台对目标窗口生效，不移动用户的鼠标键盘、不切换前台焦点。'
const GUARDED=NOTE+'操作可能被本地安全策略拦截。操作在后台对目标窗口生效，不移动用户的鼠标键盘、不切换前台窗口；目标程序不支持后台输入时会报错。'

const windowId={type:['integer','string'],description:'窗口编号，来自 list_windows。操作类工具不填时使用 focus_window 选定的窗口或最近读取界面树的窗口'}
const ref={type:'string',description:'控件编号，来自最近一次 get_ui_tree'}
const x={type:'number',description:'屏幕横坐标（物理像素，与界面树中的 x 相同）'}
const y={type:'number',description:'屏幕纵坐标（物理像素，与界面树中的 y 相同）'}
const tool=(name,op,description,properties={},required=[])=>({op,spec:{name,description,inputSchema:{type:'object',properties,required,additionalProperties:false}}})
const tools=new Map([
 tool('desktop_status','status','查看当前对话的桌面权限与本机能力。'+NOTE),
 tool('list_windows','listWindows','列出可见窗口的编号、标题、程序名与位置。'+NOTE),
 tool('get_ui_tree','getTree','读取窗口的控件结构。密码框内容始终为空，证件、卡号、手机号、邮箱和本地资料夹内容已掩码。'+NOTE,
   {windowId,maxDepth:{type:'integer',minimum:1,maximum:6,description:'最大深度，默认 6'},maxNodes:{type:'integer',minimum:1,maximum:200,description:'最多节点数，默认 200'}},['windowId']),
 tool('screenshot','screenshot','截取窗口画面，不填窗口则截取 focus_window 选定的窗口，没有选定时截取用户当前窗口。返回的截图已在本机把密码框、证件/卡号/手机号/邮箱、本地资料夹值和输入框等敏感区域不可逆涂黑（不是马赛克）；原图只留本地；若无法定位敏感区域则不返回图像。'+NOTE,{windowId}),
 tool('profile_fields','profileList','列出用户本地资料夹的字段名，只返回字段名，不返回值。字段可在 type_text 中以 {{字段名}} 使用。'+NOTE),
 tool('focus_window','focus','选定后续操作的目标窗口。只在本对话内记录，不会把窗口切到前台。'+GUARDED,{windowId},['windowId']),
 tool('click','click','点击控件或坐标。优先使用 windowId 加 ref，支持的程序更多；没有合适控件时再用 x、y。'+GUARDED,{windowId,ref,x,y}),
 tool('type_text','type','输入文字。指定 ref 时写入该控件并替换原内容，否则输入到目标窗口内的焦点控件。text 可用 {{字段名}} 占位符，由本机资料夹在本地替换，真实值不会经过模型。密码框始终禁止输入。'+GUARDED,
   {windowId,ref,text:{type:'string',minLength:1,maxLength:10000,description:'要输入的文字，可包含 {{字段名}} 占位符'}},['text']),
 tool('press_key','key','向目标窗口发送按键或组合键。'+GUARDED,
   {windowId,key:{type:'string',description:'字母、数字、enter、tab、esc、backspace、delete、space、up、down、left、right、home、end、pageup、pagedown 或 f1 至 f12'},
    modifiers:{type:'array',items:{type:'string',enum:['ctrl','alt','shift','cmd']},description:'修饰键'}},['key']),
 tool('scroll','scroll','在目标窗口内滚动，不填坐标则在窗口中心。'+GUARDED,
   {windowId,direction:{type:'string',enum:['up','down','left','right']},amount:{type:'integer',minimum:1,maximum:100,description:'滚动格数'},x,y},['direction','amount']),
 tool('stop_desktop','stop','立即停止全部桌面操控。停止后只能由用户在 Pharness 中恢复。')
].map(t=>[t.spec.name,t]))

async function invoke(op,args){
 let ipc
 try{ipc=JSON.parse(readFileSync(ipcFile,'utf8'))}catch{throw Error(OFFLINE)}
 const chat=process.env.PHARNESS_CHAT
 if(!chat)throw Error('缺少对话编号，请从 Pharness 对话中启动助手')
 let response
 try{
   // 时限要长于用户确认的 60 秒加上动作本身的时间。
   response=await fetch('http://127.0.0.1:'+Number(ipc.port)+'/desktop',{method:'POST',signal:AbortSignal.timeout(180000),
     headers:{Authorization:'Bearer '+ipc.token,'Content-Type':'application/json','X-Pharness-Chat':chat},body:JSON.stringify({op,args})})
 }catch(e){throw Error(e?.name==='TimeoutError'?'等待桌面服务超时':OFFLINE)}
 let body
 try{body=await response.json()}catch{throw Error('桌面服务返回了无效内容')}
 if(body?.error)throw Error(body.error)
 return body?.result??null
}
async function callTool(op,args){
 try{
   const result=await invoke(op,args)
   if(!result?.image)return {content:[{type:'text',text:JSON.stringify(result)}]}
   const {image,...meta}=result
   return {content:[{type:'text',text:JSON.stringify(meta)},{type:'image',data:image.data,mimeType:'image/png'}]}
 }catch(e){return {isError:true,content:[{type:'text',text:e.message}]}}
}

const rpcError=(code,message)=>Object.assign(Error(message),{rpc:code})
async function dispatch({method,params}){
 switch(method){
   case 'initialize':return {protocolVersion:typeof params?.protocolVersion==='string'?params.protocolVersion:'2024-11-05',
     capabilities:{tools:{}},serverInfo:{name:'pharness-desktop',version:'0.11.0'}}
   case 'ping':return {}
   case 'tools/list':return {tools:[...tools.values()].map(t=>t.spec)}
   case 'tools/call':{
     const found=tools.get(params?.name)
     if(!found)throw rpcError(-32602,'未知工具')
     return callTool(found.op,params.arguments??{})
   }
 }
 throw rpcError(-32601,'不支持的方法')
}
const write=message=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n')
async function answer(line){
 let msg
 try{msg=JSON.parse(line)}catch{return write({id:null,error:{code:-32700,message:'无法解析请求'}})}
 if(!msg||typeof msg!=='object'||Array.isArray(msg)||typeof msg.method!=='string'){
   // 没有 method 的可能是对方的回复，不需要处理。
   if(!msg||typeof msg!=='object'||Array.isArray(msg)||!('result' in msg||'error' in msg))write({id:msg?.id??null,error:{code:-32600,message:'请求格式无效'}})
   return
 }
 // 没有 id 的是通知，不回复也不执行。
 if(msg.id===undefined)return
 try{write({id:msg.id,result:await dispatch(msg)})}
 catch(e){write({id:msg.id,error:{code:e.rpc||-32603,message:e.rpc?e.message:'内部错误'}})}
}
// 只按换行切分：readline 还会在 U+2028 处断开，而它可以原样出现在 JSON 字符串里。
let rest=''
process.stdin.setEncoding('utf8')
process.stdin.on('data',part=>{
 const lines=(rest+part).split('\n')
 rest=lines.pop()
 for(const line of lines)if(line.trim())answer(line)
})
process.stdin.on('end',()=>{if(rest.trim())answer(rest)})
process.stdout.on('error',()=>process.exit(0))
