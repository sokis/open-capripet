"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const t = require("../../dist/vendor/renderer/pet-timing.js");

// 外部宠物 v2 idle 行的真实逐帧时长（ms）。
const IDLE = [280, 110, 110, 140, 140, 320];
// 累计边界：0, 280, 390, 500, 640, 780, 1100。
const IDLE_TOTAL = 1100;

describe("逐帧时长 timing", () => {
  it("isValidFrameDurations 只接受非空、与帧数对齐的有限正数数组", () => {
    assert.equal(t.isValidFrameDurations(IDLE, 6), true);
    assert.equal(t.isValidFrameDurations(IDLE, 5), false, "长度必须等于帧数");
    assert.equal(t.isValidFrameDurations([], 0), false, "空数组非法");
    assert.equal(t.isValidFrameDurations(null, 6), false);
    assert.equal(t.isValidFrameDurations(undefined, 6), false);
    assert.equal(t.isValidFrameDurations([100, 0], 2), false, "0 不是正数");
    assert.equal(t.isValidFrameDurations([100, -5], 2), false);
    assert.equal(t.isValidFrameDurations([100, Number.NaN], 2), false);
    assert.equal(t.isValidFrameDurations([100, Number.POSITIVE_INFINITY], 2), false);
    assert.equal(t.isValidFrameDurations([100, 200], 2), true);
  });

  it("非循环：累计时长落到对应帧区间，播完返回 complete 与 phase=n", () => {
    assert.deepEqual(t.phaseFromDurations(IDLE, 0, false), { phase: 0, complete: false });
    assert.equal(t.phaseFromDurations(IDLE, 140, false).phase, 0.5);
    // 每个累计边界正好进入下一帧（f1@280, f2@390, f3@500, f4@640, f5@780）
    assert.equal(t.phaseFromDurations(IDLE, 280, false).phase, 1);
    assert.equal(t.phaseFromDurations(IDLE, 390, false).phase, 2);
    assert.equal(t.phaseFromDurations(IDLE, 500, false).phase, 3);
    assert.equal(t.phaseFromDurations(IDLE, 640, false).phase, 4);
    assert.equal(t.phaseFromDurations(IDLE, 780, false).phase, 5);
    const nearEnd = t.phaseFromDurations(IDLE, IDLE_TOTAL - 1, false);
    assert.equal(nearEnd.complete, false);
    assert.ok(nearEnd.phase > 5.99 && nearEnd.phase < 6, `期望最后一帧末尾，实际 ${nearEnd.phase}`);
    assert.deepEqual(t.phaseFromDurations(IDLE, IDLE_TOTAL, false), { phase: 6, complete: true });
    assert.deepEqual(t.phaseFromDurations(IDLE, IDLE_TOTAL + 500, false), { phase: 6, complete: true });
  });

  it("循环：按总时长回绕，phase 始终在 [0,n) 且不会误报 complete", () => {
    assert.deepEqual(t.phaseFromDurations(IDLE, 0, true), { phase: 0, complete: false });
    assert.equal(t.phaseFromDurations(IDLE, IDLE_TOTAL, true).phase, 0);
    assert.equal(t.phaseFromDurations(IDLE, IDLE_TOTAL + 280, true).phase, 1);
    assert.equal(t.phaseFromDurations(IDLE, IDLE_TOTAL + 390, true).phase, 2);
    const wrapped = t.phaseFromDurations(IDLE, IDLE_TOTAL * 3 + IDLE_TOTAL - 1, true);
    assert.equal(wrapped.complete, false);
    assert.ok(wrapped.phase > 5.99 && wrapped.phase < 6);
    assert.equal(t.phaseFromDurations(IDLE, IDLE_TOTAL + 140, true).phase, 0.5);
  });

  it("非法/边界输入不产生 NaN 或负相位", () => {
    assert.equal(t.phaseFromDurations(IDLE, -10, false).phase, 0);
    assert.equal(t.phaseFromDurations(IDLE, Number.NaN, false).phase, 0);
    assert.equal(t.phaseFromDurations([], 100, false).phase, 0);
    assert.equal(t.phaseFromDurations([0, 0], 100, false).phase, 0);
  });

  it("advanceDurTime 累加毫秒，单次推进有上限（卡顿不跳完整个动作）", () => {
    assert.equal(t.advanceDurTime(0, 16), 16);
    assert.equal(t.advanceDurTime(100, 16), 116);
    assert.equal(t.advanceDurTime(0, 5000), t.MAX_DURATION_STEP_MS, "大间隔必须被夹住");
    assert.equal(t.advanceDurTime(50, -30), 50, "负间隔按 0");
    assert.equal(t.advanceDurTime(50, Number.NaN), 50);
    assert.equal(t.advanceDurTime(undefined, 16), 16);
    assert.ok(t.MAX_DURATION_STEP_MS > 0 && t.MAX_DURATION_STEP_MS < IDLE_TOTAL,
      "单次上限必须小于一个完整动作时长，才谈得上「不跳完」");
    // 连续两次卡顿也不会一次跨过整个 idle 循环
    let dur = 0;
    dur = t.advanceDurTime(dur, 5000);
    dur = t.advanceDurTime(dur, 5000);
    assert.ok(dur < IDLE_TOTAL, `两次卡顿后累计 ${dur}ms 应仍小于 idle 一轮 ${IDLE_TOTAL}ms`);
  });

  it("phaseStep 计算推进的帧数并正确处理循环回绕", () => {
    assert.equal(t.phaseStep(1, 2.5, 6, false), 1.5);
    assert.equal(t.phaseStep(5.5, 0.5, 6, true), 1, "5.5 → 0.5 应补一整圈 = 1 帧");
    assert.ok(Math.abs(t.phaseStep(5.9, 0.2, 6, true) - 0.3) < 1e-9);
    assert.equal(t.phaseStep(5.5, 0.5, 6, false), 0, "非循环不补圈");
    assert.equal(t.phaseStep(0, 1, 0, true), 1);
  });
});
