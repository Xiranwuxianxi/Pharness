import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {fileTokens,looksLikeFile,tailOf} from './public/file-links.js'
import {replyHtml} from './public/reply.js'
import {cleanRef,openable,openFile,placeRef} from './made-files.mjs'
import {createLocalFiles} from './local-files.mjs'
import {service} from './service.mjs'
import {memoryBox,openStore} from './store.mjs'

const dirOf=t=>{const d=mkdtempSync(join(realpathSync.native(tmpdir()),'ph-ref-'));t.after(()=>rmSync(d,{recursive:true,force:true}));return d}
const names=(s,known)=>fileTokens(s,known).map(x=>x.text)
test('认出正文和行内代码里的文件，网址、邮箱和普通词不算',()=>{
 assert.deepEqual(names('网页在 site/index.html，说明见 README.md。'),['site/index.html','README.md'])
 assert.deepEqual(names('Saved to E:\\work\\a.docx and ./b.pdf:12'),['E:\\work\\a.docx','./b.pdf:12'])
 assert.deepEqual(names('看 https://a.com/x.html 或 me@a.md'),[])
 assert.deepEqual(names('版本 1.2.3，约 3.5 万，e.g. this'),[])
 assert.deepEqual(names('已生成青山 咖啡.html和表格',['青山 咖啡.html']),['青山 咖啡.html'])
 assert.deepEqual(names('在 E:\\w\\a.md',['a.md']),['E:\\w\\a.md'])
 assert.equal(tailOf('我写好了report.md'),'report.md');assert.equal(tailOf('report.md'),'')
 for(const s of ['index.html','src/app.js:12','E:\\a b\\c.pptx','docs/','~/x/y.md'])assert.equal(looksLikeFile(s),true,s)
 for(const s of ['npm test','https://a.com/x.html','foo()','x','a\nb.md'])assert.equal(looksLikeFile(s),false,s)
})
test('Markdown 里的本机链接只做标记，别的协议仍是普通文字',()=>{
 assert.equal(replyHtml('见 [说明](docs/说明.md)'),'<p>见 <span data-ref="docs/说明.md">说明</span></p>')
 assert.match(replyHtml('![图](<a b.png>)'),/<span data-ref="a b\.png" data-img>图<\/span>/)
 assert.match(replyHtml('[`a.md`](a.md)'),/data-ref="a\.md">a\.md</)
 for(const bad of ['[x](javascript:alert(1))','[x](data:text/html,1)','[x](#top)','[x](//evil/a.md)'])assert.doesNotMatch(replyHtml(bad)??'',/data-ref/,bad)
 assert.doesNotMatch(replyHtml('[<img src=x>`a`](a.md)')??'',/<img/)
})
test('引用写法整理：行号、锚点、编码、file:// 与 Git Bash 路径',()=>{
 const win={platform:'win32',home:'C:\\Users\\u'}
 assert.equal(cleanRef('src/app.js:12:3',win),'src/app.js');assert.equal(cleanRef('a%20b.md#标题',win),'a b.md')
 assert.equal(cleanRef('/e/work/a.md',win),'E:/work/a.md');assert.equal(cleanRef('file:///E:/a%20b/c.html',win),'E:\\a b\\c.html')
 for(const bad of ['javascript:alert(1)','https://a.com/a.md','',' '])assert.equal(cleanRef(bad,win),'')
})
test('找文件：工作文件夹、预览所在位置、只说了文件名、完整路径；私密的和不存在的没有',async t=>{
 const d=dirOf(t),work=join(d,'work'),other=join(d,'other'),files=createLocalFiles({home:join(d,'home'),allow:[d]})
 for(const p of ['work/site/dist','work/docs','other'])mkdirSync(join(d,p),{recursive:true})
 for(const p of ['work/site/index.html','work/docs/a.md','work/docs/b.md','work/site/dist/out.html','work/.env','other/x.docx','other/.env'])writeFileSync(join(d,p),'x')
 const at=(ref,more={})=>placeRef(ref,{roots:[work],real:p=>files.resolvePath(p),...more}).then(p=>p&&[p.root,p.path,p.dir],e=>e.code)
 assert.deepEqual(await at('site/index.html'),[work,'site/index.html',false])
 assert.deepEqual(await at('docs/'),[work,'docs',true])
 assert.deepEqual(await at('b.md',{from:'docs/a.md'}),[work,'docs/b.md',false])
 assert.deepEqual(await at('index.html',{names:['site/index.html']}),[work,'site/index.html',false])
 assert.equal(await at('index.html',{names:['a/index.html','b/index.html']}),null)
 assert.deepEqual(await at('site/dist/out.html'),[join(work,'site','dist'),'out.html',false])
 assert.deepEqual(await at(join(work,'site','index.html')),[work,'site/index.html',false])
 assert.deepEqual(await at(pathToFileURL(join(other,'x.docx')).href),[other,'x.docx',false])
 assert.equal(await at('../other/x.docx'),null);assert.equal(await at('.env'),null);assert.equal(await at('没有.md'),null)
 assert.equal(await at(join(other,'.env')),'sensitive')
})
test('默认程序只打开文档和影音；程序、脚本只在文件夹里选中',async t=>{
 const d=dirOf(t),opened=[],shown=[],o={open:async p=>{opened.push(p)},reveal:async(r,p)=>{shown.push(p)}}
 for(const f of ['a.docx','b.bat','c.js','d.md'])writeFileSync(join(d,f),'x');mkdirSync(join(d,'e.exe'))
 assert.deepEqual(await openFile(d,'a.docx',o),{ok:true});assert.deepEqual(await openFile(d,'e.exe',o),{ok:true})
 for(const f of ['b.bat','c.js'])assert.deepEqual(await openFile(d,f,o),{ok:false,code:'unsafe'})
 assert.deepEqual(opened,[join(d,'a.docx'),join(d,'e.exe')]);assert.deepEqual(shown,['b.bat','c.js'])
 for(const f of ['x.exe','x.lnk','x.url','x.docm','x.hta','x.pdf.scr','x.ps1','x'])assert.equal(openable(f),false,f)
})
test('后台只回答真的存在的；没授权的文件夹里相对路径不给开，收回后立刻打不开',async t=>{
 const d=dirOf(t),work=join(d,'work'),db=join(d,'t.sqlite'),opened=[];mkdirSync(work);for(const f of ['a.html','b.md','c.docx','.env'])writeFileSync(join(work,f),'x')
 const s=openStore(db),made=s.call({op:'newStandalone'}),chat=made?.id??made;s.call({op:'setWorkdir',project:null,chat,path:work,allow:true});s.close()
 const api=service(undefined,db,{botAuto:false,taskAuto:false,permanentAuto:false,builtinSkills:false,secrets:memoryBox(),members:()=>({}),noFetch:true,memoryRoot:join(d,'m'),modelProbe:false,openPath:async p=>{opened.push(p)}})
 try{
 const ask=o=>api.handle({project:null,chat,...o})
 assert.deepEqual((await ask({op:'madeRefs',refs:['a.html','./b.md','没有.md','.env','../t.sqlite',7]})).found,[{ref:'a.html',path:'a.html',dir:false},{ref:'./b.md',path:'b.md',dir:false}])
 assert.equal((await ask({op:'madeRead',path:'b.md'})).content,'x')
 assert.deepEqual(await ask({op:'madeOpen',path:'c.docx'}),{ok:true});assert.deepEqual(opened,[join(work,'c.docx')])
 assert.equal((await ask({op:'madeRead',path:'.env'})).ok,false)
 await ask({op:'setPermission',permission:'none'})
 assert.deepEqual((await ask({op:'madeRefs',refs:['a.html']})).found,[]);assert.equal((await ask({op:'madeRead',path:'b.md'})).code,'not_authorized')
 }finally{await api.close()}
})
