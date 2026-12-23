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
createHost(id) {
    return {
      log: (message) => this.writeLog(id, message),
      tray: {
        addItem: (item) => {
          const items = this.trayItems.get(id) || new Map();
          if (items.size >= MAX_ITEMS) {
            this.writeLog(id, `托盘项超过 ${MAX_ITEMS} 个`);
            return;
          }
          items.set(item.id, {
            id: item.id,
            label: String(item.label).slice(0, 40),
            enabled: item.enabled !== false,
            onClick: item.onClick || (() => {}),
          });
          this.trayItems.set(id, items);
          this.rebuildTray();
        },
        removeItem: (itemId) => {
          const items = this.trayItems.get(id);
          if (!items) return;
          items.delete(itemId);
          if (!items.size) this.trayItems.delete(id);
          this.rebuildTray();
        },
        updateItem: (itemId, patch) => {
          const item = this.trayItems.get(id)?.get(itemId);
          if (!item) return;
          if (typeof patch.label === "string") item.label = patch.label.slice(0, 40);
          if (typeof patch.enabled === "boolean") item.enabled = patch.enabled;
          this.rebuildTray();
        },
      },
      pet: {
        bubble: (text, opts) => {
          const tone = opts && TONES.includes(opts.tone) ? opts.tone : "calm";
          this.bubble(String(text).slice(0, 200), { tone });
        },
      },
      weather: {
        current: () => this.getWeather(),
        overlay: (kind, intensity) => this.setWeatherFx(kind, intensity),
      },
      // 仅内置插件：宿主中介的遥测落盘与快照；第三方拿不到这个命名空间。
      telemetrySink: this.dev.get(id)?.source === "builtin" && this.telemetrySink
        ? (payload) => this.telemetrySink(payload.record, { write: payload.write })
        : undefined,
      // 仅内置插件：AI 驱动宠物的行为原语；第三方拿不到。
      petControl: this.dev.get(id)?.source === "builtin" && this.petControl
        ? this.petControl
        : undefined,
      // 仅内置插件：本地 AI 原语；第三方拿不到。
      ai: this.dev.get(id)?.source === "builtin" && this.ai
        ? {
            chat: (params, cb) => this.ai.chat(params).then(cb),
            agent: (params, cb) => this.ai.agent(params).then(cb),
            status: (cb) => this.ai.status().then(cb),
          }
        : undefined,
      // 仅内置插件：向宿主 UI 推送消息（当前仅 chat 通道）。
      ui: this.dev.get(id)?.source === "builtin" && this.uiPush
        ? { push: (msg) => this.uiPush(msg) }
        : undefined,
      // 仅内置插件：本机语音输出与识别状态。
      voice: this.dev.get(id)?.source === "builtin" && this.voice
        ? {
            speak: (text) => this.voice.speak(text),
            status: (cb) => this.voice.status().then(cb),
          }
        : undefined,
      task: {
        add: (input) => this.addTask(id, input),
        list: () => this.listTasks(id).map((t) => ({
          id: t.id, title: t.title, status: t.status, dueAt: t.dueAt,
        })),
        complete: (taskId) => { this.completeTask(taskId, id); },
        fail: (taskId) => { this.failTask(taskId, id); },
      },
      storage: {
        get: (key) => {
          const map = this.loadStorage(id);
          return map.has(key) ? map.get(key) : null;
        },
        set: (key, value) => {
          const map = this.loadStorage(id);
          const next = String(value);
          if (Buffer.byteLength(next) > MAX_STORAGE_VALUE) throw new Error("E_PLUGIN_QUOTA 单值超限");
          const total = [...map.entries()].reduce(
            (n, [k, v]) => n + Buffer.byteLength(k) + Buffer.byteLength(v), 0,
          );
          const prev = map.has(key) ? Buffer.byteLength(key) + Buffer.byteLength(map.get(key)) : 0;
          if (total - prev + Buffer.byteLength(key) + Buffer.byteLength(next) > MAX_STORAGE_TOTAL) {
            throw new Error("E_PLUGIN_QUOTA 总容量超限");
          }
          map.set(key, next);
          this.saveStorage(id, map);
        },
      },
      settings: {
        get: (key) => {
          const schema = this.settingsSchemaOf(id);
          const field = schema.find((f) => f.key === key);
          if (!field) return null;
          const values = this.settingValues(id);
          return Object.hasOwn(values, key) ? values[key] : null;
        },
        onChange: (fn) => {
          const subs = this.settingsSubs.get(id) || new Set();
          if (subs.size >= 4) {
            this.writeLog(id, "设置变更回调超过 4 个，已忽略");
            return;
          }
          subs.add(fn);
          this.settingsSubs.set(id, subs);
        },
      },
      timer: {
        after: (ms, fn) => {
          const map = this.timers.get(id) || new Map();
          if (map.size >= MAX_TIMERS) throw new Error("定时器数量超限");
          const timerId = ++this.timerSeq;
          const handle = setTimeout(() => {
            map.delete(timerId);
            try {
              fn();
            } catch (error) {
              this.writeLog(id, `定时器回调异常：${error.message}`);
            }
          }, Math.max(1000, ms));
          map.set(timerId, handle);
          this.timers.set(id, map);
          return timerId;
        },
        clear: (timerId) => {
          const map = this.timers.get(id);
          if (!map) return;
          const handle = map.get(timerId);
          if (handle) {
            clearTimeout(handle);
            map.delete(timerId);
          }
        },
      },
      commands: {
        on: (command, fn) => {
          const plugin = this.dev.get(id);
          const manifest = plugin ? plugin.manifest : this.list().find((p) => p.id === id);
          const declared = manifest && manifest.contributions && Array.isArray(manifest.contributions.commands)
            ? manifest.contributions.commands.some((c) => c && c.id === command) : false;
          if (!declared) throw new Error("E_COMMAND_UNKNOWN 命令未在 manifest 声明");
          this.commandHandlers.set(`${id}:${command}`, { pluginId: id, fn });
        },
      },
      events: {
        on: (topic, fn) => {
          const subs = this.eventSubs.get(topic) || new Set();
          subs.add({ pluginId: id, fn });
          this.eventSubs.set(topic, subs);
        },
        // 带来源，宿主订阅（M5.3）据此识别插件事件并做 ACL/限额。
        // plugin:true 显式标记插件来源：即使遗留插件 id 恰为 "host"，也不会被当成宿主来源绕过限额。
        emit: (topic, payload) => this.broadcast(topic, payload, { from: id, plugin: true }),
      },
    };
  },
};
