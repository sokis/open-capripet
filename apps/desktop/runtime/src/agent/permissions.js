// agent/permissions.js — Agent 授权文件。默认全拒绝；坏 JSON、未知 scope、版本不符一律回落默认。
"use strict";
const fs = require("fs");
const path = require("path");

const VERSION = 1;
const SCOPES = [
  "agent.pet.write",
  "agent.settings.write",
  "agent.telemetry.write",
  "agent.pack.write",
  "agent.plugin.write",
  "agent.tray.write",
];

function defaults() {
  const scopes = {};
  for (const s of SCOPES) scopes[s] = false;
  return { version: VERSION, scopes, updatedAt: null };
}

/** 只认 `=== true`：字符串 "true"、1、缺失都视为拒绝。 */
function normalize(raw) {
  const base = defaults();
  if (!raw || typeof raw !== "object" || raw.version !== VERSION) return base;
  const src = raw.scopes && typeof raw.scopes === "object" ? raw.scopes : {};
  for (const s of SCOPES) if (src[s] === true) base.scopes[s] = true;
  if (typeof raw.updatedAt === "string") base.updatedAt = raw.updatedAt;
  return base;
}

function load(file) {
  try {
    return normalize(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return defaults();
  }
}

function save(file, scopes) {
  const next = normalize({
    version: VERSION,
    scopes: scopes || {},
    updatedAt: new Date().toISOString(),
  });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return next;
}

function allowed(cfg, scope) {
  return !!(cfg && cfg.scopes && cfg.scopes[scope] === true);
}

/** 300ms 轮询；返回停止函数。文件没变化时不回调。 */
function watch(file, cb) {
  let last = null;
  let first = true;
  const timer = setInterval(() => {
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch { text = ""; }
    if (first) { first = false; last = text; cb(load(file)); return; }
    if (text === last) return;
    last = text;
    cb(load(file));
  }, 300);
  if (timer.unref) timer.unref();
  return () => clearInterval(timer);
}

module.exports = { VERSION, SCOPES, defaults, normalize, load, save, allowed, watch };
