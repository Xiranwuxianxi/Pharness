// 无界面真实冒烟：在当前系统和芯片上，用真正的命令行进程和后台服务走完
// 连接本机模型 → 建项目 → 后台任务 → 客户端离开 → 查进度 → 采用 → 撤销 → 停止。
// 模型是本机的假服务，不联网、不消耗额度；文件、进程、数据库都是真的。
// 用法：node scripts/headless-smoke.mjs [--json] [--app <装好的资源目录>]
// 带 --app 时测的是安装包里的代码；用包里自带的 Node 来跑这个脚本，就连运行时一起测了。
import {spawn} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'

const at=process.argv.indexOf('--app'),APP=at>0?resolve(process.argv[at+1]):fileURLToPath(new URL('..',import.meta.url))
const CLI=join(APP,'apps/projects/cli.mjs'),{connect}=await import(pathToFileURL(join(APP,'apps/projects/daemon.mjs')).href),root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-smoke-')),site=join(root,'site'),times={}
mkdirSync(site);writeFileSync(join(site,'README.md'),'# site\n')
const env={...process.env,PHARNESS_DB:join(root,'p.sqlite'),PHARNESS_API_KEY:'',PHARNESS_LANG:'en',NO_COLOR:'1'}

/** 假模型：带工具时先写一个文件，再收尾；其余请求只回一句话。慢 1.5 秒，留出“客户端已离开”的窗口。 */
const model=createServer(async(q,r)=>{
 let body='';for await(const part of q)body+=part
 const json=(o,type='application/json')=>{r.writeHead(200,{'content-type':type});r.end(o)}
 if(q.url.endsWith('/models'))return json(JSON.stringify({data:[{id:'smoke-model'}]}))
 const a=JSON.parse(body||'{}'),wrote=a.messages?.some(m=>m.role==='tool'),names=(a.tools??[]).map(t=>t.function.name)
 await new Promise(ok=>setTimeout(ok,1500))
 const message=names.includes('write_file')&&!wrote?{role:'assistant',content:null,tool_calls:[{id:'c1',type:'function',function:{name:'write_file',arguments:JSON.stringify({path:'hello.txt',content:'made by a headless run\n'})}}]}:{role:'assistant',content:'The file hello.txt is ready.'}
 if(!a.stream)return json(JSON.stringify({choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}))
 const delta=message.tool_calls?{role:'assistant',tool_calls:message.tool_calls.map((t,index)=>({index,...t}))}:{role:'assistant',content:message.content}
 json('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\ndata: [DONE]\n\n','text/event-stream')
})
await new Promise(ok=>model.listen(0,'127.0.0.1',ok))

const run=(label,args,code=0)=>new Promise((ok,no)=>{
 const from=Date.now(),p=spawn(process.execPath,[CLI,...args,'--json','--non-interactive'],{env,cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});let out='',err=''
 p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);p.on('error',no)
 p.on('close',c=>{times[label]=Date.now()-from;if(c!==code)return no(Error(label+' exited '+c+'\n'+out+err));ok(JSON.parse(out.trim().split('\n').at(-1)).data)})
})
let failed=null,memory=0
try{
 await run('server start',['server','start'])
 await run('provider add',['provider','add','http://127.0.0.1:'+model.address().port+'/v1','smoke'])
 await run('project add',['project','add',site])
 const made=await run('exec --background',['exec','--project','site','--background','Create hello.txt']),id=String(made.tasks[0].id)
 assert.ok(['queued','running'].includes((await run('task list',['task','list']))[0].status),'the task must outlive the command that started it')
 let task;for(let i=0;i<60;i++){task=(await run('task show',['task','show',id])).task;if(!['queued','running'].includes(task.status))break;await new Promise(ok=>setTimeout(ok,300))}
 assert.equal(task.status,'review',JSON.stringify(task));assert.equal(existsSync(join(site,'hello.txt')),false,'nothing may reach the project before it is accepted')
 await run('task diff',['task','diff',id])
 // 非交互时合并必须停下等人；用户确认后走同一个后台服务接口完成。
 await run('task merge refused',['task','merge',id],3);assert.equal(existsSync(join(site,'hello.txt')),false)
 const host=await connect(env.PHARNESS_DB),diff=await host.handle({op:'taskDiff',id:Number(id)});await host.handle({op:'taskApply',id:Number(id),hash:diff.hash})
 assert.equal(readFileSync(join(site,'hello.txt'),'utf8'),'made by a headless run\n')
 await run('task undo refused',['task','undo',id],3);await host.handle({op:'taskUndo',id:Number(id)});assert.equal(existsSync(join(site,'hello.txt')),false)
 memory=(await run('server status',['server','status'])).memory
 await run('unknown command',['nope'],2)
}catch(e){failed=e}
finally{
 await run('server stop',['server','stop']).catch(e=>{failed??=e});model.close();model.closeAllConnections()
 rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:200})
}
const report={ok:!failed,platform:process.platform,arch:process.arch,node:process.version,daemonMB:Math.round(memory/2**20),ms:times}
if(process.argv.includes('--json'))console.log(JSON.stringify(report))
else console.log((failed?'FAILED ':'OK ')+report.platform+'/'+report.arch+' '+report.node+', service '+report.daemonMB+' MB\n'+Object.entries(times).map(([k,v])=>'  '+k+': '+v+' ms').join('\n'))
if(failed){console.error(failed);process.exitCode=1}
