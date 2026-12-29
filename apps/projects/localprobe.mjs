// 本机可选连接器的只读探测：只做一次 TCP 连接和一次 PATH 查找。
// 不启动任何程序、不执行被探测的命令、不下载任何东西。
import {createConnection} from 'node:net'
import {accessSync,constants,statSync} from 'node:fs'
import {delimiter,join} from 'node:path'

export const AGENTVOICE_PROBE={host:'127.0.0.1',port:8765,commands:['av.cmd','av']}

function tcpOpen({host,port,timeoutMs}){
  return new Promise(resolve=>{
    const socket=createConnection({host,port})
    let done=false
    const finish=value=>{if(done)return;done=true;try{socket.destroy()}catch{};resolve(value)}
    socket.setTimeout(timeoutMs)
    socket.once('connect',()=>finish(true))
    socket.once('timeout',()=>finish(false))
    socket.once('error',()=>finish(false))
  })
}

// 只在 PATH 里找文件，不运行它：探测不能变成执行入口。
export function findOnPath(name,{env=process.env,platform=process.platform}={}){
  const dirs=String(env.PATH||'').split(delimiter).filter(Boolean)
  const exts=platform==='win32'
    ?String(env.PATHEXT||'.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    :['']
  const hasExt=exts.some(x=>x&&String(name).toLowerCase().endsWith(x.toLowerCase()))
  const names=platform==='win32'&&!hasExt?exts.map(x=>name+x):[name]
  for(const dir of dirs){
    for(const candidate of names){
      const full=join(dir,candidate)
      try{
        const stat=statSync(full)
        if(!stat.isFile())continue
        if(platform!=='win32'&&!(stat.mode&0o111))continue
        accessSync(full,constants.R_OK)
        return full
      }catch{}
    }
  }
  return null
}

/**
 * 探测 AgentVoice 是否可用：本机 8765 端口是否在监听、启动器是否在 PATH 里。
 * 两者都满足才算 ready；任何一项缺失都如实返回 false，不代替用户安装或启动。
 */
export async function probeAgentVoice({
  host=AGENTVOICE_PROBE.host,port=AGENTVOICE_PROBE.port,timeoutMs=800,
  connect=tcpOpen,lookup=findOnPath,env=process.env,platform=process.platform,
}={}){
  let http=false
  try{http=await connect({host,port,timeoutMs})===true}catch{http=false}
  let commandPath=null
  for(const name of AGENTVOICE_PROBE.commands){
    try{commandPath=lookup(name,{env,platform})}catch{commandPath=null}
    if(commandPath)break
  }
  return {slug:'agentvoice',http,command:!!commandPath,commandPath:commandPath||null,ready:http&&!!commandPath}
}
