import {cleanAnswer,safeError} from './cast-output.mjs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync,readFileSync,mkdirSync,mkdtempSync,writeFileSync,readdirSync} from 'node:fs'
import {dirname,join,delimiter,isAbsolute} from 'node:path'
import {tmpdir,homedir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {storagePath} from './store.mjs'
const run=promisify(execFile)
const base=dirname(fileURLToPath(import.meta.url))
const vendor=join(base,'../../vendor/agent-cast')
const win=process.platform==='win32'
export const config=join(dirname(storagePath()),'agents','config.json')
const options={cwd:tmpdir(),windowsHide:true,timeout:145000,maxBuffer:1024*1024,env:{...process.env,PYTHONUTF8:'1',AGENT_CAST_CONFIG:config,AGENT_CAST_TIMEOUT:'2'}}
function locate(names){
 for(const dir of (process.env.PATH||'').split(delimiter)){
   if(!dir||!isAbsolute(dir))continue
   for(const name of names){
     const candidate=join(dir,name)
     if(existsSync(candidate))return candidate
   }
 }
}
const python=locate(win?['python.exe','python3.exe']:['python3','python'])
function piArgs(){
 const pi=locate(win?['pi.exe','pi.cmd']:['pi'])
 if(!pi)return
 if(!pi.toLowerCase().endsWith('.cmd'))return [pi]
 for(const pkg of ['@earendil-works','@mariozechner'])for(const f of ['dist/bundle/cli.js','dist/cli.js']){
    const script=join(dirname(pi),'node_modules',pkg,'pi-coding-agent',f)
    if(existsSync(script))return [process.execPath,script]
 }
}
function cast(args){
 if(!python)throw Error('agent-cast 需要 Python 3，请安装后重新扫描')
 return run(python,[join(vendor,'cast.py'),...args],options)
}
let lastAgents
export async function discover(){
 const dir=dirname(config)
 mkdirSync(dir,{recursive:true,mode:0o700})
 const notices=[]
 if(python){
   try{
    await cast(['setup']).catch(e=>{if(!e.stderr?.includes('没找到登记过'))throw e})
    const known=existsSync(config)?JSON.parse(readFileSync(config,'utf8')).members:{}
    if(win){
      const local=process.env.LOCALAPPDATA||join(homedir(),'AppData/Local')
      const cli=join(process.env.APPDATA||join(homedir(),'AppData/Roaming'),'rune-opencode.stable/cli')
      const versions=existsSync(cli)?readdirSync(cli).sort((a,b)=>b.localeCompare(a,'en',{numeric:true})):[]
      const targets=[
        ['dsh',[process.env.PHARNESS_DSH,join(local,'Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd'),'D:/soft/dsh/resources/runtime/cli/bin/dsh.cmd'],'--profile','acp'],
        ['opencode',[process.env.PHARNESS_OPENCODE,...versions.map(x=>join(cli,x,'opencode-cli.exe'))],'acp']
      ]
      for(const [id,paths,...args] of targets){
        const file=paths.find(x=>x&&existsSync(x))
        if(file&&(!known[id]||!existsSync(known[id].cmd[0])))await cast(['member',id,'acp','--',file,...args])
      }
    }
   }catch(e){notices.push(safeError(e))}
 }else notices.push('未发现 Python，agent-cast 暂不可用')
 const members=python&&existsSync(config)?JSON.parse(readFileSync(config,'utf8')).members:{}
 const agents=Object.entries(members).map(([id,m])=>({id,label:({dsh:'DeepSeek Harness',opencode:'OpenCode',antigravity:'Gemini · Antigravity'})[id]||m.short||id,mode:m.kind}))
 if(!members.pi&&piArgs())agents.push({id:'pi-direct',label:'Pi',mode:'CLI'})
 lastAgents=agents
 return {agents,notices}
}
export async function ask(id,text,image=''){
 if(typeof text!=='string'||!text.trim()||text.length>16000)throw Error('请输入 1 至 16000 个字符')
 const agents=lastAgents||(await discover()).agents
 if(!agents.some(a=>a.id===id))throw Error('请重新扫描本机助手')
 const temp=mkdtempSync(join(tmpdir(),'pharness-'))
 const workspace=join(temp,'work')
 mkdirSync(workspace)
 let attachment
 try{
   if(image){
     if(id==='pi-direct')throw Error('Pi 直连仅支持文本，请改用图片识别文字')
     const type=/^data:image\/(png|webp|jpeg);base64,/.exec(image)?.[1]
     if(!type)throw Error('图片格式不支持')
     const name='reference.'+type
     attachment=join(workspace,name)
     writeFileSync(attachment,Buffer.from(image.split(',')[1],'base64'),{mode:0o600})
     text+='\n仅可读取工作目录的 '+name+' 作为参考图片，不能读取其他文件。'
   }
   if(id==='pi-direct'){
     const [exe,...args]=piArgs()
     const cp=run(exe,[...args,'--print','--no-session','--no-tools','--no-extensions','--no-skills','--no-context-files'],{...options,cwd:workspace})
     cp.child.stdin.on('error',()=>{});cp.child.stdin.end(text)
     return (await cp).stdout.trim()
   }
   const task=join(temp,'question.txt')
   writeFileSync(task,text,{mode:0o600})
   const {stdout}=await cast(['run','ask',workspace,task,'--to',id])
   return cleanAnswer(stdout)
 }catch(e){
   throw Error(safeError(e))
 }finally{
   const {unlinkSync,rmdirSync}=await import('node:fs')
   if(attachment)try{unlinkSync(attachment)}catch{}
   try{unlinkSync(join(temp,'question.txt'))}catch{}
   try{rmdirSync(workspace);rmdirSync(temp)}catch{}
 }
}
