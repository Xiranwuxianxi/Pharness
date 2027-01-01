import {test} from 'node:test'
import assert from 'node:assert/strict'
import {filterHits,looseHits,scoreHit} from './browser.mjs'
import {githubKeywords,looksLikeSoftware,mergeResults,openSearch} from './search-open.mjs'

const json=(data,status=200)=>({
 ok:status>=200&&status<300,status,
 headers:{get:n=>n.toLowerCase()==='content-type'?'application/json':n.toLowerCase()==='content-length'?String(JSON.stringify(data).length):null},
 text:async()=>JSON.stringify(data)
})

test('多词查询：只蹭到 ego 的餐厅和电动工具丢掉，真正相关的留下并按相关度排序',()=>{
 const rows=[
  {title:'EGO Restaurant downtown',url:'https://ego-restaurant.example/menu',snippet:'best ego dining'},
  {title:'EGO Power+ blower',url:'https://egopower.example/tools',snippet:'ego 56V tools'},
  {title:'citrolabs/ego-lite',url:'https://github.com/citrolabs/ego-lite',snippet:'Ego browser for AI agents with MCP'},
  {title:'unrelated weather',url:'https://weather.example/today',snippet:'sunny'}
 ]
 const kept=filterHits('Ego browser AI agent MCP',rows,new Set(),8)
 assert.deepEqual(kept.map(x=>x.url),['https://github.com/citrolabs/ego-lite'])
 assert.equal(scoreHit('Ego browser AI agent MCP',rows[0]).distinct,1)
})

test('一个词都没命中时返回空结果，不再走 looseHits 兜底',()=>{
 const rows=[{title:'完全无关的页面',url:'https://example.org/other',snippet:'nothing here'}]
 assert.deepEqual(filterHits('Ego 浏览器 AI',rows),[])
 assert.equal(filterHits('Ego 浏览器 AI',rows).some(x=>x.weak),false)
})

test('单词、网址、报错原文和中文长句不会被误杀',()=>{
 assert.equal(filterHits('ego',[{title:'ego-lite',url:'https://github.com/citrolabs/ego-lite',snippet:'browser'}]).length,1)
 const urlHits=filterHits('https://github.com/citrolabs/ego-lite',[{title:'GitHub',url:'https://github.com/citrolabs/ego-lite',snippet:'repo'}])
 assert.equal(urlHits.length,1)
 const err=filterHits('TypeError: Cannot read properties of undefined',[{title:'TypeError: Cannot read properties of undefined',url:'https://stackoverflow.com/q/1',snippet:'Cannot read properties of undefined reading map'}])
 assert.equal(err.length,1)
 const zh=filterHits('请帮我查一下上海最低工资标准是多少',[{title:'上海最低工资标准',url:'https://www.shanghai.gov.cn/nw123',snippet:'上海市最低工资标准调整'}])
 assert.equal(zh.length,1)
})

test('标题命中高于只在摘要或网址里命中',()=>{
 const rows=[
  {title:'other page',url:'https://example.com/ego-browser',snippet:'notes'},
  {title:'notes',url:'https://example.com/a',snippet:'ego browser guide'},
  {title:'ego browser handbook',url:'https://example.com/b',snippet:'guide'}
 ]
 const kept=filterHits('ego browser',rows,new Set(),8)
 assert.equal(kept[0].url,'https://example.com/b')
})

test('looksLikeSoftware 与 GitHub 关键词会去掉 mcp/server/官网 这类修饰',()=>{
 assert.equal(looksLikeSoftware('Ego browser AI agent MCP'),true)
 assert.equal(looksLikeSoftware('Ego 浏览器 AI'),true)
 assert.equal(looksLikeSoftware('上海最低工资标准'),false)
 assert.deepEqual(githubKeywords('Ego browser AI agent MCP 官网 连接'),['ego','browser','ai','agent'])
})

test('openSearch 并行问维基、GitHub、npm，请求头不伪装浏览器，摘要带星数和日期',async()=>{
 const seen=[]
 const fetchImpl=async(url,init)=>{
  seen.push({url,init})
  if(String(url).includes('api.github.com'))return json({items:[{full_name:'citrolabs/ego-lite',html_url:'https://github.com/citrolabs/ego-lite',description:'browser for AI agents',stargazers_count:128,updated_at:'2026-12-01T00:00:00Z'}]})
  if(String(url).includes('registry.npmjs.org'))return json({objects:[{package:{name:'ego-lite',version:'1.0.0',description:'ego browser',date:'2026-11-02T00:00:00Z',links:{npm:'https://www.npmjs.com/package/ego-lite'}}}]})
  if(String(url).includes('wikipedia.org'))return json({query:{search:[{title:'Ego-lite',snippet:'<span class="searchmatch">Ego</span> browser for agents'}]}})
  throw Error('unexpected '+url)
 }
 const r=await openSearch('Ego browser AI agent MCP',{fetchImpl,limit:6})
 assert.equal(r.query,'Ego browser AI agent MCP')
 assert.ok(r.results.some(x=>x.url==='https://github.com/citrolabs/ego-lite'&&x.source==='github'&&/★ 128/.test(x.snippet)&&/updated 2026-12-01/.test(x.snippet)))
 assert.ok(r.results.every(x=>x.url.startsWith('https://')))
 assert.ok(seen.length>=3)
 for(const x of seen){
  assert.equal(x.init.redirect,'error')
  assert.equal(x.init.headers['User-Agent'],'Pharness')
  assert.doesNotMatch(x.init.headers['User-Agent'],/Mozilla|Chrome|Safari/)
 }
 const github=seen.find(x=>x.url.includes('api.github.com'))
 assert.match(github.url,/q=ego(\+|%20)browser/)
 assert.doesNotMatch(decodeURIComponent(github.url),/\bmcp\b/)
 assert.equal(github.init.headers.Accept,'application/vnd.github+json')
 assert.ok(seen.some(x=>x.url.startsWith('https://en.wikipedia.org/w/api.php')))
})

test('中文查询走中文维基；不像软件时不问 GitHub 和 npm',async()=>{
 const seen=[]
 const fetchImpl=async(url,init)=>{
  seen.push({url,init})
  return json({query:{search:[{title:'上海市',snippet:'上海最低工资'}]}})
 }
 const r=await openSearch('上海最低工资标准',{fetchImpl})
 assert.equal(seen.length,1)
 assert.ok(seen[0].url.startsWith('https://zh.wikipedia.org/w/api.php'))
 assert.ok(r.attempts.some(a=>a.via==='github'&&a.why==='skipped_not_software'))
 assert.ok(r.results[0].url.startsWith('https://zh.wikipedia.org/wiki/'))
})

test('GitHub 没有结果时减词重试一次；403/429 记下原因且不再请求',async()=>{
 let github=0
 const emptyThenHit=async(url)=>{
  if(String(url).includes('wikipedia.org'))return json({query:{search:[]}})
  if(String(url).includes('registry.npmjs.org'))return json({objects:[]})
  github++
  if(github===1)return json({items:[]})
  return json({items:[{full_name:'citrolabs/ego-lite',html_url:'https://github.com/citrolabs/ego-lite',description:'ego browser',stargazers_count:1,updated_at:'2026-01-01T00:00:00Z'}]})
 }
 const ok=await openSearch('Ego browser AI agent',{fetchImpl:emptyThenHit})
 assert.equal(github,2)
 assert.ok(ok.attempts.some(a=>a.via==='github'&&a.why==='retry_fewer_keywords'))
 assert.ok(ok.results.some(x=>x.source==='github'))

 let blocked=0
 const forbid=async(url)=>{
  if(String(url).includes('api.github.com')){blocked++;return json({message:'no'},403)}
  if(String(url).includes('registry.npmjs.org'))return json({message:'slow'},429)
  return json({query:{search:[]}})
 }
 const r=await openSearch('Ego browser',{fetchImpl:forbid})
 assert.equal(blocked,1)
 assert.ok(r.attempts.some(a=>a.via==='github'&&a.why==='http_403'))
 assert.ok(r.attempts.some(a=>a.via==='npm'&&a.why==='http_429'))
})

test('超过 1MB、非 https 链接和跳转错误都丢弃',async()=>{
 const huge='{"items":['+'{"full_name":"x"}'.repeat(80000)+']}'
 assert.ok(huge.length>1024*1024)
 const fetchImpl=async(url)=>{
  if(String(url).includes('api.github.com'))return {ok:true,status:200,headers:{get:()=>null},text:async()=>huge}
  if(String(url).includes('registry.npmjs.org'))return json({objects:[{package:{name:'bad',links:{npm:'http://www.npmjs.com/package/bad'}}}]})
  if(String(url).includes('wikipedia.org')){
   const e=Error('redirect');e.name='TypeError';throw e
  }
  return json({})
 }
 const r=await openSearch('ego browser',{fetchImpl})
 assert.ok(r.attempts.some(a=>a.via==='github'&&a.why==='too_large'))
 assert.ok(r.attempts.some(a=>a.via==='wikipedia'&&(a.why==='redirect'||a.why==='unreachable')))
 assert.equal(r.results.some(x=>x.url.startsWith('http://')),false)
})

test('mergeResults 按相关度去重，同一站点最多 3 条',()=>{
 const lists=[
  [
   {title:'ego browser one',url:'https://example.com/1',snippet:'ego browser',source:'a'},
   {title:'ego browser two',url:'https://example.com/2',snippet:'ego browser',source:'a'},
   {title:'ego browser three',url:'https://example.com/3',snippet:'ego browser',source:'a'},
   {title:'ego browser four',url:'https://example.com/4',snippet:'ego browser',source:'a'}
  ],
  [
   {title:'ego browser one again',url:'https://example.com/1',snippet:'ego browser',source:'b'},
   {title:'ego browser agent handbook',url:'https://github.com/citrolabs/ego-lite',snippet:'ego browser agent mcp',source:'github'},
   {title:'无关',url:'https://other.example/x',snippet:'nothing',source:'c'}
  ]
 ]
 const merged=mergeResults('ego browser',lists,6)
 assert.equal(merged.filter(x=>x.url==='https://example.com/1').length,1)
 assert.equal(merged.filter(x=>x.url.startsWith('https://example.com/')).length,3)
 assert.equal(merged.some(x=>x.url==='https://other.example/x'),false)
 assert.ok(merged.some(x=>x.url==='https://github.com/citrolabs/ego-lite'))
 assert.ok(scoreHit('ego browser',{title:'ego browser agent handbook',url:'https://github.com/citrolabs/ego-lite',snippet:'ego browser agent mcp'}).score>=scoreHit('ego browser',{title:'ego browser one',url:'https://example.com/1',snippet:'ego browser'}).score)
})

test('looseHits 仍可被旧模块调用，但内置过滤不再依赖它给弱结果',()=>{
 const weak=looseHits([{title:'x',url:'https://example.org/x',snippet:'y'}])
 assert.equal(weak[0].weak,true)
 assert.deepEqual(filterHits('tauri release',[{title:'x',url:'https://example.org/x',snippet:'y'}]),[])
})

test('两个词只中一个长词时，没有更好的结果才留下；三个字母以内的不算',()=>{
 const one={title:'iPhone 官网',url:'https://www.apple.com/iphone/',snippet:'x'},both={title:'iPhone 16 报价',url:'https://a.example/1',snippet:'iPhone 16 价格一览'}
 assert.deepEqual(filterHits('iPhone 16 价格',[one]).map(x=>x.url),[one.url])
 assert.deepEqual(filterHits('iPhone 16 价格',[one,both]).map(x=>x.url),[both.url])
 assert.deepEqual(filterHits('ego browser',[{title:'EGO 餐厅',url:'https://ego.example/',snippet:'dinner'}]),[])
})
