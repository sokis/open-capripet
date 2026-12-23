"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { telemetryPayload } = require("../../src/hostkit/util.js");

describe("telemetryPayload", () => {
  it("normalizes defaults for plugins", () => {
    const p = telemetryPayload(60, "idle", "-", "-", 12);
    assert.equal(p.fps, 60);
    assert.equal(p.pos, 12);
    assert.equal(p.seq, "idle");
    assert.equal(p.desyncMax, null);
    assert.equal(p.doubleMax, null);
    assert.equal(typeof p.at, "number");
  });

  it("passes through probe fields", () => {
    const p = telemetryPayload(60, "walk", "blink", "rush", 30, {
      desyncMax: 1, ghostMax: 20, blobsMax: 2, doubleMax: 40, poseStill: 3
    });
    assert.equal(p.desyncMax, 1);
    assert.equal(p.ghostMax, 20);
    assert.equal(p.blobsMax, 2);
    assert.equal(p.doubleMax, 40);
    assert.equal(p.poseStill, 3);
  });

  it("tolerates a missing extra object", () => {
    const p = telemetryPayload(0, "", "", "", 0, null);
    assert.equal(p.fps, 0);
    assert.equal(p.desyncMax, null);
  });
});
