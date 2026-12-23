"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const a = require("../../src/bot/automation.js");

describe("F3 自动化事件内核：触发匹配与幂等", () => {
  it("事件触发器的场景/天气/冷却校验", () => {
    assert.deepEqual(a.normalizeEventTrigger({ kind: "scene", scene: "work" }), { ok: true, trigger: { kind: "scene", scene: "work", cooldownSec: 60 } });
    assert.equal(a.normalizeEventTrigger({ kind: "scene", scene: "no-such" }).error, "bad-trigger");
    assert.equal(a.normalizeEventTrigger({ kind: "weather", weather: "rain" }).ok, true);
    assert.equal(a.normalizeEventTrigger({ kind: "weather", weather: "hail" }).error, "bad-trigger");
    assert.equal(a.normalizeEventTrigger({ kind: "webhook" }).trigger.cooldownSec, 0);
    assert.equal(a.normalizeEventTrigger({ kind: "scene", scene: "work", cooldownSec: 3 }).trigger.cooldownSec, 3);
    assert.equal(a.normalizeEventTrigger({ kind: "scene", scene: "work", cooldownSec: -1 }).error, "bad-trigger");
    assert.equal(a.normalizeEventTrigger({ kind: "daily", time: "08:00" }), null);
  });

  it("事件匹配只认 kind + 对应条件", () => {
    assert.equal(a.matchEvent({ kind: "mail" }, { kind: "mail" }), true);
    assert.equal(a.matchEvent({ kind: "webhook" }, { kind: "mail" }), false);
    assert.equal(a.matchEvent({ kind: "scene", scene: "work" }, { kind: "scene", scene: "work" }), true);
    assert.equal(a.matchEvent({ kind: "scene", scene: "work" }, { kind: "scene", scene: "home" }), false);
    assert.equal(a.matchEvent({ kind: "weather", weather: "rain" }, { kind: "weather", weather: "rain" }), true);
    assert.equal(a.matchEvent({ kind: "task_due" }, { kind: "task_due" }), true);
  });

  it("同一事件只接收一次；TTL 过期后可再来；账本跨重启保存", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "automation-"));
    const file = path.join(dir, "automation.json");
    let now = 100000;
    const k = a.createAutomationKernel({ file, now: () => now, ttlMs: 1000 });
    assert.equal(k.accept({ kind: "webhook", id: "same", at: now }).accepted, true);
    assert.equal(k.accept({ kind: "webhook", id: "same", at: now + 1 }).duplicate, true);
    const k2 = a.createAutomationKernel({ file, now: () => now + 2, ttlMs: 1000 });
    assert.equal(k2.accept({ kind: "webhook", id: "same", at: now + 2 }).duplicate, true, "重启后仍记得已接收");
    now += 2000;
    const k3 = a.createAutomationKernel({ file, now: () => now, ttlMs: 1000 });
    assert.equal(k3.accept({ kind: "webhook", id: "same", at: now }).accepted, true, "TTL 过后可再来");
    assert.equal(k3.accept({ kind: "bad", id: "x" }).ok, false);
  });
});
