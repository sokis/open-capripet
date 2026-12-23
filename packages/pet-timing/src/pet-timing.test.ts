import { describe, it, expect } from "vitest";
import {
  MAX_DURATION_STEP_MS, isValidFrameDurations, totalDurationMs,
  advanceDurTime, phaseFromDurations, phaseStep,
  TEMPO_PRESETS, resolveTempo, scaleMs,
} from "./pet-timing.js";

describe("timing：逐帧时长相位", () => {
  it("isValidFrameDurations 校验长度与正数", () => {
    expect(isValidFrameDurations([100, 200], 2)).toBe(true);
    expect(isValidFrameDurations([100], 2)).toBe(false);
    expect(isValidFrameDurations([100, 0], 2)).toBe(false);
    expect(isValidFrameDurations(null, 2)).toBe(false);
  });
  it("advanceDurTime 单次最多累计 MAX_DURATION_STEP_MS", () => {
    expect(advanceDurTime(0, 50)).toBe(50);
    expect(advanceDurTime(10, 1000)).toBe(10 + MAX_DURATION_STEP_MS);
    expect(advanceDurTime(-5, NaN)).toBe(0);
  });
  it("phaseFromDurations 非 loop 播完 complete，loop 回绕", () => {
    const d = [100, 200, 300];
    expect(phaseFromDurations(d, 0, false)).toEqual({ phase: 0, complete: false });
    expect(phaseFromDurations(d, 150, false)).toEqual({ phase: 1.25, complete: false });
    expect(phaseFromDurations(d, 600, false)).toEqual({ phase: 3, complete: true });
    expect(phaseFromDurations(d, 650, true).phase).toBeLessThan(1);
  });
  it("phaseStep loop 回绕补整圈", () => {
    expect(phaseStep(2.8, 0.2, 3, true)).toBeCloseTo(0.4);
    expect(phaseStep(2.8, 0.2, 3, false)).toBe(0);
  });
});

describe("tempo：节奏档位", () => {
  it("resolveTempo preset 与显式倍数优先级", () => {
    expect(resolveTempo({ behaviors: { tempo: { preset: "calm" } } }).seam).toBe(1.4);
    expect(resolveTempo({ behaviors: { tempo: { preset: "calm", seam: 2 } } }).seam).toBe(2);
    expect(resolveTempo({ behaviors: { tempo: { preset: "bogus" } } }).preset).toBe("normal");
    expect(resolveTempo({ behaviors: { tempo: { seam: 0, roam: -1 } } }).seam).toBe(1);
  });
  it("scaleMs 缩放且不小于 1ms", () => {
    expect(scaleMs({}, 200, "roam")).toBe(200);
    expect(scaleMs({ behaviors: { tempo: { preset: "calm" } } }, 100, "seam")).toBe(140);
    expect(scaleMs({}, 0, "seam")).toBe(1);
    expect(TEMPO_PRESETS.lively.seam).toBe(0.7);
  });
});
