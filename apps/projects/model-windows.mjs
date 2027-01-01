// 服务不报上下文大小时，按模型名给出官方公布的上限。只收官方文档或模型卡能查到的型号。
// 同一模型在部分服务商上可能更小，这里取厂商官方标准上限。
// 文档只写 1M/200K 这类标签、没有更细整数时，按标签的十进制整数收录，并在该组注明。

const W=new Map()
const put=(n,ids)=>{for(const id of ids)W.set(id,n)}

// OpenAI。核对日期 2026-12-31。
// https://developers.openai.com/api/docs/models/gpt-6.3-astra
// https://developers.openai.com/api/docs/models/compare
// https://developers.openai.com/api/docs/models/gpt-6.1-terra
// https://developers.openai.com/api/docs/models/gpt-5.6-sol （gpt-5.6 别名指向 GPT-5.6 Sol）
// https://developers.openai.com/api/docs/models/gpt-5.5
// https://developers.openai.com/api/docs/models/gpt-5.4
// https://developers.openai.com/api/docs/models/gpt-5.4-mini
// https://developers.openai.com/api/docs/models/gpt-5.2
// https://developers.openai.com/api/docs/models/gpt-4.1
// https://developers.openai.com/api/docs/models/gpt-4o
// https://developers.openai.com/api/docs/models/gpt-oss-120b
// https://developers.openai.com/api/docs/models/gpt-oss-20b
// https://cdn.openai.com/API/docs/txt/llms-models-pricing.txt
put(1050000,['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna','gpt-5.6','gpt-5.6-sol','gpt-5.5','gpt-5.5-2026-04-23','gpt-5.4','gpt-5.4-2026-03-05'])
put(400000,['gpt-5.4-mini','gpt-5.4-mini-2026-03-17','gpt-5.2','gpt-5.2-2025-12-11','gpt-5','gpt-5-2025-08-07','gpt-5-mini','gpt-5-mini-2025-08-07','gpt-5-nano','gpt-5-nano-2025-08-07'])
put(1047576,['gpt-4.1','gpt-4.1-2025-04-14','gpt-4.1-mini','gpt-4.1-mini-2025-04-14','gpt-4.1-nano','gpt-4.1-nano-2025-04-14'])
put(131072,['gpt-oss-120b','gpt-oss-20b'])
put(128000,['gpt-4o','gpt-4o-2024-05-13','gpt-4o-2024-08-06','gpt-4o-2024-11-20','gpt-4o-mini','gpt-4o-mini-2024-07-18','gpt-4-turbo','gpt-4-turbo-2024-04-09','gpt-4-turbo-preview','gpt-4-0125-preview','gpt-4.5-preview','gpt-4.5-preview-2025-02-27','o1-mini','o1-mini-2024-09-12','o1-preview','o1-preview-2024-09-12'])
put(200000,['o3','o3-2025-04-16','o3-mini','o3-mini-2025-01-31','o3-pro','o3-pro-2025-06-10','o4-mini','o4-mini-2025-04-16','o1','o1-2024-12-17','o1-pro','o1-pro-2025-03-19'])
put(16385,['gpt-3.5-turbo','gpt-3.5-turbo-0125','gpt-3.5-turbo-1106'])
put(8192,['gpt-4','gpt-4-0613','gpt-4-0314'])
put(4096,['gpt-3.5-turbo-instruct'])

// Anthropic。核对日期 2026-12-31。总览只写 1M / 200K，按 1000000 / 200000 收录。
// https://platform.claude.com/docs/en/about-claude/models/overview
// https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions
put(1000000,['claude-fable-5-2','claude-fable-5-1','claude-fable-5','claude-opus-5-6','claude-opus-5-5','claude-opus-5','claude-opus-4-8','claude-opus-4-7','claude-opus-4-6','claude-sonnet-5-6','claude-sonnet-5-5','claude-sonnet-5','claude-sonnet-4-6'])
put(200000,['claude-opus-4-5','claude-opus-4-1','claude-opus-4','claude-sonnet-4-5','claude-sonnet-4','claude-haiku-4-5','claude-haiku-4-5-20251001'])

// Gemini。核对日期 2026-12-31。型号页给出 1048576；目录页的 128K / 16K 按 128000 / 16000 收录。
// https://ai.google.dev/gemini-api/docs/models
// https://ai.google.dev/gemini-api/docs/models/gemini-4-carbon
// https://ai.google.dev/gemini-api/docs/models/gemini-4-neon
// https://ai.google.dev/gemini-api/docs/models/gemini-4-hydrogen
// https://ai.google.dev/gemini-api/docs/models/gemini-4-helium
// https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash
// https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash
// https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite
put(1048576,['gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen','gemini-helium','gemini-3.8-flash','gemini-3.6-flash','gemini-3.5-flash-lite'])
put(128000,['gemini-live-1'])
put(16000,['gemini-4-live-translate'])

// DeepSeek。核对日期 2026-12-31。定价页写 1M，模型列表例子给出 1048576。
// 旧名 deepseek-v4-flash、deepseek-v4-flash-vision-exp 仍被接受，由 V4.1-Flash 承接。
// deepseek-flash 就是 V4.1-Flash，更新记录里的 1017、1214 是它的两个版本，云厂商用带版本的名字。
// https://api-docs.deepseek.com/updates/
// https://api-docs.deepseek.com/quick_start/pricing/
// https://api-docs.deepseek.com/api/list-models/
put(1048576,['deepseek-flash','deepseek-v4.1-flash','deepseek-v4.1-flash-1017','deepseek-v4.1-flash-1214','deepseek-v4-pro','deepseek-v4-flash','deepseek-v4-flash-vision-exp'])

// 通义千问 / 阿里云百炼。核对日期 2026-12-31。
// qwen-plus 各快照上限不同，日期后缀不能回落到当前别名。
// https://docs.bailian.console.aliyun.com/zh/model-studio/qwen4-max
// https://help.aliyun.com/zh/model-studio/qwen3-8-max
// https://help.aliyun.com/zh/model-studio/qwen3-8-flash
// https://help.aliyun.com/zh/model-studio/qwen3-7-max
// https://help.aliyun.com/zh/model-studio/qwen3-7-plus
// https://help.aliyun.com/zh/model-studio/qwen-plus
// https://help.aliyun.com/zh/model-studio/qwen-max
put(1000000,['qwen4-max','qwen4-max-preview','qwen3.8-max','qwen3.8-max-0902','qwen3.8-max-2026-09-02','qwen3.8-flash','qwen3.7-max','qwen3.7-max-preview','qwen3.7-max-2026-05-17','qwen3.7-max-2026-05-20','qwen3.7-max-2026-06-08','qwen3.7-plus','qwen3.7-plus-2026-05-26','qwen-plus','qwen-plus-latest','qwen-plus-2025-12-01'])
put(131072,['qwen-plus-2025-07-14','qwen-plus-2025-04-28','qwen-plus-2025-01-25'])
put(32768,['qwen-max','qwen-max-2025-01-25'])

// 智谱 GLM。核对日期 2026-12-31。概览只写 1M/200K/128K/64K/20K，按十进制整数收录。
// 模型编码见对话补全接口枚举，展示名与编码按小写对应。
// https://docs.bigmodel.cn/cn/guide/start/model-overview
// https://docs.bigmodel.cn/api-reference/模型-api/对话补全
put(1000000,['glm-5.4','glm-5.3','glm-5.3-flash','glm-5.3-flashx','glm-5.3-flashx-legal','glm-5.2','glm-4-long'])
put(200000,['glm-5.1','glm-5v-turbo','glm-5-turbo','glm-5','glm-4.7','glm-4.7-flashx','glm-4.7-flash','glm-4.6'])
put(128000,['glm-4.6v','glm-4.6v-flash','glm-4.5','glm-4.5-air','glm-4.5-airx','glm-4.5-flash','glm-4-flashx-250414','glm-4-flash-250414'])
put(64000,['glm-4.1v-thinking-flashx','glm-4.1v-thinking-flash'])
put(20000,['autoglm-phone'])

// Kimi / Moonshot。核对日期 2026-12-31。
// https://platform.kimi.ai/docs/api/models-overview
// https://platform.kimi.com/docs/pricing/chat
put(1048576,['kimi-k3','kimi-k3.1-pro','kimi-k3.1-pro-highspeed','kimi-k3.2-flash'])
put(262144,['kimi-k2.7-code','kimi-k2.7-code-highspeed','kimi-k2.6'])

// MiniMax。核对日期 2026-12-31。对照表只写 1M，按 1000000 收录。
// https://platform.minimax.io/docs/guides/text-models-matrix
put(1000000,['minimax-m4','minimax-m4-highspeed','minimax-m3.1-flash','minimax-m3'])

// 豆包 / 火山方舟。核对日期 2026-12-31。
// 列表写 1024K/256K/128K/4K；Models API 例子里 1024K 对应 1048576，256K 输出对应 262144，故按 1024 进制收录。
// 同系列不同日期快照上限不同，日期后缀不能回落。
// https://docs.volcengine.com/docs/zh/ark/model-list.md
// https://docs.volcengine.com/docs/ark/models-api?lang=zh
put(1048576,['doubao-seed-evolving','doubao-seed-2-2-turbo-261215','doubao-seed-2-1-pro-260915','doubao-seed-2-1-lite-260915'])
put(262144,['doubao-seed-2-1-turbo-260628','doubao-seed-2-1-pro-260628','doubao-seed-2-0-lite-260428','doubao-seed-2-0-mini-260428','doubao-seed-2-0-pro-260215'])
put(131072,['doubao-seed-character-260628','doubao-seed-character-251128'])
put(4096,['doubao-seed-translation-250915'])

// Agnes。核对日期 2027-01-01。官方接口文档写 512K；开源权重页的 1M 与接口不一致，以接口文档为准。
// https://wiki.agnes-ai.com/en/docs/agnes-30-flash
put(524288,['agnes-3.0-flash'])

// 混元。核对日期 2026-12-31。列表只写 1M/256k/32k/8k，按十进制整数收录。
// https://cloud.tencent.com/document/product/1823/130051
put(1000000,['hy4','hy4-flash'])
put(256000,['hy3'])
put(32000,['hunyuan-role-latest','hy-role'])
put(8000,['hy-mt3-pro','hy-mt2-pro','hy-mt3-plus','hy-mt2-plus','hy-mt3-lite','hy-mt2-lite'])

// 阶跃星辰。核对日期 2026-12-31。文档只写 1M/256K，按 1000000/256000 收录。
// https://platform.stepfun.com/docs/zh/guides/models/list
// https://platform.stepfun.com/docs/zh/guides/models/step-5
put(1000000,['step-5','step-5-preview'])
put(256000,['step-3.5-flash'])

// Grok。核对日期 2026-12-31。
// https://docs.grok.com/developers/models/grok-4.7
// https://docs.grok.com/developers/models/grok-4.6
// https://docs.grok.com/developers/models/grok-4.5
// https://docs.grok.com/developers/models/grok-4.3
put(500000,['grok-4.7','grok-4.7-latest','grok-4.6','grok-4.6-latest','grok-4.5','grok-4.5-latest','grok-build-latest'])
put(1000000,['grok-4.3','grok-4.3-latest'])

// Mistral。核对日期 2026-12-31。文档只写 1M/256K/128K，按十进制整数收录。
// https://docs.mistral.ai/models.md
// https://docs.mistral.ai/resources/known-limitations
put(1000000,['mistral-large-4','mistral-large-4-0','mistral-large-latest','mistral-5-nano','mistral-5-0-nano','mistral-5-flash','mistral-5-0-flash'])
put(256000,['mistral-small-2603','mistral-small-latest','ministral-14b-2512','ministral-14b-latest','ministral-8b-2512','ministral-8b-latest','ministral-3b-2512','ministral-3b-latest','mistral-large-2512','mistral-medium-3-5','mistral-medium-latest','devstral-2512','devstral-latest'])
put(128000,['mistral-medium-2508','codestral-2508','codestral-latest','magistral-medium-2509','magistral-medium-latest','open-mistral-nemo','open-mistral-nemo-2407','mistral-moderation-2603'])

// Llama。核对日期 2026-12-31。模型卡只写 10M / 1M，按 10000000 / 1000000 收录。
// https://www.llama.com/docs/model-cards-and-prompt-formats/llama4/
put(10000000,['llama-4-scout'])
put(1000000,['llama-4-maverick'])

// 这些别名的已公布快照与别名上限相同，日期后缀可以回到别名。
const DATE_OK=new Set(['gpt-5.5','gpt-5.4','gpt-5.4-mini','gpt-5.2','gpt-5','gpt-5-mini','gpt-5-nano','gpt-4.1','gpt-4.1-mini','gpt-4.1-nano','gpt-4o','gpt-4o-mini','gpt-4-turbo','o3','o3-mini','o4-mini','o1','qwen3.8-max','qwen3.7-max','qwen3.7-plus','qwen-max','claude-haiku-4-5','claude-opus-4-5','claude-sonnet-4-5'])

const digit=c=>c>=48&&c<=57
const sep=c=>c===45||c===95||c===46||c===47||c===58

// 名字里独立的 -32k / -128k / -1m 按 1024 进制换成 token。
function sizeInName(s){
 let found=null
 for(let i=0;i<s.length;i++){
  if(!digit(s.charCodeAt(i)))continue
  if(i>0&&!sep(s.charCodeAt(i-1)))continue
  let j=i,n=0,d=0
  while(j<s.length&&digit(s.charCodeAt(j))){
   n=n*10+(s.charCodeAt(j)-48)
   if(++d>4){n=0;break}
   j++
  }
  if(n<=0)continue
  const u=s.charCodeAt(j)
  if(u!==107&&u!==109)continue
  const end=j+1
  if(end<s.length&&!sep(s.charCodeAt(end)))continue
  const size=u===107?n*1024:n*1048576
  if(size>0&&size<=16777216)found=size
  i=end-1
 }
 return found
}

function stripDate(s){
 const n=s.length
 if(/-\d{4}-\d{2}-\d{2}$/.test(s))return s.slice(0,n-11)
 if(n>9&&s.charCodeAt(n-9)===45&&/^\d{8}$/.test(s.slice(n-8)))return s.slice(0,n-9)
 if(n>7&&s.charCodeAt(n-7)===45&&/^\d{6}$/.test(s.slice(n-6)))return s.slice(0,n-7)
 return s
}

function lookup(s){
 const hit=W.get(s)
 return hit===undefined?null:hit
}

export function knownWindow(name){
 if(typeof name!=='string')return null
 let s=name.trim().toLowerCase()
 if(!s||s.length>200)return null
 const slash=s.lastIndexOf('/')
 if(slash>=0)s=s.slice(slash+1)
 if(!s)return null
 let hit=lookup(s)
 if(hit!=null)return hit
 const colon=s.indexOf(':')
 if(colon>0){s=s.slice(0,colon);hit=lookup(s);if(hit!=null)return hit}
 if(s.startsWith('global.')||s.startsWith('us.')||s.startsWith('eu.')){
  const dot=s.indexOf('.')
  s=s.slice(dot+1)
 }
 if(s.startsWith('anthropic.'))s=s.slice(10)
 if(s.endsWith('-v1')){hit=lookup(s.slice(0,-3));if(hit!=null)return hit}
 hit=lookup(s)
 if(hit!=null)return hit
 for(const suf of ['-latest','-preview']){
  if(s.endsWith(suf)){
   const base=s.slice(0,-suf.length)
   hit=lookup(base)
   if(hit!=null)return hit
  }
 }
 const undated=stripDate(s)
 if(undated!==s&&DATE_OK.has(undated)){
  hit=lookup(undated)
  if(hit!=null)return hit
 }
 return sizeInName(s)
}
