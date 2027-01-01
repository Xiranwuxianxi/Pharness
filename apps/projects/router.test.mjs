import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route, classify } from './router.mjs';
import { CORE_PERSONA } from './prompts.mjs';

const MODELS = [
  { id: 'tiny', tools: false, vision: false, reasoning: false, cost: 0.05, quality: 0.35 },
  { id: 'tiny-tools', tools: true, vision: true, reasoning: false, cost: 0.05, quality: 0.35 },
  { id: 'mid', tools: true, vision: false, reasoning: false, cost: 0.3, quality: 0.6 },
  { id: 'think', tools: false, vision: false, reasoning: true, cost: 0.5, quality: 0.8 },
  { id: 'top', tools: true, vision: true, reasoning: true, cost: 0.95, quality: 0.97 },
];

test('返回结构与类型', () => {
  const r = route('你好', MODELS);
  assert.deepEqual(Object.keys(r).sort(), ['level', 'maxTokens', 'model', 'reason', 'system']);
  assert.ok(Number.isInteger(r.level) && r.level >= 0 && r.level <= 4);
  assert.equal(typeof r.model, 'string');
  assert.ok(Number.isInteger(r.maxTokens) && r.maxTokens > 0);
  assert.match(r.system, /[\u4e00-\u9fff]/);
  assert.match(r.system, /回应语言跟随用户/);
  assert.doesNotMatch(r.system, /中文问答助手/);
  assert.ok(r.system.length < 400);
});

test('普通问候 → L0，选最便宜且不需工具能力的模型', () => {
  for (const t of ['你好', '您好！', 'hi', 'Hello!', '谢谢', '在吗？']) {
    const r = route(t, MODELS);
    assert.equal(r.level, 0, t);
    assert.equal(r.model, 'tiny', t);
  }
});

test('只有带工具的模型也能处理问候', () => {
  const r = route('你好', [{ id: 'only', tools: true, vision: true, reasoning: true, cost: 0.9, quality: 0.9 }]);
  assert.equal(r.model, 'only');
});

test('简单事实问题 → L1，低成本', () => {
  const r = route('法国首都是哪里', MODELS);
  assert.equal(r.level, 1);
  assert.equal(r.model, 'tiny');
});

test('说明类 → L2，质量≥0.5 中最便宜', () => {
  const r = route('请解释一下光合作用的过程', MODELS);
  assert.equal(r.level, 2);
  assert.equal(r.model, 'mid');
});

test('普通代码 → L3，高质量且具推理', () => {
  const r = route('用 Python 写一个函数判断回文字符串', MODELS);
  assert.equal(r.level, 3);
  assert.equal(r.model, 'top');
  assert.equal(r.system, CORE_PERSONA);
});

test('复杂代码 → L4，选最高质量', () => {
  const r = route('设计一个分布式高并发的限流系统，给出完整的 Go 代码实现，并处理竞态和死锁', MODELS);
  assert.equal(r.level, 4);
  assert.equal(r.model, 'top');
  assert.ok(r.maxTokens >= route('写个函数', MODELS).maxTokens);
});

test('多个代码块 → L4', () => {
  const r = route('```js\nconst a=1\n```\n这段和\n```js\nlet b=2\n```\n有什么问题', MODELS);
  assert.equal(r.level, 4);
});

test('推理/数学 → L3', () => {
  assert.equal(classify('证明根号2是无理数').level, 3);
});

test('maxTokens 随等级单调不减', () => {
  const texts = ['你好', '1+1', '请总结这段话', '证明勾股定理', '设计分布式架构并深入分析一致性权衡'];
  const toks = texts.map((t) => route(t, MODELS));
  toks.forEach((r, i) => assert.equal(r.level, i, texts[i]));
  for (let i = 1; i < toks.length; i++) assert.ok(toks[i].maxTokens >= toks[i - 1].maxTokens);
});

test('无推理模型时回退到最高质量；系统提示不随难度变', () => {
  const ms = MODELS.filter((m) => !m.reasoning);
  const r = route('实现一个 LRU 缓存的代码', ms);
  assert.equal(r.model, 'mid');
  assert.match(r.reason, /回退/);
  assert.equal(r.system, route('你好', MODELS).system);
});

test('路由基础提示不禁止工具，执行能力交给实际宿主', () => {
  const r = route('用 JavaScript 实现快速排序', MODELS);
  assert.equal(r.model, 'top');
  assert.doesNotMatch(r.system, /不调用任何工具|不要输出工具调用/);
  assert.doesNotMatch(r.system, /you (?:can|cannot) run commands/i);
});

test('空模型表/非法输入不抛错', () => {
  assert.equal(route('你好', []).model, null);
  assert.equal(route('你好', null).model, null);
  const r = route(undefined, [{ id: 'x', cost: 'abc', quality: 5 }, null, { cost: 0.1 }]);
  assert.equal(r.level, 0);
  assert.equal(r.model, 'x');
});

test('越界 cost/quality 被钳制到 0..1', () => {
  const r = route('你好', [
    { id: 'neg', cost: -3, quality: 0.5 },
    { id: 'pos', cost: 0.1, quality: 0.5 },
  ]);
  assert.equal(r.model, 'neg');
});

test('纯函数：不修改入参且结果确定', () => {
  const copy = structuredClone(MODELS);
  const a = route('写一个二分查找函数', MODELS);
  const b = route('写一个二分查找函数', MODELS);
  assert.deepEqual(a, b);
  assert.deepEqual(MODELS, copy);
});

test('平局按成本再按 id 稳定排序', () => {
  const ms = [
    { id: 'b', cost: 0.2, quality: 0.9, reasoning: true },
    { id: 'a', cost: 0.2, quality: 0.9, reasoning: true },
  ];
  assert.equal(route('证明费马小定理', ms).model, 'a');
  assert.equal(route('证明费马小定理', [...ms].reverse()).model, 'a');
});

test('prefer 只在完全打平时决定先后，不越过更合适的模型', () => {
  // 完全等价的候选按 prefer 顺序轮换。
  const same = [
    { id: 'a', cost: 0.2, quality: 0.9, reasoning: true },
    { id: 'b', cost: 0.2, quality: 0.9, reasoning: true },
  ];
  assert.equal(route('证明费马小定理', same, { prefer: ['b', 'a'] }).model, 'b');
  assert.equal(route('证明费马小定理', same, { prefer: ['a', 'b'] }).model, 'a');
  // 成本或质量有差别时，prefer 不改变按长处/成本的选择。
  assert.equal(route('你好', MODELS, { prefer: ['top', 'mid', 'tiny'] }).model, 'tiny');
  assert.equal(route('设计一个分布式共识协议并证明安全性', MODELS, { prefer: ['top', 'mid'] }).model, 'top');
  // 非法 prefer 不影响结果。
  assert.equal(route('证明费马小定理', same, { prefer: 'b' }).model, 'a');
});
