"use strict";
// 工作集单测：最近 N 回合、工具组完整性、输入预算整回合裁剪、摘要估算与截断。
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  RECENT_USER_TURNS, SUMMARY_TARGET_TOKENS, INPUT_ESTIMATE_SAFETY,
  selectWorkingSet, summaryForBudget, filterToolHistory,
  notFoundToolIds,
} = require("../../src/ai/working-set.js");
const { estimateTokens, messageTokens, trimTextToTokens } = require("../../src/ai/compaction.js");

/** 普通文本回合：user + assistant 两条。 */
function turn(i, size = 10) {
  return [
    { role: "user", content: `U${i} ${"字".repeat(size)}`, timestamp: i * 10 + 1 },
    {
      role: "assistant", stopReason: "stop", timestamp: i * 10 + 2,
      content: [{ type: "text", text: `A${i} ${"字".repeat(size)}` }],
    },
  ];
}

/** 带工具调用组的回合：user → assistant(toolCall) → toolResult → assistant。 */
function toolTurn(i, size = 15) {
  return [
    { role: "user", content: `U${i} ${"字".repeat(size)}`, timestamp: i * 20 + 1 },
    {
      role: "assistant", stopReason: "toolUse", timestamp: i * 20 + 2,
      content: [
        { type: "text", text: "先看一下" },
        { type: "toolCall", id: `call-${i}`, name: "pet_move", arguments: { x: i } },
      ],
    },
    {
      role: "toolResult", toolCallId: `call-${i}`, toolName: "pet_move", isError: false,
      timestamp: i * 20 + 3, content: [{ type: "text", text: "{\"ok\":true}" }],
    },
    {
      role: "assistant", stopReason: "stop", timestamp: i * 20 + 4,
      content: [{ type: "text", text: `A${i} ${"字".repeat(size)}` }],
    },
  ];
}

function totalTokens(messages) {
  return messages.reduce((sum, m) => sum + messageTokens(m), 0);
}

/** 断言选中的消息里每个 toolCall 都有对应 toolResult，且没有孤立 toolResult。 */
function assertToolGroupsClosed(messages) {
  const callIds = new Set();
  const resultIds = new Set();
  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const block of m.content) {
        if (block && block.type === "toolCall") callIds.add(block.id);
      }
    }
    if (m.role === "toolResult") resultIds.add(m.toolCallId);
  }
  for (const id of resultIds) assert.ok(callIds.has(id), `孤立 toolResult：${id}`);
  for (const id of callIds) assert.ok(resultIds.has(id), `toolCall 缺少 toolResult：${id}`);
}

function makeCall(id, name = "pet_move", args = { x: 1 }) {
  return { type: "toolCall", id, name, arguments: args };
}

function makeResult(id, name = "pet_move", text = "{\"ok\":true}") {
  return { role: "toolResult", toolCallId: id, toolName: name, isError: false, content: [{ type: "text", text }] };
}

test("导出常量：RECENT_USER_TURNS / SUMMARY_TARGET_TOKENS / INPUT_ESTIMATE_SAFETY", () => {
  assert.equal(RECENT_USER_TURNS, 3);
  assert.equal(SUMMARY_TARGET_TOKENS, 400);
  assert.equal(INPUT_ESTIMATE_SAFETY, 1.2);
});

test("空输入安全返回：不崩、空消息、零估算、零回合", () => {
  for (const input of [undefined, null, [], "not-an-array", {}]) {
    const res = selectWorkingSet(input);
    assert.deepEqual(res.messages, []);
    assert.equal(res.estimatedInputTokens, 0);
    assert.equal(res.budgetTokens, 3500);
    assert.equal(res.safety, 1.2);
    assert.equal(res.includedUserTurns, 0);
    assert.equal(res.droppedMessages, 0);
    assert.equal(res.truncated, false);
    assert.equal(res.overBudget, false);
    assert.equal(res.summaryText, "");
  }
  assert.deepEqual(selectWorkingSet().messages, []);
  // 只有 system 也等同于空输入
  const onlySystem = selectWorkingSet([{ role: "system", content: "人设" }]);
  assert.deepEqual(onlySystem.messages, []);
  assert.equal(onlySystem.includedUserTurns, 0);
});

test("少于 N 个用户回合全部保留，system 不进返回也不计入估算", () => {
  const system = { role: "system", content: "稳定人设".repeat(30) };
  const turns = [...turn(0, 20), ...turn(1, 20)];
  const input = [system, ...turns];
  const res = selectWorkingSet(input);
  assert.equal(res.messages.length, turns.length);
  assert.deepEqual(res.messages, turns);
  res.messages.forEach((m, i) => assert.equal(m, turns[i], "保持原对象引用"));
  assert.ok(!res.messages.includes(system));
  assert.equal(res.estimatedInputTokens, totalTokens(turns), "system 不参与估算");
  assert.equal(res.includedUserTurns, 2);
  assert.equal(res.droppedMessages, 0);
  assert.equal(res.truncated, false);
  assert.equal(res.overBudget, false);
  assert.equal(res.summaryText, "");
});

test("6 个用户回合只取最后 3 个：从倒数第 3 条 user 起到末尾", () => {
  const turns = [];
  for (let i = 0; i < 6; i++) turns.push(...turn(i, 30));
  const res = selectWorkingSet(turns);
  assert.equal(res.messages.length, 6, "3 个回合 × 2 条");
  assert.deepEqual(res.messages, turns.slice(6));
  assert.equal(res.messages[0], turns[6], "第一条是第 4 个回合的 user");
  assert.equal(res.messages[0].role, "user");
  assert.ok(!res.messages.includes(turns[5]), "更旧回合整回合丢掉");
  assert.equal(res.includedUserTurns, 3);
  assert.equal(res.droppedMessages, 6);
  assert.equal(res.truncated, true);
  assert.equal(res.overBudget, false);
  assert.equal(res.estimatedInputTokens, totalTokens(turns.slice(6)));
});

test("不足 N 条 user 时从 0 起：recentUserTurns=10 时 4 个回合全保留", () => {
  const turns = [];
  for (let i = 0; i < 4; i++) turns.push(...turn(i, 10));
  const res = selectWorkingSet(turns, { recentUserTurns: 10 });
  assert.deepEqual(res.messages, turns);
  assert.equal(res.includedUserTurns, 4);
  assert.equal(res.droppedMessages, 0);
  assert.equal(res.truncated, false);
});

test("recentUserTurns 可调：1 只取最后一个回合，2 取最后两个回合", () => {
  const turns = [];
  for (let i = 0; i < 4; i++) turns.push(...turn(i, 10));
  const one = selectWorkingSet(turns, { recentUserTurns: 1 });
  assert.deepEqual(one.messages, turns.slice(6));
  assert.equal(one.includedUserTurns, 1);
  assert.equal(one.droppedMessages, 6);
  const two = selectWorkingSet(turns, { recentUserTurns: 2 });
  assert.deepEqual(two.messages, turns.slice(4));
  assert.equal(two.includedUserTurns, 2);
  assert.equal(two.droppedMessages, 4);
});

test("返回原对象引用、原顺序，且不修改输入", () => {
  const turns = [];
  for (let i = 0; i < 4; i++) turns.push(...turn(i, 30));
  const snapshot = JSON.stringify(turns);
  const res = selectWorkingSet(turns);
  assert.notEqual(res.messages, turns);
  assert.equal(res.messages.length, turns.length - 2);
  res.messages.forEach((m, i) => assert.equal(m, turns[i + 2]));
  assert.equal(JSON.stringify(turns), snapshot, "输入不应被修改");
});

test("最近 3 回合里的工具调用组完整：每个 toolCall 都有 toolResult，没有孤立 toolResult", () => {
  const all = [];
  for (let i = 0; i < 6; i++) all.push(...toolTurn(i, 15));
  const res = selectWorkingSet(all);
  assert.equal(res.messages.length, 3 * 4);
  assert.equal(res.includedUserTurns, 3);
  assert.equal(res.messages[0], all[12], "从倒数第 3 个回合的 user 开始");
  assertToolGroupsClosed(res.messages);
  for (let i = 0; i < 4; i++) assert.ok(!res.messages.includes(all[i]), "更旧的回合整回合丢弃");
  assert.equal(res.droppedMessages, 12);
});

test("边界切开工具组时向前回退到安全起点：parallel toolCall 整组保留，无孤立 toolResult", () => {
  // 异常 transcript：user 被插在 assistant(toolCall) 和它的 toolResult 之间。
  const u0 = { role: "user", content: "先来", timestamp: 1 };
  const call = {
    role: "assistant", stopReason: "toolUse", timestamp: 2,
    content: [makeCall("c1"), makeCall("c2", "pet_pose", { state: "idle" })],
  };
  const u1 = { role: "user", content: "那再走一步", timestamp: 3 };
  const r1 = makeResult("c1");
  const r2 = makeResult("c2", "pet_pose");
  const aText = { role: "assistant", stopReason: "stop", timestamp: 4, content: [{ type: "text", text: "都办好了" }] };
  const u2 = { role: "user", content: "谢谢", timestamp: 5 };
  const a2 = { role: "assistant", stopReason: "stop", timestamp: 6, content: [{ type: "text", text: "不客气" }] };
  const input = [u0, call, u1, r1, r2, aText, u2, a2];
  // 倒数第 2 条 user 是 u1：从这里起会被切出两个孤立 toolResult，必须回退到 call。
  const res = selectWorkingSet(input, { recentUserTurns: 2 });
  assert.equal(res.messages[0], call, "回退到 assistant(toolCall) 所在的安全起点");
  assert.deepEqual(res.messages, input.slice(1));
  assert.ok(res.messages.includes(r1) && res.messages.includes(r2), "parallel 的两条 toolResult 都带上");
  assertToolGroupsClosed(res.messages);
  assert.equal(res.includedUserTurns, 2);
  assert.equal(res.droppedMessages, 1);
  assert.equal(res.estimatedInputTokens, totalTokens(input.slice(1)));
  // 同一输入按默认 3 回合（从 u0 起）本来就闭合，不丢任何消息。
  const all = selectWorkingSet(input);
  assert.deepEqual(all.messages, input);
  assert.equal(all.includedUserTurns, 3);
});

test("源 transcript 开头的孤立 toolResult 被剔除，不留在工作集里", () => {
  const orphan = makeResult("gone", "pet_move", "旧结果");
  const u1 = { role: "user", content: "你好", timestamp: 2 };
  const a1 = { role: "assistant", stopReason: "stop", timestamp: 3, content: [{ type: "text", text: "在" }] };
  const res = selectWorkingSet([orphan, u1, a1]);
  assert.deepEqual(res.messages, [u1, a1]);
  assert.ok(!res.messages.includes(orphan));
  assert.equal(res.messages[0].role, "user");
  assert.equal(res.includedUserTurns, 1);
  assert.equal(res.droppedMessages, 1);
  assert.equal(res.truncated, true);
  assertToolGroupsClosed(res.messages);
});

test("预算不够时丢最旧整回合：4 回合只留最后 2 回合", () => {
  const turns = [];
  for (let i = 0; i < 4; i++) turns.push(...turn(i, 100));
  const turnTokens = totalTokens(turns.slice(0, 2));
  const budget = Math.ceil((turnTokens * 2 + 10) * 1.2);
  const effective = Math.floor(budget / 1.2);
  assert.ok(turnTokens * 2 <= effective, "夹具：最后 2 回合放得下");
  assert.ok(turnTokens * 3 > effective, "夹具：3 个回合放不下");
  const res = selectWorkingSet(turns, { inputBudgetTokens: budget });
  assert.deepEqual(res.messages, turns.slice(4), "只留最后一个完整回合 + 前一个完整回合");
  assert.equal(res.messages[0], turns[4]);
  assert.equal(res.messages[0].role, "user", "起点必须是 user，不能从回合中间切");
  assert.equal(res.includedUserTurns, 2);
  assert.equal(res.droppedMessages, 4);
  assert.equal(res.truncated, true);
  assert.equal(res.overBudget, false);
  assert.equal(res.estimatedInputTokens, turnTokens * 2);
  assert.ok(res.estimatedInputTokens <= effective);
});

test("预算丢最旧整回合时，当前回合里的工具调用组保持完整", () => {
  const t0 = toolTurn(0, 40);
  const t1 = toolTurn(1, 40);
  const t2 = toolTurn(2, 40);
  const all = [...t0, ...t1, ...t2];
  const lastTwo = [...t1, ...t2];
  const lastTwoTokens = totalTokens(lastTwo);
  const budget = Math.ceil((lastTwoTokens + 5) * 1.2);
  const effective = Math.floor(budget / 1.2);
  assert.ok(lastTwoTokens <= effective, "夹具：最后 2 回合放得下");
  assert.ok(totalTokens(all) > effective, "夹具：3 个回合放不下");
  const res = selectWorkingSet(all, { inputBudgetTokens: budget });
  assert.deepEqual(res.messages, lastTwo);
  assert.equal(res.includedUserTurns, 2);
  assert.equal(res.droppedMessages, t0.length);
  assert.equal(res.overBudget, false);
  assert.equal(res.estimatedInputTokens, lastTwoTokens);
  assertToolGroupsClosed(res.messages);
  assert.ok(res.messages.includes(t1[1]) && res.messages.includes(t1[2]), "旧回合的 toolCall 与 toolResult 一起保留");
  assert.ok(res.messages.includes(t2[1]) && res.messages.includes(t2[2]), "当前回合的 toolCall 与 toolResult 都在");
  for (const m of t0) assert.ok(!res.messages.includes(m), "最旧回合整回合丢掉");
});

test("倒到只剩 1 个回合仍超预算：overBudget:true，整回合原样保留", () => {
  const t = toolTurn(0, 200);
  const res = selectWorkingSet(t, { inputBudgetTokens: 50 });
  assert.equal(res.overBudget, true);
  assert.deepEqual(res.messages, t);
  assert.equal(res.includedUserTurns, 1);
  assert.equal(res.droppedMessages, 0);
  assert.equal(res.truncated, false);
  assert.equal(res.budgetTokens, 50);
  assert.ok(res.estimatedInputTokens > Math.floor(50 / 1.2));
  assertToolGroupsClosed(res.messages);
});

test("多回合超预算：先丢最旧，只剩最后一个仍超 → overBudget 且不拆当前回合", () => {
  const t0 = toolTurn(0, 200);
  const t1 = toolTurn(1, 200);
  const res = selectWorkingSet([...t0, ...t1], { inputBudgetTokens: 50 });
  assert.deepEqual(res.messages, t1, "当前回合整回合保留，不截断");
  assert.equal(res.includedUserTurns, 1);
  assert.equal(res.droppedMessages, t0.length);
  assert.equal(res.truncated, true);
  assert.equal(res.overBudget, true);
  assertToolGroupsClosed(res.messages);
});

test("summaryText 原样返回并计入估算；超 400 token 只按 400 计", () => {
  const turns = [...turn(0, 20), ...turn(1, 20)];
  const small = "上次聊到青柠。";
  const r1 = selectWorkingSet(turns, { summaryText: small });
  assert.equal(r1.summaryText, small);
  assert.equal(r1.estimatedInputTokens, totalTokens(turns) + estimateTokens(small));
  const padded = `  ${small}  `;
  assert.equal(selectWorkingSet(turns, { summaryText: padded }).summaryText, padded, "原样返回，不 trim");
  assert.equal(selectWorkingSet(turns, { summaryText: padded }).estimatedInputTokens,
    totalTokens(turns) + estimateTokens(padded), "估算按原样 summaryText 的 estimateTokens");
  const big = "摘".repeat(1000);
  assert.ok(estimateTokens(big) > SUMMARY_TARGET_TOKENS);
  const r2 = selectWorkingSet(turns, { summaryText: big });
  assert.equal(r2.summaryText, big, "summaryText 返回原样，不在这里截");
  assert.equal(r2.estimatedInputTokens, totalTokens(turns) + SUMMARY_TARGET_TOKENS, "摘要估算封顶 400");
});

test("summaryForBudget：不超 400 token 原样返回，超出用 trimTextToTokens 截到 400 token 内", () => {
  assert.equal(summaryForBudget("短摘要"), "短摘要");
  assert.equal(summaryForBudget(""), "");
  assert.equal(summaryForBudget(null), "");
  const exact = "字".repeat(400);
  assert.equal(estimateTokens(exact), 400);
  assert.equal(summaryForBudget(exact), exact, "刚好 400 token 不截");
  const over = "字".repeat(401);
  const cut = summaryForBudget(over);
  assert.notEqual(cut, over);
  assert.ok(estimateTokens(cut) <= 400, "截断后必须 ≤ 400 token");
  assert.equal(cut, trimTextToTokens(over, 400), "用的就是 compaction 的 trimTextToTokens");
  const long = "旧摘要".repeat(500);
  const out = summaryForBudget(long);
  assert.ok(estimateTokens(out) <= 400);
  assert.ok(out.length < long.length);
  assert.match(out, /中段已压缩/, "保留 compaction 的截断标记");
});

test("summary 计入预算：同样预算下摘要会让工作集多丢一个旧回合", () => {
  const turns = [...turn(0, 220), ...turn(1, 220)];
  const allTokens = totalTokens(turns);
  const budget = Math.ceil((allTokens + 10) * 1.2);
  const effective = Math.floor(budget / 1.2);
  const without = selectWorkingSet(turns, { inputBudgetTokens: budget });
  assert.equal(without.includedUserTurns, 2, "无摘要时 2 回合都放得下");
  assert.equal(without.overBudget, false);
  const longSummary = "摘".repeat(400);
  const withSummary = selectWorkingSet(turns, { inputBudgetTokens: budget, summaryText: longSummary });
  assert.deepEqual(withSummary.messages, turns.slice(2), "摘要占了预算 → 丢最旧回合");
  assert.equal(withSummary.includedUserTurns, 1);
  assert.equal(withSummary.estimatedInputTokens, totalTokens(turns.slice(2)) + 400);
  assert.equal(withSummary.overBudget, false);
  assert.ok(withSummary.estimatedInputTokens <= effective);
});

test("摘要本身把单回合顶出预算：仍保留该回合并置 overBudget", () => {
  const t = turn(0, 10);
  const res = selectWorkingSet(t, { inputBudgetTokens: 200, summaryText: "摘".repeat(400) });
  assert.equal(res.overBudget, true);
  assert.deepEqual(res.messages, t);
  assert.equal(res.includedUserTurns, 1);
  assert.equal(res.estimatedInputTokens, totalTokens(t) + 400);
  assert.ok(res.estimatedInputTokens > Math.floor(200 / 1.2));
});

test("预算边界：estimated === effective 不丢，超出 1 token 才丢最旧回合", () => {
  const turns = [...turn(0, 50), ...turn(1, 50)];
  const total = totalTokens(turns);
  const exact = selectWorkingSet(turns, { inputBudgetTokens: total, safety: 1 });
  assert.equal(exact.includedUserTurns, 2);
  assert.equal(exact.overBudget, false);
  assert.equal(exact.estimatedInputTokens, total);
  const tight = selectWorkingSet(turns, { inputBudgetTokens: total - 1, safety: 1 });
  assert.equal(tight.includedUserTurns, 1);
  assert.equal(tight.overBudget, false);
  assert.deepEqual(tight.messages, turns.slice(2));
  assert.equal(tight.droppedMessages, 2);
});

test("选项：budgetTokens / safety 生效，0 或非法值回落默认", () => {
  const turns = [...turn(0, 20), ...turn(1, 20)];
  const def = selectWorkingSet(turns);
  assert.equal(def.budgetTokens, 3500);
  assert.equal(def.safety, 1.2);
  const custom = selectWorkingSet(turns, { inputBudgetTokens: 4000, safety: 1 });
  assert.equal(custom.budgetTokens, 4000);
  assert.equal(custom.safety, 1);
  assert.equal(selectWorkingSet(turns, { inputBudgetTokens: 0 }).budgetTokens, 3500);
  assert.equal(selectWorkingSet(turns, { safety: 0 }).safety, 1.2);
  assert.equal(selectWorkingSet(turns, { safety: -1 }).safety, 1.2);
  assert.equal(selectWorkingSet(turns, { recentUserTurns: 0 }).includedUserTurns, 2, "非法 recentUserTurns 回落 3");
});

test("没有 user 消息也安全：全保留、includedUserTurns=0；超预算照样 overBudget", () => {
  const a = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "你好" }] };
  const input = [{ role: "system", content: "人设" }, a];
  const res = selectWorkingSet(input);
  assert.deepEqual(res.messages, [a]);
  assert.equal(res.includedUserTurns, 0);
  assert.equal(res.droppedMessages, 0);
  assert.equal(res.overBudget, false);
  const tiny = selectWorkingSet([a], { inputBudgetTokens: 1 });
  assert.deepEqual(tiny.messages, [a]);
  assert.equal(tiny.overBudget, true);
});

test("availableToolNames：本轮工具面之外的旧 toolCall/toolResult 整组剔除，文本保留；输入不被修改", () => {
  const conv = [
    { role: "user", content: "你好～" },
    { role: "assistant", stopReason: "toolUse", content: [
      { type: "text", text: "先打个招呼" },
      makeCall("c1", "pet_pose", { state: "greet" }),
    ] },
    makeResult("c1", "pet_pose"),
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "嗨" }] },
    { role: "user", content: "你好" },
  ];
  const snapshot = JSON.stringify(conv);
  const res = selectWorkingSet(conv, { availableToolNames: [] });
  assert.equal(res.filteredToolMessages, 1, "只有 toolResult 被剔除；assistant 还有文本，保留");
  assert.equal(JSON.stringify(res.messages).includes("toolCall"), false);
  assert.equal(JSON.stringify(res.messages).includes("toolResult"), false);
  const kept = res.messages.find((m) => m.role === "assistant" && Array.isArray(m.content) && m.content[0].text === "先打个招呼");
  assert.ok(kept, "同一 assistant 的文本块保留");
  assert.equal(kept.stopReason, "stop", "去掉 toolCall 后 stopReason 改回 stop");
  assert.equal(res.messages.some((m) => m.content === "你好"), true);
  assert.equal(JSON.stringify(conv), snapshot, "不改输入");
  assertToolGroupsClosed(res.messages);
});

test("availableToolNames：本轮可用的工具组保留，其它族剔除；多工具调用里只留可用那个", () => {
  const conv = [
    { role: "user", content: "今天" },
    { role: "assistant", stopReason: "toolUse", content: [makeCall("a1", "pet_pose", { state: "greet" })] },
    makeResult("a1", "pet_pose"),
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "嗨" }] },
    { role: "user", content: "记住" },
    { role: "assistant", stopReason: "toolUse", content: [
      makeCall("b1", "bot_thread", { action: "add" }),
      makeCall("b2", "pet_pose", { state: "idle" }),
    ] },
    makeResult("b1", "bot_thread"),
    makeResult("b2", "pet_pose"),
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "记下了" }] },
  ];
  const res = selectWorkingSet(conv, { availableToolNames: ["pet_pose"] });
  assert.equal(res.filteredToolMessages, 1, "只丢了 bot_thread 的 toolResult；那条 assistant 还留着 pet_pose 调用");
  assert.equal(res.messages.some((m) => m.role === "toolResult" && m.toolName === "pet_pose"), true);
  assert.equal(JSON.stringify(res.messages).includes("bot_thread"), false);
  assert.equal(res.messages.some((m) => m.content === "记住"), true, "用户消息仍保留");
  assertToolGroupsClosed(res.messages);

  // 直接测 helper：混合 toolCall 的 assistant 只留可用 toolCall 与对应结果，不产生孤儿。
  const filtered = filterToolHistory(conv.slice(4), ["pet_pose"]);
  assert.equal(JSON.stringify(filtered).includes("bot_thread"), false);
  assert.equal(filtered.some((m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall" && b.name === "pet_pose")), true);
  assertToolGroupsClosed(filtered);
});

test("stripToolHistory：旧 run 的 toolCall/toolResult 一律不带，对话文本保留", () => {
  const conv = [
    ...toolTurn(1),
    ...turn(2),
  ];
  const res = selectWorkingSet(conv, { stripToolHistory: true });
  assert.equal(res.filteredToolMessages, 1, "旧 toolResult 被剔除；带文本的 assistant 保留成纯文本（toolCall 已被去掉）");
  assert.equal(JSON.stringify(res.messages).includes("toolCall"), false);
  assert.equal(JSON.stringify(res.messages).includes("toolResult"), false);
  assert.equal(res.messages.some((m) => m.content === "U1 " + "字".repeat(15)), true, "旧回合的 user 文本保留");
  assert.equal(res.messages.some((m) => m.role === "assistant" && m.content.some && m.content[0].text === "A1 " + "字".repeat(15)), true, "旧回合的最终 assistant 文本保留");
  assert.equal(res.messages.some((m) => m.content === "U2 " + "字".repeat(10)), true);
  assert.equal(selectWorkingSet(conv).filteredToolMessages, 0, "默认行为不变（单测/旧调用方）");
});

test("notFoundToolIds：只认 isError + `Tool x not found`，任何路由都剔除这类幽灵组", () => {
  const ghost = [
    { role: "user", content: "你好" },
    { role: "assistant", stopReason: "toolUse", content: [makeCall("g1", "pet_pose", { state: "greet" })] },
    { role: "toolResult", toolCallId: "g1", toolName: "pet_pose", isError: true, content: [{ type: "text", text: "Tool pet_pose not found" }] },
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "嗨" }] },
    { role: "user", content: "你转个圈" },
    ...turn(1),
  ];
  assert.deepEqual([...notFoundToolIds(ghost)], ["g1"]);
  assert.equal(notFoundToolIds([{ role: "toolResult", toolCallId: "x", toolName: "pet_pose", isError: false, content: [{ type: "text", text: "Tool pet_pose not found" }] }]).size, 0, "非 isError 不算");
  const pet = selectWorkingSet(ghost, { availableToolNames: ["pet_pose"] });
  assert.equal(JSON.stringify(pet.messages).includes("g1"), false, "即使 pet_pose 本轮可用，幽灵残留也不带");
  assert.equal(pet.filteredToolMessages, 2);
  assertToolGroupsClosed(pet.messages);
  assert.equal(pet.messages.some((m) => m.role === "assistant" && m.content[0].text === "嗨"), true);
});
