import {test} from 'node:test'
import assert from 'node:assert/strict'
import {appGuide,appNote,bareSite,commandPolicy,createComputerTool,createPharnessTool,createShowPageTool,openOnComputer,pharnessDescription,pickApp} from './steward.mjs'
import {addressOf,isLocal} from './browser-tabs.mjs'
import {hostOf,layoutOf,queueInput,webTabsHtml} from './public/web-ui.js'

test('the main agent can run Pharness commands, but never approve itself or widen access silently',()=>{
 for(const line of ['/help','/status','/config team off','/stop 12'])assert.equal(commandPolicy(line).verdict,'run',line)
 for(const line of ['/trust read','/permissions full','/config commands always','/merge','/undo','/discard','/logout'])assert.equal(commandPolicy(line).verdict,'ask',line)
 for(const line of ['/approve','/deny','/login','/allow-dir','/stop','/exit','/nope','',null])assert.equal(commandPolicy(line).verdict,'never',String(line))
 const text=pharnessDescription()
 for(const hidden of ['/approve','/deny','/login'])assert.ok(!text.includes(hidden+' ')&&!text.includes(hidden+';'),hidden)
})

test('a command that needs consent runs only after the user agrees to its exact words',async()=>{
 const ran=[],asked=[]
 const slash={run:async x=>{ran.push(x);return x.line==='/undo'&&!x.confirmed?{confirm:'撤销 3 个文件？'}:{text:'done'}}}
 const tool=verdict=>createPharnessTool({slash,chat:7,ask:async x=>{asked.push(x);return verdict}})
 assert.equal((await tool('deny').run({command:'/undo'})).code,'not_approved')
 assert.equal(ran.length,0,'nothing runs before consent')
 assert.equal((await tool('allow').run({command:'undo'})).ok,true)
 assert.equal(asked.at(-1).detail,'撤销 3 个文件？');assert.equal(ran.at(-1).confirmed,'撤销 3 个文件？')
 const n=asked.length
 assert.equal((await tool('deny').run({command:'/status',chat:9})).ok,true)
 assert.equal(asked.length,n);assert.equal(ran.at(-1).chat,9)
 assert.equal((await tool('allow').run({command:'/approve'})).code,'not_available')
})

test('the computer tool asks first and maps each action to one desktop operation',async()=>{
 const calls=[],opened=[]
 const make=ok=>createComputerTool({permit:async()=>ok,call:async(op,a)=>{calls.push([op,a]);return {ok:1}},open:async t=>{opened.push(t);return {ok:true,text:t}}})
 assert.equal((await make(false).run({action:'windows'})).code,'not_approved');assert.equal(calls.length,0)
 await make(true).run({action:'click',window:'42',ref:'e3'})
 assert.deepEqual(calls.at(-1),['click',{windowId:42,ref:'e3'}])
 assert.equal((await make(true).run({action:'open'})).code,'bad_args')
 await make(true).run({action:'open',target:'记事本'});assert.deepEqual(opened,['记事本'])
 // 遇到登录或人机验证暂停时，操作类返回 needs_person 且把“请你来完成”交回模型，look 保留界面树与提示。
 const paused={ok:false,paused:true,needsHuman:true,reason:'login',windowId:42,windowTitle:'登录',message:'目标窗口「登录」正在登录，已暂停操作，请你来完成。完成后请点击「继续」。'}
 const handoffTool=createComputerTool({permit:async()=>true,call:async(op)=>op==='getTree'?{nodes:[],...paused}:paused,open:async()=>({ok:true,text:''})})
 const actRes=await handoffTool.run({action:'click',window:'42',ref:'1'})
 assert.equal(actRes.ok,false);assert.equal(actRes.code,'needs_person');assert.match(actRes.text,/请你来完成/)
 const lookRes=await handoffTool.run({action:'look',window:'42'})
 assert.equal(lookRes.ok,true);assert.match(lookRes.text,/请你来完成/)
})

test('opening apps takes only installed names, never command lines, and paths need consent',async()=>{
 const list=[{Name:'微信',AppID:'a'},{Name:'微信输入法',AppID:'b'},{Name:'Visual Studio Code',AppID:'c'}]
 assert.equal(pickApp(list,'微信').hit.AppID,'a');assert.equal(pickApp(list,'visual studio').hit.AppID,'c')
 assert.equal(pickApp(list,'').hit,null);assert.equal(pickApp(list,'飞书').hit,null)
 for(const bad of ['cmd & calc','notepad "x"','a|b','x;y','..\\evil'])assert.equal((await openOnComputer(bad,{platform:'linux',exec:async()=>{throw Error('must not run')}})).code,'bad_args',bad)
 assert.equal((await openOnComputer(process.execPath,{ask:async()=>'deny'})).code,'not_approved')
 assert.equal((await openOnComputer(process.execPath+'.missing',{ask:async()=>'allow'})).code,'not_found')
 const seen=[];await openOnComputer('Safari',{platform:'darwin',exec:async(...a)=>{seen.push(a);return ''}})
 assert.deepEqual(seen,[['/usr/bin/open',['-a','Safari']]])
})

test('show_page remembers the browser the user asked for, and only bare sites skip the question',async()=>{
 let saved='builtin';const shown=[]
 const tool=createShowPageTool({choice:()=>saved,remember:v=>{saved=v},show:async(url,where)=>{shown.push([url,where]);return {ok:true}}})
 await tool.run({url:'https://www.baidu.com'});assert.deepEqual(shown.at(-1),['https://www.baidu.com','builtin'])
 assert.equal((await tool.run({where:'system',remember:true})).ok,true);assert.equal(saved,'system')
 await tool.run({url:'https://example.com'});assert.equal(shown.at(-1)[1],'system')
 assert.equal((await tool.run({})).code,'bad_args')
 for(const ok of ['https://www.baidu.com','https://bbc.co.uk/'])assert.ok(bareSite(ok),ok)
 for(const no of ['https://a.b.example.com','https://x.com/a','https://x.com/?q=1','https://x.com:8443','https://u:p@x.com','file:///c:/','not a url'])assert.ok(!bareSite(no),no)
})

test('the address bar takes sites, local dev servers and search words, and refuses other schemes',()=>{
 assert.equal(addressOf('baidu.com'),'https://baidu.com/')
 assert.equal(addressOf('localhost:3000/a'),'http://localhost:3000/a')
 assert.match(addressOf('今天 天气'),/^https:\/\/www\.bing\.com\/search\?q=/)
 for(const bad of ['','javascript:alert(1)','file:///c:/x','data:text/html,x'])assert.equal(addressOf(bad),'',bad)
 assert.ok(isLocal('http://127.0.0.1:5173/'));assert.ok(!isLocal('https://localhost.evil.com/'))
})

test('the web panel escapes page titles, keeps a desktop layout and merges pointer noise',()=>{
 const esc=v=>String(v).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
 const html=webTabsHtml({active:'1',tabs:[{id:'1',title:'<img src=x>',url:'https://a.com'},{id:'2',title:'',url:'https://www.b.com/x'}]},{t:k=>k,escapeHtml:esc})
 assert.ok(!html.includes('<img')&&html.includes('&lt;img src=x&gt;')&&html.includes('<span>b.com</span>'))
 assert.equal(hostOf('nope'),'')
 assert.equal(layoutOf(450,600).width,900);assert.equal(layoutOf(450,600).height,1200);assert.equal(layoutOf(1200,600).width,1200)
 const q=[];for(const e of [{t:'move',x:1},{t:'move',x:2},{t:'wheel',dx:0,dy:5,mods:0},{t:'wheel',dx:0,dy:7,mods:0},{t:'down'}])queueInput(q,e)
 assert.deepEqual(q,[{t:'move',x:2},{t:'wheel',dx:0,dy:12,mods:0},{t:'down'}])
})
test('a renamed assistant knows its name, and a request about the light says exactly what to run',()=>{
 const me=appGuide({name:'aa',self:true});assert.match(me,/Your name is "aa"/);assert.match(me,/earlier replies may show an older name/);assert.doesNotMatch(appGuide({name:'aa'}),/Your name is/)
 assert.match(appNote({name:'aa',glow:'max',now:'min'}),/"min" now[\s\S]*"\/config glow max"/);assert.match(appNote({name:'aa'}),/"aa" is your own name/)
})
