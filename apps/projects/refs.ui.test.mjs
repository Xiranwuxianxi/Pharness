import {test} from 'node:test'
import assert from 'node:assert/strict'
import {collectRefs,refsPillHtml,refsPanelHtml,refUi,wantsRunEvents} from './public/app.js'
import {setLangValue} from './public/i18n.js'

// 输入框旁的参考提示：只读列出这一轮实际带进上下文的摘要与索引条目，可当次剔除，不弹任何确认框。
const events=[
 {type:'accepted',data:{}},
 {type:'context_refs',data:{summaryTitle:'早期讨论',summaryCovered:12,summaryChars:340,excluded:0}},
 {type:'context_refs',data:{recall:[{id:7,kind:'run',title:'修启动超时',at:'2026-12-29T01:02:03.000Z'},{id:7,kind:'run',title:'重复项',at:'x'}]}},
 {type:'model_waiting',data:{}}
]
const reset=()=>{refUi.refs=[];refUi.excluded.clear();refUi.open=false}

test('只汇总真实的参考条目，重复与非法数据不进来',()=>{
 const refs=collectRefs(events)
 assert.deepEqual(refs.map(r=>r.key),['summary','index:7'])
 assert.deepEqual(refs[0],{key:'summary',kind:'summary',title:'早期讨论',covered:12,chars:340})
 assert.equal(refs[1].title,'修启动超时')
 assert.deepEqual(collectRefs(null),[])
 assert.deepEqual(collectRefs([{type:'context_refs',data:{summaryChars:'x',recall:'nope'}},{type:'context_refs',data:{recall:[{id:'a'},{title:'无 id'}]}}]),[])
})

test('没有参考时不显示；有参考时显示条数，被剔除的不计入',()=>{
 setLangValue('en');reset()
 assert.equal(refsPillHtml(),'')
 refUi.refs=collectRefs(events)
 assert.match(refsPillHtml(),/Using 2 earlier note\(s\) and history/)
 assert.doesNotMatch(refsPillHtml(),/<ul class="refs-panel"/,'默认收起')
 refUi.excluded.add('index:7')
 assert.match(refsPillHtml(),/Using 1 earlier note\(s\) and history/)
 setLangValue('zh')
 assert.match(refsPillHtml(),/已参考 1 条相关历史 \/ 经验/)
})

test('展开后能看见实际带进去的条目，模型与索引里的文字一律转义',()=>{
 setLangValue('en');reset()
 refUi.refs=collectRefs([{type:'context_refs',data:{summaryTitle:'<img src=x onerror=alert(1)>',summaryCovered:3,summaryChars:20}},{type:'context_refs',data:{recall:[{id:9,kind:'note',title:'"><script>bad()</script>',at:'2026-12-29T00:00:00.000Z'}]}}])
 refUi.open=true
 const html=refsPillHtml()
 assert.match(html,/refs-panel/)
 assert.match(html,/Summary/)
 assert.match(html,/Index · note/)
 assert.match(html,/covers 3 message\(s\)/)
 assert.match(html,/2026-12-29 00:00/)
 assert.equal(/<img|<script/i.test(html),false,'不出现未转义的标签')
 assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/)
 assert.match(html,/data-go="refsDrop" data-id="index:9"/)
 assert.match(html,/data-go="refsDrop" data-id="summary"/)
})

test('被剔除的条目可以恢复；整个面板不含任何确认框',()=>{
 setLangValue('en');reset()
 refUi.refs=collectRefs(events);refUi.open=true
 refUi.excluded.add('summary')
 const html=refsPanelHtml()
 assert.match(html,/refs-off/)
 assert.match(html,/data-go="refsKeep" data-id="summary"/)
 assert.match(html,/data-go="refsDrop" data-id="index:7"/)
 assert.match(html,/changes nothing that is saved/)
 assert.equal(/<dialog|confirm\(|window\.confirm/i.test(html),false,'不弹阻断确认')
})

test('最新一条消息的 run 没有工具步骤时也要读事件',()=>{
 // 纯文本回复的 run 没有任何工具步骤，但它的 context_refs 决定“已参考 N 条”要不要显示。
 assert.equal(wantsRunEvents(null),false)
 assert.equal(wantsRunEvents(undefined,true),false)
 assert.equal(wantsRunEvents({id:1,steps:0}),false)
 assert.equal(wantsRunEvents({id:1,steps:0},false),false)
 assert.equal(wantsRunEvents({id:1,steps:0},true),true)
 assert.equal(wantsRunEvents({id:1,steps:3}),true)
})
