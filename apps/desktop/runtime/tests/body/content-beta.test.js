"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { toolContract, describeTool } = require("../../src/bot/tool-contracts.js");
const { createBodyActuator } = require("../../src/body/actuator.js");
const { buildTools } = require("../../src/ai/toolset.js");
const { createBodySurface } = require("../../src/body/surface.js");
const { deriveToolFamilies } = require("../../src/body/families.js");
const { buildInitialBodySnapshot } = require("../../src/body/snapshot.js");
const { TOOL_FAMILIES } = require("../../src/companion/policy.js");

function fakePackHost() {
  const calls = [];
  const host = {
    storyLibrary: () => [{
      key: "pack:capricorn:main", title: "晨光", intro: "简介", total: 2, available: true,
      owner: { kind: "pack", id: "capricorn", name: "主线" }, progress: { beat: 1, status: "paused" },
      beats: [{ id: "b1", lines: [{ text: "不应直接展开的剧本" }] }],
    }],
    storyStart: (key) => { calls.push(["start", key]); return { ok: true, key, from: 1, total: 2 }; },
    storyStop: (key) => { calls.push(["stop", key || null]); return { ok: true }; },
    extensionList: () => [
      { id: "poseidon-dlc", name: "海王", enabled: true },
      { id: "fantasy-dlc", name: "奇幻", enabled: false },
    ],
    extensionDetail: (id) => {
      calls.push(["detail", id]);
      return { ok: true, id, name: "海王", intro: "简介", actions: [{ id: "surf", label: "冲浪", states: ["surf"] }],
        story: { title: "海底", total: 1, available: true, beats: [{ lines: [{ text: "SECRET-SCRIPT" }] }] } };
    },
  };
  return { host, calls };
}

describe("B0-β 工具契约", () => {
  it("pet_story / pet_extensions 是低危工具，参数为闭集动作", () => {
    assert.deepEqual(toolContract("pet_story").parameters.properties.action.enum, ["list", "start", "stop"]);
    assert.deepEqual(toolContract("pet_extensions").parameters.properties.action.enum, ["list", "detail"]);
    assert.equal(toolContract("pet_story").risk, "low");
    assert.equal(toolContract("pet_extensions").policy, "allow");
  });

  it("剧情 / 资料片工具归 pet capability / pet family，family 从 Registry 派生", () => {
    const snapshot = buildInitialBodySnapshot();
    const story = snapshot.find((cap) => cap.id === "pet.story");
    const extension = snapshot.find((cap) => cap.id === "pet.extension");
    assert.deepEqual(story.tools.map((tool) => tool.tool), ["pet_story"]);
    assert.deepEqual(extension.tools.map((tool) => tool.tool), ["pet_extensions", "pet_extension_toggle"]);
    // B1：启停工具是高危需确认（不可本会话允许）；读取仍是低危 allow。
    assert.equal(toolContract("pet_extension_toggle").risk, "high");
    assert.equal(toolContract("pet_extension_toggle").policy, "ask");
    assert.equal(toolContract("pet_extensions").risk, "low");
    const derived = deriveToolFamilies(snapshot);
    for (const family of ["pet", "memory", "workspace", "assistant"]) {
      assert.deepEqual(TOOL_FAMILIES[family], derived[family], `${family} 不应再单独手维护`);
    }
    assert.ok(TOOL_FAMILIES.pet.includes("pet_story"));
    assert.ok(TOOL_FAMILIES.pet.includes("pet_extensions"));
    assert.ok(TOOL_FAMILIES.pet.includes("pet_extension_toggle"));
  });
});

describe("B0-β bodyActuator 内容执行", () => {
  it("剧情 list 只回元数据，start/stop 走真实 PackHost", () => {
    const { host, calls } = fakePackHost();
    const actuator = createBodyActuator({ getPackHost: () => host });
    const listed = actuator.story({ action: "list" });
    assert.equal(listed.ok, true);
    assert.equal(listed.stories[0].key, "pack:capricorn:main");
    assert.equal(listed.stories[0].beats, undefined);
    assert.equal(JSON.stringify(listed).includes("剧本"), false);
    assert.deepEqual(actuator.story({ action: "start", key: "pack:capricorn:main" }), { ok: true, key: "pack:capricorn:main", from: 1, total: 2 });
    assert.deepEqual(actuator.story({ action: "stop" }), { ok: true });
    assert.deepEqual(calls, [["start", "pack:capricorn:main"], ["stop", null]]);
    assert.equal(actuator.story({ action: "start" }).code, "E_ARGS");
    assert.equal(actuator.story({ action: "unknown" }).code, "E_ARGS");
  });

  it("DLC list 含启停状态；detail 仅启用且剥掉剧本正文", () => {
    const { host, calls } = fakePackHost();
    const actuator = createBodyActuator({ getPackHost: () => host });
    assert.deepEqual(actuator.extensions({ action: "list" }).extensions,
      [{ id: "poseidon-dlc", name: "海王", enabled: true }, { id: "fantasy-dlc", name: "奇幻", enabled: false }]);
    const detail = actuator.extensions({ action: "detail", id: "poseidon-dlc" });
    assert.equal(detail.ok, true);
    assert.deepEqual(detail.story, { title: "海底", total: 1, available: true });
    assert.equal(JSON.stringify(detail).includes("SECRET-SCRIPT"), false);
    assert.equal(actuator.extensions({ action: "detail", id: "fantasy-dlc" }).code, "not-enabled");
    assert.deepEqual(calls, [["detail", "poseidon-dlc"]]);
    assert.equal(actuator.extensions({ action: "detail" }).code, "E_ARGS");
  });

  it("buildTools 把两个工具接到同一个 bodyActuator", async () => {
    const { host } = fakePackHost();
    const actuator = createBodyActuator({ getPackHost: () => host });
    const tools = buildTools({ query: () => ({ states: ["idle"] }), command: () => ({ ok: true }) },
      { count: 0, sayTexts: [], actionTypes: [] }, null, undefined, { bodyActuator: actuator });
    const story = await tools.find((tool) => tool.name === "pet_story").execute("s1", { action: "list" });
    const extensions = await tools.find((tool) => tool.name === "pet_extensions").execute("e1", { action: "list" });
    assert.equal(story.details.stories[0].title, "晨光");
    assert.equal(extensions.details.extensions.length, 2);
  });

  it("宿主未就绪时明确失败", () => {
    const actuator = createBodyActuator({ getPackHost: () => null });
    assert.equal(actuator.story({ action: "list" }).code, "E_APP_NOT_READY");
    assert.equal(actuator.extensions({ action: "list" }).code, "E_APP_NOT_READY");
  });
});

describe("B0-β 动态资源、功能隔离与指纹", () => {
  it("剧情与 DLC 成为可搜索 resource；进度或启停变化会改变 fingerprint", () => {
    const stories = [{ key: "pack:capricorn:main", title: "晨光", owner: { name: "主线" }, available: true, total: 1, progress: null }];
    const extensions = [{ id: "poseidon-dlc", name: "海王", enabled: true }];
    const surface = createBodySurface({
      featureOn: () => true, getStories: () => stories, getExtensions: () => extensions,
    });
    const storyHit = surface.search({ query: "晨光" }).hits.find((hit) => hit.id === "pet.story");
    assert.equal(storyHit.resources[0].kind, "story");
    assert.equal(storyHit.resources[0].id, "pack:capricorn:main");
    assert.ok(surface.search({ query: "海王" }).hits.some((hit) => hit.id === "pet.extension"));
    const before = surface.fingerprint();
    assert.equal(surface.fingerprint(), before, "相同内容指纹稳定");
    stories[0].progress = { status: "paused", beat: 1 };
    assert.notEqual(surface.fingerprint(), before, "剧情进度变化要使旧工具面失效");
    const afterStory = surface.fingerprint();
    extensions[0].enabled = false;
    assert.notEqual(surface.fingerprint(), afterStory, "DLC 启停即使动作数相同也要改变指纹");
  });

  it("pet.stories 关闭时搜不到剧情，prefetch 也不能绕过 enabledBy", () => {
    const surface = createBodySurface({
      featureOn: (id) => id !== "pet.stories",
      getStories: () => [{ key: "s1", title: "晨光", available: true }],
    });
    assert.equal(surface.search({ query: "剧情" }).hits.some((hit) => hit.id === "pet.story"), false);
    assert.equal(surface.plan(["pet_story"]).names.includes("pet_story"), false);
    assert.equal(surface.toolNamesFor({ prefetch: ["pet_story"] }).includes("pet_story"), false);
  });
});

describe("B1 第二波：管理面 / 只读观测工具契约与能力接线", () => {
  it("routine / skill / plugin / worklog / run.receipt / automation 的工具与风险档位", () => {
    const snapshot = buildInitialBodySnapshot();
    const toolsOf = (id) => snapshot.find((cap) => cap.id === id).tools.map((tool) => tool.tool);
    assert.deepEqual(toolsOf("routine"), ["routine_create", "routine_list", "routine_update", "routine_run", "routine_cancel"]);
    assert.deepEqual(toolsOf("skill"), ["skill_create", "skill_list", "skill_update", "skill_use", "skill_remove"]);
    assert.deepEqual(toolsOf("plugin"), ["plugin_list", "plugin_logs", "plugin_set_enabled"]);
    assert.deepEqual(toolsOf("worklog"), ["worklog_list"]);
    assert.deepEqual(toolsOf("run.receipt"), ["run_list"]);
    assert.deepEqual(toolsOf("automation"), ["automation_list"]);
    // 6 个 high/ask + 1 个 medium/ask（routine_cancel）+ 7 个 low/allow。
    for (const name of ["routine_update", "routine_run", "skill_update", "skill_use", "skill_remove", "plugin_set_enabled"]) {
      const c = toolContract(name);
      assert.equal(c.risk, "high", name);
      assert.equal(c.policy, "ask", name);
    }
    assert.equal(toolContract("routine_cancel").risk, "medium");
    assert.equal(toolContract("routine_cancel").policy, "ask");
    for (const name of ["routine_list", "skill_list", "plugin_list", "plugin_logs", "worklog_list", "run_list", "automation_list"]) {
      const c = toolContract(name);
      assert.equal(c.risk, "low", name);
      assert.equal(c.policy, "allow", name);
    }
  });

  it("14 个新工具全 family=null（all-only）；deriveToolFamilies 仍与 TOOL_FAMILIES 四族等价", () => {
    const snapshot = buildInitialBodySnapshot();
    const derived = deriveToolFamilies(snapshot);
    for (const family of ["pet", "memory", "workspace", "assistant"]) {
      assert.deepEqual(TOOL_FAMILIES[family], derived[family], `${family} 不应再单独手维护`);
    }
    const named = new Set(Object.values(derived).flat());
    for (const name of [
      "routine_list", "routine_update", "routine_run", "routine_cancel",
      "skill_list", "skill_update", "skill_use", "skill_remove",
      "plugin_list", "plugin_logs", "plugin_set_enabled",
      "worklog_list", "run_list", "automation_list",
    ]) assert.equal(named.has(name), false, `${name} 应为 all-only（family=null）`);
    assert.equal(TOOL_FAMILIES.all, null);
  });
});

describe("B1 第三波：收尾工具契约、风险档位与能力接线", () => {
  it("规则 / 语音 / 入站 / 位置 / 卡片 / AI / 宠物包 / 情境 的工具映射与风险档位", () => {
    const snapshot = buildInitialBodySnapshot();
    const toolsOf = (id) => snapshot.find((cap) => cap.id === id).tools.map((tool) => tool.tool);
    assert.deepEqual(toolsOf("assistant.rule"), ["assistant_rule_list", "assistant_rule_update"]);
    assert.deepEqual(toolsOf("assistant.inbound"), ["inbound_status"]);
    assert.deepEqual(toolsOf("assistant.location"), ["location_get", "location_set"]);
    assert.deepEqual(toolsOf("assistant.cardAction"), ["card_action"]);
    assert.deepEqual(toolsOf("voice"), ["voice_status", "voice_speak", "voice_auto_read"]);
    assert.deepEqual(toolsOf("setting.ai"), ["ai_status"]);
    assert.deepEqual(toolsOf("pet.pack"), ["pet_pack_info", "pet_pack_switch"]);
    assert.deepEqual(toolsOf("pet.env"), ["pet_env_info", "pet_env_set"]);
    // 5 个 high/ask：不可本会话允许、无 scopeOf。
    for (const name of ["assistant_rule_update", "voice_auto_read", "location_set", "pet_pack_switch", "pet_env_set"]) {
      const c = toolContract(name);
      assert.equal(c.risk, "high", name);
      assert.equal(c.policy, "ask", name);
      assert.equal(describeTool(name).canSession, false, `${name} 不可本会话允许`);
      assert.equal(typeof c.scopeOf, "undefined", `${name} 无 scopeOf`);
    }
    // 1 个 medium/ask：可本会话允许（voice_speak）。
    assert.equal(toolContract("voice_speak").risk, "medium");
    assert.equal(toolContract("voice_speak").policy, "ask");
    assert.equal(describeTool("voice_speak").canSession, true);
    // 8 个 low/allow。
    for (const name of ["assistant_rule_list", "voice_status", "inbound_status", "location_get", "card_action", "ai_status", "pet_pack_info", "pet_env_info"]) {
      const c = toolContract(name);
      assert.equal(c.risk, "low", name);
      assert.equal(c.policy, "allow", name);
      assert.equal(describeTool(name).canSession, false, `${name} 自动允许，不走会话规则`);
    }
  });

  it("14 个新工具全 family=null（all-only）；deriveToolFamilies 仍与 TOOL_FAMILIES 四族等价", () => {
    const snapshot = buildInitialBodySnapshot();
    const derived = deriveToolFamilies(snapshot);
    for (const family of ["pet", "memory", "workspace", "assistant"]) {
      assert.deepEqual(TOOL_FAMILIES[family], derived[family], `${family} 不应再单独手维护`);
    }
    const named = new Set(Object.values(derived).flat());
    for (const name of [
      "assistant_rule_list", "assistant_rule_update",
      "voice_status", "voice_speak", "voice_auto_read",
      "inbound_status", "location_get", "location_set",
      "card_action", "ai_status",
      "pet_pack_info", "pet_pack_switch", "pet_env_info", "pet_env_set",
    ]) assert.equal(named.has(name), false, `${name} 应为 all-only（family=null）`);
    assert.equal(TOOL_FAMILIES.all, null);
  });
});
