// ai/ollama.js — 只访问本机 Ollama 的 /api/chat 与 /api/tags。
"use strict";
const { isLocalUrl } = require("./config.js");

class AiError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function normalizeToolCalls(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((tc) => ({
      name: String((tc && tc.function && tc.function.name) || ""),
      arguments: (tc && tc.function && tc.function.arguments) || {},
    }))
    .filter((tc) => tc.name);
}

async function postJson(url, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (text.length > 8 * 1024 * 1024) throw new AiError("E_AI_LARGE", "AI 响应体过大");
    if (!res.ok) throw new AiError("E_AI_DOWN", `AI 服务返回 ${res.status}`);
    try { return JSON.parse(text); } catch { throw new AiError("E_AI_BAD_JSON", "AI 响应不是 JSON"); }
  } catch (e) {
    if (e && e.code) throw e;
    if (e && e.name === "AbortError") throw new AiError("E_AI_TIMEOUT", "AI 请求超时");
    throw new AiError("E_AI_DOWN", "AI 服务不可用");
  } finally { clearTimeout(timer); }
}

async function ollamaChat(cfg, messages, tools, model) {
  const base = String((cfg && (cfg.baseUrl || cfg.ollamaBaseUrl)) || "").replace(/\/+$/, "");
  if (!isLocalUrl(base)) throw new AiError("E_AI_ENDPOINT", "只允许本机 AI 地址");
  const body = { model: model || cfg.model, messages, stream: false };
  if (Array.isArray(tools) && tools.length) body.tools = tools;
  const out = await postJson(`${base}/api/chat`, body, cfg.timeoutMs);
  const msg = (out && out.message) || {};
  return { text: String(msg.content || ""), toolCalls: normalizeToolCalls(msg.tool_calls) };
}

async function ollamaStatus(cfg) {
  const base = String((cfg && (cfg.baseUrl || cfg.ollamaBaseUrl)) || "").replace(/\/+$/, "");
  if (!isLocalUrl(base)) return { ok: true, ollama: false, error: "E_AI_ENDPOINT" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2000);
  try {
    const res = await fetch(`${base}/api/tags`, { signal: ctrl.signal });
    return { ok: true, ollama: !!res.ok };
  } catch {
    return { ok: true, ollama: false };
  } finally { clearTimeout(timer); }
}

module.exports = { AiError, normalizeToolCalls, ollamaChat, ollamaStatus, postJson };
