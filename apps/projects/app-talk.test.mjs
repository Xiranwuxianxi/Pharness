import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { glowWanted, looksLikeApp, followsUp } from './app-talk.mjs';

// [文本, 伙伴名, loose, 期望]
const APP_POS = [
  ['把 glow 调快一点', 'Aevra', true, true],
  ['make the glow faster', 'Aevra', true, true],
  ['加速转速', 'Aevra', true, true],
  ['流光太快了', 'Aevra', false, true],
  ['Aevra 在吗', 'Aevra', false],
  ['问问 aevra 怎么改语言', 'Aevra', false],
  ['AEVRA 帮我看下侧栏', 'Aevra', false],
  ['avera 把流光关了', 'Aevra', false],
  ['aevera 你好', 'Aevra', false],
  ['aerva 在不在', 'Aevra', false],
  ['Avra 回我一下', 'Aevra', false],
  ['嘿 Aevra，今天怎么样', '小雨', false],
  ['小雨，侧栏那圈光太亮了', '小雨', false],
  ['请问星河助手能不能改名', '星河助手', false],
  ['Neo 帮我看看', 'Neo', false],
  ['aether 把设置打开', 'Aether', false],
  ['aethr 在吗', 'Aether', false],
  ['Aevra酱，流光怎么调', 'Aevra酱', false],
  ['pharness 怎么换语言', 'Aevra', false],
  ['Pharness 的沙箱在哪', 'Aevra', false],
  ['pharnes 打不开了', 'Aevra', false],
  ['pharnass 侧栏呢', 'Aevra', false],
  ['phareness 全托管怎么开', 'Aevra', false],
  ['pharnesss 联网搜索', 'Aevra', false],
  ['这圈流光能不能慢一点', 'Aevra', false],
  ['把流光关掉', 'Aevra', false],
  ['/config', 'Aevra', false],
  ['打开 /config 看看', 'Aevra', false],
  ['用/config改界面语言', 'Aevra', false],
  ['请走 /CONFIG', 'Aevra', false],
  ['打开沙箱', 'Aevra', true],
  ['把联网搜索关了', 'Aevra', true],
  ['界面换成英文', 'Aevra', true],
  ['switch the app to English', 'Aevra', true],
  ['这个软件的设置在哪', 'Aevra', true],
  ['这个应用的设置怎么改', 'Aevra', true],
  ['把侧栏关了', 'Aevra', true],
  ['全托管打开', 'Aevra', true],
  ['界面语言改成中文', 'Aevra', true],
  ['turn on sandbox', 'Aevra', true],
  ['disable web search', 'Aevra', true],
  ['this app settings please', 'Aevra', true],
  ['侧栏宽度调大一点', 'Aevra', true],
  ['把沙箱关了吧', 'Aevra', true],
  ['change the app to Chinese', 'Aevra', true],
  ['联网搜索打开一下', 'Aevra', true],
  ['本软件的偏好设置', 'Aevra', true],
  ['Aevra 把 /config 打开', 'Luna', false],
];

const APP_NEG = [
  ['帮我写一段流光溢彩的宣传文案', 'Aevra', true, false],
  ['似水流光是什么意思', 'Aevra', true, false],
  ['电机转速太快怎么办', 'Aevra', true, false],
  ['加速转速', 'Aevra', false, false],
  ['add a glow effect to this button', 'Aevra', true, false],
  ['Avery called me yesterday', 'Aevra', false],
  ['need extra cheese on that', 'Aevra', false],
  ['the opera house is downtown', 'Aevra', false],
  ['there is an aura of mystery', 'Aevra', false],
  ['open the camera permission', 'Aevra', false],
  ['the average latency is 20ms', 'Aevra', false],
  ['in the era of computing', 'Aevra', false],
  ['给按钮加一个 fade-in 动画', 'Aevra', false],
  ['CSS shimmer 从左扫到右', 'Aevra', false],
  ['slide transition 300ms ease', 'Aevra', false],
  ['@keyframes pulse { opacity: 0 }', 'Aevra', false],
  ['opacity 过渡不要太快', 'Aevra', false],
  ['相机对焦失败了', 'Aevra', false],
  ['photograph the camera roll', 'Aevra', false],
  ['VS Code 的设置怎么导出', 'Aevra', false],
  ['Chrome 把侧栏书签关了', 'Aevra', false],
  ['Slack 通知设置太吵', 'Aevra', false],
  ['Discord 侧栏能不能隐藏', 'Aevra', false],
  ['微信设置里关掉朋友圈', 'Aevra', false],
  ['把登录界面改成英文', 'Aevra', false],
  ['侧栏宽度调大', 'Aevra', false],
  ['这个应用报错', 'Aevra', false],
  ['打开沙箱跑一下测试', 'Aevra', false],
  ['把联网搜索关了再请求', 'Aevra', false],
  ['界面换成英文', 'Aevra', false],
  ['switch the app to English', 'Aevra', false],
  ['这个软件的设置在哪', 'Aevra', false],
  ['harness 怎么接模型', 'Aevra', false],
  ['agent harness engineering notes', 'Aevra', false],
  ['see src/config.js for the port', 'Aevra', false],
  ['edit app/config.ts', 'Aevra', false],
  ['read ./config.json', 'Aevra', false],
  ['path is /usr/config/app', 'Aevra', false],
  ['run /configure now', 'Aevra', false],
  ['config.json 里改端口', 'Aevra', false],
  ['今天天气怎么样', 'Aevra', false],
  ['帮我写个排序函数', 'Aevra', false],
  ['这段代码为什么报错', 'Aevra', false],
  ['npm install 失败了', 'Aevra', false],
  ['git commit 怎么写说明', 'Aevra', false],
  ['下雨了记得带伞', '雨', false],
  ['雨停了我们出门', '雨', false],
  ['neon lights in the city', 'Neo', false],
  ['Luna 今晚很圆', 'Aevra', false],
  ['把按钮改成英文', 'Aevra', false],
  ['login page should be English', 'Aevra', false],
  ['我的应用报错了帮我看栈', 'Aevra', false],
  ['sidebar width of my dashboard', 'Aevra', false],
  ['node sandbox 里不能读文件', 'Aevra', false],
  ['web search algorithm ranking', 'Aevra', false],
  ['language model context window', 'Aevra', false],
  ['界面设计再留白一点', 'Aevra', false],
  ['全托管基金怎么买', 'Aevra', true],
  ['联网搜索怎么实现爬虫', 'Aevra', true],
  ['这个应用报错', 'Aevra', true],
  ['把登录界面改成英文', 'Aevra', true],
  ['Avery extra opera aura', 'Aevra', false],
  ['camera average era', 'Aevra', false],
  ['fairness of the ranking', 'Aevra', false],
  ['你好', 'Aevra', false],
  ['', 'Aevra', false],
  ['流星划过天空', 'Aevra', false],
  ['光标移到行尾', 'Aevra', false],
  ['configuration file is missing', 'Aevra', false],
  ['please open the camera', 'Aevra', true],
  ['VSCode settings sync', 'Aevra', true],
  ['侧栏在我的后台项目里太窄', 'Aevra', false],
];

const FOLLOW_POS = [
  '再快一点',
  '慢点',
  '还是太慢',
  '关掉',
  '改回来',
  '不对，再调',
  'faster',
  'a bit slower',
  'turn it off',
  'undo that',
  '再慢一点',
  '快点',
  'undo',
  'turn it on',
  '还是太快',
  '再大一点',
  '关掉吧',
  'a little faster',
  'too slow',
  'change it back',
];

const FOLLOW_NEG = [
  '关掉那个数据库连接',
  '再快一点然后把日志打开并且重启服务看看',
  'please make the animation a little bit faster now',
  '把侧栏关掉',
  '今天天气怎么样',
  '好的我知道了',
  'turn off the database',
  '关掉沙箱',
  '',
  '帮我写个函数',
  'turn off the server connection please',
  '把那个文件关掉',
  'Aevra 再快一点把流光调慢并且把侧栏也收起来好吗',
  'open the project folder',
  '不对，这个登录接口还是 500',
];

describe('looksLikeApp positives', () => {
  for (const [text, name, loose] of APP_POS) {
    it(`pos: ${text} | ${name} | loose=${loose}`, () => {
      assert.equal(looksLikeApp(text, name, { loose }), true);
    });
  }
});

describe('looksLikeApp negatives', () => {
  for (const [text, name, loose] of APP_NEG) {
    it(`neg: ${JSON.stringify(text)} | ${name} | loose=${loose}`, () => {
      assert.equal(looksLikeApp(text, name, { loose }), false);
    });
  }
});

describe('looksLikeApp safety', () => {
  it('never throws on odd input', () => {
    const junk = [null, undefined, 0, 12, true, false, {}, [], Symbol('x'), () => {}];
    for (const v of junk) {
      assert.equal(typeof looksLikeApp(v), 'boolean');
      assert.equal(typeof looksLikeApp(v, null, null), 'boolean');
      assert.equal(typeof followsUp(v), 'boolean');
    }
  });

  it('only inspects the first 4000 chars', () => {
    const tail = 'x'.repeat(4000) + ' Aevra 流光 /config pharness';
    assert.equal(looksLikeApp(tail), false);
    assert.equal(looksLikeApp('Aevra ' + 'x'.repeat(5000)), true);
  });

  it('default export signature works with one arg', () => {
    assert.equal(looksLikeApp('找 Aevra'), true);
    assert.equal(looksLikeApp('hello world'), false);
  });
});

describe('followsUp', () => {
  for (const text of FOLLOW_POS) {
    it(`follow pos: ${text}`, () => {
      assert.equal(followsUp(text), true);
    });
  }
  for (const text of FOLLOW_NEG) {
    it(`follow neg: ${JSON.stringify(text)}`, () => {
      assert.equal(followsUp(text), false);
    });
  }
});
it('one plain sentence switches the next-step suggestions even inside a working folder', () => {
  for (const s of ['关掉下一步建议', '请把下一步建议关了吧。', '以后不要给我下一步建议了', '下一步建议都关掉', '打开下一步建议', '别再给接下来的建议了', 'Please turn off next-step suggestions', 'hide the suggestions under your answers'])
    assert.equal(looksLikeApp(s, 'Aevra', {loose: false}), true, s);
  for (const s of ['接下来的建议不要太长', '下一步建议写什么', '给页面加一个关闭建议按钮的图标', '关掉建议按钮的动画', 'Show suggested next steps in the sidebar component'])
    assert.equal(looksLikeApp(s, 'Aevra', {loose: false}), false, s);
});

describe('glowWanted', () => {
  const ok = [['aa速度开最大', 'aa', 'max'], ['aa 的速度调到最慢', 'aa', 'min'], ['把aa转速拉满吧', 'aa', 'max'], ['Aevra 速度最大', 'aa', 'max'], ['关掉流光', 'aa', 'off'],
    ['小白，流光恢复正常', '小白', 'normal'], ['流光太快了', 'aa', 'normal', { now: 'fast' }], ['aa转快一点', 'aa', 'slow', { now: 'min' }], ['速度开最大', 'aa', 'max', { self: true }]];
  for (const [text, name, want, o] of ok) it(text, () => assert.equal(glowWanted(text, name, o), want));
  const no = [['速度开最大', 'aa'], ['aaa速度开最大', 'aa'], ['风扇转速开最大', 'aa'], ['aa帮我把视频速度调到最大', 'aa'], ['aa你好', 'aa'], ['aa速度', 'aa'], ['流光是什么意思', 'aa'], ['下载速度最快的网盘', 'aa', { self: true }], ['aa 速度最快的浏览器是哪个', 'aa']];
  for (const [text, name, o] of no) it('不算：' + text, () => assert.equal(glowWanted(text, name, o), ''));
});
