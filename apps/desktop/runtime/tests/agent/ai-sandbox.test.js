"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { startPluginSandbox } = require(path.join(__dirname, "../../dist/vendor/pet-kernel.cjs"));

test("ai.chat 把对象转 JSON 交给宿主，回调结果回到 guest", async () => {
  let received = null;
  const r = await startPluginSandbox({
    id: "t", permissions: ["ai.chat"], code: `
      ctx.ai.chat({ messages: [{ role: "user", content: "hi" }], tools: true }, function (raw) {
        var res = JSON.parse(raw);
        ctx.log(res.text);
      });
    `,
    host: {
      log: (m) => { if (m === "你好") global.__aiProbe = m; },
      ai: {
        chat: (params, cb) => { received = params; cb({ ok: true, text: "你好" }); },
        agent: (_p, cb) => cb({ ok: false, code: "E_AI_NO_AGENT" }),
        status: (cb) => cb({ ok: true, ollama: true }),
      },
      ui: { push: () => ({ ok: true }) },
    },
  });
  r.sandbox?.dispose();
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(received, { messages: [{ role: "user", content: "hi" }], tools: true });
  assert.equal(global.__aiProbe, "你好");
});

test("ui.push 把对象转 JSON 交给宿主", async () => {
  let received = null;
  const r = await startPluginSandbox({
    id: "t2", permissions: ["ui.push"],
    code: `ctx.ui.push({ channel: "chat", payload: { id: "c1", role: "assistant", text: "在呢" } });`,
    host: {
      log: () => {},
      ui: { push: (msg) => { received = msg; return { ok: true }; } },
    },
  });
  r.sandbox?.dispose();
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(received, { channel: "chat", payload: { id: "c1", role: "assistant", text: "在呢" } });
});

test("没有对应权限时 ctx.ai 与 ctx.ui 都不存在", async () => {
  const logs = [];
  const r = await startPluginSandbox({
    id: "t3", permissions: ["kernel.events"],
    code: `ctx.log(typeof ctx.ai + "/" + typeof ctx.ui);`,
    host: {
      log: (m) => logs.push(m),
      ai: { chat: () => {}, agent: () => {}, status: () => {} },
      ui: { push: () => {} },
    },
  });
  r.sandbox?.dispose();
  assert.equal(r.ok, true, r.error);
  assert.ok(logs.includes("undefined/undefined"), logs.join("|"));
});
