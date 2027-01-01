// 判断用户是否在说 Pharness / 伙伴，避免给模型多塞说明

const MAX = 4000;
const DEFAULT = 'aevra';

// 题目点名的常见词，避免被当成 Aevra 的拼写误差
const COMMON = new Set([
  'avery', 'extra', 'opera', 'aura', 'camera', 'average', 'era',
  'area', 'arena', 'aware', 'aural', 'every', 'ether',
]);

// harness 是 pharness 去掉首字母，写代码时极常见
const PHAR_BLOCK = new Set(['harness', 'harnesses', 'harnessed', 'fairness']);

function asText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.length > MAX ? v.slice(0, MAX) : v;
  try {
    const s = String(v);
    return s.length > MAX ? s.slice(0, MAX) : s;
  } catch {
    return '';
  }
}

function chars(s) {
  return Array.from(s);
}

function hasCjk(s) {
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c >= 0x4e00 && c <= 0x9fff) return true;
  }
  return false;
}

// 只判断编辑距离是否 ≤1（换/增/删/相邻对调）
function within1(a, b) {
  if (a === b) return true;
  const A = chars(a);
  const B = chars(b);
  const la = A.length;
  const lb = B.length;
  if (Math.abs(la - lb) > 1) return false;
  if (la === lb) {
    let i = 0;
    while (i < la && A[i] === B[i]) i++;
    if (i === la) return true;
    if (i + 1 < la && A[i] === B[i + 1] && A[i + 1] === B[i]) {
      let j = i + 2;
      while (j < la && A[j] === B[j]) j++;
      return j === la;
    }
    let j = i + 1;
    while (j < la && A[j] === B[j]) j++;
    return j === la;
  }
  const S = la < lb ? A : B;
  const L = la < lb ? B : A;
  let i = 0;
  let j = 0;
  let skip = 0;
  while (i < S.length && j < L.length) {
    if (S[i] === L[j]) {
      i++;
      j++;
    } else {
      if (skip) return false;
      skip = 1;
      j++;
    }
  }
  return true;
}

function latinTokens(s) {
  const out = [];
  const low = s.toLowerCase();
  let cur = '';
  for (let i = 0; i < low.length; i++) {
    const c = low.charCodeAt(i);
    if (c >= 97 && c <= 122) cur += low[i];
    else if (cur) {
      out.push(cur);
      cur = '';
    }
  }
  if (cur) out.push(cur);
  return out;
}

function latinNameHit(tokens, target) {
  const t = target.toLowerCase();
  if (!t) return false;
  const fuzzy = chars(t).length >= 5 && !hasCjk(t);
  for (const tok of tokens) {
    if (tok === t) return true;
    if (!fuzzy) continue;
    if (COMMON.has(tok) && tok !== t) continue;
    if (within1(tok, t)) return true;
  }
  return false;
}

function nameHit(text, rawName) {
  const tokens = latinTokens(text);
  if (latinNameHit(tokens, DEFAULT)) return true;

  let name = asText(rawName).trim();
  if (!name) name = 'Aevra';
  const lower = name.toLowerCase();
  if (lower === DEFAULT) return false;

  if (chars(name).length <= 1) return false;

  if (hasCjk(name)) return text.toLowerCase().includes(lower);

  if (/^[a-z]+$/i.test(name)) return latinNameHit(tokens, lower);

  if (text.toLowerCase().includes(lower)) return true;
  const parts = lower.match(/[a-z]+/g) || [];
  for (const p of parts) {
    if (latinNameHit(tokens, p)) return true;
  }
  return false;
}

function mentionsPharness(text) {
  for (const tok of latinTokens(text)) {
    if (tok === 'pharness') return true;
    if (PHAR_BLOCK.has(tok)) continue;
    if (tok.length >= 7 && tok.length <= 9 && within1(tok, 'pharness')) return true;
  }
  return false;
}

function configBoundary(s, i, len) {
  if (i > 0) {
    const p = s.charCodeAt(i - 1);
    // 路径中的 /config 不是斜杠命令
    if ((p >= 48 && p <= 57) || (p >= 65 && p <= 90) || (p >= 97 && p <= 122)
      || p === 95 || p === 46 || p === 47 || p === 45) return false;
  }
  const after = i + len;
  if (after < s.length) {
    const n = s.charCodeAt(after);
    if ((n >= 48 && n <= 57) || (n >= 65 && n <= 90) || (n >= 97 && n <= 122) || n === 95) return false;
  }
  return true;
}

function hasConfigCmd(text) {
  const low = text.toLowerCase();
  for (const key of ['/config', '／config']) {
    let from = 0;
    while (from < low.length) {
      const i = low.indexOf(key, from);
      if (i < 0) break;
      if (configBoundary(text, i, key.length)) return true;
      from = i + 1;
    }
  }
  return false;
}

function hasAny(s, words) {
  for (const w of words) if (s.includes(w)) return true;
  return false;
}

function looseHit(text) {
  const s = text.toLowerCase();
  const thisApp = hasAny(s, ['这个软件', '这个应用', '这款软件', '这款应用', '本软件', '本应用', '咱们软件', '咱们的软件']);
  const settings = hasAny(s, ['设置', '设定', '选项', '偏好', 'setting']);
  if (thisApp && settings) return true;
  if ((s.includes('this app') || s.includes('the app') || s.includes('this software')) && settings) return true;

  const feat = hasAny(s, [
    '界面语言', '侧栏', '沙箱', '全托管', '联网搜索',
    'sidebar', 'sandbox', 'web search', 'ui language', 'interface language',
  ]);
  const hints = hasAny(s, ['下一步建议', '接下来的建议', '建议按钮', '答完的建议', '回答下面的建议', 'next-step suggestion', 'suggestions under', 'suggested next']);
  if (hints && hasAny(s, ['开', '关', '去掉', '不要', '别', '不想', 'turn', 'hide', 'show', 'stop', 'enable', 'disable'])) return true;
  const verb = hasAny(s, [
    '打开', '开启', '关闭', '关掉', '关上', '开了', '关了', '开一下', '关一下',
    '换成', '改成', '切换', '调大', '调小', '调成', '调到', '调整', '启用', '禁用',
    'enable', 'disable', 'turn on', 'turn off', 'switch', 'change', 'toggle',
  ]);
  if (feat && verb) return true;

  // 登录等业务页是用户自己的界面
  const bizUi = hasAny(s, ['登录', '注册', '首页', '支付', '商品', '订单', 'login', 'signup', 'checkout']);
  if (!bizUi && s.includes('界面') && hasAny(s, ['换成', '改成', '切换'])
    && hasAny(s, ['英文', '中文', '英语', '汉语', 'english', 'chinese'])) return true;
  if (!bizUi && (s.includes('switch the app') || s.includes('change the app') || s.includes('set the app'))
    && hasAny(s, ['english', 'chinese'])) return true;
  return false;
}

// “流光溢彩”这类成语不算；转速、glow 在写代码或修机器时也常见，要整句就是在调它才算。
function glowHit(s, loose) {
  const bare = s.replace(/流光溢彩|溢彩流光|似水流光|流光似水|流光易逝|流光飞舞|浮翠流光/g, '');
  if (bare.includes('流光') && !/文案|诗|作文|成语|歌词|意思/.test(bare)) return true;
  if (!loose) return false;
  const t = s.trim().replace(/[。.!！?？~～]+$/, '');
  return /^(?:请|帮我|你|能不能|可以|把|将|\s)*(?:加速|加快|提高|降低|放慢|调快|调慢|关掉|打开)?(?:一下)?\s*(?:转速|glow|光圈)\s*(?:再|太)?(?:加速|加快|调快|调慢|放慢|调高|调低|快|慢|关掉|关了|打开)?(?:一?点|一些|了)?儿?(?:吧|啊)?$/i.test(t)
    || /^(?:please |can you |could you )*(?:make|turn|set|speed up|slow down) (?:the |your )?glow(?: (?:a bit |a little )?(?:faster|slower|on|off))?(?: please)?$/i.test(t);
}

// 在写代码的文件夹里，要整句就是在开关它才算；“接下来的建议不要太长”不是。
function hintSwitch(s) {
  const t = s.trim().replace(/[。.!！?？~～]+$/, '').replace(/^(?:请|麻烦|帮我|你|能不能|可以|以后|把|将|\s)+/, '').replace(/(?:吧|啊|了|吗|谢谢|，|,|\s)+$/, '');
  const what = '(?:(?:回答|答完)(?:下面|后面|后)?的?)?(?:下一步(?:的)?建议|接下来的建议)';
  const act = '(?:给我)?(?:关掉|关闭|关上|关|打开|开启|开|去掉|(?:不要|别)(?:再)?(?:给我|给|显示|出)?|不想(?:要|看)(?:到)?|不用(?:给|显示)?)(?:一下)?';
  return new RegExp(`^(?:${act}(?:这个|那个|\\s)*${what}|${what}(?:都|也|\\s)*${act})$`).test(t)
    || /^(?:please |can you |could you )*(?:turn (?:on|off)|hide|show|stop|enable|disable) (?:the |showing (?:the )?)?(?:next[- ]step suggestions?|suggested next steps?|suggestions under (?:the |your )?(?:answers?|replies|reply))(?: (?:on|off))?(?: please)?$/i.test(t);
}

export function looksLikeApp(text, name = 'Aevra', opts = {}) {
  try {
    const s = asText(text);
    if (!s.trim()) return false;
    const loose = !!(opts && typeof opts === 'object' && opts.loose);
    if (mentionsPharness(s) || glowHit(s, loose) || hasConfigCmd(s) || nameHit(s, name)) return true;
    if (hintSwitch(s) || loose && looseHit(s)) return true;
    return false;
  } catch {
    return false;
  }
}

const LEVELS = ['min', 'slow', 'normal', 'fast', 'max'];
/**
 * 整句就是在调伙伴那圈流光时，给出要设成的档位；不是就返回空串。
 * 只说“速度”要叫到名字或正在和伙伴说话（self）才算；带了别的对象（风扇、视频……）不算。
 */
export function glowWanted(text, name = 'Aevra', { self = false, now = 'normal' } = {}) {
  let s = stripFollow(asText(text)).toLowerCase();
  if (!s || chars(s).length > 40) return '';
  let named = self;
  for (const n of [asText(name).trim().toLowerCase(), DEFAULT]) {
    if (chars(n).length < 2) continue;
    // 名字要独立出现：aa 不能从 aaa 里认出来。
    const at = s.search(new RegExp('(?<![a-z0-9])' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9])'));
    if (at >= 0) { s = s.slice(0, at) + ' ' + s.slice(at + n.length); named = true; }
  }
  s = s.replace(/[\s，,、。.!！~～]+/g, '').replace(/^(?:请|麻烦|帮我|给我|你|能不能|能|可以|把|将|的)+/, '').replace(/(?:吧|啊|呀|了|哦|吗|谢谢)+$/, '');
  s = s.replace(/^(关掉|关闭|关|停掉|恢复)((?:流光|光圈|转速))$/, '$2$1');
  const m = /^(流光|光圈|转速|速度|glow)(?:的)?(?:转?速度?)?(.*)$/.exec(s), spin = m ? null : /^转(?:得|的)?(.+)$/.exec(s);
  if (!m && !spin) return '';
  if (!named && m?.[1] !== '流光') return '';
  const how = (m ? m[2] : spin[1]).replace(/^(?:给我|再|调|开|设|改|变|加|转|弄|搞|放|拉|到|成|为|得|的|太|更|一下)+/, '').replace(/(?:一?点|一些|些|儿|档|一下|的)+$/, '');
  if (!how) return '';
  if (/^(?:最大|最快|最高|极快|拉满|满|飞快|max)$/.test(how)) return 'max';
  if (/^(?:最小|最慢|最低|极慢|min)$/.test(how)) return 'min';
  if (/^(?:恢复)?(?:正常|默认|中等|适中|原样|normal)?$/.test(how)) return 'normal';
  if (/^(?:关|关掉|关闭|停|停掉|off)$/.test(how)) return 'off';
  const i = now === 'off' ? 0 : Math.max(0, LEVELS.indexOf(now));
  // “太快”是嫌快，要往下调。
  const over = /太(?:快|慢)/.exec(s)?.[0];
  if (/^(?:快|大|高|速)$/.test(how)) return LEVELS[Math.min(4, Math.max(0, i + (over === '太快' ? -1 : 1)))];
  if (/^(?:慢|小|低)$/.test(how)) return LEVELS[Math.min(4, Math.max(0, i + (over === '太慢' ? 1 : -1)))];
  return '';
}

function stripFollow(s) {
  return s.trim().replace(/^[\s"'“”‘’]+|[\s"'“”‘’。.!！?？,，;；:：]+$/g, '');
}

function wordCount(s) {
  const m = s.trim().match(/[A-Za-z0-9']+/g);
  return m ? m.length : 0;
}

const FOLLOW_ZH = [
  /^(再)?(快|慢|大|小|高|低|亮|暗|响|轻)(一)?点(儿|吧|啊)?$/,
  /^(快|慢)点(儿|吧|啊)?$/,
  /^还是太(快|慢|大|小|高|低|亮|暗)了?$/,
  /^(关掉|关闭|关上|打开|开启|开开)(它|这个|那个)?(吧|啊)?$/,
  /^(改回来|还原|恢复原样|取消)(吧|啊)?$/,
  /^不对[，, ]*再调(一下|整|整一下)?$/,
  /^再调(一下|整|整一下|吧)?$/,
  /^(再来一次|重来|再试一次)$/,
];

const FOLLOW_EN = [
  /^(a bit |a little |bit )?(faster|slower)$/i,
  /^(still )?too (fast|slow)$/i,
  /^turn it (on|off)$/i,
  /^undo( that| it)?$/i,
  /^(change|put|turn) it back$/i,
  /^a bit (more|less)$/i,
  /^(try again|do it again)$/i,
];

export function followsUp(text) {
  try {
    const s = stripFollow(asText(text));
    if (!s) return false;
    if (hasCjk(s)) {
      if (chars(s.replace(/\s+/g, '')).length > 20) return false;
    } else if (wordCount(s) > 8) {
      return false;
    }
    // 带了具体对象就不是无主语接续
    if (hasAny(s.toLowerCase(), [
      '数据库', '连接', '文件', '窗口', '页面', '项目', '代码', '服务', '端口',
      '沙箱', '侧栏', '搜索', '相机', '登录', 'database', 'connection', 'file',
      'window', 'page', 'project', 'server', 'sandbox', 'sidebar',
    ])) return false;
    for (const re of FOLLOW_ZH) if (re.test(s)) return true;
    for (const re of FOLLOW_EN) if (re.test(s)) return true;
    return false;
  } catch {
    return false;
  }
}
