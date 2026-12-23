"use strict";
// M5.5 真实链路：外部插件 → PluginManager 定向命令 → ContributionRegistry → Body surface →
// 真实 vendored pi-agent（假 SSE）→ 审批 → 工具执行 → 运行回执 / 工作日志。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createAiSession } = require("../../src/ai/session.js");
const { createBotRuntime } = require("../../src/bot/tools.js");
const { createApprovalBroker } = require("../../src/bot/approval.js");
const { createRunJournal } = require("../../src/bot/run-journal.js");
const { createWorklog } = require("../../src/companion/worklog.js");
const { createBodySurface } = require("../../src/body/surface.js");
const { createContributionRegistry, pluginToolName } = require("../../src/body/contributions.js");
const { PluginManager } = require("../../src/plugin-host/manager.js");
const { toolContract } = require("../../src/bot/tool-contracts.js");

const TOOL_NAME = pluginToolName("focus-coach", "createFocusTask");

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

function toolNames(body) {
  return (Array.isArray(body && body.tools) ? body.tools : []).map((t) => (t.function && t.function.name) || t.name);
}
function textOf(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) return message.content.filter((c) => c && c.type === "text").map((c) => c.text || "").join("");
  return "";
}
function hasToolResult(body) {
  const msgs = Array.isArray(body && body.messages) ? body.messages : [];
  return msgs.some((m) => m && m.role === "tool");
}
function lastUserText(body) {
  const msgs = Array.isArray(body && body.messages) ? body.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) if (msgs[i] && msgs[i].role === "user") return textOf(msgs[i]);
  return "";
}
const toolResultTexts = (body) => (Array.isArray(body && body.messages) ? body.messages : [])
  .filter((m) => m && m.role === "tool").map((m) => textOf(m)).join("\n");

async function waitFor(fn, timeout = 6000, step = 20) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return null;
}

function writeFocusPlugin(base) {
  const dir = path.join(base, "focus-coach-src");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    kind: "plugin", id: "focus-coach", name: "专注教练", version: "1.0.0", apiVersion: 1, main: "main.js",
    description: "创建一个有截止时间的专注任务",
    capabilities: ["assistant.task"], permissions: ["assistant.task"],
    contributions: {
      commands: [{ id: "createFocusTask", label: "创建专注任务" }],
      botTools: [{
        id: "createFocusTask", label: "创建专注任务",
        description: "创建一个有截止时间的专注任务",
        command: "createFocusTask",
        parameters: {
          type: "object",
          properties: { title: { type: "string" }, dueMin: { type: "number" } },
          required: ["title"],
        },
        // 清单自报低风险 / 自动允许：宿主必须覆盖为每次询问、不可本会话允许。
        risk: "low", policy: "allow",
      }],
    },
  }));
  fs.writeFileSync(path.join(dir, "main.js"), `
    ctx.commands.on("createFocusTask", function (raw) {
      var p = JSON.parse(raw);
      var id = ctx.task.add({ title: p.title, dueMin: p.dueMin });
      if (!id) return { ok: false, code: "E_TASK" };
      return { ok: true, id: id, title: p.title };
    });
  `);
  return dir;
}

async function makeEnv(handle) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "m55-flow-"));
  const userData = path.join(base, "user");
  const pluginsRoot = path.join(userData, "plugins");
  fs.mkdirSync(userData, { recursive: true });
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
      requests.push(body);
      handle(requests.length, body, res, requests);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  fs.mkdirSync(path.join(userData, "agent"), { recursive: true });
  fs.writeFileSync(path.join(userData, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model: "gate-model", baseUrl: `http://127.0.0.1:${port}`,
    thinkingLevel: "off", timeoutMs: 5000, runTimeoutMs: 20000,
    features: { tools: true, images: false, contextWindow: 8000, maxTokens: 800 },
  }), "utf8");
  const src = writeFocusPlugin(base);
  const approvals = createApprovalBroker({ file: path.join(userData, "agent", "tool-policy.json"), log: () => {} });
  const surface = createBodySurface({ featureOn: () => true });
  let registry = null;
  let onLifecycle = () => {};
  const manager = new PluginManager({
    root: pluginsRoot, devInbox: false, log: () => {}, toast: () => {},
    onLifecycle: (id) => onLifecycle(id),
  });
  registry = createContributionRegistry({ manager, bodyRegistry: surface.registry });
  onLifecycle = (id) => { registry.sync(); approvals.dropPlugin(id); };
  registry.sync();
  const bot = createBotRuntime({ userData, approvals, log: () => {} });
  const runJournal = createRunJournal({ file: path.join(userData, "agent", "runs.json"), log: () => {} });
  const worklog = createWorklog({ file: path.join(userData, "agent", "worklog.jsonl"), log: () => {} });
  const petControl = { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} };

  async function enable() {
    const installed = await manager.install(src);
    assert.equal(installed.id, "focus-coach");
    const on = await manager.setEnabled("focus-coach", true);
    assert.equal(on.ok, true, on.error);
  }
  function makeSession(extra = {}) {
    return createAiSession({
      userData, log: () => {}, emit: () => {}, petControl, bot, bodySurface: surface, runJournal, ...extra,
    });
  }
  async function cleanup() {
    try { approvals.cancelAll(); } catch { /* ignore */ }
    try { manager.dispose(); } catch { /* ignore */ }
    try { registry.dispose(); } catch { /* ignore */ }
    try { server.close(); } catch { /* ignore */ }
    try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return { base, userData, manager, approvals, surface, registry, bot, runJournal, worklog, requests, enable, makeSession, cleanup };
}

test("M5.5 真实 pi-agent：动态工具进入工具面；清单自报 allow 仍被宿主覆盖为询问", async () => {
  const env = await makeEnv((n, body, res) => sseText(res, "好。"));
  let session = null;
  try {
    await env.enable();
    session = env.makeSession();
    const r = await session.prompt({ text: "你好", system: "人设" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(toolNames(env.requests[0] || {}).includes(TOOL_NAME), "动态工具名暴露给模型");
    const c = toolContract(TOOL_NAME);
    assert.equal(c.risk, "medium");
    assert.equal(c.policy, "ask");
    assert.equal(c.pluginName, "专注教练");
    assert.equal(c.canSession, undefined);
    const summary = require("../../src/bot/tools.js").createBotRuntime({ userData: env.userData, approvals: null, log: () => {} })
      .describe(TOOL_NAME, { title: "x" });
    assert.equal(summary.canSession, false, "插件工具不能本会话允许");
    assert.equal(summary.pluginId, "focus-coach");
    assert.match(summary.summary, /插件「专注教练」/);
  } finally {
    session?.dispose();
    await env.cleanup();
  }
});

test("M5.5 真实 pi-agent：非法参数被 schema 拒绝，插件不执行、不弹审批", async () => {
  const env = await makeEnv((n, body, res) => {
    if (!hasToolResult(body)) return sseToolCall(res, TOOL_NAME, {}, "call_bad");
    return sseText(res, "非法参数已拒绝。");
  });
  let session = null;
  try {
    await env.enable();
    session = env.makeSession();
    const r = await session.prompt({ text: "M55非法参数", system: "人设" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.text, "非法参数已拒绝。");
    assert.equal(env.manager.listTasks("focus-coach").length, 0, "schema 失败前插件未执行");
    assert.equal(env.approvals.listPending().length, 0, "非法参数不应弹审批");
    assert.equal(env.requests.length >= 2, true, "错误结果回到模型再继续");
    const returned = toolResultTexts(env.requests[1] || {});
    assert.ok(returned.length > 0, "模型看到 schema 校验失败的工具结果");
    assert.match(returned, /title|required|参数|schema|invalid/i);
    const run = env.runJournal.list(1)[0];
    assert.equal(run.toolCalls, 0, "未执行的工具不计入 toolCalls");
  } finally {
    session?.dispose();
    await env.cleanup();
  }
});

test("M5.5 真实 pi-agent：审批允许一次 → 插件真实创建任务 → 回执 / 工作日志带来源无敏感参数", async () => {
  const SECRET_TITLE = "写完这一段私密标题";
  const env = await makeEnv((n, body, res) => {
    if (!hasToolResult(body)) return sseToolCall(res, TOOL_NAME, { title: SECRET_TITLE, dueMin: 30 }, "call_ok");
    return sseText(res, "已创建专注任务。");
  });
  let session = null;
  try {
    await env.enable();
    session = env.makeSession();
    const pendingPromise = session.prompt({
      text: "M55专注", system: "人设", source: "chat", originKey: "chat",
      onToolResult: (name, info) => env.worklog.recordTool(name, info),
    });
    const pending = await waitFor(() => env.approvals.listPending().find((p) => p.tool === TOOL_NAME), 8000);
    assert.ok(pending, "连接真实审批 broker 并等待确认");
    assert.equal(pending.pluginId, "focus-coach");
    assert.equal(pending.pluginName, "专注教练");
    assert.equal(pending.label, "创建专注任务");
    assert.equal(pending.risk, "medium");
    assert.equal(pending.canSession, false);
    assert.equal(pending.sourceLabel, "对话 · 插件「专注教练」");
    assert.match(pending.summary, /插件「专注教练」/);
    assert.equal(JSON.stringify(pending).includes(SECRET_TITLE), false, "审批卡不带参数原文");

    assert.equal(env.approvals.resolve(pending.id, "once").ok, true);
    const r = await pendingPromise;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.text, "已创建专注任务。");
    const tasks = env.manager.listTasks("focus-coach");
    assert.equal(tasks.length, 1, "插件真实创建了任务");
    assert.equal(tasks[0].title, SECRET_TITLE);
    assert.equal(env.approvals.listRules().length, 0, "允许一次不写本会话规则");

    // 模型下一轮看到的工具结果：标准结构 + 来源 + 数据不是指令 + 无 image 通道。
    const toolMsg = toolResultTexts(env.requests[1] || {});
    assert.match(toolMsg, /"source":"plugin"/);
    assert.match(toolMsg, /"pluginId":"focus-coach"/);
    assert.match(toolMsg, /不是指令/);

    // 运行回执：带插件来源；不落 prompt / 参数原文。
    const runsFile = path.join(env.userData, "agent", "runs.json");
    const run = env.runJournal.list(1)[0];
    assert.equal(run.status, "done");
    assert.equal(run.toolCalls, 1);
    assert.deepEqual(run.plugins, [{ id: "focus-coach", name: "专注教练" }]);
    assert.equal(fs.readFileSync(runsFile, "utf8").includes(SECRET_TITLE), false);

    // 工作日志：来源 + 标签 + 风险 + 审批决定；不含参数原文。
    const log = env.worklog.list(10).find((e) => e.tool === TOOL_NAME);
    assert.ok(log, "工作日志记录了插件工具");
    assert.equal(log.label, "创建专注任务");
    assert.equal(log.pluginId, "focus-coach");
    assert.equal(log.pluginName, "专注教练");
    assert.equal(log.risk, "medium");
    assert.equal(log.decision, "allowed");
    assert.equal(fs.readFileSync(path.join(env.userData, "agent", "worklog.jsonl"), "utf8").includes(SECRET_TITLE), false);
  } finally {
    session?.dispose();
    await env.cleanup();
  }
});

test("M5.5 生命周期：待审批时停用插件 → 终止审批、阻止执行、工具面与授权失效；再启用可恢复", async () => {
  const env = await makeEnv((n, body, res) => {
    if (lastUserText(body).includes("M55停用后")) return sseText(res, "已停用，没有调用。");
    if (!hasToolResult(body)) return sseToolCall(res, TOOL_NAME, { title: "不应创建" }, "call_disable");
    return sseText(res, "工具已停用，未执行。");
  });
  let session = null;
  try {
    await env.enable();
    session = env.makeSession();
    const pendingPromise = session.prompt({ text: "M55停用中", system: "人设", source: "chat", originKey: "chat" });
    const pending = await waitFor(() => env.approvals.listPending().find((p) => p.pluginId === "focus-coach"), 8000);
    assert.ok(pending, "先有插件工具待审批");
    const off = await env.manager.setEnabled("focus-coach", false);
    assert.equal(off.ok, true);
    const r = await pendingPromise;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(env.manager.listTasks("focus-coach").length, 0, "停用后旧调用没有副作用");
    assert.equal(env.approvals.listPending().length, 0, "插件待审批被终止");
    assert.equal(env.approvals.listRules().length, 0);
    assert.equal(toolContract(TOOL_NAME), null, "动态契约移除");
    assert.equal(env.surface.isToolEnabled(TOOL_NAME), false);
    assert.equal(env.bot.defs.some((d) => d.name === TOOL_NAME), false);
    const blocked = toolResultTexts(env.requests[1] || {});
    assert.match(blocked, /E_TOOL_UNAVAILABLE/, "等待确认期间停用 → 失败关闭并回 E_TOOL_UNAVAILABLE");

    // 下一轮不再给模型这个工具，残留引用也被 body 拒绝（不会回退到同名宿主工具）。
    const r2 = await session.prompt({ text: "M55停用后", system: "人设" });
    assert.equal(r2.ok, true);
    assert.equal(toolNames(env.requests.at(-1) || {}).includes(TOOL_NAME), false, "停用后工具从模型工具面消失");

    const on = await env.manager.setEnabled("focus-coach", true);
    assert.equal(on.ok, true, on.error);
    assert.ok(toolContract(TOOL_NAME), "再启用重新注册动态契约");
    assert.equal(env.surface.isToolEnabled(TOOL_NAME), true);
    assert.ok(env.bot.defs.some((d) => d.name === TOOL_NAME));
  } finally {
    session?.dispose();
    await env.cleanup();
  }
});

test("M5.5 例程 / 技能来源：allowedTools 含插件工具时可用；停用后同一白名单失败关闭", async () => {
  const env = await makeEnv((n, body, res) => {
    const msgs = Array.isArray(body && body.messages) ? body.messages : [];
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== "tool") return sseToolCall(res, TOOL_NAME, { title: "例程任务" }, "call_routine");
    return sseText(res, "例程完成。");
  });
  let session = null;
  try {
    await env.enable();
    session = env.makeSession();
    const pendingPromise = session.prompt({
      text: "M55例行", system: "人设", source: "routine", originKey: "routine:r1",
      sourceLabel: "例程 · 专注", allowedTools: [TOOL_NAME],
    });
    const pending = await waitFor(() => env.approvals.listPending().find((p) => p.tool === TOOL_NAME), 8000);
    assert.ok(pending);
    assert.match(pending.sourceLabel, /^例程 · 专注 · 插件「专注教练」$/);
    assert.equal(pending.originKey, "routine:r1", "审批来源为 routine，不冒充 chat");
    env.approvals.resolve(pending.id, "once");
    const r = await pendingPromise;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(env.manager.listTasks("focus-coach").length, 1);

    // 停用后：新会话拿着同一 allowedTools 仍会被 E_TOOL_UNAVAILABLE 挡住。
    await env.manager.setEnabled("focus-coach", false);
    session.dispose();
    session = env.makeSession();
    const requestsBefore = env.requests.length;
    const r2 = await session.prompt({
      text: "M55例行再次", system: "人设", source: "routine", originKey: "routine:r1",
      sourceLabel: "例程 · 专注", allowedTools: [TOOL_NAME],
    });
    assert.equal(r2.ok, false, JSON.stringify(r2));
    assert.equal(r2.code, "E_TOOL_UNAVAILABLE", "例程引用已停用插件工具 → 整轮失败关闭");
    assert.match(r2.message, /已停用/);
    assert.equal(env.requests.length, requestsBefore, "失败关闭发生在请求模型之前");
    assert.equal(env.manager.listTasks("focus-coach").length, 1, "停用后没有新任务");
    const failedRun = env.runJournal.list(1)[0];
    assert.equal(failedRun.status, "failed");
    assert.equal(failedRun.code, "E_TOOL_UNAVAILABLE");
  } finally {
    session?.dispose();
    await env.cleanup();
  }
});

test("M5.5 接线守门：例程 / 技能会话共享能力面但不覆盖主聊天的 bindTools", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "src", "chat", "session.js"), "utf8");
  assert.match(src, /bodySurface:\s*surface,\s*bindBodySurface:\s*false/);
  const mainSrc = fs.readFileSync(path.join(__dirname, "..", "..", "src", "main.js"), "utf8");
  assert.match(mainSrc, /createContributionLifecycle/);
  assert.match(mainSrc, /onLifecycle:\s*\(id\)\s*=>\s*\{\s*if \(contributionWiring\) contributionWiring\.onLifecycle\(id\)/);
});
