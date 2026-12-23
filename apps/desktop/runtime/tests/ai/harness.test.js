"use strict";
// Harness（M1 + B0.2）单测：routeUser 只作 prefetch hint；工具面 = CORE ∪ PREFETCH ∪ ACTIVATED；工作集。
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHarness, autoLoadDecision } = require("../../src/companion/harness.js");
const { TOOL_FAMILIES } = require("../../src/companion/policy.js");
const { CORE_TOOL_NAMES, createBodySurface } = require("../../src/body/surface.js");

const ALL_NAMES = [
  ...TOOL_FAMILIES.pet, ...TOOL_FAMILIES.memory, ...TOOL_FAMILIES.workspace, ...TOOL_FAMILIES.assistant,
  "skill_create", "routine_create", "open_url", "capability_search", "guide_start",
  "routine_list", "routine_update", "routine_run", "routine_cancel",
  "skill_list", "skill_update", "skill_use", "skill_remove",
  "plugin_list", "plugin_logs", "plugin_set_enabled",
  "worklog_list", "run_list", "automation_list",
  "assistant_rule_list", "assistant_rule_update",
  "voice_status", "voice_speak", "voice_auto_read", "inbound_status",
  "location_get", "location_set", "card_action", "ai_status",
  "pet_pack_info", "pet_pack_switch", "pet_env_info", "pet_env_set",
];
const tools = ALL_NAMES.map((name) => ({ name, description: name, parameters: { type: "object", properties: {} } }));
const namesOf = (list) => list.map((t) => t.name).sort();
const union = (...lists) => [...new Set(lists.flat())].sort();

function snapshot(extra = {}) {
  return {
    messages: [
      { role: "user", content: [{ type: "text", text: "第一句" }] },
      { role: "assistant", content: [{ type: "text", text: "第一答" }] },
      { role: "user", content: [{ type: "text", text: "第二句" }] },
      { role: "assistant", content: [{ type: "text", text: "第二答" }] },
    ],
    summaryText: "",
    capabilities: { tools: true, contextWindow: 128000, maxTokens: 8192 },
    tools,
    ...extra,
  };
}

test("prepareRun：chat 档 = CORE（capability_search + pet_query + todo_list），不再是 tools=[]", () => {
  const h = createHarness({ now: () => 1 });
  const p = h.prepareRun({ text: "今天好累啊，陪我聊会儿", snapshot: snapshot() });
  assert.equal(p.spec.kind, "chat");
  assert.equal(p.spec.toolFamily, "none");
  assert.equal(p.spec.maxToolCalls, 0);
  assert.equal(p.spec.reply, "model");
  assert.equal(p.spec.inputBudgetTokens, 3500);
  assert.equal(p.spec.reasonCode, "user.chat");
  assert.deepEqual(namesOf(p.tools), [...CORE_TOOL_NAMES].sort(), "chat 只带 CORE（3 个），不加载其余 73 个工具");
  assert.ok(p.tools.length <= 5, "CORE ≤5");
  assert.deepEqual(p.surface.core, [...CORE_TOOL_NAMES]);
  assert.deepEqual(p.surface.prefetch, []);
  assert.equal(p.turnCap, 6, "chat 带工具时轮数上限放宽（搜索→装载→调用→收尾）");
  assert.equal(p.workingSet.messages.length, 4, "4 条 < 3 回合，全保留");
  assert.equal(p.workingSet.estimatedInputTokens > 0, true);
  assert.equal(p.workingSet.budgetTokens, 3500);
  assert.equal(p.reasonCode, "user.chat");
});

test("prepareRun：act+pet = CORE ∪ pet；act+memory = CORE ∪ memory（route hint 不再挡 CORE）", () => {
  const h = createHarness();
  const pet = h.prepareRun({ text: "你过来一下", snapshot: snapshot() });
  assert.equal(pet.spec.kind, "act");
  assert.equal(pet.spec.toolFamily, "pet");
  assert.equal(pet.spec.maxToolCalls, 1);
  assert.equal(pet.spec.reply, "receipt");
  assert.equal(pet.spec.inputBudgetTokens, 4000);
  assert.deepEqual(namesOf(pet.tools), union(CORE_TOOL_NAMES, TOOL_FAMILIES.pet), "CORE ∪ pet 族");
  const quiet = h.prepareRun({ text: "先别催我了", snapshot: snapshot() });
  assert.equal(quiet.spec.kind, "act");
  assert.equal(quiet.spec.toolFamily, "memory");
  assert.deepEqual(namesOf(quiet.tools), union(CORE_TOOL_NAMES, TOOL_FAMILIES.memory));
  assert.ok(quiet.tools.some((t) => t.name === "bot_attention"));
  assert.equal(quiet.tools.some((t) => t.name === "pet_move"), false);
  assert.ok(quiet.tools.some((t) => t.name === "capability_search"), "任何档都有 capability_search");
});

test("prepareRun：含糊/多步 → task+all 仍全量（含 capability_search）；工具关闭 → []", () => {
  const h = createHarness();
  const task = h.prepareRun({ text: "帮我记住我喜欢喝冰美式，然后查一下明天的天气", snapshot: snapshot() });
  assert.equal(task.spec.kind, "task");
  assert.equal(task.spec.toolFamily, "all");
  assert.equal(task.spec.maxToolCalls, 3);
  assert.equal(task.spec.inputBudgetTokens, 6000);
  assert.equal(task.tools.length, ALL_NAMES.length);
  const fileTask = h.prepareRun({ text: "帮我看看那份文件写了什么", snapshot: snapshot() });
  assert.equal(fileTask.spec.kind, "task");
  assert.equal(fileTask.spec.toolFamily, "workspace");
  assert.deepEqual(namesOf(fileTask.tools), union(CORE_TOOL_NAMES, TOOL_FAMILIES.workspace));
  const off = h.prepareRun({ text: "过来一下", snapshot: snapshot({ capabilities: { tools: false }, tools: [] }) });
  assert.equal(off.spec.kind, "chat");
  assert.equal(off.spec.toolFamily, "none");
  assert.equal(off.spec.reasonCode, "tools.off");
  assert.deepEqual(off.tools, []);
  assert.equal(off.surface, undefined);
});

test("prepareRun：记忆能力关闭时记忆意图回退 chat，但 chat 仍有 CORE（不是 tools=[]）", () => {
  const h = createHarness();
  const noThreads = tools.filter((t) => t.name !== "bot_thread" && t.name !== "bot_attention");
  const p = h.prepareRun({ text: "先别催我了", snapshot: snapshot({ tools: noThreads }) });
  assert.equal(p.spec.kind, "chat");
  assert.equal(p.spec.reasonCode, "memory.off");
  assert.deepEqual(namesOf(p.tools), [...CORE_TOOL_NAMES].sort());
  assert.equal(p.tools.some((t) => t.name === "bot_attention"), false);
});

test("prepareRun：工作集预算生效——旧回合被丢，当前回合完整保留", () => {
  const h = createHarness();
  const big = "很长的一段旧话".repeat(400);
  const msgs = [
    { role: "user", content: [{ type: "text", text: big }] },
    { role: "assistant", content: [{ type: "text", text: big }] },
    { role: "user", content: [{ type: "text", text: "上一句" }] },
    { role: "assistant", content: [{ type: "text", text: "上一答" }] },
    { role: "user", content: [{ type: "text", text: "现在这句" }] },
  ];
  const p = h.prepareRun({ text: "现在这句", snapshot: snapshot({ messages: msgs }) });
  assert.equal(p.spec.kind, "chat");
  const texts = p.workingSet.messages.map((m) => m.content[0].text);
  assert.equal(texts.includes("现在这句"), true, "当前回合必须在");
  assert.equal(p.workingSet.truncated, true, "超预算要丢旧回合");
  assert.equal(texts.includes(big), false, "最旧回合被丢");
});

test("prepareRun：summary 计入估算并在注入前裁到 400 token", () => {
  const h = createHarness();
  const longSummary = "旧摘要".repeat(600);
  const p = h.prepareRun({ text: "你好", snapshot: snapshot({ summaryText: longSummary }) });
  assert.equal(p.workingSet.summaryText.length < longSummary.length, true);
  assert.equal(p.workingSet.estimatedInputTokens >= 400, true);
});

test("prepareRun：contextMeta 透传（Thread id 清单等）", () => {
  const h = createHarness();
  const meta = { memory: { digest: true, threads: ["t1"] } };
  const p = h.prepareRun({ text: "你好", snapshot: snapshot(), contextMeta: meta });
  assert.deepEqual(p.contextMeta, meta);
});

test("prepareRun：旧工具组按本轮实际工具面过滤（chat 只留 CORE 能用的；pet 档保留 pet_pose）", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "你好～" }] },
    { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "c1", name: "pet_pose", arguments: { state: "greet" } }] },
    { role: "toolResult", toolCallId: "c1", toolName: "pet_pose", isError: false, content: [{ type: "text", text: "{\"ok\":true}" }] },
    { role: "assistant", content: [{ type: "text", text: "嗨" }] },
    { role: "user", content: [{ type: "text", text: "你好" }] },
  ];
  const h = createHarness();
  const chat = h.prepareRun({ text: "你好", snapshot: snapshot({ messages }) });
  assert.equal(chat.spec.kind, "chat");
  assert.equal(JSON.stringify(chat.workingSet.messages).includes("pet_pose"), false, "chat 的本轮工具面里没有 pet_pose → 旧调用组过滤");
  assert.equal(chat.workingSet.filteredToolMessages, 2);
  assert.equal(chat.workingSet.messages.some((m) => m.role === "user"), true, "对话文本仍在");
  const pet = h.prepareRun({ text: "你转个圈", snapshot: snapshot({ messages }) });
  assert.equal(pet.spec.toolFamily, "pet");
  assert.equal(JSON.stringify(pet.workingSet.messages).includes("pet_pose"), true, "pet 档工具面含 pet_pose → 保留旧工具组");
  assert.equal(pet.workingSet.filteredToolMessages, 0);
  assert.equal(pet.tools.some((t) => t.name === "pet_pose"), true, "本轮 pet 工具实例仍完整");
  assert.equal(pet.workingSet.messages.some((m) => m.role === "user"), true, "旧回合的对话文本仍在");
});

test("prepareRun：历史里 `Tool xx not found` 的幽灵残留任何档都不带（即使工具名在本轮工具面里）", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "你好" }] },
    { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "ghost1", name: "pet_pose", arguments: { state: "greet" } }] },
    { role: "toolResult", toolCallId: "ghost1", toolName: "pet_pose", isError: true, content: [{ type: "text", text: "Tool pet_pose not found" }] },
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "嗨" }] },
    { role: "user", content: [{ type: "text", text: "你转个圈" }] },
  ];
  const pet = createHarness().prepareRun({ text: "你转个圈", snapshot: snapshot({ messages }) });
  assert.equal(pet.spec.toolFamily, "pet");
  assert.equal(JSON.stringify(pet.workingSet.messages).includes("ghost1"), false, "幽灵 toolCall 不带");
  assert.equal(JSON.stringify(pet.workingSet.messages).includes("not found"), false, "幽灵 toolResult 不带");
  assert.equal(pet.workingSet.filteredToolMessages, 2);
  assert.equal(pet.workingSet.messages.some((m) => m.role === "assistant" && m.content[0].text === "嗨"), true, "后续正文还在");
});

test("B0.2 ACTIVATED：搜索命中后下一轮工具面多出该能力 tools，直到 reset 才清空", () => {
  const surface = createBodySurface({ featureOn: () => true });
  const h = createHarness({ surface });
  const base = h.prepareRun({ text: "今天好累啊", snapshot: snapshot() });
  assert.equal(base.tools.some((t) => t.name === "todo_update"), false, "默认 chat 不加载 todo_update");
  const hit = surface.search({ query: "待办" });
  assert.equal(hit.ok, true);
  assert.ok(hit.hits.some((x) => x.id === "assistant.todo"));
  assert.ok(hit.loaded.includes("assistant.todo"), "命中后自动装载 assistant.todo");
  const loaded = h.prepareRun({ text: "今天好累啊", snapshot: snapshot() });
  assert.equal(loaded.spec.kind, "chat");
  for (const name of ["todo_update", "todo_complete", "todo_delete", "capability_search"]) {
    assert.ok(loaded.tools.some((t) => t.name === name), `下一轮 context.tools 应含 ${name}`);
  }
  assert.equal(loaded.tools.length <= 5 + 8, true, "CORE ≤5 + ACTIVATED ≤8 工具");
  assert.deepEqual(loaded.surface.core, [...CORE_TOOL_NAMES]);
  surface.reset("test-reset");
  const after = h.prepareRun({ text: "今天好累啊", snapshot: snapshot() });
  assert.deepEqual(namesOf(after.tools), [...CORE_TOOL_NAMES].sort(), "reset 后回到只有 CORE");
});
test("auto 阈值：76 工具 / 3500 预算 → search；<10 工具且 <10% 预算 → upfront 全量加载", () => {
  const many = ALL_NAMES.map((name) => ({ name, description: name, parameters: { type: "object", properties: {} } }));
  const dMany = autoLoadDecision(3500, many);
  assert.equal(dMany.mode, "search");
  assert.equal(dMany.toolCount, 76);
  assert.ok(dMany.toolTokens >= dMany.threshold, "76 工具远大于 3500*10% 阈值 → 不能全量");
  const few = [
    { name: "pet_query", description: "读宠物状态", parameters: { type: "object", properties: {} } },
    { name: "todo_list", description: "看待办", parameters: { type: "object", properties: {} } },
    { name: "capability_search", description: "搜能力", parameters: { type: "object", properties: {} } },
  ];
  const dFew = autoLoadDecision(3500, few);
  assert.equal(dFew.mode, "upfront", "3 个短工具 <10 个且 <350 token → upfront");
  assert.ok(dFew.toolTokens < dFew.threshold);
  const h = createHarness();
  const p = h.prepareRun({ text: "今天好累啊", snapshot: snapshot({ tools: few }) });
  assert.equal(p.auto.mode, "upfront");
  assert.equal(p.tools.length, 3, "upfront 时全量加载");
  assert.equal(p.surface.upfront, true);
  assert.equal(p.surface.core.length, 0);
  // 10 个及以上工具不触发 auto（严格 <10）
  const ten = Array.from({ length: 10 }, (_, i) => ({ name: `t${i}`, description: "x", parameters: { type: "object", properties: {} } }));
  assert.equal(autoLoadDecision(3500, ten).mode, "search");
});
