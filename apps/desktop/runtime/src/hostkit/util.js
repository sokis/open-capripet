// util.js — 无状态小工具。行为与原先 main.js 内一致。
"use strict";

function argValue(prefix) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

function mapWeatherFx(weather) {
  const kind = weather ? (weather.snow ? "snow" : weather.rain ? "rain" : null) : null;
  const prob = weather && Number.isFinite(weather.rainProb) ? weather.rainProb : null;
  const intensity = !kind ? null : (prob == null || prob < 30 ? "light" : prob < 70 ? "medium" : "heavy");
  return { kind, intensity };
}

const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// 插件可读的遥测快照：只读、字段固定，不含用户数据。
function telemetryPayload(n, seq, micro, aware, pos, extra) {
  const x = extra && typeof extra === "object" ? extra : {};
  return {
    at: Date.now(),
    fps: Number(n) || 0,
    pos: Number(pos) || 0,
    seq: seq || "",
    micro: micro || "-",
    aware: aware || "-",
    desyncMax: x.desyncMax ?? null,
    ghostMax: x.ghostMax ?? null,
    blobsMax: x.blobsMax ?? null,
    doubleMax: x.doubleMax ?? null,
    poseStill: x.poseStill ?? null
  };
}

// 门禁日志超过上限就轮转一次（保留一份 .1），避免用户目录无限增长。
function shouldRotateLog(size, maxBytes) {
  return Number.isFinite(size) && Number.isFinite(maxBytes) && size > maxBytes;
}

module.exports = { argValue, mapWeatherFx, clampNum, telemetryPayload, shouldRotateLog };
