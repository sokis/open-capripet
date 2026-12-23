"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildTools } = require("../../src/ai/session.js");
const { createBotRuntime } = require("../../src/bot/tools.js");
const contracts = require("../../src/bot/tool-contracts.js");
const { TOOL_HINT_LIST } = require("../../src/bot/skills.js");
const { TOOL_LABELS, labelFor } = require("../../src/companion/worklog.js");

function botRuntime() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-contracts-"));
  const rt = createBotRuntime({ userData: dir, approvals: null, log: () => {} });
  rt._dir = dir;
  return rt;
}

describe("工具契约注册表：一份元数据", () => {
  it("76 个名义工具与 buildTools + bot.defs 的并集一一对应（含 meta capability_search）", () => {
    const t = contracts.listToolContracts();
    assert.equal(t.length, 76);
    const names = new Set(t.map((x) => x.name));
    assert.equal(names.size, 76);
    const built = buildTools(
      { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }) },
      { count: 0, sayTexts: [], actionTypes: [] },
      { propose: () => ({ ok: false }), addThread: () => ({ ok: false }), setQuiet: () => ({ ok: false }), clearQuiet: () => ({ ok: true }) },
    ).map((x) => x.name);
    const bot = botRuntime().defs.map((x) => x.name);
    assert.deepEqual([...new Set([...built, ...bot])].sort(), [...names].sort());
  });

  it("每条都有 label / description / risk / policy / object schema", () => {
    for (const c of contracts.listToolContracts()) {
      assert.ok(c.name && c.label && c.description, c.name);
      assert.ok(["low", "medium", "high"].includes(c.risk), c.name);
      assert.ok(["allow", "ask"].includes(c.policy), c.name);
      assert.equal(c.parameters.type, "object", c.name);
      assert.equal(typeof c.parameters.properties, "object", c.name);
      assert.equal("source" in c, false, "source 是 run 的事，不进静态契约");
      assert.equal("validateToolArgs" in contracts, false, "不自写 schema 校验器");
    }
  });

  it("skills 提示、worklog 标签从契约派生，不再缺工具", () => {
    assert.deepEqual(new Set(TOOL_HINT_LIST), new Set(contracts.listToolContracts().map((c) => c.name)));
    assert.equal(TOOL_HINT_LIST.includes("skill_create"), true);
    for (const name of ["routine_list", "routine_update", "routine_run", "routine_cancel",
      "skill_list", "skill_update", "skill_use", "skill_remove",
      "plugin_list", "plugin_logs", "plugin_set_enabled",
      "worklog_list", "run_list", "automation_list",
      "assistant_rule_list", "assistant_rule_update",
      "voice_status", "voice_speak", "voice_auto_read", "inbound_status",
      "location_get", "location_set", "card_action", "ai_status",
      "pet_pack_info", "pet_pack_switch", "pet_env_info", "pet_env_set"]) {
      assert.equal(TOOL_HINT_LIST.includes(name), true, name);
    }
    assert.equal(labelFor("screen_capture"), "截屏给模型看");
    assert.equal(labelFor("routine_create"), "提议新建例程");
    assert.equal(labelFor("skill_create"), "提议保存技能");
    assert.equal(labelFor("routine_update"), "修改例程");
    assert.equal(labelFor("skill_remove"), "删除技能模板");
    assert.equal(labelFor("plugin_set_enabled"), "启停插件");
    assert.equal(labelFor("worklog_list"), "查看工作日志");
    assert.equal(labelFor("run_list"), "查看运行回执");
    assert.equal(labelFor("automation_list"), "查看自动化触发器");
    assert.equal(labelFor("assistant_rule_list"), "查看提醒规则");
    assert.equal(labelFor("assistant_rule_update"), "修改提醒规则");
    assert.equal(labelFor("voice_speak"), "朗读一句话");
    assert.equal(labelFor("voice_auto_read"), "切换自动朗读");
    assert.equal(labelFor("inbound_status"), "查看入站状态");
    assert.equal(labelFor("card_action"), "操作卡片");
    assert.equal(labelFor("ai_status"), "查看 AI 状态");
    assert.equal(labelFor("pet_pack_switch"), "切换宠物包/皮肤");
    assert.equal(labelFor("pet_env_set"), "设置情境");
    assert.equal(Object.keys(TOOL_LABELS).length, 76);
    assert.equal(TOOL_LABELS.capability_search, "搜索能力");
    assert.equal(TOOL_LABELS.pet_play_action, "播放动作");
  });

  it("风险 / canSession 与 scope 派生正确", () => {
    const cap = contracts.toolContract("screen_capture");
    assert.deepEqual(cap.requires, ["images"]);
    assert.equal(contracts.canSession(cap), false);
    assert.equal(contracts.canSession(contracts.toolContract("open_url")), true);
    assert.equal(contracts.canSession(contracts.toolContract("workspace_write")), false);
    assert.deepEqual(contracts.scopeFor("open_url", { url: "https://GitHub.com/a" }), { kind: "host", value: "github.com", label: "github.com" });
    assert.equal(contracts.scopeFor("open_url", { url: "javascript:alert(1)" }), null);
    assert.equal(contracts.describeTool("not_a_tool", {}).risk, "high");
  });

  it("buildTools 的 pet_pose schema 仍是动态状态表；bot.describe 带 scope", () => {
    const t = buildTools(
      { query: () => ({ states: ["idle", "sleep"] }), command: () => ({ ok: true }) },
      { count: 0, sayTexts: [], actionTypes: [] },
    );
    const pose = t.find((x) => x.name === "pet_pose");
    assert.deepEqual(pose.parameters.properties.state.enum, ["idle", "sleep"]);
    const rt = botRuntime();
    assert.equal(rt.describe("open_url", { url: "https://github.com/x" }).scope.value, "github.com");
    assert.equal(rt.meta("not_a_tool").risk, "high");
    assert.equal(rt.listTools().length, 76);
    assert.equal(rt.describe("open_url", { url: "javascript:alert(1)" }).canSession, false);
    assert.equal(rt.describe("open_url", { url: "https://user:pass@example.com/" }).canSession, false);
  });

  it("B0.3 pet_play_action：low / allow，唯一参数 actionId，不暴露 ignoreBusy / force", () => {
    const c = contracts.toolContract("pet_play_action");
    assert.ok(c, "pet_play_action 已登记");
    assert.equal(c.risk, "low");
    assert.equal(c.policy, "allow");
    assert.equal(contracts.canSession(c), false);
    assert.deepEqual(c.parameters.required, ["actionId"]);
    assert.deepEqual(Object.keys(c.parameters.properties), ["actionId"]);
    assert.equal("ignoreBusy" in c.parameters.properties, false);
    assert.equal("force" in c.parameters.properties, false);
    assert.equal(TOOL_HINT_LIST.includes("pet_play_action"), true);
    assert.equal(TOOL_LABELS.pet_play_action, "播放动作");
  });

  it("B3 新工具：助理数据 low/allow；文件夹 ask + path 作用域；选图 requires images", () => {
    const rt = botRuntime();
    for (const name of ["todo_list", "todo_update", "todo_complete", "todo_delete",
      "reminder_list", "reminder_update", "reminder_delete",
      "note_list", "note_update", "note_complete", "note_delete"]) {
      const c = contracts.toolContract(name);
      assert.equal(c.risk, "low", name);
      assert.equal(c.policy, "allow", name);
    }
    const pick = contracts.toolContract("user_pick_image");
    assert.deepEqual(pick.requires, ["images"]);
    assert.equal(pick.risk, "medium");
    assert.equal(contracts.canSession(pick), true);
    for (const name of ["user_folder_list", "user_folder_read"]) {
      const c = contracts.toolContract(name);
      assert.equal(c.risk, "medium", name);
      assert.equal(c.policy, "ask", name);
      assert.equal(contracts.canSession(c), true, name);
      assert.equal(contracts.scopeFor(name, { folder: "f1", path: "a.txt" }).kind, "path");
      assert.equal(contracts.scopeFor(name, { folder: "f1", path: "a.txt" }).value, "f1");
    }
    assert.equal(rt.describe("user_folder_list", {}).canSession, false, "未指定文件夹的列表不能本会话允许");
    const docs = path.join(rt._dir, "docs");
    fs.mkdirSync(docs, { recursive: true });
    const added = rt.folders.add(docs);
    assert.equal(added.ok, true);
    const info = rt.describe("user_folder_read", { folder: added.folder.id, path: "a.txt" });
    assert.equal(info.scope.kind, "path");
    assert.equal(info.scope.value, added.folder.id);
    assert.equal(info.scope.label, added.folder.name);
    assert.equal(info.canSession, true);
    assert.equal(rt.precheck("user_folder_read", { folder: "no-such-folder", path: "a.txt" }).block, true);
    assert.equal(rt.precheck("user_folder_read", { folder: added.folder.id, path: "a.txt" }), null);
  });

  it("B1 第一波：5 个高风险设置/场景/心情/资料片工具 high+ask 且不可本会话允许；5 个低风险工具 low+allow", () => {
    const high = ["pet_setting", "assistant_setting", "pet_scene", "pet_mood", "pet_extension_toggle"];
    const low = ["todo_create", "note_create", "plugin_task_list", "plugin_task_complete", "plugin_task_fail"];
    const rt = botRuntime();
    for (const name of high) {
      const c = contracts.toolContract(name);
      assert.ok(c, name);
      assert.equal(c.risk, "high", name);
      assert.equal(c.policy, "ask", name);
      assert.equal(contracts.canSession(c), false, name);
      assert.equal("scopeOf" in c, false, `${name} 不能自行加 scopeOf / 可会话规则`);
      assert.equal(contracts.scopeFor(name, { key: "quiet", value: "true" }), null, name);
      assert.equal(rt.describe(name, {}).canSession, false, name);
      assert.equal(rt.describe(name, {}).risk, "high", name);
      assert.match(c.description, /高风险/, name);
      assert.match(c.description, /确认/, name);
    }
    for (const name of low) {
      const c = contracts.toolContract(name);
      assert.ok(c, name);
      assert.equal(c.risk, "low", name);
      assert.equal(c.policy, "allow", name);
    }
    for (const name of [...high, ...low]) {
      assert.equal(TOOL_HINT_LIST.includes(name), true, name);
      assert.equal(TOOL_LABELS[name], contracts.toolContract(name).label, name);
    }
  });

  it("B1 第一波参数约束：白名单枚举 / 必填 / 只用列表里的 id", () => {
    const petSetting = contracts.toolContract("pet_setting");
    assert.deepEqual(petSetting.parameters.required, ["key", "value"]);
    assert.deepEqual(petSetting.parameters.properties.key.enum, ["quiet", "roam", "aware", "autoPanel", "threeD", "micro", "tech", "monitor", "hud", "ringOnDoubleClick", "tempoPreset"]);
    assert.equal(petSetting.parameters.properties.value.type, "string");
    assert.match(petSetting.parameters.properties.value.description, /true/);
    assert.match(petSetting.parameters.properties.value.description, /calm\/normal\/lively/);
    for (const forbidden of ["alwaysOnTop", "clickThrough", "petSizeUnlimited"]) {
      assert.equal(petSetting.parameters.properties.key.enum.includes(forbidden), false, forbidden);
    }
    assert.match(petSetting.description, /白名单/);
    assert.match(petSetting.description, /只能用户自己/);

    const assistantSetting = contracts.toolContract("assistant_setting");
    assert.deepEqual(assistantSetting.parameters.required, ["key", "value"]);
    assert.deepEqual(assistantSetting.parameters.properties.key.enum, ["reminders", "weather", "notifications", "systemNotify", "autoScene", "frontmostApp"]);
    assert.equal(assistantSetting.parameters.properties.value.type, "boolean");
    assert.match(assistantSetting.description, /白名单/);

    const scene = contracts.toolContract("pet_scene");
    assert.deepEqual(scene.parameters.required, ["action"]);
    assert.deepEqual(scene.parameters.properties.action.enum, ["set", "auto"]);
    assert.equal(scene.parameters.properties.scene.type, "string");
    assert.equal(scene.parameters.properties.minutes.type, "number");
    assert.equal(scene.parameters.properties.minutes.minimum, 1);
    assert.equal(scene.parameters.properties.minutes.maximum, 720);

    const mood = contracts.toolContract("pet_mood");
    assert.deepEqual(mood.parameters.required, ["action"]);
    assert.deepEqual(mood.parameters.properties.action.enum, ["set", "auto"]);
    assert.equal(mood.parameters.properties.mood.type, "string");

    const ext = contracts.toolContract("pet_extension_toggle");
    assert.deepEqual(ext.parameters.required, ["id", "enabled"]);
    assert.equal(ext.parameters.properties.id.type, "string");
    assert.equal(ext.parameters.properties.enabled.type, "boolean");
    assert.match(ext.description, /pet_extensions/);
    assert.match(ext.description, /capability_search/);

    const todo = contracts.toolContract("todo_create");
    assert.deepEqual(todo.parameters.required, ["title"]);
    assert.equal(todo.parameters.properties.title.type, "string");
    assert.equal(todo.parameters.properties.body.type, "string");
    assert.deepEqual(todo.parameters.properties.priority.enum, ["low", "normal", "high", "urgent"]);
    assert.equal("id" in todo.parameters.properties, false, "todo id 由宿主生成，不让模型指定");

    const note = contracts.toolContract("note_create");
    assert.deepEqual(note.parameters.required, ["text"]);
    assert.deepEqual(Object.keys(note.parameters.properties), ["text"]);

    const list = contracts.toolContract("plugin_task_list");
    assert.deepEqual(Object.keys(list.parameters.properties), ["include_done"]);
    assert.equal(list.parameters.properties.include_done.type, "boolean");
    for (const name of ["plugin_task_complete", "plugin_task_fail"]) {
      const c = contracts.toolContract(name);
      assert.deepEqual(c.parameters.required, ["id"], name);
      assert.deepEqual(Object.keys(c.parameters.properties), ["id"], name);
      assert.match(c.description, /plugin_task_list/, name);
    }
  });

  it("B1 第二波：6 个高风险管理工具 high+ask 不可本会话允许；routine_cancel medium+ask 可本会话允许；7 个只读低风险 low+allow", () => {
    const high = ["routine_update", "routine_run", "skill_update", "skill_use", "skill_remove", "plugin_set_enabled"];
    const low = ["routine_list", "skill_list", "plugin_list", "plugin_logs", "worklog_list", "run_list", "automation_list"];
    const rt = botRuntime();
    for (const name of high) {
      const c = contracts.toolContract(name);
      assert.ok(c, name);
      assert.equal(c.risk, "high", name);
      assert.equal(c.policy, "ask", name);
      assert.equal(contracts.canSession(c), false, name);
      assert.equal("scopeOf" in c, false, `${name} 不能自行加 scopeOf / 可会话规则`);
      assert.equal(contracts.scopeFor(name, { id: "x", job_id: "j", enabled: true }), null, name);
      assert.equal(rt.describe(name, {}).canSession, false, name);
      assert.equal(rt.describe(name, { id: "r1" }).risk, "high", name);
      assert.match(c.description, /高风险/, name);
      assert.match(c.description, /不能本会话允许/, name);
      assert.match(rt.describe(name, { id: "r1" }).summary, /高风险，需确认/, name);
    }
    const cancel = contracts.toolContract("routine_cancel");
    assert.ok(cancel);
    assert.equal(cancel.risk, "medium");
    assert.equal(cancel.policy, "ask");
    assert.equal(contracts.canSession(cancel), true, "medium/ask 自动可本会话允许");
    assert.equal("scopeOf" in cancel, false);
    assert.equal(rt.describe("routine_cancel", { job_id: "j1" }).canSession, true);
    assert.match(cancel.description, /取消/);
    for (const name of low) {
      const c = contracts.toolContract(name);
      assert.ok(c, name);
      assert.equal(c.risk, "low", name);
      assert.equal(c.policy, "allow", name);
      assert.equal(contracts.canSession(c), false, name);
      assert.match(c.description, /只读/, name);
      assert.match(c.description, /低风险，自动允许/, name);
    }
    for (const name of [...high, "routine_cancel", ...low]) {
      assert.equal(TOOL_HINT_LIST.includes(name), true, name);
      assert.equal(TOOL_LABELS[name], contracts.toolContract(name).label, name);
      assert.equal(contracts.toolContract(name).family, undefined, "新工具不加 family，全部从 Body all-only 暴露");
    }
    assert.equal(contracts.toolContract("routine_list").category, "routine");
    assert.equal(contracts.toolContract("skill_list").category, "skill");
    for (const name of ["plugin_list", "plugin_logs", "plugin_set_enabled"]) {
      assert.equal(contracts.toolContract(name).category, "plugin_admin", name);
    }
    assert.equal(contracts.toolContract("worklog_list").category, "worklog");
    assert.equal(contracts.toolContract("run_list").category, "run");
    assert.equal(contracts.toolContract("automation_list").category, "automation");
  });

  it("B1 第二波参数约束：routine_update flat 字段 / 区间 / 枚举；其余必填与 limit 范围", () => {
    const upd = contracts.toolContract("routine_update");
    assert.deepEqual(upd.parameters.required, ["id"]);
    assert.deepEqual(Object.keys(upd.parameters.properties).sort(), [
      "allowed_tools", "budget_ms", "enabled", "every_min", "id", "max_runs_per_day", "max_tool_calls",
      "name", "prompt", "reset_allowed_tools", "time", "trigger_kind",
    ]);
    assert.deepEqual(upd.parameters.properties.trigger_kind.enum, ["manual", "daily", "interval"]);
    assert.equal(upd.parameters.properties.time.type, "string");
    assert.equal(upd.parameters.properties.every_min.minimum, 5);
    assert.equal(upd.parameters.properties.every_min.maximum, 1440);
    assert.equal(upd.parameters.properties.max_runs_per_day.minimum, 0);
    assert.equal(upd.parameters.properties.max_runs_per_day.maximum, 96);
    assert.equal(upd.parameters.properties.max_tool_calls.minimum, 1);
    assert.equal(upd.parameters.properties.max_tool_calls.maximum, 50);
    assert.equal(upd.parameters.properties.budget_ms.minimum, 1000);
    assert.equal(upd.parameters.properties.budget_ms.maximum, 3600000);
    assert.equal(upd.parameters.properties.allowed_tools.type, "array");
    assert.equal(upd.parameters.properties.allowed_tools.items.type, "string");
    assert.equal(upd.parameters.properties.reset_allowed_tools.type, "boolean");
    assert.equal(upd.parameters.properties.enabled.type, "boolean");
    assert.equal("trigger" in upd.parameters.properties, false, "routine_update 用 flat 的 trigger_kind/time/every_min，不嵌套 trigger");
    assert.match(upd.description, /allowed_tools/);
    assert.match(upd.description, /reset_allowed_tools/);
    assert.match(upd.description, /trigger_kind/);
    assert.match(upd.description, /不能本会话允许/);

    for (const name of ["routine_run", "skill_use", "skill_remove"]) {
      const c = contracts.toolContract(name);
      assert.deepEqual(c.parameters.required, ["id"], name);
      assert.deepEqual(Object.keys(c.parameters.properties), ["id"], name);
    }
    const cancel = contracts.toolContract("routine_cancel");
    assert.deepEqual(cancel.parameters.required, ["job_id"]);
    assert.deepEqual(Object.keys(cancel.parameters.properties), ["job_id"]);
    const routineList = contracts.toolContract("routine_list");
    assert.deepEqual(Object.keys(routineList.parameters.properties), ["include_jobs"]);
    assert.equal(routineList.parameters.properties.include_jobs.type, "boolean");

    const skillUpd = contracts.toolContract("skill_update");
    assert.deepEqual(skillUpd.parameters.required, ["id"]);
    assert.deepEqual(Object.keys(skillUpd.parameters.properties), ["id", "name", "instructions", "tools"]);
    assert.equal(skillUpd.parameters.properties.tools.type, "array");
    assert.equal(skillUpd.parameters.properties.tools.items.type, "string");
    assert.match(skillUpd.description, /不授予任何权限/);
    assert.deepEqual(contracts.toolContract("skill_list").parameters.properties, {});

    const pluginList = contracts.toolContract("plugin_list");
    assert.deepEqual(Object.keys(pluginList.parameters.properties), ["include_disabled"]);
    assert.equal(pluginList.parameters.properties.include_disabled.type, "boolean");
    const logs = contracts.toolContract("plugin_logs");
    assert.deepEqual(logs.parameters.required, ["id"]);
    assert.deepEqual(Object.keys(logs.parameters.properties), ["id", "lines"]);
    assert.equal(logs.parameters.properties.lines.minimum, 1);
    assert.equal(logs.parameters.properties.lines.maximum, 80);
    const setEnabled = contracts.toolContract("plugin_set_enabled");
    assert.deepEqual(setEnabled.parameters.required, ["id", "enabled"]);
    assert.deepEqual(Object.keys(setEnabled.parameters.properties), ["id", "enabled"]);
    assert.equal(setEnabled.parameters.properties.enabled.type, "boolean");
    assert.match(setEnabled.description, /不安装\/卸载/);

    const worklog = contracts.toolContract("worklog_list");
    assert.deepEqual(Object.keys(worklog.parameters.properties), ["limit"]);
    assert.equal(worklog.parameters.properties.limit.minimum, 1);
    assert.equal(worklog.parameters.properties.limit.maximum, 100);
    const runs = contracts.toolContract("run_list");
    assert.deepEqual(Object.keys(runs.parameters.properties), ["limit"]);
    assert.equal(runs.parameters.properties.limit.minimum, 1);
    assert.equal(runs.parameters.properties.limit.maximum, 50);
    assert.deepEqual(contracts.toolContract("automation_list").parameters.properties, {});
    assert.match(contracts.toolContract("automation_list").description, /webhook/);
    assert.match(contracts.toolContract("automation_list").description, /不能伪造事件/);
  });

  it("B1 第三波：5 个高风险 high+ask 不可本会话允许；voice_speak medium+ask 可本会话允许；8 个低风险 low+allow", () => {
    const high = ["assistant_rule_update", "voice_auto_read", "location_set", "pet_pack_switch", "pet_env_set"];
    const low = ["assistant_rule_list", "voice_status", "inbound_status", "location_get", "card_action", "ai_status", "pet_pack_info", "pet_env_info"];
    const readonly = ["assistant_rule_list", "voice_status", "inbound_status", "location_get", "ai_status", "pet_pack_info", "pet_env_info"];
    const rt = botRuntime();
    for (const name of high) {
      const c = contracts.toolContract(name);
      assert.ok(c, name);
      assert.equal(c.risk, "high", name);
      assert.equal(c.policy, "ask", name);
      assert.equal(contracts.canSession(c), false, name);
      assert.equal("scopeOf" in c, false, `${name} 不能自行加 scopeOf / 可会话规则`);
      assert.equal(contracts.scopeFor(name, { id: "x", enabled: true, pack: "p", auto: true }), null, name);
      assert.equal(rt.describe(name, {}).canSession, false, name);
      assert.equal(rt.describe(name, {}).risk, "high", name);
      assert.match(c.description, /高风险/, name);
      assert.match(c.description, /不能本会话允许/, name);
      assert.match(rt.describe(name, {}).summary, /高风险，需确认/, name);
    }
    const speak = contracts.toolContract("voice_speak");
    assert.ok(speak);
    assert.equal(speak.risk, "medium");
    assert.equal(speak.policy, "ask");
    assert.equal(contracts.canSession(speak), true, "medium/ask 自动可本会话允许");
    assert.equal("scopeOf" in speak, false);
    assert.equal(rt.describe("voice_speak", { text: "你好" }).canSession, true);
    assert.match(speak.description, /中风险/);
    assert.match(speak.description, /本会话可允许/);
    assert.equal(/高风险/.test(speak.description), false);
    for (const name of low) {
      const c = contracts.toolContract(name);
      assert.ok(c, name);
      assert.equal(c.risk, "low", name);
      assert.equal(c.policy, "allow", name);
      assert.equal(contracts.canSession(c), false, name);
      assert.match(c.description, /低风险，自动允许/, name);
      if (readonly.includes(name)) assert.match(c.description, /只读/, name);
    }
    const expected = {
      assistant_rule_list: ["查看提醒规则", "rule"],
      assistant_rule_update: ["修改提醒规则", "rule"],
      voice_status: ["查看语音状态", "voice"],
      voice_speak: ["朗读一句话", "voice"],
      voice_auto_read: ["切换自动朗读", "voice"],
      inbound_status: ["查看入站状态", "inbound"],
      location_get: ["查看位置", "location"],
      location_set: ["设置位置", "location"],
      card_action: ["操作卡片", "card"],
      ai_status: ["查看 AI 状态", "ai"],
      pet_pack_info: ["查看宠物包", "pack"],
      pet_pack_switch: ["切换宠物包/皮肤", "pack"],
      pet_env_info: ["查看情境", "env"],
      pet_env_set: ["设置情境", "env"],
    };
    for (const [name, [label, category]] of Object.entries(expected)) {
      const c = contracts.toolContract(name);
      assert.equal(c.label, label, name);
      assert.equal(c.category, category, name);
      assert.equal(c.family, undefined, `${name} 不加 family，全部从 Body all-only 暴露`);
      assert.equal(TOOL_HINT_LIST.includes(name), true, name);
      assert.equal(TOOL_LABELS[name], c.label, name);
      assert.equal(rt.listTools().some((x) => x.name === name), true, name);
    }
  });

  it("B1 第三波参数约束：assistant_rule_update flat 字段 / at-every_min 语义 / 枚举 / 区间 / 必填", () => {
    const ruleList = contracts.toolContract("assistant_rule_list");
    assert.deepEqual(ruleList.parameters.properties, {});
    assert.deepEqual(ruleList.parameters.required, undefined);
    assert.match(ruleList.description, /assistant_rule_update/);
    assert.match(ruleList.description, /默认/);
    assert.match(ruleList.description, /不暴露文件路径|不暴露.*路径/);

    const upd = contracts.toolContract("assistant_rule_update");
    assert.deepEqual(upd.parameters.required, ["id"]);
    assert.deepEqual(Object.keys(upd.parameters.properties).sort(), [
      "actions", "at", "body", "days", "every_min", "id", "pet", "priority", "scene", "title",
    ]);
    assert.equal(upd.parameters.properties.id.type, "string");
    assert.equal(upd.parameters.properties.title.type, "string");
    assert.equal(upd.parameters.properties.body.type, "string");
    assert.equal(upd.parameters.properties.at.type, "string");
    assert.equal(upd.parameters.properties.every_min.type, "number");
    assert.equal(upd.parameters.properties.every_min.minimum, 5);
    assert.equal(upd.parameters.properties.every_min.maximum, 720);
    assert.equal(upd.parameters.properties.days.type, "array");
    assert.equal(upd.parameters.properties.days.items.type, "number");
    assert.equal(upd.parameters.properties.days.items.minimum, 0);
    assert.equal(upd.parameters.properties.days.items.maximum, 6);
    assert.deepEqual(upd.parameters.properties.scene.enum, ["*", "home", "work", "out", "leisure", "social", "rest"]);
    assert.deepEqual(upd.parameters.properties.priority.enum, ["low", "normal", "high"]);
    assert.equal(upd.parameters.properties.actions.type, "array");
    assert.equal(upd.parameters.properties.actions.items.type, "string");
    assert.deepEqual(upd.parameters.properties.actions.items.enum, ["done", "snooze", "dismiss"]);
    assert.equal(upd.parameters.properties.pet.type, "string");
    assert.equal("trigger" in upd.parameters.properties, false, "assistant_rule_update 用 flat 字段，不嵌套 trigger");
    assert.match(upd.description, /at 与 every_min 二选一/);
    assert.match(upd.description, /同时给会被拒绝/);
    assert.match(upd.description, /不能本会话允许/);

    const speak = contracts.toolContract("voice_speak");
    assert.deepEqual(speak.parameters.required, ["text"]);
    assert.deepEqual(Object.keys(speak.parameters.properties), ["text"]);
    assert.equal(speak.parameters.properties.text.type, "string");
    assert.match(speak.parameters.properties.text.description, /1–500/);
    assert.match(speak.description, /1–500/);
    const autoRead = contracts.toolContract("voice_auto_read");
    assert.deepEqual(autoRead.parameters.required, ["enabled"]);
    assert.deepEqual(Object.keys(autoRead.parameters.properties), ["enabled"]);
    assert.equal(autoRead.parameters.properties.enabled.type, "boolean");
    assert.deepEqual(contracts.toolContract("voice_status").parameters.properties, {});
    assert.match(contracts.toolContract("voice_status").description, /whisper/);
    assert.match(contracts.toolContract("voice_status").description, /不返回.*路径/);
    assert.match(contracts.toolContract("voice_status").description, /不提供语音转写/);

    for (const name of ["inbound_status", "location_get", "ai_status", "pet_pack_info", "pet_env_info"]) {
      assert.deepEqual(contracts.toolContract(name).parameters.properties, {}, name);
    }
    assert.match(contracts.toolContract("inbound_status").description, /绝不返回 token 原文/);
    assert.match(contracts.toolContract("ai_status").description, /keyHint/);
    assert.match(contracts.toolContract("ai_status").description, /绝不返回/);
    assert.match(contracts.toolContract("pet_pack_info").description, /pet_pack_switch/);
    assert.match(contracts.toolContract("pet_env_info").description, /disabled/);

    const loc = contracts.toolContract("location_set");
    assert.deepEqual(loc.parameters.required, ["latitude", "longitude"]);
    assert.deepEqual(Object.keys(loc.parameters.properties), ["name", "latitude", "longitude"]);
    assert.equal(loc.parameters.properties.name.type, "string");
    assert.equal(loc.parameters.properties.latitude.type, "number");
    assert.equal(loc.parameters.properties.latitude.minimum, -90);
    assert.equal(loc.parameters.properties.latitude.maximum, 90);
    assert.equal(loc.parameters.properties.longitude.type, "number");
    assert.equal(loc.parameters.properties.longitude.minimum, -180);
    assert.equal(loc.parameters.properties.longitude.maximum, 180);
    assert.match(loc.description, /不做自动定位/);

    const card = contracts.toolContract("card_action");
    assert.deepEqual(card.parameters.required, ["id", "action"]);
    assert.deepEqual(Object.keys(card.parameters.properties), ["id", "action", "minutes"]);
    assert.equal(card.parameters.properties.id.type, "string");
    assert.deepEqual(card.parameters.properties.action.enum, ["snooze", "dismiss", "undo"]);
    assert.equal(card.parameters.properties.minutes.type, "number");
    assert.equal(card.parameters.properties.minutes.minimum, 1);
    assert.equal(card.parameters.properties.minutes.maximum, 720);
    assert.match(card.description, /minutes 只能用于 snooze/);
    assert.match(card.description, /统一账本/);

    const pack = contracts.toolContract("pet_pack_switch");
    assert.equal(pack.parameters.required, undefined, "pack/skin/language 至少一项由执行层校验");
    assert.deepEqual(Object.keys(pack.parameters.properties), ["pack", "skin", "language"]);
    for (const key of ["pack", "skin", "language"]) assert.equal(pack.parameters.properties[key].type, "string", key);
    assert.match(pack.parameters.properties.skin.description, /空字符串/);
    assert.match(pack.description, /language 不能与 pack \/ skin 同时给/);
    assert.match(pack.description, /不导入 \/ 移除宠物包/);

    const env = contracts.toolContract("pet_env_set");
    assert.equal(env.parameters.required, undefined, "manual_env/auto/disabled_envs 至少一项由执行层校验");
    assert.deepEqual(Object.keys(env.parameters.properties), ["manual_env", "auto", "disabled_envs"]);
    assert.equal(env.parameters.properties.manual_env.type, "string");
    assert.equal(env.parameters.properties.auto.type, "boolean");
    assert.equal(env.parameters.properties.disabled_envs.type, "array");
    assert.equal(env.parameters.properties.disabled_envs.items.type, "string");
    assert.match(env.description, /auto:true 会清除手动情境/);
    assert.match(env.description, /最多 20 个/);
    assert.match(contracts.toolContract("assistant_rule_update").summary({ id: "r1", title: "改名" }), /高风险，需确认/);
    assert.match(contracts.toolContract("pet_pack_switch").summary({ pack: "capricorn" }), /高风险，需确认/);
    assert.match(contracts.toolContract("pet_env_set").summary({ auto: true }), /高风险，需确认/);
  });
});
