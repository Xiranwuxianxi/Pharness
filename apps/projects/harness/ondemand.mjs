// 工具用到才带：平时只留常用的，其余收进一个很短的工具箱。
// 每个工具的说明每轮都要付 token；没提到的就不发，模型需要时自己拿，不减少任何能力。
import {looksLikeWork} from '../workorder.mjs'
import {asksWeather} from '../weather.mjs'

const GROUPS={
 // core：正经说事时一直带着，只有打招呼那一句才收起来。
 files:{core:true,names:['list_files','search_files','read_file','write_file','edit_file','move_file','delete_file','run_command','local_files','on_this_computer'],about:'look at this computer, read and change files, run commands'},
 app:{core:true,names:['pharness'],about:'this app itself (Pharness), its companion and the light around it: settings and commands'},
 computer:{core:true,names:['computer'],about:'operate programs on this computer'},
 connect:{names:['connect_service'],about:'connect an outside service or MCP server'},
 schedule:{names:['manage_work'],about:'reminders, scheduled and long-running work'},
 projects:{names:['project_tasks'],about:'start, check or stop background tasks in any project'},
 group:{names:['group_roster','group_start'],about:'open a group chat between agents'},
 memory:{names:['memory_list','memory_read','memory_write','memory_search'],about:'read or save what the user wants remembered'},
 skills:{names:['list_skills','read_skill'],about:'installed step-by-step skills for documents, slides, design, research and more'},
 weather:{names:['weather'],about:'weather and which city the user is in, found automatically'},
 planning:{names:['todo_write','compact_context'],about:'visible checklist, compress a long conversation'}
}
const SAYS={
 computer:s=>/电脑|桌面|窗口|软件|程序|应用|客户端|浏览器|打开|启动|点击|操作|操控|控制|截图|屏幕|\b(?:computer|desktop|windows?|apps?|programs?|browsers?|open|launch|start|click|operate|control|screen(?:shot)?)\b/i.test(s),
 connect:s=>/连接|链接|接入|接上|连上|对接|集成|\b(?:connect|integrate|hook up)\b/i.test(s),
 schedule:looksLikeWork,
 projects:s=>/后台|(?:所有|各个?|其他|别的|多个|每个|哪个|几个)项目|\b(?:background|(?:other|all|every|each|across) projects?)\b/i.test(s),
 group:s=>/群聊|拉个?群|圆桌|(?:一起|互相|他们|大家).{0,6}(?:聊|讨论|辩论)|\b(?:group chat|round ?table|debate)\b/i.test(s),
 memory:s=>/记住|记下|记得|记忆|忘(?:掉|了|记)|偏好|习惯|以后(?:都|就|别|不要|请)|\b(?:remember|forget|memory|memories|preferences?|from now on)\b/i.test(s),
 skills:s=>/技能|ppt|幻灯|表格|文档|报告|海报|视频|简历|论文|设计|\b(?:skills?|slides?|deck|spreadsheet|excel|word|pdf|docx?|report|poster|video|resume|paper|design)\b/i.test(s),
 weather:asksWeather,
 planning:s=>s.length>160
}
// 小到这个程度就不值得多绕一步。
const WORTH=1500,MCP_FREE=4000
const size=specs=>specs.reduce((n,s)=>n+JSON.stringify(s).length,0)
const server=name=>/^mcp__(.+?)__/.exec(name)?.[1]??''
const plain=s=>String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'')

/**
 * inner：createReadTools 的结果；text：用户这句话；want：宿主已经确定要用的组名；
 * recent：前几轮用过的组名；light：这句只是打招呼；rest：这次不必一直带的 core 组。返回同样接口的工具，外加 used()：这一轮用到或提到的组。
 */
export function onDemand(inner,{text='',want=[],recent=[],light=false,rest=[]}={}){
 const said=String(text),groups=new Map()
 const all=inner.specs,mcp=all.filter(s=>server(s.name))
 for(const [id,g] of Object.entries(GROUPS)){const names=new Set(g.names),specs=all.filter(s=>names.has(s.name));if(specs.length)groups.set(id,{about:g.about,specs})}
 if(size(mcp)>MCP_FREE)for(const s of mcp){
  const id=server(s.name),g=groups.get(id)??{mcp:true,specs:[]}
  g.specs.push(s);groups.set(id,g)
 }
 for(const g of groups.values())if(g.mcp){const short=g.specs.slice(0,4).map(s=>s.name.replace(/^mcp__.+?__/,''));g.about='connected server, '+g.specs.length+' tools: '+short.join(', ')+(g.specs.length>4?', ...':'')}
 const hit=id=>{const g=groups.get(id);return g.mcp?plain(id).length>1&&plain(said).includes(plain(id)):!!SAYS[id]?.(said)}
 const used=new Set([...groups.keys()].filter(id=>want.includes(id)||hit(id))),on=new Set([...used,...(light?[]:Object.keys(GROUPS).filter(id=>GROUPS[id].core&&!rest.includes(id))),...recent.filter(id=>groups.has(id))])
 const hidden=()=>[...groups].filter(([id])=>!on.has(id))
 if(size(hidden().flatMap(([,g])=>g.specs))<WORTH)for(const id of groups.keys())on.add(id)
 const owner=name=>[...groups].find(([,g])=>g.specs.some(s=>s.name===name))?.[0]
 const box=()=>{
  const rest=hidden()
  return rest.length?[{name:'more_tools',description:'Load more tools of this app when the request needs one that is not in your list; they are ready in the next step. Do not say something is impossible before looking here. Kits: '+rest.map(([id,g])=>id+' ('+g.about+')').join('; ')+'.',
   parameters:{type:'object',properties:{kits:{type:'array',minItems:1,maxItems:8,items:{type:'string',enum:rest.map(([id])=>id)}}},required:['kits'],additionalProperties:false}}]:[]
 }
 const shown=specs=>{const off=new Set(hidden().flatMap(([,g])=>g.specs.map(s=>s.name)));return [...specs.filter(s=>!off.has(s.name)),...box()]}
 const load=id=>{on.add(id);used.add(id)}
 return {
  get specs(){return shown(inner.specs)},
  available:()=>shown(inner.available?.()??inner.specs),
  async run(name,args,ctx){
   if(name==='more_tools'){
    const kits=(Array.isArray(args?.kits)?args.kits:[]).filter(id=>groups.has(id))
    if(!kits.length)return {ok:false,code:'bad_args',text:'Pick kits from the list in the tool description.',source:[]}
    kits.forEach(load)
    return {ok:true,code:'ok',text:'Ready now: '+kits.flatMap(id=>groups.get(id).specs.map(s=>s.name)).join(', ')+'.',source:[]}
   }
   const id=owner(name);if(id)load(id)
   return inner.run(name,args,ctx)
  },
  revokeWeb:()=>inner.revokeWeb(),
  evidenceVersion:()=>inner.evidenceVersion?.()??'',
  // 直接叫了收着的工具也照常执行，参数不对它自己会报；用户关掉的能力不算。
  reachable:name=>!!owner(name)&&(inner.available?.()??inner.specs).some(s=>s.name===name),
  explainUnavailable:name=>inner.explainUnavailable?.(name)??'',
  used:()=>[...used]
 }
}
