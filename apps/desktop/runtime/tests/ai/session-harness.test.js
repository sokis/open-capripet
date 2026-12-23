"use strict";
// M1 集成测：prepared RunSpec 落到 agent（工具基线 / 工作集 / 真实回执 / 指标）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createAiSession } = require("../../src/ai/session.js");
const { createHarness } = require("../../src/companion/harness.js");
const { createBotRuntime } = require("../../src/bot/tools.js");

function makeSession(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-harness-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    ollamaBaseUrl: "http://127.0.0.1:11434", model: "test-model",
  }), "utf8");
  const record = { creations: [], runs: [] };
  let listener = null;
  const createAgent = (opts) => {
    record.opts = opts;
    record.creations.push(opts);
    const state = { messages: Array.isArray(opts.messages) ? [...opts.messages] : [] };
    return {
      agent: {
        state,
        subscribe: (fn) => { listener = fn; return () => { listener = null; }; },
        prompt: async (text) => {
          if (record.hook) await record.hook({ text, state, opts });
          const userMsg = { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
          state.messages.push(userMsg);
          const reply = record.reply || `回复：${text}`;
          const assistant = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: reply }], timestamp: Date.now() };
          state.messages.push(assistant);
          listener?.({ type: "message_end", message: assistant });
        },
        abort: () => {},
      },
    };
  };
  const calls = [];
  // 真实 bot 运行时（60 个 bot.defs，含 todo_list）——CORE 的 todo_list 来自这里。
  const bot = createBotRuntime({ userData: dir, approvals: null, log: () => {} });
  const session = createAiSession({
    userData: dir,
    log: () => {},
    emit: () => {},
    petControl: { query: () => ({ states: ["idle", "sleep", "greet"] }), command: (cmd) => { calls.push(cmd); return { ok: true }; }, on: () => {} },
    createAgent, bot,
    runJournal: { add: (r) => record.runs.push(r) },
    ...extra,
  });
  return { dir, record, calls, session };
}

function addTurns(dir, turns) {
  const messages = [];
  for (const t of turns) {
    messages.push({ role: "user", content: [{ type: "text", text: t }], timestamp: Date.now() });
    messages.push({ role: "assistant", content: [{ type: "text", text: `答：${t}` }], stopReason: "stop", timestamp: Date.now() });
  }
  fs.writeFileSync(path.join(dir, "agent", "session.json"), JSON.stringify({ version: 2, messages }), "utf8");
}

test("chat 档：本轮只带 CORE（capability_search + pet_query + todo_list），leading system 声明 CORE，工作集只带最近 3 回合", async () => {
  const { dir, record, session } = makeSession();
  addTurns(dir, ["第1句", "第2句", "第3句", "第4句", "第5句"]);
  session.reset();
  // reset 删了 transcript，重新写入
  addTurns(dir, ["第1句", "第2句", "第3句", "第4句", "第5句"]);
  const s2 = makeSession();
  fs.copyFileSync(path.join(dir, "agent", "session.json"), path.join(s2.dir, "agent", "session.json"));
  const snap = await s2.session.snapshotForRun("人设");
  assert.equal(snap.tools.length > 0, true, "snapshot 带全部工具实例");
  assert.ok(snap.tools.some((t) => t.name === "capability_search"), "buildTools 装配 capability_search");
  const prepared = createHarness().prepareRun({ text: "今天好累啊", snapshot: snap });
  assert.equal(prepared.spec.kind, "chat");
  assert.deepEqual(prepared.tools.map((t) => t.name).sort(), ["capability_search", "pet_query", "todo_list"], "chat = CORE，不是 76 个工具");
  let preparedMessages = null;
  let preparedTools = null;
  s2.record.hook = async ({ state, opts }) => {
    const next = [...state.messages, { role: "user", content: [{ type: "text", text: "今天好累啊" }] }];
    const out = await opts.prepareRequest({ context: { messages: next } });
    preparedMessages = out.context.messages;
    preparedTools = (out.context.tools || []).map((t) => t.name).sort();
    candidateState = state;
  };
  let candidateState = null;
  const r = await s2.session.prompt({ text: "今天好累啊", system: "人设", prepared });
  assert.equal(r.ok, true);
  assert.deepEqual(candidateState.tools.map((t) => t.name).sort(), ["capability_search", "pet_query", "todo_list"], "chat 本轮只挂 CORE");
  assert.deepEqual(preparedTools, ["capability_search", "pet_query", "todo_list"], "逐请求 context.tools 也是 CORE");
  const lead = candidateState.messages.find((m) => m.role === "system");
  assert.ok(lead, "有 leading system");
  assert.equal(Array.isArray(lead.toolsAdded), true, "leading system 声明本轮 CORE 工具");
  assert.equal(lead.toolsAdded.some((t) => t.name === "capability_search"), true);
  assert.equal(Array.isArray(preparedMessages), true);
  const texts = preparedMessages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => m.content[0].text);
  assert.equal(texts.includes("第1句"), false, "更早的回合不进本轮请求");
  assert.equal(texts.includes("第3句"), true, "最近 3 回合保留");
  assert.equal(texts.includes("第5句"), true);
  assert.equal(texts.includes("今天好累啊"), true, "当前消息在");
  const promptLead = preparedMessages.find((m) => m.role === "system") || {};
  const routeSection = promptLead.sections || {};
  assert.equal(/只聊天|没有可调用的工具/.test(String(routeSection.route || "")), false, "chat 不再宣称没有工具");
  assert.match(String(routeSection.route || ""), /capability_search/, "chat 的 route 文案指向 capability_search");
  assert.equal((promptLead.toolsAdded || []).some((t) => t.name === "capability_search"), true, "请求里 system 声明带 CORE");
});

test("act 档：只挂宠物工具；白名单成功动作 terminate + 宿主真实回执进 transcript；回执指标进 runs", async () => {
  const { record, session } = makeSession();
  const snap = await session.snapshotForRun("人设");
  const prepared = createHarness().prepareRun({ text: "你转个圈", snapshot: snap });
  assert.equal(prepared.spec.kind, "act");
  assert.equal(prepared.spec.toolFamily, "pet");
  assert.equal(prepared.tools.length, 16, "CORE ∪ pet 族（3+14，pet_query 去重）");
  for (const n of ["pet_move", "pet_follow", "pet_wander", "pet_pose", "pet_interact", "pet_say", "pet_query", "pet_play_action", "pet_story", "pet_extensions", "pet_setting", "pet_scene", "pet_mood", "pet_extension_toggle", "capability_search", "todo_list"]) {
    assert.equal(prepared.tools.some((t) => t.name === n), true, `act+pet 工具面应含 ${n}`);
  }
  let toolResult = null;
  record.hook = async ({ state, opts }) => {
    const pose = opts.tools.find((t) => t.name === "pet_pose");
    toolResult = await pose.execute("call-1", { state: "greet" });
    state.messages.push({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call-1", name: "pet_pose", arguments: { state: "greet" } }], timestamp: Date.now() });
    state.messages.push({ role: "toolResult", toolCallId: "call-1", toolName: "pet_pose", content: [{ type: "text", text: "{}" }], isError: false, timestamp: Date.now() });
  };
  const r = await session.prompt({ text: "你转个圈", system: "人设", prepared });
  assert.equal(r.ok, true);
  assert.equal(toolResult.terminate, true, "白名单成功动作应 terminate");
  assert.equal(r.text, "好，换成「greet」了。", "回执来自真实结果，不是模型文本");
  const msgs = session._state().agent.state.messages;
  const last = msgs[msgs.length - 1];
  assert.equal(last.role, "assistant");
  assert.equal(last.content[0].text, "好，换成「greet」了。");
  const run = record.runs[record.runs.length - 1];
  assert.equal(run.route, "act");
  assert.equal(run.toolFamily, "pet");
  assert.equal(run.reasonCode, "user.pet.act");
  assert.equal(run.inputBudgetTokens, 4000);
  assert.equal(typeof run.estimatedInputTokens, "number");
  assert.equal(run.toolCalls, 1);
});

test("非白名单工具（pet_say）不 terminate，模型文本照常返回", async () => {
  const { record, session } = makeSession();
  const snap = await session.snapshotForRun("人设");
  const prepared = createHarness().prepareRun({ text: "你转个圈", snapshot: snap });
  let toolResult = null;
  record.hook = async ({ state, opts }) => {
    const say = opts.tools.find((t) => t.name === "pet_say");
    toolResult = await say.execute("call-1", { text: "好呀" });
  };
  const r = await session.prompt({ text: "你转个圈", system: "人设", prepared });
  assert.equal(r.ok, true);
  assert.equal(toolResult.terminate, undefined, "非白名单不得 terminate");
  assert.equal(r.text, "回复：你转个圈", "模型文本照常返回");
});
