import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lines, refersBack, relevant, search } from './recall.mjs';

const make = (...texts) => texts.map((text, id) => ({ id, text, at: Date.UTC(2026, 0, id + 1), where: `对话 ${id}` }));
const ids = rows => rows.map(row => row.id);

const unrelated = [
  ['可以帮我看一下这个怎么做吗？我想挑双雨靴。', '可以帮我看一下这个怎么改吗？数据库启动失败了。'],
  ['帮我查一下周末去伦敦的火车。', '帮我找一下衣柜里的备用钥匙。'],
  ['这个报错是怎么回事？', '这个沙拉可以放过夜吗？'],
  ['我需要修改宿舍的门禁密码。', '我需要修改简历的排版。'],
  ['明天的牙医预约可以取消吗？', '明天的天气适合骑车吗？'],
  ['请帮我检查一下相机镜头。', '请帮我检查一下报告格式。'],
  ['这个食谱需要多少砂糖？', '这个显示器功耗多少？'],
  ['怎么订火车票？', '怎么给奶奶订生日蛋糕？'],
  ['我提交之前先测试支付接口。', '睡觉之前想把快递取了。'],
  ['Please help me check the file for grammar.', 'Please help me check the code for a memory leak.'],
  ['Can you update the train schedule?', 'Can you update the camera firmware?'],
  ["I don't want to order coffee.", "I don't want to visit the museum."],
  ['Can you send the report about the garden?', 'I printed a report on inflation.'],
  ['帮我看看这个 Docker 镜像。', '帮我看看这个 IELTS 成绩单。'],
  ['下周找个地方吃饭可以吗？', '下周准备去修自行车。'],
  ['周六我想去海边散步。', '周六我预约了牙科体检。'],
];

for (const [query, history] of unrelated) {
  test(`无关句 ${query}`, () => {
    assert.deepEqual(relevant(query, make(history)), []);
  });
}

test('识别中英文回指，排除时间介词和备忘指令', () => {
  for (const phrase of ['上次的部署', '之前我们讨论的', '昨天定的', '前几天说的', '刚才说的', '刚刚跟你提到的', '刚才的方案', '还记得吗', '我跟你说过', '继续之前的', '你之前提到的', 'Last time', 'What did we decide earlier?', 'Do you remember Alice?', 'As I said, set it aside.']) {
    assert.equal(refersBack(phrase), true, phrase);
  }
  for (const phrase of ['睡觉之前', '提交之前先测试', '在明天下班之前回家', 'Remember to sign the form.', 'Please remember not to overwrite it.', 'I took an earlier train.', 'Can we leave earlier than noon?', '记得要提交', '刚刚好', '刚才吃了吗', '刚才呢', "I'll come earlier"]) {
    assert.equal(refersBack(phrase), false, phrase);
  }
});

test('按重合程度排序，支持中文双字、项目名、人名和完整文件名', () => {
  const history = make('检修火星航线的备份校验', '日志也提到了火星航线', 'AEVRA 的客户下周来访', '联系王小明确认门禁', 'Alice will take the train', 'I archived BUDGET-2026.XLSX.', 'budget-2026.xlsx.bak is obsolete', 'pre-aevra is a separate project');
  assert.deepEqual(ids(relevant('火星航线的备份校验', history)), [0, 1]);
  assert.deepEqual(ids(relevant('aevra', history)), [2]);
  assert.deepEqual(ids(relevant('请联系王小明', history)), [3]);
  assert.deepEqual(ids(relevant('ask ALICE', history)), [4]);
  assert.deepEqual(ids(relevant('open budget-2026.xlsx', history)), [5]);
  assert.deepEqual(relevant('aevr', history), []);
});

test('短历史里反复提到的词就是话题，照样带；到处都有的日常词不带', () => {
  const history = make('quartz has a calibration date', 'quartz is in the cabinet', 'I borrowed quartz', 'The lift was repaired', 'It rained on Sunday', 'The venue is closed', 'The driver missed the exit', 'The soup is too salty', 'The telescope is in storage');
  assert.deepEqual(ids(relevant('quartz', history)), [2, 1, 0]);
  assert.deepEqual(ids(relevant('last time, quartz', history)), [2, 1, 0]);
  assert.deepEqual(relevant('上次的 aevra', history), []);
  assert.deepEqual(relevant('report', make('write a report', 'send the report', 'open the report')), []);
});

test('无具体内容的明确回指取最近记录，问候和无实义输入返回空', () => {
  const history = make('买了相机', '修好灯泡', '把植物搬到窗边');
  for (const query of ['继续上次的', '接着刚才的', 'as I said', 'continue from last time']) {
    assert.deepEqual(ids(relevant(query, history, { limit: 2 })), [2, 1], query);
  }
  for (const query of ['你好', 'hi!', '在吗', '……❓', '', '嗯', '可以吗', 'please help with the file or code', '谢谢你']) {
    assert.deepEqual(relevant(query, history), [], query);
  }
});

test('主动搜索允许弱重合和子串，空查询按时间取记录', () => {
  const history = make('Aevra has a scheduled test', 'Review a report', '翻过了一座茶山', 'The file was deleted');
  assert.deepEqual(relevant('report', history), []);
  assert.deepEqual(ids(search('report', history)), [1]);
  assert.deepEqual(ids(search('evra', history)), [0]);
  assert.deepEqual(ids(search('茶', history)), [2]);
  assert.deepEqual(ids(search('  ', history, { limit: 2 })), [3, 2]);
  assert.deepEqual(search('file or code', history), []);
  assert.deepEqual(search('?!', history), []);
});

test('去重保留最新原对象，忽略标点、大小写和礼貌用语', () => {
  const history = make('请帮我检查星尘日志，谢谢！', '请检查星尘日志', 'Help with AEVRA!', 'help with aevra.', '检查星尘日志。', '检查星尘日志 2');
  assert.deepEqual(ids(relevant('星尘日志', history)), [5, 4]);
  assert.deepEqual(ids(search('aevra', history)), [3]);
  assert.deepEqual(ids(search('', history)), [5, 4, 3]);
  assert.equal(relevant('aevra', history)[0], history[3]);
  assert.doesNotMatch(lines(history), /对话 [012]\]/);
});

test('限制结果数量，冻结输入照常工作', () => {
  const history = Object.freeze(make(...Array.from({ length: 12 }, (_, i) => `aevra 的不同分支 ${i}`)).map(Object.freeze));
  assert.deepEqual(ids(relevant('继续上次的', history)), [11, 10, 9]);
  assert.equal(search('', history).length, 10);
  assert.deepEqual(ids(search('', history, { limit: 1 })), [11]);
  assert.deepEqual(relevant('aevra', history, { limit: 0 }), []);
  assert.deepEqual(search('', history, { limit: -5 }), []);
  assert.deepEqual(ids(search('', history, { limit: 2.9 })), [11, 10]);
});

test('逐行按 UTC 日期排序，压平换行，按码点截断且跳过超预算整行', () => {
  const history = make('超长条目占满了本次预算', '😀𠮷\n茶🍵保留开头', '云\r\n  端');
  const [long, emoji, cloud] = history;
  emoji.where = '旧\n对话';
  long.where = '一个特意设得很长的对话名称'.repeat(8);
  const expected = '- [旧 对话] 2026-01-02: 😀𠮷 茶🍵\n- [对话 2] 2026-01-03: 云 端';
  assert.equal(lines([cloud, emoji, long], { max: 5, maxChars: expected.length }), expected);
  assert.equal(lines([emoji], { max: 1 }), '- [旧 对话] 2026-01-02: 😀');
  assert.equal(lines([emoji], { maxChars: 10 }), '');
  assert.equal(lines([cloud, emoji], { max: 5, maxChars: expected.length - 1 }), expected.split('\n')[0]);
});

test('异常类型和超长输入不会抛错', () => {
  for (const value of [null, undefined, 42, NaN, Symbol(), 1n, {}, [], '？'.repeat(100_000)]) {
    assert.equal(refersBack(value), false);
    assert.deepEqual(relevant(value, value, value), []);
    assert.deepEqual(search(value, value, value), []);
    assert.equal(lines(value, value), '');
  }
  const history = [null, 42, { text: 13 }, { text: 'aevra', at: 1e100 }, ...make('aevra archived')];
  assert.deepEqual(ids(relevant('aevra', history, null)), [undefined, 0]);
  assert.equal(lines(history, null), '- [对话 0] 2026-01-01: aevra archived');
});

test('2000 条长记录的中文宽查询不会卡住对话', t => {
  const generate = seed => Array.from({ length: 400 }, (_, i) => String.fromCharCode(0x4e00 + (i * 149 + seed * (i + 1)) % 1200)).join('');
  const query = generate(100);
  const mostlyMiss = make(...Array.from({ length: 2000 }, (_, i) => generate(i)));
  const mostlyHit = make(...Array.from({ length: 2000 }, (_, i) => query.slice(0, 395) + i));
  for (const [history, expected] of [[mostlyMiss, [1300]], [mostlyHit, [1999, 1998, 1997]]]) {
    const start = performance.now();
    const recalled = relevant(query, history);
    const elapsed = performance.now() - start;
    t.diagnostic(`${history.length} 条记录用时 ${elapsed.toFixed(2)} 毫秒`);
    assert.deepEqual(ids(recalled), expected);
    // 机器忙时会慢几倍，只防数量级上的退化。
    assert.ok(elapsed < 400, `实际用时 ${elapsed.toFixed(2)} 毫秒`);
  }
});
