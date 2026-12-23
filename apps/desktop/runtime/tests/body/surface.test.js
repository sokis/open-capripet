"use strict";
// B0.2 运行时能力面：CORE / prefetch hint / ACTIVATED、上限、enabledBy 过滤、reset/sync 失效、动态 provider。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createBodySurface, CORE_TOOL_NAMES, MAX_ACTIVATED_CAPS, MAX_LOADED_TOOLS } = require("../../src/body/surface.js");
const { createInitialBodyRegistry } = require("../../src/body/snapshot.js");
const { TOOL_FAMILIES } = require("../../src/companion/policy.js");

describe("CORE 与工具面组合", () => {
  it("CORE = capability_search + pet_query + todo_list，≤5", () => {
    assert.deepEqual([...CORE_TOOL_NAMES], ["capability_search", "pet_query", "todo_list"]);
    assert.ok(CORE_TOOL_NAMES.length <= 5);
    const s = createBodySurface();
    assert.deepEqual(s.coreToolNames(), [...CORE_TOOL_NAMES]);
  });

  it("plan：CORE ∪ prefetch（hint）∪ ACTIVATED；route hint 不会挡掉 CORE", () => {
    const s = createBodySurface({ featureOn: () => true });
    const p = s.plan([]);
    assert.deepEqual(p.names, [...CORE_TOOL_NAMES]);
    assert.deepEqual(p.prefetch, []);
    const pet = s.plan(TOOL_FAMILIES.pet);
    assert.deepEqual(pet.names.slice(0, CORE_TOOL_NAMES.length), [...CORE_TOOL_NAMES]);
    assert.ok(pet.names.includes("pet_pose"));
    assert.equal(new Set(pet.names).size, pet.names.length, "无重复");
    const all = s.plan([...new Set(Object.values(TOOL_FAMILIES).flat().filter(Boolean)), "open_url"]);
    assert.equal(all.prefetch.length > 0, true);
    assert.equal(all.names.includes("capability_search"), true);
  });
});

describe("capability_search 结果与自动装载", () => {
  it("待办 → 命中 assistant.todo；loaded/loadedTools 自动带上该能力工具", () => {
    const s = createBodySurface({ featureOn: () => true });
    const r = s.search({ query: "待办" });
    assert.equal(r.ok, true);
    assert.equal(r.mode, "search");
    const hit = r.hits[0];
    assert.equal(hit.id, "assistant.todo");
    assert.equal(hit.group, "assistant");
    assert.equal(hit.label, "待办");
    assert.ok(typeof hit.summary === "string" && hit.summary);
    assert.deepEqual(hit.tools, ["todo_create", "todo_list", "todo_update", "todo_complete", "todo_delete"]);
    assert.equal(hit.risk, "low");
    assert.deepEqual(r.newlyLoaded, ["assistant.todo"]);
    assert.deepEqual(r.loaded, ["assistant.todo"]);
    assert.equal(r.loadedTools.includes("todo_update"), true);
    assert.ok(s.toolNamesFor({ prefetch: [] }).includes("todo_update"), "下一轮工具名已含 todo_update");
  });

  it("B1 第二波：例程 / 插件 / 工作日志 等新能力搜索后自动装载新工具（all-only 也在工具面里）", () => {
    const s = createBodySurface({ featureOn: () => true });
    const routine = s.search({ query: "例程" });
    assert.equal(routine.hits[0].id, "routine");
    assert.deepEqual(routine.newlyLoaded, ["routine"]);
    assert.deepEqual(routine.hits[0].tools.slice().sort(), [
      "routine_cancel", "routine_create", "routine_list", "routine_run", "routine_update",
    ]);
    assert.deepEqual(routine.loadedTools.slice().sort(), [
      "routine_cancel", "routine_create", "routine_list", "routine_run", "routine_update",
    ]);
    assert.equal(routine.hits[0].risk, "high");
    assert.equal(s.toolNamesFor({ prefetch: [] }).includes("routine_update"), true);
    s.reset("b1b");
    const plugin = s.search({ query: "插件管理" });
    assert.equal(plugin.hits[0].id, "plugin");
    // 「插件任务」也是强相关命中：plugin 排第一，assistant.pluginTask 一并装载（6 工具）；
    // 「管理」也会弱命中 memory.thread（+1 = 7 ≤ 8；B1 第三波 voice 变 agent 后它进了前 5）。
    assert.deepEqual(plugin.newlyLoaded, ["plugin", "assistant.pluginTask", "memory.thread"]);
    assert.deepEqual(plugin.hits[0].tools, ["plugin_list", "plugin_logs", "plugin_set_enabled"]);
    assert.equal(plugin.hits[0].risk, "high");
    assert.equal(plugin.loadedTools.includes("plugin_set_enabled"), true);
    assert.equal(plugin.loadedTools.includes("plugin_logs"), true);
    assert.equal(s.toolNamesFor({ prefetch: [] }).includes("plugin_logs"), true);
    s.reset("b1b");
    const worklog = s.search({ query: "工作日志" });
    assert.equal(worklog.hits[0].id, "worklog");
    assert.equal(worklog.loadedTools.includes("worklog_list"), true);
    assert.equal(worklog.hits[0].risk, "low");
    // 新增能力不抢既有 top：待办仍装载 assistant.todo 的 5 个工具。
    s.reset("b1b");
    const todo = s.search({ query: "待办" });
    assert.equal(todo.hits[0].id, "assistant.todo");
    assert.equal(todo.loadedTools.length, 5);
  });

  it("B1 第三波：语音 / 宠物包 / 情境 / 互动 / 提醒规则 / 入站 / 位置 / 卡片 / AI 状态 搜索后自动装载新工具", () => {
    const s = createBodySurface({ featureOn: () => true });
    const voice = s.search({ query: "语音" });
    assert.equal(voice.hits[0].id, "voice");
    assert.deepEqual(voice.newlyLoaded, ["voice"]);
    assert.deepEqual(voice.loadedTools.slice().sort(), ["voice_auto_read", "voice_speak", "voice_status"]);
    assert.equal(voice.hits[0].risk, "high");
    s.reset("b1c");
    const pack = s.search({ query: "宠物包" });
    assert.equal(pack.hits[0].id, "pet.pack");
    assert.equal(pack.hits[0].risk, "high");
    assert.equal(pack.loadedTools.includes("pet_pack_info"), true);
    assert.equal(pack.loadedTools.includes("pet_pack_switch"), true);
    s.reset("b1c");
    const env = s.search({ query: "情境" });
    assert.equal(env.hits[0].id, "pet.env");
    assert.deepEqual(env.newlyLoaded, ["pet.env"]);
    assert.deepEqual(env.hits[0].tools, ["pet_env_info", "pet_env_set"]);
    assert.equal(env.hits[0].risk, "high");
    s.reset("b1c");
    const rule = s.search({ query: "提醒规则" });
    assert.equal(rule.hits[0].id, "assistant.rule");
    assert.equal(rule.loadedTools.includes("assistant_rule_list"), true);
    assert.equal(rule.loadedTools.includes("assistant_rule_update"), true);
    assert.equal(rule.loadedTools.length <= 8, true, "装载不超过 8 个工具");
    assert.equal(rule.hits[0].risk, "high");
    s.reset("b1c");
    const inbound = s.search({ query: "入站" });
    assert.equal(inbound.hits[0].id, "assistant.inbound");
    assert.deepEqual(inbound.newlyLoaded, ["assistant.inbound"]);
    assert.deepEqual(inbound.hits[0].tools, ["inbound_status"]);
    assert.equal(inbound.hits[0].risk, "low");
    s.reset("b1c");
    const loc = s.search({ query: "天气位置" });
    assert.equal(loc.hits[0].id, "assistant.location");
    assert.equal(loc.loadedTools.includes("location_get"), true);
    assert.equal(loc.loadedTools.includes("location_set"), true);
    assert.equal(loc.hits[0].risk, "high");
    s.reset("b1c");
    const ai = s.search({ query: "AI 状态" });
    assert.equal(ai.hits[0].id, "setting.ai");
    assert.equal(ai.loadedTools.includes("ai_status"), true);
    assert.equal(ai.hits[0].risk, "low");
    s.reset("b1c");
    const card = s.search({ query: "卡片动作" });
    assert.equal(card.hits[0].id, "assistant.cardAction");
    assert.equal(card.loadedTools.includes("card_action"), true);
    assert.equal(card.hits[0].risk, "low");
    s.reset("b1c");
    const interact = s.search({ query: "互动" });
    assert.equal(interact.hits[0].id, "pet.interaction");
    assert.equal(interact.hits[0].kind, "agent");
    assert.equal(interact.loadedTools.includes("pet_interact"), true);
    assert.equal(s.toolNamesFor({ prefetch: [] }).includes("pet_interact"), true);
  });

  it("B1 第三波：assistant.rules 关闭时 assistant.rule 不装载；开启后可装载规则工具", () => {
    const off = createBodySurface({ featureOn: (id) => id !== "assistant.rules" });
    const r = off.search({ query: "提醒规则" });
    assert.equal(r.hits.some((h) => h.id === "assistant.rule"), false);
    assert.equal(r.loadedTools.includes("assistant_rule_update"), false);
    assert.equal(off.toolNamesFor({ prefetch: [] }).includes("assistant_rule_list"), false);
    const on = createBodySurface({ featureOn: () => true });
    const r2 = on.search({ query: "提醒规则" });
    assert.equal(r2.hits[0].id, "assistant.rule");
    assert.equal(r2.loadedTools.includes("assistant_rule_list"), true);
    assert.equal(on.toolNamesFor({ prefetch: [] }).includes("assistant_rule_update"), true);
  });

  it("group / limit / 空 query overview：limit 默认 5 最多 8；group=all 不过滤；overview 只列 enabled", () => {
    const s = createBodySurface({ featureOn: () => true });
    const g = s.search({ query: "提醒", group: "pet" });
    assert.equal(g.hits.every((h) => h.group === "pet"), true);
    const ov = s.search({ query: "" });
    assert.equal(ov.mode, "overview");
    assert.equal(ov.hits.length, 5);
    assert.equal(ov.hits.every((h) => h.kind === "group" && h.tools.length === 0), true);
    const petOnly = s.search({ query: "", group: "pet" });
    assert.deepEqual(petOnly.hits.map((h) => h.group), ["pet"]);
    const bad = s.search({ query: "待办", group: "nope" });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, "E_ARGS");
    const badMode = s.search({ query: "待办", mode: "overview" });
    assert.equal(badMode.ok, false);
  });

  it("limit 默认 5 / 最多 8（稳定排序下取前 N）", () => {
    const reg = createInitialBodyRegistry();
    const names = ["pet_move", "pet_follow", "pet_wander", "pet_pose", "pet_interact", "pet_say", "pet_query", "todo_update"];
    const fam = new Map();
    for (const f of ["pet", "assistant", "memory", "workspace"]) for (const n of TOOL_FAMILIES[f]) fam.set(n, f);
    for (let i = 0; i < 8; i += 1) {
      reg.register({ id: `fake.c${i}`, label: `批量测试 ${i}`, summary: "批量测试能力", keywords: ["批量测试"],
        group: "platform", kind: "agent", provider: { kind: "host", id: "host.platform" },
        tools: [{ tool: names[i], kind: "act", family: fam.get(names[i]) || null }] });
    }
    const s = createBodySurface({ registry: reg, featureOn: () => true });
    assert.equal(s.search({ query: "批量测试" }).hits.length, 5, "默认 5");
    assert.equal(s.search({ query: "批量测试", limit: 8 }).hits.length, 8, "limit 8");
    assert.equal(s.search({ query: "批量测试", limit: 99 }).hits.length, 8, "最多 8");
    assert.equal(s.search({ query: "批量测试", limit: 0 }).hits.length, 1, "limit 夹到 ≥1");
  });

  it("无结果：hits=[] + note 给出可用域；带 featureOn 缺失注记", () => {
    const s = createBodySurface();
    const r = s.search({ query: "完全不存在zzz" });
    assert.deepEqual(r.hits, []);
    assert.match(String(r.note || ""), /可用域/);
    assert.match(String(r.note || ""), /featureOn 不可用/);
  });
});

describe("装载上限：≤5 能力 / ≤8 工具；超限只装前面的并在 note 说 not loaded", () => {
  it("工具上限 8：待办（5）+ 插件任务（3）= 8 后，笔记被跳过并进 notLoaded/note", () => {
    const s = createBodySurface({ featureOn: () => true });
    const a = s.search({ query: "待办" });
    assert.deepEqual(a.newlyLoaded, ["assistant.todo"]);
    assert.equal(a.loadedTools.length, 5);
    const b = s.search({ query: "插件任务" });
    assert.deepEqual(b.newlyLoaded, ["assistant.pluginTask"]);
    assert.equal(b.loadedTools.length, MAX_LOADED_TOOLS);
    const c = s.search({ query: "笔记" });
    assert.deepEqual(c.newlyLoaded, []);
    assert.deepEqual(c.notLoaded, ["assistant.note"]);
    assert.match(String(c.note || ""), /not loaded: assistant\.note/);
    assert.equal(c.loadedTools.includes("note_update"), false, "超限后的能力不装工具");
    assert.equal(c.loadedTools.length, MAX_LOADED_TOOLS);
    assert.deepEqual(c.hits[0] && c.hits[0].id, "assistant.note", "命中仍返回，只是没装载");
  });

  it("能力上限 5：6 个同关键词的假能力只装前 5 个，第 6 个进 notLoaded + note", () => {
    const reg = createInitialBodyRegistry();
    const names = ["pet_move", "pet_follow", "pet_wander", "pet_pose", "pet_interact", "pet_say"];
    for (let i = 0; i < 6; i += 1) {
      reg.register({ id: `fake.cap${i}`, label: `批量测试能力 ${i}`, summary: "同关键词的假能力", keywords: ["批量测试"],
        group: "platform", kind: "agent", provider: { kind: "host", id: "host.platform" },
        tools: [{ tool: names[i], kind: "act", family: "pet" }] });
    }
    const s = createBodySurface({ registry: reg, featureOn: () => true });
    const r = s.search({ query: "批量测试", limit: 8 });
    assert.equal(r.newlyLoaded.length, MAX_ACTIVATED_CAPS);
    assert.deepEqual(r.notLoaded, ["fake.cap5"]);
    assert.match(String(r.note || ""), /not loaded: fake\.cap5/);
    assert.equal(s.debug().activated.includes("fake.cap5"), false);
  });
});

describe("enabledBy / provider / 失效", () => {
  it("featureOn 过滤：pet.stories 关闭 → 剧情搜不到；pet.memory 关闭 → 记住搜不到；overview 只列 enabled", () => {
    const on = createBodySurface({ featureOn: () => true });
    assert.ok(on.search({ query: "剧情" }).hits.some((h) => h.id === "pet.story"));
    const noStories = createBodySurface({ featureOn: (id) => id !== "pet.stories" });
    assert.equal(noStories.search({ query: "剧情" }).hits.length, 0);
    const noMem = createBodySurface({ featureOn: (id) => id !== "pet.memory" });
    assert.equal(noMem.search({ query: "记住" }).hits.some((h) => h.id === "memory"), false);
    const memCount = (s) => s.search({ query: "" }).hits.find((h) => h.group === "memory").count;
    assert.equal(memCount(noMem) < memCount(on), true);
  });

  it("停用一个已经装载的能力 → 下次 sync 清空 ACTIVATED；工具面回到 CORE", () => {
    let allow = true;
    const s = createBodySurface({ featureOn: (id) => (id === "pet.stories" ? true : allow) });
    assert.deepEqual(s.search({ query: "待办" }).newlyLoaded, ["assistant.todo"]);
    assert.ok(s.toolNamesFor({ prefetch: [] }).includes("todo_update"));
    allow = false;
    s.sync();
    assert.deepEqual(s.debug().activated, []);
    assert.equal(s.toolNamesFor({ prefetch: [] }).includes("todo_update"), false);
  });

  it("reset 清空 ACTIVATED（可测）且不破坏索引：reset 后还能重新搜到", () => {
    const s = createBodySurface({ featureOn: () => true });
    s.search({ query: "待办" });
    assert.equal(s.toolNamesFor({ prefetch: [] }).includes("todo_update"), true);
    const r = s.reset("unit-test");
    assert.equal(r.ok, true);
    assert.deepEqual(s.debug().activated, []);
    assert.equal(s.toolNamesFor({ prefetch: [] }).includes("todo_update"), false);
    assert.equal(s.search({ query: "待办" }).newlyLoaded[0], "assistant.todo", "reset 后可以重新搜到并装载");
  });

  it("动态 provider：注册一个假 capability → 不改 policy/contracts，搜索就能找到（generation 变化清空已装载）", () => {
    const reg = createInitialBodyRegistry();
    const s = createBodySurface({ registry: reg, featureOn: () => true });
    s.search({ query: "待办" });
    assert.deepEqual(s.debug().activated, ["assistant.todo"]);
    reg.registerProvider({
      id: "host.fake-extra", kind: "host", group: "platform",
      capabilities: [{
        id: "fake.weather.alert", label: "天气预警", summary: "看天气预警（假 provider 注册的能力）",
        keywords: ["天气预警", "暴雨"], group: "platform", kind: "agent",
        provider: { kind: "host", id: "host.fake-extra" }, read: { digest: ["weather"] },
      }],
    });
    // 用只命中假能力的「暴雨」做 query：保持「旧 ACTIVATED 被清空后不自动装载新能力」的基线。
    const r = s.search({ query: "暴雨" });
    assert.equal(r.hits[0].id, "fake.weather.alert", "新 provider 没改 policy/contracts 也被搜到");
    assert.deepEqual(s.debug().activated, [], "registry generation 变化清空旧 ACTIVATED");
  });

  it("bindTools：搜索激活后立即同步 agent.state.tools（供幽灵判定 / 执行看到新工具）", () => {
    const s = createBodySurface({ featureOn: () => true });
    const all = ["capability_search", "pet_query", "todo_create", "todo_list", "todo_update", "todo_complete", "todo_delete"].map((name) => ({ name }));
    const agent = { state: { tools: all.slice(0, 3) } };
    const run = { surfacePlan: { core: [...CORE_TOOL_NAMES], prefetch: [] } };
    s.bindTools({ getRun: () => run, getAgent: () => agent, getTools: () => all });
    s.search({ query: "待办" });
    assert.deepEqual(agent.state.tools.map((t) => t.name).sort(), ["capability_search", "pet_query", "todo_complete", "todo_create", "todo_delete", "todo_list", "todo_update"]);
  });
});
