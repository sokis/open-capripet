"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const url = pathToFileURL(
  path.join(__dirname, "../../src/renderer/runtime/drive-model.js"),
).href;

const P = {
  patience: { baseCost: 0.1, repeatCost: 0.1, repeatWindowMs: 5000, refillPerSec: 0.5, quietMs: 1000, withdrawAt: 0.4 },
  overstim: { windowMs: 1000, hits: 4, minHits: 2, annoyedMs: 1000, maxAnnoyedMs: 3000 },
  boredom: {
    riseAfterMs: 500, risePerSec: 0.5, chatterAt: 0.6, chatterGapMs: 1000,
    approachAt: 0.8, approachCooldownMs: 2000, approachRushGraceMs: 300, approachWalkPx: 80,
    microScale: 0.5, chainScale: 0.5, dropOnInteract: 0.5, postChatQuietMs: 800,
  },
};
const base = (over = {}) => ({
  patience: 1, boredom: 0, hits: [], annoyedUntil: 0, refused: 0,
  lastInteractAt: 0, lastChatterAt: 0, lastApproachAt: 0,
  approachActive: false, approachLegEndedAt: 0, postChatUntil: 0,
  lastCost: 0, repeat: Object.create(null), ...over,
});

describe("drive-model", () => {
  it("同一交互重复扣更多耐心", async () => {
    const m = await import(url);
    let d = base();
    d = m.applyInteraction(P, d, "click", 1000);
    assert.equal(d.lastCost, 0.1);
    d = m.applyInteraction(P, d, "click", 2000);
    assert.equal(d.lastCost, 0.2);
    d = m.applyInteraction(P, d, "click", 9000);
    assert.equal(d.lastCost, 0.1); // 超过 repeatWindowMs 重新计数
  });

  it("安静后回充且封顶 1", async () => {
    const m = await import(url);
    const d = m.stepDrives(P, base({ patience: 0.2, lastInteractAt: 0 }), 5000, 1000, {});
    assert.equal(d.patience, 0.7);
    const full = m.stepDrives(P, base({ patience: 0.9, lastInteractAt: 0 }), 5000, 5000, {});
    assert.equal(full.patience, 1);
  });

  it("无聊在冷静期后才涨，对话中不涨，交互后回落", async () => {
    const m = await import(url);
    const early = m.stepDrives(P, base({ lastInteractAt: 0 }), 300, 1000, {});
    assert.equal(early.boredom, 0);
    const late = m.stepDrives(P, base({ lastInteractAt: 0 }), 2000, 1000, {});
    assert.ok(late.boredom > 0);
    const chat = m.stepDrives(P, base({ lastInteractAt: 0 }), 2000, 1000, { chatBeat: "open" });
    assert.equal(chat.boredom, 0);
    const after = m.applyInteraction(P, base({ boredom: 0.8 }), "click", 2000);
    assert.equal(after.boredom, 0.4);
  });

  it("阈值与烦躁时长随耐心插值", async () => {
    const m = await import(url);
    assert.deepEqual(m.effectiveOverstim(P, 1), { hitThreshold: 4, annoyedDuration: 1000 });
    assert.deepEqual(m.effectiveOverstim(P, 0), { hitThreshold: 2, annoyedDuration: 3000 });
  });

  it("命中计数与拒绝", async () => {
    const m = await import(url);
    let d = base({ patience: 0 });
    const a = m.noteHit(P, d, 1000); d = a.drives;
    assert.equal(a.refused, false);
    const b = m.noteHit(P, d, 1100);
    assert.equal(b.refused, true);
    assert.equal(b.drives.refused, 1);
    assert.ok(b.drives.annoyedUntil > 1100);
    const c = m.noteHit(P, b.drives, 1200);
    assert.equal(c.refused, true);
    assert.equal(c.drives.refused, 2);
  });

  it("开口准入：首句跳过 gap，solitude 需无聊阈值", async () => {
    const m = await import(url);
    const d = base({ boredom: 0.7 });
    assert.equal(m.admitAutonomousSpeak(P, d, 100, { kind: "solitude" }), true);
    assert.equal(m.admitAutonomousSpeak(P, { ...d, lastChatterAt: 100 }, 200, { kind: "aware" }), false);
    assert.equal(m.admitAutonomousSpeak(P, { ...d, lastChatterAt: 100 }, 1200, { kind: "aware" }), true);
    assert.equal(m.admitAutonomousSpeak(P, { ...d, boredom: 0.1 }, 100, { kind: "solitude" }), false);
    assert.equal(m.admitAutonomousSpeak(P, d, 100, { kind: "aware", chatBeat: "open" }), false);
    assert.equal(m.admitAutonomousSpeak(P, d, 100, { kind: "aware", quiet: true }), false);
    assert.equal(m.admitAutonomousSpeak(P, { ...d, postChatUntil: 500 }, 100, { kind: "aware" }), false);
  });

  it("靠近判定含 withdrawn 与 postChat，rush 抑制只认腿和宽限", async () => {
    const m = await import(url);
    const wants = m.boredomWants(P, base({ boredom: 0.9, patience: 1 }), 10000);
    assert.equal(wants.approach, true);
    const withdrawn = m.boredomWants(P, base({ boredom: 0.9, patience: 0.1 }), 10000);
    assert.equal(withdrawn.approach, false);
    assert.equal(m.shouldSuppressRush(P, base({ approachActive: true }), 1000), true);
    assert.equal(m.shouldSuppressRush(P, base({ approachLegEndedAt: 1000 }), 1200), true);
    assert.equal(m.shouldSuppressRush(P, base({ approachLegEndedAt: 1000 }), 1500), false);
    assert.equal(m.shouldSuppressRush(P, base({ approachLegEndedAt: 0 }), 1500), false);
  });

  it("无聊越高间隔越短", async () => {
    const m = await import(url);
    assert.equal(m.microIntervalFactor(0, P), 1);
    assert.equal(m.microIntervalFactor(1, P), 0.5);
    assert.equal(m.chainIntervalFactor(1, P), 0.5);
  });


  it("中断靠近不进入宽限，到达才写宽限", async () => {
    const m = await import(url);
    const started = { ...base({ approachActive: true, approachLegEndedAt: 0 }) };
    const interrupted = m.interruptApproach(started);
    assert.equal(interrupted.approachActive, false);
    assert.equal(interrupted.approachLegEndedAt, 0);
    assert.equal(m.shouldSuppressRush(P, interrupted, 1000), false);
    const arrived = m.arriveApproach(started, 1000);
    assert.equal(arrived.approachActive, false);
    assert.equal(arrived.approachLegEndedAt, 1000);
    assert.equal(m.shouldSuppressRush(P, arrived, 1200), true);
    assert.equal(m.shouldSuppressRush(P, arrived, 1400), false);
  });

  it("无光标只张望，有光标才按距离走路", async () => {
    const m = await import(url);
    const look = (over) => m.chooseApproachGait({
      hasCursor: false, dist: 999, walkPx: 80, roamEnabled: true, hasWork: true, ...over,
    });
    assert.equal(look(), "look");
    assert.equal(look({ hasCursor: true, dist: 40 }), "look");
    assert.equal(look({ hasCursor: true, dist: 81 }), "walk");
    assert.equal(look({ hasCursor: true, dist: 200, roamEnabled: false }), "look");
    assert.equal(look({ hasCursor: true, dist: 200, hasWork: false }), "look");
  });
});
