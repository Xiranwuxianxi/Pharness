// 桌面适配器平台冒烟检查：给 GitHub Actions 的 desktop-smoke.yml 和本机开发者用。
//   Linux（X11）：自建两个 GTK3 测试窗口，验证后台列窗口、界面树、脱敏、策略拦截、文字输入、点击、按键、滚动和截图，
//     并确认目标窗口始终没有拿到前台、真实光标没有移动（需要 DISPLAY、窗口管理器、AT-SPI、python3-gi 与 ImageMagick）。
//   macOS：核验 status 能力报告与只读路径，在没有辅助功能权限的 CI runner 上也能返回结构化结果而不崩溃。
//   Windows：自建两个 WinForms 测试窗口（前台窗口 + 不激活的目标窗口），用同一套 desktop() API 断言
//     状态能力、窗口枚举、界面树、口令框与电话掩码、截图脱敏、高危拦截、后台输入/点击/按键/滚动，
//     并用监视进程核对目标窗口始终没有抢前台、真实光标没有移动（需要 Windows PowerShell 与 .NET WinForms）。
// 数据库在内存中，临时文件在结束时清理。
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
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

// 两个 WinForms 测试窗口分属不同进程：B 是目标窗口（ShowWithoutActivation，不抢前台），A 是模拟用户正在使用的前台窗口。
// 必须分开进程：同一个输入队列里 A、B 共享活动窗口状态，点击 B 的控件（取得焦点）会让整个队列的前台变成 B，
// 这与真实场景（用户前台窗口和目标窗口是不同应用）不符，也无法靠 LockSetForegroundWindow/SetActiveWindow 阻止。
// 控件用 AccessibleName 命名，UIA 的 Name 能读到；按键与滚动写入专门的标签，便于用界面树核对是否真的送达。
// 进程声明 DPI 感知，窗口矩形、界面树坐标与截图尺寸才和 win.ps1 的物理像素一致。
// 把指定窗口切到前台：借 AttachThreadInput 取得前台权限，不模拟任何物理键鼠输入（等价于 Linux 分支的 wmctrl -ia）。
const FG_TYPE=`using System;using System.Runtime.InteropServices;public class Fg{
[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
[DllImport("user32.dll")]public static extern bool AttachThreadInput(uint from,uint to,bool attach);
[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("kernel32.dll")]public static extern uint GetCurrentThreadId();
public static void Take(IntPtr h){uint p;uint fg=GetWindowThreadProcessId(GetForegroundWindow(),out p);uint me=GetCurrentThreadId();
if(fg==me){SetForegroundWindow(h);return;}
if(!AttachThreadInput(me,fg,true))return;try{SetForegroundWindow(h);}finally{AttachThreadInput(me,fg,false);}}}`
const WIN_ACTIVATE=id=>`Add-Type -TypeDefinition '${FG_TYPE}';[Fg]::Take([IntPtr]::new(${id}))`
const WIN_TARGET=`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class Dpi{[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();}'
$null=[Dpi]::SetProcessDPIAware()
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition 'public class QuietForm:System.Windows.Forms.Form{protected override bool ShowWithoutActivation{get{return true;}}}'
$b=New-Object QuietForm; $b.Text='${TITLE}'; $b.AutoScaleMode='None'; $b.ClientSize='464,600'; $b.StartPosition='Manual'; $b.Location='40,40'; $b.BackColor='White'; $b.KeyPreview=$true
function add($type,$name,$text,$x,$y,$w,$h){$c=New-Object ('Windows.Forms.'+$type);$c.AccessibleName=$name;$c.Text=$text;$c.Left=$x;$c.Top=$y;$c.Width=$w;$c.Height=$h;$b.Controls.Add($c);$c}
$null=add 'Label' '电话 ${PHONE}' '电话 ${PHONE}' 20 12 424 24
$box=add 'TextBox' '输入框' '' 20 44 424 28
$pass=add 'TextBox' '口令' '${PASSWORD}' 20 80 424 28; $pass.UseSystemPasswordChar=$true
# 状态/按键/滚动记录用只读文本框而不是 Label：WinForms Label 的 UIA value 恒为空，
# 只读文本框的 AccessibleName 固定、Text 变化能通过 ValuePattern 读回，断言方式与 Linux 分支一致。
$status=add 'TextBox' '状态标签' '状态初始' 20 116 424 26; $status.ReadOnly=$true
$keys=add 'TextBox' '按键记录' '无' 20 148 424 26; $keys.ReadOnly=$true
$scrollLog=add 'TextBox' '滚动记录' '0' 20 180 424 26; $scrollLog.ReadOnly=$true
$go=add 'Button' '测试按钮' '测试按钮' 20 214 128 32
$go2=add 'Button' '测试按钮二' '测试按钮二' 168 214 128 32
$del=add 'Button' '删除全部' '删除全部' 316 214 128 32
# 控件编号点击走 BM_CLICK → PerformClick，只触发 Click；坐标点击投递 WM_LBUTTONDOWN/UP。
# 用户并行操作时，捕获/焦点变化会清掉 ButtonBase 的按下状态，Click 可能不触发，而 MouseUp 必然触发，
# 因此两个事件都订阅，保证两种后台点击都能观察到状态变化（高危按钮同理，拦截发生在投递之前）。
$go.Add_Click({$status.Text='已点击'}); $go.Add_MouseUp({$status.Text='已点击'})
$go2.Add_Click({$status.Text='已点击二'}); $go2.Add_MouseUp({$status.Text='已点击二'})
$del.Add_Click({$status.Text='误删'}); $del.Add_MouseUp({$status.Text='误删'})
$b.Add_KeyDown({$keys.Text='key:'+$_.KeyCode})
# 可滚动面板：滚轮消息到达后真实移动滚动位置，并把实际位置写进「滚动记录」；定时器兜底同步。
$panel=add 'Panel' '滚动区' '' 20 258 424 330; $panel.AutoScroll=$true
$tall=New-Object Windows.Forms.Label; $tall.AutoSize=$false; $tall.Left=0; $tall.Top=0; $tall.Width=400; $tall.Height=1600
$tall.Text=((1..80 | ForEach-Object {'第'+$_+'行 滚动内容'}) -join [Environment]::NewLine)
$panel.Controls.Add($tall)
$onWheel={
  $y=[Math]::Abs($panel.AutoScrollPosition.Y)+40
  $panel.AutoScrollPosition=New-Object System.Drawing.Point(0,$y)
  $scrollLog.Text=[string][Math]::Abs($panel.AutoScrollPosition.Y)
}
$panel.Add_MouseWheel($onWheel)
$b.Add_MouseWheel($onWheel)
$timer=New-Object Windows.Forms.Timer; $timer.Interval=100
$timer.Add_Tick({$scrollLog.Text=[string][Math]::Abs($panel.AutoScrollPosition.Y)})
$timer.Start()
$b.Show(); [Windows.Forms.Application]::Run($b)`
// 独立的模拟前台窗口进程：显示后把自己切到前台，之后保持运行。
const WIN_FOREGROUND=`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class Dpi{[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();}'
$null=[Dpi]::SetProcessDPIAware()
Add-Type -TypeDefinition '${FG_TYPE}'
$a=New-Object Windows.Forms.Form; $a.Text='${FOREGROUND}'; $a.AutoScaleMode='None'; $a.ClientSize='380,160'; $a.StartPosition='CenterScreen'; $a.BackColor='White'
$note=New-Object Windows.Forms.Label; $note.AutoSize=$true; $note.Left=20; $note.Top=20; $note.Text='模拟用户正在使用的前台窗口'; $a.Controls.Add($note)
$a.Add_Shown({[Fg]::Take($a.Handle); $null=$a.Activate()})
[Windows.Forms.Application]::Run($a)`

// 每 20 毫秒采样一次：前台窗口标题不能变成目标窗口；光标变了而没有真实输入，说明移动不是来自真实鼠标。
// 与 desktop-check.mjs 的 WATCH 相同做法，按窗口标题判断抢前台（目标窗口与前台窗口分属不同进程）。
// 目标窗口切入前台或光标移动时，按前后 500 毫秒内有没有真实输入归因：GetLastInputInfo 的时间戳与采样存在
// 毫秒级错位，用户点击也要看它之后几帧的输入；窗口之外没有任何输入伴随的变化才判为适配器违规。
const WIN_WATCH=(title,stop)=>`Add-Type -TypeDefinition 'using System;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Text;public class W{
[StructLayout(LayoutKind.Sequential)]public struct P{public int X,Y;}
[StructLayout(LayoutKind.Sequential)]public struct L{public uint size,time;}
[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern int GetWindowTextW(IntPtr h,StringBuilder t,int n);
[DllImport("user32.dll")]public static extern bool GetCursorPos(out P p);
[DllImport("user32.dll")]public static extern bool GetLastInputInfo(ref L l);
public static int Samples,Stolen,StolenNoInput,Moved,Inputs,FirstStealAt=-1;public static string First="",Last="",Fg="";
static List<bool> input=new List<bool>();static List<int> steals=new List<int>();static List<int> moves=new List<int>();
static string Title(){StringBuilder t=new StringBuilder(1024);GetWindowTextW(GetForegroundWindow(),t,t.Capacity);return t.ToString();}
static bool NearInput(int at){for(int i=Math.Max(0,at-25);i<Math.Min(input.Count,at+6);i++)if(input[i])return true;return false;}
public static void Run(string want,string stop){L l=new L();l.size=8;P last=new P();uint tick=0;string prev="";
while(!System.IO.File.Exists(stop)&&Samples<9000){P c;GetLastInputInfo(ref l);GetCursorPos(out c);string fg=Title();Fg=fg;
bool changed=Samples>0&&l.time!=tick;input.Add(changed);if(changed)Inputs++;
if(fg==want){Stolen++;if(prev!=want){if(FirstStealAt<0)FirstStealAt=Samples;steals.Add(Samples);}}
string at=c.X+","+c.Y;if(Samples==0)First=at;Last=at;
if(Samples>0&&!changed&&(c.X!=last.X||c.Y!=last.Y))moves.Add(Samples);
last=c;tick=l.time;prev=fg;Samples++;System.Threading.Thread.Sleep(20);}
foreach(int s in steals)if(!NearInput(s))StolenNoInput++;
foreach(int m in moves)if(!NearInput(m))Moved++;}}'
[W]::Run('${title}','${stop}'); @{samples=[W]::Samples;stolen=[W]::Stolen;stolenNoInput=[W]::StolenNoInput;firstStealAt=[W]::FirstStealAt;moved=[W]::Moved;inputs=[W]::Inputs;first=[W]::First;last=[W]::Last;fg=[W]::Fg} | ConvertTo-Json -Compress`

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
  let watchTimer=null
  let bad=0
  const detailOf=r=>r&&r.ok===false?`未执行(${r.reason||'failed'}): ${r.message||JSON.stringify(r)}`:r?.paused?`已暂停(${r.handoff?.reason||r.reason||''}): ${r.handoff?.message||r.message||''}`:''
  const check=(name,ok,note='')=>{if(!ok)bad++;console.log((ok?'通过  ':'失败  ')+name+(note?'：'+note:''))}
  const error=async(op,args)=>{try{const r=await api.call(chat,op,args);return r?.ok===false||r?.paused?'未报错，返回 '+detailOf(r):'未报错，返回 '+JSON.stringify(r)}catch(e){return (e.code||'error')+' '+e.message}}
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
      // xdotool 失败时返回空串；必须明确断言读到有效的窗口编号与坐标，否则空值会让同名断言空转通过。
      check('前台窗口与光标坐标可读（xdotool 返回有效值）',/^\d+$/.test(activeBefore.window)&&/^\d+,\d+$/.test(activeBefore.mouse),JSON.stringify(activeBefore))
      console.log('listWindows',list.ms+'ms','共',list.result.windows.length,'个；目标',target?.id,'前台',activeWindow?.title)
      check('列出窗口并找到目标窗口',!!target)
      check('目标窗口没有在前台',!!target&&!target.active&&activeWindow?.title===FOREGROUND)
      if(!target)throw Error('没有可检查的窗口')
      const windowId=target.id
      // 操作期间持续采样前台窗口与真实光标：任何一次抢前台或光标移动都算失败（不是只看操作前后两点）。
      const watch={samples:0,stolen:0,moved:0}
      watchTimer=setInterval(()=>{
        const now=tools.active()
        if(!now.window||!now.mouse)return
        watch.samples++
        if(Number(now.window)===Number(windowId))watch.stolen++
        if(now.mouse!==activeBefore.mouse)watch.moved++
      },200)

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
      check('通过元素输入文字',named('输入框')?.value==='你好 Hello',[typed.ms+'ms',detailOf(typed.result)].filter(Boolean).join(' '))
      const pwdErr=await error('type',{windowId,ref:named('口令').ref,text:'x'})
      check('输入口令框被拒绝',/密码框/.test(pwdErr),pwdErr)

      const clicked=await timed('click',{windowId,ref:named('测试按钮').ref})
      nodes=await reload()
      check('点击按钮控件',named('状态标签')?.value==='已点击'&&clicked.result.via==='atspi',['方式 '+clicked.result.via,detailOf(clicked.result)].filter(Boolean).join(' '))

      const box=named('输入框')
      const at={x:box.x+Math.floor(box.w/2),y:box.y+Math.floor(box.h/2)}
      // 安全加固后文本框不再用 grab_focus 抢前台，也没有 AT-SPI 动作：坐标点击必须被拒绝（适配器返回 background_unsupported），
      // 且不改动已输入的内容（之前依赖点击后直接输入的行为已废弃）。
      // desktop.mjs 对调用方只抛提示文本（不带错误码），因此这里按提示断言；错误码由 desktop-platform-selftest.mjs 覆盖。
      const boxClick=await error('click',{windowId,x:at.x,y:at.y})
      nodes=await reload()
      check('坐标点击文本框按新规则拒绝且不改内容',/坐标处是文本输入框/.test(boxClick)&&named('输入框')?.value==='你好 Hello',boxClick)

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
      check('后台坐标点击送达按钮',named('状态标签')?.value==='已点击二'&&postedButton.result.via==='atspi',['方式 '+postedButton.result.via,detailOf(postedButton.result)].filter(Boolean).join(' '))

      // GTK3 会忽略 XSendEvent 合成按键，所以这里只核对调用不报错、不抢焦点；按键限制见 README。
      const keyed=await timed('key',{windowId,key:'x'})
      await wait(150)
      nodes=await reload()
      console.log('  key',keyed.ms+'ms','按键记录',JSON.stringify(named('按键记录')?.value),detailOf(keyed.result),'（GTK3 忽略合成按键属已知限制）')
      check('后台按键调用完成且不改前台',keyed.result.ok===true,detailOf(keyed.result))

      const scrolls=[]
      for(const [label,args] of [['无坐标',{direction:'down',amount:2}],['带坐标',{direction:'down',amount:2,x:at.x,y:at.y}]]){
        const scrolled=await timed('scroll',{windowId,...args})
        await wait(250)
        nodes=await reload()
        const val=Number(named('滚动记录')?.value||0)
        const note=detailOf(scrolled.result)
        scrolls.push({label,val,via:scrolled.result.via,note})
        console.log('  scroll',label,scrolled.ms+'ms','滚动记录',JSON.stringify(named('滚动记录')?.value),'方式',scrolled.result.via,note)
      }
      // 无坐标与带坐标的滚动都要真实生效（位置递增）且都走 AT-SPI 滚动条，而不是只看最终值大于 0。
      check('后台滚轮送达窗口（无坐标与带坐标）',scrolls[0].val>0&&scrolls[1].val>scrolls[0].val&&scrolls.every(s=>s.via==='atspi'),scrolls.map(s=>s.label+' '+s.val+' '+s.via+(s.note?'('+s.note+')':'')).join('；'))

      clearInterval(watchTimer);watchTimer=null
      const activeAfter=tools.active()
      check('目标窗口始终没有被切到前台',watch.stolen===0&&Number(activeAfter.window)!==Number(windowId),'前台 '+activeAfter.window+'，持续采样 '+watch.samples+' 次，目标在前台 '+watch.stolen+' 次')
      check('光标没有在无人操作时移动',watch.moved===0&&activeAfter.mouse===activeBefore.mouse,'光标 '+activeAfter.mouse+'，持续采样 '+watch.samples+' 次，移动 '+watch.moved+' 次')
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
    }else if(platform==='win32'){
      const targetApp=spawn('powershell.exe',['-NoProfile','-STA','-Command',WIN_TARGET],{windowsHide:true,stdio:'ignore'})
      children.push(targetApp)
      const fgApp=spawn('powershell.exe',['-NoProfile','-STA','-Command',WIN_FOREGROUND],{windowsHide:true,stdio:'ignore'})
      children.push(fgApp)

      const status=await timed('status')
      const caps=status.result.capabilities
      console.log('status',status.ms+'ms',JSON.stringify(caps))
      check('报告读取、操控与界面树能力',!!(caps&&caps.read&&caps.control&&caps.tree),(caps?.details||[]).join('；'))

      // 每步动作都要启动一次 PowerShell（单步数百毫秒），等待窗口用 30 秒轮询上限。
      let list,target
      const locate=async()=>{list=await timed('listWindows');target=list.result.windows.find(w=>w.title===TITLE)}
      const deadline=Date.now()+30000
      do{
        await locate()
        if(target&&list.result.windows.some(w=>w.title===FOREGROUND))break
        await wait(300)
      }while(Date.now()<deadline)
      // 与 Linux 分支的 wmctrl -ia 相同：显式把测试前台窗口 A 设为当前前台，模拟用户正在别的窗口里干活。
      // 本机可能有人正在用电脑、随时切走前台，最多重试 3 次；CI 无人操作时一次就够。
      const fgWin=list.result.windows.find(w=>w.title===FOREGROUND)
      let activeWindow
      for(let i=0;i<3;i++){
        if(fgWin){try{execFileSync('powershell.exe',['-NoProfile','-Command',WIN_ACTIVATE(fgWin.id)],{windowsHide:true})}catch{}}
        await wait(300)
        await locate()
        activeWindow=list.result.windows.find(w=>w.active)
        if(activeWindow?.title===FOREGROUND)break
      }
      console.log('listWindows',list.ms+'ms','共',list.result.windows.length,'个；目标',target?.id,'前台',activeWindow?.title)
      check('列出窗口并找到目标窗口',!!target)
      // 只断言目标窗口不在前台；模拟用户窗口是否仍在前台取决于本机是否有人在使用电脑（CI 无人时是它），末尾由监视进程核对。
      check('目标窗口没有在前台',!!target&&!target.active,activeWindow?.title?'前台 '+activeWindow.title:'没有活动窗口')
      if(!target)throw Error('没有可检查的窗口')
      const windowId=target.id

      const reload=async()=>(await api.call(chat,'getTree',{windowId})).nodes
      const tree=await timed('getTree',{windowId})
      let nodes=tree.result.nodes
      const named=name=>nodes.find(n=>n.name===name)
      console.log('getTree',tree.ms+'ms','共',nodes.length,'个节点：',nodes.map(n=>n.role+'/'+n.name).join(' | '))
      check('读取界面树并包含各个控件',['输入框','口令','测试按钮','测试按钮二','删除全部','状态标签','按键记录','滚动记录','滚动区'].every(name=>!!named(name)))
      const text=JSON.stringify(nodes)
      check('口令框标记且不含内容',named('口令')?.password===true&&named('口令')?.value===''&&!text.includes(PASSWORD))
      check('电话号码在界面树里已掩码',!text.includes(PHONE)&&text.includes('138••••5678'))

      const shot=await timed('screenshot',{windowId})
      const s=shot.result
      console.log('screenshot',shot.ms+'ms',s.width+'x'+s.height,'redacted='+s.redacted,'redactions='+s.redactions,s.note||'')
      const raw=await api.handle({op:'desktopCapture',id:s.captureId})
      const original=Buffer.from(raw.dataUrl.split(',')[1],'base64')
      check('截图是有效 PNG',original.subarray(0,4).toString('hex')==='89504e47'&&decodePng(original).width===s.width)
      check('截图已脱敏后发送',s.sent===true&&s.redacted===true&&s.redactions>0,'涂黑 '+s.redactions+' 处')

      // 监视进程贯穿整个操控阶段，结束时核对前台与光标。
      const stop=join(dir,'stop')
      const watcher=spawn('powershell.exe',['-NoProfile','-Command',WIN_WATCH(TITLE,stop)],{windowsHide:true,stdio:['ignore','pipe','inherit']})
      children.push(watcher)
      let watched='';watcher.stdout.on('data',d=>{watched+=d})
      await wait(1200)

      // 默认安全策略：名字带「删除」的按钮属于高风险操作，应被拦截。
      const blocked=await error('click',{windowId,ref:named('删除全部').ref})
      nodes=await reload()
      check('高危控件默认被安全策略拦截',/安全策略拦截/.test(blocked),blocked)
      check('被拦截后没有触发删除按钮',named('状态标签')?.value!=='误删')
      const dangerNode=named('删除全部')
      const dangerAt={x:dangerNode.x+Math.floor(dangerNode.w/2),y:dangerNode.y+Math.floor(dangerNode.h/2)}
      const blockedPoint=await error('click',{windowId,x:dangerAt.x,y:dangerAt.y})
      await wait(150)
      nodes=await reload()
      check('坐标点击高危控件同样被拦截',/安全策略拦截/.test(blockedPoint)&&named('状态标签')?.value!=='误删',blockedPoint)

      // 与 desktop-check.mjs 相同：测试窗口属于 powershell.exe，默认策略把它当高危窗口，正常输入也会被拦。
      // 因此高危拦截断言完成后切换 allow 做输入断言，结束前恢复 guard 并核对没有误删。
      await api.handle({op:'desktopSetPref',risk:'allow'})
      const typed=await timed('type',{windowId,ref:named('输入框').ref,text:'你好 Hello'})
      nodes=await reload()
      check('通过元素输入文字',named('输入框')?.value==='你好 Hello',[typed.ms+'ms',detailOf(typed.result)].filter(Boolean).join(' '))
      const pwdErr=await error('type',{windowId,ref:named('口令').ref,text:'x'})
      check('输入口令框被拒绝',/密码框/.test(pwdErr),pwdErr)

      const clicked=await timed('click',{windowId,ref:named('测试按钮').ref})
      nodes=await reload()
      check('点击按钮控件',named('状态标签')?.value==='已点击',['方式 '+clicked.result.via,detailOf(clicked.result)].filter(Boolean).join(' '))

      // 坐标点击「测试按钮二」：每次用最新树坐标重投（窗口可能被用户拖动），最多 3 次，
      // 仍只走同一套后台坐标点击 API，并记录实际送达次数。
      let postedButton,tries=0
      do{
        const go2=named('测试按钮二')
        const go2At={x:go2.x+Math.floor(go2.w/2),y:go2.y+Math.floor(go2.h/2)}
        postedButton=await timed('click',{windowId,x:go2At.x,y:go2At.y})
        await wait(200)
        nodes=await reload()
        tries++
      }while(named('状态标签')?.value!=='已点击二'&&tries<3)
      check('后台坐标点击送达按钮',named('状态标签')?.value==='已点击二',['方式 '+postedButton.result.via+'，投递 '+tries+' 次',detailOf(postedButton.result)].filter(Boolean).join(' '))

      const box=named('输入框')
      const at={x:box.x+Math.floor(box.w/2),y:box.y+Math.floor(box.h/2)}
      const posted=await timed('click',{windowId,x:at.x,y:at.y})
      const typedAt=await timed('type',{windowId,text:'abc'})
      nodes=await reload()
      check('后台坐标点击后再输入文字',/abc/.test(named('输入框')?.value||'')&&/你好 Hello/.test(named('输入框')?.value||''),['方式 '+posted.result.via+'，值 '+JSON.stringify(named('输入框')?.value),detailOf(posted.result),detailOf(typedAt.result)].filter(Boolean).join(' '))

      // 按键前先坐标点击输入框：后台窗口的焦点读取依赖其队列的活动状态，先点击确保焦点落在非口令控件上，
      // 也避免焦点读空时按键落到窗口根节点、被「内含口令框」规则拒绝。KeyPreview 会把按键写进「按键记录」。
      const keyBox=named('输入框')
      await timed('click',{windowId,x:keyBox.x+Math.floor(keyBox.w/2),y:keyBox.y+Math.floor(keyBox.h/2)})
      const keyed=await timed('key',{windowId,key:'x'})
      await wait(200)
      nodes=await reload()
      console.log('  key',keyed.ms+'ms','按键记录',JSON.stringify(named('按键记录')?.value),detailOf(keyed.result))
      check('后台按键送达窗口',named('按键记录')?.value==='key:X',detailOf(keyed.result))

      // 滚动：无坐标时落在窗口中心（滚动区面板），带坐标时指定面板中心；滚动记录是面板的真实滚动位置。
      const panel=named('滚动区')
      const panelAt={x:panel.x+Math.floor(panel.w/2),y:panel.y+Math.floor(panel.h/2)}
      const scroll1=await timed('scroll',{windowId,direction:'down',amount:2})
      await wait(300)
      nodes=await reload()
      const v1=Number(named('滚动记录')?.value||0)
      const scroll2=await timed('scroll',{windowId,direction:'down',amount:2,x:panelAt.x,y:panelAt.y})
      await wait(300)
      nodes=await reload()
      const v2=Number(named('滚动记录')?.value||0)
      console.log('  scroll',scroll1.ms+'ms /',scroll2.ms+'ms','滚动记录',v1,'→',v2,detailOf(scroll1.result),detailOf(scroll2.result))
      check('后台滚轮送达窗口',v1>0&&v2>v1,['滚动记录 '+v1+' → '+v2,detailOf(scroll1.result),detailOf(scroll2.result)].filter(Boolean).join(' '))

      await api.handle({op:'desktopSetPref',risk:'guard'})
      nodes=await reload()
      check('全程没有误点删除按钮',named('状态标签')?.value!=='误删')

      writeFileSync(stop,'')
      await once(watcher,'close')
      const seen=JSON.parse(watched.trim().split(/\r?\n/).filter(Boolean).at(-1).replace(/^\uFEFF/,''))
      check('目标窗口始终没有被切到前台',seen.samples>0&&seen.stolenNoInput===0,'采样 '+seen.samples+' 次，目标出现在前台 '+seen.stolen+' 次（无真实输入伴随 '+seen.stolenNoInput+' 次，首次于第 '+seen.firstStealAt+' 次采样）')
      // 有真实用户输入时（本机可能有人正在用电脑），光标与前台的变化归因于用户；适配器自身不移动光标、不抢前台仍须严格成立。
      check('光标没有在无人操作时移动',seen.moved===0&&(seen.inputs>0||seen.first===seen.last),'光标 '+seen.first+' → '+seen.last+'，无真实输入伴随的移动 '+seen.moved+' 次，期间真实输入 '+seen.inputs+' 次')
      await locate()
      const activeAfter=list.result.windows.find(w=>w.active)
      // 前台窗口可以仍是模拟用户窗口，也可以是本机用户自己正在使用的其它窗口（无真实输入时也不能是目标窗口）。
      // 托管 Windows Runner 在监视进程退出瞬间可能返回空的 active 窗口，此时仍要求监视进程最后采样确认不是目标窗口且零抢占。
      const fgSafe=activeAfter?.title===FOREGROUND||(!!activeAfter?.title&&seen.fg!==TITLE&&seen.stolenNoInput===0)||(!activeAfter&&seen.samples>0&&!!seen.fg&&seen.fg!==TITLE&&seen.stolenNoInput===0)
      check('前台窗口没有被目标窗口抢占',fgSafe,'前台 '+activeAfter?.title+'，监视进程末次采样 '+seen.fg+'，期间真实输入 '+seen.inputs+' 次')
    }else{
      throw Error('当前平台没有桌面冒烟实现')
    }
  }catch(e){check('检查过程',false,e.message)}
  finally{
    if(watchTimer)clearInterval(watchTimer)
    for(const c of children){try{c.kill()}catch{}}
    await api.close()
    store.close()
    rmSync(dir,{recursive:true,force:true})
  }
  console.log(bad?bad+' 项失败':'全部通过')
  process.exitCode=bad?1:0
}

await smoke(process.platform)
