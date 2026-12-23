"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

async function load() {
  return import("../../src/renderer/capabilities/ring-liveness.js");
}

describe("ring-liveness", () => {
  it("keeps viewport, render, and micro alive and never freezes NAV on open", async () => {
    const { ringOpenMotionPolicy, planRingTickCaps } = await load();
    const policy = ringOpenMotionPolicy();
    assert.equal(policy.stepViewport, true);
    assert.equal(policy.stepRender, true);
    assert.equal(policy.stepMicro, true);
    assert.equal(policy.settleLocomotionToIdle, true);
    assert.equal(policy.setNavFrozen, false);
    assert.deepEqual(planRingTickCaps(true), ["viewport", "renderer"]);
    assert.deepEqual(planRingTickCaps(false), ["viewport", "renderer"]);
  });

  it("settles walk/dash to idle without setting NAV.frozen", async () => {
    const { applyRingOpenLocomotion } = await load();
    const walk = applyRingOpenLocomotion({
      state: "walk",
      NAV: { frozen: false },
      P: { x: 10, y: 20, tx: 99, ty: 88 },
      ROAM: { target: { x: 1, y: 2 } },
    });
    assert.equal(walk.state, "idle");
    assert.equal(walk.settled, true);
    assert.equal(walk.navFrozen, false);
    assert.equal(walk.tx, 10);
    assert.equal(walk.ty, 20);
    assert.equal(walk.target, null);

    const dash = applyRingOpenLocomotion({
      state: "dash",
      NAV: { frozen: false },
      P: { x: 3, y: 4, tx: 5, ty: 6 },
    });
    assert.equal(dash.state, "idle");
    assert.equal(dash.settled, true);
    assert.equal(dash.navFrozen, false);

    const idle = applyRingOpenLocomotion({
      state: "idle",
      NAV: { frozen: false },
      P: { x: 1, y: 2, tx: 1, ty: 2 },
    });
    assert.equal(idle.state, "idle");
    assert.equal(idle.settled, false);
    assert.equal(idle.navFrozen, false);
  });

  it("settles transient action/look/semantic states on ring open, but keeps rest states", async () => {
    const { shouldSettleOnRingOpen } = await load();
    for (const state of ["greet", "interact", "crouch", "cheer", "land", "rise", "look_left", "look_right", "working", "waiting", "review", "failed"]) {
      assert.equal(shouldSettleOnRingOpen(state), true, `${state} should settle`);
    }
    for (const state of ["idle", "sleep", "drag", "drop", "walk", "dash"]) {
      assert.equal(shouldSettleOnRingOpen(state), false, `${state} should stay`);
    }
    assert.equal(shouldSettleOnRingOpen(undefined), false);
  });

  it("offers a reduced-safe awaiting breathe", async () => {
    const { ringAwaitingPose } = await load();
    assert.deepEqual(ringAwaitingPose(400, { reduced: true }), { puff: 0, lean: 0 });
    const pose = ringAwaitingPose(400);
    assert.ok(Math.abs(pose.puff) > 0.01);
    assert.ok(Math.abs(pose.lean) > 0.005);
    assert.ok(Math.abs(pose.puff) < 0.3);
  });

  it("loop.js still steps viewport and renderer when the ring is open", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../../src/renderer/runtime/loop.js"),
      "utf8",
    );
    const vp = src.indexOf('invokeCap("viewport", "step"');
    const draw = src.indexOf('invokeCap("renderer", "draw"');
    assert.ok(vp >= 0, "viewport.step must be invoked");
    assert.ok(draw >= 0, "renderer.draw must be invoked");
    const beforeVp = src.slice(Math.max(0, vp - 900), vp);
    assert.equal(/if\s*\([^;{]*RING\.open[^;{]*\)\s*return/.test(beforeVp), false);
    assert.equal(/if\s*\(\s*!?\s*(?:frame\.)?ringOpen\s*\)\s*return/.test(beforeVp), false);
    assert.match(src, /planRingTickCaps\s*\(\s*frame\.ringOpen/);
    assert.match(src, /settleRingLocomotion/);
  });

  it("openRing never assigns NAV.frozen and settles locomotion", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../../src/renderer/capabilities/ring.js"),
      "utf8",
    );
    const start = src.indexOf("export async function openRing");
    const end = src.indexOf("export async function closeRing");
    assert.ok(start >= 0 && end > start);
    const openFn = src.slice(start, end);
    assert.equal(/NAV\.frozen\s*=/.test(openFn), false);
    assert.match(openFn, /settleRingLocomotion/);
  });
});
