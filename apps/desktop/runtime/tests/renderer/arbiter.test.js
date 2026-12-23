"use strict";
// 动作预算：一 tick 最多一个 + 每小时上限 + explicit 豁免。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
// vendor 产物由 packages/pet-arbiter 的 TS 真源构建，测的是实际装船的那份。
const a = require("../../dist/vendor/renderer/pet-arbiter.js");

const T = 1000000;
const base = { explicit: false, tick: 7, last: null, hourLog: [], now: T, maxPerHour: 3 };

describe("arbiter.admit", () => {
  it("allows the first action of a tick", () => {
    assert.equal(a.admit(base).ok, true);
  });

  it("refuses a second non-explicit action in the same tick", () => {
    const r = a.admit({ ...base, last: { tick: 7 } });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "tick-arbitration");
  });

  it("a new tick clears the slot", () => {
    assert.equal(a.admit({ ...base, last: { tick: 6 } }).ok, true);
  });

  it("explicit intents ignore both tick and hourly limits", () => {
    assert.equal(a.admit({ ...base, explicit: true, last: { tick: 7 } }).ok, true);
    const full = [T - 10, T - 20, T - 30];
    assert.equal(a.admit({ ...base, hourLog: full }).ok, false);
    assert.equal(a.admit({ ...base, explicit: true, hourLog: full }).ok, true);
  });

  it("enforces the hourly cap and drops stale entries", () => {
    const full = [T - 10, T - 20, T - 30];
    const denied = a.admit({ ...base, hourLog: full });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "hourly-cap");
    // 三条都在窗口内 → 拒；把一条挪到一小时外 → 放行，且返回的窗口只剩两条
    const stale = [T - 10, T - 20, T - a.HOUR_MS - 1];
    const ok = a.admit({ ...base, hourLog: stale });
    assert.equal(ok.ok, true);
    assert.equal(ok.hourLog.length, 2);
  });

  it("falls back to the default cap when the override is nonsense", () => {
    // 默认上限 120：129 条要被拒，119 条放行
    const over = new Array(a.DEFAULT_MAX_PER_HOUR + 9).fill(0).map((_, i) => T - i * 100);
    const under = over.slice(0, a.DEFAULT_MAX_PER_HOUR - 1);
    assert.equal(a.admit({ ...base, hourLog: over, maxPerHour: NaN }).ok, false);
    assert.equal(a.admit({ ...base, hourLog: over, maxPerHour: 0 }).ok, false);
    assert.equal(a.admit({ ...base, hourLog: under, maxPerHour: undefined }).ok, true);
  });
});

describe("arbiter.noteAction", () => {
  it("only records real actions and keeps the window clean", () => {
    const log = a.noteAction([T - 10], T);
    assert.deepEqual(log, [T - 10, T]);
    const pruned = a.noteAction([T - a.HOUR_MS - 1], T);
    assert.deepEqual(pruned, [T]);
  });
});

describe("arbiter 来源优先级（排队时用）", () => {
  it("reply/task 最高，self 最低", () => {
    assert.ok(a.rankOf({ source: "assistant", kind: "reply" }) > a.rankOf({ source: "assistant", kind: "nudge" }));
    assert.ok(a.rankOf({ source: "assistant", kind: "nudge" }) > a.rankOf({ source: "weather", kind: "react_weather" }));
    assert.ok(a.rankOf({ source: "weather", kind: "react_weather" }) > a.rankOf({ source: "self", kind: "play" }));
  });

  it("同分保留先到的（稳定），高分才顶掉", () => {
    assert.equal(a.shouldReplace(null, { source: "self" }), true);
    assert.equal(a.shouldReplace({ source: "self" }, { source: "self" }), false);
    assert.equal(a.shouldReplace({ source: "self" }, { source: "assistant" }), true);
    assert.equal(a.shouldReplace({ source: "assistant" }, { source: "self" }), false);
  });
});
