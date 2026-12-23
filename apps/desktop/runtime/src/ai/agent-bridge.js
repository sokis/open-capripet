// ai/agent-bridge.js — 桥接本地 pi agent 端点（agentEndpoint 为空时不可用）。
"use strict";
const { isLocalUrl } = require("./config.js");
const { AiError, postJson } = require("./ollama.js");

async function agentCall(cfg, params) {
  if (!cfg.agentEndpoint) throw new AiError("E_AI_NO_AGENT", "未配置 pi agent 端点");
  if (!isLocalUrl(cfg.agentEndpoint)) throw new AiError("E_AI_ENDPOINT", "只允许本机 AI 地址");
  const out = await postJson(cfg.agentEndpoint, {
    messages: Array.isArray(params.messages) ? params.messages : [],
    tools: params.tools === true,
  }, cfg.timeoutMs);
  return {
    text: String((out && out.text) || ""),
    steps: Array.isArray(out && out.steps) ? out.steps : [],
  };
}

module.exports = { agentCall };
