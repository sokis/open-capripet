"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// 真源已抽到 packages/pet-action-catalog，测的是实际装船的 vendor 产物。
const catalogUrl = pathToFileURL(
  path.join(__dirname, "../../dist/vendor/renderer/pet-action-catalog.js"),
).href;

const ANIM = {
  idle: { priority: 0 },
  cheer: { priority: 3 },
  greet: { priority: 7 },
  drag: { priority: 8 },
};

const ACTIONS = [
  { id: "cheer", label: "欢呼", states: ["cheer"], cooldownMs: 1000, lines: { cheer: ["呀"] } },
  { id: "hold", label: "握住", states: ["greet"], interruptible: false, priority: 7 },
  { id: "nudge", label: "轻碰", states: ["cheer"], priority: 3 },
  { id: "lift", label: "拎起", states: ["drag"], priority: 8 },
];

describe("findAction / decidePlayAction", () => {
  it("未知 id 被拒，且不得回退", async () => {
    const { findAction, decidePlayAction } = await import(catalogUrl);
    assert.equal(findAction(ACTIONS, "nope"), null);
    const r = decidePlayAction({
      actions: ACTIONS, id: "nope", now: 0, lastPlayedAt: 0,
      currentState: "idle", currentAction: null, animations: ANIM,
    });
    assert.deepEqual(r, { ok: false, reason: "unknown" });
  });

  it("冷却中被拒", async () => {
    const { decidePlayAction } = await import(catalogUrl);
    const r = decidePlayAction({
      actions: ACTIONS, id: "cheer", now: 1500, lastPlayedAt: 1000,
      currentState: "idle", currentAction: null, animations: ANIM,
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "cooldown");
  });

  it("不可打断时被拒；更高优先仍可打断", async () => {
    const { decidePlayAction } = await import(catalogUrl);
    const currentAction = ACTIONS.find((a) => a.id === "hold");
    const busy = decidePlayAction({
      actions: ACTIONS, id: "nudge", now: 0, lastPlayedAt: 0,
      currentState: "greet", currentAction, animations: ANIM,
    });
    assert.equal(busy.ok, false);
    assert.equal(busy.reason, "busy");

    const higher = decidePlayAction({
      actions: ACTIONS, id: "lift", now: 0, lastPlayedAt: 0,
      currentState: "greet", currentAction, animations: ANIM,
    });
    assert.equal(higher.ok, true);
    assert.equal(higher.state, "drag");
  });

  it("冷却过了且可打断时允许播放", async () => {
    const { decidePlayAction } = await import(catalogUrl);
    const r = decidePlayAction({
      actions: ACTIONS, id: "cheer", now: 2500, lastPlayedAt: 1000,
      currentState: "idle", currentAction: null, animations: ANIM,
    });
    assert.equal(r.ok, true);
    assert.equal(r.state, "cheer");
    assert.equal(r.action.id, "cheer");
  });

  it("多状态动作按 cycle 轮转，结果可复现", async () => {
    const { decidePlayAction } = await import(catalogUrl);
    const actions = [{ id: "look", label: "东张西望", states: ["look_left", "look_right"] }];
    const anim = { idle: { priority: 0 }, look_left: { priority: 1 }, look_right: { priority: 1 } };
    const pick = (cycle) => decidePlayAction({
      actions, id: "look", now: 0, lastPlayedAt: 0,
      currentState: "idle", currentAction: null, animations: anim, cycle,
    }).state;
    assert.equal(pick(0), "look_left");
    assert.equal(pick(1), "look_right");
    assert.equal(pick(2), "look_left");
  });

  it("ignoreBusy 允许预览序列越过优先级，但仍拒绝未知动作", async () => {
    const { decidePlayAction } = await import(catalogUrl);
    const currentAction = ACTIONS.find((a) => a.id === "lift"); // drag priority 8
    const blocked = decidePlayAction({
      actions: ACTIONS, id: "nudge", now: 0, lastPlayedAt: 0,
      currentState: "drag", currentAction, animations: ANIM,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "busy");

    const forced = decidePlayAction({
      actions: ACTIONS, id: "nudge", now: 0, lastPlayedAt: 0,
      currentState: "drag", currentAction, animations: ANIM, ignoreBusy: true,
    });
    assert.equal(forced.ok, true);
    assert.equal(forced.state, "cheer");

    const unknown = decidePlayAction({
      actions: ACTIONS, id: "nope", now: 0, lastPlayedAt: 0,
      currentState: "drag", currentAction, animations: ANIM, ignoreBusy: true,
    });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.reason, "unknown");
  });

  it("ignoreBusy 不会绕过冷却", async () => {
    const { decidePlayAction } = await import(catalogUrl);
    const r = decidePlayAction({
      actions: ACTIONS, id: "cheer", now: 1500, lastPlayedAt: 1000,
      currentState: "drag", currentAction: ACTIONS.find((a) => a.id === "lift"),
      animations: ANIM, ignoreBusy: true,
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "cooldown");
  });

  it("循环动作播完一轮回 idle；非循环/常驻循环态不排队", async () => {
    const { actionAutoReturn, ACTION_END_PAD_MS } = await import(catalogUrl);
    const surf = { id: "surf", states: ["surf"] };
    const animations = { surf: { loop: true, fps: 14, frames: 28 }, weather: { loop: true, fps: 14 } };
    // 14fps / 28帧 = 2000ms，再加收尾垫。
    assert.deepEqual(actionAutoReturn({ action: surf, state: "surf", animations }), {
      next: "idle", delayMs: 2000 + ACTION_END_PAD_MS,
    });
    // 剧情给了 holdMs：按台词时长收尾，别让动作提前掉回 idle。
    assert.equal(actionAutoReturn({ action: surf, state: "surf", animations, holdMs: 3200 }).delayMs,
      3200 + ACTION_END_PAD_MS);
    // 没有 frames 时按 32 帧估算；配置了 next 就回 next。
    const weather = { id: "weather", states: ["weather"] };
    assert.deepEqual(actionAutoReturn({ action: weather, state: "weather", animations: {
      weather: { loop: true, fps: 14, next: "sleep" },
    } }), { next: "sleep", delayMs: Math.round(32 / 14 * 1000) + ACTION_END_PAD_MS });
    // 非循环动作交给 frame.js 的 spec.next；常驻循环态不是动作。
    assert.equal(actionAutoReturn({ action: surf, state: "surf", animations: { surf: { loop: false } } }), null);
    assert.equal(actionAutoReturn({ action: { id: "idle" }, state: "idle", animations: { idle: { loop: true } } }), null);
    assert.equal(actionAutoReturn({}), null);
  });

  it("目录 priority 优先于动画 priority（同一标尺）", async () => {
    const { canPlayOver } = await import(catalogUrl);
    // 动作声明 priority 2，动画 greet 是 7：用目录值判定，2 级动作可被 cheer(3) 打断。
    const currentAction = { id: "hold", states: ["greet"], priority: 2, interruptible: false };
    const anim = { greet: { priority: 7 }, cheer: { priority: 3 }, drag: { priority: 1 } };
    assert.equal(canPlayOver({
      currentState: "greet", currentAction, nextState: "cheer", nextAction: null, animations: anim,
    }), true);
    assert.equal(canPlayOver({
      currentState: "greet", currentAction, nextState: "drag", nextAction: null, animations: anim,
    }), false);
  });

  it("非默认语言优先用 persona 台词，避免动作目录中文覆盖", async () => {
    const { actionLinesFor } = await import(catalogUrl);
    const action = { id: "surf", states: ["surf"], lines: { surf: ["中文"] } };
    assert.deepEqual(actionLinesFor(action, "surf", {}, "zh", "zh"), ["中文"]);
    assert.deepEqual(actionLinesFor(action, "surf", { surf: ["English"] }, "en", "zh"), ["English"]);
    assert.deepEqual(actionLinesFor(action, "surf", {}, "en", "zh"), ["中文"]);
  });
});
