"use strict";
// B0.3 动作 ack 单测：目录校验 / pet:cmd 形状 / 即时 ack / code / 超时 accepted:null / requestId 幂等。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  createBodyActuator, ackCodeFor, DEFAULT_ACK_TIMEOUT_MS, MAX_SETTLED,
} = require("../../src/body/actuator.js");

const ACTIONS = new Map([
  ["cheer", { id: "cheer", label: "欢呼" }],
  ["surf", { id: "surf", label: "踏浪冲浪", extension: "poseidon-dlc" }],
]);

function make(opts = {}) {
  const sent = [];
  const actuator = createBodyActuator({
    findAction: opts.findAction || ((id) => ACTIONS.get(id) || null),
    sendAction: opts.sendAction === undefined
      ? (cmd) => { sent.push(cmd); return opts.sendResult !== false; }
      : opts.sendAction,
    timeoutMs: opts.timeoutMs == null ? 40 : opts.timeoutMs,
    log: () => {},
  });
  return { actuator, sent };
}

describe("ack 超时契约", () => {
  it("默认超时在 500–800ms 区间（650ms）", () => {
    assert.equal(DEFAULT_ACK_TIMEOUT_MS, 650);
    assert.ok(DEFAULT_ACK_TIMEOUT_MS >= 500 && DEFAULT_ACK_TIMEOUT_MS <= 800);
    const { actuator } = make({ timeoutMs: undefined });
    // make() 传了 40（测试加速）；单独建一个用默认值的实例核对。
    const real = createBodyActuator({ findAction: () => null, sendAction: () => true });
    assert.equal(real.debug().timeoutMs, DEFAULT_ACK_TIMEOUT_MS);
    assert.equal(actuator.debug().timeoutMs, 40);
  });

  it("超时 → {ok:true, accepted:null, code:null}，不谎报已播；迟到 ack 不再改结果", async () => {
    const { actuator: a, sent } = make({ timeoutMs: 20 });
    const r = await a.play("cheer");
    assert.equal(sent.length, 1);
    assert.equal(r.ok, true);
    assert.equal(r.accepted, null);
    assert.equal(r.code, null);
    assert.equal(r.timeout, true);
    assert.match(r.message, /不要声称已经播放/);
    assert.equal(a.debug().timeouts, 1);
    const late = a.ack({ requestId: sent[0].requestId, ok: true, code: null });
    assert.equal(late.duplicate, true);
    assert.equal(late.accepted, null, "迟到 ack 只算 duplicate，不把 accepted 改成 true");
    assert.equal(a.debug().accepted, 0);
  });

  it("timeoutMs 会被夹在 20–5000ms", () => {
    assert.equal(createBodyActuator({ timeoutMs: 1 }).debug().timeoutMs, 20);
    assert.equal(createBodyActuator({ timeoutMs: 999999 }).debug().timeoutMs, 5000);
  });
});

describe("目录校验与下发形状", () => {
  it("未知 actionId → code unknown，且不下发命令", async () => {
    const { actuator: a, sent } = make();
    const r = await a.play("nope");
    assert.equal(r.ok, false);
    assert.equal(r.accepted, false);
    assert.equal(r.code, "unknown");
    assert.equal(sent.length, 0);
  });

  it("空 / 超长 actionId → E_ARGS", async () => {
    const { actuator: a, sent } = make();
    for (const bad of ["", "   ", null, undefined, "x".repeat(65)]) {
      const r = await a.play(bad);
      assert.equal(r.ok, false);
      assert.equal(r.accepted, false);
      assert.equal(r.code, "E_ARGS");
    }
    assert.equal(sent.length, 0);
  });

  it("pet:cmd 形状：type=action / id / source=agent / requestId；不暴露 ignoreBusy/force", async () => {
    const { actuator: a, sent } = make();
    const p = a.play("surf");
    assert.equal(sent.length, 1);
    const cmd = sent[0];
    assert.equal(cmd.type, "action");
    assert.equal(cmd.id, "surf");
    assert.equal(cmd.source, "agent");
    assert.ok(typeof cmd.requestId === "string" && cmd.requestId.length > 0);
    assert.deepEqual(Object.keys(cmd).sort(), ["id", "requestId", "source", "type"]);
    assert.equal("ignoreBusy" in cmd, false);
    assert.equal("force" in cmd, false);
    assert.equal("explicit" in cmd, false, "explicit 由 actFromCommand 默认 true 给出，不在 pet:cmd 里暴露");
    a.ack({ requestId: cmd.requestId, ok: true, code: null });
    const r = await p;
    assert.deepEqual(r, { ok: true, accepted: true, code: null, actionId: "surf", requestId: cmd.requestId });
  });

  it("连续两次 play 用不同 requestId", async () => {
    const { actuator: a, sent } = make();
    const p1 = a.play("cheer");
    const p2 = a.play("cheer");
    assert.equal(sent.length, 2);
    assert.notEqual(sent[0].requestId, sent[1].requestId);
    a.ack({ requestId: sent[0].requestId, ok: true });
    a.ack({ requestId: sent[1].requestId, ok: true });
    assert.equal((await p1).accepted, true);
    assert.equal((await p2).accepted, true);
  });
});

describe("renderer 拒绝 → 稳定 code", () => {
  const CASES = [
    ["cooldown", "cooldown"],
    ["busy", "canInterrupt"],
    ["canInterrupt", "canInterrupt"],
    ["tick-arbitration", "arbiter"],
    ["hourly-cap", "arbiter"],
    ["unknown", "unknown"],
    ["unknown-action", "unknown"],
    ["no-state", "no-state"],
    ["reduced-motion", "reduced-motion"],
    [null, "rejected"],
  ];
  for (const [raw, expected] of CASES) {
    it(`ack code ${String(raw)} → ${expected}`, async () => {
      const { actuator: a, sent } = make();
      const p = a.play("cheer");
      a.ack({ requestId: sent[0].requestId, ok: false, ...(raw == null ? {} : { code: raw }) });
      const r = await p;
      assert.equal(r.ok, false);
      assert.equal(r.accepted, false);
      assert.equal(r.code, expected);
      assert.equal(r.actionId, "cheer");
      assert.ok(typeof r.message === "string" && r.message.length > 0, "被拒结果带可读 message");
      assert.equal(a.debug().rejected, 1);
    });
  }

  it("ackCodeFor 直接映射（reason 与旧 code 都认）", () => {
    assert.equal(ackCodeFor("cooldown"), "cooldown");
    assert.equal(ackCodeFor("busy"), "canInterrupt");
    assert.equal(ackCodeFor("tick-arbitration"), "arbiter");
    assert.equal(ackCodeFor(""), "rejected");
    assert.equal(ackCodeFor("自定义长原因".repeat(20)).length <= 40, true);
  });
});

describe("requestId 幂等", () => {
  it("同一 requestId 的重复 ack 只生效一次", async () => {
    const { actuator: a, sent } = make();
    const p = a.play("cheer");
    const id = sent[0].requestId;
    const first = a.ack({ requestId: id, ok: true });
    const second = a.ack({ requestId: id, ok: false, code: "cooldown" });
    assert.equal(first.accepted, true);
    assert.equal(second.duplicate, true);
    assert.equal(second.accepted, true, "重复 ack 不能把已接受改成被拒");
    const r = await p;
    assert.equal(r.accepted, true);
    assert.equal(a.debug().accepted, 1);
    assert.equal(a.debug().rejected, 0);
    assert.equal(a.debug().duplicates, 1);
  });

  it("同一 requestId 重放 play 不下发第二次，直接拿缓存结果", async () => {
    const { actuator: a, sent } = make();
    const p1 = a.play("cheer", { requestId: "fixed-1" });
    assert.equal(sent.length, 1);
    a.ack({ requestId: "fixed-1", ok: true });
    const r1 = await p1;
    const r2 = await a.play("cheer", { requestId: "fixed-1" });
    assert.equal(sent.length, 1, "幂等重放不重复下发 pet:cmd");
    assert.deepEqual(r2, r1);
    assert.equal(a.debug().replays, 1);
  });

  it("同 requestId 并发 play：共用一个 pending Promise，只下发一次", async () => {
    const { actuator: a, sent } = make();
    const p1 = a.play("cheer", { requestId: "fixed-2" });
    const p2 = a.play("cheer", { requestId: "fixed-2" });
    assert.equal(sent.length, 1);
    a.ack({ requestId: "fixed-2", ok: true });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.accepted, true);
    assert.deepEqual(r2, r1);
    assert.equal(a.debug().replays, 1);
  });

  it("未知 requestId 的 ack 被忽略；空 payload → E_ARGS", () => {
    const { actuator: a } = make();
    assert.deepEqual(a.ack({ requestId: "nope", ok: true }), { ok: true, ignored: true });
    assert.equal(a.debug().ignored, 1);
    assert.equal(a.ack(null).code, "E_ARGS");
    assert.equal(a.ack({ ok: true }).code, "E_ARGS");
  });

  it("settled 有界（最多 64 条），不会无限增长", async () => {
    const { actuator: a, sent } = make();
    for (let i = 0; i < MAX_SETTLED + 6; i += 1) {
      const p = a.play("cheer");
      a.ack({ requestId: sent[sent.length - 1].requestId, ok: true });
      await p;
    }
    assert.equal(a.debug().settled, MAX_SETTLED);
  });
});

describe("不可下发 / reset", () => {
  it("sendAction 返回 false → E_APP_NOT_READY，未留 pending", async () => {
    const { actuator: a } = make({ sendResult: false });
    const r = await a.play("cheer");
    assert.equal(r.ok, false);
    assert.equal(r.accepted, false);
    assert.equal(r.code, "E_APP_NOT_READY");
    assert.equal(a.debug().pending, 0);
  });

  it("sendAction 抛错按不可下发处理；没提供 sendAction → E_ACTUATOR_UNAVAILABLE", async () => {
    const throwing = createBodyActuator({
      findAction: () => ({ id: "cheer" }),
      sendAction: () => { throw new Error("boom"); },
    });
    const r1 = await throwing.play("cheer");
    assert.equal(r1.code, "E_APP_NOT_READY");
    const noSend = createBodyActuator({ findAction: () => ({ id: "cheer" }) });
    const r2 = await noSend.play("cheer");
    assert.equal(r2.ok, false);
    assert.equal(r2.accepted, false);
    assert.equal(r2.code, "E_ACTUATOR_UNAVAILABLE");
  });

  it("reset（renderer 重载）→ 待 ack 的请求按 accepted:null 收场，之后再 ack 只算 duplicate", async () => {
    const { actuator: a, sent } = make();
    const p = a.play("cheer");
    assert.equal(a.debug().pending, 1);
    assert.equal(a.reset("renderer-ready"), 1);
    const r = await p;
    assert.equal(r.ok, true);
    assert.equal(r.accepted, null);
    assert.equal(r.code, null);
    assert.equal(r.reset, "renderer-ready");
    assert.equal(a.debug().pending, 0);
    const late = a.ack({ requestId: sent[0].requestId, ok: true });
    assert.equal(late.duplicate, true);
    assert.equal(a.debug().accepted, 0);
  });
});
