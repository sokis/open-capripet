"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "../../src/renderer/panel-nav.js"), "utf8");
const assistantSource = fs.readFileSync(
  path.join(__dirname, "../../src/renderer/assistant.js"), "utf8");

const plain = (v) => JSON.parse(JSON.stringify(v));

function load(extraWindow = {}) {
  const window = { ...extraWindow };
  vm.runInNewContext(source, { window });
  return window.createPanelNav;
}

function el() {
  return {
    innerHTML: "",
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
  };
}

function makeNav({ plugins, view = "todo", subs = { pet: "packs", settings: "general" }, pluginsLoaded = true, features = null, api, pages, say, onRefresh, extraWindow }) {
  const els = {
    "#tabs": el(), "#subtabs": el(), "#plugin-page-inner": el(),
  };
  const S = {
    view, subs, plugins, pluginsLoaded, features, items: [],
    mood: null, brief: null, tasks: [], pluginNames: {}, packInfo: null,
  };
  const nav = load(extraWindow)({
    S,
    $: (sel) => els[sel] || null,
    esc: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    viewOf: {
      care: { chat: "chat" },
      pet: { packs: "packs", stories: "stories", plugins: "plugins", memory: "memory" },
      settings: { general: "settings", advanced: "advanced", map: "map", rules: "rules" },
    },
    subtabs: {
      pet: [["packs", "宠物包"], ["stories", "剧情", "pet.stories"], ["plugins", "插件"], ["memory", "记忆", "pet.memory"]],
      settings: [["general", "通用"], ["rules", "提醒规则", "assistant.rules"], ["map", "发现"]],
    },
    api, pages, say, onRefresh,
  });
  return { nav, S, els };
}

const plugin = (id, panel, { builtin = false, enabled = true } = {}) => ({
  id, name: id, version: "1.0.0", builtin, enabled, panel,
  description: `${id} 说明`, capabilities: ["ai.chat"], permissions: ["ai.chat", "ui.push"],
});

describe("助理面板插件贡献页", () => {
  it("内置插件的 chat 页追加为一级「陪伴」页，顺序由 order 决定", () => {
    const { nav, els } = makeNav({
      plugins: [plugin("ai-companion", [{ id: "companion", label: "陪伴", kind: "chat", zone: "main", order: 20 }], { builtin: true })],
    });
    nav.renderTabs();
    const html = els["#tabs"].innerHTML;
    assert.match(html, /data-view="care"[^>]*>陪伴/);
    assert.ok(html.indexOf('data-view="todo"') < html.indexOf('data-view="care"'));
    assert.ok(html.indexOf('data-view="care"') < html.indexOf('data-view="pet"'));
    assert.ok(html.indexOf('data-view="pet"') < html.indexOf('data-view="settings"'));
  });

  it("第三方不能加一级页，但可以在宠物/设置二级页挂 info 页", () => {
    const { nav, els, S } = makeNav({
      plugins: [plugin("demo-plugin", [
        { id: "top", label: "抢占一级", kind: "info", zone: "main" },
        { id: "about", label: "说明", kind: "info", zone: "pet" },
      ])],
      view: "pet",
    });
    nav.renderTabs();
    assert.ok(!els["#tabs"].innerHTML.includes("抢占一级"));

    nav.renderSubtabs();
    assert.match(els["#subtabs"].innerHTML, /data-sub="plugin:demo-plugin:about"[^>]*>说明/);

    S.subs.pet = "plugin:demo-plugin:about";
    assert.equal(nav.activeView(), "plugin");
    nav.renderPluginPage();
    const page = els["#plugin-page-inner"].innerHTML;
    assert.match(page, /插件页面/);
    assert.match(page, /demo-plugin 说明/);
  });

  it("插件停用/缺失后「陪伴」页消失并退回核心待办页", () => {
    const off = makeNav({
      plugins: [plugin("ai-companion", [{ id: "companion", label: "陪伴", kind: "chat", zone: "main" }], { builtin: true, enabled: false })],
      view: "care",
    });
    off.nav.normalize();
    assert.equal(off.S.view, "todo");
    off.nav.renderTabs();
    assert.ok(!off.els["#tabs"].innerHTML.includes('data-view="care"'));

    const on = makeNav({
      plugins: [plugin("ai-companion", [{ id: "companion", label: "陪伴", kind: "chat", zone: "main" }], { builtin: true })],
      view: "care",
    });
    on.nav.normalize();
    assert.equal(on.S.view, "care");
    assert.equal(on.nav.activeView(), "chat");
  });

  it("插件贡献的二级页 label 走 esc，不能注入 HTML（W2 安全回归）", () => {
    const { nav, els } = makeNav({
      plugins: [plugin("evil-plugin", [
        { id: "evil", label: '<img src=x onerror="window.__pwn=1">', kind: "list", zone: "pet", command: "x" },
      ])],
      view: "pet",
    });
    nav.renderSubtabs();
    const html = els["#subtabs"].innerHTML;
    assert.ok(!html.includes("<img"), "subtab label 不能生成真实标签");
    assert.ok(html.includes("&lt;img src=x onerror="), "标签文本应被转义显示");
    assert.ok(!html.includes('onerror="window.__pwn=1">'), "不能出现未转义的属性/标签边界");
  });

  it("停留在被卸载插件的二级页时退回默认二级页", () => {
    const { nav, S } = makeNav({
      plugins: [],
      view: "pet",
      subs: { pet: "plugin:gone:about", settings: "general" },
    });
    nav.normalize();
    assert.equal(S.subs.pet, "packs");
  });

  it("停用的可选功能从二级导航消失，当前页退回默认", () => {
    const { nav, els, S } = makeNav({
      plugins: [],
      view: "pet",
      subs: { pet: "memory", settings: "general" },
      features: { "pet.memory": false, "pet.packs": true, "pet.plugins": true },
    });
    nav.normalize();
    assert.equal(S.subs.pet, "packs");
    nav.renderSubtabs();
    assert.ok(!els["#subtabs"].innerHTML.includes('data-sub="memory"'));
    assert.ok(els["#subtabs"].innerHTML.includes('data-sub="packs"'));
  });
  it("设置 › 高级与开发者是隐藏深层页，normalize 不能把它退回通用设置", () => {
    const { nav, S } = makeNav({
      plugins: [],
      view: "settings",
      subs: { pet: "packs", settings: "advanced" },
    });
    nav.normalize();
    assert.equal(S.subs.settings, "advanced");
    assert.equal(nav.activeView(), "advanced");
  });

  it("能力目录先到、插件列表未到时，也能把停用的功能页退回默认", () => {
    const { nav, S } = makeNav({
      plugins: [],
      view: "pet",
      subs: { pet: "memory", settings: "general" },
      features: { "pet.memory": false },
      pluginsLoaded: false,
    });
    nav.normalize();
    assert.equal(S.subs.pet, "packs");
  });

  it("插件页在插件列表尚未返回时不被误判为已卸载", () => {
    const { nav, S } = makeNav({
      plugins: [],
      view: "pet",
      subs: { pet: "plugin:demo-plugin:about", settings: "general" },
      pluginsLoaded: false,
    });
    nav.normalize();
    assert.equal(S.subs.pet, "plugin:demo-plugin:about");
  });

});

function fakePages() {
  return {
    calls: [],
    invalidated: 0,
    render(el, contribution, plugin) {
      this.calls.push({ el, contribution, plugin });
      el.innerHTML = `<div class="pp-page" data-panel-kind="${contribution.kind}">${contribution.label || contribution.id}</div>`;
    },
    invalidateAll() { this.invalidated += 1; },
  };
}

const FOCUS_PANELS = [
  { id: "focus", label: "专注", kind: "list", zone: "pet", order: 90, command: "focusPanel" },
  {
    id: "newtask", label: "新任务", kind: "form", zone: "pet", order: 91, command: "addFocusTask", submitLabel: "创建",
    fields: [
      { key: "title", label: "任务", type: "text", required: true, maxLength: 60 },
      { key: "startNow", label: "立即开始", type: "boolean", default: true },
    ],
  },
  { id: "about", label: "说明", kind: "info", zone: "pet", order: 92 },
];

describe("助理面板 list/form 页面委托与失效", () => {
  it("list/form 委托给 pages（含 contribution 与 plugin），info 仍由 panel-nav 渲染", () => {
    const pages = fakePages();
    const p = plugin("focus-timer", FOCUS_PANELS);
    const { nav, els, S } = makeNav({ plugins: [p], view: "pet", subs: { pet: "plugin:focus-timer:focus", settings: "general" }, pages });
    nav.renderPluginPage();
    assert.equal(pages.calls.length, 1);
    assert.equal(pages.calls[0].el, els["#plugin-page-inner"]);
    assert.equal(pages.calls[0].contribution.kind, "list");
    assert.equal(pages.calls[0].contribution.key, "focus-timer:focus");
    assert.equal(pages.calls[0].contribution.pluginId, "focus-timer");
    assert.equal(pages.calls[0].contribution.version, "1.0.0");
    assert.equal(pages.calls[0].plugin.id, "focus-timer");
    assert.match(els["#plugin-page-inner"].innerHTML, /pp-page/);

    S.subs.pet = "plugin:focus-timer:newtask";
    nav.renderPluginPage();
    assert.equal(pages.calls.length, 2);
    assert.equal(pages.calls[1].contribution.kind, "form");
    assert.equal(pages.calls[1].contribution.submitLabel, "创建");
    assert.equal(plain(pages.calls[1].contribution.fields).length, 2);

    S.subs.pet = "plugin:focus-timer:about";
    nav.renderPluginPage();
    assert.equal(pages.calls.length, 2, "info 不走 plugin-pages");
    const page = els["#plugin-page-inner"].innerHTML;
    assert.match(page, /插件页面/);
    assert.match(page, /focus-timer 说明/);
  });

  it("info → list → info 后 info 会重建（切 kind/页面时重置 pageSig）", () => {
    const pages = fakePages();
    const p = plugin("focus-timer", FOCUS_PANELS);
    const { nav, els, S } = makeNav({ plugins: [p], view: "pet", subs: { pet: "plugin:focus-timer:about", settings: "general" }, pages });
    nav.renderPluginPage();
    assert.match(els["#plugin-page-inner"].innerHTML, /插件页面/);
    S.subs.pet = "plugin:focus-timer:focus";
    nav.renderPluginPage();
    assert.match(els["#plugin-page-inner"].innerHTML, /pp-page/);
    S.subs.pet = "plugin:focus-timer:about";
    nav.renderPluginPage();
    assert.match(els["#plugin-page-inner"].innerHTML, /插件页面/, "回到 info 不能被旧 pageSig 跳过");
  });

  it("opts.api + window.createPluginPages 创建委托；旧入参（无 api/pages）不致崩溃", () => {
    const pages = fakePages();
    let captured = null;
    const factory = (o) => { captured = o; return pages; };
    const p = plugin("focus-timer", FOCUS_PANELS);
    const api = { pluginPanelLoad: async () => ({ ok: true, panel: { items: [] } }) };
    const say = () => {};
    const onRefresh = () => {};
    const { nav, els, S } = makeNav({
      plugins: [p], view: "pet", subs: { pet: "plugin:focus-timer:focus", settings: "general" },
      api, say, onRefresh, extraWindow: { createPluginPages: factory },
    });
    nav.renderPluginPage();
    assert.ok(captured, "应调用 window.createPluginPages");
    assert.equal(captured.api, api);
    assert.equal(captured.S, S);
    assert.equal(typeof captured.esc, "function");
    assert.equal(captured.say, say);
    assert.equal(captured.onRefresh, onRefresh);
    assert.equal(pages.calls.length, 1);

    // 旧测试那样只给 S/$/esc/viewOf/subtabs：list 页退化为明确提示，不抛异常。
    const legacy = makeNav({ plugins: [p], view: "pet", subs: { pet: "plugin:focus-timer:focus", settings: "general" } });
    legacy.nav.renderPluginPage();
    assert.match(legacy.els["#plugin-page-inner"].innerHTML, /插件页面渲染器未加载/);
  });

  it("invalidatePages：任务事件/设置变化的同结构刷新不清缓存；结构变化或 force 才 invalidateAll", () => {
    const pages = fakePages();
    const p = plugin("focus-timer", FOCUS_PANELS);
    const { nav, els, S } = makeNav({ plugins: [p], view: "pet", subs: { pet: "plugin:focus-timer:focus", settings: "general" }, pages });
    nav.renderPluginPage();
    assert.equal(pages.invalidated, 0, "首次渲染不应误清");

    // 模拟 onPluginsChanged 先到：S.plugins 还是旧列表 → 不清（否则正在输入/提交的表单会丢）。
    nav.invalidatePages();
    assert.equal(pages.invalidated, 0);
    nav.renderPluginPage();
    assert.equal(pages.invalidated, 0);
    assert.equal(pages.calls.length, 2);

    // 任务增删后的 refresh：新数组、新对象，但结构字段没变 → 不清缓存。
    S.plugins = [{ ...p, values: { focusMinutes: "45" }, runtime: { timers: 2 } }];
    nav.invalidatePages();
    nav.renderPluginPage();
    assert.equal(pages.invalidated, 0, "任务/设置值变化不应清空页面缓存");
    assert.equal(pages.calls.length, 3, "同页同版本重渲染仍委托（由 pages 自行保留 DOM）");

    // 结构变化（面板字段变化/版本升级）：下一次 renderPluginPage 比对指纹后清空。
    S.plugins = [{ ...p, version: "2.0.0", panel: FOCUS_PANELS.map((c) => c.id === "newtask" ? { ...c, submitLabel: "新建" } : c) }];
    nav.invalidatePages();
    assert.equal(pages.invalidated, 1, "invalidatePages 时 S.plugins 已变 → 立即清");
    nav.renderPluginPage();
    assert.equal(pages.calls.length, 4);

    // 启停变化：停用后无贡献 → 清空 #plugin-page-inner，不再显示 .pp-page。
    S.plugins = [{ ...p, enabled: false }];
    S.subs.pet = "packs";
    nav.invalidatePages();
    assert.equal(pages.invalidated, 2);
    nav.renderPluginPage();
    assert.equal(els["#plugin-page-inner"].innerHTML, "", "停用/回退后不能残留 .pp-page");

    // 强制失效：即使结构没变也清。
    S.plugins = [p];
    const before = pages.invalidated;
    nav.invalidatePages(true);
    assert.equal(pages.invalidated, before + 1);
  });

  it("离开插件页（activeView 不再是 plugin）时 renderPluginPage 负责清空残留 DOM", () => {
    const pages = fakePages();
    const p = plugin("focus-timer", FOCUS_PANELS);
    const { nav, els, S } = makeNav({ plugins: [p], view: "pet", subs: { pet: "plugin:focus-timer:focus", settings: "general" }, pages });
    nav.renderPluginPage();
    assert.match(els["#plugin-page-inner"].innerHTML, /pp-page/);
    S.view = "todo";
    nav.renderPluginPage();
    assert.equal(els["#plugin-page-inner"].innerHTML, "");
  });

  it("assistant.js 接线：≤800 行、传 api/say/onRefresh、onPluginsChanged 调 invalidatePages、renderPluginPage 无条件调用", () => {
    const lines = assistantSource.split("\n");
    assert.ok(lines.length <= 800, `assistant.js 行数 ${lines.length} > 800`);
    assert.match(assistantSource, /const panelNav = window\.createPanelNav\(\{[^\n]*\bapi, say, onRefresh: render\b[^\n]*\}\);/);
    assert.match(assistantSource, /onPluginsChanged\(\(\) => \{ panelNav\.invalidatePages\?\.\(\); refresh\(\); \}\)/);
    assert.match(assistantSource, /^\s*panelNav\.renderPluginPage\(\);$/m);
    assert.ok(!/if \(shown === 'plugin'\) panelNav\.renderPluginPage\(\)/.test(assistantSource));
  });
});
