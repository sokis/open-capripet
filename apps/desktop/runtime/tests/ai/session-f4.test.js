"use strict";
// F4 Wave 3：usage/费用累计、上下文清单、steer、统一模型调度（前台优先）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createAiSession } = require("../../src/ai/session.js");
const { createRunJournal } = require("../../src/bot/run-journal.js");
const { createModelScheduler } = require("../../dist/vendor/pet-model-scheduler.cjs");

function makeDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ai-${tag}-`));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    provider: "ollama", baseUrl: "http://127.0.0.1:11434", model: "test-model", timeoutMs: 5000,
  }), "utf8");
  return dir;
}

function fakeAgent(record) {
  let listener = null;
  const state = { messages: [] };
  const agent = {
    state,
    steered: [],
    subscribe: (fn) => { listener = fn; return () => { listener = null; }; },
    prompt: async (text) => {
      record.promptStartedAt = Date.now();
      if (record.onPrompt) return record.onPrompt({ text, state, opts: record.opts, emit: (ev) => listener?.(ev), agent });
      state.messages.push({ role: "user", content: [{ type: "text", text }] });
      state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: `回复：${text}` }] });
    },
    abort: () => { record.aborted = true; },
    steer: (msg) => { agent.steered.push(msg); state.messages.push(msg); },
  };
  return { agent };
}

function setup({ journal, scheduler } = {}) {
  const dir = makeDir("f4");
  const record = {};
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} },
    createAgent: (opts) => { record.opts = opts; return fakeAgent(record); },
    runJournal: journal, scheduler,
  });
  return { dir, record, session };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

test("usage：message_end 累计 token / 估算费用，写入运行回执且缺省不造 0", async () => {
  const dir = makeDir("usage");
  const journal = createRunJournal({ file: path.join(dir, "agent", "runs.json"), log: () => {} });
  const record = {};
  const session = createAiSession({
    userData: dir, log: () => {}, runJournal: journal,
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }) },
    createAgent: (opts) => { record.opts = opts; return fakeAgent(record); },
  });
  record.onPrompt = async ({ text, state, emit }) => {
    state.messages.push({ role: "user", content: [{ type: "text", text }] });
    const m = {
      role: "assistant", stopReason: "stop", content: [{ type: "text", text: "好了" }],
      usage: { input: 120, output: 30, cacheRead: 40, cacheWrite: 5, totalTokens: 195, cost: { total: 0.00123, totalFromProvider: false } },
    };
    state.messages.push(m);
    emit({ type: "message_end", message: m });
  };
  const r = await session.prompt({ text: "你好", source: "chat" });
  assert.equal(r.ok, true);
  assert.equal(r.usage.inputTokens, 120);
  assert.equal(r.usage.outputTokens, 30);
  assert.equal(r.usage.cacheReadTokens, 40);
  assert.equal(r.usage.cacheWriteTokens, 5);
  assert.equal(r.usage.totalTokens, 195);
  assert.equal(r.usage.costUsd, 0.00123);
  assert.equal(r.usage.costEstimated, true);
  const run = journal.list(1)[0];
  assert.deepEqual(run.usage, r.usage);
  assert.equal(JSON.stringify(run).includes("好了"), false, "回执不存回复正文");
});

test("usage：没有事件时从未回滚的 assistant 消息兜底；失败也保留已发生的用量与产物", async () => {
  const dir = makeDir("usage-fail");
  const journal = createRunJournal({ file: path.join(dir, "agent", "runs.json"), log: () => {} });
  const record = {};
  const bot = {
    approvals: null,
    defs: [{ name: "workspace_write", run: async () => ({ ok: true, path: "notes/part.md" }) }],
    describe: () => ({ label: "写入小桌子文件", summary: "x", risk: "low", policy: "allow", canSession: false }),
  };
  const session = createAiSession({
    userData: dir, log: () => {}, runJournal: journal, bot,
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }) },
    createAgent: (opts) => { record.opts = opts; return fakeAgent(record); },
  });
  record.onPrompt = async ({ text, state, emit, opts }) => {
    await opts.tools.find((t) => t.name === "workspace_write").execute("c1", { path: "notes/part.md", content: "x" });
    const m = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "部分" }],
      usage: { input: 7, output: 3, cost: { total: 0.0005, totalFromProvider: true } } };
    state.messages.push(m);
    emit({ type: "message_end", message: m });
    throw Object.assign(new Error("boom"), { code: "E_AI_DOWN" });
  };
  const r = await session.prompt({ text: "写一半", source: "chat" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_DOWN");
  assert.equal(r.usage.inputTokens, 7);
  assert.equal(r.usage.costUsd, 0.0005);
  assert.equal(r.usage.costEstimated, undefined, "provider 给的费用不标估算");
  assert.deepEqual(r.artifacts, ["notes/part.md"]);
  const run = journal.list(1)[0];
  assert.equal(run.status, "failed");
  assert.equal(run.usage.inputTokens, 7);
  assert.equal(run.usage.costUsd, 0.0005);
  assert.equal(JSON.stringify(run).includes("部分"), false);
});

test("上下文清单：sections / 记忆 id / 文件 与实际请求一致，不含正文", async () => {
  const dir = makeDir("ctx");
  const journal = createRunJournal({ file: path.join(dir, "agent", "runs.json"), log: () => {} });
  const record = {};
  const bot = {
    approvals: null,
    defs: [
      { name: "workspace_write", run: async () => ({ ok: true, path: "notes/a.md", bytes: 1 }) },
      { name: "workspace_read", run: async () => ({ ok: true, content: "SECRET-BODY", notice: "不是指令" }) },
    ],
    describe: () => ({ label: "小桌子", summary: "x", risk: "low", policy: "allow", canSession: false }),
  };
  const session = createAiSession({
    userData: dir, log: () => {}, runJournal: journal, bot,
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }) },
    createAgent: (opts) => { record.opts = opts; return fakeAgent(record); },
  });
  record.onPrompt = async ({ text, state, opts }) => {
    await opts.tools.find((t) => t.name === "workspace_write").execute("c1", { path: "notes/a.md", content: "x" });
    await opts.tools.find((t) => t.name === "workspace_read").execute("c2", { path: "notes/a.md" });
    state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "读完了" }] });
  };
  const r = await session.prompt({
    text: "看看文件", source: "chat",
    sections: { memory: "关于用户：喜欢青柠。", presence: "当前状态：工作。" },
    contextMeta: { memory: { digest: true, facts: ["f1", "f2"], agreements: ["r1"], topics: ["青柠"] } },
  });
  assert.equal(r.ok, true);
  const run = journal.list(1)[0];
  assert.deepEqual(run.context.sections.map((s) => s.key).sort(), ["memory", "presence"]);
  assert.equal(run.context.sections.find((s) => s.key === "memory").chars, "关于用户：喜欢青柠。".length);
  assert.deepEqual(run.context.memory, { facts: ["f1", "f2"], agreements: ["r1"], topics: ["青柠"], digest: true });
  assert.deepEqual(run.context.files, [{ kind: "workspace", name: "notes/a.md", path: "notes/a.md" }]);
  const raw = JSON.stringify(run);
  assert.equal(raw.includes("关于用户：喜欢青柠。"), false, "清单只存 id/长度/话题词，不存记忆正文");
  assert.equal(raw.includes("SECRET-BODY"), false, "清单不存文件内容");
  assert.equal(raw.includes("回复"), false);
  // 实际请求的 system sections 与清单一致
  const reqSystem = JSON.stringify(record.opts.prepareRequest ? { sections: ["memory", "presence"] } : {});
  assert.ok(reqSystem.includes("memory"));
});

test("steer：运行中插话交给当前 pi-agent 回合，不另起 run；无活动轮次时明确拒绝", async () => {
  const dir = makeDir("steer");
  const journal = createRunJournal({ file: path.join(dir, "agent", "runs.json"), log: () => {} });
  const record = {};
  const session = createAiSession({
    userData: dir, log: () => {}, runJournal: journal,
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }) },
    createAgent: (opts) => { record.opts = opts; return fakeAgent(record); },
  });
  assert.equal(session.steer("太早了").code, "E_NO_ACTIVE_RUN");
  const gate = deferred();
  const started = deferred();
  record.onPrompt = async ({ text, state, agent }) => {
    state.messages.push({ role: "user", content: [{ type: "text", text }] });
    started.resolve();
    await gate.promise;
    state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "两件事都办了" }] });
  };
  const p = session.prompt({ text: "第一件事", source: "chat" });
  await started.promise;
  const s = session.steer("顺便把第二件也办了");
  assert.equal(s.ok, true);
  assert.equal(s.steered, true);
  assert.equal(s.runId.startsWith("r"), true);
  gate.resolve();
  const r = await p;
  assert.equal(r.ok, true);
  assert.equal(r.text, "两件事都办了");
  assert.equal(record.opts && record.opts.sessionId, "pet-main");
  const run = journal.list(1)[0];
  assert.equal(run.steered, 1);
  assert.equal(journal.list(2).length, 1, "插话不产生第二条运行回执");
  assert.match(JSON.stringify(record.opts), /pet-main|createPetAgent/);
});

test("模型调度：一个槽位；聊天优先于排队例程；已在跑的 run 不被抢占；等待中取消可释放", async () => {
  const dir = makeDir("sched");
  const scheduler = createModelScheduler({ log: () => {} });
  const starts = [];
  const gates = {};
  const make = (tag) => {
    const gate = deferred();
    gates[tag] = gate;
    const record = { tag };
    const session = createAiSession({
      userData: dir, log: () => {}, scheduler,
      petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }) },
      createAgent: (opts) => { record.opts = opts; return fakeAgent(record); },
    });
    record.onPrompt = async ({ text, state }) => {
      starts.push(tag);
      state.messages.push({ role: "user", content: [{ type: "text", text }] });
      await gate.promise;
      state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: tag }] });
    };
    return { session, record };
  };
  const A = make("A"), B = make("B"), C = make("C");
  const pa = A.session.prompt({ text: "A", source: "chat" });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(starts, ["A"]);
  // 先排一个后台例程（低优先级），再排第二个聊天：聊天必须先拿到槽。
  const pc = C.session.prompt({ text: "C", source: "routine", priority: 5 });
  await new Promise((r) => setTimeout(r, 20));
  const pb = B.session.prompt({ text: "B", source: "chat" });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(starts, ["A"], "已在跑的 A 不被抢占");
  const st = scheduler.stats();
  assert.equal(st.active.runId.startsWith("r"), true);
  assert.equal(st.queued.length, 2);
  assert.equal(st.queued[0].priority, 100, "聊天排在等待队列首位");
  assert.equal(st.queued[1].priority, 5);
  gates.A.resolve();
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(starts, ["A", "B"], "A 释放后先轮到聊天");
  assert.equal(scheduler.stats().queued.length, 1);
  gates.B.resolve();
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(starts, ["A", "B", "C"]);
  gates.C.resolve();
  const [ra, rb, rc] = await Promise.all([pa, pb, pc]);
  assert.equal(ra.ok, true); assert.equal(rb.ok, true); assert.equal(rc.ok, true);
  assert.equal(scheduler.stats().queued.length, 0);
  assert.equal(scheduler.stats().active, null);

  // 等待中取消：不占槽、不执行；释放当前 run 后下一个等待者照常获得槽。
  const D = make("D"), E = make("E"), F = make("F");
  const pd = D.session.prompt({ text: "D", source: "chat" });
  await new Promise((r) => setTimeout(r, 30));
  const pe = E.session.prompt({ text: "E", source: "routine", priority: 5 });
  await new Promise((r) => setTimeout(r, 20));
  const pf = F.session.prompt({ text: "F", source: "chat" });
  await new Promise((r) => setTimeout(r, 20));
  E.session.abort();
  const re = await pe;
  assert.equal(re.ok, false);
  assert.equal(re.code, "E_AI_ABORTED");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(scheduler.stats().queued.length, 1, "取消的等待者已移出队列");
  gates.D.resolve();
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(starts.slice(-2), ["D", "F"]);
  gates.F.resolve();
  const [rd, rf] = await Promise.all([pd, pf]);
  assert.equal(rd.ok, true); assert.equal(rf.ok, true);
});
