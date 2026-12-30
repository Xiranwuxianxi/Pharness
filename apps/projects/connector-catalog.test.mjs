import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SERVICES,SERVICE_CATEGORIES,findServices,serviceBySlug,serviceSpec} from './connector-catalog.mjs'
import {connectView} from './connect-request.mjs'

test('目录里的每一项都能直接用：名称唯一、中英文齐全、方案通过校验、只连官方 https 地址',()=>{
 const seen=new Set()
 for(const s of SERVICES){
  assert.equal(seen.has(s.slug),false,'重复 '+s.slug);seen.add(s.slug)
  assert.ok(SERVICE_CATEGORIES.includes(s.category),s.slug)
  assert.ok(s.name&&s.summary&&s.summaryZh,'文案 '+s.slug)
  const spec=serviceSpec(s)
  assert.equal(spec.known,true);assert.equal(spec.name,'cx-'+s.slug)
  if(spec.transport==='http')assert.match(spec.url,/^https:\/\//,s.slug)
  // 每个要填的东西都说清楚是什么；密钥类还要说去哪里拿。
  for(const f of spec.fields){assert.ok(f.label&&f.labelZh,s.slug+' '+f.key);if(f.secret&&!f.optional)assert.ok(f.help||s.docs,s.slug+' '+f.key)}
  if(spec.auth==='login'||spec.auth==='none')assert.equal(spec.fields.filter(f=>!f.optional).length,0,s.slug)
  assert.ok(connectView(spec).target,s.slug)
 }
 assert.ok(SERVICES.length>=130)
 for(const c of SERVICE_CATEGORIES)assert.ok(SERVICES.some(s=>s.category===c),c)
})
test('用户点名要的邮箱和谷歌全家桶都在，中英文都找得到',()=>{
 for(const [q,slug] of [['谷歌邮箱','gmail'],['gmail','gmail'],['QQ 邮箱','qq-mail'],['notion','notion'],['飞书','feishu']]){
  const hits=findServices(q,12).map(s=>s.slug);assert.ok(hits.includes(slug),q+' → '+hits)
 }
 assert.ok(SERVICES.filter(s=>s.category==='google').length>=8)
 assert.equal(serviceBySlug('../evil'),null);assert.equal(serviceBySlug('cx-gmail')?.slug,'gmail')
})
