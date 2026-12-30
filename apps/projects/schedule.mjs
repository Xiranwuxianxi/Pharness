// 本地定时调度引擎：解析时间表文本并计算下一次触发时间。
// 零第三方依赖，仅使用 Node 24 内置的 Intl（ICU 时区数据）。
//
// 支持的时间表（关键字与单位不区分大小写，首尾及词间空白会被归一化）：
//   every <n><m|h|d>   固定间隔，n 为不带前导零的正整数，范围 1 分钟 ~ 30 天
//   daily HH:MM        每天指定本地时间（24 小时制，两位数）
//   weekdays HH:MM     周一至周五指定本地时间
//   weekly <days> HH:MM  按周几重复，days 为逗号分隔的英文缩写
//                      （mon,tue,wed,thu,fri,sat,sun，不区分大小写，去重后按
//                      周一至周日排序），例如 weekly mon,thu 09:00
//   once <ISO 时间>    一次性，形如 2026-03-08T09:00、2026-03-08T09:00:00Z、
//                      2026-03-08T09:00:00.000+08:00；日期与时间之间必须用 T
//
// 解析结果是冻结的普通对象，形状稳定：
//   { type: 'every', value, unit: 'm'|'h'|'d', intervalMs, text[, anchor] }
//   { type: 'daily', hour, minute, text }
//   { type: 'weekdays', hour, minute, text }
//   { type: 'weekly', days, hour, minute, text }
//     days 是冻结的数组，0=周日…6=周六，按周一至周日的顺序排列
//   { type: 'once', at, text }
// text 是规范化文本，parseSchedule(s.text) 会得到等价对象（anchor 除外）。
//
// 时区与夏令时（DST）语义，以及已知限制：
// - 日历类规则（daily/weekdays/weekly）按 nextRun 传入的 IANA 时区（缺省为系统时区）的
//   墙上时间计算；周末判断看该时区的本地日期，而不是 UTC 日期。
// - 本地时间不存在（春季拨快的空档，例如纽约 02:30）：按空档长度顺延，
//   即使用切换前的 UTC 偏移换算（纽约 02:30 → 当天 03:30 EDT），与 Temporal
//   的 'compatible' 消歧规则一致。
// - 本地时间出现两次（秋季拨慢的重叠，例如纽约 01:30）：只在第一次出现时触发一次，
//   当天不会因重复的那一小时再触发。
// - 换算只在目标时间前后各 24 小时处采样 UTC 偏移，假设 48 小时内最多发生一次
//   偏移变化；整天被跳过之类的极端历史切换（如 Pacific/Apia 2011-12-30）会落到
//   一个确定的时间，但不保证符合直觉。
// - 结果依赖当前 Node 内置的 ICU 时区数据；各地政府修改夏令时规则后，
//   未来时间的计算结果会随 Node/ICU 升级而变化。
// - every 是绝对时长间隔（毫秒累加），不受时区和夏令时影响；
//   因此 every 1d 在夏令时切换日不会保持相同的墙上时间，需要固定钟点请用 daily。
// - once 不带偏移量时按 parseSchedule 的 options.timezone（缺省系统时区）在解析时
//   一次性换算为时间戳，之后 nextRun 的 timezone 参数对 once 不再生效。
// - 所有循环都有固定上限，不会出现无限循环；时间戳只支持 1900-01-01 至
//   9999-12-31T23:59:59.999Z 范围。

const MAX_INPUT_LENGTH = 256;
const MAX_TIMEZONE_LENGTH = 64;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const MIN_INTERVAL_MS = MINUTE_MS;
export const MAX_INTERVAL_MS = 30 * DAY_MS;
export const MIN_TIME_MS = Date.UTC(1900, 0, 1, 0, 0, 0, 0);
export const MAX_TIME_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

const UNIT_MS = Object.freeze({ m: MINUTE_MS, h: HOUR_MS, d: DAY_MS });
// 日历搜索窗口：从前一天开始最多看 18 天，足以覆盖周末、每周只选一天（最多跨 7 天）与任何夏令时偏移。
const CALENDAR_SEARCH_START = -1;
const CALENDAR_SEARCH_END = 16;
const FORMATTER_CACHE_LIMIT = 64;

const SUPPORTED_HINT = '支持的格式：every <n>m|h|d、daily HH:MM、weekdays HH:MM、weekly <days> HH:MM、once <ISO 时间>';

const produced = new WeakSet();
const formatterCache = new Map();

function preview(value, max = 40) {
  const text = String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function freezeSchedule(obj) {
  const frozen = Object.freeze(obj);
  produced.add(frozen);
  return frozen;
}

function normalizeTimestamp(value, name) {
  const ms = value instanceof Date ? value.getTime() : value;
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    throw new Error(`${name} 必须是有限的毫秒时间戳数字或有效的 Date 对象`);
  }
  if (!Number.isInteger(ms)) {
    throw new Error(`${name} 必须是整数毫秒时间戳`);
  }
  if (ms < MIN_TIME_MS || ms > MAX_TIME_MS) {
    throw new Error(`${name} 超出支持的时间范围（1900-01-01 至 9999-12-31）`);
  }
  return ms;
}

// ---------------------------------------------------------------- 时区工具

function getFormatter(timeZone) {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    throw new Error(`无效的时区名称：“${preview(timeZone)}”，请使用 IANA 时区名，例如 Asia/Shanghai 或 America/New_York`);
  }
  if (formatterCache.size >= FORMATTER_CACHE_LIMIT) {
    formatterCache.delete(formatterCache.keys().next().value);
  }
  formatterCache.set(timeZone, formatter);
  return formatter;
}

function resolveTimeZone(timeZone) {
  if (timeZone === undefined || timeZone === null) {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }
  if (typeof timeZone !== 'string') {
    throw new Error('时区必须是 IANA 时区名称字符串，例如 Asia/Shanghai');
  }
  const name = timeZone.trim();
  if (!name) throw new Error('时区名称不能为空');
  if (name.length > MAX_TIMEZONE_LENGTH) throw new Error(`时区名称过长（最多 ${MAX_TIMEZONE_LENGTH} 个字符）`);
  getFormatter(name);
  return name;
}

function zonedParts(ms, timeZone) {
  const out = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  for (const part of getFormatter(timeZone).formatToParts(ms)) {
    if (part.type in out) out[part.type] = Number(part.value);
  }
  return out;
}

// 该时区在 ms 时刻相对 UTC 的偏移（毫秒，东正西负）。
function offsetAt(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const wholeSeconds = ms - (((ms % 1000) + 1000) % 1000);
  return wallAsUtc - wholeSeconds;
}

// 把某时区的墙上时间换算为 UTC 时间戳；空档与重叠的处理见文件头注释。
function wallTimeToUtc(year, month, day, hour, minute, second, millisecond, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  const before = offsetAt(guess - DAY_MS, timeZone);
  const after = offsetAt(guess + DAY_MS, timeZone);
  const offsets = before === after ? [before] : [before, after];
  let best = null;
  for (const offset of offsets) {
    const candidate = guess - offset;
    const p = zonedParts(candidate, timeZone);
    const matches = p.year === year && p.month === month && p.day === day
      && p.hour === hour && p.minute === minute && p.second === second;
    if (matches && (best === null || candidate < best)) best = candidate;
  }
  if (best !== null) return best;
  // 墙上时间落在空档里：用切换前的偏移换算，相当于顺延空档长度。
  return guess - before;
}

// ---------------------------------------------------------------- 解析

function parseEvery(arg) {
  const match = /^(\d+)([a-z]+)$/i.exec(arg);
  if (!match) {
    throw new Error(`间隔格式无效：“${preview(arg)}”，应为正整数加单位 m（分钟）/h（小时）/d（天），例如 every 15m`);
  }
  const [, digits, rawUnit] = match;
  const unit = rawUnit.toLowerCase();
  if (!Object.hasOwn(UNIT_MS, unit)) {
    throw new Error(`不支持的间隔单位：“${preview(rawUnit)}”，只能是 m、h 或 d`);
  }
  if (digits.length > 1 && digits[0] === '0') {
    throw new Error(`间隔数值不能有前导零：“${preview(digits)}”`);
  }
  const value = digits.length > 8 ? Infinity : Number(digits);
  const intervalMs = value * UNIT_MS[unit];
  if (!(value >= 1) || intervalMs < MIN_INTERVAL_MS || intervalMs > MAX_INTERVAL_MS) {
    throw new Error(`间隔超出范围：“${preview(arg)}”，必须在 1 分钟到 30 天之间`);
  }
  return freezeSchedule({ type: 'every', value, unit, intervalMs, text: `every ${value}${unit}` });
}

const WEEKDAY_NAMES = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
const WEEKDAY_INDEX = Object.freeze(Object.fromEntries(WEEKDAY_NAMES.map((name, day) => [name, day])));
const WEEKDAY_ORDER = Object.freeze([1, 2, 3, 4, 5, 6, 0]);

function parseClockParts(arg, keyword) {
  const match = /^(\d{2}):(\d{2})$/.exec(arg);
  if (!match) {
    throw new Error(`时间格式无效：“${preview(arg)}”，${keyword} 需要两位数的 24 小时制 HH:MM，例如 09:05`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    throw new Error(`时间超出范围：“${preview(arg)}”，小时应为 00-23，分钟应为 00-59`);
  }
  return { hour, minute };
}

function parseClock(arg, keyword) {
  const { hour, minute } = parseClockParts(arg, keyword);
  return freezeSchedule({ type: keyword, hour, minute, text: `${keyword} ${pad2(hour)}:${pad2(minute)}` });
}

function parseDays(arg) {
  const selected = new Set();
  for (const part of arg.split(',')) {
    if (!part) {
      throw new Error(`周几列表格式无效：“${preview(arg)}”，不能有空项或多余的逗号`);
    }
    const key = part.toLowerCase();
    if (!Object.hasOwn(WEEKDAY_INDEX, key)) {
      throw new Error(`未知的星期缩写：“${preview(part)}”，可用 mon,tue,wed,thu,fri,sat,sun`);
    }
    selected.add(WEEKDAY_INDEX[key]);
  }
  return Object.freeze(WEEKDAY_ORDER.filter((day) => selected.has(day)));
}

function parseWeekly(daysArg, clockArg) {
  const days = parseDays(daysArg);
  const { hour, minute } = parseClockParts(clockArg, 'weekly');
  const dayText = days.map((day) => WEEKDAY_NAMES[day]).join(',');
  return freezeSchedule({
    type: 'weekly', days, hour, minute,
    text: `weekly ${dayText} ${pad2(hour)}:${pad2(minute)}`,
  });
}

const ISO_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/i;

function parseOnce(arg, options) {
  const match = ISO_PATTERN.exec(arg);
  if (!match) {
    throw new Error(`一次性时间格式无效：“${preview(arg)}”，应为 ISO 时间，例如 2026-03-08T09:00 或 2026-03-08T09:00:00+08:00`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const millisecond = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0'));
  const zone = match[8];
  if (month < 1 || month > 12) throw new Error(`无效日期：“${preview(arg)}”，月份应为 01-12`);
  if (day < 1 || day > daysInMonth(year, month)) {
    throw new Error(`无效日期：“${preview(arg)}”，${year} 年 ${month} 月没有第 ${day} 天`);
  }
  if (hour > 23 || minute > 59 || second > 59) {
    throw new Error(`无效时间：“${preview(arg)}”，小时应为 00-23，分钟和秒应为 00-59`);
  }
  let at;
  if (zone === undefined) {
    const timeZone = resolveTimeZone(options.timezone);
    at = wallTimeToUtc(year, month, day, hour, minute, second, millisecond, timeZone);
  } else {
    let offsetMinutes = 0;
    if (zone.toUpperCase() !== 'Z') {
      const sign = zone[0] === '-' ? -1 : 1;
      const offsetHours = Number(zone.slice(1, 3));
      const offsetMins = Number(zone.slice(4, 6));
      if (offsetHours > 18 || offsetMins > 59 || (offsetHours === 18 && offsetMins > 0)) {
        throw new Error(`无效的时区偏移：“${preview(zone)}”，范围应在 -18:00 到 +18:00 之间`);
      }
      offsetMinutes = sign * (offsetHours * 60 + offsetMins);
    }
    at = Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - offsetMinutes * MINUTE_MS;
  }
  if (at < MIN_TIME_MS || at > MAX_TIME_MS) {
    throw new Error(`一次性时间超出支持范围：“${preview(arg)}”（1900-01-01 至 9999-12-31）`);
  }
  return freezeSchedule({ type: 'once', at, text: `once ${new Date(at).toISOString()}` });
}

function withAnchor(schedule, anchor) {
  if (schedule.type !== 'every' || anchor === undefined || anchor === null) return schedule;
  return freezeSchedule({ ...schedule, anchor: normalizeTimestamp(anchor, 'anchor') });
}

/**
 * 严格解析时间表文本。
 * @param {string} text
 * @param {{ anchor?: number|Date, createdAt?: number|Date, timezone?: string }} [options]
 *   anchor / createdAt：仅对 every 生效的计时基准（anchor 优先）；
 *   timezone：once 未写偏移量时用于换算的 IANA 时区（缺省系统时区）。
 */
export function parseSchedule(text, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('parseSchedule 的 options 必须是对象');
  }
  if (typeof text !== 'string') throw new Error('时间表必须是字符串');
  if (text.length > MAX_INPUT_LENGTH) throw new Error(`时间表过长（最多 ${MAX_INPUT_LENGTH} 个字符）`);
  const trimmed = text.trim();
  if (!trimmed) throw new Error('时间表不能为空');
  const tokens = trimmed.split(/\s+/);
  const keyword = tokens[0].toLowerCase();
  if (keyword === 'weekly') {
    if (tokens.length !== 3) {
      throw new Error(`无法识别的时间表：“${preview(trimmed)}”。weekly 应为 weekly <days> HH:MM，例如 weekly mon,thu 09:00`);
    }
  } else if (tokens.length !== 2) {
    throw new Error(`无法识别的时间表：“${preview(trimmed)}”。${SUPPORTED_HINT}`);
  }
  const arg = tokens[1];
  let schedule;
  switch (keyword) {
    case 'every':
      schedule = parseEvery(arg);
      break;
    case 'daily':
    case 'weekdays':
      schedule = parseClock(arg, keyword);
      break;
    case 'weekly':
      schedule = parseWeekly(arg, tokens[2]);
      break;
    case 'once':
      schedule = parseOnce(arg, options);
      break;
    default:
      throw new Error(`未知的时间表类型：“${preview(tokens[0])}”。${SUPPORTED_HINT}`);
  }
  return withAnchor(schedule, options.anchor ?? options.createdAt);
}

// 接受字符串、parseSchedule 结果或字段等价的手写对象，返回经过校验的规范对象。
function normalizeSchedule(input) {
  if (typeof input === 'string') return parseSchedule(input);
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('时间表必须是字符串或 parseSchedule 返回的对象');
  }
  if (produced.has(input)) return input;
  const anchor = input.anchor ?? input.createdAt;
  switch (input.type) {
    case 'every': {
      if (!Number.isSafeInteger(input.value) || typeof input.unit !== 'string') {
        throw new Error('every 时间表需要整数 value 与单位 unit（m/h/d）');
      }
      const schedule = parseEvery(`${input.value}${input.unit}`);
      if (input.intervalMs !== undefined && input.intervalMs !== schedule.intervalMs) {
        throw new Error('every 时间表的 intervalMs 与 value/unit 不一致');
      }
      return withAnchor(schedule, anchor);
    }
    case 'daily':
    case 'weekdays': {
      const { hour, minute } = input;
      if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        throw new Error(`${input.type} 时间表需要 0-23 的整数 hour 与 0-59 的整数 minute`);
      }
      return parseClock(`${pad2(hour)}:${pad2(minute)}`, input.type);
    }
    case 'weekly': {
      if (!Array.isArray(input.days) || input.days.length === 0) {
        throw new Error('weekly 时间表需要非空的 days 数组，元素为 0-6 的整数（0=周日…6=周六）');
      }
      const selected = new Set();
      for (const day of input.days) {
        if (!Number.isInteger(day) || day < 0 || day > 6) {
          throw new Error('weekly 时间表的 days 必须由 0-6 的整数组成（0=周日…6=周六）');
        }
        selected.add(day);
      }
      const { hour, minute } = input;
      if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        throw new Error('weekly 时间表需要 0-23 的整数 hour 与 0-59 的整数 minute');
      }
      const dayText = WEEKDAY_ORDER.filter((day) => selected.has(day))
        .map((day) => WEEKDAY_NAMES[day]).join(',');
      return parseWeekly(dayText, `${pad2(hour)}:${pad2(minute)}`);
    }
    case 'once': {
      const at = normalizeTimestamp(input.at, 'once 时间表的 at');
      return freezeSchedule({ type: 'once', at, text: `once ${new Date(at).toISOString()}` });
    }
    default:
      throw new Error(`未知的时间表类型：“${preview(input.type)}”`);
  }
}

// ---------------------------------------------------------------- 计算下一次触发

function nextEvery(schedule, afterMs, anchorOverride) {
  const anchorSource = anchorOverride ?? schedule.anchor;
  const anchor = anchorSource === undefined || anchorSource === null
    ? afterMs
    : normalizeTimestamp(anchorSource, 'anchor');
  const interval = schedule.intervalMs;
  // 触发序列为 anchor + k * interval（k >= 1）：anchor 本身是计时起点而不是一次触发。
  let next;
  if (afterMs < anchor + interval) {
    next = anchor + interval;
  } else {
    next = anchor + (Math.floor((afterMs - anchor) / interval) + 1) * interval;
  }
  if (next > MAX_TIME_MS) throw new Error('下一次触发时间超出支持范围（9999-12-31 之后）');
  return next;
}

function nextCalendar(schedule, afterMs, timeZone) {
  const local = zonedParts(afterMs, timeZone);
  for (let k = CALENDAR_SEARCH_START; k <= CALENDAR_SEARCH_END; k += 1) {
    const date = new Date(Date.UTC(local.year, local.month - 1, local.day + k));
    const weekday = date.getUTCDay();
    if (schedule.type === 'weekdays' && (weekday === 0 || weekday === 6)) continue;
    if (schedule.type === 'weekly' && !schedule.days.includes(weekday)) continue;
    const candidate = wallTimeToUtc(
      date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(),
      schedule.hour, schedule.minute, 0, 0, timeZone,
    );
    if (candidate > afterMs) {
      if (candidate > MAX_TIME_MS) throw new Error('下一次触发时间超出支持范围（9999-12-31 之后）');
      return candidate;
    }
  }
  throw new Error('无法在合理范围内找到下一次触发时间，请检查时区数据');
}

/**
 * 返回严格大于 afterMs 的下一次触发时间戳（毫秒）。
 * once 已过期时返回 null。
 * @param {string|object} schedule  原始字符串、parseSchedule 结果或等价对象
 * @param {number|Date} afterMs
 * @param {string|{ timezone?: string, anchor?: number|Date }} [timezoneOrOptions]
 *   字符串视为 IANA 时区名；对象可同时指定 timezone 与 every 的 anchor（优先于时间表自带的 anchor）。
 */
export function nextRun(schedule, afterMs, timezoneOrOptions) {
  let timezone;
  let anchor;
  if (timezoneOrOptions !== null && typeof timezoneOrOptions === 'object' && !Array.isArray(timezoneOrOptions)) {
    timezone = timezoneOrOptions.timezone;
    anchor = timezoneOrOptions.anchor;
  } else {
    timezone = timezoneOrOptions;
  }
  const normalized = normalizeSchedule(schedule);
  const after = normalizeTimestamp(afterMs, 'afterMs');
  const timeZone = resolveTimeZone(timezone);
  switch (normalized.type) {
    case 'every':
      return nextEvery(normalized, after, anchor);
    case 'daily':
    case 'weekdays':
    case 'weekly':
      return nextCalendar(normalized, after, timeZone);
    case 'once':
      return normalized.at > after ? normalized.at : null;
    default:
      throw new Error(`未知的时间表类型：“${preview(normalized.type)}”`);
  }
}

// ---------------------------------------------------------------- 描述

const UNIT_LABELS = Object.freeze({
  zh: Object.freeze({ m: '分钟', h: '小时', d: '天' }),
  en: Object.freeze({ m: 'minute', h: 'hour', d: 'day' }),
});

const WEEKDAY_LABELS = Object.freeze({
  zh: Object.freeze(['周日', '周一', '周二', '周三', '周四', '周五', '周六']),
  en: Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']),
});

function resolveLang(lang) {
  if (lang === undefined || lang === null) return 'zh';
  if (typeof lang !== 'string') throw new Error('语言参数必须是字符串，例如 zh 或 en');
  const value = lang.trim().toLowerCase();
  if (value === 'zh' || value.startsWith('zh-')) return 'zh';
  if (value === 'en' || value.startsWith('en-')) return 'en';
  throw new Error(`不支持的语言：“${preview(lang)}”，只支持 zh 或 en`);
}

/**
 * 生成简短描述。daily/weekdays/weekly 的钟点为 nextRun 所用时区的本地时间；once 以 UTC ISO 表示。
 * @param {string|object} schedule
 * @param {'zh'|'en'|string} [lang='zh']
 */
export function describeSchedule(schedule, lang) {
  const normalized = normalizeSchedule(schedule);
  const language = resolveLang(lang);
  const zh = language === 'zh';
  switch (normalized.type) {
    case 'every': {
      const label = UNIT_LABELS[language][normalized.unit];
      if (zh) return `每 ${normalized.value} ${label}`;
      return `Every ${normalized.value} ${label}${normalized.value === 1 ? '' : 's'}`;
    }
    case 'daily': {
      const clock = `${pad2(normalized.hour)}:${pad2(normalized.minute)}`;
      return zh ? `每天 ${clock}` : `Daily at ${clock}`;
    }
    case 'weekdays': {
      const clock = `${pad2(normalized.hour)}:${pad2(normalized.minute)}`;
      return zh ? `工作日（周一至周五）${clock}` : `Weekdays (Mon-Fri) at ${clock}`;
    }
    case 'weekly': {
      const clock = `${pad2(normalized.hour)}:${pad2(normalized.minute)}`;
      const labels = WEEKDAY_LABELS[language];
      const names = normalized.days.map((day) => labels[day]);
      return zh ? `每${names.join('、')} ${clock}` : `Every ${names.join(', ')} at ${clock}`;
    }
    case 'once': {
      const iso = new Date(normalized.at).toISOString();
      return zh ? `一次性：${iso}` : `Once at ${iso}`;
    }
    default:
      throw new Error(`未知的时间表类型：“${preview(normalized.type)}”`);
  }
}
