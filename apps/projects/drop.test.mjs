import test,{before,after} from 'node:test'
import assert from 'node:assert/strict'
import {File} from 'node:buffer'
import {dropItems,fileItems,walk,attachItems} from './public/drop.js'

const PART=3*1024*1024

class FakeFileEntry{
 constructor(name,fileOrError){this.name=name;this.isDirectory=false;this._file=fileOrError}
 file(ok,no){
  queueMicrotask(()=>{
   if(this._file instanceof Error)no(this._file)
   else ok(this._file)
  })
 }
}

class FakeDirEntry{
 constructor(name,entries=[]){this.name=name;this.isDirectory=true;this._entries=entries;this.readers=0}
 createReader(){
  this.readers++
  const entries=this._entries
  let at=0
  return {
   readEntries(ok,no){
    queueMicrotask(()=>{
     if(entries instanceof Error){no(entries);return}
     const batch=entries.slice(at,at+100)
     at+=batch.length
     ok(batch)
    })
   }
  }
 }
}

class FakeFileReader{
 constructor(){this.result=null;this.error=null;this.onload=null;this.onerror=null}
 readAsDataURL(blob){
  blob.arrayBuffer().then(buf=>{
   this.result='data:'+(blob.type||'application/octet-stream')+';base64,'+Buffer.from(buf).toString('base64')
   this.onload?.()
  },e=>{this.error=e;this.onerror?.()})
 }
}

let oldFileReader
before(()=>{oldFileReader=globalThis.FileReader;globalThis.FileReader=FakeFileReader})
after(()=>{if(oldFileReader===undefined)delete globalThis.FileReader;else globalThis.FileReader=oldFileReader})

const fileEntry=(name,file)=>new FakeFileEntry(name,file)
const dirEntry=(name,entries)=>new FakeDirEntry(name,entries)
const fileOf=(name,content)=>new File([content],name,{lastModified:1000})

test('dropItems 在事件返回前同步取走条目，且没有条目时回退到 files',()=>{
 const a=fileOf('a.txt','A'),b=fileOf('b.txt','B')
 const folder=dirEntry('folder',[])
 let live=true
 const dt={
  items:[
   {kind:'file',webkitGetAsEntry(){assert.ok(live);return fileEntry('a.txt',a)},getAsFile(){assert.ok(live);return a}},
   {kind:'file',webkitGetAsEntry(){assert.ok(live);return folder},getAsFile(){assert.fail('目录不应读取 getAsFile')}},
   {kind:'string',webkitGetAsEntry(){assert.fail('非文件条目不应读取')},getAsFile(){assert.fail('非文件条目不应读取')}},
  ],
 }
 const items=dropItems(dt)
 live=false
 assert.equal(items.length,2)
 assert.equal(items[0].file,a)
 assert.equal(items[0].name,'a.txt')
 assert.equal(items[0].dir,false)
 assert.equal(items[1].entry,folder)
 assert.equal(items[1].name,'folder')
 assert.equal(items[1].dir,true)
 assert.equal(dropItems({items:[],files:[a]}).length,1)
 assert.equal(dropItems({files:[a,b]}).map(x=>x.name).join(','),'a.txt,b.txt')
 assert.deepEqual(fileItems([a]).map(x=>[x.name,x.file]),[['a.txt',a]])
 assert.deepEqual(dropItems(null),[])
})

test('walk 读完超过 100 个文件（createReader 每次最多回 100 条）',async()=>{
 const files=Array.from({length:257},(_,i)=>fileEntry('f'+String(i).padStart(3,'0')+'.txt',fileOf('f'+String(i).padStart(3,'0')+'.txt','x'+i)))
 const root=dirEntry('many',files)
 const got=await walk(root,1000)
 assert.equal(got.length,257)
 assert.deepEqual(got.map(x=>x.path),files.map(x=>x.name))
 assert.equal(root.readers,1)
})

test('walk 由浅到深，到上限立即停，不进入更深层',async()=>{
 const deepFile=fileEntry('deep.txt',fileOf('deep.txt','D'))
 const d1=dirEntry('d1',[fileEntry('d1a.txt',fileOf('d1a.txt','1')),dirEntry('deep',[deepFile]),fileEntry('d1b.txt',fileOf('d1b.txt','2'))])
 const d2=dirEntry('d2',[fileEntry('d2a.txt',fileOf('d2a.txt','3'))])
 const root=dirEntry('root',[d1,fileEntry('r1.txt',fileOf('r1.txt','R')),d2])
 assert.deepEqual((await walk(root,2)).map(x=>x.path),['r1.txt','d1/d1a.txt'])
 assert.deepEqual((await walk(root,10)).map(x=>x.path),['r1.txt','d1/d1a.txt','d1/d1b.txt','d2/d2a.txt','d1/deep/deep.txt'])
})

test('找到原件时只授权路径，不上传',async()=>{
 const f=new File(['hello'],'a.txt',{lastModified:12345})
 const calls=[]
 const rpc=async a=>{
  calls.push(a)
  if(a.op==='attachFind')return {found:[{path:'/home/u/a.txt',dir:false}]}
  throw Error('不该调用 '+a.op)
 }
 const got=await attachItems([{file:f,name:f.name,dir:false}],{scope:'project',project:2,chat:7},rpc)
 assert.deepEqual(got,[{name:'a.txt',path:'/home/u/a.txt',dir:false}])
 assert.deepEqual(calls.map(x=>x.op),['attachFind'])
 assert.deepEqual(calls[0].items,[{name:'a.txt',dir:false,size:5,modified:12345}])
 assert.equal(calls[0].scope,'project')
 assert.equal(calls[0].project,2)
 assert.equal(calls[0].chat,7)
})

test('private 文件不上传，也不返回路径',async()=>{
 const f=fileOf('passwords.txt','secret')
 const calls=[]
 const rpc=async a=>{
  calls.push(a)
  if(a.op==='attachFind')return {found:[{private:true}]}
  throw Error('不该调用 '+a.op)
 }
 const got=await attachItems([{file:f,name:f.name,dir:false}],{scope:'standalone',project:null,chat:9},rpc)
 assert.deepEqual(got,[{name:'passwords.txt',private:true}])
 assert.deepEqual(calls.map(x=>x.op),['attachFind'])
})

test('空文件仍上传一个 0 字节块，让后端能创建副本',async()=>{
 const f=new File([],'empty.txt')
 const calls=[]
 const rpc=async a=>{
  calls.push(a)
  if(a.op==='attachFind')return {found:[{}]}
  if(a.op==='attachBegin')return {id:'id-empty'}
  if(a.op==='attachPut')return {}
  if(a.op==='attachDone')return {path:'/drops/empty.txt',dir:false}
  throw Error('未知操作 '+a.op)
 }
 const got=await attachItems([{file:f,name:f.name,dir:false}],{scope:'standalone',project:null,chat:1},rpc)
 const puts=calls.filter(x=>x.op==='attachPut')
 assert.equal(puts.length,1)
 assert.equal(puts[0].offset,0)
 assert.equal(puts[0].rel,'empty.txt')
 assert.equal(Buffer.from(puts[0].data,'base64').length,0)
 assert.deepEqual(got,[{name:'empty.txt',path:'/drops/empty.txt',dir:false}])
})

test('大文件按 3MB 分块，offset 递增且拼回内容一致',async()=>{
 const size=2*PART+5
 const bytes=new Uint8Array(size)
 for(let i=0;i<size;i++)bytes[i]=(i*31+7)&255
 const f=new File([bytes],'big.bin',{type:'application/octet-stream',lastModified:777})
 const calls=[]
 const rpc=async a=>{
  calls.push(a)
  if(a.op==='attachFind')return {found:[{}]}
  if(a.op==='attachBegin'){assert.equal(a.name,'big.bin');assert.equal(a.dir,false);return {id:'id-big'}}
  if(a.op==='attachPut')return {}
  if(a.op==='attachDone')return {path:'/drops/big.bin',dir:false}
  throw Error('未知操作 '+a.op)
 }
 const got=await attachItems([{file:f,name:f.name,dir:false}],{scope:'project',project:3,chat:4},rpc)
 const puts=calls.filter(x=>x.op==='attachPut')
 assert.deepEqual(puts.map(x=>x.offset),[0,PART,2*PART])
 assert.deepEqual(puts.map(x=>Buffer.from(x.data,'base64').length),[PART,PART,5])
 assert.ok(puts.every(x=>x.rel==='big.bin'))
 assert.ok(puts.every(x=>x.scope==='project'&&x.project===3&&x.chat===4&&x.id==='id-big'))
 const joined=Buffer.concat(puts.map(x=>Buffer.from(x.data,'base64')))
 assert.equal(joined.length,size)
 assert.equal(Buffer.compare(joined,Buffer.from(bytes)),0)
 assert.deepEqual(got,[{name:'big.bin',path:'/drops/big.bin',dir:false}])
})

test('文件夹副本的 rel 保留文件夹名和相对路径，并带上抽样信息找原件',async()=>{
 const a=fileOf('a.txt','A'),b=fileOf('b.txt','B')
 const folder=dirEntry('docs',[fileEntry('a.txt',a),dirEntry('sub',[fileEntry('b.txt',b)])])
 const calls=[]
 const rpc=async a=>{
  calls.push(a)
  if(a.op==='attachFind')return {found:[{}]}
  if(a.op==='attachBegin'){assert.equal(a.name,'docs');assert.equal(a.dir,true);return {id:'id-docs'}}
  if(a.op==='attachPut')return {}
  if(a.op==='attachDone')return {path:'/drops/docs',dir:true}
  throw Error('未知操作 '+a.op)
 }
 const got=await attachItems([{entry:folder,name:'docs',dir:true}],{scope:'project',project:5,chat:6},rpc)
 const find=calls.find(x=>x.op==='attachFind')
 assert.deepEqual(find.items,[{name:'docs',dir:true,children:[
  {path:'a.txt',size:1,modified:1000},
  {path:'sub/b.txt',size:1,modified:1000},
 ]}])
 const puts=calls.filter(x=>x.op==='attachPut')
 assert.deepEqual(puts.map(x=>x.rel),['docs/a.txt','docs/sub/b.txt'])
 assert.deepEqual(puts.map(x=>Buffer.from(x.data,'base64').toString()),['A','B'])
 assert.ok(puts.every(x=>x.offset===0))
 assert.deepEqual(got,[{name:'docs',path:'/drops/docs',dir:true}])
})

test('某个文件读不了时跳过它，其他文件照常返回和上传',async()=>{
 const good1=fileOf('g1.txt','G1'),good2=fileOf('g2.txt','G2')
 const bad=fileEntry('bad.txt',new Error('denied'))
 const brokenDir=dirEntry('broken',new Error('read failed'))
 const okdir=dirEntry('okdir',[fileEntry('ok.txt',fileOf('ok.txt','OK'))])
 const folder=dirEntry('box',[fileEntry('g1.txt',good1),bad,brokenDir,okdir])
 const walked=await walk(folder,10)
 assert.deepEqual(walked.map(x=>x.path),['g1.txt','okdir/ok.txt'])
 assert.equal(await walked[0].file.text(),'G1')

 const calls=[]
 const rpc=async a=>{
  calls.push(a)
  if(a.op==='attachFind')return {found:[{}]}
  if(a.op==='attachBegin')return {id:'id-box'}
  if(a.op==='attachPut')return {}
  if(a.op==='attachDone')return {path:'/drops/box',dir:true}
  throw Error('未知操作 '+a.op)
 }
 const got=await attachItems([{entry:folder,name:'box',dir:true}],{scope:'standalone',project:null,chat:2},rpc)
 assert.deepEqual(calls.filter(x=>x.op==='attachPut').map(x=>x.rel),['box/g1.txt','box/okdir/ok.txt'])
 assert.deepEqual(got,[{name:'box',path:'/drops/box',dir:true}])
})

test('rpc 出错会向上抛出，包括查找和上传阶段',async()=>{
 const f=fileOf('a.txt','A')
 await assert.rejects(
  attachItems([{file:f,name:f.name,dir:false}],{scope:'standalone',project:null,chat:1},async()=>{throw Error('find down')}),
  /find down/
 )
 const rpc=async a=>{
  if(a.op==='attachFind')return {found:[{}]}
  if(a.op==='attachBegin')return {id:'id-x'}
  if(a.op==='attachPut')throw Error('put failed')
  throw Error('未知操作 '+a.op)
 }
 await assert.rejects(
  attachItems([{file:f,name:f.name,dir:false}],{scope:'standalone',project:null,chat:1},rpc),
  /put failed/
 )
})
