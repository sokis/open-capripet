"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  MIN_BAND_HEIGHT, planBubbleBand, createBubbleBand,
} = require("../../src/host/bubble-band.js");

const work = { x: 0, y: 25, width: 1440, height: 900 };
const base = { x: 700, y: 400, width: 128, height: 128 };
const req = (id = "r:boot:1", generation = 1, height = 80) => ({ bubbleId: id, generation, height });

function harness(options = {}) {
  const timers = [];
  const sent = [];
  const opacityCalls = [];
  const win = {
    bounds: { ...(options.bounds || base) }, opacity: options.opacity ?? 0.82,
    isDestroyed: () => false,
    getBounds() { return { ...this.bounds }; },
    setBounds(next, animate) {
      assert.equal(animate, false);
      this.bounds = { ...next };
    },
    getOpacity() { return this.opacity; },
    setOpacity(value) { this.opacity = value; opacityCalls.push(value); },
    webContents: { send: (...args) => sent.push(args) },
  };
  const band = createBubbleBand({
    getWin: () => win,
    getBaseRect: () => options.getBaseRect ? options.getBaseRect() : base,
    getWorkArea: () => options.work || work,
    getViewportKind: () => options.kind || "windowed",
    isRingOpen: () => !!options.ringOpen,
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    now: () => 1000,
  });
  const flushOpacity = () => timers.splice(0).forEach((fn) => fn());
  return { band, win, sent, opacityCalls, flushOpacity, timers };
}

describe("bubble band 纯几何", () => {
  it("按宠物上方空间与工作区 40% 授权，宽度和 bottom 不变", () => {
    const plan = planBubbleBand(base, 600, work);
    assert.equal(plan.maxBand, 360);
    assert.equal(plan.available, 375);
    assert.equal(plan.granted, 360);
    assert.deepEqual(plan.bounds, { x: 700, y: 40, width: 128, height: 488 });
    assert.equal(plan.bounds.y + plan.bounds.height, base.y + base.height);
  });

  it("贴顶和不足 24px 都明确降级 inline", () => {
    assert.equal(planBubbleBand({ ...base, y: 25 }, 80, work).granted, 0);
    assert.equal(planBubbleBand({ ...base, y: 44 }, 80, work).granted, 19);
    assert.equal(planBubbleBand({ ...base, y: 49 }, 80, work).granted, MIN_BAND_HEIGHT);
    assert.equal(planBubbleBand({ ...base, y: 400 }, 80, work, { screenGap: 400 }).granted, 0);
  });

  it("拒绝非法矩形、请求高度和缺失工作区", () => {
    assert.equal(planBubbleBand(null, 80, work).reason, "bad-geometry");
    assert.equal(planBubbleBand(base, NaN, work).reason, "bad-geometry");
    assert.equal(planBubbleBand(base, 80, null).reason, "bad-geometry");
  });
});

describe("bubble band 窗口事务", () => {
  it("展开、增长和收回只改 top/height，并恢复真实 opacity", () => {
    const { band, win, opacityCalls, flushOpacity } = harness();
    const opened = band.request(req());
    assert.equal(opened.mode, "band");
    assert.deepEqual(win.bounds, { x: 700, y: 320, width: 128, height: 208 });
    assert.deepEqual(opacityCalls, [0]);
    band.request(req("r:boot:1", 1, 120));
    assert.deepEqual(win.bounds, { x: 700, y: 280, width: 128, height: 248 });
    assert.deepEqual(opacityCalls, [0, 0]);
    const closed = band.request(req("r:boot:1", 1, 0));
    assert.equal(closed.ok, true);
    assert.deepEqual(win.bounds, base);
    assert.equal(win.opacity, 0);
    flushOpacity();
    assert.equal(win.opacity, 0.82, "不能恢复成前一事务的 0");
    assert.deepEqual(band.petRect(), base);
  });

  it("A→B 直接换代，旧 id/generation 收回不影响新 band", () => {
    const { band, win } = harness();
    band.request(req("r:boot:A", 1));
    const next = band.request(req("r:boot:B", 2, 140));
    assert.equal(next.mode, "band");
    assert.deepEqual(win.bounds, { x: 700, y: 260, width: 128, height: 268 });
    const stale = band.request(req("r:boot:A", 1, 0));
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, "stale");
    assert.deepEqual(win.bounds, { x: 700, y: 260, width: 128, height: 268 });
    assert.equal(band.request(req("r:boot:B", 1, 0)).reason, "stale");
    assert.equal(band.snapshot().active.id, "r:boot:B");
  });

  it("同代流式高度只增不缩，height:0 幂等", () => {
    const { band, win } = harness();
    band.request(req());
    assert.equal(band.request(req("r:boot:1", 1, 30)).granted, 80);
    assert.deepEqual(win.bounds, { x: 700, y: 320, width: 128, height: 208 });
    band.request(req("r:boot:1", 1, 0));
    const again = band.request(req("r:boot:old", 1, 0));
    assert.equal(again.ok, true);
    assert.equal(again.mode, "inline");
    assert.deepEqual(win.bounds, base);
  });

  it("band 中移动以 petRect 为输入，bottom 随宠物移动且高度保持", () => {
    const { band, win } = harness();
    band.request(req());
    const target = band.frameForPet({ ...base, x: 620, y: 460 });
    win.setBounds(target, false);
    assert.deepEqual(target, { x: 620, y: 380, width: 128, height: 208 });
    assert.deepEqual(band.petRect(), { ...base, x: 620, y: 460 });
    assert.equal(target.y + target.height, 460 + 128);
  });

  it("强制收回使旧事件失效，并通知 renderer 统一清理", () => {
    const { band, win, sent, flushOpacity } = harness();
    band.request(req());
    band.report({ bubbleId: "r:boot:1", generation: 1, visible: true, expiresAt: 12345 });
    assert.equal(band.snapshot().active.expiresAt, 12345);
    const result = band.forceCollapse("resize");
    assert.equal(result.mode, "inline");
    assert.deepEqual(win.bounds, base);
    assert.deepEqual(sent, [["pet:cmd", { type: "bubbleBandReset", reason: "resize" }]]);
    assert.equal(band.request(req("r:boot:1", 1, 0)).mode, "inline");
    flushOpacity();
    assert.equal(win.opacity, 0.82);
  });

  it("旧 opacity 定时器不能提前点亮下一次切换", () => {
    const { band, win, timers, flushOpacity } = harness();
    band.request(req());
    const first = timers[0];
    band.request(req("r:boot:1", 1, 120));
    first();
    assert.equal(win.opacity, 0);
    flushOpacity();
    assert.equal(win.opacity, 0.82);
  });

  it("纯移动不改 opacity，也不触发合成恢复定时器", () => {
    const { band, win, opacityCalls, timers } = harness();
    band.request(req());
    opacityCalls.length = 0;
    timers.length = 0;
    const target = band.frameForPet({ ...base, x: 650 });
    win.setBounds(target, false);
    assert.deepEqual(opacityCalls, []);
    assert.equal(timers.length, 0);
  });

  it("贴顶、framed 和开环拒绝 band，framed 不改工作区窗口", () => {
    for (const options of [{ work: { ...work, y: 400 } }, { kind: "framed" }, { ringOpen: true }]) {
      const { band, win } = harness(options);
      const result = band.request(req());
      assert.equal(result.mode, "inline");
      assert.equal(result.granted, 0);
      assert.deepEqual(win.bounds, base);
    }
  });

  it("sender 之外的非法参数和无效 sender 由 IPC 拒绝；模块拒绝坏载荷", () => {
    const { band, win } = harness();
    assert.equal(band.request(null).ok, false);
    assert.equal(band.request(req("", 1)).ok, false);
    assert.equal(band.request(req("r:boot:1", 0)).ok, false);
    assert.equal(band.request(req("r:boot:1", 1, -1)).ok, false);
    assert.deepEqual(win.bounds, base);
  });
});
