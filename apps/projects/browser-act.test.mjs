import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createContext,runInContext} from 'node:vm'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {setTimeout as delay} from 'node:timers/promises'
import {BROWSER_ACT_ERRORS,createInteractiveBrowser,createBrowserActTools,isCaptchaPage,
 isPaymentPage,isPaymentField,isPasswordOrSecretField,isSubmitOrDestructiveAction} from './browser-act.mjs'

const url='https://example.org/catalog'
const resolve=async()=>[{address:'93.184.216.34',family:4}]
const rejects=(promise,code)=>assert.rejects(promise,{code})

function element(localName,attr={}){
 const el={localName,type:localName==='input'?'text':'',value:'',innerText:'',events:[],clicks:0,...attr,
  checkVisibility(){return !this.hidden},
  getClientRects(){return this.empty?[]:[{}]},
  closest(selector){return selector==='form'?this.form:null},
  matches(){return !!this.disabled},
  getAttribute(name){return this[name]??null},
  click(){this.clicks++;this.onClick?.()},
  dispatchEvent(event){this.events.push([event.type,event.bubbles])}
 }
 if(attr.options){
  el.options=attr.options.map(([value,label,disabled],index)=>({value,label,index,matches:()=>disabled}))
  Object.defineProperty(el,'selectedIndex',{set(i){el.value=el.options[i].value}})
 }
 return el
}
const input=attr=>element('input',attr)
const button=(innerText,attr)=>element('button',{innerText,...attr})

// Run the real isolated-world function against a small deterministic DOM.
// The fixture provides only the DOM APIs, never ref or policy decisions.
function fixture(t,nodes=[],options={}){
 const location={href:url}
 const document={title:'Catalog',body:{innerText:'Choose an item from the catalog.',scrollHeight:2400},
  documentElement:{scrollHeight:2400},querySelectorAll:()=>nodes}
 const window={scrollY:0,innerHeight:600,scrollTo({top}){this.scrollY=Math.max(0,Math.min(top,1800))}}
 const world=createContext({document,location,window,Event})
 const driver={
  visits:[],closes:0,
  navigate(href){this.visits.push(href);location.href=href},
  evaluate(fn,args){
   world.args=args
   return structuredClone(runInContext('('+fn.toString()+')(args)',world))
  },
  close(){this.closes++}
 }
 const browser=createInteractiveBrowser({path:null,driver,resolve,...options})
 t.after(()=>browser.close())
 return {browser,document,location,driver,nodes}
}

test('frozen errors and multilingual classifiers recognize sensitive metadata',()=>{
 assert.ok(Object.isFrozen(BROWSER_ACT_ERRORS))
 assert.equal(new Set(BROWSER_ACT_ERRORS).size,14)
 for(const autocomplete of ['current-password','new-password','section-a one-time-code','cc-number']){
  assert.ok(isPasswordOrSecretField({autocomplete}))
 }
 for(const name of ['OTP','pin','userPassword','verification_code','\u5bc6\u7801'])assert.ok(isPasswordOrSecretField({name}))
 for(const name of ['creditCardNumber','billing_address','CVV','IBAN','card-number','\u94f6\u884c\u5361'])assert.ok(isPaymentField({name}))
 for(const label of ['Remove','place order','Confirm','\u63d0\u4ea4','\u5220\u9664','\u4ed8\u6b3e'])assert.ok(isSubmitOrDestructiveAction({label}))
 assert.ok(isSubmitOrDestructiveAction({role:'button',inForm:true}))
 assert.ok(!isSubmitOrDestructiveAction({tag:'button',label:'Display details'}))
 assert.ok(isCaptchaPage('','\u4eba\u673a\u9a8c\u8bc1'))
 assert.ok(!isCaptchaPage('Search','Find'))
 assert.ok(isPaymentPage(url,'Checkout',''))
})

test('private, local, credentialed and non-web URLs never reach navigation',async t=>{
 const {browser,driver}=fixture(t)
 for(const target of ['http://localhost','http://127.1','http://0x7f000001','http://10.1.1.1',
  'http://169.254.169.254','https://[::1]','http://[fe80::1]','https://[::ffff:127.0.0.1]',
  'https://[fd00::12]','https://a:b@example.org','file:///etc/hosts','javascript:void(0)','data:,x','']){
  await rejects(browser.snapshot({url:target}),'bad_url')
 }
 assert.deepEqual(driver.visits,[])
})
test('mixed DNS answers, lookup errors and empty results fail closed',async t=>{
 for(const answer of [[...await resolve(),{address:'192.168.1.10'}],[],null]){
  const {browser,driver}=fixture(t,[],{resolve:async()=>{if(answer===null)throw Error('dns');return answer}})
  await rejects(browser.snapshot({url}),'bad_url')
  assert.equal(driver.visits.length,0)
 }
})
test('snapshot checks final address and action rechecks a rebound host',async t=>{
 let privateNow=false
 const {browser,driver}=fixture(t,[button('More',{onClick(){privateNow=true}})],{
  resolve:async()=>privateNow?[{address:'10.0.0.1'}]:resolve()
 })
 await browser.snapshot({url})
 await rejects(browser.click({ref:'e1'}),'bad_url')
 privateNow=false
 driver.navigate=()=>{privateNow=true}
 await rejects(browser.snapshot({url}),'bad_url')
})
test('rejects private link destinations before dispatch and private redirects after a click',async t=>{
 const link=element('a',{href:'http://192.168.0.1'}),next=button('Next')
 const {browser,location}=fixture(t,[link,next])
 next.onClick=()=>{location.href='http://127.0.0.1/'}
 await browser.snapshot({url})
 await rejects(browser.click({ref:'e1'}),'bad_url')
 assert.equal(link.clicks,0)
 await rejects(browser.click({ref:'e2'}),'bad_url')
 await rejects(browser.click({ref:'e2'}),'stale_ref')
})
test('challenge before navigation settles or after a snapshot requires a person',async t=>{
 const next=button('Next')
 const {browser,document}=fixture(t,[next])
 document.title='Just a moment...'
 await rejects(browser.snapshot({url}),'needs_person')
 document.title='Browse'
 await browser.snapshot({url})
 document.body.innerText='Verify you are a human'+' '.repeat(2000)
 await rejects(browser.click({ref:'e1',confirmSubmit:true}),'needs_person')
 assert.equal(next.clicks,0)
})
test('payment pages and payment destinations are blocked even with confirmation',async t=>{
 const link=element('a',{href:'https://checkout.example.org/session'})
 const {browser,driver,document}=fixture(t,[link])
 for(const target of ['https://pay.example.org','https://example.org/checkout','https://www.paypal.com/','https://example.org/%70ayment']){
  await rejects(browser.snapshot({url:target}),'payment_blocked')
 }
 assert.deepEqual(driver.visits,[])
 await browser.snapshot({url})
 await rejects(browser.click({ref:'e1',confirmSubmit:true}),'payment_blocked')
 assert.equal(link.clicks,0)
 document.body.innerText='Enter your card details'
 await rejects(browser.snapshot({url}),'payment_blocked')
})
test('visible controls have deterministic refs, a hard limit and fresh epochs',async t=>{
 const {browser}=fixture(t,[input({hidden:true}),input({type:'hidden'}),input({empty:true}),
  ...Array.from({length:140},(_,i)=>button('Item '+i))])
 const a=await browser.snapshot({url}),b=await browser.snapshot()
 assert.equal(a.elements.length,120)
 assert.equal(a.elements[0].label,'Item 0')
 assert.equal(a.elements.at(-1).ref,'e120')
 assert.deepEqual(a.elements,b.elements)
 assert.notEqual(a.snapshotId,b.snapshotId)
 await rejects(browser.click({ref:'e1',snapshotId:a.snapshotId}),'stale_ref')
 for(const ref of ['e121','e01','0','__proto__',undefined])await rejects(browser.click({ref}),'stale_ref')
})
test('password, OTP, card, billing and file fields have no preview and cannot be activated',async t=>{
 const fields=[input({type:'password'}),input({autocomplete:'one-time-code'}),input({name:'PIN'}),
  input({autocomplete:'cc-number'}),input({placeholder:'CVV'}),input({name:'billingAddress'}),input({type:'file'})]
 for(const f of fields)f.value='never-export-this'
 const {browser}=fixture(t,fields)
 const page=await browser.snapshot({url})
 assert.doesNotMatch(JSON.stringify(page),/never-export-this/)
 for(const [i,e] of page.elements.entries()){
  const kind=i<3?'password':i<6?'payment':'file'
  assert.equal(e.blockedReason,kind+'_field')
  assert.equal(e.valuePreview,'')
  await rejects(browser.fill({ref:e.ref,value:'new'}),kind==='file'?'not_editable':kind+'_blocked')
  await rejects(browser.click({ref:e.ref,confirmSubmit:true}),kind==='file'?'sensitive_element':kind+'_blocked')
  assert.equal(fields[i].clicks,0)
  assert.deepEqual(fields[i].events,[])
 }
})
test('fill checks editability and length and fires input followed by change',async t=>{
 const {browser,nodes}=fixture(t,[input({placeholder:'Search'}),element('textarea'),input({readOnly:true}),
  input({disabled:true}),input({type:'checkbox'}),button('Next')])
 const first=await browser.snapshot({url})
 for(const ref of ['e3','e4','e5','e6'])await rejects(browser.fill({ref,value:'try'}),'not_editable')
 for(const value of [null,9,'a'.repeat(4001)])await rejects(browser.fill({ref:'e1',value}),'bad_args')
 const value='a'.repeat(4000)
 const result=await browser.fill({ref:'e1',value,snapshotId:first.snapshotId})
 assert.equal(result.filled,'e1')
 assert.notEqual(first.snapshotId,result.snapshot.snapshotId)
 assert.equal(nodes[0].value,value)
 assert.deepEqual(nodes[0].events,[['input',true],['change',true]])
 assert.equal(result.snapshot.elements[0].valuePreview,value.slice(0,160))
 await browser.fill({ref:'e2',value:'a\nb'})
 assert.equal(nodes[1].value,'a\nb')
})
test('destructive, submit and form controls require literal true to click',async t=>{
 const {browser,nodes}=fixture(t,[button('Delete'),input({type:'submit',value:'Send'}),
  element('div',{role:'button',form:{action:url},innerText:'Next'})])
 const {snapshotId}=await browser.snapshot({url})
 for(const ref of ['e1','e2','e3']){
  const res=await browser.click({ref,confirmSubmit:'true'})
  assert.equal(res.code,'confirm_submit')
  assert.equal(res.needsConfirm,true)
  assert.equal(res.ok,false)
 }
 assert.deepEqual(nodes.map(x=>x.clicks),[0,0,0])
 const res=await browser.click({ref:'e1',snapshotId,confirmSubmit:true})
 assert.equal(res.clicked,'e1')
 assert.equal(nodes[0].clicks,1)
 assert.notEqual(res.snapshot.snapshotId,snapshotId)
})
test('a changed input or replacement node cannot inherit a ref',async t=>{
 const {browser,nodes}=fixture(t,[input(),button('Continue')])
 const page=await browser.snapshot({url})
 page.elements[0].type='text'
 nodes[0].type='password'
 await rejects(browser.fill({ref:'e1',value:'x'}),'password_blocked')
 nodes[1]=button('Continue')
 await rejects(browser.click({ref:'e2'}),'stale_ref')
 assert.equal(nodes[1].clicks,0)
})
test('select by value and label, reject missing, disabled and non-select options',async t=>{
 const {browser,nodes}=fixture(t,[element('select',{options:[['b','Blue'],['r','Red'],['g','Green',true]]}),input()])
 await browser.snapshot({url})
 await rejects(browser.select({ref:'e2',value:'x'}),'not_selectable')
 for(const value of ['b','Red']){
  const result=await browser.select({ref:'e1',value})
  assert.equal(result.selected,value)
  assert.equal(result.snapshot.elements[0].valuePreview,value==='b'?'b':'r')
 }
 for(const value of ['Green','missing']){
  await rejects(browser.select({ref:'e1',value}),'not_selectable')
  await browser.snapshot()
 }
 assert.equal(nodes[0].events.length,4)
})
test('scroll supports both boundaries and relative distances',async t=>{
 const {browser}=fixture(t)
 const page=await browser.snapshot({url})
 assert.equal(page.viewportHeight,600)
 assert.equal(page.pageHeight,2400)
 for(const [args,y] of [[{},600],[{direction:'up',amount:100},500],[{direction:'bottom'},1800],[{direction:'top'},0]]){
  const result=await browser.scroll(args)
  assert.equal(result.scrollY,y)
  assert.equal(result.snapshot.scrollY,y)
 }
 await rejects(browser.scroll({direction:'left'}),'bad_args')
 await rejects(browser.scroll({amount:-2}),'bad_args')
})

test('the harness tools validate schemas, relay results and disallow self-approval',async t=>{
 const {browser,nodes}=fixture(t,[button('Delete'),input(),element('select',{options:[['a','Alpha']]})])
 const tools=createBrowserActTools({browser})
 assert.deepEqual(tools.specs.map(s=>s.name),['browser_snapshot','browser_click','browser_fill','browser_select','browser_scroll'])
 const first=await tools.run('browser_snapshot',{url})
 assert.ok(first.ok)
 assert.deepEqual(first.source,[url])
 const snapshotId=JSON.parse(first.text).snapshotId
 assert.equal((await tools.run('browser_click',{ref:'e1',confirmSubmit:true})).code,'bad_args')
 const res=await tools.run('browser_click',{ref:'e1',snapshotId})
 assert.equal(res.code,'confirm_submit')
 assert.deepEqual(res.target,{ref:'e1',label:'Delete',tag:'button',url})
 assert.equal(nodes[0].clicks,0)
 assert.ok((await tools.run('browser_fill',{ref:'e2',value:'query'})).ok)
 assert.equal((await tools.run('browser_click',{ref:'e1',snapshotId})).code,'stale_ref')
 assert.ok((await tools.run('browser_select',{ref:'e3',value:'Alpha'})).ok)
 assert.ok((await tools.run('browser_scroll',{})).ok)
 assert.equal((await tools.run('browser_snapshot',{url:'http://127.0.0.1'})).code,'bad_url')
 assert.equal((await tools.run('browser_unknown',{})).code,'bad_args')
})
test('host can deny or approve and receives the original target only once',async t=>{
 const {browser,nodes}=fixture(t,[button('Confirm')])
 await browser.snapshot({url})
 for(const verdict of [false,'deny',true]){
  let count=0
  const tools=createBrowserActTools({browser,approveSubmit:async target=>{
   assert.deepEqual(target,{ref:'e1',label:'Confirm',tag:'button',url})
   count++
   return verdict
  }})
  const result=await tools.run('browser_click',{ref:'e1'})
  assert.equal(result.code,verdict===true?'':'not_approved')
  assert.equal(result.ok,verdict===true)
  assert.equal(count,1)
 }
 assert.equal(nodes[0].clicks,1)
})
test('an approval cannot cross a snapshot change even if the caller omitted snapshotId',async t=>{
 const {browser,nodes}=fixture(t,[button('Delete')])
 await browser.snapshot({url})
 const tools=createBrowserActTools({browser,approveSubmit:async()=>{await browser.snapshot();return true}})
 assert.equal((await tools.run('browser_click',{ref:'e1'})).code,'stale_ref')
 assert.equal(nodes[0].clicks,0)
})
test('changing a form destination during approval cancels submission',async t=>{
 const form={action:url}
 const {browser,nodes}=fixture(t,[button('Continue',{form})])
 await browser.snapshot({url})
 const tools=createBrowserActTools({browser,approveSubmit:async()=>{
  form.action='https://other.example.org/unapproved'
  return true
 }})
 assert.equal((await tools.run('browser_click',{ref:'e1'})).code,'stale_ref')
 assert.equal(nodes[0].clicks,0)
})
test('payment or human checks that appear after click prevent a new snapshot',async t=>{
 const {browser,nodes,document}=fixture(t,[button('Continue')])
 for(const [title,code] of [['Checkout','payment_blocked'],['CAPTCHA','needs_person']]){
  document.title='Catalog'
  nodes[0].onClick=()=>{document.title=title}
  await browser.snapshot({url})
  await rejects(browser.click({ref:'e1'}),code)
  await rejects(browser.click({ref:'e1'}),'stale_ref')
 }
})
test('concurrent actions serialize and consume the same snapshot only once',async t=>{
 const {browser,nodes}=fixture(t,[button('Details')])
 const {snapshotId}=await browser.snapshot({url})
 const args={ref:'e1',snapshotId}
 const [first,second]=await Promise.allSettled([browser.click(args),browser.click(args)])
 assert.equal(first.value.ok,true)
 assert.equal(second.reason.code,'stale_ref')
 assert.equal(nodes[0].clicks,1)
})
test('idle expiry closes the session, drops refs and permits a new navigation',async t=>{
 const {browser,driver}=fixture(t,[button('Show')],{idleMs:15})
 const first=await browser.snapshot({url})
 await delay(45)
 assert.equal(driver.closes,1)
 await rejects(browser.click({ref:'e1'}),'stale_ref')
 assert.notEqual((await browser.snapshot({url})).snapshotId,first.snapshotId)
 await browser.close()
 await browser.close()
 assert.equal(driver.closes,2)
 await rejects(browser.snapshot({url}),'browser_closed')
})
test('timeout and cancellation stop the driver without publishing late snapshots',async t=>{
 const {browser,driver}=fixture(t,[input()])
 const pending=Promise.withResolvers()
 driver.navigate=()=>pending.promise
 await rejects(browser.snapshot({url,timeoutMs:15}),'timeout')
 assert.equal(driver.closes,1)
 pending.resolve()
 await rejects(browser.click({ref:'e1'}),'stale_ref')
 const controller=new AbortController()
 driver.navigate=()=>{controller.abort();return new Promise(()=>{})}
 await assert.rejects(browser.snapshot({url,signal:controller.signal}),{name:'AbortError'})
 assert.equal(driver.closes,2)
})
test('no browser returns no_browser without starting a process',async()=>{
 const browser=createInteractiveBrowser({path:null,resolve})
 await rejects(browser.snapshot({url}),'no_browser')
 await browser.close()
})
test('closing while navigating rejects the operation and pending callers',async t=>{
 const {browser,driver}=fixture(t)
 const started=Promise.withResolvers()
 driver.navigate=()=>{started.resolve();return new Promise(()=>{})}
 const navigating=rejects(browser.snapshot({url}),'browser_closed')
 const queued=rejects(browser.snapshot({url}),'browser_closed')
 await started.promise
 await browser.close()
 await Promise.all([navigating,queued])
 assert.equal(driver.closes,1)
})

// Exercise framing, request interception, navigation and teardown without
// creating a Chrome profile or making any external requests.
test('the pipe driver denies downloads, checks subresources and blocks private redirects',async t=>{
 const child=new EventEmitter(),out=new PassThrough(),input=new PassThrough()
 child.stdio=[null,null,null,out,input]
 child.kill=()=>child.emit('exit')
 const commands=[],events=[]
 let launch,redirect=false
 const emit=message=>input.write(JSON.stringify(message)+'\0')
 const paused=(requestId,resourceType,href)=>emit({sessionId:'s',method:'Fetch.requestPaused',
  params:{frameId:'f',requestId,resourceType,request:{url:href}}})
 out.on('data',chunk=>{
  const {id,method,params}=JSON.parse(chunk.toString().slice(0,-1))
  commands.push({method,params})
  const results={
   'Target.createTarget':{targetId:'t'},'Target.attachToTarget':{sessionId:'s'},
   'Page.getFrameTree':{frameTree:{frame:{id:'f'}}},'Page.createIsolatedWorld':{executionContextId:123},
   'Runtime.evaluate':{result:{value:{url,title:'List',text:'Page contents',elements:[]}}}
  }
  if(method==='Page.navigate'){
   paused('asset','Image','http://169.254.169.254/private')
   paused('main','Document',redirect?'https://[::1]/':url)
   events.push(id)
   return
  }
  emit({id,result:results[method]??{}})
  if(method.startsWith('Fetch.')&&params.requestId==='main'){
   emit({id:events.shift(),result:redirect?{errorText:'ERR_ACCESS_DENIED'}:{loaderId:'l'}})
   emit({sessionId:'s',method:'Page.loadEventFired',params:{}})
  }
  if(method==='Browser.close')queueMicrotask(()=>child.emit('exit'))
 })
 const browser=createInteractiveBrowser({dir:process.cwd(),path:'fake-chrome',resolve,start:(path,flags,opts)=>{
  launch={path,flags,opts}
  return child
 }})
 t.after(()=>browser.close())
 assert.equal(launch,undefined)
 const page=await browser.snapshot({url,timeoutMs:3000})
 assert.equal(page.url,url)
 assert.ok(launch.flags.includes('--headless=new'))
 assert.ok(launch.flags.includes('--remote-debugging-pipe'))
 assert.ok(launch.flags.some(x=>x.startsWith('--user-data-dir=')))
 assert.deepEqual(launch.opts.stdio.slice(3),['pipe','pipe'])
 assert.ok(commands.some(x=>x.method==='Browser.setDownloadBehavior'&&x.params.behavior==='deny'))
 assert.ok(commands.some(x=>x.method==='Fetch.failRequest'&&x.params.requestId==='asset'))
 assert.ok(commands.some(x=>x.method==='Fetch.continueRequest'&&x.params.requestId==='main'))
 const origin=launch.flags.find(x=>x.startsWith('--proxy-server=')).split('=')[1]
 assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
 for(const source of ['Server','Proxy']){
  emit({sessionId:'s',method:'Fetch.authRequired',params:{requestId:source,authChallenge:{source,origin,realm:'pharness'}}})
 }
 const auth=commands.filter(x=>x.method==='Fetch.continueWithAuth').map(x=>x.params.authChallengeResponse)
 assert.deepEqual(auth[0],{response:'CancelAuth'})
 assert.equal(auth[1].response,'ProvideCredentials')
 assert.ok(auth[1].password)
 redirect=true
 await rejects(browser.snapshot({url,timeoutMs:3000}),'bad_url')
 await browser.close()
 assert.ok(commands.some(x=>x.method==='Fetch.failRequest'&&x.params.requestId==='main'))
 assert.ok(commands.some(x=>x.method==='Target.closeTarget'))
 assert.ok(commands.some(x=>x.method==='Browser.close'))
})
