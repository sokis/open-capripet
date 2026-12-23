// bot/automation.js — F3 自动化内核：事件名 / 触发匹配 / 去重与冷却的基础件。
// 例程的队列、预算、单并发仍在 bot/routines.js；这里只管「事件 -> 哪条规则」与幂等账本。
"use strict";
const fs = require("fs");
const path = require("path");

const SCENES = new Set(["home", "work", "out", "leisure", "social", "rest"]);
const WEATHERS = new Set(["clear", "rain", "snow", "storm", "wind"]);
const EVENT_KINDS = new Set(["webhook", "mail", "scene", "weather", "task_due"]);
const SCENE_LABELS = { home: "居家", work: "办公", out: "外出", leisure: "娱乐", social: "交流", rest: "休息" };
const WEATHER_LABELS = { clear: "晴", rain: "雨", snow: "雪", storm: "雷暴", wind: "风" };
const DEFAULT_DEDUPE_MS = 30 * 60 * 1000;
const MAX_SEEN = 400;

function clean(v, max) { return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max); }
function cooldownDefault(kind) { return kind === "scene" || kind === "weather" ? 60 : 0; }
function cooldownSec(raw, kind) {
  if (raw == null || raw === "") return cooldownDefault(kind);
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 0 || n > 86400) return null;
  return n;
}

/** 事件触发器归一化；不是事件 kinds 时返回 null，由调用方继续报 bad-trigger。 */
function normalizeEventTrigger(raw) {
  const t = raw && typeof raw === "object" ? raw : {};
  if (!EVENT_KINDS.has(t.kind)) return null;
  const cooldown = cooldownSec(t.cooldownSec, t.kind);
  if (cooldown == null) return { ok: false, error: "bad-trigger" };
  if (t.kind === "scene") {
    if (!SCENES.has(t.scene)) return { ok: false, error: "bad-trigger" };
    return { ok: true, trigger: { kind: "scene", scene: t.scene, cooldownSec: cooldown } };
  }
  if (t.kind === "weather") {
    if (!WEATHERS.has(t.weather)) return { ok: false, error: "bad-trigger" };
    return { ok: true, trigger: { kind: "weather", weather: t.weather, cooldownSec: cooldown } };
  }
  return { ok: true, trigger: { kind: t.kind, cooldownSec: cooldown } };
}

function isEventTrigger(trigger) { return !!(trigger && EVENT_KINDS.has(trigger.kind)); }
function isClockTrigger(trigger) { return !!(trigger && (trigger.kind === "daily" || trigger.kind === "interval")); }

function matchEvent(trigger, event) {
  if (!trigger || !event || trigger.kind !== event.kind) return false;
  if (trigger.kind === "scene") return trigger.scene === event.scene;
  if (trigger.kind === "weather") return trigger.weather === event.weather;
  return true;
}

function eventLabel(kind) { return ({ webhook: "收到 webhook / 文件投递时", mail: "收到新邮件时", task_due: "任务到期时" }[kind] || "事件触发"); }

/** 事件去重账本：同一 kind+id 在 TTL 内只接收一次；事件 id 缺省时由 kind/label/at 组成。 */
function createAutomationKernel({ file, now = Date.now, log = () => {}, ttlMs = DEFAULT_DEDUPE_MS, maxSeen = MAX_SEEN }) {
  const clock = () => { const v = now(); return v && v.getTime ? v.getTime() : Number(v) || Date.now(); };
  let seen = new Map();

  function load() {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const list = Array.isArray(raw && raw.seen) ? raw.seen : [];
      const t = clock();
      for (const e of list) {
        if (!e || !e.key || !(Number(e.expiresAt) > t)) continue;
        seen.set(String(e.key), Number(e.expiresAt));
      }
    } catch (e) { if (e && e.code !== "ENOENT") log(`[automation] seen 读取失败：${e.message}`); }
  }
  load();

  function prune() {
    const t = clock();
    let changed = false;
    for (const [k, exp] of seen) { if (exp <= t) { seen.delete(k); changed = true; } }
    while (seen.size > maxSeen) { seen.delete(seen.keys().next().value); changed = true; }
    if (changed) persist();
  }
  function persist() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const list = [...seen.entries()].map(([key, expiresAt]) => ({ key, expiresAt }));
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, seen: list }), "utf8");
      fs.renameSync(tmp, file);
    } catch (e) { log(`[automation] seen 落盘失败：${e.message}`); }
  }

  function accept(event) {
    if (!event || !EVENT_KINDS.has(event.kind)) return { ok: false, accepted: false, error: "E_EVENT_KIND" };
    prune();
    const id = clean(event.id != null ? event.id : (event.label || ""), 180) || `${event.kind}:${event.at != null ? event.at : ""}`;
    const key = `${event.kind}\u0000${id}`;
    if (seen.has(key)) return { ok: true, accepted: false, duplicate: true, key };
    seen.set(key, clock() + Math.max(1000, Number(ttlMs) || DEFAULT_DEDUPE_MS));
    while (seen.size > maxSeen) seen.delete(seen.keys().next().value);
    persist();
    return { ok: true, accepted: true, key };
  }

  /** F5：清空幂等账本（只影响「同一事件不重复触发」的记忆）。 */
  function clear() {
    const n = seen.size;
    seen = new Map();
    persist();
    return n;
  }

  return { accept, prune, clear, get size() { return seen.size; } };
}

module.exports = {
  SCENES, WEATHERS, EVENT_KINDS, SCENE_LABELS, WEATHER_LABELS,
  DEFAULT_DEDUPE_MS, MAX_SEEN,
  normalizeEventTrigger, isEventTrigger, isClockTrigger, matchEvent, eventLabel,
  createAutomationKernel,
};
