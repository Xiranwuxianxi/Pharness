import {test} from 'node:test'
import assert from 'node:assert/strict'
import {editsCardHtml,editsReviewHtml} from './public/app.js'
import {setLangValue} from './public/i18n.js'

// 差异卡上的独立复核只做界面：按钮触发一次只读请求，结论当文本渲染，不代替用户点保存。
const run=(state='pending')=>({id:7,edits:{state,files:['a.txt']}})

test('待采用的改动有复核按钮；已写入或中断的没有',()=>{
  setLangValue('en')
  assert.match(editsCardHtml(run()),/data-go="editsReview"/)
  assert.match(editsCardHtml(run()),/data-go="editsApply"/)
  assert.doesNotMatch(editsCardHtml(run('merged')),/data-go="editsReview"/)
  assert.doesNotMatch(editsCardHtml({id:7,edits:null}),/edits-card/)
  assert.equal(editsCardHtml({id:7,edits:{state:'pending',files:[]}}),'')
})

test('复核结果按状态渲染，模型文字一律转义',()=>{
  setLangValue('en')
  assert.equal(editsReviewHtml(null),'')
  assert.match(editsReviewHtml({running:true}),/Reviewing the diff/)
  assert.match(editsReviewHtml({ok:false,reason:'额度用完了'}),/Independent review failed/)
  const ok=editsReviewHtml({ok:true,review:{verdict:'ok',findings:[],summary:'looks fine'}})
  assert.match(ok,/no concern/)
  assert.match(ok,/looks fine/)
  const bad=editsReviewHtml({ok:true,review:{verdict:'concerns',findings:[{path:'a.txt',issue:'<img src=x onerror=1>',severity:'high'}],summary:'<b>x</b>'}})
  assert.match(bad,/has concerns/)
  assert.doesNotMatch(bad,/<img|<b>/)
  assert.match(bad,/&lt;img/)
  assert.match(bad,/a\.txt/)
  assert.match(bad,/high/)
})
