// ai/status.js — 给面板/插件看的模型服务状态（不含密钥；云端不主动探测，避免额外请求）。
"use strict";
const { getProvider, validateProviderConfig, hasConsent } = require("./providers.js");
const { ollamaStatus } = require("./ollama.js");
const { resolveModel } = require("./model.js");
const { resolveCapabilities } = require("./capabilities.js");

/**
 * @param {{ cfg: object, credentials?: { status?: Function }, sessionCount?: number,
 *   agentModule?: any }} opts
 */
async function describeAiStatus({ cfg, credentials, sessionCount = 0, agentModule }) {
  const provider = getProvider(cfg.provider) || getProvider("ollama");
  const validation = validateProviderConfig(provider.id, cfg.baseUrl);
  // 本机 Ollama / 自定义端点的聊天状态不需要读 Key：不要因为刷新状态栏去碰钥匙串。
  // 需要 Key 的云端 provider 才查凭据；配置页的 hasKey 走 configGet（用户主动进设置）。
  const cred = provider.needsKey && credentials && typeof credentials.status === "function"
    ? credentials.status(provider.id) : { hasKey: false, hint: "" };
  const consentOk = !validation.ok || !validation.requiresConsent
    || hasConsent(cfg, provider.id, validation.baseUrl);
  let model = typeof cfg.model === "string" ? cfg.model : "";
  let online = false;
  let error = "";
  if (!validation.ok) {
    error = validation.code || "E_AI_ENDPOINT";
  } else if (validation.requiresConsent && !consentOk) {
    error = "E_AI_CONSENT";
  } else if (provider.kind === "local") {
    const st = await ollamaStatus({ baseUrl: validation.baseUrl, timeoutMs: cfg.timeoutMs });
    online = !!(st && st.ollama);
    if (online && !model) {
      try { model = (await resolveModel(cfg, { apiKey: "" })).modelId; } catch { /* 留空，面板提示先拉模型 */ }
    }
    if (!online) error = "E_AI_DOWN";
    else if (!model) error = "E_AI_NO_MODEL";
  } else if (provider.needsKey && !cred.hasKey) {
    error = "E_AI_NO_KEY";
  } else if (!model) {
    error = "E_AI_NO_MODEL";
  } else {
    online = true;
  }
  const cloud = provider.kind === "cloud"
    || (provider.kind === "custom" && validation.ok && !validation.local);
  const capabilities = await resolveCapabilities(cfg, {
    module: agentModule, provider: provider.id, modelId: model,
  });
  const requestedThinkingLevel = cfg.thinkingLevel || "off";
  const thinkingLevel = capabilities.thinking ? requestedThinkingLevel : "off";
  return {
    ok: true,
    provider: provider.id,
    label: provider.label,
    kind: provider.kind,
    cloud: !!cloud,
    model,
    hasKey: !!cred.hasKey,
    keyHint: cred.hint || "",
    consent: consentOk,
    configured: validation.ok && !error,
    online,
    // 兼容旧调用方：只有本机 Ollama 在线时才是 true。
    ollama: provider.kind === "local" && online,
    error,
    session: Number(sessionCount) || 0,
    runTimeoutMs: cfg.runTimeoutMs,
    thinkingLevel,
    requestedThinkingLevel,
    capabilities,
  };
}

module.exports = { describeAiStatus };
