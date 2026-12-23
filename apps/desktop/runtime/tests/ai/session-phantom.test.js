"use strict";
// M1 修订回归 + B0.2：chat 档现在带 CORE（capability_search/pet_query/todo_list），不再是 tools=[]。
// 旧 pet_pose 调用因不在本轮工具面里被工作集过滤；模型仍调用时由幽灵护栏纠正后正常回答，不空转。
// 用真实 vendored pi-agent + 本机假 SSE 服务，只在 loopback。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createAiSession } = require("../../src/ai/session.js");
const { createHarness } = require("../../src/companion/harness.js");
const { createBotRuntime } = require("../../src/bot/tools.js");

function sseText(res, text) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const c of [
    { id: "test", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "test", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
  ]) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function sseToolCall(res, name, id) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const c of [
    { id: "test", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify({ state: "greet" }) } }] }, finish_reason: null }] },
    { id: "test", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
  ]) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}

function workDir(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-phantom-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model: "gate-model", baseUrl: `http://127.0.0.1:${port}`,
    thinkingLevel: "off", timeoutMs: 5000,
    features: { tools: true, images: false, contextWindow: 1024, maxTokens: 200 },
  }), "utf8");
  // 上一轮确实调用过 pet_pose / pet_say 的旧 transcript（真实用户数据的缩影）。
  const seeded = [
    { role: "user", content: [{ type: "text", text: "你好～" }] },
    { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call_old", name: "pet_pose", arguments: { state: "greet" } }] },
    { role: "toolResult", toolCallId: "call_old", toolName: "pet_pose", isError: false, content: [{ type: "text", text: "{\"ok\":true}" }] },
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "嗨，四哥！" }] },
  ];
  fs.writeFileSync(path.join(dir, "agent", "session.json"), JSON.stringify({ version: 2, messages: seeded }), "utf8");
  return dir;
}

function newSession(dir, extra = {}) {
  // 真实 bot 运行时（60 个 bot.defs）→ 工具数 ≥10 → B0.2 auto 阈值走 search，chat 只带 CORE。
  const bot = createBotRuntime({ userData: dir, approvals: null, log: () => {} });
  return createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ state: "idle", states: ["idle", "greet"] }), command: () => ({ ok: true }), on: () => {} },
    bot,
    ...extra,
  });
}

test("chat 档幽灵工具：旧 pet_pose 调用不进工作集；模型仍调用时纠正一次后正常回答，不空转", async () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { body = {}; }
      requests.push(body);
      if (requests.length === 1) sseToolCall(res, "pet_pose", "call_ghost");
      else sseText(res, "你好呀，我在。");
    });
  });
  const port = await listen(server);
  const dir = workDir(port);
  const runs = [];
  const toolResults = [];
  const session = newSession(dir, { runJournal: { add: (r) => runs.push(r) } });
  try {
    const snap = await session.snapshotForRun("稳定人设");
    const prepared = createHarness().prepareRun({ text: "你好", snapshot: snap });
    assert.equal(prepared.spec.kind, "chat", "「你好」走 chat 档");
    assert.deepEqual(prepared.tools.map((t) => t.name).sort(), ["capability_search", "pet_query", "todo_list"], "chat 只带 CORE，不是 tools=[]");
    assert.equal(prepared.tools.some((t) => t.name === "pet_pose"), false, "chat 的 CORE 里没有 pet_pose");
    assert.equal(prepared.workingSet.filteredToolMessages > 0, true, "旧 pet 工具组不在本轮工具面 → 被工作集过滤");
    const r = await session.prompt({
      text: "你好", system: "稳定人设", prepared, source: "chat", originKey: "chat",
      onToolResult: (name) => toolResults.push(name),
    });
    assert.equal(r.ok, true);
    assert.equal(r.text, "你好呀，我在。", "纠正后拿到正常正文");
    assert.equal(requests.length, 2, "一次幽灵调用 → 纠正一次 → 第二次直接回答（不是 20 轮）");
    const first = JSON.stringify(requests[0]);
    assert.equal(first.includes("pet_pose"), false, "第一次请求的工作集不带本轮不可用的旧工具调用");
    assert.match(JSON.stringify(requests[1]), /不在本轮可用的工具里/, "第二次请求带宿主纠正提示");
    assert.deepEqual(toolResults, [], "幽灵调用不进工作日志（不触发 onToolResult）");
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "agent", "session.json"), "utf8"));
    const texts = saved.messages.map((m) => JSON.stringify(m)).join("\n");
    assert.equal(texts.includes("系统提示"), false, "synthetic 纠正提示不进 canonical transcript");
    assert.equal(saved.messages.filter((m) => m.role === "assistant" && JSON.stringify(m).includes("call_ghost")).length, 1, `本轮只落一条幽灵调用记录：${JSON.stringify(saved.messages)}`);
    const run = runs.at(-1);
    assert.equal(run.modelTurns, 2);
    assert.equal(run.phantomToolCalls, 1);
    assert.equal(run.toolAttempts, 1);
    assert.equal(run.toolCalls, 0);
  } finally {
    session.dispose();
    server.close();
  }
});

test("chat 档幽灵工具一直不改：纠正一次后仍调用 → 立即收束，不无限空转", async () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      requests.push(1);
      sseToolCall(res, "pet_pose", `call_${requests.length}`);
    });
  });
  const port = await listen(server);
  const dir = workDir(port);
  const runs = [];
  const session = newSession(dir, { runJournal: { add: (r) => runs.push(r) } });
  try {
    const snap = await session.snapshotForRun("稳定人设");
    const prepared = createHarness().prepareRun({ text: "你好", snapshot: snap });
    const started = Date.now();
    const r = await session.prompt({ text: "你好", system: "稳定人设", prepared, source: "chat", originKey: "chat" });
    assert.equal(r.ok, true);
    assert.equal(requests.length, 2, "第二次幽灵调用即收束（幽灵护栏，不靠轮数上限）");
    assert.equal(Date.now() - started < 3000, true);
    assert.equal(r.text, "……", "没有正文时退回既有兜底文案");
    const run = runs.at(-1);
    assert.equal(run.modelTurns, 2);
    assert.equal(run.phantomToolCalls, 2);
    assert.equal(run.status, "done");
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "agent", "session.json"), "utf8"));
    assert.equal(JSON.stringify(saved).includes("系统提示"), false, "synthetic 提示不进 transcript");
  } finally {
    session.dispose();
    server.close();
  }
});
