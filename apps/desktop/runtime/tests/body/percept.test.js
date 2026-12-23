"use strict";
// B0.1 host 身体感知：report 白名单/夹紧、snapshot/detailView、section ≤1KB、stale、bootId/reset、缓存、惰性 getter。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createBodyPercept, MAX_SECTION_BYTES, STALE_MS } = require("../../src/body/percept.js");

const T0 = 1_000_000;

function makeReport(over = {}) {
  return {
    v: 1, bootId: "boot-a", state: "idle", stateForMs: 2400, action: null,
    drives: { boredom: 0.21, patience: 0.92, withdrawn: false, annoyed: false, refused: 0 },
    warmth: 0.34, story: null, ...over,
  };
}

function makeAssistant(briefOver = {}) {
  return {
    brief: () => ({
      scene: "work", sceneLabel: "工作", sceneReason: "多线索切换", sceneConfidence: 0.71,
      manual: false, manualUntil: 0,
      emotion: { key: "calm", label: "平静", valence: 0.2, arousal: 0.3, source: "baseline" },
      mood: { manual: null, source: "baseline" },
      weather: { desc: "晴", temp: 23, rain: false, snow: false },
      attention: { quietUntil: 0 },
      pending: [{ id: "c1", title: "私密待办-USER-TEXT" }, { id: "c2", title: "另一条" }],
      ...briefOver,
    }),
    listEvents: () => [{ id: "e1", enabled: true }, { id: "e2", enabled: true }, { id: "e3", enabled: false }],
    listNotes: () => [{ id: "n1", text: "私密随手记" }, { id: "n2", text: "另一条" }],
    listCards: () => [],
  };
}

function makePackHost() {
  return {
    extensionList: () => [
      { id: "companion-dlc", name: "日常·陪伴", enabled: true },
      { id: "poseidon-dlc", name: "海王·海底", enabled: false },
    ],
    storyLibrary: () => [{ key: "pack:capricorn:main", title: "星海漫游", total: 4, available: true, progress: null }],
    actions: () => [{ id: "surf", label: "冲浪", states: ["idle"] }, { id: "wave", label: "招手", states: ["idle"] }],
    config: { animations: { idle: {}, walk: {} } },
    info: () => ({
      packId: "capricorn", packName: "小羯", skinId: "default", language: "zh",
      manualEnv: "focus", disabledEnvs: ["night"],
      envs: [
        { id: "focus", name: "专注", priority: 20, manual: true, active: true, disabled: false, overrideKeys: ["mul"] },
        { id: "night", name: "深夜", priority: 10, manual: false, active: false, disabled: true, overrideKeys: ["mul"] },
        { id: "rain", name: "雨天", priority: 30, manual: false, active: true, disabled: false, overrideKeys: ["fx"] },
      ],
      activeEnvIds: ["focus", "rain"],
      // 以下敏感字段不得进 digest（identity / targets / 路径）：
      identity: { address: "SECRET-IDENTITY", targets: "SECRET-TARGET" },
      packs: [{ id: "capricorn", path: "/Users/secret/packs/capricorn" }],
      envIssues: ["[env] /Users/secret/envs: boom"],
    }),
  };
}

function makeMemory() {
  return {
    threads: () => [
      { id: "t1", status: "open", text: "用户私密thread" },
      { id: "t2", status: "open", text: "另一个" },
      { id: "t3", status: "completed", text: "结束" },
    ],
    dueThreads: () => [{ id: "t1", status: "open" }],
  };
}

function makeDrive() {
  return {
    query: () => ({
      state: "idle",
      pos: { x: 88888, y: 77777 }, size: { w: 160, h: 160 },
      display: { id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 880 } },
      cursor: { x: 98765, y: 43210 },
      driving: { mode: null, status: "idle", at: 0 }, lastInteract: null,
      states: ["idle", "walk"], actions: [{ id: "wave", label: "招手", states: ["idle"] }],
    }),
  };
}

function makePercept(over = {}) {
  let now = T0;
  const counters = { extensionList: 0, storyLibrary: 0, info: 0 };
  const pack = makePackHost();
  const origExt = pack.extensionList; const origStory = pack.storyLibrary;
  const origInfo = pack.info;
  pack.extensionList = () => { counters.extensionList += 1; return origExt(); };
  pack.storyLibrary = () => { counters.storyLibrary += 1; return origStory(); };
  pack.info = () => { counters.info += 1; return origInfo(); };
  const deps = {
    now: () => now,
    getDrive: () => makeDrive(),
    getAssistant: () => makeAssistant(),
    getPackHost: () => pack,
    getMemory: () => makeMemory(),
    ...over,
  };
  const p = createBodyPercept(deps);
  return { p, counters, setNow: (v) => { now = v; }, pack };
}

describe("pet:percept report：白名单 + 夹紧 + ≤1KB", () => {
  it("丢弃白名单外字段（用户原文/路径/密钥/截图/台词）", () => {
    const { p } = makePercept();
    const injected = makeReport({
      text: "SECRET-USER-TEXT", path: "/Users/secret/file", apiKey: "sk-secret-123", screenshot: "data:image/png;base64,AAAA",
      line: "台词原文", seen: ["x"], plays: 9, extra: { deep: true },
    });
    assert.equal(p.ingest(injected), true);
    const r = p.report();
    assert.deepEqual(Object.keys(r).sort(), ["action", "bootId", "drives", "state", "stateForMs", "story", "v", "warmth"]);
    const blob = JSON.stringify(r);
    for (const bad of ["SECRET-USER-TEXT", "/Users/secret", "sk-secret", "data:image", "台词原文", "seen", "plays", "extra"]) {
      assert.equal(blob.includes(bad), false, `report 不应包含 ${bad}`);
    }
  });

  it("夹紧超长/越界字段后仍 ≤1KB", () => {
    const { p } = makePercept();
    const ok = p.ingest(makeReport({
      bootId: "b".repeat(300), state: "s".repeat(500),
      action: { id: "a".repeat(500), label: "l".repeat(500) },
      story: { key: "k".repeat(500), title: "t".repeat(500), phase: "playing", index: 3, total: 5 },
      warmth: 5,
    }));
    assert.equal(ok, true);
    const r = p.report();
    assert.equal(r.bootId.length, 64);
    assert.equal(r.state.length, 40);
    assert.equal(r.action.id.length, 48);
    assert.equal(r.action.label.length, 24);
    assert.equal(r.story.key.length, 80);
    assert.equal(r.story.title.length, 40);
    assert.equal(r.warmth, 1);
    assert.ok(Buffer.byteLength(JSON.stringify(r), "utf8") <= 1024);
  });

  it("非法 payload / 超长原始 payload 一律拒绝（不覆盖好快照）", () => {
    const { p } = makePercept();
    assert.equal(p.ingest(makeReport()), true);
    assert.equal(p.ingest(null), false);
    assert.equal(p.ingest("x"), false);
    assert.equal(p.ingest([]), false);
    assert.equal(p.ingest(makeReport({ bootId: "" })), false);
    assert.equal(p.ingest(makeReport({ state: "" })), false);
    assert.equal(p.ingest(makeReport({ junk: "x".repeat(8000) })), false);
    assert.equal(p.report().state, "idle");
  });

  it("drives 数值夹到 0..1 并保留 annoyed/withdrawn/refused", () => {
    const { p } = makePercept();
    p.ingest(makeReport({ drives: { boredom: 9, patience: -3, withdrawn: true, annoyed: true, refused: 2.7 } }));
    assert.deepEqual(p.report().drives, { boredom: 1, patience: 0, withdrawn: true, annoyed: true, refused: 3 });
  });
});

describe("snapshot()/detailView()：digest + detail + internal", () => {
  it("聚合 renderer report + drive + brief + packHost + memory", () => {
    const { p, setNow } = makePercept();
    p.ingest(makeReport({
      action: { id: "surf", label: "冲浪" }, stateForMs: 2400,
      story: { key: "pack:capricorn:main", title: "星海漫游", phase: "playing", index: 1, total: 4 },
      drives: { boredom: 0.21, patience: 0.92, withdrawn: false, annoyed: true, refused: 1 },
    }));
    setNow(T0 + 1234);
    const s = p.snapshot();
    assert.equal(s.v, 1);
    assert.equal(s.bootId, "boot-a");
    assert.equal(s.at, T0 + 1234);
    assert.equal(s.ageMs, 1234);
    assert.equal(s.state, "idle");
    assert.equal(s.stateForMs, 2400);
    assert.deepEqual(s.action, { id: "surf", label: "冲浪" });
    assert.deepEqual(s.drives, { boredom: 0.21, patience: 0.92, withdrawn: false, annoyed: true, refused: 1 });
    assert.equal(s.warmth, 0.34);
    assert.deepEqual(s.emotion, { key: "calm", label: "平静", valence: 0.2, arousal: 0.3, source: "baseline", manual: null });
    assert.deepEqual(s.scene, { id: "work", label: "工作", reason: "多线索切换", confidence: 0.71, manual: false });
    assert.deepEqual(s.weather, { desc: "晴", temp: 23, rain: false, snow: false });
    assert.deepEqual(s.attention, { quietUntil: 0 });
    assert.deepEqual(s.settings, { quiet: false, tempoPreset: "normal", autoScene: true, frontmostApp: true, notifications: true });
    assert.deepEqual(s.extensions, { enabled: [{ id: "companion-dlc", name: "日常·陪伴" }] });
    assert.deepEqual(s.story, {
      key: "pack:capricorn:main", title: "星海漫游", phase: "playing", index: 1, total: 4, available: true,
    });
    assert.deepEqual(s.pending, { cards: 2, reminders: 2, notes: 2, pluginTasks: 0 });
    assert.deepEqual(s.threads, { open: 2, due: 1 });
    assert.deepEqual(s.actionCatalog, { count: 2 });
    assert.deepEqual(s.pack, { id: "capricorn", name: "小羯", skin: "default", language: "zh" });
    assert.deepEqual(s.env, {
      active: [{ id: "focus", name: "专注" }, { id: "rain", name: "雨天" }],
      manual: "focus", disabled: ["night"],
    });
    // detail
    assert.deepEqual(s.states, ["idle", "walk"]);
    assert.deepEqual(s.actions, [{ id: "wave", label: "招手", states: ["idle"] }]);
    assert.deepEqual(s.pos, { x: 88888, y: 77777 });
    assert.deepEqual(s.size, { w: 160, h: 160 });
    assert.deepEqual(s.cursor, { x: 98765, y: 43210 });
    assert.equal(s.display.id, 1);
    assert.deepEqual(s.driving, { mode: null, status: "idle", at: 0 });
    assert.equal(s.lastInteract, null);
  });

  it("detailView 剥掉全部 internal 字段（pet_query.body 会进模型）", () => {
    const { p } = makePercept();
    p.ingest(makeReport());
    const d = p.detailView();
    for (const k of ["at", "ageMs", "bootId", "v", "capabilityFingerprint"]) assert.equal(k in d, false, `detailView 不应有 ${k}`);
    for (const k of ["state", "drives", "warmth", "emotion", "scene", "weather", "extensions", "story", "settings", "pending", "threads", "actionCatalog", "pack", "env", "states", "actions", "pos", "size", "display", "cursor", "driving", "lastInteract"]) {
      assert.ok(k in d, `detailView 缺 ${k}`);
    }
    assert.ok(d.states.length > 0);
    assert.ok(d.actions.length > 0);
  });

  it("快照顶层键全部在 BODY_FIELDS 注册表内（无未注册字段）", () => {
    const { BODY_FIELDS } = require("@xpet/contracts/body");
    const { p } = makePercept();
    p.ingest(makeReport());
    const s = p.snapshot();
    for (const k of Object.keys(s)) assert.ok(Object.prototype.hasOwnProperty.call(BODY_FIELDS, k), `未注册字段 ${k}`);
  });
});

describe("section()：digest 文本 + 1KB 预算 + 隐私", () => {
  it("含 state/drives/warmth/emotion/scene/weather/pending/extensions/story/threads，且只含 digest", () => {
    const { p } = makePercept();
    p.ingest(makeReport({
      action: { id: "surf", label: "冲浪" },
      story: { key: "pack:capricorn:main", title: "星海漫游", phase: "playing", index: 1, total: 4 },
    }));
    const text = p.section();
    assert.match(text, /^【身体】idle 2\.4s/);
    assert.match(text, /动作 冲浪/);
    assert.match(text, /无聊 0\.21 \/ 耐心 0\.92（未过刺激）/);
    assert.match(text, /亲近 0\.34/);
    assert.match(text, /情绪 平静（valence 0\.20 \/ arousal 0\.30）/);
    assert.match(text, /场景 工作（置信 0\.71，多线索切换）/);
    assert.match(text, /天气 晴 23°/);
    assert.match(text, /偏好 安静 关 · 节奏 normal · 自动场景 开 · 前台感知 开 · 通知 开/);
    assert.match(text, /DLC 已启用 1（日常·陪伴）/);
    assert.match(text, /宠物包 小羯（皮肤 default · 语言 zh）/);
    assert.match(text, /情境 专注、雨天（手动） · 停用 1/);
    assert.match(text, /剧情 星海漫游（播放中，2\/4）/);
    assert.match(text, /待办 2 · 提醒 2 · 随手记 2 · 插件任务 0/);
    assert.match(text, /后续 2（到期 1）/);
    assert.match(text, /动作目录 2 个/);
    assert.ok(Buffer.byteLength(text, "utf8") <= MAX_SECTION_BYTES);
    // 只含 digest：detail 坐标、internal bootId、用户原文都不进 prompt
    for (const bad of ["88888", "98765", "boot-a", "私密", "USER-TEXT", "用户私密thread", "sk-secret", "/Users/", "SECRET-IDENTITY", "SECRET-TARGET"]) {
      assert.equal(text.includes(bad), false, `sections.body 泄漏 ${bad}`);
    }
  });

  it("安静截止时间只在未来时出现；已过期不写", () => {
    const { p } = makePercept();
    p.ingest(makeReport());
    assert.equal(p.section().includes("安静至"), false);
    const { p: p2 } = makePercept({ getAssistant: () => makeAssistant({ attention: { quietUntil: T0 + 3600_000 } }) });
    p2.ingest(makeReport());
    assert.match(p2.section(T0), /安静至 \d\d:\d\d/);
  });

  it("超限时按优先级丢可选段并压到 ≤1KB（多扩展 / 巨长 label / 多字节）", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `dlc-${i}`, name: `资料片名称超长${i}号`.repeat(4), enabled: true }));
    const { p } = makePercept({
      getPackHost: () => ({
        extensionList: () => many,
        storyLibrary: () => [{ key: "k".repeat(80), title: "剧".repeat(60), total: 9, available: false }],
        actions: () => many.map((x) => ({ id: x.id, label: "动作".repeat(30), states: ["idle"] })),
        config: { animations: { idle: {} } },
      }),
      getAssistant: () => makeAssistant({
        sceneLabel: "场".repeat(50), sceneReason: "因".repeat(50),
        emotion: { key: "x", label: "情".repeat(50), valence: -0.2, arousal: 0.5, source: "baseline" },
        weather: { desc: "天".repeat(50), temp: -12, rain: true, snow: true },
        pending: Array.from({ length: 30 }, () => ({ id: "x" })),
      }),
    });
    p.ingest(makeReport({
      state: "st".repeat(30), action: { id: "a".repeat(50), label: "冲".repeat(50) },
      story: { key: "k".repeat(80), title: "剧".repeat(60), phase: "playing", index: 8, total: 9 },
    }));
    const text = p.section();
    assert.ok(Buffer.byteLength(text, "utf8") <= MAX_SECTION_BYTES, `bytes=${Buffer.byteLength(text, "utf8")}`);
    assert.match(text, /^【身体】/);
    assert.ok(text.endsWith("。") || text.endsWith("…"));
    // 正常预算下（非超限）上面已覆盖所有 digest 段；超限只要求不破 1KB 且仍有「身体」头。
  });

  it("无 report / reset 后 section() 为空（旧快照已丢，不拿旧 state 冒充现场）", () => {
    const { p } = makePercept();
    assert.equal(p.section(), "");
    assert.equal(p.ingest(makeReport({ state: "walk", warmth: 0.8 })), true);
    assert.match(p.section(), /walk/);
    p.reset("boot-b");
    assert.equal(p.section(), "");
    const s = p.snapshot();
    assert.equal(s.warmth, null);
    assert.equal(s.drives, null);
    assert.equal(s.bootId, "boot-b");
    assert.equal(s.ageMs, null);
  });
});

describe("stale / bootId 策略", () => {
  it("ageMs=5000 不算 stale；5001 起首行 [stale Ns]，动态字段仍作 last-known", () => {
    const { p, setNow } = makePercept();
    p.ingest(makeReport());
    setNow(T0 + STALE_MS);
    assert.equal(p.snapshot().ageMs, 5000);
    assert.equal(p.section().startsWith("[stale"), false);
    setNow(T0 + 5001);
    assert.equal(p.snapshot().ageMs, 5001);
    assert.ok(p.section().startsWith("[stale 5s]\n"));
    setNow(T0 + 12000);
    const text = p.section();
    assert.ok(text.startsWith("[stale 12s]\n"));
    assert.match(text, /idle/);
    assert.match(text, /亲近 0\.34/);
    assert.ok(Buffer.byteLength(text, "utf8") <= MAX_SECTION_BYTES);
  });

  it("bootId 变：丢弃上一代快照，不把旧的 drives/state 合进新快照", () => {
    const { p, setNow } = makePercept();
    p.ingest(makeReport({ bootId: "boot-a", state: "walk", drives: { boredom: 0.9, patience: 0.1, withdrawn: true, annoyed: true, refused: 9 }, warmth: 0.9 }));
    setNow(T0 + 12000);
    assert.ok(p.section().startsWith("[stale 12s]"));
    assert.equal(p.ingest(makeReport({
      bootId: "boot-b", state: "idle", stateForMs: 10, warmth: 0,
      drives: { boredom: 0, patience: 1, withdrawn: false, annoyed: false, refused: 0 },
    })), true);
    const s = p.snapshot();
    assert.equal(s.bootId, "boot-b");
    assert.equal(s.state, "idle");
    assert.equal(s.warmth, 0);
    assert.equal(s.drives.boredom, 0);
    assert.equal(s.drives.withdrawn, false);
    assert.equal(s.ageMs, 0);
    assert.equal(p.section().startsWith("[stale"), false);
  });

  it("renderer-ready reset(payload.bootId) 后，同 bootId 首个 report 正常接收", () => {
    const { p } = makePercept();
    p.ingest(makeReport({ bootId: "boot-a", state: "walk" }));
    p.reset("boot-b");
    assert.equal(p.section(), "");
    p.ingest(makeReport({ bootId: "boot-b", state: "greet" }));
    assert.match(p.section(), /greet/);
    assert.equal(p.snapshot().bootId, "boot-b");
  });
});

describe("packHost 缓存 / 惰性 getter / 缺源兜底", () => {
  it("extensions/storyLibrary 在 TTL 内只读一次盘；reset 后失效重读", () => {
    const { p, counters, setNow } = makePercept();
    p.ingest(makeReport());
    for (const dt of [0, 100, 500, 1200, 1999]) { setNow(T0 + dt); p.snapshot(); }
    assert.equal(counters.extensionList, 1);
    assert.equal(counters.storyLibrary, 1);
    assert.equal(counters.info, 1, "packHost.info() 也走同一份 TTL 缓存");
    setNow(T0 + 2000);
    p.snapshot();
    assert.equal(counters.extensionList, 2);
    assert.equal(counters.storyLibrary, 2);
    assert.equal(counters.info, 2);
    p.reset("boot-c");
    p.ingest(makeReport({ bootId: "boot-c" }));
    p.snapshot();
    assert.equal(counters.extensionList, 3);
    assert.equal(counters.info, 3);
  });

  it("assistant / packHost 用 getter 延迟取：创建时为空，之后出现也能读到", () => {
    let assistant = null; let packHost = null; let memory = null;
    const p = createBodyPercept({
      now: () => T0, getDrive: () => makeDrive(),
      getAssistant: () => assistant, getPackHost: () => packHost, getMemory: () => memory,
    });
    p.ingest(makeReport());
    let s = p.snapshot();
    assert.equal(s.emotion, null);
    assert.deepEqual(s.extensions, { enabled: [] });
    assert.equal(s.pending, null);
    assert.equal(s.threads, null);
    assert.equal(s.pack, null, "缺 packHost 时 pack 默认 null");
    assert.equal(s.env, null, "缺 packHost 时 env 默认 null");
    assistant = makeAssistant(); packHost = makePackHost(); memory = makeMemory();
    s = p.snapshot();
    assert.equal(s.emotion.label, "平静");
    assert.equal(s.extensions.enabled.length, 1);
    assert.deepEqual(s.threads, { open: 2, due: 1 });
    assert.equal(s.pack.id, "capricorn");
    assert.equal(s.env.manual, "focus");
    assert.ok(p.section().includes("情绪 平静"));
    assert.ok(p.section().includes("宠物包 小羯"));
    assert.ok(p.section().includes("情境 专注、雨天（手动）"));
  });

  it("getter 抛错不炸：退化为缺省字段，section 仍可生成", () => {
    const p = createBodyPercept({ now: () => T0, getAssistant: () => { throw new Error("boom"); }, getPackHost: () => { throw new Error("boom"); }, getMemory: () => { throw new Error("boom"); } });
    p.ingest(makeReport());
    const s = p.snapshot();
    assert.equal(s.emotion, null);
    assert.equal(s.threads, null);
    assert.equal(s.pack, null);
    assert.equal(s.env, null);
    assert.match(p.section(), /【身体】idle/);
    assert.match(p.section(), /剧情 无/);
    assert.equal(p.section().includes("宠物包"), false, "缺 packHost 不写宠物包行");
    assert.equal(p.section().includes("情境"), false, "缺 packHost 不写情境行");
  });

  it("story 的 paused 进度来自 storyLibrary；report 的 story 不带 line 且可用性取自 library", () => {
    const { p } = makePercept({
      getPackHost: () => ({
        extensionList: () => [], actions: () => [], config: {},
        storyLibrary: () => [{ key: "s1", title: "支线", total: 5, available: false, progress: { status: "paused", beat: 2, updatedAt: 7 } }],
      }),
    });
    p.ingest(makeReport());
    let s = p.snapshot();
    assert.deepEqual(s.story, { key: "s1", title: "支线", phase: "paused", index: 2, total: 5, available: false });
    assert.match(p.section(), /剧情 支线（已暂停，3\/5） · 当前不可播/);
    p.ingest(makeReport({ story: { key: "s1", title: "支线", phase: "playing", index: 0, total: 5 } }));
    s = p.snapshot();
    assert.equal(s.story.available, false);
    assert.equal("line" in s.story, false);
  });

  it("brief 缺失时 pending 回退 data-api 列表计数（只计数）", () => {
    const assistant = {
      brief: () => ({ scene: "home", sceneLabel: "家", sceneReason: "-", sceneConfidence: 0.5, emotion: null, mood: {}, weather: null, attention: { quietUntil: 0 } }),
      listCards: () => [{ status: "pending" }, { status: "done" }, { status: "snoozed" }],
      listEvents: () => [{ enabled: true }, { enabled: false }],
      listNotes: () => [{ id: "n1" }],
    };
    const { p } = makePercept({ getAssistant: () => assistant });
    p.ingest(makeReport());
    assert.deepEqual(p.snapshot().pending, { cards: 2, reminders: 1, notes: 1, pluginTasks: 0 });
  });
});

describe("settings / pluginTasks 摘要（B1 第一波）", () => {
  it("settings 读主 settings（quiet/tempoPreset）+ brief.settings（autoScene/frontmostApp/notifications）", () => {
    const { p } = makePercept({
      getSettings: () => ({ quiet: true, tempoPreset: "lively" }),
      getAssistant: () => makeAssistant({
        settings: { autoScene: false, frontmostApp: false, notifications: false, enabled: true, reminders: true },
      }),
    });
    p.ingest(makeReport());
    const s = p.snapshot();
    assert.deepEqual(s.settings, { quiet: true, tempoPreset: "lively", autoScene: false, frontmostApp: false, notifications: false });
    const text = p.section();
    assert.match(text, /偏好 安静 开 · 节奏 lively · 自动场景 关 · 前台感知 关 · 通知 关/);
    assert.ok(Buffer.byteLength(text, "utf8") <= MAX_SECTION_BYTES);
  });

  it("getSettings / brief.settings 缺失或坏值 → 安全默认（安静关 / normal / 其余开），不崩", () => {
    const defaults = { quiet: false, tempoPreset: "normal", autoScene: true, frontmostApp: true, notifications: true };
    // 缺失 getSettings / 返回 null / 未知 tempoPreset / getter 抛错 都回落默认值。
    const cases = [
      undefined,
      () => null,
      () => ({ tempoPreset: "warp" }),
      () => { throw new Error("boom"); },
    ];
    for (const getSettings of cases) {
      const { p } = makePercept(getSettings ? { getSettings } : {});
      p.ingest(makeReport());
      assert.deepEqual(p.snapshot().settings, defaults);
      assert.match(p.section(), /偏好 安静 关 · 节奏 normal · 自动场景 开 · 前台感知 开 · 通知 开/);
    }
  });

  it("pending.pluginTasks 只数 open 且非 pack: 的插件任务；缺失/抛错 getPluginManager 记 0", () => {
    const tasks = [
      { id: "t1", pluginId: "focus-timer", status: "open" },
      { id: "t2", pluginId: "focus-timer", status: "open" },
      { id: "t3", pluginId: "pack:capricorn", status: "open" },
      { id: "t4", pluginId: "focus-timer", status: "done" },
      { id: "t5", pluginId: "focus-timer", status: "failed" },
      { id: "t6", pluginId: "", status: "open" },
      { id: "t7", status: "open" },
    ];
    const { p } = makePercept({ getPluginManager: () => ({ listTasks: () => tasks }) });
    p.ingest(makeReport());
    const s = p.snapshot();
    assert.equal(s.pending.pluginTasks, 2);
    assert.match(p.section(), /待办 2 · 提醒 2 · 随手记 2 · 插件任务 2/);
    // 缺失 / 抛错 → 0，pending 仍带 pluginTasks 字段（不丢字段）
    for (const getPluginManager of [undefined, () => null, () => { throw new Error("boom"); }, () => ({ listTasks: () => { throw new Error("boom"); } })]) {
      const { p: p2 } = makePercept(getPluginManager ? { getPluginManager } : {});
      p2.ingest(makeReport());
      assert.equal(p2.snapshot().pending.pluginTasks, 0);
      assert.match(p2.section(), /插件任务 0/);
    }
  });

  it("只有 getPluginManager 也能生成 pending（其余计数 0），section 含 settings 行", () => {
    const p = createBodyPercept({
      now: () => T0,
      getPluginManager: () => ({ listTasks: () => [{ id: "t1", pluginId: "focus-timer", status: "open" }] }),
    });
    p.ingest(makeReport());
    const s = p.snapshot();
    assert.deepEqual(s.pending, { cards: 0, reminders: 0, notes: 0, pluginTasks: 1 });
    assert.deepEqual(s.settings, { quiet: false, tempoPreset: "normal", autoScene: true, frontmostApp: true, notifications: true });
    assert.match(p.section(), /偏好 安静 关 · 节奏 normal/);
    assert.match(p.section(), /插件任务 1/);
  });

  it("getSettings / getPluginManager 抛错不炸：默认设置 + pluginTasks 0", () => {
    const p = createBodyPercept({
      now: () => T0,
      getAssistant: () => makeAssistant(),
      getSettings: () => { throw new Error("boom"); },
      getPluginManager: () => { throw new Error("boom"); },
    });
    p.ingest(makeReport());
    const s = p.snapshot();
    assert.deepEqual(s.settings, { quiet: false, tempoPreset: "normal", autoScene: true, frontmostApp: true, notifications: true });
    assert.equal(s.pending.pluginTasks, 0);
    assert.match(p.section(), /【身体】idle/);
  });
});

describe("pack / env digest（B1 第三波）", () => {
  it("pack / env 只留白名单字段：不含 identity / targets / 路径 / envIssues / priority / overrideKeys", () => {
    const { p } = makePercept();
    p.ingest(makeReport());
    const s = p.snapshot();
    assert.deepEqual(Object.keys(s.pack).sort(), ["id", "language", "name", "skin"]);
    assert.deepEqual(Object.keys(s.env).sort(), ["active", "disabled", "manual"]);
    assert.deepEqual(Object.keys(s.env.active[0]).sort(), ["id", "name"]);
    const blob = JSON.stringify({ pack: s.pack, env: s.env });
    for (const bad of ["SECRET-IDENTITY", "SECRET-TARGET", "/Users/", "envIssues", "targets", "identity", "priority", "overrideKeys", "packs"]) {
      assert.equal(blob.includes(bad), false, `pack/env 不应含 ${bad}`);
    }
    assert.equal(p.section().includes("path"), false);
  });

  it("夹紧与上限：pack 字段 clip（40/30/40/20）；active ≤6、disabled ≤10、manual clip", () => {
    const envs = Array.from({ length: 9 }, (_, i) => ({ id: `e${i}`, name: `情境名称超长${i}号`.repeat(3), active: true }));
    envs.push({ id: "off", name: "停用项", active: false });
    const info = {
      packId: "p".repeat(60), packName: "名".repeat(60), skinId: "s".repeat(60), language: "l".repeat(60),
      manualEnv: "法".repeat(60),
      disabledEnvs: Array.from({ length: 14 }, (_, i) => `d${i}`),
      envs, activeEnvIds: envs.map((e) => e.id),
    };
    const p = createBodyPercept({ now: () => T0, getPackHost: () => ({ info: () => info }) });
    p.ingest(makeReport());
    const s = p.snapshot();
    assert.equal(s.pack.id.length, 40);
    assert.equal(s.pack.name.length, 30);
    assert.equal(s.pack.skin.length, 40);
    assert.equal(s.pack.language.length, 20);
    assert.equal(s.env.active.length, 6, "active 最多 6 个");
    assert.deepEqual(s.env.active.map((x) => x.id), ["e0", "e1", "e2", "e3", "e4", "e5"]);
    assert.equal(s.env.active[0].name.length, 24, "active[].name clip 24");
    assert.equal(s.env.disabled.length, 10, "disabled 最多 10 个");
    assert.deepEqual(s.env.disabled, ["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8", "d9"]);
    assert.equal(s.env.manual.length, 40);
    assert.ok(Buffer.byteLength(p.section(), "utf8") <= MAX_SECTION_BYTES);
  });

  it("超限时 pack/env 低优先（先于 settings 丢）：仍保留偏好等 digest，≤1024B", () => {
    const envs = Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, name: `环境名称很长${i}号`.repeat(3), active: true }));
    const info = {
      packId: "capricorn", packName: "超长宠物包名字".repeat(6), skinId: "s".repeat(40), language: "zh",
      manualEnv: "e0", disabledEnvs: ["e7", "e6", "e5", "e4", "e3", "e2", "e1", "e0"],
      envs, activeEnvIds: envs.map((e) => e.id),
    };
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `dlc-${i}`, name: `资料片名称超长${i}号`.repeat(4), enabled: true }));
    const p = createBodyPercept({
      now: () => T0,
      getDrive: () => makeDrive(),
      getAssistant: () => makeAssistant({
        sceneLabel: "场".repeat(50), sceneReason: "因".repeat(50),
        emotion: { key: "x", label: "情".repeat(50), valence: -0.2, arousal: 0.5, source: "baseline" },
        weather: { desc: "天".repeat(50), temp: -12, rain: true, snow: true },
        pending: Array.from({ length: 30 }, () => ({ id: "x" })),
      }),
      getMemory: () => ({ threads: () => [], dueThreads: () => [] }),
      getSettings: () => ({ quiet: false, tempoPreset: "normal" }),
      getPackHost: () => ({
        extensionList: () => many,
        storyLibrary: () => [{ key: "pack:capricorn:main", title: "剧".repeat(60), total: 4, available: true, progress: null }],
        actions: () => many.map((x) => ({ id: x.id, label: "动作".repeat(30), states: ["idle"] })),
        config: { animations: { idle: {} } },
        info: () => info,
      }),
    });
    p.ingest(makeReport({
      state: "st".repeat(30), action: { id: "a".repeat(50), label: "冲".repeat(50) },
      story: { key: "pack:capricorn:main", title: "剧".repeat(60), phase: "playing", index: 1, total: 4 },
    }));
    const full = p.snapshot();
    assert.equal(full.pack.name.length, 30);
    assert.equal(full.env.active.length, 6);
    const text = p.section();
    assert.ok(Buffer.byteLength(text, "utf8") <= MAX_SECTION_BYTES, `bytes=${Buffer.byteLength(text, "utf8")}`);
    assert.match(text, /偏好 安静 关/, "settings 不应先于 pack/env 被丢");
    assert.equal(text.includes("宠物包"), false, "超限时 pack 段先被丢");
    assert.equal(text.includes("情境"), false, "超限时 env 段先被丢");
  });

  it("缺省与回落：无 packId → pack null；无 env 字段 → env null；name 回落 packId；空 manualEnv → null；无 activeEnvIds 用 active 标记", () => {
    const base = { extensionList: () => [], actions: () => [], config: {}, storyLibrary: () => [] };
    const mk = (info) => {
      const p = createBodyPercept({ now: () => T0, getPackHost: () => ({ ...base, info: () => info }) });
      p.ingest(makeReport());
      return p.snapshot();
    };
    const s1 = mk({ packId: "capricorn", skinId: null, language: null, envs: [], activeEnvIds: [], manualEnv: null, disabledEnvs: [] });
    assert.equal(s1.pack.name, "capricorn", "name 缺失回落 packId");
    assert.equal(s1.pack.skin, "");
    assert.equal(s1.pack.language, "");
    assert.deepEqual(s1.env, { active: [], manual: null, disabled: [] });
    // 没有 activeEnvIds 时按 envs[].active 兜底。
    const s2 = mk({ packId: "capricorn", envs: [{ id: "focus", name: "专注", active: true }, { id: "night", name: "深夜", active: false }] });
    assert.deepEqual(s2.env.active, [{ id: "focus", name: "专注" }]);
    assert.equal(mk({ envs: [] }).pack, null, "没有 packId → pack null");
    assert.equal(mk({ packId: "capricorn" }).env, null, "info 里没有任何 env 字段 → env null");
  });

  it("info() 抛错 / 返回非对象 → pack/env null，不炸也不写 section 行", () => {
    for (const info of [() => { throw new Error("boom"); }, () => null, () => "x", () => [], () => 42]) {
      const p = createBodyPercept({ now: () => T0, getPackHost: () => ({ info, extensionList: () => [], actions: () => [], config: {}, storyLibrary: () => [] }) });
      p.ingest(makeReport());
      assert.equal(p.snapshot().pack, null);
      assert.equal(p.snapshot().env, null);
      assert.match(p.section(), /【身体】idle/);
      assert.equal(p.section().includes("宠物包"), false);
      assert.equal(p.section().includes("情境"), false);
    }
  });

  it("只有 pack 行没有 env 数据时，section 只写宠物包行（隐藏无数据的情境行）", () => {
    const p = createBodyPercept({ now: () => T0, getPackHost: () => ({ info: () => ({ packId: "capricorn", packName: "小羯", skinId: "default", language: "zh" }) }) });
    p.ingest(makeReport());
    const text = p.section();
    assert.match(text, /宠物包 小羯（皮肤 default · 语言 zh）/);
    assert.equal(text.includes("情境"), false);
  });
});
