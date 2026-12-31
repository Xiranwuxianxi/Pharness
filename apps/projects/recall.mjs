const BACK_ZH = /上(?:一次|一回|一轮|次|回)|昨天|昨晚|前(?:几天|些天|两天|天|几日|阵子|段时间)|(?:刚才|刚刚)(?:(?:我|你|我们|咱们)?(?:跟|对|和)?(?:我|你)?(?:说|讲|提|聊|谈)(?:的|过|到)?|的(?!是))|(?:还)?记得(?!\s*[要去按把别])|我(?:之前)?(?:跟|对|和)你(?:说|提|讲)过|(?:^|(?<=[，。！？；、,.!?;:\n我你他她和跟按照像]|我们|你们|参考|关于|继续|接着|沿用|还是|这是|回到))[ \t]*之前/gu;
const BACK_EN = /\b(?:last (?:time|week|night)|yesterday|(?:a few|a couple of) days ago|previously|(?:as )?(?:i|you|we) (?:already )?(?:said|mentioned|discussed|talked about) (?:before|earlier)|as (?:i|you|we) (?:said|mentioned|discussed)|(?:said|mentioned|told you|discussed|talked about|decided?|agreed|asked|wrote|chose|picked|planned|happened|did)\b[^.?!\n]{0,40}?\bearlier(?!\s+(?:than|train|flight|bus)\b)|earlier (?:conversation|chat|discussion|message|decision|plan|idea|version|answer)s?|remember(?!\s+(?:(?:not|always|also)\s+)?to\b))\b/g;
const FILLER_ZH = /帮(?:我|忙)|麻烦(?:你|您)?|请问|请你|一下子?|一点儿?|一些|一个|这个|那个|这些|那些|这件|那件|什么|怎么|怎样|如何|是否|多少|是不是|有没有|好不好|能不能|可不可以|都可以|可以|能否|需要|想要|想问|想知道|为什么|能帮|能给|给我|给你|看看|之前|继续|接着|关于|提到|提过|说过|说的|讲过|讲的|聊过|聊的|事情|事儿|东西|没问题|问题|文件|代码|谢谢|你好|您好|嗨|在吗|在不在|早上好|晚上好|辛苦了|不好意思|没事|好的|好哇|行吧|没关系|知道了|明白了|我觉得|你觉得|我想|我说|我们|你们|[上中下这本每]周|周末|(?:星期|礼拜|周)[一二三四五六日天]/gu;
const FILLER_EN = new Set(('a an the i me my mine you your yours he him his she her hers it its we us our ours they them their theirs this that these those which what who whose when where why how and or but if so as at by in of on to from for with about into out up down over under after before again am is are was were be been being have has had do does did done can could would should shall will may might must not no yes dont doesnt didnt isnt arent wasnt werent havent hasnt hadnt cant couldnt wouldnt shouldnt wont ill youll well theyll ive youve weve theyve im youre hes shes were theyre okay ok sure please help just some any all very really more most much many also only now then there here hi hello hey thanks thank quick thing things stuff something anything nothing one two get got give make made take tell say said show look see use used want need know think like good great nice lets let keep continue next ago file files code following regarding remember anyway welcome yeah yep nope context question questions etc').split(' '));
const COMMON = new Set(('report reports plan plans project projects test tests update updates check review write read fix change open close add remove send sent find search work working new old time day today tomorrow morning night week month year people person team meeting document documents issue list data result results version name text problem information book email message order food dinner lunch price 提交 测试 检查 更新 修改 调整 确认 时间 今天 明天 现在 最近 时候 处理 解决 项目 方案 计划 文档 文件 代码 内容 结果 数据 消息 需求 版本 工作 安排 会议 开始 完成 发送 打开 关闭 查看 下载 上传 记录 整理 准备 价格 说明 邮件 方式 情况 名字 东西 推荐 选择 颜色 图片 视频 教程 报告 资料 银行 旅游 旅行 运动 晚餐 午餐 电影 朋友 效果 解释 分析 整理 理成 成表 表格 列表 列出 清单 总结 概括 比较 对比 优化 改进 改成 改写 改一 换成 换个 翻译 译成 成英 英文 中文 英语 生成 设计 制作 学习 练习 建议 办法 方法 步骤 流程 技巧 经验 思路 想法 意思 意见 原因 区别 优点 缺点 好处 作用 影响 关系 重点 要点 标题 文章 文案 段落 句子 模板 格式 风格 正式 语气 简短 简洁 简单 详细 具体 主要 重要 完整 清楚 适合 合适 最好 更好 好用 有用 好看 容易 复杂 便宜 可能 应该 已经 还是 或者 因为 所以 但是 如果 的话 而且 不过 然后 最后 目前 以后 以前 之后 时间 每天 每周 每月 今年 去年 明年 下午 上午 早上 晚上 小时 分钟 几天 几个 几种 多久 大概 一直 一起 一样 一定 一般 第一 第二 这段 段话 段代 这篇 这份 这张 这句 下面 面的 上面 里面 外面 用户 客户 公司 老板 领导 同事 团队 老师 学生 别人 大家 自己 系统 软件 网站 网页 页面 功能 程序 脚本 函数 变量 报错 错误 异常 服务 据库 接口 连接 超时 登录 按钮 上线 部署 运行 执行 安装 配置 设置 参数 性能 速度 更快 很慢 太慢 失败 成功 支持 使用 实现 添加 删除 增加 减少 提高 提升 降低 避免 注意 选一 选哪 哪个 哪些 哪里 哪种 介绍 了解 知识 基础 入门 新手 发展 未来 市场 产品 行业 管理 质量 目标 任务 进度 预算 费用 收入 成本 合同 申请 通知 回复 沟通 讨论 演讲 简历 面试 作业 考试 课程 晚饭 早饭 午饭 好吃 做法 菜谱 天气 出门 出去 睡觉 休息 身体 健康 锻炼 减肥 孩子 家里 家人 礼物 生日 手机 电脑 照片 故事 笑话 新闻 音乐 游戏 有趣 好玩 开心 压力 焦虑 主题 专业 能力 工具 平台 账号 密码 链接 地址 电话 订单 商品 店铺 广告 活动 宣传 推广').split(' '));
const MEASURE = /[一二两三四五六七八九十几半每]|^[写做改弄搞找查看用说讲问买卖给把将被让对从向在和跟与或也都就还又很太更最不没有是成为到得能会要想去来再先前里中内外多少大小新旧好坏]|[把将被让对从向在和跟与或也都就还又很太更最不没有是成为到得能会要想去来再先个份首篇封张段条套本部次种]$/u;
const TOKEN = /\p{Script=Han}+|[\p{Script=Latin}0-9]+(?:[._'-][\p{Script=Latin}0-9]+)*/gu;
const HAN = /\p{Script=Han}/u;
const PARTICLE = /[我你他她它您的了着吗呢吧啊呀哦么嘛哇呗啦哈]/u;
const LATIN = /[\p{Script=Latin}0-9]+(?:[._'-][\p{Script=Latin}0-9]+)*/gu;
const EXTENDED_LATIN = /[\p{Script=Latin}&&[^\x00-\x7f]]/v;
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789._'-";
const CODES = new Uint8Array(128);
for (let i = 0; i < ALPHABET.length; i++) CODES[ALPHABET.charCodeAt(i)] = i + 1;

function normalize(text, cap = 800) {
  return typeof text === 'string'
    ? text.slice(0, cap).normalize('NFKC').toLowerCase().replace(/’/g, "'")
    : '';
}

export function refersBack(text) {
  const value = normalize(text, 1024);
  return value.search(BACK_ZH) >= 0 || value.search(BACK_EN) >= 0;
}

function queryTerms(text) {
  const content = text.replace(BACK_ZH, ' ').replace(BACK_EN, ' ').replace(FILLER_ZH, ' ');
  const terms = new Set();
  for (const [word] of content.matchAll(TOKEN)) {
    if (!HAN.test(word)) {
      const plain = word.replace(/'/g, '');
      if (plain.length >= 2 && !FILLER_EN.has(plain)) terms.add(word);
      continue;
    }
    let previous = '';
    for (const char of word) {
      if (previous && !PARTICLE.test(previous + char)) terms.add(previous + char);
      previous = char;
    }
  }
  return { terms, content: content.trim() };
}

function read(value, key) {
  try {
    return value?.[key];
  } catch {
    return undefined;
  }
}

function option(options, key, fallback) {
  const value = read(options, key);
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function records(items) {
  try {
    if (!Array.isArray(items)) return [];
  } catch {
    return [];
  }
  const rows = [];
  const size = read(items, 'length');
  const length = Number.isInteger(size) ? Math.min(size, 2000) : 0;
  for (let index = 0; index < length; index++) {
    const item = read(items, index);
    const text = read(item, 'text');
    if (typeof text !== 'string' || !text.slice(0, 800).trim()) continue;
    const at = read(item, 'at');
    rows.push({ item, text, at: Number.isFinite(at) ? at : -Infinity });
  }
  return rows;
}

function distinct(rows, limit) {
  const seen = new Set();
  const result = [];
  for (const row of rows) {
    const value = row.value ?? normalize(row.text);
    const spaced = /^[\u3400-\u9fff0-9a-z ]+$/.test(value) && !/ {2}|[\u3400-\u9fff] [\u3400-\u9fff]/.test(value) ? value : value
      .replace(/[\s!"'(),.\-/:;?@[\]_{|}~，。！？、；：（）【】《》〈〉「」『』“”‘’…—–·]+/g, (gap, offset, text) => {
        if (gap === ' ' && text.charCodeAt(offset - 1) < 128) return gap;
        const left = text[offset - 1] ?? '';
        const right = text[offset + gap.length] ?? '';
        if (HAN.test(left) && HAN.test(right)) return '';
        if (/^[._'-]$/.test(gap) && /[a-z0-9]/.test(left) && /[a-z0-9]/.test(right)) return gap;
        return ' ';
      });
    const clean = spaced.trim().replace(/^(?:(?:请问|请你|请|帮我|麻烦你?|please\b) *)+/, '');
    const key = (clean.slice(0, -12) + clean.slice(-12)
      .replace(/(?:谢谢你?|\bthanks|\bplease|[了啦啊吧呢呀])$/, '')).trim();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(row);
    if (result.length === limit) break;
  }
  return result;
}

function newest(a, b) {
  return b.at - a.at;
}

function hanPairs(terms) {
  const chars = new Uint16Array(65536);
  let width = 1;
  for (const [term] of terms) {
    for (let i = 0; i < 2; i++) {
      const code = term.charCodeAt(i);
      if (!chars[code]) chars[code] = width++;
    }
  }
  // 只为查询里的汉字分配双字查找表。
  const pairs = new Uint16Array(width * width);
  for (const [term, id] of terms) pairs[chars[term.charCodeAt(0)] * width + chars[term.charCodeAt(1)]] = id;
  return { chars, pairs, width };
}

function wordTrie(words, ids) {
  const width = ALPHABET.length + 1;
  const length = words.reduce((total, word) => total + word.length, 2);
  const children = new Uint16Array(length * width);
  const leaves = new Uint16Array(length);
  let next = 2;
  for (const word of words) {
    if (EXTENDED_LATIN.test(word)) continue;
    let node = 1;
    for (let i = 0; i < word.length; i++) {
      const edge = node * width + CODES[word.charCodeAt(i)];
      if (!children[edge]) children[edge] = next++;
      node = children[edge];
    }
    leaves[node] = ids.get(word);
  }
  return { children, leaves, width };
}

function find(query, items, options, active) {
  const limit = option(options, 'limit', active ? 10 : 3);
  if (!limit) return [];
  const text = normalize(query, 1024).trim();
  const back = refersBack(text);
  const { terms, content } = queryTerms(text);
  const singleHan = /^\p{Script=Han}$/u.test(content) && !/[我你他她它的了着吗呢吧啊呀哦么嘛哇呗啦哈是有在给去来这那就也]/u.test(content);
  if (!terms.size && !(active && singleHan)) {
    if (!(active ? !text : back)) return [];
    return distinct(records(items).sort(newest), limit).map(row => row.item);
  }

  const rows = records(items);
  const words = [];
  const han = [];
  const astral = [];
  const ids = new Map();
  for (const term of terms) {
    const id = ids.size + 1;
    ids.set(term, id);
    if (!HAN.test(term)) words.push(term);
    else (term.length === 2 ? han : astral).push([term, id]);
  }
  const table = han.length && hanPairs(han);
  const trie = words.length && wordTrie(words, ids);
  const partial = active ? words.slice() : [];
  if (active && singleHan) partial.push(content);
  const frequency = new Uint16Array(terms.size + 1);
  const seenAt = new Uint16Array(terms.size + 1);
  const matches = new Uint16Array(rows.length * terms.size);
  const candidates = [];
  let end = 0;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const stamp = index + 1;
    const value = normalize(row.text);
    const start = end;
    const extended = trie && EXTENDED_LATIN.test(value);
    if (table) {
      const { chars, pairs, width } = table;
      let left = 0;
      for (let i = 0; i < value.length; i++) {
        const right = chars[value.charCodeAt(i)];
        const id = pairs[left * width + right];
        if (id && seenAt[id] !== stamp) {
          seenAt[id] = stamp;
          matches[end++] = id;
          frequency[id]++;
        }
        left = right;
      }
    }
    for (const [term, id] of astral) {
      if (value.includes(term)) {
        matches[end++] = id;
        frequency[id]++;
      }
    }
    if (trie && !extended) {
      const { children, leaves, width } = trie;
      for (let i = 0; i < value.length; i++) {
        let letter = CODES[value.charCodeAt(i)];
        if (!letter || letter > 36) continue;
        let node = 1;
        do {
          node = children[node * width + letter];
          letter = CODES[value.charCodeAt(++i)];
          if (letter > 36) {
            const next = CODES[value.charCodeAt(i + 1)];
            if (!next || next > 36) break;
          }
        } while (letter);
        i--;
        const id = leaves[node];
        if (!id || seenAt[id] === stamp) continue;
        seenAt[id] = stamp;
        matches[end++] = id;
        frequency[id]++;
      }
    } else if (extended) {
      LATIN.lastIndex = 0;
      for (let match; (match = LATIN.exec(value));) {
        const id = ids.get(match[0]);
        if (!id || seenAt[id] === stamp) continue;
        seenAt[id] = stamp;
        matches[end++] = id;
        frequency[id]++;
      }
    }
    if (start === end && !partial.some(term => value.includes(term))) continue;
    row.value = value;
    row.start = start;
    row.end = end;
    candidates.push(row);
  }

  const weights = new Uint8Array(terms.size + 1);
  for (const [term, id] of ids) {
    const count = frequency[id];
    const weak = COMMON.has(term) || MEASURE.test(term) || /^[0-9]+$/.test(term);
    weights[id] = weak ? 13 : rows.length < 50 || count * 8 <= rows.length ? 48 : count * 3 <= rows.length ? 26 : 16;
  }
  for (const row of candidates) {
    row.score = active && row.start === row.end ? 10 : 0;
    for (let i = row.start; i < row.end; i++) row.score += weights[matches[i]];
  }
  // 全是日常用词的重合再多也不算相关：至少要有一个有分量的词。
  const solid = row => {
    let common = 0;
    for (let i = row.start; i < row.end; i++) if (weights[matches[i]] >= 26 || weights[matches[i]] === 16 && ++common > 3) return true;
    return false;
  };
  const ranked = candidates.filter(row => active || row.score >= (back ? 26 : 46) && solid(row));
  return distinct(ranked.sort(newest), ranked.length)
    .sort((a, b) => b.score - a.score || newest(a, b)).slice(0, limit).map(row => row.item);
}

// 旧问题里没有答案：有陈述句就只带陈述句。
const ASKS = /[?？]\s*$|(?:吗|呢|什么|哪|哪里|哪儿|多少|几次|几个|来着|怎么办|如何)[啊呀呢了的]?\s*$/u;
// 双字切分会撞上半个词；候选再按真正的词复核一遍。
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const EN_COMMON = new Set(('recommend draft short polite weekend trip quick simple beginner friendly best way better easy tips tip write written email emails client clients team teams company work days weeks months monthly weekly daily minute minutes hour hours first last three four five ten learn learning start started before planning plan pack packing list guide idea ideas suggest suggestion explain compare difference between without using use convert folder run running slow fast through while still own real right every each enough around home house buy money pay cost app apps website page site code function script python sql excel ppt pdf csv english chinese language').split(' '));
function wordsOf(text) {
  const out = new Set();
  for (const { segment, isWordLike } of segmenter.segment(normalize(text).replace(BACK_ZH, ' ').replace(BACK_EN, ' ').replace(FILLER_ZH, ' '))) {
    if (!isWordLike || /^[0-9.,]+$/.test(segment)) continue;
    if (HAN.test(segment)) {
      if (segment.length > 1 && !COMMON.has(segment) && !MEASURE.test(segment)) out.add(segment);
    } else if (segment.length > 2 && !FILLER_EN.has(segment) && !COMMON.has(segment) && !EN_COMMON.has(segment)) out.add(segment.replace(/(?:'s|s)$/, ''));
  }
  return out;
}
export function relevant(query, items, options) {
  const limit = option(options, 'limit', 3);
  const found = find(query, items, { limit: 24 }, false);
  if (!found.length || !limit) return [];
  const asked = wordsOf(String(query)), back = refersBack(query);
  // 短句词少，分词也容易切错，直接用双字结果。
  const brief = queryTerms(normalize(query)).content.replace(/[^\p{L}]/gu, '').length <= 8;
  const close = !asked.size || brief ? found : found.map(item => {
    const text = normalize(item.text), own = wordsOf(item.text);
    let shared = 0;
    // 中文看原文里有没有这个词：两边分词不一定切得一样。
    for (const word of asked) if (own.has(word) || HAN.test(word) && text.includes(word)) shared++;
    return { item, shared };
  }).filter(({ shared }) => shared > 1 || shared === 1 && (back || asked.size <= 3)).sort((a, b) => b.shared - a.shared).map(x => x.item);
  const told = close.filter(item => !ASKS.test(item.text));
  return (told.length ? told : close).slice(0, limit);
}

export function search(query, items, options) {
  return find(query, items, options, true);
}

function truncate(text, max) {
  let end = 0;
  for (const char of text) {
    if (max-- === 0) return text.slice(0, end);
    end += char.length;
  }
  return text;
}

export function lines(items, options) {
  const maxChars = option(options, 'maxChars', 500);
  const max = option(options, 'max', 90);
  const rows = records(items).filter(row => Number.isFinite(row.at)).sort(newest);
  const output = [];
  let length = 0;
  for (const { item, at, text } of distinct(rows, rows.length).reverse()) {
    const date = new Date(at);
    const year = date.getUTCFullYear();
    if (!(year >= 0 && year <= 9999)) continue;
    const where = read(item, 'where');
    const label = typeof where === 'string' ? where.replace(/\s+/gu, ' ').trim() : '';
    const line = `- [${label}] ${date.toISOString().slice(0, 10)}: ${truncate(text.replace(/\s+/gu, ' ').trim(), max)}`;
    const size = line.length + Number(output.length > 0);
    if (length + size > maxChars) continue;
    length += size;
    output.push(line);
  }
  return output.join('\n');
}
