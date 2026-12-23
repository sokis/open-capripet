// assistant/rules.js — 用户自定义提醒规则：`<userData>/assistant/rules.json`。
//
// 默认 6 条规则在 defaults.json 里只读；这里只存用户自己加的。
// 规则形状与 reminders.evaluate() 认的字段对齐（scene/at/everyMin/days/title/body/priority/actions/pet），
// 不支持 cron、不支持脚本——能解释、能删、能一眼看懂。
"use strict";
const fs = require("fs");
const path = require("path");

const VERSION = 1;
const MAX_RULES = 20;
const MIN_EVERY_MIN = 5;
const MAX_EVERY_MIN = 720;
const SCENES = new Set(["*", "work", "home", "out", "leisure", "social", "rest"]);
const PRIOS = new Set(["low", "normal", "high"]);
const ACTIONS = new Set(["done", "snooze", "dismiss"]);
const MAX_TITLE = 40;
const MAX_BODY = 120;

function clean(value, max) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}

// update(id, patch) 可改的字段（camelCase，与规则形状对齐；id/createdAt 永不由 patch 覆盖）。
const UPDATE_KEYS = new Set(["title", "body", "at", "everyMin", "days", "scene", "priority", "actions", "pet"]);

/** 校一条用户规则；返回 {ok, rule} 或 {ok:false, error}。 */
function sanitize(raw) {
  if (!raw || typeof raw !== "object") return { ok: false, error: "bad-rule" };
  const title = clean(raw.title, MAX_TITLE);
  if (!title) return { ok: false, error: "title-required" };
  const at = typeof raw.at === "string" && /^\d{1,2}:\d{2}$/.test(raw.at.trim()) ? raw.at.trim() : null;
  if (at) {
    const [h, m] = at.split(":").map(Number);
    if (!(h >= 0 && h <= 23 && m >= 0 && m <= 59)) return { ok: false, error: "bad-time" };
  }
  const everyMin = raw.everyMin == null ? null : Math.round(Number(raw.everyMin));
  if (everyMin !== null && !(everyMin >= MIN_EVERY_MIN && everyMin <= MAX_EVERY_MIN)) {
    return { ok: false, error: "bad-interval" };
  }
  // 二选一：定点（at）或间隔（everyMin）；都给或都不给都拒绝，避免「什么时候响」说不清。
  if (!!at === (everyMin !== null)) return { ok: false, error: "need-at-or-interval" };
  const days = Array.isArray(raw.days)
    ? [...new Set(raw.days.map((d) => Math.round(Number(d))).filter((d) => d >= 0 && d <= 6))].sort()
    : [];
  const scene = raw.scene == null ? "*" : String(raw.scene);
  if (!SCENES.has(scene)) return { ok: false, error: "bad-scene" };
  const priority = PRIOS.has(raw.priority) ? raw.priority : "normal";
  const actions = Array.isArray(raw.actions)
    ? raw.actions.filter((a) => ACTIONS.has(a))
    : [];
  const pet = clean(raw.pet, 20) || null;
  const id = /^[a-z0-9][a-z0-9-]{1,23}$/.test(String(raw.id || "")) ? String(raw.id) : null;
  return {
    ok: true,
    rule: {
      id: id || `u${Date.now().toString(36)}${Math.floor(Math.random() * 1e3)}`,
      title,
      body: clean(raw.body, MAX_BODY),
      at,
      everyMin,
      days,
      scene,
      priority,
      actions: actions.length ? actions : ["done", "snooze"],
      pet,
      createdAt: Number(raw.createdAt) || Date.now(),
    },
  };
}

/** 把外部/旧版文件收拢成合法规则列表；坏条目直接丢，不阻塞启动。 */
function normalize(raw) {
  const list = raw && Array.isArray(raw.rules) ? raw.rules : [];
  const out = [];
  const ids = new Set();
  for (const item of list) {
    const r = sanitize(item);
    if (!r.ok || ids.has(r.rule.id)) continue;
    ids.add(r.rule.id);
    out.push(r.rule);
    if (out.length >= MAX_RULES) break;
  }
  return { version: VERSION, rules: out };
}

function createRules({ userDataDir, log = () => {} }) {
  const file = path.join(userDataDir, "assistant", "rules.json");
  let state = { version: VERSION, rules: [] };

  function load() {
    try {
      state = normalize(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch (e) {
      if (e && e.code !== "ENOENT") log(`[rules] 读取失败，按空规则继续：${e.message}`);
      state = { version: VERSION, rules: [] };
    }
    return state;
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), "utf8");
      fs.renameSync(tmp, file);
      return true;
    } catch (e) {
      log(`[rules] 落盘失败：${e.message}`);
      return false;
    }
  }

  function list() { return state.rules.map((r) => ({ ...r })); }
  function add(raw) {
    if (state.rules.length >= MAX_RULES) return { ok: false, error: "too-many" };
    const r = sanitize({ ...raw, id: undefined, createdAt: undefined });
    if (!r.ok) return { ok: false, error: r.error };
    if (state.rules.some((x) => x.title === r.rule.title)) return { ok: false, error: "duplicate" };
    state.rules.push(r.rule);
    save();
    log(`[rules] + ${r.rule.id} ${r.rule.title} at=${r.rule.at || "-"} every=${r.rule.everyMin || "-"}`);
    return { ok: true, rule: { ...r.rule }, rules: list() };
  }
  function remove(id) {
    const before = state.rules.length;
    state.rules = state.rules.filter((r) => r.id !== id);
    if (state.rules.length === before) return { ok: false, error: "not-found" };
    save();
    log(`[rules] - ${id}`);
    return { ok: true, rules: list() };
  }

  /**
   * 改一条已有用户规则：与当前规则合并 → sanitize 校验 → 同名拒绝 → 写盘。
   * id / createdAt 永远保留；at 与 everyMin 二选一：只给 at 自动清 everyMin，只给 everyMin 自动清 at。
   * 返回 {ok:true, rule, rules} 或 {ok:false, error}；校验/同名/落盘失败都不改内存与文件。
   */
  function update(id, patch) {
    const rid = typeof id === "string" ? id.trim() : "";
    if (!rid) return { ok: false, error: "not-found" };
    const idx = state.rules.findIndex((r) => r.id === rid);
    if (idx < 0) return { ok: false, error: "not-found" };
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, error: "bad-patch" };
    for (const key of Object.keys(patch)) {
      if (patch[key] === undefined) continue;
      if (!UPDATE_KEYS.has(key)) return { ok: false, error: "bad-key" };
    }
    const current = state.rules[idx];
    const next = { ...current };
    let touched = false;
    for (const key of UPDATE_KEYS) {
      if (patch[key] === undefined) continue;
      next[key] = patch[key];
      touched = true;
    }
    if (!touched) return { ok: false, error: "empty-patch" };
    // at / everyMin 自动互斥：给了其中一个就清掉另一个；两个都给 → sanitize 报 need-at-or-interval。
    const hasAt = patch.at !== undefined;
    const hasEvery = patch.everyMin !== undefined;
    if (hasAt && !hasEvery) next.everyMin = null;
    if (hasEvery && !hasAt) next.at = null;
    next.id = current.id;
    next.createdAt = current.createdAt;
    const r = sanitize(next);
    if (!r.ok) return { ok: false, error: r.error };
    if (state.rules.some((x) => x.id !== rid && x.title === r.rule.title)) return { ok: false, error: "duplicate" };
    state.rules[idx] = r.rule;
    if (!save()) {
      state.rules[idx] = current;
      return { ok: false, error: "save-failed" };
    }
    log(`[rules] ~ ${r.rule.id} ${r.rule.title} at=${r.rule.at || "-"} every=${r.rule.everyMin || "-"}`);
    return { ok: true, rule: { ...r.rule }, rules: list() };
  }

  load();
  return { file, list, add, remove, update, reload: load };
}

module.exports = { VERSION, MAX_RULES, MIN_EVERY_MIN, MAX_EVERY_MIN, sanitize, normalize, createRules, UPDATE_KEYS };
