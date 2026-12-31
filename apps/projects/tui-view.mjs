// 终端界面的纯渲染部分：状态进、带颜色的行出。不碰输入输出，便于逐行测试。
// 模型、文件与外部助手的文字一律先去掉控制字符，避免借转义序列改写用户的终端。
import {COMMAND_GROUPS,matchCommands,statusText,width} from './commands.mjs'

const hex=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16))
const theme=(from,to,text,dim,line,good,warn,bad,panel)=>Object.freeze({from:hex(from),to:hex(to),text:hex(text),dim:hex(dim),line:hex(line),good:hex(good),warn:hex(warn),bad:hex(bad),panel:hex(panel)})
export const THEMES=Object.freeze({
 aurora:theme('#22d3ee','#a78bfa','#e2e8f0','#7c8aa5','#33415c','#34d399','#fbbf24','#fb7185','#16203a'),
 circuit:theme('#4ade80','#22d3ee','#dcfce7','#6b8f7b','#23443a','#4ade80','#facc15','#f87171','#0f2a22'),
 ember:theme('#fb923c','#f472b6','#ffedd5','#a08c86','#4a3440','#a3e635','#fde047','#f87171','#331f2b'),
 daylight:theme('#0369a1','#7c3aed','#0f172a','#5b677d','#b6c2d4','#047857','#b45309','#be123c','#e3ebf8'),
 mono:null
})
/** 看环境变量决定色深：NO_COLOR 与 dumb 终端不上色。 */
export function colorDepth(env=process.env){
 if(env.NO_COLOR||env.TERM==='dumb')return 0
 if(/truecolor|24bit/i.test(env.COLORTERM??'')||env.WT_SESSION||/iTerm|vscode|WezTerm|ghostty/i.test(env.TERM_PROGRAM??'')||/kitty|alacritty|direct/.test(env.TERM??''))return 24
 return process.platform==='win32'?24:8
}
const RESET='\x1b[0m'
const code=(rgb,depth,bg)=>depth===24?'\x1b['+(bg?48:38)+';2;'+rgb.join(';')+'m':'\x1b['+(bg?48:38)+';5;'+(16+36*Math.round(rgb[0]/51)+6*Math.round(rgb[1]/51)+Math.round(rgb[2]/51))+'m'
export function painter(name='aurora',depth=colorDepth()){
 const t=THEMES[name],off=!t||!depth,ink=(rgb,s,bold)=>off?s:(bold?'\x1b[1m':'')+code(rgb,depth)+s+RESET
 const p={plain:off,name,bold:s=>off?s:'\x1b[1m'+s+RESET}
 for(const k of ['text','dim','line','good','warn','bad'])p[k]=(s,bold)=>off?s:ink(t[k],s,bold)
 p.accent=(s,bold)=>off?s:ink(t.from,s,bold);p.accent2=(s,bold)=>off?s:ink(t.to,s,bold)
 // 选中行：有底色时铺底，没有颜色时用反白，保证黑白终端也看得出来。
 p.select=s=>off?'\x1b[7m'+s+RESET:code(t.panel,depth,true)+code(t.from,depth)+'\x1b[1m'+s+RESET
 p.sweep=(s,bold=false,shift=0)=>{if(off)return s;const chars=Array.from(s),n=Math.max(1,chars.length-1);let out=bold?'\x1b[1m':'',last='';chars.forEach((ch,i)=>{const x=Math.abs(((i/n+shift)%2+2)%2-0),k=x>1?2-x:x,c=code(t.from.map((v,j)=>Math.round((v+(t.to[j]-v)*k)/8)*8).map(v=>Math.min(255,v)),depth);if(c!==last){out+=c;last=c}out+=ch});return out+RESET}
 return p
}
// ---- 文字 ----
export const clean=s=>String(s??'').replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]PX^_][\s\S]*?(?:\x07|\x1b\\|$)|\x1b./g,'').replace(/\t/g,'  ').replace(/\r\n?/g,'\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'')
/** 单行位置（标题、任务名、批准内容）用：换行也压成空格。 */
export const flat=s=>clean(s).replace(/\n+/g,' ')
const ESC=/\x1b\[[0-9;]*m/g
export const visible=s=>width(s.replace(ESC,''))
/** 截到指定显示宽度；颜色码不计宽，截断处补重置。 */
export function clip(s,n){
 if(visible(s)<=n)return s
 let out='',w=0;const more='…'
 for(const part of s.split(/(\x1b\[[0-9;]*m)/)){if(part.startsWith('\x1b')){out+=part;continue}for(const ch of part){const c=width(ch);if(w+c>n-1)return out+more+(s.includes('\x1b')?RESET:'');out+=ch;w+=c}}
 return out
}
export const fit=(s,n)=>{const c=clip(s,Math.max(0,n));return c+' '.repeat(Math.max(0,n-visible(c)))}
/** 按显示宽度折行；西文尽量在空格处断，中文逐字断。 */
export function wrap(text,n){
 n=Math.max(4,n);const out=[]
 for(const raw of String(text).split('\n')){
  let line='',w=0,space=-1
  for(const ch of raw){
   const c=width(ch)
   if(w+c>n){
    if(ch===' '){out.push(line);line='';w=0;space=-1;continue}
    if(space>0&&c===1){const head=line.slice(0,space),tail=line.slice(space+1);out.push(head);line=tail;w=width(tail)}
    else{out.push(line.trimEnd());line='';w=0}
    space=-1
   }
   if(ch===' ')space=line.length
   line+=ch;w+=c
  }
  out.push(line)
 }
 return out
}
/** 回答里的常见 Markdown：标题、列表、代码块、行内代码、加粗；其余原样。 */
export function markdown(text,n,p){
 const out=[];let fence=false
 for(const raw of clean(text).split('\n')){
  const f=/^\s*(```|~~~)\s*(.*)$/.exec(raw)
  if(f){fence=!fence;out.push(p.line(fence?'╭─ '+(f[2]||'code'):'╰─'));continue}
  if(fence){for(const l of wrap(raw,n-2))out.push(p.line('│ ')+p.accent(l));continue}
  const h=/^(#{1,6})\s+(.*)$/.exec(raw)
  if(h){for(const l of wrap(h[2].replace(/\*\*/g,''),n))out.push(p.accent2(l,true));continue}
  if(/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)){out.push(p.line('─'.repeat(Math.min(n,40))));continue}
  const b=/^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(raw),lead=b?b[1].slice(0,8)+(/\d/.test(b[2])?b[2]+' ':'• '):/^>\s?/.test(raw)?'┃ ':'',body=b?b[3]:raw.replace(/^>\s?/,'')
  const lines=wrap(body,n-width(lead))
  let bold=false,mono=false
  lines.forEach((l,i)=>{
   // 行内标记可能跨折行，状态带到下一行。
   let s='';for(const part of l.split(/(\*\*|`)/)){if(part==='**'&&!mono)bold=!bold;else if(part==='`')mono=!mono;else if(part)s+=mono?p.accent(part):p.text(part,bold)}
   out.push((i?' '.repeat(width(lead)):p.accent(lead))+s)
  })
 }
 return out
}
const age=ms=>{const s=Math.max(0,Math.floor(ms/1000));return s<60?s+'s':s<3600?Math.floor(s/60)+'m'+String(s%60).padStart(2,'0'):Math.floor(s/3600)+'h'+String(Math.floor(s%3600/60)).padStart(2,'0')}
const SPIN='⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const LOGO=['█▀█ █ █ ▄▀█ █▀█ █▄ █ █▀▀ █▀ █▀','█▀▀ █▀█ █▀█ █▀▄ █ ▀█ ██▄ ▄█ ▄█']
const MARK={queued:'○',running:'◐',waiting:'!',paused:'‖',interrupted:'⚡',review:'◆',done:'●',failed:'✗',canceled:'–',blocked:'◌'}
const tone={running:'accent',waiting:'warn',paused:'warn',interrupted:'warn',review:'accent2',done:'good',failed:'bad',blocked:'bad'}
const RUNNING=['queued','running','waiting','paused','interrupted']

/** 对话区：一条消息展开成若干行。entries: {role,body,name,kind} */
export function transcript(entries,n,p,t){
 const out=[]
 for(const e of entries){
  if(e.role==='user'){out.push('');wrap(clean(e.body),n-4).forEach((l,i)=>out.push((i?'    ':p.sweep(' ❯  ',true))+p.text(l,true)));continue}
  if(e.role==='note'){out.push('');for(const l of clean(e.body).split('\n').flatMap(x=>wrap(x,n-4)))out.push(p.line('  ┊ ')+p.dim(l));continue}
  if(e.role==='error'){out.push('');wrap(clean(e.body),n-4).forEach((l,i)=>out.push(p.bad(i?'    ':'  ✗ ',true)+p.bad(l)));continue}
  out.push('',p.accent2('  ◆ '+flat(e.name??e.role),true)+(e.live?p.dim('  '+t('正在输出','streaming')):''))
  for(const l of markdown(e.body,n-4,p))out.push('    '+l)
 }
 return out
}
function box(lines,w,p,{title='',foot='',hot=true}={}){
 const inner=w-2,edge=s=>hot?p.sweep(s):p.line(s),bar=(l,text,r)=>{const label=text?' '+text+' ':'',fill=Math.max(0,inner-1-width(label));return edge(l+'─')+(label?p.accent(label,true):'')+edge('─'.repeat(fill)+r)}
 return [bar('╭',clip(title,inner-4),'╮'),...lines.map(l=>edge('│')+fit(l,inner)+edge('│')),bar('╰',clip(foot,inner-4),'╯')]
}
export function taskPanel(s,w,h,p,t){
 const rows=[],active=s.tasks.filter(x=>RUNNING.includes(x.status)),rest=s.tasks.filter(x=>!RUNNING.includes(x.status)&&(x.status==='review'||s.now-(x.ended??x.updated??0)<36e5))
 const seats=active.filter(x=>x.status==='running').length
 rows.push(' '+p.dim(t('并行 ','workers '))+p.accent(String(seats),true)+p.dim(' / '+(s.concurrency||'-'))+'  '+Array.from({length:Math.min(16,s.concurrency||0)},(_,i)=>i<seats?p.accent('▰'):p.line('▱')).join(''))
 const list=[...active,...rest]
 if(!list.length)rows.push('',' '+p.dim(t('没有任务','No tasks')),' '+p.dim(t('/dispatch 分派给多个项目','/dispatch splits a goal')))
 for(const x of list){
  if(rows.length+3>h-2){rows.push(' '+p.dim('+'+(list.length-list.indexOf(x))+t(' 个，/tasks 看全部',' more: /tasks')));break}
  const c=p[tone[x.status]??'dim'],mark=x.status==='running'?SPIN[s.frame%SPIN.length]:MARK[x.status]
  rows.push('',' '+c(mark+' #'+x.id,true)+' '+p.text(clip(flat(x.title),w-10)))
  rows.push('   '+p.dim(clip([x.projectName,x.usedAgent||x.agent,x.status==='running'?age(s.now-(x.started||s.now)):statusText(x,s.lang)].filter(Boolean).map(flat).join(' · '),w-6)))
 }
 return box(rows.slice(0,h-2).concat(Array(Math.max(0,h-2-rows.length)).fill('')),w,p,{title:t('任务','Tasks'),hot:false})
}
/** 输入区：把光标位置换算成行列；超过 8 行时跟着光标滚动。 */
export function inputLines(text,cursor,n){
 const before=wrapInput(text.slice(0,cursor),n),all=wrapInput(text,n);let row=before.length-1,col=width(before.at(-1))
 if(col>=n){row++;col=0;if(all.length<=row)all.push('')}
 const top=Math.max(0,Math.min(row-7,all.length-8));return {lines:all.slice(top,top+8),row:row-top,col}
}
function wrapInput(text,n){const out=[];for(const raw of text.split('\n')){let line='',w=0;for(const ch of raw){const c=width(ch);if(w+c>n){out.push(line);line='';w=0}line+=ch;w+=c}out.push(line)}return out}
/** 面板：斜杠命令、@文件和选择器共用。 */
export function popup(s,w,p,t){
 const m=s.menu;if(!m)return []
 const max=Math.max(3,Math.min(8,s.rows-14)),top=Math.max(0,Math.min(m.index-Math.floor(max/2),m.items.length-max)),items=m.items.slice(top,top+max)
 const key=Math.min(30,Math.max(8,...items.map(i=>width(i.label))))
 const rows=items.map((x,i)=>{const on=top+i===m.index,left=(on?' ▸ ':'   ')+fit(clip(x.label,key),key)+'  ',right=clip(flat(x.off?'['+x.off+']':x.detail??''),w-key-9);return on?p.select(fit(left+right,w-2)):p.accent(left)+p.dim(right)})
 if(!items.length)rows.push('   '+p.dim(t('没有匹配项','No match')))
 return box(rows,w,p,{title:m.title,foot:(m.items.length?m.index+1:0)+'/'+m.items.length+(m.hint?'  '+m.hint:'')})
}
/**
 * 整屏渲染。s：{rows,cols,theme,lang,entries,live,tasks,panel,input,cursor,menu,ask,secret,running,scroll,...}
 * 返回 {lines,cursor:{row,col}}；lines 恰好 rows 行、每行不超过 cols。
 */
export function render(s,p){
 const t=(zh,en)=>s.lang==='zh'?zh:en,cols=Math.max(24,s.cols),rows=Math.max(10,s.rows),out=[]
 // 顶栏
 const spin=s.running?p.sweep(' '+SPIN[s.frame%SPIN.length]+' ',true,s.frame/12):p.accent(' ◢◤',true)
 const left=spin+p.sweep(' PHARNESS ',true,s.running?s.frame/12:0)+p.line('│ ')+p.text(flat(s.projectName??t('独立对话','standalone')),true)+(s.chat?p.dim(' #'+s.chat):'')
 const used=s.context?.budget?Math.min(1,s.context.used/s.context.budget):0,gauge=s.context?.budget&&cols>=90?p.dim('ctx ')+Array.from({length:8},(_,i)=>i<Math.ceil(used*8)&&used>0?p[used>.8?'warn':'accent']('▮'):p.line('▯')).join('')+p.dim(' '+Math.round(used*100)+'%  '):''
 const right=gauge+(s.readOnly?p.warn(t('只读 ','read-only ')):'')+p.accent(flat(s.agent??'auto'))+p.dim(' · '+flat(s.modelName??t('自动选模','auto model'))+(s.effort?' · '+s.effort:''))+'  '+(s.host?p.good('● ')+p.dim(t('后台','service')):p.warn('○ ')+p.dim(t('仅本窗口','this window')))+' '
 const rw=visible(right)<cols-30?visible(right):0
 out.push(fit(left,cols-rw)+(rw?right:''),p.sweep('━'.repeat(cols)))
 // 底部先算高度，剩下的给对话区
 const inner=cols-6,prompt=s.secret?'🔒':'❯',shown=s.secret?'•'.repeat(Array.from(s.input).length):s.input,ed=inputLines(shown,s.secret?shown.length:s.cursor,inner)
 const empty=!s.input,hint=s.secret?s.secret:empty?t('说要做什么，/ 看命令，@ 引用文件','Say what to do. / for commands, @ for files'):''
 const inBox=box(ed.lines.map((l,i)=>' '+(i?'  ':p.accent(prompt,true)+(s.secret?'':' '))+(empty&&!i?p.dim(clip(hint,inner)):p.text(l))),cols,p,{title:s.secret?t('保密输入，不显示也不进历史','Hidden input, never stored in history'):s.queued?t('已排队 '+s.queued+' 条',''+s.queued+' queued'):'',foot:s.running?t('Esc 中断','Esc interrupts'):'',hot:!s.ask?.modal})
 const menu=popup(s,cols,p,t)
 const askBox=s.ask?box([' '+p.text(clip(flat(s.ask.text),cols-5),true),...(s.ask.more?wrap(flat(s.ask.more),cols-5).slice(0,4).map(l=>' '+p.dim(l)):[]),' '+p.good(s.ask.modal?'y':'Ctrl+Y',true)+p.dim(t(' 允许   ',' allow   '))+p.bad(s.ask.modal?'n':'Ctrl+N',true)+p.dim(t(' 拒绝',' deny')+(s.ask.count>1?t('   还有 '+(s.ask.count-1)+' 项','   '+(s.ask.count-1)+' more'):''))],cols,p,{title:t('需要你批准','Needs your approval')}):[]
 const act=s.running?' '+p.accent(SPIN[s.frame%SPIN.length])+' '+p.dim(clip(flat([s.running.agent,s.running.what||t('思考中','thinking'),age(s.now-s.running.since)].filter(Boolean).join(' · ')),cols-5)):s.flash?' '+p.dim(clip(flat(s.flash),cols-3)):''
 const wide=s.panel&&cols>=104,strip=s.panel&&!wide&&s.tasks.some(x=>RUNNING.includes(x.status))
 const active=s.tasks.filter(x=>RUNNING.includes(x.status))
 const stripLine=strip?[' '+p.dim(t('任务 ','tasks '))+clip(active.map(x=>p[tone[x.status]??'dim'](MARK[x.status]+'#'+x.id)+' '+p.dim(clip(flat(x.title),18))).join('  '),cols-9)]:[]
 const keys=cols>=70?t('/ 命令  @ 文件  ^P 模型  ^G Agent  ^O 会话  ^T 任务  ^C 退出','/ commands  @ files  ^P model  ^G agent  ^O sessions  ^T tasks  ^C exit'):t('/ 命令  @ 文件  ^C 退出','/ commands  @ files  ^C exit')
 const bottom=[act,...stripLine,...askBox,...menu,...inBox,' '+p.dim(clip(keys,cols-2))]
 const h=Math.max(1,rows-2-bottom.length),side=wide?Math.min(44,Math.floor(cols*.32)):0,main=cols-side
 const lines=s.entries.length||s.live?transcript([...s.entries,...(s.live?[s.live]:[])],Math.min(main-1,120),p,t):welcome(s,main,h,p,t)
 const maxScroll=Math.max(0,lines.length-h),scroll=Math.min(s.scroll,maxScroll),view=lines.slice(Math.max(0,lines.length-h-scroll),lines.length-scroll)
 while(view.length<h)view.push('')
 if(scroll>0)view[h-1]=' '+p.warn('↓ '+t('还有 '+scroll+' 行，PgDn 向下',scroll+' more lines, PgDn'))
 const panel=wide&&h>=6?taskPanel(s,side,h,p,t):null
 for(let i=0;i<h;i++)out.push(panel?fit(view[i],main)+panel[i]:view[i])
 out.push(...bottom)
 // 窗口太矮时先舍弃上方内容，输入框始终留在屏幕里。
 if(out.length>rows)out.splice(0,out.length-rows)
 const inputTop=out.length-1-inBox.length+1
 return {lines:out.slice(0,rows).map(l=>clip(l,cols)),cursor:s.ask?.modal||s.menu?.pick?null:{row:Math.min(rows-1,inputTop+ed.row),col:Math.min(cols-1,4+(s.secret?1:0)+ed.col)},maxScroll}
}
function welcome(s,w,h,p,t){
 const block=[...(w>=44?LOGO.map(l=>p.sweep(l,true)):[p.sweep('PHARNESS',true)]),'',p.text(t('多智能体协作的个人主工作台','Your personal multi-agent workspace')),'',
  p.accent('/dispatch ')+p.dim(t('一句话分派给多个项目，并行做完再汇总','split one goal across projects, run in parallel, get one report')),
  p.accent('/agents   ')+p.dim(t('看能用谁，选一个固定用','see who is available, pin one')),
  p.accent('/resume   ')+p.dim(t('接着上次的会话','pick up an earlier conversation')),
  p.accent('/help     ')+p.dim(t('全部命令','every command')),'',
  s.modelCount===0?p.warn(t('还没有连接模型：/login','No model connected yet: /login')):p.dim((s.modelCount??'-')+t(' 个模型 · ',' models · ')+(s.agentCount??'-')+t(' 个 Agent · 关掉终端任务不会停',' agents · tasks keep running when you close this terminal'))]
 const pad=Math.max(0,Math.floor((h-block.length)/2)),in_=Math.max(2,Math.floor((w-Math.min(w-4,72))/2))
 return [...Array(pad).fill(''),...block.map(l=>' '.repeat(in_)+clip(l,w-in_-1)),...Array(Math.max(0,h-pad-block.length)).fill('')]
}
/** 根据输入内容决定弹出什么：命令、命令参数的可选值，或 @文件。 */
export function suggest(input,cursor,ctx,{files=[],lang='en'}={}){
 const t=(zh,en)=>lang==='zh'?zh:en,head=input.slice(0,cursor)
 const name=/^\/([\w-]*)$/.exec(head)
 if(name){const items=matchCommands(name[1],40).map(c=>({label:'/'+c.name+(c.args?' '+c.args:''),detail:t(c.zh,c.en),off:c.when?.(ctx)||'',insert:'/'+c.name+(c.args?' ':''),run:!c.args,group:c.group}));return items.length?{kind:'command',title:name[1]?t('命令','Commands'):t(COMMAND_GROUPS.basic[1]+'等全部命令','All commands'),items,index:0,from:0,hint:t('Tab 补全 · 回车执行','Tab completes · Enter runs')}:null}
 const arg=/^\/([\w-]+)\s+(\S*)$/.exec(head)
 if(arg){
  const c=matchCommands(arg[1],1).find(x=>x.name===arg[1]||x.alias.includes(arg[1])),v=c?.spec[0]?.values
  if(v){const items=v.filter(x=>x.startsWith(arg[2])&&x!==arg[2]).map(x=>({label:x,detail:'',insert:x+(c.spec.length>1?' ':'')}));if(items.length)return {kind:'arg',title:'/'+c.name+' '+c.args,items,index:0,from:head.length-arg[2].length,hint:t('Tab 补全','Tab completes')}}
 }
 const at=/(?:^|\s)@([^\s@]*)$/.exec(head)
 if(at){const q=at[1].toLowerCase(),items=files.map(f=>({f,s:f.toLowerCase()===q?0:f.toLowerCase().startsWith(q)?1:f.toLowerCase().includes('/'+q)?2:f.toLowerCase().includes(q)?3:9})).filter(x=>x.s<9).sort((a,b)=>a.s-b.s||a.f.length-b.f.length).slice(0,50).map(({f})=>({label:f,detail:'',insert:'@'+f+(f.endsWith('/')?'':' ')}));return items.length?{kind:'file',title:t('引用文件','Files'),items,index:0,from:head.length-at[1].length-1,hint:t('Tab 选中','Tab picks')}:null}
 return null
}
/** 当前命令的参数提示，例如输入 /model 后显示 [id]。 */
export function argHint(input,lang='en'){const m=/^\/([\w-]+)\s/.exec(input);if(!m)return '';const c=matchCommands(m[1],1)[0];return c&&(c.name===m[1]||c.alias.includes(m[1]))&&c.args?'/'+c.name+' '+c.args+'  '+(lang==='zh'?c.zh:c.en)+(c.example?'   '+c.example:''):''}
