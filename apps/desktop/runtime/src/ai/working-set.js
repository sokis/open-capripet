// ai/working-set.js — 每轮模型工作集：只带最近 N 个用户回合，按输入 token 预算整回合裁剪。
// 纯函数、零 I/O、不改 canonical transcript：返回原消息对象的子数组（原序、原引用）。
// - system 消息一律不进工作集（稳定前缀由调用方负责）；
// - 用户回合按 role==="user" 切分，从倒数第 N 条 user 起；
// - 工具组（assistant toolCall + 对应 toolResult，按 toolCallId 配对）必须整组保留：
//   边界切开时先向前回退到安全起点，宁可多带一点上下文，也不留下孤立 toolResult / 半个工具组；
// - 已结束 run 的旧 toolCall/toolResult 组不默认带进请求（§6.2）：它们既占预算，又会让模型照抄
//   已不在本轮工具面里的工具名 → pi-agent 回 `Tool xx not found` 后仍继续空转（实测 20 轮 / 66s）；
//   本轮新产生的工具调用在 fresh 消息里完整保留。
// - 超预算时整回合丢最旧（切到下一个 user 起点），只剩 1 个回合仍超则原样保留并置 overBudget:true。
"use strict";

const { estimateTokens, messageTokens, trimTextToTokens } = require("./compaction.js");

const RECENT_USER_TURNS = 3;
const SUMMARY_TARGET_TOKENS = 400;
const INPUT_ESTIMATE_SAFETY = 1.2;
const DEFAULT_INPUT_BUDGET_TOKENS = 3500;

function normalizeId(value) {
  return String(value == null ? "" : value);
}

function isToolResult(message) {
  return !!message && message.role === "toolResult";
}

/**
 * 过滤历史工具调用组（M1 修订：工具面随路由变窄后的上下文一致性）。
 * - toolNames 是数组 → 只保留这些工具（[] = 本轮没有工具）；null/undefined → 不按工具名筛。
 * - dropIds → 这些 toolCall id 的调用与结果一律剔除（`Tool xx not found` 的幽灵残留）。
 * 返回新数组、不改入参；被剔除的 toolCall 连同对应 toolResult 一起剔除，
 * assistant 的纯文本块保留（去掉 toolCall 后变成普通文本消息）。
 * @param {any[]} messages
 * @param {string[]|null} [toolNames]
 * @param {Iterable<string>} [dropIds]
 */
function filterToolHistory(messages, toolNames, dropIds) {
  const allow = Array.isArray(toolNames) ? new Set(toolNames.map((x) => String(x))) : null;
  const out = [];
  const droppedIds = new Set();
  for (const id of dropIds || []) droppedIds.add(normalizeId(id));
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== "object") { out.push(message); continue; }
    if (message.role === "assistant" && Array.isArray(message.content)) {
      const content = [];
      let changed = false;
      for (const block of message.content) {
        if (block && block.type === "toolCall" && (
          (allow && !allow.has(String(block.name || ""))) || droppedIds.has(normalizeId(block.id))
        )) {
          droppedIds.add(normalizeId(block.id));
          changed = true;
        } else content.push(block);
      }
      if (!changed) { out.push(message); continue; }
      // 还留着可用 toolCall 就必须保留（和它的 toolResult 配对）；只剩非空文本也保留成普通文本。
      const hasCall = content.some((b) => b && b.type === "toolCall");
      const hasText = content.some((b) => b && b.type === "text" && String(b.text || "").trim() !== "");
      if (hasCall || hasText) {
        out.push({ ...message, content, ...(message.stopReason === "toolUse" ? { stopReason: "stop" } : {}) });
      }
      continue;
    }
    if (message.role === "toolResult") {
      const id = normalizeId(message.toolCallId);
      if (droppedIds.has(id)) continue;
      if (allow && message.toolName != null && !allow.has(String(message.toolName))) continue;
      out.push(message);
      continue;
    }
    out.push(message);
  }
  return out;
}

const NOT_FOUND_RE = /^Tool .+ not found$/;

/** 历史里「Tool xx not found」的 toolCall id：未知工具空转的残留，不是真实工具交互（任何路由都不该带）。 */
function notFoundToolIds(messages) {
  const ids = new Set();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || m.role !== "toolResult" || m.isError !== true) continue;
    const text = (Array.isArray(m.content) ? m.content : [])
      .filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("").trim();
    if (NOT_FOUND_RE.test(text)) ids.add(normalizeId(m.toolCallId));
  }
  return ids;
}

/** 一条 assistant 消息里声明的 toolCall id（就算 id 缺失也按 "" 参与配对，保持计数一致）。 */
function toolCallIds(message) {
  if (!message || message.role !== "assistant" || !Array.isArray(message.content)) return [];
  const ids = [];
  for (const block of message.content) {
    if (block && block.type === "toolCall") ids.push(normalizeId(block.id));
  }
  return ids;
}

/** 整段输入里每个 toolCallId 的 toolResult 总数（用来判断结果是否被切在窗口外）。 */
function resultTotalsOf(conv) {
  const totals = new Map();
  for (const message of conv) {
    if (!isToolResult(message)) continue;
    const id = normalizeId(message.toolCallId);
    totals.set(id, (totals.get(id) || 0) + 1);
  }
  return totals;
}

/**
 * 判断 [start..] 这段后缀是否「工具组闭合」：
 * - assistant 声明了 toolCall 的 id → 它在整段输入里的全部 toolResult 必须都在这段后缀里；
 * - 后缀里的 toolResult 必须能对上一个后缀里的 toolCall（不允许孤立 toolResult）。
 */
function makeClosedChecker(conv, resultTotals) {
  const cache = new Map();
  return function isClosed(start) {
    if (cache.has(start)) return cache.get(start);
    const calls = new Set();
    const selectedResults = new Map();
    for (let i = start; i < conv.length; i++) {
      const message = conv[i];
      for (const id of toolCallIds(message)) calls.add(id);
      if (isToolResult(message)) {
        const id = normalizeId(message.toolCallId);
        selectedResults.set(id, (selectedResults.get(id) || 0) + 1);
      }
    }
    const ids = new Set([...calls, ...selectedResults.keys()]);
    let closed = true;
    for (const id of ids) {
      const total = resultTotals.get(id) || 0;
      const selected = selectedResults.get(id) || 0;
      // 调用在窗口里 → 它的结果必须全部在窗口里；调用在窗口外 → 一条结果也不能留。
      if (calls.has(id) ? selected !== total : selected !== 0) { closed = false; break; }
    }
    cache.set(start, closed);
    return closed;
  };
}

/** 从 anchor 向前找最近的「工具组闭合」起点；只能往回退，不能往前切（那会拆当前回合）。 */
function safeStartFor(anchor, isClosed) {
  for (let s = anchor; s >= 0; s--) {
    if (isClosed(s)) return s;
  }
  return 0;
}

/**
 * start===0 仍不闭合时，只可能是源 transcript 里就没有对应调用的孤立 toolResult（例如文件被截断）。
 * 这种消息不能留在工作集里，直接剔除；其它情况（start>0）已经在安全边界保证闭合。
 */
function dropUnmatchedToolResults(slice) {
  const declared = new Set();
  for (const message of slice) {
    for (const id of toolCallIds(message)) declared.add(id);
  }
  return slice.filter((m) => !isToolResult(m) || declared.has(normalizeId(m.toolCallId)));
}

/**
 * 摘要注入预算：超过 SUMMARY_TARGET_TOKENS（400）时用 compaction 的 trimTextToTokens 截到 400 token 内。
 * 不超时原样返回（不 trim、不补标点）。
 * @param {any} summaryText
 * @returns {string}
 */
function summaryForBudget(summaryText) {
  const text = summaryText == null ? "" : String(summaryText);
  if (estimateTokens(text) <= SUMMARY_TARGET_TOKENS) return text;
  return trimTextToTokens(text, SUMMARY_TARGET_TOKENS);
}

/**
 * 从完整 transcript 选出本轮要发给模型的工作集。
 * @param {any[]} messages 完整/近期 transcript（含 system；system 会被忽略）
 * @param {{inputBudgetTokens?: number, recentUserTurns?: number, summaryText?: string, safety?: number}} [opts]
 * @returns {{messages: any[], estimatedInputTokens: number, budgetTokens: number, safety: number,
 *   includedUserTurns: number, droppedMessages: number, truncated: boolean, overBudget: boolean,
 *   summaryText: any, filteredToolMessages: number}}
 * 字段口径：includedUserTurns = 选中消息里的 user 条数；droppedMessages = 未选中的非 system 消息条数；
 * truncated = droppedMessages > 0；overBudget = 只剩当前回合仍超预算（不截断，整回合原样保留）。
 * 传了 availableToolNames 时，先剔除不在本轮工具面里的旧工具调用组（filteredToolMessages 记剔除条数）。
 * 传 stripToolHistory:true 时，旧工具调用组全部不带（harness 默认；对话文本保留）。
 */
function selectWorkingSet(messages, opts) {
  const options = opts && typeof opts === "object" ? opts : {};
  const list = Array.isArray(messages) ? messages : [];
  // 非对象项与 system 消息不参与工作集：system 由稳定前缀单独负责。
  const conversation = list.filter((m) => m && typeof m === "object" && !Array.isArray(m) && m.role !== "system");
  // 本轮没有工具（chat/none）时旧 toolCall/toolResult 全部不带（§6.2）；也支持只留本轮工具面里的族
  // （availableToolNames）。任何路由都剔除历史里 `Tool xx not found` 的幽灵残留。
  const toolNames = options.stripToolHistory === true ? []
    : (Array.isArray(options.availableToolNames) ? options.availableToolNames : null);
  const ghostIds = notFoundToolIds(conversation);
  const conv = (toolNames !== null || ghostIds.size)
    ? filterToolHistory(conversation, toolNames, ghostIds) : conversation;

  const rawBudget = Number(options.inputBudgetTokens);
  const budgetTokens = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : DEFAULT_INPUT_BUDGET_TOKENS;
  const rawSafety = Number(options.safety);
  const safety = Number.isFinite(rawSafety) && rawSafety > 0 ? rawSafety : INPUT_ESTIMATE_SAFETY;
  const rawTurns = Number(options.recentUserTurns);
  const recentUserTurns = Number.isFinite(rawTurns) && rawTurns >= 1 ? Math.floor(rawTurns) : RECENT_USER_TURNS;
  const summaryText = options.summaryText == null ? "" : options.summaryText;
  const summaryTokens = Math.min(estimateTokens(summaryText), SUMMARY_TARGET_TOKENS);
  const effective = Math.floor(budgetTokens / safety);

  const userStarts = [];
  for (let i = 0; i < conv.length; i++) {
    if (conv[i].role === "user") userStarts.push(i);
  }

  // 候选「user 回合起点」：先取倒数第 N 条 user（不足 N 条则从 0），
  // 之后每丢一个最旧回合就切到下一条 user 起点，直到最后一条 user（仅剩 1 个回合）。
  let anchors;
  if (!userStarts.length) {
    anchors = [0];
  } else if (userStarts.length < recentUserTurns) {
    anchors = userStarts[0] === 0 ? userStarts.slice() : [0, ...userStarts];
  } else {
    anchors = userStarts.slice(userStarts.length - recentUserTurns);
  }

  const isClosed = makeClosedChecker(conv, resultTotalsOf(conv));
  // 安全起点可能把多个 anchor 收拢到同一处：去重后按起点升序尝试（越靠前保留得越多）。
  const starts = [];
  const seen = new Set();
  for (const anchor of anchors) {
    const start = safeStartFor(anchor, isClosed);
    if (!seen.has(start)) { seen.add(start); starts.push(start); }
  }
  starts.sort((a, b) => a - b);

  let chosen = { slice: [], estimated: summaryTokens };
  let overBudget = false;
  for (let i = 0; i < starts.length; i++) {
    const slice = dropUnmatchedToolResults(conv.slice(starts[i]));
    let estimated = summaryTokens;
    for (const message of slice) estimated += messageTokens(message);
    chosen = { slice, estimated };
    if (estimated <= effective) break;
    // 已经是最后一个候选（仅剩当前回合）仍超预算：保留整个回合，只打标记。
    if (i === starts.length - 1) overBudget = true;
  }

  const includedUserTurns = chosen.slice.filter((m) => m.role === "user").length;
  const droppedMessages = conv.length - chosen.slice.length;
  return {
    messages: chosen.slice,
    estimatedInputTokens: chosen.estimated,
    budgetTokens,
    safety,
    includedUserTurns,
    droppedMessages,
    truncated: droppedMessages > 0,
    overBudget,
    summaryText,
    filteredToolMessages: conversation.length - conv.length,
  };
}

module.exports = {
  RECENT_USER_TURNS,
  SUMMARY_TARGET_TOKENS,
  INPUT_ESTIMATE_SAFETY,
  summaryForBudget,
  selectWorkingSet,
  filterToolHistory,
  notFoundToolIds,
};
