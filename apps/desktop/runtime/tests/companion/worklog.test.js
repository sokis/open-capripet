"use strict";
// 工作日志：带日期、只存固定动作名/结果、不存参数原文，可跨重启与清空。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const wl = require("../../src/companion/worklog.js");

const at = (iso) => new Date(iso).getTime();

describe("工作日志：脱敏与日期", () => {
  it("normalize 只留白名单字段：多传的 text/args 不会进日志", () => {
    const e = wl.normalizeEntry({
      at: at("2026-12-17T09:00:00+08:00"),
      tool: "pet_move",
      label: "移动宠物",
      ok: true,
      decision: "allowed",
      text: "机密原话",
      args: { x: 1 },
      extra: "nope",
    });
    assert.equal(e.day, "2026-12-17");
    assert.equal(e.label, "移动宠物");
    assert.equal(e.decision, "allowed");
    assert.deepEqual(Object.keys(e).sort(), ["at", "day", "decision", "label", "ok", "tool"]);
    assert.equal(JSON.stringify(e).includes("机密"), false);
  });

  it("长动态工具名（plugin_* ≤59 字符）不被截断成另一个名字", () => {
    const name = "plugin_focus_coach_create_focus_task_abcdef";
    const e = wl.normalizeEntry({ tool: name, pluginId: "focus-coach", pluginName: "专注教练", ok: true });
    assert.equal(e.tool, name);
    assert.equal(e.pluginId, "focus-coach");
    assert.equal(e.pluginName, "专注教练");
  });

  it("未知工具用固定兜底文案，不能把模型给的字符串当摘要", () => {
    assert.equal(wl.labelFor("evil_tool"), "完成了一个动作");
    const e = wl.normalizeEntry({ tool: "evil_tool", ok: false });
    assert.equal(e.label, "完成了一个动作");
    assert.equal(e.ok, false);
    assert.equal(e.decision, "error");
  });
});

describe("工作日志：落盘、重启与清理", () => {
  it("recordTool 记工具名/成败/耗时；最新在前；重启可读回", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worklog-"));
    const file = path.join(dir, "agent", "worklog.jsonl");
    let clock = at("2026-12-17T09:00:00+08:00");
    const w = wl.createWorklog({ file, now: () => clock });
    w.recordTool("pet_move", { ok: true, ms: 12, text: "私密内容" });
    clock += 1000;
    w.recordTool("bot_add_rule", { ok: true });
    clock += 1000;
    w.recordProposalDecision("agreement", true);
    const list = w.list(10);
    assert.equal(list.length, 3);
    assert.equal(list[0].decision, "accepted");
    assert.equal(list[1].decision, "proposed");
    assert.equal(list[2].tool, "pet_move");
    assert.equal(list[2].ms, 12);
    const raw = fs.readFileSync(file, "utf8");
    assert.equal(raw.includes("私密内容"), false, "不能把工具参数写进工作日志");
    assert.equal(raw.includes("建议"), false);
    const again = wl.createWorklog({ file, now: () => clock });
    assert.equal(again._count(), 3);
    assert.equal(again.list(1)[0].decision, "accepted");
    again.clear();
    assert.equal(again.list(10).length, 0);
    assert.equal(wl.createWorklog({ file })._count(), 0);
  });

  it("坏行跳过、不阻塞加载；大小上限会裁掉最旧的", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worklog-bad-"));
    const file = path.join(dir, "worklog.jsonl");
    fs.writeFileSync(file, "{bad\n" + JSON.stringify({ at: 1, tool: "pet_say", label: "用气泡说话", ok: true }) + "\n", "utf8");
    const w = wl.createWorklog({ file });
    assert.equal(w._count(), 1);
    const w2 = wl.createWorklog({ file: path.join(dir, "cap.jsonl"), maxEntries: 2 });
    for (let i = 0; i < 4; i++) w2.recordTool("pet_query", { ok: true });
    assert.equal(w2._count(), 2);
  });
});

describe("工作日志：工具风险与审批决定", () => {
  it("recordTool 接受宿主传入的 risk/decision（denied/expired 不被当成普通 error）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worklog-risk-"));
    const w = wl.createWorklog({ file: path.join(dir, "w.jsonl") });
    w.recordTool("open_url", { ok: false, decision: "denied", risk: "medium", ms: 9 });
    w.recordTool("open_url", { ok: false, decision: "expired", risk: "medium" });
    w.recordTool("workspace_read", { ok: true, decision: "allowed", risk: "low" });
    const rows = w.list(10);
    assert.equal(rows[0].risk, "low");
    assert.equal(rows[0].decision, "allowed");
    assert.equal(rows[1].decision, "expired");
    assert.equal(rows[1].risk, "medium");
    assert.equal(rows[2].decision, "denied");
    assert.equal(JSON.stringify(rows).includes("http"), false);
  });
});

describe("工作日志：P3 风险决策与 P2 提议决定共存", () => {
  it("bot_remember 的 P3 allowed 决策仍归为「待你确认」提议", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worklog-prop-"));
    const w = wl.createWorklog({ file: path.join(dir, "w.jsonl") });
    w.recordTool("bot_remember", { ok: true, decision: "allowed", risk: "low" });
    assert.equal(w.list(1)[0].decision, "proposed");
  });
});

describe("工作日志：runId 与工具标签", () => {
  it("recordTool 保留 runId，只做白名单清洗", () => {
    const e = wl.normalizeEntry({ tool: "workspace_read", runId: "r1", args: { path: "secret" }, ok: true });
    assert.equal(e.runId, "r1");
    assert.equal(e.args, undefined);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worklog-run-"));
    const w = wl.createWorklog({ file: path.join(dir, "w.jsonl") });
    w.recordTool("screen_capture", { ok: true, runId: "r2", risk: "high", decision: "allowed" });
    const got = w.list(1)[0];
    assert.equal(got.runId, "r2");
    assert.equal(got.label, "截屏给模型看");
  });
});
