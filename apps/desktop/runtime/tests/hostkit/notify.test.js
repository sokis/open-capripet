"use strict";
// 系统通知「该不该弹」的纯函数测试；以及假 transport 上「该弹时真的调了」。
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const notifyMod = require("../../src/hostkit/notify.js");

beforeEach(() => notifyMod._setTransport(null));

describe("系统通知：决策", () => {
  it("只在提醒类卡片上弹，普通 toast 不进通知中心", () => {
    for (const kind of ["rule", "event", "notification"]) {
      assert.equal(notifyMod.shouldNotify({ kind, settings: {}, petVisible: false, petFocused: false }), true, kind);
    }
    for (const kind of ["reply", "notice", "greet", undefined]) {
      assert.equal(notifyMod.shouldNotify({ kind, settings: {}, petVisible: false, petFocused: false }), false, String(kind));
    }
  });

  it("开关关掉就不弹", () => {
    assert.equal(notifyMod.shouldNotify({ kind: "rule", settings: { systemNotify: false }, petVisible: false, petFocused: false }), false);
  });

  it("宠物可见且聚焦时不弹；只可见但没聚焦（用户在别的 App）要弹", () => {
    assert.equal(notifyMod.shouldNotify({ kind: "rule", settings: {}, petVisible: true, petFocused: true }), false);
    assert.equal(notifyMod.shouldNotify({ kind: "rule", settings: {}, petVisible: true, petFocused: false }), true);
    assert.equal(notifyMod.shouldNotify({ kind: "rule", settings: {}, petVisible: false, petFocused: false }), true);
  });
});

describe("系统通知：发送", () => {
  it("注入假 transport 时能拿到 title/body 并返回成功", () => {
    const calls = [];
    notifyMod._setTransport((opts) => { calls.push(opts); return true; });
    assert.equal(notifyMod.notify({ title: "该喝水了", body: "起来走两步" }), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].title, "该喝水了");
    assert.equal(calls[0].body, "起来走两步");
  });

  it("没有 transport（非 Electron）时返回 false，而不是抛错", () => {
    assert.equal(notifyMod.notify({ title: "x", body: "y" }), false);
  });

  it("transport 抛错时吞掉并返回 false（不能因为通知失败打断提醒主流程）", () => {
    const logs = [];
    notifyMod._setTransport(() => { throw new Error("boom"); });
    assert.equal(notifyMod.notify({ title: "x" }, (m) => logs.push(m)), false);
    assert.ok(logs.some((l) => /发送失败/.test(l)));
  });
});
