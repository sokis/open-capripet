"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { AssistantService } = require("../../src/assistant/index.js");
const { normalize, merge } = require("../../src/assistant/inbox.js");

const NOW = new Date("2026-12-02T09:00:00+08:00");
const make = (dir) => new AssistantService({
  userDataDir: dir,
  ctx: { log: () => {}, selfApp: ["test"] },
  now: () => NOW,
});

test("日程与待处理卡片跨重启恢复", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-persist-"));
  const a = make(dir);
  const added = a.addEvent({ title: "重启后还在", at: "2026-12-02T10:00", priority: "high" });
  assert.equal(added.ok, true);
  assert.equal(a.push({
    id: "n-1", title: "待处理通知", body: "b", kind: "notification", priority: "normal",
  }, "internal"), true);
  a.persist();

  const b = make(dir);
  assert.ok(b.events.some((e) => e.id === added.event.id && e.title === "重启后还在"));
  assert.ok(b.items.some((it) => it.title === "待处理通知" && it.status === "pending"));
});

test("稍后提醒的 wakeAt 跨重启恢复", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-snooze-"));
  const a = make(dir);
  a.push({
    id: "n-2", title: "十分钟后再看", body: "b", kind: "notification",
    actions: ["done", "snooze"],
  }, "internal");
  const item = a.items.find((it) => it.title === "十分钟后再看");
  const r = a.act(item.id, "snooze", 10);
  assert.equal(r.ok, true);

  const b = make(dir);
  const restored = b.items.find((it) => it.id === item.id);
  assert.equal(restored.status, "snoozed");
  assert.ok(restored.wakeAt > NOW.getTime());
});

test("同一毫秒创建的事件 id 不重复", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-id-"));
  const a = make(dir);
  const e1 = a.addEvent({ title: "甲", at: "2026-12-02T10:00" });
  const e2 = a.addEvent({ title: "乙", at: "2026-12-02T10:00" });
  assert.notEqual(e1.event.id, e2.event.id);
});

test("相同通知指纹被去重", () => {
  const raw = { id: "x", title: "重复通知", body: "b", receivedAt: 1 };
  const item = normalize(raw, "webhook", NOW, {});
  const first = merge([], item, 10);
  const second = merge(first.list, item, 10);
  assert.equal(first.added, true);
  assert.equal(second.added, false);
});
