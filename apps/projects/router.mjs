// 本地任务分类（L0-L4）+ 质量/成本路由 + 提示自适应。纯函数，无依赖。
// 路由只选择模型与回答深度；可执行工具由宿主在组装真实请求时决定。
import {normalizeSpecialties,taskGuidance,taskProfile} from './prompts.mjs'

// 只是打招呼或道谢，没有别的事。
export const isGreeting = text => GREETING.test(String(text ?? '').trim());
const GREETING = /^(你好|您好|嗨|哈喽|哈啰|在吗|在么|早上好|早安|中午好|下午好|晚上好|晚安|谢谢|多谢|感谢|再见|拜拜|hi|hello|hey|yo|thanks|thank you|thx|good (morning|afternoon|evening|night)|bye)[\s!！。.,，~～?？呀啊呢哦哈]*$/i;

const CODE = /```|\b(function|class|def|import|return|const|let|var|async|await|struct|impl|fn|public|private|select|insert|update|delete)\b|=>|[{};]\s*$|代码|编程|程序|函数|算法|实现|重构|调试|报错|异常|bug|接口|\bapi\b|sql|正则|编译|脚本|python|javascript|typescript|\bjava\b|c\+\+|golang|rust|node\.?js|react|vue/im;

const COMPLEX = /架构|系统设计|分布式|高并发|并发|多线程|线程安全|死锁|竞态|内存泄漏|性能优化|微服务|重构|从零|端到端|完整(的)?(项目|系统|实现|方案)|生产(环境|级)|安全审计|编译器|解释器|数据库设计|事务|一致性|可扩展|architecture|distributed|concurren|race condition|deadlock|scalab|refactor/i;

const REASONING = /证明|推导|推理|数学|方程|概率|统计|逻辑|计算|求解|最优|复杂度|权衡|利弊|优缺点|对比分析|深入分析|为什么|原因分析|策略|prove|derive|reason|probability|optimi[sz]e|trade-?off/i;

const MEDIUM = /解释|说明|总结|摘要|概括|翻译|写一|撰写|改写|润色|介绍|列出|建议|如何|怎么|怎样|步骤|区别|比较|explain|summari[sz]e|translate|rewrite|describe|how to|compare/i;

const MIN_QUALITY = [0, 0.3, 0.5, 0.7, 0.85];
const MAX_TOKENS = [256, 768, 1536, 3072, 6144];
const NEED_REASONING = [false, false, false, true, true];

const LEVEL_PROMPT = [
  '简短友好地回应，一两句即可。',
  '直接给出准确答案，简洁明了。',
  '条理清晰，必要时分点，控制篇幅。',
  '核对关键约束后给出结论和必要依据；涉及代码时说明适用条件与验证结果。',
  '围绕需求与约束完成任务；交付可验证的结果，说明关键取舍、边界与尚未验证的部分。不要用冗长思考过程代替交付。',
];

const clamp01 = (x) => {
  const n = Number(x);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
};

/** 文本 → 等级 0..4，并返回命中的信号。 */
export function classify(text) {
  const t = String(text ?? '').trim();
  const len = t.length;
  const signals = {
    greeting: GREETING.test(t),
    code: CODE.test(t),
    complex: COMPLEX.test(t),
    reasoning: REASONING.test(t),
    medium: MEDIUM.test(t),
    codeBlocks: (t.match(/```/g) || []).length >> 1,
    len,
  };
  let level;
  if (len === 0 || signals.greeting) level = 0;
  else if (signals.code) {
    level = signals.complex || signals.codeBlocks >= 2 || len > 800 ? 4 : 3;
  } else if (signals.complex || signals.reasoning) {
    level = (signals.complex && signals.reasoning) || len > 1200 ? 4 : 3;
  } else if (signals.medium || len > 80) level = len > 2000 ? 3 : 2;
  else level = 1;
  return { level, signals };
}

function normalize(models) {
  if (!Array.isArray(models)) return [];
  const out = [];
  for (const m of models) {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !m.id) continue;
    out.push({
      id: m.id,
      tools: !!m.tools,
      vision: !!m.vision,
      reasoning: !!m.reasoning,
      specialties: normalizeSpecialties(m.specialties),
      cost: clamp01(m.cost),
      quality: clamp01(m.quality),
    });
  }
  return out;
}

// 文本平台用不到 tools/vision：同等条件下优先不带这些能力的模型（通常更省）。
const extras = (m) => (m.tools ? 1 : 0) + (m.vision ? 1 : 0);
// ranks（可选）：调用方按“最近使用次数/时间”给出的同类候选优先顺序；只在质量、成本、能力全打平时起作用，
// 不会让较差的模型越过更合适的模型。
const rankOf = (m, ranks) => (ranks && ranks.has(m.id) ? ranks.get(m.id) : Number.MAX_SAFE_INTEGER);
const fit=(m,domains)=>domains.filter(n=>m.specialties.includes(n)).length;
const byCheap = (a, b, ranks,domains) => a.cost - b.cost || b.quality - a.quality || fit(b,domains)-fit(a,domains) || extras(a) - extras(b) || rankOf(a, ranks) - rankOf(b, ranks) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byBest = (a, b, ranks,domains) => b.quality - a.quality || fit(b,domains)-fit(a,domains) || a.cost - b.cost || extras(a) - extras(b) || rankOf(a, ranks) - rankOf(b, ranks) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function pick(level, list, ranks,domains) {
  if (list.length === 0) return { model: null, why: '无可用模型' };
  const minQ = MIN_QUALITY[level];
  const needR = NEED_REASONING[level];
  const ok = list.filter((m) => m.quality >= minQ && (!needR || m.reasoning));
  if (ok.length) {
    // 复杂任务（L3+）选质量最高；简单任务选达标中最便宜。
    const m = [...ok].sort((a, b) => (level >= 3 ? byBest(a, b, ranks,domains) : byCheap(a, b, ranks,domains)))[0];
    return { model: m, why: level >= 3 ? `质量优先(≥${minQ}${needR ? '+推理' : ''})` : `成本优先(质量≥${minQ})` };
  }
  // 放宽：无达标模型时退回质量最高者。
  const m = [...list].sort((a, b) => byBest(a, b, ranks,domains))[0];
  return { model: m, why: `无模型满足质量≥${minQ}${needR ? '+推理' : ''}，回退到最高质量` };
}

function buildSystem(level, model, signals, text) {
  const parts = ['你是协助用户完成任务的个人助手。回应语言跟随用户。', LEVEL_PROMPT[level]];
  if (model) {
    if (model.quality < MIN_QUALITY[level]) parts.push('不确定处请明确说明，勿编造。');
  }
  if (signals.code && level >= 3) parts.push('代码用 Markdown 代码块并标注语言。');
  if(level>0){const focus=taskGuidance(text,model??{});if(focus)parts.push(focus)}
  return parts.join('');
}

/**
 * @param {string} text 用户输入
 * @param {{id:string,tools?:boolean,vision?:boolean,reasoning?:boolean,cost:number,quality:number}[]} models
 * @returns {{level:number, model:string|null, maxTokens:number, reason:string, system:string}}
 */
export function route(text, models, options = {}) {
  const { level, signals } = classify(text);
  const list = normalize(models);
  const prefer = Array.isArray(options?.prefer) ? options.prefer : null;
  const ranks = prefer
    ? new Map(prefer.filter((id) => typeof id === 'string').map((id, i) => [id, i]))
    : null;
  const { model, why } = pick(level, list, ranks,taskProfile(text).domains);
  const tags = [];
  if (signals.greeting) tags.push('问候');
  if (signals.code) tags.push('代码');
  if (signals.complex) tags.push('复杂');
  if (signals.reasoning) tags.push('推理');
  if (signals.medium) tags.push('说明类');
  const reason = `L${level}${tags.length ? `[${tags.join('/')}]` : ''}；${why}${model ? `→${model.id}` : ''}`;
  return {
    level,
    model: model ? model.id : null,
    maxTokens: MAX_TOKENS[level],
    reason,
    system: buildSystem(level, model, signals, text),
  };
}

export default route;
