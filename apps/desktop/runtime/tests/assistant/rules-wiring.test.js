"use strict";
// S3 接线守门：用户规则真的进调度、卡片 pet 不丢、系统通知只在正确时机、面板/IPC 齐全。
//
// 这里证明「哪条线接到了哪」，不证明 macOS 真的弹了通知（那不可在门禁断言）；
// 行为归 --gate-assistant 与 rules/notify 单测。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../../../..");
const RUNTIME = path.join(ROOT, "apps/desktop/runtime/src");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const readSrc = (rel) => fs.readFileSync(path.join(RUNTIME, rel), "utf8");

describe("提醒规则：接入调度", () => {
  const evaluate = require(path.join(RUNTIME, "assistant/reminders.js")).evaluate;
  const now = new Date("2026-12-07T15:00:00+08:00");   // 周一
  const base = {
    now, cfg: { settings: {}, scenes: {}, emotion: {} }, events: [],
    scene: "work", sceneSince: now.getTime() - 3 * 3600e3,
    emotionState: { valence: 0, arousal: 0.5, confidence: 0.5 },
    weather: null, sys: {}, settings: {}, fired: {}, notifications: [], sessionMin: 30,
  };

  it("userRules 与默认规则一起评估（定点规则命中）", () => {
    const r = evaluate({ ...base, userRules: [{ id: "u1", title: "喝水", at: "15:00", scene: "*", priority: "normal", actions: ["done"] }] });
    assert.ok(r.candidates.some((c) => c.source === "u1" && c.kind === "rule"), JSON.stringify(r.candidates.map((c) => c.source)));
  });

  it("everyMin 间隔规则首次 tick 就生效，冷却键写入", () => {
    const r = evaluate({ ...base, userRules: [{ id: "u2", title: "起身", everyMin: 60, scene: "*", priority: "normal", actions: ["done"] }] });
    const hit = r.candidates.find((c) => c.source === "u2");
    assert.ok(hit, "间隔规则应立刻命中");
    assert.ok(r.newKeys.includes("rule:u2"), "应写入冷却键");
  });

  it("days 白名单能挡住不该响的日子", () => {
    const r = evaluate({ ...base, userRules: [{ id: "u3", title: "周三提醒", everyMin: 60, scene: "*", days: [3] }] });
    assert.ok(!r.candidates.some((c) => c.source === "u3"));
  });
});

describe("提醒规则：卡片动作不丢", () => {
  it("inbox.normalize 保留 pet 字段（之前被白名单吞掉，默认起身动作从没下发过）", () => {
    const { normalize } = require(path.join(RUNTIME, "assistant/inbox.js"));
    const item = normalize({ title: "该喝水啦", body: "起来走两步", pet: "nod" }, "internal", new Date(), {});
    assert.equal(item.pet, "nod");
    const clean = normalize({ title: "普通", body: "x" }, "internal", new Date(), {});
    assert.equal(clean.pet, null);
  });
});

describe("系统通知：宿主接线", () => {
  it("卡片事件里按 shouldNotify 决定是否通知，窗口不可见时发", () => {
    const host = readSrc("assistant/host.js");
    assert.match(host, /notifyMod\.shouldNotify\(/, "卡片事件没有调用通知决策");
    assert.match(host, /notifyMod\.notify\(/, "决策通过后没有真正发送");
    assert.match(host, /petVisible:[\s\S]{0,400}isVisible\(\)/, "没有读窗口可见性");
    assert.match(host, /petFocused:[\s\S]{0,400}isFocused\(\)/, "没有读窗口聚焦");
  });

  it("设置项 systemNotify 默认开，并且和入站 notifications 分开", () => {
    const defaults = JSON.parse(readSrc("assistant/defaults.json"));
    assert.equal(defaults.settings.systemNotify, true);
    assert.equal(defaults.settings.notifications, true);
    const panel = read("apps/desktop/runtime/src/renderer/panel-views.js");
    assert.match(panel, /\['systemNotify', '系统通知'/, "面板缺少系统通知开关");
    assert.match(panel, /入站通知总开关/, "入站开关文案没区分清楚");
  });
});

describe("提醒规则：面板与 IPC", () => {
  it("面板有「设置 › 提醒规则」页且只经 IPC 读写", () => {
    const html = read("apps/desktop/runtime/src/renderer/assistant.html");
    assert.match(html, /id="view-rules"/);
    assert.match(html, /<script src="\.\/panel-rules\.js"><\/script>/);
    const panel = read("apps/desktop/runtime/src/renderer/assistant.js");
    assert.match(panel, /\['rules', '提醒规则', 'assistant\.rules'\]/);
    const rulesPanel = read("apps/desktop/runtime/src/renderer/panel-rules.js");
    assert.match(rulesPanel, /assistantRules\("list"\)/);
    assert.doesNotMatch(rulesPanel, /localStorage/);
  });

  it("IPC 通道与 preload 契约齐全", () => {
    assert.match(readSrc("preload.js"), /assistantRules: \(action, payload\) => ipcRenderer\.invoke\("assistant:rules"/);
    assert.match(readSrc("ipc/index.js"), /ipcMain\.handle\("assistant:rules"/);
    const contract = read("packages/contracts/src/ipc.ts");
    assert.match(contract, /'assistant:rules'/);
    assert.match(contract, /assistantRules: \(action: string/);
  });

  it("宿主装配了规则服务并喂给 evaluate（tick 里传 userRules）", () => {
    const host = readSrc("assistant/host.js");
    assert.match(host, /rulesMod\.createRules/);
    assert.match(host, /deps\.assistant\.userRules = deps\.assistant\.rules\.list\(\)/);
    const index = readSrc("assistant/index.js");
    assert.match(index, /userRules: this\.featureEnabled\("assistant\.rules"\) \? \(this\.userRules \|\| \[\]\) : \[\]/, "tick 没把用户规则传给 evaluate（并受 assistant.rules 能力门控）");
    const ipc = readSrc("ipc/index.js");
    assert.match(ipc, /deps\.assistant\.userRules = rules\.list\(\)/, "增删规则后没有刷新生效列表");
  });
});
