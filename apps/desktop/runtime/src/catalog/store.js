// catalog/store.js — 能力启用状态的唯一落盘（<userData>/capabilities.json）。
// 只存用户显式覆盖；默认值由 features.js / 插件清单决定。没有文件时走默认。
"use strict";
const fs = require("fs");
const path = require("path");

const VERSION = 1;
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;

function cleanEnabled(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, value] of Object.entries(raw)) {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) continue;
    if (typeof value !== "boolean") continue;
    out[id] = value;
  }
  return out;
}

function createCapabilityStore({ file } = {}) {
  let cached = null;

  function load() {
    if (cached) return cached;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!raw || raw.version !== VERSION) { cached = { version: VERSION, enabled: {} }; return cached; }
      cached = { version: VERSION, enabled: cleanEnabled(raw.enabled) };
    } catch {
      cached = { version: VERSION, enabled: {} };
    }
    return cached;
  }

  function save(next) {
    cached = next;
    if (!file) return { ok: true };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, file);
      try { fs.chmodSync(file, 0o600); } catch { /* 尽力 */ }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  function get(id) {
    const key = String(id || "");
    if (!ID_PATTERN.test(key)) return undefined;
    const value = load().enabled[key];
    return typeof value === "boolean" ? value : undefined;
  }

  function set(id, enabled) {
    const key = String(id || "");
    if (!ID_PATTERN.test(key)) return { ok: false, error: "bad-id" };
    if (typeof enabled !== "boolean") return { ok: false, error: "bad-value" };
    const cur = load();
    return save({ version: VERSION, enabled: { ...cur.enabled, [key]: enabled } });
  }

  function all() {
    return { ...load().enabled };
  }

  return { file: file || "", get, set, all };
}

module.exports = { createCapabilityStore, VERSION };
