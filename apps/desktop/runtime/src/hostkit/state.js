// state.js — pet-state.json 的读写原语。
// patch 先累积、500ms 统一落盘；临时文件 + rename 防半截 JSON。行为与原先 main.js 内一致。
"use strict";
const fs = require("fs");
const path = require("path");
const { app } = require("electron");

const STATE_FILE = "pet-state.json";
let log = () => {};
function setLogger(fn) {
  if (typeof fn === "function") log = fn;
}

function statePath() {
  return path.join(app.getPath("userData"), STATE_FILE);
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), "utf8"));
  } catch {
    return {};
  }
}

let saveTimer = null;
let pendingStatePatch = null;

function flushState() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!pendingStatePatch) return;
  const patch = pendingStatePatch;
  pendingStatePatch = null;
  try {
    const next = { ...loadState(), ...patch };
    fs.mkdirSync(path.dirname(statePath()), { recursive: true });
    const tmp = statePath() + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(next, "utf8"), "utf8");
    fs.renameSync(tmp, statePath());
  } catch (e) {
    log(`[gate] STATE flush FAIL ${e.message}`);
  }
}

function saveState(patch) {
  pendingStatePatch = { ...(pendingStatePatch || {}), ...patch };
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushState, 500);
}

// 门禁用：丢弃未落盘的 patch，避免 500ms timer 把备份覆盖掉。
function discardPending() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  pendingStatePatch = null;
}

// PackHost 需要同步看到刚 patch 的状态；saveState 有 500ms debounce，不能直接读盘。
function currentState() {
  return { ...loadState(), ...(pendingStatePatch || {}) };
}

module.exports = { STATE_FILE, setLogger, statePath, loadState, flushState, saveState, currentState, discardPending };
