import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pickedModels,setAllPicked,modelImportPayload} from './public/app.js'

// 只用一个最小的查询根：模型导入的选择逻辑不该依赖真实窗口。
const root=boxes=>({querySelectorAll:sel=>sel==='#model-pick input[name=pick]'?boxes:[]})
const box=(value,checked)=>({value,checked})

test('the model import respects the current selection',()=>{
  const r=root([box('a',true),box('b',false),box('c',false)])
  assert.deepEqual(pickedModels(r),{listed:true,picked:['a']})
  assert.deepEqual(modelImportPayload({endpoint:'e',key:'k',label:'l'},r),
    {blocked:false,payload:{endpoint:'e',key:'k',label:'l',models:['a']}})
})

test('select all and select none really toggle every listed model',()=>{
  const r=root([box('a',false),box('b',false),box('c',true)])
  setAllPicked(r,true)
  assert.deepEqual(pickedModels(r).picked,['a','b','c'])
  setAllPicked(r,false)
  assert.deepEqual(pickedModels(r).picked,[])
})

test('an empty selection never falls back to importing everything',()=>{
  const r=root([box('a',false),box('b',false)])
  assert.deepEqual(modelImportPayload({endpoint:'e',key:'k'},r),{blocked:true})
})

test('without a list the import still connects every model the endpoint offers',()=>{
  assert.deepEqual(pickedModels(root([])),{listed:false,picked:[]})
  assert.deepEqual(modelImportPayload({endpoint:'e',key:'k'},root([])),
    {blocked:false,payload:{endpoint:'e',key:'k'}})
})

test('the helpers survive a root without the pick list',()=>{
  assert.deepEqual(pickedModels({}),{listed:false,picked:[]})
  assert.deepEqual(pickedModels(null),{listed:false,picked:[]})
  setAllPicked(null,true)
})
