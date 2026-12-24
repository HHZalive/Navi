'use strict';

/**
 * 联网查询工具：实时天气走 Open-Meteo，其他信息走 Bing RSS。
 * 不依赖 API Key，不启动浏览器，也不操作桌面。
 */

const WEB_SEARCH_TOOL = {
  type: 'function',
  function: {
    name: 'web_search',
    description: '联网查询实时或未知信息（天气、新闻、汇率、赛事、价格、最新事实等）。需要这类信息时优先调用它，并依据返回结果直接回答；不要为了查询这类信息打开浏览器或操控桌面。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索词或自然语言问题，例如“广州今天天气”“上海明天会下雨吗”“今天的科技新闻”',
        },
        location: {
          type: 'string',
          description: '可选；查询天气时的城市或地区名，例如“广州”“东京”。不填则从 query 中提取。',
        },
      },
      required: ['query'],
    },
  },
};

const WEATHER_CODE_TEXT = {
  0: '晴',
  1: '大部晴朗',
  2: '多云',
  3: '阴',
  45: '雾',
  48: '雾凇',
  51: '小毛毛雨',
  53: '毛毛雨',
  55: '大毛毛雨',
  56: '冻毛毛雨',
  57: '强冻毛毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  66: '冻雨',
  67: '强冻雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  77: '米雪',
  80: '小阵雨',
  81: '中阵雨',
  82: '强阵雨',
  85: '小阵雪',
  86: '大阵雪',
  95: '雷暴',
  96: '雷暴伴小冰雹',
  99: '雷暴伴大冰雹',
};

function weatherText(code) {
  const n = Number(code);
  return Object.prototype.hasOwnProperty.call(WEATHER_CODE_TEXT, n) ? WEATHER_CODE_TEXT[n] : `天气代码 ${code}`;
}

function withUnit(value, unit) {
  if (value === null || value === undefined || value === '') return '';
  return `${value}${unit}`;
}

function decodeHtml(input) {
  return String(input || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function stripHtml(input) {
  return decodeHtml(String(input || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function isWeatherQuery(query) {
  return /(天气|气温|温度|下雨|下雪|台风|冷不冷|热不热|weather|forecast|temperature|rain|snow)/i.test(String(query || ''));
}

function extractWeatherLocation(query) {
  let text = String(query || '').replace(/[?？!！。.,，:：;；]/g, ' ');
  const zhTokens = [
    '帮我查一下', '帮我查', '请查一下', '请查', '查一下', '查询', '看看', '告诉我',
    '天气预报', '天气', '气温', '温度', '预报',
    '未来一周', '未来7天', '未来三天', '未来3天', '未来几天', '这周', '本周', '下周', '这几天', '一周', '7天', '三天', '3天',
    '今天', '明天', '后天', '现在', '目前', '实时', '当前', '最近', '未来',
    '会下雨吗', '下雨吗', '会下雪吗', '下雪吗', '怎么样', '如何', '多少度', '冷不冷', '热不热',
  ];
  for (const token of zhTokens) {
    text = text.split(token).join(' ');
  }
  text = text.replace(/[的了吗呢呀啊吧]/g, ' ');
  text = text.replace(/\b(what(?:'s| is)?|how(?:'s| is)?|please|tell me|check|the|weather|forecast|temperature|today|tomorrow|now|current|in|for|at|like)\b/gi, ' ');
  return text.replace(/\s+/g, ' ').trim().slice(0, 80);
}

async function fetchText(url, { signal, timeoutMs = 12000, headers = {}, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持网络请求。');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => controller.abort(signal && signal.reason ? signal.reason : new Error('aborted'));
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        ...headers,
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function fetchWeather(location, { signal, fetchImpl } = {}) {
  const place = String(location || '').trim().slice(0, 100);
  if (!place) return null;
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1&language=zh&format=json`;
  const geo = JSON.parse(await fetchText(geoUrl, { signal, fetchImpl, timeoutMs: 10000 }));
  const hit = geo && Array.isArray(geo.results) && geo.results[0] ? geo.results[0] : null;
  if (!hit) return null;

  const params = new URLSearchParams({
    latitude: String(hit.latitude),
    longitude: String(hit.longitude),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m',
    daily: 'temperature_2m_max,temperature_2m_min,weather_code',
    forecast_days: '7',
    timezone: 'auto',
  });
  const forecast = JSON.parse(await fetchText(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, { signal, fetchImpl, timeoutMs: 12000 }));
  const cur = forecast && forecast.current ? forecast.current : {};
  const daily = forecast && forecast.daily ? forecast.daily : {};
  const days = Array.isArray(daily.time) ? daily.time.slice(0, 7).map((date, index) => ({
    date,
    weather: weatherText((daily.weather_code || [])[index]),
    min: withUnit((daily.temperature_2m_min || [])[index], '°C'),
    max: withUnit((daily.temperature_2m_max || [])[index], '°C'),
  })) : [];
  const area = [hit.name, hit.admin1, hit.country]
    .filter((value, index, list) => value && list.indexOf(value) === index)
    .join('，');
  return {
    ok: true,
    type: 'weather',
    location: area || place,
    updatedAt: cur.time || '',
    current: {
      temperature: withUnit(cur.temperature_2m, '°C'),
      feelsLike: withUnit(cur.apparent_temperature, '°C'),
      humidity: withUnit(cur.relative_humidity_2m, '%'),
      condition: weatherText(cur.weather_code),
      wind: withUnit(cur.wind_speed_10m, ' km/h'),
    },
    daily: days,
    source: 'Open-Meteo（open-meteo.com）',
    instruction: '直接依据以上天气数据回答，例如“我查到 xx 的天气，是……”，不要打开浏览器或操作桌面；数据缺少的部分只说明缺少的范围（例如“仅返回了 7 天数据，其余无法确认”），不做额外解释。',
  };
}

function readTag(block, tag) {
  const matched = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block);
  return matched ? stripHtml(matched[1]) : '';
}

function readLink(block) {
  const matched = /<link[^>]*>([\s\S]*?)<\/link>/i.exec(block);
  return matched ? decodeHtml(matched[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : '';
}

async function searchBing(query, { signal, fetchImpl } = {}) {
  const url = `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}&setlang=zh-Hans`;
  const xml = await fetchText(url, {
    signal,
    fetchImpl,
    timeoutMs: 12000,
    headers: { Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8' },
  });
  const results = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let matched;
  while ((matched = itemRe.exec(xml)) && results.length < 5) {
    const block = matched[1];
    const title = readTag(block, 'title');
    const link = readLink(block);
    const snippet = readTag(block, 'description');
    if (title || snippet) results.push({ title, url: link, snippet });
  }
  if (!results.length) {
    return { ok: false, error: '搜索服务没有返回结果，请换一个更具体的关键词，或直接说明缺少的信息。' };
  }
  return {
    ok: true,
    type: 'search',
    query,
    results,
    source: 'Bing RSS（bing.com）',
    instruction: '依据以上摘要直接回答；摘要缺少的部分只说明缺少的范围，不要为此打开浏览器，不做额外解释。',
  };
}

async function webSearch(query, options = {}) {
  const q = String(query || '').trim().slice(0, 500);
  if (!q) return { ok: false, error: '缺少搜索关键词。' };
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const signal = options.signal;
  const explicitLocation = String(options.location || '').trim().slice(0, 100);
  try {
    if (explicitLocation || isWeatherQuery(q)) {
      const place = explicitLocation || extractWeatherLocation(q);
      if (place) {
        try {
          const weather = await fetchWeather(place, { signal, fetchImpl });
          if (weather) return weather;
        } catch (err) {
          // 天气服务不可用或找不到城市时继续走通用搜索。
        }
      }
    }
    return await searchBing(q, { signal, fetchImpl });
  } catch (err) {
    if (err && (err.name === 'AbortError' || /aborted|timeout/i.test(String(err.message || '')))) {
      return { ok: false, error: '联网查询超时或已取消。' };
    }
    return { ok: false, error: `联网查询失败：${err && err.message ? err.message : '未知错误'}` };
  }
}

module.exports = {
  WEB_SEARCH_TOOL,
  webSearch,
  isWeatherQuery,
  extractWeatherLocation,
};