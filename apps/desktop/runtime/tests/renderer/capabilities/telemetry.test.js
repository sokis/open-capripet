"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const tel = require("../../../src/renderer/capabilities/telemetry.js");

function paint(tw, th, blobs) {
  const data = new Uint8ClampedArray(tw * th * 4);
  for (const b of blobs) {
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        const i = (y * tw + x) * 4;
        data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 200;
      }
    }
  }
  return data;
}

describe("telemetry ghost analysis", () => {
  it("scores a single compact blob as clean", () => {
    const data = paint(64, 64, [{ x: 20, y: 20, w: 12, h: 12 }]);
    const s = tel.analyzeGhost(data, 64, 64, null);
    assert.equal(s.blobs, 1);
    assert.equal(s.secondary, 0);
    assert.equal(s.persist, 0);
    assert.equal(tel.isGhostAnomaly(s), false);
  });

  it("does not flag a large body with tiny split-off bits (walk frames)", () => {
    const data = paint(64, 64, [
      { x: 8, y: 8, w: 32, h: 32 },
      { x: 50, y: 20, w: 3, h: 3 },
      { x: 52, y: 44, w: 3, h: 3 }
    ]);
    const s = tel.analyzeGhost(data, 64, 64, null);
    assert.ok(s.blobs >= 2);
    assert.ok(s.secondary >= tel.BLOB_SECONDARY);
    assert.ok(s.secondRatio < tel.DOUBLE_RATIO);
    assert.equal(tel.isGhostAnomaly(s), false);
  });

  it("flags two well-separated solid masses", () => {
    const data = paint(64, 64, [
      { x: 4, y: 8, w: 10, h: 10 },
      { x: 40, y: 36, w: 10, h: 10 }
    ]);
    const s = tel.analyzeGhost(data, 64, 64, null);
    assert.ok(s.blobs >= 2);
    assert.ok(s.secondary >= tel.BLOB_SECONDARY);
    assert.equal(tel.isGhostAnomaly(s), true);
  });

  it("collect reports extra probes and does not drop desync", () => {
    const reports = [];
    const ghosts = [];
    const t = tel.createTelemetry();
    t.setup({
      host: {
        clock: { now: () => t._now },
        perf: {
          report: (s) => reports.push(s),
          ghost: (p) => ghosts.push(p)
        }
      }
    });
    t._now = 1000;
    t.fpsAt = 1000;
    for (let i = 0; i < 5; i++) {
      t._now = 1000 + i * 16;
      t.collect({
        ack: { moved: true, dx: i === 3 ? 4 : 0, dy: 0 },
        poseChanged: true,
        moved: i !== 2,
        seq: "idle>walk",
        micro: "-",
        aware: "-"
      });
    }
    t._now = 1000 + 2000;
    t.collect({ ack: { moved: false, dx: 0, dy: 0 }, seq: "walk", micro: "-", aware: "-" });
    assert.equal(reports.length, 1);
    assert.equal(reports[0].extra.desyncMax, 4);
    assert.ok(reports[0].extra.poseStill >= 1);
    assert.equal(typeof reports[0].fps, "number");
    const peek = t.peek();
    assert.ok(peek.session.desyncMax >= 4);
  });
});
