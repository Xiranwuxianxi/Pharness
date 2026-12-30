import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseSchedule,
  nextRun,
  describeSchedule,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
  MAX_TIME_MS,
} from './schedule.mjs';

const t = (iso) => {
  const ms = Date.parse(iso);
  assert.ok(Number.isFinite(ms), `测试用时间无效：${iso}`);
  return ms;
};
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('parseSchedule: every', () => {
  test('解析分钟、小时、天并给出规范化对象', () => {
    assert.deepEqual({ ...parseSchedule('every 15m') }, {
      type: 'every', value: 15, unit: 'm', intervalMs: 15 * MIN, text: 'every 15m',
    });
    assert.equal(parseSchedule('every 2h').intervalMs, 2 * HOUR);
    assert.equal(parseSchedule('every 3d').intervalMs, 3 * DAY);
  });

  test('空白与大小写归一化', () => {
    const s = parseSchedule('  EVERY \t 90M \n');
    assert.equal(s.text, 'every 90m');
    assert.equal(s.unit, 'm');
    assert.equal(parseSchedule('Every 1H').text, 'every 1h');
  });

  test('边界：1 分钟与 30 天可用，超出即报错', () => {
    assert.equal(parseSchedule('every 1m').intervalMs, MIN_INTERVAL_MS);
    assert.equal(parseSchedule('every 30d').intervalMs, MAX_INTERVAL_MS);
    assert.equal(parseSchedule('every 720h').intervalMs, MAX_INTERVAL_MS);
    assert.equal(parseSchedule('every 43200m').intervalMs, MAX_INTERVAL_MS);
    for (const bad of ['every 0m', 'every 31d', 'every 721h', 'every 43201m', 'every 99999999999999999999m']) {
      assert.throws(() => parseSchedule(bad), /超出范围/, bad);
    }
  });

  test('非法格式给出中文错误', () => {
    assert.throws(() => parseSchedule('every 1.5h'), /间隔格式无效/);
    assert.throws(() => parseSchedule('every -5m'), /间隔格式无效/);
    assert.throws(() => parseSchedule('every m'), /间隔格式无效/);
    assert.throws(() => parseSchedule('every 5'), /间隔格式无效/);
    assert.throws(() => parseSchedule('every 5w'), /不支持的间隔单位/);
    assert.throws(() => parseSchedule('every 5min'), /不支持的间隔单位/);
    assert.throws(() => parseSchedule('every 05m'), /前导零/);
    assert.throws(() => parseSchedule('every 5 m'), /无法识别/);
    assert.throws(() => parseSchedule('every'), /无法识别/);
  });

  test('anchor / createdAt 只附加到 every', () => {
    const anchor = t('2026-01-01T00:00:00Z');
    assert.equal(parseSchedule('every 5m', { anchor }).anchor, anchor);
    assert.equal(parseSchedule('every 5m', { createdAt: new Date(anchor) }).anchor, anchor);
    assert.equal(parseSchedule('every 5m', { anchor, createdAt: 1 }).anchor, anchor);
    assert.equal('anchor' in parseSchedule('daily 09:00', { anchor }), false);
    assert.throws(() => parseSchedule('every 5m', { anchor: Number.NaN }), /anchor/);
    assert.throws(() => parseSchedule('every 5m', { anchor: 1.5 }), /整数/);
    assert.throws(() => parseSchedule('every 5m', { anchor: 1e17 }), /超出支持的时间范围/);
  });
});

describe('parseSchedule: daily / weekdays', () => {
  test('解析并规范化', () => {
    assert.deepEqual({ ...parseSchedule('daily 09:05') }, { type: 'daily', hour: 9, minute: 5, text: 'daily 09:05' });
    assert.deepEqual({ ...parseSchedule('weekdays 23:59') }, { type: 'weekdays', hour: 23, minute: 59, text: 'weekdays 23:59' });
    assert.equal(parseSchedule('  DAILY   00:00  ').text, 'daily 00:00');
    assert.equal(parseSchedule('WeekDays 07:30').text, 'weekdays 07:30');
  });

  test('非法 24 小时制时间被拒绝', () => {
    for (const bad of ['daily 24:00', 'daily 23:60', 'weekdays 99:00']) {
      assert.throws(() => parseSchedule(bad), /时间超出范围/, bad);
    }
    for (const bad of ['daily 9:00', 'daily 09:5', 'daily 0900', 'daily 09-00', 'daily 9am', 'weekdays 09:00:00', 'daily -1:00']) {
      assert.throws(() => parseSchedule(bad), /时间格式无效/, bad);
    }
    assert.throws(() => parseSchedule('daily'), /无法识别/);
    assert.throws(() => parseSchedule('daily 09:00 extra'), /无法识别/);
  });
});

describe('parseSchedule: weekly', () => {
  test('解析并按周一到周日规范化顺序', () => {
    const s = parseSchedule('weekly mon,thu 09:00');
    assert.deepEqual({ ...s }, {
      type: 'weekly', days: [1, 4], hour: 9, minute: 0, text: 'weekly mon,thu 09:00',
    });
    assert.ok(Object.isFrozen(s));
    assert.ok(Object.isFrozen(s.days));
    assert.equal(parseSchedule('  WEEKLY \t Mon,THU   09:00  ').text, 'weekly mon,thu 09:00');
  });

  test('重复与乱序去重后按周一到周日排序', () => {
    const s = parseSchedule('weekly THU,mon,thu,MON 09:00');
    assert.deepEqual([...s.days], [1, 4]);
    assert.equal(s.text, 'weekly mon,thu 09:00');
    const all = parseSchedule('weekly sun,sat,fri,thu,wed,tue,mon,sun 06:30');
    assert.deepEqual([...all.days], [1, 2, 3, 4, 5, 6, 0]);
    assert.equal(all.text, 'weekly mon,tue,wed,thu,fri,sat,sun 06:30');
  });

  test('只有周日与单天', () => {
    const s = parseSchedule('weekly sun 11:00');
    assert.deepEqual([...s.days], [0]);
    assert.equal(s.text, 'weekly sun 11:00');
    assert.equal(parseSchedule('weekly wed 23:59').text, 'weekly wed 23:59');
  });

  test('非法输入被拒绝', () => {
    assert.throws(() => parseSchedule('weekly'), /无法识别/);
    assert.throws(() => parseSchedule('weekly  09:00'), /无法识别/);
    assert.throws(() => parseSchedule('weekly 09:00'), /无法识别/);
    for (const bad of ['weekly mon, 09:00', 'weekly mon,thu, 09:00', 'weekly ,mon 09:00', 'weekly mon,,thu 09:00', 'weekly , 09:00']) {
      assert.throws(() => parseSchedule(bad), /周几列表格式无效/, bad);
    }
    for (const bad of ['weekly monday 09:00', 'weekly xy 09:00', 'weekly mo 09:00', 'weekly 1 09:00']) {
      assert.throws(() => parseSchedule(bad), /未知的星期缩写/, bad);
    }
    for (const bad of ['weekly mon 24:00', 'weekly mon 23:60']) {
      assert.throws(() => parseSchedule(bad), /时间超出范围/, bad);
    }
    for (const bad of ['weekly mon 9:00', 'weekly mon 0900', 'weekly mon 9am']) {
      assert.throws(() => parseSchedule(bad), /时间格式无效/, bad);
    }
  });

  test('手写对象校验与规范化', () => {
    assert.equal(describeSchedule({ type: 'weekly', days: [4, 1, 4], hour: 9, minute: 0 }), '每周一、周四 09:00');
    assert.equal(
      nextRun({ type: 'weekly', days: [0], hour: 11, minute: 0 }, t('2026-12-25T00:00:00Z'), 'UTC'),
      t('2026-12-27T11:00:00Z'),
    );
    for (const bad of [
      { type: 'weekly', days: [], hour: 9, minute: 0 },
      { type: 'weekly', days: 'mon', hour: 9, minute: 0 },
      { type: 'weekly', days: [7], hour: 9, minute: 0 },
      { type: 'weekly', days: [1.5], hour: 9, minute: 0 },
      { type: 'weekly', days: ['1'], hour: 9, minute: 0 },
      { type: 'weekly', days: [1], hour: 24, minute: 0 },
      { type: 'weekly', days: [1], hour: 9, minute: 60 },
    ]) {
      assert.throws(() => nextRun(bad, t('2026-12-25T00:00:00Z'), 'UTC'), /weekly/, JSON.stringify(bad));
    }
  });

  test('规范文本往返且解析结果等价', () => {
    for (const text of ['weekly mon,thu 09:00', 'weekly sun 11:00', 'weekly mon,tue,wed,thu,fri,sat,sun 00:00']) {
      const s = parseSchedule(text);
      assert.equal(s.text, text);
      assert.ok(Object.isFrozen(s));
      assert.ok(Object.isFrozen(s.days));
      assert.deepEqual({ ...parseSchedule(s.text) }, { ...s });
    }
  });
});

describe('parseSchedule: once', () => {
  test('带 Z 或偏移量的 ISO 时间', () => {
    const s = parseSchedule('once 2026-03-08T09:00:00Z');
    assert.deepEqual({ ...s }, { type: 'once', at: t('2026-03-08T09:00:00Z'), text: 'once 2026-03-08T09:00:00.000Z' });
    assert.equal(parseSchedule('once 2026-03-08T09:00+08:00').at, t('2026-03-08T01:00:00Z'));
    assert.equal(parseSchedule('once 2026-03-08T09:00:30.5-05:00').at, t('2026-03-08T14:00:30.500Z'));
    assert.equal(parseSchedule('ONCE 2026-03-08t09:00z').at, t('2026-03-08T09:00:00Z'));
  });

  test('不带偏移量时按 options.timezone 换算（含夏令时空档）', () => {
    assert.equal(parseSchedule('once 2026-07-01T09:00', { timezone: 'Asia/Shanghai' }).at, t('2026-07-01T01:00:00Z'));
    assert.equal(parseSchedule('once 2026-07-01T09:00', { timezone: 'America/New_York' }).at, t('2026-07-01T13:00:00Z'));
    // 纽约 2026-03-08 02:30 不存在，顺延到 03:30 EDT。
    assert.equal(parseSchedule('once 2026-03-08T02:30', { timezone: 'America/New_York' }).at, t('2026-03-08T07:30:00Z'));
    assert.throws(() => parseSchedule('once 2026-07-01T09:00', { timezone: 'Nowhere/City' }), /无效的时区名称/);
  });

  test('闰年与无效日期', () => {
    assert.equal(parseSchedule('once 2028-02-29T00:00Z').at, t('2028-02-29T00:00:00Z'));
    assert.equal(parseSchedule('once 2000-02-29T00:00Z').at, t('2000-02-29T00:00:00Z'));
    assert.throws(() => parseSchedule('once 2027-02-29T00:00Z'), /没有第 29 天/);
    assert.throws(() => parseSchedule('once 2100-02-29T00:00Z'), /没有第 29 天/);
    assert.throws(() => parseSchedule('once 2026-04-31T00:00Z'), /没有第 31 天/);
    assert.throws(() => parseSchedule('once 2026-13-01T00:00Z'), /月份/);
    assert.throws(() => parseSchedule('once 2026-00-10T00:00Z'), /月份/);
    assert.throws(() => parseSchedule('once 2026-01-00T00:00Z'), /没有第 0 天/);
    assert.throws(() => parseSchedule('once 2026-01-01T24:00Z'), /无效时间/);
    assert.throws(() => parseSchedule('once 2026-01-01T12:00:60Z'), /无效时间/);
    assert.throws(() => parseSchedule('once 2026-01-01T12:00+19:00'), /时区偏移/);
  });

  test('格式与范围错误', () => {
    for (const bad of ['once 2026-01-01', 'once tomorrow', 'once 2026/01/01T00:00Z', 'once 26-01-01T00:00Z', 'once 2026-01-01T00:00:00.1234Z']) {
      assert.throws(() => parseSchedule(bad), /一次性时间格式无效/, bad);
    }
    assert.throws(() => parseSchedule('once 2026-01-01 09:00'), /无法识别/);
    assert.throws(() => parseSchedule('once 1899-12-31T00:00Z'), /超出支持范围/);
    assert.throws(() => parseSchedule('once 9999-12-31T23:00-05:00'), /超出支持范围/);
  });
});

describe('parseSchedule: 通用防御', () => {
  test('空值、非字符串、超长、未知类型', () => {
    assert.throws(() => parseSchedule(''), /不能为空/);
    assert.throws(() => parseSchedule('   \t\n '), /不能为空/);
    assert.throws(() => parseSchedule(undefined), /必须是字符串/);
    assert.throws(() => parseSchedule(null), /必须是字符串/);
    assert.throws(() => parseSchedule(42), /必须是字符串/);
    assert.throws(() => parseSchedule('every 5m' + ' '.repeat(300)), /过长/);
    assert.throws(() => parseSchedule('hourly 05'), /未知的时间表类型/);
    assert.throws(() => parseSchedule('cron */5'), /未知的时间表类型/);
    assert.throws(() => parseSchedule('every 5m', null), /options/);
  });

  test('解析结果冻结且 text 可回环', () => {
    for (const text of ['every 45m', 'daily 06:00', 'weekdays 18:30', 'once 2030-05-05T05:05:05.005Z']) {
      const s = parseSchedule(text);
      assert.ok(Object.isFrozen(s));
      assert.equal(s.text, text);
      assert.deepEqual({ ...parseSchedule(s.text) }, { ...s });
    }
  });
});

describe('nextRun: every', () => {
  const anchor = t('2026-01-01T00:00:00Z');
  const s = parseSchedule('every 15m', { anchor });

  test('以 anchor 为基准且严格大于 afterMs', () => {
    assert.equal(nextRun(s, anchor), anchor + 15 * MIN);
    assert.equal(nextRun(s, anchor + 15 * MIN - 1), anchor + 15 * MIN);
    assert.equal(nextRun(s, anchor + 15 * MIN), anchor + 30 * MIN);
    assert.equal(nextRun(s, anchor + 7 * DAY + 1), anchor + 7 * DAY + 15 * MIN);
  });

  test('anchor 在未来时首次触发为 anchor + 间隔', () => {
    assert.equal(nextRun(s, anchor - HOUR), anchor + 15 * MIN);
  });

  test('默认基准为 afterMs；第三个参数可显式传 anchor', () => {
    const after = t('2026-06-15T10:07:00Z');
    assert.equal(nextRun('every 1h', after), after + HOUR);
    assert.equal(nextRun('every 1h', after, { anchor: t('2026-06-15T10:00:00Z') }), t('2026-06-15T11:00:00Z'));
    // 第三个参数里的 anchor 优先于时间表自带的 anchor。
    assert.equal(nextRun(s, anchor, { anchor: anchor + MIN }), anchor + 16 * MIN);
    assert.equal(nextRun('every 1h', new Date(after)), after + HOUR);
  });

  test('every 是绝对时长，不受夏令时影响', () => {
    const hourly = parseSchedule('every 1h', { anchor: t('2026-03-08T06:00:00Z') });
    assert.equal(nextRun(hourly, t('2026-03-08T06:00:00Z'), 'America/New_York'), t('2026-03-08T07:00:00Z'));
    const daily = parseSchedule('every 1d', { anchor: t('2026-03-07T14:00:00Z') });
    assert.equal(nextRun(daily, t('2026-03-07T14:00:00Z'), 'America/New_York'), t('2026-03-08T14:00:00Z'));
  });

  test('结果超出范围时报错而不是返回无效值', () => {
    assert.throws(() => nextRun('every 30d', MAX_TIME_MS - DAY), /超出支持范围/);
  });
});

describe('nextRun: daily', () => {
  test('当天未到则当天，已过则次日（严格大于）', () => {
    const s = parseSchedule('daily 09:00');
    assert.equal(nextRun(s, t('2026-01-15T00:30:00Z'), 'Asia/Shanghai'), t('2026-01-15T01:00:00Z'));
    assert.equal(nextRun(s, t('2026-01-15T01:00:00Z'), 'Asia/Shanghai'), t('2026-01-16T01:00:00Z'));
    assert.equal(nextRun(s, t('2026-01-15T00:59:59.999Z'), 'Asia/Shanghai'), t('2026-01-15T01:00:00Z'));
  });

  test('跨月、短月、跨年、闰年', () => {
    assert.equal(nextRun('daily 12:00', t('2026-04-30T23:00:00Z'), 'UTC'), t('2026-05-01T12:00:00Z'));
    assert.equal(nextRun('daily 12:00', t('2026-02-28T13:00:00Z'), 'UTC'), t('2026-03-01T12:00:00Z'));
    assert.equal(nextRun('daily 08:00', t('2028-02-28T09:00:00Z'), 'UTC'), t('2028-02-29T08:00:00Z'));
    assert.equal(nextRun('daily 08:00', t('2027-02-28T09:00:00Z'), 'UTC'), t('2027-03-01T08:00:00Z'));
    assert.equal(nextRun('daily 09:00', t('2026-12-31T02:00:00Z'), 'Asia/Shanghai'), t('2027-01-01T01:00:00Z'));
    assert.equal(nextRun('daily 00:00', t('2026-12-31T16:00:00Z'), 'Asia/Shanghai'), t('2027-01-01T16:00:00Z'));
  });

  test('以目标时区的本地日期为准', () => {
    // UTC 12-31 20:00 在东京已经是 01-01 05:00。
    assert.equal(nextRun('daily 08:00', t('2026-12-31T20:00:00Z'), 'Asia/Tokyo'), t('2026-12-31T23:00:00Z'));
    assert.equal(nextRun('daily 08:00', t('2026-12-31T20:00:00Z'), 'America/Los_Angeles'), t('2027-01-01T16:00:00Z'));
  });

  test('America/New_York 春令时切换日（2026-03-08）', () => {
    // 切换前一天 EST(-05:00)，切换后 EDT(-04:00)。
    assert.equal(nextRun('daily 09:00', t('2026-03-07T15:00:00Z'), 'America/New_York'), t('2026-03-08T13:00:00Z'));
    // 02:30 不存在：顺延空档长度，落在 03:30 EDT。
    assert.equal(nextRun('daily 02:30', t('2026-03-08T05:00:00Z'), 'America/New_York'), t('2026-03-08T07:30:00Z'));
    // 已过当天顺延后的时刻，回到次日正常的 02:30 EDT。
    assert.equal(nextRun('daily 02:30', t('2026-03-08T07:30:00Z'), 'America/New_York'), t('2026-03-09T06:30:00Z'));
  });

  test('America/New_York 冬令时切换日（2026-11-01）', () => {
    // 01:30 出现两次，只取第一次（EDT），当天不再重复触发。
    assert.equal(nextRun('daily 01:30', t('2026-11-01T04:00:00Z'), 'America/New_York'), t('2026-11-01T05:30:00Z'));
    assert.equal(nextRun('daily 01:30', t('2026-11-01T05:30:00Z'), 'America/New_York'), t('2026-11-02T06:30:00Z'));
    assert.equal(nextRun('daily 09:00', t('2026-10-31T14:00:00Z'), 'America/New_York'), t('2026-11-01T14:00:00Z'));
  });

  test('连续调用在一年内单调递增且每天恰好一次（含两次 DST 切换）', () => {
    let cursor = t('2026-01-01T05:00:00Z');
    const seen = new Set();
    for (let i = 0; i < 365; i += 1) {
      const next = nextRun('daily 02:30', cursor, 'America/New_York');
      assert.ok(next > cursor);
      const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(next);
      assert.equal(seen.has(localDate), false, `重复日期 ${localDate}`);
      seen.add(localDate);
      cursor = next;
    }
    assert.equal(seen.size, 365);
  });

  test('省略时区时等同于系统时区', () => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const after = t('2026-05-20T12:34:00Z');
    assert.equal(nextRun('daily 07:15', after), nextRun('daily 07:15', after, local));
  });
});

describe('nextRun: weekdays', () => {
  // 2026-12-25 是周五，12-26 周六，12-27 周日，12-28 周一。
  test('跳过周末', () => {
    assert.equal(nextRun('weekdays 09:00', t('2026-12-25T08:00:00Z'), 'UTC'), t('2026-12-25T09:00:00Z'));
    assert.equal(nextRun('weekdays 09:00', t('2026-12-25T09:00:00Z'), 'UTC'), t('2026-12-28T09:00:00Z'));
    assert.equal(nextRun('weekdays 09:00', t('2026-12-26T12:00:00Z'), 'UTC'), t('2026-12-28T09:00:00Z'));
    assert.equal(nextRun('weekdays 09:00', t('2026-12-27T23:59:00Z'), 'UTC'), t('2026-12-28T09:00:00Z'));
  });

  test('周内顺延到次日', () => {
    assert.equal(nextRun('weekdays 09:00', t('2026-12-29T10:00:00Z'), 'UTC'), t('2026-12-30T09:00:00Z'));
  });

  test('跨年周末（2027-01-01 周五）与跨月', () => {
    assert.equal(nextRun('weekdays 09:00', t('2027-01-01T10:00:00Z'), 'UTC'), t('2027-01-04T09:00:00Z'));
    // 2026-01-31 是周六，下一个工作日是 2026-02-02 周一。
    assert.equal(nextRun('weekdays 18:00', t('2026-01-30T19:00:00Z'), 'Asia/Shanghai'), t('2026-02-02T10:00:00Z'));
  });

  test('周末按目标时区的本地日期判断', () => {
    // UTC 周日 20:00 = 东京周一 05:00，当天 08:00 就应触发。
    assert.equal(nextRun('weekdays 08:00', t('2026-12-27T20:00:00Z'), 'Asia/Tokyo'), t('2026-12-27T23:00:00Z'));
    // UTC 周六 02:00 = 纽约周五 21:00 EST，下一次是周一 08:00 EST。
    assert.equal(nextRun('weekdays 08:00', t('2026-12-26T02:00:00Z'), 'America/New_York'), t('2026-12-28T13:00:00Z'));
  });

  test('纽约春令时切换发生在周日，周一按 EDT 计算', () => {
    assert.equal(nextRun('weekdays 09:00', t('2026-03-06T15:00:00Z'), 'America/New_York'), t('2026-03-09T13:00:00Z'));
  });
});

describe('nextRun: weekly', () => {
  // 2026-12-21 周一，12-24 周四，12-25 周五，12-27 周日，12-28 周一。
  test('当天未到则当天，已过则跨周', () => {
    const s = parseSchedule('weekly mon,thu 09:00');
    assert.equal(nextRun(s, t('2026-12-24T08:00:00Z'), 'UTC'), t('2026-12-24T09:00:00Z'));
    assert.equal(nextRun(s, t('2026-12-24T09:00:00Z'), 'UTC'), t('2026-12-28T09:00:00Z'));
    assert.equal(nextRun(s, t('2026-12-24T10:00:00Z'), 'UTC'), t('2026-12-28T09:00:00Z'));
    assert.equal(nextRun(s, t('2026-12-28T10:00:00Z'), 'UTC'), t('2026-12-31T09:00:00Z'));
    assert.equal(nextRun(s, t('2026-12-26T12:00:00Z'), 'UTC'), t('2026-12-28T09:00:00Z'));
  });

  test('只有周日：跨周与跨年', () => {
    const s = parseSchedule('weekly sun 11:00');
    assert.equal(nextRun(s, t('2026-12-25T00:00:00Z'), 'UTC'), t('2026-12-27T11:00:00Z'));
    assert.equal(nextRun(s, t('2026-12-27T11:00:00Z'), 'UTC'), t('2027-01-03T11:00:00Z'));
    assert.equal(nextRun(s, t('2026-12-27T10:59:59.999Z'), 'UTC'), t('2026-12-27T11:00:00Z'));
  });

  test('七天全选等价于每天', () => {
    const all = parseSchedule('weekly mon,tue,wed,thu,fri,sat,sun 06:30');
    for (const after of ['2026-12-24T05:00:00Z', '2026-12-24T06:30:00Z', '2026-12-24T23:00:00Z']) {
      assert.equal(nextRun(all, t(after), 'UTC'), nextRun('daily 06:30', t(after), 'UTC'));
    }
    assert.equal(nextRun(all, t('2026-12-24T06:30:00Z'), 'UTC'), t('2026-12-25T06:30:00Z'));
  });

  test('America/New_York 春令时切换日（2026-03-08 周日）', () => {
    const s = parseSchedule('weekly sun 02:30');
    // 02:30 不存在，顺延到 03:30 EDT（07:30Z）。
    assert.equal(nextRun(s, t('2026-03-08T05:00:00Z'), 'America/New_York'), t('2026-03-08T07:30:00Z'));
    // 已过顺延后的时刻，回到下周日正常的 02:30 EDT。
    assert.equal(nextRun(s, t('2026-03-08T07:30:00Z'), 'America/New_York'), t('2026-03-15T06:30:00Z'));
    // 周日的规则跨过切换后按 EDT 计算。
    assert.equal(nextRun('weekly mon 09:00', t('2026-03-06T15:00:00Z'), 'America/New_York'), t('2026-03-09T13:00:00Z'));
  });

  test('America/New_York 冬令时切换日（2026-11-01 周日）', () => {
    const s = parseSchedule('weekly sun 01:30');
    // 01:30 出现两次，只取第一次（EDT），当天不再重复触发。
    assert.equal(nextRun(s, t('2026-11-01T04:00:00Z'), 'America/New_York'), t('2026-11-01T05:30:00Z'));
    assert.equal(nextRun(s, t('2026-11-01T05:30:00Z'), 'America/New_York'), t('2026-11-08T06:30:00Z'));
  });

  test('按目标时区的本地日期判断周几', () => {
    // UTC 周日 20:00 = 东京周一 05:00，周一的 08:00 应触发。
    assert.equal(nextRun('weekly mon 08:00', t('2026-12-27T20:00:00Z'), 'Asia/Tokyo'), t('2026-12-27T23:00:00Z'));
    // UTC 周六 02:00 = 纽约周五 21:00 EST，下一次是周一 08:00 EST。
    assert.equal(nextRun('weekly mon 08:00', t('2026-12-26T02:00:00Z'), 'America/New_York'), t('2026-12-28T13:00:00Z'));
  });
});

describe('nextRun: once', () => {
  const s = parseSchedule('once 2026-06-01T12:00:00Z');
  test('未来返回该时刻，等于或晚于则返回 null', () => {
    assert.equal(nextRun(s, t('2026-06-01T11:59:59.999Z')), t('2026-06-01T12:00:00Z'));
    assert.equal(nextRun(s, t('2026-06-01T12:00:00Z')), null);
    assert.equal(nextRun(s, t('2027-01-01T00:00:00Z')), null);
  });
  test('时区参数不影响已换算的 once', () => {
    assert.equal(nextRun(s, 0, 'Asia/Shanghai'), nextRun(s, 0, 'America/New_York'));
  });
});

describe('nextRun: 输入与防御', () => {
  test('接受原始字符串、解析对象与手写对象', () => {
    const after = t('2026-03-01T00:00:00Z');
    const expected = t('2026-03-01T09:00:00Z');
    assert.equal(nextRun('daily 09:00', after, 'UTC'), expected);
    assert.equal(nextRun(parseSchedule('daily 09:00'), after, 'UTC'), expected);
    assert.equal(nextRun({ type: 'daily', hour: 9, minute: 0 }, after, 'UTC'), expected);
    assert.equal(nextRun({ type: 'every', value: 5, unit: 'm', anchor: after }, after), after + 5 * MIN);
    assert.equal(nextRun({ type: 'every', value: 5, unit: 'm', createdAt: after }, after + 1), after + 5 * MIN);
    assert.equal(nextRun({ type: 'once', at: expected }, after), expected);
    assert.equal(nextRun('daily 09:00', after, { timezone: 'UTC' }), expected);
  });

  test('非法时间表对象', () => {
    const after = t('2026-03-01T00:00:00Z');
    assert.throws(() => nextRun(null, after), /必须是字符串或/);
    assert.throws(() => nextRun([], after), /必须是字符串或/);
    assert.throws(() => nextRun({ type: 'monthly' }, after), /未知的时间表类型/);
    assert.throws(() => nextRun({ type: 'daily', hour: 24, minute: 0 }, after), /hour/);
    assert.throws(() => nextRun({ type: 'daily', hour: Number.NaN, minute: 0 }, after), /hour/);
    assert.throws(() => nextRun({ type: 'every', value: 0, unit: 'm' }, after), /超出范围/);
    assert.throws(() => nextRun({ type: 'every', value: 5, unit: 'x' }, after), /不支持的间隔单位/);
    assert.throws(() => nextRun({ type: 'every', value: 5, unit: 'm', intervalMs: 1 }, after), /不一致/);
    assert.throws(() => nextRun({ type: 'every', value: '5', unit: 'm' }, after), /整数 value/);
    assert.throws(() => nextRun({ type: 'once', at: Number.POSITIVE_INFINITY }, after), /once/);
    assert.throws(() => nextRun('daily 25:00', after), /时间超出范围/);
  });

  test('非法 afterMs', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '2026-01-01', null, undefined, 1.5, 1e17, new Date('invalid')]) {
      assert.throws(() => nextRun('daily 09:00', bad, 'UTC'), /afterMs/, String(bad));
    }
  });

  test('异常时区名给出中文错误', () => {
    const after = t('2026-03-01T00:00:00Z');
    assert.throws(() => nextRun('daily 09:00', after, 'Mars/Olympus_Mons'), /无效的时区名称/);
    assert.throws(() => nextRun('daily 09:00', after, ''), /时区名称不能为空/);
    assert.throws(() => nextRun('daily 09:00', after, 'A'.repeat(65)), /时区名称过长/);
    assert.throws(() => nextRun('daily 09:00', after, 8), /IANA/);
    assert.throws(() => nextRun('every 5m', after, 'Bad/Zone'), /无效的时区名称/);
  });

  test('接近上限的日历结果报错而不是返回越界值', () => {
    assert.throws(() => nextRun('daily 09:00', MAX_TIME_MS - HOUR, 'UTC'), /超出支持范围/);
  });
});

describe('describeSchedule', () => {
  test('中文描述（默认）', () => {
    assert.equal(describeSchedule('every 15m'), '每 15 分钟');
    assert.equal(describeSchedule('every 2h'), '每 2 小时');
    assert.equal(describeSchedule('every 1d'), '每 1 天');
    assert.equal(describeSchedule('daily 09:05'), '每天 09:05');
    assert.equal(describeSchedule('weekdays 18:30', 'zh-CN'), '工作日（周一至周五）18:30');
    assert.equal(describeSchedule('once 2026-03-08T09:00+08:00'), '一次性：2026-03-08T01:00:00.000Z');
  });

  test('英文描述与单复数', () => {
    assert.equal(describeSchedule('every 1m', 'en'), 'Every 1 minute');
    assert.equal(describeSchedule('every 5m', 'EN-us'), 'Every 5 minutes');
    assert.equal(describeSchedule('every 1h', 'en'), 'Every 1 hour');
    assert.equal(describeSchedule('every 30d', 'en'), 'Every 30 days');
    assert.equal(describeSchedule({ type: 'daily', hour: 0, minute: 0 }, 'en'), 'Daily at 00:00');
    assert.equal(describeSchedule('weekdays 07:00', 'en'), 'Weekdays (Mon-Fri) at 07:00');
    assert.equal(describeSchedule('once 2026-06-01T12:00Z', 'en'), 'Once at 2026-06-01T12:00:00.000Z');
  });

  test('与解析规则一致：非法输入照样报错', () => {
    assert.throws(() => describeSchedule('daily 24:00'), /时间超出范围/);
    assert.throws(() => describeSchedule('every 5m', 'fr'), /不支持的语言/);
    assert.throws(() => describeSchedule('every 5m', 1), /语言参数/);
  });
});

describe('describeSchedule: weekly', () => {
  test('中文描述', () => {
    assert.equal(describeSchedule('weekly mon,thu 09:00'), '每周一、周四 09:00');
    assert.equal(describeSchedule('weekly sun 11:00', 'zh-CN'), '每周日 11:00');
    assert.equal(
      describeSchedule('weekly sun,mon,tue,wed,thu,fri,sat 00:00'),
      '每周一、周二、周三、周四、周五、周六、周日 00:00',
    );
    assert.equal(describeSchedule({ type: 'weekly', days: [4, 1], hour: 9, minute: 5 }), '每周一、周四 09:05');
  });

  test('英文描述', () => {
    assert.equal(describeSchedule('weekly mon,thu 09:00', 'en'), 'Every Mon, Thu at 09:00');
    assert.equal(describeSchedule('weekly sun 11:00', 'EN-us'), 'Every Sun at 11:00');
    assert.equal(
      describeSchedule('weekly mon,tue,wed,thu,fri,sat,sun 00:00', 'en'),
      'Every Mon, Tue, Wed, Thu, Fri, Sat, Sun at 00:00',
    );
  });
});
