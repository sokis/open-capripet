"use strict";
// B0.2 词法检索单测：中文 bigram + 英文小写、BM25 排序、group/limit、overview、资源命中。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { tokenizeSearch, buildCapabilityIndex, searchCapabilityIndex, overviewCapabilityIndex } = require("../../src/body/search.js");
const { buildInitialBodySnapshot } = require("../../src/body/snapshot.js");
const { createBodySurface } = require("../../src/body/surface.js");

const snap = buildInitialBodySnapshot();
const idx = buildCapabilityIndex(snap);
const top = (query, opts = {}) => searchCapabilityIndex(idx, { query, limit: 5, ...opts }).map((x) => x.cap.id);

describe("tokenizeSearch：中文 bigram + 英文/数字小写单词", () => {
  it("中文按 bigram（单字成词保留），英文按小写单词，混排都可命中", () => {
    assert.deepEqual(tokenizeSearch("海底冲浪"), ["海底", "底冲", "冲浪"]);
    assert.deepEqual(tokenizeSearch("Pet Action"), ["pet", "action"]);
    assert.deepEqual(tokenizeSearch("capability_search"), ["capability", "search"]);
    assert.deepEqual(tokenizeSearch("待办 todo"), ["待办", "todo"]);
    assert.deepEqual(tokenizeSearch("猫"), ["猫"]);
    assert.deepEqual(tokenizeSearch("   "), []);
  });
});

describe("BM25 风格检索：常用能力按中文词命中", () => {
  it("待办 → assistant.todo 第一；动作 → pet.action 第一；提醒 → assistant.reminder 第一；文件 → workspace 第一", () => {
    assert.equal(top("待办")[0], "assistant.todo");
    assert.equal(top("动作")[0], "pet.action");
    assert.equal(top("提醒")[0], "assistant.reminder");
    assert.equal(top("文件")[0], "workspace");
    assert.ok(top("todo").includes("assistant.todo"), "英文关键词也可命中");
  });
  it("B1 第一波：宠物设置 / 助理设置 / 插件任务 / 新建待办 命中对应 capability（不抢既有 top）", () => {
    assert.equal(top("宠物设置")[0], "setting.pet");
    assert.equal(top("助理设置")[0], "setting.assistant");
    assert.equal(top("插件任务")[0], "assistant.pluginTask");
    assert.equal(top("新建待办")[0], "assistant.todo");
    const settingHits = top("设置");
    assert.ok(settingHits.includes("setting.pet") && settingHits.includes("setting.assistant"), JSON.stringify(settingHits));
  });
  it("B1 第二波：例程 / 技能 / 插件 / 工作日志 / 运行回执 / 自动化 命中对应 capability，且不抢既有 top", () => {
    // 六个新能力的关键词都能把自己的能力顶到第一。
    assert.equal(top("例程")[0], "routine");
    assert.equal(top("例程管理")[0], "routine");
    assert.equal(top("技能")[0], "skill");
    assert.equal(top("技能模板")[0], "skill");
    assert.equal(top("插件管理")[0], "plugin");
    assert.equal(top("插件清单")[0], "plugin");
    assert.equal(top("插件日志")[0], "plugin");
    assert.equal(top("工作日志")[0], "worklog");
    assert.equal(top("运行回执")[0], "run.receipt");
    assert.equal(top("最近运行")[0], "run.receipt");
    assert.equal(top("自动化触发器")[0], "automation");
    // 新增能力不抢既有 top。
    assert.equal(top("待办")[0], "assistant.todo");
    assert.equal(top("动作")[0], "pet.action");
    assert.equal(top("提醒")[0], "assistant.reminder");
    assert.equal(top("文件")[0], "workspace");
    assert.equal(top("插件任务")[0], "assistant.pluginTask");
    assert.equal(top("助理设置")[0], "setting.assistant");
    const settingHits = top("设置");
    assert.ok(settingHits.includes("setting.pet") && settingHits.includes("setting.assistant"), JSON.stringify(settingHits));
    // 只读能力也带新工具：命中 worklog / automation 时可看到对应工具名。
    assert.deepEqual(searchCapabilityIndex(idx, { query: "工作日志", limit: 1 })[0].cap.tools.map((t) => t.tool), ["worklog_list"]);
    assert.deepEqual(searchCapabilityIndex(idx, { query: "自动化触发器", limit: 1 })[0].cap.tools.map((t) => t.tool), ["automation_list"]);
  });
  it("B1 第三波：提醒规则 / 语音 / 入站 / 位置 / 卡片 / AI 状态 / 宠物包 / 情境 / 互动 命中对应 capability，且不抢既有 top", () => {
    // 九个新能力的代表性关键词都能把自己顶到第一。
    assert.equal(top("提醒规则")[0], "assistant.rule");
    assert.equal(top("规则")[0], "assistant.rule");
    assert.equal(top("语音")[0], "voice");
    assert.equal(top("朗读")[0], "voice");
    assert.equal(top("自动朗读")[0], "voice");
    assert.equal(top("入站")[0], "assistant.inbound");
    assert.equal(top("webhook")[0], "assistant.inbound");
    assert.equal(top("位置")[0], "assistant.location");
    assert.equal(top("天气位置")[0], "assistant.location");
    assert.equal(top("卡片")[0], "assistant.cardAction");
    assert.equal(top("卡片动作")[0], "assistant.cardAction");
    assert.equal(top("稍后")[0], "assistant.cardAction");
    assert.equal(top("AI 状态")[0], "setting.ai");
    assert.equal(top("AI 模型")[0], "setting.ai");
    assert.equal(top("宠物包")[0], "pet.pack");
    assert.equal(top("换宠物")[0], "pet.pack");
    assert.equal(top("情境")[0], "pet.env");
    assert.equal(top("环境")[0], "pet.env");
    assert.equal(top("互动")[0], "pet.interaction");
    // 新增能力不抢既有 top（含 guide：怎么添加宠物仍归 pet.pack.add）。
    assert.equal(top("待办")[0], "assistant.todo");
    assert.equal(top("动作")[0], "pet.action");
    assert.equal(top("提醒")[0], "assistant.reminder");
    assert.equal(top("文件")[0], "workspace");
    assert.equal(top("插件任务")[0], "assistant.pluginTask");
    assert.equal(top("助理设置")[0], "setting.assistant");
    assert.equal(top("宠物设置")[0], "setting.pet");
    assert.equal(top("例程")[0], "routine");
    assert.equal(top("技能")[0], "skill");
    assert.equal(top("工作日志")[0], "worklog");
    assert.equal(top("怎么添加宠物")[0], "pet.pack.add");
    const settingHits = top("设置");
    assert.ok(settingHits.includes("setting.pet") && settingHits.includes("setting.assistant") && settingHits.includes("setting.ai"), JSON.stringify(settingHits));
    // 命中即带回新工具（顺序与 registry 声明一致）。
    const toolsOf = (query) => (searchCapabilityIndex(idx, { query, limit: 1 })[0].cap.tools || []).map((t) => t.tool);
    assert.deepEqual(toolsOf("提醒规则"), ["assistant_rule_list", "assistant_rule_update"]);
    assert.deepEqual(toolsOf("语音"), ["voice_status", "voice_speak", "voice_auto_read"]);
    assert.deepEqual(toolsOf("入站"), ["inbound_status"]);
    assert.deepEqual(toolsOf("天气位置"), ["location_get", "location_set"]);
    assert.deepEqual(toolsOf("卡片动作"), ["card_action"]);
    assert.deepEqual(toolsOf("AI 状态"), ["ai_status"]);
    assert.deepEqual(toolsOf("宠物包"), ["pet_pack_info", "pet_pack_switch"]);
    assert.deepEqual(toolsOf("情境"), ["pet_env_info", "pet_env_set"]);
    assert.deepEqual(toolsOf("互动"), ["pet_interact"]);
  });
  it("assistant.rule 受 enabledBy 影响：assistant.rules 关闭时搜不到（其余新能力不受影响）", () => {
    const on = createBodySurface({ featureOn: () => true });
    const hit = on.search({ query: "提醒规则", limit: 3 }).hits.find((h) => h.id === "assistant.rule");
    assert.ok(hit, "默认开启时提醒规则可命中");
    assert.deepEqual(hit.tools, ["assistant_rule_list", "assistant_rule_update"]);
    assert.equal(hit.risk, "high");
    const off = createBodySurface({ featureOn: (id) => id !== "assistant.rules" });
    const r = off.search({ query: "提醒规则" });
    assert.equal(r.hits.some((h) => h.id === "assistant.rule"), false, "assistant.rules 关闭时 assistant.rule 不可见");
    assert.equal(r.hits[0].id, "assistant.reminder", "回落到提醒能力");
    assert.equal(r.loadedTools.includes("assistant_rule_update"), false, "关闭时不装载规则工具");
    assert.equal(off.search({ query: "语音" }).hits[0].id, "voice", "其他新能力不受 assistant.rules 开关影响");
    assert.equal(off.search({ query: "宠物包" }).hits[0].id, "pet.pack");
  });
  it("group 过滤只认 capability.group；limit 截断结果；无结果返回 []", () => {
    const onlyPet = searchCapabilityIndex(idx, { query: "提醒", group: "pet", limit: 5 });
    assert.equal(onlyPet.every((x) => x.cap.group === "pet"), true);
    assert.equal(searchCapabilityIndex(idx, { query: "待办", limit: 1 }).length, 1);
    assert.deepEqual(searchCapabilityIndex(idx, { query: "完全不存在zzz" }), []);
  });
  it("overview：按域汇总，≤5 组、只含传入的 enabled 能力", () => {
    const hits = overviewCapabilityIndex(idx);
    assert.equal(hits.length, 5);
    assert.deepEqual(hits.map((h) => h.group), ["pet", "assistant", "memory", "workspace", "platform"]);
    assert.equal(hits.every((h) => h.kind === "group" && h.count > 0 && Array.isArray(h.tools)), true);
    const noMemory = buildCapabilityIndex(snap.filter((c) => c.id !== "memory" && c.id !== "memory.thread" && c.id !== "memory.detail"));
    const ov = overviewCapabilityIndex(noMemory);
    assert.equal(ov.some((h) => h.group === "memory"), false, "没有 enabled 能力的域不出现");
    assert.equal(ov.length, 4);
  });
});

describe("action resources：packHost actions → pet.action.resources，参与索引与命中", () => {
  const actions = [
    { id: "cheer", label: "欢呼", states: ["cheer"] },
    { id: "surf", label: "踏浪冲浪", states: ["surf"], extension: "poseidon-dlc" },
  ];
  const surface = createBodySurface({
    featureOn: () => true,
    getActions: () => actions,
    getExtensions: () => [{ id: "poseidon-dlc", name: "海王 · 海底资料片", enabled: true }],
  });

  it("「海底冲浪」命中 pet.action，并带回 action resource（id/label/states）", () => {
    const r = surface.search({ query: "海底冲浪" });
    assert.equal(r.ok, true);
    const hit = r.hits.find((h) => h.id === "pet.action");
    assert.ok(hit, "应命中 pet.action");
    assert.ok(Array.isArray(hit.resources) && hit.resources.length >= 1, "应带回 resource");
    assert.equal(hit.resources[0].kind, "action");
    assert.equal(hit.resources[0].id, "surf");
    assert.equal(hit.resources[0].label, "踏浪冲浪");
    assert.deepEqual(hit.resources[0].states, ["surf"]);
    assert.deepEqual(hit.tools, ["pet_play_action"], "B0.3：pet.action 挂上 pet_play_action");
    assert.ok(r.loadedTools.includes("pet_play_action"), "命中即装载 pet_play_action");
  });

  it("资源不稀释核心命中：「动作」仍以 pet.action 为第一", () => {
    const r = surface.search({ query: "动作" });
    assert.equal(r.hits[0].id, "pet.action");
  });

  it("动作目录变化 → sync 检测 content 变化并清空 ACTIVATED", () => {
    const list = [{ id: "a1", label: "测试动作", states: ["idle"] }];
    const s = createBodySurface({ featureOn: () => true, getActions: () => list });
    s.search({ query: "待办" });
    assert.deepEqual(s.debug().activated, ["assistant.todo"]);
    list.push({ id: "a2", label: "另一个动作", states: ["idle"] });
    s.sync();
    assert.deepEqual(s.debug().activated, [], "content 变化必须清空 ACTIVATED");
    const r = s.search({ query: "另一个动作" });
    assert.ok(r.hits.some((h) => h.id === "pet.action" && (h.resources || []).some((x) => x.id === "a2")), "新动作可被搜到");
  });
});
