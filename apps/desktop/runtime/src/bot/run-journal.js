// bot/run-journal.js — 内嵌单会话的运行回执（F4）。
// 只存元数据白名单：不存 prompt / 回复 / 工具参数 / 文件内容 / 截图 / Key / 完整错误 message。
"use strict";
const fs = require("fs");
const path = require("path");
const { normalizeUsage } = require("./usage.js");

const MAX_RUNS = 200;
const MAX_BYTES = 512 * 1024;
const SOURCES = new Set(["chat", "routine", "skill"]);
const STATUSES = new Set(["done", "failed", "cancelled", "timeout"]);

function clean(value, max) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}
function num(value, max = 86400000) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.min(max, Math.floor(n)) : 0;
}

function ids(list, max = 12, maxLen = 48) {
  return Array.isArray(list)
    ? list.filter((x) => typeof x === "string" && x && x.length <= maxLen).slice(0, max) : [];
}

/** 上下文清单（B4）：只记「带了哪些 section / 记忆 id / 文件」，不记任何正文。 */
function normalizeContext(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const sections = (Array.isArray(raw.sections) ? raw.sections : [])
    .filter((s) => s && typeof s.key === "string" && s.key)
    .slice(0, 16)
    .map((s) => ({ key: clean(s.key, 32), chars: num(s.chars, 100000) }));
  const memory = raw.memory && typeof raw.memory === "object" ? raw.memory : null;
  const files = (Array.isArray(raw.files) ? raw.files : [])
    .filter((f) => f && typeof f === "object")
    .slice(0, 20)
    .map((f) => ({
      kind: clean(f.kind || "file", 24),
      ...(typeof f.name === "string" && f.name ? { name: clean(f.name, 120) } : {}),
      ...(typeof f.path === "string" && f.path ? { path: clean(f.path, 160) } : {}),
    }));
  const out = {};
  if (sections.length) out.sections = sections;
  if (memory) {
    out.memory = {
      ...(ids(memory.facts).length ? { facts: ids(memory.facts) } : {}),
      ...(ids(memory.agreements).length ? { agreements: ids(memory.agreements) } : {}),
      ...(ids(memory.topics, 8).length ? { topics: ids(memory.topics, 8) } : {}),
      ...(ids(memory.threads).length ? { threads: ids(memory.threads) } : {}),
      ...(memory.digest === true ? { digest: true } : {}),
    };
  }
  if (files.length) out.files = files;
  return Object.keys(out).length ? out : null;
}

function normalizeRun(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  const id = clean(raw.id != null ? raw.id : raw.runId, 48);
  if (!id) return null;
  const source = SOURCES.has(raw.source) ? raw.source : "chat";
  const status = STATUSES.has(raw.status) ? raw.status : "failed";
  const startedAt = Number(raw.startedAt) || Number(now) || Date.now();
  const finishedAt = Number(raw.finishedAt) || startedAt;
  const durationMs = raw.durationMs != null ? num(raw.durationMs) : Math.max(0, finishedAt - startedAt);
  const out = {
    id, source,
    label: clean(raw.label, 80),
    originKey: clean(raw.originKey, 120),
    jobId: clean(raw.jobId, 48),
    routineId: clean(raw.routineId, 40),
    startedAt, finishedAt, durationMs, status,
    toolCalls: num(raw.toolCalls, 10000),
    approvalWaitMs: num(raw.approvalWaitMs),
  };
  // 可选字段：没有就不写（不预埋假数据 / 0）。
  if (raw.toolAttempts != null) out.toolAttempts = num(raw.toolAttempts, 10000);
  if (raw.code != null && String(raw.code).trim()) out.code = clean(raw.code, 40);
  if (raw.provider != null && String(raw.provider).trim()) out.provider = clean(raw.provider, 60);
  if (raw.model != null && String(raw.model).trim()) out.model = clean(raw.model, 120);
  // F4：用量 / 费用、上下文清单、插话次数；字段缺省时不写，不预埋假 0。
  const usage = normalizeUsage(raw.usage);
  if (usage) out.usage = usage;
  const context = normalizeContext(raw.context);
  if (context) out.context = context;
  if (raw.steered != null) out.steered = num(raw.steered, 1000);
  if (raw.queuedMs != null) out.queuedMs = num(raw.queuedMs);
  // M1 Harness：路由 / 工具族 / 工作集指标（枚举 + 数值，不含任何正文）。
  if (raw.route === "chat" || raw.route === "act" || raw.route === "task") out.route = raw.route;
  if (typeof raw.toolFamily === "string" && raw.toolFamily.trim()) out.toolFamily = clean(raw.toolFamily, 16);
  if (typeof raw.reasonCode === "string" && raw.reasonCode.trim()) out.reasonCode = clean(raw.reasonCode, 48);
  if (raw.modelTurns != null) out.modelTurns = num(raw.modelTurns, 1000);
  if (raw.phantomToolCalls != null) out.phantomToolCalls = num(raw.phantomToolCalls, 1000);
  if (raw.firstDeltaMs != null) out.firstDeltaMs = num(raw.firstDeltaMs);
  if (raw.estimatedInputTokens != null) out.estimatedInputTokens = num(raw.estimatedInputTokens, 10000000);
  if (raw.inputBudgetTokens != null) out.inputBudgetTokens = num(raw.inputBudgetTokens, 10000000);
  if (raw.capabilitySearch && typeof raw.capabilitySearch === "object") {
    out.capabilitySearch = {
      calls: num(raw.capabilitySearch.calls, 1000), hits: num(raw.capabilitySearch.hits, 1000),
      loaded: ids(raw.capabilitySearch.loaded, 16, 96), // 插件 capability id 可到 ~89 字符
    };
  }
  // M5.5：本轮真正执行过的插件工具来源（仅 id / 名称，不含参数与结果）。
  if (Array.isArray(raw.plugins)) {
    const plugins = [];
    for (const p of raw.plugins) {
      if (!p || typeof p !== "object" || typeof p.id !== "string" || !p.id) continue;
      const entry = { id: clean(p.id, 48), ...(typeof p.name === "string" && p.name ? { name: clean(p.name, 64) } : {}) };
      if (!plugins.some((x) => x.id === entry.id)) plugins.push(entry);
      if (plugins.length >= 8) break;
    }
    if (plugins.length) out.plugins = plugins;
  }
  return out;
}

function loadRuns(file, now, log) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { if (e && e.code !== "ENOENT") log(`[run-journal] 读取失败，按空记录继续：${e.message}`); return []; }
  const arr = Array.isArray(raw && raw.runs) ? raw.runs : [];
  return arr.map((r) => normalizeRun(r, now)).filter(Boolean).slice(-MAX_RUNS);
}

function createRunJournal({ file, now = Date.now, log = () => {}, maxRuns = MAX_RUNS, maxBytes = MAX_BYTES }) {
  const clock = () => { const v = now(); return v && v.getTime ? v.getTime() : Number(v) || Date.now(); };
  let runs = loadRuns(file, clock(), log);

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      while (runs.length > maxRuns) runs.shift();
      let text = JSON.stringify({ version: 1, runs }, null, 2);
      while (runs.length > 1 && Buffer.byteLength(text, "utf8") > maxBytes) {
        runs.shift();
        text = JSON.stringify({ version: 1, runs }, null, 2);
      }
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, text + "\n", "utf8");
      fs.renameSync(tmp, file);
      return true;
    } catch (e) { log(`[run-journal] 落盘失败：${e.message}`); return false; }
  }

  function add(raw) {
    const entry = normalizeRun(raw, clock());
    if (!entry) return null;
    runs.push(entry);
    save();
    return { ...entry };
  }

  function list(limit = 20) {
    const n = Math.max(1, Math.min(maxRuns, Math.floor(Number(limit)) || 20));
    return runs.slice(-n).reverse().map((r) => ({ ...r }));
  }

  function clear() { runs = []; return save(); }

  return {
    get file() { return file; },
    add, list, clear,
    _count: () => runs.length,
  };
}

module.exports = { MAX_RUNS, MAX_BYTES, normalizeRun, normalizeContext, loadRuns, createRunJournal };
