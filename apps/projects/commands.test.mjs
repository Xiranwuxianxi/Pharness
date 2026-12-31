// 命令注册表：参数校验、可用条件、双语成对，以及逐条真实执行（真实服务层，假模型）。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {COMMAND_GROUPS,HOTKEYS,commandList,findCommand,findShell,matchCommands,parseArgs,runSlash,splitWords,table,width} from './commands.mjs'
import {createContext} from './client.mjs'
import {createSlash} from './slashhost.mjs'
import {matchSlash,slashCommand,slashMenuHtml,slashResultHtml} from './public/slash-ui.js'

const HAN=/[\u3400-\u9fff]/
// 需求里点名的斜杠命令与命令行入口，一条都不能少。
const WANTED='help status settings config theme hotkeys doctor exit new resume rename sessions session history search clear context compact tree fork branch clone archive rewind copy export import model models provider thinking effort fast usage quota route login logout projects project init add-dir files memory remember recall checkpoint handoff agents agent subagents workers tasks task plan goal dispatch parallel queue background logs pause retry stop cancel concurrency diff review security-review test check worktree undo merge skills skill tools mcp plugins extensions hooks presets permissions sandbox approve deny reload'.split(' ')
test('注册表：需求列出的命令都在，每条有执行函数、分组和中英说明',()=>{
 assert.deepEqual(WANTED.filter(n=>!findCommand(n)),[])
 for(const c of commandList()){assert.equal(typeof c.run,'function',c.name);assert.ok(COMMAND_GROUPS[c.group],c.name);assert.ok(c.en&&!HAN.test(c.en)&&HAN.test(c.zh),c.name);assert.ok(['read','write','confirm'].includes(c.risk),c.name)}
 const shells=commandList().flatMap(c=>c.shell);assert.equal(new Set(shells).size,shells.length,'同一条命令行写法只能对应一条命令')
 for(const [,en,zh] of HOTKEYS)assert.ok(!HAN.test(en)&&HAN.test(zh))
})
test('双语：带中文的文字都写成 t(中文, English) 且英文里没有中文',()=>{
 for(const file of ['commands.mjs','client.mjs','tui.mjs','tui-view.mjs']){
  const src=readFileSync(new URL('./'+file,import.meta.url),'utf8');let n=0
  for(const m of src.matchAll(/(?<![\w$])(?:c\.)?t\(/g)){
   let i=m.index+m[0].length,depth=0,quote='',args=[''];for(;i<src.length;i++){const ch=src[i];if(quote){args[args.length-1]+=ch;if(ch==='\\'){args[args.length-1]+=src[++i];continue}if(ch===quote)quote='';continue}if('\'"`'.includes(ch))quote=ch;else if('([{'.includes(ch))depth++;else if(')]}'.includes(ch)){if(!depth)break;depth--}else if(ch===','&&!depth){args.push('');continue}args[args.length-1]+=ch}
   if(!HAN.test(args[0]))continue
   n++;assert.equal(args.length,2,file+' '+args[0]);assert.ok(!HAN.test(args[1]),file+' '+args[1]);assert.ok(args[1].trim().length>2,file+' '+args[0])
  }
  assert.ok(n>2,file)
 }
})
test('参数：必填、取值、多余参数与引号',()=>{
 const bad=(name,words)=>assert.throws(()=>parseArgs(findCommand(name),words),{code:'usage'})
 bad('task',[]);bad('task',['x']);bad('thinking',['extreme']);bad('status',['more']);bad('rename',[]);bad('task',['0']);bad('task',['1','2'])
 assert.deepEqual(parseArgs(findCommand('task'),['#12']),{id:12});assert.deepEqual(parseArgs(findCommand('rename'),['a','b']),{name:'a b'})
 assert.deepEqual(splitWords('a "b c" \'d e\' C:\\x\\y'),['a','b c','d e','C:\\x\\y'])
 assert.equal(findShell(['task','list','running']).command.name,'tasks');assert.equal(findShell(['nope']),null)
 assert.equal(matchCommands('/mod')[0].name,'model');assert.equal(width('中a'),3);assert.equal(table([['中','x'],['ab','y']]),'中  x\nab  y')
})

function rig(t){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-cmd-')),dir=join(root,'web');mkdirSync(dir)
 writeFileSync(join(dir,'package.json'),JSON.stringify({name:'web',scripts:{test:'node --test'}}));writeFileSync(join(dir,'a.test.mjs'),"import {test} from 'node:test'\ntest('ok',()=>{})\n")
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,taskAuto:false,secrets:memoryBox(),members:()=>({}),discover:async()=>({agents:[]}),noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,
  // reload 会真的扫描本机助手，这里给空清单。
  fetch:async url=>url.endsWith('/models')?{ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}:{ok:true,status:200,json:async()=>({choices:[{message:{content:'好的'}}],usage:{prompt_tokens:5,completion_tokens:1}})}})
 const session={},asked=[];let yes=true
 const c=createContext({api:{handle:m=>api.handle(m)},db:join(root,'t.sqlite'),session,lang:'en',cwd:root,confirm:async q=>{asked.push(q);return yes},secret:async()=>'k'})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 return {root,dir,api,c,session,asked,run:line=>runSlash(line,c),set yes(v){yes=v},call:(op,a={})=>api.handle({op,...a})}
}
test('执行：读类命令在空库和有数据时都能跑，英文界面不漏中文',async t=>{
 const f=rig(t),reads=commandList().filter(c=>c.risk==='read'&&!c.spec.some(x=>x.required)&&!['theme','exit','copy'].includes(c.name))
 const all=async()=>{const bad=[];for(const c of reads)try{const r=await f.run('/'+c.name);assert.ok(r&&typeof r==='object');if(HAN.test(r.text??''))bad.push(c.name+': '+r.text.match(/.*[\u3400-\u9fff].*/)[0].slice(0,120))}catch(e){if(!e.code||['failed'].includes(e.code)||!e.safe)bad.push(c.name+' '+(e.stack??e))}return bad}
 assert.deepEqual(await all(),[])
 await f.run('/login https://x.test/v1');await f.run('/add-dir web');const id=f.session.project;assert.ok(id)
 await f.call('new',{project:id});f.session.chat=(await f.call('state',{project:id})).thread.id
 assert.deepEqual(await all(),[])
})
test('执行：会话改名、分支、导出不覆盖、归档与检查点',async t=>{
 const f=rig(t);await f.run('/login https://x.test/v1');await f.run('/add-dir web')
 const chat=Number(await f.call('new',{project:f.session.project}));f.session.chat=chat
 await f.call('message',{project:f.session.project,chat,text:'第一条'});await f.run('/rename Plan A');assert.match((await f.run('/sessions')).text,/Plan A/)
 await f.run('/fork');assert.notEqual(f.session.chat,chat);assert.match((await f.run('/tree')).text,/#/)
 const out=join(f.root,'x.md');await f.run('/export md '+out);assert.ok(existsSync(out));await assert.rejects(f.run('/export md '+out),{safe:true})
 assert.ok((await f.run('/checkpoint before refactor')).data);assert.match((await f.run('/checkpoints')).text,/before refactor/)
 await f.run('/remember 用 tabs 缩进');assert.match(JSON.stringify((await f.run('/recall tabs')).data),/tabs/)
 await f.run('/archive');assert.equal((await f.run('/sessions')).data.some(x=>x.id===f.session.chat),false)
})
test('会话命令按语言显示多级分支，返回数据保留库里的标题',async t=>{
 const f=rig(t),chat=await f.call('newStandalone')
 f.session.chat=chat
 await f.call('message',{chat,text:'保留正文'})
 await f.run('/rename 新对话')
 const branch=(await f.run('/fork')).data.chat
 const nested=(await f.run('/fork')).data.chat
 const own=await f.call('newStandalone'),title='后台服务已经在运行'
 await f.call('rename',{chat:own,title})
 for(const [lang,shown] of [['en','Branch · Branch · New chat'],['zh','分支 · 分支 · 新对话']]){
  f.c.lang=lang
  for(const line of ['/resume '+nested,'/status','/session '+nested,'/sessions','/search 保留正文','/tree']){
   const result=await f.run(line)
   assert.ok(result.text.includes(shown),line+' '+lang)
   if(Array.isArray(result.data))assert.equal(result.data.find(x=>x.id===nested).title,'分支 · 分支 · 新对话')
  }
  assert.equal((await f.run('/resume '+own)).text,'#'+own+' '+title)
 }
 assert.equal((await f.call('chatSnapshot',{chat:branch})).thread.title,'分支 · 新对话')
})

test('执行：设置写入真实生效；放宽权限要确认，拒绝则不变',async t=>{
 const f=rig(t);await f.run('/config commands ask');assert.equal((await f.call('state',{scope:'standalone'})).settings.tools.shell,'ask')
 assert.deepEqual(await f.call('activity'),{busy:0,glow:'normal'});await f.run('/config glow fast');assert.equal((await f.call('activity')).glow,'fast');assert.equal(f.asked.length,0)
 await assert.rejects(f.run('/config glow warp'),{code:'usage'})
 f.yes=false;await assert.rejects(f.run('/config commands auto'),{code:'declined'});assert.equal((await f.call('state',{scope:'standalone'})).settings.tools.shell,'ask');assert.equal(f.asked.length,1)
 await assert.rejects(f.run('/config nope x'),{code:'usage'});await assert.rejects(f.run('/config commands maybe'),{code:'usage'})
 await f.run('/concurrency 3');assert.equal((await f.call('hostConfigGet')).concurrency,3);await assert.rejects(f.run('/nope'),{code:'usage'});await assert.rejects(f.run('/theme'),{code:'unavailable'})
})
test('执行：/test 运行项目自己的测试，命令关闭时说明怎么打开',async t=>{
 const f=rig(t);await f.run('/add-dir web');await assert.rejects(f.run('/test'),e=>e.safe===true)
 await f.run('/config commands auto');const r=await f.run('/test');assert.equal(r.ok,true,r.text);assert.match(r.text,/✓/)
 writeFileSync(join(f.dir,'a.test.mjs'),"import {test} from 'node:test'\ntest('no',()=>{throw Error('x')})\n");assert.equal((await f.run('/test')).ok,false)
})
test('桌面：命令清单标注原因，需要确认时先返回问题，换了问题重新问',async t=>{
 const f=rig(t),s=createSlash({handle:m=>f.api.handle(m),db:join(f.root,'t.sqlite')})
 const list=s.list({lang:'zh'});assert.ok(list.find(x=>x.name==='login').reason);assert.equal(list.some(x=>['exit','theme'].includes(x.name)),false)
 const r=await s.run({lang:'en',line:'/config commands auto'});assert.ok(r.confirm);assert.equal((await f.call('state',{scope:'standalone'})).settings.tools.shell,'off')
 assert.ok((await s.run({lang:'en',line:'/config commands auto',confirmed:'别的问题'})).confirm)
 await s.run({lang:'en',line:'/config commands auto',confirmed:r.confirm});assert.equal((await f.call('state',{scope:'standalone'})).settings.tools.shell,'auto')
 await assert.rejects(s.run({line:'hello'}),{safe:true});assert.deepEqual((await s.run({line:'/thinking high'})).session,{effort:'high'})
})
test('桌面输入框：匹配、识别与转义',()=>{
 const list=[{name:'model',alias:['m'],args:'[id]',description:'<b>',reason:''},{name:'models',alias:[],args:'',description:'',reason:'x'}],h={t:k=>k,escape:v=>String(v).replace(/</g,'&lt;')}
 assert.deepEqual(matchSlash(list,'/mod').map(x=>x.name),['model','models']);assert.equal(matchSlash(list,'你好'),null);assert.equal(matchSlash(list,'/model x'),null)
 assert.equal(slashCommand(list,'/m 3').name,'model');assert.equal(slashCommand(list,'/usr/bin 坏了'),null)
 assert.equal(slashMenuHtml(list,0,h).includes('<b>'),false);assert.equal(slashResultHtml({line:'/x',text:'<img>'},h).includes('<img>'),false)
})

test('docs/commands.md 与实际命令一致；改了命令要重新生成',async()=>{
 const {commandReference,REFERENCE_PATH}=await import('../../scripts/command-reference.mjs')
 assert.equal(readFileSync(REFERENCE_PATH,'utf8').replace(/\r\n/g,'\n'),commandReference(),'运行 node scripts/command-reference.mjs')
})

test('/check 只处理自己的批准请求，不替别的任务做决定；没批准时标明在等批准',async t=>{
 const f=rig(t);await f.run('/add-dir web');await f.run('/config commands ask');const asked=[],api=f.c.api,handle=api.handle
 api.handle=async a=>{if(a.op==='approvals')return [{id:'cmd-999',kind:'command',chat:987654,run:999,program:'npm',args:['x']},...await handle.call(api,a)];if(a.op==='approvalDecide')asked.push(a);return handle.call(api,a)}
 f.yes=false
 const r=await f.run('/test');assert.equal(asked.some(a=>a.id==='cmd-999'),false);assert.equal(asked.length,1);assert.deepEqual([r.ok,r.exit],[false,'approval'])
})
