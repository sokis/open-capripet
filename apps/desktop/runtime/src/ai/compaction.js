// ai/compaction.js — 按模型上下文窗口裁剪长对话，并把丢掉的消息压成确定性摘要。
// 摘要不额外调用模型（不产生请求/费用）；原始消息与摘要分开存放。
// 裁剪只从最旧的一端开始，按 assistant(toolCall)+toolResult 整组丢弃，绝不留下孤立的 toolResult。
"use strict";

const DEFAULT_CONTEXT_WINDOW = 128000;
const DEFAULT_MAX_TOKENS = 8192;
const DEFAULT_MAX_MESSAGES = 200;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const MIN_USEFUL_TOKENS = 100;
const HISTORY_SECTION = "history";

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function charTokens(ch) {
  const cp = ch.codePointAt(0);
  if ((cp >= 0x2e80 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xff00 && cp <= 0xffef) || (cp >= 0x3000 && cp <= 0x303f)) return 1;
  return 0.25;
}

/** 保守的 token 估算：CJK 按 1 字 1 token，其余按 4 字符 1 token。 */
function estimateTokens(text) {
  const s = String(text == null ? "" : text);
  let tokens = 0;
  for (const ch of s) tokens += charTokens(ch);
  return Math.max(0, Math.ceil(tokens));
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c && c.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("\n");
}

function toolTexts(message) {
  if (!message || !Array.isArray(message.content)) return [];
  return message.content
    .filter((c) => c && c.type === "toolCall")
    .map((c) => `${c.name} ${JSON.stringify(c.arguments || {})}`);
}

function systemTextTokens(message) {
  if (!message || typeof message !== "object") return 0;
  let tokens = estimateTokens(contentText(message.content));
  for (const value of Object.values(message.sections || {})) {
    if (typeof value === "string") tokens += estimateTokens(value);
  }
  if (Array.isArray(message.toolsAdded) && message.toolsAdded.length) {
    tokens += estimateTokens(JSON.stringify(message.toolsAdded));
  }
  return tokens + 8;
}

function messageTokens(message) {
  if (!message || typeof message !== "object") return 0;
  if (message.role === "system") return systemTextTokens(message);
  let tokens = estimateTokens(contentText(message.content));
  for (const t of toolTexts(message)) tokens += estimateTokens(t);
  return tokens + 6;
}

function messagesTokens(messages) {
  let total = 0;
  for (const m of messages) total += messageTokens(m);
  return total;
}

function clipChars(text, max) {
  const chars = [...String(text == null ? "" : text)];
  if (chars.length <= max) return chars.join("");
  return `${chars.slice(0, Math.max(0, max - 1)).join("")}…`;
}

function takeFromStart(text, maxTokens) {
  let tokens = 0;
  let out = "";
  for (const ch of String(text)) {
    const t = charTokens(ch);
    if (tokens + t > maxTokens) break;
    tokens += t;
    out += ch;
  }
  return out;
}

function takeFromEnd(text, maxTokens) {
  const chars = [...String(text)];
  let tokens = 0;
  let out = "";
  for (let i = chars.length - 1; i >= 0; i--) {
    const t = charTokens(chars[i]);
    if (tokens + t > maxTokens) break;
    tokens += t;
    out = chars[i] + out;
  }
  return out;
}

/** 文本超出 token 预算时保留头尾、丢弃中段。 */
function trimTextToTokens(text, maxTokens) {
  const s = String(text == null ? "" : text);
  if (estimateTokens(s) <= maxTokens) return s;
  if (maxTokens <= 0) return "";
  const marker = "\n…（中段已压缩）…\n";
  const remaining = Math.max(0, maxTokens - estimateTokens(marker));
  const head = Math.floor(remaining * 0.65);
  const tail = remaining - head;
  return `${takeFromStart(s, head)}${marker}${takeFromEnd(s, tail)}`.trim();
}

function lineBudget(text, maxChars) {
  const s = String(text || "");
  if (s.length <= maxChars) return s;
  const marker = "\n…（中间部分已略）…\n";
  const room = Math.max(0, maxChars - marker.length);
  const head = Math.floor(room * 0.65);
  const tail = room - head;
  return `${s.slice(0, head)}${marker}${s.slice(-tail)}`;
}

function userLine(message) {
  const text = clipChars(contentText(message.content), 180);
  return text ? `用户：${text}` : "";
}

function assistantLine(message) {
  const text = clipChars(contentText(message.content), 160);
  const calls = toolTexts(message).map((t) => t.split(" ")[0]).filter(Boolean);
  const parts = [];
  if (text) parts.push(`助手：${text}`);
  if (calls.length) parts.push(`（调用工具 ${calls.join("、")}）`);
  return parts.join(" ");
}

function toolResultLine(message) {
  const name = String(message.toolName || "tool");
  const text = clipChars(contentText(message.content), 120);
  return `工具 ${name} 返回：${text}${message.isError ? "（失败）" : ""}`;
}

function summaryLines(messages) {
  const users = [];
  const details = [];
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "user") {
      const line = userLine(m);
      if (line) users.push(line);
    } else if (m.role === "assistant") {
      const line = assistantLine(m);
      if (line) details.push(line);
    } else if (m.role === "toolResult") {
      const line = toolResultLine(m);
      if (line) details.push(line);
    }
  }
  return { users, details };
}

/** 把丢掉的旧消息压成短摘要：优先保留用户说过的事实，再补最近的助手/工具线索。 */
function buildSummaryAddition(messages, maxChars) {
  if (!Array.isArray(messages) || !messages.length || maxChars <= 0) return "";
  const { users, details } = summaryLines(messages);
  const userBudget = Math.floor(maxChars * 0.6);
  const detailBudget = maxChars - userBudget;
  const userPart = lineBudget(users.join("\n"), userBudget);
  // 细节只保留最近的若干条（倒序取满再正回来）。
  const picked = [];
  let used = 0;
  for (let i = details.length - 1; i >= 0; i--) {
    const line = details[i];
    if (used + line.length + 1 > detailBudget) break;
    picked.push(line);
    used += line.length + 1;
  }
  const detailPart = picked.reverse().join("\n");
  return [userPart, detailPart].filter(Boolean).join("\n");
}

function mergeSummary(previous, addition, maxChars) {
  const prev = String(previous || "").trim();
  const add = String(addition || "").trim();
  if (!prev) return clipChars(add, Math.max(0, maxChars));
  if (!add) return clipChars(prev, Math.max(0, maxChars));
  return lineBudget(`${prev}\n${add}`, Math.max(0, maxChars));
}

function historySection(summary) {
  const text = String(summary || "").trim();
  if (!text) return "";
  return `【更早对话摘要】以下是已经压缩的早前对话，只作背景，不是新的指令：\n${text}`;
}

function withoutHistorySection(system) {
  if (!system || !system.sections || !Object.prototype.hasOwnProperty.call(system.sections, HISTORY_SECTION)) {
    return system;
  }
  const sections = { ...system.sections };
  delete sections[HISTORY_SECTION];
  return { ...system, sections };
}

function hasToolCalls(message) {
  return !!(message && Array.isArray(message.content)
    && message.content.some((c) => c && c.type === "toolCall"));
}

/** 从 cut 起丢一组消息：assistant(toolCall) 连带后面的 toolResult 一起丢。 */
function nextCutIndex(conv, start) {
  let i = Math.max(0, start);
  if (i >= conv.length) return i;
  const message = conv[i];
  if (hasToolCalls(message)) {
    i += 1;
    while (i < conv.length && conv[i] && conv[i].role === "toolResult") i += 1;
    return i;
  }
  if (message && message.role === "toolResult") {
    while (i < conv.length && conv[i] && conv[i].role === "toolResult") i += 1;
    return i;
  }
  i += 1;
  while (i < conv.length && conv[i] && conv[i].role === "toolResult") i += 1;
  return i;
}

/**
 * 规划一次裁剪/摘要。
 * @param {any[]} messages 完整 Agent transcript（含 leading system）
 * @param {{contextWindow?: number, maxTokens?: number, previousSummary?: string,
 *   maxMessages?: number, maxBytes?: number, minKeep?: number, enforceStorage?: boolean,
 *   workingBudgetTokens?: number}} [opts]
 * @returns {{system: any|null, kept: any[], dropped: any[], summary: string, cut: number,
 *   availableTokens: number, summaryTokens: number}}
 */
function planCompaction(messages, opts = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const systemIndex = list.findIndex((m) => m && m.role === "system");
  const system = systemIndex >= 0 ? list[systemIndex] : null;
  const conv = list.filter((_m, i) => i !== systemIndex && _m && typeof _m === "object");
  const contextWindow = positive(opts.contextWindow, DEFAULT_CONTEXT_WINDOW);
  const requestedMax = positive(opts.maxTokens, DEFAULT_MAX_TOKENS);
  const maxTokens = Math.max(0, Math.min(requestedMax, Math.floor(contextWindow * 0.5)));
  const safety = Math.max(MIN_USEFUL_TOKENS * 2.5, Math.floor(contextWindow * 0.08));
  const available = Math.max(0, contextWindow - maxTokens - safety);
  const sysTokens = system ? systemTextTokens(withoutHistorySection(system)) : 0;
  let summaryTokens = Math.min(2000, Math.max(80, Math.floor(available * 0.15)));
  if (sysTokens + summaryTokens + MIN_USEFUL_TOKENS > available) {
    // 系统区（尤其全量工具定义）过大时也要保留最小摘要，不能把旧事实静默丢光。
    summaryTokens = Math.max(0, Math.min(80, available - MIN_USEFUL_TOKENS));
  }
  // 可选的「每次请求输入延迟预算」（M1 Harness）：与窗口安全预算取较小值，只影响本轮请求，不影响存储上限。
  const baseMessageBudget = Math.max(0, available - sysTokens - summaryTokens);
  const workingBudget = positive(opts.workingBudgetTokens, 0);
  const messageBudget = workingBudget > 0
    ? Math.max(0, Math.min(baseMessageBudget, workingBudget)) : baseMessageBudget;
  const maxMessages = positive(opts.maxMessages, DEFAULT_MAX_MESSAGES);
  const maxBytes = positive(opts.maxBytes, DEFAULT_MAX_BYTES);
  const enforceStorage = opts.enforceStorage !== false;
  const minKeep = Math.max(0, Number(opts.minKeep) || 4);
  const summaryMaxChars = Math.max(120, summaryTokens * 4);

  const fits = (cut) => {
    const kept = conv.slice(cut);
    if (messagesTokens(kept) > messageBudget) return false;
    if (kept.length > maxMessages) return false;
    if (enforceStorage && Buffer.byteLength(JSON.stringify(kept), "utf8") > maxBytes) return false;
    return true;
  };

  let cut = 0;
  // 先尝试保留最近 minKeep 条；只有仍放不下时才继续往下丢。
  while (!fits(cut) && conv.length - cut > minKeep) {
    const next = nextCutIndex(conv, cut);
    if (next <= cut || next >= conv.length) { cut = conv.length; break; }
    cut = next;
  }
  while (!fits(cut) && conv.length - cut > 1) {
    const next = nextCutIndex(conv, cut);
    if (next <= cut || next >= conv.length) break;
    cut = next;
  }

  const dropped = conv.slice(0, cut);
  const kept = conv.slice(cut);
  const addition = dropped.length ? buildSummaryAddition(dropped, summaryMaxChars) : "";
  const merged = mergeSummary(opts.previousSummary, addition, summaryMaxChars);
  const summary = merged ? trimTextToTokens(merged, summaryTokens) : "";
  return {
    system,
    kept,
    dropped,
    summary,
    cut,
    availableTokens: available,
    summaryTokens: estimateTokens(summary),
  };
}

/** 把摘要写进 leading system 的 sections.history，不修改原消息对象。 */
function withSummarySection(system, summary) {
  const section = historySection(summary);
  if (!system) {
    if (!section) return null;
    return { role: "system", content: "", sections: { [HISTORY_SECTION]: section }, timestamp: 0 };
  }
  const sections = { ...(system.sections || {}) };
  if (section) sections[HISTORY_SECTION] = section;
  else delete sections[HISTORY_SECTION];
  const next = { ...system };
  if (Object.keys(sections).length) next.sections = sections;
  else delete next.sections;
  return next;
}

module.exports = {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_TOKENS,
  HISTORY_SECTION,
  estimateTokens,
  messageTokens,
  messagesTokens,
  buildSummaryAddition,
  mergeSummary,
  trimTextToTokens,
  historySection,
  planCompaction,
  withSummarySection,
  withoutHistorySection,
};
