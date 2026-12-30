// 桌面输入框里的斜杠命令：把同一份命令注册表接到界面，不另写一套实现。
// 需要确认的命令先返回问题；界面把用户同意的那句原话带回来才继续，问题变了就重新问。
import {homedir} from 'node:os'
import {commandList,findCommand,runSlash,unavailable} from './commands.mjs'

export function createSlash({handle,db}){
 function context(a={}){
  const zh=a.lang==='zh',patch={},session={project:Number.isSafeInteger(a.project)?a.project:null,chat:Number.isSafeInteger(a.chat)?a.chat:null,agent:typeof a.agent==='string'&&a.agent?a.agent:null,model:Number.isSafeInteger(a.model)?a.model:null,modelName:typeof a.modelName==='string'?a.modelName:null,effort:['low','medium','high'].includes(a.effort)?a.effort:null,readOnly:a.readOnly===true}
  return {patch,session,lang:zh?'zh':'en',cwd:homedir(),desktop:true,t:(z,e)=>zh?z:e,call:(op,args={})=>handle({op,...args}),
   set(p){Object.assign(session,p);Object.assign(patch,p)},withApprovals:work=>work,
   async confirm(question){if(a.confirmed===question)return true;throw Object.assign(Error(question),{safe:true,code:'needs_confirm'})},
   host:{async status(){const {readInfo}=await import('./daemon.mjs'),i=readInfo(db);return i?{running:true,pid:i.pid}:{running:false}}}}
 }
 return {
  list(a){const c=context(a);return commandList().filter(x=>!x.terminal).map(x=>({name:x.name,alias:x.alias,args:x.args,group:x.group,description:c.t(x.zh,x.en),required:x.spec.some(y=>y.required),reason:unavailable(x,c)}))},
  async run(a){
   if(typeof a.line!=='string'||a.line.length>20000||!findCommand(/^\/([\w-]+)/.exec(a.line)?.[1]??''))throw Object.assign(Error('没有这个命令'),{safe:true,code:'usage'})
   const c=context(a)
   try{const r=await runSlash(a.line,c);return {text:r.text??'',effect:r.effect??null,send:r.send??null,session:c.patch}}
   catch(e){if(e?.code==='needs_confirm')return {confirm:e.message,session:c.patch};throw e}
  }
 }
}
