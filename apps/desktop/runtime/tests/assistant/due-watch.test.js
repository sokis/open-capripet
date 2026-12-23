"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { splitDueByBoot, shouldHoldDue } = require("../../src/assistant/host.js");

// 12-03 复核：停机期间到期的任务不能重启后集中补发；quiet/对话中不能吞掉提醒。
describe("任务到期策略", () => {
  it("bootAt 前 60s 内算 misfire，仍提醒；更早的标记为跳过", () => {
    const bootAt = 1_000_000;
    const due = [
      { id: "old", dueAt: bootAt - 61_000 },
      { id: "edge", dueAt: bootAt - 60_000 },
      { id: "fresh", dueAt: bootAt + 1 },
    ];
    const { fresh, stale } = splitDueByBoot(due, bootAt);
    assert.deepEqual(fresh.map((t) => t.id), ["edge", "fresh"]);
    assert.deepEqual(stale.map((t) => t.id), ["old"]);
  });

  it("quiet 与听/想期间保持未通知，open/closed 才放行", () => {
    assert.equal(shouldHoldDue({ quiet: true, chatBeat: null }), true);
    for (const beat of ["sent", "listening", "thinking"]) {
      assert.equal(shouldHoldDue({ quiet: false, chatBeat: beat }), true);
    }
    for (const beat of [null, "open", "closed"]) {
      assert.equal(shouldHoldDue({ quiet: false, chatBeat: beat }), false);
    }
  });
});
