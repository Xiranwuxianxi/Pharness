// 自带的轻量沙箱：能读电脑上的文件，只能写副本和临时文件夹。用系统自带的能力，不用安装，也没有常驻程序。
// Windows 用低权限令牌，macOS 用 sandbox-exec，Linux 用 bwrap。用不了就如实说用不了，由上层回到问用户。
import {spawn as spawnChild} from 'node:child_process'
import {homedir,userInfo} from 'node:os'
import {dirname} from 'node:path'
import {commandEnv} from './shell.mjs'
import {yieldCpu} from '../boxrun.mjs'
import {createWinSandbox} from './sandbox-win.mjs'
import {createNixSandbox} from './sandbox-nix.mjs'

const KIND={win32:'windows',darwin:'macos',linux:'linux'}
/** dir 是副本的上级目录：能写的文件夹必须在它里面。 */
export function createSandbox({dir,platform=process.platform,home=homedir()}={}){
 const win=platform==='win32'?createWinSandbox({dir}):null
 const nix=platform==='darwin'||platform==='linux'?createNixSandbox({platform,home,uid:userInfo().uid,cover:[dirname(dir)]}):null
 const kind=KIND[platform]??''
 let known=null
 const safe=new Map()
 async function ready(){
  known=win?await win.ready():nix?await nix.ready():{ok:false,why:'unsupported'}
  return {...known,kind}
 }
 return {
  kind,ready,
  // 还没检查过时为 null，界面不能把它说成可用。
  state:()=>known?known.ok:null,
  allow:async folder=>{if(win)await win.allow(folder)},
  clean:async folder=>{if(win)await win.clean(folder)},
  /** 沙箱里的程序确实动不了这个文件夹才返回 true。 */
  async safeFrom(folder){
   const key=String(folder)
   if(!win)return true
   if(!safe.has(key))safe.set(key,win.safeFrom(folder).catch(()=>false))
   return safe.get(key)
  },
  spawn(file,args,opts,{work,tmp}){
   if(win)return win.spawn(file,args,opts)
   const w=nix.wrap(file,args,{write:[work,tmp],cwd:opts?.cwd??work})
   return yieldCpu(spawnChild(w.file,w.args,opts))
  },
  env(tmp){
   const out=commandEnv()
   for(const k of ['TEMP','TMP','TMPDIR'])if(k==='TMPDIR'?!win:win)out[k]=tmp
   out.npm_config_cache=tmp
   // Windows 的低权限令牌拦不住联网：代理指向空端口只能挡住听话的程序，不算真正断网。
   if(win){for(const k of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY'])out[k]='http://127.0.0.1:9';out.NO_PROXY='localhost,127.0.0.1,::1'}
   return out
  }
 }
}
