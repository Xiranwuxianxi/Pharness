// npm start：在浏览器里用 Pharness。应用或后台服务已经开着就直接用它的，没有就在这里开一个，关掉这个窗口即停止。
import {execFile} from 'node:child_process'
import {connect,startDaemon} from './daemon.mjs'
import {storagePath} from './store.mjs'

const db=process.env.PHARNESS_DB||storagePath()
const running=await connect(db)
const own=running?null:await startDaemon({db,...(process.env.PORT?{port:Number(process.env.PORT)}:{}),onStop:()=>process.exit(0)})
const url=running?(await running.handle({op:'webLink',open:false})).url:own.link()
console.log(url)
if(own)for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>own.stop())
if(process.argv.includes('--open')){
 const [cmd,args]=process.platform==='win32'?['rundll32.exe',['url.dll,FileProtocolHandler',url]]:process.platform==='darwin'?['open',[url]]:['xdg-open',[url]]
 execFile(cmd,args,{windowsHide:true},e=>{if(e)console.log('Open the address above in your browser')})
}
