// companion/ipc.js — 「宠物 › 记忆」IPC：记忆/约定/提议/工作日志的唯一读写口。
// 只把面板用户的明确操作写进 store；模型只能经 ai/session 的 bot_* 工具提议。
"use strict";

function registerCompanionIpc({ ipcMain, deps, featureOn }) {
  const enabled = () => typeof featureOn !== "function" || featureOn("pet.memory");
  ipcMain.handle("companion:memory", (_e, action, payload) => {
    // worklog 是核心审计，不随可选记忆一起关闭。
    const worklogOnly = action === "worklogState" || action === "worklogClear";
    if (!worklogOnly && !enabled()) return { ok: false, error: "E_FEATURE_OFF" };
    const memory = deps.assistant && deps.assistant.memory;
    const worklog = deps.assistant && deps.assistant.worklog;
    if (worklogOnly) {
      const list = () => (worklog && typeof worklog.list === "function" ? worklog.list(60) : []);
      if (action === "worklogClear") { if (worklog && typeof worklog.clear === "function") worklog.clear(); }
      return { ok: true, worklog: list() };
    }
    if (!memory) return { ok: false, error: "memory-not-ready" };
    const view = () => ({ state: memory.statePublic(), worklog: worklog ? worklog.list(60) : [] });
    try {
      const p = payload && typeof payload === "object" ? payload : {};
      if (action === "add") {
        const now = Date.now();
        const r = memory.add({
          text: p.text, kind: p.kind || "fact", source: "manual", at: now, verifiedAt: now,
        });
        return { ok: r.ok, error: r.error, duplicate: r.duplicate, ...view() };
      }
      if (action === "remove") return { ok: memory.remove(p.id), ...view() };
      if (action === "clear") { memory.clear(); return { ok: true, ...view() }; }
      if (action === "addRule") {
        const r = memory.addAgreement({ text: p.text, scope: p.scope || "general", at: Date.now() });
        return { ok: r.ok, error: r.error, ...view() };
      }
      if (action === "removeRule") return { ok: memory.removeAgreement(p.id), ...view() };
      if (action === "resolveProposal") {
        const proposal = memory.statePublic().proposals.find((x) => x.id === p.id);
        const r = memory.resolveProposal(p.id, !!p.accept);
        if (r.ok && proposal && worklog) worklog.recordProposalDecision(proposal.type, !!p.accept);
        return { ok: r.ok, error: r.error, accepted: r.accepted, ...view() };
      }
      // ---- 后续事项（Thread）与临时免打扰（Attention）· 面板用户操作 ----
      if (action === "addThread") {
        const r = memory.addThread({ text: p.text, followUpAt: Number(p.followUpAt), source: "manual", at: Date.now() });
        return { ok: r.ok, error: r.error, duplicate: r.duplicate, ...view() };
      }
      if (action === "updateThread") {
        const patch = {};
        if (p.text !== undefined) patch.text = p.text;
        if (p.followUpAt !== undefined) patch.followUpAt = Number(p.followUpAt);
        const r = memory.updateThread(p.id, patch);
        return { ok: r.ok, error: r.error, ...view() };
      }
      if (action === "removeThread") return { ok: memory.removeThread(p.id), ...view() };
      if (action === "closeThread") {
        const r = memory.closeThread(p.id, p.status === "dismissed" ? "dismissed" : "completed");
        return { ok: r.ok, error: r.error, ...view() };
      }
      if (action === "reopenThread") {
        const r = memory.reopenThread(p.id);
        return { ok: r.ok, error: r.error, ...view() };
      }
      if (action === "attentionResume") { memory.clearQuiet(); return { ok: true, ...view() }; }
      if (action === "worklogClear") {
        if (worklog) worklog.clear();
        return { ok: true, ...view() };
      }
      return { ok: true, ...view() };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e), ...view() };
    }
  });
}

module.exports = { registerCompanionIpc };
