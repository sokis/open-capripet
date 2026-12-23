"use strict";
// 大尺寸宠物：画布 drawing buffer 至少跟随窗口设备像素，气泡/文字随窗口放大。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const RUNTIME = path.join(__dirname, "../../src/renderer/runtime");
// 真源已抽到 packages/pet-render-util，测的是实际装船的 vendor 产物。
const url = pathToFileURL(path.join(__dirname, "../../dist/vendor/renderer/pet-render-util.js")).href;
const read = (rel) => fs.readFileSync(path.join(RUNTIME, rel), "utf8");

describe("宠物大尺寸渲染分辨率", () => {
  it("小窗保持 256×DPR 起点，600 时 buffer 跟到 600×DPR", async () => {
    const { renderResolution } = await import(url);
    const small = renderResolution({ width: 128, height: 128, logical: 256, dpr: 2 });
    assert.equal(small.pixelRatio, 4);
    assert.equal(small.width * small.pixelRatio, 512, "128 窗沿用 512 的 2× 超采样预算");
    const big = renderResolution({ width: 600, height: 600, logical: 256, dpr: 2 });
    assert.equal(big.pixelRatio, 2);
    assert.equal(big.width * big.pixelRatio, 1200, "600 窗必须按 1200 设备像素绘制，不再固定 512");
    const oneX = renderResolution({ width: 600, height: 600, logical: 256, dpr: 1 });
    assert.equal(oneX.width * oneX.pixelRatio, 600);
  });

  it("resize 后主进程发 sync，渲染器更新 P.w 与 viewport.size；启动时用 base 而非 200 阈值", () => {
    const ui = fs.readFileSync(path.join(RUNTIME, "../../host/ui.js"), "utf8");
    assert.match(ui, /hostWindow\.applyFrame\(deps\.win, \{ x, y, width: s, height: s \}, \{ animate: false \}\);/);
    assert.match(ui, /webContents\.send\("pet:cmd", \{ type: "sync" \}\)/);
    assert.match(ui, /getDisplayNearestPoint/);
    const sync = read("assistant.js");
    assert.match(sync, /vp\.size = \{ width: stable\.width, height: stable\.height \}/);
    assert.match(sync, /fitGLResolution\(\)/);
    const boot = read("index.js");
    assert.match(boot, /base: \{ width: baseW, height: baseH \}/);
    const pointer = read("pointer.js");
    assert.match(pointer, /const baseSize = init\.base \|\| init\.win/);
    assert.doesNotMatch(pointer, /init\.win\.width <= 200/);
  });

  it("气泡字号与 HUD 使用随窗口宽度变化的 clamp，不再固定 11px / 8.5px", () => {
    const html = fs.readFileSync(path.join(RUNTIME, "../index.html"), "utf8");
    assert.match(html, /font-size: clamp\(11px, 4\.5vw, 34px\)/);
    assert.match(html, /padding: clamp\(7px, 2\.4vw, 16px\) clamp\(8px, 3\.2vw, 24px\) clamp\(6px, 2\.2vw, 14px\)/);
    assert.match(html, /--bubble-tail: clamp\(8px, 3\.25vw, 25px\)/);
    assert.match(html, /font-size: clamp\(8\.5px, 2\.8vw, 20px\)/);
  });

  it("气泡尾巴随气泡缩放并与底色/描边同色，不再固定 16×8 / #151f33", () => {
    const html = fs.readFileSync(path.join(RUNTIME, "../index.html"), "utf8");
    assert.match(html, /linear-gradient\(180deg, #203a5c 0%, #152a47 54%, #0f1f36 100%\)/);
    assert.match(html, /--bubble-tail-bg: #0f1f36/);
    assert.doesNotMatch(html, /--bubble-tail-bg: #151f33/);
    assert.match(html, /--bubble-tail-diag: calc\(var\(--bubble-tail\) \* 1\.4142\)/);
    assert.match(html, /--bubble-tail-gap: calc\(var\(--bubble-tail\) \+ 2px\)/);
    assert.match(html, /width: var\(--bubble-tail-diag\); height: var\(--bubble-tail-diag\)/);
    assert.match(html, /border-right: 1px solid var\(--bubble-edge\)/);
    assert.match(html, /border-bottom: 1px solid var\(--bubble-edge\)/);
    assert.match(html, /transform: rotate\(45deg\)/);
    assert.match(html, /clip-path: polygon\(100% 0, 100% 100%, 0 100%\)/);
    // JS 量气泡高度时不能再拿 clamp() 的 token 串去 parseFloat（永远是 NaN→8）。
    const bubble = read("bubble.js");
    assert.match(bubble, /parseFloat\(getComputedStyle\(el, "::after"\)\.height\)/);
    assert.match(bubble, /gap: tail \+ 2/);
  });
});
