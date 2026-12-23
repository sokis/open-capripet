"use strict";
// panel-activity.js「插件贡献」区（W3）：不装 jsdom，用极小假 DOM 在 node:vm 里跑真实 renderer 脚本。
// 覆盖：data-contrib-* 稳定钩子 / 摘要计数 / 来源行 / 停用按钮（confirm → pluginSetEnabled → say → load(true)）
// / 条目折叠 ≤40 / 转义 / 无索引与缺 API 的容错 / 旧区块与 76 工具行不受影响。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../../src/renderer/panel-activity.js"), "utf8");
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 8) { for (let i = 0; i < n; i += 1) await tick(); }

const count = (html, needle) => html.split(needle).length - 1;

function makeTools(n = 76) {
  return Array.from({ length: n }, (_, i) => ({
    name: `tool_${i}`, label: `工具 ${i}`, description: `描述 ${i}`, policy: i % 2 ? "ask" : "allow", risk: "low",
  }));
}

/** 近似真实索引：w3-fixture（manual，可停用）+ core-b（内置 core，toggleable=false，不可停用）。 */
function indexFixture({ enabled = true, extraItems = 0, evilLabel = false } = {}) {
  const zero = {
    panels: 0, settings: 0, commands: 0, commandHandlers: 0, botTools: 0,
    trayItems: 0, eventSubscriptions: 0, tasks: 0, openTasks: 0, timers: 0, storageKeys: 0,
  };
  const items = [
    {
      id: "panel:w3-fixture:home", kind: "panel", pluginId: "w3-fixture", pluginName: "W3 夹具",
      source: "manual", enabled, label: evilLabel ? "<script>alert(1)</script>" : "W3 面板",
      state: enabled ? "available" : "disabled", detail: { kind: "list", zone: "pet" },
    },
    {
      id: "task:t-1", kind: "task", pluginId: "w3-fixture", pluginName: "W3 夹具",
      source: "manual", enabled, label: "W3 夹具任务", state: "open", detail: { status: "open", dueAt: null, createdAt: 1 },
    },
    {
      id: "botTool:w3-fixture:ping", kind: "botTool", pluginId: "w3-fixture", pluginName: "W3 夹具",
      source: "manual", enabled, label: "测试 Ping", state: enabled ? "registered" : "disabled", detail: { command: "w3Ping" },
    },
  ];
  for (let i = 0; i < extraItems; i += 1) {
    items.push({
      id: `event:w3-fixture:extra${i}`, kind: "event", pluginId: "w3-fixture", pluginName: "W3 夹具",
      source: "manual", enabled, label: `plugin.w3-fixture.extra${i}`, state: "subscribed", detail: { topic: "x" },
    });
  }
  return {
    ok: true,
    generatedAt: 1,
    lifecycleVersion: 3,
    filter: { kind: null, pluginId: null },
    summary: {
      sources: 2, enabledSources: enabled ? 2 : 1,
      panels: 1, settings: 1, commands: 3, commandHandlers: enabled ? 3 : 0,
      botTools: 1, trayItems: enabled ? 7 : 0, eventSubscriptions: enabled ? 1 : 0,
      tasks: 1, openTasks: 1, hostSubscriptions: 4, hostSubscribers: 4, timers: 0, storageKeys: 0,
      eventDrops: { rate: 0, size: 0, depth: 0, acl: 0, loop: 0 },
    },
    bySource: [
      {
        pluginId: "w3-fixture", pluginName: "W3 夹具", source: "manual", builtin: false, tier: "opt-in",
        enabled, lastError: enabled ? null : "上次启用失败：boom",
        counts: {
          ...zero, panels: 1, settings: 1, commands: 3, commandHandlers: enabled ? 3 : 0,
          botTools: 1, trayItems: enabled ? 7 : 0, eventSubscriptions: enabled ? 1 : 0, tasks: 1, openTasks: 1, storageKeys: 1,
        },
      },
      {
        pluginId: "core-b", pluginName: "核心B", source: "builtin", builtin: true, tier: "core",
        enabled: true, lastError: null, counts: { ...zero },
      },
    ],
    items,
    hostSubscriptions: [{ topic: "plugin.w3-fixture.ping", count: 1 }, { topic: "plugin.command.done", count: 1 }],
    recentEvents: [],
  };
}

/** 启动一个隔离的 panel-activity 实例：假 DOM + 可注入的 window.petAPI。 */
function boot(api, { confirmResult = true } = {}) {
  const listeners = {};
  const msg = { textContent: "" };
  const document = {
    querySelector: (sel) => (sel === "#msg" ? msg : null),
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
  };
  const sandbox = {
    document, console, setTimeout, clearTimeout, Date, Number, String, Array, Object, Promise, Math, RegExp, JSON, Boolean, Error,
  };
  sandbox.window = sandbox;
  const confirms = [];
  sandbox.confirm = (text) => { confirms.push(String(text)); return confirmResult; };
  sandbox.petAPI = api;
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);

  const root = { innerHTML: "", contains: () => true, querySelectorAll: () => [] };
  sandbox.PanelActivity.render(root);
  const click = (dataset) => {
    const btn = { dataset, closest: (sel) => (sel === "[data-activity-action]" ? btn : null) };
    for (const fn of listeners.click || []) fn({ target: btn, preventDefault() {} });
  };
  return { root, msg, confirms, sandbox, click, listeners };
}

function makeApi({ enabled = () => true, index, tools = makeTools(76), onSetEnabled, list } = {}) {
  const calls = { contributions: 0, pluginList: 0, setEnabled: [] };
  const api = {
    botApproval: async () => ({ ok: true, pending: [], rules: [], tools }),
    botRuns: async () => ({ ok: true, runs: [] }),
    companionMemory: async () => ({ ok: true, worklog: [] }),
    botFolders: async () => ({ ok: true, folders: [] }),
    pluginContributions: async () => {
      calls.contributions += 1;
      return index ? index() : indexFixture({ enabled: enabled() });
    },
    pluginList: async () => {
      calls.pluginList += 1;
      return list || { ok: true, plugins: [
        { id: "w3-fixture", toggleable: true, enabled: enabled() },
        { id: "core-b", toggleable: false, enabled: true },
      ] };
    },
    pluginSetEnabled: async (id, value) => {
      calls.setEnabled.push([id, value]);
      if (onSetEnabled) return onSetEnabled(id, value);
      return { ok: true };
    },
  };
  return { api, calls };
}

describe("panel-activity：W3 插件贡献区", () => {
  it("渲染 data-contrib-* 钩子/摘要计数/来源行/条目；旧区块与 76 工具行保留；无 toggleable 按钮给核心内置", async () => {
    let enabled = true;
    const { api, calls } = makeApi({ enabled: () => enabled });
    const p = boot(api);
    await settle();

    const html = p.root.innerHTML;
    assert.ok(html.includes("data-contrib-index"), "应有插件贡献区容器");
    assert.ok(html.includes("data-contrib-summary"), "应有摘要节点");
    assert.ok(html.includes("插件贡献"), "区标题应为 插件贡献");
    // 摘要含 7 类 + 宿主订阅计数。
    const summary = html.match(/data-contrib-summary[^>]*>([^<]*)</);
    assert.ok(summary, "data-contrib-summary 应有文本");
    for (const bit of ["面板 1", "设置 1", "命令 3（已注册 3）", "Bot 工具 1", "托盘 7", "事件 1", "任务 1（未完成 1）", "宿主订阅 4（回调 4）", "来源 2（启用 2）"]) {
      assert.ok(summary[1].includes(bit), `摘要应含 ${bit}，实际：${summary[1]}`);
    }
    // 来源行：每个来源一行；名称/来源/启用状态/计数/lastError。
    assert.ok(html.includes('data-contrib-source="w3-fixture"'));
    assert.ok(html.includes('data-contrib-source="core-b"'));
    assert.equal(count(html, "data-contrib-source="), 2);
    const fixtureRow = html.slice(html.indexOf('data-contrib-source="w3-fixture"'), html.indexOf('data-contrib-source="core-b"'));
    assert.ok(fixtureRow.includes("W3 夹具"));
    assert.ok(fixtureRow.includes("开发") && fixtureRow.includes("已启用"), "来源与启用状态");
    for (const bit of ["面板 1", "设置 1", "命令 3（已注册 3）", "Bot 工具 1", "托盘 7", "事件 1", "任务 1（未完成 1）", "存储键 1"]) {
      assert.ok(fixtureRow.includes(bit), `来源行应含 ${bit}`);
    }
    // 可停用来源有按钮；toggleable=false 的核心内置插件没有按钮。
    assert.match(html, /<button[^>]*data-activity-action="disable-plugin"[^>]*data-id="w3-fixture"[^>]*>停用<\/button>/);
    assert.equal(/data-activity-action="disable-plugin"[^>]*data-id="core-b"/.test(html), false, "核心内置不应给停用按钮");
    // 条目折叠：3 条 data-contrib-item，kind · plugin · label · state；宿主订阅 topic 也展示。
    assert.match(html, /<details[^>]*data-contrib-items/);
    assert.equal(count(html, 'data-contrib-item="'), 3);
    assert.ok(html.includes("panel") && html.includes("W3 面板") && html.includes("available"));
    assert.ok(html.includes("W3 夹具"));
    assert.ok(html.includes("plugin.w3-fixture.ping"), "可展示宿主订阅 topic");

    // 旧区块与行为完全保留：运行与授权 / 已注册的工具 / 76 行工具 / 授权 / 文件夹 / 运行 / 日志。
    for (const text of ["运行与授权", "已注册的工具", "生效中的授权", "可读文件夹", "最近运行", "它做过什么"]) {
      assert.ok(html.includes(text), `旧区块 ${text} 不应丢失`);
    }
    assert.equal(count(html, "data-tool-row="), 76, "activity-panel 仍应有 76 行工具");
    assert.ok(html.includes("工具 0") && html.includes("tool_75"));
    assert.equal(calls.contributions, 1);
    assert.equal(calls.pluginList, 1);
    assert.equal(calls.setEnabled.length, 0);
  });

  it("停用按钮：confirm → pluginSetEnabled(id,false) → say → load(true) 刷新；取消不发请求；失败给错误文案", async () => {
    let enabled = true;
    const { api, calls } = makeApi({
      enabled: () => enabled,
      onSetEnabled: async (id, value) => { if (id === "w3-fixture") enabled = value; return { ok: true }; },
    });
    const p = boot(api);
    await settle();
    assert.equal(calls.contributions, 1);

    // 取消：不调 pluginSetEnabled，不刷新。
    p.sandbox.confirm = (text) => { p.confirms.push(String(text)); return false; };
    p.click({ activityAction: "disable-plugin", id: "w3-fixture" });
    await settle();
    assert.equal(p.confirms.length, 1);
    assert.ok(p.confirms[0].includes("W3 夹具"), "confirm 文案应含插件名");
    assert.equal(calls.setEnabled.length, 0, "取消后不应调 pluginSetEnabled");
    assert.equal(calls.contributions, 1, "取消后不应刷新");
    assert.equal(p.msg.textContent, "");

    // 确认：调 pluginSetEnabled(id,false)，提示已停用，load(true) 重新拉索引并重绘为停用态。
    p.sandbox.confirm = (text) => { p.confirms.push(String(text)); return true; };
    p.click({ activityAction: "disable-plugin", id: "w3-fixture" });
    await settle(12);
    assert.deepEqual(calls.setEnabled, [["w3-fixture", false]]);
    assert.equal(p.msg.textContent, "已停用插件「W3 夹具」");
    assert.equal(calls.contributions, 2, "停用后应 load(true) 重新拉索引");
    const html = p.root.innerHTML;
    assert.ok(html.includes('data-contrib-source="w3-fixture"'), "停用后来源行仍在");
    assert.equal(/data-activity-action="disable-plugin"[^>]*data-id="w3-fixture"/.test(html), false, "已停用来源不应再有停用按钮");
    assert.ok(html.includes("已停用"), "来源行应显示已停用");
    assert.ok(html.includes("最近错误：上次启用失败：boom"), "lastError 摘要应展示");
    assert.ok(html.includes(">disabled<"), "条目状态更新为 disabled");
    // 旧区块仍在。
    assert.equal(count(html, "data-tool-row="), 76);

    // 失败：pluginSetEnabled 返回 ok:false → say 错误，不谎报成功（不触发刷新）。
    const before = calls.contributions;
    const failing = boot(makeApi({
      onSetEnabled: async () => ({ ok: false, error: "核心内置插件不可停用" }),
    }).api);
    await settle();
    failing.click({ activityAction: "disable-plugin", id: "w3-fixture" });
    await settle(12);
    assert.equal(failing.msg.textContent, "核心内置插件不可停用");
    assert.equal(failing.root.innerHTML.includes('data-activity-action="disable-plugin"'), true, "失败后不重绘为停用态");
    assert.ok(before >= 1);
  });

  it("无索引 / 缺 pluginContributions API：显示「插件系统未就绪」，旧区块与 76 工具行仍正常；条目 ≤40 且转义", async () => {
    // A) 索引返回 E_PLUGIN_INDEX（插件系统未就绪）。
    const err = boot(makeApi({ index: () => ({ ok: false, error: "E_PLUGIN_INDEX" }) }).api);
    await settle();
    let html = err.root.innerHTML;
    assert.ok(html.includes("data-contrib-index"));
    assert.ok(html.includes("插件系统未就绪"));
    assert.equal(count(html, "data-contrib-source="), 0);
    assert.equal(count(html, "data-contrib-item="), 0);
    assert.equal(html.includes("data-contrib-items"), false, "无索引时不渲染条目折叠");
    assert.ok(html.includes("运行与授权") && html.includes("已注册的工具"));
    assert.equal(count(html, "data-tool-row="), 76, "缺索引不影响旧工具清单");
    assert.equal(err.msg.textContent, "");

    // B) 完全缺 pluginContributions / pluginList API（旧 preload / 早期渲染）：仍容错、仍显示未就绪。
    const bare = boot({
      botApproval: async () => ({ ok: true, pending: [], rules: [], tools: makeTools(76) }),
      botRuns: async () => ({ ok: true, runs: [] }),
      companionMemory: async () => ({ ok: true, worklog: [] }),
      botFolders: async () => ({ ok: true, folders: [] }),
    });
    await settle();
    html = bare.root.innerHTML;
    assert.ok(html.includes("data-contrib-index"));
    assert.ok(html.includes("插件系统未就绪"));
    assert.equal(count(html, "data-tool-row="), 76);
    // 某个旧 API 抛错也不影响其它区块（one() 已捕获）。
    const flaky = boot({
      botApproval: async () => ({ ok: true, pending: [], rules: [], tools: makeTools(76) }),
      botRuns: async () => { throw new Error("boom"); },
      companionMemory: async () => ({ ok: true, worklog: [] }),
      botFolders: async () => ({ ok: true, folders: [] }),
      pluginContributions: async () => indexFixture({ enabled: true }),
      pluginList: async () => ({ ok: true, plugins: [{ id: "w3-fixture", toggleable: true }] }),
    });
    await settle();
    assert.ok(flaky.root.innerHTML.includes("最近运行"));
    assert.equal(count(flaky.root.innerHTML, "data-tool-row="), 76);
    assert.ok(flaky.root.innerHTML.includes('data-contrib-source="w3-fixture"'));

    // C) 条目 ≤40：55 条只渲染 40 行并提示截断；摘要/来源计数仍用真实总数。
    const many = boot(makeApi({ index: () => indexFixture({ enabled: true, extraItems: 55 }) }).api);
    await settle();
    html = many.root.innerHTML;
    assert.equal(count(html, "data-contrib-item="), 40, "最多渲染 40 条 data-contrib-item");
    assert.ok(html.includes("贡献条目（58，仅显示前 40 条）"), "应提示总条数与截断");
    assert.ok(html.includes("任务 1（未完成 1）"));

    // D) 文本安全：插件文本走 esc，不产生可执行标签/属性。
    const evil = boot(makeApi({ index: () => indexFixture({ enabled: true, evilLabel: true }) }).api);
    await settle();
    html = evil.root.innerHTML;
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), "标签应被转义");
    assert.equal(html.includes("<script>alert(1)</script>"), false, "不应出现原始 script 标签");
    assert.ok(html.includes('data-contrib-item="panel"'));
  });
});
