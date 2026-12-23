"use strict";
// B0.3：pet_play_action 契约 / capability / CORE 不变（deferred）/ 搜索→装载→调用闭环 / ack 被拒 code。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createAiSession, buildTools } = require("../../src/ai/session.js");
const { createHarness } = require("../../src/companion/harness.js");
const { createBodySurface, CORE_TOOL_NAMES } = require("../../src/body/surface.js");
const { buildInitialBodySnapshot } = require("../../src/body/snapshot.js");
const { createBodyActuator } = require("../../src/body/actuator.js");
const { createBotRuntime } = require("../../src/bot/tools.js");
const { toolContract } = require("../../src/bot/tool-contracts.js");
const actionsMod = require("../../src/pack-load/actions.js");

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

function makeDir(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "body-play-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model: "gate-model", baseUrl: `http://127.0.0.1:${port}`,
    thinkingLevel: "off", timeoutMs: 5000,
    features: { tools: true, images: false, contextWindow: 8000, maxTokens: 800 },
  }), "utf8");
  return dir;
}

test("B0.3 契约 / capability：low allow、pet.action 挂 pet_play_action（ack）；CORE 不变仍 deferred", () => {
  const c = toolContract("pet_play_action");
  assert.ok(c, "pet_play_action 已登记");
  assert.equal(c.risk, "low");
  assert.equal(c.policy, "allow");
  const snap = buildInitialBodySnapshot();
  const petAction = snap.find((x) => x.id === "pet.action");
  assert.deepEqual(petAction.tools, [{ tool: "pet_play_action", kind: "act", family: "pet", ack: true }]);
  assert.equal(CORE_TOOL_NAMES.includes("pet_play_action"), false, "pet_play_action 不进 CORE");
  assert.deepEqual([...CORE_TOOL_NAMES], ["capability_search", "pet_query", "todo_list"]);

  const actions = [{ id: "surf", label: "踏浪冲浪", states: ["surf"], extension: "poseidon-dlc" }];
  const surface = createBodySurface({
    featureOn: () => true,
    getActions: () => actions,
    getExtensions: () => [{ id: "poseidon-dlc", name: "海王 · 海底资料片", enabled: true }],
  });
  assert.deepEqual(surface.plan([]).names, [...CORE_TOOL_NAMES], "默认 chat 只带 CORE");
  assert.equal(surface.plan([]).names.includes("pet_play_action"), false);
  const r = surface.search({ query: "海底冲浪" });
  const hit = r.hits.find((h) => h.id === "pet.action");
  assert.ok(hit, "「海底冲浪」命中 pet.action");
  assert.deepEqual(hit.tools, ["pet_play_action"]);
  assert.ok(r.newlyLoaded.includes("pet.action"));
  assert.ok(r.loadedTools.includes("pet_play_action"));
  assert.ok(surface.toolNamesFor({ prefetch: [] }).includes("pet_play_action"), "搜索后下一轮工具面才有它");
  surface.reset("after");
  assert.equal(surface.toolNamesFor({ prefetch: [] }).includes("pet_play_action"), false, "reset 后清空 ACTIVATED");
});

test("packHost.findAction 优先查有效动作目录（基础 + 已启用 DLC）", () => {
  const host = {
    config: { actions: [{ id: "cheer" }, { id: "surf", extension: "poseidon-dlc" }] },
    bundle: { pack: { actions: { actions: [{ id: "cheer" }] } } },
    actions: actionsMod.actions,
    findAction: actionsMod.findAction,
  };
  assert.equal(host.findAction("surf").id, "surf", "DLC 动作能通过 findAction 校验");
  assert.equal(host.findAction("cheer").id, "cheer");
  assert.equal(host.findAction("nope"), null);
  const noConfig = {
    bundle: { pack: { actions: { actions: [{ id: "cheer" }] } } },
    actions: actionsMod.actions,
    findAction: actionsMod.findAction,
  };
  assert.equal(noConfig.findAction("cheer").id, "cheer", "config 未就绪回退基础目录");
  assert.equal(noConfig.findAction("surf"), null);
});

test("buildTools：pet_play_action → actuator.play；未接线 → E_ACTUATOR_UNAVAILABLE；被拒带 code", async () => {
  const sent = [];
  const actuator = createBodyActuator({
    findAction: (id) => (id === "cheer" ? { id: "cheer", label: "欢呼" } : null),
    sendAction: (cmd) => { sent.push(cmd); return true; },
    timeoutMs: 500,
  });
  const petControl = { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }) };
  const counter = { count: 0, sayTexts: [], actionTypes: [] };
  const built = buildTools(petControl, counter, null, undefined, { petPlayAction: (id) => actuator.play(id) });
  const tool = built.find((t) => t.name === "pet_play_action");
  assert.ok(tool, "buildTools 装配了 pet_play_action");

  const pending = tool.execute("call_ok", { actionId: "cheer" });
  assert.equal(sent.length, 1, "execute 立即下发 pet:cmd");
  actuator.ack({ requestId: sent[0].requestId, ok: true, code: null });
  const out = await pending;
  assert.equal(out.isError, undefined);
  assert.deepEqual(out.details, { ok: true, accepted: true, code: null, actionId: "cheer", requestId: sent[0].requestId });
  assert.match(out.content[0].text, /"accepted":true/);

  const refused = tool.execute("call_cd", { actionId: "cheer" });
  assert.equal(sent.length, 2);
  actuator.ack({ requestId: sent[1].requestId, ok: false, code: "cooldown" });
  const rejected = await refused;
  assert.equal(rejected.details.ok, false);
  assert.equal(rejected.details.accepted, false);
  assert.equal(rejected.details.code, "cooldown");
  assert.match(rejected.details.message, /冷却/);
  assert.equal(rejected.isError, undefined, "仲裁被拒是正常工具结果，不是异常");

  const unknown = await tool.execute("call_unknown", { actionId: "nope" });
  assert.equal(unknown.details.code, "unknown");
  assert.equal(unknown.details.accepted, false);
  assert.equal(sent.length, 2, "未知 id 不下发");

  const unwired = buildTools(petControl, counter, null, undefined, {}).find((t) => t.name === "pet_play_action");
  const none = await unwired.execute("call_none", { actionId: "cheer" });
  assert.equal(none.details.ok, false);
  assert.equal(none.details.accepted, false);
  assert.equal(none.details.code, "E_ACTUATOR_UNAVAILABLE");
});

test("闭环：默认 chat 只有 CORE → capability_search 装载 pet_play_action → 调用 → ack → 收尾", async () => {
  const srv = await startServer((n, body, res) => {
    if (n === 1) return sseToolCall(res, "capability_search", { query: "海底冲浪" }, "call_search");
    if (n === 2) return sseToolCall(res, "pet_play_action", { actionId: "surf" }, "call_play");
    return sseText(res, "好，给你踏浪冲浪。");
  });
  const dir = makeDir(srv.port);
  const actions = [{ id: "surf", label: "踏浪冲浪", states: ["surf"], extension: "poseidon-dlc" }];
  const surface = createBodySurface({
    featureOn: () => true,
    getActions: () => actions,
    getExtensions: () => [{ id: "poseidon-dlc", name: "海王 · 海底资料片", enabled: true }],
  });
  const sent = [];
  let actuator = null;
  actuator = createBodyActuator({
    findAction: (id) => actions.find((a) => a.id === id) || null,
    sendAction: (cmd) => {
      sent.push(cmd);
      setTimeout(() => actuator.ack({ requestId: cmd.requestId, ok: true, code: null }), 1);
      return true;
    },
    timeoutMs: 800,
  });
  const bot = createBotRuntime({ userData: dir, approvals: null, log: () => {} });
  const harness = createHarness({ surface });
  const runs = [];
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} },
    bot, bodySurface: surface, bodyActuator: actuator,
    runJournal: { add: (r) => runs.push(r) },
  });
  try {
    const snap = await session.snapshotForRun("人设");
    const prepared = harness.prepareRun({ text: "今天好累啊", snapshot: snap });
    assert.equal(prepared.spec.kind, "chat");
    assert.deepEqual(prepared.tools.map((t) => t.name).sort(), [...CORE_TOOL_NAMES].sort());
    const r = await session.prompt({ text: "今天好累啊", system: "人设", prepared, source: "chat", originKey: "chat" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.text, "好，给你踏浪冲浪。");
    assert.equal(srv.bodies.length, 3, "search → loaded tool → answer");
    assert.deepEqual(toolNames(srv.bodies[0]).sort(), [...CORE_TOOL_NAMES].sort(), "第 1 次请求只有 CORE");
    assert.equal(toolNames(srv.bodies[1]).includes("pet_play_action"), true, "搜索后下一轮带 pet_play_action");
    assert.equal(toolNames(srv.bodies[2]).includes("pet_play_action"), true, "调用这一轮仍带");
    assert.equal(sent.length, 1, "只下发一次 pet:cmd action");
    assert.equal(sent[0].type, "action");
    assert.equal(sent[0].id, "surf");
    assert.equal(sent[0].source, "agent");
    assert.equal(typeof sent[0].requestId, "string");
    assert.equal("ignoreBusy" in sent[0], false);
    assert.equal("force" in sent[0], false);
    const playResult = srv.bodies[2].messages.filter((m) => m && m.role === "tool").map((m) => JSON.parse(m.content)).find((x) => x.actionId === "surf");
    assert.ok(playResult, "ack 结果真的回到模型上下文");
    assert.equal(playResult.accepted, true);
    assert.equal(playResult.code, null);
    const run = runs.at(-1);
    assert.equal(run.status, "done");
    assert.equal(run.toolCalls, 2, "capability_search + pet_play_action 都真的执行了");
    assert.equal(run.toolAttempts, 2);
    assert.equal(run.phantomToolCalls, undefined, "已装载工具不算幽灵调用");
    assert.equal(run.modelTurns, 3);
    assert.equal(run.route, "chat");
    assert.equal(run.capabilitySearch.calls, 1);
    assert.ok(run.capabilitySearch.hits >= 1);
    assert.ok(run.capabilitySearch.loaded.includes("pet.action"));
    assert.ok(surface.debug().activated.includes("pet.action"));
    assert.equal(surface.debug().activatedTools.includes("pet_play_action"), true);
  } finally { session.dispose(); srv.server.close(); }
});


test("B0-β 闭环：默认 chat 搜索剧情资源 → 装载 pet_story → 真实 PackHost start → 收尾", async () => {
  const srv = await startServer((n, body, res) => {
    if (n === 1) return sseToolCall(res, "capability_search", { query: "晨光" }, "call_story_search");
    if (n === 2) return sseToolCall(res, "pet_story", { action: "start", key: "pack:capricorn:main" }, "call_story_start");
    return sseText(res, "好，开始晨光剧情。");
  });
  const dir = makeDir(srv.port);
  const stories = [{ key: "pack:capricorn:main", title: "晨光", available: true, total: 2, owner: { name: "主线" } }];
  const calls = [];
  const host = {
    storyLibrary: () => stories,
    storyStart: (key) => {
      calls.push(key);
      return stories.some((s) => s.key === key) ? { ok: true, key, from: 0, total: 2 } : { ok: false, error: "bad-story" };
    },
    storyStop: () => ({ ok: true }),
    extensionList: () => [],
  };
  const surface = createBodySurface({ featureOn: () => true, getStories: () => stories });
  const actuator = createBodyActuator({ getPackHost: () => host });
  const bot = createBotRuntime({ userData: dir, approvals: null, log: () => {} });
  const runs = [];
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} },
    bot, bodySurface: surface, bodyActuator: actuator, runJournal: { add: (r) => runs.push(r) },
  });
  try {
    const snap = await session.snapshotForRun("人设");
    const prepared = createHarness({ surface }).prepareRun({ text: "晨光", snapshot: snap });
    assert.equal(prepared.spec.kind, "chat");
    const r = await session.prompt({ text: "晨光", system: "人设", prepared, source: "chat", originKey: "chat" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.text, "好，开始晨光剧情。");
    assert.equal(srv.bodies.length, 3);
    assert.equal(toolNames(srv.bodies[1]).includes("pet_story"), true, "搜索后下一轮才装载 pet_story");
    assert.deepEqual(calls, ["pack:capricorn:main"]);
    const toolResult = srv.bodies[2].messages.filter((m) => m && m.role === "tool").map((m) => JSON.parse(m.content)).find((x) => x.key === "pack:capricorn:main");
    assert.equal(toolResult.ok, true);
    assert.equal(runs.at(-1).capabilitySearch.calls, 1);
    assert.ok(runs.at(-1).capabilitySearch.loaded.includes("pet.story"));
    const invalid = actuator.story({ action: "start", key: "pack:capricorn:missing" });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, "bad-story");
  } finally { session.dispose(); srv.server.close(); }
});
