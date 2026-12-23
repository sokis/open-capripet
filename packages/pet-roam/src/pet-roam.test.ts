import { describe, it, expect } from "vitest";
import {
  warmUp, stepWarmth, warmWantsApproach,
  gazeAngle, nearestAngleIndex, pickLookIndex, LOOK_ANGLES,
  edgePeekDecision, frontNoticeDecision,
  clampPetTarget, pickWorkArea,
  goalWeights, pickRoamGoal,
} from "./pet-roam.js";

describe("memory：亲近记忆", () => {
  it("warmUp 按接触类型加温且钳制到 1", () => {
    expect(warmUp(0.5, "chat")).toBeCloseTo(0.78);
    expect(warmUp(0.9, "drag")).toBe(1);
    expect(warmUp(0.5, "unknown")).toBe(0.5);
  });
  it("stepWarmth 随时间衰减（单次 dt 上限 5000ms）", () => {
    expect(stepWarmth(1, 1000)).toBeLessThan(1);
    expect(stepWarmth(1, 100000)).toBeCloseTo(0.98); // dt 被钳到 5000ms，只衰减 0.02
    expect(stepWarmth(0.5, -1)).toBe(0.5);
  });
  it("warmWantsApproach 门槛 0.35", () => {
    expect(warmWantsApproach(0.4)).toBe(true);
    expect(warmWantsApproach(0.3)).toBe(false);
  });
});

describe("gaze：16 方向注视", () => {
  it("gazeAngle 0=上、顺时针，零向量返回 null", () => {
    expect(gazeAngle(0, -1)).toBe(0);
    expect(gazeAngle(1, 0)).toBe(90);
    expect(gazeAngle(0, 0)).toBeNull();
    expect(gazeAngle(NaN, 1)).toBeNull();
  });
  it("nearestAngleIndex 找最近角度、等距取靠前", () => {
    expect(nearestAngleIndex(LOOK_ANGLES, 23)).toBe(1);
    expect(nearestAngleIndex(LOOK_ANGLES, 11.25)).toBe(0);
    expect(nearestAngleIndex([], 90)).toBe(-1);
  });
  it("pickLookIndex 支持数字与对象两种 looks", () => {
    expect(pickLookIndex([0, 90, 180], 1, 0)).toBe(1);
    expect(pickLookIndex([{ angle: 90 }, { angle: 270 }], -1, 0)).toBe(1);
    expect(pickLookIndex([], 1, 0)).toBe(-1);
  });
});

describe("world：世界感决策", () => {
  it("edgePeekDecision 只在边缘且冷却过后探头", () => {
    const work = { x: -1920, y: 0, width: 1920, height: 1080 };
    const base = { work, state: "idle", x: -1910, edgePx: 40, size: { width: 256, height: 256 } };
    expect(edgePeekDecision({ ...base, now: 100000, lastAt: 0 })?.side).toBe("left");
    expect(edgePeekDecision({ ...base, now: 100000, lastAt: 95000 })).toBeNull();
    expect(edgePeekDecision({ ...base, state: "walk", now: 100000, lastAt: 0 })).toBeNull();
  });
  it("frontNoticeDecision 换前台应用抬头看一眼，并记录 skip 原因", () => {
    const trace = {};
    const r = frontNoticeDecision({ next: "Chrome", prev: "Finder", state: "idle", cursorSide: -1, now: 100000, lastAt: 0, trace });
    expect(r?.look).toBe("look_left");
    const trace2 = {};
    expect(frontNoticeDecision({ next: "Chrome", prev: "Chrome", trace: trace2 })).toBeNull();
    expect((trace2 as any).skip).toBe("same-app");
  });
});

describe("work-area：跨屏工作区", () => {
  it("pickWorkArea 命中中心所在工作区", () => {
    const areas = [
      { x: -1920, y: 0, width: 1920, height: 1080 },
      { x: 0, y: 0, width: 1920, height: 1080 },
    ];
    expect(pickWorkArea(areas, { x: 500, y: 300 }, null)?.x).toBe(0);
    expect(pickWorkArea(areas, { x: -1500, y: 500 }, null)?.x).toBe(-1920);
  });
  it("clampPetTarget 夹取到工作区内", () => {
    const work = { x: 0, y: 0, width: 1000, height: 800 };
    expect(clampPetTarget(2000, -100, work, 256, 256)).toEqual({ x: 744, y: 0 });
    expect(clampPetTarget(100, 100, null, 256, 256)).toEqual({ x: 100, y: 100 });
  });
});

describe("goal：漫游意图", () => {
  it("goalWeights 无聊提高 nest，连续同类降权", () => {
    const ctx = { boredom: 0.6, withdrawn: false, cursorDist: 0, recent: [] };
    const w = goalWeights(ctx);
    expect(w.nest!).toBeGreaterThan(w.wander!);
    const w2 = goalWeights({ ...ctx, recent: ["nest", "nest"] });
    expect(w2.nest!).toBeLessThan(w.nest!);
  });
  it("wantApproach 有光标且够远时直接 approach", () => {
    const ctx = {
      work: { x: 0, y: 0, width: 1920, height: 1080 }, size: { width: 256, height: 256 },
      pos: { x: 0, y: 0 }, cursor: { x: 800, y: 400 }, cursorDist: 500,
      wantApproach: true, approachMinPx: 90, boredom: 0, recent: [], rand: () => 0.5,
    };
    expect(pickRoamGoal(ctx).kind).toBe("approach");
  });
});
