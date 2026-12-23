"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { createBridge } = require("../../src/agent/bridge.js");

function call(socketPath, payload, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(socketPath);
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); reject(new Error("client timeout")); }, timeoutMs);
    sock.on("connect", () => sock.write(`${JSON.stringify(payload)}\n`));
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      clearTimeout(timer);
      sock.end();
      resolve(JSON.parse(buf.slice(0, nl)));
    });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

test("行协议：请求进、响应出", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-bridge-"));
  const socketPath = path.join(dir, "agent.sock");
  const bridge = createBridge({
    socketPath,
    log: () => {},
    handler: (req) => ({ ok: true, code: "OK", data: { echo: req.tool } }),
  });
  try {
    await bridge.start();
    const mode = fs.statSync(socketPath).mode & 0o777;
    if (process.platform !== "win32") assert.equal(mode, 0o600);
    const res = await call(socketPath, { id: "1", tool: "pet.query", params: {} });
    assert.deepEqual(res, { ok: true, code: "OK", data: { echo: "pet.query" } });
  } finally {
    bridge.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler 超时返回 E_AGENT_TIMEOUT", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-bridge-"));
  const socketPath = path.join(dir, "agent.sock");
  const bridge = createBridge({
    socketPath,
    log: () => {},
    timeoutMs: 60,
    handler: () => new Promise(() => {}),
  });
  try {
    await bridge.start();
    const res = await call(socketPath, { tool: "pet.move", params: {} }, 3000);
    assert.equal(res.ok, false);
    assert.equal(res.code, "E_AGENT_TIMEOUT");
  } finally {
    bridge.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("非法 JSON 与超大请求被拒", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-bridge-"));
  const socketPath = path.join(dir, "agent.sock");
  const bridge = createBridge({ socketPath, log: () => {}, handler: () => ({ ok: true }) });
  try {
    await bridge.start();
    const bad = await new Promise((resolve, reject) => {
      const sock = net.connect(socketPath);
      let buf = "";
      sock.on("connect", () => sock.write("not-json\n"));
      sock.on("data", (c) => { buf += c.toString("utf8"); if (buf.includes("\n")) { sock.end(); resolve(JSON.parse(buf.trim())); } });
      sock.on("error", reject);
      setTimeout(() => { sock.destroy(); reject(new Error("timeout")); }, 2000);
    });
    assert.equal(bad.code, "E_ARGS");

    const big = await new Promise((resolve, reject) => {
      const sock = net.connect(socketPath);
      let buf = "";
      sock.on("connect", () => sock.write("x".repeat(70 * 1024)));
      sock.on("data", (c) => { buf += c.toString("utf8"); if (buf.includes("\n")) { sock.end(); resolve(JSON.parse(buf.trim())); } });
      sock.on("error", reject);
      setTimeout(() => { sock.destroy(); reject(new Error("timeout")); }, 2000);
    });
    assert.equal(big.code, "E_ARGS");
  } finally {
    bridge.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
