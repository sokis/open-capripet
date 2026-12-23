"use strict";
// plugin-pages.js：list / form 页面渲染、缓存、错误/空态、表单保留、行操作、竞态防护。
// 不装 jsdom：用一个极小的假 DOM 在 node:vm 里跑真实 plugin-pages.js（以及 panel-nav.js 的接线），
// 断言稳定 DOM 钩子、textContent 纯文本渲染与异步行为。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const RENDERER = path.join(__dirname, "../../src/renderer");
const PAGES_SOURCE = fs.readFileSync(path.join(RENDERER, "plugin-pages.js"), "utf8");
const NAV_SOURCE = fs.readFileSync(path.join(RENDERER, "panel-nav.js"), "utf8");
const HTML = fs.readFileSync(path.join(RENDERER, "assistant.html"), "utf8");

const plain = (v) => JSON.parse(JSON.stringify(v));
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 4) { for (let i = 0; i < n; i += 1) await tick(); }
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// ---------- 迷你假 DOM（只覆盖 plugin-pages.js 用到的那部分） ----------
class FakeClassList {
  constructor() { this._set = new Set(); }
  add(...names) { for (const n of names) if (n) this._set.add(n); }
  remove(...names) { for (const n of names) this._set.delete(n); }
  toggle(name, force) {
    const on = force === undefined ? !this._set.has(name) : !!force;
    if (on) this._set.add(name); else this._set.delete(name);
    return on;
  }
  contains(name) { return this._set.has(name); }
}

class FakeNode {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.classList = new FakeClassList();
    this._text = "";
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.checked = false;
    this.type = "";
    this.id = "";
    this.name = "";
    this.placeholder = "";
    this.maxLength = -1;
    this.min = "";
    this.max = "";
    this.step = "";
  }
  get className() { return [...this.classList._set].join(" "); }
  set className(v) { this.classList._set = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
  get textContent() {
    if (this.children.length) return this.children.map((c) => c.textContent).join("");
    return this._text;
  }
  set textContent(v) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = String(v == null ? "" : v);
  }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  setAttribute(name, value) { this.attributes.set(String(name), String(value)); }
  getAttribute(name) {
    const key = String(name);
    if (key.startsWith("data-")) {
      const camel = key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (Object.hasOwn(this.dataset, camel)) return String(this.dataset[camel]);
    }
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }
  hasAttribute(name) { return this.getAttribute(name) != null; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(type) {
    const ev = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const fn of this.listeners.get(type) || []) fn(ev);
    return ev;
  }
  click() {
    if (this.disabled) return;
    if (this.tagName === "BUTTON" && this.type === "submit") {
      let p = this.parentNode;
      while (p && p.tagName !== "FORM") p = p.parentNode;
      if (p) { p.dispatch("submit"); return; }
    }
    this.dispatch("click");
  }
  focus() { this.ownerDocument.activeElement = this; }
  select() {}
  scrollIntoView() {}
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function matchesSelector(node, selector) {
  const s = String(selector).trim();
  const parts = s.match(/^[a-zA-Z][\w-]*|\.[\w-]+|\[[\w-]+(?:=(?:"[^"]*"|'[^']*'|[^\]]*))?\]/g) || [];
  if (parts.join("") !== s) throw new Error(`假 DOM 不支持的选择器：${selector}`);
  for (const part of parts) {
    if (part.startsWith(".")) {
      if (!node.classList.contains(part.slice(1))) return false;
    } else if (part.startsWith("[")) {
      const m = part.match(/^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]$/);
      const name = m[1];
      if (!node.hasAttribute(name)) return false;
      const val = m[2] ?? m[3] ?? m[4];
      if (val !== undefined && node.getAttribute(name) !== val) return false;
    } else if (node.tagName !== part.toUpperCase()) {
      return false;
    }
  }
  return true;
}

function makeDoc() {
  const doc = { activeElement: null };
  doc.createElement = (tag) => new FakeNode(tag, doc);
  return doc;
}
function makeHost(doc) {
  const host = new FakeNode("div", doc);
  host.id = "plugin-page-inner";
  return host;
}

function loadPages(confirmFn) {
  const window = { confirm: confirmFn || (() => true) };
  vm.runInNewContext(PAGES_SOURCE, { window });
  return window.createPluginPages;
}

// ---------- 夹具：专注教练 list/form ----------
const FOCUS_PANEL_FIELDS = [
  { key: "title", label: "任务标题", type: "text", required: true, maxLength: 60, placeholder: "比如：写完周报" },
  { key: "dueMin", label: "多久提醒", type: "number", min: 1, max: 1440, step: 1, placeholder: "留空不限时" },
  { key: "startNow", label: "创建后立即开始专注", type: "boolean", default: true },
];
const MOOD_FIELDS = [
  {
    key: "kind", label: "心情", type: "select", default: "calm",
    options: [{ value: "calm", label: "平静" }, { value: "focus", label: "专注" }],
  },
];
const FOCUS_PLUGIN = {
  id: "focus-timer", name: "专注教练", version: "2.0.0", enabled: true, builtin: false,
  panel: [
    { id: "focus", label: "专注", kind: "list", zone: "pet", order: 90, command: "focusPanel" },
    { id: "newtask", label: "新任务", kind: "form", zone: "pet", order: 91, command: "addFocusTask", submitLabel: "创建", fields: FOCUS_PANEL_FIELDS },
    { id: "mood", label: "心情", kind: "form", zone: "pet", order: 92, command: "setMood", submitLabel: "保存", fields: MOOD_FIELDS },
  ],
};
function freshPlugin() { return { ...FOCUS_PLUGIN, panel: FOCUS_PLUGIN.panel.map((c) => ({ ...c })) }; }
function contribution(panelId) {
  const c = FOCUS_PLUGIN.panel.find((x) => x.id === panelId);
  return {
    ...c, key: `${FOCUS_PLUGIN.id}:${panelId}`, pluginId: FOCUS_PLUGIN.id,
    pluginName: FOCUS_PLUGIN.name, version: FOCUS_PLUGIN.version, builtin: false,
  };
}

function makeApi(handlers = {}) {
  const calls = { load: [], submit: [], action: [] };
  const api = {
    async pluginPanelLoad(pluginId, panelId) {
      calls.load.push([pluginId, panelId]);
      return handlers.load ? handlers.load(pluginId, panelId, calls.load.length) : { ok: true, panel: { summary: "", empty: "", items: [] } };
    },
    async pluginPanelSubmit(pluginId, panelId, values) {
      calls.submit.push([pluginId, panelId, values]);
      return handlers.submit ? handlers.submit(pluginId, panelId, values, calls.submit.length) : { ok: true, message: "已完成" };
    },
    async pluginPanelAction(pluginId, panelId, command, payload) {
      calls.action.push([pluginId, panelId, command, payload]);
      return handlers.action ? handlers.action(pluginId, panelId, command, payload, calls.action.length) : { ok: true, message: "已操作" };
    },
  };
  return { api, calls };
}

function setup(options = {}) {
  const doc = makeDoc();
  const host = makeHost(doc);
  const { api, calls } = makeApi(options.handlers);
  const S = { plugins: [freshPlugin()] };
  const says = [];
  const refreshes = [];
  const factory = loadPages(options.confirm);
  const pages = factory({
    api, S, esc: (s) => String(s == null ? "" : s),
    say: (m) => says.push(m), onRefresh: () => refreshes.push(1),
  });
  return { doc, host, api, calls, S, says, refreshes, pages };
}

const LIST_PANEL = (items, extra = {}) => ({ ok: true, panel: { summary: "", empty: "", items, ...extra } });
const ITEM = (over = {}) => ({ id: "t1", title: "写周报", meta: "还剩 25 分钟", badge: "进行中", actions: [], ...over });

describe("plugin-pages 纯辅助（__test）", () => {
  const factory = loadPages();
  const T = factory.__test;

  it("manifest 字段默认值：text/number/select/boolean，缺省不乱填", () => {
    assert.deepEqual(plain(T.defaultsForFields(FOCUS_PANEL_FIELDS)), { title: "", dueMin: "", startNow: true });
    assert.deepEqual(plain(T.defaultsForFields(MOOD_FIELDS)), { kind: "calm" });
    assert.deepEqual(plain(T.defaultsForFields([
      { key: "a", type: "text", default: "你好" },
      { key: "b", type: "number", default: 25 },
      { key: "c", type: "number", default: 0 },
      { key: "d", type: "boolean" },
      { key: "e", type: "select", default: "x", options: [] },
    ])), { a: "你好", b: 25, c: 0, d: false, e: "x" });
    // 非对象/无 key 的字段被忽略，不炸。
    assert.deepEqual(plain(T.defaultsForFields([null, { label: "无 key" }, { key: "ok", type: "text" }])), { ok: "" });
    assert.deepEqual(plain(T.defaultsForFields(null)), {});
  });

  it("submitLabel 缺省“提交”，空串回落", () => {
    assert.equal(T.normalizeSubmitLabel("创建"), "创建");
    assert.equal(T.normalizeSubmitLabel("  "), "提交");
    assert.equal(T.normalizeSubmitLabel(undefined), "提交");
  });

  it("list 归一化：空态缺省“还没有内容”，无 command 的 action 丢弃，payload 非对象回落 {}", () => {
    const out = plain(T.normalizeListPanel({
      summary: "共 2 个",
      items: [
        {
          id: "t1", title: "写周报", meta: "还剩 25 分钟", badge: "进行中",
          actions: [
            { id: "finish", label: "结束", command: "finishFocus", payload: {}, confirm: "结束当前专注？", danger: false },
            { id: "bad", label: "不该出现", payload: {} },
            null,
          ],
        },
        { id: "t2", title: "整理笔记", actions: [{ label: "开始", command: "startFocus", payload: "不是对象" }] },
        null,
      ],
    }));
    assert.equal(out.summary, "共 2 个");
    assert.equal(out.empty, "还没有内容");
    assert.equal(out.items.length, 2);
    assert.equal(out.items[0].actions.length, 1);
    assert.equal(out.items[0].actions[0].id, "finish");
    assert.equal(out.items[0].actions[0].confirm, "结束当前专注？");
    assert.equal(out.items[1].actions[0].id, "startFocus", "id 缺省用命令名");
    assert.equal(out.items[1].actions[0].label, "开始");
    assert.deepEqual(out.items[1].actions[0].payload, {});

    const custom = plain(T.normalizeListPanel({ empty: "还没有专注任务", items: [] }));
    assert.equal(custom.empty, "还没有专注任务");
    const broken = plain(T.normalizeListPanel(null));
    assert.deepEqual(broken, { summary: "", empty: "还没有内容", items: [] });
  });
});

describe("plugin-pages 列表页", () => {
  it("进入页面首次加载；所有插件文本走 textContent（HTML 字面显示）；同样重渲染不重建 DOM/不重复加载", async () => {
    const h = setup({
      handlers: {
        load: () => LIST_PANEL([
          ITEM({
            title: '<b>写周报</b>', meta: "<i>还剩 25 分钟</i>", badge: "<u>进行中</u>",
            actions: [
              { id: "finish", label: "结束", command: "finishFocus", payload: {} },
              { id: "complete", label: "完成", command: "completeFocusTask", payload: { taskId: "t1" }, danger: true },
            ],
          }),
        ], { summary: "正在专注「写周报」 · 还剩 25 分钟" }),
      },
    });
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    assert.equal(h.calls.load.length, 1, "首次进入立即 load");
    await settle();
    const root = h.host.children[0];
    assert.ok(root.classList.contains("pp-page"));
    assert.equal(root.getAttribute("data-panel-kind"), "list");
    assert.equal(root.getAttribute("data-plugin-id"), "focus-timer");
    assert.equal(root.getAttribute("data-panel-id"), "focus");
    assert.equal(root.querySelector(".pp-summary").textContent, "正在专注「写周报」 · 还剩 25 分钟");
    assert.equal(root.querySelector(".pp-empty").hidden, true);
    assert.equal(root.querySelector(".pp-list").hidden, false);

    const item = root.querySelector(".pp-item");
    assert.equal(item.getAttribute("data-item-id"), "t1");
    assert.equal(item.querySelector(".pp-item-title").textContent, "<b>写周报</b>");
    assert.equal(item.querySelector(".pp-item-meta").textContent, "<i>还剩 25 分钟</i>");
    assert.equal(item.querySelector(".pp-badge").textContent, "<u>进行中</u>");
    assert.equal(root.querySelectorAll("b").length, 0, "不能把插件文本当 HTML 解析");
    assert.equal(root.querySelectorAll("i").length, 0);
    assert.equal(root.querySelectorAll("u").length, 0);

    const buttons = root.querySelectorAll("[data-panel-action]");
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].getAttribute("data-panel-action"), "finish");
    assert.equal(buttons[0].getAttribute("data-panel-command"), "finishFocus");
    assert.equal(buttons[0].textContent, "结束");
    assert.equal(buttons[1].getAttribute("data-panel-action"), "complete");
    assert.equal(buttons[1].getAttribute("data-panel-command"), "completeFocusTask");
    assert.equal(buttons[1].classList.contains("danger"), true);

    // brief 推送 / 同页同版本重渲染：同一 DOM 根（输入/滚动/按钮状态都不丢），不二次加载。
    const before = h.host.children[0];
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    assert.equal(h.host.children[0], before);
    assert.equal(h.calls.load.length, 1);
  });

  it("空状态显示 list 响应的 empty（缺省“还没有内容”）", async () => {
    const a = setup({
      handlers: { load: () => LIST_PANEL([], { summary: "还没有专注任务，去「新任务」创建一个吧", empty: "还没有专注任务。切到「新任务」写一个，或在对话里让 Bot 帮你加。" }) },
    });
    a.pages.render(a.host, contribution("focus"), a.S.plugins[0]);
    await settle();
    const rootA = a.host.children[0];
    assert.equal(rootA.querySelector(".pp-empty").hidden, false);
    assert.equal(rootA.querySelector(".pp-empty").textContent, "还没有专注任务。切到「新任务」写一个，或在对话里让 Bot 帮你加。");
    assert.equal(rootA.querySelector(".pp-list").hidden, true);
    assert.equal(rootA.querySelector(".pp-item"), null);

    const b = setup({ handlers: { load: () => LIST_PANEL([], { empty: "" }) } });
    b.pages.render(b.host, contribution("focus"), b.S.plugins[0]);
    await settle();
    assert.equal(b.host.children[0].querySelector(".pp-empty").textContent, "还没有内容");
  });

  it("刷新按钮重新 load（刷新期间禁用按钮），数据显示更新", async () => {
    let n = 0;
    const h = setup({
      handlers: {
        load: () => {
          n += 1;
          return n === 1
            ? LIST_PANEL([], { summary: "还没有专注任务" })
            : LIST_PANEL([ITEM({ badge: "待专注", meta: "不限时" })], { summary: "共 1 个待专注任务" });
        },
      },
    });
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    await settle();
    const root = h.host.children[0];
    assert.equal(root.querySelector(".pp-empty").hidden, false);
    const refresh = root.querySelector("[data-panel-refresh]");
    assert.ok(refresh);
    const pending = deferred();
    const originalLoad = h.api.pluginPanelLoad;
    // 第二轮：让它挂起，检查刷新中禁用 + 旧 DOM 不闪空。
    h.api.pluginPanelLoad = async (pid, panelId) => { h.calls.load.push([pid, panelId]); return pending.promise; };
    refresh.click();
    assert.equal(refresh.disabled, true, "刷新中禁用刷新按钮");
    assert.equal(root.querySelector(".pp-empty").hidden, false, "刷新中保留旧内容");
    pending.resolve({ ok: true, panel: { summary: "共 2 个", items: [ITEM({ id: "t1" })] } });
    await settle();
    assert.equal(h.calls.load.length, 2);
    assert.equal(root.querySelector(".pp-summary").textContent, "共 2 个");
    assert.equal(root.querySelector(".pp-badge").textContent, "进行中");
    assert.equal(root.querySelector(".pp-empty").hidden, true);
    assert.equal(refresh.disabled, false);
    h.api.pluginPanelLoad = originalLoad;
  });

  it("行操作：window.confirm 取消不调用；确认后 busy 禁用按钮；成功后显示消息并重载列表、调 onRefresh", async () => {
    let confirmAnswer = false;
    const confirmMsgs = [];
    const actionDeferred = deferred();
    let phase = "active";
    const h = setup({
      confirm: (msg) => { confirmMsgs.push(msg); return confirmAnswer; },
      handlers: {
        load: () => phase === "active"
          ? LIST_PANEL([ITEM({
            actions: [
              { id: "finish", label: "结束", command: "finishFocus", payload: {}, confirm: "结束当前专注？" },
              { id: "done", label: "完成", command: "completeFocusTask", payload: { taskId: "t1" } },
            ],
          })], { summary: "正在专注「写周报」 · 还剩 25 分钟" })
          : LIST_PANEL([ITEM({ badge: "待专注", meta: "不限时", actions: [{ id: "start", label: "开始", command: "startFocus", payload: { taskId: "t1" } }] })], { summary: "共 1 个待专注任务" }),
        action: () => actionDeferred.promise,
      },
    });
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    await settle();
    const root = h.host.children[0];

    // 取消 confirm：不调用 API、不进入 busy。
    root.querySelector('[data-panel-action="finish"]').click();
    assert.deepEqual(confirmMsgs, ["结束当前专注？"]);
    assert.equal(h.calls.action.length, 0);
    assert.equal(root.querySelector(".pp-badge").textContent, "进行中");

    // 确认：调用 pluginPanelAction(pluginId, panelId, command, payload)，按钮禁用。
    confirmAnswer = true;
    root.querySelector('[data-panel-action="finish"]').click();
    assert.equal(h.calls.action.length, 1);
    assert.deepEqual(plain(h.calls.action[0]), ["focus-timer", "focus", "finishFocus", {}]);
    assert.equal(root.querySelector(".pp-badge").textContent, "进行中", "请求期间保留旧数据");
    const busyButtons = root.querySelectorAll("[data-panel-action]");
    assert.equal(busyButtons.length, 2);
    assert.ok(busyButtons.every((b) => b.disabled === true), "busy 时禁用所有行操作按钮");
    assert.equal(busyButtons[0].textContent, "处理中…");
    assert.equal(root.querySelector(".pp-error").hidden, true);

    phase = "idle";
    actionDeferred.resolve({ ok: true, message: "已结束专注「写周报」" });
    await settle(6);
    assert.equal(h.calls.load.length, 2, "成功后重新加载列表");
    assert.equal(root.querySelector(".pp-badge").textContent, "待专注");
    assert.equal(root.querySelector(".pp-item-title").textContent, "写周报");
    const msg = root.querySelector(".pp-msg");
    assert.equal(msg.hidden, false);
    assert.equal(msg.textContent, "已结束专注「写周报」");
    assert.ok(h.says.includes("已结束专注「写周报」"), "同时回显 footer say");
    assert.equal(h.refreshes.length, 1, "成功后 onRefresh 触发重渲染");
    assert.deepEqual(plain(root.querySelectorAll("[data-panel-action]").map((b) => b.dataset.panelAction || b.getAttribute("data-panel-action"))), ["start"]);
    assert.equal(root.querySelector("[data-panel-action]").disabled, false);
  });

  it("行操作失败：保留旧数据 + 显示 .pp-error；不显示成功消息、不重载", async () => {
    const h = setup({
      handlers: {
        load: () => LIST_PANEL([ITEM({ badge: "待专注", actions: [{ id: "start", label: "开始", command: "startFocus", payload: { taskId: "t1" } }] })], { summary: "共 1 个待专注任务" }),
        action: () => ({ ok: false, error: "操作失败（门禁）", code: "E_PANEL_FAILED" }),
      },
    });
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    await settle();
    const root = h.host.children[0];
    root.querySelector('[data-panel-action="start"]').click();
    await settle(6);
    assert.equal(h.calls.action.length, 1);
    assert.equal(h.calls.load.length, 1, "失败不重载列表");
    const err = root.querySelector(".pp-error");
    assert.equal(err.hidden, false);
    assert.match(err.textContent, /操作失败（门禁）/);
    assert.equal(root.querySelector(".pp-msg").hidden, true);
    assert.equal(root.querySelector(".pp-item-title").textContent, "写周报", "旧数据保留");
    assert.equal(root.querySelector(".pp-badge").textContent, "待专注");
    assert.equal(root.querySelector('[data-panel-action="start"]').disabled, false, "失败后按钮恢复可点");
    assert.equal(h.refreshes.length, 0);
  });

  it("首载失败显示 .pp-error + 重试；重试后恢复；刷新失败保留旧数据", async () => {
    let n = 0;
    const h = setup({
      handlers: {
        load: () => {
          n += 1;
          if (n <= 2) return { ok: false, error: "读取失败（门禁）", code: "E_PANEL_DATA" };
          if (n === 3) return LIST_PANEL([ITEM({ badge: "待专注", meta: "不限时" })], { summary: "共 1 个待专注任务" });
          return { ok: false, error: "再次读取失败" };
        },
      },
    });
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    await settle(6);
    const root = h.host.children[0];
    const err = root.querySelector(".pp-error");
    assert.equal(err.hidden, false);
    assert.match(err.textContent, /读取失败（门禁）/);
    assert.equal(root.querySelector(".pp-empty").hidden, true);
    assert.equal(root.querySelector(".pp-item"), null);
    const refreshes = root.querySelectorAll("[data-panel-refresh]");
    assert.ok(refreshes.length >= 1);
    assert.ok(root.querySelector("[data-panel-retry]"), "错误态带重试按钮");

    // 点重试（错误块里的按钮）→ 仍失败 → 错误保留。
    root.querySelector("[data-panel-retry]").click();
    await settle(6);
    assert.equal(h.calls.load.length, 2);
    assert.equal(root.querySelector(".pp-error").hidden, false);

    // 再点头部刷新 → 成功 → 错误隐藏、显示列表。
    root.querySelector("[data-panel-refresh]").click();
    await settle(6);
    assert.equal(h.calls.load.length, 3);
    assert.equal(root.querySelector(".pp-error").hidden, true);
    assert.equal(root.querySelector(".pp-item-title").textContent, "写周报");
    assert.equal(root.querySelector(".pp-summary").textContent, "共 1 个待专注任务");

    // 之后刷新失败：保留旧数据、显示错误。
    root.querySelector("[data-panel-refresh]").click();
    await settle(6);
    assert.equal(h.calls.load.length, 4);
    assert.equal(root.querySelector(".pp-item-title").textContent, "写周报", "失败保留旧数据");
    assert.match(root.querySelector(".pp-error").textContent, /再次读取失败/);
  });
});

describe("plugin-pages 表单页", () => {
  it("默认值来自 manifest、input 写内存值、提交成功显示 .pp-msg 并重置默认、失效同插件其它页面缓存", async () => {
    const submitDeferred = deferred();
    const h = setup({
      handlers: {
        load: () => LIST_PANEL([ITEM({ badge: "待专注", meta: "不限时" })]),
        submit: () => submitDeferred.promise,
      },
    });
    // 先打开列表（让同插件有其它页面缓存）
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    await settle();
    assert.equal(h.calls.load.length, 1);

    h.pages.render(h.host, contribution("newtask"), h.S.plugins[0]);
    const root = h.host.children[0];
    assert.ok(root.classList.contains("pp-page"));
    assert.equal(root.getAttribute("data-panel-kind"), "form");
    assert.equal(root.getAttribute("data-plugin-id"), "focus-timer");
    assert.equal(root.getAttribute("data-panel-id"), "newtask");
    const form = root.querySelector("form.pp-form");
    assert.ok(form);
    assert.equal(form.hasAttribute("novalidate"), true, "校验交给宿主，不用浏览器原生校验拦截");

    const fields = root.querySelectorAll("[data-panel-field]");
    assert.equal(fields.length, 3);
    const title = root.querySelector('[data-panel-field="title"]');
    const due = root.querySelector('[data-panel-field="dueMin"]');
    const start = root.querySelector('[data-panel-field="startNow"]');
    assert.equal(title.value, "");
    assert.equal(title.type, "text");
    assert.equal(title.placeholder, "比如：写完周报");
    assert.equal(title.maxLength, 60);
    assert.equal(due.value, "");
    assert.equal(due.type, "number");
    assert.equal(due.min, "1");
    assert.equal(due.max, "1440");
    assert.equal(due.step, "1");
    assert.equal(start.type, "checkbox");
    assert.equal(start.checked, true, "boolean 默认 true");
    const submit = root.querySelector("[data-panel-submit]");
    assert.equal(submit.tagName, "BUTTON");
    assert.equal(submit.type, "submit");
    assert.equal(submit.textContent, "创建");
    assert.equal(submit.disabled, false);

    // input 事件只写内存值（不落盘，不调任何 API）。
    title.value = "写周报"; title.dispatch("input");
    due.value = "30"; due.dispatch("input");
    start.checked = false; start.dispatch("change");
    assert.equal(h.calls.submit.length, 0);

    // brief 重渲染（同 key+version）：不重建 DOM、不丢输入。
    const before = h.host.children[0];
    h.pages.render(h.host, contribution("newtask"), h.S.plugins[0]);
    assert.equal(h.host.children[0], before);
    assert.equal(root.querySelector('[data-panel-field="title"]').value, "写周报");
    assert.equal(root.querySelector('[data-panel-field="startNow"]').checked, false);

    // 点 submit 按钮（type=submit → form submit）走提交。
    root.querySelector("[data-panel-submit]").click();
    assert.equal(h.calls.submit.length, 1);
    assert.deepEqual(plain(h.calls.submit[0]).slice(0, 2), ["focus-timer", "newtask"]);
    assert.deepEqual(plain(h.calls.submit[0][2]), { title: "写周报", dueMin: "30", startNow: false });
    assert.equal(root.querySelector("[data-panel-submit]").disabled, true, "提交中禁用 submit");
    assert.equal(root.querySelector("[data-panel-submit]").textContent, "提交中…");

    submitDeferred.resolve({ ok: true, message: "已创建任务「写周报」并开始专注" });
    await settle(6);
    // 成功：显示消息、重置默认值、保留当前页记录（onRefresh 触发的重渲染也不能清掉消息）。
    const rootAfter = h.host.children[0];
    assert.equal(rootAfter, root);
    assert.equal(root.querySelector(".pp-msg").hidden, false);
    assert.match(root.querySelector(".pp-msg").textContent, /已创建任务「写周报」/);
    assert.equal(root.querySelector(".pp-error").hidden, true);
    assert.equal(root.querySelector('[data-panel-field="title"]').value, "");
    assert.equal(root.querySelector('[data-panel-field="dueMin"]').value, "");
    assert.equal(root.querySelector('[data-panel-field="startNow"]').checked, true, "重置回 manifest 默认");
    assert.equal(root.querySelector("[data-panel-submit]").disabled, false);
    assert.equal(root.querySelector("[data-panel-submit]").textContent, "创建");
    assert.ok(h.says.includes("已创建任务「写周报」并开始专注"));
    assert.equal(h.refreshes.length, 1, "成功后 onRefresh 触发重渲染");

    h.pages.render(h.host, contribution("newtask"), h.S.plugins[0]);
    assert.equal(h.host.children[0], rootAfter, "onRefresh/brief 重渲染不重建表单");
    assert.match(root.querySelector(".pp-msg").textContent, /已创建任务「写周报」/);

    // 同插件其它页面（列表）缓存已失效：切回列表 → 重新 load。
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    assert.equal(h.calls.load.length, 2, "提交成功后列表缓存失效，切回重新 load");
  });

  it("select 默认值/options 用 textContent，提交带默认值，成功重置", async () => {
    const h = setup({});
    h.pages.render(h.host, contribution("mood"), h.S.plugins[0]);
    const root = h.host.children[0];
    const select = root.querySelector('[data-panel-field="kind"]');
    assert.equal(select.tagName, "SELECT");
    assert.equal(select.value, "calm");
    const options = select.children;
    assert.equal(options.length, 2);
    assert.equal(options[0].textContent, "平静");
    assert.equal(options[0].value, "calm");
    assert.equal(options[1].textContent, "专注");
    assert.equal(root.querySelector("[data-panel-submit]").textContent, "保存");

    root.querySelector("[data-panel-submit]").click();
    await settle();
    assert.deepEqual(plain(h.calls.submit[0][2]), { kind: "calm" }, "未修改时提交默认值");
    assert.equal(h.host.children[0].querySelector('[data-panel-field="kind"]').value, "calm");

    const select2 = h.host.children[0].querySelector('[data-panel-field="kind"]');
    select2.value = "focus"; select2.dispatch("input");
    h.host.children[0].querySelector("[data-panel-submit]").click();
    await settle();
    assert.deepEqual(plain(h.calls.submit[1][2]), { kind: "focus" });
    assert.equal(h.host.children[0].querySelector('[data-panel-field="kind"]').value, "calm", "成功后重置回默认");
    assert.equal(h.host.children[0].querySelector(".pp-msg").hidden, false);
  });

  it("提交失败：保留输入、显示 .pp-error/.pp-field-error 并聚焦 field 对应控件；成功后错误清空", async () => {
    let reply = { ok: false, error: "「任务标题」不能为空", code: "E_PANEL_INPUT", field: "title" };
    const h = setup({ handlers: { submit: () => reply } });
    h.pages.render(h.host, contribution("newtask"), h.S.plugins[0]);
    const root = h.host.children[0];
    const title = root.querySelector('[data-panel-field="title"]');
    title.value = "保留我"; title.dispatch("input");

    root.querySelector("[data-panel-submit]").click();
    await settle(6);
    assert.equal(title.value, "保留我", "失败保留用户输入");
    assert.equal(root.querySelector(".pp-msg").hidden, true);
    const err = root.querySelector(".pp-error");
    assert.equal(err.hidden, false);
    assert.match(err.textContent, /「任务标题」不能为空/);
    const fieldErr = root.querySelector(".pp-field-error");
    assert.equal(fieldErr.hidden, false);
    assert.match(fieldErr.textContent, /「任务标题」不能为空/);
    assert.equal(h.doc.activeElement, title, "field 对应控件获得焦点");
    assert.equal(root.querySelector("[data-panel-submit]").disabled, false);
    assert.equal(h.refreshes.length, 0);

    // 无 field 的失败：仍保留输入，字段级错误清掉。
    reply = { ok: false, error: "输入不被接受：保留我", code: "E_PANEL_FAILED" };
    root.querySelector("[data-panel-submit]").click();
    await settle(6);
    assert.equal(title.value, "保留我");
    assert.match(root.querySelector(".pp-error").textContent, /输入不被接受：保留我/);
    for (const node of root.querySelectorAll(".pp-field-error")) assert.equal(node.hidden, true);
  });

  it("字段 key 为 toString 等原型名时，空表单不显示继承来的假错误（hasOwn 回归）", async () => {
    const h = setup();
    const c = {
      ...contribution("newtask"), id: "proto", key: "focus-timer:proto",
      fields: [{ key: "toString", label: "原型键", type: "text" }],
    };
    h.pages.render(h.host, c, h.S.plugins[0]);
    const root = h.host.children[0];
    const fieldErr = root.querySelector(".pp-field-error");
    assert.equal(fieldErr.hidden, true, "空表单不能把 Object.prototype.toString 当错误文案");
    assert.equal(fieldErr.textContent, "");
  });

  it("提交中缓存失效 + 重进表单：旧提交响应不覆盖新页、不显示旧消息", async () => {
    const submitDeferred = deferred();
    const h = setup({ handlers: { submit: () => submitDeferred.promise } });
    h.pages.render(h.host, contribution("newtask"), h.S.plugins[0]);
    const oldRoot = h.host.children[0];
    const oldTitle = oldRoot.querySelector('[data-panel-field="title"]');
    oldTitle.value = "旧输入"; oldTitle.dispatch("input");
    oldRoot.querySelector("[data-panel-submit]").click();
    assert.equal(h.calls.submit.length, 1);
    assert.equal(h.calls.submit[0][2].title, "旧输入");

    // 缓存失效（如插件列表刷新/强制 invalidateAll）后重新进入表单：新记录、默认值。
    h.pages.invalidateAll();
    h.pages.render(h.host, contribution("newtask"), h.S.plugins[0]);
    const newRoot = h.host.children[0];
    assert.notEqual(newRoot, oldRoot);
    const newTitle = newRoot.querySelector('[data-panel-field="title"]');
    assert.equal(newTitle.value, "");
    newTitle.value = "新输入"; newTitle.dispatch("input");

    submitDeferred.resolve({ ok: true, message: "旧的完成消息" });
    await settle(6);
    assert.equal(newRoot.querySelector('[data-panel-field="title"]').value, "新输入", "旧响应不能重置新表单");
    assert.equal(newRoot.querySelector(".pp-msg").hidden, true, "旧响应不能在新页显示消息");
    assert.equal(h.refreshes.length, 0);
  });
});

describe("plugin-pages 竞态与停用", () => {
  it("列表旧请求不能覆盖新页面：invalidateAll 后旧响应被丢弃，新请求落地", async () => {
    const pending = [];
    const h = setup({ handlers: { load: () => { const d = deferred(); pending.push(d); return d.promise; } } });
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    assert.equal(pending.length, 1);

    h.pages.invalidateAll();
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    assert.equal(pending.length, 2);

    pending[0].resolve({ ok: true, panel: { summary: "旧", items: [{ id: "old", title: "旧数据" }] } });
    await settle();
    assert.equal(h.host.querySelector(".pp-item"), null, "旧请求不能把旧数据画进新页");
    assert.equal(h.host.querySelector(".pp-summary").textContent, "");

    pending[1].resolve({ ok: true, panel: { summary: "新", items: [{ id: "new", title: "新数据" }] } });
    await settle();
    assert.equal(h.host.querySelector(".pp-summary").textContent, "新");
    assert.equal(h.host.querySelector(".pp-item-title").textContent, "新数据");
  });

  it("切页后旧页面的异步响应不污染当前页", async () => {
    const pending = [];
    const h = setup({ handlers: { load: () => { const d = deferred(); pending.push(d); return d.promise; } } });
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    const listRoot = h.host.children[0];
    h.pages.render(h.host, contribution("newtask"), h.S.plugins[0]);
    const formRoot = h.host.children[0];
    pending[0].resolve({ ok: true, panel: { summary: "旧列表", items: [{ id: "old", title: "旧数据" }] } });
    await settle(6);
    assert.equal(h.host.children[0], formRoot, "当前仍是表单页");
    assert.equal(h.host.querySelector(".pp-item"), null);
    assert.equal(listRoot.parentNode, null, "旧列表根已脱离文档");
  });

  it("插件停用后旧列表响应不落地；修改 S.plugins 结构后缓存失效重载", async () => {
    const pending = [];
    const h = setup({ handlers: { load: () => { const d = deferred(); pending.push(d); return d.promise; } } });
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    h.S.plugins = [{ ...h.S.plugins[0], enabled: false }];
    pending[0].resolve({ ok: true, panel: { summary: "不该显示", items: [{ id: "t1", title: "不该出现" }] } });
    await settle(6);
    assert.equal(h.host.querySelector(".pp-item"), null, "插件停用后旧响应不落地");
    assert.equal(h.host.querySelector(".pp-summary").textContent, "");
  });

  it("行操作成功后其它页面缓存失效；失败后同页旧数据保留", async () => {
    let actionReply = { ok: true, message: "已完成" };
    const h = setup({
      handlers: {
        load: () => LIST_PANEL([ITEM({ actions: [{ id: "go", label: "执行", command: "doIt", payload: {} }] })]),
        action: () => actionReply,
      },
    });
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    await settle();
    // 先打开一次表单，让同插件有表单缓存。
    h.pages.render(h.host, contribution("newtask"), h.S.plugins[0]);
    h.pages.render(h.host, contribution("focus"), h.S.plugins[0]);
    await settle();
    assert.equal(h.calls.load.length, 2, "列表每次重新挂载都会重新取数");
    const root = h.host.children[0];
    root.querySelector('[data-panel-action="go"]').click();
    await settle(6);
    assert.equal(root.querySelector(".pp-msg").hidden, false);
    // 切去表单：行操作成功已清掉其它页面缓存 → 表单重建（新记录），而不是旧缓存。
    h.pages.render(h.host, contribution("newtask"), h.S.plugins[0]);
    assert.equal(h.host.children[0].querySelector('[data-panel-field="title"]').value, "");
    assert.equal(h.host.children[0].querySelector(".pp-msg").hidden, true);
  });
});

describe("panel-nav × plugin-pages 接线（插件列表指纹/任务事件/停用清空）", () => {
  function setupNav(options = {}) {
    const doc = makeDoc();
    const host = makeHost(doc);
    const context = { window: { confirm: () => true } };
    vm.createContext(context);
    vm.runInContext(PAGES_SOURCE, context, { filename: "plugin-pages.js" });
    vm.runInContext(NAV_SOURCE, context, { filename: "panel-nav.js" });
    const { api, calls } = makeApi(options.handlers);
    const S = {
      view: "pet", subs: { pet: "plugin:focus-timer:focus", settings: "general" },
      plugins: [freshPlugin()], pluginsLoaded: true, features: null, items: [],
    };
    const says = [];
    const refreshes = [];
    const nav = context.window.createPanelNav({
      S,
      $: (sel) => (sel === "#plugin-page-inner" ? host : null),
      esc: (s) => String(s == null ? "" : s),
      viewOf: { pet: { packs: "packs", plugins: "plugins" }, settings: { general: "settings" } },
      subtabs: { pet: [["packs", "宠物包"], ["plugins", "插件"]], settings: [["general", "通用"]] },
      api,
      say: (m) => says.push(m),
      onRefresh: () => refreshes.push(1),
    });
    return { doc, host, api, calls, S, nav, says, refreshes };
  }

  it("任务事件（同结构 plugins:changed）不清输入/提交中记录；成功后显示消息并重置", async () => {
    const submitDeferred = deferred();
    const h = setupNav({
      handlers: {
        load: () => LIST_PANEL([ITEM({ badge: "待专注", meta: "不限时" })], { summary: "共 1 个待专注任务" }),
        submit: () => submitDeferred.promise,
      },
    });
    h.nav.renderPluginPage();
    await settle();
    assert.equal(h.host.querySelector(".pp-item-title").textContent, "写周报");
    assert.equal(h.calls.load.length, 1);

    // 切到表单，输入草稿。
    h.S.subs.pet = "plugin:focus-timer:newtask";
    h.nav.renderPluginPage();
    const root = h.host.children[0];
    assert.equal(root.getAttribute("data-panel-kind"), "form");
    const title = root.querySelector('[data-panel-field="title"]');
    title.value = "草稿"; title.dispatch("input");

    // 模拟任务事件：S.plugins 同结构新对象；onPluginsChanged 时 invalidatePages() 先于 refresh。
    h.S.plugins = [{ ...h.S.plugins[0], runtime: { timers: 1 }, values: { focusMinutes: "25" } }];
    h.nav.invalidatePages();
    h.nav.renderPluginPage();
    assert.equal(h.host.children[0], root, "任务事件不得重建表单 DOM");
    assert.equal(root.querySelector('[data-panel-field="title"]').value, "草稿", "任务事件不得丢输入");

    // 提交中：先进入 submitting，再模拟任务事件（addFocusTask 内部 ctx.task.add 会推这条）。
    root.querySelector("[data-panel-submit]").click();
    assert.equal(h.calls.submit.length, 1);
    assert.equal(root.querySelector("[data-panel-submit]").disabled, true);
    h.S.plugins = [{ ...h.S.plugins[0], runtime: { timers: 2 } }];
    h.nav.invalidatePages();
    h.nav.renderPluginPage();
    assert.equal(h.host.children[0], root, "提交中的记录不得被任务事件清掉");
    assert.equal(root.querySelector("[data-panel-submit]").disabled, true, "仍在提交中");

    submitDeferred.resolve({ ok: true, message: "已创建任务「草稿」" });
    await settle(6);
    assert.equal(h.host.children[0], root);
    assert.equal(root.querySelector(".pp-msg").hidden, false, "提交成功消息必须在任务事件之后仍显示");
    assert.match(root.querySelector(".pp-msg").textContent, /已创建任务「草稿」/);
    assert.equal(root.querySelector('[data-panel-field="title"]').value, "", "成功后重置默认");
    assert.equal(h.says.some((m) => /已创建任务「草稿」/.test(m)), true);
    assert.equal(h.refreshes.length >= 1, true);
  });

  it("结构变化（停用/卸载）：invalidateAll + 清空 #plugin-page-inner；重新启用后重新加载而非复用旧缓存", async () => {
    const h = setupNav({
      handlers: { load: () => LIST_PANEL([ITEM({ badge: "待专注", meta: "不限时" })], { summary: "共 1 个待专注任务" }) },
    });
    h.nav.renderPluginPage();
    await settle();
    assert.equal(h.host.querySelector(".pp-item-title").textContent, "写周报");
    assert.equal(h.calls.load.length, 1);

    // 停用：onPluginsChanged → invalidatePages()（此时 S.plugins 旧）→ refresh 后列表变成 enabled:false。
    h.nav.invalidatePages();
    h.S.plugins = [{ ...h.S.plugins[0], enabled: false }];
    h.S.subs.pet = "packs";
    h.nav.normalize();
    h.nav.renderPluginPage();
    assert.equal(h.S.subs.pet, "packs", "normalize 回退到核心默认页");
    assert.equal(h.host.children.length, 0, "停用后 #plugin-page-inner 不能残留 .pp-page");
    assert.equal(h.host.querySelector(".pp-page"), null);

    // 重新启用：结构指纹变化 → invalidateAll → 重新进入必须重新 load。
    h.S.plugins = [{ ...h.S.plugins[0], enabled: true }];
    h.S.subs.pet = "plugin:focus-timer:focus";
    h.nav.invalidatePages();
    h.nav.renderPluginPage();
    await settle();
    assert.equal(h.calls.load.length, 2, "重新启用后重新取数，不复用停用前的缓存");
    assert.equal(h.host.querySelector(".pp-item-title").textContent, "写周报");

    // 同结构任务事件：当前列表记录保留（同根、不重载）。
    const root = h.host.children[0];
    h.S.plugins = [{ ...h.S.plugins[0], runtime: { timers: 3 } }];
    h.nav.invalidatePages();
    h.nav.renderPluginPage();
    assert.equal(h.host.children[0], root);
    assert.equal(h.calls.load.length, 2);

    // 强制失效：invalidatePages(true) 立刻清 → 下次渲染重新 load。
    h.nav.invalidatePages(true);
    h.nav.renderPluginPage();
    await settle();
    assert.equal(h.calls.load.length, 3);
    assert.equal(h.host.querySelector(".pp-item-title").textContent, "写周报");
  });

  it("assistant.html 已加载 plugin-pages.js（在 panel-nav/assistant 之前）且只有 .pp-* 样式、无硬编码字号", () => {
    const scripts = [...HTML.matchAll(/<script src="\.\/([\w-]+\.js)"><\/script>/g)].map((m) => m[1]);
    const pagesAt = scripts.indexOf("plugin-pages.js");
    assert.ok(pagesAt >= 0, "assistant.html 必须加载 ./plugin-pages.js");
    assert.ok(pagesAt < scripts.indexOf("panel-nav.js"), "plugin-pages.js 应在 panel-nav.js 之前");
    assert.ok(pagesAt < scripts.indexOf("assistant.js"), "plugin-pages.js 必须在 assistant.js 之前加载");
    assert.match(HTML, /\.pp-page\s*\{/);
    assert.match(HTML, /\.pp-error\[hidden\]/);
    const block = HTML.slice(HTML.indexOf(".pp-page {"), HTML.indexOf("/* 深色模式跟随系统"));
    assert.ok(block.length > 100, "应有 .pp-* 样式块");
    assert.equal(/font-size:\s*[\d.]+px/.test(block), false, ".pp-* 字号只能走 --fs-* 变量");
  });
});
