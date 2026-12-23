import { describe, it, expect } from "vitest";
import {
  findAction,
  findActionByState,
  decidePlayAction,
  actionAutoReturn,
  canPlayOver,
  actionLinesFor,
  actionPriority,
  isActionActive,
  ACTION_END_PAD_MS,
  type CatalogAction,
  type Animations,
} from "./action-catalog.js";

const ANIM: Animations = {
  idle: { priority: 0 },
  cheer: { priority: 3 },
  greet: { priority: 7 },
  drag: { priority: 8 },
};

const ACTIONS: CatalogAction[] = [
  { id: "cheer", label: "欢呼", states: ["cheer"], cooldownMs: 1000, lines: { cheer: ["呀"] } },
  { id: "hold", label: "握住", states: ["greet"], interruptible: false, priority: 7 },
  { id: "nudge", label: "轻碰", states: ["cheer"], priority: 3 },
  { id: "lift", label: "拎起", states: ["drag"], priority: 8 },
];

describe("findAction / decidePlayAction", () => {
  it("未知 id 被拒，且不得回退", () => {
    expect(findAction(ACTIONS, "nope")).toBeNull();
    const r = decidePlayAction({
      actions: ACTIONS, id: "nope", now: 0, lastPlayedAt: 0,
      currentState: "idle", currentAction: null, animations: ANIM,
    });
    expect(r).toEqual({ ok: false, reason: "unknown" });
  });

  it("冷却中被拒", () => {
    const r = decidePlayAction({
      actions: ACTIONS, id: "cheer", now: 1500, lastPlayedAt: 1000,
      currentState: "idle", currentAction: null, animations: ANIM,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("cooldown");
  });

  it("不可打断时被拒；更高优先仍可打断", () => {
    const currentAction = ACTIONS.find((a) => a.id === "hold");
    const busy = decidePlayAction({
      actions: ACTIONS, id: "nudge", now: 0, lastPlayedAt: 0,
      currentState: "greet", currentAction, animations: ANIM,
    });
    expect(busy.ok).toBe(false);
    if (!busy.ok) expect(busy.reason).toBe("busy");

    const higher = decidePlayAction({
      actions: ACTIONS, id: "lift", now: 0, lastPlayedAt: 0,
      currentState: "greet", currentAction, animations: ANIM,
    });
    expect(higher.ok).toBe(true);
    if (higher.ok) expect(higher.state).toBe("drag");
  });

  it("冷却过了且可打断时允许播放", () => {
    const r = decidePlayAction({
      actions: ACTIONS, id: "cheer", now: 2500, lastPlayedAt: 1000,
      currentState: "idle", currentAction: null, animations: ANIM,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state).toBe("cheer");
      expect(r.action.id).toBe("cheer");
    }
  });

  it("多状态动作按 cycle 轮转，结果可复现", () => {
    const actions: CatalogAction[] = [{ id: "look", label: "东张西望", states: ["look_left", "look_right"] }];
    const anim: Animations = { idle: { priority: 0 }, look_left: { priority: 1 }, look_right: { priority: 1 } };
    const pick = (cycle: number) => decidePlayAction({
      actions, id: "look", now: 0, lastPlayedAt: 0,
      currentState: "idle", currentAction: null, animations: anim, cycle,
    });
    expect(pick(0)).toMatchObject({ ok: true, state: "look_left" });
    expect(pick(1)).toMatchObject({ ok: true, state: "look_right" });
    expect(pick(2)).toMatchObject({ ok: true, state: "look_left" });
  });

  it("ignoreBusy 允许预览序列越过优先级，但仍拒绝未知动作", () => {
    const currentAction = ACTIONS.find((a) => a.id === "lift");
    const blocked = decidePlayAction({
      actions: ACTIONS, id: "nudge", now: 0, lastPlayedAt: 0,
      currentState: "drag", currentAction, animations: ANIM,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toBe("busy");

    const forced = decidePlayAction({
      actions: ACTIONS, id: "nudge", now: 0, lastPlayedAt: 0,
      currentState: "drag", currentAction, animations: ANIM, ignoreBusy: true,
    });
    expect(forced).toMatchObject({ ok: true, state: "cheer" });

    const unknown = decidePlayAction({
      actions: ACTIONS, id: "nope", now: 0, lastPlayedAt: 0,
      currentState: "drag", currentAction, animations: ANIM, ignoreBusy: true,
    });
    expect(unknown).toEqual({ ok: false, reason: "unknown" });
  });

  it("ignoreBusy 不会绕过冷却", () => {
    const r = decidePlayAction({
      actions: ACTIONS, id: "cheer", now: 1500, lastPlayedAt: 1000,
      currentState: "drag", currentAction: ACTIONS.find((a) => a.id === "lift"),
      animations: ANIM, ignoreBusy: true,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("cooldown");
  });
});

describe("actionAutoReturn", () => {
  it("循环动作播完一轮回 idle；非循环/常驻循环态不排队", () => {
    const surf: CatalogAction = { id: "surf", states: ["surf"] };
    const animations: Animations = { surf: { loop: true, fps: 14, frames: 28 }, weather: { loop: true, fps: 14 } };
    expect(actionAutoReturn({ action: surf, state: "surf", animations })).toEqual({
      next: "idle", delayMs: 2000 + ACTION_END_PAD_MS,
    });
    expect(actionAutoReturn({ action: surf, state: "surf", animations, holdMs: 3200 })?.delayMs).toBe(3200 + ACTION_END_PAD_MS);
    const weather: CatalogAction = { id: "weather", states: ["weather"] };
    expect(actionAutoReturn({ action: weather, state: "weather", animations: {
      weather: { loop: true, fps: 14, next: "sleep" },
    } })).toEqual({ next: "sleep", delayMs: Math.round(32 / 14 * 1000) + ACTION_END_PAD_MS });
    expect(actionAutoReturn({ action: surf, state: "surf", animations: { surf: { loop: false } } })).toBeNull();
    expect(actionAutoReturn({ action: { id: "idle" }, state: "idle", animations: { idle: { loop: true } } })).toBeNull();
    expect(actionAutoReturn({})).toBeNull();
  });
});

describe("canPlayOver", () => {
  it("目录 priority 优先于动画 priority（同一标尺）", () => {
    const currentAction: CatalogAction = { id: "hold", states: ["greet"], priority: 2, interruptible: false };
    const anim: Animations = { greet: { priority: 7 }, cheer: { priority: 3 }, drag: { priority: 1 } };
    expect(canPlayOver({
      currentState: "greet", currentAction, nextState: "cheer", nextAction: null, animations: anim,
    })).toBe(true);
    expect(canPlayOver({
      currentState: "greet", currentAction, nextState: "drag", nextAction: null, animations: anim,
    })).toBe(false);
  });
});

describe("actionLinesFor", () => {
  it("非默认语言优先用 persona 台词，避免动作目录中文覆盖", () => {
    const action: CatalogAction = { id: "surf", states: ["surf"], lines: { surf: ["中文"] } };
    expect(actionLinesFor(action, "surf", {}, "zh", "zh")).toEqual(["中文"]);
    expect(actionLinesFor(action, "surf", { surf: ["English"] }, "en", "zh")).toEqual(["English"]);
    expect(actionLinesFor(action, "surf", {}, "en", "zh")).toEqual(["中文"]);
  });
});

describe("其它纯查询", () => {
  it("findActionByState / actionPriority / isActionActive", () => {
    expect(findActionByState(ACTIONS, "greet")?.id).toBe("hold");
    expect(findActionByState(ACTIONS, "nope")).toBeNull();
    expect(actionPriority({ id: "x", priority: 2 }, "greet", ANIM)).toBe(2);
    expect(actionPriority({ id: "x" }, "greet", ANIM)).toBe(7);
    expect(isActionActive(ACTIONS[1], "greet")).toBe(true);
    expect(isActionActive(ACTIONS[1], "cheer")).toBe(false);
  });
});
