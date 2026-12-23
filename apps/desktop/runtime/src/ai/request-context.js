// ai/request-context.js — 逐模型请求的 context（B0.2 从 ai/session.js 抽出以守 800 行）。
// 两件事：① 工作集只在本 run 的第一次请求裁剪（之后 messages 已是裁剪后的，再裁会把新消息切掉）；
// ② 每次请求按 surface 当前 ACTIVATED 重算 context.tools + leading system 的 toolsAdded 声明。
"use strict";
const { withPromptSections } = require("./prompt-context.js");
const { applyWorkingSet, toToolDecl } = require("./run-context.js");

/** 把 leading system 的 toolsAdded 同步成当前工具声明（改现有 system，不新增 system 消息）。 */
function withToolDeclarations(messages, tools) {
  if (!Array.isArray(messages)) return messages;
  const idx = messages.findIndex((m) => m && m.role === "system");
  const decls = (Array.isArray(tools) ? tools : []).filter((t) => t && t.name).map(toToolDecl);
  if (idx < 0) {
    if (!decls.length) return messages;
    return [{ role: "system", content: "", toolsAdded: decls, timestamp: Date.now() }, ...messages];
  }
  const next = messages.slice();
  const lead = { ...messages[idx] };
  if (decls.length) lead.toolsAdded = decls; else delete lead.toolsAdded;
  next[idx] = lead;
  return next;
}

/** 按 plan 的 core/prefetch 顺序 + surface 当前激活的工具，取回本轮工具实例。 */
function toolInstancesFor(surface, plan, allTools) {
  if (!surface || !plan) return null;
  const names = surface.toolNamesFor({ core: plan.core, prefetch: plan.prefetch });
  const byName = new Map((Array.isArray(allTools) ? allTools : []).filter((t) => t && t.name).map((t) => [t.name, t]));
  const out = [];
  for (const name of names) { const t = byName.get(name); if (t) out.push(t); }
  return out;
}

/** 组装一次 provider 请求的 context：工作集（仅首轮）+ sections + 当前工具面。 */
function prepareRequestContext({ context, run, sections, summary, allTools, surface }) {
  if (!context || typeof context !== "object") return context;
  let messages = context.messages;
  if (run && run.workingSet && Array.isArray(run.workingSet.messages) && !run.workingSetApplied) {
    messages = applyWorkingSet(messages, run);
    run.workingSetApplied = true;
  }
  const next = { ...context, messages: withPromptSections(messages, sections, summary) };
  if (run && run.surfacePlan && surface) {
    const tools = toolInstancesFor(surface, run.surfacePlan, allTools);
    if (tools) {
      next.tools = tools;
      next.messages = withToolDeclarations(next.messages, tools);
    }
  }
  return next;
}

module.exports = { prepareRequestContext, withToolDeclarations, toolInstancesFor };
