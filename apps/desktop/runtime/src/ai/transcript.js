// ai/transcript.js — 单会话 transcript 的规范化读写。
// 落盘只保留跨 provider 可读的 user/assistant/toolResult；系统提示每轮重建，
// provider 专属的 thinking/signature 块不进文件，切换 provider 不会把旧块带回请求。
"use strict";
const fs = require("fs");
const path = require("path");

const MAX_MESSAGES = 200;
const MAX_SESSION_BYTES = 2 * 1024 * 1024;
const ZERO_USAGE = Object.freeze({
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }),
});

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c && c.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("");
}

/** 只保留 text / image；丢掉 thinking、signature 等 provider 专属块。 */
function cleanContent(content, allowImages = true) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const out = [];
  for (const c of content) {
    if (!c || typeof c !== "object") continue;
    if (c.type === "text" && typeof c.text === "string") {
      out.push({ type: "text", text: c.text });
    } else if (allowImages && c.type === "image" && typeof c.data === "string"
      && typeof c.mimeType === "string") {
      out.push({ type: "image", data: c.data, mimeType: c.mimeType });
    }
  }
  return out;
}

function cleanToolCalls(content) {
  if (!Array.isArray(content)) return [];
  return content
    .filter((c) => c && c.type === "toolCall")
    .map((c) => ({
      type: "toolCall",
      id: String(c.id || ""),
      name: String(c.name || ""),
      arguments: c.arguments && typeof c.arguments === "object" && !Array.isArray(c.arguments)
        ? c.arguments : {},
    }))
    .filter((c) => c.name);
}

/** 一条消息 → 可落盘的 canonical 形式；system/未知消息返回 null。 */
function canonicalMessage(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  const role = message.role;
  const timestamp = Number.isFinite(message.timestamp) ? message.timestamp : Date.now();
  if (role === "user") {
    return { role: "user", content: cleanContent(message.content), timestamp };
  }
  if (role === "assistant") {
    const content = cleanContent(message.content);
    const calls = cleanToolCalls(message.content);
    const blocks = [...content, ...calls];
    const stopReason = typeof message.stopReason === "string" && message.stopReason
      ? message.stopReason
      : (calls.length ? "toolUse" : "stop");
    return { role: "assistant", content: blocks, stopReason, timestamp };
  }
  if (role === "toolResult") {
    const content = cleanContent(message.content);
    return {
      role: "toolResult",
      toolCallId: String(message.toolCallId || ""),
      toolName: String(message.toolName || "tool"),
      content: Array.isArray(content) && content.length
        ? content : [{ type: "text", text: typeof message.content === "string" ? message.content : "" }],
      isError: message.isError === true,
      timestamp,
    };
  }
  return null;
}

function canonicalizeMessages(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const c = canonicalMessage(m);
    if (c) out.push(c);
  }
  return dropOrphanToolResults(out);
}

/** 丢掉没有对应 assistant toolCall 的 toolResult（旧文件截断或异常退出后可能留下）。 */
function dropOrphanToolResults(messages) {
  const declared = new Set();
  const out = [];
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "assistant") {
      for (const c of Array.isArray(m.content) ? m.content : []) {
        if (c && c.type === "toolCall" && c.id) declared.add(String(c.id));
      }
      out.push(m);
    } else if (m.role === "toolResult") {
      if (!m.toolCallId || !declared.has(String(m.toolCallId))) continue;
      out.push(m);
    } else {
      out.push(m);
    }
  }
  return out;
}

/** canonical → pi-ai Message；assistant 的 provider 字段用历史占位，避免 provider 专属字段串台。 */
function hydrateMessage(message) {
  if (!message || typeof message !== "object") return null;
  const timestamp = Number.isFinite(message.timestamp) ? message.timestamp : Date.now();
  if (message.role === "user") {
    return { role: "user", content: cleanContent(message.content), timestamp };
  }
  if (message.role === "assistant") {
    const content = cleanContent(message.content);
    const calls = cleanToolCalls(message.content);
    const blocks = [...content, ...calls];
    return {
      role: "assistant",
      content: blocks,
      api: "openai-completions",
      provider: "history",
      model: "history",
      usage: { ...ZERO_USAGE, cost: { ...ZERO_USAGE.cost } },
      stopReason: typeof message.stopReason === "string" && message.stopReason
        ? message.stopReason : (calls.length ? "toolUse" : "stop"),
      timestamp,
    };
  }
  if (message.role === "toolResult") {
    const content = cleanContent(message.content);
    return {
      role: "toolResult",
      toolCallId: String(message.toolCallId || ""),
      toolName: String(message.toolName || "tool"),
      content: Array.isArray(content) && content.length
        ? content : [{ type: "text", text: "" }],
      isError: message.isError === true,
      timestamp,
    };
  }
  return null;
}

function hydrateMessages(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const h = hydrateMessage(m);
    if (h) out.push(h);
  }
  return dropOrphanToolResults(out);
}

function loadTranscript(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return canonicalizeMessages(raw && Array.isArray(raw.messages) ? raw.messages : []);
  } catch { return []; }
}

/** 从安全边界起裁掉旧消息：不留下没有 toolCall 的 toolResult。 */
function safeSlice(messages, drop) {
  let cut = Math.max(0, Math.min(Number(drop) || 0, messages.length));
  while (cut < messages.length && messages[cut] && messages[cut].role === "toolResult") cut += 1;
  return messages.slice(cut);
}

function saveTranscript(file, messages) {
  const canonical = canonicalizeMessages(messages);
  let kept = canonical.slice(-MAX_MESSAGES);
  kept = safeSlice(kept, 0);
  let text = JSON.stringify({ version: 2, savedAt: new Date().toISOString(), messages: kept });
  while (Buffer.byteLength(text, "utf8") > MAX_SESSION_BYTES && kept.length > 2) {
    const nextDrop = Math.ceil(kept.length / 4);
    kept = safeSlice(kept, nextDrop);
    text = JSON.stringify({ version: 2, savedAt: new Date().toISOString(), messages: kept });
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, file);
    return { ok: true, messages: kept.length, bytes: Buffer.byteLength(text, "utf8") };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = {
  MAX_MESSAGES,
  MAX_SESSION_BYTES,
  textOfContent,
  cleanContent,
  canonicalizeMessages,
  canonicalMessage,
  hydrateMessages,
  hydrateMessage,
  dropOrphanToolResults,
  safeSlice,
  loadTranscript,
  saveTranscript,
};
