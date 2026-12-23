"use strict";
// world.js 的决策规则：证「什么时候该看一眼」，时序与真实拖放归 --gate-world。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const w = require("../../dist/vendor/renderer/pet-roam.js");

const work = { x: 0, y: 0, width: 1440, height: 860 };
const size = { width: 128, height: 128 };
const base = {
  now: 100000, work, size, edgePx: 30,
  state: "idle", quiet: false, chatBeat: null,
  dragging: false, pressing: false, seam: false,
  seen: null, lastAt: 0,
};

describe("world.edgePeekDecision", () => {
  it("looks inward when standing at either edge", () => {
    const left = w.edgePeekDecision({ ...base, x: 4 });
    assert.deepEqual(left, { side: "left", look: "look_right" });
    const right = w.edgePeekDecision({ ...base, x: 1440 - 128 - 4 });
    assert.deepEqual(right, { side: "right", look: "look_left" });
  });

  it("stays quiet in the middle of the desk", () => {
    assert.equal(w.edgePeekDecision({ ...base, x: 600 }), null);
  });

  it("lastAt=0 means never looked: no cooldown on a fresh page", () => {
    // 页面刚起来时 performance.now() 还很小，now-0 会被误判成「刚看过」，实测把整条腿压死
    assert.ok(w.edgePeekDecision({ ...base, now: 1200, lastAt: 0, x: 4 }));
  });

  it("does not repeat on the same side, nor within the cooldown", () => {
    assert.equal(w.edgePeekDecision({ ...base, x: 4, seen: "left" }), null);
    assert.equal(w.edgePeekDecision({ ...base, x: 4, lastAt: base.now - 1000 }), null);
    assert.ok(w.edgePeekDecision({ ...base, x: 4, lastAt: base.now - w.EDGE_COOLDOWN_MS - 1 }));
  });

  it("never peeks while busy (dragging/pressing/action/chat/quiet/seam)", () => {
    for (const patch of [{ dragging: true }, { pressing: true }, { seam: true },
      { state: "walk" }, { quiet: true }, { chatBeat: "thinking" }]) {
      assert.equal(w.edgePeekDecision({ ...base, x: 4, ...patch }), null, JSON.stringify(patch));
    }
  });

  it("force (patrol arrival) bypasses seen/cooldown but keeps the busy guards", () => {
    assert.deepEqual(w.edgePeekDecision({ ...base, x: 4, seen: "left", force: true }),
      { side: "left", look: "look_right" });
    assert.equal(w.edgePeekDecision({ ...base, x: 4, force: true, dragging: true }), null);
  });
});

describe("world.frontNoticeDecision", () => {
  const f = { ...base, prev: "Code", next: "Finder", lastAt: 0, cursorSide: 1 };

  it("notices a real front-app change", () => {
    assert.deepEqual(w.frontNoticeDecision(f), { look: "look_right" });
    assert.deepEqual(w.frontNoticeDecision({ ...f, cursorSide: -1 }), { look: "look_left" });
  });

  it("ignores the first sample, same app, and missing values", () => {
    assert.equal(w.frontNoticeDecision({ ...f, prev: null }), null);
    assert.equal(w.frontNoticeDecision({ ...f, next: null }), null);
    assert.equal(w.frontNoticeDecision({ ...f, next: "Code" }), null);
  });

  it("may retarget an ongoing look, but never interrupts actions", () => {
    assert.ok(w.frontNoticeDecision({ ...f, state: "look_left" }));
    for (const st of ["walk", "cheer", "rise", "sleep", "drag"]) {
      assert.equal(w.frontNoticeDecision({ ...f, state: st }), null, st);
    }
  });

  it("lastAt=0 means never noticed: no cooldown on a fresh page", () => {
    assert.ok(w.frontNoticeDecision({ ...f, now: 900, lastAt: 0 }));
  });

  it("respects the cooldown and never interrupts busy states", () => {
    assert.equal(w.frontNoticeDecision({ ...f, lastAt: f.now - 1000 }), null);
    assert.ok(w.frontNoticeDecision({ ...f, lastAt: f.now - w.FRONT_COOLDOWN_MS - 1 }));
    for (const patch of [{ state: "walk" }, { dragging: true }, { seam: true },
      { quiet: true }, { chatBeat: "listening" }]) {
      assert.equal(w.frontNoticeDecision({ ...f, ...patch }), null, JSON.stringify(patch));
    }
  });
});
