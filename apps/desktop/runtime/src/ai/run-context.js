// ai/run-context.js — 把本轮 RunSpec 真正落到 agent：工作集过滤 + 按 run 工具基线（从 ai/session.js 抽出）。
"use strict";

/** 本轮请求只带工作集：leading system + 工作集消息 + 本 run 新产生的消息（工具调用/结果/插话）。 */
function applyWorkingSet(messages, run) {
  if (!Array.isArray(messages)) return messages;
  const sys = messages.filter((m) => m && m.role === "system");
  const start = Number.isFinite(Number(run.beforeLen)) ? Math.max(0, Number(run.beforeLen)) : 0;
  const fresh = messages.slice(start);
  return [...sys, ...run.workingSet.messages, ...fresh];
}

function toToolDecl(t) {
  return {
    name: t.name,
    description: t.description,
    parameters: JSON.parse(JSON.stringify(t.parameters || { type: "object", properties: {} })),
  };
}

/** 把本轮 RunSpec 落到 state：工具基线 = 本轮工具族；leading system 只声明这一族（去掉旧 run 的 toolsAdded/Removed）。 */
function applyPrepared(state, run, prepared, allTools) {
  if (!state || typeof state !== "object") return run;
  const tools = Array.isArray(prepared.tools) ? prepared.tools : (allTools || []);
  try { state.tools = tools; } catch { /* 赋值失败不阻塞本轮 */ }
  const msgs = Array.isArray(state.messages) ? state.messages : [];
  const leadIdx = msgs.findIndex((m) => m && m.role === "system");
  const lead = leadIdx >= 0 ? { ...msgs[leadIdx] } : { role: "system", content: "", timestamp: 0 };
  delete lead.toolsRemoved;
  if (tools.length) lead.toolsAdded = tools.map(toToolDecl); else delete lead.toolsAdded;
  const rest = msgs.filter((m, i) => i !== leadIdx && !(m && m.role === "system"));
  state.messages = [lead, ...rest];
  run.workingSet = prepared.workingSet && typeof prepared.workingSet === "object" ? prepared.workingSet : null;
  run.workingSetApplied = false;
  run.surfacePlan = prepared.surface && typeof prepared.surface === "object" ? prepared.surface : null;
  run.beforeLen = state.messages.length;
  run.estimatedInputTokens = run.workingSet ? run.workingSet.estimatedInputTokens : null;
  run.inputBudgetTokens = run.workingSet ? run.workingSet.budgetTokens : null;
  return run;
}

module.exports = { applyWorkingSet, toToolDecl, applyPrepared };
