"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPetDrive } = require("../../src/pets/drive.js");

function makeDrive(overrides = {}) {
  const said = [];
  const sent = [];
  const drive = createPetDrive({
    getWin: () => ({
      isDestroyed: () => false,
      getBounds: () => ({ x: 10, y: 20, width: 128, height: 128 }),
      webContents: { send: (channel, payload) => sent.push([channel, payload]) },
    }),
    screen: {
      getCursorScreenPoint: () => ({ x: 100, y: 200 }),
      getDisplayMatching: () => ({ id: 1, bounds: {}, workArea: {} }),
    },
    getState: () => "idle",
    log: () => {},
    say: (text, tone) => said.push([text, tone]),
    ...overrides,
  });
  return { drive, said, sent };
}

test("say 指令走 deps.say，不进入渲染器 drive 通道", () => {
  const { drive, said, sent } = makeDrive();
  const r = drive.command({ type: "say", text: "  我挪过去了  ", tone: "curious" });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(said, [["我挪过去了", "curious"]]);
  assert.equal(sent.length, 0);
});

test("空文本拒绝且不调用 say", () => {
  const { drive, said } = makeDrive();
  const r = drive.command({ type: "say", text: "   " });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_ARGS");
  assert.equal(said.length, 0);
});

test("没有 say 依赖时返回 E_SAY_UNAVAILABLE", () => {
  const { drive } = makeDrive({ say: undefined });
  const r = drive.command({ type: "say", text: "你好" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_SAY_UNAVAILABLE");
});

test("move 仍然下发到渲染器", () => {
  const { drive, sent } = makeDrive();
  const r = drive.command({ type: "move", x: 300, y: 400 });
  assert.equal(r.ok, true);
  assert.deepEqual(sent[0], ["pet:drive", { type: "move", x: 300, y: 400 }]);
});

test("pose 拒绝宠物包中不存在的状态", () => {
  const { drive, sent } = makeDrive({ getStates: () => ["idle", "sleep"] });
  const bad = drive.command({ type: "pose", state: "rest" });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "E_ARGS");
  assert.equal(sent.length, 0);
  const good = drive.command({ type: "pose", state: "sleep" });
  assert.equal(good.ok, true);
  assert.deepEqual(sent[0], ["pet:drive", { type: "pose", state: "sleep" }]);
});

test("pose 在窗口未就绪时不返回成功", () => {
  const { drive } = makeDrive({ getWin: () => null, getStates: () => ["idle"] });
  const r = drive.command({ type: "pose", state: "idle" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_APP_NOT_READY");
});


test("query 在 bubble band 中只返回稳定 petRect，不返回总窗口高度", () => {
  const pet = { x: 10, y: 20, width: 128, height: 128 };
  const { drive } = makeDrive({
    getPetRect: () => pet,
    getWin: () => ({
      isDestroyed: () => false,
      getBounds: () => ({ x: 10, y: -60, width: 128, height: 208 }),
    }),
  });
  const snapshot = drive.query();
  assert.deepEqual(snapshot.pos, { x: 10, y: 20 });
  assert.deepEqual(snapshot.size, { w: 128, h: 128 });
});

// ---------- B1 第三波：interact 无规则（no-rule）仍记 lastInteract / lastDrive ----------

test("interact：deps.interact 返回 true → {ok:true}，kind 传给宿主，记 lastInteract/issued", () => {
  const calls = [];
  const { drive } = makeDrive({ interact: (kind) => { calls.push(kind); return true; } });
  const r = drive.command({ type: "interact", kind: "poke" });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(calls, ["poke"]);
  const q = drive.query();
  assert.equal(q.lastInteract.kind, "poke");
  assert.equal(typeof q.lastInteract.at, "number");
  assert.ok(q.lastInteract.at > 0);
  assert.equal(q.driving.mode, "interact");
  assert.equal(q.driving.status, "issued");
  assert.equal(drive.lastDrive.status, "issued");
});

test("interact：空 kind 默认 click（宿主收到 click）", () => {
  const calls = [];
  const { drive } = makeDrive({ interact: (kind) => { calls.push(kind); return true; } });
  const r = drive.command({ type: "interact" });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(calls, ["click"]);
  assert.equal(drive.query().lastInteract.kind, "click");
});

test("interact：deps.interact 返回 false（无规则）→ {ok:false, code:'no-rule'}，仍记 lastInteract/lastDrive", () => {
  const { drive } = makeDrive({ interact: () => false });
  const r = drive.command({ type: "interact", kind: "click" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "no-rule");
  assert.equal(r.message, "没有匹配当前场景/状态的互动规则，没有执行互动。");
  const q = drive.query();
  assert.equal(q.lastInteract.kind, "click");
  assert.equal(typeof q.lastInteract.at, "number");
  assert.ok(q.lastInteract.at > 0, "无规则也要记尝试时间");
  assert.equal(q.driving.mode, "interact");
  assert.equal(q.driving.status, "no-rule");
  assert.equal(drive.lastDrive.status, "no-rule");
  assert.equal(drive.lastDrive.mode, "interact");
});

test("interact：deps.interact 抛错 → E_INTERACT，不记 lastInteract（不是尝试成功）", () => {
  const logs = [];
  const { drive } = makeDrive({ interact: () => { throw new Error("boom"); }, log: (m) => logs.push(m) });
  const r = drive.command({ type: "interact", kind: "poke" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_INTERACT");
  assert.ok(logs.some((m) => /boom/.test(m)));
  assert.equal(drive.query().lastInteract, null);
});

test("interact：没有 deps.interact → E_INTERACT_UNAVAILABLE，不记 lastInteract", () => {
  const { drive } = makeDrive({ interact: undefined });
  const r = drive.command({ type: "interact", kind: "click" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_INTERACT_UNAVAILABLE");
  assert.equal(drive.query().lastInteract, null);
});

test("interact：无规则后再有规则，lastInteract 更新为最新一次（true → issued 覆盖 no-rule）", () => {
  let matched = false;
  const { drive } = makeDrive({ interact: () => matched });
  const first = drive.command({ type: "interact", kind: "click" });
  assert.equal(first.code, "no-rule");
  matched = true;
  const second = drive.command({ type: "interact", kind: "poke" });
  assert.deepEqual(second, { ok: true });
  const q = drive.query();
  assert.equal(q.lastInteract.kind, "poke");
  assert.equal(q.driving.status, "issued");
});
