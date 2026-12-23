"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const q = require("../../src/renderer/runtime/frame-quality.js");

function makeRGBA(w, h, paint) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = paint(x, y);
      if (a > 0) {
        const i = (y * w + x) * 4;
        data[i] = 200; data[i + 1] = 200; data[i + 2] = 200; data[i + 3] = a;
      }
    }
  }
  return data;
}

function rightCut(w = 256, h = 256) {
  return makeRGBA(w, h, (x, y) => {
    if (x < 20 || x > 180 || y < 80 || y > 200) return 0;
    if (x === 20 && (y < 130 || y > 150)) return 0;
    return 255;
  });
}

function roundShape(w = 256, h = 256) {
  const cx = w / 2, cy = h / 2, rx = 78, ry = 70;
  return makeRGBA(w, h, (x, y) => {
    const dx = (x - cx) / rx, dy = (y - cy) / ry;
    return dx * dx + dy * dy <= 1 ? 255 : 0;
  });
}

describe("素材质量体检 frame-quality", () => {
  it("圆润/正常轮廓不会被误判为裁切", () => {
    const info = q.clipInfoFromRGBA(roundShape(), 256, 256);
    assert.equal(info.clipped, false);
    assert.ok(info.contentH > 100 && info.area > 0);
    assert.ok(info.bottom > 0);
  });

  it("识别内部硬切并返回尺寸/面积指标", () => {
    const info = q.clipInfoFromRGBA(rightCut(), 256, 256);
    assert.equal(info.clipped, true);
    assert.equal(info.right, true);
    assert.equal(info.left, false);
    assert.ok(info.contentH > 100);
    assert.ok(info.area > 1000);
  });

  it("贴边与极小内容不误报", () => {
    const edge = makeRGBA(256, 256, (x, y) => (x <= 250 && y >= 80 && y <= 200 ? 255 : 0));
    assert.equal(q.clipInfoFromRGBA(edge, 256, 256).clipped, false);
    const tiny = makeRGBA(256, 256, (x, y) => (x >= 20 && x <= 180 && y >= 100 && y <= 110 ? 255 : 0));
    assert.equal(q.clipInfoFromRGBA(tiny, 256, 256).clipped, false);
    assert.equal(q.clipInfoFromRGBA(null, 256, 256).clipped, false);
  });

  it("健康的 idle/walk 行不产生警告", () => {
    const mk = (n, h, w = 160) => Array.from({ length: n }, () => ({ contentH: h, contentW: w, area: h * w, clipped: false }));
    const frames = { idle: mk(6, 198), walk: mk(8, 190), dash: mk(16, 190), walkLeft: mk(8, 190) };
    const report = q.assessFrameQuality(frames, (f) => f);
    assert.equal(report.ok, true);
    assert.deepEqual(report.warnings, []);
    assert.equal(report.metrics.walk.total, 8);
  });

  it("Fleta 型素材会报裁切、帧间尺寸差与 idle/walk 身高差", () => {
    const heights = [90, 99, 125, 126, 120, 122, 98, 112];
    const mk = (hs, clip = () => false) => hs.map((h, i) => ({
      contentH: h, contentW: 155, area: h * 155, clipped: clip(i),
    }));
    const frames = {
      idle: mk([184, 184, 165, 184, 184, 184]),
      walk: mk(heights, (i) => i < 7),
      dash: mk([...heights, ...heights], (i) => i % 8 < 7),
      walkLeft: mk(heights, (i) => i < 7),
    };
    const report = q.assessFrameQuality(frames, (f) => f);
    assert.equal(report.ok, false);
    const codes = report.warnings.map((w) => w.code);
    assert.ok(codes.includes("clip"));
    assert.ok(codes.includes("scale"));
    assert.ok(codes.includes("idle-walk-scale"));
    assert.match(q.formatQualityWarnings(report), /裁切|忽大忽小/);
  });

  it("capricorn 型 60 帧素材的 1.23 高度差与 1.27 idle/walk 比不误报", () => {
    const mk = (n, h0, h1) => Array.from({ length: n }, (_, i) => ({
      contentH: h0 + (h1 - h0) * (i / Math.max(1, n - 1)),
      contentW: 150, area: 20000, clipped: false,
    }));
    const frames = {
      idle: mk(57, 190, 198),
      walk: mk(60, 140, 170),
      dash: mk(31, 140, 170),
    };
    const report = q.assessFrameQuality(frames, (f) => f);
    assert.equal(report.ok, true, JSON.stringify(report.warnings));
  });

  it("统计脚/腿最大跨度供外部宠物步态校准使用", () => {
    const mk = (span) => ({ contentH: 190, contentW: 150, area: 20000, clipped: false, lowerSpan: span });
    const frames = { idle: [mk(80)], walk: [mk(60), mk(150), mk(90)], dash: [mk(150)], walkLeft: [mk(150)] };
    const report = q.assessFrameQuality(frames, (f) => f);
    assert.equal(report.metrics.walk.maxLowerSpan, 150);
  });

  it("外部宠物按脚/腿跨度校准步幅与速度，只对 autoStride 生效", () => {
    const config = {
      behaviors: { swim: { autoStride: true, minFps: 16 } },
      animations: {
        walk: { fps: 8, moveSpeed: 48 },
        dash: { fps: 16, moveSpeed: 210 },
      },
    };
    const quality = {
      metrics: {
        walk: { total: 8, maxLowerSpan: 160 },
        dash: { total: 16 },
      },
    };
    const gait = q.calibrateExternalGait(config, quality, 160);
    // 160 canvas px → 窗口 100 px → 8 帧循环步幅 160 px
    assert.equal(gait.strideLoop, 160);
    assert.equal(gait.displaySpan, 100);
    assert.equal(gait.walkMoveSpeed, 113.68);
    assert.deepEqual(config.animations.walk.swim, { stridePx: 40, strokesPerLoop: 4 });
    assert.equal(config.behaviors.swim.minFps, 4);
    // 16 帧 dash = 两个 8 帧循环；峰值与帧率由步幅与节奏决定
    assert.equal(config.animations.dash.fps, 12);
    assert.equal(config.animations.dash.moveSpeed, 288);
    assert.deepEqual(config.animations.dash.swim, { stridePx: 80, strokesPerLoop: 4 });

    const plain = { behaviors: { swim: {} }, animations: { walk: { fps: 8, moveSpeed: 48 }, dash: { fps: 16, moveSpeed: 210 } } };
    assert.equal(q.calibrateExternalGait(plain, quality, 160), null);
    assert.equal(plain.animations.walk.moveSpeed, 48);
    assert.equal(plain.animations.walk.swim, undefined);
  });
});
