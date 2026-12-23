// catalog/runtime.js — 宿主启动时创建能力状态存储并跑一次旧使用痕迹迁移。
// 各子系统共享同一个 store 实例，避免能力页、插件管理器与助理各自读盘不一致。
"use strict";
const defaultFs = require("fs");
const defaultPath = require("path");
const { createCapabilityStore } = require("./store.js");
const { featureEnabled } = require("./features.js");
const { migrateLegacyUsage } = require("./migrate.js");

let store = null;

function init({ userData, fs = defaultFs, path = defaultPath } = {}) {
  store = createCapabilityStore({ file: path.join(userData, "capabilities.json") });
  try { migrateLegacyUsage({ store, userData, fs, path }); } catch { /* 坏数据不阻断启动 */ }
  return store;
}

function getStore() { return store; }
function featureOn(id) { return featureEnabled(store, id); }

module.exports = { init, getStore, featureOn };
