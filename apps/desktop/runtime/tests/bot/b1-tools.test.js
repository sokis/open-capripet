"use strict";
// B1 第一波：10 个新 Bot 工具执行闭包（白名单设置 / 场景 / 心情 / 资料片 / 待办 / 随手记 / 插件任务）。
// 用真实 AssistantService + 轻量假 applyPetSetting / pluginManager / bodyActuator 覆盖：
// 正常路径、拒绝与无副作用、边界值、缺依赖。真实 bodyActuator 的 extensionSet 见 tests/body/actuator-b1.test.js。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AssistantService } = require("../../src/assistant/index.js");
const { KINDS } = require("../../src/assistant/inbox.js");
const { createBotRuntime } = require("../../src/bot/tools.js");

const NOW = new Date("2026-12-21T10:00:00+08:00");
const HIGH = ["pet_setting", "assistant_setting", "pet_scene", "pet_mood", "pet_extension_toggle"];
const LOW = ["todo_create", "note_create", "plugin_task_list", "plugin_task_complete", "plugin_task_fail"];
const ALL = [...HIGH, ...LOW];

function makeManager(tasks = []) {
  const calls = [];
  return {
    tasks, calls,
    list: () => [{ id: "focus-timer", name: "专注教练" }],
    listTasks: () => tasks.map((t) => ({ ...t })),
    completeTask: (id) => {
      calls.push(["completeTask", id]);
      const t = tasks.find((x) => x.id === id);
      if (!t || t.status !== "open") return false;
      t.status = "done";
      return true;
    },
    failTask: (id) => {
      calls.push(["failTask", id]);
      const t = tasks.find((x) => x.id === id);
      if (!t || t.status !== "open") return false;
      t.status = "failed";
      return true;
    },
  };
}

function seedTasks() {
  return [
    { id: "t-open-1", pluginId: "focus-timer", title: "专注 25 分钟", status: "open", dueAt: NOW.getTime() + 60000 },
    { id: "t-open-2", pluginId: "uninstalled-plugin", title: "未安装插件的任务", status: "open", dueAt: null },
    { id: "t-done", pluginId: "focus-timer", title: "已经完成", status: "done", dueAt: null },
    { id: "t-failed", pluginId: "focus-timer", title: "已经失败", status: "failed", dueAt: null },
    { id: "host-1", pluginId: "pack:capricorn", title: "宿主任务", status: "open", dueAt: null },
  ];
}

function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-b1-"));
  const assistant = opts.assistant !== undefined
    ? opts.assistant
    : new AssistantService({ userDataDir: dir, ctx: { log: () => {}, selfApp: ["test"] }, now: () => new Date(NOW) });
  const applyCalls = [];
  const applyPetSetting = opts.applyPetSetting !== undefined
    ? opts.applyPetSetting
    : ((key, value) => { applyCalls.push([key, value]); return { ok: true }; });
  const runtime = createBotRuntime({
    userData: dir, approvals: null, log: () => {},
    getAssistant: () => assistant,
    bodyActuator: opts.actuator,
    applyPetSetting,
    getPluginManager: () => opts.manager,
  });
  const def = (name) => runtime.defs.find((d) => d.name === name);
  return { dir, assistant, runtime, def, applyCalls };
}

const E = (code) => (e) => e && e.code === code;

test("B1 注册面：10 个新工具都在 defs 里；高风险 high/ask 不可本会话允许，低风险 low/allow", () => {
  const { runtime } = setup();
  const defs = runtime.defs.filter((d) => ALL.includes(d.name));
  assert.deepEqual(defs.map((d) => d.name).sort(), [...ALL].sort());
  for (const name of HIGH) {
    const d = runtime.describe(name, {});
    assert.equal(d.risk, "high", name);
    assert.equal(d.policy, "ask", name);
    assert.equal(d.canSession, false, name);
  }
  for (const name of LOW) {
    const d = runtime.describe(name, {});
    assert.equal(d.risk, "low", name);
    assert.equal(d.policy, "allow", name);
  }
});

// ---------- pet_setting ----------

test("pet_setting：布尔字符串/布尔值归一后只走 applyPetSetting；tempoPreset 枚举；不直接改设置文件", async () => {
  const { def, applyCalls, dir } = setup();
  assert.deepEqual(await def("pet_setting").run({ key: "quiet", value: "true" }), { ok: true, key: "quiet", value: true });
  assert.deepEqual(await def("pet_setting").run({ key: "hud", value: "false" }), { ok: true, key: "hud", value: false });
  assert.deepEqual(await def("pet_setting").run({ key: "roam", value: true }), { ok: true, key: "roam", value: true });
  assert.deepEqual(await def("pet_setting").run({ key: "micro", value: false }), { ok: true, key: "micro", value: false });
  assert.deepEqual(await def("pet_setting").run({ key: "tempoPreset", value: "lively" }), { ok: true, key: "tempoPreset", value: "lively" });
  for (const key of ["aware", "autoPanel", "threeD", "tech", "monitor", "ringOnDoubleClick"]) {
    const r = await def("pet_setting").run({ key, value: "true" });
    assert.deepEqual(r, { ok: true, key, value: true });
  }
  assert.deepEqual(applyCalls.slice(0, 5), [
    ["quiet", true], ["hud", false], ["roam", true], ["micro", false], ["tempoPreset", "lively"],
  ]);
  assert.equal(applyCalls.length, 11);
  assert.ok(applyCalls.every(([, value]) => typeof value === "boolean" || value === "lively"), "传给 applyPetSetting 的布尔值必须已归一成 boolean");
  // 工具自己不落盘（写路径只有 applyPetSetting 单源）
  assert.equal(fs.existsSync(path.join(dir, "pet-settings.json")), false);
});

test("pet_setting：禁止项（窗口置顶/穿透/尺寸无上限）与未知 key 抛 E_PET_SETTING；坏值 E_ARGS；均无副作用", async () => {
  const { def, applyCalls } = setup();
  for (const key of ["alwaysOnTop", "clickThrough", "petSizeUnlimited"]) {
    await assert.rejects(async () => def("pet_setting").run({ key, value: "true" }), (e) => {
      assert.equal(e.code, "E_PET_SETTING", key);
      assert.match(e.message, /只能由用户自己/);
      assert.match(e.message, /窗口置顶/);
      assert.match(e.message, /鼠标穿透/);
      assert.match(e.message, /尺寸无上限/);
      return true;
    });
    await assert.rejects(async () => def("pet_setting").run({ key, value: true }), E("E_PET_SETTING"));
  }
  for (const key of ["webhook", "notifications", "enabled", "alwaysOnTop2", ""]) {
    await assert.rejects(async () => def("pet_setting").run({ key, value: "true" }), E("E_PET_SETTING"));
  }
  for (const [key, value] of [["quiet", "yes"], ["quiet", 1], ["quiet", null], ["quiet", undefined], ["tempoPreset", "fast"], ["tempoPreset", ""], ["tempoPreset", true], ["tempoPreset", 1]]) {
    await assert.rejects(async () => def("pet_setting").run({ key, value }), E("E_ARGS"), `${key}=${String(value)}`);
  }
  assert.deepEqual(applyCalls, [], "被拒的调用不得触达 applyPetSetting");
});

test("pet_setting：applyPetSetting 失败/抛错/缺失分别映射 E_PET_SETTING / E_ARGS，不谎报成功", async () => {
  const unknown = setup({ applyPetSetting: () => ({ ok: false, error: "unknown-setting" }) });
  await assert.rejects(async () => unknown.def("pet_setting").run({ key: "quiet", value: "true" }), E("E_PET_SETTING"));
  const bad = setup({ applyPetSetting: () => ({ ok: false, error: "bad-value" }) });
  await assert.rejects(async () => bad.def("pet_setting").run({ key: "tempoPreset", value: "calm" }), E("E_ARGS"));
  const boom = setup({ applyPetSetting: () => { throw new Error("disk-full"); } });
  await assert.rejects(async () => boom.def("pet_setting").run({ key: "quiet", value: "true" }), (e) => {
    assert.equal(e.code, "E_PET_SETTING");
    assert.match(e.message, /disk-full/);
    return true;
  });
  const missing = setup({ applyPetSetting: null });
  await assert.rejects(async () => missing.def("pet_setting").run({ key: "quiet", value: "true" }), E("E_PET_SETTING"));
});

// ---------- assistant_setting ----------

test("assistant_setting：白名单 6 项布尔开关写到 assistant.settings；未知 key / 非布尔拒绝且不改设置", async () => {
  const { def, assistant } = setup();
  for (const key of ["reminders", "weather", "notifications", "systemNotify", "autoScene", "frontmostApp"]) {
    assert.equal(assistant.settings[key], true, `${key} 默认应为 true`);
    const r = await def("assistant_setting").run({ key, value: false });
    assert.deepEqual(r, { ok: true, key, value: false });
    assert.equal(assistant.settings[key], false, `${key} 应写入 assistant.settings`);
  }
  const back = await def("assistant_setting").run({ key: "frontmostApp", value: true });
  assert.deepEqual(back, { ok: true, key: "frontmostApp", value: true });
  assert.equal(assistant.settings.frontmostApp, true);

  const snapshot = JSON.stringify(assistant.settings);
  for (const key of ["webhook", "mail", "enabled", "maxCards", "quiet", "quietHours", ""]) {
    await assert.rejects(async () => def("assistant_setting").run({ key, value: false }), E("E_ASSISTANT_SETTING"));
  }
  for (const value of ["true", "false", 1, 0, null, undefined, {}]) {
    await assert.rejects(async () => def("assistant_setting").run({ key: "reminders", value }), E("E_ARGS"), String(value));
  }
  assert.equal(JSON.stringify(assistant.settings), snapshot, "被拒调用不得改任何设置");
});

test("assistant_setting：无助理 / assistant 未就绪抛 E_ASSISTANT", async () => {
  await assert.rejects(async () => setup({ assistant: null }).def("assistant_setting").run({ key: "reminders", value: true }), E("E_ASSISTANT"));
  const partial = setup({ assistant: { listCards: () => [] } });
  await assert.rejects(async () => partial.def("assistant_setting").run({ key: "reminders", value: true }), E("E_ASSISTANT"));
});

// ---------- pet_scene ----------

test("pet_scene：set 校验 brief().scenes；minutes 1–720 整数（默认 120，不静默夹紧）；auto 走 clearScene", async () => {
  const { def, assistant } = setup();
  const scenes = assistant.brief().scenes;
  const ids = scenes.map((s) => s.id);
  assert.ok(ids.includes("home") && ids.includes("work"));

  const set = await def("pet_scene").run({ action: "set", scene: "work", minutes: 30 });
  assert.equal(set.ok, true);
  assert.equal(set.action, "set");
  assert.equal(set.scene, "work");
  assert.equal(set.label, scenes.find((s) => s.id === "work").label);
  assert.equal(set.until, NOW.getTime() + 30 * 60000);
  assert.equal(assistant.brief().manual, true);
  assert.equal(assistant.brief().scene, "work");
  assert.equal(assistant.manual.scene, "work");

  const dflt = await def("pet_scene").run({ action: "set", scene: "home" });
  assert.equal(dflt.ok, true);
  assert.equal(dflt.until, NOW.getTime() + 120 * 60000);
  assert.equal(assistant.manual.scene, "home");

  const min = await def("pet_scene").run({ action: "set", scene: "leisure", minutes: 1 });
  assert.equal(min.until, NOW.getTime() + 60000);
  const max = await def("pet_scene").run({ action: "set", scene: "rest", minutes: 720 });
  assert.equal(max.until, NOW.getTime() + 720 * 60000);
  assert.equal(assistant.manual.scene, "rest");

  // 非法 minutes 不得改当前手动场景（不静默夹紧）
  const before = { ...assistant.manual };
  for (const minutes of [0, 721, -1, 1.5, "30", null, true, NaN, Infinity]) {
    await assert.rejects(async () => def("pet_scene").run({ action: "set", scene: "work", minutes }), E("E_ARGS"), String(minutes));
  }
  assert.deepEqual(assistant.manual, before);

  const auto = await def("pet_scene").run({ action: "auto" });
  assert.equal(auto.ok, true);
  assert.equal(auto.action, "auto");
  assert.equal(auto.auto, true);
  assert.equal(assistant.brief().manual, false);
  assert.equal(assistant.manual.scene, null);

  await assert.rejects(async () => def("pet_scene").run({ action: "set", scene: "nope" }), (e) => {
    assert.equal(e.code, "E_ARGS");
    for (const id of ids) assert.ok(e.message.includes(id), `未知 scene 的错误应带可用 id：${id}`);
    return true;
  });
  await assert.rejects(async () => def("pet_scene").run({ action: "set" }), E("E_ARGS"));
  await assert.rejects(async () => def("pet_scene").run({ action: "clear" }), E("E_ARGS"));
  await assert.rejects(async () => def("pet_scene").run({}), E("E_ARGS"));
  await assert.rejects(async () => setup({ assistant: null }).def("pet_scene").run({ action: "auto" }), E("E_ASSISTANT"));
});

// ---------- pet_mood ----------

test("pet_mood：set 校验 brief().moods；auto 走 clearMood；未知 mood 带可用 id；非法 action 拒绝", async () => {
  const { def, assistant } = setup();
  const moods = assistant.brief().moods;
  assert.ok(moods.includes("很好"), "默认心情应含 很好");

  const set = await def("pet_mood").run({ action: "set", mood: "很好" });
  assert.equal(set.ok, true);
  assert.equal(set.action, "set");
  assert.equal(set.mood, "很好");
  assert.equal(set.manual, true);
  assert.equal(typeof set.label, "string");
  assert.equal(assistant.brief().mood.manual, "很好");
  assert.equal(assistant.manualMood.key, "很好");

  const auto = await def("pet_mood").run({ action: "auto" });
  assert.equal(auto.ok, true);
  assert.equal(auto.action, "auto");
  assert.equal(auto.manual, false);
  assert.equal(assistant.manualMood, null);
  assert.ok(auto.mood === null || typeof auto.mood === "string");

  await assert.rejects(async () => def("pet_mood").run({ action: "set", mood: "不存在的开心" }), (e) => {
    assert.equal(e.code, "E_ARGS");
    for (const m of moods) assert.ok(e.message.includes(m), `未知 mood 的错误应带可用 id：${m}`);
    return true;
  });
  await assert.rejects(async () => def("pet_mood").run({ action: "set" }), E("E_ARGS"));
  await assert.rejects(async () => def("pet_mood").run({ action: "clear" }), E("E_ARGS"));
  await assert.rejects(async () => def("pet_mood").run({}), E("E_ARGS"));
  await assert.rejects(async () => setup({ assistant: null }).def("pet_mood").run({ action: "auto" }), E("E_ASSISTANT"));
  await assert.rejects(async () => setup({ assistant: { listCards: () => [] } }).def("pet_mood").run({ action: "auto" }), E("E_ASSISTANT"));
});

// ---------- pet_extension_toggle ----------

test("pet_extension_toggle：走 bodyActuator.extensionSet；成功/幂等/失败原样保留 rolledBack；参数错不调 actuator；缺依赖 E_EXTENSION", async () => {
  const calls = [];
  let result = {
    ok: true, id: "poseidon-dlc", enabled: true, unchanged: false,
    extensions: [{ id: "poseidon-dlc", name: "海王·海底", enabled: true }],
  };
  const actuator = { extensionSet: async (id, enabled) => { calls.push([id, enabled]); return result; } };
  const { def } = setup({ actuator });

  const ok = await def("pet_extension_toggle").run({ id: " poseidon-dlc ", enabled: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.id, "poseidon-dlc");
  assert.equal(ok.enabled, true);
  assert.equal(ok.unchanged, false);
  assert.deepEqual(ok.extensions, [{ id: "poseidon-dlc", name: "海王·海底", enabled: true }]);
  assert.deepEqual(calls, [["poseidon-dlc", true]]);

  result = { ok: true, id: "poseidon-dlc", enabled: true, unchanged: true };
  const same = await def("pet_extension_toggle").run({ id: "poseidon-dlc", enabled: true });
  assert.equal(same.ok, true);
  assert.equal(same.unchanged, true);
  assert.equal(same.extensions, undefined);

  result = { ok: false, code: "E_EXTENSION", message: "切换资料片失败：renderer-not-ready", rolledBack: true };
  const failed = await def("pet_extension_toggle").run({ id: "poseidon-dlc", enabled: false });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "E_EXTENSION");
  assert.equal(failed.rolledBack, true);
  assert.match(failed.message, /renderer-not-ready/);

  result = { ok: false, code: "E_EXTENSION", message: "没有这个资料片 id" };
  const noRollback = await def("pet_extension_toggle").run({ id: "poseidon-dlc", enabled: false });
  assert.equal(noRollback.ok, false);
  assert.equal(noRollback.rolledBack, undefined);

  // 参数校验：不调 actuator
  const before = calls.length;
  await assert.rejects(async () => def("pet_extension_toggle").run({ id: "", enabled: true }), E("E_ARGS"));
  await assert.rejects(async () => def("pet_extension_toggle").run({ id: "   ", enabled: true }), E("E_ARGS"));
  await assert.rejects(async () => def("pet_extension_toggle").run({ id: "x".repeat(65), enabled: true }), E("E_ARGS"));
  await assert.rejects(async () => def("pet_extension_toggle").run({ id: "poseidon-dlc", enabled: "true" }), E("E_ARGS"));
  await assert.rejects(async () => def("pet_extension_toggle").run({ id: "poseidon-dlc" }), E("E_ARGS"));
  assert.equal(calls.length, before, "参数错不得调用 extensionSet");

  // actuator 抛错 → E_EXTENSION，不把异常原样漏给模型
  const throwing = setup({ actuator: { extensionSet: async () => { throw new Error("kaboom"); } } });
  await assert.rejects(async () => throwing.def("pet_extension_toggle").run({ id: "poseidon-dlc", enabled: true }), (e) => {
    assert.equal(e.code, "E_EXTENSION");
    assert.match(e.message, /kaboom/);
    return true;
  });
  // 无 actuator / 无方法
  await assert.rejects(async () => setup({}).def("pet_extension_toggle").run({ id: "poseidon-dlc", enabled: true }), E("E_EXTENSION"));
  await assert.rejects(async () => setup({ actuator: {} }).def("pet_extension_toggle").run({ id: "poseidon-dlc", enabled: true }), E("E_EXTENSION"));
});

// ---------- todo_create ----------

test("todo_create：经 assistant.push(raw,'bot') 进同一份待办；kind=task/source=bot；唯一 id；同 title+body 幂等不重复", async () => {
  const { def, assistant, dir } = setup();
  const r1 = await def("todo_create").run({ title: "  B1 待办甲  ", body: "  说明  ", priority: "high" });
  assert.equal(r1.ok, true);
  assert.match(r1.card.id, /^bot-/);
  assert.equal(r1.card.title, "B1 待办甲");
  assert.equal(r1.card.kind, "task");
  assert.equal(r1.card.priority, "high");
  assert.equal(r1.card.status, "pending");
  assert.equal(typeof r1.notice, "string");
  assert.equal(r1.duplicate, undefined);

  const card = assistant.listCards().find((x) => x.id === r1.card.id);
  assert.ok(card, "应在 assistant.listCards() 里");
  assert.equal(card.kind, "task");
  assert.equal(card.source, "bot");
  assert.equal(card.sender, "小羯");
  assert.equal(card.title, "B1 待办甲");
  assert.equal(card.body, "说明");
  assert.equal(card.priority, "high");
  assert.deepEqual(card.actions.map((a) => (typeof a === "string" ? a : a.type)), ["done", "dismiss"]);

  // 相同 title+body 再建：返回同一张卡，不重复 push（inbox fingerprint 的唯一 id 挡不住这种重复）
  const dup = await def("todo_create").run({ title: "B1 待办甲", body: "说明", priority: "low" });
  assert.equal(dup.ok, true);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.card.id, r1.card.id);
  assert.equal(dup.card.priority, "high", "幂等返回的是已有卡片");
  assert.equal(assistant.listCards().find((x) => x.id === dup.card.id).sender, "小羯");
  assert.equal(assistant.listCards().filter((x) => x.title === "B1 待办甲").length, 1);
  assert.match(dup.notice, /没有重复创建/);

  // 不同 title / 不同 body 仍新建，id 唯一
  const r2 = await def("todo_create").run({ title: "B1 待办乙" });
  assert.equal(r2.ok, true);
  assert.notEqual(r2.card.id, r1.card.id);
  assert.equal(r2.card.priority, "normal");
  const r3 = await def("todo_create").run({ title: "B1 待办甲", body: "另一段说明" });
  assert.equal(r3.ok, true);
  assert.notEqual(r3.card.id, r1.card.id);
  assert.equal(assistant.listCards().filter((x) => x.kind === "task").length, 3);

  // 同一份 cards.json 落盘
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "assistant", "cards.json"), "utf8"));
  assert.ok(saved.some((x) => x.id === r1.card.id && x.source === "bot" && x.kind === "task" && x.title === "B1 待办甲"));

  // 幂等只在「未终结」时生效：完成后可以重新创建同内容待办
  assert.equal(assistant.act(r1.card.id, "done").ok, true);
  const again = await def("todo_create").run({ title: "B1 待办甲", body: "说明" });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, undefined);
  assert.notEqual(again.card.id, r1.card.id);

  // 校验失败无副作用
  const count = assistant.listCards().length;
  for (const args of [
    { title: "   " }, { title: "x".repeat(161) }, { title: "ok", body: "x".repeat(601) },
    { title: "ok", priority: "critical" }, {}, { title: null },
  ]) {
    await assert.rejects(async () => def("todo_create").run(args), E("E_ARGS"), JSON.stringify(args).slice(0, 60));
  }
  assert.equal(assistant.listCards().length, count);

  // 边界 160 / 600 允许
  const long = await def("todo_create").run({ title: "x".repeat(160), body: "y".repeat(600), priority: "urgent" });
  assert.equal(long.ok, true);
  assert.equal(long.card.title.length, 160);
  assert.equal(long.card.priority, "urgent");
});

test("todo_create：push 返回 false / 列表找不到 → E_TODO_NOT_ADDED；无助理 E_ASSISTANT", async () => {
  const noPush = setup({ assistant: { listCards: () => [], push: () => false } });
  await assert.rejects(async () => noPush.def("todo_create").run({ title: "不会加上" }), E("E_TODO_NOT_ADDED"));
  const throws = setup({ assistant: { listCards: () => [], push: () => { throw new Error("boom"); } } });
  await assert.rejects(async () => throws.def("todo_create").run({ title: "push 抛错" }), E("E_TODO_NOT_ADDED"));
  const ghost = setup({ assistant: { listCards: () => [], push: () => true } });
  await assert.rejects(async () => ghost.def("todo_create").run({ title: "幽灵" }), E("E_TODO_NOT_ADDED"));
  await assert.rejects(async () => setup({ assistant: null }).def("todo_create").run({ title: "x" }), E("E_ASSISTANT"));
});

test("assistant.push 语义：notifications=false 仅放行 internal/bot；bot 仍走去重与 quiet gate；todo_create 落账但不弹卡", async () => {
  assert.ok(KINDS.has("task"), "inbox KINDS 必须包含 task，否则 push 会把 kind 降级成 notification");
  const { def, assistant } = setup();
  const cards = [];
  assistant.on("card", (c) => cards.push(c));

  // notifications=false：webhook/mail 等入站被总开关挡住
  assistant.settings.notifications = false;
  assert.equal(assistant.push({ id: "n-web", title: "入站被关" }, "webhook"), false);
  assert.equal(assistant.push({ id: "n-mail", title: "邮件被关", kind: "mail" }, "mail"), false);

  // bot 例外：仍可建待办（source=bot/kind=task）
  const r = await def("todo_create").run({ title: "免打扰也建" });
  assert.equal(r.ok, true);
  const card = assistant.listCards().find((x) => x.id === r.card.id);
  assert.ok(card && card.source === "bot" && card.kind === "task");
  assert.equal(cards.some((c) => c.id === r.card.id), true, "未静音时应走 showCard");

  // 同一 raw 连投两次 → 第二次被 inbox 去重挡住（bot 不是去重后门）
  const raw = { id: "bot-dedupe", kind: "task", title: "重复待办" };
  assert.equal(assistant.push(raw, "bot"), true);
  assert.equal(assistant.push(raw, "bot"), false);

  // internal 仍放行（既有语义）
  assert.equal(assistant.push({ id: "n-int", title: "内部" }, "internal"), true);

  // quiet gate：quiet=true 时 bot 待办照样落账、返回 true，但不立刻弹卡（进 cardQueue 等免打扰结束）
  cards.length = 0;
  assistant.settings.quiet = true;
  const q = await def("todo_create").run({ title: "安静时的待办" });
  assert.equal(q.ok, true);
  assert.equal(cards.length, 0, "quiet 时不得立刻弹卡");
  assert.ok(assistant.cardQueue.includes(q.card.id), "quiet 时卡片应进入待弹队列");
  assert.ok(assistant.listCards().some((x) => x.id === q.card.id && x.source === "bot"), "quiet 只是延后展示，待办照样落账");
  assistant.settings.quiet = false;
  // quiet 下相同 title+body 也幂等，不会再堆一张
  const q2 = await def("todo_create").run({ title: "安静时的待办" });
  assert.equal(q2.duplicate, true);
  assert.equal(q2.card.id, q.card.id);
});

// ---------- note_create ----------

test("note_create：走 assistant.addNote；trim / ≤160；空/全空白 E_NOTE_EMPTY 先抛且不落盘；无助理 E_ASSISTANT", async () => {
  const { def, assistant, dir } = setup();
  const r = await def("note_create").run({ text: "  买牛奶  " });
  assert.equal(r.ok, true);
  assert.equal(r.note.text, "买牛奶");
  assert.equal(r.note.done, false);
  assert.ok(r.note.id && typeof r.note.at === "number");
  assert.equal(r.note.doneAt, undefined);
  const notes = assistant.listNotes({ includeDone: true });
  assert.ok(notes.some((n) => n.id === r.note.id && n.text === "买牛奶"));

  const before = notes.length;
  for (const text of ["", "   ", "\n\t", null, undefined]) {
    await assert.rejects(async () => def("note_create").run({ text }), E("E_NOTE_EMPTY"), String(text));
  }
  assert.equal(assistant.listNotes({ includeDone: true }).length, before, "空文本不得新增随手记");

  // >160 截到 160（addNote 同源上限），不报错也不丢记录
  const long = await def("note_create").run({ text: "长".repeat(200) });
  assert.equal(long.ok, true);
  assert.equal(long.note.text.length, 160);
  assert.equal(assistant.listNotes({ includeDone: true }).find((n) => n.id === long.note.id).text.length, 160);

  // 与 assistant 同一份 notes.json
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "assistant", "notes.json"), "utf8"));
  assert.ok(saved.notes.some((n) => n.id === r.note.id && n.text === "买牛奶"));

  // 空文本先于助理检查；有内容但无助理 → E_ASSISTANT
  await assert.rejects(async () => setup({ assistant: null }).def("note_create").run({ text: "  " }), E("E_NOTE_EMPTY"));
  await assert.rejects(async () => setup({ assistant: null }).def("note_create").run({ text: "有内容" }), E("E_ASSISTANT"));
});

// ---------- plugin_task_* ----------

test("plugin_task_list：默认只列 open 插件任务、排除 pack: 宿主任务；include_done 含已结束；最多 50；pluginName 映射+fallback", async () => {
  const manager = makeManager(seedTasks());
  const { def } = setup({ manager });
  const open = await def("plugin_task_list").run({});
  assert.equal(open.ok, true);
  assert.deepEqual(open.tasks.map((t) => t.id), ["t-open-1", "t-open-2"]);
  assert.deepEqual(open.tasks[0], {
    id: "t-open-1", pluginId: "focus-timer", pluginName: "专注教练",
    title: "专注 25 分钟", status: "open", dueAt: NOW.getTime() + 60000,
  });
  assert.equal(open.tasks[1].pluginName, "uninstalled-plugin", "未安装插件用 pluginId fallback");
  assert.equal(open.tasks[1].dueAt, null);
  assert.equal(typeof open.notice, "string");

  const all = await def("plugin_task_list").run({ include_done: true });
  assert.deepEqual(all.tasks.map((t) => t.id), ["t-open-1", "t-open-2", "t-done", "t-failed"]);
  assert.ok(all.tasks.every((t) => !t.pluginId.startsWith("pack:")), "宿主任务永不列入");

  // 最多 50 条（且宿主任 务不算名额）
  const many = [];
  for (let i = 0; i < 60; i++) many.push({ id: `m-${String(i).padStart(2, "0")}`, pluginId: "bulk", title: `任务${i}`, status: "open", dueAt: null });
  many.push({ id: "host-x", pluginId: "pack:x", title: "宿主", status: "open", dueAt: null });
  const capped = await setup({ manager: makeManager(many) }).def("plugin_task_list").run({});
  assert.equal(capped.tasks.length, 50);
  assert.ok(capped.tasks.every((t) => t.id.startsWith("m-")));

  // 无 manager / manager 无 listTasks → E_PLUGIN_UNAVAILABLE
  await assert.rejects(async () => setup({}).def("plugin_task_list").run({}), E("E_PLUGIN_UNAVAILABLE"));
  await assert.rejects(async () => setup({ manager: {} }).def("plugin_task_list").run({}), E("E_PLUGIN_UNAVAILABLE"));
});

test("plugin_task_complete / fail：只操作 open 插件任务；找不到、已终结、宿主任务（pack:）拒绝且无副作用", async () => {
  const manager = makeManager(seedTasks());
  const { def } = setup({ manager });

  const done = await def("plugin_task_complete").run({ id: "t-open-1" });
  assert.equal(done.ok, true);
  assert.equal(done.id, "t-open-1");
  assert.equal(done.status, "done");
  assert.equal(done.task.status, "done");
  assert.equal(done.task.pluginName, "专注教练");
  assert.equal(done.task.id, "t-open-1");
  assert.equal(manager.tasks.find((t) => t.id === "t-open-1").status, "done");
  assert.deepEqual(manager.calls, [["completeTask", "t-open-1"]]);

  const failed = await def("plugin_task_fail").run({ id: "t-open-2" });
  assert.equal(failed.ok, true);
  assert.equal(failed.id, "t-open-2");
  assert.equal(failed.status, "failed");
  assert.equal(failed.task.status, "failed");
  assert.equal(failed.task.pluginName, "uninstalled-plugin");
  assert.deepEqual(manager.calls[1], ["failTask", "t-open-2"]);

  const snapshot = JSON.stringify(manager.tasks);
  const callCount = manager.calls.length;
  // 找不到 / 已终结 / 宿主任务 / 空 id 全部 E_PLUGIN_TASK，且不得调用 manager 的写方法
  const bad = [
    ["plugin_task_complete", "missing"], ["plugin_task_fail", "missing"],
    ["plugin_task_complete", "host-1"], ["plugin_task_fail", "host-1"],
    ["plugin_task_complete", "t-done"], ["plugin_task_fail", "t-failed"],
    ["plugin_task_complete", "t-open-2"], ["plugin_task_fail", "t-open-1"],
    ["plugin_task_complete", ""], ["plugin_task_fail", "  "],
    ["plugin_task_complete", undefined], ["plugin_task_fail", 123],
  ];
  for (const [name, id] of bad) {
    await assert.rejects(async () => def(name).run({ id }), E("E_PLUGIN_TASK"), `${name} ${String(id)}`);
  }
  await assert.rejects(async () => def("plugin_task_complete").run({}), E("E_PLUGIN_TASK"));
  assert.equal(JSON.stringify(manager.tasks), snapshot, "失败不得改任何任务（宿主任务也不能被顺手完成）");
  assert.equal(manager.calls.length, callCount, "失败不得调用 completeTask/failTask");

  // 全都被拒后再列：open 插件任务已清空，但宿主任务仍在内部列表且不可操作
  const list = await def("plugin_task_list").run({});
  assert.deepEqual(list.tasks.map((t) => t.id), []);
  assert.equal(manager.tasks.find((t) => t.id === "host-1").status, "open");

  await assert.rejects(async () => setup({}).def("plugin_task_complete").run({ id: "t-open-1" }), E("E_PLUGIN_UNAVAILABLE"));
  await assert.rejects(async () => setup({}).def("plugin_task_fail").run({ id: "t-open-1" }), E("E_PLUGIN_UNAVAILABLE"));
});
