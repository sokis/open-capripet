"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createApprovalBroker, DEFAULT_TIMEOUT_MS } = require("../../src/bot/approval.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-approval-"));
  const file = path.join(dir, "agent", "tool-policy.json");
  const events = [];
  const broker = createApprovalBroker({
    file, sessionId: "sess-a", log: () => {}, onChange: () => events.push("change"), ...extra,
  });
  return { dir, file, broker, events };
}

describe("工具审批：允许一次 / 拒绝 / 本会话允许 / 撤销", () => {
  it("默认 10 分钟；待确认卡片不含参数原文，来源和摘要可见", async (t) => {
    assert.equal(DEFAULT_TIMEOUT_MS, 600000);
    const { broker } = setup();
    t.after(() => broker.cancelAll());
    const p = broker.request({
      tool: "open_url", label: "打开链接", summary: "打开链接：https://example.com/a",
      risk: "medium", canSession: true, source: "chat",
    });
    const pending = broker.listPending();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].tool, "open_url");
    assert.equal(pending[0].canSession, true);
    assert.equal(pending[0].source, "chat");
    assert.ok(pending[0].expiresAt - pending[0].createdAt >= 600000 - 1000);
    assert.equal(JSON.stringify(pending[0]).includes("args"), false);
    broker.resolve(pending[0].id, "deny");
    assert.equal((await p).decision, "deny");
    assert.equal(broker.hasAllow("open_url"), false, "拒绝不会生成允许规则");
  });

  it("允许一次只放行这一次，不落允许规则", async (t) => {
    const { broker, file } = setup();
    t.after(() => broker.cancelAll());
    const first = broker.request({ tool: "open_url", label: "打开链接", summary: "一次", risk: "medium", canSession: true });
    const id = broker.listPending()[0].id;
    assert.equal(broker.resolve(id, "once").ok, true);
    assert.equal((await first).decision, "once");
    assert.equal(broker.hasAllow("open_url"), false);
    assert.equal(fs.existsSync(file), false);
    const second = broker.request({ tool: "open_url", label: "打开链接", summary: "还要问", risk: "medium", canSession: true });
    assert.equal(broker.listPending().length, 1, "第二次调用仍要重新询问");
    broker.resolve(broker.listPending()[0].id, "deny");
    await second;
  });

  it("本会话允许写 tool-policy.json；换会话（模拟重启）失效；撤销后又要问", async (t) => {
    const { dir, file, broker } = setup();
    t.after(() => broker.cancelAll());
    const p = broker.request({ tool: "open_url", label: "打开链接", summary: "本会话", risk: "medium", canSession: true });
    const id = broker.listPending()[0].id;
    const r = broker.resolve(id, "session");
    assert.equal(r.ok, true);
    assert.equal((await p).decision, "session");
    assert.equal(broker.hasAllow("open_url"), true);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.rules[0].tool, "open_url");
    assert.equal(saved.rules[0].scope, "session");
    assert.equal(saved.rules[0].sessionId, "sess-a");

    const other = createApprovalBroker({ file, sessionId: "sess-b", log: () => {} });
    assert.equal(other.hasAllow("open_url"), false, "新进程的新 sessionId 不认旧会话的允许");
    assert.equal(broker.listRules().length, 1);
    const rid = broker.listRules()[0].id;
    assert.equal(broker.revokeRule(rid).ok, true);
    assert.equal(broker.hasAllow("open_url"), false);
    assert.equal(broker.listPending().length, 0);
  });

  it("高风险工具不允许「本会话允许」", async (t) => {
    const { broker } = setup();
    t.after(() => broker.cancelAll());
    const p = broker.request({ tool: "danger", label: "危险", summary: "危险动作", risk: "high", canSession: true });
    const id = broker.listPending()[0].id;
    assert.equal(broker.listPending()[0].canSession, false);
    const r = broker.resolve(id, "session");
    assert.equal(r.ok, false);
    assert.equal(r.error, "E_APPROVAL_FORBIDDEN");
    assert.equal(broker.hasAllow("danger"), false);
    broker.resolve(id, "deny");
    assert.equal((await p).decision, "deny");
  });

  it("超时自动拒绝；abort 也解开等待；规则可过期", async (t) => {
    const { broker } = setup({ timeoutMs: 40 });
    t.after(() => broker.cancelAll());
    const timed = await broker.request({ tool: "open_url", label: "打开链接", summary: "等太久", risk: "medium", canSession: true });
    assert.equal(timed.decision, "timeout");
    assert.equal(broker.listPending().length, 0);

    broker.setTimeoutMs(600000);
    const ac = new AbortController();
    const aborted = broker.request({ tool: "open_url", label: "打开链接", summary: "取消", risk: "medium", canSession: true }, ac.signal);
    ac.abort();
    assert.equal((await aborted).decision, "aborted");
    assert.equal(broker.listPending().length, 0);

    // 墙钟定时器在全量并行测试的高负载下会抖动：给出足够余量，避免 15ms/30ms 的竞态假红。
    broker.addSessionRule("temp_tool", "临时", { risk: "medium", ttlMs: 120 });
    assert.equal(broker.hasAllow("temp_tool"), true);
    await sleep(250);
    assert.equal(broker.hasAllow("temp_tool"), false, "过期规则不再生效");
  });
});


describe("工具审批 v2：来源与 host 作用域", () => {
  it("本会话允许只对同一来源、同一 host 生效；换 host 仍要询问", async (t) => {
    const { broker } = setup();
    t.after(() => broker.cancelAll());
    const p = broker.request({
      tool: "open_url", label: "打开链接", summary: "打开 github", risk: "medium", canSession: true,
      originKey: "chat", args: { url: "https://github.com/a" }, scope: { kind: "host", value: "github.com" },
    });
    assert.equal(broker.listPending()[0].scope.value, "github.com");
    broker.resolve(broker.listPending()[0].id, "session");
    assert.equal((await p).decision, "session");
    assert.equal(broker.hasAllow("open_url", { url: "https://github.com/b" }, "chat"), true);
    assert.equal(broker.hasAllow("open_url", { url: "https://github.com/b" }, "routine:r1"), false);
    assert.equal(broker.hasAllow("open_url", { url: "https://evil.example/b" }, "chat"), false);

    const p2 = broker.request({
      tool: "open_url", label: "打开链接", summary: "打开 example", risk: "medium", canSession: true,
      originKey: "chat", args: { url: "https://example.com/x" }, scope: { kind: "host", value: "example.com" },
    });
    broker.resolve(broker.listPending()[0].id, "session");
    await p2;
    assert.equal(broker.listRules().length, 2, "第二个 host 不应覆盖第一个 host 的规则");
    assert.equal(broker.hasAllow("open_url", { url: "https://example.com/x" }, "chat"), true);
    assert.equal(broker.hasAllow("open_url", { url: "https://github.com/a" }, "chat"), true);
  });

  it("高风险在 addSessionRule 入口就被拒绝", () => {
    const { broker } = setup();
    const r = broker.addSessionRule("danger", "危险", { risk: "high", canSession: true });
    assert.equal(r.ok, false);
    assert.equal(r.error, "E_APPROVAL_FORBIDDEN");
    assert.equal(broker.listRules().length, 0);
  });

  it("maxUses 用尽后不放行", () => {
    const { broker } = setup();
    const r = broker.addSessionRule("open_url", "打开链接", {
      risk: "medium", canSession: true, originKey: "chat", runId: "r1",
      match: { kind: "host", value: "github.com" }, maxUses: 1,
    });
    assert.equal(r.ok, true);
    assert.equal(broker.peekAllow("open_url", { url: "https://github.com/a" }, "chat"), true);
    assert.equal(broker.peekAllow("open_url", { url: "https://github.com/a" }, "chat"), true, "peek 不消耗次数");
    assert.equal(broker.hasAllow("open_url", { url: "https://github.com/a" }, "chat"), true);
    assert.equal(broker.hasAllow("open_url", { url: "https://github.com/b" }, "chat"), false);
    assert.equal(broker.listRules().length, 0);
  });

  it("cancelOrigin 只解开同一来源的待审批，不碰别的来源", async (t) => {
    const { broker } = setup();
    t.after(() => broker.cancelAll());
    const chat = broker.request({ tool: "open_url", label: "聊天", summary: "chat", risk: "medium", canSession: true, originKey: "chat" });
    const routine = broker.request({ tool: "open_url", label: "例程", summary: "routine", risk: "medium", canSession: true, originKey: "routine:r1" });
    assert.equal(broker.cancelOrigin("chat"), true);
    assert.equal((await chat).decision, "aborted");
    assert.equal(broker.listPending().length, 1);
    assert.equal(broker.listPending()[0].originKey, "routine:r1");
    broker.resolve(broker.listPending()[0].id, "deny");
    assert.equal((await routine).decision, "deny");
  });

  it("旧 v1 规则只在同 sessionId 时读入，并默认归于 chat 来源", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-approval-v1-"));
    const file = path.join(dir, "agent", "tool-policy.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, rules: [
      { id: "old1", tool: "open_url", label: "打开链接", scope: "session", sessionId: "sess-a", createdAt: 1, expiresAt: null },
    ] }));
    const same = createApprovalBroker({ file, sessionId: "sess-a", log: () => {} });
    assert.equal(same.hasAllow("open_url", { url: "https://github.com" }, "chat"), true);
    assert.equal(same.hasAllow("open_url", { url: "https://github.com" }, "routine:r1"), false);
    const other = createApprovalBroker({ file, sessionId: "sess-b", log: () => {} });
    assert.equal(other.hasAllow("open_url", { url: "https://github.com" }, "chat"), false);
  });
});

describe("B3/F5：用户文件夹 path 作用域与清空本会话规则", () => {
  it("本会话允许只对同一文件夹 id 生效；审批 view 带可读 label；不同文件夹仍要问", async (t) => {
    const { broker } = setup();
    t.after(() => broker.cancelAll());
    const added = broker.addSessionRule("user_folder_read", "读取已授权文件夹文件", {
      risk: "medium", canSession: true, originKey: "chat",
      match: { kind: "path", value: "f1", label: "我的文档" },
    });
    assert.equal(added.ok, true);
    const rule = broker.listRules()[0];
    assert.deepEqual(rule.match, { kind: "path", value: "f1", label: "我的文档" });
    assert.equal(broker.hasAllow("user_folder_read", { folder: "f1", path: "a.txt" }, "chat"), true);
    assert.equal(broker.hasAllow("user_folder_read", { folder: "f2", path: "a.txt" }, "chat"), false);
    assert.equal(broker.hasAllow("user_folder_read", { folder: "f1", path: "a.txt" }, "routine:r1"), false);

    const p = broker.request({
      tool: "user_folder_read", label: "读取已授权文件夹文件", summary: "读取已授权文件夹里的文件：b.txt",
      risk: "medium", canSession: true, source: "chat", originKey: "chat",
      scope: { kind: "path", value: "f2", label: "项目资料" },
    });
    const pending = broker.listPending();
    const item = pending.find((x) => x.tool === "user_folder_read" && x.scope && x.scope.value === "f2");
    assert.ok(item, "不同文件夹要重新询问");
    assert.equal(item.scope.label, "项目资料");
    assert.equal(item.canSession, true);
    broker.resolve(item.id, "session");
    assert.equal((await p).decision, "session");
    const r2 = broker.listRules().find((x) => x.tool === "user_folder_read" && x.match.value === "f2");
    assert.equal(r2.match.label, "项目资料");
    // 两个文件夹的规则并存，互不覆盖。
    assert.equal(broker.listRules().filter((x) => x.tool === "user_folder_read").length, 2);
    assert.equal(broker.hasAllow("user_folder_read", { folder: "f1" }, "chat"), true);
  });

  it("高风险文件夹规则仍被 addSessionRule 拒绝；clearRules 清空规则但不动 pending", async (t) => {
    const { broker } = setup();
    t.after(() => broker.cancelAll());
    const denied = broker.addSessionRule("user_folder_read", "x", {
      risk: "high", canSession: false, originKey: "chat", match: { kind: "path", value: "f1" },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.error, "E_APPROVAL_FORBIDDEN");

    broker.addSessionRule("open_url", "打开链接", { risk: "medium", canSession: true, originKey: "chat", match: { kind: "host", value: "example.com" } });
    assert.equal(broker.listRules().length, 1);
    const p = broker.request({ tool: "open_url", label: "打开链接", summary: "x", risk: "medium", canSession: true, originKey: "chat", scope: { kind: "host", value: "other.com" } });
    const cleared = broker.clearRules();
    assert.equal(cleared.ok, true);
    assert.equal(cleared.cleared, 1);
    assert.equal(broker.listRules().length, 0);
    assert.equal(broker.listPending().length, 1, "清规则不取消待确认");
    broker.resolve(broker.listPending()[0].id, "deny");
    assert.equal((await p).decision, "deny");
  });
});

describe("M5.5：插件来源审批与停用生命周期", () => {
  it("待确认卡片带 pluginId / pluginName / 来源标签；插件工具不可本会话允许", async (t) => {
    const { broker } = setup();
    t.after(() => broker.cancelAll());
    const p = broker.request({
      tool: "plugin_focus_coach_create_focus_task_abc123", label: "创建专注任务",
      summary: "创建一个有截止时间的专注任务", risk: "medium", canSession: true,
      source: "chat", sourceLabel: "对话 · 插件「专注教练」",
      pluginId: "focus-coach", pluginName: "专注教练", args: { title: "秘密标题" },
    });
    const pending = broker.listPending();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].pluginId, "focus-coach");
    assert.equal(pending[0].pluginName, "专注教练");
    assert.equal(pending[0].sourceLabel, "对话 · 插件「专注教练」");
    assert.equal(pending[0].canSession, false, "即使调用方误传 canSession=true 也不允许本会话");
    assert.equal(JSON.stringify(pending[0]).includes("秘密标题"), false, "审批卡不带参数原文");
    const denied = broker.resolve(pending[0].id, "session");
    assert.deepEqual(denied, { ok: false, error: "E_APPROVAL_FORBIDDEN" });
    assert.equal(broker.hasAllow(pending[0].tool), false);
    assert.equal(broker.resolve(pending[0].id, "once").ok, true);
    assert.equal((await p).decision, "once");
  });

  it("dropPlugin 只终止该插件的待审批并撤销其规则；其他插件与来源不受影响", async (t) => {
    const { broker, file } = setup();
    t.after(() => broker.cancelAll());
    const a = broker.request({
      tool: "plugin_a_one", label: "A", summary: "A", risk: "medium", canSession: false,
      originKey: "chat", pluginId: "a", pluginName: "插件甲",
    });
    const b = broker.request({
      tool: "plugin_b_one", label: "B", summary: "B", risk: "medium", canSession: false,
      originKey: "routine:r1", pluginId: "b", pluginName: "插件乙",
    });
    const chat = broker.request({ tool: "open_url", label: "打开链接", summary: "普通工具", risk: "medium", canSession: true, originKey: "chat" });
    // 正常插件工具不会写规则；直接注入一条带 pluginId 的规则，验证停用时兜底撤销。
    broker.addSessionRule("x", "x", { risk: "medium", canSession: true });
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    raw.rules.push({ id: "legacy-plugin-rule", tool: "plugin_a_one", label: "A", scope: "session", sessionId: broker.sessionId(),
      originKey: "chat", createdAt: 1, expiresAt: null, maxUses: 0, usedCount: 0, pluginId: "a" });
    fs.writeFileSync(file, JSON.stringify(raw), "utf8");
    const other = createApprovalBroker({ file, sessionId: broker.sessionId(), log: () => {} });
    assert.equal(other.listRules().some((r) => r.pluginId === "a"), true, "重启读回带 pluginId 的规则");
    assert.equal(other.dropPlugin("a"), true, "跨进程读回的插件规则也能被撤销");
    assert.equal(broker.dropPlugin("a"), true);
    assert.equal((await a).decision, "aborted");
    assert.equal(broker.listPending().some((x) => x.pluginId === "a"), false);
    assert.equal(broker.listPending().some((x) => x.pluginId === "b"), true, "其他插件待审批保留");
    assert.equal(broker.listRules().some((r) => r.pluginId === "a"), false);

    const again = createApprovalBroker({ file, sessionId: broker.sessionId(), log: () => {} });
    assert.equal(again.listRules().some((r) => r.pluginId === "a"), false, "规则撤销已落盘");
    assert.equal(broker.dropPlugin("a"), false, "已无该插件状态");
    for (const item of broker.listPending()) broker.resolve(item.id, "deny");
    assert.equal((await b).decision, "deny");
    assert.equal((await chat).decision, "deny");
  });
});
