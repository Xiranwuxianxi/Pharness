import {discover,ask} from '../apps/projects/cast.mjs'
import {safeError} from '../apps/projects/cast-output.mjs'
const [id,...words]=process.argv.slice(2)
try {
 if(!id){
   const {agents,notices}=await discover()
   console.table(agents)
   notices.forEach(s=>console.log(s))
 }else{
   if(!words.length)throw Error('请指定助手和要发送的提问文本')
   console.log(await ask(id,words.join(' ')))
 }
}catch(e){console.error(safeError(e));process.exitCode=1}
