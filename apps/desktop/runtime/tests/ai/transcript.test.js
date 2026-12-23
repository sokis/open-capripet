"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  canonicalizeMessages, hydrateMessages, loadTranscript, saveTranscript,
} = require("../../src/ai/transcript.js");

function usage() {
  return {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

test("canonical 只保留 user/assistant/toolResult，剥掉 system、thinking 与签名", () => {
  const out = canonicalizeMessages([
    { role: "system", content: "提示词", timestamp: 0 },
    { role: "user", content: [{ type: "text", text: "你好" }], timestamp: 1 },
    {
      role: "assistant", timestamp: 2, stopReason: "toolUse", usage: usage(),
      api: "anthropic-messages", provider: "fixture", model: "fixture-model",
      content: [
        { type: "thinking", thinking: "推理", thinkingSignature: "s1" },
        { type: "text", text: "我看看", textSignature: "s2" },
        { type: "toolCall", id: "c1", name: "pet_move", arguments: { x: 1, y: 2 }, thoughtSignature: "s3" },
      ],
    },
    {
      role: "toolResult", toolCallId: "c1", toolName: "pet_move", isError: false, timestamp: 3,
      content: [{ type: "text", text: "{\"ok\":true}" }],
    },
  ]);
  assert.equal(out.some((m) => m.role === "system"), false);
  const assistant = out.find((m) => m.role === "assistant");
  assert.equal(assistant.content.some((c) => c.type === "thinking"), false);
  assert.equal(JSON.stringify(out).includes("s1"), false);
  assert.equal(assistant.content.some((c) => c.type === "toolCall" && c.id === "c1"), true);
  assert.equal(out.some((m) => m.role === "toolResult" && m.toolCallId === "c1"), true);
});

test("hydrate 补回 pi agent 需要的 assistant 字段，跨 provider 可读", () => {
  const [assistant] = hydrateMessages([{
    role: "assistant", stopReason: "stop", timestamp: 1,
    content: [{ type: "text", text: "你好" }],
  }]);
  assert.equal(assistant.api, "openai-completions");
  assert.equal(assistant.provider, "history");
  assert.equal(assistant.model, "history");
  assert.ok(assistant.usage && assistant.usage.totalTokens === 0);
});

test("孤立 toolResult 被丢弃；save/load round-trip 仍是 canonical", () => {
  const canonical = canonicalizeMessages([
    { role: "toolResult", toolCallId: "ghost", toolName: "x", content: [{ type: "text", text: "ghost" }], timestamp: 1 },
    { role: "user", content: "好", timestamp: 2 },
  ]);
  assert.equal(canonical.length, 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-transcript-"));
  const file = path.join(dir, "session.json");
  const saved = saveTranscript(file, [
    { role: "system", content: "system 不落盘" },
    { role: "user", content: "问题", timestamp: 1 },
  ]);
  assert.equal(saved.ok, true);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.version, 2);
  assert.equal(raw.messages[0].role, "user");
  const loaded = loadTranscript(file);
  assert.equal(loaded.length, 1);
});
