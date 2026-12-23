"use strict";
// 天气必须是真实数据：这里锁住「Open-Meteo 请求 → 解析 → 缓存 → 离线回退」整条链路。
// 不联网：fetchImpl 注入固定样本，但 URL 必须指向 api.open-meteo.com，且 source 必须是 network/cache/stale-cache。
const test = require("node:test");
const assert = require("node:assert/strict");
const weather = require("../../src/assistant/weather.js");

const NOW = new Date("2026-12-07T14:30:00+08:00");
const CFG = {
  weather: {
    ttlMs: 30 * 60000,
    timeoutMs: 6000,
    codes: { "3": ["阴", "cloud"], "61": ["小雨", "rain"] },
  },
  location: { name: "深圳", latitude: 22.5431, longitude: 114.0579, timezone: "auto" },
};
// 2026-12-07 14:30 Open-Meteo 深圳的真实响应形状（值取自 public API）。
const SAMPLE = {
  current: {
    temperature_2m: 29.1, relative_humidity_2m: 64,
    weather_code: 3, wind_speed_10m: 17.5, is_day: 1,
  },
  daily: {
    precipitation_probability_max: [37],
    temperature_2m_max: [29.8],
    temperature_2m_min: [24.0],
  },
};

function fakeStore(seed = {}) {
  const data = { ...seed };
  return {
    data,
    read: (name, dflt) => (name in data ? data[name] : dflt),
    write: (name, value) => { data[name] = value; },
  };
}

test("请求地址指向真实 Open-Meteo，并带经纬度与当前字段", () => {
  const url = weather.buildUrl(CFG.location);
  assert.match(url, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
  assert.match(url, /latitude=22\.5431/);
  assert.match(url, /longitude=114\.0579/);
  assert.match(url, /current=temperature_2m/);
});

test("解析上游响应：温度/湿度/描述/降水概率都对得上", () => {
  const w = weather.parseOpenMeteo(SAMPLE, CFG, NOW, CFG.location);
  assert.ok(w);
  assert.equal(w.city, "深圳");
  assert.equal(w.temp, 29);
  assert.equal(w.humidity, 64);
  assert.equal(w.wind, 18);
  assert.equal(w.desc, "阴");
  assert.equal(w.rainProb, 37);
  assert.equal(w.rain, false);          // 37% 未到 60% 阈值
  assert.equal(w.source, "network");
  assert.equal(w.fetchedAt, NOW.getTime());
});

test("降水码与高降水概率都会判成下雨", () => {
  const byCode = weather.parseOpenMeteo(
    { ...SAMPLE, current: { ...SAMPLE.current, weather_code: 61 } }, CFG, NOW, CFG.location);
  assert.equal(byCode.rain, true);
  const byProb = weather.parseOpenMeteo(
    { ...SAMPLE, daily: { ...SAMPLE.daily, precipitation_probability_max: [72] } }, CFG, NOW, CFG.location);
  assert.equal(byProb.rain, true);
});

test("没有缓存时走真实网络并写入天气缓存", async () => {
  const store = fakeStore();
  let calledUrl = "";
  const r = await weather.refresh({
    cfg: CFG, store, now: NOW,
    fetchImpl: async (url) => { calledUrl = url; return SAMPLE; },
  });
  assert.equal(r.ok, true);
  assert.equal(r.from, "network");
  assert.match(calledUrl, /api\.open-meteo\.com/);
  assert.equal(store.data["weather.json"].source, "network");
  assert.equal(store.data["weather.json"].temp, 29);
});

test("TTL 内直接用缓存，不重复联网", async () => {
  const cached = weather.parseOpenMeteo(SAMPLE, CFG, NOW, CFG.location);
  const store = fakeStore({ "weather.json": { ...cached, fetchedAt: NOW.getTime() - 5 * 60000 } });
  let called = false;
  const r = await weather.refresh({
    cfg: CFG, store, now: NOW,
    fetchImpl: async () => { called = true; return SAMPLE; },
  });
  assert.equal(r.from, "cache");
  assert.equal(called, false);
  assert.equal(r.weather.stale, false);
});

test("网络失败时回退到真实缓存并标记 stale，不伪造新天气", async () => {
  const cached = weather.parseOpenMeteo(SAMPLE, CFG, NOW, CFG.location);
  const store = fakeStore({ "weather.json": { ...cached, fetchedAt: NOW.getTime() - 60 * 60000 } });
  const r = await weather.refresh({
    cfg: CFG, store, now: NOW,
    fetchImpl: async () => { throw new Error("offline"); },
  });
  assert.equal(r.ok, true);
  assert.equal(r.from, "stale-cache");
  assert.equal(r.weather.stale, true);
  assert.equal(r.weather.temp, 29);      // 仍是上次真实值，不是编的
  assert.match(weather.summary(r.weather), /缓存/);
});

test("无缓存 + 网络失败：返回不可用，而不是造一份天气", async () => {
  const r = await weather.refresh({
    cfg: CFG, store: fakeStore(), now: NOW,
    fetchImpl: async () => { throw new Error("offline"); },
  });
  assert.equal(r.ok, false);
  assert.equal(r.weather, null);
  assert.equal(r.from, "failed");
});

test("位置缺失时明确报 no-location，不默认拿深圳坐标冒充", async () => {
  const r = await weather.refresh({
    cfg: { ...CFG, location: {} }, store: fakeStore(), now: NOW,
    fetchImpl: async () => SAMPLE,
  });
  assert.equal(r.ok, false);
  assert.equal(r.from, "no-location");
});

test("summary 带城市/描述/温度/降水，缓存时带「缓存」标注", () => {
  const w = weather.parseOpenMeteo(SAMPLE, CFG, NOW, CFG.location);
  assert.match(weather.summary(w), /深圳 阴 29° · 降水 37%/);
  assert.equal(weather.summary(null), "天气暂不可用");
});

test("雷暴码同时算下雨与打雷", () => {
  const w = weather.parseOpenMeteo(
    { ...SAMPLE, current: { ...SAMPLE.current, weather_code: 95 } }, CFG, NOW, CFG.location);
  assert.equal(w.rain, true);
  assert.equal(w.storm, true);
  assert.equal(w.snow, false);
});

test("publishWeather 把雷暴与风速一起广播给插件", () => {
  const { createWeatherApi } = require("../../src/hostkit/weather.js");
  const calls = [];
  const api = createWeatherApi({
    pluginManager: { broadcast: (topic, payload) => calls.push([topic, payload]) },
  });
  const snap = api.publishWeather({ rain: true, snow: false, storm: true, wind: 55, rainProb: 90 });
  assert.deepEqual(snap, { rain: true, snow: false, storm: true, rainProb: 90, wind: 55 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "plugin.host.weather");
  assert.equal(calls[0][1].storm, true);
  assert.equal(calls[0][1].wind, 55);
});

test("覆盖层只接受 rain/snow/storm/wind，未知 kind 归零", () => {
  const { createWeatherApi } = require("../../src/hostkit/weather.js");
  const sent = [];
  const api = createWeatherApi({
    win: { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push([ch, p]) } },
  });
  assert.equal(api.applyWeatherOverlay("storm", "heavy").kind, "storm");
  assert.equal(api.applyWeatherOverlay("wind", "medium").kind, "wind");
  assert.equal(api.applyWeatherOverlay("hail", "heavy").kind, null);
  assert.ok(sent.some(([ch, p]) => ch === "weather:state" && p.kind === "storm"));
});

test("强风会写进 summary，弱风不打扰", () => {
  const w = weather.parseOpenMeteo(SAMPLE, CFG, NOW, CFG.location);
  assert.equal(w.wind, 18);
  assert.doesNotMatch(weather.summary(w), /风 /);
  assert.match(weather.summary({ ...w, wind: 55 }), /风 55km\/h/);
});
