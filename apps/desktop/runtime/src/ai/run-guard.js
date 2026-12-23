// ai/run-guard.js — 未知工具空转护栏（M1 修订，helper 从 session.js 抽出以守住 800 行）。
//
// 背景：工具面按路由变窄后，模型仍可能照抄工作集里旧回合的工具名（或凭空编一个）去调用。
// pi-agent 对找不到的工具会回一条 `Tool xx not found` 的 isError toolResult，但 loop 仍把它
// 当 toolUse 继续下一轮；没有上限时能一路空转（实测 20 轮 / 66s 才吐出一句正文）。
// 这里只做三件事：认出「本轮工具面之外的调用」、给模型一次纠正提示、定一个模型轮数上限。
"use strict";

/** 本轮工具面之外的工具调用名（去重，按出现顺序）。没有这类调用返回 []。 */
function phantomToolNames(message, tools) {
  if (!message || message.role !== "assistant" || !Array.isArray(message.content)) return [];
  const available = new Set((Array.isArray(tools) ? tools : []).map((t) => t && t.name).filter(Boolean));
  const names = [];
  for (const block of message.content) {
    if (!block || block.type !== "toolCall") continue;
    const name = String(block.name || "");
    if (!available.has(name) && !names.includes(name)) names.push(name);
  }
  return names;
}

/** 本轮可用工具里有这个名字吗？用来把幽灵调用挡在工作日志 / 失败表情之外。 */
function isAvailableTool(name, tools) {
  return Array.isArray(tools) && tools.some((t) => t && t.name === name);
}

/**
 * 模型轮数上限：RunSpec.maxToolCalls 的 2 倍 + 2（act 4 / task 8）；无 RunSpec 返回 0 = 不限。
 * B0.2：chat 不再 tools=[] —— 带工具时至少留 6 轮（搜索 → 装载 → 调用 → 收尾），否则 2 轮上限会截断回答。
 */
function modelTurnCapFor(spec, hasTools = false) {
  if (!spec || typeof spec !== "object") return 0;
  const calls = Math.max(0, Math.floor(Number(spec.maxToolCalls) || 0));
  const base = Math.max(2, calls * 2 + 2);
  return spec.kind === "chat" && hasTools ? Math.max(base, 6) : base;
}

/** 一次性的纠正提示：宿主注入的临时 user 消息（synthetic，成功后从 transcript 移除）。 */
function phantomHint(names) {
  const list = Array.isArray(names) && names.length ? `（${names.slice(0, 3).join("、")}）` : "";
  return `（系统提示）刚才调用的工具${list}不在本轮可用的工具里，没有执行。本轮没有这些工具，请不要调用工具，直接用文字回答用户。`;
}

/**
 * 组装 pi-agent 的 finishTurn：每次模型回合结束（工具执行后）被 await。
 * - 幽灵调用：第一次注入一次纠正（synthetic user 消息）让它直接回答；再次出现 → 结束本轮；
 * - 轮数上限：RunSpec.maxToolCalls 的 2 倍 + 2（chat 2 / act 4 / task 8），防止合法工具被反复拒绝时空转。
 * 返回 { action: "end" } 让 pi-agent 立即收束，undefined 表示按原逻辑继续。
 */
function createFinishTurn({ getRun, getAgent }) {
  return function finishTurn(turn) {
    const run = typeof getRun === "function" ? getRun() : null;
    const message = turn && turn.message;
    if (!run || !message || message.role !== "assistant") return undefined;
    const agent = typeof getAgent === "function" ? getAgent() : null;
    const tools = agent && agent.state && Array.isArray(agent.state.tools) ? agent.state.tools : [];
    const phantom = phantomToolNames(message, tools);
    if (phantom.length) {
      run.phantomToolCalls = (run.phantomToolCalls || 0) + phantom.length;
      if (!run.phantomNudged) {
        run.phantomNudged = true;
        try {
          agent.steer({
            role: "user", synthetic: true, timestamp: Date.now(),
            content: [{ type: "text", text: phantomHint(phantom) }],
          });
        } catch { /* 纠正不了就由下一轮上限收束 */ }
        return undefined;
      }
      return { action: "end" };
    }
    if (run.modelTurnCap && (run.modelTurns || 0) >= run.modelTurnCap) return { action: "end" };
    return undefined;
  };
}

module.exports = { phantomToolNames, isAvailableTool, modelTurnCapFor, phantomHint, createFinishTurn };
