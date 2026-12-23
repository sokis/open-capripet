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
loadSettingsFile() {
    const out = new Map();
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.settingsFile, "utf8"));
    } catch (error) {
      if (fs.existsSync(this.settingsFile)) {
        this.log(`[plugin] 设置文件损坏，回退默认值：${error.message}`);
      }
      return out;
    }
    if (!raw || raw.version !== 1 || !raw.plugins || typeof raw.plugins !== "object") {
      if (fs.existsSync(this.settingsFile)) this.log("[plugin] 设置文件版本不符，回退默认值");
      return out;
    }
    for (const [id, values] of Object.entries(raw.plugins)) {
      if (values && typeof values === "object" && !Array.isArray(values)) out.set(id, values);
    }
    return out;
  },

saveSettingsFile() {
    const json = JSON.stringify({
      version: 1,
      plugins: Object.fromEntries(this.settingValuesMap),
    }, null, 2);
    if (Buffer.byteLength(json) > 256 * 1024) {
      const error = new Error("设置文件超过 256KB");
      error.code = "E_PLUGIN_QUOTA";
      throw error;
    }
    fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true });
    const tmp = `${this.settingsFile}.tmp`;
    fs.writeFileSync(tmp, json, "utf8");
    fs.renameSync(tmp, this.settingsFile);
  },

valuesFor(schema, id) {
    return pluginStore.normalizeSettings(schema || [], this.settingValuesMap.get(id) || {});
  },

settingsSchemaOf(id) {
    if (this.schemas.has(id)) return this.schemas.get(id);
    const dev = this.dev.get(id);
    if (dev) {
      const schema = dev.manifest.settings || [];
      this.schemas.set(id, schema);
      return schema;
    }
    try {
      const inspected = pluginStore.inspectDirectory(path.join(this.root, id));
      const schema = inspected.manifest.settings || [];
      this.schemas.set(id, schema);
      return schema;
    } catch {
      return [];
    }
  },

settingValues(id) {
    return this.valuesFor(this.settingsSchemaOf(id), id);
  },

setSetting(id, key, value) {
    if (!this.list().some((p) => p.id === id)) {
      return { ok: false, error: `插件不存在：${id}`, code: "E_PLUGIN_NOT_FOUND" };
    }
    const schema = this.settingsSchemaOf(id);
    const field = schema.find((f) => f.key === key);
    if (!field) {
      return { ok: false, error: `没有设置项：${key}`, code: "E_PLUGIN_SETTINGS" };
    }
    const next = pluginStore.normalizeSettingValue(field, value);
    const prev = this.settingValuesMap.get(id);
    const merged = { ...(prev || {}), [key]: next };
    this.settingValuesMap.set(id, merged);
    try {
      this.saveSettingsFile();
    } catch (error) {
      if (prev) this.settingValuesMap.set(id, prev);
      else this.settingValuesMap.delete(id);
      return { ok: false, error: error.message, code: error.code || "E_PLUGIN_IO" };
    }
    this.notifySettings(id);
    return { ok: true, values: this.settingValues(id) };
  },

notifySettings(id) {
    // 开发插件不在 this.sandboxes 里，但同样要实时收到设置变化。
    const dev = this.dev.get(id);
    if (!this.sandboxes.has(id) && !(dev && dev.sandbox)) return;
    const subs = this.settingsSubs.get(id);
    if (!subs || !subs.size) return;
    for (const fn of [...subs]) {
      try {
        fn();
      } catch (error) {
        this.writeLog(id, `设置回调异常：${error.message}`);
      }
    }
  },

dropSettings(id) {
    this.settingValuesMap.delete(id);
    this.settingsSubs.delete(id);
    this.schemas.delete(id);
    try {
      this.saveSettingsFile();
    } catch (error) {
      this.log(`[plugin] 清理设置失败 ${id}：${error.message}`);
    }
  },
};
