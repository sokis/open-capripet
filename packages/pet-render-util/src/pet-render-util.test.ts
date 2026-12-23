import { describe, it, expect } from "vitest";
import { clamp, renderResolution, PATCHABLE_FALLBACK } from "./pet-render-util.js";

describe("clamp", () => {
  it("把值夹到 [a,b]", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-5, 0, 10)).toBe(0);
    expect(clamp(15, 0, 10)).toBe(10);
  });
});

describe("renderResolution", () => {
  it("小窗保持 DPR 预算，大窗按设备像素放大", () => {
    expect(renderResolution({ width: 256, height: 256, dpr: 2 })).toEqual({ width: 256, height: 256, pixelRatio: 2 });
    const big = renderResolution({ width: 1024, height: 1024, dpr: 2 });
    expect(big.width).toBe(1024);
    expect(big.pixelRatio).toBe(2); // 1024×1024 已够大，minEdge/边 = 0.5，不额外放大
    const upscaled = renderResolution({ width: 200, height: 200, logical: 256, dpr: 3 });
    expect(upscaled.pixelRatio).toBeGreaterThan(3); // minEdge=768, 768/200=3.84 > 3，提到设备像素
  });
  it("dpr 钳制到 [1,3]，非法输入回退", () => {
    expect(renderResolution({ width: 256, height: 256, dpr: 0 }).pixelRatio).toBe(1);
    expect(renderResolution({ width: 256, height: 256, dpr: 99 }).pixelRatio).toBe(3);
    expect(renderResolution({ width: NaN, height: NaN }).width).toBe(256);
  });
});

describe("PATCHABLE_FALLBACK", () => {
  it("含全部可热更新键", () => {
    expect(PATCHABLE_FALLBACK).toContain("idleTimeoutSec");
    expect(PATCHABLE_FALLBACK).toContain("drives");
    expect(PATCHABLE_FALLBACK.length).toBe(8);
  });
});
