"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { AssistantService } = require("../../src/assistant/index.js");

function makeService(dir, note) {
  const svc = new AssistantService({
    userDataDir: dir,
    ctx: { log: () => {}, selfApp: ["test"], ...(note ? { note } : {}) },
    now: () => new Date("2026-12-01T23:45:00+08:00"),
  });
  return svc;
}

test("没有插件接单时随手记由宿主建成提醒并跨重启恢复", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quickadd-service-"));
  const svc = makeService(dir);
  const r = svc.quickAdd("给王工回邮件");
  assert.equal(r.ok, true);
  assert.equal(r.kind, "note");
  assert.equal(r.fallback, true);
  assert.equal(r.event.title, "回看：给王工回邮件");
  assert.equal(r.event.at, "2026-12-02T00:15:00");
  const restored = makeService(dir);
  assert.ok(restored.events.some((e) => e.id === r.event.id && e.title === r.event.title));
});

test("插件接单时不重复创建宿主提醒", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quickadd-service-"));
  const svc = makeService(dir, () => 1);
  const before = svc.events.length;
  const r = svc.quickAdd("给王工回邮件");
  assert.equal(r.ok, true);
  assert.equal(r.fallback, undefined);
  assert.equal(svc.events.length, before);
});
