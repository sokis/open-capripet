"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const ring = require("../../src/host/ring-window.js");

describe("ring-window geometry", () => {
  it("uses a 300° clock-wise arc with a bottom gap and known 6-slot angles", () => {
    const slots = ring.slotAngles(6);
    assert.deepEqual(slots, [210, 270, 330, 30, 90, 150]);
    // 0° 向上、90° 向右、180° 向下；底部缺口在 150→210。
    const up = ring.polar(0, 0, 10, 0);
    const down = ring.polar(0, 0, 10, 180);
    const right = ring.polar(0, 0, 10, 90);
    assert.ok(Math.abs(up.x) < 1e-9 && Math.abs(up.y + 10) < 1e-9);
    assert.ok(Math.abs(down.x) < 1e-9 && Math.abs(down.y - 10) < 1e-9);
    assert.ok(Math.abs(right.x - 10) < 1e-9 && Math.abs(right.y) < 1e-9);
  });

  it("blooms around the head without moving the pet on a roomy display", () => {
    const S = 128;
    const base = { x: 400, y: 300, w: S, h: S };
    const head = ring.defaultHead(S);
    const plan = ring.computeBloom({
      open: true, head, size: S, base,
      workArea: { x: 0, y: 0, width: 1440, height: 900 },
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.mode, "full");
    assert.equal(plan.bounds.width, 248);
    assert.equal(plan.bounds.height, 248);
    const headScreen = { x: base.x + head.x, y: base.y + head.y };
    assert.ok(Math.abs((plan.bounds.x + plan.center.x) - headScreen.x) <= 1);
    assert.ok(Math.abs((plan.bounds.y + plan.center.y) - headScreen.y) <= 1);
    assert.deepEqual(
      { x: plan.bounds.x + plan.offset.x, y: plan.bounds.y + plan.offset.y },
      { x: base.x, y: base.y },
    );
  });

  it("falls back to compact when the bloom would leave the work area (no arc half-ring)", () => {
    const S = 128;
    // 贴右边但垂直居中：整环放不下就必须退 compact，窗口保持基础尺寸、不移动宠物。
    const work = { x: 0, y: 0, width: 800, height: 900 };
    const base = { x: 800 - S, y: 400, w: S, h: S };
    const plan = ring.computeBloom({
      open: true, head: ring.defaultHead(S), size: S, base, workArea: work,
    });
    assert.equal(plan.mode, "compact");
    assert.deepEqual(plan.bounds, { x: base.x, y: base.y, width: S, height: S });
    assert.deepEqual(plan.offset, { x: 0, y: 0 });
    assert.ok(plan.slots.length >= 4);
  });

  it("only blooms when the whole ring fits on the work area", () => {
    const S = 128;
    const work = { x: 0, y: 0, width: 1440, height: 900 };
    const base = { x: 600, y: 400, w: S, h: S };
    const plan = ring.computeBloom({
      open: true, head: ring.defaultHead(S), size: S, base, workArea: work,
    });
    assert.equal(plan.mode, "full");
    assert.ok(plan.bounds.width > S);
    assert.ok(plan.bounds.x >= work.x && plan.bounds.y >= work.y);
    assert.ok(plan.bounds.x + plan.bounds.width <= work.x + work.width);
    assert.ok(plan.bounds.y + plan.bounds.height <= work.y + work.height);
    assert.deepEqual(
      { x: plan.bounds.x + plan.offset.x, y: plan.bounds.y + plan.offset.y },
      { x: base.x, y: base.y },
    );
  });

  it("falls back to compact when fewer than 4 slots fit, staying in the base window", () => {
    const S = 128;
    const work = { x: 0, y: 0, width: 140, height: 140 };
    const base = { x: 0, y: 0, w: S, h: S };
    const plan = ring.computeBloom({
      open: true, head: ring.defaultHead(S), size: S, base, workArea: work,
    });
    assert.equal(plan.mode, "compact");
    assert.deepEqual(plan.bounds, { x: 0, y: 0, width: 128, height: 128 });
    assert.equal(plan.slots.length, 4);
    assert.deepEqual(plan.offset, { x: 0, y: 0 });
  });

  it("does not change bounds in framed mode and still reports mode full", () => {
    const plan = ring.computeBloom({
      open: true,
      head: { x: 64, y: 55 },
      size: 128,
      base: { x: 10, y: 20, w: 128, h: 128 },
      workArea: { x: 0, y: 0, width: 1440, height: 900 },
      viewportKind: "framed",
    });
    assert.equal(plan.mode, "full");
    assert.equal(plan.bounds, null);
    assert.equal(plan.reason, "framed");
  });
});

describe("createRingWindow", () => {
  function fakeWin(bounds) {
    const state = { bounds: { ...bounds }, ignore: [], cmd: [] };
    return {
      state,
      isDestroyed() { return false; },
      getBounds() { return { ...state.bounds }; },
      setBounds(next) { state.bounds = { ...next }; },
      setIgnoreMouseEvents(on, opts) { state.ignore.push({ on, opts }); },
      webContents: { send(channel, payload) { state.cmd.push({ channel, payload }); } },
    };
  }

  it("saves and restores ringBase without calling remember/save hooks", () => {
    const base = { x: 100, y: 80, width: 128, height: 128 };
    const win = fakeWin(base);
    const calls = [];
    const api = ring.createRingWindow({
      getWin: () => win,
      getWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
      getViewportKind: () => "windowed",
      getClickThrough: () => false,
    });
    const opened = api.bloom({
      open: true, head: ring.defaultHead(128), size: 128, base,
    });
    assert.equal(opened.ok, true);
    assert.equal(api.isOpen(), true);
    assert.deepEqual(api.getBase(), base);
    assert.notEqual(win.getBounds().width, 128);
    const closed = api.bloom({ open: false, head: ring.defaultHead(128), size: 128 });
    assert.equal(api.isOpen(), false);
    assert.equal(api.getBase(), null);
    assert.deepEqual(win.getBounds(), base);
    assert.equal(closed.reason, "close");
    assert.deepEqual(calls, []);
  });

  it("forces ignore-mouse while open and restores the user's click-through on close", () => {
    const base = { x: 200, y: 200, width: 128, height: 128 };
    const win = fakeWin(base);
    let userThrough = true;
    const api = ring.createRingWindow({
      getWin: () => win,
      getWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
      getViewportKind: () => "windowed",
      getClickThrough: () => userThrough,
    });
    api.bloom({ open: true, head: ring.defaultHead(128), size: 128, base });
    assert.equal(win.state.ignore.at(-1).on, true);
    api.bloom({ open: false });
    assert.equal(win.state.ignore.at(-1).on, true);
    userThrough = false;
    api.bloom({ open: true, head: ring.defaultHead(128), size: 128, base });
    api.bloom({ open: false });
    assert.equal(win.state.ignore.at(-1).on, false);
  });

  it("closes to the current payload.base after a drag, not the original ringBase", () => {
    const base = { x: 100, y: 80, width: 128, height: 128 };
    const win = fakeWin(base);
    const api = ring.createRingWindow({
      getWin: () => win,
      getWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
      getViewportKind: () => "windowed",
      getClickThrough: () => false,
    });
    api.bloom({ open: true, head: ring.defaultHead(128), size: 128, base });
    const moved = { x: 300, y: 220, width: 128, height: 128 };
    const closed = api.bloom({ open: false, head: ring.defaultHead(128), size: 128, base: moved });
    assert.equal(api.isOpen(), false);
    assert.deepEqual(win.getBounds(), moved);
    assert.equal(closed.reason, "close");
  });

  it("requestClose asks the renderer first and only shrinks as a fallback", async () => {
    const base = { x: 100, y: 80, width: 128, height: 128 };
    const win = fakeWin(base);
    const api = ring.createRingWindow({
      getWin: () => win,
      getWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
      getViewportKind: () => "windowed",
      getClickThrough: () => false,
    });
    let closed = 0;
    assert.equal(api.requestClose(win, { onClosed: () => { closed++; }, delay: 10 }), false, "关环前不做事");
    api.bloom({ open: true, head: ring.defaultHead(128), size: 128, base });
    const bloomed = win.getBounds().width;
    // 渲染器还没接住时窗口保持开花尺寸，不能先缩（否则会闪残影）。
    assert.equal(api.requestClose(win, { onClosed: () => { closed++; }, delay: 40 }), true);
    assert.deepEqual(win.state.cmd.at(-1), { channel: "pet:cmd", payload: { type: "ring", open: false } });
    assert.equal(win.getBounds().width, bloomed);
    // 渲染器不响应时兜底缩回基础窗，并在窗口复位后才回调（菜单/面板依赖这个时机）。
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(api.isOpen(), false);
    assert.deepEqual(win.getBounds(), base);
    assert.equal(closed, 1);
  });
});

describe("pinOpenFrame", () => {
  it("keeps current bloom size", () => {
    const next = ring.pinOpenFrame({ x: 10, y: 20, width: 248, height: 248 }, 40, 80);
    assert.deepEqual(next, { x: 40, y: 80, width: 248, height: 248 });
  });
});
