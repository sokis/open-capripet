// weather.js — 天气状态与场景化提示。
//
// 数据源：Open-Meteo（公开、免密钥、无需 OAuth）。
// 稳定策略：网络超时 6s → 回落磁盘缓存 → 再失败返回 null，绝不阻塞启动、绝不刷错误弹窗。
// 所有展示文案由「天气 × 当前场景」推导，而不是无条件播报天气。
'use strict';

const https = require('https');
const { clamp } = require('./util');

const RAIN_CODES = new Set([51, 53, 55, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
// WMO 雷暴码：95 雷雨 / 96 雷雨伴冰雹 / 99 强雷雨。雷暴同时算降水与「打雷」。
const STORM_CODES = new Set([95, 96, 99]);

function buildUrl(loc) {
  const q = new URLSearchParams({
    latitude: String(loc.latitude),
    longitude: String(loc.longitude),
    current: 'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
    daily: 'precipitation_probability_max,temperature_2m_max,temperature_2m_min',
    forecast_days: '1',
    timezone: loc.timezone || 'auto'
  });
  return `https://api.open-meteo.com/v1/forecast?${q.toString()}`;
}

function codeInfo(code, cfg) {
  const table = (cfg.weather?.codes) || {};
  const hit = table[String(code)];
  if (Array.isArray(hit)) return { desc: hit[0], icon: hit[1] };
  return { desc: '天气未知', icon: 'cloud' };
}

// 把上游 JSON 收敛成模块内部唯一格式，任何字段缺失都给安全默认值。
function parseOpenMeteo(json, cfg, now, loc) {
  if (!json || !json.current) return null;
  const c = json.current;
  const d = json.daily || {};
  const arr = (v) => (Array.isArray(v) && Number.isFinite(v[0]) ? v[0] : null);
  const code = Number.isFinite(c.weather_code) ? c.weather_code : -1;
  const rainProb = arr(d.precipitation_probability_max);
  const info = codeInfo(code, cfg);
  const rain = RAIN_CODES.has(code) || (rainProb != null && rainProb >= 60);
  return {
    city: loc.name || '当前位置',
    temp: Number.isFinite(c.temperature_2m) ? Math.round(c.temperature_2m) : null,
    tempMax: arr(d.temperature_2m_max),
    tempMin: arr(d.temperature_2m_min),
    code, desc: info.desc, icon: info.icon,
    wind: Number.isFinite(c.wind_speed_10m) ? Math.round(c.wind_speed_10m) : null,
    humidity: Number.isFinite(c.relative_humidity_2m) ? Math.round(c.relative_humidity_2m) : null,
    rainProb: rainProb == null ? null : Math.round(clamp(rainProb, 0, 100)),
    rain,
    snow: SNOW_CODES.has(code),
    storm: STORM_CODES.has(code),
    isDay: c.is_day !== 0,
    fetchedAt: now.getTime(),
    source: 'network'
  };
}

function request(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'apps/desktop/runtime/1.0' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode}`)); return; }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; if (buf.length > 256000) req.destroy(new Error('response too large')); });
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// fetchImpl 可注入，单测无需联网；mock 数据走同一条 parse 路径，保证解析逻辑一致。
async function refresh({ cfg, store, now, fetchImpl }) {
  const ttl = Number(cfg.weather?.ttlMs || 1800000);
  const cached = store.read('weather.json', null);
  if (cached && cached.fetchedAt && now.getTime() - cached.fetchedAt < ttl) {
    return { ok: true, weather: { ...cached, stale: false }, from: 'cache' };
  }
  const loc = cfg.location || {};
  if (!Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) {
    return { ok: false, weather: cached, from: 'no-location', error: 'location not configured' };
  }
  try {
    const get = fetchImpl || ((url, ms) => request(url, ms));
    const json = await get(buildUrl(loc), Number(cfg.weather?.timeoutMs || 6000));
    const w = parseOpenMeteo(json, cfg, now, loc);
    if (!w) throw new Error('bad payload');
    store.write('weather.json', w);
    return { ok: true, weather: w, from: 'network' };
  } catch (e) {
    // 离线时缓存仍可用，但打上 stale 标记，UI 会显示「缓存」
    const fallback = cached ? { ...cached, stale: true } : null;
    return { ok: !!fallback, weather: fallback, from: fallback ? 'stale-cache' : 'failed', error: e.message };
  }
}

// 场景化提示：只在和当前场景有关时返回，避免变成每天念天气的播报机。
function hints(weather, scene) {
  if (!weather) return [];
  const out = [];
  const push = (id, text, tone = 'curious', priority = 'normal') => out.push({ id, text, tone, priority });
  const hot = weather.temp != null && weather.temp >= 33;
  const cold = weather.temp != null && weather.temp <= 8;

  if (scene === 'out') {
    if (weather.rain) push('rain-umbrella', `${weather.city}有${weather.desc}，带把伞再出门`, 'warn', 'high');
    if (weather.snow) push('snow', '路面可能湿滑，通勤留点余量', 'warn', 'high');
    if (hot) push('hot', `${weather.temp}°C 高温，记得补水`, 'energy', 'normal');
    if (cold) push('cold', `${weather.temp}°C，出门添件外套`, 'curious', 'normal');
    if (weather.wind != null && weather.wind >= 30) push('wind', '风有点大，注意帽子和数据线', 'curious', 'low');
  } else if (scene === 'work' || scene === 'social') {
    if (weather.rain) push('rain-after-work', '下班时可能还有雨，伞放包里吧', 'curious', 'normal');
    if (hot) push('hot-office', '外面挺热，室内外温差注意一下', 'curious', 'low');
  } else if (scene === 'home') {
    if (weather.rain) push('rain-window', '外面在下雨，窗户关好了吗', 'curious', 'low');
    if (cold) push('cold-home', '今天偏冷，室内也别忘加件衣服', 'curious', 'low');
  } else if (scene === 'leisure') {
    if (weather.rain) push('rain-indoor', '下雨了，室内活动更合适', 'calm', 'low');
  }
  return out;
}

function summary(weather) {
  if (!weather) return '天气暂不可用';
  const t = weather.temp == null ? '--' : `${weather.temp}°`;
  const r = weather.rainProb == null ? '' : ` · 降水 ${weather.rainProb}%`;
  // 风不是 WMO 天气码，不写出来用户就不知道宠物为什么在刮风线。
  const w = weather.wind != null && weather.wind >= 30 ? ` · 风 ${weather.wind}km/h` : '';
  return `${weather.city} ${weather.desc} ${t}${r}${w}${weather.stale ? ' · 缓存' : ''}`;
}

module.exports = { buildUrl, parseOpenMeteo, codeInfo, refresh, hints, summary, request, RAIN_CODES, SNOW_CODES, STORM_CODES };
