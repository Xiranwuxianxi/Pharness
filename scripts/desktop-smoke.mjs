// 桌面适配器平台冒烟检查：给 GitHub Actions 的 desktop-smoke.yml 和本机开发者用。
//   Linux（X11）：自建两个 GTK3 测试窗口，验证后台列窗口、界面树、脱敏、策略拦截、文字输入、点击、按键、滚动和截图，
//     并确认目标窗口始终没有拿到前台、真实光标没有移动（需要 DISPLAY、窗口管理器、AT-SPI、python3-gi 与 ImageMagick）。
//   macOS：核验 status 能力报告与只读路径，在没有辅助功能权限的 CI runner 上也能返回结构化结果而不崩溃。
//   Windows：请用 node scripts/desktop-check.mjs --input（本脚本不重复实现）。
// 数据库在内存中，临时文件在结束时清理。
import {execFileSync,spawn} from 'node:child_process'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {openStore} from '../apps/projects/store.mjs'
import {desktop} from '../apps/projects/desktop.mjs'
import {decodePng} from '../apps/projects/desktop/png.mjs'

const PHONE='13812345678'
const PASSWORD='not-a-real-password'
const TITLE='Pharness Smoke '+process.pid
const FOREGROUND='Pharness Foreground'

// GTK3 测试窗口：所有控件都能通过 AT-SPI 读到；按键与滚动写入专门的标签，便于用界面树核对是否真的送达。
const LINUX_APP=`import sys
import gi
gi.require_version('Gtk','3.0')
from gi.repository import Gtk, Gdk
title=sys.argv[1]
w=Gtk.Window(title=title)
w.set_default_size(480,360)
sw=Gtk.ScrolledWindow()
sw.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.ALWAYS)
box=Gtk.Box(orientation=Gtk.Orientation.VERTICAL,spacing=6)
def named(widget,name):
    widget.get_accessible().set_name(name)
    return widget
def label(name,text):
    l=Gtk.Label(label=text)
    l.set_xalign(0)
    named(l,name)
    return l
phone=label('电话 ${PHONE}','电话 ${PHONE}')
entry=named(Gtk.Entry(),'输入框')
passwd=named(Gtk.Entry(),'口令');passwd.set_visibility(False);passwd.set_text('not-a-real-password')
status=label('状态标签','状态初始')
keys=label('按键记录','无')
scrolled=label('滚动记录','0')
go=Gtk.Button(label='测试按钮');go.get_accessible().set_name('测试按钮')
go2=Gtk.Button(label='测试按钮二');go2.get_accessible().set_name('测试按钮二')
danger=Gtk.Button(label='删除全部');danger.get_accessible().set_name('删除全部')
def on_go(b):
    status.set_text('已点击')
def on_go2(b):
    status.set_text('已点击二')
def on_danger(b):
    status.set_text('误删')
def on_key(widget,event):
    name=Gdk.keyval_name(event.keyval) or 'unknown'
    keys.set_text('key:'+name)
    return False
go.connect('clicked',on_go)
go2.connect('clicked',on_go2)
danger.connect('clicked',on_danger)
w.connect('key-press-event',on_key)
sw.get_vadjustment().connect('value-changed',lambda adj: scrolled.set_text(str(int(adj.get_value()))))
box.pack_start(phone,False,False,0)
box.pack_start(entry,False,False,0)
box.pack_start(passwd,False,False,0)
box.pack_start(status,False,False,0)
box.pack_start(keys,False,False,0)
box.pack_start(scrolled,False,False,0)
box.pack_start(go,False,False,0)
box.pack_start(go2,False,False,0)
box.pack_start(danger,False,False,0)
spacer=Gtk.Box();spacer.set_size_request(-1,1200);box.pack_start(spacer,False,False,0)
sw.add(box)
w.add(sw)
w.connect('destroy',Gtk.main_quit)
w.show_all()
Gtk.main()
`

function mkTools(platform){
  const x=(cmd,args)=>{try{return execFileSync(cmd,args,{encoding:'utf8'}).trim()}catch(e){return ''}}
  if(platform==='linux'){
    const active=()=>{
      const m=/^x:(-?\d+) y:(-?\d+)/.exec(x('xdotool',['getmouselocation']))
      return {window:x('xdotool',['getactivewindow']),mouse:m?m[1]+','+m[2]:''}
    }
    return {active}
  }
  return null
}

async function smoke(platform){
  const dir=mkdtempSync(join(tmpdir(),'pharness-smoke-'))
  const store=openStore(':memory:')
  const api=desktop(store,{dataDir:dir})
  const chat=Number(store.call({op:'newStandalone'}))
  const children=[]
  let bad=0
  const check=(name,ok,note='')=>{if(!ok)bad++;console.log((ok?'通过  ':'失败  ')+name+(note?'：'+note:''))}
  const error=async(op,args)=>{try{await api.call(chat,op,args);return ''}catch(e){return (e.code||'error')+' '+e.message}}
  const timed=async(op,args)=>{const from=Date.now();const result=await api.call(chat,op,args);return {result,ms:Date.now()-from}}
  const tools=mkTools(platform)

  try{
    console.log('平台',platform)
    store.call({op:'desktopGrantSet',chat,level:'control'})
    if(platform==='linux'){
      const appFile=join(dir,'app.py')
      writeFileSync(appFile,LINUX_APP)
      const fg=spawn('python3',[appFile,FOREGROUND],{stdio:'ignore'});children.push(fg)
      const targetApp=spawn('python3',[appFile,TITLE],{stdio:'ignore'});children.push(targetApp)
      await wait(2500)

      const status=await timed('status')
      const caps=status.result.capabilities
      console.log('status',status.ms+'ms',JSON.stringify(caps))
      check('报告读取、操控与界面树能力',!!(caps&&caps.read&&caps.control&&caps.tree))

      let list,target
      const locate=async()=>{list=await timed('listWindows');target=list.result.windows.find(w=>w.title===TITLE)}
      for(let i=0;i<25;i++){
        await locate()
        if(target&&list.result.windows.some(w=>w.title===FOREGROUND))break
        await wait(300)
      }
      // 把另一个测试窗口设为当前前台窗口，模拟用户正在别的窗口里干活；之后目标窗口必须一直留在后台。
      const fgWin=list.result.windows.find(w=>w.title===FOREGROUND)
      if(fgWin){try{execFileSync('wmctrl',['-ia','0x'+Number(fgWin.id).toString(16)])}catch{};await wait(400);await locate()}
      const activeWindow=list.result.windows.find(w=>w.active)
      const activeBefore=tools.active()
      console.log('前台窗口',activeBefore.window,'光标',activeBefore.mouse)
      console.log('listWindows',list.ms+'ms','共',list.result.windows.length,'个；目标',target?.id,'前台',activeWindow?.title)
      check('列出窗口并找到目标窗口',!!target)
      check('目标窗口没有在前台',!!target&&!target.active&&activeWindow?.title===FOREGROUND)
      if(!target)throw Error('没有可检查的窗口')
      const windowId=target.id

      const reload=async()=>(await api.call(chat,'getTree',{windowId})).nodes
      const tree=await timed('getTree',{windowId})
      let nodes=tree.result.nodes
      const named=name=>nodes.find(n=>n.name===name)
      console.log('getTree',tree.ms+'ms','共',nodes.length,'个节点：',nodes.map(n=>n.role+'/'+n.name).join(' | '))
      check('读取界面树并包含各个控件',['输入框','口令','测试按钮','删除全部','状态标签','按键记录','滚动记录'].every(name=>!!named(name)))
      const text=JSON.stringify(nodes)
      check('口令框标记且不含内容',named('口令')?.password===true&&named('口令')?.value===''&&!text.includes(PASSWORD))
      check('电话号码在界面树里已掩码',!text.includes(PHONE)&&text.includes('138••••5678'))

      const shot=await timed('screenshot',{windowId})
      const s=shot.result
      console.log('screenshot',shot.ms+'ms',s.width+'x'+s.height,'redacted='+s.redacted,'redactions='+s.redactions,s.note||'')
      const raw=await api.handle({op:'desktopCapture',id:s.captureId})
      const original=Buffer.from(raw.dataUrl.split(',')[1],'base64')
      check('截图是有效 PNG',original.subarray(0,4).toString('hex')==='89504e47'&&decodePng(original).width===480)

      // 默认安全策略：名字带「删除」的按钮属于高风险操作，应被拦截。
      const blocked=await error('click',{windowId,ref:named('删除全部').ref})
      nodes=await reload()
      check('高危控件默认被安全策略拦截',/安全策略拦截/.test(blocked),blocked)
      check('被拦截后没有触发删除按钮',named('状态标签')?.value!=='误删')

      const typed=await timed('type',{windowId,ref:named('输入框').ref,text:'你好 Hello'})
      nodes=await reload()
      check('通过元素输入文字',named('输入框')?.value==='你好 Hello',typed.ms+'ms')
      check('输入口令框被拒绝',/密码框/.test(await error('type',{windowId,ref:named('口令').ref,text:'x'})))

      const clicked=await timed('click',{windowId,ref:named('测试按钮').ref})
      nodes=await reload()
      check('点击按钮控件',named('状态标签')?.value==='已点击','方式 '+clicked.result.via)

      const box=named('输入框')
      const at={x:box.x+Math.floor(box.w/2),y:box.y+Math.floor(box.h/2)}
      const posted=await timed('click',{windowId,x:at.x,y:at.y})
      await timed('type',{windowId,text:'abc'})
      nodes=await reload()
      check('后台坐标点击后再输入文字',/abc/.test(named('输入框')?.value||'')&&/你好 Hello/.test(named('输入框')?.value||''),'方式 '+posted.result.via+'，值 '+JSON.stringify(named('输入框')?.value))

      // 坐标点击：命中区域内的控件同样经过风险评估，高危控件应被拦截，普通按钮应送达。
      const dangerNode=named('删除全部')
      const dangerAt={x:dangerNode.x+Math.floor(dangerNode.w/2),y:dangerNode.y+Math.floor(dangerNode.h/2)}
      const blockedPoint=await error('click',{windowId,x:dangerAt.x,y:dangerAt.y})
      await wait(150)
      nodes=await reload()
      check('坐标点击高危控件同样被拦截',/安全策略拦截/.test(blockedPoint)&&named('状态标签')?.value!=='误删',blockedPoint)
      const go2=named('测试按钮二')
      const go2At={x:go2.x+Math.floor(go2.w/2),y:go2.y+Math.floor(go2.h/2)}
      const postedButton=await timed('click',{windowId,x:go2At.x,y:go2At.y})
      await wait(150)
      nodes=await reload()
      check('后台坐标点击送达按钮',named('状态标签')?.value==='已点击二','方式 '+postedButton.result.via)

      // GTK3 会忽略 XSendEvent 合成按键，所以这里只核对调用不报错、不抢焦点；按键限制见 README。
      const keyed=await timed('key',{windowId,key:'x'})
      await wait(150)
      nodes=await reload()
      console.log('  key',keyed.ms+'ms','按键记录',JSON.stringify(named('按键记录')?.value),'（GTK3 忽略合成按键属已知限制）')
      check('后台按键调用完成且不改前台',keyed.result.ok===true)

      for(const [label,args] of [['无坐标',{direction:'down',amount:2}],['带坐标',{direction:'down',amount:2,x:at.x,y:at.y}]]){
        const scrolled=await timed('scroll',{windowId,...args})
        await wait(250)
        nodes=await reload()
        console.log('  scroll',label,scrolled.ms+'ms','滚动记录',JSON.stringify(named('滚动记录')?.value),'方式',scrolled.result.via)
      }
      check('后台滚轮送达窗口',Number(named('滚动记录')?.value||0)>0)

      const activeAfter=tools.active()
      check('目标窗口始终没有被切到前台',activeAfter.window===activeBefore.window,'前台 '+activeAfter.window)
      check('光标没有在无人操作时移动',activeAfter.mouse===activeBefore.mouse,'光标 '+activeAfter.mouse)
    }else if(platform==='darwin'){
      const status=await timed('status')
      const caps=status.result.capabilities
      console.log('status',status.ms+'ms',JSON.stringify(caps))
      check('返回结构化的能力报告',!!caps&&typeof caps.read==='boolean'&&typeof caps.control==='boolean')
      const windows=await timed('listWindows').then(r=>({ok:true,ms:r.ms,n:r.result.windows.length})).catch(e=>({ok:false,msg:(e.code||'')+' '+e.message}))
      if(windows.ok)check('枚举窗口不崩溃',windows.n>=0,windows.ms+'ms，'+windows.n+' 个窗口')
      else console.log('  listWindows 返回结构化错误：',windows.msg)
      const shot=await timed('screenshot').then(r=>({ok:true,meta:r.result})).catch(e=>({ok:false,msg:(e.code||'')+' '+e.message}))
      if(shot.ok)check('截图返回有效 PNG',shot.meta.width>0&&shot.meta.height>0,shot.meta.width+'x'+shot.meta.height)
      else console.log('  screenshot 返回结构化错误：',shot.msg)
    }else{
      throw Error('Windows 请运行 node scripts/desktop-check.mjs --input')
    }
  }catch(e){check('检查过程',false,e.message)}
  finally{
    for(const c of children){try{c.kill()}catch{}}
    await api.close()
    store.close()
    rmSync(dir,{recursive:true,force:true})
  }
  console.log(bad?bad+' 项失败':'全部通过')
  process.exitCode=bad?1:0
}

await smoke(process.platform)
