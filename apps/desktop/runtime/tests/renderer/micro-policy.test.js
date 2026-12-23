"use strict";
// 微表情允许范围：站定待机才出，移动/动作播放不叠程序形变。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const url = pathToFileURL(
  path.join(__dirname, "../../dist/vendor/renderer/pet-policy.js"),
).href;

const base = (over = {}) => ({
  state: "idle", microOn: true, reducedMotion: false,
  playingActionId: null, chatBeat: null, dragging: false, ...over,
});

describe("micro-policy", () => {
  it("站定待机允许微表情", async () => {
    const m = await import(url);
    assert.equal(m.microAllowed(base()), true);
  });

  it("walk / dash 不叠微表情", async () => {
    const m = await import(url);
    assert.equal(m.microAllowed(base({ state: "walk" })), false);
    assert.equal(m.microAllowed(base({ state: "dash" })), false);
  });

  it("动作播放期间不叠微表情（动作=原画直出）", async () => {
    const m = await import(url);
    assert.equal(m.microAllowed(base({ playingActionId: "surf" })), false);
  });

  it("星环展开待命时保持稳，不做微表情", async () => {
    const m = await import(url);
    assert.equal(m.microAllowed(base({ ringOpen: true })), false);
  });

  it("刚收起星环的 1.2s 内先回神，不抽微动作", async () => {
    const m = await import(url);
    assert.equal(m.microAllowed(base({ ringClosedAgoMs: 400 })), false);
    assert.equal(m.microAllowed(base({ ringClosedAgoMs: 1199 })), false);
    assert.equal(m.microAllowed(base({ ringClosedAgoMs: 1200 })), true);
    assert.equal(m.microAllowed(base({ ringClosedAgoMs: Infinity })), true);
  });

  it("对话回合 / 拖拽 / 减少动态 / 关闭灵动时都不出", async () => {
    const m = await import(url);
    assert.equal(m.microAllowed(base({ chatBeat: "thinking" })), false);
    assert.equal(m.microAllowed(base({ dragging: true })), false);
    assert.equal(m.microAllowed(base({ reducedMotion: true })), false);
    assert.equal(m.microAllowed(base({ microOn: false })), false);
    assert.equal(m.microAllowed(null), false);
  });
});
