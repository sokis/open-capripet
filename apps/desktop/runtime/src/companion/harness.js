// companion/harness.js — 用户回合的编排入口（M1；B0.2 改为 CORE ∪ ROUTE_PREFETCH(hint) ∪ ACTIVATED 工具面）。
// 纯编排：不读写文件、不调用模型；所有状态来自调用方注入的快照（session.snapshotForRun）与 surface。
"use strict";
const { routeUser, familyToolNames } = require("./policy.js");
const { selectWorkingSet, summaryForBudget } = require("../ai/working-set.js");
const { modelTurnCapFor } = require("../ai/run-guard.js");
const { createBodySurface } = require("../body/surface.js");
const { estimateTokens } = require("../ai/compaction.js");

const AUTO_BUDGET_RATIO = 0.1;
const AUTO_MAX_TOOLS = 10;

/**
 * auto 阈值（§3.3）：可延迟定义的总 token < 本轮有效输入预算的 10% 且 <10 个工具 → 可 upfront 全量加载换速度；
 * 否则一律 search（默认 chat 预算 3500、34 个工具远超阈值 → search）。
 * 阈值用本轮 inputBudgetTokens，不用模型总 context。
 */
function autoLoadDecision(inputBudgetTokens, allTools) {
  const list = Array.isArray(allTools) ? allTools.filter((t) => t && t.name) : [];
  const budget = Math.max(0, Number(inputBudgetTokens) || 0);
  const signature = list.map((t) => ({ name: t.name, description: String(t.description || ""), parameters: t.parameters || {} }));
  const toolTokens = estimateTokens(JSON.stringify(signature));
  const threshold = Math.floor(budget * AUTO_BUDGET_RATIO);
  const upfront = list.length > 0 && list.length < AUTO_MAX_TOOLS && threshold > 0 && toolTokens < threshold;
  return { mode: upfront ? "upfront" : "search", toolCount: list.length, toolTokens, threshold, ratio: AUTO_BUDGET_RATIO, maxTools: AUTO_MAX_TOOLS };
}

function createHarness(deps = {}) {
  const nowFn = typeof deps.now === "function" ? deps.now : () => Date.now();
  const recentTurns = Number.isFinite(Number(deps.recentUserTurns)) ? Number(deps.recentUserTurns) : undefined;
  // B0.2：ACTIVATED 状态挂在 surface 上（同一 chat session 跨回合保留；reset/compaction/provider 变化时清空）。
  const surface = deps.surface && typeof deps.surface.plan === "function" ? deps.surface : createBodySurface();

  /**
   * @param {{ text?: string, snapshot?: { messages?: any[], summaryText?: string,
   *   capabilities?: any, tools?: any[] }, contextMeta?: any }} input
   */
  function prepareRun(input = {}) {
    const text = String(input.text == null ? "" : input.text);
    const snapshot = input.snapshot && typeof input.snapshot === "object" ? input.snapshot : {};
    const caps = snapshot.capabilities && typeof snapshot.capabilities === "object" ? snapshot.capabilities : {};
    const allTools = Array.isArray(snapshot.tools) ? snapshot.tools.filter((t) => t && t.name) : [];
    const toolsEnabled = caps.tools !== false && allTools.length > 0;
    // 记忆类工具是不是真的可用，以本轮实际解析出的工具为准（pet.memory 关闭时不会注入 bot_thread）。
    const memoryEnabled = allTools.some((t) => t.name === "bot_thread");
    // routeUser 仍是三档路由；B0.2 起它只决定 prefetch hint（可选预加载），不再是工具面 gate。
    const spec = routeUser({ text, toolsEnabled, memoryEnabled });
    const auto = autoLoadDecision(spec.inputBudgetTokens, allTools);
    let tools = [];
    let surfacePlan = null;
    if (toolsEnabled && auto.mode === "upfront") {
      // 少量工具（<10）且工具定义 < 预算 10%：全量 upfront 换速度（仍走 surface 的逐请求重算）。
      tools = allTools.slice();
      surfacePlan = { core: [], prefetch: allTools.map((t) => t.name), upfront: true };
    } else if (toolsEnabled) {
      const hintNames = familyToolNames(spec.toolFamily);
      const prefetch = hintNames === null ? allTools.map((t) => t.name) : hintNames;
      const planned = surface.plan(prefetch);
      const byName = new Map(allTools.map((t) => [t.name, t]));
      const seen = new Set();
      for (const name of planned.names) {
        const t = byName.get(name);
        if (t && !seen.has(t.name)) { seen.add(t.name); tools.push(t); }
      }
      surfacePlan = { core: planned.core.slice(), prefetch: planned.prefetch.slice() };
    }
    const workingSet = selectWorkingSet(Array.isArray(snapshot.messages) ? snapshot.messages : [], {
      inputBudgetTokens: spec.inputBudgetTokens,
      ...(recentTurns ? { recentUserTurns: recentTurns } : {}),
      summaryText: summaryForBudget(String(snapshot.summaryText || "")),
      // 仍按「本轮实际工具」判定：tools=[]（工具关 / 无工具）才 strip 全部旧工具组。
      // 有工具时只保留本轮工具面里的旧 toolCall/toolResult（`availableToolNames`），不再照抄旧 run 的工具。
      stripToolHistory: tools.length === 0,
      availableToolNames: tools.map((t) => t.name),
    });
    const turnCap = modelTurnCapFor(spec, tools.length > 0);
    return {
      spec, tools, workingSet,
      contextMeta: input.contextMeta || null,
      reasonCode: spec.reasonCode, createdAt: nowFn(), turnCap, auto,
      ...(surfacePlan ? { surface: surfacePlan } : {}),
    };
  }

  return { prepareRun, surface };
}

module.exports = { createHarness, autoLoadDecision, AUTO_BUDGET_RATIO, AUTO_MAX_TOOLS };
