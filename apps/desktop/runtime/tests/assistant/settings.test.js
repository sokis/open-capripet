"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { AssistantService } = require("../../src/assistant/index.js");
const defaults = require("../../src/assistant/defaults.json");

function makeService(settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-settings-"));
  const storeDir = path.join(dir, "assistant");
  fs.mkdirSync(storeDir, { recursive: true });
  if (settings) {
    fs.writeFileSync(path.join(storeDir, "settings.json"), JSON.stringify({ version: 2, settings }), "utf8");
  }
  const logs = [];
  const svc = new AssistantService({
    userDataDir: dir,
    ctx: { log: (s) => logs.push(s), selfApp: ["test"] },
    now: () => new Date("2026-12-01T10:00:00+08:00"),
  });
  return { dir, svc, logs, read: () => JSON.parse(fs.readFileSync(path.join(storeDir, "settings.json"), "utf8")) };
}

test("新安装默认关闭 webhook", () => {
  assert.equal(defaults.settings.webhook, false);
});

test("旧配置启用但 token 为空：迁移为关闭并留下一次提示", () => {
  const { svc, read } = makeService({ webhook: true, webhookToken: "" });
  assert.equal(svc.settings.webhook, false);
  assert.equal(read().settings.webhook, false);
  assert.equal(svc.webhookDisabledNotice, true);
});

test("已配置有效 token 的用户保持原设置", () => {
  const { svc, read } = makeService({ webhook: true, webhookToken: "already-valid-token" });
  assert.equal(svc.settings.webhook, true);
  assert.equal(svc.webhookDisabledNotice, false);
  assert.equal(read().settings.webhookToken, "already-valid-token");
});

test("启用 webhook 时自动生成不可预测 token，且日志不出现明文", () => {
  const { svc, logs, read } = makeService({ webhook: false, webhookToken: "" });
  svc.hub = { stop() {}, start() {}, cfg: { settings: svc.settings } };
  const r = svc.setSetting("webhook", true);
  assert.equal(r.ok, true);
  assert.match(String(r.token || ""), /^[0-9a-f]{48}$/);
  assert.equal(svc.settings.webhookToken, r.token);
  assert.equal(read().settings.webhookToken, r.token);
  assert.ok(logs.every((l) => !l.includes(r.token)), "日志不得输出 token 明文");
});

test("手写 token 也不进日志明文", () => {
  const { svc, logs } = makeService({ webhook: true, webhookToken: "x" });
  svc.hub = { stop() {}, start() {}, cfg: { settings: svc.settings } };
  svc.setSetting("webhookToken", "my-secret-token");
  assert.ok(logs.every((l) => !l.includes("my-secret-token")));
});
