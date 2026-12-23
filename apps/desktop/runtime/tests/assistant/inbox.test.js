"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { AdapterHub } = require("../../src/assistant/inbox.js");

function makeHub(settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-"));
  const store = {
    inboxDir: path.join(dir, "inbox"),
    doneDir: path.join(dir, "done"),
  };
  fs.mkdirSync(store.inboxDir, { recursive: true });
  fs.mkdirSync(store.doneDir, { recursive: true });
  const pushed = [];
  const logs = [];
  const hub = new AdapterHub({
    cfg: { settings },
    store,
    push: (raw, source) => { pushed.push([raw, source]); return true; },
    log: (s) => logs.push(s),
  });
  return { hub, pushed, logs };
}

async function waitListening(hub) {
  for (let i = 0; i < 100; i++) {
    const a = hub.server && hub.server.address();
    if (a && a.port) return a.port;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("webhook 未监听");
}

function post(port, headers = {}, body = { title: "t", body: "b" }) {
  return fetch(`http://127.0.0.1:${port}/notify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("开启 webhook 但没有 token 时拒绝启动", async () => {
  const { hub, logs } = makeHub({ webhook: true, webhookToken: "" });
  try {
    hub.startWebhook(0, "");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(hub.server, null);
    assert.ok(logs.some((l) => l.includes("token")), "应说明缺少 token");
  } finally { hub.stop(); }
});

test("带 token 的请求才受理；错误 token 与空 token 均 401", async () => {
  const { hub, pushed } = makeHub({ webhook: true, webhookToken: "s3cret-token" });
  hub.startWebhook(0, "s3cret-token");
  const port = await waitListening(hub);
  try {
    assert.equal((await post(port)).status, 401, "无 token");
    assert.equal((await post(port, { "X-Pet-Token": "wrong" })).status, 401, "错误 token");
    const ok = await post(port, { "X-Pet-Token": "s3cret-token" });
    assert.equal(ok.status, 200);
    assert.equal(pushed.length, 1);
  } finally { hub.stop(); }
});

test("带 Origin 的请求按显式允许列表校验，CORS 不回 *", async () => {
  const { hub } = makeHub({
    webhook: true, webhookToken: "tok",
    webhookOrigins: ["http://localhost:3000"],
  });
  hub.startWebhook(0, "tok");
  const port = await waitListening(hub);
  try {
    const bad = await post(port, { "X-Pet-Token": "tok", Origin: "https://evil.example" });
    assert.equal(bad.status, 403, "未列入的 Origin 拒绝");
    assert.equal(bad.headers.get("access-control-allow-origin"), null);

    const good = await post(port, { "X-Pet-Token": "tok", Origin: "http://localhost:3000" });
    assert.equal(good.status, 200);
    assert.equal(good.headers.get("access-control-allow-origin"), "http://localhost:3000");
  } finally { hub.stop(); }
});

test("OPTIONS 预检只对允许的 Origin 放行", async () => {
  const { hub } = makeHub({
    webhook: true, webhookToken: "tok",
    webhookOrigins: ["http://localhost:3000"],
  });
  hub.startWebhook(0, "tok");
  const port = await waitListening(hub);
  try {
    const pre = (origin) => fetch(`http://127.0.0.1:${port}/notify`, {
      method: "OPTIONS", headers: origin ? { Origin: origin } : {},
    });
    const bad = await pre("https://evil.example");
    assert.equal(bad.status, 403);
    const good = await pre("http://localhost:3000");
    assert.ok(good.status === 200 || good.status === 204);
    assert.equal(good.headers.get("access-control-allow-origin"), "http://localhost:3000");
  } finally { hub.stop(); }
});
