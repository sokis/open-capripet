"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

async function load() {
  return import("../../dist/vendor/renderer/pet-roam.js");
}

const LEFT = { x: 0, y: 0, width: 1440, height: 900 };
const RIGHT = { x: 1440, y: 0, width: 1920, height: 1080 };

describe("work-area", () => {
  it("picks the display containing the drag target so the pet can cross screens", async () => {
    const { pickWorkArea, clampPetTarget } = await load();
    const target = pickWorkArea([LEFT, RIGHT], { x: 1500, y: 100 }, LEFT);
    assert.deepEqual(target, RIGHT);
    const clamped = clampPetTarget(1500, 100, target, 128, 128);
    assert.deepEqual(clamped, { x: 1500, y: 100 });
  });

  it("picks the nearest work area when the target is in a gap between displays", async () => {
    const { pickWorkArea } = await load();
    const gap = { x: 1500, y: 200, width: 1000, height: 800 };
    const far = { x: 3000, y: 200, width: 1000, height: 800 };
    const picked = pickWorkArea([LEFT, gap, far], { x: 2600, y: 300 }, LEFT);
    assert.deepEqual(picked, gap);
  });

  it("clamps the pet inside the selected display instead of the old work area", async () => {
    const { clampPetTarget } = await load();
    // 向右拖出副屏右缘：夹在副屏内，而不是旧屏的边缘。
    assert.deepEqual(clampPetTarget(4000, 1100, RIGHT, 128, 128),
      { x: 1440 + 1920 - 128, y: 1080 - 128 });
  });

  it("falls back to the current work area when display data is missing", async () => {
    const { pickWorkArea } = await load();
    assert.deepEqual(pickWorkArea([], { x: 10, y: 10 }, LEFT), LEFT);
    assert.equal(pickWorkArea([], { x: 10, y: 10 }, null), null);
  });
});
