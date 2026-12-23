// bot/approval.js — 工具审批：询问、允许一次、本会话允许、拒绝、超时自动拒绝。
// 规则按 (sessionId, originKey, tool, match) 区分来源与作用域；只有用户 IPC 能写。
// 模型 / 插件 / 外部 Agent 都拿不到这个写入入口。
"use strict";
const fs = require("fs");
const path = require("path");

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const DECISIONS = new Set(["once", "session", "deny"]);

function clean(value, max) { return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max); }

function normalizeMatch(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.kind !== "host" && raw.kind !== "path") return null;
  let value = clean(raw.value, 240);
  if (!value) return null;
  if (raw.kind === "host") value = value.toLowerCase();
  const label = clean(raw.label, 80);
  return { kind: raw.kind, value, ...(label && label !== value ? { label } : {}) };
}

function matchOk(match, args) {
  if (!match) return true;
  if (match.kind === "host") {
    try {
      const u = new URL(String(args && args.url != null ? args.url : "").trim());
      return (u.hostname || "").toLowerCase() === match.value;
    } catch { return false; }
  }
  if (match.kind === "path") {
    // B3 用户文件夹：作用域值是用户授权文件夹的 id；读取动作必须带同一个 folder。
    if (args && typeof args.folder === "string" && args.folder.trim()) {
      return args.folder.trim() === match.value;
    }
    const p = String(args && args.path != null ? args.path : "").replace(/\\/g, "/").replace(/^\.\//, "");
    if (!p) return false;
    const prefix = match.value.endsWith("/") ? match.value : match.value + "/";
    return p === match.value || p.startsWith(prefix);
  }
  return false;
}

function ruleIdentity(r) {
  return [r.originKey || "chat", r.tool, r.match ? `${r.match.kind}:${r.match.value}` : "*"].join("\u0000");
}

function viewScope(match) {
  return match ? { kind: match.kind, value: match.value, label: match.label || match.value } : null;
}

function createApprovalBroker({
  file, log = () => {}, timeoutMs = DEFAULT_TIMEOUT_MS, sessionId,
  now = Date.now, onChange = () => {}, onPending = () => {},
}) {
  const clock = () => { const v = now(); return v && v.getTime ? v.getTime() : Number(v) || Date.now(); };
  const sid = String(sessionId || `s${clock().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  let limitMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) >= 10
    ? Math.floor(Number(timeoutMs)) : DEFAULT_TIMEOUT_MS;
  const pending = new Map();
  let seq = 0;

  function loadRules() {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch (e) { if (e && e.code !== "ENOENT") log(`[approval] 规则读取失败，按空规则继续：${e.message}`); return []; }
    const out = [];
    const seen = new Set();
    for (const r of Array.isArray(raw && raw.rules) ? raw.rules : []) {
      if (!r || typeof r !== "object" || typeof r.tool !== "string" || !r.tool) continue;
      // 本会话规则绑定进程会话；重启换了 sessionId 就不再有效。只认这一种作用域。
      if (r.scope !== "session" || r.sessionId !== sid) continue;
      const expiresAt = Number(r.expiresAt) || 0;
      if (expiresAt && expiresAt <= clock()) continue;
      const maxUses = Math.max(0, Math.floor(Number(r.maxUses) || 0));
      const usedCount = Math.max(0, Math.min(maxUses || 999999, Math.floor(Number(r.usedCount) || 0)));
      if (maxUses > 0 && usedCount >= maxUses) continue;
      const tool = clean(r.tool, 64);
      const originKey = clean(r.originKey, 120) || "chat";
      const match = normalizeMatch(r.match);
      const rule = {
        id: clean(r.id, 32) || `p${out.length}`,
        tool,
        label: clean(r.label, 80) || clean(tool, 64),
        scope: "session", sessionId: sid,
        originKey,
        createdAt: Number(r.createdAt) || clock(),
        expiresAt: expiresAt || null,
        maxUses, usedCount,
        match,
        ...(r.pluginId ? { pluginId: clean(r.pluginId, 48) } : {}),
        ...(r.pluginName ? { pluginName: clean(r.pluginName, 64) } : {}),
        ...(r.source && typeof r.source === "object" && r.source.runId
          ? { source: { runId: clean(r.source.runId, 48) } } : {}),
      };
      const key = ruleIdentity(rule);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(rule);
    }
    return out;
  }

  let rules = loadRules();

  function persist() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 2, rules }, null, 2), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) { log(`[approval] 规则落盘失败：${e.message}`); }
  }

  function pruneRules() {
    const before = rules.length;
    const t = clock();
    rules = rules.filter((r) => !(r.expiresAt && r.expiresAt <= t) && !(r.maxUses > 0 && (r.usedCount || 0) >= r.maxUses));
    if (rules.length !== before) persist();
  }

  function listRules() {
    pruneRules();
    return rules.map((r) => ({
      id: r.id, tool: r.tool, label: r.label, scope: r.scope,
      createdAt: r.createdAt, expiresAt: r.expiresAt || null,
      originKey: r.originKey, match: r.match || null, scopeLabel: r.match ? r.match.value : "",
      ...(r.pluginId ? { pluginId: r.pluginId } : {}),
      ...(r.pluginName ? { pluginName: r.pluginName } : {}),
      maxUses: r.maxUses || 0, usedCount: r.usedCount || 0,
      ...(r.source && r.source.runId ? { runId: r.source.runId } : {}),
    }));
  }

  function findAllowIndex(tool, args, originKey) {
    pruneRules();
    const origin = clean(originKey, 120) || "chat";
    return rules.findIndex((r) => r.tool === tool && r.originKey === origin && matchOk(r.match, args));
  }

  /** 只查看是否有可用规则，不消耗次数；给展示层避免闪一下 waiting。 */
  function peekAllow(tool, args, originKey = "chat") {
    return findAllowIndex(tool, args, originKey) >= 0;
  }

  /** 用一次：命中即消耗一个使用次数；maxUses 用尽后立即移除。 */
  function hasAllow(tool, args, originKey = "chat") {
    const i = findAllowIndex(tool, args, originKey);
    if (i < 0) return false;
    const rule = rules[i];
    rule.usedCount = (rule.usedCount || 0) + 1;
    if (rule.maxUses > 0 && rule.usedCount >= rule.maxUses) rules.splice(i, 1);
    persist();
    if (rule.maxUses > 0 && rule.usedCount >= rule.maxUses) onChange();
    return true;
  }

  /** 写一条会话规则。风险与 canSession 在这里自查，不能只靠 resolve 的外层判断。 */
  function addSessionRule(tool, label, opts) {
    const p = opts && typeof opts === "object" ? opts : {};
    const risk = p.risk === "low" || p.risk === "medium" ? p.risk : "high";
    // M5.5：第三方插件工具首波只能「允许一次」；即使调用方误传 canSession=true 也不写规则。
    if (p.canSession === false || risk === "high" || p.pluginId) return { ok: false, error: "E_APPROVAL_FORBIDDEN" };
    const t = clock();
    const ttlMs = Number(p.ttlMs) > 0 ? Number(p.ttlMs) : 0;
    const expiresAt = Number(p.expiresAt) > 0 ? Number(p.expiresAt) : (ttlMs ? t + ttlMs : null);
    const rule = {
      id: `p${t.toString(36)}-${rules.length}-${Math.random().toString(36).slice(2, 6)}`,
      tool: clean(tool, 64),
      label: clean(label, 80) || clean(tool, 64),
      scope: "session", sessionId: sid,
      originKey: clean(p.originKey, 120) || "chat",
      createdAt: t,
      expiresAt: expiresAt || null,
      maxUses: Math.max(0, Math.floor(Number(p.maxUses) || 0)),
      usedCount: 0,
      match: normalizeMatch(p.match),
      ...(p.pluginId ? { pluginId: clean(p.pluginId, 48) } : {}),
      ...(p.pluginName ? { pluginName: clean(p.pluginName, 64) } : {}),
      ...(p.runId ? { source: { runId: clean(p.runId, 48) } } : {}),
    };
    if (!rule.tool) return { ok: false, error: "E_ARGS" };
    const idx = rules.findIndex((r) => ruleIdentity(r) === ruleIdentity(rule));
    if (idx >= 0) rule.id = rules[idx].id;
    if (idx >= 0) rules[idx] = rule; else rules.push(rule);
    persist();
    onChange();
    return { ok: true, rule: { ...rule } };
  }

  function listPendingView(item) {
    return {
      id: item.id, tool: item.tool, label: item.label, summary: item.summary,
      risk: item.risk, source: item.source, sourceLabel: item.sourceLabel,
      createdAt: item.createdAt, expiresAt: item.expiresAt, canSession: item.canSession,
      originKey: item.originKey, runId: item.runId,
      ...(item.pluginId ? { pluginId: item.pluginId } : {}),
      ...(item.pluginName ? { pluginName: item.pluginName } : {}),
      scope: viewScope(item.match),
    };
  }

  function view(item) { return listPendingView(item); }

  function settle(id, decision) {
    const item = pending.get(id);
    if (!item) return false;
    pending.delete(id);
    if (item.timer) clearTimeout(item.timer);
    if (item.signal && item.onAbort) {
      try { item.signal.removeEventListener("abort", item.onAbort); } catch { /* ignore */ }
    }
    onChange();
    item.resolve({ decision, id, tool: item.tool });
    return true;
  }

  function request(input, signal) {
    const p = input && typeof input === "object" ? input : {};
    const tool = clean(p.tool, 64);
    if (!tool) return Promise.resolve({ decision: "deny", reason: "E_ARGS" });
    const args = p.args && typeof p.args === "object" ? p.args : {};
    const originKey = clean(p.originKey, 120) || "chat";
    if (signal && signal.aborted) return Promise.resolve({ decision: "aborted", tool });
    if (hasAllow(tool, args, originKey)) return Promise.resolve({ decision: "allow", tool });
    const match = normalizeMatch(p.scope || p.match);
    return new Promise((resolve) => {
      const t = clock();
      const item = {
        id: `a${(++seq).toString(36)}-${t.toString(36)}`,
        tool,
        label: clean(p.label, 80) || tool,
        summary: clean(p.summary, 260) || clean(p.label, 80) || tool,
        risk: p.risk === "high" ? "high" : p.risk === "low" ? "low" : "medium",
        source: clean(p.source, 24) || "chat",
        canSession: p.canSession === true && p.risk !== "high" && !clean(p.pluginId, 48),
        originKey, runId: clean(p.runId, 48) || "",
        sourceLabel: clean(p.sourceLabel, 80) || "",
        match,
        pluginId: clean(p.pluginId, 48) || "",
        pluginName: clean(p.pluginName, 64) || "",
        createdAt: t, expiresAt: t + limitMs,
        resolve, signal: null, timer: null, onAbort: null,
      };
      item.timer = setTimeout(() => settle(item.id, "timeout"), limitMs);
      if (signal) {
        item.signal = signal;
        item.onAbort = () => settle(item.id, "aborted");
        signal.addEventListener("abort", item.onAbort, { once: true });
      }
      pending.set(item.id, item);
      onChange();
      try { onPending(view(item)); } catch (e) { log(`[approval] onPending 失败：${e.message}`); }
    });
  }

  function resolve(id, decision) {
    const d = decision === "allow_once" ? "once" : decision === "allow_session" ? "session" : decision;
    if (!DECISIONS.has(d)) return { ok: false, error: "E_APPROVAL_DECISION" };
    const item = pending.get(id);
    if (!item) return { ok: false, error: "E_APPROVAL_NOT_FOUND" };
    if (d === "session") {
      if (!item.canSession) return { ok: false, error: "E_APPROVAL_FORBIDDEN" };
      const added = addSessionRule(item.tool, item.label, {
        risk: item.risk, canSession: item.canSession, originKey: item.originKey,
        match: item.match, runId: item.runId,
        ...(item.pluginId ? { pluginId: item.pluginId, pluginName: item.pluginName } : {}),
      });
      if (!added.ok) return handled(added);
    }
    settle(id, d);
    return { ok: true, decision: d, id };
  }

  function handled(r) { return r && r.ok === false ? { ok: false, error: r.error || "E_APPROVAL_FORBIDDEN" } : r; }

  function revokeRule(id) {
    const before = rules.length;
    rules = rules.filter((r) => r.id !== id);
    if (rules.length === before) return { ok: false, error: "E_NOT_FOUND" };
    persist();
    onChange();
    return { ok: true, id };
  }

  function listPending() { return [...pending.values()].map(view); }
  function dropPlugin(pluginId) {
    const id = clean(pluginId, 48);
    let changed = false;
    for (const [pendingId, item] of [...pending]) if (item.pluginId === id) { settle(pendingId, "aborted"); changed = true; }
    const before = rules.length;
    rules = rules.filter((rule) => rule.pluginId !== id);
    if (rules.length !== before) { persist(); onChange(); changed = true; }
    return changed;
  }
  function cancelAll() { for (const id of [...pending.keys()]) settle(id, "aborted"); }

  /** 清空聊天只取消该来源的待审批与规则；routine / skill 来源不受影响。 */
  function cancelOrigin(originKey) {
    const origin = clean(originKey, 120) || "chat";
    let changed = false;
    for (const [id, item] of [...pending]) {
      if (item.originKey !== origin) continue;
      settle(id, "aborted");
      changed = true;
    }
    const before = rules.length;
    rules = rules.filter((r) => (r.originKey || "chat") !== origin);
    if (rules.length !== before) { persist(); onChange(); changed = true; }
    return changed;
  }

  function setTimeoutMs(ms) { if (Number.isFinite(Number(ms)) && Number(ms) >= 10) limitMs = Math.floor(Number(ms)); return limitMs; }

  /** F5：清空本会话授权规则（只影响授权记忆，不动待确认）。 */
  function clearRules() {
    const n = rules.length;
    rules = [];
    if (n) { persist(); onChange(); }
    return { ok: true, cleared: n };
  }

  return {
    request, resolve, revokeRule, listPending, listRules, hasAllow, peekAllow, addSessionRule,
    cancelAll, cancelOrigin, dropPlugin, clearRules, setTimeoutMs, timeoutMs: () => limitMs, sessionId: () => sid,
    _file: file,
  };
}

module.exports = { DEFAULT_TIMEOUT_MS, DECISIONS, createApprovalBroker, normalizeMatch };
