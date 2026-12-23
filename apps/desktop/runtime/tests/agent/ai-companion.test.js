"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { startPluginSandbox } = require(path.join(__dirname, "../../dist/vendor/pet-kernel.cjs"));

const CODE_PATH = path.join(__dirname, "../../../../../plugins/builtin/ai-companion/main.js");
if (!fs.existsSync(CODE_PATH)) {
  test("内置 AI 插件源码测试（本仓库未包含该插件源码）", { skip: true }, () => {});
  return;
}
const CODE = fs.readFileSync(CODE_PATH, "utf8");
const PERMISSIONS = ["ai.chat", "kernel.events", "notify.bubble", "pet.control", "pet.say", "ui.push"];

function mount(agentImpl, queryData = {}) {
  const pushed = [];
  const agentCalls = [];
  const said = [];
  const handlers = {};
  const host = {
    log: () => {},
    events: { on: (topic, fn) => { handlers[topic] = fn; }, emit: () => {} },
    ai: {
      chat: (_p, cb) => cb({ ok: true, text: "chat", toolCalls: [] }),
      agent: (params, cb) => { agentCalls.push(params); agentImpl(params, cb); },
      status: (cb) => cb({ ok: true, ollama: true }),
    },
    ui: { push: (msg) => { pushed.push(msg); return { ok: true }; } },
    petControl: {
      query: () => queryData,
      command: (cmd) => { if (cmd && cmd.type === "say") said.push(cmd); return { ok: true }; },
      on: () => {},
    },
    pet: { bubble: () => {} },
  };
  return { host, pushed, agentCalls, said, handlers };
}

async function runChat(fixture, text = "你好", id = "c1") {
  // 该夹具直接跑内置 ai-companion 的 main.js：W3 事件 ACL 起，内置来源才可订阅 plugin.host.chat。
  const r = await startPluginSandbox({
    id: "ai-companion", permissions: PERMISSIONS, code: CODE, host: fixture.host, builtin: true,
  });
  assert.equal(r.ok, true, r.error);
  fixture.handlers["plugin.host.chat"]({ id, text });
  r.sandbox?.dispose();
}

test("插件传稳定 system + sections 给宿主 Agent，回复经 ui.push 回面板", async () => {
  const fixture = mount((_p, cb) => cb({ ok: true, text: "在呢" }));
  await runChat(fixture);
  assert.equal(fixture.agentCalls.length, 1);
  assert.equal(fixture.agentCalls[0].text, "你好");
  assert.match(fixture.agentCalls[0].system, /桌面宠物/);
  assert.equal(fixture.agentCalls[0].sections && typeof fixture.agentCalls[0].sections, "object");
  assert.deepEqual(fixture.pushed, [
    { channel: "chat", payload: { id: "c1", role: "assistant", text: "在呢" } },
  ]);
  assert.equal(fixture.said.length, 0, "主回复不得经 pet.say 复读到头顶");
});

test("system 保留身份/人设/性格；sections 只留 memory/time（B0.1 起 scene/mood/weather 由宿主 body 统一提供）", async () => {
  const fixture = mount((_p, cb) => cb({ ok: true, text: "在" }), {
    scene: { id: "work", label: "工作", reason: "多线索切换", confidence: 0.85 },
    mood: { key: "calm", label: "平静" },
    weather: { desc: "阴", temp: 25 },
    persona: { name: "阿羯", address: "老板", language: "zh", traits: { calm: 0.7 } },
    memory: "用户叫老板，喜欢青柠",
    time: { now: "2026-12-19 10:00", weekday: 6 },
  });
  await runChat(fixture);
  const system = fixture.agentCalls[0].system;
  assert.match(system, /你的名字：阿羯/);
  assert.match(system, /称呼对方为「老板」/);
  assert.match(system, /性格：calm/);
  const sections = fixture.agentCalls[0].sections;
  assert.match(sections.memory, /关于用户（你记住的事）：用户叫老板，喜欢青柠/);
  assert.match(sections.time, /当前本地时间：2026-12-19 10:00/);
  assert.equal(sections.presence, undefined, "B0.1：插件不再写 presence");
  const blob = JSON.stringify(sections);
  for (const stale of ["工作", "平静", "阴", "scene", "mood", "weather"]) {
    assert.equal(blob.includes(stale), false, `sections 不应再重复 ${stale}（body 是唯一来源）`);
  }
});

test("取消回合给出一句明确的停止提示", async () => {
  const fixture = mount((_p, cb) => cb({ ok: false, code: "E_AI_ABORTED" }));
  await runChat(fixture);
  assert.equal(fixture.pushed[0].payload.text, "已停止。");
});

test("空输入不触发 Agent", async () => {
  const fixture = mount((_p, cb) => cb({ ok: true, text: "不该发生" }));
  await runChat(fixture, "   ");
  assert.equal(fixture.agentCalls.length, 0);
  assert.equal(fixture.pushed.length, 0);
});

test("模型不可用时把错误码变成可读回复", async () => {
  const fixture = mount((_p, cb) => cb({ ok: false, code: "E_AI_DOWN" }));
  await runChat(fixture);
  assert.equal(fixture.pushed[0].payload.text.includes("E_AI_DOWN"), true);
});

test("没有可用模型时给出 pull 提示", async () => {
  const fixture = mount((_p, cb) => cb({ ok: false, code: "E_AI_NO_MODEL" }));
  await runChat(fixture);
  assert.match(fixture.pushed[0].payload.text, /E_AI_NO_MODEL/);
});

test("用户约定进稳定 system，不进 sections；优先级文案写清", async () => {
  const fixture = mount((_p, cb) => cb({ ok: true, text: "在" }), {
    persona: { name: "小羯", address: "哥哥", traits: { calm: 0.7 } },
    memory: "用户喜欢青柠",
    agreements: [{ id: "r1", text: "上午九点前别催我", scope: "general" }],
  });
  await runChat(fixture);
  const call = fixture.agentCalls[0];
  assert.match(call.system, /用户约定/);
  assert.match(call.system, /上午九点前别催我/);
  assert.match(call.system, /优先级高于记忆和现场信息/);
  assert.equal(call.sections.agreements, undefined, "约定是稳定前缀，不能进 sections");
  assert.match(call.sections.memory, /用户喜欢青柠/);
});
