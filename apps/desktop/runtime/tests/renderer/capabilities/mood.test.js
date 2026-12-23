"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const m = require("../../../src/renderer/capabilities/mood.js");

describe("mood.step", () => {
  it("converges to the target without overshoot", () => {
    let cur = { v: -0.5, a: 0.1 };
    let vel = { v: 0, a: 0 };
    const target = { v: 0.5, a: 0.8 };
    for (let i = 0; i < 300; i++) {
      const next = m.step(cur, vel, target, { springMs: 1350, dt: 16.67 });
      assert.ok(next.cur.v <= 0.5 + 1e-9, `v overshoot ${next.cur.v}`);
      assert.ok(next.cur.a <= 0.8 + 1e-9, `a overshoot ${next.cur.a}`);
      cur = next.cur; vel = next.vel;
    }
    assert.ok(Math.abs(cur.v - 0.5) < 0.02, `v=${cur.v}`);
    assert.ok(Math.abs(cur.a - 0.8) < 0.02, `a=${cur.a}`);
  });

  it("clamps valence and arousal into range", () => {
    const r = m.step({ v: 0.99, a: 0.99 }, { v: 100, a: 100 }, { v: 5, a: 9 }, { dt: 16.67 });
    assert.ok(r.cur.v <= 1 && r.cur.v >= -1);
    assert.ok(r.cur.a <= 1 && r.cur.a >= 0);
  });

  it("does not mutate its inputs", () => {
    const cur = { v: 0, a: 0.2 }, vel = { v: 0, a: 0 }, target = { v: 1, a: 1 };
    m.step(cur, vel, target, { dt: 16.67 });
    assert.deepEqual(cur, { v: 0, a: 0.2 });
    assert.deepEqual(vel, { v: 0, a: 0 });
    assert.deepEqual(target, { v: 1, a: 1 });
  });

  it("caps dt so a long frame cannot explode", () => {
    const a = m.step({ v: 0, a: 0 }, { v: 0, a: 0 }, { v: 1, a: 1 }, { dt: 5000 });
    const b = m.step({ v: 0, a: 0 }, { v: 0, a: 0 }, { v: 1, a: 1 }, { dt: 64 });
    assert.deepEqual(a, b);
  });
});
