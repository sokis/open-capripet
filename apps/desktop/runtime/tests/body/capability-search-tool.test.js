"use strict";
// B0.2 集成：capability_search 是真实工具；默认 chat 只带 CORE；搜索后下一轮 context.tools 真的多出该能力 tools；
// 真实 vendored pi-agent + 本机假 SSE 服务（只 loopback）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createAiSession } = require("../../src/ai/session.js");
const { createHarness } = require("../../src/companion/harness.js");
const { createBodySurface, CORE_TOOL_NAMES } = require("../../src/body/surface.js");
const { createInitialBodyRegistry } = require("../../src/body/snapshot.js");
const { createBotRuntime } = require("../../src/bot/tools.js");
const { toolContract } = require("../../src/bot/tool-contracts.js");
const { promptSections } = require("../../src/ai/prompt-context.js");
const { estimateTokens } = require("../../src/ai/compaction.js");

function sseText(res, text) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const c of [
    { id: "t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
  ]) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function sseToolCall(res, name, args, id) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const c of [
    { id: "t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
    { id: "t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
  ]) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

const toolNames = (body) => (Array.isArray(body && body.tools) ? body.tools : []).map((t) => (t.function && t.function.name) || t.name);
const systemText = (body) => (Array.isArray(body && body.messages) ? body.messages : [])
  .filter((m) => m && (m.role === "system" || m.role === "developer"))
  .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");

/** 起一个假 SSE 服务：responder(n, body, res) 决定第 n 个请求怎么回。 */
async function startServer(responder) {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = {}; try { body = JSON.parse(raw); } catch { body = {}; }
      bodies.push(body);
      responder(bodies.length, body, res);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, bodies, port: server.address().port };
}

function makeDir(port, { contextWindow = 8000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "body-search-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model: "gate-model", baseUrl: `http://127.0.0.1:${port}`,
    thinkingLevel: "off", timeoutMs: 5000,
    features: { tools: true, images: false, contextWindow, maxTokens: 800 },
  }), "utf8");
  return dir;
}

function makeStack(dir, extra = {}) {
  const bot = createBotRuntime({ userData: dir, approvals: null, log: () => {} });
  const surface = createBodySurface({ featureOn: () => true, ...(extra.surface || {}) });
  const harness = createHarness({ surface });
  const runs = [];
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ states: ["idle", "walk"] }), command: () => ({ ok: true }), on: () => {} },
    bot, bodySurface: surface, runJournal: { add: (r) => runs.push(r) },
    ...(extra.session || {}),
  });
  return { bot, surface, harness, session, runs };
}

test("默认 chat：只带 CORE（capability_search + pet_query + todo_list），不再是 tools=[]；route 文案不再说没有工具", async () => {
  const srv = await startServer((n, body, res) => sseText(res, "嗯，我在。"));
  const dir = makeDir(srv.port);
  const { session, harness, surface } = makeStack(dir);
  try {
    const snap = await session.snapshotForRun("人设");
    const prepared = harness.prepareRun({ text: "今天好累啊", snapshot: snap });
    assert.equal(prepared.spec.kind, "chat");
    assert.deepEqual(prepared.tools.map((t) => t.name).sort(), [...CORE_TOOL_NAMES].sort());
    const r = await session.prompt({ text: "今天好累啊", system: "人设", prepared, source: "chat", originKey: "chat" });
    assert.equal(r.ok, true);
    assert.equal(srv.bodies.length, 1, "chat 一次模型请求");
    assert.deepEqual(toolNames(srv.bodies[0]).sort(), [...CORE_TOOL_NAMES].sort(), "请求里只声明 CORE 的 3 个工具");
    assert.equal(srv.bodies[0].tools.length <= 5, true, "CORE ≤5");
    const sys = systemText(srv.bodies[0]);
    assert.equal(/只聊天|没有可调用的工具/.test(sys), false, "prompt-context 不再说没有工具");
    assert.match(sys, /capability_search/, "route 文案指向 capability_search");
    assert.match(sys, /【能力域】/, "sections 里带能力域摘要（≤100 token）");
    assert.deepEqual(surface.debug().activated, []);
  } finally { session.dispose(); srv.server.close(); }
});

test("搜索 → 下一轮 context.tools 真的多出该能力 tools → 调用已装载工具（非幽灵）→ 收尾", async () => {
  const srv = await startServer((n, body, res) => {
    if (n === 1) return sseToolCall(res, "capability_search", { query: "文件" }, "call_search");
    if (n === 2) return sseToolCall(res, "workspace_list", {}, "call_ws");
    return sseText(res, "我查到了，工作区可以这样看。");
  });
  const dir = makeDir(srv.port);
  const { session, harness, surface, runs } = makeStack(dir);
  try {
    const snap = await session.snapshotForRun("人设");
    const prepared = harness.prepareRun({ text: "今天好累啊", snapshot: snap });
    const r = await session.prompt({ text: "今天好累啊", system: "人设", prepared, source: "chat", originKey: "chat" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.text, "我查到了，工作区可以这样看。");
    assert.equal(srv.bodies.length, 3, "search → loaded tool → answer");
    assert.deepEqual(toolNames(srv.bodies[0]).sort(), [...CORE_TOOL_NAMES].sort(), "第 1 次请求只有 CORE");
    const second = toolNames(srv.bodies[1]);
    for (const name of ["workspace_list", "workspace_read", "workspace_write", "user_folder_list", "user_folder_read"]) {
      assert.ok(second.includes(name), `第 2 次请求 context.tools 应含 ${name}`);
    }
    assert.ok(second.includes("capability_search"), "CORE 仍在");
    assert.equal(second.length, 3 + 5, "CORE 4 + ACTIVATED 5 个工具");
    assert.equal(srv.bodies[1].tools.length, 3 + 5, "真的写进了 provider 请求的 tools");
    assert.deepEqual(surface.debug().activated, ["workspace"]);
    assert.equal(surface.debug().activatedTools.includes("workspace_list"), true);
    const run = runs.at(-1);
    assert.equal(run.status, "done");
    assert.equal(run.toolCalls, 2, "capability_search + workspace_list 都真的执行了");
    assert.equal(run.toolAttempts, 2);
    assert.equal(run.phantomToolCalls, undefined, "已装载工具不算幽灵调用");
    assert.equal(run.modelTurns, 3);
    assert.equal(run.route, "chat");
  } finally { session.dispose(); srv.server.close(); }
});

test("reset 清空 ACTIVATED：下一轮回到只有 CORE；此前已装载工具不再出现", async () => {
  let phase = "search";
  const srv = await startServer((n, body, res) => {
    if (phase === "search") return n === 1 ? sseToolCall(res, "capability_search", { query: "待办" }, "call_s") : sseText(res, "好");
    return sseText(res, "好");
  });
  const dir = makeDir(srv.port);
  const { session, harness, surface } = makeStack(dir);
  try {
    const snap = await session.snapshotForRun("人设");
    const first = harness.prepareRun({ text: "今天好累啊", snapshot: snap });
    await session.prompt({ text: "今天好累啊", system: "人设", prepared: first, source: "chat", originKey: "chat" });
    assert.deepEqual(surface.debug().activated, ["assistant.todo"]);
    assert.ok(toolNames(srv.bodies.at(-1)).includes("todo_update"), "搜索后面板已有 todo_update");
    const reset = session.reset();
    assert.equal(reset.ok, true);
    assert.deepEqual(surface.debug().activated, [], "reset 清空 ACTIVATED");
    assert.equal(surface.debug().lastResetReason, "reset");
    phase = "plain";
    const snap2 = await session.snapshotForRun("人设");
    const second = harness.prepareRun({ text: "今天好累啊", snapshot: snap2 });
    await session.prompt({ text: "今天好累啊", system: "人设", prepared: second, source: "chat", originKey: "chat" });
    const lastTools = toolNames(srv.bodies.at(-1));
    assert.deepEqual(lastTools.sort(), [...CORE_TOOL_NAMES].sort(), "reset 后只有 CORE");
    assert.equal(lastTools.includes("todo_update"), false);
  } finally { session.dispose(); srv.server.close(); }
});

test("provider / 模型变化 → ensure 重建时清空 ACTIVATED（lastResetReason=provider）", async () => {
  const srv = await startServer((n, body, res) => sseText(res, "好"));
  const dir = makeDir(srv.port);
  const { session, harness, surface } = makeStack(dir);
  try {
    const snap = await session.snapshotForRun("人设");
    const prepared = harness.prepareRun({ text: "今天好累啊", snapshot: snap });
    await session.prompt({ text: "今天好累啊", system: "人设", prepared, source: "chat", originKey: "chat" });
    assert.deepEqual(surface.search({ query: "待办" }).newlyLoaded, ["assistant.todo"]);
    assert.equal(surface.debug().activated.length, 1);
    // 换模型 → ensure 重建 → surface.reset("provider")。
    const cfgFile = path.join(dir, "agent", "ai.json");
    const cfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
    cfg.model = "gate-model-2";
    fs.writeFileSync(cfgFile, JSON.stringify(cfg), "utf8");
    await session.snapshotForRun("人设");
    assert.equal(surface.debug().lastResetReason, "provider");
    assert.deepEqual(surface.debug().activated, []);
  } finally { session.dispose(); srv.server.close(); }
});

test("compaction 后清空 ACTIVATED（下次重新搜）：长历史小窗口一次 run 后 lastResetReason=compaction", async () => {
  const srv = await startServer((n, body, res) => {
    if (n === 1) return sseToolCall(res, "capability_search", { query: "待办" }, "call_c");
    return sseText(res, "好");
  });
  const dir = makeDir(srv.port, { contextWindow: 1536 });
  const seeded = [{ role: "user", content: [{ type: "text", text: "记住暗号：青柠" }] }];
  for (let i = 0; i < 40; i += 1) {
    seeded.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: `历史${i}：${"旧内容".repeat(20)}` }] });
    seeded.push({ role: "user", content: [{ type: "text", text: `继续${i}` }] });
  }
  fs.writeFileSync(path.join(dir, "agent", "session.json"), JSON.stringify({ version: 2, messages: seeded }), "utf8");
  const { session, harness, surface } = makeStack(dir);
  try {
    const snap = await session.snapshotForRun("人设");
    const prepared = harness.prepareRun({ text: "今天好累啊", snapshot: snap });
    const r = await session.prompt({ text: "今天好累啊", system: "人设", prepared, source: "chat", originKey: "chat" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(srv.bodies.length >= 2, true, "至少搜索 + 收尾");
    assert.equal(surface.debug().lastResetReason, "compaction", "压缩掉了发现那几轮消息 → 清空 ACTIVATED");
    assert.deepEqual(surface.debug().activated, []);
    assert.equal(fs.existsSync(path.join(dir, "agent", "session-summary.json")), true);
  } finally { session.dispose(); srv.server.close(); }
});

test("capability_search 契约 + toolset 执行闭包：query/group/limit 返回 hits/loaded/note；空 query → overview", async () => {
  const srv = await startServer((n, body, res) => sseText(res, "好"));
  const dir = makeDir(srv.port);
  const { session } = makeStack(dir);
  try {
    const c = toolContract("capability_search");
    assert.ok(c, "capability_search 已在 tool-contracts 注册");
    assert.equal(c.risk, "low");
    assert.equal(c.policy, "allow");
    assert.equal(c.category, "meta");
    assert.equal(c.parameters.type, "object");
    assert.ok(c.parameters.properties.query && c.parameters.properties.group && c.parameters.properties.limit);
    const snap = await session.snapshotForRun("人设");
    const tool = snap.tools.find((t) => t.name === "capability_search");
    assert.ok(tool, "buildTools 装配了 capability_search 执行闭包");
    const out = await tool.execute("call_1", { query: "待办", limit: 3 });
    assert.equal(out.details.ok, true);
    assert.equal(out.details.hits[0].id, "assistant.todo");
    assert.ok(Array.isArray(out.details.loaded) && out.details.loaded.includes("assistant.todo"));
    assert.ok(out.details.loadedTools.includes("todo_update"));
    const ov = await tool.execute("call_2", { query: "" });
    assert.equal(ov.details.mode, "overview");
    assert.equal(ov.details.hits.length, 5);
    assert.equal(ov.details.hits[0].kind, "group");
    const miss = await tool.execute("call_3", { query: "完全不存在zzz" });
    assert.deepEqual(miss.details.hits, []);
    assert.match(String(miss.details.note || ""), /可用域/);
  } finally { session.dispose(); srv.server.close(); }
});

test("prompt-context：chat 不再写「没有可调用的工具」；tools=false 仍明确关闭", () => {
  const chat = promptSections({}, { tools: true }, { kind: "chat" });
  assert.equal(/只聊天|没有可调用的工具/.test(String(chat.route || "")), false);
  assert.match(String(chat.route || ""), /capability_search/);
  const off = promptSections({}, { tools: false }, { kind: "chat" });
  assert.match(String(off.capabilities || ""), /工具调用当前已关闭/);
  assert.equal(off.route, undefined, "工具关闭时不写 chat route 文案");
});
test("能力域摘要：由 surface 的 enabled 域生成，≤100 token；未注入 surface 时不上屏", () => {
  const surface = createBodySurface({ featureOn: () => true });
  const withDomains = promptSections({}, { tools: true }, { kind: "chat" }, surface);
  assert.match(String(withDomains.capabilityDomains || ""), /【能力域】/);
  assert.match(String(withDomains.capabilityDomains || ""), /pet 宠物/);
  assert.ok(estimateTokens(withDomains.capabilityDomains) <= 100, "能力域摘要 ≤100 token");
  const reg = createInitialBodyRegistry();
  reg.removeProvider("host.memory");
  const noMem = createBodySurface({ registry: reg, featureOn: () => true });
  const restricted = promptSections({}, { tools: true }, { kind: "chat" }, noMem).capabilityDomains;
  assert.equal(restricted.includes("memory 记忆"), false, "没有 enabled 能力的域不列");
  assert.equal(promptSections({}, { tools: true }, { kind: "chat" }).capabilityDomains, undefined, "未注入 surface（如例程旧路径）不凭空生成");
});