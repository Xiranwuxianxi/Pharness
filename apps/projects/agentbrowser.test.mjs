import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import http from 'node:http'
import net from 'node:net'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import {createAgentBrowser,findAgentBrowser,pickBrowser} from './agentbrowser.mjs'
import {createGuard,publicTarget,upstreamFrom,MARKER} from './guardproxy.mjs'

const temp=()=>mkdtempSync(join(tmpdir(),'pharness-ab-'))
const PUBLIC=async()=>[{address:'93.184.216.34'}]

test('findAgentBrowser: 找不到就返回 null',()=>{
  const dir=temp()
  try{assert.equal(findAgentBrowser({PATH:dir},'linux',()=>false),null)}finally{rmSync(dir,{recursive:true,force:true})}
})
test('findAgentBrowser: POSIX 下直接用 PATH 里的可执行文件',()=>{
  const p=join('/opt/bin','agent-browser')
  assert.deepEqual(findAgentBrowser({PATH:'/nope:/opt/bin'},'linux',x=>x===p),{cmd:p,prefix:[]})
})
test('findAgentBrowser: Windows 的 .cmd 改为用 node 启动它指向的入口',()=>{
  const dir=temp()
  try{
    const shim=join(dir,'agent-browser.cmd'),js=join(dir,'node_modules','agent-browser','bin','agent-browser.js')
    mkdirSync(join(dir,'node_modules','agent-browser','bin'),{recursive:true})
    writeFileSync(shim,'@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\agent-browser\\bin\\agent-browser.js" %*\r\n')
    writeFileSync(js,'// launcher\n')
    assert.deepEqual(findAgentBrowser({PATH:dir},'win32',x=>x===shim||x===js),{cmd:process.execPath,prefix:[js]})
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('findAgentBrowser: 环境变量优先，指向 .js 时用 node 启动',()=>{
  const dir=temp()
  try{
    const js=join(dir,'agent-browser.js')
    writeFileSync(js,'// launcher\n')
    assert.deepEqual(findAgentBrowser({PHARNESS_AGENT_BROWSER:js,PATH:''},'win32',x=>x===js),{cmd:process.execPath,prefix:[js]})
    assert.equal(findAgentBrowser({PHARNESS_AGENT_BROWSER:join(dir,'missing.js'),PATH:''},'win32',()=>false),null)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('publicTarget: 本机、内网、链路本地和内网名字一律拒绝',async()=>{
  for(const h of ['127.0.0.1','10.0.0.5','192.168.1.1','172.16.0.9','169.254.1.1','::1','localhost','printer.local','foo.internal',''])assert.equal(await publicTarget(h,{resolve:PUBLIC}),null,h)
  assert.deepEqual(await publicTarget('93.184.216.34',{resolve:PUBLIC}),{address:'93.184.216.34',family:4})
  assert.deepEqual(await publicTarget('example.com',{resolve:PUBLIC}),{address:'93.184.216.34',family:4})
})
test('publicTarget: 只要有一个地址落在内网就整体拒绝，查不到也拒绝',async()=>{
  assert.equal(await publicTarget('example.com',{resolve:async()=>[{address:'93.184.216.34'},{address:'127.0.0.1'}]}),null)
  assert.equal(await publicTarget('example.com',{resolve:async()=>{throw Error('nx')}}),null)
  assert.equal(await publicTarget('example.com',{resolve:async()=>[]}),null)
})
test('upstreamFrom: 只认 http/https，没有就返回 null',()=>{
  assert.equal(upstreamFrom({}),null)
  assert.equal(upstreamFrom({PHARNESS_GUARD_UPSTREAM:'socks5://127.0.0.1:1080'}),null)
  assert.deepEqual(upstreamFrom({PHARNESS_GUARD_UPSTREAM:'http://127.0.0.1:7897'}),{hostname:'127.0.0.1',port:7897,auth:''})
})

const tunnel=(guard,target,auth=true)=>new Promise(resolve=>{
  const port=Number(/@127\.0\.0\.1:(\d+)$/.exec(guard.url())[1])
  const s=net.connect(port,'127.0.0.1',()=>{
    s.write('CONNECT '+target+' HTTP/1.1\r\nHost: '+target+'\r\n'+(auth?'Proxy-Authorization: Basic '+Buffer.from(guard.url().slice('http://'.length).split('@')[0]).toString('base64')+'\r\n':'')+'\r\n')
  })
  let buf=''
  s.on('data',d=>{buf+=d;if(buf.includes('\r\n\r\n')){s.end();resolve(buf.split('\r\n')[0])}})
  s.on('error',()=>resolve('ERR'))
  setTimeout(()=>{s.destroy();resolve('TIMEOUT')},4000)
})
test('守卫代理：没有口令 407，内网目标 403 并计数，公开目标放行',async()=>{
  const guard=createGuard({resolve:PUBLIC,connect:(port,address,cb)=>{const s=new PassThrough();setImmediate(cb);return s}})
  await guard.listen()
  try{
    assert.match(await tunnel(guard,'example.com:443',false),/^HTTP\/1\.1 407/)
    assert.match(await tunnel(guard,'127.0.0.1:8080'),/^HTTP\/1\.1 403/)
    assert.match(await tunnel(guard,'[::1]:8080'),/^HTTP\/1\.1 403/)
    assert.equal(guard.blocked,2)
    assert.match(await tunnel(guard,'example.com:443'),/^HTTP\/1\.1 200/)
  }finally{await guard.close()}
})
test('守卫代理：普通 http 请求同样逐个核对，探测页不需要口令',async()=>{
  const guard=createGuard({resolve:PUBLIC})
  const port=await guard.listen()
  const auth='Basic '+Buffer.from(guard.url().slice('http://'.length).split('@')[0]).toString('base64')
  const get=(path,headers={})=>new Promise(resolve=>{
    const req=http.request({host:'127.0.0.1',port,path,method:'GET',headers},res=>{let b='';res.on('data',d=>b+=d);res.on('end',()=>resolve([res.statusCode,b]))})
    req.on('error',()=>resolve([0,'']));req.end()
  })
  try{
    assert.deepEqual(await get('/__pharness/probe'),[200,MARKER])
    assert.deepEqual(await get('http://127.0.0.1:9/x',{'Proxy-Authorization':auth}),[403,'refused'])
    assert.deepEqual(await get('http://example.com/x'),[407,''])
  }finally{await guard.close()}
})

// 假的 agent-browser 进程：按命令和目标地址返回写好的结果，并记下每次启动参数。
function fakeCli(script){
  const calls=[]
  const spawn=(cmd,args)=>{
    const child=new EventEmitter()
    child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{}
    const i=args.lastIndexOf('--executable-path'),command=args[i+2],target=args[i+3]??''
    calls.push({cmd,args,command,target})
    const reply=script(command,target,calls.length)
    setImmediate(()=>{
     if(reply===null||reply?.hang){child.emit('close',1);return}
     child.stdout.write(JSON.stringify(reply?.body??{success:true,data:{}}))
     child.emit('close',reply?.code??0)
    })
    return child
  }
  return {spawn,calls}
}
const envFor=dir=>{
  const chrome=join(dir,'Google','Chrome','Application','chrome.exe')
  mkdirSync(join(dir,'Google','Chrome','Application'),{recursive:true})
  writeFileSync(chrome,'')
  const cli=join(dir,'agent-browser.js')
  writeFileSync(cli,'// launcher\n')
  return {PHARNESS_AGENT_BROWSER:cli,ProgramFiles:dir,PATH:''}
}
const page=(over={})=>({body:{success:true,data:{result:JSON.stringify({title:'T',url:'https://example.com/page',text:'x'.repeat(500),links:[['a','https://example.com/a']],...over})}}})
const ok=url=>({success:true,data:{url,title:'t'}})

test('agent-browser：自检通过才启用，读网页只做导航和读取',async()=>{
  const dir=temp()
  try{
    const {spawn,calls}=fakeCli((command,target)=>{
      if(command==='open'&&/bing\.com/.test(target))return {body:ok('https://www.bing.com/')}
      if(command==='open'&&/127\.0\.0\.1/.test(target))return {code:1,body:{success:false,error:'Timed out'}}
      if(command==='open')return {body:ok(target)}
      if(command==='eval')return page()
      return {body:{success:true,data:{}}}
    })
    const ab=createAgentBrowser({dir,env:envFor(dir),spawn,resolve:PUBLIC,idleMs:0})
    assert.equal(ab.available(),true)
    assert.equal(await ab.start(),true)
    const r=await ab.read('https://example.com/page')
    assert.equal(r.url,'https://example.com/page')
    assert.equal(r.text.length,500)
    assert.deepEqual(r.links,[['a','https://example.com/a']])
    // 浏览器必须经由带口令的守卫代理出门，并且不绕过本机地址。
    const flags=calls[0].args.join(' ')
    assert.match(flags,/--proxy http:\/\/pharness:[0-9a-f]{36}@127\.0\.0\.1:\d+/)
    assert.match(flags,/--proxy-bypass-list=<-loopback>/)
    assert.match(flags,/--executable-path \S+chrome\.exe/)
    // 用到的命令只有 open 和 eval，没有点击、输入或下载。
    assert.deepEqual([...new Set(calls.map(c=>c.command))].sort(),['eval','open'])
    await ab.close()
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('agent-browser：正文太薄时再取一次它自己的正文',async()=>{
  const dir=temp()
  try{
    const {spawn}=fakeCli((command,target)=>{
      if(command==='open'&&/bing\.com/.test(target))return {body:ok('https://www.bing.com/')}
      if(command==='open'&&/127\.0\.0\.1/.test(target))return {code:1,body:{success:false,error:'Timed out'}}
      if(command==='open')return {body:ok(target)}
      if(command==='eval')return page({text:'短'})
      if(command==='read')return {body:{success:true,data:{content:'  '+'y'.repeat(900)+'  '}}}
      return {body:{success:true,data:{}}}
    })
    const ab=createAgentBrowser({dir,env:envFor(dir),spawn,resolve:PUBLIC,idleMs:0})
    const r=await ab.read('https://example.com/page')
    assert.equal(r.text,'y'.repeat(900))
    await ab.close()
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('agent-browser：验证页交给用户，跳到内网地址直接拒绝',async()=>{
  const dir=temp()
  try{
    const {spawn}=fakeCli((command,target)=>{
      if(command==='open'&&/bing\.com/.test(target))return {body:ok('https://www.bing.com/')}
      if(command==='open'&&/127\.0\.0\.1/.test(target))return {code:1,body:{success:false,error:'Timed out'}}
      if(command==='open'&&/jump/.test(target))return {body:ok('http://127.0.0.1:8080/admin')}
      if(command==='open')return {body:ok(target)}
      if(command==='eval')return page({title:'安全验证',text:'请完成人机验证后继续',links:[]})
      return {body:{success:true,data:{}}}
    })
    const ab=createAgentBrowser({dir,env:envFor(dir),spawn,resolve:PUBLIC,idleMs:0})
    await assert.rejects(ab.read('https://example.com/walled'),e=>e.code==='needs_person'&&e.url==='https://example.com/page')
    // 公开地址跳到内网：请求已经发出，但内容一律不读。
    await assert.rejects(ab.read('https://example.com/jump'),e=>e.code==='bad_url')
    await assert.rejects(ab.read('http://192.168.1.1/'),e=>e.code==='bad_url')
    await ab.close()
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('agent-browser：浏览器绕过守卫时整个不用',async()=>{
  const dir=temp()
  try{
    const {spawn}=fakeCli((command,target)=>{
      if(command==='open'&&/bing\.com/.test(target))return {body:ok('https://www.bing.com/')}
      if(command==='open'&&/127\.0\.0\.1/.test(target))return {body:ok(target)}
      if(command==='eval')return {body:{success:true,data:{result:JSON.stringify('page says '+MARKER)}}}
      return {body:{success:true,data:{}}}
    })
    const ab=createAgentBrowser({dir,env:envFor(dir),spawn,resolve:PUBLIC,idleMs:0})
    assert.equal(await ab.start(),false)
    await assert.rejects(ab.read('https://example.com/page'),e=>e.code==='unavailable')
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('agent-browser：没有可执行文件或没有浏览器时不可用',async()=>{
  const dir=temp()
  try{
    const none=createAgentBrowser({dir,env:{PATH:''},spawn:()=>{throw Error('nope')},resolve:PUBLIC})
    assert.equal(none.available(),false)
    assert.equal(await none.start(),false)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

const stub=(over={})=>({available:()=>true,start:async()=>true,read:async()=>({from:'ab'}),search:async()=>({from:'ab'}),close:async()=>{},...over})
test('选浏览器：读网页失败退回内置浏览器，内网地址不退回',async()=>{
  const dir=temp()
  try{
    let abReads=0,builtinReads=0
    const builtin=stub({read:async()=>{builtinReads++;return {from:'builtin'}},signedIn:()=>false,signIn:async()=>'host'})
    const ab=stub({read:async url=>{abReads++;if(url==='https://example.com/bad')throw Object.assign(Error('bad_url'),{code:'bad_url'});throw Error('boom')}})
    const pick=pickBrowser({dir,builtin,env:{},create:()=>ab})
    assert.deepEqual(await pick.read('https://example.com/a'),{from:'builtin'})
    await assert.rejects(pick.read('https://example.com/bad'),e=>e.code==='bad_url')
    assert.equal(builtinReads,1)
    // 连续失败两次后不再尝试 agent-browser。
    await pick.read('https://example.com/a')
    assert.equal(abReads,3)
    assert.deepEqual(await pick.read('https://example.com/a'),{from:'builtin'})
    assert.equal(abReads,3)
    assert.equal(builtinReads,3)
    assert.equal(pick.signedIn('https://example.com/'),false)
    assert.equal(await pick.signIn('example.com'),'host')
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('选浏览器：搜索失败第一次直接报错，第二次退回内置浏览器',async()=>{
  const dir=temp()
  try{
    let abSearches=0,builtinSearches=0
    const builtin=stub({search:async()=>{builtinSearches++;return {from:'builtin'}}})
    const ab=stub({search:async()=>{abSearches++;throw Error('needs_person')}})
    const pick=pickBrowser({dir,builtin,env:{},create:()=>ab})
    await assert.rejects(pick.search('q'),/needs_person/)
    assert.deepEqual(await pick.search('q'),{from:'builtin'})
    assert.equal(abSearches,2)
    assert.equal(builtinSearches,1)
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('选浏览器：自检不通过或指定 cdp 时只用内置浏览器',async()=>{
  const dir=temp()
  try{
    const builtin=stub({read:async()=>({from:'builtin'})})
    const off=pickBrowser({dir,builtin,env:{},create:()=>stub({start:async()=>false})})
    assert.deepEqual(await off.read('https://example.com/a'),{from:'builtin'})
    assert.equal(pickBrowser({dir,builtin,env:{PHARNESS_BROWSER:'cdp'},create:()=>{throw Error('should not create')}}),builtin)
    assert.equal(pickBrowser({dir,builtin:null,env:{},create:()=>{throw Error('should not create')}}),null)
  }finally{rmSync(dir,{recursive:true,force:true})}
})
