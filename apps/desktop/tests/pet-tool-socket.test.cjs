// pet-tool-socket.test.cjs — CLI → 本机 agent socket 的协议与错误映射（不启动 Electron）。
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = path.join(__dirname, "..", "..", "..");
const CLI = path.join(ROOT, "apps", "desktop", "scripts", "pet-tool.mjs");

// 必须异步 spawn：假服务端也在本进程里，spawnSync 会阻塞事件循环造成死锁。
function run(args, userData) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args, "--json"], {
      cwd: ROOT,
      env: { ...process.env, XPET_USER_DATA: userData },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += c.toString("utf8"); });
    child.stderr.on("data", (c) => { err += c.toString("utf8"); });
    child.on("close", (status) => {
      resolve({ status, out: out.trim() ? JSON.parse(out) : null, stderr: err });
    });
  });
}

/** 起一个只收一条请求的假宿主。reply(req) 返回响应对象。 */
function fakeHost(socketPath, reply) {
  return new Promise((resolve) => {
    const seen = [];
    const server = net.createServer((sock) => {
      let buf = "";
      sock.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl < 0) return;
        const req = JSON.parse(buf.slice(0, nl));
        seen.push(req);
        sock.end(`${JSON.stringify(reply(req))}\n`);
      });
    });
    server.listen(socketPath, () => resolve({ seen, close: () => new Promise((r) => server.close(r)) }));
  });
}

function fixture() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "xpet-cli-"));
}

test("pet.move：flag 映射成 params 并回传结果", async () => {
  const dir = fixture();
  const host = await fakeHost(path.join(dir, "agent.sock"), (req) => ({ ok: true, data: { accepted: req.tool } }));
  try {
    const { status, out } = await run(["pet.move", "--x", "-120", "--y", "300"], dir);
    assert.equal(status, 0);
    assert.deepEqual(out.data, { accepted: "pet.move" });
    assert.deepEqual(host.seen[0].params, { x: -120, y: 300 });
  } finally {
    await host.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pet.follow --off 映射 on:false", async () => {
  const dir = fixture();
  const host = await fakeHost(path.join(dir, "agent.sock"), () => ({ ok: true, data: {} }));
  try {
    const { status } = await run(["pet.follow", "--off"], dir);
    assert.equal(status, 0);
    assert.deepEqual(host.seen[0].params, { target: "cursor", on: false });
  } finally {
    await host.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("宿主拒绝时 CLI 透传错误码与退出码", async () => {
  const dir = fixture();
  const host = await fakeHost(path.join(dir, "agent.sock"), () => ({
    ok: false, code: "E_PERMISSION_DENIED", message: "未授权 agent.pet.write",
  }));
  try {
    const { status, out } = await run(["pet.say", "--text", "你好"], dir);
    assert.equal(status, 2);
    assert.equal(out.code, "E_PERMISSION_DENIED");
  } finally {
    await host.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("应用没开（无 socket）→ E_APP_NOT_RUNNING", async () => {
  const dir = fixture();
  try {
    const { status, out } = await run(["pet.query"], dir);
    assert.equal(status, 2);
    assert.equal(out.code, "E_APP_NOT_RUNNING");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("planned 写入工具仍然 E_TOOL_PLANNED，不连 socket", async () => {
  const dir = fixture();
  try {
    const { status, out } = await run(["settings.set", "--key", "volume", "--value", "0.2"], dir);
    assert.equal(status, 2);
    assert.equal(out.code, "E_TOOL_PLANNED");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
