import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {botActions,botWorkItemsHtml} from './public/app.js'
import {setLangValue,t as tr} from './public/i18n.js'
test('v0.22 M3 dispatch entry works against the real service: seat choice, approval, failure, reseat, pause, resume and acceptance',async()=>{
 setLangValue('zh')
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'m3-'));writeFileSync(join(root,'r.txt'),'x')
 const calls=[];let fail=false
 const s=service(undefined,join(root,'db.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({alpha:{kind:'cli',provider:'alpha'},beta:{kind:'acp',provider:'beta'}}),ask:async(...a)=>{calls.push(a[0]);if(fail)throw Error('boom');return 'ok'}})
 try{
  const rpc=m=>s.handle(m),told=[]
  const {bot}=await rpc({op:'botCreate',name:'B',model:'pi-direct',workdir:root}).then(r=>({bot:r.bot?.id??r.id}))
  await rpc({op:'decideDir',project:null,chat:bot,allow:true,path:root})
  const {item}=await rpc({op:'botItemCreate',bot,title:'T',done_means:'d',checks:[{type:'path_exists',path:'r.txt'}]})
  const ui=botActions({rpc,tell:m=>told.push(m),ask:async()=>true,dialog:()=>null,refresh:async()=>{},pageBot:()=>bot,timer:{set:()=>0,clear:()=>{}}})
  await ui.load()
  const get=async()=>(await rpc({op:'botItem',id:item.id})).item
  const html=async()=>botWorkItemsHtml(bot,{items:[await get()]},{seats:await rpc({op:'seats'})})
  const idle=async()=>{for(let i=0;i<200;i++){const x=await get();if(x.status!=='working'&&!(await rpc({op:'botState'})).bots.find(b=>b.id===bot).running)return x;await wait(10)}throw Error('timeout')}
  const form=(seat,scene,base)=>{const f={'[name=seat]':{value:seat},'[name=scene]':{value:scene},'[role=alert]':{textContent:'',hidden:true}};return {dataset:{botForm:'dispatch',bid:String(bot),item:String(item.id),scene:base},querySelector:k=>f[k]||null}}
  const approve=async()=>ui.click({dataset:{bot:'dispatchApprove',bid:String(bot),item:String(item.id),package:(await get()).dispatch.packageHash}})
  assert.match(await html(),/data-bot-form="dispatch"/)
  assert.equal(await ui.submit(form('beta','review','ask')),true,told.join('|'))
  assert.equal(told.at(-1),tr('bot.dispatch.waiting'));assert.equal((await get()).dispatch.seat,'beta');assert.equal(ui.view(bot).dispatchPending,1);assert.equal(calls.length,0)
  assert.equal(ui.view(bot).dispatch[0].routeReason,'selected','an explicit choice survives the follow-up dispatchRun')
  assert.deepEqual(ui.view(bot).dispatch[0].budget,{used:0,limit:10})
  fail=true;await approve();assert.equal(told.at(-1),tr('bot.dispatch.started'));await idle()
  assert.deepEqual(calls,['beta']);assert.equal((await rpc({op:'dispatch',bot})).items[0].budget.used,2,'approval and start each count once')
  assert.equal((await rpc({op:'botState'})).bots.find(b=>b.id===bot).phase,null)
  assert.match(await html(),/data-scene="review"/)
  fail=false;await ui.submit(form('alpha','review','review'));assert.equal((await get()).dispatch.seat,'alpha',told.join('|'))
  // 暂停后恢复：回到待批准
  await ui.click({dataset:{bot:'itemPause',bid:String(bot),item:String(item.id),paused:'0'}})
  assert.match(await html(),/data-bot="dispatchResume"/)
  await ui.click({dataset:{bot:'dispatchResume',bid:String(bot),item:String(item.id)}});assert.equal(told.at(-1),tr('bot.dispatch.waiting'),told.join('|'))
  await approve();const done=await idle();assert.equal(done.dispatch.state,'verified',told.join('|')+JSON.stringify(done.question))
  await ui.click({dataset:{bot:'itemAccept',bid:String(bot),item:String(item.id)}});assert.equal((await get()).status,'done',told.join('|'))
 }finally{await s.close();rmSync(root,{recursive:true,force:true});setLangValue('en')}
})
