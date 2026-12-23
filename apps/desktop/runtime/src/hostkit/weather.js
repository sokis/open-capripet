// core/weather.js — 天气快照、覆盖层与插件广播（从 main.js 迁出，行为不变）。
"use strict";

function createWeatherApi(deps) {

/** 给插件的最小天气快照：不含位置、网络与原始天气码。 */
function weatherSnapshot() {
  const b = deps.assistant && deps.assistant.brief ? deps.assistant.brief() : null;
  const w = b && b.weather;
  if (!w) return null;
  return {
    desc: String(w.desc || "天气未知"),
    temp: Number.isFinite(w.temp) ? w.temp : null,
    rain: !!w.rain,
    snow: !!w.snow,
    storm: !!w.storm,
    wind: Number.isFinite(w.wind) ? w.wind : null,
  };
}

/** 宿主中介的覆盖层入口：只接受雨/雪/雷暴/风与三档强度。 */
function applyWeatherOverlay(kind, intensity) {
  const KINDS = new Set(["rain", "snow", "storm", "wind"]);
  const next = {
    kind: KINDS.has(kind) ? kind : null,
    intensity: intensity === "light" || intensity === "medium" || intensity === "heavy" ? intensity : null,
  };
  if (next.kind === null) next.intensity = null;
  const key = JSON.stringify(next);
  if (key === JSON.stringify(deps.lastWeatherFxState)) return next;
  deps.lastWeatherFxState = next;
  if (deps.win && !deps.win.isDestroyed()) deps.win.webContents.send("weather:state", next);
  return next;
}

/** 把真实天气快照广播给插件；雨/雪/雷暴/风都由同一个快照推导。 */
function publishWeather(weather) {
  const snapshot = {
    rain: !!(weather && weather.rain),
    snow: !!(weather && weather.snow),
    storm: !!(weather && weather.storm),
    rainProb: weather && Number.isFinite(weather.rainProb) ? weather.rainProb : null,
    wind: weather && Number.isFinite(weather.wind) ? weather.wind : null,
  };
  if (deps.pluginManager) deps.pluginManager.broadcast("plugin.host.weather", snapshot);
  return snapshot;
}

  return { weatherSnapshot, applyWeatherOverlay, publishWeather };
}

module.exports = { createWeatherApi };
