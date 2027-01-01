// 桌面适配器人工检查：在真实桌面上运行，不属于 npm test。
//   node scripts/desktop-check.mjs           列窗口、读界面树、截图
//   node scripts/desktop-check.mjs --input   另外在后台向测试窗口输入文字、点击、按键和滚动
// Windows 上会打开一个不激活的临时测试窗口，只操作这个窗口，期间可以照常使用电脑；其他系统只对当前前台窗口做只读检查。
// 使用 --input 时另有监视进程，确认测试窗口没有被切到前台，光标也没有在无人操作时移动。
// 数据库在内存中，截图写入临时目录，结束时全部清理。
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {openStore} from '../apps/projects/store.mjs'
import {desktop} from '../apps/projects/desktop.mjs'
import {decodePng} from '../apps/projects/desktop/png.mjs'

const input=process.argv.includes('--input')
const TITLE='Pharness 桌面检查 '+process.pid
const PHONE='13812345678',SECRET='Zx9测试地址',PASSWORD='not-a-real-password'
const FORM=`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
# 显示时不激活，不打断正在使用电脑的人。
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition 'public class QuietForm:System.Windows.Forms.Form{protected override bool ShowWithoutActivation{get{return true;}}}'
$f=New-Object QuietForm; $f.Text='${TITLE}'; $f.Size='520,420'; $f.StartPosition='CenterScreen'; $f.BackColor='White'
function add($type,$name,$text,$y){$c=New-Object ('Windows.Forms.'+$type);$c.AccessibleName=$name;$c.Text=$text;$c.Left=30;$c.Top=$y;$c.Width=420;$f.Controls.Add($c);$c}
$null=add 'Label' '电话 ${PHONE}' '电话 ${PHONE}' 20
$box=add 'TextBox' '输入框' '' 60
$pass=add 'TextBox' '登录口令' '${PASSWORD}' 100; $pass.UseSystemPasswordChar=$true
$mark=add 'Label' '普通文字' '普通文字，不应涂黑' 140
$f.KeyPreview=$true; $f.Add_KeyDown({if($_.Control -and $_.KeyCode -eq 'A'){$mark.AccessibleName='收到快捷键'}})
$go=add 'Button' '测试按钮' '测试按钮' 180; $go.Add_Click({$mark.AccessibleName='已点击';$mark.Text='已点击'})
$del=add 'Button' '删除全部' '删除全部' 230; $del.Add_Click({$mark.AccessibleName='误删';$mark.Text='误删'})
$f.Add_MouseWheel({$mark.AccessibleName='已滚动'})
[Windows.Forms.Application]::Run($f)`
// 每 20 毫秒采样一次。先读最近输入时间再读光标：光标变了而时间没变，说明移动不是来自真实鼠标。
const WATCH=(pid,stop)=>`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class W{
[StructLayout(LayoutKind.Sequential)]public struct P{public int X,Y;}[StructLayout(LayoutKind.Sequential)]public struct L{public uint size,time;}
[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
[DllImport("user32.dll")]public static extern bool GetCursorPos(out P p);[DllImport("user32.dll")]public static extern bool GetLastInputInfo(ref L l);
public static int Samples,Stolen,Moved,Inputs;public static void Run(uint pid,string stop){L l=new L();l.size=8;P last=new P();uint tick=0;
while(!System.IO.File.Exists(stop)&&Samples<9000){uint p;P c;GetLastInputInfo(ref l);GetCursorPos(out c);GetWindowThreadProcessId(GetForegroundWindow(),out p);
if(p==pid)Stolen++;if(Samples>0){if(l.time!=tick)Inputs++;else if(c.X!=last.X||c.Y!=last.Y)Moved++;}last=c;tick=l.time;Samples++;System.Threading.Thread.Sleep(20);}}}'
[W]::Run(${pid},'${stop}'); @{samples=[W]::Samples;stolen=[W]::Stolen;moved=[W]::Moved;inputs=[W]::Inputs} | ConvertTo-Json -Compress`

const dir=mkdtempSync(join(tmpdir(),'pharness-check-'))
const store=openStore(':memory:')
const api=desktop(store,{dataDir:dir})
const chat=Number(store.call({op:'newStandalone'}))
let child,watcher,bad=0
const detailOf=r=>r&&r.ok===false?`未执行(${r.reason||'failed'}): ${r.message||JSON.stringify(r)}`:r?.paused?`已暂停(${r.handoff?.reason||r.reason||''}): ${r.handoff?.message||r.message||''}`:''
const check=(name,ok,note='')=>{if(!ok)bad++;console.log((ok?'通过  ':'失败  ')+name+(note?'：'+note:''))}
const timed=async(op,args)=>{const from=Date.now(),result=await api.call(chat,op,args);return {result,ms:Date.now()-from}}
const act=async(op,args)=>{const r=await api.call(chat,op,args);if(r?.ok===false||r?.paused)console.log('  动作未执行',op,detailOf(r));return r}
const error=async(op,args)=>{try{const r=await api.call(chat,op,args);return r?.ok===false||r?.paused?'未报错，返回 '+detailOf(r):'未报错，返回 '+JSON.stringify(r)}catch(e){return e.message}}

try{
 console.log('平台',process.platform)
 store.call({op:'desktopGrantSet',chat,level:input?'control':'read'})
 store.call({op:'desktopProfileSet',name:'address',value:SECRET})
 const status=await timed('status')
 console.log('status',status.ms+'ms',JSON.stringify(status.result.capabilities))

 if(process.platform==='win32'){
   child=spawn('powershell.exe',['-NoProfile','-STA','-Command',FORM],{windowsHide:true,stdio:'ignore'})
 }
 let list,target
 const locate=async()=>{list=await timed('listWindows');target=list.result.windows.find(w=>child?w.title===TITLE:w.active)}
 for(let i=0;i<20;i++){
   await locate()
   if(target)break
   await wait(300)
 }
 const windows=list.result.windows
 console.log('listWindows',list.ms+'ms','共',windows.length,'个，前 3 项：')
 for(const w of windows.slice(0,3))console.log('  ',w.app,'|',Array.from(w.title).slice(0,30).join(''),'|',w.w+'x'+w.h)
 check('列出窗口',windows.length>0)
 check('找到目标窗口',!!target)
 if(!target)throw Error('没有可检查的窗口')
 const windowId=target.id

 const tree=await timed('getTree',{windowId})
 let nodes=tree.result.nodes
 console.log('getTree',tree.ms+'ms','共',nodes.length,'个节点')
 check('读取界面树',nodes.length>0)
 const shot=await timed('screenshot',{windowId})
 const s=shot.result
 console.log('screenshot',shot.ms+'ms',s.width+'x'+s.height,'redacted='+s.redacted,'redactions='+s.redactions,s.note||'')
 const raw=await api.handle({op:'desktopCapture',id:s.captureId})
 const original=Buffer.from(raw.dataUrl.split(',')[1],'base64')
 console.log('本地原图',original.length,'字节，文件头',original.subarray(0,4).toString('hex'))
 check('原图是有效 PNG',original.subarray(0,4).toString('hex')==='89504e47'&&raw.width>0&&raw.height>0)

 if(child){
   const find=name=>nodes.find(n=>n.name===name)
   const text=JSON.stringify(nodes)
   check('密码框标记且无内容',nodes.some(n=>n.password&&n.value==='')&&!text.includes(PASSWORD))
   check('电话号码已掩码',!text.includes(PHONE)&&text.includes('138••••5678'))
   check('截图已涂黑并返回',s.sent&&s.redacted&&s.redactions>=2,'涂黑 '+s.redactions+' 处')
   const before=decodePng(original),after=decodePng(Buffer.from(s.image.data,'base64'))
   const region=(image,node)=>{
     const at=[]
     for(let y=node.y-target.y+2;y<node.y-target.y+node.h-2;y++)for(let x=node.x-target.x+2;x<node.x-target.x+node.w-2;x++)
       at.push(image.data.readUInt32BE((y*image.width+x)*4))
     return at
   }
   const password=nodes.find(n=>n.password),phone=nodes.find(n=>n.name.includes('138••••5678')),plain=find('普通文字')
   for(const [name,node] of [['密码框',password],['电话号码',phone]]){
     check(name+'区域全黑',region(after,node).every(p=>p===0x000000ff))
     check(name+'区域原本有内容',new Set(region(before,node)).size>1)
   }
   check('普通文字区域保持原样',region(before,plain).join()===region(after,plain).join()&&new Set(region(after,plain)).size>1)

   if(input){
     const box=()=>nodes.find(n=>n.name==='输入框')
     const reload=async()=>{nodes=(await api.call(chat,'getTree',{windowId})).nodes}
     const same=(want,extra='')=>[box().value===want,box().value===want?'':'读回 '+box().value.length+' 字，应为 '+want.length+' 字'+(extra?'（'+extra+'）':'')]
     const stop=join(dir,'stop')
     watcher=spawn('powershell.exe',['-NoProfile','-Command',WATCH(child.pid,stop)],{windowsHide:true,stdio:['ignore','pipe','inherit']})
     let watched='';watcher.stdout.on('data',d=>{watched+=d})
     await wait(1500)
     // 窗口内含「登录口令」密码框：按新规则会先识别为登录页并暂停操作，用户点击「继续」后才进入后续流程。
     check('含登录口令框时读树提示登录暂停',tree.result.paused===true&&tree.result.handoff?.reason==='login',detailOf(tree.result)||JSON.stringify(tree.result.handoff))
     const pausedType=await api.call(chat,'type',{windowId,ref:box().ref,text:'x'})
     check('未点继续前输入被登录暂停拦下',pausedType.ok===false&&pausedType.paused===true&&pausedType.reason==='login',detailOf(pausedType)||JSON.stringify(pausedType))
     await api.handle({op:'desktopContinue',chat})
     const afterContinue=await api.handle({op:'desktopState',chat})
     check('点击继续后解除登录暂停',afterContinue.handoff===null,JSON.stringify(afterContinue.handoff))
     // 测试窗口属于 powershell 进程，默认策略应当拦截。
     const guardErr=await error('type',{windowId,ref:box().ref,text:'x'})
     check('高危窗口默认被拦截',/安全策略拦截/.test(guardErr),guardErr)
     await api.handle({op:'desktopSetPref',risk:'allow'})
     const typed=await timed('type',{windowId,ref:box().ref,text:'你好 Hello'})
     await reload()
     check('向控件输入文字',...same('你好 Hello',detailOf(typed.result)))
     console.log('  type',typed.ms+'ms',detailOf(typed.result))
     const addrTyped=await act('type',{windowId,ref:box().ref,text:'{{address}}'})
     await reload()
     check('占位符在本机替换且读回时掩码',box().value==='•••',box().value==='•••'?'':detailOf(addrTyped)||'读回 '+JSON.stringify(box().value))
     const covered=await api.call(chat,'screenshot',{windowId})
     await locate()
     check('刚输入的资料夹内容在截图中已涂黑',covered.sent&&region(decodePng(Buffer.from(covered.image.data,'base64')),box()).every(p=>p===0x000000ff),covered.note||'')
     const pwdErr=await error('type',{windowId,ref:nodes.find(n=>n.password).ref,text:'x'})
     check('密码框拒绝输入',/密码框/.test(pwdErr),pwdErr)
     const clicked=await act('click',{windowId,ref:find('测试按钮').ref})
     await reload()
     check('点击按钮',!!find('已点击'),'方式 '+clicked.via+(detailOf(clicked)?'，'+detailOf(clicked):''))
     // 以下只投递窗口消息，不经过控件编号。
     const at=box()
     await act('focus',{windowId})
     const posted=await act('click',{x:at.x+Math.floor(at.w/2),y:at.y+Math.floor(at.h/2)})
     const keyA=await act('key',{key:'a',modifiers:['ctrl']})
     await reload()
     check('后台组合键送达',!!find('收到快捷键'),detailOf(keyA)||detailOf(posted))
     check('组合键没有变成输入字母',box().value==='•••',box().value==='•••'?'':'读回 '+JSON.stringify(box().value))
     await act('key',{key:'home'})
     await act('key',{key:'end',modifiers:['shift']})
     const keyTyped=await act('type',{text:'键盘输入 abc'})
     await reload()
     check('后台坐标点击、选择键与文字输入',...same('键盘输入 abc',detailOf(keyTyped)||detailOf(posted)))
     console.log('  坐标点击方式',posted.via,detailOf(posted))
     const scrolled=await act('scroll',{direction:'down',amount:1})
     await reload()
     check('后台滚动送达',!!find('已滚动'),detailOf(scrolled))
     // 此时焦点还在输入框里，Win 组合键应当由适配器明确拒绝，而不是被密码框规则拦下。
     const winKeyErr=await error('key',{key:'d',modifiers:['win']})
     check('Win 组合键明确报错',/Win 组合键/.test(winKeyErr),winKeyErr)
     // 焦点从输入框经制表符移到密码框后必须停下。
     const tabPwdErr=await error('type',{text:'甲\t乙'})
     check('制表符移入密码框后停止输入',/密码框/.test(tabPwdErr),tabPwdErr)
     const focusPwdErr=await error('key',{key:'b'})
     check('焦点在密码框时拒绝按键',/密码框/.test(focusPwdErr),focusPwdErr)
     writeFileSync(stop,'')
     await once(watcher,'close')
     const seen=JSON.parse(watched)
     check('测试窗口始终没有被切到前台',seen.samples>0&&seen.stolen===0,'采样 '+seen.samples+' 次')
     check('光标没有在无人操作时移动',seen.moved===0,'期间检测到真实输入 '+seen.inputs+' 次')
     await api.handle({op:'desktopSetPref',risk:'guard'})
     check('未误点删除按钮',!find('误删'))
     const audit=JSON.stringify((await api.handle({op:'desktopAudit'})).items)
     check('审计不含资料夹真实值',!audit.includes(SECRET)&&audit.includes('{{address}}'),audit.includes(SECRET)?'包含敏感值':audit.includes('{{address}}')?'':'缺少 {{address}} 审计记录')
   }
 }
}catch(e){check('检查过程',false,e.message)}
finally{
 child?.kill()
 watcher?.kill()
 await api.close()
 store.close()
 rmSync(dir,{recursive:true,force:true})
}
console.log(bad?bad+' 项失败':'全部通过')
process.exitCode=bad?1:0
