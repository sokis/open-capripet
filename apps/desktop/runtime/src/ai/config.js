// ai/config.js — AI 模型配置：<userData>/agent/ai.json（v2，兼容 v1 的 ollamaBaseUrl）。
// 这里只存 provider/model/地址/同意时间戳等非密钥信息；API Key 在 credentials.js。
"use strict";
const fs = require("fs");
const path = require("path");
const { isKnownProvider, isLocalUrl } = require("./providers.js");

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const DEFAULTS = Object.freeze({
  version: 2,
  provider: "ollama",
  model: "",
  baseUrl: "http://127.0.0.1:11434",
  thinkingLevel: "off",
  timeoutMs: 60000,
  runTimeoutMs: 600000,
  agentEndpoint: "",
  cloudConsent: Object.freeze({}),
  features: Object.freeze({ tools: true, images: false }),
});

function cleanString(value, max = 500) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function cleanConsent(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  let n = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (n >= 40) break;
    if (typeof key !== "string" || !key || key.length > 120) continue;
    if (typeof value !== "string" || !value || value.length > 40) continue;
    out[key] = value;
    n += 1;
  }
  return out;
}

function freshDefaults() {
  return {
    version: DEFAULTS.version,
    provider: DEFAULTS.provider,
    model: DEFAULTS.model,
    baseUrl: DEFAULTS.baseUrl,
    thinkingLevel: DEFAULTS.thinkingLevel,
    timeoutMs: DEFAULTS.timeoutMs,
    runTimeoutMs: DEFAULTS.runTimeoutMs,
    agentEndpoint: DEFAULTS.agentEndpoint,
    cloudConsent: {},
    features: { tools: true, images: false },
  };
}

function cleanFeatures(raw) {
  const f = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = { tools: f.tools !== false, images: f.images === true };
  const contextWindow = Number(f.contextWindow);
  if (Number.isFinite(contextWindow) && contextWindow >= 1024 && contextWindow <= 2000000) {
    out.contextWindow = Math.floor(contextWindow);
  }
  const maxTokens = Number(f.maxTokens);
  if (Number.isFinite(maxTokens) && maxTokens >= 16 && maxTokens <= 200000) {
    out.maxTokens = Math.floor(maxTokens);
  }
  return out;
}

/** 任意输入 → 合法配置。未知 provider 一律回落 ollama，绝不因坏配置切到云端。 */
function normalizeConfig(raw) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const rawProvider = cleanString(r.provider, 64);
  const provider = rawProvider && isKnownProvider(rawProvider) ? rawProvider : "ollama";
  let baseUrl = "";
  if (provider === "ollama") {
    baseUrl = cleanString(r.baseUrl, 500) || cleanString(r.ollamaBaseUrl, 500) || DEFAULTS.baseUrl;
  } else if (provider === "custom") {
    baseUrl = cleanString(r.baseUrl, 500);
  }
  const thinking = cleanString(r.thinkingLevel, 16);
  const timeoutMs = Number.isFinite(r.timeoutMs) && r.timeoutMs >= 1000 && r.timeoutMs <= 300000
    ? Math.floor(r.timeoutMs) : DEFAULTS.timeoutMs;
  const runTimeoutMs = Number.isFinite(r.runTimeoutMs) && r.runTimeoutMs >= 1000 && r.runTimeoutMs <= 3600000
    ? Math.floor(r.runTimeoutMs) : DEFAULTS.runTimeoutMs;
  return {
    version: DEFAULTS.version,
    provider,
    model: cleanString(r.model, 300),
    baseUrl,
    thinkingLevel: THINKING_LEVELS.includes(thinking) ? thinking : DEFAULTS.thinkingLevel,
    timeoutMs,
    runTimeoutMs,
    agentEndpoint: cleanString(r.agentEndpoint, 500),
    cloudConsent: cleanConsent(r.cloudConsent),
    features: cleanFeatures(r.features),
  };
}

function loadAiConfig(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return freshDefaults(); }
  return normalizeConfig(raw);
}

function saveAiConfig(file, config) {
  const next = normalizeConfig(config);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* 某些文件系统不支持 chmod */ }
  } catch (e) {
    return { ok: false, error: "E_CONFIG_SAVE", message: e.message };
  }
  return { ok: true, config: next };
}

module.exports = {
  DEFAULTS, THINKING_LEVELS, cleanFeatures, isLocalUrl, normalizeConfig, loadAiConfig, saveAiConfig,
};
