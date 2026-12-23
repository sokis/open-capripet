"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const g = require("../../dist/vendor/renderer/pet-roam.js");

describe("16 方向注视 gaze", () => {
  it("方向角 0°=正上、顺时针（屏幕坐标 dx 右为正、dy 下为正）", () => {
    assert.equal(g.gazeAngle(0, -1), 0);
    assert.equal(g.gazeAngle(1, 0), 90);
    assert.equal(g.gazeAngle(0, 1), 180);
    assert.equal(g.gazeAngle(-1, 0), 270);
    assert.ok(Math.abs(g.gazeAngle(1, -1) - 45) < 1e-9);
    assert.ok(Math.abs(g.gazeAngle(-1, -1) - 315) < 1e-9);
    assert.ok(Math.abs(g.gazeAngle(-1, 1) - 225) < 1e-9);
    assert.ok(Math.abs(g.gazeAngle(1, 1) - 135) < 1e-9);
  });

  it("零向量与非法输入返回 null（调用方退回普通 idle 帧）", () => {
    assert.equal(g.gazeAngle(0, 0), null);
    assert.equal(g.gazeAngle(Number.NaN, 1), null);
    assert.equal(g.gazeAngle(1, Number.POSITIVE_INFINITY), null);
  });

  it("角度表正好是契约里的 16 档（0°..337.5°，每档 22.5°）", () => {
    assert.equal(g.LOOK_ANGLES.length, 16);
    g.LOOK_ANGLES.forEach((angle, i) => assert.equal(angle, i * 22.5));
  });

  it("每个标准方向都命中自己那一档", () => {
    for (let i = 0; i < g.LOOK_ANGLES.length; i++) {
      const rad = g.LOOK_ANGLES[i] * Math.PI / 180;
      const dx = Math.sin(rad);
      const dy = -Math.cos(rad);
      const angle = g.gazeAngle(dx, dy);
      assert.equal(g.nearestAngleIndex(g.LOOK_ANGLES, angle), i, `角度 ${g.LOOK_ANGLES[i]}° 应命中第 ${i} 档`);
    }
  });

  it("边界按最近邻取整，等距时确定性保留靠前角度", () => {
    assert.equal(g.nearestAngleIndex(g.LOOK_ANGLES, 11.24), 0);
    assert.equal(g.nearestAngleIndex(g.LOOK_ANGLES, 11.26), 1);
    assert.equal(g.nearestAngleIndex(g.LOOK_ANGLES, 348.7), 15);
    assert.equal(g.nearestAngleIndex(g.LOOK_ANGLES, 348.8), 0, "跨 0° 的回绕也按环形距离算");
    assert.equal(g.nearestAngleIndex(g.LOOK_ANGLES, 270), 12);
    assert.equal(g.nearestAngleIndex(g.LOOK_ANGLES, 90), 4);
    assert.equal(g.nearestAngleIndex([], 0), -1);
    assert.equal(g.nearestAngleIndex(g.LOOK_ANGLES, Number.NaN), -1);
  });

  it("pickLookIndex 支持 [{angle,img}]（运行时 provider.looks）与纯角度数组", () => {
    const looks = g.LOOK_ANGLES.map((angle, i) => ({ angle, img: `img${i}` }));
    assert.equal(g.pickLookIndex(looks, 0, -100), 0, "光标在正上方");
    assert.equal(g.pickLookIndex(looks, 100, 0), 4, "正右");
    assert.equal(g.pickLookIndex(looks, 0, 100), 8, "正下");
    assert.equal(g.pickLookIndex(looks, -100, 0), 12, "正左");
    assert.equal(g.pickLookIndex(looks, 100, -100), 2, "右上 45°");
    assert.equal(g.pickLookIndex(g.LOOK_ANGLES, -1, 0), 12);
    assert.equal(g.pickLookIndex([], 1, 0), -1);
    assert.equal(g.pickLookIndex(looks, 0, 0), -1, "光标在中心时无方向");
  });

  it("近距阈值是一个 0..1 之间的小正数", () => {
    assert.ok(g.GAZE_PROX_MIN > 0 && g.GAZE_PROX_MIN < 1);
    assert.equal(g.GAZE_PROX_MIN, 0.18);
  });
});
