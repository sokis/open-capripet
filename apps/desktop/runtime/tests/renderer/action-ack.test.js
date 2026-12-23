"use strict";
// B0.3 renderer 即时 ack：reason → code 映射 / 上报形状 / 结构守门（与 assistant:action-result 终态账本分离）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "../../src");
const REPO = path.join(__dirname, "../../../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const readRepo = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const ackUrl = pathToFileURL(path.join(ROOT, "renderer/runtime/action-ack.js")).href;

describe("actionAckCode：即时拒绝 reason → 稳定 code", () => {
  it("已接受 → null；未知 / 冷却 / 不可打断 / arbiter 各有 code", async () => {
    const { actionAckCode } = await import(ackUrl);
    assert.equal(actionAckCode({ ok: true }), null);
    assert.equal(actionAckCode({ ok: false, reason: "unknown-action" }), "unknown");
    assert.equal(actionAckCode({ ok: false, reason: "unknown" }), "unknown");
    assert.equal(actionAckCode({ ok: false, reason: "cooldown" }), "cooldown");
    assert.equal(actionAckCode({ ok: false, reason: "busy" }), "canInterrupt");
    assert.equal(actionAckCode({ ok: false, reason: "tick-arbitration" }), "arbiter");
    assert.equal(actionAckCode({ ok: false, reason: "hourly-cap" }), "arbiter");
    assert.equal(actionAckCode({ ok: false, reason: "no-state" }), "no-state");
    assert.equal(actionAckCode({ ok: false, reason: "reduced-motion" }), "reduced-motion");
    assert.equal(actionAckCode({ ok: false }), "rejected");
    assert.equal(actionAckCode(null), "rejected");
    assert.equal(actionAckCode({ ok: false, reason: "x".repeat(99) }).length, 40);
  });
});

describe("reportActionAck：只发 {requestId, ok, code}，失败不抛", () => {
  it("接受成功 → job ok:true / code:null；被拒 → ok:false + code", async () => {
    const { reportActionAck } = await import(ackUrl);
    const got = [];
    const api = { reportActionAck: (payload) => got.push(payload) };
    assert.equal(reportActionAck("req-1", { ok: true, actionId: "cheer" }, api), true);
    assert.deepEqual(got[0], { requestId: "req-1", ok: true, code: null });
    assert.equal(reportActionAck("req-2", { ok: false, reason: "cooldown" }, api), true);
    assert.deepEqual(got[1], { requestId: "req-2", ok: false, code: "cooldown" });
    assert.equal(reportActionAck("req-3", { ok: false, reason: "busy" }, api), true);
    assert.deepEqual(got[2], { requestId: "req-3", ok: false, code: "canInterrupt" });
  });

  it("缺 requestId / 没有 petAPI / api 抛错 → false，不阻断动作", async () => {
    const { reportActionAck } = await import(ackUrl);
    const got = [];
    assert.equal(reportActionAck("", { ok: true }, { reportActionAck: (p) => got.push(p) }), false);
    assert.equal(reportActionAck("r", { ok: true }, null), false);
    assert.equal(reportActionAck("r", { ok: true }, { }), false);
    assert.equal(reportActionAck("r", { ok: true }, { reportActionAck: () => { throw new Error("x"); } }), false);
    assert.equal(got.length, 0);
  });

  it("requestId 截到 80 字节以内（白名单形状不变）", async () => {
    const { reportActionAck } = await import(ackUrl);
    const got = [];
    reportActionAck("r".repeat(200), { ok: true }, { reportActionAck: (p) => got.push(p) });
    assert.equal(got[0].requestId.length, 80);
    assert.deepEqual(Object.keys(got[0]).sort(), ["code", "ok", "requestId"]);
  });
});

describe("B0.3 结构守门：即时 ack 走新通道，不复用终态账本", () => {
  it("actFromCommand 在拿到 act/playAction 即时结果后按 requestId 立刻回 ack", () => {
    const intent = read("renderer/runtime/intent.js");
    assert.match(intent, /import \{ reportActionAck \} from "\.\/action-ack\.js";/);
    assert.match(intent, /if \(cmd\.requestId\) reportActionAck\(cmd\.requestId, result\);/);
    assert.match(intent, /export function actFromCommand\(cmd\)/);
  });

  it("新通道 pet:action-result 在契约 / preload / 主进程三处接线；终态账本 assistant:action-result 原样保留", () => {
    const ipcTs = readRepo("packages/contracts/src/ipc.ts");
    const preload = read("preload.js");
    const ipc = read("ipc/index.js");
    assert.match(ipcTs, /'pet:action-result'/);
    assert.match(ipcTs, /reportActionAck: \(payload: JsonRecord\) => void;/);
    assert.match(preload, /reportActionAck: \(payload\) => ipcRenderer\.send\("pet:action-result", payload\)/);
    assert.match(ipc, /ipcMain\.on\("pet:action-result", \(e, payload\) => \{ if \(petSender\(e\) && deps\.bodyActuator\) deps\.bodyActuator\.ack\(payload\); \}\);/);
    assert.match(ipc, /ipcMain\.on\("assistant:action-result"/);
    assert.match(read("renderer/runtime/action-report.js"), /reportActionResult/);
  });

  it("主进程把 bodyActuator 注入 IPC 与 ai 会话；renderer-ready 时 reset 未决 ack", () => {
    const main = read("main.js");
    const ipc = read("ipc/index.js");
    const chat = read("chat/session.js");
    const host = read("ai/host.js");
    const session = read("ai/session.js");
    const toolset = read("ai/toolset.js");
    assert.match(main, /createBodyActuator\(\{/);
    assert.match(main, /win\.webContents\.send\("pet:cmd", cmd\)/);
    assert.match(main, /chatBeat, bodyPercept, bodyActuator,/);
    assert.match(main, /bodySurface, bodyActuator,/);
    assert.match(ipc, /if \(deps\.bodyActuator\) deps\.bodyActuator\.reset\("renderer-ready"\);/);
    assert.match(chat, /bodyPercept, bodySurface, bodyActuator, createAgent,/);
    assert.match(host, /harness, bodyPercept, bodySurface, bodyActuator,/);
    assert.match(session, /const bodyActuator = options\.bodyActuator \|\| null;/);
    assert.match(session, /petPlayAction: bodyActuator \? \(actionId\) => bodyActuator\.play\(actionId\) : null,/);
    assert.match(toolset, /tools\.push\(tool\("pet_play_action"/);
  });
});
