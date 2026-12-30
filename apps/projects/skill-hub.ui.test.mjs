import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createSkillHub,filterMine,freshHub,hubNavHtml,localHtml,localRows,onlineHtml,originText,pickOf} from './public/skill-hub.js'
import {DICT,setLangValue} from './public/i18n.js'

const variant=(id,label,updated,also=[])=>({id,label,source:label.toLowerCase(),updated,also})
const scan=()=>({total:3,sources:[{id:'grok',label:'Grok',count:2},{id:'pi',label:'Pi',count:2}],skills:[
 {name:'slides',description:'make slides',installed:false,hasScripts:true,variants:[variant('v-new','Grok',2e12),variant('v-old','Pi',1e12)]},
 {name:'notes',description:'meeting notes',installed:true,hasScripts:false,variants:[variant('n1','Pi',1e12)]},
 {name:'<img src=x>',description:'<script>',installed:false,hasScripts:false,variants:[variant('x','Grok',1e12)]}]})
const make=(rpc,confirm=async()=>true)=>{
 const h=freshHub(),calls=[],views=[],asked=[];let paints=0
 const hub=createSkillHub({state:h,project:()=>7,paint:()=>{paints++},setView:v=>views.push(v),confirm:async(...a)=>{asked.push(a);return confirm(...a)},
  rpc:async q=>{calls.push(q);return rpc(q)}})
 return {h,hub,calls,views,asked,paints:()=>paints}
}
const el=(hub,value='')=>({dataset:{hub,value}})

test('三个分区、文案与转义：扫描结果里的标签不会变成网页元素',()=>{
 setLangValue('zh')
 for(const k of Object.keys(DICT.en).filter(k=>k.startsWith('hub.')))assert.ok(DICT.zh[k],k)
 const h=freshHub();h.local=scan();h.onlyNew=false
 assert.match(hubNavHtml(h),/从本机导入/)
 const html=localHtml(h)
 assert.doesNotMatch(html,/<img src=x>|<script>/)
 assert.match(html,/含脚本/)
 assert.match(html,/最新/)
 const online=freshHub();online.online.items=[{source:'skillhub',owner:'<b>',slug:'s',name:'<i>n</i>',description:'<u>d</u>',downloads:12000,needsKey:true}]
 assert.doesNotMatch(onlineHtml(online,[]),/<b>|<i>n|<u>/)
 assert.match(onlineHtml(online,[]),/1\.2 万/)
 assert.equal(originText({kind:'builtin'}),'自带')
})

test('多版本默认最新、可改版本；按来源和是否已导入筛选',()=>{
 const h=freshHub();h.local=scan()
 assert.deepEqual(localRows(h).map(s=>s.name),['slides','<img src=x>'])
 assert.equal(pickOf(h.local.skills[0],h).variant,'v-new')
 h.variants.set('slides','v-old')
 assert.equal(pickOf(h.local.skills[0],h).variant,'v-old')
 h.source='pi';h.onlyNew=false
 assert.deepEqual(localRows(h).map(s=>s.name),['slides','notes'])
})

test('一键导入只带没装过的；导入所选碰到已安装的先问，拒绝就不动',async()=>{
 const f=make(q=>q.op==='skillsLocal'?scan():{imported:q.picks.map(p=>p.name),skipped:[],view:{active:[]}},async()=>false)
 await f.hub.open('local')
 await f.hub.click(el('importAll'))
 assert.deepEqual(f.calls.at(-1).picks.map(p=>p.name),['slides','<img src=x>'])
 assert.equal(f.calls.at(-1).overwrite,false)
 assert.equal(f.calls.at(-1).project,7)
 assert.equal(f.views.length,1)
 assert.ok(f.h.note)
 f.h.picked.add('notes')
 const before=f.calls.length
 await f.hub.click(el('importPicked'))
 assert.equal(f.asked.length,1)
 assert.equal(f.calls.length,before)
})

test('在线安装：未通过检测时先确认再带 confirm 重发；拒绝后不安装；失败写明原因',async()=>{
 let ok=false
 const item={source:'clawhub',owner:'o',slug:'deck',name:'Deck',description:'d',downloads:1}
 const f=make(q=>{
  if(q.op==='skillCategories')return {items:[]}
  if(q.op==='skillSearch')return {items:[item],total:1}
  if(!q.confirm)return {needsConfirm:true,name:'deck',security:{status:'warn',text:'<b>net</b>'},exists:true,files:2}
  return {view:{active:[]},hasScripts:true}
 },async(title,html)=>{assert.doesNotMatch(html,/<b>/);return ok})
 await f.hub.open('online')
 await f.hub.click(el('install','clawhub/o/deck'))
 assert.equal(f.calls.filter(q=>q.op==='skillInstall').length,1)
 assert.equal(f.views.length,0)
 assert.equal(f.h.installing,'')
 ok=true
 await f.hub.click(el('install','clawhub/o/deck'))
 assert.equal(f.calls.at(-1).confirm,true)
 assert.equal(f.views.length,1)
 const bad=make(q=>{if(q.op==='skillInstall')throw Error('Skill 目录响应太慢，请稍后重试');return q.op==='skillSearch'?{items:[item],total:1}:{items:[]}})
 await bad.hub.open('online')
 await bad.hub.click(el('install','clawhub/o/deck'))
 assert.match(bad.h.note,/响应太慢/)
})

test('较晚发出的搜索说了算：慢返回的旧结果不会盖住新结果',async()=>{
 const wait=[],f=make(q=>q.op==='skillCategories'?{items:[]}:new Promise(r=>wait.push({q,r})))
 const a=f.hub.open('online')
 f.hub.input({id:'hub-online-q',value:'ppt',dataset:{}})
 const b=f.hub.submit()
 wait[1].r({items:[{owner:'o',slug:'new',name:'new'}],total:1});await b
 wait[0].r({items:[{owner:'o',slug:'old',name:'old'}],total:1});await a
 assert.deepEqual(f.h.online.items.map(s=>s.slug),['new'])
})

test('我的 Skill：搜索过滤，只先画一部分并如实给出总数；删除前要确认',async()=>{
 const h=freshHub(),view={active:Array.from({length:50},(_,i)=>({name:'s'+i})),staged:[],discarded:[]}
 const v=filterMine(view,h)
 assert.equal(v.active.length,40);assert.equal(v.activeTotal,50);assert.equal(v.more,10)
 h.q='s49'
 assert.deepEqual(filterMine(view,h).active.map(s=>s.name),['s49'])
 const f=make(()=>({active:[]}),async()=>false)
 await f.hub.click(el('remove','s1'))
 assert.equal(f.calls.length,0)
})
