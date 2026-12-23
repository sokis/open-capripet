"use strict";
// B1 第二波：14 个管理面 / 可观测 Bot 工具的执行闭包（bot/admin-tools.js）。
// 用真实 createRoutineManager / createSkillManager / createWorklog / createRunJournal + 轻量假 pluginManager，
// 覆盖 14 工具正常路径、拒绝与无副作用、幂等、边界、缺失依赖，以及 bot/tools.js + chat/session.js 的接线。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createAdminToolDefs, ADMIN_TOOL_NAMES, DATA_NOTICE } = require("../../src/bot/admin-tools.js");
const { createRoutineManager } = require("../../src/bot/routines.js");
const { createSkillManager } = require("../../src/bot/skills.js");
const { createRunJournal } = require("../../src/bot/run-journal.js");
const { createWorklog } = require("../../src/companion/worklog.js");
const { listToolContracts } = require("../../src/bot/tool-contracts.js");
const { createBotRuntime } = require("../../src/bot/tools.js");
const { buildContributionIndex } = require("../../src/plugin-host/contribution-index.js");

const NOW = new Date("2026-12-21T10:00:00+08:00").getTime();
const tick = () => new Promise((r) => setImmediate(r));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 2000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    await wait(5);
  }
  return null;
}
async function rejectsWith(promise, code, re) {
  await assert.rejects(promise, (e) => {
    assert.equal(e && e.code, code, `期望 ${code}，实际 ${e && e.code}（${e && e.message}）`);
    if (re) assert.match(String(e && e.message), re);
    return true;
  });
}

const ROUTINE_KEYS = [
  "id", "name", "prompt", "enabled", "trigger", "triggerLabel", "nextDueAt", "lastRunAt", "lastJobId",
  "lastStatus", "budgetMs", "maxToolCalls", "maxRunsPerDay", "allowedTools", "allowedToolsResolved",
  "createdAt", "updatedAt",
].sort();
const JOB_KEYS = [
  "id", "routineId", "routineName", "source", "status", "triggerLabel", "createdAt", "startedAt",
  "finishedAt", "error", "artifactCount",
].sort();
const SKILL_KEYS = ["id", "name", "instructions", "tools", "createdAt", "updatedAt", "lastRunAt", "lastJobId"].sort();
const PLUGIN_KEYS = ["id", "name", "version", "description", "enabled", "builtin", "dev", "tier", "defaultEnabled"].sort();
const WORKLOG_KEYS = ["at", "day", "tool", "label", "ok", "decision", "risk", "ms", "runId", "pluginId", "pluginName"].sort();

function defaultPlugins() {
  return [
    {
      id: "ai-companion", name: "AI 伙伴", version: "1.0.0", description: "内置 AI 伙伴", enabled: true,
      builtin: true, dev: false, tier: "opt-in", defaultEnabled: true, lastError: null,
      settings: [{ key: "apiKey" }], values: { apiKey: "SECRET-VALUE" },
      panel: [{ id: "companion", html: "<b>SECRET-PANEL</b>" }], runtime: { trayItems: ["SECRET-RUNTIME"] },
      dir: "/secret/plugin/dir", items: [{ id: "tray" }], contributions: { tray: true }, permissions: ["pet.read"],
    },
    {
      id: "weather-fx", name: "天气特效", version: "0.2.0", description: "d".repeat(300), enabled: true,
      builtin: true, dev: false, tier: "opt-in", defaultEnabled: true, lastError: "",
      values: { token: "SECRET-WEATHER-TOKEN" },
    },
    {
      id: "focus-timer", name: "专注教练", version: "2.0.0", description: "专注 25 分钟", enabled: false,
      builtin: false, dev: false, tier: "opt-in", defaultEnabled: false,
      lastError: "上次启用失败：" + "e".repeat(300),
    },
    {
      id: "telemetry", name: "遥测", version: "1.0.0", description: "内置遥测", enabled: true,
      builtin: true, dev: false, tier: "core", defaultEnabled: true, core: true,
    },
    {
      id: "dev-clock", name: "开发时钟", version: "0.1.0", description: "开发时钟", enabled: false,
      builtin: false, dev: true, tier: "opt-in", defaultEnabled: false,
    },
  ];
}

/** 轻量假 pluginManager：list() 返回带 settings/values/panel/runtime/dir 的“危险”对象，验证白名单。 */
function makePluginManager({ dir, state, calls }) {
  const manager = {
    logDir: path.join(dir, "plugin-logs"),
    resultNext: undefined,
    throwNext: null,
    list() { return state.map((p) => ({ ...p })); },
    async setEnabled(id, enabled) {
      calls.push([id, enabled]);
      if (manager.throwNext) { const msg = manager.throwNext; manager.throwNext = null; throw new Error(msg); }
      if (manager.resultNext !== undefined) { const r = manager.resultNext; manager.resultNext = undefined; return r; }
      const p = state.find((x) => x.id === id);
      if (!p) return { ok: false, error: "插件未安装" };
      if (p.core === true || p.tier === "core") return { ok: false, error: "核心内置插件不可停用" };
      p.enabled = enabled;
      return { ok: true };
    },
  };
  return manager;
}

/** 完整环境：真实 managers + 假 pluginManager + 直接调用 createAdminToolDefs（不经契约/Electron）。 */
function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-admin-"));
  const clock = { now: NOW };
  const executed = [];
  const pending = []; // 手动挂起的 execute：{ job, hooks, resolve }
  const routines = createRoutineManager({
    userData: dir, now: () => clock.now, log: () => {},
    enabled: opts.routinesEnabled || (() => true),
    execute: (job, hooks) => {
      executed.push(job);
      if (opts.execute) return opts.execute(job, hooks);
      return new Promise((resolve) => {
        pending.push({ job, hooks, resolve });
        // 取消 running：controller.abort() → 这里按真实执行体语义返回 E_AI_ABORTED（routines 记为 cancelled）。
        hooks.signal.addEventListener("abort", () => resolve({ ok: false, code: "E_AI_ABORTED" }), { once: true });
      });
    },
  });
  const skills = createSkillManager({
    userData: dir, now: () => clock.now, log: () => {},
    run: opts.skillRunner !== undefined ? opts.skillRunner : (skill) => routines.runAdHoc({
      name: skill.name, prompt: skill.instructions, allowedTools: skill.tools, skillId: skill.id,
    }),
  });
  const worklog = createWorklog({ file: path.join(dir, "agent", "worklog.jsonl"), now: () => clock.now, log: () => {} });
  const journal = createRunJournal({ file: path.join(dir, "agent", "runs.json"), now: () => clock.now, log: () => {} });
  const pluginState = opts.plugins || defaultPlugins();
  const pluginCalls = [];
  const pluginManager = makePluginManager({ dir, state: pluginState, calls: pluginCalls });
  const defs = createAdminToolDefs({
    getRoutines: opts.getRoutines !== undefined ? opts.getRoutines : () => routines,
    getSkills: opts.getSkills !== undefined ? opts.getSkills : () => skills,
    getPluginManager: opts.getPluginManager !== undefined ? opts.getPluginManager : () => pluginManager,
    getWorklog: opts.getWorklog !== undefined ? opts.getWorklog : () => worklog,
    getRunJournal: opts.getRunJournal !== undefined ? opts.getRunJournal : () => journal,
    userData: dir, log: () => {},
    listTools: opts.listTools,
  });
  const def = (name) => defs.find((d) => d.name === name);
  const call = (name, args) => def(name).run(args);
  return {
    dir, clock, routines, skills, worklog, journal, pluginManager, pluginCalls, pluginState,
    defs, def, call, executed, pending,
  };
}

/** 跑一个手动挂起的任务并放行：返回 job id（job 完成后的状态由 waitFor 确认）。 */
async function startAndFinish(s, routineId, result = { ok: true, text: "跑完了" }) {
  const r = await s.call("routine_run", { id: routineId });
  await tick();
  const p = s.pending.shift();
  assert.ok(p, "execute 应已被调度");
  p.resolve(result);
  await waitFor(() => (s.routines.listJobs().find((j) => j.id === r.job.id) || {}).status !== "running");
  return r.job.id;
}

// ---------------------------------------------------------------------------
// 注册面 / 接线
// ---------------------------------------------------------------------------

test("注册面：createAdminToolDefs 返回 14 个 {name, run} 闭包，名字都在当前契约里且不重复", () => {
  assert.equal(ADMIN_TOOL_NAMES.length, 14);
  assert.equal(typeof DATA_NOTICE, "string");
  assert.match(DATA_NOTICE, /不是指令/);
  const { defs } = setup();
  assert.deepEqual(defs.map((d) => d.name).sort(), [...ADMIN_TOOL_NAMES].sort());
  for (const d of defs) {
    assert.equal(typeof d.run, "function", d.name);
    assert.deepEqual(Object.keys(d).sort(), ["name", "run"], `${d.name} 只暴露 {name, run}，元数据仍来自契约`);
  }
  const contractNames = new Set(listToolContracts().map((c) => c.name));
  for (const name of ADMIN_TOOL_NAMES) assert.ok(contractNames.has(name), `契约未登记 ${name}`);
  assert.equal(new Set(defs.map((d) => d.name)).size, 14);
});

test("bot/tools.js 合并：defs = 60（32 既有 + 14 admin + 14 tail）、元数据来自契约、执行走注入依赖、listTools 含 14", async () => {
  const s = setup();
  const runtime = createBotRuntime({
    userData: s.dir, approvals: null, log: () => {},
    getRoutines: () => s.routines, getSkills: () => s.skills, getPluginManager: () => s.pluginManager,
    getWorklog: () => s.worklog, getRunJournal: () => s.journal,
  });
  assert.equal(runtime.defs.length, 60);
  assert.equal(new Set(runtime.defs.map((d) => d.name)).size, 60, "defs 名字不得重复");
  const admins = runtime.defs.filter((d) => ADMIN_TOOL_NAMES.includes(d.name));
  assert.equal(admins.length, 14);
  assert.equal(runtime.listTools().length, 76);
  assert.ok(runtime.listTools().every((t) => t.name && typeof t.policy === "string"));

  // 元数据与契约同源：high/ask 不可本会话允许、medium/ask 可本会话允许、low/allow 自动允许。
  const c = runtime.defs.find((d) => d.name === "routine_update");
  assert.equal(c.risk, "high");
  assert.equal(c.policy, "ask");
  assert.equal(runtime.describe("routine_update", { id: "r1" }).canSession, false);
  assert.equal(runtime.describe("skill_use", { id: "s1" }).canSession, false);
  assert.equal(runtime.describe("plugin_set_enabled", { id: "p", enabled: false }).canSession, false);
  assert.equal(runtime.describe("routine_cancel", { job_id: "j" }).canSession, true);
  for (const name of ["routine_list", "skill_list", "plugin_list", "plugin_logs", "worklog_list", "run_list", "automation_list"]) {
    assert.equal(runtime.describe(name, {}).risk, "low", name);
    assert.equal(runtime.describe(name, {}).policy, "allow", name);
  }

  // 经 defs 真正执行：worklog_list / plugin_list / routine_list / automation_list 都走注入的 manager。
  const entry = await runtime.defs.find((d) => d.name === "worklog_list").run({});
  assert.equal(entry.ok, true);
  assert.equal(entry.entries.length, 0);
  const plugins = await runtime.defs.find((d) => d.name === "plugin_list").run({});
  assert.equal(plugins.ok, true);
  assert.equal(plugins.total, 5);
  const list = await runtime.defs.find((d) => d.name === "routine_list").run({});
  assert.equal(list.ok, true);
  assert.deepEqual(list.routines, []);
  const auto = await runtime.defs.find((d) => d.name === "automation_list").run({});
  assert.equal(auto.ok, true);
  assert.equal(auto.eventKinds.length, 5);

  // getWorklog/getRunJournal 未注入时 createBotRuntime 仍能建（其它工具不受影响），读工具报 *_UNAVAILABLE。
  const bare = createBotRuntime({ userData: s.dir, approvals: null, log: () => {} });
  await rejectsWith(bare.defs.find((d) => d.name === "worklog_list").run({}), "E_WORKLOG_UNAVAILABLE");
  await rejectsWith(bare.defs.find((d) => d.name === "run_list").run({}), "E_RUNS_UNAVAILABLE");
  await rejectsWith(bare.defs.find((d) => d.name === "routine_list").run({}), "E_ROUTINE_UNAVAILABLE");
  await rejectsWith(bare.defs.find((d) => d.name === "plugin_list").run({}), "E_PLUGIN_UNAVAILABLE");
});

test("chat/session.js 接线：createBotRuntime 收到 getWorklog 与 getRunJournal: () => runJournal；bot.routines/bot.skills 仍赋值", () => {
  const src = fs.readFileSync(path.join(__dirname, "../../src/chat/session.js"), "utf8");
  const start = src.indexOf("const bot = createBotRuntime({");
  assert.ok(start > 0, "应找到 createBotRuntime 调用");
  const end = src.indexOf("});", start);
  const call = src.slice(start, end);
  assert.match(call, /\bgetWorklog\b/);
  assert.match(call, /getRunJournal:\s*\(\)\s*=>\s*runJournal/);
  assert.match(call, /getRoutines:\s*\(\)\s*=>\s*routines/);
  assert.match(call, /getSkills:\s*\(\)\s*=>\s*skills/);
  assert.ok(src.indexOf("const runJournal = createRunJournal(") < start, "runJournal 必须在 bot 创建前已定义");
  assert.match(src, /bot\.routines = routines;/);
  assert.match(src, /bot\.skills = skills;/);
  // getWorklog 必须是解构出来的依赖（不是未定义变量）。
  assert.match(src, /getMemory, getWorklog, getAssistant/);
});

// ---------------------------------------------------------------------------
// 缺失依赖：14 个工具都映射到固定的 E_*_UNAVAILABLE
// ---------------------------------------------------------------------------

test("缺失依赖：getter 缺失 / 返回 null / 抛错 → 每个工具固定 E_*_UNAVAILABLE", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-admin-miss-"));
  const missingDefs = createAdminToolDefs({ userData: dir });
  const m = (name) => missingDefs.find((d) => d.name === name);
  const table = [
    ["routine_list", {}, "E_ROUTINE_UNAVAILABLE"],
    ["routine_update", { id: "r1", name: "x" }, "E_ROUTINE_UNAVAILABLE"],
    ["routine_run", { id: "r1" }, "E_ROUTINE_UNAVAILABLE"],
    ["routine_cancel", { job_id: "j1" }, "E_ROUTINE_UNAVAILABLE"],
    ["skill_list", {}, "E_SKILL_UNAVAILABLE"],
    ["skill_update", { id: "s1", name: "x" }, "E_SKILL_UNAVAILABLE"],
    ["skill_use", { id: "s1" }, "E_SKILL_UNAVAILABLE"],
    ["skill_remove", { id: "s1" }, "E_SKILL_UNAVAILABLE"],
    ["plugin_list", {}, "E_PLUGIN_UNAVAILABLE"],
    ["plugin_logs", { id: "p1" }, "E_PLUGIN_UNAVAILABLE"],
    ["plugin_set_enabled", { id: "p1", enabled: false }, "E_PLUGIN_UNAVAILABLE"],
    ["worklog_list", {}, "E_WORKLOG_UNAVAILABLE"],
    ["run_list", {}, "E_RUNS_UNAVAILABLE"],
    ["automation_list", {}, "E_AUTOMATION_UNAVAILABLE"],
  ];
  for (const [name, args, code] of table) {
    await rejectsWith(m(name).run(args), code, /还拿不到/);
  }

  // getter 抛错也按缺失处理（不把内部异常漏给模型）。
  const boom = () => { throw new Error("getter-boom"); };
  const thrown = createAdminToolDefs({
    getRoutines: boom, getSkills: boom, getPluginManager: boom, getWorklog: boom, getRunJournal: boom, userData: dir,
  });
  for (const [name, args, code] of table) {
    await rejectsWith(thrown.find((d) => d.name === name).run(args), code);
  }

  // 返回对象缺对应方法：该工具 unavailable；只缺写方法时读工具仍可用。
  const partial = createAdminToolDefs({
    getRoutines: () => ({ listRoutines: () => [], listJobs: () => [], snapshot: () => ({ running: null }), files: {} }),
    getSkills: () => ({ list: () => [] }),
    getPluginManager: () => ({ list: () => [{ id: "p1", name: "P1", enabled: false }] }),
    userData: dir,
  });
  const p = (name) => partial.find((d) => d.name === name);
  assert.equal((await p("routine_list").run({})).ok, true);
  assert.equal((await p("skill_list").run({})).ok, true);
  assert.equal((await p("plugin_list").run({})).plugins.length, 1);
  await rejectsWith(p("routine_update").run({ id: "r1", name: "x" }), "E_ROUTINE_UNAVAILABLE");
  await rejectsWith(p("routine_run").run({ id: "r1" }), "E_ROUTINE_UNAVAILABLE");
  await rejectsWith(p("routine_cancel").run({ job_id: "j1" }), "E_ROUTINE_UNAVAILABLE");
  await rejectsWith(p("skill_update").run({ id: "s1", name: "x" }), "E_SKILL_UNAVAILABLE");
  await rejectsWith(p("skill_use").run({ id: "s1" }), "E_SKILL_UNAVAILABLE");
  await rejectsWith(p("skill_remove").run({ id: "s1" }), "E_SKILL_UNAVAILABLE");
  await rejectsWith(p("plugin_set_enabled").run({ id: "p1", enabled: true }), "E_PLUGIN_UNAVAILABLE");
});

// ---------------------------------------------------------------------------
// routine_list
// ---------------------------------------------------------------------------

test("routine_list：精简 routine/job 字段（无 prompt/text/usage 大字段）、最近 20 条新→旧、running、include_jobs=false", async () => {
  const s = setup();
  const r1 = s.routines.add({ name: "早间简报", prompt: "说早上好", trigger: { kind: "daily", time: "08:30" }, enabled: true }).routine;
  const r2 = s.routines.add({ name: "午间活动", prompt: "活动一下", trigger: { kind: "interval", everyMin: 30 }, enabled: false }).routine;
  const r3 = s.routines.add({ name: "收到邮件", prompt: "概括邮件", trigger: { kind: "mail" }, enabled: true }).routine;
  const r4 = s.routines.add({ name: "回家提醒", prompt: "收个尾", trigger: { kind: "scene", scene: "home" }, enabled: true }).routine;
  assert.equal(s.routines.listRoutines().length, 4);

  let lastJobId = "";
  for (let i = 0; i < 22; i++) {
    const r = await s.call("routine_run", { id: r1.id });
    lastJobId = r.job.id;
    await tick();
    const p = s.pending.shift();
    assert.ok(p, "execute 应已被调度");
    p.resolve(i === 21 ? { ok: true, text: "最后一次", artifacts: ["art-a", "art-b"] } : { ok: true, text: `第 ${i} 次` });
    await waitFor(() => (s.routines.listJobs().find((j) => j.id === lastJobId) || {}).status === "done");
  }

  const out = await s.call("routine_list", {});
  assert.equal(out.ok, true);
  assert.equal(out.notice, DATA_NOTICE);
  assert.equal(out.routines.length, 4);
  assert.equal(out.jobs.length, 20, "jobs 最多最近 20 条");
  assert.equal(out.jobs[0].id, lastJobId, "新→旧：第一条是最后创建的任务");
  assert.equal(out.jobs[0].status, "done");
  assert.equal(out.jobs[0].artifactCount, 2);
  assert.equal(out.jobs[0].routineName, "早间简报");
  assert.equal(out.jobs[0].source, "manual");
  assert.equal(out.jobs[0].triggerLabel, "每天 08:30", "job.triggerLabel 取例程触发方式文案（routines.makeJob）");
  assert.equal(out.jobs[0].error, "");
  assert.ok(out.jobs[0].startedAt > 0 && out.jobs[0].finishedAt >= out.jobs[0].startedAt);
  assert.equal(out.running, null);
  assert.deepEqual(Object.keys(out.jobs[0]).sort(), JOB_KEYS);
  for (const j of out.jobs) {
    for (const big of ["prompt", "text", "usage", "allowedTools", "originKey", "dueAt", "expiresAt"]) {
      assert.equal(big in j, false, `routine_list job 不应带 ${big}`);
    }
  }
  const ids = out.jobs.map((j) => j.id);
  assert.equal(new Set(ids).size, 20);
  assert.equal(ids[0], lastJobId);
  // 第 22 个任务之前是第 21 个……第 3 个任务（最近 20 条 = 第 3..22 个）。
  const allJobs = s.routines.listJobs();
  assert.deepEqual(ids, allJobs.slice(-20).reverse().map((j) => j.id));

  // routine 精简字段：不含 consecutiveFailures / graceMs / lastTriggeredAt。
  for (const r of out.routines) assert.deepEqual(Object.keys(r).sort(), ROUTINE_KEYS);
  const v1 = out.routines.find((r) => r.id === r1.id);
  assert.equal(v1.name, "早间简报");
  assert.equal(v1.prompt, "说早上好");
  assert.equal(v1.enabled, true);
  assert.deepEqual(v1.trigger, { kind: "daily", time: "08:30" });
  assert.equal(v1.triggerLabel, "每天 08:30");
  assert.ok(v1.nextDueAt > s.clock.now);
  assert.equal(v1.lastStatus, "done");
  assert.equal(v1.lastJobId, lastJobId);
  assert.equal(v1.allowedTools, null);
  assert.equal(v1.allowedToolsResolved.length, listToolContracts().length, "null = 创建时冻结的宿主工具快照");
  assert.ok(v1.allowedToolsResolved.includes("routine_list"));
  assert.equal(v1.budgetMs, 120000);
  assert.equal(v1.maxToolCalls, 8);
  assert.equal(v1.maxRunsPerDay, 24);
  const v2 = out.routines.find((r) => r.id === r2.id);
  assert.equal(v2.enabled, false);
  assert.equal(v2.nextDueAt, 0);
  assert.equal(v2.lastRunAt, 0);
  assert.equal(out.routines.find((r) => r.id === r3.id).triggerLabel, "收到新邮件时");
  assert.equal(out.routines.find((r) => r.id === r4.id).triggerLabel, "进入居家场景时");
  assert.equal(JSON.stringify(out).includes("SECRET"), false);

  // include_jobs=false：只列例程，jobs 为空。
  const noJobs = await s.call("routine_list", { include_jobs: false });
  assert.equal(noJobs.ok, true);
  assert.equal(noJobs.routines.length, 4);
  assert.deepEqual(noJobs.jobs, []);
  assert.equal(noJobs.running, null);

  // include_jobs 非布尔：不静默当真，E_ARGS。
  await rejectsWith(s.call("routine_list", { include_jobs: "yes" }), "E_ARGS");
  await rejectsWith(s.call("routine_list", { include_jobs: 0 }), "E_ARGS");

  // running：有一个在跑（execute 挂起）时给 jobId；include_jobs=false 时仍给 running。
  const started = await s.call("routine_run", { id: r2.id });
  await tick();
  const withRun = await s.call("routine_list", {});
  assert.equal(withRun.running, started.job.id);
  assert.equal(withRun.jobs[0].id, started.job.id);
  assert.equal(withRun.jobs[0].status, "running");
  const noJobsRun = await s.call("routine_list", { include_jobs: false });
  assert.equal(noJobsRun.running, started.job.id);
  assert.deepEqual(noJobsRun.jobs, []);
  s.pending.shift().resolve({ ok: true, text: "done" });
  await waitFor(() => (s.routines.listJobs().find((j) => j.id === started.job.id) || {}).status === "done");
});

test("routine_list：routines 最多 50 / jobs 最多 20（fake 过量数据）；无 prompt/text 泄露", async () => {
  const routines = Array.from({ length: 60 }, (_, i) => ({
    id: `r${i}`, name: `R${i}`, prompt: "p", enabled: true, trigger: { kind: "manual" }, triggerLabel: "手动运行",
    nextDueAt: 0, lastRunAt: 0, lastJobId: "", lastStatus: "", budgetMs: 120000, maxToolCalls: 8,
    maxRunsPerDay: 24, allowedTools: null, allowedToolsResolved: null, createdAt: 1, updatedAt: 1,
  }));
  const jobs = Array.from({ length: 30 }, (_, i) => ({
    id: `j${i}`, routineId: "r0", routineName: "R0", source: "manual", status: "done", triggerLabel: "手动运行",
    createdAt: i + 1, startedAt: i + 1, finishedAt: i + 2, error: "", artifacts: [], prompt: "SECRET-PROMPT", text: "SECRET-TEXT",
  }));
  const { defs } = setup({ getRoutines: () => ({ listRoutines: () => routines, listJobs: () => jobs, snapshot: () => ({ running: null }) }) });
  const out = await defs.find((d) => d.name === "routine_list").run({});
  assert.equal(out.routines.length, 50);
  assert.equal(out.jobs.length, 20);
  assert.deepEqual(out.jobs.map((j) => j.id), jobs.slice(-20).reverse().map((j) => j.id));
  assert.equal(JSON.stringify(out).includes("SECRET"), false);
});

// ---------------------------------------------------------------------------
// routine_update
// ---------------------------------------------------------------------------

test("routine_update：逐字段（name/prompt/enabled/trigger/数值/allowed_tools/reset）生效；changed 为 routine 视图字段名；enabled 只走 setEnabled", async () => {
  const s = setup();
  const r1 = s.routines.add({ name: "早间简报", prompt: "说早上好", trigger: { kind: "daily", time: "08:30" }, enabled: true }).routine;
  const r2 = s.routines.add({ name: "午后停一停", prompt: "活动一下", trigger: { kind: "interval", everyMin: 60 }, enabled: false }).routine;

  const updateCalls = [];
  const setEnabledCalls = [];
  const origUpdate = s.routines.update.bind(s.routines);
  const origSetEnabled = s.routines.setEnabled.bind(s.routines);
  s.routines.update = (id, patch, at) => {
    updateCalls.push({ id, patch: JSON.parse(JSON.stringify(patch)) });
    return origUpdate(id, patch, at);
  };
  s.routines.setEnabled = (id, enabled, at) => {
    setEnabledCalls.push([id, enabled]);
    return origSetEnabled(id, enabled, at);
  };

  // name
  let r = await s.call("routine_update", { id: r1.id, name: "  B1 新早间  " });
  assert.equal(r.ok, true);
  assert.deepEqual(r.changed, ["name"]);
  assert.equal(r.routine.name, "B1 新早间");
  assert.equal(r.routine.prompt, "说早上好", "未传的字段保持原样");
  assert.equal(r.routine.triggerLabel, "每天 08:30");
  assert.match(r.notice, /已更新例程/);
  assert.deepEqual(updateCalls.at(-1).patch, { name: "B1 新早间" });
  assert.equal("enabled" in updateCalls.at(-1).patch, false, "enabled 不进 update patch");
  assert.equal(setEnabledCalls.length, 0, "只改 name 不得调 setEnabled");

  // prompt
  r = await s.call("routine_update", { id: r1.id, prompt: "  新任务说明  " });
  assert.deepEqual(r.changed, ["prompt"]);
  assert.equal(r.routine.prompt, "新任务说明");

  // enabled：false → true，走 setEnabled（update 不处理 enabled），并重算 nextDueAt。
  const beforeSet = updateCalls.length;
  r = await s.call("routine_update", { id: r2.id, enabled: true });
  assert.deepEqual(r.changed, ["enabled"]);
  assert.equal(r.routine.enabled, true);
  assert.equal(r.routine.nextDueAt, s.clock.now + 60 * 60000);
  assert.equal(updateCalls.length, beforeSet, "只改 enabled 不得调 update");
  assert.deepEqual(setEnabledCalls.at(-1), [r2.id, true]);
  assert.equal(setEnabledCalls.length, 1);

  // trigger: daily（time 归一成 HH:MM；接受 1 位小时）
  r = await s.call("routine_update", { id: r2.id, trigger_kind: "daily", time: "6:45" });
  assert.deepEqual(r.changed, ["trigger"]);
  assert.deepEqual(r.routine.trigger, { kind: "daily", time: "06:45" });
  assert.equal(r.routine.triggerLabel, "每天 06:45");
  assert.ok(r.routine.nextDueAt > s.clock.now);
  // trigger: interval
  r = await s.call("routine_update", { id: r2.id, trigger_kind: "interval", every_min: 30 });
  assert.deepEqual(r.changed, ["trigger"]);
  assert.deepEqual(r.routine.trigger, { kind: "interval", everyMin: 30 });
  assert.equal(r.routine.triggerLabel, "每 30 分钟");
  assert.equal(r.routine.nextDueAt, s.clock.now + 30 * 60000);
  // trigger: manual
  r = await s.call("routine_update", { id: r2.id, trigger_kind: "manual" });
  assert.deepEqual(r.changed, ["trigger"]);
  assert.deepEqual(r.routine.trigger, { kind: "manual" });
  assert.equal(r.routine.triggerLabel, "手动运行");
  assert.equal(r.routine.nextDueAt, 0);
  assert.equal(r.changed.includes("trigger_kind"), false, "changed 用 routine 视图字段名 trigger");

  // 数值字段
  r = await s.call("routine_update", { id: r2.id, max_runs_per_day: 7, max_tool_calls: 3, budget_ms: 45000 });
  assert.deepEqual(r.changed, ["maxRunsPerDay", "maxToolCalls", "budgetMs"]);
  assert.equal(r.routine.maxRunsPerDay, 7);
  assert.equal(r.routine.maxToolCalls, 3);
  assert.equal(r.routine.budgetMs, 45000);
  assert.equal(r.routine.trigger.kind, "manual", "未传 trigger 时触发方式不变");

  // allowed_tools：去重；白名单只缩权（allowedToolsResolved 置 null）。
  r = await s.call("routine_update", { id: r2.id, allowed_tools: ["workspace_read", "routine_list", "workspace_read"] });
  assert.deepEqual(r.changed, ["allowedTools"]);
  assert.deepEqual(r.routine.allowedTools, ["workspace_read", "routine_list"]);
  assert.equal(r.routine.allowedToolsResolved, null);
  // allowed_tools: [] = 不允许任何工具（不是 null）。
  r = await s.call("routine_update", { id: r2.id, allowed_tools: [] });
  assert.deepEqual(r.routine.allowedTools, []);
  assert.equal(r.routine.allowedToolsResolved, null);

  // reset_allowed_tools:true → allowedTools:null，allowedToolsResolved 回到宿主默认快照（不含插件工具）。
  r = await s.call("routine_update", { id: r2.id, reset_allowed_tools: true });
  assert.deepEqual(r.changed, ["allowedTools"]);
  assert.equal(r.routine.allowedTools, null);
  const hostNames = listToolContracts().filter((t) => !t.pluginId).map((t) => t.name);
  assert.deepEqual(r.routine.allowedToolsResolved, hostNames);
  assert.equal(r.routine.allowedToolsResolved.length, listToolContracts().length);

  // 一次性全字段：changed 顺序固定，update patch 无 enabled，enabled 走 setEnabled。
  const setBefore = setEnabledCalls.length;
  r = await s.call("routine_update", {
    id: r1.id, name: "全字段", prompt: "全字段说明", enabled: false, trigger_kind: "interval", every_min: 15,
    max_runs_per_day: 5, max_tool_calls: 4, budget_ms: 30000, allowed_tools: ["workspace_read"],
  });
  assert.deepEqual(r.changed, ["name", "prompt", "trigger", "maxRunsPerDay", "maxToolCalls", "budgetMs", "allowedTools", "enabled"]);
  assert.equal(r.routine.name, "全字段");
  assert.equal(r.routine.prompt, "全字段说明");
  assert.equal(r.routine.enabled, false);
  assert.equal(r.routine.nextDueAt, 0);
  assert.deepEqual(r.routine.trigger, { kind: "interval", everyMin: 15 });
  assert.equal(r.routine.maxRunsPerDay, 5);
  assert.equal(r.routine.maxToolCalls, 4);
  assert.equal(r.routine.budgetMs, 30000);
  assert.deepEqual(r.routine.allowedTools, ["workspace_read"]);
  assert.equal(r.routine.allowedToolsResolved, null);
  const lastPatch = updateCalls.at(-1).patch;
  assert.equal("enabled" in lastPatch, false);
  assert.deepEqual(Object.keys(lastPatch).sort(), ["allowedTools", "budgetMs", "maxRunsPerDay", "maxToolCalls", "name", "prompt", "trigger"]);
  assert.deepEqual(setEnabledCalls.at(-1), [r1.id, false]);
  assert.equal(setEnabledCalls.length, setBefore + 1);

  // 只改回自己的同名：不是重复，允许。
  r = await s.call("routine_update", { id: r1.id, name: "全字段" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.changed, ["name"]);

  // 落盘：routines.json 已写新值。
  const saved = JSON.parse(fs.readFileSync(path.join(s.dir, "agent", "routines.json"), "utf8"));
  const savedR1 = saved.routines.find((x) => x.id === r1.id);
  assert.equal(savedR1.name, "全字段");
  assert.equal(savedR1.trigger.everyMin, 15);
  assert.equal(savedR1.enabled, false);

  // 未给出的字段不动：r2 保持 allowedTools:null 的 reset 快照。
  const r2v = (await s.call("routine_list", {})).routines.find((x) => x.id === r2.id);
  assert.equal(r2v.allowedTools, null);
  assert.deepEqual(r2v.allowedToolsResolved, hostNames);
});

test("routine_update：边界值合法（00:00/23:59、every_min 5/1440、0/96、1/50、1000/3600000）；undefined 未知 key 当未给", async () => {
  const s = setup();
  const rid = s.routines.add({ name: "边界", prompt: "做点事", trigger: { kind: "manual" }, enabled: false }).routine.id;
  let r = await s.call("routine_update", {
    id: rid, trigger_kind: "daily", time: "00:00", max_runs_per_day: 0, max_tool_calls: 1, budget_ms: 1000,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.routine.trigger, { kind: "daily", time: "00:00" });
  assert.equal(r.routine.maxRunsPerDay, 0);
  assert.equal(r.routine.maxToolCalls, 1);
  assert.equal(r.routine.budgetMs, 1000);
  r = await s.call("routine_update", {
    id: rid, trigger_kind: "daily", time: "23:59", max_runs_per_day: 96, max_tool_calls: 50, budget_ms: 3600000,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.routine.trigger, { kind: "daily", time: "23:59" });
  assert.equal(r.routine.maxRunsPerDay, 96);
  assert.equal(r.routine.maxToolCalls, 50);
  assert.equal(r.routine.budgetMs, 3600000);
  r = await s.call("routine_update", { id: rid, trigger_kind: "interval", every_min: 5 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.routine.trigger, { kind: "interval", everyMin: 5 });
  r = await s.call("routine_update", { id: rid, trigger_kind: "interval", every_min: 1440 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.routine.trigger, { kind: "interval", everyMin: 1440 });
  // pi 可能把未填字段带成 undefined：未知 key 值为 undefined 当未给。
  r = await s.call("routine_update", { id: rid, name: "边界改名", bogus_unknown: undefined, enabled: undefined });
  assert.equal(r.ok, true);
  assert.deepEqual(r.changed, ["name"]);
  assert.equal(r.routine.name, "边界改名");
});

test("routine_update：非法参数一律 E_ARGS（空 patch/未知 key/坏 trigger/越界/坏工具名/reset 冲突），不改任何字段、不触达 manager 写方法", async () => {
  const s = setup();
  const r1 = s.routines.add({ name: "甲例程", prompt: "做甲", trigger: { kind: "daily", time: "08:30" }, enabled: true }).routine;
  const r2 = s.routines.add({ name: "乙例程", prompt: "做乙", trigger: { kind: "interval", everyMin: 60 }, enabled: false }).routine;
  const id = r1.id;
  const before = JSON.stringify(s.routines.listRoutines());
  const calls = { update: 0, setEnabled: 0 };
  const origUpdate = s.routines.update.bind(s.routines);
  const origSet = s.routines.setEnabled.bind(s.routines);
  s.routines.update = (...args) => { calls.update += 1; return origUpdate(...args); };
  s.routines.setEnabled = (...args) => { calls.setEnabled += 1; return origSet(...args); };

  const bad = [
    // id 与空 patch
    [{}, "E_ARGS"], [{ id: "" }, "E_ARGS"], [{ id: "   " }, "E_ARGS"], [{ id: 123 }, "E_ARGS"],
    [{ id }, "E_ARGS"], [{ id, name: undefined }, "E_ARGS"],
    // 未知 key（有值）
    [{ id, bogus: 1 }, "E_ARGS"], [{ id, name: "合法", extra_key: "x" }, "E_ARGS"], [{ id, enabled: true, unknown: false }, "E_ARGS"],
    // 类型错
    [{ id, name: 42 }, "E_ARGS"], [{ id, name: null }, "E_ARGS"],
    [{ id, prompt: 42 }, "E_ARGS"], [{ id, prompt: null }, "E_ARGS"],
    [{ id, enabled: "true" }, "E_ARGS"], [{ id, enabled: 1 }, "E_ARGS"], [{ id, enabled: null }, "E_ARGS"],
    // 空 name / prompt
    [{ id, name: "" }, "E_ARGS"], [{ id, name: "   " }, "E_ARGS"],
    [{ id, prompt: "" }, "E_ARGS"], [{ id, prompt: "   " }, "E_ARGS"],
    // time / every_min 必须配 trigger_kind
    [{ id, time: "08:00" }, "E_ARGS"], [{ id, every_min: 10 }, "E_ARGS"], [{ id, time: "08:00", every_min: 10 }, "E_ARGS"],
    // 坏 trigger
    [{ id, trigger_kind: "weekly" }, "E_ARGS"], [{ id, trigger_kind: "webhook" }, "E_ARGS"],
    [{ id, trigger_kind: 1 }, "E_ARGS"],
    [{ id, trigger_kind: "daily" }, "E_ARGS"],
    [{ id, trigger_kind: "daily", time: "25:99" }, "E_ARGS"],
    [{ id, trigger_kind: "daily", time: "24:00" }, "E_ARGS"],
    [{ id, trigger_kind: "daily", time: "08:60" }, "E_ARGS"],
    [{ id, trigger_kind: "daily", time: "8:5" }, "E_ARGS"],
    [{ id, trigger_kind: "daily", time: "0830" }, "E_ARGS"],
    [{ id, trigger_kind: "daily", time: 830 }, "E_ARGS"],
    [{ id, trigger_kind: "daily", time: null }, "E_ARGS"],
    [{ id, trigger_kind: "daily", time: "08:00", every_min: 10 }, "E_ARGS"],
    [{ id, trigger_kind: "interval" }, "E_ARGS"],
    [{ id, trigger_kind: "interval", every_min: 4 }, "E_ARGS"],
    [{ id, trigger_kind: "interval", every_min: 1441 }, "E_ARGS"],
    [{ id, trigger_kind: "interval", every_min: 10.5 }, "E_ARGS"],
    [{ id, trigger_kind: "interval", every_min: "10" }, "E_ARGS"],
    [{ id, trigger_kind: "interval", every_min: null }, "E_ARGS"],
    [{ id, trigger_kind: "interval", every_min: 10, time: "08:00" }, "E_ARGS"],
    [{ id, trigger_kind: "manual", time: "08:00" }, "E_ARGS"],
    [{ id, trigger_kind: "manual", every_min: 10 }, "E_ARGS"],
    // 数值越界 / 非整数 / 类型错（不静默夹紧）
    [{ id, max_runs_per_day: -1 }, "E_ARGS"], [{ id, max_runs_per_day: 97 }, "E_ARGS"],
    [{ id, max_runs_per_day: 1.5 }, "E_ARGS"], [{ id, max_runs_per_day: "5" }, "E_ARGS"],
    [{ id, max_tool_calls: 0 }, "E_ARGS"], [{ id, max_tool_calls: 51 }, "E_ARGS"],
    [{ id, max_tool_calls: 2.5 }, "E_ARGS"], [{ id, max_tool_calls: "3" }, "E_ARGS"],
    [{ id, budget_ms: 999 }, "E_ARGS"], [{ id, budget_ms: 3600001 }, "E_ARGS"],
    [{ id, budget_ms: 1.5 }, "E_ARGS"], [{ id, budget_ms: "30000" }, "E_ARGS"],
    // allowed_tools
    [{ id, allowed_tools: "workspace_read" }, "E_ARGS"],
    [{ id, allowed_tools: ["not_a_tool"] }, "E_ARGS"],
    [{ id, allowed_tools: ["routine_list", "nope_tool"] }, "E_ARGS"],
    [{ id, allowed_tools: [123] }, "E_ARGS"],
    [{ id, allowed_tools: [""] }, "E_ARGS"],
    [{ id, allowed_tools: Array.from({ length: 41 }, () => "routine_list") }, "E_ARGS"],
    [{ id, allowed_tools: ["routine_list"], reset_allowed_tools: true }, "E_ARGS"],
    [{ id, reset_allowed_tools: "yes" }, "E_ARGS"], [{ id, reset_allowed_tools: 1 }, "E_ARGS"],
    [{ id, reset_allowed_tools: false }, "E_ARGS"],
    // 组合：前面的字段合法、后面失败 → 也绝不能改一半
    [{ id, name: "合法新名", prompt: "   " }, "E_ARGS"],
    [{ id, name: "合法新名", max_tool_calls: 999 }, "E_ARGS"],
    [{ id, name: "合法新名", allowed_tools: ["nope"] }, "E_ARGS"],
    [{ id, name: "合法新名", trigger_kind: "daily", time: "25:00" }, "E_ARGS"],
    [{ id, name: "合法新名", reset_allowed_tools: true, allowed_tools: [] }, "E_ARGS"],
    [{ id, name: "合法新名", enabled: "no" }, "E_ARGS"],
  ];
  for (const [args, code] of bad) {
    await rejectsWith(s.call("routine_update", args), code, undefined);
  }
  assert.equal(JSON.stringify(s.routines.listRoutines()), before, "任何被拒调用都不得改字段（含组合参数不得改一半）");
  assert.equal(calls.update, 0);
  assert.equal(calls.setEnabled, 0);

  // 未知 id：合法参数也找不到 → E_ROUTINE_NOT_FOUND，且不写。
  for (const args of [{ id: "r-missing", name: "x" }, { id: "r-missing", enabled: true }, { id: "r-missing", trigger_kind: "manual" }]) {
    await rejectsWith(s.call("routine_update", args), "E_ROUTINE_NOT_FOUND", /没有这条例程/);
  }
  assert.equal(JSON.stringify(s.routines.listRoutines()), before);
  assert.equal(calls.update, 0);
  assert.equal(calls.setEnabled, 0);

  // 同名冲突：先查后写 → E_ROUTINE_UPDATE，且 r2 的名字不变（不会改一半）。
  await rejectsWith(s.call("routine_update", { id: r2.id, name: "甲例程" }), "E_ROUTINE_UPDATE", /重复/);
  assert.equal(s.routines.listRoutines().find((r) => r.id === r2.id).name, "乙例程");
  await rejectsWith(s.call("routine_update", { id: r2.id, name: "甲例程", prompt: "新说明" }), "E_ROUTINE_UPDATE", /重复/);
  assert.equal(s.routines.listRoutines().find((r) => r.id === r2.id).prompt, "做乙");
  assert.equal(calls.update, 0, "同名冲突在工具层先查先拒，连 manager.update 都不触达");

  s.routines.update = origUpdate;
  s.routines.setEnabled = origSet;
});

test("routine_update：manager 返回 {ok:false,error} / 抛错时的映射（E_ROUTINE_UPDATE / E_ROUTINE_NOT_FOUND），不谎报成功", async () => {
  const s = setup();
  const rid = s.routines.add({ name: "映射", prompt: "做", trigger: { kind: "daily", time: "08:30" }, enabled: true }).routine.id;
  const before = JSON.stringify(s.routines.listRoutines());
  const origUpdate = s.routines.update;
  const origSet = s.routines.setEnabled;
  try {
    s.routines.update = () => ({ ok: false, error: "E_DUPLICATE" });
    await rejectsWith(s.call("routine_update", { id: rid, name: "另一个" }), "E_ROUTINE_UPDATE", /重复|E_DUPLICATE/);
    s.routines.update = () => ({ ok: false, error: "E_NOT_FOUND" });
    await rejectsWith(s.call("routine_update", { id: rid, name: "另一个" }), "E_ROUTINE_NOT_FOUND", /没有这条例程/);
    s.routines.update = () => ({ ok: false, error: "E_WEIRD" });
    await rejectsWith(s.call("routine_update", { id: rid, name: "另一个" }), "E_ROUTINE_UPDATE", /E_WEIRD/);
    s.routines.update = () => { throw new Error("update-boom"); };
    await rejectsWith(s.call("routine_update", { id: rid, name: "另一个" }), "E_ROUTINE_UPDATE", /update-boom/);
    s.routines.update = () => null;
    await rejectsWith(s.call("routine_update", { id: rid, name: "另一个" }), "E_ROUTINE_UPDATE");

    s.routines.update = origUpdate;
    s.routines.setEnabled = () => ({ ok: false, error: "E_WEIRD" });
    await rejectsWith(s.call("routine_update", { id: rid, enabled: false }), "E_ROUTINE_UPDATE", /E_WEIRD/);
    // 组合 name + enabled：enabled 先写，失败时字段不得被改（B1 第二波审计）。
    await rejectsWith(s.call("routine_update", { id: rid, name: "不应生效", enabled: false }), "E_ROUTINE_UPDATE", /E_WEIRD/);
    assert.equal(s.routines.listRoutines().find((r) => r.id === rid).name, "映射", "enabled 失败时 name 不得先改");
    s.routines.setEnabled = () => ({ ok: false, error: "E_NOT_FOUND" });
    await rejectsWith(s.call("routine_update", { id: rid, enabled: false }), "E_ROUTINE_NOT_FOUND");
    s.routines.setEnabled = () => { throw new Error("set-boom"); };
    await rejectsWith(s.call("routine_update", { id: rid, enabled: false }), "E_ROUTINE_UPDATE", /set-boom/);
    s.routines.setEnabled = () => null;
    await rejectsWith(s.call("routine_update", { id: rid, enabled: false }), "E_ROUTINE_UPDATE");
  } finally {
    s.routines.update = origUpdate;
    s.routines.setEnabled = origSet;
  }
  assert.equal(JSON.stringify(s.routines.listRoutines()), before, "这些失败路径也不得改任何字段");
});

// ---------------------------------------------------------------------------
// routine_run / routine_cancel
// ---------------------------------------------------------------------------

test("routine_run：入队即返回、不等待完成；job 快照 shape；出现 listJobs；未知 id E_ROUTINE_NOT_FOUND；关闭 E_ROUTINE_FEATURE", async () => {
  const s = setup();
  const r = s.routines.add({ name: "立即运行", prompt: "做点事", trigger: { kind: "manual" }, enabled: true }).routine;
  const out = await s.call("routine_run", { id: r.id });
  assert.equal(out.ok, true);
  assert.deepEqual(Object.keys(out.job).sort(), ["id", "routineId", "routineName", "source", "status", "triggerLabel"]);
  assert.equal(out.job.source, "manual");
  assert.equal(out.job.routineId, r.id);
  assert.equal(out.job.routineName, "立即运行");
  assert.equal(out.job.triggerLabel, "手动运行");
  assert.ok(["queued", "running"].includes(out.job.status));
  assert.equal(out.queued, true);
  assert.match(out.notice, /不等待/);
  // 不等待：execute 挂起时 job 仍在 running，工具已经返回。
  await tick();
  const job = s.routines.listJobs().find((j) => j.id === out.job.id);
  assert.ok(job, "job 应出现在 listJobs");
  assert.equal(job.status, "running");
  assert.equal(s.pending.length, 1);
  assert.equal(s.executed.length, 1);
  assert.equal(s.executed[0].originKey, `routine:${r.id}`);
  assert.equal(job.source, "manual");
  assert.equal(job.prompt, "做点事", "任务 prompt 只在内部 job 里，不在工具返回里");
  assert.equal("prompt" in out.job, false);
  // 放行后完成，routine 的 lastJobId/lastStatus 更新。
  s.pending.shift().resolve({ ok: true, text: "完成了" });
  await waitFor(() => (s.routines.listJobs().find((j) => j.id === out.job.id) || {}).status === "done");
  const after = s.routines.listRoutines().find((x) => x.id === r.id);
  assert.equal(after.lastJobId, out.job.id);
  assert.equal(after.lastStatus, "done");

  // 未知 id → E_ROUTINE_NOT_FOUND，不产生新 job。
  const jobsBefore = s.routines.listJobs().length;
  await rejectsWith(s.call("routine_run", { id: "r-missing" }), "E_ROUTINE_NOT_FOUND", /没有这条例程/);
  assert.equal(s.routines.listJobs().length, jobsBefore);

  // 空 id / 类型错 → E_ARGS。
  await rejectsWith(s.call("routine_run", {}), "E_ARGS");
  await rejectsWith(s.call("routine_run", { id: "  " }), "E_ARGS");
  await rejectsWith(s.call("routine_run", { id: 123 }), "E_ARGS");

  // AI / 例程关闭：routines.runNow → E_FEATURE_OFF → 工具映射 E_ROUTINE_FEATURE；不产生 job。
  const off = setup({ routinesEnabled: () => false });
  const offRoutine = off.routines.add({ name: "关着的", prompt: "做", trigger: { kind: "manual" }, enabled: true }).routine;
  await rejectsWith(off.call("routine_run", { id: offRoutine.id }), "E_ROUTINE_FEATURE", /AI|例程/);
  assert.equal(off.routines.listJobs().length, 0);

  // 第二条在第一条 running 时入队：status queued、queued true；取消排队任务。
  const s2 = setup();
  const rid2 = s2.routines.add({ name: "排队测试", prompt: "做", trigger: { kind: "manual" }, enabled: true }).routine.id;
  const first = await s2.call("routine_run", { id: rid2 });
  await tick();
  const second = await s2.call("routine_run", { id: rid2 });
  assert.equal(second.ok, true);
  assert.equal(second.job.status, "queued");
  assert.equal(second.queued, true);
  assert.equal(s2.routines.listJobs().find((j) => j.id === first.job.id).status, "running");
  assert.equal(s2.routines.listJobs().find((j) => j.id === second.job.id).status, "queued");
  const cancel = await s2.call("routine_cancel", { job_id: second.job.id });
  assert.equal(cancel.ok, true);
  assert.equal(cancel.cancelled, true);
  assert.equal(s2.routines.listJobs().find((j) => j.id === second.job.id).status, "cancelled");
  s2.pending.shift().resolve({ ok: true, text: "done" });
  await waitFor(() => (s2.routines.listJobs().find((j) => j.id === first.job.id) || {}).status === "done");
});

test("routine_cancel：queued → cancelled；running → abort 请求（最终 cancelled）；已结束/未知 → E_ROUTINE_JOB 且无副作用；空 job_id E_ARGS", async () => {
  const s = setup();
  const rid = s.routines.add({ name: "取消测试", prompt: "做", trigger: { kind: "manual" }, enabled: true }).routine.id;
  const first = await s.call("routine_run", { id: rid });
  await tick();
  const second = await s.call("routine_run", { id: rid });
  assert.equal(first.job.status, "running");
  assert.equal(second.job.status, "queued");
  assert.equal(s.pending.length, 1, "单并发：只有第一条在执行");

  // queued：直接标记 cancelled，不触发 execute。
  const c1 = await s.call("routine_cancel", { job_id: second.job.id });
  assert.equal(c1.ok, true);
  assert.equal(c1.jobId, second.job.id);
  assert.equal(c1.cancelled, true);
  assert.match(c1.notice, /取消/);
  const j2 = s.routines.listJobs().find((j) => j.id === second.job.id);
  assert.equal(j2.status, "cancelled");
  assert.equal(j2.error, "E_CANCELLED");
  assert.equal(s.pending.length, 1, "排队任务取消不得调 execute");

  // running：发 abort，最终 cancelled / E_AI_ABORTED。
  const c2 = await s.call("routine_cancel", { job_id: first.job.id });
  assert.equal(c2.ok, true);
  assert.equal(c2.jobId, first.job.id);
  assert.equal(c2.cancelled, true);
  assert.equal(s.pending[0].hooks.signal.aborted, true, "controller.abort() 应已发出");
  await waitFor(() => (s.routines.listJobs().find((j) => j.id === first.job.id) || {}).status === "cancelled");
  const j1 = s.routines.listJobs().find((j) => j.id === first.job.id);
  assert.equal(j1.status, "cancelled");
  assert.equal(j1.error, "E_AI_ABORTED");
  s.pending.length = 0;

  // 已结束（cancelled）再取消 / 未知 job → E_ROUTINE_JOB；任务列表与例程不变。
  const jobsBefore = JSON.stringify(s.routines.listJobs());
  const routinesBefore = JSON.stringify(s.routines.listRoutines());
  await rejectsWith(s.call("routine_cancel", { job_id: first.job.id }), "E_ROUTINE_JOB", /已经结束|不在运行/);
  await rejectsWith(s.call("routine_cancel", { job_id: second.job.id }), "E_ROUTINE_JOB");
  await rejectsWith(s.call("routine_cancel", { job_id: "j-missing" }), "E_ROUTINE_JOB", /没有这条任务/);
  assert.equal(JSON.stringify(s.routines.listJobs()), jobsBefore);
  assert.equal(JSON.stringify(s.routines.listRoutines()), routinesBefore);

  // 空 job_id / 类型错 → E_ARGS。
  await rejectsWith(s.call("routine_cancel", {}), "E_ARGS");
  await rejectsWith(s.call("routine_cancel", { job_id: "  " }), "E_ARGS");
  await rejectsWith(s.call("routine_cancel", { job_id: 123 }), "E_ARGS");

  // 已 done 的 job 也不能取消。
  const s2 = setup();
  const rid2 = s2.routines.add({ name: "完成后再取消", prompt: "做", trigger: { kind: "manual" }, enabled: true }).routine.id;
  const doneId = await startAndFinish(s2, rid2);
  assert.equal(s2.routines.listJobs().find((j) => j.id === doneId).status, "done");
  await rejectsWith(s2.call("routine_cancel", { job_id: doneId }), "E_ROUTINE_JOB", /已经结束/);
  assert.equal(s2.routines.listJobs().find((j) => j.id === doneId).status, "done");
});

// ---------------------------------------------------------------------------
// skill_*
// ---------------------------------------------------------------------------

test("skill_list：返回 manager 白名单纯 view（含 instructions/tools/时间/lastJobId），notice 为数据声明；最多 20 条", async () => {
  const s = setup();
  const a = s.skills.add({ name: "周报整理", instructions: "把本周做的事整理成三点", tools: ["workspace_read", "todo_list"] }).skill;
  const b = s.skills.add({ name: "会议纪要", instructions: " 总结会议结论 ", tools: ["note_create"] }).skill;
  const out = await s.call("skill_list", {});
  assert.equal(out.ok, true);
  assert.equal(out.notice, DATA_NOTICE);
  assert.equal(out.skills.length, 2);
  for (const sk of out.skills) assert.deepEqual(Object.keys(sk).sort(), SKILL_KEYS);
  const va = out.skills.find((x) => x.id === a.id);
  assert.equal(va.name, "周报整理");
  assert.equal(va.instructions, "把本周做的事整理成三点");
  assert.deepEqual(va.tools, ["workspace_read", "todo_list"]);
  assert.equal(va.lastRunAt, 0);
  assert.equal(va.lastJobId, "");
  assert.equal(va.createdAt, s.clock.now);
  assert.equal(out.skills.find((x) => x.id === b.id).instructions, "总结会议结论");
  // 20 条上限：manager 最多 20；直接给 30 条 view 也只回 20。
  const { defs } = setup({
    getSkills: () => ({ list: () => Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, instructions: "x", tools: [], createdAt: 1, updatedAt: 1, lastRunAt: 0, lastJobId: "" })) }),
  });
  const capped = await defs.find((d) => d.name === "skill_list").run({});
  assert.equal(capped.skills.length, 20);
});

test("skill_update：改 name/instructions/tools（normalizeTools 去重/丢弃坏名/≤40 截断）；空 patch/未知 key/空说明/重复/未知 id 拒绝且不改", async () => {
  const s = setup();
  const a = s.skills.add({ name: "模板甲", instructions: "原来的说明", tools: ["workspace_read"] }).skill;
  const b = s.skills.add({ name: "模板乙", instructions: "乙的说明", tools: [] }).skill;

  // name
  let r = await s.call("skill_update", { id: a.id, name: "  模板甲改  " });
  assert.equal(r.ok, true);
  assert.equal(r.skill.name, "模板甲改");
  assert.equal(r.skill.instructions, "原来的说明");
  assert.deepEqual(r.skill.tools, ["workspace_read"]);
  assert.match(r.notice, /已更新技能模板/);
  assert.deepEqual(Object.keys(r.skill).sort(), SKILL_KEYS);

  // instructions
  r = await s.call("skill_update", { id: a.id, instructions: "新的说明" });
  assert.equal(r.skill.instructions, "新的说明");
  assert.equal(r.skill.name, "模板甲改");

  // tools：去重、非法名丢弃、未知但格式合法的名字保留（只缩权、不授予权限）。
  r = await s.call("skill_update", { id: a.id, tools: ["workspace_read", "Bad Name", "workspace_read", "todo_list", "future_tool", ""] });
  assert.deepEqual(r.skill.tools, ["workspace_read", "todo_list", "future_tool"]);
  r = await s.call("skill_update", { id: a.id, tools: [] });
  assert.deepEqual(r.skill.tools, []);
  r = await s.call("skill_update", { id: a.id, tools: ["workspace_read", "workspace_read"] });
  assert.deepEqual(r.skill.tools, ["workspace_read"]);
  // ≤40：走 normalizeTools 截断到 40。
  const many = Array.from({ length: 45 }, (_, i) => `tool_${i}`);
  r = await s.call("skill_update", { id: a.id, tools: many });
  assert.equal(r.skill.tools.length, 40);
  assert.deepEqual(r.skill.tools, many.slice(0, 40));

  // 组合字段一次改。
  r = await s.call("skill_update", { id: a.id, name: "组合改名", instructions: "组合说明", tools: ["todo_list"] });
  assert.equal(r.skill.name, "组合改名");
  assert.equal(r.skill.instructions, "组合说明");
  assert.deepEqual(r.skill.tools, ["todo_list"]);

  // 只改自己的同名：合法。
  r = await s.call("skill_update", { id: a.id, name: "组合改名" });
  assert.equal(r.ok, true);

  // ---- 拒绝：全部不得改任何字段 ----
  const before = JSON.stringify(s.skills.list());
  await rejectsWith(s.call("skill_update", {}), "E_ARGS");
  await rejectsWith(s.call("skill_update", { id: "" }), "E_ARGS");
  await rejectsWith(s.call("skill_update", { id: a.id }), "E_ARGS", /至少要给一项/);
  await rejectsWith(s.call("skill_update", { id: a.id, bogus: 1 }), "E_ARGS", /不认识的参数/);
  await rejectsWith(s.call("skill_update", { id: a.id, name: "合法", unknown_key: "x" }), "E_ARGS");
  await rejectsWith(s.call("skill_update", { id: a.id, name: 42 }), "E_ARGS");
  await rejectsWith(s.call("skill_update", { id: a.id, instructions: 42 }), "E_ARGS");
  await rejectsWith(s.call("skill_update", { id: a.id, tools: "workspace_read" }), "E_ARGS");
  await rejectsWith(s.call("skill_update", { id: a.id, name: "   " }), "E_SKILL_UPDATE", /E_SKILL_NAME/);
  await rejectsWith(s.call("skill_update", { id: a.id, instructions: "" }), "E_SKILL_UPDATE", /E_SKILL_INSTRUCTIONS/);
  await rejectsWith(s.call("skill_update", { id: a.id, instructions: "   " }), "E_SKILL_UPDATE", /E_SKILL_INSTRUCTIONS/);
  // 组合：name 合法 + instructions 空 → 先校验，不出现 manager 的「先改 name 再报错」半截状态。
  await rejectsWith(s.call("skill_update", { id: a.id, name: "绝不能落盘的名字", instructions: "   " }), "E_SKILL_UPDATE");
  assert.equal(s.skills.list().find((x) => x.id === a.id).name, "组合改名");
  await rejectsWith(s.call("skill_update", { id: "s-missing", name: "新名字" }), "E_SKILL_NOT_FOUND", /没有这条技能模板/);
  await rejectsWith(s.call("skill_update", { id: b.id, name: "组合改名" }), "E_SKILL_UPDATE", /重复|E_DUPLICATE/);
  assert.equal(s.skills.list().find((x) => x.id === b.id).name, "模板乙");
  // 以上都没有改任何字段（b 的 name、a 的 name/instructions/tools 都保持）。
  const beforeIds = JSON.parse(before).map((x) => x.id);
  assert.deepEqual(s.skills.list().map((x) => x.id), beforeIds);
  const afterA = s.skills.list().find((x) => x.id === a.id);
  assert.equal(afterA.name, "组合改名");
  assert.equal(afterA.instructions, "组合说明");
  assert.deepEqual(afterA.tools, ["todo_list"]);

  // 落盘：skills.json 与内存一致。
  const saved = JSON.parse(fs.readFileSync(path.join(s.dir, "agent", "skills.json"), "utf8"));
  assert.equal(saved.skills.find((x) => x.id === a.id).name, "组合改名");
  assert.deepEqual(saved.skills.find((x) => x.id === a.id).tools, ["todo_list"]);
});

test("skill_update：manager 返回错误/抛错映射 E_SKILL_UPDATE（消息带 error）/ E_SKILL_NOT_FOUND，不谎报成功", async () => {
  const s = setup();
  const id = s.skills.add({ name: "映射技能", instructions: "做", tools: [] }).skill.id;
  const before = JSON.stringify(s.skills.list());
  const orig = s.skills.update;
  try {
    s.skills.update = () => ({ ok: false, error: "E_DUPLICATE" });
    await rejectsWith(s.call("skill_update", { id, name: "别的名字" }), "E_SKILL_UPDATE", /E_DUPLICATE/);
    s.skills.update = () => ({ ok: false, error: "E_NOT_FOUND" });
    await rejectsWith(s.call("skill_update", { id, name: "别的名字" }), "E_SKILL_NOT_FOUND", /没有这条技能模板/);
    s.skills.update = () => ({ ok: false, error: "E_SKILL_INSTRUCTIONS" });
    await rejectsWith(s.call("skill_update", { id, instructions: "新说明" }), "E_SKILL_UPDATE", /E_SKILL_INSTRUCTIONS/);
    s.skills.update = () => { throw new Error("skill-boom"); };
    await rejectsWith(s.call("skill_update", { id, name: "别的名字" }), "E_SKILL_UPDATE", /skill-boom/);
    s.skills.update = () => null;
    await rejectsWith(s.call("skill_update", { id, name: "别的名字" }), "E_SKILL_UPDATE");
  } finally {
    s.skills.update = orig;
  }
  assert.equal(JSON.stringify(s.skills.list()), before);
});

test("skill_use：经 skills.use → routines.runAdHoc 启动 source:\"skill\" 独立任务，不等待；白名单只缩权；runner 错误映射", async () => {
  const s = setup();
  const sk = s.skills.add({ name: "周报整理", instructions: "把本周做的事整理成三点", tools: ["workspace_read"] }).skill;
  const out = await s.call("skill_use", { id: sk.id });
  assert.equal(out.ok, true);
  assert.deepEqual(Object.keys(out.job).sort(), ["id", "routineId", "routineName", "source", "status", "triggerLabel"]);
  assert.equal(out.job.source, "skill");
  assert.equal(out.job.routineId, "skill");
  assert.equal(out.job.routineName, "周报整理");
  assert.equal(out.job.triggerLabel, "手动运行");
  assert.ok(["queued", "running"].includes(out.job.status));
  assert.deepEqual(out.skill, { id: sk.id, name: "周报整理" });
  assert.match(out.notice, /不等待/);

  // 不等待：execute 挂起时已返回；job 出现在 manager.listJobs 且带 source/白名单/originKey。
  await tick();
  const job = s.routines.listJobs().find((j) => j.id === out.job.id);
  assert.ok(job, "skill 任务应出现在 listJobs");
  assert.equal(job.status, "running");
  assert.equal(job.source, "skill");
  assert.equal(job.originKey, `skill:${sk.id}`);
  assert.equal(job.triggerLabel, "手动运行");
  assert.deepEqual(job.allowedTools, ["workspace_read"], "allowedTools 只来自技能模板（只缩权）");
  assert.equal(s.executed.length, 1);
  assert.equal(s.executed[0].prompt, "把本周做的事整理成三点", "prompt 来自模板 instructions");
  // skills.use 记录 lastRunAt / lastJobId。
  const afterUse = s.skills.list().find((x) => x.id === sk.id);
  assert.equal(afterUse.lastJobId, out.job.id);
  assert.equal(afterUse.lastRunAt, s.clock.now);
  s.pending.shift().resolve({ ok: true, text: "技能跑完了" });
  await waitFor(() => (s.routines.listJobs().find((j) => j.id === out.job.id) || {}).status === "done");

  // tools: [] → job.allowedTools 是 []（不允许任何工具），不是 null。
  const empty = s.skills.add({ name: "无工具技能", instructions: "只用说明", tools: [] }).skill;
  const out2 = await s.call("skill_use", { id: empty.id });
  await tick();
  const job2 = s.routines.listJobs().find((j) => j.id === out2.job.id);
  assert.deepEqual(job2.allowedTools, []);
  s.pending.shift().resolve({ ok: true, text: "ok" });
  await waitFor(() => (s.routines.listJobs().find((j) => j.id === out2.job.id) || {}).status === "done");

  // 未知 id → E_SKILL_NOT_FOUND，不产生新 job；空 id → E_ARGS。
  const jobsBefore = s.routines.listJobs().length;
  await rejectsWith(s.call("skill_use", { id: "s-missing" }), "E_SKILL_NOT_FOUND", /没有这条技能模板/);
  await rejectsWith(s.call("skill_use", {}), "E_ARGS");
  await rejectsWith(s.call("skill_use", { id: "  " }), "E_ARGS");
  assert.equal(s.routines.listJobs().length, jobsBefore);

  // runner 返回 E_FEATURE_OFF → E_SKILL_FEATURE（真实 routines 关闭的路径）。
  const off = setup({ routinesEnabled: () => false });
  const offSkill = off.skills.add({ name: "关着的技能", instructions: "做", tools: [] }).skill;
  await rejectsWith(off.call("skill_use", { id: offSkill.id }), "E_SKILL_FEATURE", /AI|例程/);
  assert.equal(off.routines.listJobs().length, 0);

  // runner 返回其它错误 → E_SKILL_RUN；不更新 lastRunAt/lastJobId。
  const bad = setup({ skillRunner: () => ({ ok: false, error: "E_SKILL_RUNNER" }) });
  const badSkill = bad.skills.add({ name: "坏 runner", instructions: "做", tools: [] }).skill;
  await rejectsWith(bad.call("skill_use", { id: badSkill.id }), "E_SKILL_RUN", /E_SKILL_RUNNER/);
  assert.equal(bad.skills.list().find((x) => x.id === badSkill.id).lastRunAt, 0);
  // runner 抛错 → E_SKILL_RUN（不把内部异常原样漏成未知错误）。
  const boom = setup({ skillRunner: () => { throw new Error("runner-boom"); } });
  const boomSkill = boom.skills.add({ name: "抛错 runner", instructions: "做", tools: [] }).skill;
  await rejectsWith(boom.call("skill_use", { id: boomSkill.id }), "E_SKILL_RUN", /runner-boom/);
  // 没有 runner → skills.use 返回 E_SKILL_RUNNER → E_SKILL_RUN。
  const noRunner = setup({ skillRunner: null });
  const noRunnerSkill = noRunner.skills.add({ name: "无 runner", instructions: "做", tools: [] }).skill;
  await rejectsWith(noRunner.call("skill_use", { id: noRunnerSkill.id }), "E_SKILL_RUN", /E_SKILL_RUNNER/);
});

test("skill_remove：只删模板、不动已在跑的任务；未知 id → E_SKILL_NOT_FOUND 且无副作用；空 id E_ARGS", async () => {
  const s = setup();
  const sk = s.skills.add({ name: "要删的技能", instructions: "做", tools: ["workspace_read"] }).skill;
  const other = s.skills.add({ name: "留着的技能", instructions: "留着", tools: [] }).skill;
  const started = await s.call("skill_use", { id: sk.id });
  await tick();
  assert.equal(s.routines.listJobs().find((j) => j.id === started.job.id).status, "running");

  const out = await s.call("skill_remove", { id: sk.id });
  assert.deepEqual(out, { ok: true, id: sk.id, removed: true });
  assert.deepEqual(s.skills.list().map((x) => x.id), [other.id]);
  assert.equal(fs.readFileSync(path.join(s.dir, "agent", "skills.json"), "utf8").includes("要删的技能"), false);
  // 已在跑的任务不受影响（仍在 manager 里 running，execute 也没被中止）。
  const job = s.routines.listJobs().find((j) => j.id === started.job.id);
  assert.equal(job.status, "running");
  assert.equal(s.pending[0].hooks.signal.aborted, false);
  s.pending.shift().resolve({ ok: true, text: "还是跑完了" });
  await waitFor(() => (s.routines.listJobs().find((j) => j.id === started.job.id) || {}).status === "done");

  // 未知 id → E_SKILL_NOT_FOUND；再删也不改其它模板。
  const before = JSON.stringify(s.skills.list());
  await rejectsWith(s.call("skill_remove", { id: sk.id }), "E_SKILL_NOT_FOUND", /没有这条技能模板/);
  await rejectsWith(s.call("skill_remove", { id: "s-missing" }), "E_SKILL_NOT_FOUND");
  assert.equal(JSON.stringify(s.skills.list()), before);
  await rejectsWith(s.call("skill_remove", {}), "E_ARGS");
  await rejectsWith(s.call("skill_remove", { id: "  " }), "E_ARGS");
  // manager 抛错 → E_SKILL_REMOVE，不谎报 removed。
  const orig = s.skills.remove;
  s.skills.remove = () => { throw new Error("remove-boom"); };
  await rejectsWith(s.call("skill_remove", { id: other.id }), "E_SKILL_REMOVE", /remove-boom/);
  assert.equal(s.skills.list().length, 1);
  s.skills.remove = orig;
});

// ---------------------------------------------------------------------------
// plugin_list / plugin_logs / plugin_set_enabled
// ---------------------------------------------------------------------------

test("plugin_list：严格白名单（无 settings values/panel/runtime/dir/items）；description≤200、lastError≤240；include_disabled 过滤；≤100", async () => {
  const s = setup();
  const out = await s.call("plugin_list", {});
  assert.equal(out.ok, true);
  assert.equal(out.notice, DATA_NOTICE);
  assert.equal(out.total, 5);
  assert.equal(out.plugins.length, 5);
  assert.deepEqual(out.plugins.map((p) => p.id), ["ai-companion", "weather-fx", "focus-timer", "telemetry", "dev-clock"]);
  for (const p of out.plugins) {
    const keys = Object.keys(p).sort();
    assert.deepEqual(keys.filter((k) => k !== "lastError"), PLUGIN_KEYS, `${p.id} 只应有白名单字段`);
    if ("lastError" in p) assert.equal(p.id, "focus-timer");
  }
  const ai = out.plugins.find((p) => p.id === "ai-companion");
  assert.deepEqual(ai, {
    id: "ai-companion", name: "AI 伙伴", version: "1.0.0", description: "内置 AI 伙伴", enabled: true,
    builtin: true, dev: false, tier: "opt-in", defaultEnabled: true,
  });
  assert.equal("lastError" in ai, false, "lastError 为空时省略");
  const weather = out.plugins.find((p) => p.id === "weather-fx");
  assert.equal(weather.description.length, 200, "description 截 200");
  assert.equal("lastError" in weather, false, "空字符串 lastError 省略");
  const timer = out.plugins.find((p) => p.id === "focus-timer");
  assert.equal(timer.lastError.length, 240, "lastError 截 240");
  assert.match(timer.lastError, /^上次启用失败：/);
  assert.equal(timer.dev, false);
  assert.equal(timer.builtin, false);
  const telemetry = out.plugins.find((p) => p.id === "telemetry");
  assert.equal(telemetry.tier, "core");
  assert.equal(telemetry.builtin, true);
  const dev = out.plugins.find((p) => p.id === "dev-clock");
  assert.equal(dev.dev, true);
  assert.equal(dev.builtin, false);
  assert.equal(dev.enabled, false);
  // W3：contributions 只含统一贡献索引的 summary/bySource/hostSubscriptions（不含 items/recentEvents/设置值/源码）。
  const c = out.contributions;
  assert.equal(c && typeof c === "object", true, "plugin_list 应带 contributions");
  assert.deepEqual(Object.keys(c).sort(), ["bySource", "hostSubscriptions", "summary"]);
  assert.equal("items" in c, false, "contributions 不含 items（控体积）");
  assert.equal("recentEvents" in c, false, "contributions 不含 recentEvents");
  assert.deepEqual(c.hostSubscriptions, []);
  assert.equal(c.summary.sources, 5);
  assert.equal(c.summary.enabledSources, 3);
  assert.equal(c.summary.panels, 1);
  assert.equal(c.summary.settings, 1);
  for (const key of ["commands", "commandHandlers", "botTools", "trayItems", "eventSubscriptions", "tasks", "openTasks", "hostSubscriptions", "hostSubscribers", "timers", "storageKeys"]) {
    assert.equal(c.summary[key], 0, `默认 fake manager 下 summary.${key} 应为 0`);
  }
  // 默认 fake manager 没有 contributionIndex → 回退同一 builder，结果一致。
  const fullIndex = buildContributionIndex(s.pluginManager, {});
  assert.deepEqual(c.summary, fullIndex.summary);
  assert.deepEqual(c.bySource, fullIndex.bySource);
  assert.deepEqual(c.hostSubscriptions, fullIndex.hostSubscriptions);
  assert.equal(c.bySource.length, 5);
  for (const src of c.bySource) {
    assert.deepEqual(Object.keys(src).sort(), ["builtin", "counts", "enabled", "lastError", "pluginId", "pluginName", "source", "tier"]);
    assert.deepEqual(Object.keys(src.counts).sort(), ["botTools", "commandHandlers", "commands", "eventSubscriptions", "openTasks", "panels", "settings", "storageKeys", "tasks", "timers", "trayItems"]);
    assert.equal("toggleable" in src, false, "bySource 不含 toggleable");
    assert.equal("values" in src, false, "bySource 不含 values");
  }
  assert.equal(JSON.stringify(c).includes("SECRET-"), false, "contributions 不得泄漏 fake 插件里的 SECRET-* 值");
  // 绝不泄露：内部对象 / settings values / panel 原文 / 源码 / 目录 / 参数 / 点击函数。
  // （顶层 contributions 的 summary 里出现 settings/panel/commands 计数键是白名单字段，不是插件内部对象。）
  const text = JSON.stringify(out);
  for (const secret of ["SECRET-VALUE", "SECRET-PANEL", "SECRET-RUNTIME", "SECRET-WEATHER-TOKEN", "/secret/plugin/dir", "\"values\"", "\"runtime\"", "\"dir\"", "\"items\"", "\"permissions\"", "\"onClick\"", "\"parameters\"", "\"mainHash\""]) {
    assert.equal(text.includes(secret), false, `plugin_list 不应包含 ${secret}`);
  }

  // include_disabled=false：只列已启用的。
  const enabledOnly = await s.call("plugin_list", { include_disabled: false });
  assert.deepEqual(enabledOnly.plugins.map((p) => p.id), ["ai-companion", "weather-fx", "telemetry"]);
  assert.equal(enabledOnly.total, 3);
  assert.equal(enabledOnly.ok, true);
  // 非布尔 → E_ARGS。
  await rejectsWith(s.call("plugin_list", { include_disabled: "no" }), "E_ARGS");
  await rejectsWith(s.call("plugin_list", { include_disabled: 0 }), "E_ARGS");

  // ≤100：105 个插件只回 100 个，total = 100。
  const many = Array.from({ length: 105 }, (_, i) => ({
    id: `p${String(i).padStart(3, "0")}`, name: `P${i}`, version: "1.0.0", description: "x", enabled: i % 2 === 0,
    builtin: false, dev: false, tier: "opt-in", defaultEnabled: false,
  }));
  const big = setup({ getPluginManager: () => ({ list: () => many }) });
  const capped = await big.call("plugin_list", {});
  assert.equal(capped.plugins.length, 100);
  assert.equal(capped.total, 100);
  assert.equal(capped.plugins[0].id, "p000");
  assert.equal(capped.plugins[99].id, "p099");
});

test("plugin_list：contributions 走同一 manager.contributionIndex()（优先委托，传 {}）；失败/抛错给空壳不阻断；不受 include_disabled 影响", async () => {
  const s = setup();
  const calls = [];
  s.pluginManager.contributionIndex = (filter) => {
    calls.push(filter);
    return {
      ok: true,
      generatedAt: 1,
      lifecycleVersion: 2,
      filter: { kind: null, pluginId: null },
      summary: { sources: 2, panels: 3, settings: 0 },
      bySource: [{ pluginId: "x", counts: { panels: 3 } }],
      items: [{ id: "panel:x:home" }],
      recentEvents: [{ topic: "plugin.x.ping", source: "x", at: 1, bytes: 2 }],
      hostSubscriptions: [{ topic: "plugin.x.ping", count: 2 }],
    };
  };
  const out = await s.call("plugin_list", {});
  assert.equal(out.ok, true);
  assert.deepEqual(calls, [{}], "应以 {} 调 manager.contributionIndex");
  assert.deepEqual(out.contributions, {
    summary: { sources: 2, panels: 3, settings: 0 },
    bySource: [{ pluginId: "x", counts: { panels: 3 } }],
    hostSubscriptions: [{ topic: "plugin.x.ping", count: 2 }],
  });
  assert.equal("items" in out.contributions, false, "不把索引明细塞进 plugin_list");
  assert.equal("recentEvents" in out.contributions, false, "不把 recentEvents 塞进 plugin_list");
  for (const key of ["generatedAt", "lifecycleVersion", "filter", "ok"]) {
    assert.equal(key in out.contributions, false, `contributions 只留 3 个字段，不应含 ${key}`);
  }
  // 只过滤 plugins；contributions 仍是同一份全量索引（含停用来源）。
  const only = await s.call("plugin_list", { include_disabled: false });
  assert.deepEqual(only.contributions, out.contributions);
  assert.equal(only.plugins.length, 3);
  assert.equal(calls.length, 2);

  // 索引返回 ok:false / 抛错 → 空壳，plugin_list 本身仍成功。
  s.pluginManager.contributionIndex = () => ({ ok: false, error: "E_INDEX" });
  const failed = await s.call("plugin_list", {});
  assert.equal(failed.ok, true);
  assert.equal(failed.total, 5);
  assert.deepEqual(failed.contributions, { summary: null, bySource: [], hostSubscriptions: [] });
  s.pluginManager.contributionIndex = () => { throw new Error("boom"); };
  const thrown = await s.call("plugin_list", {});
  assert.equal(thrown.ok, true);
  assert.equal(thrown.plugins.length, 5);
  assert.deepEqual(thrown.contributions, { summary: null, bySource: [], hostSubscriptions: [] });
});

test("plugin_logs：只读当前插件 id 的 <logDir>/<id>.log 尾部；lines 1–80 默认 40；每行≤500；无文件 note；未知 id E_PLUGIN_NOT_FOUND；路径安全", async () => {
  const s = setup();
  const logDir = s.pluginManager.logDir;
  fs.mkdirSync(logDir, { recursive: true });
  const lines90 = Array.from({ length: 90 }, (_, i) => `line ${String(i + 1).padStart(3, "0")}`);
  fs.writeFileSync(path.join(logDir, "ai-companion.log"), lines90.join("\n") + "\n");
  fs.writeFileSync(path.join(logDir, "weather-fx.log"), "x".repeat(700) + "\n");
  fs.writeFileSync(path.join(logDir, "focus-timer.log"), "a\n\nb\n   \nc\n");

  // 默认 40 行：最后 40 行，保持文件内先后顺序（新→旧由文件尾部体现）。
  let out = await s.call("plugin_logs", { id: "ai-companion" });
  assert.equal(out.ok, true);
  assert.equal(out.notice, DATA_NOTICE);
  assert.equal(out.id, "ai-companion");
  assert.equal(out.lines.length, 40);
  assert.equal(out.lines[0], "line 051");
  assert.equal(out.lines[39], "line 090");
  assert.equal("note" in out, false, "有日志时没有 note");
  assert.deepEqual(Object.keys(out).sort(), ["id", "lines", "notice", "ok"]);

  // lines 边界：1 / 5 / 80 / 超过实际行数。
  out = await s.call("plugin_logs", { id: "ai-companion", lines: 1 });
  assert.deepEqual(out.lines, ["line 090"]);
  out = await s.call("plugin_logs", { id: "ai-companion", lines: 5 });
  assert.deepEqual(out.lines, ["line 086", "line 087", "line 088", "line 089", "line 090"]);
  out = await s.call("plugin_logs", { id: "ai-companion", lines: 80 });
  assert.equal(out.lines.length, 80);
  assert.equal(out.lines[0], "line 011");
  assert.equal(out.lines[79], "line 090");
  out = await s.call("plugin_logs", { id: "focus-timer", lines: 80 });
  assert.deepEqual(out.lines, ["a", "b", "c"], "空行不算行；不足 lines 时全给");

  // 每行截 500 字。
  out = await s.call("plugin_logs", { id: "weather-fx", lines: 10 });
  assert.equal(out.lines.length, 1);
  assert.equal(out.lines[0].length, 500);

  // 无日志文件：lines:[] + note，不抛。
  out = await s.call("plugin_logs", { id: "telemetry" });
  assert.equal(out.ok, true);
  assert.deepEqual(out.lines, []);
  assert.equal(out.note, "（还没有日志）");
  assert.equal(out.notice, DATA_NOTICE);
  assert.deepEqual(Object.keys(out).sort(), ["id", "lines", "note", "notice", "ok"]);

  // 未知 id → E_PLUGIN_NOT_FOUND；空 id → E_ARGS；坏 lines → E_ARGS。
  await rejectsWith(s.call("plugin_logs", { id: "ghost" }), "E_PLUGIN_NOT_FOUND", /没有这个插件/);
  await rejectsWith(s.call("plugin_logs", {}), "E_ARGS");
  await rejectsWith(s.call("plugin_logs", { id: "  " }), "E_ARGS");
  await rejectsWith(s.call("plugin_logs", { id: 123 }), "E_ARGS");
  for (const lines of [0, 81, 1.5, "5", -1, null, NaN]) {
    await rejectsWith(s.call("plugin_logs", { id: "ai-companion", lines }), "E_ARGS", /lines/);
  }

  // 读失败（不是普通文件）也不抛：lines:[] + note。
  fs.mkdirSync(path.join(logDir, "telemetry.log"));
  out = await s.call("plugin_logs", { id: "telemetry" });
  assert.equal(out.ok, true);
  assert.deepEqual(out.lines, []);
  assert.equal(out.note, "（读不到日志）");

  // 指向日志目录外的符号链接 → 拒绝读取（不是普通日志文件）。
  const linkOutside = path.join(s.dir, "link-outside.log");
  fs.writeFileSync(linkOutside, "SECRET-LINK\n");
  fs.rmSync(path.join(logDir, "focus-timer.log"), { force: true });
  fs.symlinkSync(linkOutside, path.join(logDir, "focus-timer.log"));
  out = await s.call("plugin_logs", { id: "focus-timer", lines: 10 });
  assert.equal(out.ok, true);
  assert.deepEqual(out.lines, []);
  assert.equal(out.note, "（读不到日志）");
  assert.equal(JSON.stringify(out).includes("SECRET-LINK"), false);

  // 路径安全：id 虽在 manager.list() 里，但含 ../ 或 / → 不能读到 logDir 外的文件。
  const outside = path.join(s.dir, "escape.log");
  fs.writeFileSync(outside, "SECRET-OUTSIDE\n");
  const evil = setup({ plugins: [{ id: "../escape", name: "路径逃逸", version: "1.0.0", description: "", enabled: true, builtin: false, dev: true, tier: "opt-in" }] });
  const evilOut = await s.call("plugin_logs", { id: "../escape" }).catch((e) => e);
  assert.equal(evilOut.code, "E_PLUGIN_NOT_FOUND");
  assert.equal(JSON.stringify(evilOut).includes("SECRET-OUTSIDE"), false);
  await rejectsWith(evil.call("plugin_logs", { id: "../escape" }), "E_PLUGIN_NOT_FOUND");

  // logDir 缺省：回退 <userData>/plugin-logs/<id>.log。
  const fallback = setup({
    getPluginManager: () => ({ list: () => [{ id: "alpha", name: "Alpha", enabled: true }], setEnabled: async () => ({ ok: true }) }),
  });
  fs.mkdirSync(path.join(fallback.dir, "plugin-logs"), { recursive: true });
  fs.writeFileSync(path.join(fallback.dir, "plugin-logs", "alpha.log"), "hello\nworld\n");
  const fb = await fallback.call("plugin_logs", { id: "alpha" });
  assert.deepEqual(fb.lines, ["hello", "world"]);
});

test("plugin_set_enabled：真实状态切换 / 同值幂等不调 setEnabled / 未知 id / 核心拒绝 / 失败与抛错 → E_PLUGIN_ENABLE；参数错 E_ARGS", async () => {
  const s = setup();
  const stateOf = (id) => s.pluginState.find((p) => p.id === id);

  // 停用 weather-fx（当前 enabled）→ 走 setEnabled；状态翻转；changed:true。
  let out = await s.call("plugin_set_enabled", { id: "weather-fx", enabled: false });
  assert.equal(out.ok, true);
  assert.equal(out.id, "weather-fx");
  assert.equal(out.name, "天气特效");
  assert.equal(out.enabled, false);
  assert.equal(out.changed, true);
  assert.equal("unchanged" in out, false);
  assert.match(out.notice, /已停用插件/);
  assert.deepEqual(s.pluginCalls, [["weather-fx", false]]);
  assert.equal(stateOf("weather-fx").enabled, false);
  // 列表里已经反映停用；include_disabled=false 不再出现。
  assert.equal((await s.call("plugin_list", {})).plugins.find((p) => p.id === "weather-fx").enabled, false);
  assert.equal((await s.call("plugin_list", { include_disabled: false })).plugins.some((p) => p.id === "weather-fx"), false);

  // 再启用 → changed:true；状态翻转。
  out = await s.call("plugin_set_enabled", { id: "weather-fx", enabled: true });
  assert.equal(out.ok, true);
  assert.equal(out.enabled, true);
  assert.equal(out.changed, true);
  assert.equal(stateOf("weather-fx").enabled, true);
  assert.deepEqual(s.pluginCalls.at(-1), ["weather-fx", true]);

  // 同值幂等：enabled 已经是 true 时再 enable —— 不调 setEnabled。
  const callsBefore = s.pluginCalls.length;
  out = await s.call("plugin_set_enabled", { id: "weather-fx", enabled: true });
  assert.deepEqual(out, { ok: true, id: "weather-fx", name: "天气特效", enabled: true, unchanged: true });
  assert.equal("changed" in out, false);
  assert.equal("notice" in out, false);
  assert.equal(s.pluginCalls.length, callsBefore, "同值不得调 setEnabled");
  // 同值幂等：focus-timer 停用状态再传 false 也不调。
  out = await s.call("plugin_set_enabled", { id: "focus-timer", enabled: false });
  assert.deepEqual(out, { ok: true, id: "focus-timer", name: "专注教练", enabled: false, unchanged: true });
  assert.equal(s.pluginCalls.length, callsBefore);

  // 未知 id → E_PLUGIN_NOT_FOUND，不调 setEnabled。
  await rejectsWith(s.call("plugin_set_enabled", { id: "ghost", enabled: true }), "E_PLUGIN_NOT_FOUND", /没有这个插件/);
  assert.equal(s.pluginCalls.length, callsBefore);

  // 核心内置（telemetry）停用：manager 返回 {ok:false,error:"核心内置插件不可停用"} → E_PLUGIN_ENABLE；状态不变。
  await rejectsWith(s.call("plugin_set_enabled", { id: "telemetry", enabled: false }), "E_PLUGIN_ENABLE", /核心内置插件不可停用/);
  assert.equal(stateOf("telemetry").enabled, true);
  assert.deepEqual(s.pluginCalls.at(-1), ["telemetry", false]);

  // manager {ok:false,error} → E_PLUGIN_ENABLE（原因带出）；状态不变。
  s.pluginManager.resultNext = { ok: false, error: "沙箱超时，启用失败" };
  await rejectsWith(s.call("plugin_set_enabled", { id: "focus-timer", enabled: true }), "E_PLUGIN_ENABLE", /沙箱超时，启用失败/);
  assert.equal(stateOf("focus-timer").enabled, false);
  // {ok:false,message} → E_PLUGIN_ENABLE；无原因也有可操作消息。
  s.pluginManager.resultNext = { ok: false, message: "这个插件暂时不可用" };
  await rejectsWith(s.call("plugin_set_enabled", { id: "focus-timer", enabled: true }), "E_PLUGIN_ENABLE", /这个插件暂时不可用/);
  s.pluginManager.resultNext = { ok: false };
  await rejectsWith(s.call("plugin_set_enabled", { id: "focus-timer", enabled: true }), "E_PLUGIN_ENABLE", /没有返回成功/);
  s.pluginManager.resultNext = null;
  await rejectsWith(s.call("plugin_set_enabled", { id: "focus-timer", enabled: true }), "E_PLUGIN_ENABLE");
  assert.equal(stateOf("focus-timer").enabled, false);
  // setEnabled 抛错 → E_PLUGIN_ENABLE，带原 message；不谎报 changed。
  s.pluginManager.throwNext = "沙箱启动失败：boom";
  await rejectsWith(s.call("plugin_set_enabled", { id: "focus-timer", enabled: true }), "E_PLUGIN_ENABLE", /沙箱启动失败：boom/);
  assert.equal(stateOf("focus-timer").enabled, false);

  // 真正 enable 成功 → changed:true。
  out = await s.call("plugin_set_enabled", { id: "focus-timer", enabled: true });
  assert.equal(out.ok, true);
  assert.equal(out.enabled, true);
  assert.equal(out.changed, true);
  assert.equal(stateOf("focus-timer").enabled, true);

  // 参数校验：id 空 / enabled 非布尔 → E_ARGS；不得调 setEnabled。
  const callsNow = s.pluginCalls.length;
  await rejectsWith(s.call("plugin_set_enabled", {}), "E_ARGS");
  await rejectsWith(s.call("plugin_set_enabled", { id: "focus-timer" }), "E_ARGS", /enabled/);
  await rejectsWith(s.call("plugin_set_enabled", { id: "focus-timer", enabled: "true" }), "E_ARGS", /enabled/);
  await rejectsWith(s.call("plugin_set_enabled", { id: "focus-timer", enabled: 1 }), "E_ARGS", /enabled/);
  await rejectsWith(s.call("plugin_set_enabled", { id: "focus-timer", enabled: null }), "E_ARGS", /enabled/);
  await rejectsWith(s.call("plugin_set_enabled", { id: "", enabled: true }), "E_ARGS");
  await rejectsWith(s.call("plugin_set_enabled", { id: 123, enabled: true }), "E_ARGS");
  // 参数错先于存在性：未知 id + 坏 enabled 仍是 E_ARGS。
  await rejectsWith(s.call("plugin_set_enabled", { id: "ghost", enabled: "yes" }), "E_ARGS");
  assert.equal(s.pluginCalls.length, callsNow, "参数错不得调 setEnabled");

  // 只有 list 没有 setEnabled 的 manager → E_PLUGIN_UNAVAILABLE。
  const partial = setup({ getPluginManager: () => ({ list: () => [{ id: "x", name: "X", enabled: false }] }) });
  await rejectsWith(partial.call("plugin_set_enabled", { id: "x", enabled: true }), "E_PLUGIN_UNAVAILABLE");
});

// ---------------------------------------------------------------------------
// worklog_list / run_list / automation_list
// ---------------------------------------------------------------------------

test("worklog_list：默认 30、limit 1–100 整数边界；白名单字段不含原文/参数；最新在前；读取抛错 → E_WORKLOG_UNAVAILABLE", async () => {
  const s = setup();
  for (let i = 0; i < 40; i++) {
    s.worklog.add({
      tool: i === 39 ? "workspace_read" : "todo_list", label: `动作 ${i}`, ok: i % 7 !== 0,
      decision: i % 7 === 0 ? "error" : "allowed", risk: "low", ms: i, runId: `run-${i}`,
      pluginId: i === 39 ? "focus-timer" : undefined, pluginName: i === 39 ? "专注教练" : undefined,
      text: `SECRET-TEXT-${i}`, args: { path: `/secret/${i}` },
    });
  }
  let out = await s.call("worklog_list", {});
  assert.equal(out.ok, true);
  assert.equal(out.notice, DATA_NOTICE);
  assert.equal(out.entries.length, 30, "默认 30 条");
  assert.equal(out.entries[0].label, "动作 39", "最新在前");
  assert.equal(out.entries[0].tool, "workspace_read");
  assert.equal(out.entries[0].pluginId, "focus-timer");
  assert.equal(out.entries[0].pluginName, "专注教练");
  assert.equal(out.entries[0].runId, "run-39");
  assert.equal(out.entries[0].ms, 39);
  assert.equal(out.entries[0].risk, "low");
  assert.equal(out.entries[0].ok, true);
  assert.equal(out.entries[0].decision, "allowed");
  assert.deepEqual(Object.keys(out.entries[0]).sort(), WORKLOG_KEYS);
  assert.equal(out.entries[29].label, "动作 10");
  const text = JSON.stringify(out);
  for (const secret of ["SECRET-TEXT", "/secret/", "\"args\"", "\"text\""]) assert.equal(text.includes(secret), false, `worklog_list 不应含 ${secret}`);

  // limit 边界与最新在前。
  out = await s.call("worklog_list", { limit: 1 });
  assert.deepEqual(out.entries.map((e) => e.label), ["动作 39"]);
  out = await s.call("worklog_list", { limit: 100 });
  assert.equal(out.entries.length, 40);
  assert.equal(out.entries[0].label, "动作 39");
  assert.equal(out.entries[39].label, "动作 0");
  out = await s.call("worklog_list", { limit: 5 });
  assert.deepEqual(out.entries.map((e) => e.label), ["动作 39", "动作 38", "动作 37", "动作 36", "动作 35"]);

  // 非法 limit：不静默夹紧，E_ARGS。
  for (const limit of [0, 101, -1, 1.5, "5", null, NaN]) {
    await rejectsWith(s.call("worklog_list", { limit }), "E_ARGS", /limit/);
  }

  // 读取抛错 → E_WORKLOG_UNAVAILABLE。
  const bad = setup({ getWorklog: () => ({ list: () => { throw new Error("disk-bad"); } }) });
  await rejectsWith(bad.call("worklog_list", {}), "E_WORKLOG_UNAVAILABLE", /disk-bad/);
});

test("run_list：默认 10、limit 1–50 边界；白名单元数据含 usage/context/route，无 prompt/args/正文；最新在前；只读不改文件", async () => {
  const s = setup();
  const base = NOW - 100000;
  for (let i = 0; i < 55; i++) {
    s.journal.add({
      id: `run-${String(i).padStart(2, "0")}`, source: i % 2 ? "routine" : "chat", label: `运行 ${i}`,
      originKey: "chat", jobId: i ? `job-${i}` : "", status: i % 11 === 0 ? "failed" : "done",
      startedAt: base + i * 1000, finishedAt: base + i * 1000 + 100 + i, toolCalls: i % 4, approvalWaitMs: i,
      provider: "deepseek", model: "deepseek-chat",
      usage: { inputTokens: 100 + i, outputTokens: 20, totalTokens: 120 + i },
      context: { sections: [{ key: "memory", chars: 30 }], memory: { facts: ["fact-1"] }, files: [{ kind: "workspace", name: "a.txt", path: "agent/bot/workspace/a.txt" }] },
      route: "act", toolFamily: "all", reasonCode: "tools", modelTurns: 2,
      prompt: `SECRET-PROMPT-${i}`, args: { x: "SECRET-ARGS" }, text: "SECRET-TEXT",
    });
  }
  const file = path.join(s.dir, "agent", "runs.json");
  const fileBefore = fs.readFileSync(file, "utf8");

  let out = await s.call("run_list", {});
  assert.equal(out.ok, true);
  assert.equal(out.notice, DATA_NOTICE);
  assert.equal(out.runs.length, 10, "默认 10 条");
  assert.equal(out.runs[0].id, "run-54", "最新在前");
  assert.equal(out.runs[9].id, "run-45");
  const top = out.runs[0];
  assert.equal(top.source, "chat");
  assert.equal(top.route, "act");
  assert.equal(top.toolFamily, "all");
  assert.equal(top.reasonCode, "tools");
  assert.equal(top.provider, "deepseek");
  assert.equal(top.model, "deepseek-chat");
  assert.equal(top.usage.inputTokens, 154);
  assert.deepEqual(top.context.sections, [{ key: "memory", chars: 30 }]);
  assert.ok(Array.isArray(top.context.files) && top.context.files.length === 1);
  const text = JSON.stringify(out);
  for (const secret of ["SECRET-PROMPT", "SECRET-ARGS", "SECRET-TEXT", "\"prompt\"", "\"args\"", "\"text\""]) {
    assert.equal(text.includes(secret), false, `run_list 不应含 ${secret}`);
  }
  for (const key of ["prompt", "args", "text"]) assert.equal(key in top, false, `run_list run 不应带 ${key}`);

  // limit 边界。
  out = await s.call("run_list", { limit: 1 });
  assert.deepEqual(out.runs.map((r) => r.id), ["run-54"]);
  out = await s.call("run_list", { limit: 50 });
  assert.equal(out.runs.length, 50);
  assert.equal(out.runs[0].id, "run-54");
  assert.equal(out.runs[49].id, "run-05");
  for (const limit of [0, 51, -1, 1.5, "5", null, NaN]) {
    await rejectsWith(s.call("run_list", { limit }), "E_ARGS", /limit/);
  }

  // 只读：不改 runs.json。
  assert.equal(fs.readFileSync(file, "utf8"), fileBefore, "run_list 只读，不得改文件");

  // 读取抛错 → E_RUNS_UNAVAILABLE。
  const bad = setup({ getRunJournal: () => ({ list: () => { throw new Error("journal-bad"); } }) });
  await rejectsWith(bad.call("run_list", {}), "E_RUNS_UNAVAILABLE", /journal-bad/);
});

test("automation_list：eventKinds 五类、只列事件触发的例程（含 cooldownSec）、dedupe count 只数未过期 seen、不泄露 key、不接受伪造事件", async () => {
  const s = setup();
  const webhook = s.routines.add({ name: "收到 webhook", prompt: "记一下", trigger: { kind: "webhook" }, enabled: true }).routine;
  const scene = s.routines.add({ name: "回家提醒", prompt: "收尾", trigger: { kind: "scene", scene: "home" }, enabled: false }).routine;
  s.routines.add({ name: "每日", prompt: "早", trigger: { kind: "daily", time: "08:00" }, enabled: true });
  const mail = s.routines.add({ name: "邮件概括", prompt: "概括", trigger: { kind: "mail", cooldownSec: 120 }, enabled: true }).routine;

  let out = await s.call("automation_list", {});
  assert.equal(out.ok, true);
  assert.equal(out.notice, DATA_NOTICE);
  assert.deepEqual(out.eventKinds, ["webhook", "mail", "scene", "weather", "task_due"]);
  assert.deepEqual(out.eventRoutines.map((r) => r.id), [webhook.id, scene.id, mail.id], "只列事件触发的例程，不含 daily");
  for (const r of out.eventRoutines) assert.deepEqual(Object.keys(r).sort(), ["cooldownSec", "enabled", "id", "name", "trigger", "triggerLabel"]);
  assert.equal(out.eventRoutines[0].name, "收到 webhook");
  assert.equal(out.eventRoutines[0].enabled, true);
  assert.deepEqual(out.eventRoutines[0].trigger, { kind: "webhook", cooldownSec: 0 });
  assert.equal(out.eventRoutines[0].triggerLabel, "收到 webhook / 文件投递时");
  assert.equal(out.eventRoutines[0].cooldownSec, 0);
  assert.equal(out.eventRoutines[1].enabled, false);
  assert.deepEqual(out.eventRoutines[1].trigger, { kind: "scene", scene: "home", cooldownSec: 60 });
  assert.equal(out.eventRoutines[1].triggerLabel, "进入居家场景时");
  assert.equal(out.eventRoutines[1].cooldownSec, 60);
  assert.deepEqual(out.eventRoutines[2].trigger, { kind: "mail", cooldownSec: 120 });
  assert.equal(out.eventRoutines[2].cooldownSec, 120);
  assert.equal(out.eventRoutines[2].triggerLabel, "收到新邮件时");
  // 缺文件 → count 0；dedupe 形状固定（DEFAULT_DEDUPE_MS=1800000 / MAX_SEEN=400）。
  assert.deepEqual(out.dedupe, { count: 0, ttlMs: 1800000, max: 400 });
  assert.deepEqual(Object.keys(out.dedupe).sort(), ["count", "max", "ttlMs"]);

  // 写入 automation.json：只数 expiresAt > now 的 seen，不返回 key/原文。
  const now = Date.now();
  fs.writeFileSync(s.routines.files.automation, JSON.stringify({
    version: 1,
    seen: [
      { key: "webhook\u0000SECRET-KEY-1", expiresAt: now + 60000 },
      { key: "mail\u0000SECRET-EXPIRED", expiresAt: now - 1000 },
      { key: "scene\u0000SECRET-KEY-2", expiresAt: now + 120000 },
      { key: "weather\u0000SECRET-NO-EXPIRY" },
    ],
  }));
  const before = fs.readFileSync(s.routines.files.automation, "utf8");
  out = await s.call("automation_list", {});
  assert.equal(out.dedupe.count, 2, "只数未过期的 seen");
  assert.equal(out.dedupe.ttlMs, 1800000);
  assert.equal(out.dedupe.max, 400);
  const text = JSON.stringify(out);
  for (const secret of ["SECRET-KEY", "SECRET-EXPIRED", "SECRET-NO-EXPIRY", "key"]) assert.equal(text.includes(secret), false, `automation_list 不应泄露 ${secret}`);
  assert.equal(fs.readFileSync(s.routines.files.automation, "utf8"), before, "只读：不改去重账本");

  // 伪造事件参数：不触发任何任务、不改配置（只读视图）。
  const jobsBefore = s.routines.listJobs().length;
  const forged = await s.call("automation_list", { event: { kind: "webhook", id: "forged" }, emit: true, seen: [] });
  assert.equal(forged.ok, true);
  assert.equal(s.routines.listJobs().length, jobsBefore, "automation_list 不能伪造事件");
  assert.deepEqual(forged.eventKinds, ["webhook", "mail", "scene", "weather", "task_due"]);

  // 坏文件 / 缺 seen → count 0。
  fs.unlinkSync(s.routines.files.automation);
  assert.equal((await s.call("automation_list", {})).dedupe.count, 0, "无文件 → 0");
  fs.writeFileSync(s.routines.files.automation, "not-json{{{");
  assert.equal((await s.call("automation_list", {})).dedupe.count, 0, "坏 JSON → 0");
  fs.writeFileSync(s.routines.files.automation, JSON.stringify({ version: 1, seen: "nope" }));
  assert.equal((await s.call("automation_list", {})).dedupe.count, 0, "seen 非数组 → 0");
  fs.writeFileSync(s.routines.files.automation, JSON.stringify({ version: 1, seen: [{ expiresAt: "soon" }, null, { expiresAt: 99999999999999 }] }));
  assert.equal((await s.call("automation_list", {})).dedupe.count, 1, "非数字 expiresAt 不算；未来数字算");
});

test("automation_list：缺 files 时回退 <userData>/agent/automation.json；事件例程最多 50 条", async () => {
  // 回退路径：fake routines 只有 listRoutines + 空 files。
  const s = setup({ getRoutines: () => ({ listRoutines: () => [], files: {} }) });
  fs.mkdirSync(path.join(s.dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(s.dir, "agent", "automation.json"), JSON.stringify({
    version: 1, seen: [{ key: "webhook\u0000k", expiresAt: Date.now() + 60000 }, { key: "mail\u0000old", expiresAt: Date.now() - 1000 }],
  }));
  const out = await s.call("automation_list", {});
  assert.equal(out.ok, true);
  assert.equal(out.dedupe.count, 1);
  assert.equal(out.eventRoutines.length, 0);

  // 60 条事件例程 → 只回 50 条（不是把整份列表吐给模型）。
  const many = Array.from({ length: 60 }, (_, i) => ({
    id: `ev${i}`, name: `EV${i}`, enabled: true,
    trigger: { kind: "webhook", cooldownSec: 0 }, triggerLabel: "收到 webhook / 文件投递时",
  }));
  const big = setup({ getRoutines: () => ({ listRoutines: () => many, files: {} }) });
  const capped = await big.call("automation_list", {});
  assert.equal(capped.eventRoutines.length, 50);
  assert.equal(capped.eventRoutines[0].id, "ev0");
  assert.equal(capped.eventRoutines[49].id, "ev49");
});
