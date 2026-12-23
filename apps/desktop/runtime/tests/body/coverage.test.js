"use strict";
// 覆盖测试：B1 第三波后 74 个 body 工具恰好一次、family 与 TOOL_FAMILIES 六族等价、id / group / notApplicable / guidePending 约束。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { BODY_GROUPS } = require("@xpet/contracts/body");
const { listToolContracts } = require("../../src/bot/tool-contracts.js");
const { TOOL_FAMILIES } = require("../../src/companion/policy.js");
const { FEATURES } = require("../../src/catalog/features.js");
const body = require("../../src/body/index.js");

const snapshot = body.buildInitialBodySnapshot();
const contracts = listToolContracts();
const META = body.META_TOOL_NAMES;
const bodyToolNames = contracts.map((c) => c.name).filter((name) => !META.has(name));
const declaredTools = snapshot.flatMap((cap) => (cap.tools || []).map((t) => t.tool));
const byTool = new Map();
for (const cap of snapshot) for (const t of cap.tools || []) byTool.set(t.tool, t);
const byId = new Map(snapshot.map((cap) => [cap.id, cap]));
const featureIds = new Set(FEATURES.map((f) => f.id));

describe("工具覆盖：全部 body 工具恰好一次", () => {
  it("registry 的 tools[].tool 并集 = tool-contracts 当前全部 body 工具，且无重复", () => {
    assert.equal(declaredTools.length, new Set(declaredTools).size, "同一个工具被多个 capability 覆盖");
    assert.deepEqual(declaredTools.slice().sort(), bodyToolNames.slice().sort());
    assert.equal(declaredTools.length, bodyToolNames.length);
    for (const name of bodyToolNames) {
      const owners = snapshot.filter((cap) => (cap.tools || []).some((t) => t.tool === name));
      assert.equal(owners.length, 1, `${name} 应恰好属于一个 capability`);
    }
  });

  it("没有覆盖未登记工具，也不把 meta 工具放进 BodyCapability.tools", () => {
    for (const name of declaredTools) {
      assert.ok(contracts.some((c) => c.name === name), `未登记工具：${name}`);
      assert.equal(META.has(name), false, `meta 工具不得进 registry：${name}`);
    }
    assert.equal(declaredTools.includes("capability_search"), false);
  });
});

describe("family 与 TOOL_FAMILIES 六族等价", () => {
  it("pet / memory / workspace / assistant 四族逐工具相等", () => {
    for (const family of ["pet", "memory", "workspace", "assistant"]) {
      const declared = [...byTool.entries()].filter(([, t]) => t.family === family).map(([name]) => name).sort();
      assert.deepEqual(declared, TOOL_FAMILIES[family].slice().sort(), `${family} family 与 TOOL_FAMILIES 不等价`);
      assert.equal(declared.length, TOOL_FAMILIES[family].length, `${family} 数量`);
    }
  });

  it("all-only（family=null）＝不属于四族的 31 个工具：open_url / routine_create / skill_create + 14 个 B1 第二波管理 / 只读工具 + 14 个 B1 第三波收尾工具", () => {
    const named = new Set(["pet", "memory", "workspace", "assistant"].flatMap((f) => TOOL_FAMILIES[f]));
    const expectedAllOnly = bodyToolNames.filter((name) => !named.has(name)).sort();
    const allOnly = [...byTool.entries()].filter(([, t]) => t.family === null).map(([name]) => name).sort();
    assert.deepEqual(allOnly, expectedAllOnly);
    assert.deepEqual(allOnly, [
      "ai_status", "assistant_rule_list", "assistant_rule_update", "automation_list",
      "card_action", "inbound_status", "location_get", "location_set", "open_url",
      "pet_env_info", "pet_env_set", "pet_pack_info", "pet_pack_switch",
      "plugin_list", "plugin_logs", "plugin_set_enabled",
      "routine_cancel", "routine_create", "routine_list", "routine_run", "routine_update",
      "run_list",
      "skill_create", "skill_list", "skill_remove", "skill_update", "skill_use",
      "voice_auto_read", "voice_speak", "voice_status",
      "worklog_list",
    ]);
    assert.equal(allOnly.length, 31);
    assert.equal(TOOL_FAMILIES.all, null);
    assert.deepEqual(TOOL_FAMILIES.none, []);
  });

  it("每个 BodyTool 都显式写 family（null 也算），且只会是四族之一或 null", () => {
    for (const [name, t] of byTool) {
      assert.ok(Object.prototype.hasOwnProperty.call(t, "family"), `${name} 缺 family`);
      assert.ok(["pet", "memory", "workspace", "assistant", null].includes(t.family), `${name}: ${t.family}`);
    }
  });

  it("B1 第三波计数：74 个 body 工具，pet 14 / memory 4 / workspace 7 / assistant 18 / all-only 31；capability 仍 58", () => {
    const count = (family) => [...byTool.values()].filter((t) => t.family === family).length;
    assert.equal(bodyToolNames.length, 74);
    assert.deepEqual({
      pet: count("pet"), memory: count("memory"), workspace: count("workspace"),
      assistant: count("assistant"), allOnly: count(null),
    }, { pet: 14, memory: 4, workspace: 7, assistant: 18, allOnly: 31 });
    assert.equal(snapshot.length, 58, "capability 仍 58（新增 14 工具挂到既有能力，不新增能力）");
  });
});

describe("关键映射（§4 基线 / §6.1）", () => {
  it("pet_query 在 pet.snapshot 且 kind=read；pet_say 在 pet.say；pet_pose 在 pet.state", () => {
    assert.deepEqual(byId.get("pet.snapshot").tools.map((t) => [t.tool, t.kind, t.family]), [["pet_query", "read", "pet"]]);
    assert.deepEqual(byId.get("pet.say").tools.map((t) => [t.tool, t.kind, t.family]), [["pet_say", "act", "pet"]]);
    assert.deepEqual(byId.get("pet.state").tools.map((t) => [t.tool, t.kind]), [["pet_pose", "act"]]);
  });

  it("group 与 family 是两个轴：bot_attention 属 pet.attention（group=pet）但 family=memory", () => {
    const att = byId.get("pet.attention");
    assert.equal(att.group, "pet");
    assert.ok(att.read.digest.includes("attention"));
    assert.deepEqual(att.tools.map((t) => [t.tool, t.family]), [["bot_attention", "memory"]]);
    // pet 组里同时有 pet / memory / all-only（null：pet.pack 的 pet_pack_* 与 pet.env 的 pet_env_*）三种 family 的工具；
    // memory 组里也有 memory family 的工具。
    const petGroupFamilies = new Set(snapshot.filter((c) => c.group === "pet").flatMap((c) => (c.tools || []).map((t) => t.family)));
    assert.deepEqual([...petGroupFamilies].map(String).sort(), ["memory", "null", "pet"]);
  });

  it("读工具 kind=read 的恰好是 24 个查询 / 列表工具，其余为 act", () => {
    const readTools = [...byTool.entries()].filter(([, t]) => t.kind === "read").map(([name]) => name).sort();
    assert.deepEqual(readTools, [
      "ai_status", "assistant_rule_list", "automation_list", "inbound_status", "location_get", "note_list",
      "pet_env_info", "pet_extensions", "pet_pack_info", "pet_query", "plugin_list", "plugin_logs",
      "plugin_task_list", "reminder_list", "routine_list", "run_list", "skill_list", "todo_list",
      "user_folder_list", "user_folder_read", "voice_status", "worklog_list", "workspace_list", "workspace_read",
    ]);
    assert.equal(readTools.length, 24);
    for (const [name, t] of byTool) assert.ok(["act", "read"].includes(t.kind), `${name}: kind`);
  });

  it("pet.action 有 digest action / actionCatalog 与 detail actions；B0.3 挂 pet_play_action（act / pet / ack）", () => {
    const cap = byId.get("pet.action");
    assert.deepEqual(cap.read.digest.slice().sort(), ["action", "actionCatalog"]);
    assert.deepEqual(cap.read.detail, ["actions"]);
    assert.deepEqual(cap.tools, [{ tool: "pet_play_action", kind: "act", family: "pet", ack: true }]);
    assert.equal(declaredTools.includes("pet_play_action"), true);
  });

  it("B1 第一波能力映射：场景 / 情绪 / 资料片 / 设置 / 待办 / 随手记 / 插件任务挂上新工具", () => {
    const toolsOf = (id) => byId.get(id).tools.map((t) => [t.tool, t.kind, t.family]);
    assert.deepEqual(toolsOf("pet.scene"), [["pet_scene", "act", "pet"]]);
    assert.deepEqual(toolsOf("pet.emotion"), [["pet_mood", "act", "pet"]]);
    assert.deepEqual(toolsOf("pet.extension"), [["pet_extensions", "read", "pet"], ["pet_extension_toggle", "act", "pet"]]);
    assert.deepEqual(toolsOf("setting.pet"), [["pet_setting", "act", "pet"]]);
    assert.deepEqual(toolsOf("setting.assistant"), [["assistant_setting", "act", "assistant"]]);
    assert.ok(toolsOf("assistant.todo").some(([name]) => name === "todo_create"));
    assert.ok(toolsOf("assistant.note").some(([name]) => name === "note_create"));
    assert.deepEqual(toolsOf("assistant.pluginTask"), [
      ["plugin_task_list", "read", "assistant"],
      ["plugin_task_complete", "act", "assistant"],
      ["plugin_task_fail", "act", "assistant"],
    ]);
    // 高风险写入走 agent + digest settings / pending；不再留在 guide。
    for (const id of ["setting.pet", "setting.assistant"]) {
      assert.equal(byId.get(id).kind, "agent", id);
      assert.deepEqual(byId.get(id).read.digest, ["settings"], id);
      assert.equal(byId.get(id).guidePending, undefined, id);
    }
    assert.equal(byId.get("assistant.pluginTask").kind, "agent");
    assert.deepEqual(byId.get("assistant.pluginTask").read.digest, ["pending"]);
    assert.equal(byId.get("assistant.pluginTask").guidePending, undefined);
    // 10 个新工具全部由 body 覆盖恰好一次（总数已在上面逐工具断言）
    const b1 = [
      "pet_setting", "pet_scene", "pet_mood", "pet_extension_toggle", "assistant_setting",
      "todo_create", "note_create", "plugin_task_list", "plugin_task_complete", "plugin_task_fail",
    ];
    for (const name of b1) assert.equal(declaredTools.filter((n) => n === name).length, 1, name);
  });

  it("B1 第二波能力映射：例程 / 技能 / 插件 / 工作日志 / 运行回执 / 自动化挂上新工具", () => {
    const toolsOf = (id) => byId.get(id).tools.map((t) => [t.tool, t.kind, t.family]);
    assert.deepEqual(toolsOf("routine"), [
      ["routine_create", "act", null],
      ["routine_list", "read", null],
      ["routine_update", "act", null],
      ["routine_run", "act", null],
      ["routine_cancel", "act", null],
    ]);
    assert.deepEqual(toolsOf("skill"), [
      ["skill_create", "act", null],
      ["skill_list", "read", null],
      ["skill_update", "act", null],
      ["skill_use", "act", null],
      ["skill_remove", "act", null],
    ]);
    assert.deepEqual(toolsOf("plugin"), [
      ["plugin_list", "read", null],
      ["plugin_logs", "read", null],
      ["plugin_set_enabled", "act", null],
    ]);
    assert.deepEqual(toolsOf("worklog"), [["worklog_list", "read", null]]);
    assert.deepEqual(toolsOf("run.receipt"), [["run_list", "read", null]]);
    assert.deepEqual(toolsOf("automation"), [["automation_list", "read", null]]);
    for (const id of ["routine", "skill", "plugin", "worklog", "run.receipt", "automation"]) {
      assert.equal(byId.get(id).kind, "agent", id);
      assert.equal(byId.get(id).guidePending, undefined, `${id} 不应再有 guidePending`);
      assert.equal(byId.get(id).guide, undefined, id);
    }
    // 插件 install / uninstall 仍是永久 NA；只读+启停写进 summary。
    assert.ok((byId.get("plugin").notApplicable || []).some((x) => /install/.test(x.action) && x.reason.trim()));
    assert.match(byId.get("plugin").summary, /plugin_set_enabled/);
    // 14 个新工具全部由 body 覆盖恰好一次（总数已在上面逐工具断言）。
    const b1b = [
      "routine_list", "routine_update", "routine_run", "routine_cancel",
      "skill_list", "skill_update", "skill_use", "skill_remove",
      "plugin_list", "plugin_logs", "plugin_set_enabled",
      "worklog_list", "run_list", "automation_list",
    ];
    for (const name of b1b) assert.equal(declaredTools.filter((n) => n === name).length, 1, name);
  });

  it("B1 第三波能力映射：规则 / 入站 / 位置 / 卡片 / 语音 / AI / 宠物包 / 情境 / 互动（no-rule）挂上新工具", () => {
    const toolsOf = (id) => byId.get(id).tools.map((t) => [t.tool, t.kind, t.family]);
    assert.deepEqual(toolsOf("assistant.rule"), [
      ["assistant_rule_list", "read", null],
      ["assistant_rule_update", "act", null],
    ]);
    assert.deepEqual(toolsOf("assistant.inbound"), [["inbound_status", "read", null]]);
    assert.deepEqual(toolsOf("assistant.location"), [
      ["location_get", "read", null],
      ["location_set", "act", null],
    ]);
    assert.deepEqual(toolsOf("assistant.cardAction"), [["card_action", "act", null]]);
    assert.deepEqual(toolsOf("voice"), [
      ["voice_status", "read", null],
      ["voice_speak", "act", null],
      ["voice_auto_read", "act", null],
    ]);
    assert.deepEqual(toolsOf("setting.ai"), [["ai_status", "read", null]]);
    assert.deepEqual(toolsOf("pet.pack"), [
      ["pet_pack_info", "read", null],
      ["pet_pack_switch", "act", null],
    ]);
    assert.deepEqual(toolsOf("pet.env"), [
      ["pet_env_info", "read", null],
      ["pet_env_set", "act", null],
    ]);
    // 全部 agent + 去 guidePending；enabledBy / 局部 NA / digest read 保留或新增。
    for (const id of ["assistant.rule", "assistant.inbound", "assistant.location", "assistant.cardAction", "voice", "setting.ai", "pet.pack", "pet.env", "pet.interaction"]) {
      assert.equal(byId.get(id).kind, "agent", id);
      assert.equal(byId.get(id).guidePending, undefined, `${id} 不应再有 guidePending`);
      assert.equal(byId.get(id).guide, undefined, id);
    }
    assert.deepEqual(byId.get("assistant.rule").enabledBy, ["assistant.rules"]);
    assert.deepEqual(byId.get("pet.pack").read.digest, ["pack"]);
    assert.deepEqual(byId.get("pet.env").read.digest, ["env"]);
    assert.ok((byId.get("pet.pack").notApplicable || []).some((x) => /导入/.test(x.action) && x.reason.trim()), "导入 / 移除宠物包仍是用户 UI 永久 NA");
    assert.ok((byId.get("setting.ai").notApplicable || []).some((x) => /API Key/.test(x.action)));
    assert.ok((byId.get("voice").notApplicable || []).some((x) => /STT/.test(x.action)));
    // pet.interaction：no-rule 语义写进 summary；仍是 agent + pet_interact（pet family），不是 NA。
    const interaction = byId.get("pet.interaction");
    assert.deepEqual(toolsOf("pet.interaction"), [["pet_interact", "act", "pet"]]);
    assert.match(interaction.summary, /明确返回 no-rule/);
    assert.equal(interaction.notApplicable, undefined, "pet.interaction 不是 NA（工具本身已可用）");
    // 14 个新工具全部由 body 覆盖恰好一次。
    const b1c = [
      "assistant_rule_list", "assistant_rule_update",
      "voice_status", "voice_speak", "voice_auto_read",
      "inbound_status", "location_get", "location_set",
      "card_action", "ai_status",
      "pet_pack_info", "pet_pack_switch", "pet_env_info", "pet_env_set",
    ];
    for (const name of b1c) assert.equal(declaredTools.filter((n) => n === name).length, 1, name);
  });
});

describe("id / group / provider 约束", () => {
  it("capability id 唯一，group 合法，五个 group 都有能力", () => {
    const ids = snapshot.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const cap of snapshot) {
      assert.ok(BODY_GROUPS.includes(cap.group), `${cap.id}: group=${cap.group}`);
      assert.match(cap.id, /^[a-z][A-Za-z0-9-]*(?:\.[A-Za-z][A-Za-z0-9-]*)*$/);
    }
    assert.deepEqual([...new Set(snapshot.map((c) => c.group))].sort(), BODY_GROUPS.slice().sort());
  });

  it("五个 host provider 都在；provider.kind=host 且指向已登记 provider", () => {
    const providers = body.initialBodyProviders();
    assert.deepEqual(providers.map((p) => p.id), ["host.pet", "host.assistant", "host.memory", "host.workspace", "host.platform"]);
    assert.deepEqual(providers.map((p) => p.kind), ["host", "host", "host", "host", "host"]);
    const ids = new Set(providers.map((p) => p.id));
    for (const cap of snapshot) {
      assert.equal(cap.provider.kind, "host", cap.id);
      assert.ok(ids.has(cap.provider.id), `${cap.id}: provider.id=${cap.provider.id}`);
      assert.equal(cap.group, providers.find((p) => p.id === cap.provider.id).group, cap.id);
    }
  });

  it("label / summary 非空，keywords 非空字符串；enabledBy 只引用已登记 feature", () => {
    for (const cap of snapshot) {
      assert.ok(typeof cap.label === "string" && cap.label.trim(), `${cap.id}: label`);
      assert.ok(typeof cap.summary === "string" && cap.summary.trim(), `${cap.id}: summary`);
      assert.ok(Array.isArray(cap.keywords) && cap.keywords.length > 0, `${cap.id}: keywords`);
      for (const kw of cap.keywords) assert.ok(typeof kw === "string" && kw.trim(), `${cap.id}: keyword`);
      for (const id of cap.enabledBy || []) assert.ok(featureIds.has(id), `${cap.id}: enabledBy ${id}`);
    }
    assert.deepEqual(byId.get("pet.story").enabledBy, ["pet.stories"]);
    assert.deepEqual(byId.get("pet.attention").enabledBy, ["pet.memory"]);
    assert.deepEqual(byId.get("memory").enabledBy, ["pet.memory"]);
    assert.deepEqual(byId.get("memory.thread").enabledBy, ["pet.memory"]);
    assert.deepEqual(byId.get("assistant.rule").enabledBy, ["assistant.rules"]);
  });
});

describe("notApplicable 必填 reason", () => {
  it("每个 notApplicable 条目都有非空 action 与 reason", () => {
    let count = 0;
    for (const cap of snapshot) {
      for (const item of cap.notApplicable || []) {
        count += 1;
        assert.ok(typeof item.action === "string" && item.action.trim(), `${cap.id}: notApplicable.action`);
        assert.ok(typeof item.reason === "string" && item.reason.trim(), `${cap.id}: notApplicable.reason 必填`);
      }
    }
    assert.ok(count > 0, "快照里应有带 reason 的 notApplicable 条目");
  });

  it("kind=not-applicable 的能力都给出 notApplicable，且不挂 read / tools", () => {
    const na = snapshot.filter((cap) => cap.kind === "not-applicable");
    assert.ok(na.length > 0);
    for (const cap of na) {
      assert.ok(Array.isArray(cap.notApplicable) && cap.notApplicable.length > 0, `${cap.id}: 缺 notApplicable`);
      assert.equal(cap.read, undefined, `${cap.id}: NA 不应有 read`);
      assert.equal(cap.tools, undefined, `${cap.id}: NA 不应有 tools`);
    }
    const naIds = new Set(na.map((cap) => cap.id));
    for (const id of ["window", "tray", "external.agent", "data.backup", "telemetry"]) {
      assert.ok(naIds.has(id), `${id} 应为明确的 not-applicable 边界`);
    }
  });

  it("局部 notApplicable 也带 reason（alwaysOnTop / API Key / install / STT）", () => {
    const has = (id, needle) => (byId.get(id).notApplicable || []).some((x) => x.action.includes(needle) && x.reason.trim());
    assert.ok(has("setting.pet", "alwaysOnTop"));
    assert.ok(has("setting.ai", "API Key"));
    assert.ok(has("plugin", "install"));
    assert.ok(has("voice", "STT"));
  });

  it("guide 与 guidePending 互斥；B1 第三波后 guidePending 清零，只剩 pet.pack.add / pet.size 两个真实 guide", () => {
    for (const cap of snapshot) {
      assert.equal(cap.guide !== undefined && cap.guidePending !== undefined, false);
      assert.equal(cap.guidePending, undefined, `${cap.id}: B1 第三波后不应再有 guidePending`);
      if (cap.kind === "guide") assert.ok(cap.guide, `${cap.id}: kind=guide 必须有真实 guide`);
    }
    assert.equal(snapshot.filter((cap) => cap.guidePending !== undefined).length, 0, "guidePending 应为 0（第三波无残留）");
    assert.deepEqual(snapshot.filter((cap) => cap.guide).map((cap) => cap.id).sort(), ["pet.pack.add", "pet.size"]);
    assert.ok(snapshot.some((cap) => cap.id === "pet.pack.add" && cap.guide));
    assert.ok(snapshot.some((cap) => cap.id === "pet.size" && cap.guide));
  });
});
