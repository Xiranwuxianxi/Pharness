// 把一次失败整理成可以交给别人排查的用例草稿：只有结构与类别，没有问题原文、回答、路径、查询、来源或凭据。
const EVENT=['turn','closing','name','code','ok','fresh','truncated','chars','egress','cancel','decision','phase','ms','policy','visibility','files','attended','nameLength']
export function caseFromRun(run,events=[],{platform=process.platform,arch=process.arch,node=process.versions.node}={}){
 const known=new Set(['read_file','list_files','search_files','web_search','search_notes'])
 return {format:1,note:'Structure only. Replace the marked parts with synthetic material before replaying.',platform:platform+'-'+arch,node,
  run:{origin:run.origin,executor:run.executor,model:run.model||'',visibility:run.visibility,policy:run.policy??null,status:run.status,reason:run.reason||'',steps:run.steps,ms:run.ended?run.ended-run.started:null,
   sources:(run.sources??[]).length,materials:run.materials??null,budget:run.budget??null,usage:run.usage??null},
  events:events.slice(0,200).map(e=>({type:e.type,at:e.created-run.started,...Object.fromEntries(EVENT.filter(k=>e.data?.[k]!==undefined&&typeof e.data[k]!=='object').map(k=>[k,k==='name'&&!known.has(e.data[k])?'(unknown tool)':e.data[k]]))})),
  todo:{request:'write a synthetic request',material:'write synthetic files or replies',expect:'state the expected result before fixing'}}
}
