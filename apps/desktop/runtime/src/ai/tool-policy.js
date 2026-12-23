// ai/tool-policy.js — 所有工具执行前的宿主策略（从 ai/session.js 抽出以守 800 行上限）。
// 低风险直接放行；ask 等用户在面板确认；第三方插件工具带插件来源进审批与审计；
// 等审批时暂停本轮总超时；能力失效（停用 / 旧代际）在入口与审批返回后都复查 → E_TOOL_UNAVAILABLE。
"use strict";
const { retiredToolContract } = require("../bot/tool-contracts.js");

function createToolPolicy({ bot, bodySurface, getRun, getCapabilities }) {
  async function beforeToolCall(context, signal) {
    const run = typeof getRun === "function" ? getRun() : null;
    if (!run || !bot) return undefined;
    const toolName = context && context.toolCall ? context.toolCall.name : "";
    const callId = context && context.toolCall ? context.toolCall.id : "";
    const args = (context && context.args) || {};
    const capabilities = typeof getCapabilities === "function" ? getCapabilities() : null;
    let info = bot.describe(toolName, args) || {};
    // M5.5 边界：同一条 assistant 消息里的多个 toolCall 由 pi-agent 逐个 prepare。第一个调用等待审批时
    // 插件被停用 / 卸载后，后续调用进入这里时实时契约已经移除（bot.describe → 「未登记工具」）。
    // 用退役快照补回标签 / 风险 / 插件来源，让失败关闭的调用在审批决策与工作日志里仍带来源；
    // 是否可用仍只由 bodySurface.isToolEnabled 判定（下面会立即失败关闭），不会恢复执行。
    if (!info.pluginId) {
      const retired = retiredToolContract(toolName);
      if (retired && retired.pluginId) {
        info = {
          ...info,
          label: retired.label || info.label,
          risk: retired.risk || info.risk,
          pluginId: retired.pluginId,
          pluginName: retired.pluginName || retired.pluginId,
        };
      }
    }
    const risk = info.risk || "high";
    const pluginMeta = info.pluginId ? {
      pluginId: info.pluginId, ...(info.pluginName ? { pluginName: info.pluginName } : {}),
    } : {};
    const decide = (decision, extra) => run.toolDecisions.set(callId, {
      decision, risk, ...(info.label ? { label: info.label } : {}), ...pluginMeta, ...(extra || {}),
    });
    const block = (reason, decision = "denied") => { decide(decision); return { block: true, reason }; };
    const unavailable = () => typeof bodySurface.isToolEnabled === "function" && !bodySurface.isToolEnabled(toolName);
    if (Array.isArray(run.allowedTools) && !run.allowedTools.includes(toolName)) {
      return block(`当前技能没有允许工具 ${toolName}。可用的工具：${run.allowedTools.length ? run.allowedTools.join(", ") : "无"}；请直接文字回答。`);
    }
    if (unavailable()) {
      return block(`E_TOOL_UNAVAILABLE：工具 ${toolName} 当前未启用或已失效。请重新用 capability_search 查询，或直接文字回答。`, "unavailable");
    }
    if (toolName === "screen_capture" && !(capabilities && capabilities.images)) {
      return block("当前模型未声明支持图片输入，或图片输入没有开启，不能截屏。请直接用文字说明。");
    }
    if (toolName === "user_pick_image" && !(capabilities && capabilities.images)) {
      return block("当前模型未声明支持图片输入，或图片输入没有开启，不能读取图片。请直接用文字说明。");
    }
    // B3：未在用户授权列表里的文件夹直接拒绝，不弹审批；路径逃逸仍由工具执行层兜底。
    const pre = typeof bot.precheck === "function" ? bot.precheck(toolName, args) : null;
    if (pre && pre.block) return block(pre.reason || "这次工具调用不在允许范围内。");
    const limit = Number(run.maxToolCalls) || 0;
    if (limit > 0 && run.toolCalls >= limit) {
      return block("这次任务的工具调用预算已用完。不要再次调用工具，直接用文字说明进展和结果。");
    }
    run.toolCalls += 1;
    if (info.policy !== "ask") { decide("allowed"); return undefined; }
    if (bot.approvals && typeof bot.approvals.peekAllow === "function"
      && bot.approvals.peekAllow(toolName, args, run.originKey)
      && bot.approvals.hasAllow(toolName, args, run.originKey)) {
      decide("allowed"); return undefined;
    }
    let result = { decision: "deny" };
    run.suspendTimeout?.();
    const waitMs = bot.approvals && bot.approvals.timeoutMs ? bot.approvals.timeoutMs() : 600000;
    run.onAgentState?.("waiting", { reason: "approval", tool: toolName, label: info.label, phase: "ask", holdMs: waitMs + 1000 });
    const waitStarted = Date.now();
    try {
      const pluginTag = info.pluginId ? `插件「${info.pluginName || info.pluginId}」` : "";
      const sourceLabel = pluginTag ? `${run.sourceLabel || ""}${run.sourceLabel ? " · " : ""}${pluginTag}` : run.sourceLabel;
      result = bot.approvals ? await bot.approvals.request({
        tool: toolName, label: info.label, summary: info.summary, risk,
        canSession: info.canSession, source: run.source || "chat",
        args, scope: info.scope || null,
        originKey: run.originKey, runId: run.id, sourceLabel,
        ...(info.pluginId ? { pluginId: info.pluginId, pluginName: info.pluginName || info.pluginId } : {}),
      }, signal) : { decision: "deny" };
    } catch { result = { decision: "deny" }; }
    finally {
      run.approvalWaitMs = (run.approvalWaitMs || 0) + Math.max(0, Date.now() - waitStarted);
      run.resumeTimeout?.();
    }
    if (unavailable()) {
      return block(`E_TOOL_UNAVAILABLE：工具 ${toolName} 在等待确认期间已停用或失效，本次没有执行。请重新用 capability_search 查询，或直接文字回答。`, "unavailable");
    }
    if (result.decision === "once" || result.decision === "session" || result.decision === "allow") {
      decide("allowed");
      run.onAgentState?.("working", { tool: toolName, phase: "approval-ok" });
      return undefined;
    }
    const expired = result.decision === "timeout";
    decide(expired ? "expired" : "denied");
    return {
      block: true,
      reason: expired
        ? "用户没有在时限内确认，这次工具调用已被自动拒绝。不要再次调用同一工具，可以说明情况或询问用户。"
        : result.decision === "aborted"
          ? "这次工具调用已取消（或工具已停用），没有执行。不要再次调用同一工具，可以改为文字说明。"
          : "用户拒绝了这个工具调用。不要再次调用同一工具，改成文字说明或询问用户。",
    };
  }
  return beforeToolCall;
}

module.exports = { createToolPolicy };
