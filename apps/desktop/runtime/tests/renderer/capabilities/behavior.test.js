"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const b = require("../../../src/renderer/capabilities/behavior.js");

const MICROS = [
  { name: "tilt", moving: false, w: 3 },
  { name: "wag", moving: true, w: 2 },
  { name: "blink", moving: true, w: 1 },
];

describe("behavior.filterMicros", () => {
  it("excludes recently played and non-moving actions while moving", () => {
    const r = b.filterMicros(MICROS, true, ["blink"]);
    assert.deepEqual(r.pool.map((m) => m.name), ["wag"]);
    assert.equal(r.reset, false);
  });

  it("resets the recent list when the pool is empty", () => {
    const r = b.filterMicros(MICROS, true, ["wag", "blink"]);
    assert.equal(r.reset, true);
    assert.deepEqual(r.pool.map((m) => m.name), ["wag", "blink"]);
  });

  it("keeps all actions when idle", () => {
    const r = b.filterMicros(MICROS, false, []);
    assert.equal(r.pool.length, 3);
  });
});

describe("behavior.pickWeighted", () => {
  it("picks by cumulative weight", () => {
    const seq = [0.0, 0.6, 0.99];
    const names = seq.map((r) => {
      const rnd = () => r;
      return b.pickWeighted(MICROS, (m) => m.w, rnd).name;
    });
    assert.deepEqual(names, ["tilt", "wag", "blink"]);
  });

  it("returns null for empty or zero-weight pools", () => {
    assert.equal(b.pickWeighted([], () => 1, () => 0), null);
    assert.equal(b.pickWeighted(MICROS, () => 0, () => 0.5), null);
  });
});
