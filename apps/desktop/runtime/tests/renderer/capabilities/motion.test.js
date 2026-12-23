"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const m = require("../../../src/renderer/capabilities/motion.js");

describe("motion.pulse", () => {
  it("keeps the mean at 1 across a full stroke", () => {
    let sum = 0;
    const N = 2000;
    for (let i = 0; i < N; i++) sum += m.pulse((i / N) * m.TAU * 64, { pulsePhase: 4.66, pulse: 0.2 });
    assert.ok(Math.abs(sum / N - 1) < 0.03, `mean=${sum / N}`);
  });

  it("scales only by moodPulse", () => {
    const theta = 1.2;
    const base = m.pulse(theta, { pulse: 0.2, moodPulse: 1 });
    const hot = m.pulse(theta, { pulse: 0.2, moodPulse: 1.3 });
    assert.ok(Math.abs((hot - 1) - (base - 1) * 1.3) < 1e-9);
  });
});

describe("motion.cruise", () => {
  it("matches moveSpeed * speedScale * mood", () => {
    assert.equal(m.cruise({ moveSpeed: 48, speedScale: 1.9, moodSpeed: 1 }), 48 * 1.9);
    assert.equal(m.cruise({ moveSpeed: 48, speedScale: 1.9, moodSpeed: 0.5 }), 48 * 1.9 * 0.5);
  });
});

describe("motion.rate", () => {
  it("returns 1 when the spec has no phase", () => {
    assert.equal(m.rate({ phase: null, mv: 100, base: 50 }), 1);
  });
  it("clamps the speed ratio to 1.3", () => {
    const slow = m.rate({ phase: { min: 0.5, max: 1.5 }, mv: 0, base: 100 });
    const fast = m.rate({ phase: { min: 0.5, max: 1.5 }, mv: 1000, base: 100 });
    assert.equal(slow, 0.5);
    assert.ok(Math.abs(fast - 1.8) < 1e-9);
  });
});

describe("motion.advance", () => {
  it("does not advance on zero distance", () => {
    const s = { theta: 1, phase: 2, moved: 3 };
    const r = m.advance(s, 0, { stridePx: 112, framesPerStroke: 5, n: 60 });
    assert.deepEqual(r, { theta: 1, phase: 2, moved: 3 });
    assert.deepEqual(s, { theta: 1, phase: 2, moved: 3 }, "input must not be mutated");
  });

  it("advances theta and phase by real distance", () => {
    const r = m.advance({ theta: 0, phase: 0, moved: 0 }, 112, { stridePx: 112, framesPerStroke: 5 });
    assert.ok(Math.abs(r.theta - m.TAU) < 1e-9);
    assert.ok(Math.abs(r.phase - 5) < 1e-9);
    assert.equal(r.moved, 112);
  });

  it("wraps looping phase to avoid float drift", () => {
    const r = m.advance({ theta: 0, phase: 60000, moved: 0 }, 112, { stridePx: 112, framesPerStroke: 5, loop: true, n: 60 });
    assert.ok(r.phase <= 60, `phase=${r.phase}`);
  });
});

describe("motion.dashEnvelope", () => {
  // 事故：包络 k 一律从 0 起，每段冲刺开头速度先掉到 0 再爬升，
  // 实测入口从巡航 91px/s 掉到个位数——画面上是「冲出去之前先钉住一下」。
  it("keeps the entry speed on the first frame (no stall)", () => {
    const entry = 0.43;                          // 91px/s 巡航 ≈ 210px/s 冲刺的 43%
    const first = m.dashEnvelope({ p: 0, up: 0.22, down: 0.32, endRatio: 0.45, k0: entry });
    assert.ok(first >= entry * 0.9, `first=${first} entry=${entry}`);
    // 逐帧看：入口 100ms 内的最低值不能显著低于入口速度
    let min = 1;
    for (let i = 0; i <= 10; i++) {
      min = Math.min(min, m.dashEnvelope({ p: i / 100, up: 0.22, down: 0.32, endRatio: 0.45, k0: entry }));
    }
    assert.ok(min >= entry * 0.85, `min=${min}`);
  });

  it("k0=0 is the old broken formula: first frame is a dead stop", () => {
    const first = m.dashEnvelope({ p: 0, up: 0.22, down: 0.32, k0: 0 });
    assert.equal(first, 0);
  });

  it("still reaches full speed mid-envelope and settles at endRatio", () => {
    const mid = m.dashEnvelope({ p: 0.5, up: 0.22, down: 0.32, endRatio: 0.45, k0: 0.43 });
    assert.equal(mid, 1);
    // 收尾比例整体过一遍 smoothstep，落点约 0.425（旧实现同样如此，不是这次引入的偏差）
    const end = m.dashEnvelope({ p: 1, up: 0.22, down: 0.32, endRatio: 0.45, k0: 0.43 });
    assert.ok(end < 1 && end > 0.9 * 0.45, `end=${end}`);
  });

  it("stepDash 的 k0 来自 DASH.v0（结构守门：不许退回从 0 起步）", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const src = fs.readFileSync(
      path.join(__dirname, "../../../src/renderer/runtime/behavior.js"), "utf8");
    assert.match(src, /state\.DASH\.v0 = clamp\(state\.MOT\.v/,
      "进冲刺时没有记录入口速度");
    assert.match(src, /k0: state\.DASH\.v0/, "包络没有接入口速度");
  });
});
