import {test} from 'node:test'
import assert from 'node:assert/strict'
import {webSearch} from './websearch.mjs'

// 离线测试：fetchImpl 全部注入，不真实联网。
const rss=items=>'<?xml version="1.0" encoding="utf-8"?><rss><channel>'+items.map(x=>'<item>'+x+'</item>').join('')+'</channel></rss>'
const item=(title,link,description)=>'<title>'+title+'</title><link>'+link+'</link><description>'+description+'</description>'
const okFetch=xml=>async()=>({ok:true,status:200,text:async()=>xml})

test('解析 RSS 的标题/链接/摘要，解码实体与 CDATA，去掉 HTML 标签',async()=>{
  const xml=rss([item('测试查询 标题 &amp; 说明','https://example.com/a','测试查询 &lt;b&gt;摘要&lt;/b&gt; 价格&#20803;起 &#x5143; &quot;引号&quot; &apos;单引号&apos;')])
  const r=await webSearch('测试查询',{fetchImpl:okFetch(xml)})
  assert.equal(r.query,'测试查询')
  assert.equal(r.results.length,1)
  assert.equal(r.results[0].title,'测试查询 标题 & 说明')
  assert.equal(r.results[0].url,'https://example.com/a')
  assert.equal(r.results[0].snippet,'测试查询 摘要 价格元起 元 "引号" \'单引号\'')
  const cdata=rss([item('<![CDATA[CDATA 标题]]>','https://example.com/b','<![CDATA[<p>CDATA 摘要</p>]]>')])
  const c=await webSearch('q',{fetchImpl:okFetch(cdata)})
  assert.equal(c.results[0].title,'CDATA 标题')
  assert.equal(c.results[0].snippet,'CDATA 摘要')
})

test('按 URL 去重、limit 限制、只保留 http/https 链接',async()=>{
  const xml=rss([
    item('一','https://example.com/a','s1'),
    item('重复','https://example.com/a','s2'),
    item('二','http://example.com/b','s3'),
    item('非法','javascript:alert(1)','s4'),
    item('非法2','ftp://example.com/c','s5'),
    item('三','https://example.com/c','s6')
  ])
  const all=await webSearch('q',{fetchImpl:okFetch(xml),limit:10})
  assert.deepEqual(all.results.map(x=>x.url),['https://example.com/a','http://example.com/b','https://example.com/c'])
  const limited=await webSearch('q',{fetchImpl:okFetch(xml),limit:2})
  assert.equal(limited.results.length,2)
})

test('查询编码、语言参数与超长查询截断',async()=>{
  const seen=[]
  const fetchImpl=async(url,init)=>{
    seen.push({url,init})
    return {ok:true,status:200,text:async()=>rss([])}
  }
  await webSearch('最新版本 & 价格',{fetchImpl})
  assert.ok(seen[0].url.startsWith('https://www.bing.com/search?format=rss&q='))
  assert.ok(seen[0].url.includes(encodeURIComponent('最新版本 & 价格')))
  assert.ok(seen[0].url.includes('setlang=zh-Hans')&&seen[0].url.includes('mkt=zh-CN'))
  assert.equal(seen[0].init.redirect,'error')
  assert.match(seen[0].init.headers['User-Agent'],/Mozilla/)
  assert.ok(seen[0].init.signal)
  const long='词'.repeat(300)
  const r=await webSearch(long,{fetchImpl})
  assert.equal(r.query.length,200)
  assert.ok(seen[1].url.includes(encodeURIComponent('词'.repeat(200))))
  await assert.rejects(webSearch('  ',{fetchImpl}),/搜索词不能为空/)
  await assert.rejects(webSearch(42,{fetchImpl}),/搜索词不能为空/)
})

test('标题/摘要截断与空白整理',async()=>{
  const xml=rss([item('题'.repeat(300),'https://example.com/a','摘'.repeat(800)+'   多余\n\t空白')])
  const r=await webSearch('q',{fetchImpl:okFetch(xml)})
  assert.equal(r.results[0].title.length,200)
  assert.equal(r.results[0].snippet.length,500)
  assert.ok(!/\s{2,}/.test(r.results[0].snippet))
})

test('非 200、超时与网络异常抛简短中文错误，不泄露内部细节',async()=>{
  await assert.rejects(webSearch('q',{fetchImpl:async()=>({ok:false,status:503})}),/搜索服务暂时不可用/)
  await assert.rejects(webSearch('q',{fetchImpl:async()=>{const e=Error('aborted');e.name='TimeoutError';throw e}}),/搜索超时/)
  await assert.rejects(webSearch('q',{fetchImpl:async()=>{const e=Error('aborted');e.name='AbortError';throw e}}),/搜索超时/)
  await assert.rejects(webSearch('q',{fetchImpl:async()=>{throw Error('getaddrinfo ENOTFOUND www.bing.com')}}),/无法连接搜索服务/)
  await assert.rejects(webSearch('q',{fetchImpl:async()=>({ok:true,text:async()=>{throw Error('broken')}})}),/无法读取/)
  // 空结果不算失败
  const empty=await webSearch('q',{fetchImpl:okFetch(rss([]))})
  assert.deepEqual(empty.results,[])
})

test('关键词对不上的 RSS 条目丢掉，只蹭到一个泛词也不保留',async()=>{
  const xml=rss([
    item('EGO Restaurant','https://ego-restaurant.example/menu','dining'),
    item('citrolabs ego-lite browser agent','https://github.com/citrolabs/ego-lite','Ego browser for AI agents'),
    item('完全无关','https://example.org/other','nothing')
  ])
  const r=await webSearch('Ego browser AI agent MCP',{fetchImpl:okFetch(xml),limit:8})
  assert.deepEqual(r.results.map(x=>x.url),['https://github.com/citrolabs/ego-lite'])
})