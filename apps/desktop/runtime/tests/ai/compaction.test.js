"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { planCompaction, estimateTokens, withSummarySection } = require("../../src/ai/compaction.js");

function oldConversation() {
  const messages = [{ role: "system", content: "稳定人设", timestamp: 0 }];
  messages.push({ role: "user", content: "记住暗号：青柠", timestamp: 1 });
  for (let i = 0; i < 60; i++) {
    messages.push({
      role: "assistant", stopReason: "stop", timestamp: 2 + i * 2,
      content: [{ type: "text", text: `历史回复${i}：${"很长的一段旧内容".repeat(6)}` }],
    });
    messages.push({ role: "user", content: `继续${i}`, timestamp: 3 + i * 2 });
  }
  return messages;
}

test("按模型窗口裁剪：旧事实进摘要，保留最近消息", () => {
  const messages = oldConversation();
  const plan = planCompaction(messages, {
    contextWindow: 1024, maxTokens: 200, previousSummary: "", minKeep: 4,
  });
  assert.ok(plan.dropped.length > 0);
  assert.ok(plan.kept.length >= 4, "至少尝试保留最近 4 条");
  assert.ok(plan.kept.length < messages.length - 1);
  assert.match(plan.summary, /青柠/, "最旧的用户事实要进入摘要");
  assert.equal(plan.system.role, "system");
  const withSection = withSummarySection(plan.system, plan.summary);
  assert.match(withSection.sections.history, /更早对话摘要/);
  assert.match(withSection.sections.history, /青柠/);
  assert.match(plan.summary, /继续0/, "丢掉的历史对话也进摘要");
});

test("工具调用与结果整组丢弃，不会留下孤立 toolResult", () => {
  const messages = [
    { role: "system", content: "人设", timestamp: 0 },
    { role: "user", content: "走", timestamp: 1 },
    { role: "assistant", stopReason: "toolUse", timestamp: 2, content: [{ type: "toolCall", id: "c1", name: "pet_move", arguments: { x: 1, y: 2 } }] },
    { role: "toolResult", toolCallId: "c1", toolName: "pet_move", content: [{ type: "text", text: "{\"ok\":true}" }], isError: false, timestamp: 3 },
    { role: "user", content: "记住了吗", timestamp: 4 },
    { role: "assistant", stopReason: "stop", timestamp: 5, content: [{ type: "text", text: "记住了" }] },
  ];
  const plan = planCompaction(messages, {
    contextWindow: 1024, maxTokens: 200, previousSummary: "", minKeep: 1,
    maxMessages: 2,
  });
  assert.equal(plan.kept[0].role !== "toolResult", true, "开头不能是孤立 toolResult");
  const droppedIds = plan.dropped.flatMap((m) => m.content && Array.isArray(m.content)
    ? m.content.filter((c) => c.type === "toolCall").map((c) => c.id) : []);
  const droppedResults = plan.dropped.filter((m) => m.role === "toolResult").map((m) => m.toolCallId);
  assert.deepEqual(droppedResults, droppedIds, "工具调用和结果一起进摘要");
  assert.match(plan.summary, /pet_move/);
});

test("估算器：中文按字计，英文按 4 字符 1 token", () => {
  assert.ok(estimateTokens("中文四个字") >= 5);
  assert.equal(estimateTokens("abcd"), 1);
  assert.ok(estimateTokens("a".repeat(40)) <= 12);
});

test("摘要不被无限放大：多次压缩仍有上限", () => {
  let summary = "";
  for (let i = 0; i < 10; i++) {
    const msgs = [{ role: "user", content: `第${i}批事实：${"青柠".repeat(30)}` }];
    const plan = planCompaction([{ role: "system", content: "人设", timestamp: 0 }, ...msgs], {
      contextWindow: 1024, maxTokens: 200, previousSummary: summary, minKeep: 0, maxMessages: 1,
    });
    summary = plan.summary;
    assert.ok(plan.kept.length <= 1);
  }
  assert.ok(estimateTokens(summary) <= 200, `摘要 token 应受控，实际 ${estimateTokens(summary)}`);
});
