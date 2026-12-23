"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const host = require("../../src/host/window.js");

describe("host/window primitives", () => {
  it("pins integer bounds to a known extent and ignores live size jitter", () => {
    const b = host.buildPinnedBounds(10.6, -3.2, { width: 128, height: 128 });
    assert.deepEqual(b, { x: 11, y: -3, width: 128, height: 128 });
  });

  it("remembers only positive extents", () => {
    assert.equal(host.rememberExtent(null, 0, 128), null);
    assert.deepEqual(host.rememberExtent(null, 140, 140), { width: 140, height: 140 });
    const last = { width: 128, height: 128 };
    assert.equal(host.rememberExtent(last, NaN, 10), last);
  });

  it("resolveExtent prefers last pinned size over a jittery getBounds", () => {
    const last = { width: 128, height: 128 };
    assert.deepEqual(host.resolveExtent(last, { width: 130, height: 126 }, null), last);
    assert.deepEqual(host.resolveExtent(null, { width: 140, height: 140 }, null), { width: 140, height: 140 });
    assert.deepEqual(host.resolveExtent(null, null, null).width, host.DEFAULT_PET_SIZE);
  });

  it("framesEqual and desyncDelta measure requested vs actual", () => {
    const a = { x: 10, y: 20, width: 128, height: 128 };
    assert.equal(host.framesEqual(a, { ...a }), true);
    assert.equal(host.framesEqual(a, { ...a, x: 11 }), false);
    assert.deepEqual(host.desyncDelta({ x: 12, y: 18 }, a), { dx: 2, dy: -2 });
    assert.equal(host.isDesyncAnomaly(2, 0), true);
    assert.equal(host.isDesyncAnomaly(1, 0), false);
    assert.equal(host.isDesyncAnomaly(1, 0, 1), true);
  });

  it("normalizeFrame accepts w/h aliases and rejects junk", () => {
    assert.deepEqual(host.normalizeFrame({ x: 1.2, y: 3.8, w: 128, h: 128 }), { x: 1, y: 4, width: 128, height: 128 });
    assert.equal(host.normalizeFrame({ x: 0, y: 0, width: 0, height: 128 }), null);
    assert.equal(host.normalizeFrame(null), null);
  });

  it("applyFrame no-ops when already there and never animates by default", () => {
    const calls = [];
    const win = {
      bounds: { x: 10, y: 20, width: 128, height: 128 },
      getBounds() { return { ...this.bounds }; },
      setBounds(next, animate) {
        calls.push({ next: { ...next }, animate });
        this.bounds = { ...next };
      }
    };
    const same = host.applyFrame(win, { x: 10, y: 20, width: 128, height: 128 });
    assert.equal(same.moved, false);
    assert.equal(same.ok, true);
    assert.deepEqual(calls, []);

    const moved = host.applyFrame(win, { x: 40, y: 20, width: 128, height: 128 });
    assert.equal(moved.moved, true);
    assert.equal(moved.reqX, 40);
    assert.equal(moved.gotX, 40);
    assert.equal(moved.dx, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].animate, false);
  });

  it("applyFrame reports desync when the backend lands elsewhere", () => {
    const win = {
      bounds: { x: 0, y: 0, width: 128, height: 128 },
      getBounds() { return { ...this.bounds }; },
      setBounds(next) { this.bounds = { ...next, x: next.x + 3, y: next.y }; }
    };
    const ack = host.applyFrame(win, { x: 100, y: 50, width: 128, height: 128 });
    assert.equal(ack.ok, true);
    assert.equal(ack.dx, 3);
    assert.equal(ack.gotX, 103);
    assert.equal(host.isDesyncAnomaly(ack.dx, ack.dy), true);
  });

  it("applyFrame is safe without a window and applyIgnoreMouse forwards", () => {
    assert.equal(host.applyFrame(null, { x: 1, y: 1, width: 128, height: 128 }).ok, false);
    const seen = [];
    const win = { setIgnoreMouseEvents(on, opts) { seen.push({ on, opts }); } };
    assert.equal(host.applyIgnoreMouse(win, 1), true);
    assert.deepEqual(seen[0], { on: true, opts: { forward: true } });
  });
});
