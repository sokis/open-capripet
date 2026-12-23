"use strict";
// B0.1 注入闭环：主聊天（含 route=chat）与 routine 都带 sections.body；petControl.query() 带 body。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createBodyPercept } = require("../../src/body/percept.js");
const { createAiHost } = require("../../src/ai/host.js");
const { createHarness } = require("../../src/companion/harness.js");
const { createAgentHost } = require("../../src/agent/host.js");
const { createChatSession } = require("../../src/chat/session.js");

function makeDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `body-${tag}-`));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model: "test-model", baseUrl: "http://127.0.0.1:11434",
  }), "utf8");
  return dir;
}

const REPORT = {
  v: 1, bootId: "boot-body-1", state: "idle", stateForMs: 2400, action: { id: "surf", label: "冲浪" },
  drives: { boredom: 0.21, patience: 0.92, withdrawn: false, annoyed: false, refused: 0 },
  warmth: 0.34, story: null,
};

function makeAssistant() {
  return {
    brief: () => ({
      scene: "work", sceneLabel: "工作", sceneReason: "多线索切换", sceneConfidence: 0.71, manual: false,
      emotion: { key: "calm", label: "平静", valence: 0.2, arousal: 0.3, source: "baseline" },
      mood: { manual: null, source: "baseline" },
      weather: { desc: "晴", temp: 23, rain: false, snow: false },
      attention: { quietUntil: 0 },
      pending: [{ id: "c1", title: "私密待办-USER-TEXT" }],
    }),
    listEvents: () => [{ enabled: true }], listNotes: () => [{ id: "n1" }, { id: "n2" }], listCards: () => [],
  };
}

function makePack() {
  return {
    extensionList: () => [{ id: "companion-dlc", name: "日常·陪伴", enabled: true }],
    storyLibrary: () => [{ key: "pack:capricorn:main", title: "星海漫游", total: 4, available: true, progress: null }],
    actions: () => [{ id: "surf", label: "冲浪", states: ["idle"] }],
    config: { animations: { idle: {} } },
    info: () => ({
      packId: "capricorn", packName: "小羯", skinId: "default", language: "zh",
      manualEnv: null, disabledEnvs: [],
      envs: [{ id: "focus", name: "专注", active: true }, { id: "night", name: "深夜", active: false }],
      activeEnvIds: ["focus"],
    }),
  };
}

function makeMemory() {
  return { threads: () => [{ id: "t1", status: "open" }], dueThreads: () => [] };
}

function makeBody(over = {}) {
  const body = createBodyPercept({
    now: () => Date.now(), getAssistant: () => null, getPackHost: () => null, getMemory: () => null,
    getSettings: () => ({ quiet: true, tempoPreset: "lively" }),
    getPluginManager: () => ({ listTasks: () => [{ id: "t1", pluginId: "focus-timer", status: "open" }, { id: "t2", pluginId: "pack:host", status: "open" }] }),
    ...over,
  });
  assert.equal(body.ingest(REPORT), true);
  return body;
}

/** 假 provider：捕获本轮真正带上的 sections（prepareRequest 之后的 leading system）。 */
function fakeAgentFactory(record) {
  record.creations = [];
  return (opts) => {
    record.opts = opts;
    record.creations.push(opts);
    const state = { messages: Array.isArray(opts.messages) ? [...opts.messages] : [] };
    return {
      agent: {
        state,
        subscribe: () => () => {},
        prompt: async (text) => {
          const next = [...state.messages, { role: "user", content: [{ type: "text", text }], timestamp: Date.now() }];
          if (typeof opts.prepareRequest === "function") {
            const out = await opts.prepareRequest({ context: { messages: next } });
            const sys = out.context.messages.find((m) => m && m.role === "system");
            record.sections = (sys && sys.sections) || {};
          }
          state.messages.push({ role: "user", content: [{ type: "text", text }] });
          state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "好" }], timestamp: Date.now() });
        },
        abort: () => {},
      },
    };
  };
}

function assertBody(sections, label) {
  assert.ok(sections && typeof sections.body === "string", `${label} 缺 sections.body`);
  for (const needle of ["【身体】idle 2.4s", "动作 冲浪", "无聊 0.21", "耐心 0.92", "亲近 0.34", "情绪 平静", "场景 工作", "天气 晴 23°", "偏好 安静 开 · 节奏 lively · 自动场景 开 · 前台感知 开 · 通知 开", "DLC 已启用 1", "宠物包 小羯（皮肤 default · 语言 zh）", "情境 专注", "待办 1", "提醒 1", "随手记 2", "插件任务 1", "后续 1（到期 0）"]) {
    assert.ok(sections.body.includes(needle), `${label} body 缺「${needle}」: ${sections.body}`);
  }
  assert.equal(sections.body.includes("私密待办"), false, "body 不得含用户原文");
  assert.ok(Buffer.byteLength(sections.body, "utf8") <= 1024);
}

test("主聊天（harness route=chat）：假 provider 捕获的 sections 仍有 body + route 文案", async () => {
  const dir = makeDir("chat");
  const record = {};
  const body = makeBody({ getAssistant: () => makeAssistant(), getPackHost: () => makePack(), getMemory: () => makeMemory() });
  const host = createAiHost({
    userData: dir, log: () => {}, emit: () => {}, petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} },
    createAgent: fakeAgentFactory(record), harness: createHarness({ now: () => Date.now() }), bodyPercept: body, getMemory: () => null,
  });
  const r = await host.agent({ text: "你好", system: "稳定人设" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(record.creations.length, 1);
  assert.equal(/没有可调用的工具|只聊天/.test(String(record.sections.route || "")), false, "B0.2 起 chat 不再宣称没有工具");
  assert.match(String(record.sections.route || ""), /capability_search/, "chat 档明示 CORE 里有 capability_search");
  assertBody(record.sections, "chat");
  assert.match(record.sections.body, /剧情 无/);
  // body 不进稳定 system（sections 是动态层）
  assert.equal(record.opts.systemPrompt.includes("【身体】"), false);
});

test("主聊天无 harness（旧路径）：sections.body 仍注入；reset 后不残留旧 body", async () => {
  const dir = makeDir("chat-plain");
  const record = {};
  const body = makeBody();
  const host = createAiHost({
    userData: dir, log: () => {}, emit: () => {}, petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} },
    createAgent: fakeAgentFactory(record), bodyPercept: body, getMemory: () => null,
  });
  const r = await host.agent({ text: "你好", system: "稳定人设", sections: { memory: "记住青柠", body: "旧身体-不应保留" } });
  assert.equal(r.ok, true);
  assert.match(record.sections.memory, /记住青柠/);
  assert.ok(record.sections.body.startsWith("【身体】idle"));
  assert.equal(record.sections.body.includes("旧身体"), false);
  // 换一代 renderer：旧快照作废 → 下一轮不再带 body（也不保留上一轮/插件传的旧 body）
  body.reset("boot-body-2");
  const r2 = await host.agent({ text: "再聊一句", system: "稳定人设", sections: { body: "旧身体-不应保留" } });
  assert.equal(r2.ok, true);
  assert.equal(record.sections.body, undefined);
});

test("routine（chat/session）：runAdHoc 的假 provider 捕获到 sections.body", async () => {
  const dir = makeDir("routine");
  const record = {};
  const body = makeBody({ getAssistant: () => makeAssistant(), getPackHost: () => makePack(), getMemory: () => makeMemory() });
  const cs = createChatSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} },
    chatBeat: () => {}, safeStorage: null, keychain: null, BrowserWindow: function () {}, path,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }) },
    globalShortcut: { register: () => {}, unregisterAll: () => {} }, isQuitting: () => false,
    pushPanel: () => {}, panelVisible: () => false, broadcast: () => {}, pushPet: () => {}, observeChat: () => {},
    getMemory: () => null, getWorklog: () => null, getAssistant: () => null, openExternal: () => {},
    showPanel: () => {}, showPanelIntent: () => {}, bubbleActions: null, isAiEnabled: () => true,
    bodyPercept: body, createAgent: fakeAgentFactory(record),
  });
  const routines = cs.chatHost.bot.routines;
  try {
    const r = routines.runAdHoc({ name: "晨间汇总", prompt: "汇总今天的待办" });
    assert.equal(r.ok, true, JSON.stringify(r));
    let job = null;
    for (let i = 0; i < 200; i += 1) {
      await new Promise((res) => setTimeout(res, 20));
      job = routines.snapshot().jobs.find((x) => x.id === r.job.id) || null;
      if (job && ["done", "failed", "cancelled"].includes(job.status)) break;
    }
    assert.equal(job && job.status, "done", `routine job 未完成：${JSON.stringify(job)}`);
    assert.equal(record.creations.length, 1, "例程应走注入的假 provider");
    assert.match(String(record.sections.routine || ""), /例程/);
    assertBody(record.sections, "routine");
  } finally { routines.stop(); }
});

test("petControl.query() 自动带出 body（digest + detail，无 internal）；pet_query 工具结果也带上", async () => {
  const dir = makeDir("query");
  let body = null;
  const assistant = makeAssistant();
  const pack = makePack();
  const host = createAgentHost({
    app: { getPath: () => dir },
    screen: {
      getCursorScreenPoint: () => ({ x: 10, y: 20 }),
      getDisplayMatching: () => ({ id: 7, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 880 } }),
    },
    log: () => {}, emit: () => {},
    getWin: () => null, getPetRect: () => ({ x: 100, y: 200, width: 160, height: 160 }),
    getState: () => "idle",
    getContext: () => ({ states: ["idle", "walk"], actions: [{ id: "surf", label: "冲浪", states: ["idle"] }] }),
    say: () => {}, interact: () => {},
    getBody: () => body,
  });
  body = createBodyPercept({ now: () => Date.now(), getDrive: () => host.petDrive, getAssistant: () => assistant, getPackHost: () => pack, getMemory: () => makeMemory() });
  assert.equal(body.ingest(REPORT), true);
  const q = host.petControl.query();
  assert.equal(q.state, "idle");
  assert.ok(q.body && typeof q.body === "object", "petControl.query() 必须有 body");
  assert.equal(q.body.state, "idle");
  assert.equal(q.body.warmth, 0.34);
  assert.equal(q.body.emotion.label, "平静");
  assert.equal(q.body.scene.label, "工作");
  assert.deepEqual(q.body.states, ["idle", "walk"]);
  assert.deepEqual(q.body.actions, [{ id: "surf", label: "冲浪", states: ["idle"] }]);
  assert.ok(Array.isArray(q.body.extensions.enabled) && q.body.extensions.enabled.length === 1);
  assert.equal(q.body.threads.open, 1);
  assert.deepEqual(q.body.pack, { id: "capricorn", name: "小羯", skin: "default", language: "zh" });
  assert.deepEqual(q.body.env, { active: [{ id: "focus", name: "专注" }], manual: null, disabled: [] });
  for (const k of ["at", "ageMs", "bootId", "v", "capabilityFingerprint"]) assert.equal(k in q.body, false, `pet_query.body 不应带 internal ${k}`);
  assert.equal(JSON.stringify(q).includes("私密待办"), false);
});

test("main.js 装配：bodyPercept 由 getter 延迟取 assistant/packHost，并注入 ipc/agentHost/chatSession", () => {
  const main = fs.readFileSync(path.join(__dirname, "../../src/main.js"), "utf8");
  assert.match(main, /const \{ createBodyPercept \} = require\("\.\/body\/percept\.js"\)/);
  assert.match(main, /bodyPercept = createBodyPercept\(\{/);
  assert.match(main, /getDrive: \(\) => \(agentHost \? agentHost\.petDrive : null\)/);
  assert.match(main, /getAssistant: \(\) => assistant/);
  assert.match(main, /getPackHost: \(\) => packHost/);
  assert.match(main, /getMemory: \(\) => \(catalogRuntime\.featureOn\("pet\.memory"\) && assistant \? assistant\.memory : null\)/);
  assert.match(main, /getSettings: \(\) => settings/, "B1：percept 接线主 settings");
  assert.match(main, /getPluginManager: \(\) => pluginManager/, "B1：percept 接线 pluginManager");
  assert.match(main, /chatBeat, bodyPercept,/);
  assert.match(main, /getBody: \(\) => bodyPercept/);
  assert.match(main, /petControl: agentHost\.petControl, chatBeat, bodyPercept,/);
  // 创建顺序：bodyPercept 在 registerIpc 之前、在 agentHost / createChatSession 之前；assistant 仍后创建（getter）
  const iBody = main.indexOf("bodyPercept = createBodyPercept(");
  const iIpc = main.indexOf("registerIpc({");
  const iAgent = main.indexOf("agentHost = createAgentHost({");
  const iChat = main.indexOf("createChatSession({");
  assert.ok(iBody > 0 && iIpc > iBody && iAgent > iBody && iChat > iBody);
  const ipc = fs.readFileSync(path.join(__dirname, "../../src/ipc/index.js"), "utf8");
  assert.match(ipc, /ipcMain\.on\("pet:percept"/);
  assert.match(ipc, /deps\.bodyPercept\.reset\(payload && payload\.bootId\)/);
});

test("位置/窗口/屏幕以独立 place section 注入现场（不塞进 body digest，不改变字段分级）", async () => {
  const dir = makeDir("place");
  const record = {};
  const geometry = {
    pos: { x: 1560, y: 969 }, size: { w: 128, h: 128 },
    display: { id: 1, bounds: { x: 0, y: 0, width: 1728, height: 1117 }, workArea: { x: 0, y: 25, width: 1728, height: 1080 } },
    cursor: { x: 700, y: 500 },
  };
  const body = makeBody();
  const host = createAiHost({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ states: ["idle"], ...geometry, body: geometry }), command: () => ({ ok: true }), on: () => {} },
    createAgent: fakeAgentFactory(record), harness: createHarness({ now: () => Date.now() }),
    bodyPercept: body, getMemory: () => null,
  });
  const r = await host.agent({ text: "你现在在哪里？窗口多大？", system: "稳定人设" });
  assert.equal(r.ok, true, JSON.stringify(r));
  const place = String(record.sections.place || "");
  assert.match(place, /屏幕坐标 \(1560, 969\)/, "缺当前位置");
  assert.match(place, /我的窗口 128×128/, "缺宠物窗口大小");
  assert.match(place, /所在屏幕 1728×1117/, "缺所在屏幕尺寸");
  assert.match(place, /可用区域从 \(0, 25\) 起 1728×1080/, "缺屏幕可用区域");
  assert.match(place, /光标 \(700, 500\)/, "缺光标位置");
  // body digest 仍是原来的纯 digest，不因为 place 而膨胀或泄漏 detail 坐标。
  assert.ok(Buffer.byteLength(record.sections.body, "utf8") <= 1024);
  assert.equal(record.sections.body.includes("1560"), false);
  assert.equal(record.sections.body.includes("969"), false);
  assert.match(record.sections.route || "", /capability_search/, "route 文案仍在");
});
