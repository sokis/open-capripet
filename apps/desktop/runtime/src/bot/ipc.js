// bot/ipc.js — 面板与工具审批 / 权限的唯一 IPC。只有用户点确认/撤销会走到这里；
// 模型、插件和外部 agent.sock 都不暴露这个入口。
"use strict";
const path = require("path");
const { domainState, exportToFile, importFromFile, clearDomainData } = require("./data-backup.js");

function registerBotIpc({ ipcMain, deps }) {
  const botOf = () => (deps.chatHost && deps.chatHost.bot) || null;
  const isOn = (bot) => {
    try { return typeof bot.isEnabled === "function" ? bot.isEnabled() !== false : true; }
    catch { return false; }
  };
  const off = { ok: false, error: "E_FEATURE_OFF" };
  const view = (bot) => ({
    ok: true,
    pending: bot.approvals.listPending(),
    rules: bot.approvals.listRules(),
    workspace: bot.workspace.root,
  });
  ipcMain.handle("bot:approval", async (_e, action, payload) => {
    const bot = botOf();
    if (!bot || !bot.approvals) return { ok: false, error: "E_BOT_NOT_READY" };
    if (!isOn(bot)) return off;
    try {
      const p = payload && typeof payload === "object" ? payload : {};
      if (action === "resolve") return { ...view(bot), ...bot.approvals.resolve(p.id, p.decision) };
      if (action === "revoke") return { ...view(bot), ...bot.approvals.revokeRule(p.id) };
      if (action === "openWorkspace") {
        bot.workspace.ensure();
        if (!deps.shell || typeof deps.shell.openPath !== "function") return { ...view(bot), ok: false, error: "E_NO_SHELL" };
        const err = await deps.shell.openPath(bot.workspace.root);
        return { ...view(bot), ...(err ? { ok: false, error: err } : {}) };
      }
      if (action === "state" && p.withTools === true) {
        return { ...view(bot), tools: typeof bot.listTools === "function" ? bot.listTools() : [] };
      }
      return view(bot);
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });

  ipcMain.handle("bot:routines", async (_e, action, payload) => {
    const bot = botOf();
    const mgr = bot && bot.routines;
    if (!mgr) return { ok: false, error: "E_ROUTINES_NOT_READY" };
    if (!isOn(bot)) return off;
    const state = () => ({ ok: true, ...mgr.snapshot() });
    try {
      const p = payload && typeof payload === "object" ? payload : {};
      if (action === "add") return { ...state(), ...mgr.add(p) };
      if (action === "template") return { ...state(), ...mgr.addTemplate(p.id) };
      if (action === "toggle") return { ...state(), ...mgr.setEnabled(p.id, p.enabled === true) };
      if (action === "update") return { ...state(), ...mgr.update(p.id, p.patch || p) };
      if (action === "remove") return { ...state(), ...mgr.remove(p.id) };
      if (action === "run") return { ...state(), ...mgr.runNow(p.id) };
      if (action === "cancel") return { ...state(), ...mgr.cancelJob(p.id) };
      if (action === "retry") return { ...state(), ...mgr.retryJob(p.id) };
      if (action === "openArtifact") {
        const job = (typeof mgr.listJobs === "function" ? mgr.listJobs() : []).find((j) => j.id === p.id);
        const rel = String(p.path || "");
        if (!job || !Array.isArray(job.artifacts) || !job.artifacts.includes(rel)) {
          return { ...state(), ok: false, error: "E_ARTIFACT" };
        }
        if (!deps.shell || typeof deps.shell.openPath !== "function") return { ...state(), ok: false, error: "E_NO_SHELL" };
        const clean = bot.workspace.resolve(rel);
        const err = await deps.shell.openPath(path.join(bot.workspace.root, clean));
        return { ...state(), ...(err ? { ok: false, error: err } : {}) };
      }
      return state();
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });

  ipcMain.handle("bot:skills", async (_e, action, payload) => {
    const bot = botOf();
    const mgr = bot && bot.skills;
    if (!mgr) return { ok: false, error: "E_SKILLS_NOT_READY" };
    if (!isOn(bot)) return off;
    const state = () => mgr.snapshot();
    try {
      const p = payload && typeof payload === "object" ? payload : {};
      if (action === "add") return { ...state(), ...mgr.add(p) };
      if (action === "update") return { ...state(), ...mgr.update(p.id, p.patch || p) };
      if (action === "remove") return { ...state(), ...mgr.remove(p.id) };
      if (action === "use") return { ...state(), ...mgr.use(p.id) };
      return state();
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });

  ipcMain.handle("bot:runs", async (_e, action, payload) => {
    const bot = botOf();
    const journal = bot && bot.runJournal;
    if (!journal) return { ok: false, error: "E_RUNS_NOT_READY" };
    if (!isOn(bot)) return off;
    try {
      if (action === "clear") {
        journal.clear();
        return { ok: true, runs: journal.list(20) };
      }
      return { ok: true, runs: journal.list(20) };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });

  // B3：用户明确添加「可让模型只读的文件夹」的唯一入口（桌面文件选择框）。
  async function pickFolder() {
    const d = deps.dialog;
    if (!d || typeof d.showOpenDialog !== "function") return { ok: false, error: "E_NO_DIALOG" };
    const options = { title: "选择允许小羯只读的文件夹", properties: ["openDirectory"] };
    try {
      const panel = deps.panelWin;
      let parent = null;
      if (panel && !panel.isDestroyed() && panel.isVisible()) {
        try { panel.show(); panel.focus(); if (deps.app && deps.app.focus) deps.app.focus({ steal: true }); } catch { /* ignore */ }
        parent = panel;
      }
      const r = parent ? await d.showOpenDialog(parent, options) : await d.showOpenDialog(options);
      if (!r || r.canceled || !Array.isArray(r.filePaths) || !r.filePaths[0]) return { ok: false, error: "E_CANCEL" };
      return { ok: true, path: r.filePaths[0] };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }
  ipcMain.handle("bot:folders", async (_e, action, payload) => {
    const bot = botOf();
    const folders = bot && bot.folders;
    if (!folders) return { ok: false, error: "E_FOLDERS_NOT_READY" };
    if (!isOn(bot)) return off;
    const state = () => ({ ok: true, folders: folders.list() });
    try {
      const p = payload && typeof payload === "object" ? payload : {};
      if (action === "add") {
        let target = typeof p.path === "string" && p.path.trim() ? p.path.trim() : "";
        if (!target) {
          const picked = await pickFolder();
          if (!picked.ok) return { ...state(), ...picked };
          target = picked.path;
        }
        const r = folders.add(target);
        return { ...state(), ...r };
      }
      if (action === "remove") return { ...state(), ...folders.remove(p.id) };
      return state();
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });

  // F5：数据与恢复 —— 备份导出 / 导入 / 按域清理。导出不含 Key 与聊天原文。
  async function pickDataFile(kind, defaultName) {
    const d = deps.dialog;
    if (!d) return { ok: false, error: "E_NO_DIALOG" };
    const options = kind === "save"
      ? { title: "导出小羯数据备份", defaultPath: path.join(deps.app.getPath("documents") || deps.app.getPath("home"), defaultName),
          filters: [{ name: "小羯数据备份", extensions: ["json"] }] }
      : { title: "选择小羯数据备份", properties: ["openFile"], filters: [{ name: "小羯数据备份", extensions: ["json"] }] };
    try {
      const panel = deps.panelWin;
      let parent = null;
      if (panel && !panel.isDestroyed() && panel.isVisible()) {
        try { panel.show(); panel.focus(); if (deps.app && deps.app.focus) deps.app.focus({ steal: true }); } catch { /* ignore */ }
        parent = panel;
      }
      const r = kind === "save"
        ? (parent ? await d.showSaveDialog(parent, options) : await d.showSaveDialog(options))
        : (parent ? await d.showOpenDialog(parent, options) : await d.showOpenDialog(options));
      if (!r || r.canceled || (kind === "save" ? !r.filePath : !(r.filePaths && r.filePaths[0]))) {
        return { ok: false, error: "E_CANCEL" };
      }
      return { ok: true, file: kind === "save" ? r.filePath : r.filePaths[0] };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }

  async function clearLiveDomain(bot, id) {
    const assistant = deps.assistant || null;
    if (id === "runs") return bot.runJournal ? bot.runJournal.clear() : null;
    if (id === "worklog") {
      const wl = assistant && assistant.worklog;
      if (wl && typeof wl.clear === "function") { wl.clear(); return true; }
      return null;
    }
    if (id === "jobs") return bot.routines && bot.routines.clearFinished ? bot.routines.clearFinished() : null;
    if (id === "automation") return bot.routines && bot.routines.clearAutomation ? bot.routines.clearAutomation() : null;
    if (id === "memory") {
      const mem = assistant && assistant.memory;
      if (mem && typeof mem.clear === "function") { mem.clear(); return true; }
      return null;
    }
    if (id === "toolPolicy") return bot.approvals && bot.approvals.clearRules ? bot.approvals.clearRules() : null;
    if (id === "folders") {
      if (!bot.folders) return null;
      for (const f of bot.folders.list()) bot.folders.remove(f.id);
      return true;
    }
    if (id === "notes") {
      if (!assistant || typeof assistant.listNotes !== "function") return null;
      // listNotes 给模型展示时只回最近 80 条；清空要循环到真的没有。
      for (let round = 0; round < 10; round += 1) {
        const list = assistant.listNotes({ includeDone: true });
        if (!list.length) break;
        for (const n of list) assistant.deleteNote(n.id);
      }
      return true;
    }
    if (id === "skills") return bot.skills && bot.skills.clearAll ? bot.skills.clearAll() : null;
    return null;
  }

  ipcMain.handle("bot:data", async (_e, action, payload) => {
    const userData = deps.app.getPath("userData");
    const p = payload && typeof payload === "object" ? payload : {};
    try {
      if (action === "state") {
        const st = domainState({ userData, now: Date.now() });
        return { ...st, ok: true, backupDir: path.join(userData, "agent", "backups"), requiresRestart: false };
      }
      if (action === "export") {
        let file = typeof p.dest === "string" && p.dest.trim() ? p.dest.trim() : "";
        if (!file) {
          const picked = await pickDataFile("save", `xiaojie-backup-${new Date().toISOString().slice(0, 10)}.json`);
          if (!picked.ok) return picked;
          file = picked.file;
        }
        const r = exportToFile(file, { userData, now: Date.now(), appVersion: (deps.app.getVersion && deps.app.getVersion()) || "" });
        return r && r.ok ? { ...r, ok: true } : { ok: false, error: (r && r.error) || "E_EXPORT" };
      }
      if (action === "import") {
        let file = typeof p.path === "string" && p.path.trim() ? p.path.trim() : "";
        if (!file) {
          const picked = await pickDataFile("open");
          if (!picked.ok) return picked;
          file = picked.file;
        }
        const r = importFromFile(file, { userData, now: Date.now() });
        return r && r.ok ? { ...r, ok: true } : { ok: false, error: (r && r.error) || "E_IMPORT", details: r && r.details };
      }
      if (action === "clear") {
        const id = String(p.domain || p.id || "");
        const bot = botOf() || {};
        if (!["runs", "worklog", "jobs", "automation", "memory", "toolPolicy", "folders", "notes", "skills"].includes(id)) {
          return { ok: false, error: "E_DATA_DOMAIN" };
        }
        const live = await clearLiveDomain(bot, id);
        if (live == null) return { ok: false, error: "E_CLEAR_LIVE" };
        // 运行中的实例已通过各自 clear API 落盘；文件型 domain 再兜底写一次空值。
        // jobs 只在运行态可清（含 prompt/结果原文），不进备份域，清空失败也不影响结果。
        try { clearDomainData(id, { userData, now: Date.now() }); } catch { /* live clear 已生效 */ }
        return { ok: true, id, requiresRestart: false };
      }
      return { ok: false, error: "E_DATA_ACTION" };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });
}

module.exports = { registerBotIpc };
