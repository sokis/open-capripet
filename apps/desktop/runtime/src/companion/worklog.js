// companion/worklog.js — 「它做过什么」：带日期、脱敏、可清空的工作日志。
//
// 和记忆分开：<userData>/agent/worklog.jsonl 只记「什么时候、做了什么、成没成」，
// 不存聊天原文、工具参数、文件内容或密钥。只保留固定动作名 + 结果，可安全展示。
"use strict";
const fs = require("fs");
const path = require("path");
const { listToolContracts, toolContract } = require("../bot/tool-contracts.js");

const MAX_ENTRIES = 500;
const MAX_BYTES = 256 * 1024;
const MAX_LABEL = 80;
const DECISIONS = new Set(["allowed", "proposed", "accepted", "dismissed", "error", "denied", "expired"]);
const RISKS = new Set(["low", "medium", "high"]);

// 宿主工具的固定标签（导出兼容）；动态插件工具在写入时从实时契约取 label，不能把模型给的字符串当摘要。
const TOOL_LABELS = Object.freeze(Object.fromEntries(listToolContracts().map((c) => [c.name, c.label])));

function labelFor(tool) {
  const live = toolContract(tool);
  return (live && live.label) || TOOL_LABELS[tool] || "完成了一个动作";
}
function clean(value, max) { return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max); }

function dayKey(ms) {
  const d = new Date(Number(ms) || Date.now());
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 只收白名单字段：调用方多传的 text/args 一律不会进入日志。 */
function normalizeEntry(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  const at = Number(raw.at) || Number(now) || Date.now();
  const tool = clean(raw.tool, 64); // 动态插件工具名最长 59，不能截断成另一个名字
  if (!tool) return null;
  const decision = DECISIONS.has(raw.decision) ? raw.decision : (raw.ok === false ? "error" : "allowed");
  const entry = {
    at,
    day: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.day || "")) ? String(raw.day) : dayKey(at),
    tool,
    label: clean(raw.label, MAX_LABEL) || labelFor(tool),
    ok: raw.ok !== false,
    decision,
  };
  if (RISKS.has(raw.risk)) entry.risk = raw.risk;
  if (Number.isFinite(Number(raw.ms))) entry.ms = Math.max(0, Math.min(3600000, Math.floor(Number(raw.ms))));
  if (raw.runId != null && String(raw.runId).trim()) entry.runId = clean(raw.runId, 48);
  // M5.5 来源白名单：只记插件 id / 名称，不记工具参数与结果正文。
  if (raw.pluginId != null && String(raw.pluginId).trim()) entry.pluginId = clean(raw.pluginId, 48);
  if (raw.pluginName != null && String(raw.pluginName).trim()) entry.pluginName = clean(raw.pluginName, 64);
  return entry;
}

function loadEntries(file, now = Date.now(), log = () => {}) {
  let raw = "";
  try { raw = fs.readFileSync(file, "utf8"); }
  catch (e) { if (e && e.code !== "ENOENT") log(`[worklog] 读取失败，按空日志继续：${e.message}`); return []; }
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = normalizeEntry(JSON.parse(line), now);
      if (e) out.push(e);
    } catch { /* 坏行跳过，不拖垮整份日志 */ }
  }
  return out.slice(-MAX_ENTRIES);
}

function createWorklog({ file, now = Date.now, log = () => {}, maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES }) {
  const clock = () => now().getTime ? now().getTime() : Number(now()) || Date.now();
  let entries = loadEntries(file, clock(), log);

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      while (entries.length > maxEntries) entries.shift();
      let text = entries.map((e) => JSON.stringify(e)).join("\n");
      while (entries.length > 1 && Buffer.byteLength(text, "utf8") > maxBytes) {
        entries.shift();
        text = entries.map((e) => JSON.stringify(e)).join("\n");
      }
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, text + (text ? "\n" : ""), "utf8");
      fs.renameSync(tmp, file);
      return true;
    } catch (e) {
      log(`[worklog] 落盘失败：${e.message}`);
      return false;
    }
  }

  function add(raw) {
    const entry = normalizeEntry(raw, clock());
    if (!entry) return null;
    entries.push(entry);
    save();
    return { ...entry };
  }

  return {
    get file() { return file; },
    add,
    /** pi-agent 的 tool_execution_end → 只记动作名/成败/耗时，不记参数。 */
    recordTool: (tool, info = {}) => {
      const contract = toolContract(tool);
      const pluginId = info.pluginId || (contract && contract.pluginId) || "";
      const pluginName = info.pluginName || (contract && contract.pluginName) || "";
      return add({
        tool,
        label: clean(info.label, MAX_LABEL) || labelFor(String(tool || "")),
        at: clock(),
        ok: info.ok !== false,
        decision: DECISIONS.has(info.decision)
          ? (info.decision === "allowed" && (tool === "bot_remember" || tool === "bot_add_rule")
              ? "proposed" : info.decision)
          : (info.ok === false ? "error"
            : ((tool === "bot_remember" || tool === "bot_add_rule") ? "proposed" : "allowed")),
        ...(RISKS.has(info.risk) ? { risk: info.risk } : {}),
        ...(Number.isFinite(Number(info.ms)) ? { ms: Number(info.ms) } : {}),
        ...(info.runId ? { runId: info.runId } : {}),
        ...(pluginId ? { pluginId, ...(pluginName ? { pluginName } : {}) } : {}),
      });
    },
    /** 用户接受/忽略了一条记忆或约定提议。 */
    recordProposalDecision: (type, accepted) => add({
      tool: type === "agreement" ? "bot_add_rule" : type === "thread" ? "bot_thread" : "bot_remember",
      label: type === "agreement"
        ? (accepted ? "你确认了一条约定" : "你没有采用一条约定")
        : type === "thread"
          ? (accepted ? "你确认了一件后续事项" : "你没有采用一件后续事项")
          : (accepted ? "你确认记住一件事" : "你没有采用一条记忆"),
      at: clock(),
      ok: true,
      decision: accepted ? "accepted" : "dismissed",
    }),
    /** 最新在前，方便面板直接展示。 */
    list: (limit = 60) => entries.slice(-Math.max(1, Number(limit) || 60)).reverse().map((e) => ({ ...e })),
    clear: () => { entries = []; save(); return true; },
    _count: () => entries.length,
  };
}

module.exports = {
  MAX_ENTRIES, MAX_BYTES, MAX_LABEL, TOOL_LABELS, labelFor, dayKey,
  normalizeEntry, loadEntries, createWorklog,
};
