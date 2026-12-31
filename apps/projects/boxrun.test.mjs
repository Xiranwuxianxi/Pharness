import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {workCopies} from './workcopy.mjs'
import {createBoxes,needsFolder} from './boxrun.mjs'
import {commandEnv,runCommand} from './harness/shell.mjs'

// 这里只测副本怎么借、怎么带回、怎么收走；隔离本身由 sandbox-win / sandbox-nix 的测试负责。
const plainBox={allow:async()=>{},clean:async()=>{},env:()=>commandEnv(),spawn}
function setup(t,{git=false}={}){
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-box-')),root=join(base,'项目'),store=join(base,'copies')
 mkdirSync(join(root,'node_modules','dep'),{recursive:true})
 writeFileSync(join(root,'node_modules','dep','index.js'),'module.exports=7\n')
 writeFileSync(join(root,'a.txt'),'old\n');writeFileSync(join(root,'b.txt'),'b\n')
 if(git){
  // 提交后 Git 会在后台整理仓库，临时锁文件会混进前后对比。
  const g=(...a)=>execFileSync('git',['-C',root,'-c','user.name=t','-c','user.email=t@example.com','-c','commit.gpgsign=false','-c','maintenance.auto=false','-c','gc.auto=0',...a],{stdio:'pipe'})
  writeFileSync(join(root,'.gitignore'),'node_modules/\n*.log\n');g('init','-q');g('add','.');g('commit','-qm','one')
 }
 t.after(()=>rmSync(base,{recursive:true,force:true}))
 const copies=workCopies(store),boxes=createBoxes({copies,sandbox:plainBox}),stagedMap=new Map()
 const edits={exclusive:w=>w(),peek:async p=>stagedMap.has(p)?stagedMap.get(p):undefined,stage:async(p,d)=>{if(stagedMap.size>=50&&!stagedMap.has(p))throw Object.assign(Error('too_large'),{code:'too_large'});stagedMap.set(p,d)}}
 const go=(script,o={})=>{
  writeFileSync(join(base,'s.cjs'),script)
  return boxes.use(1,root,{staged:[...stagedMap].map(([path,data])=>({path,data})),edits,exec:x=>runCommand([process.platform==='win32'?process.execPath:'node',join(base,'s.cjs')],{...x,env:commandEnv()}),...o})
 }
 return {base,root,store,copies,boxes,stagedMap,go}
}

test('只有必须动真实文件夹的命令留在原处',()=>{
 for(const a of [['git','commit'],['git','status'],['npm','install'],['npm','ci'],['yarn'],['cargo','build'],['npx','x'],['make','install']])assert.equal(needsFolder(a),true,a.join(' '))
 for(const a of [['node','a.mjs'],['python','x.py'],['npm','test'],['npm','run','build'],['prettier','--write','a.js'],['make','test']])assert.equal(needsFolder(a),false,a.join(' '))
})

for(const git of [false,true])test('改动带回待保存，真实文件夹不变，副本收走后依赖完好'+(git?'（Git 项目）':''),async t=>{
 const f=setup(t,{git})
 const r=await f.go("const fs=require('fs');fs.writeFileSync('a.txt','new\\n');fs.unlinkSync('b.txt');fs.mkdirSync('sub');fs.writeFileSync('sub/c.txt',String(require(process.cwd()+'/node_modules/dep')));fs.writeFileSync('x.log','noise')")
 assert.equal(r.result.code,0,r.result.stderr)
 assert.deepEqual(r.brought.filter(x=>x!=='x.log').sort(),['a.txt','b.txt','sub/c.txt'])
 if(git)assert.equal(r.brought.includes('x.log'),false,'仓库忽略的文件不带回')
 assert.equal(String(f.stagedMap.get('a.txt')),'new\n');assert.equal(f.stagedMap.get('b.txt'),null);assert.equal(String(f.stagedMap.get('sub/c.txt')),'7')
 assert.equal(readFileSync(join(f.root,'a.txt'),'utf8'),'old\n');assert.equal(existsSync(join(f.root,'b.txt')),true);assert.equal(existsSync(join(f.root,'sub')),false)
 // 第二条命令沿用同一个副本，看得到前一步的结果
 const again=await f.go("process.stdout.write(require('fs').readFileSync('a.txt','utf8')+require('fs').existsSync('b.txt'))")
 assert.equal(again.result.stdout,'new\nfalse');assert.deepEqual(again.brought,[])
 assert.equal(f.boxes.ids().length,1)
 await f.boxes.close(1)
 assert.deepEqual(readdirSync(f.store),[],'用完不留东西')
 assert.equal(readFileSync(join(f.root,'node_modules','dep','index.js'),'utf8'),'module.exports=7\n','收走副本不能顺着入口删到真实依赖')
 if(git)assert.equal(execFileSync('git',['-C',f.root,'branch','--list','pharness-wt-*']).toString(),'')
})

test('原件在期间被改过就不带回；测试类命令不带回；撤掉的改动会还原',async t=>{
 const f=setup(t)
 await f.go('')
 writeFileSync(join(f.root,'a.txt'),'mine\n')
 const r=await f.go("require('fs').writeFileSync('a.txt','theirs\\n')")
 assert.deepEqual([r.brought,r.left],[[],['a.txt']]);assert.equal(readFileSync(join(f.root,'a.txt'),'utf8'),'mine\n')
 const v=await f.go("require('fs').writeFileSync('b.txt','x')",{edits:null})
 assert.deepEqual(v.brought,[]);assert.equal(f.stagedMap.has('b.txt'),false)
 f.stagedMap.set('b.txt',Buffer.from('staged\n'))
 assert.equal((await f.go("process.stdout.write(require('fs').readFileSync('b.txt','utf8'))")).result.stdout,'staged\n')
 f.stagedMap.delete('b.txt')
 assert.equal((await f.go("process.stdout.write(require('fs').readFileSync('b.txt','utf8'))")).result.stdout,'b\n')
 await f.boxes.closeAll()
})

test('程序在副本里放指向外面的链接：不带回、收走时也不碰外面',async t=>{
 const f=setup(t),out=join(f.base,'outside');mkdirSync(out);writeFileSync(join(out,'keep.txt'),'keep')
 const r=await f.go("require('fs').symlinkSync("+JSON.stringify(out)+",'way','junction')")
 assert.equal(r.result.code,0,r.result.stderr);assert.deepEqual(r.brought,[])
 await f.boxes.close(1)
 assert.equal(readFileSync(join(out,'keep.txt'),'utf8'),'keep')
})

test('副本里的文件夹被换成链接：下一条命令同步改动时不顺着写出去',async t=>{
 const f=setup(t),out=join(f.base,'outside');mkdirSync(join(f.root,'sub'));writeFileSync(join(f.root,'sub','a.txt'),'in')
 mkdirSync(out);writeFileSync(join(out,'a.txt'),'keep');writeFileSync(join(out,'b.txt'),'keep')
 const swap="const fs=require('fs');fs.rmSync('sub',{recursive:true});fs.symlinkSync("+JSON.stringify(out)+",'sub','junction')"
 await f.go(swap,{edits:null})
 f.stagedMap.set('sub/a.txt',Buffer.from('staged'));f.stagedMap.set('sub/b.txt',null)
 const r=await f.go("process.stdout.write(require('fs').readFileSync('sub/a.txt','utf8'))")
 assert.equal(r.result.stdout,'staged','换一个干净副本照常跑')
 assert.deepEqual([readFileSync(join(out,'a.txt'),'utf8'),readFileSync(join(out,'b.txt'),'utf8')],['keep','keep'])
 await f.boxes.closeAll();assert.deepEqual(readdirSync(f.store),[])
})

test('还在建副本或在跑时就要求收走：等它结束再删，不漏',async t=>{
 const f=setup(t),job=f.go("setTimeout(()=>{},200)"),shut=f.boxes.close(1)
 assert.equal((await job).result.code,0);await shut;await f.boxes.closeAll()
 assert.deepEqual([f.boxes.ids(),readdirSync(f.store)],[[],[]])
})

test('沙箱副本不在用户的仓库里留任何东西',async t=>{
 const f=setup(t,{git:true}),list=()=>readdirSync(join(f.root,'.git'),{recursive:true}).sort(),before=list()
 await f.go('');assert.deepEqual(list(),before);await f.boxes.closeAll();assert.deepEqual(list(),before)
})
