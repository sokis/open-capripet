"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const vp = require("../../../src/renderer/capabilities/viewport.js");

const work = { x: 0, y: 25, width: 1440, height: 875 };
const size = { width: 128, height: 128 };

describe("viewport kind resolution", () => {
  it("defaults to windowed when unset", () => {
    assert.equal(vp.DEFAULT_KIND, "windowed");
    assert.equal(vp.resolveViewportKind(), "windowed");
    assert.equal(vp.resolveViewportKind({}), "windowed");
    assert.equal(vp.resolveViewportKind({ settings: {}, env: {}, argv: [] }), "windowed");
  });

  it("treats empty, typo, and falsey values as windowed", () => {
    for (const raw of ["", " ", "WINDOW", "large", "0", "false", "default", "windowed"]) {
      assert.equal(vp.resolveViewportKind({ explicit: raw }), "windowed", raw);
    }
    assert.equal(vp.resolveViewportKind({ env: { CAPRICORN_VIEWPORT: "Frame" } }), "windowed");
  });

  it("enables framed only when explicitly named", () => {
    assert.equal(vp.resolveViewportKind({ explicit: "framed" }), "framed");
    assert.equal(vp.resolveViewportKind({ explicit: "Framed" }), "framed");
    assert.equal(vp.resolveViewportKind({ settings: { viewport: "framed" } }), "framed");
    assert.equal(vp.resolveViewportKind({ env: { CAPRICORN_VIEWPORT: "framed" } }), "framed");
    assert.equal(vp.resolveViewportKind({ env: { XPET_VIEWPORT: "framed" } }), "framed");
    assert.equal(vp.resolveViewportKind({ argv: ["--viewport=framed"] }), "framed");
  });

  it("createViewport() without a kind is windowed, never framed", () => {
    assert.equal(vp.createViewport().kind, "windowed");
    assert.equal(vp.createViewport(undefined).kind, "windowed");
    assert.equal(vp.createViewport("oops").kind, "windowed");
    assert.equal(vp.createViewport("framed").kind, "framed");
  });
});

describe("viewport layout math", () => {
  it("windowed frame follows pos and keeps a zero offset", () => {
    const layout = vp.windowedLayout({ x: 320.4, y: 180.6 }, size);
    assert.deepEqual(layout.pos, { x: 320, y: 181 });
    assert.deepEqual(layout.frame, { x: 320, y: 181, width: 128, height: 128 });
    assert.deepEqual(layout.offset, { x: 0, y: 0 });
    assert.equal(vp.posConsistent(layout.pos, layout.frame, layout.offset), true);
  });

  it("framed pins the work area and puts the sprite at pos via offset", () => {
    const layout = vp.framedLayout({ x: 400, y: 300 }, work, size);
    assert.deepEqual(layout.frame, { x: 0, y: 25, width: 1440, height: 875 });
    assert.deepEqual(layout.pos, { x: 400, y: 300 });
    assert.deepEqual(layout.offset, { x: 400, y: 275 });
    assert.deepEqual(vp.screenFrom(layout.frame, layout.offset), layout.pos);
  });

  it("clamps pos to the work area and keeps consistency", () => {
    const overflow = vp.clampPos({ x: 99999, y: -40 }, work, size);
    assert.equal(overflow.x, work.x + work.width - size.width);
    assert.equal(overflow.y, work.y);
    const layout = vp.framedLayout({ x: 99999, y: -40 }, work, size);
    assert.equal(layout.pos.x, overflow.x);
    assert.equal(vp.posConsistent(layout.pos, layout.frame, layout.offset), true);
  });
});

describe("viewport.moveTo dispatch", () => {
  it("windowed calls setPos and does not call setFrame", () => {
    const calls = [];
    const view = vp.createWindowedViewport();
    view.setup({
      host: {
        window: {
          setPos(x, y) { calls.push(["setPos", x, y]); return { ok: true, moved: true, dx: 0, dy: 0, reqX: x, reqY: y, gotX: x, gotY: y }; },
          setFrame() { calls.push(["setFrame"]); }
        }
      }
    }, { pos: { x: 10, y: 20 }, size });
    const ack = view.moveTo(80, 90);
    assert.equal(ack.moved, true);
    assert.deepEqual(view.snapshot().offset, { x: 0, y: 0 });
    assert.deepEqual(view.pos, { x: 80, y: 90 });
    assert.deepEqual(calls, [["setPos", 80, 90]]);
  });

  it("framed setFrame only at setup; later moveTo only changes offset", () => {
    const calls = [];
    const view = vp.createFramedViewport();
    view.setup({
      host: {
        window: {
          setPos() { calls.push("setPos"); },
          setFrame(b) { calls.push(["setFrame", b.width, b.height]); return { ok: true, moved: true, dx: 0, dy: 0 }; }
        }
      }
    }, { pos: { x: 200, y: 100 }, work, size });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "setFrame");
    assert.equal(calls[0][1], work.width);
    view.moveTo(300, 140);
    assert.deepEqual(calls.length, 1);
    assert.equal(view.frame.width, work.width);
    assert.deepEqual(view.offset, { x: 300, y: 115 });
    assert.equal(vp.posConsistent(view.pos, view.frame, view.offset), true);
  });

  it("step writes frame.viewport from logical pos", () => {
    const view = vp.createWindowedViewport();
    const frames = [];
    view.setup({
      host: { window: { setPos(x, y) { frames.push([x, y]); return { ok: true, moved: true, dx: 0, dy: 0 }; } } }
    }, { pos: { x: 0, y: 0 }, size });
    const frame = { pos: { x: 50, y: 60 } };
    view.step(frame);
    assert.equal(frame.moved, true);
    assert.equal(frame.viewport.kind, "windowed");
    assert.deepEqual(frame.viewport.pos, { x: 50, y: 60 });
    assert.equal(vp.posConsistent(frame.viewport.pos, frame.viewport.frame, frame.viewport.offset), true);
  });
});

describe("viewport.step while the ring is open", () => {
  it("keeps stepping and pins the bloom origin, not the 128 pet frame", () => {
    const calls = [];
    const view = vp.createWindowedViewport();
    view.setup({
      host: {
        window: {
          setPos(x, y) { calls.push(["setPos", x, y]); return { ok: true, moved: true, dx: 0, dy: 0, reqX: x, reqY: y, gotX: x, gotY: y }; },
          setFrame() { calls.push(["setFrame"]); }
        }
      }
    }, { pos: { x: 200, y: 160 }, size });
    calls.length = 0;
    const frame = {
      pos: { x: 260, y: 210 },
      ringOpen: true,
      ringPin: { x: 200, y: 141 },
    };
    view.step(frame);
    assert.equal(frame.moved, true);
    assert.deepEqual(calls, [["setPos", 200, 141]]);
    assert.equal(view.frame.x, 200);
    assert.equal(view.frame.y, 141);
    // pin 不得把开花窗内部记录压回 128 逻辑尺寸以外的坍缩调用（setFrame 不应出现）。
    assert.equal(calls.some((c) => c[0] === "setFrame"), false);
  });

  it("still steps normally when the ring is closed", () => {
    const calls = [];
    const view = vp.createWindowedViewport();
    view.setup({
      host: { window: { setPos(x, y) { calls.push([x, y]); return { ok: true, moved: true, dx: 0, dy: 0 }; } } }
    }, { pos: { x: 0, y: 0 }, size });
    calls.length = 0;
    const frame = { pos: { x: 80, y: 90 }, ringOpen: false, ringPin: null };
    view.step(frame);
    assert.deepEqual(calls, [[80, 90]]);
    assert.deepEqual(view.pos, { x: 80, y: 90 });
  });
});
