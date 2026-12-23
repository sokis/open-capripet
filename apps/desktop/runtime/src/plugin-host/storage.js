// plugins/mixin.js — 插件管理器方法组（mixin，方法体与原来一致）。
"use strict";

const fs = require("fs");
const path = require("path");
const { startPluginSandbox } = require("../../dist/vendor/pet-kernel.cjs");
const pluginStore = require("../../dist/vendor/pet-plugins.cjs");
const {
  MAX_ENABLED, MAX_ITEMS, MAX_TIMERS, MAX_STORAGE_VALUE, MAX_STORAGE_TOTAL,
  MAX_LOG, TONES, safeJson,
} = require("./constants");

module.exports = {
loadStorage(id) {
    if (this.storage.has(id)) return this.storage.get(id);
    const file = path.join(this.dataDir, `${id}.json`);
    let map = new Map();
    try {
      const raw = safeJson(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object") {
        map = new Map(Object.entries(raw).filter(([, v]) => typeof v === "string"));
      }
    } catch {
      /* 没有数据文件 */
    }
    this.storage.set(id, map);
    return map;
  },

saveStorage(id, map) {
    const file = path.join(this.dataDir, `${id}.json`);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(map)), "utf8");
    fs.renameSync(tmp, file);
  },
};
