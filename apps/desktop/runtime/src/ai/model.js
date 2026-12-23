// ai/model.js — 解析实际使用的 provider / 模型 / 地址，并执行出网许可检查。
// - 本机（ollama）：只允许 loopback；model 为空时取 /api/tags 第一个。
// - 自定义 OpenAI 兼容：本机 loopback 或远程 https；远程必须先同意联网。
// - 云端内置 provider：端点由 pi-ai 决定，baseUrl 不取自用户配置；需要显式同意与 Key。
"use strict";
const { getProvider, validateProviderConfig, hasConsent } = require("./providers.js");

function fail(code, message) {
  return Object.assign(new Error(message || code), { code });
}

async function firstOllamaModel(baseUrl, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.min(Number(timeoutMs) || 3000, 5000));
  try {
    const res = await fetch(`${baseUrl}/api/tags`, { signal: ctrl.signal });
    const data = await res.json();
    const name = data && Array.isArray(data.models) && data.models[0] && data.models[0].name;
    if (!name) throw fail("E_AI_NO_MODEL", "Ollama 里没有可用模型");
    return String(name);
  } catch (e) {
    if (e && e.code) throw e;
    throw fail("E_AI_DOWN", "Ollama 不可用");
  } finally { clearTimeout(timer); }
}

/**
 * @param {object} cfg 归一化后的配置（或兼容旧 shape 的对象）
 * @param {{ apiKey?: string }} [opts]
 * @returns {Promise<{provider:string, modelId:string, baseUrl:string, apiKey:string, features:object, thinkingLevel:string, cloud:boolean}>}
 */
async function resolveModel(cfg, opts = {}) {
  const c = cfg && typeof cfg === "object" ? cfg : {};
  const providerId = typeof c.provider === "string" && c.provider ? c.provider : "ollama";
  const provider = getProvider(providerId);
  if (!provider) throw fail("E_AI_ENDPOINT", "未知模型服务");
  let rawBase = c.baseUrl;
  if (providerId === "ollama") rawBase = rawBase || c.ollamaBaseUrl;
  const validation = validateProviderConfig(providerId, rawBase);
  if (!validation.ok) throw fail(validation.code || "E_AI_ENDPOINT", validation.message);
  if (validation.requiresConsent && !hasConsent(c, providerId, validation.baseUrl)) {
    throw fail("E_AI_CONSENT", "使用云端模型前需要先同意联网");
  }
  const model = typeof c.model === "string" ? c.model.trim() : "";
  const apiKey = typeof opts.apiKey === "string" ? opts.apiKey : "";
  const common = {
    features: c.features,
    thinkingLevel: c.thinkingLevel || "off",
    cloud: provider.kind === "cloud" || (provider.kind === "custom" && !validation.local),
  };
  if (provider.kind === "local") {
    const modelId = model || await firstOllamaModel(validation.baseUrl, c.timeoutMs);
    return { provider: "ollama", modelId, baseUrl: `${validation.baseUrl}/v1`, apiKey: "", ...common };
  }
  if (!model) {
    throw fail("E_AI_NO_MODEL", provider.kind === "custom" ? "请填写模型名称" : "请选择模型");
  }
  if (provider.needsKey && !apiKey) throw fail("E_AI_NO_KEY", "缺少 API Key");
  return {
    provider: providerId,
    modelId: model,
    baseUrl: validation.baseUrl,
    apiKey,
    ...common,
  };
}

module.exports = { resolveModel, fail };
