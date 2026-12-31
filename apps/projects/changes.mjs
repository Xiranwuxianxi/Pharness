// 应用、网页和命令行共用一份数据：谁改了，其他开着的界面就去取新的。
// SQLite 会告诉一个连接“别的连接有没有提交过”，问一次只要几微秒；没有界面在等时完全不查。
import {DatabaseSync} from 'node:sqlite'

export function createChanges(file,{every=700,hold=25000}={}){
 const boot=Date.now().toString(36)+'.',waiters=new Set()
 let db=null,seen=null,n=1,timer=null,closed=false
 const look=()=>{
  if(closed||file===':memory:')return
  try{db??=new DatabaseSync(file,{readOnly:true});const v=db.prepare('PRAGMA data_version').get().data_version;if(seen!==null&&v!==seen)n++;seen=v}catch{}
 }
 const at=()=>boot+n
 const wake=()=>{for(const done of [...waiters])done()}
 function wait(since){
  look()
  if(closed||since!==at())return Promise.resolve({at:at()})
  return new Promise(ok=>{
   const done=()=>{clearTimeout(limit);waiters.delete(done);if(!waiters.size){clearInterval(timer);timer=null}ok({at:at()})}
   const limit=setTimeout(done,hold);limit.unref?.();waiters.add(done)
   if(!timer){timer=setInterval(()=>{const was=n;look();if(n!==was)wake()},every);timer.unref?.()}
  })
 }
 return {wait,wake,close(){if(closed)return;closed=true;wake();try{db?.close()}catch{};db=null}}
}
