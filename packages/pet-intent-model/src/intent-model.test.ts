import { describe, it, expect } from "vitest";
import {
  weatherKey,
  contextNow,
  whenOk,
  cooldownReady,
  intentWeight,
  scoreAction,
  selectAction,
  applyFeedback,
  actionResult,
  selfMinBoredom,
  FEEDBACK_EFFECTS,
  type Action,
  type Mind,
  type Context,
} from "./intent-model.js";

const MIND: Mind = {
  mood: { valence: 0.2, arousal: 0.4 },
  patience: 0.8,
  boredom: 0.7,
  energy: 0.5,
};
const CTX: Context = { scene: "home", weather: { rain: false, snow: false, storm: false, wind: 12 }, chatPhase: "idle" };

describe("weatherKey：雪 > 雷暴 > 雨 > 风 > 晴", () => {
  it("按优先级择一", () => {
    expect(weatherKey(null)).toBe("clear");
    expect(weatherKey({ rain: true, wind: 5 })).toBe("rain");
    expect(weatherKey({ storm: true, rain: true })).toBe("storm");
    expect(weatherKey({ snow: true, storm: true })).toBe("snow");
    expect(weatherKey({ wind: 42 })).toBe("wind");
    expect(weatherKey({ wind: 12 })).toBe("clear");
  });
});

describe("contextNow 只产出 Context，不含 Mind 字段", () => {
  it("三个字段且缺省回 home/idle", () => {
    const c = contextNow({ scene: "work", weather: { rain: true } }, "listening");
    expect(Object.keys(c).sort()).toEqual(["chatPhase", "scene", "weather"]);
    expect(c.scene).toBe("work");
    expect(c.chatPhase).toBe("listening");
    expect(contextNow(null, null).chatPhase).toBe("idle");
  });
});

describe("whenOk：只认场景/天气/对话拍", () => {
  it("未知键不参与求值", () => {
    expect(whenOk({ scene: ["home"] }, CTX)).toBe(true);
    expect(whenOk({ scene: ["work"] }, CTX)).toBe(false);
    expect(whenOk({ weather: ["clear"] }, CTX)).toBe(true);
    expect(whenOk({ weather: ["storm"] }, CTX)).toBe(false);
    expect(whenOk({ chatPhase: ["idle"] }, CTX)).toBe(true);
    expect(whenOk({ chatPhase: ["listening"] }, CTX)).toBe(false);
    expect(whenOk({ boredom: [0, 1] } as never, CTX)).toBe(true);
  });
});

describe("intentWeight：无聊/低落/累 各抬对应意图", () => {
  it("权重随 Mind 变化", () => {
    expect(intentWeight("play", { ...MIND, boredom: 0.9 }, CTX)).toBeGreaterThan(intentWeight("play", { ...MIND, boredom: 0.1 }, CTX));
    expect(intentWeight("comfort", { ...MIND, mood: { valence: -0.8 } }, CTX)).toBeGreaterThan(intentWeight("comfort", { ...MIND, mood: { valence: 0.8 } }, CTX));
    expect(intentWeight("rest", { ...MIND, energy: 0.1 }, CTX)).toBeGreaterThan(intentWeight("rest", { ...MIND, energy: 0.9 }, CTX));
    expect(intentWeight("react_weather", MIND, CTX)).toBe(0);
    expect(intentWeight("react_weather", MIND, { ...CTX, weather: { storm: true } })).toBe(1);
  });
});

describe("scoreAction：非显式必须 autonomous；when/roleplay/预算/冷却都会挡", () => {
  it("综合准入", () => {
    const now = 100000;
    const base: Action = { id: "a", intents: ["play"], autonomous: true, weight: 0.8, when: { scene: ["home"] } };
    expect(scoreAction(base, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 0)).toBeGreaterThan(0);
    expect(scoreAction({ ...base, autonomous: false }, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 0)).toBe(0);
    expect(scoreAction({ ...base, when: { scene: ["work"] } }, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 0)).toBe(0);
    expect(scoreAction({ ...base, roleplay: true }, { source: "self", kind: "react_weather", explicit: false }, CTX, MIND, now, 0, 0)).toBe(0);
    expect(scoreAction({ ...base, maxPerHour: 1 }, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 2)).toBe(0);
    expect(scoreAction({ ...base, cooldownMs: 1000 }, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, now - 500, 0)).toBe(0);
  });
});

describe("selfMinBoredom：资料片门槛更低", () => {
  it("extension 动作 0.22，基础 0.45", () => {
    expect(selfMinBoredom({ id: "x" })).toBe(0.45);
    expect(selfMinBoredom({ id: "x", extension: true })).toBe(0.22);
  });
});

describe("selectAction：explicit 才能点播非 autonomous", () => {
  it("显式放行、非显式被拒、未知 hint", () => {
    const actions: Action[] = [{ id: "cheer", intents: ["celebrate"], autonomous: false }];
    const explicit = selectAction(actions, { source: "card", kind: "nudge", actionHint: "cheer", explicit: true }, CTX, MIND, 1000, {});
    expect(explicit.ok).toBe(true);
    const implicit = selectAction(actions, { source: "self", kind: "play", actionHint: "cheer", explicit: false }, CTX, MIND, 1000, {});
    expect(implicit.ok).toBe(false);
    if (!implicit.ok) expect(implicit.reason).toBe("not-autonomous");
    const unknown = selectAction(actions, { source: "card", kind: "nudge", actionHint: "nope", explicit: true }, CTX, MIND, 1000, {});
    if (!unknown.ok) expect(unknown.reason).toBe("unknown-action");
  });

  it("自主选择按 weight × intentWeight 取最高，同分按 id 稳定排序", () => {
    const actions: Action[] = [
      { id: "b", intents: ["play"], autonomous: true, weight: 0.5 },
      { id: "a", intents: ["play"], autonomous: true, weight: 0.5 },
      { id: "c", intents: ["play"], autonomous: true, weight: 0.9 },
    ];
    const r = selectAction(actions, { source: "self", kind: "play", explicit: false }, CTX, MIND, 1000, {});
    expect(r.ok).toBe(true);
    expect(r.ok && r.action.id).toBe("c");
    const tie = selectAction([actions[0]!, actions[1]!], { source: "self", kind: "play", explicit: false }, CTX, MIND, 1000, {});
    expect(tie.ok && tie.action.id).toBe("a");
  });
});

describe("applyFeedback：effect/strength 生效，refused/interrupted 不写", () => {
  it("按状态与 effect 应用并钳制", () => {
    const next = applyFeedback({ ...MIND, boredom: 0.5 }, { effect: "comfort", strength: 1 }, "acted");
    expect(next.boredom).toBeLessThan(0.5);
    expect(next.mood.valence).toBeGreaterThan(0.2);
    const refused = applyFeedback({ ...MIND, boredom: 0.5 }, { effect: "comfort", strength: 1 }, "refused");
    expect(refused.boredom).toBe(0.5);
    const clamped = applyFeedback({ ...MIND, boredom: 0.05 }, { effect: "novelty", strength: 1 }, "acted");
    expect(clamped.boredom).toBe(0);
    const unknown = applyFeedback(MIND, { effect: "fame" }, "acted");
    expect(unknown.boredom).toBe(MIND.boredom);
    expect(FEEDBACK_EFFECTS.comfort).toBeTruthy();
  });
});

describe("actionResult：统一字段，非法 status 归为 acted", () => {
  it("字段规范化", () => {
    const r = actionResult(
      { id: "i1", source: "ring", kind: "play", explicit: true },
      { id: "heart", feedback: { effect: "comfort", strength: 0.8 } },
      "weird",
      123,
    );
    expect(r.intentId).toBe("i1");
    expect(r.source).toBe("ring");
    expect(r.actionId).toBe("heart");
    expect(r.status).toBe("acted");
    expect(r.explicit).toBe(true);
    expect(r.effect).toBe("comfort");
    expect(r.at).toBe(123);
    expect(cooldownReady({ cooldownMs: 0 }, 1, 0)).toBe(true);
  });
});
