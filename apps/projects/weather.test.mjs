import test from 'node:test';
import assert from 'node:assert/strict';
import { createWeather } from './weather.mjs';

function jsonRes(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function sampleWeather({ code = 2, dailyCodes = [0, 61, 95], days = 3 } = {}) {
  const dates = Array.from({ length: days }, (_, i) => `2026-05-0${i + 1}`);
  return {
    timezone: 'Asia/Shanghai',
    current: {
      time: '2026-05-01T09:00',
      temperature_2m: 22.4,
      apparent_temperature: 21.8,
      relative_humidity_2m: 58,
      wind_speed_10m: 12.3,
      wind_direction_10m: 90,
      weather_code: code,
    },
    daily: {
      time: dates,
      temperature_2m_max: dates.map((_, i) => 25 + i),
      temperature_2m_min: dates.map((_, i) => 15 + i),
      precipitation_probability_max: dates.map((_, i) => i * 20),
      weather_code: dates.map((_, i) => dailyCodes[i % dailyCodes.length]),
      sunrise: dates.map((d) => `${d}T05:30`),
      sunset: dates.map((d) => `${d}T18:45`),
    },
  };
}

test('Windows 设备定位成功且 IP 在 80km 内时合并城市名并四舍五入至 0.1 度', async () => {
  const runCalls = [];
  const fetchCalls = [];
  const w = createWeather({
    platform: 'win32',
    timezone: 'Asia/Shanghai',
    now: () => Date.UTC(2026, 4, 1, 1, 0, 0),
    async run(file, args, opts) {
      runCalls.push({ file, args, opts });
      return { code: 0, stdout: JSON.stringify({ latitude: 31.2345, longitude: 121.4737 }) };
    },
    async fetch(url, init) {
      fetchCalls.push({ url, init });
      assert.equal(init.redirect, 'error');
      return jsonRes({
        success: true,
        city: 'Shanghai',
        country: 'China',
        latitude: 31.22,
        longitude: 121.46,
        timezone: { id: 'Asia/Shanghai' },
      });
    },
  });

  const res = await w.place();
  assert.equal(res.ok, true);
  assert.equal(res.source, 'device');
  assert.equal(res.sure, true);
  assert.equal(res.latitude, 31.2);
  assert.equal(res.longitude, 121.5);
  assert.equal(res.name, 'Shanghai');
  assert.equal(res.country, 'China');
  assert.equal(res.timezone, 'Asia/Shanghai');

  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0].file, 'powershell.exe');
  assert.deepEqual(runCalls[0].args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  const decoded = Buffer.from(runCalls[0].args[3], 'base64').toString('utf16le');
  assert.match(decoded, /System\.Device/);
  assert.match(decoded, /GeoCoordinateWatcher/);
  assert.match(decoded, /TryStart\(\$true,/);
  assert.ok(runCalls[0].opts.timeoutMs >= 5000);
  assert.equal(fetchCalls.length, 1);
});

test('Windows 设备坐标与 IP 相距超过 80km 时舍弃 IP 城市名', async () => {
  const w = createWeather({
    platform: 'win32',
    timezone: 'Asia/Shanghai',
    async run() {
      return { code: 0, stdout: JSON.stringify({ latitude: 31.23, longitude: 121.47 }) };
    },
    async fetch() {
      return jsonRes({
        success: true,
        city: 'Tokyo',
        country: 'Japan',
        latitude: 35.68,
        longitude: 139.69,
        timezone: { id: 'Asia/Tokyo' },
      });
    },
  });

  const res = await w.place();
  assert.equal(res.ok, true);
  assert.equal(res.source, 'device');
  assert.equal(res.sure, true);
  assert.equal(res.name, '');
  assert.equal(res.country, '');
  assert.equal(res.latitude, 31.2);
  assert.equal(res.longitude, 121.5);
});

test('Windows 定位关闭或失败时回退 IP，主 IP 失败时切换备用 IP', async () => {
  const urls = [];
  const w = createWeather({
    platform: 'win32',
    timezone: 'Asia/Shanghai',
    async run() {
      return { code: 0, stdout: '{"ok":false}' };
    },
    async fetch(url, init) {
      urls.push(url);
      assert.equal(init.redirect, 'error');
      if (url.includes('ipwho.is')) {
        return jsonRes({ success: false }, 200);
      }
      return jsonRes({
        city: 'Shenzhen',
        country: 'China',
        latitude: '22.5431',
        longitude: '114.0579',
        timezone: 'Asia/Shanghai',
      });
    },
  });

  const res = await w.place();
  assert.equal(res.ok, true);
  assert.equal(res.source, 'ip');
  assert.equal(res.sure, true);
  assert.equal(res.name, 'Shenzhen');
  assert.equal(res.latitude, 22.5);
  assert.equal(res.longitude, 114.1);
  assert.equal(urls.length, 2);
  assert.match(urls[0], /^https:\/\/ipwho\.is\//);
  assert.match(urls[1], /^https:\/\/get\.geojs\.io\//);
});

test('非 Windows 平台跳过系统定位直接走 IP，且跨时区代理时 sure=false', async () => {
  let runCalled = false;
  const w = createWeather({
    platform: 'linux',
    timezone: 'Asia/Shanghai',
    now: () => Date.UTC(2026, 6, 1, 12, 0, 0),
    async run() {
      runCalled = true;
      return { code: 0, stdout: '{}' };
    },
    async fetch() {
      return jsonRes({
        success: true,
        city: 'London',
        country: 'United Kingdom',
        latitude: 51.5085,
        longitude: -0.1257,
        timezone: { id: 'Europe/London' },
      });
    },
  });

  const res = await w.place();
  assert.equal(runCalled, false);
  assert.equal(res.ok, true);
  assert.equal(res.source, 'ip');
  assert.equal(res.sure, false);
  assert.equal(res.latitude, 51.5);
  assert.equal(res.longitude, -0.1);
});

test('同 UTC 偏移的不同 IANA 时区仍判 sure=true', async () => {
  const w = createWeather({
    platform: 'darwin',
    timezone: 'Asia/Shanghai',
    now: () => Date.UTC(2026, 1, 1, 0, 0, 0),
    async fetch() {
      return jsonRes({
        success: true,
        city: 'Singapore',
        country: 'Singapore',
        latitude: 1.35,
        longitude: 103.82,
        timezone: { id: 'Asia/Singapore' },
      });
    },
  });

  const res = await w.place();
  assert.equal(res.ok, true);
  assert.equal(res.sure, true);
});

test('place 缓存 6 小时，过期刷新，且失败不缓存', async () => {
  let clock = 1_000_000;
  let calls = 0;
  let fail = true;
  const w = createWeather({
    platform: 'linux',
    timezone: 'Asia/Shanghai',
    now: () => clock,
    async fetch() {
      calls++;
      if (fail) throw new Error('secret-internal-host:1234 ECONNREFUSED');
      return jsonRes({
        success: true,
        city: 'Hangzhou',
        country: 'China',
        latitude: 30.27,
        longitude: 120.15,
        timezone: { id: 'Asia/Shanghai' },
      });
    },
  });

  const r1 = await w.place();
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'location_unavailable');
  assert.doesNotMatch(r1.text, /secret-internal-host|ECONNREFUSED/);

  // 失败不缓存：开启成功后立刻重试生效
  fail = false;
  const r2 = await w.place();
  assert.equal(r2.ok, true);
  assert.equal(r2.name, 'Hangzhou');
  const callsAfterSuccess = calls;

  // 外部修改返回值不应污染缓存
  r2.name = 'Mutated';
  clock += 6 * 60 * 60 * 1000 - 1;
  const r3 = await w.place();
  assert.equal(r3.name, 'Hangzhou');
  assert.equal(calls, callsAfterSuccess);

  // 超过 6 小时重新请求
  clock += 1;
  await w.place();
  assert.equal(calls, callsAfterSuccess + 1);
});

test('forecast 指定地点查询、经纬度 0.1 度发出、days 钳位及 place_not_found', async () => {
  const seenUrls = [];
  const w = createWeather({
    platform: 'linux',
    timezone: 'Asia/Shanghai',
    async fetch(url, init) {
      seenUrls.push(url);
      assert.equal(init.redirect, 'error');
      if (url.includes('geocoding-api.open-meteo.com')) {
        if (url.includes('NowhereCity')) return jsonRes({ results: [] });
        return jsonRes({
          results: [
            {
              name: 'Tokyo',
              country: 'Japan',
              latitude: 35.6895,
              longitude: 139.6917,
              timezone: 'Asia/Tokyo',
            },
          ],
        });
      }
      return jsonRes(sampleWeather({ days: 7 }));
    },
  });

  const miss = await w.forecast({ place: 'NowhereCity', lang: 'en' });
  assert.equal(miss.ok, false);
  assert.equal(miss.code, 'place_not_found');
  assert.equal(miss.place, null);

  const hit = await w.forecast({ place: 'Tokyo', days: 99, lang: 'en' });
  assert.equal(hit.ok, true);
  assert.equal(hit.place.latitude, 35.7);
  assert.equal(hit.place.longitude, 139.7);
  assert.match(hit.text, /Tokyo/);
  assert.match(hit.text, /Open-Meteo/);
  assert.ok(hit.text.length <= 900);

  const fcUrl = seenUrls.find((u) => u.includes('api.open-meteo.com/v1/forecast'));
  assert.ok(fcUrl);
  const sp = new URL(fcUrl).searchParams;
  assert.equal(sp.get('latitude'), '35.7');
  assert.equal(sp.get('longitude'), '139.7');
  assert.equal(sp.get('timezone'), 'auto');
  assert.equal(sp.get('forecast_days'), '7');
});

test('forecast 自动定位在 sure=false 时带代理提示，清洗控制字符并限制地名与总长', async () => {
  const dirtyCity = 'Lon\x00don\r\n\t\u202E' + 'X'.repeat(80);
  const w = createWeather({
    platform: 'linux',
    timezone: 'Asia/Shanghai',
    now: () => Date.UTC(2026, 4, 1, 1, 0, 0),
    async fetch(url) {
      if (url.includes('ipwho.is')) {
        return jsonRes({
          success: true,
          city: dirtyCity,
          country: 'UK\x07\n' + 'Y'.repeat(80),
          latitude: 51.51,
          longitude: -0.12,
          timezone: { id: 'Europe/London' },
        });
      }
      return jsonRes(sampleWeather({ code: 99, dailyCodes: [99], days: 7 }));
    },
  });

  const zh = await w.forecast({ days: 7, lang: 'zh-CN' });
  assert.equal(zh.ok, true);
  assert.equal(zh.place.sure, false);
  assert.ok(zh.place.name.length <= 60);
  assert.ok(zh.place.country.length <= 60);
  assert.doesNotMatch(zh.place.name, /[\x00-\x1F\u202E]/);
  assert.match(zh.text, /IP估计/);
  assert.match(zh.text, /可能开了代理，位置不一定对，请顺带说明并让用户纠正/);
  assert.match(zh.text, /Open-Meteo/);
  assert.match(zh.text, /雷暴伴大冰雹/);
  assert.ok(zh.text.length <= 900);

  const en = await w.forecast({ days: 7, lang: 'en-US' });
  assert.equal(en.ok, true);
  assert.match(en.text, /IP estimate/);
  assert.match(en.text, /proxy\/VPN/i);
  assert.match(en.text, /Open-Meteo/);
  assert.match(en.text, /Thunderstorm w\/ heavy hail/);
  assert.ok(en.text.length <= 900);
});

test('全部 28 个 WMO 天气代码均正确映射为中英文文字，未知代码有兜底', async () => {
  const allCodes = [
    0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67,
    71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99,
  ];
  for (const code of allCodes) {
    const w = createWeather({
      platform: 'linux',
      async fetch(url) {
        if (url.includes('geocoding')) {
          return jsonRes({
            results: [{ name: 'Test', country: 'CN', latitude: 30, longitude: 120, timezone: 'Asia/Shanghai' }],
          });
        }
        return jsonRes(sampleWeather({ code, dailyCodes: [code], days: 1 }));
      },
    });
    const zh = await w.forecast({ place: 'Test', days: 1, lang: 'zh' });
    const en = await w.forecast({ place: 'Test', days: 1, lang: 'en' });
    assert.equal(zh.ok, true);
    assert.equal(en.ok, true);
    assert.doesNotMatch(zh.text, /未知天气/, `WMO ${code} zh missing`);
    assert.doesNotMatch(en.text, /Unknown/, `WMO ${code} en missing`);
  }

  const wUnknown = createWeather({
    platform: 'linux',
    async fetch(url) {
      if (url.includes('geocoding')) {
        return jsonRes({
          results: [{ name: 'Test', country: 'CN', latitude: 30, longitude: 120, timezone: 'Asia/Shanghai' }],
        });
      }
      return jsonRes(sampleWeather({ code: 999, dailyCodes: [999], days: 1 }));
    },
  });
  const zhU = await wUnknown.forecast({ place: 'Test', days: 1, lang: 'zh' });
  const enU = await wUnknown.forecast({ place: 'Test', days: 1, lang: 'en' });
  assert.match(zhU.text, /未知天气/);
  assert.match(enU.text, /Unknown/);
});

test('响应体超过 200KB（流式分块与 Content-Length）均被拒绝', async () => {
  let cancelled = false;
  let pulled = 0;
  const bigChunk = new Uint8Array(110 * 1024).fill(65);
  const w = createWeather({
    platform: 'linux',
    async fetch(url) {
      if (url.includes('ipwho.is')) {
        // 声明超 200KB 的 Content-Length
        return new Response('{}', {
          status: 200,
          headers: { 'content-length': String(200 * 1024 + 1) },
        });
      }
      // 无 Content-Length 的持续分块流，超 200KB 应立刻取消拉取
      const stream = new ReadableStream({
        pull(controller) {
          pulled++;
          controller.enqueue(bigChunk);
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    },
  });

  const res = await w.place();
  assert.equal(res.ok, false);
  assert.equal(res.code, 'location_unavailable');
  assert.equal(cancelled, true);
  assert.ok(pulled <= 3);
});

test('Windows 设备定位成功但 IP 均失败时仍返回设备坐标，forecast 标注本机定位', async () => {
  const w = createWeather({
    platform: 'win32',
    timezone: 'Asia/Shanghai',
    async run() {
      return { code: 0, stdout: JSON.stringify({ latitude: 39.9042, longitude: 116.4074 }) };
    },
    async fetch(url) {
      if (url.includes('api.open-meteo.com')) {
        return jsonRes(sampleWeather({ days: 2 }));
      }
      return jsonRes({}, 503);
    },
  });

  const fc = await w.forecast({ days: 2, lang: 'zh' });
  assert.equal(fc.ok, true);
  assert.equal(fc.place.source, 'device');
  assert.equal(fc.place.sure, true);
  assert.equal(fc.place.name, '');
  assert.equal(fc.place.latitude, 39.9);
  assert.equal(fc.place.longitude, 116.4);
  assert.match(fc.text, /39\.9, 116\.4/);
  assert.match(fc.text, /本机定位/);
  assert.doesNotMatch(fc.text, /代理/);
});

test('不可信返回字段类型错误时安全失败且不泄露异常原文', async () => {
  const w = createWeather({
    platform: 'linux',
    async fetch(url) {
      if (url.includes('geocoding')) {
        return jsonRes({
          results: [{ name: 'Bad', country: 'XX', latitude: 10, longitude: 20, timezone: 'UTC' }],
        });
      }
      return jsonRes({
        current: { temperature_2m: 'not-a-number' },
        daily: { time: 'bad' },
      });
    },
  });

  const res = await w.forecast({ place: 'Bad', lang: 'zh' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'weather_unavailable');
  assert.doesNotMatch(res.text, /TypeError|JSON|stack/i);
});

test('8 秒超时触发后回退下一个源且不抛 AbortError', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const w = createWeather({
    platform: 'linux',
    timezone: 'Asia/Shanghai',
    fetch(url, init) {
      calls++;
      if (calls === 1) {
        // 挂起不返回，等 8 秒超时触发
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new DOMException('timeout', 'AbortError')));
        });
      }
      return Promise.resolve(
        jsonRes({
          city: 'Chengdu',
          country: 'China',
          latitude: '30.65',
          longitude: '104.06',
          timezone: 'Asia/Shanghai',
        }),
      );
    },
  });

  const p = w.place();
  await Promise.resolve();
  t.mock.timers.tick(8_000);
  const res = await p;
  assert.equal(res.ok, true);
  assert.equal(res.name, 'Chengdu');
  assert.equal(calls, 2);
});

test('signal 取消时立即抛 AbortError（预取消、run 阶段、fetch 阶段）', async () => {
  // 1. 预取消
  const preAc = new AbortController();
  preAc.abort();
  const w1 = createWeather({
    platform: 'linux',
    fetch() {
      throw new Error('should not be called');
    },
  });
  await assert.rejects(() => w1.place({ signal: preAc.signal }), { name: 'AbortError' });
  await assert.rejects(() => w1.forecast({ place: 'Tokyo', signal: preAc.signal }), { name: 'AbortError' });

  // 2. run 阶段取消
  const runAc = new AbortController();
  const w2 = createWeather({
    platform: 'win32',
    run() {
      return new Promise(() => {}); // 永不结束
    },
    fetch() {
      throw new Error('should not reach fetch');
    },
  });
  const pRun = w2.place({ signal: runAc.signal });
  runAc.abort();
  await assert.rejects(() => pRun, { name: 'AbortError' });

  // 3. fetch 阶段取消（即使 mock fetch 未监听 signal）
  const fetchAc = new AbortController();
  const w3 = createWeather({
    platform: 'linux',
    fetch() {
      return new Promise(() => {}); // 不监听 signal 的假 fetch
    },
  });
  const pFetch = w3.forecast({ place: 'Tokyo', signal: fetchAc.signal });
  fetchAc.abort();
  await assert.rejects(() => pFetch, { name: 'AbortError' });
});

test('工具只收用户说过的地名，猜的城市挡回去', async () => {
  const { createWeatherTool, asksWeather, placeNames } = await import('./weather.mjs');
  const asked = [];
  const tool = createWeatherTool({ weather: { forecast: async (o) => (asked.push(o.place), { ok: true, text: 'ok' }) }, said: () => '杭州明天下雨吗' });
  assert.equal((await tool.run({ place: '北京' })).code, 'bad_args');
  assert.equal((await tool.run({ place: '杭州市' })).ok, true);
  assert.equal((await tool.run({})).ok, true);
  assert.deepEqual(asked, ['杭州市', undefined]);
  const strict = createWeatherTool({ weather: { forecast: async () => assert.fail('不该发出去') }, said: () => 'discuss hunter2xyz in D:/项目_a/b', on: () => true });
  for (const place of ['hunter2xyz', 'us', '项目_a', 'D:/项目']) assert.equal((await strict.run({ place })).code, 'bad_args', place);
  assert.equal((await createWeatherTool({ weather: {}, said: () => '', on: () => false }).run({})).code, 'web_off');
  for (const s of ['明天要带伞吗', '我在哪个城市', 'will it rain today', '每天给我播报每日天气', '明天穿什么', 'should I wear a coat tomorrow']) assert.ok(asksWeather(s), s);
  for (const s of ['改一下标题', '训练神经网络', 'explain brain drain', 'sales forecast for Q4', '这个角是几度', 'CPU 现在多少度', '经济降温了吗', 'where am i in the codebase']) assert.ok(!asksWeather(s), s);
  assert.deepEqual(placeNames('New York'), ['New York']);
  assert.deepEqual(placeNames('北京市'), ['北京市', '北京']);
});
