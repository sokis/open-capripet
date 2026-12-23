"use strict";
// B1 第三波：14 个收尾工具执行闭包（assistant_rule_list/update、voice_*、inbound_status、
// location_get/set、card_action、ai_status、pet_pack_info/switch、pet_env_info/set）。
// 真实 AssistantService + 真实 rules manager + 真实 voice（持久化用例）/ 轻量 fake voice、aiHost；
// 宠物包 / 情境走真实 bodyActuator + 轻量 fake packHost。真 TTS 一律 fake（不真的 say）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AssistantService } = require("../../src/assistant/index.js");
const rulesMod = require("../../src/assistant/rules.js");
const { createBotRuntime } = require("../../src/bot/tools.js");
const { createTailToolDefs, TAIL_TOOL_NAMES } = require("../../src/bot/tail-tools.js");
const { createBodyActuator } = require("../../src/body/actuator.js");
const { createVoice } = require("../../src/voice/index.js");

const NOW = new Date("2026-12-21T10:00:00+08:00");

const HIGH = ["assistant_rule_update", "voice_auto_read", "location_set", "pet_pack_switch", "pet_env_set"];
const LOW = ["assistant_rule_list", "voice_status", "inbound_status", "location_get", "card_action", "ai_status", "pet_pack_info", "pet_env_info"];

// ---------- fake：语音 / AI 状态 / 宠物包宿主 ----------

function makeVoice(opts = {}) {
  const calls = [];
  const v = {
    calls, _autoRead: opts.autoRead === true,
    async status() {
      if (opts.statusThrows) throw new Error("voice status boom");
      return {
        ok: true, tts: true, whisper: opts.whisper !== false, autoRead: v._autoRead,
        whisperBin: "/secret/bin/whisper", modelPath: "/secret/model.bin",
      };
    },
    speak(text) {
      calls.push(["speak", text]);
      if (opts.speakThrows) throw new Error("tts boom");
      if (opts.speakFail) return { ok: false, error: "E_VOICE_TTS" };
      return undefined; // gate 里的 stub 也返回 undefined：按成功
    },
    setAutoRead(enabled) {
      calls.push(["setAutoRead", enabled]);
      if (opts.setAutoReadThrows) throw new Error("config boom");
      if (opts.setAutoReadFail) return { ok: false, error: "E_VOICE_CONFIG" };
      v._autoRead = enabled === true;
      return { ok: true, autoRead: v._autoRead };
    },
    autoRead() { return v._autoRead === true; },
  };
  return v;
}

function makeAiHost(opts = {}) {
  const calls = [];
  return {
    calls,
    async status() {
      calls.push(["status"]);
      if (opts.throws) throw new Error("ai status boom");
      return {
        ok: true, provider: "deepseek", label: "DeepSeek", kind: "cloud", cloud: true,
        model: "deepseek-chat", hasKey: true, keyHint: "sk-…1234", baseUrl: "https://api.secret.example",
        consent: true, configured: true, online: true, error: "", session: 3, ollama: false,
        requestedThinkingLevel: "high", thinkingLevel: "high", runTimeoutMs: 120000, agent: false,
        capabilities: { tools: true, images: false, thinking: true, contextWindow: 128000, input: ["text"] },
        apiKey: "sk-secret", ...(opts.extra || {}),
      };
    },
  };
}

function makePackHost(opts = {}) {
  const calls = [];
  const state = {
    packId: "capricorn", packName: "小羯", skinId: null, language: "zh",
    packMode: "pinned", skinMode: "auto", activePack: "capricorn", activeSkin: null,
    manualEnv: null, disabledEnvs: [],
  };
  const packs = [
    { id: "capricorn", name: "小羯", version: "1.0.0", builtin: true },
    { id: "test-pixel", name: "像素", version: "0.1.0", builtin: true },
  ];
  const skins = [{ id: "alt", name: "备用皮肤" }];
  const envs = [
    { id: "work-focus", name: "专注", priority: 10, overrideKeys: ["mul"] },
    { id: "night", name: "深夜", priority: 5, overrideKeys: ["mul", "dim"] },
  ];
  for (let i = 0; i < (opts.extraEnvs || 0); i++) envs.push({ id: `x${i}`, name: `X${i}`, priority: 1, overrideKeys: ["mul"] });
  const activeIds = () => {
    if (state.manualEnv) return state.disabledEnvs.includes(state.manualEnv) ? [] : [state.manualEnv];
    return ["work-focus"].filter((id) => !state.disabledEnvs.includes(id));
  };
  const host = {
    state, calls, packs, skins, envs,
    info() {
      if (opts.infoThrows) throw new Error("info blew up");
      const active = new Set(activeIds());
      return {
        packId: state.packId, packName: state.packName, skinId: state.skinId, language: state.language,
        packMode: state.packMode, skinMode: state.skinMode, activePack: state.activePack, activeSkin: state.activeSkin,
        manualEnv: state.manualEnv, disabledEnvs: state.disabledEnvs.slice(),
        packs: packs.map((p) => ({ ...p, active: p.id === state.packId })),
        skins: skins.map((s) => ({ ...s, active: s.id === state.skinId })),
        envs: envs.map((e) => ({ ...e, manual: state.manualEnv === e.id, active: active.has(e.id), disabled: state.disabledEnvs.includes(e.id) })),
        languages: ["zh", "en"],
        identity: { name: "should-not-leak" }, targets: { pack: state.packId, secret: "targets-should-not-leak" },
      };
    },
    async switchTo(target) {
      calls.push(["switchTo", { ...target }]);
      if (opts.switchThrows) throw new Error("renderer boom");
      if (opts.switchFail) return { ok: false, error: "renderer-timeout" };
      if (target.pack !== undefined) {
        const pack = packs.find((p) => p.id === target.pack);
        state.packId = target.pack;
        state.packName = pack ? pack.name : target.pack;
      }
      if (target.skin !== undefined) state.skinId = target.skin;
      return { ok: true };
    },
    setLanguage(code) {
      calls.push(["setLanguage", code]);
      if (opts.langFail) return { ok: false, error: "该包不支持这个语言" };
      state.language = code;
      return { ok: true };
    },
    async patchState(patch) {
      calls.push(["patchState", { ...patch }]);
      Object.assign(state, patch);
    },
    async setManualEnv(id) {
      calls.push(["setManualEnv", id]);
      if (opts.manualThrows) throw new Error("manual boom");
      if (opts.manualFail) return { ok: false, error: "manual fail" };
      state.manualEnv = id == null ? null : id;
      return undefined;
    },
    async setDisabledEnvs(ids) {
      calls.push(["setDisabledEnvs", Array.isArray(ids) ? ids.slice() : ids]);
      if (opts.disabledThrows) throw new Error("disabled boom");
      if (opts.disabledFail) return false;
      state.disabledEnvs = Array.isArray(ids) ? ids.slice() : [];
      return undefined;
    },
  };
  return host;
}

// ---------- setup / helpers ----------

function setup(opts = {}) {
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), "bot-tail-"));
  const assistant = opts.assistant !== undefined ? opts.assistant
    : new AssistantService({ userDataDir: dir, ctx: { log: () => {}, selfApp: ["test"] }, now: () => new Date(NOW) });
  if (assistant && assistant.settings) assistant.settings.weather = false; // 防 setLocation 触发真实天气请求
  if (assistant && opts.withRules !== false && !assistant.rules) {
    assistant.rules = rulesMod.createRules({ userDataDir: dir, log: () => {} });
    assistant.userRules = assistant.rules.list();
  }
  const voice = opts.voice !== undefined ? opts.voice : makeVoice();
  const aiHost = opts.aiHost !== undefined ? opts.aiHost : makeAiHost();
  const host = opts.host !== undefined ? opts.host : makePackHost();
  const actuator = opts.actuator !== undefined ? opts.actuator
    : (host === null ? null : createBodyActuator({ findAction: () => null, sendAction: () => true, getPackHost: () => host, timeoutMs: 20, log: () => {} }));
  const runtime = createBotRuntime({
    userData: dir, approvals: null, log: () => {},
    getAssistant: assistant === null ? undefined : () => assistant,
    getVoice: voice === null ? undefined : () => voice,
    getAiHost: aiHost === null ? undefined : () => aiHost,
    bodyActuator: actuator === null ? undefined : actuator,
  });
  const def = (name) => runtime.defs.find((d) => d.name === name);
  const run = (name, args) => def(name).run(args);
  return { dir, assistant, voice, aiHost, host, actuator, runtime, def, run };
}

const E = (code) => (e) => { assert.equal(e && e.code, code, `期望 ${code}，实际 ${e && e.code}（${e && e.message}）`); return true; };
const rejectsWith = (promise, code) => assert.rejects(promise, E(code));

function seedRule(assistant, overrides = {}) {
  const r = assistant.rules.add({
    title: "喝水", body: "该喝水了", everyMin: 60, days: [1, 3], scene: "work",
    priority: "normal", actions: ["done", "snooze"], pet: "小羯", ...overrides,
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assistant.userRules = assistant.rules.list();
  return r.rule;
}

function seedCard(assistant, id, extra = {}) {
  const raw = { id, kind: "task", title: `卡片 ${id}`, body: "b", actions: ["done", "snooze", "dismiss"], ...extra };
  assert.equal(assistant.push(raw, "internal"), true, `seed ${id}`);
  return assistant.items.find((x) => x.id === id);
}

// ---------- 注册面 ----------

test("B1 第三波注册面：14 个收尾工具都在 defs（总数 60）；风险 / policy / canSession 与契约一致", () => {
  const { runtime } = setup();
  assert.equal(runtime.defs.length, 60);
  assert.equal(new Set(runtime.defs.map((d) => d.name)).size, 60);
  const found = runtime.defs.filter((d) => TAIL_TOOL_NAMES.includes(d.name));
  assert.deepEqual(found.map((d) => d.name).sort(), [...TAIL_TOOL_NAMES].sort());
  for (const name of HIGH) {
    const d = runtime.describe(name, {});
    assert.equal(d.risk, "high", name);
    assert.equal(d.policy, "ask", name);
    assert.equal(d.canSession, false, `${name} 不可本会话允许`);
  }
  for (const name of LOW) {
    const d = runtime.describe(name, {});
    assert.equal(d.risk, "low", name);
    assert.equal(d.policy, "allow", name);
  }
  const mid = runtime.describe("voice_speak", {});
  assert.equal(mid.risk, "medium");
  assert.equal(mid.policy, "ask");
  assert.equal(mid.canSession, true, "voice_speak 可本会话允许");
});

test("createTailToolDefs 直接调用也返回 14 个 {name, run}（不依赖 tool-contracts 包装）", () => {
  const defs = createTailToolDefs({
    getAssistant: () => null, getVoice: () => null, getAiHost: () => null, bodyActuator: null, log: () => {},
  });
  assert.deepEqual(defs.map((d) => d.name), [...TAIL_TOOL_NAMES]);
  for (const d of defs) assert.equal(typeof d.run, "function", d.name);
});

// ---------- assistant_rule_list ----------

test("assistant_rule_list：空用户规则仍成功 → rules:[] + 6 条默认规则摘要；不暴露文件路径/内部对象", async () => {
  const { run, dir } = setup();
  const r = await run("assistant_rule_list", {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.rules, []);
  assert.equal(r.defaults.length, 6);
  for (const d of r.defaults) {
    assert.deepEqual(Object.keys(d).sort(), ["afterMin", "at", "body", "id", "title"]);
    assert.equal(typeof d.id, "string");
    assert.equal(typeof d.title, "string");
    assert.equal(typeof d.body, "string");
  }
  const sleep = r.defaults.find((d) => d.id === "home-sleep");
  assert.equal(sleep.at, "22:30");
  assert.equal(sleep.afterMin, null);
  const move = r.defaults.find((d) => d.id === "wellness-move");
  assert.equal(move.at, null);
  assert.equal(move.afterMin, 50);
  assert.equal(typeof r.notice, "string");
  const text = JSON.stringify(r);
  for (const leak of ["rules.json", dir, "assistant/rules", "file"]) assert.equal(text.includes(leak), false, `不得泄漏 ${leak}`);
  assert.equal("file" in r, false);
});

test("assistant.rules 功能关闭时 rule 工具拒绝（E_RULE_UNAVAILABLE）；allowedTools:null 也不能绕过功能开关", async () => {
  const { run, assistant } = setup();
  assistant.featureEnabled = () => false;
  await rejectsWith(run("assistant_rule_list", {}), "E_RULE_UNAVAILABLE");
  await rejectsWith(run("assistant_rule_update", { id: "whatever", title: "不应写入" }), "E_RULE_UNAVAILABLE");
});

test("assistant_rule_list：用户规则按白名单字段返回（id/title/body/at/everyMin/days/scene/priority/actions/pet/createdAt）", async () => {
  const { run, assistant } = setup();
  const rule = seedRule(assistant);
  const r = await run("assistant_rule_list", {});
  assert.equal(r.rules.length, 1);
  assert.deepEqual(Object.keys(r.rules[0]), ["id", "title", "body", "at", "everyMin", "days", "scene", "priority", "actions", "pet", "createdAt"]);
  assert.equal(r.rules[0].id, rule.id);
  assert.equal(r.rules[0].title, "喝水");
  assert.equal(r.rules[0].everyMin, 60);
  assert.equal(r.rules[0].at, null);
  assert.deepEqual(r.rules[0].days, [1, 3]);
  assert.equal(r.rules[0].createdAt, rule.createdAt);
  assert.equal(r.rules[0].file, undefined);
});

test("assistant_rule_list：缺 assistant / 无 rules 管理器 / list 抛错 → E_RULE_UNAVAILABLE", async () => {
  await rejectsWith(setup({ assistant: null }).run("assistant_rule_list", {}), "E_RULE_UNAVAILABLE");
  await rejectsWith(setup({ assistant: {}, withRules: false }).run("assistant_rule_list", {}), "E_RULE_UNAVAILABLE");
  const broken = { rules: { list: () => { throw new Error("disk boom"); } }, cfg: {} };
  await rejectsWith(setup({ assistant: broken, withRules: false }).run("assistant_rule_list", {}), "E_RULE_UNAVAILABLE");
});

// ---------- assistant_rule_update ----------

test("assistant_rule_update：改 title/body/days/scene/priority/actions/pet → 字段生效、changed 顺序固定、id/createdAt 保留、userRules 同步、落盘", async () => {
  const { run, assistant, dir } = setup();
  const rule = seedRule(assistant);
  const r = await run("assistant_rule_update", {
    id: rule.id, title: "多喝水", body: "新说明", days: [6, 1, 6, 0], scene: "home",
    priority: "high", actions: ["done", "dismiss", "dismiss"], pet: "小羯同学",
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.rule.id, rule.id);
  assert.equal(r.rule.createdAt, rule.createdAt);
  assert.equal(r.rule.title, "多喝水");
  assert.equal(r.rule.body, "新说明");
  assert.deepEqual(r.rule.days, [0, 1, 6]);
  assert.equal(r.rule.scene, "home");
  assert.equal(r.rule.priority, "high");
  assert.deepEqual(r.rule.actions, ["done", "dismiss"]);
  assert.equal(r.rule.pet, "小羯同学");
  assert.equal(r.rule.everyMin, 60, "没给 at/every_min 就保留原触发");
  assert.equal(r.rule.at, null);
  assert.deepEqual(r.changed, ["title", "body", "days", "scene", "priority", "actions", "pet"]);
  assert.match(r.notice, /多喝水/);
  assert.deepEqual(assistant.userRules, assistant.rules.list(), "成功后 assistant.userRules 同步");
  assert.equal(assistant.userRules[0].title, "多喝水");
  // 真实写盘：新实例读回
  const persisted = rulesMod.createRules({ userDataDir: dir }).list().find((x) => x.id === rule.id);
  assert.equal(persisted.title, "多喝水");
  assert.deepEqual(persisted.days, [0, 1, 6]);
});

test("assistant_rule_update：title-only → changed 严格 ['title']", async () => {
  const { run, assistant } = setup();
  const rule = seedRule(assistant);
  const r = await run("assistant_rule_update", { id: rule.id, title: "只改标题" });
  assert.equal(r.ok, true);
  assert.equal(r.rule.title, "只改标题");
  assert.deepEqual(r.changed, ["title"]);
  assert.equal(r.rule.everyMin, 60);
});

test("assistant_rule_update：at↔every_min 自动互斥 —— 只给 at 清 everyMin；只给 every_min 清 at；changed 同时含 at 与 everyMin", async () => {
  const { run, assistant } = setup();
  const rule = seedRule(assistant); // everyMin 60
  const toAt = await run("assistant_rule_update", { id: rule.id, at: "08:30" });
  assert.equal(toAt.ok, true, JSON.stringify(toAt));
  assert.equal(toAt.rule.at, "08:30");
  assert.equal(toAt.rule.everyMin, null);
  assert.deepEqual(toAt.changed, ["at", "everyMin"]);
  assert.equal(assistant.rules.list()[0].at, "08:30");
  assert.equal(assistant.rules.list()[0].everyMin, null);

  const toEvery = await run("assistant_rule_update", { id: rule.id, every_min: 30 });
  assert.equal(toEvery.ok, true, JSON.stringify(toEvery));
  assert.equal(toEvery.rule.at, null);
  assert.equal(toEvery.rule.everyMin, 30);
  assert.deepEqual(toEvery.changed, ["at", "everyMin"]);
  assert.equal(assistant.rules.list()[0].everyMin, 30);
  // 再改回 at：合法 24h 时间（"9:05" 也接受）
  const again = await run("assistant_rule_update", { id: rule.id, at: "9:05" });
  assert.equal(again.ok, true);
  assert.equal(again.rule.at, "9:05");
  assert.equal(again.rule.everyMin, null);
});

test("assistant_rule_update：非法参数全部 E_ARGS 且不改规则/不改 userRules（两触发同给、未知 key、空 patch、字段越界）", async () => {
  const { run, assistant } = setup();
  const rule = seedRule(assistant);
  const snapshot = JSON.stringify(assistant.rules.list());
  const userSnapshot = JSON.stringify(assistant.userRules);
  const bads = [
    { id: rule.id, at: "08:00", every_min: 30 },          // 二选一同给
    { id: rule.id, foo: 1 },                              // 未知 key
    { id: rule.id },                                      // 至少一项
    { title: "无 id" },                                   // id 必填
    { id: "", title: "空 id" },
    { id: rule.id, title: "" },                           // title 1–40
    { id: rule.id, title: "   " },
    { id: rule.id, title: "长".repeat(41) },
    { id: rule.id, title: 5 },
    { id: rule.id, body: "长".repeat(121) },
    { id: rule.id, body: 5 },
    { id: rule.id, days: [7] },
    { id: rule.id, days: [-1] },
    { id: rule.id, days: ["1"] },
    { id: rule.id, days: "mon" },
    { id: rule.id, scene: "moon" },
    { id: rule.id, priority: "urgent" },
    { id: rule.id, actions: ["done", "explode"] },
    { id: rule.id, actions: [] },
    { id: rule.id, actions: "done" },
    { id: rule.id, pet: "长".repeat(21) },
    { id: rule.id, pet: 5 },
    { id: rule.id, at: "25:00" },
    { id: rule.id, at: "abc" },
    { id: rule.id, at: 830 },
    { id: rule.id, every_min: 4 },
    { id: rule.id, every_min: 721 },
    { id: rule.id, every_min: 30.5 },
    { id: rule.id, every_min: "30" },
  ];
  for (const args of bads) {
    await rejectsWith(run("assistant_rule_update", args), "E_ARGS");
    assert.equal(JSON.stringify(assistant.rules.list()), snapshot, `E_ARGS 不应改规则：${JSON.stringify(args)}`);
    assert.equal(JSON.stringify(assistant.userRules), userSnapshot, `E_ARGS 不应改 userRules：${JSON.stringify(args)}`);
  }
  assert.equal(assistant.rules.list().length, 1);
});

test("assistant_rule_update：未知 id → E_RULE_NOT_FOUND；同名 → E_RULE_UPDATE（含「重复」/E_DUPLICATE）；失败不改规则", async () => {
  const { run, assistant } = setup();
  const rule = seedRule(assistant);
  const other = assistant.rules.add({ title: "下班", at: "18:00" });
  assert.equal(other.ok, true);
  assistant.userRules = assistant.rules.list();
  const snapshot = JSON.stringify(assistant.rules.list());
  const userSnapshot = JSON.stringify(assistant.userRules);

  await rejectsWith(run("assistant_rule_update", { id: "nope", title: "随便" }), "E_RULE_NOT_FOUND");

  await assert.rejects(run("assistant_rule_update", { id: rule.id, title: "下班" }), (e) => {
    assert.equal(e.code, "E_RULE_UPDATE");
    assert.match(e.message, /重复/);
    assert.match(e.message, /E_DUPLICATE/);
    return true;
  });
  assert.equal(JSON.stringify(assistant.rules.list()), snapshot, "同名失败不改规则");
  assert.equal(JSON.stringify(assistant.userRules), userSnapshot, "同名失败不改 userRules");

  // manager 失败映射 → E_RULE_UPDATE，不改规则
  const origUpdate = assistant.rules.update;
  assistant.rules.update = () => ({ ok: false, error: "save-failed" });
  await rejectsWith(run("assistant_rule_update", { id: rule.id, title: "临时" }), "E_RULE_UPDATE");
  assistant.rules.update = () => { throw new Error("disk boom"); };
  await rejectsWith(run("assistant_rule_update", { id: rule.id, title: "临时" }), "E_RULE_UPDATE");
  assistant.rules.update = () => ({ ok: false, error: "not-found" });
  await rejectsWith(run("assistant_rule_update", { id: rule.id, title: "临时" }), "E_RULE_NOT_FOUND");
  assistant.rules.update = origUpdate;
  assert.equal(JSON.stringify(assistant.rules.list()), snapshot);
});

test("assistant_rule_update：没有 rules.update 方法 → E_RULE_UNAVAILABLE；且不触达 update", async () => {
  const assistant = { rules: { list: () => [] }, cfg: { reminderRules: [] } };
  await rejectsWith(setup({ assistant, withRules: false }).run("assistant_rule_update", { id: "u1", title: "x" }), "E_RULE_UNAVAILABLE");
  await rejectsWith(setup({ assistant: null }).run("assistant_rule_update", { id: "u1", title: "x" }), "E_RULE_UNAVAILABLE");
});

// ---------- voice_status / voice_speak / voice_auto_read ----------

test("voice_status：只回 {ok, tts:true, whisper, autoRead, notice}；不泄漏 whisperBin / modelPath 等路径", async () => {
  const { run } = setup();
  const r = await run("voice_status", {});
  assert.equal(r.ok, true);
  assert.equal(r.tts, true);
  assert.equal(r.whisper, true);
  assert.equal(r.autoRead, false);
  assert.deepEqual(Object.keys(r).sort(), ["autoRead", "notice", "ok", "tts", "whisper"]);
  const text = JSON.stringify(r);
  for (const leak of ["whisperBin", "modelPath", "/secret", "whisper/model.bin"]) assert.equal(text.includes(leak), false, `不得泄漏 ${leak}`);

  const noWhisper = await setup({ voice: makeVoice({ whisper: false }) }).run("voice_status", {});
  assert.equal(noWhisper.whisper, false);
  assert.equal(noWhisper.tts, true);
  const autoOn = await setup({ voice: makeVoice({ autoRead: true }) }).run("voice_status", {});
  assert.equal(autoOn.autoRead, true);
});

test("voice_status：无 voice / 无 status / status 抛错 → E_VOICE_UNAVAILABLE", async () => {
  await rejectsWith(setup({ voice: null }).run("voice_status", {}), "E_VOICE_UNAVAILABLE");
  await rejectsWith(setup({ voice: {} }).run("voice_status", {}), "E_VOICE_UNAVAILABLE");
  await rejectsWith(setup({ voice: makeVoice({ statusThrows: true }) }).run("voice_status", {}), "E_VOICE_UNAVAILABLE");
});

test("voice_speak：trim 后交给 voice.speak；返回 spoken/chars，不回显全文；空/全空白/超长 → 固定错误且不调 speak", async () => {
  const { run, voice } = setup();
  const r = await run("voice_speak", { text: "  你好呀  " });
  assert.equal(r.ok, true);
  assert.equal(r.spoken, true);
  assert.equal(r.chars, 3);
  assert.equal(typeof r.notice, "string");
  assert.equal("text" in r, false);
  assert.equal(JSON.stringify(r).includes("你好"), false, "不回显全文");
  assert.deepEqual(voice.calls, [["speak", "你好呀"]]);

  voice.calls.length = 0;
  assert.equal((await run("voice_speak", { text: "长".repeat(500) })).chars, 500);
  assert.equal(voice.calls.length, 1);

  voice.calls.length = 0;
  await rejectsWith(run("voice_speak", { text: "" }), "E_VOICE_EMPTY");
  await rejectsWith(run("voice_speak", {}), "E_VOICE_EMPTY");
  await rejectsWith(run("voice_speak", { text: null }), "E_VOICE_EMPTY");
  await rejectsWith(run("voice_speak", { text: "   " }), "E_ARGS");
  await rejectsWith(run("voice_speak", { text: "\n\t " }), "E_ARGS");
  await rejectsWith(run("voice_speak", { text: "长".repeat(501) }), "E_ARGS");
  await rejectsWith(run("voice_speak", { text: 123 }), "E_ARGS");
  assert.deepEqual(voice.calls, [], "非法输入不得真的 TTS");
});

test("voice_speak：speak 返回 ok:false 或抛错 → E_VOICE_TTS；无 voice → E_VOICE_UNAVAILABLE", async () => {
  await rejectsWith(setup({ voice: makeVoice({ speakFail: true }) }).run("voice_speak", { text: "你好" }), "E_VOICE_TTS");
  const thrower = setup({ voice: makeVoice({ speakThrows: true }) });
  await rejectsWith(thrower.run("voice_speak", { text: "你好" }), "E_VOICE_TTS");
  await rejectsWith(setup({ voice: null }).run("voice_speak", { text: "你好" }), "E_VOICE_UNAVAILABLE");
  await rejectsWith(setup({ voice: {} }).run("voice_speak", { text: "你好" }), "E_VOICE_UNAVAILABLE");
});

test("voice_auto_read：真实 voice.setAutoRead 落盘 agent/voice.json，voice.autoRead()/voice_status 同步；可关回", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-tail-voice-"));
  const realVoice = createVoice({ userData: dir, log: () => {} });
  const { run, assistant } = setup({ dir, voice: realVoice });
  assert.ok(assistant.rules, "同一 dir 的 rules 也可用");

  const on = await run("voice_auto_read", { enabled: true });
  assert.equal(on.ok, true, JSON.stringify(on));
  assert.equal(on.autoRead, true);
  assert.equal(realVoice.autoRead(), true, "写入后 voice.autoRead() 为 true");
  const file = path.join(dir, "agent", "voice.json");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).autoRead, true, "持久化到 agent/voice.json");
  assert.equal((await run("voice_status", {})).autoRead, true, "voice_status 读到新 autoRead");

  const off = await run("voice_auto_read", { enabled: false });
  assert.equal(off.ok, true);
  assert.equal(off.autoRead, false);
  assert.equal(realVoice.autoRead(), false);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).autoRead, false);
  assert.equal((await run("voice_status", {})).autoRead, false);
});

test("voice_auto_read：enabled 非布尔 → E_ARGS；setAutoRead 返回 ok:false / 抛错 → E_VOICE_CONFIG；无 voice → E_VOICE_UNAVAILABLE", async () => {
  const okVoice = makeVoice();
  for (const bad of [{}, { enabled: "true" }, { enabled: 1 }, { enabled: null }]) {
    await rejectsWith(setup({ voice: okVoice }).run("voice_auto_read", bad), "E_ARGS");
  }
  assert.deepEqual(okVoice.calls, [], "非法 enabled 不写配置");

  await rejectsWith(setup({ voice: makeVoice({ setAutoReadFail: true }) }).run("voice_auto_read", { enabled: true }), "E_VOICE_CONFIG");
  await rejectsWith(setup({ voice: makeVoice({ setAutoReadThrows: true }) }).run("voice_auto_read", { enabled: true }), "E_VOICE_CONFIG");
  await rejectsWith(setup({ voice: null }).run("voice_auto_read", { enabled: true }), "E_VOICE_UNAVAILABLE");
  await rejectsWith(setup({ voice: {} }).run("voice_auto_read", { enabled: true }), "E_VOICE_UNAVAILABLE");
});

// ---------- inbound_status ----------

test("inbound_status：只读白名单字段；token 只给配置布尔值、绝不回原文；不返回其它设置", async () => {
  const { run, assistant } = setup();
  const r = await run("inbound_status", {});
  assert.equal(r.ok, true);
  assert.equal(r.webhook, false);
  assert.equal(r.webhookPort, 8731);
  assert.equal(r.webhookTokenConfigured, false);
  assert.equal(r.mail, false);
  assert.equal(r.mailPollSec, 60);
  assert.equal(r.filedrop, true);
  assert.equal(r.notifications, true);
  assert.equal(r.maxCards, 6);
  assert.deepEqual(r.quietHours, [23, 7]);
  assert.deepEqual(Object.keys(r).sort(), [
    "filedrop", "mail", "mailPollSec", "maxCards", "notice", "notifications", "ok", "quietHours", "webhook", "webhookPort", "webhookTokenConfigured",
  ]);
  assert.equal("webhookToken" in r, false);
  assert.equal("minDwellMs" in r, false, "其它设置不回");

  assistant.settings.webhookToken = "tok-super-secret-123";
  assistant.settings.webhook = true;
  assistant.settings.mail = true;
  assistant.settings.notifications = false;
  assistant.settings.maxCards = 9;
  assistant.settings.quietHours = [22, 6];
  const r2 = await run("inbound_status", {});
  assert.equal(r2.webhook, true);
  assert.equal(r2.webhookTokenConfigured, true);
  assert.equal(r2.mail, true);
  assert.equal(r2.notifications, false);
  assert.equal(r2.maxCards, 9);
  assert.deepEqual(r2.quietHours, [22, 6]);
  assert.equal(JSON.stringify(r2).includes("tok-super-secret-123"), false, "绝不能返回 token 原文");
  assert.equal("webhookToken" in r2, false);
  assert.equal(JSON.stringify(r2).includes("super-secret"), false);
});

test("inbound_status：assistant.settings 缺失时回退 brief.settings；都没有 → E_INBOUND_UNAVAILABLE", async () => {
  const fake = { brief: () => ({ settings: { webhook: true, webhookPort: 9999, webhookToken: "secret-xyz" } }) };
  const r = await setup({ assistant: fake, withRules: false }).run("inbound_status", {});
  assert.equal(r.ok, true);
  assert.equal(r.webhook, true);
  assert.equal(r.webhookPort, 9999);
  assert.equal(r.webhookTokenConfigured, true);
  assert.equal(r.notifications, true);
  assert.equal(JSON.stringify(r).includes("secret-xyz"), false);

  await rejectsWith(setup({ assistant: null }).run("inbound_status", {}), "E_INBOUND_UNAVAILABLE");
  await rejectsWith(setup({ assistant: {}, withRules: false }).run("inbound_status", {}), "E_INBOUND_UNAVAILABLE");
});

// ---------- location_get / location_set ----------

test("location_get：读 assistant.brief().location（默认深圳），configured:true；无位置 → location:null/configured:false", async () => {
  const { run } = setup();
  const r = await run("location_get", {});
  assert.equal(r.ok, true);
  assert.equal(r.configured, true);
  assert.deepEqual(Object.keys(r.location).sort(), ["latitude", "longitude", "name", "timezone"]);
  assert.equal(r.location.name, "深圳");
  assert.equal(r.location.latitude, 22.5431);
  assert.equal(r.location.longitude, 114.0579);
  assert.equal(r.location.timezone, "auto");

  const none = await setup({ assistant: { location: null, brief: () => ({ location: null }) }, withRules: false }).run("location_get", {});
  assert.equal(none.ok, true);
  assert.equal(none.location, null);
  assert.equal(none.configured, false);

  await rejectsWith(setup({ assistant: null }).run("location_get", {}), "E_LOCATION_UNAVAILABLE");
});

test("location_set：写 assistant.setLocation({name,latitude,longitude})，brief.location 即时更新", async () => {
  const { run, assistant } = setup();
  const r = await run("location_set", { name: "北京", latitude: 39.9042, longitude: 116.4074 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.location, { name: "北京", latitude: 39.9042, longitude: 116.4074, timezone: "auto" });
  assert.equal(assistant.location.name, "北京");
  assert.equal(assistant.brief().location.name, "北京");
  assert.equal(assistant.cfg.location.latitude, 39.9042);
  assert.equal(assistant.brief().location.longitude, 116.4074);

  // name 省略 / 空 → 当前位置；0,0 合法（有限数 + 范围）
  const noName = await run("location_set", { latitude: 0, longitude: 0 });
  assert.equal(noName.ok, true);
  assert.equal(noName.location.name, "当前位置");
  assert.equal(noName.location.latitude, 0);
  const blank = await run("location_set", { name: "   ", latitude: 12.5, longitude: -77.25 });
  assert.equal(blank.location.name, "当前位置");
  const maxName = await run("location_set", { name: "名".repeat(40), latitude: 90, longitude: 180 });
  assert.equal(maxName.ok, true);
  assert.equal(maxName.location.name.length, 40);
  const min = await run("location_set", { latitude: -90, longitude: -180 });
  assert.equal(min.ok, true);
  assert.equal(min.location.latitude, -90);
  assert.equal(min.location.longitude, -180);
  // 读回也更新
  const got = await run("location_get", {});
  assert.equal(got.location.latitude, -90);
  assert.equal(got.configured, true);
});

test("location_set：非法 lat/lon（越界/非有限/字符串/缺失）、name 越界、未知 key → E_ARGS，不改位置", async () => {
  const { run, assistant } = setup();
  const before = JSON.stringify(assistant.location);
  const bads = [
    { latitude: 90.001, longitude: 0 },
    { latitude: -90.001, longitude: 0 },
    { latitude: 0, longitude: 180.001 },
    { latitude: 0, longitude: -180.001 },
    { latitude: NaN, longitude: 0 },
    { latitude: 0, longitude: Infinity },
    { latitude: "22.5", longitude: 114 },
    { latitude: 22.5, longitude: "114" },
    { latitude: 22.5 },
    { longitude: 114 },
    {},
    { name: "名".repeat(41), latitude: 1, longitude: 2 },
    { name: 5, latitude: 1, longitude: 2 },
    { latitude: 1, longitude: 2, foo: "bar" },
  ];
  for (const args of bads) {
    await rejectsWith(run("location_set", args), "E_ARGS");
    assert.equal(JSON.stringify(assistant.location), before, `E_ARGS 不应改位置：${JSON.stringify(args)}`);
  }
});

test("location_set：setLocation 返回 ok:false / 抛错 → E_LOCATION_SET；无 assistant → E_LOCATION_UNAVAILABLE；不改位置", async () => {
  const { assistant, run } = setup();
  const before = JSON.stringify(assistant.location);
  const orig = assistant.setLocation.bind(assistant);
  assistant.setLocation = () => ({ ok: false, error: "bad-location" });
  await rejectsWith(run("location_set", { name: "上海", latitude: 31.23, longitude: 121.47 }), "E_LOCATION_SET");
  assistant.setLocation = () => { throw new Error("loc boom"); };
  await rejectsWith(run("location_set", { name: "上海", latitude: 31.23, longitude: 121.47 }), "E_LOCATION_SET");
  assistant.setLocation = orig;
  assert.equal(JSON.stringify(assistant.location), before);

  await rejectsWith(setup({ assistant: null }).run("location_set", { latitude: 1, longitude: 2 }), "E_LOCATION_UNAVAILABLE");
});

// ---------- card_action ----------

test("card_action：snooze 带 minutes → snoozed + wakeAt；走真实 assistant.act(id,action,minutes)（统一账本 scope:card）", async () => {
  const { run, assistant } = setup();
  seedCard(assistant, "tail-card-snooze");
  const acted = [];
  const origAct = assistant.act.bind(assistant);
  assistant.act = (id, action, value) => { acted.push([id, action, value]); return origAct(id, action, value); };
  const r = await run("card_action", { id: "tail-card-snooze", action: "snooze", minutes: 7 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.action, "snooze");
  assert.equal(r.item.id, "tail-card-snooze");
  assert.equal(r.item.title, "卡片 tail-card-snooze");
  assert.equal(r.item.status, "snoozed");
  assert.equal(r.item.wakeAt, NOW.getTime() + 7 * 60000);
  assert.match(r.message, /7 分钟/);
  assert.ok(r.notice && typeof r.notice === "string");
  assert.deepEqual(acted, [["tail-card-snooze", "snooze", 7]], "必须调 assistant.act 且把 minutes 传第三参");
  assert.equal(assistant.debug().cardCount, 1, "真走统一账本 scope:card");
  assert.equal(assistant.debug().actionCount, 0);
  assert.equal(assistant.items.find((x) => x.id === "tail-card-snooze").status, "snoozed");
});

test("card_action：snooze 不带 minutes 用默认时长；minutes 仅 snooze 可给；非法 minutes → E_ARGS 且不调 act", async () => {
  const { run, assistant } = setup();
  seedCard(assistant, "tail-card-default");
  const r = await run("card_action", { id: "tail-card-default", action: "snooze" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.item.status, "snoozed");
  assert.ok(r.item.wakeAt > NOW.getTime(), "默认延后也有 wakeAt");

  const bads = [
    { id: "tail-card-default", action: "dismiss", minutes: 5 },
    { id: "tail-card-default", action: "undo", minutes: 5 },
    { id: "tail-card-default", action: "snooze", minutes: 0 },
    { id: "tail-card-default", action: "snooze", minutes: 721 },
    { id: "tail-card-default", action: "snooze", minutes: 5.5 },
    { id: "tail-card-default", action: "snooze", minutes: "5" },
    { id: "tail-card-default", action: "explode" },
    { id: "tail-card-default", action: "" },
    { id: "tail-card-default" },
    { id: "", action: "done" },
    { action: "done" },
    { id: "tail-card-default", action: "dismiss", foo: 1 },
  ];
  const snapshot = JSON.stringify(assistant.items);
  for (const args of bads) {
    await rejectsWith(run("card_action", args), "E_ARGS");
    assert.equal(JSON.stringify(assistant.items), snapshot);
  }
});

test("card_action：dismiss → undo 回 pending；done 终态卡也能用 undo 撤销；undo 不增 actionCount/cardCount", async () => {
  const { run, assistant } = setup();
  seedCard(assistant, "tail-card-undo");
  const dis = await run("card_action", { id: "tail-card-undo", action: "dismiss" });
  assert.equal(dis.ok, true, JSON.stringify(dis));
  assert.equal(dis.item.status, "dismissed");
  assert.equal(assistant.debug().cardCount, 1);
  assert.equal("wakeAt" in dis.item, false, "dismiss 不带 wakeAt");

  const undo = await run("card_action", { id: "tail-card-undo", action: "undo" });
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.equal(undo.action, "undo");
  assert.equal(undo.item.status, "pending");
  assert.equal(assistant.debug().cardCount, 1, "undo 不增卡片账");
  assert.equal(assistant.debug().actionCount, 0, "undo 不增动作账");

  // 面板完成（done 不是 card_action 的合法 action，走 assistant.act）→ 工具 undo 回 pending
  const done = assistant.act("tail-card-undo", "done");
  assert.equal(done.ok, true);
  assert.equal(done.item.status, "done");
  assert.equal(assistant.debug().cardCount, 2);
  const u2 = await run("card_action", { id: "tail-card-undo", action: "undo" });
  assert.equal(u2.ok, true, JSON.stringify(u2));
  assert.equal(u2.item.status, "pending");
  assert.equal(assistant.debug().cardCount, 2, "done 记一条卡片账，undo 不计");
  assert.equal(assistant.debug().actionCount, 0);
});

test("card_action：终态再 dismiss/snooze → E_CARD_ACTION；未知 id → E_CARD_NOT_FOUND；undo 无历史 → E_CARD_ACTION；manager 抛错 → E_CARD_ACTION", async () => {
  const { run, assistant } = setup();
  seedCard(assistant, "tail-card-term");
  seedCard(assistant, "tail-card-fresh");

  await rejectsWith(run("card_action", { id: "no-such-card", action: "dismiss" }), "E_CARD_NOT_FOUND");
  await rejectsWith(run("card_action", { id: "no-such-card", action: "snooze" }), "E_CARD_NOT_FOUND");
  await rejectsWith(run("card_action", { id: "no-such-card", action: "undo" }), "E_CARD_NOT_FOUND");
  await rejectsWith(run("card_action", { id: "tail-card-fresh", action: "undo" }), "E_CARD_ACTION");

  assert.equal(assistant.act("tail-card-term", "done").ok, true);
  await rejectsWith(run("card_action", { id: "tail-card-term", action: "dismiss" }), "E_CARD_ACTION");
  await rejectsWith(run("card_action", { id: "tail-card-term", action: "snooze" }), "E_CARD_ACTION");
  assert.equal(assistant.items.find((x) => x.id === "tail-card-term").status, "done");
  assert.equal(assistant.debug().cardCount, 1);
  // 终态卡可 undo（回 pending），之后又能 dismiss
  assert.equal((await run("card_action", { id: "tail-card-term", action: "undo" })).item.status, "pending");
  assert.equal((await run("card_action", { id: "tail-card-term", action: "dismiss" })).item.status, "dismissed");

  const origAct = assistant.act;
  assistant.act = () => { throw new Error("act boom"); };
  await rejectsWith(run("card_action", { id: "tail-card-fresh", action: "dismiss" }), "E_CARD_ACTION");
  assistant.act = () => ({ ok: false, error: "weird" });
  await rejectsWith(run("card_action", { id: "tail-card-fresh", action: "dismiss" }), "E_CARD_ACTION");
  assistant.act = origAct;
  assert.equal(assistant.items.find((x) => x.id === "tail-card-fresh").status, "pending");
});

test("card_action：无 assistant → E_CARD_UNAVAILABLE", async () => {
  await rejectsWith(setup({ assistant: null }).run("card_action", { id: "c1", action: "dismiss" }), "E_CARD_UNAVAILABLE");
  await rejectsWith(setup({ assistant: {}, withRules: false }).run("card_action", { id: "c1", action: "dismiss" }), "E_CARD_UNAVAILABLE");
});

// ---------- ai_status ----------

test("ai_status：只回安全白名单字段 + capabilities:{tools,images,thinking}；绝无 keyHint/baseUrl/Key", async () => {
  const { run, aiHost } = setup();
  const r = await run("ai_status", {});
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r).sort(), [
    "agent", "capabilities", "cloud", "configured", "consent", "error", "hasKey", "kind", "label",
    "model", "notice", "ok", "online", "provider", "runTimeoutMs", "thinkingLevel",
  ]);
  assert.equal(r.provider, "deepseek");
  assert.equal(r.label, "DeepSeek");
  assert.equal(r.kind, "cloud");
  assert.equal(r.cloud, true);
  assert.equal(r.model, "deepseek-chat");
  assert.equal(r.hasKey, true);
  assert.equal(r.consent, true);
  assert.equal(r.configured, true);
  assert.equal(r.online, true);
  assert.equal(r.error, "");
  assert.equal(r.agent, false);
  assert.equal(r.runTimeoutMs, 120000);
  assert.equal(r.thinkingLevel, "high");
  assert.deepEqual(r.capabilities, { tools: true, images: false, thinking: true });
  assert.deepEqual(Object.keys(r.capabilities).sort(), ["images", "thinking", "tools"]);
  assert.deepEqual(aiHost.calls, [["status"]], "只读，不写配置");
  const text = JSON.stringify(r);
  for (const leak of ["keyHint", "sk-…1234", "baseUrl", "api.secret", "apiKey", "sk-secret", "session", "ollama", "requestedThinkingLevel", "contextWindow"]) {
    assert.equal(text.includes(leak), false, `ai_status 不得返回 ${leak}`);
  }
});

test("ai_status：capabilities 缺失按 false；无 aiHost / 无 status / status 抛错 → E_AI_UNAVAILABLE", async () => {
  const noCaps = await setup({ aiHost: makeAiHost({ extra: { capabilities: undefined } }) }).run("ai_status", {});
  assert.equal(noCaps.ok, true);
  assert.deepEqual(noCaps.capabilities, { tools: false, images: false, thinking: false });

  await rejectsWith(setup({ aiHost: null }).run("ai_status", {}), "E_AI_UNAVAILABLE");
  await rejectsWith(setup({ aiHost: {} }).run("ai_status", {}), "E_AI_UNAVAILABLE");
  await rejectsWith(setup({ aiHost: makeAiHost({ throws: true }) }).run("ai_status", {}), "E_AI_UNAVAILABLE");
});

// ---------- pet_pack_info / pet_pack_switch ----------

test("pet_pack_info：current/packs/skins/languages 白名单；不泄漏 identity / targets / 路径", async () => {
  const { run } = setup();
  const r = await run("pet_pack_info", {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.current, { packId: "capricorn", packName: "小羯", skinId: null, language: "zh" });
  assert.deepEqual(r.packs, [
    { id: "capricorn", name: "小羯", version: "1.0.0", builtin: true, active: true },
    { id: "test-pixel", name: "像素", version: "0.1.0", builtin: true, active: false },
  ]);
  assert.deepEqual(r.skins, [{ id: "alt", name: "备用皮肤", active: false }]);
  assert.deepEqual(r.languages, ["zh", "en"]);
  const text = JSON.stringify(r);
  for (const leak of ["identity", "should-not-leak", "targets", "secret", "/Users", "envIssues"]) assert.equal(text.includes(leak), false, `不得泄漏 ${leak}`);
});

test("pet_pack_switch：切包 test-pixel → changed ['pack'] + current 更新 + patchState 持久化；切回 capricorn", async () => {
  const { run, host } = setup();
  const r = await run("pet_pack_switch", { pack: "test-pixel" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.current.packId, "test-pixel");
  assert.equal(r.current.packName, "像素");
  assert.deepEqual(r.changed, ["pack"]);
  assert.match(r.notice, /已切换/);
  assert.equal(host.state.activePack, "test-pixel");
  assert.equal(host.state.packMode, "pinned");
  assert.deepEqual(host.calls.slice(0, 2), [
    ["switchTo", { pack: "test-pixel" }],
    ["patchState", { packMode: "pinned", activePack: "test-pixel" }],
  ]);
  // 读回
  const info = await run("pet_pack_info", {});
  assert.equal(info.current.packId, "test-pixel");
  assert.equal(info.packs.find((p) => p.id === "test-pixel").active, true);

  host.calls.length = 0;
  const back = await run("pet_pack_switch", { pack: "capricorn" });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(back.current.packId, "capricorn");
  assert.deepEqual(back.changed, ["pack"]);
  assert.equal(host.state.activePack, "capricorn");
});

test("pet_pack_switch：language 单独一组（只 setLanguage，不 switchTo/patchState）；pack/skin 与 language 同给 → E_ARGS", async () => {
  const { run, host } = setup();
  const r = await run("pet_pack_switch", { language: "en" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.current.language, "en");
  assert.deepEqual(r.changed, ["language"]);
  assert.deepEqual(host.calls, [["setLanguage", "en"]]);
  assert.equal(host.state.language, "en");
  assert.equal(host.state.packId, "capricorn", "换语言不动包");

  host.calls.length = 0;
  await rejectsWith(run("pet_pack_switch", { pack: "test-pixel", language: "en" }), "E_ARGS");
  await rejectsWith(run("pet_pack_switch", { skin: "alt", language: "en" }), "E_ARGS");
  assert.deepEqual(host.calls, [], "互斥组合不得触达宿主");
});

test("pet_pack_switch：皮肤 alt → pinned；skin:\"\" → 自动皮肤 null；changed ['skin']", async () => {
  const { run, host } = setup();
  const on = await run("pet_pack_switch", { skin: "alt" });
  assert.equal(on.ok, true, JSON.stringify(on));
  assert.equal(on.current.skinId, "alt");
  assert.deepEqual(on.changed, ["skin"]);
  assert.equal(host.state.skinId, "alt");
  assert.equal(host.state.skinMode, "pinned");
  assert.deepEqual(host.calls.slice(0, 2), [
    ["switchTo", { skin: "alt" }],
    ["patchState", { skinMode: "pinned", activeSkin: "alt" }],
  ]);

  host.calls.length = 0;
  const off = await run("pet_pack_switch", { skin: "" });
  assert.equal(off.ok, true, JSON.stringify(off));
  assert.equal(off.current.skinId, null);
  assert.deepEqual(off.changed, ["skin"]);
  assert.equal(host.state.skinMode, "auto");
  assert.deepEqual(host.calls.slice(0, 2), [
    ["switchTo", { skin: null }],
    ["patchState", { skinMode: "auto", activeSkin: null }],
  ]);
});

test("pet_pack_switch：参数非法 → E_ARGS（列可用 id），不调宿主：空、未知 pack/skin/language、未知 key、类型错", async () => {
  const { run, host } = setup();
  const bads = [
    [{}, /至少/],
    [{ pack: "nope" }, /capricorn/],
    [{ pack: "nope" }, /test-pixel/],
    [{ skin: "nope" }, /alt/],
    [{ language: "fr" }, /zh/],
    [{ language: "fr" }, /en/],
    [{ pack: 5 }, null],
    [{ pack: "" }, null],
    [{ skin: 5 }, null],
    [{ language: 5 }, null],
    [{ language: "" }, null],
    [{ pack: "capricorn", foo: "bar" }, /不认识的参数/],
  ];
  for (const [args, re] of bads) {
    await assert.rejects(run("pet_pack_switch", args), (e) => {
      assert.equal(e.code, "E_ARGS", JSON.stringify(args));
      if (re) assert.match(e.message, re, JSON.stringify(args));
      return true;
    });
    assert.deepEqual(host.calls, [], `E_ARGS 不得触达宿主：${JSON.stringify(args)}`);
  }
  assert.equal(host.state.packId, "capricorn");
});

test("pet_pack_switch：宿主 switchTo / setLanguage 失败或抛错 → E_PACK_SWITCH，状态不变；无 host/actuator → E_PACK_UNAVAILABLE", async () => {
  const fail = setup({ host: makePackHost({ switchFail: true }) });
  await assert.rejects(fail.run("pet_pack_switch", { pack: "test-pixel" }), (e) => {
    assert.equal(e.code, "E_PACK_SWITCH");
    assert.match(e.message, /renderer-timeout/);
    return true;
  });
  assert.equal(fail.host.state.packId, "capricorn");
  assert.equal(fail.host.calls.some(([n]) => n === "patchState"), false);

  const throws = setup({ host: makePackHost({ switchThrows: true }) });
  await rejectsWith(throws.run("pet_pack_switch", { pack: "test-pixel" }), "E_PACK_SWITCH");
  assert.equal(throws.host.state.packId, "capricorn");

  const langFail = setup({ host: makePackHost({ langFail: true }) });
  await rejectsWith(langFail.run("pet_pack_switch", { language: "en" }), "E_PACK_SWITCH");
  assert.equal(langFail.host.state.language, "zh");

  await rejectsWith(setup({ host: null, actuator: null }).run("pet_pack_switch", { pack: "capricorn" }), "E_PACK_UNAVAILABLE");
  await rejectsWith(setup({ actuator: null }).run("pet_pack_switch", { pack: "capricorn" }), "E_PACK_UNAVAILABLE");
  await rejectsWith(setup({ actuator: {} }).run("pet_pack_switch", { pack: "capricorn" }), "E_PACK_UNAVAILABLE");
});

test("pet_pack_info / pet_env_info：缺 actuator 或无 host → E_PACK_UNAVAILABLE / E_ENV_UNAVAILABLE", async () => {
  await rejectsWith(setup({ actuator: null }).run("pet_pack_info", {}), "E_PACK_UNAVAILABLE");
  await rejectsWith(setup({ actuator: {} }).run("pet_pack_info", {}), "E_PACK_UNAVAILABLE");
  await rejectsWith(setup({ host: null, actuator: null }).run("pet_pack_info", {}), "E_PACK_UNAVAILABLE");
  await rejectsWith(setup({ host: null, actuator: null }).run("pet_env_info", {}), "E_ENV_UNAVAILABLE");
  await rejectsWith(setup({ actuator: null }).run("pet_env_info", {}), "E_ENV_UNAVAILABLE");
  await rejectsWith(setup({ actuator: {} }).run("pet_env_info", {}), "E_ENV_UNAVAILABLE");
});

// ---------- pet_env_info / pet_env_set ----------

test("pet_env_info：manual/disabled/active/envs 白名单形状；无 host → E_ENV_UNAVAILABLE", async () => {
  const { run, host } = setup();
  const r = await run("pet_env_info", {});
  assert.equal(r.ok, true);
  assert.equal(r.manual, null);
  assert.deepEqual(r.disabled, []);
  assert.deepEqual(r.active, [{ id: "work-focus", name: "专注" }]);
  assert.equal(r.envs.length, 2);
  assert.deepEqual(Object.keys(r.envs[0]).sort(), ["active", "disabled", "id", "manual", "name", "overrideKeys", "priority"]);
  assert.deepEqual(r.envs[0], { id: "work-focus", name: "专注", priority: 10, manual: false, active: true, disabled: false, overrideKeys: ["mul"] });

  host.state.manualEnv = "night";
  const r2 = await run("pet_env_info", {});
  assert.equal(r2.manual, "night");
  assert.deepEqual(r2.active, [{ id: "night", name: "深夜" }]);
  assert.equal(r2.envs.find((e) => e.id === "night").manual, true);
});

test("pet_env_set：manual_env 已知 → manual 生效；auto:true → 清手动回到自动；结果带 manual/disabled/active", async () => {
  const { run, host } = setup();
  const manual = await run("pet_env_set", { manual_env: "night" });
  assert.equal(manual.ok, true, JSON.stringify(manual));
  assert.equal(manual.manual, "night");
  assert.deepEqual(manual.disabled, []);
  assert.deepEqual(manual.active, [{ id: "night", name: "深夜" }]);
  assert.equal(host.state.manualEnv, "night");
  assert.equal(manual.envs, undefined, "pet_env_set 返回 manual/disabled/active（不含 envs）");

  host.calls.length = 0;
  const auto = await run("pet_env_set", { auto: true });
  assert.equal(auto.ok, true, JSON.stringify(auto));
  assert.equal(auto.manual, null);
  assert.deepEqual(auto.disabled, []);
  assert.deepEqual(auto.active, [{ id: "work-focus", name: "专注" }]);
  assert.deepEqual(host.calls, [["setManualEnv", null]], "auto:true 只清手动情境");
  assert.equal(host.state.manualEnv, null);
});

test("pet_env_set：disabled_envs 生效（去重）、可与 manual 同给（顺序 manual → disabled）、空数组清空", async () => {
  const { run, host } = setup();
  const dis = await run("pet_env_set", { disabled_envs: ["work-focus"] });
  assert.equal(dis.ok, true, JSON.stringify(dis));
  assert.equal(dis.manual, null);
  assert.deepEqual(dis.disabled, ["work-focus"]);
  assert.deepEqual(dis.active, []);
  assert.equal(host.state.disabledEnvs[0], "work-focus");

  host.calls.length = 0;
  const both = await run("pet_env_set", { manual_env: "night", disabled_envs: ["work-focus", "work-focus"] });
  assert.equal(both.ok, true, JSON.stringify(both));
  assert.equal(both.manual, "night");
  assert.deepEqual(both.disabled, ["work-focus"], "去重");
  assert.deepEqual(both.active, [{ id: "night", name: "深夜" }]);
  assert.deepEqual(host.calls.slice(0, 2), [["setManualEnv", "night"], ["setDisabledEnvs", ["work-focus"]]]);

  const cleared = await run("pet_env_set", { disabled_envs: [] });
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.deepEqual(cleared.disabled, []);
  assert.equal(cleared.manual, "night", "没给 manual_env 就不动 manual");
});

test("pet_env_set：auto+manual 互斥 / 空 / auto:false 单独 / 未知 id / 类型错 / 未知 key / >20 → E_ARGS，不调宿主", async () => {
  const { run, host } = setup();
  const bads = [
    { auto: true, manual_env: "night" },
    { auto: false, manual_env: "night" },
    {},
    { auto: false },
    { auto: "yes" },
    { auto: 1 },
    { manual_env: "nope" },
    { manual_env: "" },
    { manual_env: 5 },
    { disabled_envs: "work-focus" },
    { disabled_envs: ["nope"] },
    { disabled_envs: ["work-focus", 5] },
    { disabled_envs: [""] },
    { foo: 1 },
  ];
  for (const args of bads) {
    await rejectsWith(run("pet_env_set", args), "E_ARGS");
    assert.deepEqual(host.calls, [], `E_ARGS 不得触达宿主：${JSON.stringify(args)}`);
  }
  assert.equal(host.state.manualEnv, null);
  assert.deepEqual(host.state.disabledEnvs, []);

  const many = setup({ host: makePackHost({ extraEnvs: 25 }) });
  await assert.rejects(many.run("pet_env_set", { disabled_envs: Array.from({ length: 21 }, (_, i) => `x${i}`) }), (e) => {
    assert.equal(e.code, "E_ARGS");
    assert.match(e.message, /最多 20/);
    return true;
  });
  assert.deepEqual(many.host.calls, []);
  // 去重后 ≤20：21 个重复的同一个已知 id 合法
  const dup = await setup().run("pet_env_set", { disabled_envs: Array(21).fill("work-focus") });
  assert.equal(dup.ok, true, JSON.stringify(dup));
  assert.deepEqual(dup.disabled, ["work-focus"]);
});

test("pet_env_set：宿主 setManualEnv / setDisabledEnvs 失败或抛错 → E_ENV_SET，无副作用；无 host → E_ENV_UNAVAILABLE", async () => {
  const manualFail = setup({ host: makePackHost({ manualFail: true }) });
  await assert.rejects(manualFail.run("pet_env_set", { manual_env: "night" }), (e) => {
    assert.equal(e.code, "E_ENV_SET");
    assert.match(e.message, /设置情境失败/);
    assert.match(e.message, /manual fail/);
    return true;
  });
  assert.equal(manualFail.host.state.manualEnv, null);

  const manualThrows = setup({ host: makePackHost({ manualThrows: true }) });
  await rejectsWith(manualThrows.run("pet_env_set", { manual_env: "night" }), "E_ENV_SET");
  assert.equal(manualThrows.host.state.manualEnv, null);

  const disabledFail = setup({ host: makePackHost({ disabledFail: true }) });
  await rejectsWith(disabledFail.run("pet_env_set", { disabled_envs: ["work-focus"] }), "E_ENV_SET");
  assert.deepEqual(disabledFail.host.state.disabledEnvs, []);

  const disabledThrows = setup({ host: makePackHost({ disabledThrows: true }) });
  await rejectsWith(disabledThrows.run("pet_env_set", { disabled_envs: ["work-focus"] }), "E_ENV_SET");
  assert.deepEqual(disabledThrows.host.state.disabledEnvs, []);

  // 两侧都给：manual 成功、disabled 失败 → E_ENV_SET；disabled 未被改
  const bothFail = setup({ host: makePackHost({ disabledFail: true }) });
  await rejectsWith(bothFail.run("pet_env_set", { manual_env: "night", disabled_envs: ["work-focus"] }), "E_ENV_SET");
  assert.equal(bothFail.host.state.manualEnv, "night");
  assert.deepEqual(bothFail.host.state.disabledEnvs, []);

  await rejectsWith(setup({ host: null, actuator: null }).run("pet_env_set", { auto: true }), "E_ENV_UNAVAILABLE");
  await rejectsWith(setup({ actuator: null }).run("pet_env_set", { auto: true }), "E_ENV_UNAVAILABLE");
});

test("pet_env_set / pet_pack_switch：fake actuator 的 E_ARGS / E_ENV_SET / E_PACK_SWITCH / 抛错 映射正确", async () => {
  const envAct = (impl) => setup({ actuator: { envSet: impl } });
  await rejectsWith(envAct(async () => ({ ok: false, code: "E_ARGS", message: "bad env id" })).run("pet_env_set", { manual_env: "night" }), "E_ARGS");
  await rejectsWith(envAct(async () => ({ ok: false, code: "E_ENV_SET", message: "host broke" })).run("pet_env_set", { manual_env: "night" }), "E_ENV_SET");
  await rejectsWith(envAct(async () => ({ ok: false, code: "E_ENV_UNAVAILABLE", message: "no host" })).run("pet_env_set", { manual_env: "night" }), "E_ENV_UNAVAILABLE");
  await rejectsWith(envAct(async () => { throw new Error("boom"); }).run("pet_env_set", { manual_env: "night" }), "E_ENV_SET");

  const packAct = (impl) => setup({ actuator: { packSwitch: impl } });
  await rejectsWith(packAct(async () => ({ ok: false, code: "E_ARGS", message: "bad pack id" })).run("pet_pack_switch", { pack: "x" }), "E_ARGS");
  await rejectsWith(packAct(async () => ({ ok: false, code: "E_PACK_SWITCH", message: "renderer-timeout" })).run("pet_pack_switch", { pack: "x" }), "E_PACK_SWITCH");
  await rejectsWith(packAct(async () => ({ ok: false, code: "E_PACK_UNAVAILABLE", message: "no host" })).run("pet_pack_switch", { pack: "x" }), "E_PACK_UNAVAILABLE");
  await rejectsWith(packAct(async () => { throw new Error("boom"); }).run("pet_pack_switch", { pack: "x" }), "E_PACK_SWITCH");

  const infoAct = setup({ actuator: { packInfo: async () => ({ ok: false, code: "E_PACK_UNAVAILABLE", message: "no host" }) } });
  await rejectsWith(infoAct.run("pet_pack_info", {}), "E_PACK_UNAVAILABLE");
  const envInfoAct = setup({ actuator: { envInfo: async () => ({ ok: false, code: "E_ENV_UNAVAILABLE", message: "no host" }) } });
  await rejectsWith(envInfoAct.run("pet_env_info", {}), "E_ENV_UNAVAILABLE");
});

// ---------- 缺依赖统一 E_*_UNAVAILABLE ----------

test("14 个工具缺依赖时固定 E_*_UNAVAILABLE（不抛未捕获、不触达任何依赖）", async () => {
  const { run } = setup({ assistant: null, voice: null, aiHost: null, host: null, actuator: null });
  const cases = [
    ["assistant_rule_list", {}, "E_RULE_UNAVAILABLE"],
    ["assistant_rule_update", { id: "u1", title: "x" }, "E_RULE_UNAVAILABLE"],
    ["voice_status", {}, "E_VOICE_UNAVAILABLE"],
    ["voice_speak", { text: "hi" }, "E_VOICE_UNAVAILABLE"],
    ["voice_auto_read", { enabled: true }, "E_VOICE_UNAVAILABLE"],
    ["inbound_status", {}, "E_INBOUND_UNAVAILABLE"],
    ["location_get", {}, "E_LOCATION_UNAVAILABLE"],
    ["location_set", { latitude: 1, longitude: 2 }, "E_LOCATION_UNAVAILABLE"],
    ["card_action", { id: "c1", action: "dismiss" }, "E_CARD_UNAVAILABLE"],
    ["ai_status", {}, "E_AI_UNAVAILABLE"],
    ["pet_pack_info", {}, "E_PACK_UNAVAILABLE"],
    ["pet_pack_switch", { pack: "capricorn" }, "E_PACK_UNAVAILABLE"],
    ["pet_env_info", {}, "E_ENV_UNAVAILABLE"],
    ["pet_env_set", { auto: true }, "E_ENV_UNAVAILABLE"],
  ];
  assert.equal(cases.length, 14);
  for (const [name, args, code] of cases) {
    await rejectsWith(run(name, args), code);
  }
});

test("依赖 getter 抛错 / 返回 null 时也按缺依赖处理（E_*_UNAVAILABLE）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-tail-boom-"));
  const runtime = createBotRuntime({
    userData: dir, approvals: null, log: () => {},
    getAssistant: () => { throw new Error("assistant getter boom"); },
    getVoice: () => { throw new Error("voice getter boom"); },
    getAiHost: () => { throw new Error("ai getter boom"); },
    bodyActuator: undefined,
  });
  const run = (name, args) => runtime.defs.find((d) => d.name === name).run(args);
  await rejectsWith(run("assistant_rule_list", {}), "E_RULE_UNAVAILABLE");
  await rejectsWith(run("voice_status", {}), "E_VOICE_UNAVAILABLE");
  await rejectsWith(run("ai_status", {}), "E_AI_UNAVAILABLE");
  await rejectsWith(run("inbound_status", {}), "E_INBOUND_UNAVAILABLE");
  await rejectsWith(run("pet_pack_info", {}), "E_PACK_UNAVAILABLE");
});
