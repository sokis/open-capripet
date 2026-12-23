"use strict";
// W3 统一贡献索引（plugin-host/contribution-index.js）：
// 1) fake manager 覆盖边界（非法过滤 / list 抛错 / 缺方法容错 / 隐私 / 停用状态 / 计数 / 宿主事件元数据）；
// 2) 真实 PluginManager + 临时 dev 夹具（7 类、过滤、停用/重启用、任务保留、无泄漏、宿主订阅与 recentEvents）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PluginManager } = require("../../src/plugin-host/manager.js");
const { buildContributionIndex, INDEX_KINDS } = require("../../src/plugin-host/contribution-index.js");

const ITEM_KEYS = ["detail", "enabled", "id", "kind", "label", "pluginId", "pluginName", "source", "state"];
const BYSOURCE_KEYS = ["builtin", "counts", "enabled", "lastError", "pluginId", "pluginName", "source", "tier"];
const COUNT_KEYS = [
  "botTools", "commandHandlers", "commands", "eventSubscriptions", "openTasks", "panels",
  "settings", "storageKeys", "tasks", "timers", "trayItems",
];

function sourceKinds(items) {
  return items.map((it) => it.kind);
}

function assertNoLeak(index, secrets) {
  const text = JSON.stringify(index);
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false, `索引不应包含 ${secret}`);
  }
  for (const field of ["\"onClick\"", "\"parameters\"", "\"values\"", "\"permissions\"", "\"mainHash\"", "\"dir\"", "\"payload\"", "\"description\""]) {
    assert.equal(text.includes(field), false, `索引不应包含字段 ${field}`);
  }
}

// ---------------------------------------------------------------------------
// 1) fake manager
// ---------------------------------------------------------------------------

function makeFake(plugins, over = {}) {
  const mgr = {
    lifecycleVersion: 9,
    trayItems: new Map(),
    eventSubs: new Map(),
    commandHandlers: new Map(),
    tasks: [],
    list() { return plugins; },
    hasCommand() { return false; },
    listTasks() { return this.tasks; },
    runtime() { return {}; },
    eventLog: [],
    eventDrops: { rate: 0, size: 0, depth: 0, acl: 0, loop: 0 },
    hostSubscriptions() { return []; },
    ...over,
  };
  return mgr;
}

describe("W3 贡献索引：fake manager 边界", () => {
  it("INDEX_KINDS 固定顺序；缺省/未知 key 过滤回显 null；条目不泄漏 values/onClick/parameters/路径/权限", () => {
    assert.deepEqual(INDEX_KINDS, ["panel", "settings", "command", "botTool", "tray", "event", "task"]);
    const plugin = {
      id: "p1", name: "插件一", version: "1.0.0", enabled: true, builtin: false, dev: true, source: "manual", tier: "opt-in",
      lastError: null, toggleable: true,
      // 敏感/内部字段：绝不能被索引带出。
      values: { note: "SECRET-SETTING-VALUE" },
      dir: "/secret/plugin/dir", mainHash: "SECRET-MAIN-HASH", permissions: ["SECRET-PERMISSION"],
      onClick: "SECRET-ONCLICK",
      panel: [{ id: "home", kind: "list", label: "首页", zone: "pet", command: "c1", fields: [{ key: "x", placeholder: "SECRET-PLACEHOLDER" }] }],
      settings: [{ key: "note", label: "备注", type: "text", default: "SECRET-SETTING-DEFAULT", help: "SECRET-SETTING-HELP" }],
      contributions: {
        commands: [{ id: "c1", label: "命令一" }],
        botTools: [{
          id: "t1", label: "工具一", command: "c1", description: "SECRET-TOOL-DESC",
          parameters: { type: "object", properties: { x: { type: "string", description: "SECRET-PARAM-DESC" } } },
        }],
      },
    };
    const mgr = makeFake([plugin], {
      hasCommand: (id, cmd) => id === "p1" && cmd === "c1",
      runtime: () => ({ timers: 2, storageKeys: ["note", "boot"] }),
    });
    const idx = buildContributionIndex(mgr);
    assert.equal(idx.ok, true);
    assert.equal(typeof idx.generatedAt, "number");
    assert.equal(idx.lifecycleVersion, 9);
    assert.deepEqual(idx.filter, { kind: null, pluginId: null });
    assert.deepEqual(idx.items.map((it) => it.kind), ["panel", "settings", "command", "botTool"]);
    for (const it of idx.items) assert.deepEqual(Object.keys(it).sort(), ITEM_KEYS);
    assert.deepEqual(idx.bySource.map((s) => Object.keys(s).sort()), [BYSOURCE_KEYS]);
    assert.deepEqual(Object.keys(idx.bySource[0].counts).sort(), COUNT_KEYS);
    assert.equal(idx.bySource[0].source, "manual");
    assert.equal(idx.bySource[0].builtin, false);
    assert.equal(idx.bySource[0].lastError, null);
    assert.deepEqual(idx.items[0], {
      id: "panel:p1:home", kind: "panel", pluginId: "p1", pluginName: "插件一", source: "manual", enabled: true,
      label: "首页", state: "available", detail: { kind: "list", zone: "pet" },
    });
    assert.deepEqual(idx.items[1].detail, { key: "note", type: "text" });
    assert.deepEqual(idx.items[2].detail, { command: "c1", handler: true });
    assert.equal(idx.items[2].state, "registered");
    assert.deepEqual(idx.items[3].detail, { command: "c1" });
    assert.equal(idx.items[3].state, "registered");
    assert.deepEqual(idx.summary.eventDrops, { rate: 0, size: 0, depth: 0, acl: 0, loop: 0 });
    assert.equal(idx.summary.timers, 2);
    assert.equal(idx.summary.storageKeys, 2);
    assertNoLeak(idx, [
      "SECRET-SETTING-VALUE", "SECRET-MAIN-HASH", "SECRET-PERMISSION", "SECRET-ONCLICK",
      "SECRET-PLACEHOLDER", "SECRET-SETTING-DEFAULT", "SECRET-SETTING-HELP",
      "SECRET-TOOL-DESC", "SECRET-PARAM-DESC", "/secret/plugin/dir",
    ]);
    // 未知 key 忽略；undefined/null 等价 {}。
    assert.deepEqual(buildContributionIndex(mgr, { whatever: 1 }).filter, { kind: null, pluginId: null });
    assert.deepEqual(buildContributionIndex(mgr, undefined).filter, { kind: null, pluginId: null });
    assert.deepEqual(buildContributionIndex(mgr, null).filter, { kind: null, pluginId: null });
  });

  it("过滤：kind 字符串/数组去重、pluginId、只留匹配来源、计数按过滤重算；宿主计数全局；非法 → E_INDEX_FILTER", () => {
    const p1 = {
      id: "p1", name: "一号", enabled: true, builtin: false, tier: "opt-in",
      panel: [{ id: "home", label: "首页", kind: "list", zone: "pet" }],
      settings: [{ key: "k", label: "K", type: "text" }],
    };
    const p2 = {
      id: "p2", name: "二号", enabled: true, builtin: true, tier: "core",
      contributions: { commands: [{ id: "c", label: "C" }] },
    };
    const mgr = makeFake([p1, p2], {
      hasCommand: (id, cmd) => id === "p2" && cmd === "c",
      trayItems: new Map([["p2", new Map([["tray-a", { id: "tray-a", label: "托盘 A", enabled: true }]])]]),
      eventSubs: new Map([["plugin.p2.ping", new Set([{ pluginId: "p2", fn: () => {} }])]]),
      tasks: [
        { id: "t-2", pluginId: "p1", title: "任务二", status: "open", dueAt: 20, createdAt: 10 },
        { id: "t-1", pluginId: "p1", title: "任务一", status: "done", dueAt: null, createdAt: 5 },
      ],
      hostSubscriptions: () => [{ topic: "plugin.p2.ping", count: 2 }],
      eventLog: [{ topic: "plugin.p2.ping", source: "p2", at: 100, bytes: 7 }],
    });
    const full = buildContributionIndex(mgr, {});
    assert.equal(full.summary.sources, 2);
    assert.equal(full.summary.enabledSources, 2);
    assert.equal(full.summary.panels, 1);
    assert.equal(full.summary.settings, 1);
    assert.equal(full.summary.commands, 1);
    assert.equal(full.summary.commandHandlers, 1);
    assert.equal(full.summary.trayItems, 1);
    assert.equal(full.summary.eventSubscriptions, 1);
    assert.equal(full.summary.tasks, 2);
    assert.equal(full.summary.openTasks, 1);
    assert.equal(full.summary.hostSubscriptions, 1);
    assert.equal(full.summary.hostSubscribers, 2);
    assert.deepEqual(full.bySource.map((s) => s.pluginId), ["p1", "p2"]);
    assert.equal(full.bySource[0].source, "installed");
    assert.equal(full.bySource[1].source, "builtin");
    assert.equal(full.items.find((it) => it.id === "tray:p2:tray-a").detail.enabled, true);

    // kind:"panel" → 只留含 panel 的来源；其它计数归零；宿主计数/最近事件仍全局。
    const onlyPanel = buildContributionIndex(mgr, { kind: "panel" });
    assert.equal(onlyPanel.ok, true);
    assert.deepEqual(onlyPanel.filter, { kind: ["panel"], pluginId: null });
    assert.deepEqual(onlyPanel.items.map((it) => it.id), ["panel:p1:home"]);
    assert.deepEqual(onlyPanel.bySource.map((s) => s.pluginId), ["p1"]);
    assert.equal(onlyPanel.summary.sources, 1);
    assert.equal(onlyPanel.summary.panels, 1);
    for (const key of ["settings", "commands", "commandHandlers", "botTools", "trayItems", "eventSubscriptions", "tasks", "openTasks"]) {
      assert.equal(onlyPanel.summary[key], 0, `kind 过滤后 ${key} 应为 0`);
    }
    assert.equal(onlyPanel.summary.hostSubscriptions, 1);
    assert.equal(onlyPanel.summary.hostSubscribers, 2);
    assert.equal(onlyPanel.recentEvents.length, 1);
    assert.deepEqual(onlyPanel.hostSubscriptions, [{ topic: "plugin.p2.ping", count: 2 }]);

    // kind 数组：去重并按输入顺序回显；条目仍按插件内固定 kind 顺序（panel → task）。
    const multi = buildContributionIndex(mgr, { kind: ["task", "panel", "task"] });
    assert.deepEqual(multi.filter.kind, ["task", "panel"]);
    assert.deepEqual(multi.items.map((it) => it.kind), ["panel", "task", "task"]);
    assert.deepEqual(multi.items.map((it) => it.id), ["panel:p1:home", "task:t-2", "task:t-1"]);
    assert.deepEqual(multi.bySource.map((s) => s.pluginId), ["p1"]);
    assert.deepEqual(multi.bySource[0].counts.panels, 1);
    assert.deepEqual(multi.bySource[0].counts.tasks, 2);
    assert.deepEqual(multi.bySource[0].counts.openTasks, 1);
    assert.equal(multi.summary.panels, 1);
    assert.equal(multi.summary.tasks, 2);

    // pluginId 过滤：只留该来源（即使它没有条目）；summary.sources 随 bySource 重算。
    const onlyP2 = buildContributionIndex(mgr, { pluginId: "p2" });
    assert.deepEqual(onlyP2.filter, { kind: null, pluginId: "p2" });
    assert.deepEqual(onlyP2.bySource.map((s) => s.pluginId), ["p2"]);
    assert.deepEqual(onlyP2.items.map((it) => it.kind), ["command", "tray", "event"]);
    assert.equal(onlyP2.summary.sources, 1);
    assert.equal(onlyP2.summary.panels, 0);

    const ghost = buildContributionIndex(mgr, { pluginId: "ghost" });
    assert.equal(ghost.ok, true);
    assert.deepEqual(ghost.items, []);
    assert.deepEqual(ghost.bySource, []);
    assert.equal(ghost.summary.sources, 0);
    assert.equal(ghost.summary.enabledSources, 0);
    assert.equal(ghost.summary.commands, 0);
    assert.equal(ghost.summary.hostSubscriptions, 1);

    // 交叉过滤：p2 没有 panel → 空结果。
    const cross = buildContributionIndex(mgr, { kind: "panel", pluginId: "p2" });
    assert.equal(cross.ok, true);
    assert.deepEqual(cross.items, []);
    assert.deepEqual(cross.bySource, []);
    assert.equal(cross.summary.panels, 0);

    // 非法过滤 → E_INDEX_FILTER（带 message）。
    const badFilters = [
      "panel", 42, true, [], ["panel"], { kind: "bogus" }, { kind: ["panel", "bogus"] }, { kind: 7 },
      { kind: [1] }, { kind: { x: 1 } }, { pluginId: "" }, { pluginId: "   " }, { pluginId: 123 },
      { pluginId: "x".repeat(65) }, { pluginId: ["p1"] },
    ];
    for (const filter of badFilters) {
      const out = buildContributionIndex(mgr, filter);
      assert.equal(out.ok, false, `filter=${JSON.stringify(filter)} 应被拒绝`);
      assert.equal(out.error, "E_INDEX_FILTER");
      assert.equal(typeof out.message, "string");
      assert.ok(out.message.length > 0);
      assert.equal("items" in out, false);
    }
    // 64 字符 pluginId 合法（只是匹配不到）。
    assert.equal(buildContributionIndex(mgr, { pluginId: "x".repeat(64) }).ok, true);
    // 空 kind 数组等价不按 kind 过滤。
    assert.deepEqual(buildContributionIndex(mgr, { kind: [] }).filter, { kind: null, pluginId: null });
  });

  it("停用态：声明项保留 state=disabled、运行时项消失、任务保留；未注册的命令/Bot 工具标 unregistered；tray enabled:false 标 disabled", () => {
    const disabled = {
      id: "off", name: "停用插件", enabled: false, builtin: false, source: "inbox", tier: "opt-in",
      panel: [{ id: "home", label: "首页", kind: "info", zone: "pet" }],
      settings: [{ key: "k", label: "K" }],
      contributions: {
        commands: [{ id: "c1", label: "C1" }, { id: "c2", label: "C2" }],
        botTools: [{ id: "t1", label: "T1", command: "c1", description: "SECRET-DESC" }],
      },
    };
    const mgr = makeFake([disabled], {
      // 真实 manager 停用后 commandHandlers 为空；假 manager 故意让 hasCommand 静态 true，state 仍必须是 disabled。
      hasCommand: () => true,
      tasks: [{ id: "t-1", pluginId: "off", title: "历史任务", status: "done", dueAt: null, createdAt: 1 }],
      eventLog: [], eventDrops: { rate: 0, size: 0, depth: 0, acl: 0, loop: 0 },
    });
    const idx = buildContributionIndex(mgr);
    assert.equal(idx.ok, true);
    assert.equal(idx.bySource[0].enabled, false);
    assert.equal(idx.bySource[0].source, "inbox");
    assert.equal(idx.bySource[0].counts.panels, 1);
    assert.equal(idx.bySource[0].counts.settings, 1);
    assert.equal(idx.bySource[0].counts.commands, 2);
    assert.equal(idx.bySource[0].counts.commandHandlers, 2, "handler 是 manager.hasCommand 的返回值（真实停用时为 false）");
    assert.equal(idx.bySource[0].counts.botTools, 1);
    assert.equal(idx.bySource[0].counts.trayItems, 0);
    assert.equal(idx.bySource[0].counts.eventSubscriptions, 0);
    assert.equal(idx.bySource[0].counts.tasks, 1);
    assert.equal(idx.bySource[0].counts.openTasks, 0);
    const byId = new Map(idx.items.map((it) => [it.id, it]));
    assert.equal(byId.get("panel:off:home").state, "disabled");
    assert.equal(byId.get("panel:off:home").detail.kind, "info");
    assert.equal(byId.get("panel:off:home").detail.zone, "pet");
    assert.equal(byId.get("settings:off:k").state, "disabled");
    assert.equal(byId.get("settings:off:k").detail.type, "text");
    assert.equal(byId.get("command:off:c1").state, "disabled");
    assert.equal(byId.get("botTool:off:t1").state, "disabled");
    assert.equal(byId.get("task:t-1").state, "done");
    assert.equal(byId.get("task:t-1").enabled, false);
    assert.equal(idx.items.some((it) => it.kind === "tray" || it.kind === "event"), false);

    // 启用但命令未注册（handler 缺失）：command/botTool → unregistered；tray enabled:false 保留并标 disabled。
    const half = {
      id: "half", name: "半注册", enabled: true, builtin: true, tier: "opt-in", lastError: "e".repeat(300),
      contributions: {
        commands: [{ id: "c1", label: "C1" }, { id: "c2", label: "C2" }],
        botTools: [{ id: "t1", label: "T1", command: "c1" }, { id: "t2", label: "T2", command: "missing" }],
      },
    };
    const mgr2 = makeFake([half], {
      hasCommand: (id, cmd) => id === "half" && cmd === "c1",
      trayItems: new Map([["half", new Map([
        ["a", { id: "a", label: "可用", enabled: true }],
        ["b", { id: "b", label: "灰掉", enabled: false }],
      ])]]),
      runtime: () => ({ timers: 0, storageKeys: [] }),
    });
    const idx2 = buildContributionIndex(mgr2);
    assert.equal(idx2.bySource[0].source, "builtin");
    assert.equal(idx2.bySource[0].lastError.length, 200);
    assert.equal(idx2.summary.commands, 2);
    assert.equal(idx2.summary.commandHandlers, 1);
    assert.equal(idx2.summary.botTools, 2);
    assert.equal(idx2.summary.trayItems, 2);
    const m2 = new Map(idx2.items.map((it) => [it.id, it]));
    assert.equal(m2.get("command:half:c1").state, "registered");
    assert.deepEqual(m2.get("command:half:c1").detail, { command: "c1", handler: true });
    assert.equal(m2.get("command:half:c2").state, "unregistered");
    assert.deepEqual(m2.get("command:half:c2").detail, { command: "c2", handler: false });
    assert.equal(m2.get("botTool:half:t1").state, "registered");
    assert.equal(m2.get("botTool:half:t2").state, "unregistered");
    assert.equal(m2.get("tray:half:a").state, "registered");
    assert.equal(m2.get("tray:half:b").state, "disabled");
    assert.deepEqual(m2.get("tray:half:b").detail, { enabled: false });
    // 无 hasCommand 时回退 commandHandlers（key === `${pluginId}:${command}`）。
    const fb = makeFake([{
      id: "fb", name: "回退", enabled: true,
      contributions: { commands: [{ id: "c1", label: "C1" }] },
    }], {
      commandHandlers: new Map([["fb:c1", { pluginId: "fb", fn: () => {} }]]),
    });
    delete fb.hasCommand;
    const idx3 = buildContributionIndex(fb);
    assert.equal(idx3.items.find((it) => it.id === "command:fb:c1").state, "registered");
    assert.equal(idx3.summary.commandHandlers, 1);
  });

  it("容错：list 抛错/缺失 → E_INDEX；缺 hostSubscriptions/eventLog/eventDrops/trayItems/itemsOf/runtime 不抛", () => {
    const throwing = makeFake([], { list() { throw new Error("boom"); } });
    assert.deepEqual(buildContributionIndex(throwing), { ok: false, error: "E_INDEX" });
    assert.deepEqual(buildContributionIndex({}), { ok: false, error: "E_INDEX" });
    assert.deepEqual(buildContributionIndex(null), { ok: false, error: "E_INDEX" });
    assert.deepEqual(buildContributionIndex({ list: 42 }), { ok: false, error: "E_INDEX" });

    const minimal = { list: () => [{ id: "m", name: "极简", enabled: true }] };
    const idx = buildContributionIndex(minimal);
    assert.equal(idx.ok, true);
    assert.equal(idx.lifecycleVersion, 0);
    assert.deepEqual(idx.hostSubscriptions, []);
    assert.deepEqual(idx.recentEvents, []);
    assert.deepEqual(idx.summary.eventDrops, { rate: 0, size: 0, depth: 0, acl: 0, loop: 0 });
    assert.deepEqual(idx.bySource, [{
      pluginId: "m", pluginName: "极简", source: "installed", builtin: false, tier: "opt-in",
      enabled: true, lastError: null,
      counts: {
        panels: 0, settings: 0, commands: 0, commandHandlers: 0, botTools: 0, trayItems: 0,
        eventSubscriptions: 0, tasks: 0, openTasks: 0, timers: 0, storageKeys: 0,
      },
    }]);
    assert.equal(idx.summary.sources, 1);
    assert.equal(idx.summary.enabledSources, 1);
    assert.equal(idx.summary.sources, idx.bySource.length);

    // 容错：hostSubscriptions/runtime/listTasks 抛错、trayItems 缺失、hasCommand 抛错、eventSubs 结构异常。
    const rough = {
      lifecycleVersion: "bad",
      list: () => [
        { id: "r", name: "粗糙", enabled: true, contributions: { commands: [{ id: "c", label: "C" }] } },
        null,
        { name: "没有 id" },
      ],
      hasCommand() { throw new Error("nope"); },
      listTasks() { throw new Error("nope"); },
      runtime() { throw new Error("nope"); },
      hostSubscriptions() { throw new Error("nope"); },
      trayItems: { not: "a map" },
      eventSubs: "not a map",
      eventLog: [{ topic: "plugin.r.x", source: "r", at: 1, bytes: 2, payload: "SECRET-PAYLOAD" }, null, 7],
      eventDrops: { rate: "3", size: -1, depth: NaN, acl: Infinity, loop: "x" },
    };
    const idxR = buildContributionIndex(rough);
    assert.equal(idxR.ok, true);
    assert.equal(idxR.lifecycleVersion, 0);
    assert.deepEqual(idxR.bySource.map((s) => s.pluginId), ["r"]);
    assert.equal(idxR.items[0].state, "unregistered");
    assert.equal(idxR.items[0].detail.handler, false);
    assert.deepEqual(idxR.hostSubscriptions, []);
    assert.deepEqual(idxR.recentEvents, [{ topic: "plugin.r.x", source: "r", at: 1, bytes: 2 }]);
    assert.deepEqual(idxR.summary.eventDrops, { rate: 3, size: 0, depth: 0, acl: 0, loop: 0 });
    assert.equal(JSON.stringify(idxR).includes("SECRET-PAYLOAD"), false);
  });

  it("宿主事件元数据：recentEvents 新→旧且 ≤20、只 4 个字段；hostSubscriptions 去 label/fn 并排序；eventDrops 归一", () => {
    const log = [];
    for (let i = 0; i < 25; i += 1) {
      log.push({
        topic: `plugin.p.e${i}`, source: "p", at: 1000 + i, bytes: 10 + i,
        payload: { blob: `SECRET-PAYLOAD-${i}` }, fn: () => "SECRET-FN", label: "SECRET-LABEL",
      });
    }
    const mgr = makeFake([{ id: "p", name: "P", enabled: true }], {
      eventLog: log,
      eventDrops: { rate: 4, size: 2, depth: 1, acl: 3, loop: 5 },
      hostSubscriptions: () => [
        { topic: "plugin.z.x", count: 2, label: "SECRET-LABEL", fn: () => {} },
        { topic: "plugin.a.x", count: 1, label: "SECRET-LABEL-2" },
        { topic: "", count: 9 },
        null,
      ],
    });
    const idx = buildContributionIndex(mgr);
    assert.equal(idx.recentEvents.length, 20);
    assert.equal(idx.recentEvents[0].topic, "plugin.p.e24");
    assert.equal(idx.recentEvents[19].topic, "plugin.p.e5");
    for (const ev of idx.recentEvents) assert.deepEqual(Object.keys(ev).sort(), ["at", "bytes", "source", "topic"]);
    assert.deepEqual(idx.recentEvents[0], { topic: "plugin.p.e24", source: "p", at: 1024, bytes: 34 });
    assert.deepEqual(idx.hostSubscriptions, [{ topic: "plugin.a.x", count: 1 }, { topic: "plugin.z.x", count: 2 }]);
    for (const sub of idx.hostSubscriptions) assert.deepEqual(Object.keys(sub).sort(), ["count", "topic"]);
    assert.equal(idx.summary.hostSubscriptions, 2);
    assert.equal(idx.summary.hostSubscribers, 3);
    assert.deepEqual(idx.summary.eventDrops, { rate: 4, size: 2, depth: 1, acl: 3, loop: 5 });
    const text = JSON.stringify(idx);
    for (const secret of ["SECRET-PAYLOAD", "SECRET-FN", "SECRET-LABEL", "SECRET-LABEL-2", "\"payload\""]) {
      assert.equal(text.includes(secret), false, `索引不应包含 ${secret}`);
    }
    // 过滤不禁用全局宿主诊断信息。
    const filtered = buildContributionIndex(mgr, { kind: "panel" });
    assert.equal(filtered.recentEvents.length, 20);
    assert.equal(filtered.summary.hostSubscriptions, 2);
    assert.equal(filtered.summary.hostSubscribers, 3);
    assert.deepEqual(filtered.summary.eventDrops, { rate: 4, size: 2, depth: 1, acl: 3, loop: 5 });
    assert.equal(filtered.summary.sources, 0);
  });
});

// ---------------------------------------------------------------------------
// 2) 真实 PluginManager + 临时 dev 夹具
// ---------------------------------------------------------------------------

const FIXTURE_ID = "w3-index-demo";
const PIN = `plugin.${FIXTURE_ID}.ping`;
const PERMISSIONS = [
  "kernel.events", "plugin.storage", "plugin.settings", "tray.contribution",
  "assistant.task", "notify.bubble", "plugin.timer",
];

function writeFixture(base) {
  const dir = path.join(base, FIXTURE_ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    kind: "plugin", id: FIXTURE_ID, name: "W3 索引夹具", version: "1.0.0", apiVersion: 1, main: "main.js",
    description: "索引测试夹具", capabilities: PERMISSIONS, permissions: PERMISSIONS,
    settings: [
      { key: "step", label: "步长", type: "number", default: 5, min: 1, max: 60, help: "SECRET-SETTING-HELP" },
      { key: "note", label: "备注", type: "text", default: "默认", maxLength: 40 },
    ],
    panel: [{ id: "home", label: "W3 面板", kind: "list", zone: "pet", command: "w3Panel" }],
    contributions: {
      commands: [
        { id: "w3Panel", label: "面板读取" },
        { id: "w3Ping", label: "发送测试事件" },
        { id: "w3Tool", label: "Bot 工具命令" },
      ],
      botTools: [{
        id: "ping", label: "测试 Ping", description: "SECRET-TOOL-DESC 只是测试工具", command: "w3Ping",
        parameters: { type: "object", properties: { note: { type: "string", description: "SECRET-PARAM-DESC" } } },
      }],
    },
  }));
  fs.writeFileSync(path.join(dir, "main.js"), `
    ctx.commands.on("w3Panel", function () { return { ok: true, items: [{ id: "a", label: "A" }] }; });
    ctx.commands.on("w3Ping", function () {
      ctx.events.emit("${PIN}", { n: 2 });
      ctx.events.emit("plugin.command.done", { ok: true, command: "w3Ping" });
      return { ok: true };
    });
    ctx.commands.on("w3Tool", function () { return { ok: true }; });
    ctx.events.on("plugin.host.note", function (raw) { ctx.storage.set("note_seen", raw); });
    ctx.events.on("plugin.host.chat.clear", function () { ctx.storage.set("chat_leak", "1"); });
    ctx.tray.addItem({ id: "ping", label: "发送 Ping", onClick: function () {
      ctx.events.emit("${PIN}", { n: 2 });
      ctx.events.emit("plugin.command.done", { ok: true, command: "w3Ping" });
    } });
    ctx.tray.addItem({ id: "muted", label: "静音项", enabled: false, onClick: function () {} });
    ctx.tray.addItem({ id: "third", label: "第三项", onClick: function () {} });
    if (!ctx.task.list().length) ctx.task.add({ title: "W3 索引任务", dueMin: 60 });
    ctx.storage.set("boot", "1");
    ctx.timer.after(60000, function () {});
  `);
  return dir;
}

async function setupReal() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-contrib-index-"));
  const logs = [];
  const mgr = new PluginManager({
    root: path.join(base, "plugins"), devInbox: false,
    log: (m) => logs.push(m), toast: () => {}, bubble: () => {}, rebuildTray: () => {},
  });
  const dir = writeFixture(base);
  const loaded = await mgr.loadDev(dir);
  assert.equal(loaded.ok, true, loaded.error);
  // 写入一条真实设置值，验证索引不泄漏 values。
  const saved = mgr.setSetting(FIXTURE_ID, "note", "TOPSECRET-STORED-VALUE");
  assert.equal(saved.ok, true, JSON.stringify(saved));
  return {
    base, mgr, logs, dir,
    cleanup() {
      try { mgr.dispose(); } catch { /* 尽力清理 */ }
      try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 尽力清理 */ }
    },
  };
}

const SECRETS = [
  "TOPSECRET-STORED-VALUE", "SECRET-SETTING-HELP", "SECRET-TOOL-DESC", "SECRET-PARAM-DESC",
  "/plugin-logs/", "plugin-data", "chat_leak", "note_seen",
];

describe("W3 贡献索引：真实 manager + dev 夹具", () => {
  it("7 类条目、来源/状态/计数、kind/pluginId 过滤、无敏感字段、manager.contributionIndex 委托", async () => {
    const env = await setupReal();
    try {
      const { mgr } = env;
      assert.equal(typeof mgr.contributionIndex, "function");
      const idx = mgr.contributionIndex();
      assert.equal(idx.ok, true);
      assert.equal(idx.lifecycleVersion, mgr.lifecycleVersion);
      assert.equal(typeof idx.generatedAt, "number");
      assert.deepEqual(idx.filter, { kind: null, pluginId: null });
      assert.deepEqual(idx.recentEvents, []);
      assert.deepEqual(idx.hostSubscriptions, []);
      assert.deepEqual(idx.summary.eventDrops, { rate: 0, size: 0, depth: 0, acl: 0, loop: 0 });

      // 只有夹具（临时 userData 无其他插件/内置）。
      assert.deepEqual(idx.bySource.map((s) => s.pluginId), [FIXTURE_ID]);
      const src = idx.bySource[0];
      assert.deepEqual(Object.keys(src).sort(), BYSOURCE_KEYS);
      assert.equal(src.pluginName, "W3 索引夹具");
      assert.equal(src.source, "manual");
      assert.equal(src.builtin, false);
      assert.equal(src.tier, "opt-in");
      assert.equal(src.enabled, true);
      assert.equal(src.lastError, null);
      assert.deepEqual(src.counts, {
        panels: 1, settings: 2, commands: 3, commandHandlers: 3, botTools: 1, trayItems: 3,
        eventSubscriptions: 1, tasks: 1, openTasks: 1, timers: 1, storageKeys: 1,
      });
      // 7 类全部出现，且按插件内固定 kind 顺序（panel → settings → command → botTool → tray → event → task）。
      const kinds = sourceKinds(idx.items);
      assert.deepEqual(kinds, [
        "panel", "settings", "settings", "command", "command", "command", "botTool",
        "tray", "tray", "tray", "event", "task",
      ]);
      for (const it of idx.items) {
        assert.deepEqual(Object.keys(it).sort(), ITEM_KEYS);
        assert.equal(it.pluginId, FIXTURE_ID);
        assert.equal(it.pluginName, "W3 索引夹具");
        assert.equal(it.source, "manual");
        assert.equal(it.enabled, true);
      }
      const byId = new Map(idx.items.map((it) => [it.id, it]));
      assert.deepEqual(byId.get(`panel:${FIXTURE_ID}:home`), {
        id: `panel:${FIXTURE_ID}:home`, kind: "panel", pluginId: FIXTURE_ID, pluginName: "W3 索引夹具",
        source: "manual", enabled: true, label: "W3 面板", state: "available",
        detail: { kind: "list", zone: "pet" },
      });
      assert.deepEqual(byId.get(`settings:${FIXTURE_ID}:step`).detail, { key: "step", type: "number" });
      assert.equal(byId.get(`settings:${FIXTURE_ID}:step`).label, "步长");
      assert.equal(byId.get(`settings:${FIXTURE_ID}:step`).state, "available");
      assert.deepEqual(byId.get(`settings:${FIXTURE_ID}:note`).detail, { key: "note", type: "text" });
      for (const cid of ["w3Panel", "w3Ping", "w3Tool"]) {
        const it = byId.get(`command:${FIXTURE_ID}:${cid}`);
        assert.equal(it.state, "registered", cid);
        assert.equal(it.enabled, true);
        assert.deepEqual(it.detail, { command: cid, handler: true });
      }
      assert.deepEqual(byId.get(`command:${FIXTURE_ID}:w3Ping`).label, "发送测试事件");
      const botTool = byId.get(`botTool:${FIXTURE_ID}:ping`);
      assert.equal(botTool.state, "registered");
      assert.equal(botTool.label, "测试 Ping");
      assert.deepEqual(botTool.detail, { command: "w3Ping" });
      assert.equal(byId.get(`tray:${FIXTURE_ID}:ping`).label, "发送 Ping");
      assert.equal(byId.get(`tray:${FIXTURE_ID}:ping`).state, "registered");
      assert.deepEqual(byId.get(`tray:${FIXTURE_ID}:ping`).detail, { enabled: true });
      assert.equal(byId.get(`tray:${FIXTURE_ID}:muted`).state, "disabled");
      assert.deepEqual(byId.get(`tray:${FIXTURE_ID}:muted`).detail, { enabled: false });
      // 事件只留下 ACL 允许的 plugin.host.note（chat.clear 被拒）。
      const ev = byId.get(`event:${FIXTURE_ID}:plugin.host.note`);
      assert.ok(ev, "应有 plugin.host.note 订阅");
      assert.equal(ev.label, "plugin.host.note");
      assert.equal(ev.state, "subscribed");
      assert.deepEqual(ev.detail, { topic: "plugin.host.note" });
      assert.equal(idx.items.some((it) => it.kind === "event" && it.id !== ev.id), false, "chat.clear 不应出现");
      const task = idx.items.find((it) => it.kind === "task");
      assert.match(task.id, /^task:t-/);
      assert.equal(task.label, "W3 索引任务");
      assert.equal(task.state, "open");
      assert.equal(task.detail.status, "open");
      assert.equal(typeof task.detail.dueAt, "number");
      assert.equal(typeof task.detail.createdAt, "number");

      assert.equal(idx.summary.sources, 1);
      assert.equal(idx.summary.enabledSources, 1);
      assert.equal(idx.summary.panels, 1);
      assert.equal(idx.summary.settings, 2);
      assert.equal(idx.summary.commands, 3);
      assert.equal(idx.summary.commandHandlers, 3);
      assert.equal(idx.summary.botTools, 1);
      assert.equal(idx.summary.trayItems, 3);
      assert.equal(idx.summary.eventSubscriptions, 1);
      assert.equal(idx.summary.tasks, 1);
      assert.equal(idx.summary.openTasks, 1);
      assert.equal(idx.summary.hostSubscriptions, 0);
      assert.equal(idx.summary.hostSubscribers, 0);
      assert.equal(idx.summary.timers, 1);
      assert.equal(idx.summary.storageKeys, 1);

      // 隐私：无 values/onClick/parameters/原文/路径/目录/权限数组/日志。
      assertNoLeak(idx, SECRETS);
      assert.equal(JSON.stringify(idx).includes("plugin.json"), false);

      // 过滤（真实）：kind=task → 只有任务；bySource 只留该来源；任务不受 enabled 分组影响。
      const onlyTask = mgr.contributionIndex({ kind: "task" });
      assert.deepEqual(onlyTask.filter, { kind: ["task"], pluginId: null });
      assert.deepEqual(onlyTask.items.map((it) => it.kind), ["task"]);
      assert.deepEqual(onlyTask.bySource.map((s) => s.pluginId), [FIXTURE_ID]);
      assert.equal(onlyTask.bySource[0].counts.tasks, 1);
      assert.equal(onlyTask.bySource[0].counts.panels, 0);
      assert.equal(onlyTask.summary.panels, 0);
      assert.equal(onlyTask.summary.tasks, 1);
      assert.equal(onlyTask.summary.openTasks, 1);
      // timers/storageKeys 不属任何 kind：kind 过滤时按过滤结果归零；仅 pluginId 过滤时保留。
      assert.equal(onlyTask.summary.timers, 0);
      assert.equal(onlyTask.summary.storageKeys, 0);
      assert.equal(onlyTask.bySource[0].counts.timers, 0);
      assert.equal(onlyTask.bySource[0].counts.storageKeys, 0);

      // pluginId 过滤（真实）：只留指定来源；不存在来源为空。
      const onlySelf = mgr.contributionIndex({ pluginId: FIXTURE_ID });
      assert.deepEqual(onlySelf.filter, { kind: null, pluginId: FIXTURE_ID });
      assert.equal(onlySelf.items.length, idx.items.length);
      assert.deepEqual(onlySelf.bySource.map((s) => s.pluginId), [FIXTURE_ID]);
      assert.equal(onlySelf.summary.timers, 1, "仅 pluginId 过滤保留来源运行态事实");
      assert.equal(onlySelf.summary.storageKeys, 1);
      assert.equal(onlySelf.bySource[0].counts.timers, 1);
      assert.equal(onlySelf.bySource[0].counts.storageKeys, 1);
      const ghost = mgr.contributionIndex({ pluginId: "no-such-plugin" });
      assert.equal(ghost.ok, true);
      assert.deepEqual(ghost.items, []);
      assert.deepEqual(ghost.bySource, []);
      assert.equal(ghost.summary.sources, 0);
      assert.equal(ghost.summary.tasks, 0);

      // 非法过滤（真实）。
      const bad = mgr.contributionIndex({ kind: "nope" });
      assert.equal(bad.ok, false);
      assert.equal(bad.error, "E_INDEX_FILTER");
      assert.equal(typeof bad.message, "string");
      assert.equal(mgr.contributionIndex({ pluginId: "" }).error, "E_INDEX_FILTER");
      assert.equal(mgr.contributionIndex("panel").error, "E_INDEX_FILTER");
    } finally {
      env.cleanup();
    }
  });

  it("停用：声明项保留 state=disabled，tray/event/commandHandlers 归零，任务保留；重启用恢复", async () => {
    const env = await setupReal();
    try {
      const { mgr } = env;
      const before = mgr.contributionIndex({});
      const taskId = before.items.find((it) => it.kind === "task").id;

      const off = await mgr.setEnabled(FIXTURE_ID, false);
      assert.equal(off.ok, true, JSON.stringify(off));
      assert.equal(mgr.lifecycleVersion > before.lifecycleVersion, true, "停用应推进 lifecycleVersion");

      const idx = mgr.contributionIndex({});
      assert.equal(idx.ok, true);
      assert.equal(idx.lifecycleVersion, mgr.lifecycleVersion);
      const src = idx.bySource.find((s) => s.pluginId === FIXTURE_ID);
      assert.equal(src.enabled, false);
      assert.equal(idx.summary.enabledSources, 0);
      assert.deepEqual(src.counts, {
        panels: 1, settings: 2, commands: 3, commandHandlers: 0, botTools: 1, trayItems: 0,
        eventSubscriptions: 0, tasks: 1, openTasks: 1, timers: 0, storageKeys: 1,
      });
      assert.equal(idx.summary.panels, 1);
      assert.equal(idx.summary.settings, 2);
      assert.equal(idx.summary.commands, 3);
      assert.equal(idx.summary.commandHandlers, 0);
      assert.equal(idx.summary.botTools, 1);
      assert.equal(idx.summary.trayItems, 0);
      assert.equal(idx.summary.eventSubscriptions, 0);
      assert.equal(idx.summary.tasks, 1);
      assert.equal(idx.summary.openTasks, 1);
      assert.equal(idx.summary.timers, 0);
      assert.equal(idx.summary.storageKeys, 1);

      // 声明项仍在，state=disabled；运行时项消失；任务保留。
      assert.equal(idx.items.some((it) => it.kind === "tray" || it.kind === "event"), false);
      const byId = new Map(idx.items.map((it) => [it.id, it]));
      assert.equal(byId.get(`panel:${FIXTURE_ID}:home`).state, "disabled");
      assert.equal(byId.get(`panel:${FIXTURE_ID}:home`).enabled, false);
      for (const key of ["step", "note"]) assert.equal(byId.get(`settings:${FIXTURE_ID}:${key}`).state, "disabled");
      for (const cid of ["w3Panel", "w3Ping", "w3Tool"]) {
        assert.equal(byId.get(`command:${FIXTURE_ID}:${cid}`).state, "disabled");
        assert.equal(byId.get(`command:${FIXTURE_ID}:${cid}`).detail.handler, false);
      }
      assert.equal(byId.get(`botTool:${FIXTURE_ID}:ping`).state, "disabled");
      const task = byId.get(taskId);
      assert.ok(task, "任务保留");
      assert.equal(task.state, "open");
      assert.equal(task.enabled, false);
      assert.equal(task.detail.status, "open");

      // 停用态过滤：kind:tray → 空；kind:panel → 保留 disabled 面板。
      const traysOff = mgr.contributionIndex({ kind: "tray" });
      assert.deepEqual(traysOff.items, []);
      assert.deepEqual(traysOff.bySource, []);
      assert.equal(traysOff.summary.sources, 0);
      const panelsOff = mgr.contributionIndex({ kind: "panel" });
      assert.equal(panelsOff.items.length, 1);
      assert.equal(panelsOff.items[0].state, "disabled");
      assert.equal(panelsOff.summary.panels, 1);
      assert.equal(panelsOff.summary.trayItems, 0);

      // 重启用：运行时条目与 state 恢复；任务不重复添加（夹具按 ctx.task.list() 去重）。
      const on = await mgr.setEnabled(FIXTURE_ID, true);
      assert.equal(on.ok, true, JSON.stringify(on));
      const back = mgr.contributionIndex({});
      const src2 = back.bySource.find((s) => s.pluginId === FIXTURE_ID);
      assert.equal(src2.enabled, true);
      assert.deepEqual(src2.counts, before.bySource[0].counts);
      const byId2 = new Map(back.items.map((it) => [it.id, it]));
      assert.equal(byId2.get(`panel:${FIXTURE_ID}:home`).state, "available");
      for (const cid of ["w3Panel", "w3Ping", "w3Tool"]) assert.equal(byId2.get(`command:${FIXTURE_ID}:${cid}`).state, "registered");
      assert.equal(byId2.get(`botTool:${FIXTURE_ID}:ping`).state, "registered");
      assert.equal(byId2.get(`tray:${FIXTURE_ID}:ping`).state, "registered");
      assert.equal(byId2.get(`event:${FIXTURE_ID}:plugin.host.note`).state, "subscribed");
      assert.equal(back.summary.tasks, 1, "重启用不重复加任务");
      assert.equal(back.summary.openTasks, 1);
      assert.equal(back.items.find((it) => it.kind === "task").id, taskId);
      assert.equal(back.items.find((it) => it.kind === "task").enabled, true);
    } finally {
      env.cleanup();
    }
  });

  it("宿主订阅与 recentEvents：来源/新→旧/字节数/无 payload；取消后 hostSubscriptions 归零、日志仍保留；过滤仍全局", async () => {
    const env = await setupReal();
    try {
      const { mgr } = env;
      const got = [];
      const handler = (ev) => got.push(ev);
      const offPing = mgr.hostSubscribe(PIN, handler, { label: "SECRET-WATCHER-LABEL" });
      const offDone = mgr.hostSubscribe("plugin.command.done", handler);
      const offForeign = mgr.hostSubscribe("plugin.foreign-x.ping", handler);
      assert.equal(typeof offPing, "function");

      // 真实命令触发：先 own ping {n:2}，再 plugin.command.done。
      const call = mgr.callCommand(FIXTURE_ID, "w3Ping", {});
      assert.equal(call.ok, true, JSON.stringify(call));
      assert.equal(got.length, 2);
      assert.equal(got[0].topic, PIN);
      assert.equal(got[0].source, FIXTURE_ID);
      assert.deepEqual(got[0].payload, { n: 2 });
      assert.equal(got[1].topic, "plugin.command.done");
      assert.equal(got[1].source, FIXTURE_ID);
      assert.deepEqual(got[1].payload, { ok: true, command: "w3Ping" });
      assert.equal(mgr.eventLog.length, 2);

      const idx = mgr.contributionIndex({});
      assert.deepEqual(idx.hostSubscriptions, [
        { topic: "plugin.command.done", count: 1 },
        { topic: "plugin.foreign-x.ping", count: 1 },
        { topic: PIN, count: 1 },
      ]);
      assert.deepEqual(idx.hostSubscriptions, mgr.hostSubscriptions());
      assert.equal(idx.summary.hostSubscriptions, 3);
      assert.equal(idx.summary.hostSubscribers, 3);
      assert.equal(idx.recentEvents.length, 2);
      assert.equal(idx.recentEvents[0].topic, "plugin.command.done", "recentEvents 新→旧");
      assert.equal(idx.recentEvents[1].topic, PIN);
      for (const ev of idx.recentEvents) {
        assert.deepEqual(Object.keys(ev).sort(), ["at", "bytes", "source", "topic"]);
        assert.equal(ev.source, FIXTURE_ID);
        assert.equal(typeof ev.at, "number");
        assert.equal(typeof ev.bytes, "number");
      }
      assert.equal(idx.recentEvents[0].bytes, Buffer.byteLength(JSON.stringify({ ok: true, command: "w3Ping" })));
      assert.equal(idx.recentEvents[1].bytes, Buffer.byteLength(JSON.stringify({ n: 2 })));
      assert.equal(JSON.stringify(idx).includes("SECRET-WATCHER-LABEL"), false, "label 不进索引");
      assert.equal(JSON.stringify(idx).includes("\"payload\""), false, "payload 原文不进索引");
      assert.equal(idx.recentEvents.some((ev) => "payload" in ev), false, "recentEvents 只保留 4 个元数据字段");
      assert.equal(idx.summary.eventDrops.rate, 0);
      assert.equal(idx.summary.eventDrops.size, 0);
      assert.equal(idx.summary.eventDrops.depth, 0);
      assert.equal(idx.summary.eventDrops.acl, 0);
      assert.equal(idx.summary.eventDrops.loop, 0);

      // 过滤不影响全局宿主诊断数据。
      const filtered = mgr.contributionIndex({ kind: "panel" });
      assert.deepEqual(filtered.hostSubscriptions, idx.hostSubscriptions);
      assert.deepEqual(filtered.recentEvents, idx.recentEvents);
      assert.equal(filtered.summary.hostSubscriptions, 3);
      assert.equal(filtered.summary.hostSubscribers, 3);

      // 取消订阅：hostSubscriptions 归零；eventLog/recentEvents 保留为诊断。
      offPing();
      offDone();
      offForeign();
      const after = mgr.contributionIndex({});
      assert.deepEqual(after.hostSubscriptions, []);
      assert.equal(after.summary.hostSubscriptions, 0);
      assert.equal(after.summary.hostSubscribers, 0);
      assert.equal(after.recentEvents.length, 2);
      // 取消后再次触发命令：宿主不再收到，eventLog 不增长。
      mgr.callCommand(FIXTURE_ID, "w3Ping", {});
      assert.equal(got.length, 2);
      assert.equal(mgr.contributionIndex({}).recentEvents.length, 2);
    } finally {
      env.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 3) 查询接线：plugin:contributions IPC + preload
// ---------------------------------------------------------------------------

const { registerPluginIpc } = require("../../src/plugin-host/ipc.js");

function ipcHarness(pluginManager) {
  const handlers = {};
  registerPluginIpc({
    deps: {
      pluginManager, CAPABILITY_CATALOG: [], listExamples: () => [], findExample: () => null,
      scaffoldPlugin: () => ({}), packPlugin: () => ({}),
    },
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
    app: { getPath: () => os.tmpdir() },
    path, fs,
    shell: { openPath: async () => "" },
    clipboard: { writeText: () => {} },
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: async () => ({ response: 0 }),
  });
  return (channel, ...args) => handlers[channel]({}, ...args);
}

describe("W3 查询接线：plugin:contributions IPC + preload", () => {
  it("IPC：直接返回 builder 结果；非对象 filter 当 {}；非法 filter 透传 E_INDEX_FILTER；manager/方法缺失或抛错 → E_PLUGIN_INDEX", async () => {
    const env = await setupReal();
    try {
      const call = ipcHarness(env.mgr);
      const one = call("plugin:contributions", { kind: "panel" });
      assert.equal(one.ok, true);
      assert.deepEqual(one.filter, { kind: ["panel"], pluginId: null });
      assert.deepEqual(one.items.map((it) => it.kind), ["panel"]);
      assert.equal(one.summary.sources, 1);
      assert.equal(one.items[0].id, `panel:${FIXTURE_ID}:home`);

      // 非对象 filter 当 {}（不过滤）。
      for (const raw of [undefined, null, "panel", 42, true]) {
        const all = call("plugin:contributions", raw);
        assert.equal(all.ok, true, `filter=${String(raw)} 应回全量索引`);
        assert.deepEqual(all.filter, { kind: null, pluginId: null });
        assert.equal(all.summary.sources, 1);
        assert.ok(all.items.length >= 12);
      }
      // 非法对象 filter → builder 的 E_INDEX_FILTER 原样返回（带 message）。
      const bad = call("plugin:contributions", { kind: "bogus" });
      assert.equal(bad.ok, false);
      assert.equal(bad.error, "E_INDEX_FILTER");
      assert.equal(typeof bad.message, "string");
      assert.equal(call("plugin:contributions", { pluginId: "" }).error, "E_INDEX_FILTER");
      // 直接返回 builder 结果：与 manager.contributionIndex 同口径（generatedAt 时间戳除外）。
      const direct = env.mgr.contributionIndex({ kind: "task" });
      const viaIpc = call("plugin:contributions", { kind: "task" });
      assert.deepEqual({ ...viaIpc, generatedAt: 0 }, { ...direct, generatedAt: 0 });

      // 真实 IPC 返回的索引同样不含敏感字段。
      const full = call("plugin:contributions", {});
      assertNoLeak(full, SECRETS);
    } finally {
      env.cleanup();
    }

    assert.deepEqual(ipcHarness(null)("plugin:contributions", {}), { ok: false, error: "E_PLUGIN_INDEX" });
    const noMethod = ipcHarness({ list: () => [] });
    assert.deepEqual(noMethod("plugin:contributions", {}), { ok: false, error: "E_PLUGIN_INDEX" });
    const throwing = ipcHarness({ contributionIndex() { throw new Error("boom"); } });
    assert.deepEqual(throwing("plugin:contributions", {}), { ok: false, error: "E_PLUGIN_INDEX" });
  });

  it("preload 暴露 pluginContributions → ipcRenderer.invoke('plugin:contributions', filter)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../src/preload.js"), "utf8");
    assert.match(src, /pluginContributions:\s*\(filter\)\s*=>\s*ipcRenderer\.invoke\("plugin:contributions",\s*filter\)/);
    const ipc = fs.readFileSync(path.join(__dirname, "../../src/plugin-host/ipc.js"), "utf8");
    assert.match(ipc, /ipcMain\.handle\("plugin:contributions"/);
    assert.match(ipc, /E_PLUGIN_INDEX/);
  });
});
