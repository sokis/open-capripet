"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const a = require("../../../src/renderer/capabilities/awareness.js");

describe("awareness.shouldRush", () => {
  const base = { speed: 1.2, prox: 0.6, approach: 0.3, now: 20000, lastSurpriseAt: 0, state: "idle", pressing: false };
  it("fires on a fast close approach", () => {
    assert.equal(a.shouldRush(base), true);
  });
  it("respects cooldown", () => {
    assert.equal(a.shouldRush({ ...base, lastSurpriseAt: 19000 }), false);
  });
  it("ignores drag/drop/sleep and pressing", () => {
    for (const state of ["drag", "drop", "sleep"]) assert.equal(a.shouldRush({ ...base, state }), false);
    assert.equal(a.shouldRush({ ...base, pressing: true }), false);
  });
  it("requires both proximity and approach", () => {
    assert.equal(a.shouldRush({ ...base, prox: 0.4 }), false);
    assert.equal(a.shouldRush({ ...base, approach: 0.1 }), false);
  });
});

describe("awareness.shouldDeferredRush", () => {
  const base = { free: true, pendingRushAt: 9000, now: 10500, stillMs: 300, lastSurpriseAt: 0 };
  it("fires within 2s and when settled", () => {
    assert.equal(a.shouldDeferredRush(base), true);
  });
  it("drops stale pending and unsettled states", () => {
    assert.equal(a.shouldDeferredRush({ ...base, now: 12000 }), false);
    assert.equal(a.shouldDeferredRush({ ...base, stillMs: 1000 }), false);
    assert.equal(a.shouldDeferredRush({ ...base, free: false }), false);
  });
});

describe("awareness.shouldCurious", () => {
  const base = { free: true, stillMs: 12000, now: 40000, lastCuriousAt: 0 };
  it("fires after the still threshold", () => {
    assert.equal(a.shouldCurious(base), true);
  });
  it("respects cooldown and freedom", () => {
    assert.equal(a.shouldCurious({ ...base, lastCuriousAt: 30000 }), false);
    assert.equal(a.shouldCurious({ ...base, free: false }), false);
    assert.equal(a.shouldCurious({ ...base, stillMs: 5000 }), false);
  });
});

describe("awareness.shouldNudge", () => {
  const base = { free: true, prox: 0.7, stillMs: 500, now: 40000, lastNudgeAt: 0, rnd: 0.001 };
  it("fires only with the tiny random gate", () => {
    assert.equal(a.shouldNudge(base), true);
    assert.equal(a.shouldNudge({ ...base, rnd: 0.5 }), false);
  });
  it("respects cooldown and proximity", () => {
    assert.equal(a.shouldNudge({ ...base, lastNudgeAt: 30000 }), false);
    assert.equal(a.shouldNudge({ ...base, prox: 0.5 }), false);
    assert.equal(a.shouldNudge({ ...base, stillMs: 2000 }), false);
  });
});
