"use strict";
// 记忆体感层：证「亲近度怎么涨、怎么退、什么时候算够暖」。
// 真实链路（聊天/拖拽 → 更愿意靠近）归 --gate-memory。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const m = require("../../dist/vendor/renderer/pet-roam.js");

describe("memory.warmUp", () => {
  it("bumps by kind and clamps at 1", () => {
    assert.ok(Math.abs(m.warmUp(0, "chat") - m.WARM_BUMP.chat) < 1e-9);
    assert.ok(Math.abs(m.warmUp(0, "drag") - m.WARM_BUMP.drag) < 1e-9);
    assert.ok(Math.abs(m.warmUp(0.9, "drag") - 1) < 1e-9);
    assert.equal(m.warmUp(0.5, "unknown"), 0.5);
  });

  it("drag warms more than chat, chat more than a click", () => {
    assert.ok(m.WARM_BUMP.drag > m.WARM_BUMP.chat);
    assert.ok(m.WARM_BUMP.chat > m.WARM_BUMP.click);
  });
});

describe("memory.stepWarmth", () => {
  it("decays with time but never below 0", () => {
    const a = m.stepWarmth(1, 1000);
    assert.ok(a < 1 && a > 0.99);
    assert.equal(m.stepWarmth(0, 10000), 0);
    // dt 夹紧：后台回来一次巨大 dt 不许把亲近度打成负数
    assert.equal(m.stepWarmth(0.1, 10 * 60 * 1000), 0.1 - m.WARMTH_DECAY_PER_SEC * 5);
  });

  it("takes minutes, not seconds, to forget", () => {
    // 「短时间内反应不同」：至少还要 2 分钟才掉到门槛以下
    const after2min = m.stepWarmth(0.6, 120 * 1000);
    assert.ok(after2min >= m.WARM_APPROACH_AT, `2min=${after2min}`);
  });
});

describe("memory.warmWantsApproach", () => {
  it("needs the threshold, not any warmth", () => {
    assert.equal(m.warmWantsApproach(m.WARM_APPROACH_AT - 0.01), false);
    assert.equal(m.warmWantsApproach(m.WARM_APPROACH_AT), true);
    assert.equal(m.warmWantsApproach(1), true);
  });

  it("two chat turns are enough, one is not", () => {
    const one = m.warmUp(0, "chat");
    const two = m.warmUp(one, "chat");
    assert.equal(m.warmWantsApproach(one), false);
    assert.equal(m.warmWantsApproach(two), true);
  });
});
