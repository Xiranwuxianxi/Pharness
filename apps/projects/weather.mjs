import { execFile } from 'node:child_process';

const TIMEOUT_MS = 8_000;
const MAX_BYTES = 200 * 1024;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_NAME_LEN = 60;
const MAX_TEXT_LEN = 900;
const DEVICE_IP_MATCH_KM = 80;
const PS_TIMEOUT_MS = 6_500; // TryStart 最多 5 秒，留出进程启停余量

// 禁止弹窗与进度输出，失败或未知坐标时不输出 NaN 避免非法 JSON
const PS_LOC_SCRIPT = [
  "$ProgressPreference='SilentlyContinue'",
  'Add-Type -AssemblyName System.Device',
  '$w=New-Object System.Device.Location.GeoCoordinateWatcher',
  'try{',
  '$ok=$w.TryStart($true,[TimeSpan]::FromMilliseconds(5000))',
  '$c=$w.Position.Location',
  "if($ok -and $w.Status -eq 'Ready' -and -not $c.IsUnknown){",
  '@{latitude=$c.Latitude;longitude=$c.Longitude}|ConvertTo-Json -Compress',
  "}else{'{\"ok\":false}'}",
  '}finally{$w.Stop();$w.Dispose()}',
].join(';');

const PS_LOC_CMD = Buffer.from(PS_LOC_SCRIPT, 'utf16le').toString('base64');

const WMO_CODES = Object.freeze({
  0: ['晴', 'Clear sky'],
  1: ['大部晴朗', 'Mainly clear'],
  2: ['多云', 'Partly cloudy'],
  3: ['阴', 'Overcast'],
  45: ['雾', 'Fog'],
  48: ['冻雾', 'Rime fog'],
  51: ['小毛毛雨', 'Light drizzle'],
  53: ['中毛毛雨', 'Moderate drizzle'],
  55: ['浓毛毛雨', 'Dense drizzle'],
  56: ['轻冻毛毛雨', 'Light freezing drizzle'],
  57: ['浓冻毛毛雨', 'Dense freezing drizzle'],
  61: ['小雨', 'Slight rain'],
  63: ['中雨', 'Moderate rain'],
  65: ['大雨', 'Heavy rain'],
  66: ['轻冻雨', 'Light freezing rain'],
  67: ['强冻雨', 'Heavy freezing rain'],
  71: ['小雪', 'Slight snow'],
  73: ['中雪', 'Moderate snow'],
  75: ['大雪', 'Heavy snow'],
  77: ['雪粒', 'Snow grains'],
  80: ['小阵雨', 'Slight showers'],
  81: ['中阵雨', 'Moderate showers'],
  82: ['强阵雨', 'Violent showers'],
  85: ['小阵雪', 'Slight snow showers'],
  86: ['强阵雪', 'Heavy snow showers'],
  95: ['雷暴', 'Thunderstorm'],
  96: ['雷暴伴小冰雹', 'Thunderstorm w/ slight hail'],
  99: ['雷暴伴大冰雹', 'Thunderstorm w/ heavy hail'],
});

const DIRS_ZH = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
const DIRS_EN = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

// 实测均无重定向、免费 HTTPS 免密钥、在中国网络下较可能连通
const IP_PROVIDERS = [
  {
    url: 'https://ipwho.is/',
    parse(d) {
      if (d.success !== true) return null;
      const lat = toCoord(d.latitude, -90, 90, false);
      const lon = toCoord(d.longitude, -180, 180, false);
      if (lat === null || lon === null) return null;
      const tz = isObj(d.timezone) ? cleanTz(d.timezone.id) : '';
      return {
        name: cleanName(d.city),
        country: cleanName(d.country),
        latitude: roundCoord(lat),
        longitude: roundCoord(lon),
        timezone: tz,
      };
    },
  },
  {
    url: 'https://get.geojs.io/v1/ip/geo.json',
    parse(d) {
      // geojs 经纬度为数字字符串
      const lat = toCoord(d.latitude, -90, 90, true);
      const lon = toCoord(d.longitude, -180, 180, true);
      if (lat === null || lon === null) return null;
      return {
        name: cleanName(d.city),
        country: cleanName(d.country),
        latitude: roundCoord(lat),
        longitude: roundCoord(lon),
        timezone: cleanTz(d.timezone),
      };
    },
  },
];

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

function isAbort(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function toCoord(v, min, max, allowStr) {
  const n = allowStr && typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return isNum(n) && n >= min && n <= max ? n : null;
}

function roundCoord(n) {
  const r = Math.round(n * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function cleanName(v, max = MAX_NAME_LEN) {
  if (typeof v !== 'string') return '';
  // 去掉控制字符与双向排版符，防止提示词注入或终端污染
  const s = v
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].slice(0, max).join('');
}

function cleanTz(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!/^[A-Za-z0-9_+\-/]{1,64}$/.test(s)) return '';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: s });
    return s;
  } catch {
    return '';
  }
}

function utcOffsetMin(tz, ms) {
  if (!tz) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const m = {};
    for (const p of parts) m[p.type] = p.value;
    const asUtc = Date.UTC(+m.year, +m.month - 1, +m.day, +m.hour % 24, +m.minute, +m.second);
    return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
  } catch {
    return null;
  }
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isEn(lang) {
  return /^en\b/i.test(String(lang || ''));
}

function clampDays(days) {
  if (days === undefined || days === null) return 3;
  const n = Math.trunc(Number(days));
  if (!Number.isFinite(n)) return 3;
  return Math.min(7, Math.max(1, n));
}

export function placeNames(q) {
  const cut = (s) => s.replace(/(?:特别行政区|自治区|自治州|省|市|区|县)$/, '');
  const out = [q, cut(q)];
  if (!/[\u4e00-\u9fff]/.test(q)) return [q];
  const parts = q.split(/(?<=省|市|自治区)|[\s,，]+/).filter(Boolean);
  if (parts.length > 1) out.push(...parts.toReversed().map(cut));
  else if (/^[\u4e00-\u9fff]{4,}[区县]$/.test(q)) out.push(q.slice(0, 2));
  return [...new Set(out)].filter((s) => s.length > 1).slice(0, 4);
}

function wmoText(code, en) {
  const pair = isNum(code) ? WMO_CODES[code] : undefined;
  return pair ? pair[en ? 1 : 0] : en ? 'Unknown' : '未知天气';
}

function windDir(deg, en) {
  if (!isNum(deg)) return '';
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return (en ? DIRS_EN : DIRS_ZH)[idx];
}

function fmtIsoDate(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
}

function fmtIsoTime(v) {
  if (typeof v !== 'string') return '';
  const m = /^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})/.exec(v);
  return m ? m[1] : '';
}

function fmtIsoDateTime(v) {
  if (typeof v !== 'string') return '';
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(v);
  return m ? `${m[1]} ${m[2]}` : '';
}

// 即使底层 fetch/run 未监听 signal，取消也能立即中断等待
function raceAbort(promise, signal) {
  throwIfAborted(signal);
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

function defaultRun(file, args, { timeoutMs = PS_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, maxBuffer: MAX_BYTES, windowsHide: true, encoding: 'utf8' },
      (err, stdout) => {
        resolve({
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          stdout: typeof stdout === 'string' ? stdout : '',
        });
      },
    );
  });
}

async function readLimitedText(res, signal) {
  const lenHeader = res.headers?.get?.('content-length');
  if (lenHeader !== null && lenHeader !== undefined) {
    const cl = Number(lenHeader);
    if (Number.isFinite(cl) && cl > MAX_BYTES) {
      res.body?.cancel?.().catch(() => {});
      return null;
    }
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const dec = new TextDecoder('utf-8');
    let total = 0;
    let out = '';
    try {
      while (true) {
        const { done, value } = await raceAbort(reader.read(), signal);
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BYTES) {
          reader.cancel().catch(() => {});
          return null;
        }
        out += dec.decode(value, { stream: true });
      }
      return out + dec.decode();
    } catch (err) {
      reader.cancel().catch(() => {});
      throw err;
    }
  }
  if (typeof res.text === 'function') {
    const txt = await raceAbort(res.text(), signal);
    if (typeof txt !== 'string' || Buffer.byteLength(txt, 'utf8') > MAX_BYTES) return null;
    return txt;
  }
  return null;
}

async function fetchJson(fetchFn, url, signal) {
  throwIfAborted(signal);
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, TIMEOUT_MS);
  const onAbort = () => ac.abort(abortError());
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await raceAbort(
      fetchFn(url, {
        signal: ac.signal,
        redirect: 'error',
        headers: { Accept: 'application/json' },
      }),
      ac.signal,
    );
    if (!res || !res.ok) return null;
    const raw = await readLimitedText(res, ac.signal);
    if (raw === null) return null;
    const data = JSON.parse(raw);
    return isObj(data) ? data : null;
  } catch (err) {
    // 区分外部取消与内部 8 秒超时：只有外部取消才抛 AbortError
    if (signal?.aborted) throw abortError();
    if (timedOut) return null;
    if (isAbort(err)) throw abortError();
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function readDeviceLocation(runFn, signal) {
  throwIfAborted(signal);
  try {
    const res = await raceAbort(
      runFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', PS_LOC_CMD], {
        timeoutMs: PS_TIMEOUT_MS,
      }),
      signal,
    );
    if (!res || res.code !== 0 || typeof res.stdout !== 'string') return null;
    if (Buffer.byteLength(res.stdout, 'utf8') > MAX_BYTES) return null;
    const data = JSON.parse(res.stdout.trim());
    if (!isObj(data)) return null;
    const lat = toCoord(data.latitude, -90, 90, false);
    const lon = toCoord(data.longitude, -180, 180, false);
    if (lat === null || lon === null) return null;
    return { latitude: roundCoord(lat), longitude: roundCoord(lon) };
  } catch (err) {
    if (signal?.aborted || isAbort(err)) throw abortError();
    return null;
  }
}

async function fetchIpLocation(fetchFn, signal) {
  for (const provider of IP_PROVIDERS) {
    throwIfAborted(signal);
    const data = await fetchJson(fetchFn, provider.url, signal);
    if (!data) continue;
    const parsed = provider.parse(data);
    if (parsed) return parsed;
  }
  return null;
}

function formatForecastText({ loc, data, days, en, nowMs }) {
  const cur = data.current;
  const daily = data.daily;
  const tz = cleanTz(data.timezone) || loc.timezone;
  const label = [loc.name, loc.country].filter(Boolean).join(', ') || `${loc.latitude}, ${loc.longitude}`;
  const srcText =
    loc.source === 'device'
      ? en ? 'device location' : '本机定位'
      : loc.source === 'ip'
        ? en ? 'IP estimate' : 'IP估计'
        : en ? 'requested place' : '指定地点';
  const curTime = fmtIsoDateTime(cur.time) || new Date(nowMs).toISOString().slice(0, 16).replace('T', ' ');

  const head = en ? `Location: ${label} (${srcText})` : `地点：${label}（${srcText}）`;
  const warn =
    loc.sure === false
      ? en
        ? 'Note: Possible proxy/VPN; location may be inaccurate—mention this and ask the user to correct it.'
        : '注意：可能开了代理，位置不一定对，请顺带说明并让用户纠正。'
      : '';
  const dir = windDir(cur.wind_direction_10m, en);
  const wmoNow = wmoText(cur.weather_code, en);
  const curLine = en
    ? `Now: ${wmoNow}, ${cur.temperature_2m}°C (feels ${cur.apparent_temperature}°C), RH ${cur.relative_humidity_2m}%, wind ${dir ? `${dir} ` : ''}${cur.wind_speed_10m}km/h`
    : `当前：${wmoNow}，${cur.temperature_2m}°C（体感${cur.apparent_temperature}°C），湿度${cur.relative_humidity_2m}%，风${dir}${cur.wind_speed_10m}km/h`;
  const foot = en
    ? `Source: Open-Meteo (${curTime}${tz ? ` ${tz}` : ''})`
    : `数据来源：Open-Meteo（${curTime}${tz ? ` ${tz}` : ''}）`;

  const dayLines = [];
  const total = Math.min(days, daily.time.length);
  for (let i = 0; i < total; i++) {
    const dt = fmtIsoDate(daily.time[i]);
    const hi = daily.temperature_2m_max[i];
    const lo = daily.temperature_2m_min[i];
    if (!dt || !isNum(hi) || !isNum(lo)) continue;
    const wmo = wmoText(daily.weather_code[i], en);
    const pop = daily.precipitation_probability_max?.[i];
    const sr = fmtIsoTime(daily.sunrise?.[i]);
    const ss = fmtIsoTime(daily.sunset?.[i]);
    // 第一行永远是当地的今天；写明白，模型才不会错一天。
    const day = (en ? ['Today ', 'Tomorrow '] : ['今天 ', '明天 '])[i] ?? '';
    if (en) {
      let line = `${day}${dt} ${wmo} ${lo}~${hi}°C`;
      if (isNum(pop)) line += ` rain ${pop}%`;
      if (sr && ss) line += ` sun ${sr}-${ss}`;
      dayLines.push(line);
    } else {
      let line = `${day}${dt} ${wmo} ${lo}~${hi}°C`;
      if (isNum(pop)) line += ` 降水${pop}%`;
      if (sr && ss) line += ` 日出${sr} 日落${ss}`;
      dayLines.push(line);
    }
  }

  // 保头、警告、当前与来源尾注完整，超 900 字时仅裁剪末尾预报行
  const prefix = [head, warn, curLine].filter(Boolean);
  const kept = [];
  for (const line of dayLines) {
    const candidate = [...prefix, ...kept, line, foot].join('\n');
    if (candidate.length > MAX_TEXT_LEN) break;
    kept.push(line);
  }
  const text = [...prefix, ...kept, foot].join('\n');
  return text.length <= MAX_TEXT_LEN ? text : text.slice(0, MAX_TEXT_LEN);
}

function validateWeather(data) {
  if (!isObj(data) || !isObj(data.current) || !isObj(data.daily)) return false;
  const c = data.current;
  if (
    !isNum(c.temperature_2m) ||
    !isNum(c.apparent_temperature) ||
    !isNum(c.relative_humidity_2m) ||
    !isNum(c.wind_speed_10m) ||
    !isNum(c.weather_code)
  ) {
    return false;
  }
  const d = data.daily;
  return (
    Array.isArray(d.time) &&
    d.time.length > 0 &&
    Array.isArray(d.temperature_2m_max) &&
    Array.isArray(d.temperature_2m_min) &&
    Array.isArray(d.weather_code)
  );
}

export function createWeather({
  fetch = globalThis.fetch,
  run = defaultRun,
  platform = process.platform,
  now = Date.now,
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
} = {}) {
  const localTz = cleanTz(timezone);
  let cache = null;

  async function place({ signal, lang } = {}) {
    throwIfAborted(signal);
    const ts = now();
    if (cache && ts >= cache.at && ts - cache.at < CACHE_TTL_MS) {
      return { ...cache.value };
    }

    const dev = platform === 'win32' ? await readDeviceLocation(run, signal) : null;
    const ip = await fetchIpLocation(fetch, signal);

    let result;
    if (dev) {
      const near =
        ip !== null &&
        distanceKm(dev.latitude, dev.longitude, ip.latitude, ip.longitude) <= DEVICE_IP_MATCH_KM;
      result = {
        ok: true,
        name: near ? ip.name : '',
        country: near ? ip.country : '',
        latitude: dev.latitude,
        longitude: dev.longitude,
        source: 'device',
        sure: true,
        timezone: localTz || (near ? ip.timezone : ''),
      };
    } else if (ip) {
      const curNow = now();
      const localOff = utcOffsetMin(localTz, curNow);
      const ipOff = utcOffsetMin(ip.timezone, curNow);
      const sure = !(localOff !== null && ipOff !== null && localOff !== ipOff);
      result = {
        ok: true,
        name: ip.name,
        country: ip.country,
        latitude: ip.latitude,
        longitude: ip.longitude,
        source: 'ip',
        sure,
        timezone: ip.timezone,
      };
    } else {
      return {
        ok: false,
        code: 'location_unavailable',
        text: isEn(lang) ? 'Unable to determine location.' : '无法确定当前位置。',
      };
    }

    cache = { at: now(), value: result };
    return { ...result };
  }

  async function forecast({ place: queryName, days, signal, lang } = {}) {
    throwIfAborted(signal);
    const en = isEn(lang);
    const count = clampDays(days);

    let loc;
    if (typeof queryName === 'string' && queryName.trim() !== '') {
      const q = cleanName(queryName);
      if (!q) {
        return {
          ok: false,
          code: 'place_not_found',
          text: en ? 'Place not found.' : '未找到该地点。',
          place: null,
        };
      }
      let geo = null;
      // “北京市”“杭州西湖区”这类写法地名库里没有，逐步换成更短的说法再查。
      for (const name of placeNames(q)) {
        const url =
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}` +
          `&count=1&language=${en ? 'en' : 'zh'}&format=json`;
        const found = await fetchJson(fetch, url, signal);
        geo = found ?? geo;
        if (!found || found.results?.length) break;
      }
      if (!geo) {
        return {
          ok: false,
          code: 'weather_unavailable',
          text: en ? 'Failed to look up place.' : '地点查询失败。',
          place: null,
        };
      }
      const hit = Array.isArray(geo.results) && isObj(geo.results[0]) ? geo.results[0] : null;
      const lat = hit ? toCoord(hit.latitude, -90, 90, false) : null;
      const lon = hit ? toCoord(hit.longitude, -180, 180, false) : null;
      if (lat === null || lon === null) {
        return {
          ok: false,
          code: 'place_not_found',
          text: en ? 'Place not found.' : '未找到该地点。',
          place: null,
        };
      }
      loc = {
        name: cleanName(hit.name) || q,
        // 同名的地方不少，带上省份，查错了看得出来。
        country: [hit.admin1, hit.country].map((v) => cleanName(v)).filter((v) => v && v !== cleanName(hit.name)).join(', '),
        latitude: roundCoord(lat),
        longitude: roundCoord(lon),
        source: 'query',
        sure: true,
        timezone: cleanTz(hit.timezone),
      };
    } else {
      const p = await place({ signal, lang });
      if (!p.ok) return { ok: false, code: p.code, text: p.text, place: null };
      loc = {
        name: p.name,
        country: p.country,
        latitude: p.latitude,
        longitude: p.longitude,
        source: p.source,
        sure: p.sure,
        timezone: p.timezone,
      };
    }

    // 发出前已保证坐标四舍五入至 0.1 度，保护隐私
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
      '&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_direction_10m,weather_code' +
      '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,sunrise,sunset' +
      `&timezone=auto&forecast_days=${count}`;

    const data = await fetchJson(fetch, url, signal);
    if (!validateWeather(data)) {
      return {
        ok: false,
        code: 'weather_unavailable',
        text: en ? 'Weather data unavailable.' : '暂时无法获取天气数据。',
        place: loc,
      };
    }

    const outPlace = { ...loc, timezone: cleanTz(data.timezone) || loc.timezone };
    const text = formatForecastText({ loc: outPlace, data, days: count, en, nowMs: now() });
    return { ok: true, text, place: outPlace };
  }

  return { place, forecast };
}

const SAYS_WEATHER = new RegExp([
  '天气|气温|下雨|下雪|带伞',
  '(?:今天|明天|后天|周末|这周|最近|外面|出门|早上|晚上).{0,6}(?:几度|多少度|降温|冷不冷|热不热|穿什么|穿多少)',
  '我(?:现在)?在哪(?:里|儿|个城市)?[?？。!！]*$',
  '\\b(?:weather|raining|rainy|snowing|snowy|will it (?:rain|snow)|(?:need|bring|take) an umbrella)\\b',
  '\\b(?:temperature|how (?:hot|cold|warm)|wear)\\b.{0,20}\\b(?:outside|today|tonight|tomorrow)\\b',
  '\\b(?:wh(?:at|ich) city am i in|where am i(?: now)?[?.!]*$)',
].join('|'), 'i');
export const asksWeather = (text) => SAYS_WEATHER.test(String(text ?? ''));

// 地名只有文字：带数字、斜杠、下划线的是口令、路径或代号。英文要整个词对上。
const named = (name, text) => {
  if (!/^\p{L}[\p{L}\p{M}\s.,，'’·-]*$/u.test(name)) return false;
  const low = text.toLowerCase();
  return placeNames(name.toLowerCase()).slice(0, 2).some((n) => {
    for (let i = low.indexOf(n); i >= 0; i = low.indexOf(n, i + 1))
      if (!/[a-z]/.test(n) || (!/[\p{L}\p{N}_]/u.test(low[i - 1] ?? '') && !/[\p{L}\p{N}_]/u.test(low[i + n.length] ?? ''))) return true;
    return false;
  });
};

/**
 * said：用户自己写过的话。地名只收用户说过的：模型会随口猜一个城市，内容也不会借地名流出去。
 */
export function createWeatherTool({ weather, said, on = () => true, lang = 'zh' }) {
  return {
    name: 'weather',
    description:
      'Current weather and forecast. Leave place out to use where this computer is: the host finds the city itself, so never ask the user which city. ' +
      'Give place only when the user named one, exactly as they wrote it; never guess one. The reply also says which city this is. ' +
      'Scheduled runs have this tool too: for a daily weather report just create the scheduled task, whose text says to call the weather tool without a place unless one was named. Do not open a website for weather.',
    timeoutMs: 45_000,
    parameters: {
      type: 'object',
      properties: {
        place: { type: 'string', maxLength: 60 },
        days: { type: 'integer', minimum: 1, maximum: 7 },
      },
      additionalProperties: false,
    },
    async run({ place, days } = {}, { signal } = {}) {
      const name = String(place ?? '').trim();
      if (!on()) return { ok: false, code: 'web_off', text: 'Web access is turned off in Settings, so the weather cannot be looked up.' };
      if (name && !named(name, said()))
        return { ok: false, code: 'bad_args', text: 'The user did not name this place. Call again without place to use where they are, or copy the place exactly as they wrote it.' };
      const r = await weather.forecast({ place: name || undefined, days, signal, lang });
      return { ok: r.ok, code: r.code ?? '', text: r.text };
    },
  };
}
