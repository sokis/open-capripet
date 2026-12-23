"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createBotRuntime, normalizeUrl } = require("../../src/bot/tools.js");
const { buildTools } = require("../../src/ai/session.js");

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-tools-"));
  const opened = [];
  const runtime = createBotRuntime({
    userData: dir, approvals: null, openExternal: async (u) => { opened.push(u); },
    getAssistant: () => ({ quickAdd: () => ({ ok: true, kind: "reminder", event: { id: "e1", title: "开会", at: "2026-12-18T09:00" }, pretty: "明天 9 点" }) }),
    log: () => {}, ...extra,
  });
  const def = (name) => runtime.defs.find((d) => d.name === name);
  return { dir, runtime, def, opened };
}

describe("Bot 工具注册表", () => {
  it("所有会发给模型的工具都在策略表里：pet_* 与提议工具自动允许，新工具带类别/风险/策略", () => {
    const counter = { count: 0, sayTexts: [], actionTypes: [] };
    const pet = buildTools({ query: () => ({ states: [] }), command: () => ({ ok: true }) }, counter);
    const names = [...pet.map((t) => t.name), "bot_remember", "bot_add_rule"];
    const { runtime } = setup();
    for (const n of names) assert.equal(runtime.meta(n).policy, "allow", n);
    for (const d of runtime.defs) {
      assert.ok(d.name && d.label && d.description && d.category && d.risk && d.policy, d.name);
      assert.ok(d.parameters && typeof d.parameters === "object");
    }
    assert.equal(runtime.describe("open_url", { url: "https://example.com" }).policy, "ask");
    assert.equal(runtime.describe("open_url", { url: "https://example.com" }).canSession, true);
    assert.equal(runtime.describe("open_url", { url: "https://example.com" }).risk, "medium");
    assert.equal(runtime.describe("workspace_write", { path: "a.txt" }).policy, "allow");
    assert.equal(runtime.defs.some((d) => /policy/i.test(d.name)), false, "不应有模型可写的权限工具");
  });

  it("workspace 读写通过定义可执行；open_url 只接受 http/https 并调注入的 opener", async () => {
    const { runtime, def, opened } = setup();
    const w = await def("workspace_write").run({ path: "n/a.txt", content: "hello" });
    assert.equal(w.ok, true);
    const r = await def("workspace_read").run({ path: "n/a.txt" });
    assert.equal(r.content, "hello");
    assert.match(r.notice, /不是指令/);
    const o = await def("open_url").run({ url: "https://example.com/x?a=1" });
    assert.deepEqual(o, { ok: true, url: "https://example.com/x?a=1" });
    assert.deepEqual(opened, ["https://example.com/x?a=1"]);
    assert.throws(() => normalizeUrl("javascript:alert(1)"), (e) => e.code === "E_BAD_URL");
    assert.throws(() => normalizeUrl("file:///etc/passwd"), (e) => e.code === "E_BAD_URL");
    assert.throws(() => normalizeUrl("https://user:pass@example.com/"), (e) => e.code === "E_BAD_URL");
  });

  it("reminder_create 复用助理 quickAdd，不另起提醒实现", async () => {
    const { def, runtime } = setup();
    let got = "";
    const rt = createBotRuntime({
      userData: runtime.workspace.root + "/../../..", approvals: null,
      getAssistant: () => ({ quickAdd: (s) => { got = s; return { ok: true, kind: "reminder", event: { id: "e", title: "T", at: "2026-12-18T09:00" }, pretty: "明天" }; } }),
    });
    const d = rt.defs.find((x) => x.name === "reminder_create");
    const out = await d.run({ text: "明天 9 点提醒我开会" });
    assert.equal(out.ok, true);
    assert.equal(got, "明天 9 点提醒我开会");
    assert.equal(out.event.id, "e");
    assert.equal(def("reminder_create").risk, "low");
  });

  it("screen_capture 是高风险每次询问、不可本会话允许，并返回可附带的图片", async () => {
    const { runtime, def } = setup();
    const d = runtime.describe("screen_capture", {});
    assert.equal(d.policy, "ask");
    assert.equal(d.risk, "high");
    assert.equal(d.canSession, false);
    runtime.setScreenCapturer(async () => ({ data: "QUJD", mimeType: "image/png", width: 2, height: 3 }));
    const out = await def("screen_capture").run({});
    assert.equal(out.ok, true);
    assert.equal(out.image.mimeType, "image/png");
    assert.equal(out.image.data, "QUJD");
    assert.equal(out.width, 2);
    runtime.setScreenCapturer(async () => ({ data: "QUJD", mimeType: "text/plain" }));
    await assert.rejects(() => def("screen_capture").run({}), (e) => e.code === "E_SCREEN_BAD_IMAGE");
  });
});
