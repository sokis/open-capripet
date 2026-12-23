// telemetry/bus.js — 遥测总线：配置热加载、硬限流、事件/指标发到内核事件总线。
// 采集策略属于内置 telemetry 插件；本模块只负责边界（schema、限流、脱敏）与快照。
"use strict";
const fs = require("fs");
const path = require("path");
const {
  SCHEMA_VERSION, DOMAINS, defaultConfig, normalizeConfig, effectiveLevel, rateFor,
  sanitizeEvent, sanitizeMetric,
} = require("../../dist/vendor/pet-telemetry.cjs");
const { createAdmission } = require("./admission.js");
const { createSink } = require("./sink.js");

function createBus(opts = {}) {
  const dir = opts.dir || path.join(process.cwd(), "telemetry");
  const configFile = path.join(dir, "config.json");
  const homes = Array.isArray(opts.homes) ? opts.homes.filter(Boolean) : [];
  const publish = opts.publish || (() => 0);
  const onConfig = opts.onConfig || (() => {});

  fs.mkdirSync(dir, { recursive: true });
  let config = defaultConfig();
  try {
    if (fs.existsSync(configFile)) config = normalizeConfig(JSON.parse(fs.readFileSync(configFile, "utf8")));
  } catch { /* 坏配置回落默认 */ }

  const sink = createSink({ dir, maxBytes: config.limits.maxBytes });
  const admission = createAdmission();
  let lastMetricAt = 0;
  let metricCount = 0;

  // 插件运行时通过 PluginManager.broadcast 分发；kernel.events 不直达沙箱订阅。
  const emit = (topic, payload) => publish(topic, payload) >= 0;

  const focusLevel = (domain) => effectiveLevel(domain, config);

  const publishConfig = () => {
    const levels = {};
    for (const d of DOMAINS) levels[d] = focusLevel(d);
    emit("plugin.host.telemetry.config", {
      v: SCHEMA_VERSION,
      at: Date.now(),
      level: config.level,
      focus: config.focus,
      levels,
      limits: { maxBytes: config.limits.maxBytes },
    });
    onConfig(config);
  };

  const applyConfig = (raw) => {
    config = normalizeConfig(raw);
    sink.setLimits({ maxBytes: config.limits.maxBytes });
    publishConfig();
  };

  const reloadConfig = () => {
    try {
      applyConfig(JSON.parse(fs.readFileSync(configFile, "utf8")));
    } catch { /* 半截文件忽略，等下一次轮询 */ }
  };

  const watcher = () => {
    try { fs.watchFile(configFile, { interval: 300 }, reloadConfig); } catch { /* 没有配置目录也不阻断 */ }
  };

  const emitEvent = (domain, type, payload) => {
    const level = focusLevel(domain);
    if (level === "off") return false;
    const fields = sanitizeEvent(type, payload, homes);
    if (!fields) return false;
    if (!admission.take(domain, level)) return false;
    return emit("plugin.host.event", { v: SCHEMA_VERSION, at: Date.now(), domain, type, ...fields });
  };

  const emitMetric = (payload) => {
    const level = focusLevel("perf");
    if (level === "off") return false;
    const rate = rateFor(level);
    const now = Date.now();
    if (rate.metricEveryMs > 0 && now - lastMetricAt < rate.metricEveryMs) return false;
    lastMetricAt = now;
    // 指标不受事件令牌桶限制；只受每档节奏约束。落盘由内置插件按 fileEveryMs 决定。
    const metric = sanitizeMetric(payload, homes);
    metricCount += 1;
    emit("plugin.host.telemetry", metric);
    return true;
  };

  const snapshot = () => {
    const levels = {};
    for (const d of DOMAINS) levels[d] = focusLevel(d);
    return {
      ...sink.snapshot(),
      config: { level: config.level, focus: config.focus, domains: { ...config.domains } },
      levels,
      admission: { ...admission.counters(), metricCount },
    };
  };

  return {
    configFile, dir, sink,
    start() { watcher(); publishConfig(); },
    stop() { try { fs.unwatchFile(configFile, reloadConfig); } catch { /* ignore */ } sink.close(); },
    reloadConfig, applyConfig, focusLevel,
    emitEvent, emitMetric, snapshot,
    get config() { return config; },
  };
}

module.exports = { createBus };
