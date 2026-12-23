// ai/prompt-context.js — leading system 的 sections 拼装与 assistant 文本小工具（从 ai/session.js 抽出）。
"use strict";
const { historySection } = require("./compaction.js");

function cleanSections(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  let n = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (n >= 12) break;
    if (typeof key !== "string" || !key || key.length > 64 || key === "history") continue;
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (!text) continue;
    out[key] = text.slice(0, 8000);
    n += 1;
  }
  return out;
}

function promptSections(raw, capabilities, spec, capabilitySurface) {
  const out = cleanSections(raw);
  if (capabilities && capabilities.tools === false) {
    out.capabilities = "工具调用当前已关闭：不要调用工具，也不要说自己执行了动作。";
  } else if (spec && spec.kind === "chat") {
    // B0.2：chat 不再是 tools=[] —— 至少带 CORE（含 capability_search）；其余能力先搜再装载。
    out.route = "这一轮是聊天档：常驻少量核心工具（可用 capability_search 搜索能力，命中后相关工具会在下一轮自动装载）。不要声称已经执行了没调用工具的动作。";
  }
  // B0.2 能力域摘要（≤100 token）：只在注入的真实 capability surface 上生成；只列 enabled 的域。
  if (capabilitySurface && typeof capabilitySurface.domainsSummary === "function") {
    try { const d = capabilitySurface.domainsSummary(); if (d) out.capabilityDomains = d; } catch { /* 摘要失败不阻断对话 */ }
  }
  return out;
}

/** 把摘要（若有）和本轮动态 sections 写到 leading system：按 base → 摘要 → 记忆 → 现场 的顺序。 */
function withPromptSections(messages, sections, summary) {
  const idx = messages.findIndex((m) => m && m.role === "system");
  const merged = {};
  const history = historySection(summary);
  if (history) merged.history = history;
  for (const [key, value] of Object.entries(sections || {})) {
    if (key !== "history" && typeof value === "string" && value) merged[key] = value;
  }
  if (idx < 0) {
    if (!Object.keys(merged).length) return messages;
    return [{ role: "system", content: "", sections: merged, timestamp: Date.now() }, ...messages];
  }
  const current = messages[idx];
  const nextSystem = { ...current };
  if (Object.keys(merged).length) nextSystem.sections = merged;
  else delete nextSystem.sections;
  const next = messages.slice();
  next[idx] = nextSystem;
  return next;
}

function lastAssistant(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i] && messages[i].role === "assistant") return messages[i];
  }
  return null;
}

module.exports = { cleanSections, promptSections, withPromptSections, lastAssistant };
