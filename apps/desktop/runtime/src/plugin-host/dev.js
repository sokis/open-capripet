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
async loadDev(dir, opts = {}) {
    // 只有内置插件（source === "builtin"）可以声明内置专用权限；installed/manual/inbox 一律 thirdparty。
    const source = opts.source === "builtin" ? "builtin" : "thirdparty";
    let inspected;
    try {
      inspected = pluginStore.inspectDirectory(dir, { source });
    } catch (error) {
      this.log(`[plugin] 开发插件加载失败 ${dir}：${error.message}`);
      this.toast(`开发插件加载失败：${error.message}`, "warn");
      return { ok: false, error: error.message };
    }
    const id = inspected.manifest.id;
    if (this.sandboxes.has(id) || this.dev.has(id) || this.state().plugins.some((p) => p.id === id)) {
      return { ok: false, error: `插件 id 已被占用：${id}` };
    }
    const entry = {
      dir: inspected.root,
      manifest: inspected.manifest,
      sandbox: null,
      watchers: [],
      timer: null,
      poisoned: false,
      source: opts.source || "manual",
    };
    this.dev.set(id, entry);
    // 内置插件按 tier/defaultEnabled 决定是否启动：core 恒开，默认/可选按用户覆盖。
    // 可选内置插件即使没启动也要留在 dev 列表里，插件中心/发现页才能把它启用。
    const builtin = entry.source === "builtin";
    if (builtin) {
      const tier = inspected.manifest.tier || "core";
      let shouldStart = true;
      if (tier !== "core") {
        const saved = this.capabilityStore && typeof this.capabilityStore.get === "function"
          ? this.capabilityStore.get(id) : undefined;
        const byDefault = typeof inspected.manifest.defaultEnabled === "boolean"
          ? inspected.manifest.defaultEnabled
          : tier === "default";
        shouldStart = typeof saved === "boolean" ? saved : byDefault;
      }
      if (!shouldStart) {
        this.log(`[plugin] 内置可选插件按默认档位保持停用 ${id}`);
        this.rebuildTray();
        return { ok: true };
      }
    }
    const started = await this.startDev(entry);
    if (!started.ok) {
      // 启动失败（如作者刚保存了语法错误）只移除运行态，不清该插件已有任务/日志。
      this.stopDev(id, { removeEntry: true, keepData: true });
      this.toast(`开发插件 ${id} 加载失败：${started.error}`, "warn");
      return started;
    }
    this.watchDev(id);
    this.log(`[plugin] 开发模式加载 ${id}（${entry.dir}）`);
    this.rebuildTray();
    this.notifyLifecycle(id, "loaded");
    return { ok: true };
  },

async startDev(entry) {
    const source = entry.source === "builtin" ? "builtin" : "thirdparty";
    let inspected;
    try {
      inspected = pluginStore.inspectDirectory(entry.dir, { source });
    } catch (error) {
      return { ok: false, error: error.message };
    }
    const id = inspected.manifest.id;
    entry.manifest = inspected.manifest;
    this.schemas.set(id, inspected.manifest.settings || []);
    let code;
    try {
      code = fs.readFileSync(path.join(entry.dir, inspected.manifest.main), "utf8");
    } catch (error) {
      return { ok: false, error: `读取插件失败：${error.message}` };
    }
    const result = await startPluginSandbox({
      id,
      code,
      permissions: inspected.manifest.permissions,
      host: this.createHost(id),
      // 只有内置来源可发任意非 host 主题 / 订阅全部 host 主题（事件 ACL，W3）。
      builtin: entry.source === "builtin",
      onFatal: (error) => this.devFatal(id, error),
    });
    if (!result.ok) {
      this.clearRuntime(id);
      this.lastError.set(id, result.error || "插件激活失败");
      return { ok: false, error: result.error || "插件激活失败" };
    }
    entry.sandbox = result.sandbox;
    entry.poisoned = false;
    this.lastError.delete(id);
    return { ok: true };
  },

watchDev(id) {
    const entry = this.dev.get(id);
    if (!entry) return;
    this.unwatchDev(entry);   // 重载后重新登记，避免重复监听
    for (const file of [path.join(entry.dir, entry.manifest.main), path.join(entry.dir, "plugin.json")]) {
      const listener = () => this.scheduleDevReload(id);
      fs.watchFile(file, { interval: 300 }, listener);
      entry.watchers.push({ file, listener });
    }
  },

unwatchDev(entry) {
    for (const watcher of entry.watchers) fs.unwatchFile(watcher.file, watcher.listener);
    entry.watchers.length = 0;
  },

async scanDevInbox() {
    if (!this.devInboxEnabled) return;
    let dirs;
    try {
      dirs = fs.readdirSync(this.devInbox, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => path.resolve(this.devInbox, d.name));
    } catch {
      return;
    }
    const present = new Set(dirs);
    for (const [id, entry] of [...this.dev]) {
      if (entry.source !== "inbox") continue;
      if (!present.has(path.resolve(entry.dir))) {
        this.log(`[plugin] 收件箱移除 ${id}`);
        this.stopDev(id, { removeEntry: true });
      }
    }
    for (const dir of dirs) {
      if ([...this.dev.values()].some((e) => path.resolve(e.dir) === dir)) continue;
      const r = await this.loadDev(dir, { source: "inbox" });
      if (!r.ok) this.log(`[plugin] 收件箱加载失败 ${dir}：${r.error}`);
    }
  },

startDevInboxWatch() {
    if (!this.devInboxEnabled || this.devInboxWatcher) return;
    try {
      this.devInboxWatcher = fs.watch(this.devInbox, { persistent: false }, () => {
        if (this.devInboxTimer) clearTimeout(this.devInboxTimer);
        this.devInboxTimer = setTimeout(() => {
          this.devInboxTimer = null;
          void this.scanDevInbox();
        }, 300);
      });
    } catch (error) {
      this.log(`[plugin] 收件箱监听失败：${error.message}`);
    }
  },

scheduleDevReload(id) {
    const entry = this.dev.get(id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.reloadDev(id);
    }, 300);
  },

async reloadDev(id) {
    const entry = this.dev.get(id);
    if (!entry) return { ok: false, error: "开发插件未加载" };
    if (entry.sandbox && !entry.poisoned) {
      try { entry.sandbox.dispose(); } catch { /* 已损坏的 runtime 不阻断重载 */ }
    }
    entry.sandbox = null;
    this.clearRuntime(id);
    const started = await this.startDev(entry);
    // 成功或失败都保持监听：失败后作者再保存一次就能重试。
    this.watchDev(id);
    if (!started.ok) {
      this.log(`[plugin] 开发插件 ${id} 重载失败：${started.error}`);
      this.toast(`开发插件 ${id} 重载失败：${started.error}`, "warn");
    } else {
      this.log(`[plugin] 开发插件 ${id} 已重载`);
    }
    this.rebuildTray();
    this.notifyLifecycle(id, "reloaded");
    return started;
  },

devFatal(id, error) {
    const entry = this.dev.get(id);
    if (!entry) return;
    entry.poisoned = true;
    this.poisonLeaks += 1;
    this.lastError.set(id, error);
    this.emitEvent("plugin", "plugin.error", { id, code: "E_PLUGIN_FATAL", msgLen: String(error).length });
    this.log(`[plugin] 开发插件 ${id} 致命错误：${error}`);
    this.toast(`开发插件 ${id} 出错，修复保存后会自动重载`, "warn");
    setImmediate(() => {
      const cur = this.dev.get(id);
      if (!cur) return;
      cur.sandbox = null;
      this.clearRuntime(id);
      this.rebuildTray();
      this.notifyLifecycle(id, "fatal");
    });
  },

stopDev(id, opts = {}) {
    const entry = this.dev.get(id);
    if (!entry) return;
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    if (entry.sandbox && !entry.poisoned) {
      try { entry.sandbox.dispose(); } catch { /* 退出/重载时尽力 */ }
    }
    entry.sandbox = null;
    this.unwatchDev(entry);
    this.clearRuntime(id);
    if (opts.removeEntry) {
      this.dev.delete(id);
      this.lastError.delete(id);
      this.dropSettings(id);
      // keepData：启动失败的作者插件保留既有任务/日志，避免一次语法错误清空数据。
      if (opts.keepData !== true) {
        this.dropTasks(id);
        this.dropLog(id);
      }
    }
    this.rebuildTray();
    this.notifyLifecycle(id, "stopped");
  },
};
