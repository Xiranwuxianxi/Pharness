import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {createGithubLogin} from './github-login.mjs'
const TOKEN='gho_'+'a'.repeat(36),json=b=>new Response(JSON.stringify(b))
function fakeGh(state){
 return (cmd,args)=>{
  const c=new EventEmitter();c.stdout=new EventEmitter();c.stderr=new EventEmitter();state.calls.push(args.slice(0,2).join(' '))
  setImmediate(()=>{
   if(args[1]==='token'){if(state.in)c.stdout.emit('data',TOKEN+'\n');c.emit('close',state.in?0:1);return}
   c.stderr.emit('data','! First copy your one-time code: AB12-CD34\n');setTimeout(()=>{state.in=true;c.emit('close',0)},20)
  })
  return c
 }
}
test('GitHub CLI 已登录时直接用，没登录时给出验证码并等到完成',async()=>{
 const state={in:false,calls:[]},g=createGithubLogin({app:'',find:()=>'gh',run:fakeGh(state)})
 assert.equal(g.available(),true)
 const r=await g.start();assert.equal(r.code,'AB12-CD34');assert.equal(r.url,'https://github.com/login/device');assert.equal(await r.wait,TOKEN)
 const again=await g.start();assert.equal(again.code,'');assert.equal(await again.wait,TOKEN)
 assert.deepEqual(state.calls,['auth token','auth login','auth token','auth token'])
 assert.equal(createGithubLogin({app:'',find:()=>undefined}).available(),false)
})
test('没装 GitHub CLI 时走设备登录：慢下来、等同意、拒绝都分得清',async()=>{
 const answers=[{device_code:'d',user_code:'WXYZ-1234',interval:5,expires_in:900},{error:'authorization_pending'},{error:'slow_down'},{access_token:TOKEN}],waits=[],urls=[]
 const make=list=>createGithubLogin({app:'Iv1',find:()=>undefined,rest:async ms=>{waits.push(ms)},fetch:async u=>{urls.push(u);return json(list.shift())}})
 const r=await make(answers).start();assert.equal(r.code,'WXYZ-1234');assert.equal(await r.wait,TOKEN)
 assert.deepEqual(waits,[5000,5000,10000]);assert.ok(urls.every(u=>u.startsWith('https://github.com/login/')))
 const no=await make([{device_code:'d',user_code:'WXYZ-1234'},{error:'access_denied'}]).start()
 await assert.rejects(no.wait,{code:'oauth_denied'})
})
