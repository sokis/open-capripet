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
loadTasks() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.tasksFile, "utf8"));
      if (!raw || raw.version !== 1 || !Array.isArray(raw.tasks)) return [];
      return raw.tasks.filter((t) =>
        t && typeof t.id === "string" && typeof t.pluginId === "string" &&
        typeof t.title === "string" && ["open", "done", "failed"].includes(t.status) &&
        (t.dueAt === null || typeof t.dueAt === "number") &&
        (t.notifiedAt === undefined || t.notifiedAt === null || typeof t.notifiedAt === "number"));
    } catch {
      return [];
    }
  },

saveTasks() {
    const tmp = `${this.tasksFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, tasks: this.tasks }), "utf8");
    fs.renameSync(tmp, this.tasksFile);
  },

listTasks(pluginId) {
    return this.tasks
      .filter((t) => !pluginId || t.pluginId === pluginId)
      .map((t) => ({
        id: t.id, pluginId: t.pluginId, title: t.title,
        status: t.status, dueAt: t.dueAt, createdAt: t.createdAt,
        notifiedAt: t.notifiedAt ?? null,
      }));
  },

addTask(pluginId, input) {
    const title = String((input && input.title) || "").trim().slice(0, 80);
    if (!title) return null;
    const open = this.tasks.filter((t) => t.pluginId === pluginId && t.status === "open").length;
    if (open >= 50) return null;
    const dueMin = Number(input && input.dueMin);
    // 沙箱插件只能用 dueMin；dueAt 是宿主/门禁的内部通道（到期即触发）。
    const explicitDue = input && typeof input.dueAt === "number" ? input.dueAt : null;
    const dueAt = explicitDue !== null ? explicitDue
      : Number.isFinite(dueMin) && dueMin >= 1 && dueMin <= 1440
        ? Date.now() + dueMin * 60 * 1000 : null;
    const now = Date.now();
    const id = `t-${now.toString(36)}-${(++this.taskSeq).toString(36)}`;
    const task = { id, pluginId, title, status: "open", dueAt, createdAt: now, updatedAt: now };
    this.tasks.push(task);
    this.saveTasks();
    this.emitTask("task.created", task);
    return id;
  },

setTaskStatus(id, status, pluginId) {
    const task = this.tasks.find((t) => t.id === id);
    if (!task || task.status !== "open") return false;
    if (pluginId && task.pluginId !== pluginId) return false;
    task.status = status;
    task.updatedAt = Date.now();
    this.saveTasks();
    this.emitTask(status === "done" ? "task.completed" : "task.failed", task);
    return true;
  },

completeTask(id, pluginId) { return this.setTaskStatus(id, "done", pluginId); },

failTask(id, pluginId) { return this.setTaskStatus(id, "failed", pluginId); },

/** 卸载清理：删除该插件的全部任务（open/done/failed），其他插件与宿主任务不动；返回删除条数。 */
dropTasks(pluginId) {
    if (typeof pluginId !== "string" || !pluginId) return 0;
    const before = this.tasks.length;
    const kept = this.tasks.filter((t) => !t || t.pluginId !== pluginId);
    if (kept.length === before) return 0;
    const prev = this.tasks;
    this.tasks = kept;
    try {
      this.saveTasks();
    } catch (error) {
      this.tasks = prev; // 落盘失败就回滚内存，别留下「内存删了、磁盘还在」的半套
      if (typeof this.log === "function") this.log(`[plugin] 清理任务失败 ${pluginId}：${error.message}`);
      return 0;
    }
    return before - kept.length;
},

addHostTask(sourceId, input) {
    return this.addTask(`pack:${sourceId}`, input);
  },

emitTask(topic, task) {
    this.onTaskEvent(topic, {
      id: task.id, pluginId: task.pluginId, title: task.title, status: task.status,
    });
  },

dueTasks(now = Date.now()) {
    // 只挑选，不盖戳：是否算「已通知」由宿主在气泡确认送达后决定。
    return this.tasks.filter((t) =>
      t.status === "open" && typeof t.dueAt === "number" && t.dueAt <= now && !t.notifiedAt);
  },

markNotified(ids, at = Date.now()) {
    const set = new Set(Array.isArray(ids) ? ids : [ids]);
    let n = 0;
    for (const t of this.tasks) {
      if (set.has(t.id) && t.status === "open" && !t.notifiedAt) { t.notifiedAt = at; n += 1; }
    }
    if (n) this.saveTasks();
    return n;
  },
};
