// 工具一直全给：清单只随配置变（连接器、权限、文件夹），不看用户这句话说了什么。
// 按话里的词决定给不给，模型就会在用户没点名时说“我做不到”，前缀缓存也每轮作废。
// 唯一的例外是装不下：窗口很小的模型按固定顺序整组收起，同一模型、同一配置下结果永远一样。

// 越靠前越先收；没列在这里的（看文件、跑命令、上网、看这台电脑）最后才收。
const SHED=[
 ['group_roster','group_start'],['compact_context','todo_write'],['weather'],['project_tasks'],['manage_work'],
 ['memory_list','memory_read','memory_write','memory_search','companion_recall','search_notes'],['list_skills','read_skill'],['show_page'],
 ['browser_snapshot','browser_click','browser_fill','browser_select','browser_scroll'],
 ['mcp'],['computer'],['pharness'],['connect_service'],['ask_everyone','delegate_tasks'],['move_file','delete_file','search_files'],
 ['run_command'],['on_this_computer'],['local_files'],['write_file','edit_file'],['list_files','read_file'],['open_page'],['web_search']
]
const key=name=>name.startsWith('mcp__')?'mcp':name

/** inner：createReadTools 的结果；fits(specs)：这些工具这个模型装不装得下。返回同样接口的工具。 */
export function fitTools(inner,fits=()=>true){
 const off=new Set(),live=()=>inner.available?.()??inner.specs,shown=specs=>specs.filter(s=>!off.has(key(s.name)))
 for(const group of SHED){
  if(fits(shown(inner.specs)))break
  for(const name of group)off.add(name)
 }
 return {
  get specs(){return shown(inner.specs)},
  available:()=>shown(live()),
  run:(name,args,ctx)=>inner.run(name,args,ctx),
  revokeWeb:()=>inner.revokeWeb(),
  evidenceVersion:()=>inner.evidenceVersion?.()??'',
  explainUnavailable:name=>inner.explainUnavailable?.(name)??''
 }
}
