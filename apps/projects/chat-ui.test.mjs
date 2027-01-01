import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,utimesSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathText,paletteHtml,splitFiles,userBodyHtml,canPreview,durationText,fileKind,groupChats,madeHtml,quoteText,splitQuote,startersHtml,stepsHtml,stepsOf,tocHtml,tocItems,unansweredId,usesOutside} from './public/chat-ui.js'
import {nextIdeasHtml,nextIdeasSettingsHtml,settingsHtml,messages} from './public/app.js'
import {setLangValue,t} from './public/i18n.js'
import {listMade,revealFile} from './made-files.mjs'
import {createWeb} from './web.mjs'
import {openStore} from './store.mjs'

const dirOf=t=>{const d=mkdtempSync(join(realpathSync.native(tmpdir()),'ph-chat-'));t.after(()=>rmSync(d,{recursive:true,force:true}));return d}
test('步骤：每步有图标，失败原因并进那一步，外部文字按文本显示',()=>{
 const text=e=>e.type==='tool_started'?e.data.name+'<b>':e.type==='tool_result'&&!e.data.ok?'timeout':''
 const steps=stepsOf([{type:'tool_started',data:{name:'read_file'}},{type:'tool_result',data:{ok:true}},{type:'tool_started',data:{name:'web_search'}},{type:'tool_result',data:{ok:false}},{type:'tool_started',data:{name:'mcp__github__x'}}],text)
 assert.deepEqual(steps.map(s=>[s.icon,s.bad,s.note]),[['file',false,''],['globe',true,'timeout'],['plug',false,'']])
 const html=stepsHtml(steps);assert.equal(html.match(/<svg/g).length,3);assert.doesNotMatch(html,/<b>/)
 setLangValue('en');assert.deepEqual([400,42e3,180e3,3900e3].map(durationText),['1 s','42 s','3 min','1 h 5 min'])
})
test('没有回答的那句话：只有后面全是失败提示才算',()=>{
 const m=(id,role)=>({id,role})
 assert.equal(unansweredId([m(1,'user')]),1);assert.equal(unansweredId([m(1,'user'),m(2,'error')]),1)
 for(const list of [[],[m(1,'user'),m(2,'codex')],[m(1,'user'),m(2,'pending')]])assert.equal(unansweredId(list),null)
})
test('重发：沿用原来那句话，去掉失败提示，不多出一条；已有回答时拒绝',t=>{
 const s=openStore(join(dirOf(t),'a.sqlite'))
 const chat=s.call({op:'newStandalone'}),bodies=()=>s.call({op:'state',scope:'standalone',chat}).messages.map(m=>[m.role,m.body])
 const first=s.begin({project:null,chat,agent:'codex',text:'你好'});s.finish(null,chat,first,'error','没额度')
 const id=s.call({op:'state',scope:'standalone',chat}).messages[0].id
 const again=s.begin({project:null,chat,agent:'api-auto',resend:id});assert.deepEqual(bodies().map(x=>x[0]),['user','pending'])
 s.finish(null,chat,again,'api-auto','在');assert.deepEqual(bodies(),[['user','你好'],['api-auto','在']])
 assert.throws(()=>s.begin({project:null,chat,agent:'codex',resend:id}),/不能重发/)
 const next=s.call({op:'newStandalone'});s.call({op:'message',scope:'standalone',chat:next,text:quoteText('引用的话','这句才是标题')});assert.equal(s.call({op:'state',scope:'standalone',chat:next}).thread.title,'这句才是标题');s.close()
})
test('做出的文件：只列这一轮改动过的，敏感文件与依赖目录不出现；成品做卡片，代码收成一行',async t=>{
 const d=dirOf(t),now=Date.now(),put=(f,at)=>{writeFileSync(join(d,f),'x');utimesSync(join(d,f),at/1000,at/1000)}
 mkdirSync(join(d,'node_modules'));put('old.md',now-60e3);put('page.html',now);put('a.js',now);put('.env',now);put('node_modules/x.js',now)
 const made=await listMade(d,{since:now-5e3,until:now+5e3});assert.deepEqual(made.files.map(f=>f.path).sort(),['a.js','page.html'])
 setLangValue('en');const html=madeHtml(made,7)
 assert.match(html,/class="file-card"[\s\S]*page\.html/);assert.match(html,/<details class="made-more">[\s\S]*a\.js/);assert.equal(madeHtml({files:[]},1),'')
 assert.doesNotMatch(madeHtml({files:[{path:'<img src=x>.html',size:1}],total:1},1),/<img/)
 assert.deepEqual([canPreview('a.HTML'),canPreview('b.pptx'),fileKind('c.xlsx').kind],[true,false,'sheet'])
 const ran=[];await revealFile(d,'page.html',{platform:'linux',run:(...a)=>{ran.push(a);return {on:()=>({unref(){}})}}});assert.deepEqual(ran[0].slice(0,2),['xdg-open',[d]])
 await assert.rejects(revealFile(d,'../x',{run:()=>{throw Error('不该运行')}}))
})
test('网页成品放在沙箱里：读不到别的文件，不能发请求，外部资源要同意才放行，过期就失效',async t=>{
 const d=dirOf(t),site=join(d,'site');mkdirSync(site);writeFileSync(join(site,'i.html'),'<p>hi</p>');writeFileSync(join(d,'secret.txt'),'no');writeFileSync(join(site,'.env'),'K=1')
 let at=1e9;const web=createWeb({dir:d,run:async()=>'',explain:()=>({}),now:()=>at});web.listening(4999)
 const get=async url=>{const h={};let code=200,body='';const res={setHeader:(k,v)=>{h[k]=v},writeHead:c=>{code=c;return res},end:b=>{body=String(b??'')}};await web.handle({method:'GET',url,headers:{host:'127.0.0.1:4999'}},res);return {code,body,csp:h['Content-Security-Policy']}}
 const v=web.view({root:site,path:'i.html'}),r=await get(v.path);assert.deepEqual([r.code,r.body],[200,'<p>hi</p>'])
 assert.match(r.csp,/^sandbox allow-scripts;/);assert.match(r.csp,/connect-src 'none'/);assert.doesNotMatch(r.csp,/ https:;| https: |allow-same-origin/)
 const base=v.path.slice(0,-'i.html'.length);for(const p of ['..%2fsecret.txt','.env','%2e%2e/secret.txt','none'])assert.equal((await get(base+p)).code,404,p)
 assert.match((await get(web.view({root:site,path:'i.html',external:true}).path)).csp,/ https:/)
 at+=3*3600e3;assert.equal((await get(v.path)).code,404)
 assert.equal(usesOutside('<script src="https://cdn.x/a.js">'),true);assert.equal(usesOutside('<a href="https://x">x</a><script src="a.js">'),false)
})
test('列表分组、引用、目录、常用开头',()=>{
 const now=new Date(2026,5,15,12).getTime(),g=groupChats([{id:1,pin:1,updated:0},{id:2,updated:now},{id:3,updated:now-3*864e5},{id:4,updated:now-30*864e5}],now)
 assert.deepEqual(g.map(([k,l])=>[k,l[0].id]),[['pinned',1],['today',2],['week',3],['older',4]])
 const body=quoteText('第一行\n第二行','为什么？');assert.deepEqual(splitQuote(body),{quote:'第一行\n第二行',text:'为什么？'})
 assert.deepEqual(splitQuote('> 只是引用'),{quote:'',text:'> 只是引用'})
 const items=tocItems([1,2,3,4].map(id=>({id,role:'user',body:body})).concat({id:9,role:'codex',body:'x'}));assert.equal(items.length,4);assert.equal(items[0].text,'为什么？')
 assert.match(tocHtml(items),/data-go="tocGo"/);assert.equal(tocHtml(items.slice(1)),'');assert.equal(startersHtml().match(/idea ghost/g).length,4)
 const ideas=startersHtml({items:[{title:'<b>',prompt:'a"b',fresh:true},{title:'t2',prompt:'p2'}]});assert.equal(ideas.match(/data-go="starter"/g).length,2);assert.equal(ideas.match(/<i>/g).length,1);assert.ok(!ideas.includes('<b>'));assert.match(ideas,/data-go="ideasMore"/)
})
test('常用开头和重发带的是文字编号，点击时不能当成数字',()=>{
 const line=readFileSync(new URL('./public/app.js',import.meta.url),'utf8').split('\n').find(l=>l.includes('keepRaw=['))
 for(const id of ['starter','resend','cmdk','pickAgent'])assert.ok(line.includes("'"+id+"'"),id)
})
test('带引用和附件的消息：各部分分开显示，路径按文本处理；旧消息里的文件内容照样收成一行',()=>{
 setLangValue('en')
 const body=quoteText('<i>q</i>','看这个')+pathText({path:'D:\\<i>资料</i>',dir:true})+pathText({path:'/home/a/<script>.csv',dir:false})
 const {quote,text}=splitQuote(body),r=splitFiles(text);assert.deepEqual([quote,r.text,r.paths.map(p=>p.dir)],['<i>q</i>','看这个',[true,false]])
 const html=userBodyHtml(body);assert.doesNotMatch(html,/<script>|<i>/);assert.match(html,/class="quoted"/);assert.equal(html.match(/class="attach file-ref"/g).length,2)
 assert.match(userBodyHtml('看\n\n<<<file a.txt\nx\nfile>>>'),/<details class="sent-file">/)
 assert.equal(userBodyHtml('普通一句 <b>'),'普通一句 &lt;b&gt;')
 assert.match(paletteHtml(''),/data-id="settings"/);assert.doesNotMatch(paletteHtml('sett'),/newProject/);assert.equal(paletteHtml('zzz'),'')
})
test('答完建议：空列表不占位，文字转义，最多三条，设置开关默认打开',()=>{
 setLangValue('en')
 assert.equal(nextIdeasHtml([]),'');assert.equal(nextIdeasHtml(null),'');assert.equal(nextIdeasHtml(['','  ']),'')
 const html=nextIdeasHtml(['<b>go</b>','a"b','third','fourth'])
 assert.equal(html.match(/data-go="nextIdea"/g).length,3)
 assert.ok(!html.includes('<b>'));assert.match(html,/&lt;b&gt;go&lt;\/b&gt;/)
 assert.match(html,/title="a&quot;b"/);assert.match(html,/aria-label="/)
 assert.doesNotMatch(html,/style="/)
 assert.doesNotMatch(messages({messages:[{id:1,role:'codex',body:'hi',created:1}]}),/next-ideas/)
 const on=nextIdeasSettingsHtml({});assert.match(on,/id="next-ideas-on"[^>]*checked/);assert.ok(on.includes(t('nextIdeas.label')));assert.ok(on.includes('title="'+t('nextIdeas.hint')+'"'))
 assert.doesNotMatch(nextIdeasSettingsHtml({nextIdeas:false}),/checked/)
 assert.match(settingsHtml('general',false,{settings:{tools:{}}}),/id="next-ideas-on"/)
 setLangValue('zh')
 assert.equal(t('nextIdeas.label'),'答完给下一步建议');assert.equal(t('nextIdeas.hint'),'每次答完多用一次模型，用量很小。')
 setLangValue('en')
 assert.equal(t('nextIdeas.label'),'Suggest next steps')
 const src=readFileSync(new URL('./public/app.js',import.meta.url),'utf8')
 assert.match(src,/op:'nextIdeas'/);assert.match(src,/op:'setTools',nextIdeas:/)
 assert.match(src,/fillDraftFromIdea/);assert.match(src,/case 'starter':[\s\S]*fillDraftFromIdea/)
 assert.match(src,/case 'nextIdea':[\s\S]*fillDraftFromIdea/)
 assert.doesNotMatch(src,/<[a-z][^<>]* style="/)
})
