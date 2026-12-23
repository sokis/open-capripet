"use strict";
// 600 尺寸时星环不能还是 128 的尺寸：槽位、命中区、文字与标签都要跟着放大，并优先保持整环可用。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ringWindow = require("../../src/host/ring-window.js");

const SRC = path.join(__dirname, "../../src");

describe("大尺寸宠物的星环", () => {
  it("600 时按 2.8 倍放大到 696 的开花窗，整环仍落在工作区", async () => {
    const { scaleK, bloomEdge, layoutRing, defaultHead } = await import(
      path.join(SRC, "renderer/capabilities/ring-layout.js"));
    assert.equal(scaleK(128), 1);
    assert.equal(scaleK(600), 2.8);
    assert.equal(scaleK(1200), 5.6);
    assert.equal(bloomEdge(600), 696);
  });

  it("600 的整环槽位、命中区与标签字号按 k 放大，不挤在宠物头顶一小圈", async () => {
    const { layoutRing } = await import(path.join(SRC, "renderer/capabilities/ring-layout.js"));
    const core = ["a", "b", "c", "d", "e", "f"];
    const groups = [{ id: "sea", label: "海王", actions: ["a", "b"] }];
    const plan = ringWindow.computeBloom({
      open: true, size: 600, head: { x: 300, y: 258 },
      base: { x: 411, y: 488, w: 600, h: 600 },
      workArea: { x: 75, y: 33, width: 1653, height: 1084 },
      coreCount: 6,
    });
    assert.equal(plan.mode, "full");
    assert.equal(plan.bounds.width, 696);
    const layout = layoutRing({ mode: "full", size: 600, center: plan.center, core, groups, reduced: true });
    assert.equal(layout.k, 2.8);
    assert.ok(layout.r2 > 250, `outer ring radius=${layout.r2}`);
    const coreSlot = layout.slots.find((s) => s.id === "a");
    assert.ok(coreSlot.diameter > 70, `slot diameter=${coreSlot.diameter}`);
    for (const slot of layout.slots) {
      assert.ok(slot.x - slot.hit / 2 >= 0 && slot.x + slot.hit / 2 <= plan.bounds.width,
        `${slot.id} x outside bloom: ${slot.x}`);
      assert.ok(slot.y - slot.hit / 2 >= 0 && slot.y + slot.hit / 2 <= plan.bounds.height,
        `${slot.id} y outside bloom: ${slot.y}`);
    }
  });

  it("600 退紧凑时仍全部收在 600 基础窗内，不回退成 128 尺寸", async () => {
    const { layoutRing } = await import(path.join(SRC, "renderer/capabilities/ring-layout.js"));
    const layout = layoutRing({ mode: "compact", size: 600, center: { x: 300, y: 258 },
      core: ["a", "b", "c", "d", "e", "f"], reduced: true });
    assert.equal(layout.r1, 0.34 * 600);
    assert.ok(layout.slots.every((s) => s.diameter > 45), "compact 槽位不能还是 128 的小圆");
    for (const slot of layout.slots) {
      assert.ok(slot.x - slot.hit / 2 >= 0 && slot.x + slot.hit / 2 <= 600, `${slot.id} x outside 600`);
      assert.ok(slot.y - slot.hit / 2 >= 0 && slot.y + slot.hit / 2 <= 600, `${slot.id} y outside 600`);
    }
  });

  it("星环文字/标签/提示/星核使用 --ring-k，ring-visual 在开环时同步 layout.k", () => {
    const html = fs.readFileSync(path.join(SRC, "renderer/index.html"), "utf8");
    assert.match(html, /--ring-core-size: clamp\(18px, calc\(18px \* var\(--ring-k, 1\)\), 56px\)/);
    assert.match(html, /font-size: clamp\(11px, calc\(11px \* var\(--ring-k, 1\)\), 38px\)/);
    const visual = fs.readFileSync(path.join(SRC, "renderer/capabilities/ring-visual.js"), "utf8");
    assert.match(visual, /setProperty\("--ring-k", String\(layout\.k \|\| 1\)\)/);
    assert.match(visual, /setProperty\("--ring-k", String\(scaleK\(S\)\)\)/);
  });
});
