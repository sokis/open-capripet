// ai/providers.js — 模型服务目录与出网边界（纯策略，不做 I/O）。
// 这里只说「有哪些 provider、能不能连、要不要同意」，真实请求在 pi-agent 与 ai/host.js。
"use strict";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// 自定义 OpenAI 兼容端点的常用预设。预设只帮用户填 baseUrl，仍走 custom provider。
const CUSTOM_PRESETS = [
  { id: "custom", label: "自定义地址", baseUrl: "" },
  { id: "qwen", label: "通义千问（DashScope 兼容模式）", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
  { id: "zhipu", label: "智谱 GLM（开放平台）", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
  { id: "doubao", label: "豆包（火山方舟）", baseUrl: "https://ark.cn-beijing.volces.com/api/v3" },
  { id: "siliconflow", label: "硅基流动", baseUrl: "https://api.siliconflow.cn/v1" },
];

// 顺序即设置页推荐顺序：先国产，再 OpenAI，再自定义与本机。
const PROVIDERS = [
  { id: "deepseek", label: "DeepSeek", kind: "cloud", needsKey: true, baseUrlEditable: false, modelAutoPick: false },
  { id: "moonshotai-cn", label: "Kimi（月之暗面 · 国内）", kind: "cloud", needsKey: true, baseUrlEditable: false, modelAutoPick: false },
  { id: "moonshotai", label: "Kimi（月之暗面 · 国际）", kind: "cloud", needsKey: true, baseUrlEditable: false, modelAutoPick: false },
  { id: "minimax-cn", label: "MiniMax（国内）", kind: "cloud", needsKey: true, baseUrlEditable: false, modelAutoPick: false },
  { id: "minimax", label: "MiniMax（国际）", kind: "cloud", needsKey: true, baseUrlEditable: false, modelAutoPick: false },
  { id: "openai", label: "OpenAI", kind: "cloud", needsKey: true, baseUrlEditable: false, modelAutoPick: false },
  { id: "custom", label: "自定义（OpenAI 兼容）", kind: "custom", needsKey: false, baseUrlEditable: true, modelAutoPick: false, presets: CUSTOM_PRESETS },
  { id: "ollama", label: "Ollama（本机）", kind: "local", needsKey: false, baseUrlEditable: true, modelAutoPick: true, defaultBaseUrl: "http://127.0.0.1:11434" },
];

const PROVIDER_IDS = PROVIDERS.map((p) => p.id);

function getProvider(id) {
  return PROVIDERS.find((p) => p.id === id) || null;
}

function isKnownProvider(id) {
  return PROVIDER_IDS.includes(id);
}

function cloneProvider(p) {
  return {
    ...p,
    ...(p.presets ? { presets: p.presets.map((x) => ({ ...x })) } : {}),
    ...(p.models ? { models: p.models.map((x) => ({ ...x })) } : {}),
  };
}

function listProviders(extraModels = null) {
  return PROVIDERS.map((p) => {
    const out = cloneProvider(p);
    if (extraModels && p.kind === "cloud" && Array.isArray(extraModels[p.id])) out.models = extraModels[p.id];
    return out;
  });
}

function isLocalUrl(raw) {
  try {
    const u = new URL(String(raw));
    return u.protocol === "http:" && LOOPBACK.has(u.hostname);
  } catch { return false; }
}

/** 规范化并分类 baseUrl：loopback 可用 http；其他地址必须 https，且不许带凭据/查询串。 */
function classifyBaseUrl(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); }
  catch { return { ok: false, code: "E_AI_ENDPOINT", message: "模型服务地址格式不对" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, code: "E_AI_ENDPOINT", message: "模型服务地址只支持 http/https" };
  }
  if (u.username || u.password) {
    return { ok: false, code: "E_AI_ENDPOINT", message: "地址里不能包含账号或密钥" };
  }
  if (u.search || u.hash) {
    return { ok: false, code: "E_AI_ENDPOINT", message: "模型服务地址不能带查询串或片段" };
  }
  const host = u.hostname;
  const local = LOOPBACK.has(host);
  if (!local && u.protocol !== "https:") {
    return { ok: false, code: "E_AI_ENDPOINT", message: "远程模型服务必须使用 https" };
  }
  if (!u.hostname) return { ok: false, code: "E_AI_ENDPOINT", message: "模型服务地址缺少主机名" };
  const pathname = u.pathname.replace(/\/+$/, "");
  return { ok: true, local, host, protocol: u.protocol, baseUrl: `${u.origin}${pathname}` };
}

function consentKeyFor(providerId, baseUrl) {
  const provider = getProvider(providerId);
  if (!provider) return null;
  if (provider.kind === "cloud") return providerId;
  if (provider.kind === "custom") {
    const c = classifyBaseUrl(baseUrl || "");
    if (!c.ok || c.local) return null;
    return `custom@${c.host}`;
  }
  return null;
}

function requiresConsent(providerId, baseUrl) {
  const provider = getProvider(providerId);
  if (!provider) return false;
  if (provider.kind === "cloud") return true;
  if (provider.kind === "custom") {
    const c = classifyBaseUrl(baseUrl || "");
    return !!(c.ok && !c.local);
  }
  return false;
}

function isCloudProvider(providerId) {
  const p = getProvider(providerId);
  return !!(p && (p.kind === "cloud" || p.kind === "custom"));
}

/**
 * 保存配置前校验 provider + baseUrl。
 * 返回值里的 baseUrl 是规范化后的地址；云端内置 provider 会清空 baseUrl，防止本地配置篡改端点。
 */
function validateProviderConfig(providerId, baseUrl) {
  const provider = getProvider(providerId);
  if (!provider) return { ok: false, code: "E_AI_ENDPOINT", message: "未知模型服务" };
  if (provider.kind === "cloud") {
    return { ok: true, providerId, baseUrl: "", local: false, cloud: true, requiresConsent: true, consentKey: providerId };
  }
  if (provider.kind === "local") {
    const raw = baseUrl || provider.defaultBaseUrl;
    const c = classifyBaseUrl(raw);
    if (!c.ok) return c;
    if (!c.local) return { ok: false, code: "E_AI_ENDPOINT", message: "Ollama 只允许本机地址" };
    return { ok: true, providerId, baseUrl: c.baseUrl, local: true, cloud: false, requiresConsent: false, consentKey: null };
  }
  // custom：本机 loopback 可用 http；远程必须 https 并需要同意。
  if (!String(baseUrl || "").trim()) {
    return { ok: false, code: "E_AI_ENDPOINT", message: "请填写模型服务地址" };
  }
  const c = classifyBaseUrl(baseUrl);
  if (!c.ok) return c;
  const cloud = !c.local;
  return {
    ok: true,
    providerId,
    baseUrl: c.baseUrl,
    local: c.local,
    cloud,
    requiresConsent: cloud,
    consentKey: cloud ? `custom@${c.host}` : null,
  };
}

function hasConsent(cfg, providerId, baseUrl) {
  const provider = getProvider(providerId);
  if (!provider) return false;
  if (!requiresConsent(providerId, baseUrl)) return true;
  const key = consentKeyFor(providerId, baseUrl);
  return !!(key && cfg && cfg.cloudConsent && typeof cfg.cloudConsent[key] === "string" && cfg.cloudConsent[key]);
}

module.exports = {
  LOOPBACK,
  CUSTOM_PRESETS,
  PROVIDERS,
  PROVIDER_IDS,
  getProvider,
  isKnownProvider,
  listProviders,
  isLocalUrl,
  classifyBaseUrl,
  consentKeyFor,
  requiresConsent,
  isCloudProvider,
  validateProviderConfig,
  hasConsent,
};
