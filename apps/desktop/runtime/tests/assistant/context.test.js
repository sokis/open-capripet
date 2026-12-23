"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { petContext } = require("../../src/assistant/context.js");

test("拼出场景/情绪/天气/人格摘要", () => {
  const assistant = {
    brief: () => ({
      scene: "work", sceneLabel: "工作", sceneReason: "多线索切换", sceneConfidence: 0.85,
      emotion: { key: "calm", label: "平静", confidence: 0.6, valence: 0.1, arousal: 0.3 },
      weather: { desc: "阴", temp: 25, rain: false, snow: false },
    }),
  };
  // 真值形状：packHost.manifest 是雪碧图 manifest，人格/动画在 bundle.pack.manifest。
  const packHost = {
    manifest: { states: { idle: {} } },
    bundle: { pack: { manifest: {
      persona: { name: "小羯", language: "zh" },
      traits: { calm: 0.7 },
      animations: { idle: {}, walk: {}, dash: {} },
    } } },
  };
  const ctx = petContext(assistant, packHost);
  assert.deepEqual(ctx.scene, { id: "work", label: "工作", reason: "多线索切换", confidence: 0.85 });
  assert.equal(ctx.mood.label, "平静");
  assert.equal(ctx.weather.desc, "阴");
  assert.equal(ctx.weather.temp, 25);
  assert.equal(ctx.persona.name, "小羯");
  assert.equal(ctx.persona.address, "");
  assert.deepEqual(ctx.persona.traits, { calm: 0.7 });
  assert.deepEqual(ctx.states, ["idle", "walk", "dash"]);
});

test("优先使用有效配置（含已启用 DLC）的状态与动作", () => {
  const packHost = {
    bundle: { pack: { manifest: { persona: { name: "小羯", language: "zh" }, animations: { idle: {} } } } },
    config: {
      animations: { idle: {}, poseidon: {} },
      actions: [{ id: "poseidon", label: "海王降临", states: ["poseidon"] }],
    },
  };
  const ctx = petContext(null, packHost);
  assert.deepEqual(ctx.states, ["idle", "poseidon"]);
  assert.deepEqual(ctx.actions, [{ id: "poseidon", label: "海王降临", states: ["poseidon"] }]);
});

test("缺少 assistant/packHost 时不抛，返回空结构", () => {
  const ctx = petContext(null, null);
  assert.equal(ctx.scene, null);
  assert.equal(ctx.mood, null);
  assert.equal(ctx.weather, null);
  assert.deepEqual(ctx.persona, { name: "", address: "", language: "", traits: null });
});

test("用户称呼覆盖优先于包清单", () => {
  const packHost = {
    bundle: { pack: { manifest: {
      persona: { name: "方块", address: "主人", language: "zh" },
      animations: { idle: {} },
    } } },
    config: { petName: "阿羯", petAddress: "老板", animations: { idle: {} } },
  };
  const ctx = petContext(null, packHost);
  assert.equal(ctx.persona.name, "阿羯");
  assert.equal(ctx.persona.address, "老板");
});

test("用户约定从记忆 store 进入 petContext；pet.memory 关闭时不带", () => {
  const agreements = [{ id: "r1", text: "回答别用敬语", scope: "general" }];
  const assistant = {
    brief: () => null,
    memory: { digest: () => "用户喜欢青柠", agreements: () => agreements },
  };
  const on = petContext(assistant, null, () => true);
  assert.deepEqual(on.agreements, agreements);
  const off = petContext(assistant, null, (id) => id !== "pet.memory");
  assert.deepEqual(off.agreements, []);
  assert.equal(off.memory, "");
});
