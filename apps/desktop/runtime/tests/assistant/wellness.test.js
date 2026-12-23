"use strict";
// 健康节律：喝水 / 起身这类「跨场景」提醒不该被切窗口重置。
// 这里只测纯函数 evaluate，不启动 Electron；场景门槛、冷却、宠物动作都按契约断言。
const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluate } = require("../../src/assistant/reminders.js");
const { createAssistantHostApi } = require("../../src/assistant/host.js");
const defaults = require("../../src/assistant/defaults.json");

const NOW = new Date("2026-12-07T10:00:00+08:00");
const MS = NOW.getTime();
const EMO = { valence: 0.5, arousal: 0.9, confidence: 1, observations: 8 };
const SETTINGS = { enabled: true, reminders: true, quiet: false, quietHours: [] };

function cfgWith(rules) {
  return {
    settings: { enabled: true },
    scenes: {
      work: { quiet: 0 }, home: { quiet: 0 }, out: { quiet: 0 },
      leisure: { quiet: 1 }, social: { quiet: 1 }, rest: { quiet: 2 },
    },
    reminderRules: rules,
  };
}

const WATER = {
  id: "water", scene: ["work", "home"], afterMin: 60, cooldownMin: 90,
  priority: "normal", title: "喝水", body: "补两口", pet: "nod",
};

function run(over = {}) {
  return evaluate({
    now: NOW, cfg: cfgWith([WATER]), scene: "work", sceneSince: MS,
    emotionState: EMO, weather: null, sys: {}, settings: SETTINGS,
    fired: {}, notifications: [], sessionMin: 0,
    ...over,
  });
}

test("跨场景节律在会话时长不足时不触发", () => {
  const r = run({ sessionMin: 59 });
  assert.equal(r.candidates.length, 0);
});

test("跨场景节律到点触发，并带上宠物动作", () => {
  const r = run({ sessionMin: 61 });
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0].source, "water");
  assert.equal(r.candidates[0].pet, "nod");
});

test("切到另一个场景不重置计时（场景驻留很短也照常触发）", () => {
  const r = run({ scene: "home", sceneSince: MS - 1000, sessionMin: 120 });
  assert.equal(r.candidates.length, 1);
});

test("休息场景的安静级别压得住普通节律", () => {
  // 用 "*" 规则才走得到 gate：work/home 数组规则在 rest 场景直接不匹配。
  const any = { ...WATER, scene: "*" };
  const r = evaluate({
    now: NOW, cfg: cfgWith([any]), scene: "rest", sceneSince: MS,
    emotionState: EMO, weather: null, sys: {}, settings: SETTINGS,
    fired: {}, notifications: [], sessionMin: 120,
  });
  assert.equal(r.candidates.length, 0);
  assert.ok(r.suppressed.some((s) => s.key.includes("water") && s.reason === "scene-rest"));
});

test("总开关关闭时一条都不发", () => {
  const r = run({ sessionMin: 120, settings: { ...SETTINGS, reminders: false } });
  assert.equal(r.candidates.length, 0);
  assert.ok(r.suppressed.some((s) => s.reason === "reminders-off"));
});

test("冷却窗口内不重复触发", () => {
  const r = run({ sessionMin: 200, fired: { "rule:water": MS - 10 * 60000 } });
  assert.equal(r.candidates.length, 0);
});

test("重启后按上次提醒时间续算，不需要再等满一个间隔", () => {
  const r = run({ sessionMin: 2, fired: { "rule:water": MS - 100 * 60000 } });
  assert.equal(r.candidates.length, 1);
});

test("scene: \"*\" 在任何未安静场景都生效", () => {
  const any = { ...WATER, id: "any", scene: "*" };
  const r = evaluate({
    now: NOW, cfg: cfgWith([any]), scene: "out", sceneSince: MS,
    emotionState: EMO, weather: null, sys: {}, settings: SETTINGS,
    fired: {}, notifications: [], sessionMin: 61,
  });
  assert.equal(r.candidates.length, 1);
});

test("默认包真的带喝水与起身两条节律，且都声明了宠物动作", () => {
  const rules = defaults.reminderRules || [];
  const water = rules.find((r) => r.id === "wellness-water");
  const move = rules.find((r) => r.id === "wellness-move");
  assert.ok(water && move, "defaults.reminderRules 缺少 wellness-water / wellness-move");
  assert.deepEqual(water.scene, ["work", "home"]);
  assert.deepEqual(move.scene, ["work", "home"]);
  assert.equal(water.pet, "nod");
  assert.equal(move.pet, "rise");
  assert.ok(water.afterMin >= 30 && water.cooldownMin >= water.afterMin);
  assert.ok(move.afterMin >= 30 && move.cooldownMin >= move.afterMin);
});

test("提醒卡片声明了 pet 时，宿主向宠物窗口下发对应动作", () => {
  const { EventEmitter } = require("node:events");
  const path = require("node:path");
  const fs = require("node:fs");
  const os = require("node:os");
  const sent = [];
  let inst = null;
  class FakeAssistant extends EventEmitter {
    constructor() { super(); inst = this; }
    start() {}
    stop() {}
  }
  const api = createAssistantHostApi({
    gateLog() {}, path, fs, app: { getPath: () => path.join(os.tmpdir(), "xpet-wellness"), getName: () => "test" },
    shell: {}, showPanel() {}, getCfg: () => ({}), emitEvent() {}, settings: {},
    AssistantService: FakeAssistant, kernel: { capabilities: { get: () => null } }, runAssistantGate() {},
    win: { isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } },
  });
  api.startAssistant();
  assert.ok(inst, "startAssistant 应创建 AssistantService");
  inst.emit("card", { title: "起来动一动", priority: "normal", pet: "rise" });
  const cmd = sent.find(([ch]) => ch === "pet:cmd");
  assert.ok(cmd, "未下发 pet:cmd");
  assert.deepEqual(cmd[1], { type: "action", id: "rise", source: "assistant", instant: true, force: true });
  const toast = sent.find(([ch]) => ch === "assistant:toast");
  assert.ok(toast && toast[1].text === "起来动一动", "气泡仍要显示提醒标题");
});

test("AssistantService 的 tick 把启动时长喂给跨场景节律", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { AssistantService } = require("../../src/assistant/index.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-wellness-"));
  const a = path.join(dir, "assistant");
  fs.mkdirSync(a, { recursive: true });
  fs.writeFileSync(path.join(a, "settings.json"), JSON.stringify({
    version: 3,
    settings: { weather: false, frontmostApp: false, autoScene: false },
  }), "utf8");
  const at = new Date("2026-12-07T10:00:00+08:00");
  const svc = new AssistantService({
    userDataDir: dir,
    ctx: { log() {}, selfApp: ["test"] },
    now: () => at,
    fetchImpl: async () => ({}),
  });
  svc.startedAt = at.getTime() - 61 * 60000;   // 模拟已经连续跑了 61 分钟
  svc.tick();
  const water = svc.items.find((x) => x.source === "wellness-water");
  const move = svc.items.find((x) => x.source === "wellness-move");
  assert.ok(water, "61 分钟后应产生喝水提醒");
  assert.ok(move, "61 分钟后应产生起身提醒");
  assert.equal(water.pet, "nod");
  assert.equal(move.pet, "rise");
});
