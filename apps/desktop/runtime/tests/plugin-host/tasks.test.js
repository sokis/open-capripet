"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const mixin = require("../../src/plugin-host/tasks.js");

function makeManager(dir) {
  return Object.assign({}, mixin, {
    tasks: [], taskSeq: 0,
    tasksFile: path.join(dir, "plugin-tasks.json"),
    emitTask() {}, onTaskEvent() {},
  });
}

describe("插件任务到期标记", () => {
  it("dueTasks 只挑选不盖戳；markNotified 才落盘", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pet-tasks-"));
    const mgr = makeManager(dir);
    const now = Date.now();
    const id = mgr.addTask("p", { title: "到期", dueAt: now - 1 });
    mgr.addTask("p", { title: "未来", dueAt: now + 60_000 });

    const due = mgr.dueTasks(now);
    assert.deepEqual(due.map((t) => t.id), [id]);
    assert.equal(due[0].notifiedAt, undefined, "挑选阶段不能写 notifiedAt");

    assert.equal(mgr.markNotified([id], now), 1);
    assert.equal(mgr.markNotified([id], now), 0, "重复标记不叠加");
    assert.equal(mgr.dueTasks(now).length, 0);

    const reloaded = Object.assign(makeManager(dir), { tasks: [] });
    reloaded.tasks = reloaded.loadTasks();
    assert.equal(reloaded.tasks.find((t) => t.id === id).notifiedAt, now, "标记要持久化");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("每插件 50 条 open 上限生效", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pet-tasks-"));
    const mgr = makeManager(dir);
    for (let i = 0; i < 50; i++) mgr.addTask("p", { title: `t${i}` });
    assert.equal(mgr.addTask("p", { title: "over" }), null);
    assert.ok(mgr.addTask("other", { title: "ok" }), "上限按插件隔离");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
