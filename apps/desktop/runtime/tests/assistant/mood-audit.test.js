"use strict";
// 远程情绪审计：一次 poll 只该在面板「为什么这样」里留一条。
// 事故形态：moodBus.poll 内部已经 record 过一次，调用方又走 applyMoodInput 再 record 一次，
// 同一个来源看起来像「两次输入」，面板审计与门禁计数都会被骗。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AssistantService } = require("../../src/assistant/index.js");

function makeService() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-mood-audit-"));
  const svc = new AssistantService({
    userDataDir: dir,
    now: () => new Date("2026-12-08T10:00:00+08:00"),
  });
  // 假 provider：每 poll 一次返回一条确定性输入（真实 remote-ai 需要网络，门禁/单测不用它）
  svc.moodBus._providers.push({
    id: "fake-remote", kind: "remote", enabled: true,
    async poll() {
      return { mode: "delta", dv: 0.1, da: 0.05, weight: 1, confidence: 1, source: "fake-remote", reason: "test" };
    },
  });
  return { svc, dir };
}

describe("远程情绪审计", () => {
  it("poll 记一条，交给 applyMoodInput 时不再记第二条", async () => {
    const { svc, dir } = makeService();
    try {
      const before = svc.moodBus.inputs.length;
      const inputs = await svc.moodBus.poll({ scene: "work" }, Date.now());
      assert.equal(inputs.length, 1, "假 provider 应产出 1 条");
      const afterPoll = svc.moodBus.inputs.length;
      assert.equal(afterPoll - before, 1, "poll 自己只该记一条");
      // 走 tick 的同一条路
      const r = svc.applyMoodInput(inputs[0], { recorded: true });
      assert.equal(r.ok, true);
      assert.equal(svc.moodBus.inputs.length, afterPoll, "已记录过的输入不许再记一条");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("外部直接调 applyMoodInput（没标记 recorded）仍然要留一条", async () => {
    const { svc, dir } = makeService();
    try {
      const before = svc.moodBus.inputs.length;
      const r = svc.applyMoodInput({
        mode: "delta", dv: 0.1, da: 0, weight: 1, confidence: 1, source: "external",
      });
      assert.equal(r.ok, true);
      assert.equal(svc.moodBus.inputs.length, before + 1);
      assert.equal(svc.moodBus.inputs[svc.moodBus.inputs.length - 1].source, "external");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
