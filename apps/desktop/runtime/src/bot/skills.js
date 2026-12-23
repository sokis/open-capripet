// bot/skills.js — P5 技能模板：纯数据的「说明 + 允许工具集」，不执行代码，只存本机。
// 数据：<userData>/agent/skills.json。调用 use() 会交给 routines.runAdHoc 作为独立任务跑。
"use strict";
const fs = require("fs");
const path = require("path");

const MAX_SKILLS = 20;
const MAX_NAME = 40;
const MAX_INSTRUCTIONS = 1200;
const MAX_TOOLS = 40;
const { listToolContracts } = require("./tool-contracts.js");
const TOOL_HINT_LIST = Object.freeze(listToolContracts().map((c) => c.name));
/** M5.5：工具提示在调用时现算（含当前启用的插件工具）；静态导出只作兼容旧引用。 */
function liveToolHints() { return listToolContracts().map((c) => c.name); }

function clean(value, max) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}
function toolName(value) {
  const s = String(value == null ? "" : value).trim();
  return /^[a-z][a-z0-9_]{0,60}$/.test(s) ? s : "";
}
function normalizeTools(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,，]+/) : [];
  const out = [];
  for (const x of list) {
    const n = toolName(x);
    if (n && !out.includes(n)) out.push(n);
    if (out.length >= MAX_TOOLS) break;
  }
  return out;
}
function normalize(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  const name = clean(raw.name, MAX_NAME);
  const instructions = String(raw.instructions == null ? "" : raw.instructions).trim().slice(0, MAX_INSTRUCTIONS);
  if (!name || !instructions) return null;
  const t = Number(raw.createdAt) || Number(now) || Date.now();
  return {
    id: clean(raw.id, 40) || `s${t.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name, instructions, tools: normalizeTools(raw.tools),
    createdAt: t, updatedAt: Number(raw.updatedAt) || t,
    lastRunAt: Number(raw.lastRunAt) || 0, lastJobId: clean(raw.lastJobId, 48) || "",
  };
}
function readFile(file, log) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { if (e && e.code !== "ENOENT") log(`[skills] 读取失败，按空数据继续：${e.message}`); return null; }
}
function writeFile(file, value, log) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) { log(`[skills] 落盘失败：${e.message}`); }
}

function createSkillManager({ userData, log = () => {}, run, now = Date.now }) {
  const file = path.join(userData, "agent", "skills.json");
  const clock = typeof now === "function" ? now : () => Number(now);
  const nowMs = () => { const v = clock(); return v && v.getTime ? v.getTime() : Number(v) || Date.now(); };
  let skills = [];
  const raw = readFile(file, log);
  for (const item of Array.isArray(raw && raw.skills) ? raw.skills : []) {
    const s = normalize(item, nowMs());
    if (s) skills.push(s);
  }
  skills = skills.slice(-MAX_SKILLS);
  function persist() { writeFile(file, { version: 1, skills }, log); }
  function view(s) { return { ...s, tools: [...s.tools] }; }
  function get(id) { return skills.find((s) => s.id === id) || null; }
  function snapshot() {
    return {
      ok: true, skills: skills.map(view),
      limits: { skills: MAX_SKILLS, name: MAX_NAME, instructions: MAX_INSTRUCTIONS, tools: MAX_TOOLS },
      toolHints: liveToolHints(),
    };
  }
  function add(input) {
    const p = input && typeof input === "object" ? input : {};
    const name = clean(p.name, MAX_NAME);
    const instructions = String(p.instructions == null ? "" : p.instructions).trim().slice(0, MAX_INSTRUCTIONS);
    if (!name) return { ok: false, error: "E_SKILL_NAME" };
    if (!instructions) return { ok: false, error: "E_SKILL_INSTRUCTIONS" };
    if (skills.length >= MAX_SKILLS) return { ok: false, error: "E_LIMIT" };
    if (skills.some((s) => s.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: "E_DUPLICATE" };
    const t = nowMs();
    const s = {
      id: `s${t.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name, instructions, tools: normalizeTools(p.tools), createdAt: t, updatedAt: t, lastRunAt: 0, lastJobId: "",
    };
    skills.push(s); persist();
    return { ok: true, skill: view(s) };
  }
  function update(id, patch) {
    const s = get(id);
    if (!s) return { ok: false, error: "E_NOT_FOUND" };
    const p = patch && typeof patch === "object" ? patch : {};
    if (p.name !== undefined) {
      const name = clean(p.name, MAX_NAME);
      if (!name) return { ok: false, error: "E_SKILL_NAME" };
      if (skills.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: "E_DUPLICATE" };
      s.name = name;
    }
    if (p.instructions !== undefined) {
      const text = String(p.instructions).trim().slice(0, MAX_INSTRUCTIONS);
      if (!text) return { ok: false, error: "E_SKILL_INSTRUCTIONS" };
      s.instructions = text;
    }
    if (p.tools !== undefined) s.tools = normalizeTools(p.tools);
    s.updatedAt = nowMs(); persist();
    return { ok: true, skill: view(s) };
  }
  function remove(id) {
    const i = skills.findIndex((s) => s.id === id);
    if (i < 0) return { ok: false, error: "E_NOT_FOUND" };
    skills.splice(i, 1); persist();
    return { ok: true };
  }
  function use(id) {
    const s = get(id);
    if (!s) return { ok: false, error: "E_NOT_FOUND" };
    if (typeof run !== "function") return { ok: false, error: "E_SKILL_RUNNER" };
    const r = run(s);
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || "E_SKILL_RUN" };
    s.lastRunAt = nowMs();
    s.lastJobId = r.job && r.job.id ? r.job.id : "";
    persist();
    return { ok: true, job: r.job, skill: view(s) };
  }
  /** F5：按域清理技能模板（不影响正在跑的任务）。 */
  function clearAll() {
    const n = skills.length;
    skills = []; persist();
    return { ok: true, removed: n };
  }
  return { list: () => skills.map(view), get, add, update, remove, use, clearAll, snapshot, file };
}

module.exports = { MAX_SKILLS, MAX_NAME, MAX_INSTRUCTIONS, MAX_TOOLS, TOOL_HINT_LIST, liveToolHints, normalizeTools, createSkillManager };
