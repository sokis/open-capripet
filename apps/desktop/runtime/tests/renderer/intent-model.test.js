"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  weatherKey, contextNow, whenOk, cooldownReady, intentWeight, scoreAction,
  selectAction, applyFeedback, actionResult, FEEDBACK_EFFECTS,
} = require("../../dist/vendor/renderer/pet-intent-model.js");

const MIND = {
  mood: { valence: 0.2, arousal: 0.4 },
  patience: 0.8,
  boredom: 0.7,
  energy: 0.5,
};
const CTX = { scene: "home", weather: { rain: false, snow: false, storm: false, wind: 12 }, chatPhase: "idle" };

test("weatherKey：雪 > 雷暴 > 雨 > 风 > 晴", () => {
  assert.equal(weatherKey(null), "clear");
  assert.equal(weatherKey({ rain: true, wind: 5 }), "rain");
  assert.equal(weatherKey({ storm: true, rain: true }), "storm");
  assert.equal(weatherKey({ snow: true, storm: true }), "snow");
  assert.equal(weatherKey({ wind: 42 }), "wind");
  assert.equal(weatherKey({ wind: 12 }), "clear");
});

test("contextNow 只产出 Context，不含 Mind 字段", () => {
  const c = contextNow({ scene: "work", weather: { rain: true } }, "listening");
  assert.deepEqual(Object.keys(c).sort(), ["chatPhase", "scene", "weather"]);
  assert.equal(c.scene, "work");
  assert.equal(c.chatPhase, "listening");
  assert.equal(contextNow(null, null).chatPhase, "idle");
});

test("whenOk：只认场景/天气/对话拍", () => {
  assert.equal(whenOk({ scene: ["home"] }, CTX), true);
  assert.equal(whenOk({ scene: ["work"] }, CTX), false);
  assert.equal(whenOk({ weather: ["clear"] }, CTX), true);
  assert.equal(whenOk({ weather: ["storm"] }, CTX), false);
  assert.equal(whenOk({ chatPhase: ["idle"] }, CTX), true);
  assert.equal(whenOk({ chatPhase: ["listening"] }, CTX), false);
  assert.equal(whenOk({ boredom: [0, 1] }, CTX), true); // 未知键不参与求值
});

test("intentWeight：无聊抬高 play/showoff，低落抬高 comfort，累抬高 rest", () => {
  assert.ok(intentWeight("play", { ...MIND, boredom: 0.9 }, CTX) > intentWeight("play", { ...MIND, boredom: 0.1 }, CTX));
  assert.ok(intentWeight("comfort", { ...MIND, mood: { valence: -0.8 } }, CTX) > intentWeight("comfort", { ...MIND, mood: { valence: 0.8 } }, CTX));
  assert.ok(intentWeight("rest", { ...MIND, energy: 0.1 }, CTX) > intentWeight("rest", { ...MIND, energy: 0.9 }, CTX));
  assert.equal(intentWeight("react_weather", MIND, CTX), 0);
  assert.equal(intentWeight("react_weather", MIND, { ...CTX, weather: { storm: true } }), 1);
});

test("scoreAction：非显式必须 autonomous；when/roleplay/预算/冷却都会挡", () => {
  const now = 100000;
  const base = { id: "a", intents: ["play"], autonomous: true, weight: 0.8, when: { scene: ["home"] } };
  assert.ok(scoreAction(base, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 0) > 0);
  assert.equal(scoreAction(base, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 0)
    > scoreAction({ ...base, autonomous: false }, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 0), true);
  assert.equal(scoreAction({ ...base, autonomous: false }, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 0), 0);
  assert.equal(scoreAction({ ...base, when: { scene: ["work"] } }, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 0), 0);
  assert.equal(scoreAction({ ...base, roleplay: true }, { source: "self", kind: "react_weather", explicit: false }, CTX, MIND, now, 0, 0), 0);
  assert.equal(scoreAction({ ...base, maxPerHour: 1 }, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, 0, 2), 0);
  assert.equal(scoreAction({ ...base, cooldownMs: 1000 }, { source: "self", kind: "play", explicit: false }, CTX, MIND, now, now - 500, 0), 0);
});

test("selectAction：explicit 才能点播非 autonomous；非显式 hint 被拒", () => {
  const actions = [{ id: "cheer", intents: ["celebrate"], autonomous: false }];
  const explicit = selectAction(actions, { source: "card", kind: "nudge", actionHint: "cheer", explicit: true }, CTX, MIND, 1000, {});
  assert.equal(explicit.ok, true);
  const implicit = selectAction(actions, { source: "self", kind: "play", actionHint: "cheer", explicit: false }, CTX, MIND, 1000, {});
  assert.equal(implicit.ok, false);
  assert.equal(implicit.reason, "not-autonomous");
  assert.equal(selectAction(actions, { source: "card", kind: "nudge", actionHint: "nope", explicit: true }, CTX, MIND, 1000, {}).reason, "unknown-action");
});

test("selectAction：自主选择按 weight × intentWeight 取最高，同分按 id 稳定排序", () => {
  const actions = [
    { id: "b", intents: ["play"], autonomous: true, weight: 0.5 },
    { id: "a", intents: ["play"], autonomous: true, weight: 0.5 },
    { id: "c", intents: ["play"], autonomous: true, weight: 0.9 },
  ];
  const r = selectAction(actions, { source: "self", kind: "play", explicit: false }, CTX, MIND, 1000, {});
  assert.equal(r.ok, true);
  assert.equal(r.action.id, "c");
  const tie = selectAction([actions[0], actions[1]], { source: "self", kind: "play", explicit: false }, CTX, MIND, 1000, {});
  assert.equal(tie.action.id, "a");
});

test("applyFeedback：effect/strength 生效，refused/interrupted 不写", () => {
  const next = applyFeedback({ ...MIND, boredom: 0.5 }, { effect: "comfort", strength: 1 }, "acted");
  assert.ok(next.boredom < 0.5);
  assert.ok(next.mood.valence > 0.2);
  const refused = applyFeedback({ ...MIND, boredom: 0.5 }, { effect: "comfort", strength: 1 }, "refused");
  assert.equal(refused.boredom, 0.5);
  const clamped = applyFeedback({ ...MIND, boredom: 0.05 }, { effect: "novelty", strength: 1 }, "acted");
  assert.equal(clamped.boredom, 0);
  const unknown = applyFeedback(MIND, { effect: "fame" }, "acted");
  assert.equal(unknown.boredom, MIND.boredom);
  assert.ok(FEEDBACK_EFFECTS.comfort);
});

test("actionResult：统一字段，非法 status 归为 acted", () => {
  const r = actionResult({ id: "i1", source: "ring", kind: "play", explicit: true }, { id: "heart", feedback: { effect: "comfort", strength: 0.8 } }, "weird", 123);
  assert.equal(r.intentId, "i1");
  assert.equal(r.source, "ring");
  assert.equal(r.actionId, "heart");
  assert.equal(r.status, "acted");
  assert.equal(r.explicit, true);
  assert.equal(r.effect, "comfort");
  assert.equal(r.at, 123);
  assert.equal(cooldownReady({ cooldownMs: 0 }, 1, 0), true);
});
