import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createDesktopCache} from './desktop/cache.mjs'
import {buildMarks,resolveMark,renderMarks} from './desktop/som.mjs'
import {decodePng,encodePng} from './desktop/png.mjs'
import {planFormFill} from './desktop/forms.mjs'
import {matchReflex} from './desktop/reflex.mjs'

function makePng(width,height,fill=[240,244,250,255]){
  const data=Buffer.alloc(width*height*4)
  for(let i=0;i<data.length;i+=4){data[i]=fill[0];data[i+1]=fill[1];data[i+2]=fill[2];data[i+3]=fill[3]}
  return encodePng({width,height,data})
}

test('desktop cache hits within TTL, invalidates on rect change, evicts LRU and drops on input',()=>{
  let t=1000
  const cache=createDesktopCache({maxEntries:2,frameTtlMs:500,treeTtlMs:800,now:()=>t})
  cache.setFrame('w1',{id:'f1'},{rect:{x:0,y:0,w:100,h:80}})
  cache.setTree('w1',{nodes:[1]},{rect:{x:0,y:0,w:100,h:80}})
  assert.deepEqual(cache.getFrame('w1',{rect:{x:0,y:0,w:100,h:80}}),{id:'f1'})
  assert.equal(cache.getFrame('w1',{rect:{x:10,y:0,w:100,h:80}}),null,'rect change invalidates')

  cache.setFrame('w1',{id:'f1'})
  cache.setFrame('w2',{id:'f2'})
  cache.setFrame('w3',{id:'f3'})
  assert.equal(cache.getFrame('w1'),null,'oldest frame evicted')
  assert.deepEqual(cache.getFrame('w3'),{id:'f3'})

  t+=900
  assert.equal(cache.getTree('w1'),null,'expired tree returns null')
  cache.setFrame('w2',{id:'f2b'})
  cache.invalidate('w2')
  assert.equal(cache.getFrame('w2'),null)
  assert.ok(cache.stats().invalidations>=1)
})

test('SoM fuses UIA and OCR, deduplicates overlap, skips redacted/password boxes and renders valid PNG',()=>{
  const nodes=[
    {ref:1,role:'Window',name:'App',enabled:true,x:0,y:0,w:200,h:120}, // 整窗容器跳过
    {ref:2,role:'Button',name:'Submit',enabled:true,x:10,y:20,w:60,h:24},
    {ref:3,role:'Edit',name:'Password',password:true,enabled:true,x:10,y:56,w:120,h:22}, // 密码框跳过
  ]
  const ocr=[
    {text:'Submit',x:11,y:21,w:58,h:22}, // 与 UIA Button 高度重叠，应被去重
    {text:'Secret',x:140,y:56,w:40,h:20}, // 落在已涂黑区域内，应被跳过
    {text:'CanvasOK',x:100,y:16,w:70,h:24},
  ]
  const redactedRects=[{x:135,y:52,w:50,h:28}]
  const marks=buildMarks({nodes,ocr,width:200,height:120,windowRect:{x:0,y:0,w:200,h:120},redactedRects})
  assert.equal(marks.length,2)
  assert.equal(marks[0].source,'uia')
  assert.equal(marks[0].label,'Submit')
  assert.equal(marks[1].source,'ocr')
  assert.equal(marks[1].label,'CanvasOK')
  assert.deepEqual(resolveMark(marks,2)?.label,'CanvasOK')
  assert.equal(resolveMark(marks,99),null)

  const base=makePng(200,120)
  const out=renderMarks(base,marks,{scale:1})
  assert.notDeepEqual(out,base)
  const decoded=decodePng(out)
  assert.equal(decoded.width,200)
  assert.equal(decoded.height,120)
  // 第一个按钮边框像素应已画上靛蓝 (#4e55da 混色)。
  const i=(20*200+10)*4
  assert.ok(decoded.data[i]<200&&decoded.data[i+2]>180,'indigo mark border painted')
})

test('semantic form filler maps bilingual labels to placeholders and skips password/OTP fields',()=>{
  const nodes=[
    {ref:1,role:'Edit',name:'姓名',enabled:true,x:0,y:0,w:100,h:24},
    {ref:2,role:'Edit',name:'Email Address',enabled:true,x:0,y:30,w:100,h:24},
    {ref:3,role:'Edit',name:'短信验证码',enabled:true,x:0,y:60,w:100,h:24},
    {ref:4,role:'Edit',name:'Account Password',password:true,enabled:true,x:0,y:90,w:100,h:24},
    {ref:5,role:'Edit',name:'手机号',enabled:true,x:0,y:120,w:100,h:24},
  ]
  const res=planFormFill(nodes,['name','email','phone'])
  assert.deepEqual(res.plan.map(p=>[p.ref,p.placeholder]),[
    [1,'{{name}}'],
    [2,'{{email}}'],
    [5,'{{phone}}'],
  ])
  assert.deepEqual(res.skipped.map(s=>[s.ref,s.reason]),[
    [3,'sensitive_field'],
    [4,'password'],
  ])
  assert.ok(!JSON.stringify(res).includes('secret'))
})

test('reflex matcher handles unambiguous local intents and delegates compound/ambiguous prompts',()=>{
  assert.deepEqual(matchReflex('向下滚 5')?.args,{direction:'down',amount:5})
  assert.equal(matchReflex('pause')?.args?.key,'space')
  assert.equal(matchReflex('全屏')?.args?.key,'f11')
  assert.deepEqual(matchReflex('点击 #12')?.args,{mark:12})
  assert.equal(matchReflex('enter')?.args?.key,'enter') // 仍由 assessRisk() 判为 guard
  assert.equal(matchReflex('向下滚然后点确定'),null)
  assert.equal(matchReflex('帮我整理今天的会议纪要并发送邮件'),null)
})
