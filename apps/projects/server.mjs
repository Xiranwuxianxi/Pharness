import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {service} from './service.mjs'
import {TASK_WRITES} from './taskhost.mjs'
const initial=fileURLToPath(new URL('../../',import.meta.url))
// Backend resources are required at startup, and are never added to the HTTP page whitelist.
for(const name of ['assistants-process.mjs','assistants-acp.mjs','assistants-http.mjs','evidence.mjs','vcache.mjs','workbench.mjs'])readFileSync(new URL('./'+name,import.meta.url))
// 浏览器版不跑 Bot 15 秒调度循环，也不跑长期任务的后台调度，避免与桌面版重复执行同一条规则、调用本机助手，或在桌面版没开时自行推进无人值守任务。
const api=service(initial,process.env.PHARNESS_TEST_DB||process.env.PHARNESS_DB||undefined,{botAuto:false,permanentAuto:false,taskAuto:false})
// 会运行 Bot、读写本机目录或修改 Bot 的命令只在桌面版可用；只读的 botState / botDetail / botRuns / botRun 保留。
const DESKTOP_ONLY=new Set([...TASK_WRITES,'commandRun','ask','connectOpen','connectSubmit','connectCancel','connectReopen','botScheduleRun','groupStart','groupTurn','permissionGet','permissionGrant','permissionRevoke','permissionClear','kbSuggest','kbPoll','botCreate','botUpdate','botDelete','botPause','botScheduleAdd','botScheduleUpdate',
 'botScheduleRemove','botRunNow','botTask','botRetry','botRunReview','botMemoryAppend','botMemoryHistory','botMemoryRestore',
 'botCheckNow','botProposalStart','botProposalDismiss','botTick',
 'botItemCreate','botItemUpdate','botItemRun','botItemAnswer','botItemAccept','botItemClose','botItemReopen','botItemPause',
 'botRulesUpdate','botLessonAccept','botLessonDismiss','botWatch','botWatchDismiss',
 'botNotifySave','botNotifyRemove','botNotifyTest','botNotifySend','botTemplatesUpdate','quotaRetry',
 // 长期任务与伙伴：浏览器版只读（permanentList/Get/Due、companionState/Index/Reports）；创建、推进、认领、暂停恢复停止、记账和写入一律走桌面版。
 'permanentCreate','permanentTick','permanentPause','permanentResume','permanentStop','permanentNote','permanentMark','permanentClaim','permanentLease','permanentRelease','permanentReleaseMine','permanentRecover','permanentStep','permanentBlock',
 'companionOpen','companionIndexAdd','companionReport','companionSeen',
 // 授权、备份、外部服务器与连接器：批准命令、导入导出本机数据、写 MCP 配置和保存密钥都只能在桌面版发生。
 'commandDecision','backupExport','backupApply','mcpSave','mcpRemove','mcpRefresh','mcpTest','mcpToggle','connectorInstall',
 'skillMove','skillSnooze','skillsLocal','skillsImport','skillInstall','skillRemove','mcpDisconnect','wbWrite','wbCreate','wbRename','wbDelete','wbExec','debateRun','wtCreate','wtRemove','imWebhookStart','imWebhookStop','imWebhookDrain','imRouteSet','imRouteRemove','imTaskIngest','imTaskApprove','imTaskReject','imTaskRetry','imTaskAck','oauthLogin','oauthCancel','oauthDisconnect','voiceStart','voiceStop','outboundPrepare','outboundSend','browserSnapshot','browserClick','browserFill','browserSelect','browserScroll','tokenReset',
 'dispatchApprove','dispatchDeny','dispatchResume','dispatchRun','crewPlan','crewApprove','crewStop','stopTurn','webDecision','webSignIn','webState','webOpen','webBlank','webWake','webSelect','webClose','webGo','webFrame','webInput','webPick','webDialog','webSelection','webExternal','editsDiff','editsReview','editsApply','editsUndo','editsDiscard','crewRetry','crewDiff','crewMerge','crewUndo','crewDiscard','crewAccept','crewAnswer'])
// The page set is fixed and small, so read it once. Restart to pick up edits.
const pages=new Map([['/','index.html','text/html'],['/style.css','style.css','text/css'],['/workbench-ui.css','workbench-ui.css','text/css'],['/debate-ui.css','debate-ui.css','text/css'],['/ops-ui.css','ops-ui.css','text/css'],['/shell.css','shell.css','text/css'],['/app.js','app.js','text/javascript'],['/workbench-ui.js','workbench-ui.js','text/javascript'],['/debate-ui.js','debate-ui.js','text/javascript'],['/ops-ui.js','ops-ui.js','text/javascript'],['/slash-ui.js','slash-ui.js','text/javascript'],['/reply.js','reply.js','text/javascript'],['/skill-hub.js','skill-hub.js','text/javascript'],['/connect-ui.js','connect-ui.js','text/javascript'],['/web-ui.js','web-ui.js','text/javascript'],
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
   if(DESKTOP_ONLY.has(msg.op)||String(msg.op).startsWith('model'))throw Error('调用本机助手请使用桌面版')
   const result=await api.handle(msg)
   res.end('{"result":'+api.resultText(result??null)+'}')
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
