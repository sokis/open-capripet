"use strict";
// B0.1 renderer 身体感知上报：白名单 payload / 夹紧 / ≤1KB、1Hz + 变化签名去重、真实字段接线。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const MODEL = path.join(__dirname, "../../src/renderer/runtime/body-report-model.js");
const RUNTIME = path.join(__dirname, "../../src/renderer/runtime");
const read = (f) => fs.readFileSync(path.join(RUNTIME, f), "utf8");

function fakeState(over = {}) {
  return {
    RENDERER_BOOT_ID: "boot-r1", state: "walk", stateStart: 1000,
    playingActionId: "surf",
    config: { actions: [{ id: "surf", label: "冲浪", states: ["idle"] }] },
    MEMORY: { warmth: 0.34 },
    ...over,
  };
}

function fakeSnap(over = {}) {
  return {
    drives: { boredom: 0.21, patience: 0.92, withdrawn: false, lastCost: 0.1 },
    overstim: { annoyed: false, refused: 0 },
    story: null,
    ...over,
  };
}

describe("buildBodyReport：真实 state 字段 → 白名单 payload", () => {
  it("输出仅 digest 字段（v/bootId/state/stateForMs/action/drives/warmth/story），≤1KB", async () => {
    const m = await import(pathToFileURL(MODEL).href);
    const story = { key: "pack:capricorn:main", title: "星海漫游", phase: "playing", index: 1, total: 4, line: 2, seen: ["a"], plays: 3 };
    const r = m.buildBodyReport(fakeState(), 3400, fakeSnap({ overstim: { annoyed: true, refused: 2 }, story }));
    assert.deepEqual(Object.keys(r).sort(), ["action", "bootId", "drives", "state", "stateForMs", "story", "v", "warmth"]);
    assert.equal(r.v, 1);
    assert.equal(r.bootId, "boot-r1");
    assert.equal(r.state, "walk");
    assert.equal(r.stateForMs, 2400);
    assert.deepEqual(r.action, { id: "surf", label: "冲浪" });
    assert.deepEqual(r.drives, { boredom: 0.21, patience: 0.92, withdrawn: false, annoyed: true, refused: 2 });
    assert.equal(r.warmth, 0.34);
    assert.deepEqual(r.story, { key: "pack:capricorn:main", title: "星海漫游", phase: "playing", index: 1, total: 4 });
    assert.equal("line" in r.story, false, "story 不带 line 原文");
    assert.equal("seen" in r.story, false);
    assert.equal("plays" in r.story, false);
    assert.ok(Buffer.byteLength(JSON.stringify(r), "utf8") <= 1024);
  });

  it("无动作 / 无故事 / 未知动作 id / 越界数值：夹紧且不抛", async () => {
    const m = await import(pathToFileURL(MODEL).href);
    let r = m.buildBodyReport(fakeState({ playingActionId: null, stateStart: 0, MEMORY: { warmth: 9 } }), 500, fakeSnap({ story: null, drives: { boredom: 9, patience: -2 } }));
    assert.equal(r.action, null);
    assert.equal(r.stateForMs, null);
    assert.equal(r.story, null);
    assert.equal(r.warmth, 1);
    assert.equal(r.drives.boredom, 1);
    assert.equal(r.drives.patience, 0);
    r = m.buildBodyReport(fakeState({ playingActionId: "ghost" }), 100, fakeSnap());
    assert.deepEqual(r.action, { id: "ghost", label: "ghost" });
    r = m.buildBodyReport(fakeState({ state: "  ", stateStart: 9999 }), 100, fakeSnap());
    assert.equal(r.state, "idle");
    assert.equal(r.stateForMs, 0);
  });

  it("极端超长字段夹紧后 payload ≤1KB", async () => {
    const m = await import(pathToFileURL(MODEL).href);
    const r = m.buildBodyReport(fakeState({
      RENDERER_BOOT_ID: "b".repeat(500), state: "状".repeat(400), playingActionId: "a".repeat(400),
      config: { actions: [{ id: "a".repeat(400), label: "动".repeat(400) }] },
    }), 2000, fakeSnap({ story: { key: "k".repeat(500), title: "剧".repeat(400), phase: "playing", index: 1, total: 4 } }));
    assert.ok(Buffer.byteLength(JSON.stringify(r), "utf8") <= 1024);
    assert.equal(r.bootId.length, 64);
    assert.equal(r.state.length, 40);
    assert.equal(r.action.id.length, 48);
    assert.equal(r.action.label.length, 24);
    assert.equal(r.story.key.length, 80);
    assert.equal(r.story.title.length, 40);
  });
});

describe("签名去重 + 1Hz 节拍", () => {
  it("签名只看状态/动作/故事/离散驱力，不看 stateForMs / warmth", async () => {
    const m = await import(pathToFileURL(MODEL).href);
    const a = m.buildBodyReport(fakeState(), 1000, fakeSnap());
    const b = m.buildBodyReport(fakeState({ stateStart: 200 }), 2500, fakeSnap({ drives: { boredom: 0.9, patience: 0.2, withdrawn: false } }));
    assert.equal(m.perceptSignature(a), m.perceptSignature(b));
    const c = m.buildBodyReport(fakeState({ state: "idle" }), 1000, fakeSnap());
    assert.notEqual(m.perceptSignature(a), m.perceptSignature(c));
    const d = m.buildBodyReport(fakeState({ playingActionId: null }), 1000, fakeSnap());
    assert.notEqual(m.perceptSignature(a), m.perceptSignature(d));
    const e = m.buildBodyReport(fakeState(), 1000, fakeSnap({ story: { key: "s", title: "t", phase: "playing", index: 0, total: 2 } }));
    const f = m.buildBodyReport(fakeState(), 1000, fakeSnap({ story: { key: "s", title: "t", phase: "playing", index: 1, total: 2 } }));
    assert.notEqual(m.perceptSignature(e), m.perceptSignature(f));
    const g = m.buildBodyReport(fakeState(), 1000, fakeSnap({ overstim: { annoyed: true, refused: 0 } }));
    assert.notEqual(m.perceptSignature(a), m.perceptSignature(g));
  });

  it("首次立即上报；签名不变时 1Hz 才再发；状态/动作/故事变化立即发", async () => {
    const m = await import(pathToFileURL(MODEL).href);
    const sent = [];
    let state = fakeState(); let snap = fakeSnap(); let now = 1000;
    const reporter = m.createBodyReporter({
      build: (t) => m.buildBodyReport(state, t, snap),
      send: (r) => sent.push(r),
    });
    assert.equal(reporter.step(now), true); // 首帧
    assert.equal(sent.length, 1);
    assert.equal(reporter.step(1016), false);
    assert.equal(reporter.step(1500), false);
    assert.equal(reporter.step(1999), false);
    assert.equal(reporter.step(2000), true); // 1Hz
    assert.equal(sent.length, 2);
    now = 2032; state = fakeState({ state: "idle" });
    assert.equal(reporter.step(now), true); // 状态变化立即
    assert.equal(sent.length, 3);
    assert.equal(reporter.step(2100), false);
    now = 2200; state = fakeState({ playingActionId: null });
    assert.equal(reporter.step(now), true); // 动作变化立即
    assert.equal(sent.length, 4);
    now = 2400; snap = fakeSnap({ story: { key: "s", title: "t", phase: "playing", index: 0, total: 2 } });
    assert.equal(reporter.step(now), true); // 故事变化立即
    assert.equal(sent.length, 5);
    now = 3400; snap = fakeSnap();
    assert.equal(reporter.step(now), true); // 从上次 2400 起满 1s
    assert.equal(sent.length, 6);
    assert.equal(reporter.step(3500), false);
    assert.equal(reporter.stats().skipped, 5);
  });

  it("send 抛错不吞掉这次上报：签名/时间不更新，下一帧重试；reset 后立即重发", async () => {
    const m = await import(pathToFileURL(MODEL).href);
    const record = fakeState();
    const report = m.buildBodyReport(record, 1000, fakeSnap());
    let fail = true; let sent = 0;
    const reporter = m.createBodyReporter({ build: () => report, send: () => { if (fail) throw new Error("ipc down"); sent += 1; } });
    assert.equal(reporter.step(1000), false);
    fail = false;
    assert.equal(reporter.step(1016), true);
    assert.equal(sent, 1);
    assert.equal(reporter.step(1100), false);
    reporter.reset();
    assert.equal(reporter.step(1100), true);
    assert.equal(sent, 2);
  });
});

describe("真实接线（静态守门）", () => {
  it("body-report.js 读真实 state 字段与纯函数（drivesSnapshot/overstimSnapshot/storySnapshot）并走 reportPercept", () => {
    const src = read("body-report.js");
    assert.match(src, /import \{ state \} from "\.\/state\.js"/);
    assert.match(src, /drivesSnapshot, overstimSnapshot.*from "\.\/drives\.js"/);
    assert.match(src, /storySnapshot.*from "\.\/story\.js"/);
    assert.match(src, /buildBodyReport\(state, now, \{/);
    assert.match(src, /drives: drivesSnapshot\(now\)/);
    assert.match(src, /overstim: overstimSnapshot\(now\)/);
    assert.match(src, /story: storySnapshot\(\)/);
    assert.match(src, /window\.petAPI\.reportPercept\(payload\)/);
    assert.match(src, /intervalMs: 1000/);
    // 不复用 pet:state 语义 / 遥测
    assert.equal(src.includes("reportState"), false);
    assert.equal(src.includes("telemetryEmit("), false);
    assert.equal(src.includes("reportFps"), false);
  });

  it("model 读 state.playingActionId / state.STORY 子集 / state.MEMORY.warmth / RENDERER_BOOT_ID", async () => {
    const src = read("body-report-model.js");
    assert.match(src, /s\.playingActionId/);
    assert.match(src, /s\.MEMORY && s\.MEMORY\.warmth/);
    assert.match(src, /s\.RENDERER_BOOT_ID/);
    assert.match(src, /s\.stateStart/);
    // 1KB 常量与签名去重
    assert.match(src, /MAX_REPORT_BYTES = 1024/);
    assert.match(src, /perceptSignature/);
  });

  it("loop 每帧 stepBodyReport；index 安装上报器；preload/ipc 走 pet:percept", () => {
    assert.match(read("loop.js"), /stepBodyReport\(now\)/);
    assert.match(read("index.js"), /installBodyReporter\(\)/);
    const preload = fs.readFileSync(path.join(__dirname, "../../src/preload.js"), "utf8");
    assert.match(preload, /reportPercept: \(payload\) => ipcRenderer\.send\("pet:percept", payload\)/);
    const ipc = fs.readFileSync(path.join(__dirname, "../../src/ipc/index.js"), "utf8");
    assert.match(ipc, /ipcMain\.on\("pet:percept", \(e, payload\) => \{/);
    assert.match(ipc, /if \(!petSender\(e\) \|\| !deps\.bodyPercept\) return;/);
    assert.match(ipc, /deps\.bodyPercept\.ingest\(payload\)/);
    assert.match(ipc, /deps\.bodyPercept\.reset\(payload && payload\.bootId\)/);
  });
});
