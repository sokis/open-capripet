"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRoutineManager, computeNextDue, hhmm, triggerText, LEGACY_NULL_TOOL_SNAPSHOT } = require("../../src/bot/routines.js");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 1500) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    await wait(10);
  }
  return null;
}
function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-"));
  const c = { now: new Date(2026, 11, 17, 10, 0, 0).getTime() };
  const executed = [];
  const mgr = createRoutineManager({
    userData: dir, now: () => c.now, log: () => {},
    execute: async (job) => { executed.push(job); return { ok: true, text: "跑完了：" + job.routineName }; },
    ...extra,
  });
  return { dir, c, mgr, executed };
}

describe("例程：触发与调度", () => {
  it("每天定时 / 间隔 / 手动触发器规范化", () => {
    assert.equal(hhmm("8:5"), "");
    assert.equal(hhmm("08:05"), "08:05");
    assert.equal(triggerText({ kind: "daily", time: "08:30" }), "每天 08:30");
    assert.equal(triggerText({ kind: "interval", everyMin: 60 }), "每 60 分钟");
    assert.equal(computeNextDue({ kind: "manual" }, 1000), 0);
    assert.ok(computeNextDue({ kind: "interval", everyMin: 5 }, 1000) === 301000);
  });

  it("到点的每天例程只触发一次并实际跑完；下一次要等明天", async () => {
    const { c, mgr, executed } = setup();
    const add = mgr.add({ name: "早间简报", prompt: "说早上好", trigger: { kind: "daily", time: "10:05" }, enabled: true });
    assert.equal(add.ok, true);
    assert.ok(add.routine.nextDueAt > c.now);
    assert.equal(mgr.tick(c.now).fired, 0);
    c.now = add.routine.nextDueAt;
    assert.equal(mgr.tick(c.now).fired, 1);
    const done = await waitFor(() => mgr.snapshot().jobs.find((j) => j.routineName === "早间简报" && j.status === "done"));
    assert.ok(done, "任务应完成");
    assert.equal(done.text, "跑完了：早间简报");
    assert.equal(executed.length, 1);
    assert.equal(executed[0].originKey, "routine:" + add.routine.id);
    assert.equal(mgr.snapshot().jobs.length, 1);
    assert.equal(mgr.snapshot().routines[0].nextDueAt > c.now, true);
    assert.equal(mgr.tick(c.now).fired, 0, "同一触发点不能重复入队");
  });

  it("新例程默认关闭；关闭时不排期，打开后从下一次时间开始", () => {
    const { mgr, c } = setup();
    const off = mgr.add({ name: "关着的", prompt: "做点事", trigger: { kind: "interval", everyMin: 5 } });
    assert.equal(off.routine.enabled, false);
    assert.equal(off.routine.nextDueAt, 0);
    assert.equal(mgr.tick(c.now + 600000).fired, 0);
    const on = mgr.setEnabled(off.routine.id, true);
    assert.equal(on.ok, true);
    assert.ok(on.routine.nextDueAt > c.now);
    assert.equal(mgr.tick(on.routine.nextDueAt).fired, 1);
  });

  it("错过太久的触发记为跳过（不补跑）；安静时也不触发", () => {
    const { c, mgr } = setup();
    const r = mgr.add({ name: "过期测试", prompt: "做", trigger: { kind: "daily", time: "10:05" }, enabled: true }).routine;
    c.now = r.nextDueAt + 2 * 60 * 60 * 1000;
    assert.equal(mgr.tick(c.now).fired, 0);
    assert.equal(mgr.snapshot().jobs.length, 0);
    const r2 = mgr.add({ name: "安静测试", prompt: "做", trigger: { kind: "interval", everyMin: 5 }, enabled: true }).routine;
    const noQuiet = setup({ isQuiet: () => true });
    const q = noQuiet.mgr.add({ name: "安静", prompt: "做", trigger: { kind: "interval", everyMin: 5 }, enabled: true }).routine;
    assert.equal(noQuiet.mgr.tick(q.nextDueAt).quiet, true);
    assert.equal(noQuiet.mgr.snapshot().jobs.length, 0);
    assert.ok(r2.nextDueAt > c.now);
  });
});

describe("例程：任务队列状态", () => {
  it("单并发、等待审批状态、取消正在等待的任务后接着跑下一个", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-q-"));
    let clock = new Date(2026, 11, 17, 10, 0, 0).getTime();
    const pending = [];
    const execute = (job, hooks) => new Promise((resolve) => {
      pending.push({ job, hooks, resolve });
      hooks.signal.addEventListener("abort", () => resolve({ ok: false, code: "E_AI_ABORTED" }));
    });
    const mgr = createRoutineManager({ userData: dir, now: () => clock, log: () => {}, execute });
    const r = mgr.add({ name: "队列", prompt: "做事", trigger: { kind: "manual" }, enabled: false }).routine;
    const a = mgr.runNow(r.id).job;
    await waitFor(() => pending.length === 1);
    assert.equal(mgr.snapshot().running.id, a.id);
    const b = mgr.runNow(r.id).job;
    await wait(20);
    assert.equal(pending.length, 1, "单并发：第二个还在排队");
    assert.equal(mgr.snapshot().jobs.find((j) => j.id === b.id).status, "queued");
    mgr.cancelJob(a.id);
    await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === a.id).status === "cancelled");
    await waitFor(() => pending.length === 2);
    const second = pending[1];
    assert.equal(second.job.id, b.id);
    second.hooks.setWaiting(true);
    await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === b.id).status === "waiting_approval");
    second.hooks.setWaiting(false);
    await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === b.id).status === "running");
    second.resolve({ ok: true, text: "第二轮完成" });
    const done = await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === b.id && j.status === "done"));
    assert.ok(done);
    assert.equal(done.text, "第二轮完成");
  });

  it("重启：running 变失败；同例程只留最新排队；过期排队记 expired", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-restart-"));
    const file = path.join(dir, "agent", "jobs.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const now = 1000000;
    fs.writeFileSync(file, JSON.stringify({ version: 1, jobs: [
      { id: "run", routineId: "r1", routineName: "一", prompt: "x", status: "running", createdAt: 900, startedAt: 950 },
      { id: "q-old", routineId: "r2", routineName: "二", prompt: "x", status: "queued", createdAt: 800, expiresAt: now + 1000 },
      { id: "q-new", routineId: "r2", routineName: "二", prompt: "x", status: "queued", createdAt: 900, expiresAt: now + 1000 },
      { id: "q-expired", routineId: "r3", routineName: "三", prompt: "x", status: "queued", createdAt: 700, expiresAt: now - 1 },
    ] }), "utf8");
    const mgr = createRoutineManager({ userData: dir, now: () => now, log: () => {}, execute: async () => ({ ok: true, text: "ok" }) });
    const jobs = Object.fromEntries(mgr.listJobs().map((j) => [j.id, j]));
    assert.equal(jobs.run.status, "failed");
    assert.equal(jobs.run.error, "E_RESTARTED");
    assert.equal(jobs["q-old"].status, "expired");
    assert.equal(jobs["q-old"].error, "E_SUPERSEDED");
    assert.equal(jobs["q-new"].status, "queued");
    assert.equal(jobs["q-expired"].status, "expired");
    assert.equal(jobs["q-expired"].error, "E_EXPIRED");
  });

  it("例行任务预算与工具上限由 routine 交给执行器", async () => {
    let got = null;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-budget-"));
    const mgr = createRoutineManager({
      userData: dir, now: () => 500000, log: () => {},
      execute: async (job, hooks) => { got = { budgetMs: hooks.budgetMs, maxToolCalls: hooks.maxToolCalls }; return { ok: true, text: "done" }; },
    });
    const r = mgr.add({ name: "预算", prompt: "做", trigger: { kind: "manual" } }).routine;
    mgr.update(r.id, { budgetMs: 12000, maxToolCalls: 3 });
    mgr.runNow(r.id);
    await waitFor(() => got);
    assert.deepEqual(got, { budgetMs: 12000, maxToolCalls: 3 });
  });
});

describe("P5 技能临时任务", () => {
  it("runAdHoc 带 source=skill、allowedTools，且不新增例程", async () => {
    let got = null;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-skill-"));
    const mgr = createRoutineManager({
      userData: dir, now: () => 700000, log: () => {},
      execute: async (job) => { got = job; return { ok: true, text: "技能结果" }; },
    });
    const r = mgr.runAdHoc({ name: "只读技能", prompt: "读一读", allowedTools: ["workspace_read", "workspace_read"], skillId: "s1" });
    assert.equal(r.ok, true);
    assert.equal(r.job.source, "skill");
    await waitFor(() => got);
    assert.equal(got.source, "skill");
    assert.equal(got.originKey, "skill:s1");
    assert.deepEqual(got.allowedTools, ["workspace_read"]);
    assert.equal(mgr.listRoutines().length, 0);
    const done = await waitFor(() => mgr.snapshot().jobs.find((j) => j.status === "done"));
    assert.ok(done);
    assert.equal(done.text, "技能结果");
  });
});


describe("W1.0 例程门控", () => {
  it("enabled=false 时 tick 不触发、runNow / runAdHoc 拒绝；恢复后照常", async () => {
    let on = false;
    const { mgr, c, executed } = setup({ enabled: () => on });
    const r = mgr.add({ name: "关停测试", prompt: "做点事", trigger: { kind: "daily", time: "10:05" }, enabled: true });
    assert.equal(mgr.tick(r.routine.nextDueAt).disabled, true);
    assert.equal(mgr.tick(r.routine.nextDueAt).fired, 0);
    assert.equal(mgr.runNow(r.routine.id).error, "E_FEATURE_OFF");
    assert.equal(mgr.runAdHoc({ name: "技能", prompt: "x" }).error, "E_FEATURE_OFF");
    assert.equal(executed.length, 0);
    on = true;
    assert.equal(mgr.tick(r.routine.nextDueAt).fired, 1);
    await waitFor(() => mgr.snapshot().jobs.find((j) => j.status === "done"));
    assert.equal(executed.length, 1);
  });
});

describe("F3/B2 事件触发与例程 2.0", () => {
  it("webhook 事件触发一个任务；同一事件重复投递不重复入队；事件触发不再按每天调度", async () => {
    const { mgr, executed, c } = setup();
    const r = mgr.add({ name: "事件例程", prompt: "处理事件", trigger: { kind: "webhook" }, enabled: true }).routine;
    assert.equal(r.nextDueAt, 0);
    assert.equal(mgr.tick(c.now + 86400000).fired, 0, "事件例程不会被时钟 tick 触发");
    const e1 = mgr.emitEvent({ kind: "webhook", id: "evt-1", at: c.now, label: "测试通知" });
    assert.equal(e1.fired, 1);
    const dup = mgr.emitEvent({ kind: "webhook", id: "evt-1", at: c.now + 1, label: "测试通知" });
    assert.equal(dup.duplicate, true);
    assert.equal(dup.fired, 0);
    const done = await waitFor(() => mgr.snapshot().jobs.find((j) => j.routineName === "事件例程" && j.status === "done"));
    assert.ok(done);
    assert.equal(done.source, "event");
    assert.equal(done.triggerLabel, "收到 webhook / 文件投递时");
    assert.equal(done.eventLabel, "测试通知");
    assert.equal(executed.length, 1);
  });

  it("scene / weather 条件匹配 + 冷却；条件不符不触发", async () => {
    let now = new Date(2026, 11, 17, 10, 0, 0).getTime();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-event-"));
    const got = [];
    const mgr = createRoutineManager({ userData: dir, now: () => now, log: () => {},
      execute: async (job) => { got.push(job); return { ok: true, text: "ok" }; } });
    const s = mgr.add({ name: "回家", prompt: "回顾", trigger: { kind: "scene", scene: "home", cooldownSec: 5 }, enabled: true }).routine;
    const w = mgr.add({ name: "下雨", prompt: "带伞", trigger: { kind: "weather", weather: "rain" }, enabled: true }).routine;
    assert.equal(mgr.emitEvent({ kind: "scene", scene: "work", at: now, id: "s1" }).fired, 0);
    assert.equal(mgr.emitEvent({ kind: "scene", scene: "home", at: now, id: "s2" }).fired, 1);
    assert.equal(mgr.emitEvent({ kind: "scene", scene: "home", at: now + 1000, id: "s3" }).fired, 0, "冷却中");
    now += 6000;
    assert.equal(mgr.emitEvent({ kind: "scene", scene: "home", at: now, id: "s4" }).fired, 1);
    assert.equal(mgr.emitEvent({ kind: "weather", weather: "rain", at: now + 1, id: "w1" }).fired, 1);
    await waitFor(() => mgr.snapshot().jobs.filter((j) => j.status === "done").length >= 3);
    assert.ok(got.some((j) => j.routineId === s.id));
    assert.ok(got.some((j) => j.routineId === w.id));
  });

  it("安静时段丢弃事件但仍记幂等；事件后不补跑", async () => {
    let quiet = true;
    const { mgr, c, executed } = setup({ isQuiet: () => quiet });
    mgr.add({ name: "安静事件", prompt: "x", trigger: { kind: "webhook" }, enabled: true });
    assert.equal(mgr.emitEvent({ kind: "webhook", id: "q1", at: c.now }).quiet, true);
    quiet = false;
    assert.equal(mgr.emitEvent({ kind: "webhook", id: "q1", at: c.now + 1 }).duplicate, true);
    assert.equal(executed.length, 0);
  });

  it("每例程 allowedTools 被传入任务；重试创建新任务且不重复排队；结果 artifacts 持久化", async () => {
    let fail = true;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-retry-"));
    const got = [];
    const mgr = createRoutineManager({ userData: dir, now: () => 500000, log: () => {},
      execute: async (job) => { got.push(job); if (fail) return { ok: false, code: "E_AI_DOWN", message: "offline" };
        return { ok: true, text: "写好了", artifacts: ["notes/a.md"] }; } });
    const r = mgr.add({ name: "白名单", prompt: "写", trigger: { kind: "manual" }, allowedTools: ["workspace_read", "workspace_read"], enabled: true }).routine;
    assert.deepEqual(r.allowedTools, ["workspace_read"]);
    const first = mgr.runNow(r.id).job;
    await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === first.id && j.status === "failed"));
    assert.deepEqual(got[0].allowedTools, ["workspace_read"]);
    fail = false;
    const re = mgr.retryJob(first.id);
    assert.equal(re.ok, true);
    assert.notEqual(re.job.id, first.id);
    assert.equal(mgr.retryJob(first.id).error, "E_JOB_ACTIVE", "重试出的任务在跑时再次重试应拒绝");
    const done = await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === re.job.id && j.status === "done"));
    assert.ok(done);
    assert.deepEqual(done.artifacts, ["notes/a.md"]);
  });
});

describe("F4/F5：任务用量回执与按域清理", () => {
  it("usage 随任务持久化（成功/失败都保留）；失败也保留已产出 artifacts", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-usage-"));
    let fail = false;
    const mgr = createRoutineManager({ userData: dir, now: () => 500000, log: () => {},
      execute: async (job) => fail
        ? { ok: false, code: "E_AI_DOWN", message: "offline", artifacts: ["notes/partial.md"],
            usage: { input: 9, output: 3, totalTokens: 12, cost: { total: 0.0007, totalFromProvider: false } } }
        : { ok: true, text: "好", usage: { input: 20, output: 5, totalTokens: 25, cost: { total: 0, totalFromProvider: false } } } });
    const r = mgr.add({ name: "用量", prompt: "跑", trigger: { kind: "manual" }, enabled: true }).routine;
    const j1 = mgr.runNow(r.id).job;
    const done = await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === j1.id && j.status === "done"));
    assert.deepEqual(done.usage, { inputTokens: 20, outputTokens: 5, totalTokens: 25, costUsd: 0, costEstimated: true });
    fail = true;
    const j2 = mgr.runNow(r.id).job;
    const failed = await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === j2.id && j.status === "failed"));
    assert.equal(failed.usage.inputTokens, 9);
    assert.equal(failed.usage.costUsd, 0.0007);
    assert.deepEqual(failed.artifacts, ["notes/partial.md"]);
    // 重启后归一化仍认这些字段
    const again = createRoutineManager({ userData: dir, now: () => 500000, log: () => {}, execute: async () => ({ ok: true }) });
    const kept = again.snapshot().jobs.find((j) => j.id === j2.id);
    assert.equal(kept.usage.inputTokens, 9);
    assert.deepEqual(kept.artifacts, ["notes/partial.md"]);
  });

  it("clearFinished 只清已结束任务，保留活动任务；clearAutomation 让同一事件可以再次触发", async () => {
    let release = null;
    const gate = new Promise((res) => { release = res; });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-clear-"));
    const mgr = createRoutineManager({ userData: dir, now: () => 500000, log: () => {},
      execute: async (job) => { if (job.routineName === "慢") await gate; return { ok: true, text: "ok" }; } });
    const fast = mgr.add({ name: "快", prompt: "快", trigger: { kind: "manual" }, enabled: true }).routine;
    const j1 = mgr.runNow(fast.id).job;
    await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === j1.id && j.status === "done"));
    const slow = mgr.add({ name: "慢", prompt: "慢", trigger: { kind: "manual" }, enabled: true }).routine;
    const j2 = mgr.runNow(slow.id).job;
    await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === j2.id && j.status === "running"));
    const cleared = mgr.clearFinished();
    assert.equal(cleared.ok, true);
    assert.equal(cleared.removed, 1);
    assert.equal(mgr.snapshot().jobs.some((j) => j.id === j1.id), false);
    assert.equal(mgr.snapshot().jobs.some((j) => j.id === j2.id), true, "活动任务不能清掉");
    release();
    await waitFor(() => mgr.snapshot().jobs.find((j) => j.id === j2.id && j.status === "done"));

    mgr.add({ name: "事件", prompt: "x", trigger: { kind: "webhook" }, enabled: true });
    const e1 = mgr.emitEvent({ kind: "webhook", id: "same-event", label: "x", at: 500001 });
    assert.equal(e1.fired, 1);
    const e2 = mgr.emitEvent({ kind: "webhook", id: "same-event", label: "x", at: 500002 });
    assert.equal(e2.duplicate, true);
    const a = mgr.clearAutomation();
    assert.equal(a.ok, true);
    assert.ok(a.cleared >= 1);
    const e3 = mgr.emitEvent({ kind: "webhook", id: "same-event", label: "x", at: 500003 });
    assert.equal(e3.fired, 1, "清空账本后同 id 事件可重新触发");
  });
});
describe("B0-α：allowedTools:null 冻结语义", () => {
  it("新例程 null → 冻结当时 host 原生工具（76，含 capability_search / guide_start / pet_play_action / pet_story / pet_extensions 与 B1 三波新工具），任务继承快照", async () => {
    let got = null;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-freeze-"));
    const mgr = createRoutineManager({ userData: dir, now: () => 800000, log: () => {}, execute: async (job) => { got = job; return { ok: true, text: "done" }; } });
    const r = mgr.add({ name: "全工具冻结", prompt: "做", trigger: { kind: "manual" } }).routine;
    assert.equal(r.allowedTools, null);
    assert.equal(Array.isArray(r.allowedToolsResolved), true);
    assert.equal(r.allowedToolsResolved.length, 76);
    assert.equal(r.allowedToolsResolved.includes("capability_search"), true);
    assert.equal(r.allowedToolsResolved.includes("pet_play_action"), true);
    for (const name of ["pet_setting", "assistant_setting", "pet_scene", "pet_mood", "pet_extension_toggle",
      "todo_create", "note_create", "plugin_task_list", "plugin_task_complete", "plugin_task_fail",
      "routine_list", "routine_update", "routine_run", "routine_cancel",
      "skill_list", "skill_update", "skill_use", "skill_remove",
      "plugin_list", "plugin_logs", "plugin_set_enabled",
      "worklog_list", "run_list", "automation_list",
      "assistant_rule_list", "assistant_rule_update",
      "voice_status", "voice_speak", "voice_auto_read", "inbound_status",
      "location_get", "location_set", "card_action", "ai_status",
      "pet_pack_info", "pet_pack_switch", "pet_env_info", "pet_env_set"]) {
      assert.equal(r.allowedToolsResolved.includes(name), true, name);
    }
    mgr.runNow(r.id);
    await waitFor(() => got);
    assert.deepEqual(got.allowedTools, r.allowedToolsResolved);
  });

  it("存量 null 例程迁移为 B0 前 33 工具快照（不含 capability_search / pet_play_action）并落盘", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-legacy-"));
    const file = path.join(dir, "agent", "routines.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, routines: [{
      id: "old", name: "老例程", prompt: "做", enabled: false, trigger: { kind: "manual" },
      allowedTools: null, createdAt: 111, updatedAt: 111,
    }] }), "utf8");
    let got = null;
    const mgr = createRoutineManager({ userData: dir, now: () => 900000, log: () => {}, execute: async (job) => { got = job; return { ok: true, text: "ok" }; } });
    const r = mgr.listRoutines()[0];
    assert.equal(r.allowedTools, null);
    assert.equal(r.allowedToolsResolved.length, 33);
    assert.equal(r.allowedToolsResolved.includes("capability_search"), false);
    assert.equal(r.allowedToolsResolved.includes("pet_play_action"), false);
    assert.deepEqual(r.allowedToolsResolved, [...LEGACY_NULL_TOOL_SNAPSHOT]);
    const persisted = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(persisted.routines[0].allowedToolsResolved, [...LEGACY_NULL_TOOL_SNAPSHOT]);
    mgr.runNow("old");
    await waitFor(() => got);
    assert.deepEqual(got.allowedTools, [...LEGACY_NULL_TOOL_SNAPSHOT]);
  });

  it("update 重设 null 重新按当前工具冻结；设回明确名单清掉 resolved", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-freeze-update-"));
    const mgr = createRoutineManager({ userData: dir, now: () => 910000, log: () => {}, execute: async () => ({ ok: true, text: "x" }) });
    const r = mgr.add({ name: "改白名单", prompt: "做", trigger: { kind: "manual" } }).routine;
    mgr.update(r.id, { allowedTools: ["workspace_read"] });
    let after = mgr.listRoutines().find((x) => x.id === r.id);
    assert.deepEqual(after.allowedTools, ["workspace_read"]);
    assert.equal(after.allowedToolsResolved, null);
    mgr.update(r.id, { allowedTools: null });
    after = mgr.listRoutines().find((x) => x.id === r.id);
    assert.equal(after.allowedTools, null);
    assert.equal(after.allowedToolsResolved.length, 76);
  });

  it("旧 jobs.json 里 allowedTools:null 的排队任务也迁移成 33 快照", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-legacy-job-"));
    const file = path.join(dir, "agent", "jobs.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, jobs: [{
      id: "q1", routineId: "r1", routineName: "旧任务", prompt: "x", source: "schedule",
      status: "queued", createdAt: 800, expiresAt: 999999999, allowedTools: null,
    }] }), "utf8");
    const mgr = createRoutineManager({ userData: dir, now: () => 900000, log: () => {}, execute: async () => ({ ok: true, text: "x" }) });
    const j = mgr.listJobs().find((x) => x.id === "q1");
    assert.equal(Array.isArray(j.allowedTools), true);
    assert.equal(j.allowedTools.length, 33);
    assert.equal(j.allowedTools.includes("pet_play_action"), false);
  });
});

describe("M5.5：null 快照只冻结宿主原生工具，不含动态插件工具", () => {
  it("插件启用时新建例程的 allowedToolsResolved 仍为 76 个宿主工具；插件工具只能显式列名", async () => {
    const { replaceDynamicToolContracts } = require("../../src/bot/tool-contracts.js");
    replaceDynamicToolContracts([{
      name: "plugin_demo_task_abc123", label: "插件任务", description: "d",
      parameters: { type: "object", properties: {} }, category: "plugin", risk: "medium", policy: "ask",
      pluginId: "demo", pluginName: "演示", contributionId: "task", command: "task", run: () => ({ ok: true }),
    }]);
    try {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-routine-m55-"));
      const mgr = createRoutineManager({ userData: dir, now: () => 800000, log: () => {}, execute: async () => ({ ok: true, text: "done" }) });
      const r = mgr.add({ name: "宿主原生", prompt: "做", trigger: { kind: "manual" } }).routine;
      assert.equal(r.allowedToolsResolved.length, 76);
      assert.equal(r.allowedToolsResolved.includes("plugin_demo_task_abc123"), false);
      const explicit = mgr.add({ name: "显式插件", prompt: "做", trigger: { kind: "manual" },
        allowedTools: ["plugin_demo_task_abc123"] }).routine;
      assert.deepEqual(explicit.allowedTools, ["plugin_demo_task_abc123"]);
    } finally {
      replaceDynamicToolContracts([]);
    }
  });
});
