// 模型服务商模板：只收核实过的官方地址（能连通、并提供 OpenAI 兼容接口）。
// base 是接口地址，keys 是官方取密钥的页面；同一家的套餐与按量计费地址不同、密钥也不通用，分开列。
const row=(id,name,zh,region,base,keys,plan='')=>Object.freeze({id,name,zh:zh||name,region,base,keys,plan})
export const PROVIDERS=Object.freeze([
 row('deepseek','DeepSeek','','cn','https://api.deepseek.com/v1','https://platform.deepseek.com/api_keys'),
 row('bailian','Alibaba Bailian','阿里云百炼','cn','https://dashscope.aliyuncs.com/compatible-mode/v1','https://bailian.console.aliyun.com'),
 row('bailian-token','Alibaba Bailian','阿里云百炼','cn','https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1','https://bailian.console.aliyun.com','token'),
 row('bailian-coding','Alibaba Bailian','阿里云百炼','cn','https://coding.dashscope.aliyuncs.com/v1','https://bailian.console.aliyun.com','coding'),
 row('zhipu','Zhipu GLM','智谱 GLM','cn','https://open.bigmodel.cn/api/paas/v4','https://bigmodel.cn/usercenter/proj-mgmt/apikeys'),
 row('zhipu-coding','Zhipu GLM','智谱 GLM','cn','https://open.bigmodel.cn/api/coding/paas/v4','https://bigmodel.cn/usercenter/proj-mgmt/apikeys','coding'),
 row('kimi','Kimi','','cn','https://api.moonshot.cn/v1','https://platform.kimi.com/console/api-keys'),
 row('kimi-code','Kimi','','cn','https://api.kimi.com/coding/v1','https://www.kimi.com/code/console','coding'),
 row('minimax','MiniMax','','cn','https://api.minimaxi.com/v1','https://platform.minimax.cn/console/keys'),
 row('volcengine','Volcengine Ark','火山方舟 · 豆包','cn','https://ark.cn-beijing.volces.com/api/v3','https://console.volcengine.com/ark'),
 row('volcengine-coding','Volcengine Ark','火山方舟 · 豆包','cn','https://ark.cn-beijing.volces.com/api/coding/v3','https://console.volcengine.com/ark','coding'),
 row('hunyuan','Tencent Hunyuan','腾讯混元','cn','https://api.hunyuan.cloud.tencent.com/v1','https://console.cloud.tencent.com/hunyuan/api-key'),
 row('qianfan','Baidu Qianfan','百度千帆','cn','https://qianfan.baidubce.com/v2','https://console.bce.baidu.com/iam/#/iam/apikey/list'),
 row('spark','iFlytek Spark','讯飞星火','cn','https://spark-api-open.xf-yun.com/v1','https://console.xfyun.cn/services/cbm'),
 row('stepfun','StepFun','阶跃星辰','cn','https://api.stepfun.com/v1','https://platform.stepfun.com/interface-key'),
 row('mimo','Xiaomi MiMo','小米 MiMo','cn','https://api.xiaomimimo.com/v1','https://platform.xiaomimimo.com'),
 row('longcat','LongCat','美团 LongCat','cn','https://api.longcat.chat/openai/v1','https://longcat.chat/platform/api_keys'),
 row('baichuan','Baichuan','百川智能','cn','https://api.baichuan-ai.com/v1','https://platform.baichuan-ai.com/console/apikey'),
 row('sensenova','SenseNova','商汤日日新','cn','https://api.sensenova.cn/compatible-mode/v2','https://console.sensecore.cn'),
 row('siliconflow','SiliconFlow','硅基流动','cn','https://api.siliconflow.cn/v1','https://cloud.siliconflow.cn/account/ak'),
 row('modelscope','ModelScope','魔搭社区','cn','https://api-inference.modelscope.cn/v1','https://modelscope.cn/my/myaccesstoken'),
 row('ppio','PPIO','PPIO 派欧云','cn','https://api.ppinfra.com/v3/openai','https://ppio.com/settings/key-management'),
 row('infini','Infinigence','无问芯穹','cn','https://cloud.infini-ai.com/maas/v1','https://cloud.infini-ai.com/genstudio'),
 row('agnes','Agnes','','cn','https://api.agnes-ai.cn/v1','https://platform.agnes-ai.com'),
 row('openai','OpenAI','','intl','https://api.openai.com/v1','https://platform.openai.com/api-keys'),
 row('anthropic','Anthropic Claude','','intl','https://api.anthropic.com/v1','https://platform.claude.com/settings/keys'),
 row('gemini','Google Gemini','','intl','https://generativelanguage.googleapis.com/v1beta/openai','https://aistudio.google.com/apikey'),
 row('xai','xAI Grok','','intl','https://api.x.ai/v1','https://console.x.ai'),
 row('mistral','Mistral','','intl','https://api.mistral.ai/v1','https://console.mistral.ai/api-keys'),
 row('groq','Groq','','intl','https://api.groq.com/openai/v1','https://console.groq.com/keys'),
 row('openrouter','OpenRouter','','intl','https://openrouter.ai/api/v1','https://openrouter.ai/settings/keys'),
 row('together','Together AI','','intl','https://api.together.ai/v1','https://api.together.ai/settings/api-keys'),
 row('fireworks','Fireworks','','intl','https://api.fireworks.ai/inference/v1','https://app.fireworks.ai/settings/users/api-keys'),
 row('cerebras','Cerebras','','intl','https://api.cerebras.ai/v1','https://cloud.cerebras.ai'),
 row('nvidia','NVIDIA','','intl','https://integrate.api.nvidia.com/v1','https://build.nvidia.com/settings/api-keys'),
 row('cohere','Cohere','','intl','https://api.cohere.ai/compatibility/v1','https://dashboard.cohere.com/api-keys'),
 row('huggingface','Hugging Face','','intl','https://router.huggingface.co/v1','https://huggingface.co/settings/tokens'),
 row('sambanova','SambaNova','','intl','https://api.sambanova.ai/v1','https://cloud.sambanova.ai/apis'),
 row('deepinfra','DeepInfra','','intl','https://api.deepinfra.com/v1/openai','https://deepinfra.com/dash/keys'),
 row('vercel','Vercel AI Gateway','','intl','https://ai-gateway.vercel.sh/v1','https://vercel.com/ai-gateway'),
 row('bailian-intl','Alibaba Model Studio','阿里云国际站','intl','https://dashscope-intl.aliyuncs.com/compatible-mode/v1','https://modelstudio.console.alibabacloud.com'),
 row('zai','Z.ai','Z.ai（智谱国际）','intl','https://api.z.ai/api/paas/v4','https://z.ai/manage-apikey/apikey-list'),
 row('zai-coding','Z.ai','Z.ai（智谱国际）','intl','https://api.z.ai/api/coding/paas/v4','https://z.ai/manage-apikey/apikey-list','coding'),
 row('kimi-intl','Kimi Global','Kimi 国际站','intl','https://api.moonshot.ai/v1','https://platform.kimi.ai/console/api-keys'),
 row('minimax-intl','MiniMax Global','MiniMax 国际站','intl','https://api.minimax.io/v1','https://platform.minimax.io/console/keys'),
 row('siliconflow-intl','SiliconFlow Global','硅基流动国际站','intl','https://api.siliconflow.com/v1','https://cloud.siliconflow.com/account/ak'),
 row('ollama','Ollama','','local','http://127.0.0.1:11434/v1',''),
 row('lmstudio','LM Studio','','local','http://127.0.0.1:1234/v1','')
])
export const REGIONS=Object.freeze(['cn','intl','local'])
export const providerById=id=>PROVIDERS.find(p=>p.id===id)
export const providerByBase=base=>PROVIDERS.find(p=>p.base===String(base??'').replace(/\/+$/,''))
const PLAN={token:['Token Plan','Token Plan'],coding:['Coding Plan','编程套餐']}
export const planName=(p,zh)=>p?.plan?PLAN[p.plan][zh?1:0]:''
export const providerName=(p,zh)=>p?(zh?p.zh:p.name)+(p.plan?' · '+planName(p,zh):''):''
/** 同一家的几个地址收成一格：按量计费在前，套餐在后。 */
export function providerGroups(region){
 const out=new Map()
 for(const p of PROVIDERS)if(p.region===region)out.set(p.name,[...(out.get(p.name)??[]),p])
 return [...out.values()]
}
