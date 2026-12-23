"use strict";
// W2 作者闭环：panel 模板在插件中心必须可达（无参 pluginNew 会弹 5 项模板菜单，含「面板示例」）。
// 这里只做结构断言：真实按钮/菜单交互由 --gate-plugin-author 的面板入口与 panel-ipc 单测覆盖。
//
// UX-01 / UX-05 回归：用极小假 DOM 在 node:vm 里跑真实 plugin-center.js——
//   · 插件页隐藏时在「发现」开启 AI 伙伴（plugins:changed 在隐藏时到达），进入插件页后卡片主动作立即是「停用」；
//   · 只在隐藏→可见时刷新：初始加载不重复、隐藏/无关 class 变化不请求、discoverOpen 等页内状态不丢、刷新按钮保留；
//   · 内置分组说明区分「核心不可停用」与「可选内置可开关」。
// 真实 Electron 面板路径由 --gate-plugin-author 的 author-ai-card-refresh-on-enter 守。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const renderer = fs.readFileSync(path.join(__dirname, "../../src/renderer/plugin-center.js"), "utf8");
const ipc = fs.readFileSync(path.join(__dirname, "../../src/plugin-host/ipc.js"), "utf8");

describe("插件中心：新建插件与 panel 模板可达", () => {
  it("开发与示例区有「新建插件…」按钮，无参调用 pluginNew（进入模板菜单）", () => {
    assert.match(renderer, /const newBtn = button\("新建插件…", \(\) => run\("新建插件", \(\) => api\.pluginNew\(\)\)/);
    assert.match(renderer, /newBtn\.dataset\.newPlugin = "1"/);
    assert.match(renderer, /acts\.append\(\s*newBtn,/);
    // 不能只保留能力目录里显式传模板的入口；panel 没有单独的能力条目。
    assert.match(renderer, /api\.pluginNew\(active\.template\)/);
  });

  it("IPC 菜单第 5 项是「面板示例」，显式模板包含 panel（与按钮无参调用对接）", () => {
    assert.match(ipc, /const templates = \["hello", "reminder", "notes", "events", "panel"\]/);
    assert.match(ipc, /"事件联动示例", "面板示例", "取消"/);
    assert.match(ipc, /cancelId: 5/);
  });
});

// ---------- 极小假 DOM：只实现 plugin-center.js 用到的那一小撮能力 ----------
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle(n = 12) { for (let i = 0; i < n; i += 1) await tick(); }
const classTokens = (v) => String(v || "").split(/\s+/).filter(Boolean);

function setClassName(el, next) {
  if (el.className === next) return;
  el.className = next;
  if (el._classWatchers && el._classWatchers.size) {
    for (const cb of el._classWatchers) queueMicrotask(() => cb());
  }
}

function classListOf(el) {
  const set = () => new Set(classTokens(el.className));
  return {
    add(...names) { const s = set(); names.forEach((n) => s.add(n)); setClassName(el, [...s].join(" ")); },
    remove(...names) { const s = set(); names.forEach((n) => s.delete(n)); setClassName(el, [...s].join(" ")); },
    contains(name) { return classTokens(el.className).includes(name); },
    toggle(name, force) {
      const s = set();
      const on = force === undefined ? !s.has(name) : !!force;
      if (on) s.add(name); else s.delete(name);
      setClassName(el, [...s].join(" "));
      return on;
    },
  };
}

function createElement(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    className: "",
    children: [],
    parentNode: null,
    dataset: {},
    hidden: false,
    disabled: false,
    style: {},
    title: "",
    _text: "",
    _listeners: {},
    _classWatchers: null,
  };
  Object.defineProperty(el, "classList", { get: () => classListOf(el) });
  Object.defineProperty(el, "textContent", {
    get: () => (el.children.length ? el.children.map((c) => c.textContent).join("") : el._text),
    set: (v) => { for (const c of el.children) c.parentNode = null; el.children = []; el._text = String(v); },
  });
  el.append = (...nodes) => { for (const n of nodes) { if (!n) continue; el.children.push(n); n.parentNode = el; } };
  el.addEventListener = (type, fn) => { (el._listeners[type] ||= []).push(fn); };
  el.click = () => { for (const fn of el._listeners.click || []) fn({ target: el, preventDefault() {} }); };
  el.querySelector = (sel) => collect(el, sel, [])[0] || null;
  el.querySelectorAll = (sel) => collect(el, sel, []);
  el.scrollIntoView = () => {};
  return el;
}

// 只模拟「class 属性变化 → 微任务回调」这一条真实 MutationObserver 语义；不模拟批处理合并。
class FakeMutationObserver {
  constructor(cb) { this.cb = cb; this.target = null; }
  observe(target, options) {
    this.target = target;
    if (options && options.attributes) {
      if (!target._classWatchers) target._classWatchers = new Set();
      target._classWatchers.add(() => this.cb([{ type: "attributes", attributeName: "class", target }], this));
    }
  }
  disconnect() {
    if (this.target && this.target._classWatchers) this.target._classWatchers.clear();
  }
}

function matchesSimple(el, part) {
  let m = part.match(/^\.([\w-]+)$/);
  if (m) return classTokens(el.className).includes(m[1]);
  m = part.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
  if (m) {
    const attr = m[1];
    if (!attr.startsWith("data-")) return false;
    const key = attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (!Object.prototype.hasOwnProperty.call(el.dataset, key)) return false;
    return m[2] === undefined ? true : String(el.dataset[key]) === m[2];
  }
  return el.tagName === part.toUpperCase();
}

function matchesSelector(el, selector) {
  const parts = selector.trim().split(/\s+/);
  if (!matchesSimple(el, parts[parts.length - 1])) return false;
  let cur = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    let hit = false;
    while (cur) {
      if (matchesSimple(cur, parts[i])) { hit = true; cur = cur.parentNode; break; }
      cur = cur.parentNode;
    }
    if (!hit) return false;
  }
  return true;
}

function collect(rootEl, selector, out) {
  for (const c of rootEl.children || []) {
    if (matchesSelector(c, selector)) out.push(c);
    collect(c, selector, out);
  }
  return out;
}

/** 启动一个隔离的插件中心实例：假 DOM + 可注入的 window.petAPI；viewOn 表示初始是否停在插件页。 */
function bootPluginCenter(api, { viewOn = false } = {}) {
  const view = createElement("div");
  view.className = viewOn ? "view on" : "view";
  const center = createElement("div");
  const body = createElement("div");
  const document = {
    getElementById: (id) => ({ "plugin-center": center, "view-plugins": view, body }[id] || null),
    createElement,
  };
  // 渲染器里的 setTimeout 只用于「消息 2.6s 后消失」/「高亮 2.2s 后取消」，断言不依赖它们；
  // 换成空实现，避免测试进程被这些定时器拖住。
  const sandbox = {
    document, console, MutationObserver: FakeMutationObserver, petAPI: api,
    setTimeout: () => 0, clearTimeout: () => {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(renderer, sandbox);
  return { sandbox, view, center, PluginCenter: sandbox.PluginCenter };
}

function pluginFixture(aiEnabled) {
  return [
    { id: "telemetry", name: "遥测记录", version: "1.0.0", description: "核心内置", permissions: [], capabilities: [], settings: [], builtin: true, toggleable: false, enabled: true, runtime: {} },
    { id: "ai-companion", name: "AI 伙伴", version: "2.0.0", description: "可选内置", permissions: [], capabilities: [], settings: [], builtin: true, toggleable: true, enabled: aiEnabled, runtime: {} },
  ];
}

function makeApi(state, calls) {
  calls.list = 0;
  calls.refreshCalls = 0;
  calls.pushCb = null;
  calls.viewCb = null;
  return {
    pluginList: async () => { calls.list += 1; return { ok: true, plugins: pluginFixture(state.ai) }; },
    pluginRefresh: async () => { calls.refreshCalls += 1; return { ok: true }; },
    pluginCatalog: async () => ({ ok: true, capabilities: [], examples: [] }),
    pluginTasks: async () => ({ ok: true, tasks: [] }),
    onPluginsChanged: (cb) => { calls.pushCb = cb; },
    onAssistantViewPush: (cb) => { calls.viewCb = cb; },
  };
}

function actionButton(center, pluginId) {
  const card = collect(center, `[data-plugin-id="${pluginId}"]`, [])[0];
  assert.ok(card, `缺少 ${pluginId} 卡片`);
  const btn = collect(card, ".pc-actions .pc-btn", [])[0];
  assert.ok(btn, `${pluginId} 卡片缺少主动作`);
  return btn;
}
const actionText = (center, pluginId) => actionButton(center, pluginId).textContent.trim();

describe("UX-01/UX-05：插件页进入即刷新与内置分组文案", () => {
  it("插件页隐藏时 AI 伙伴由停用→启用，进入插件页（#view-plugins 变可见）后卡片主动作立即是「停用」", async () => {
    const state = { ai: false };
    const calls = {};
    const { view, center, PluginCenter } = bootPluginCenter(makeApi(state, calls));
    await settle();

    // 初次加载时插件页隐藏：只读一次，卡片是「启用」。
    assert.equal(calls.list, 1, "初始只加载一次");
    assert.equal(actionText(center, "ai-companion"), "启用");
    assert.equal(PluginCenter.debug().visible, false);

    // 在「发现」开启 AI 伙伴：后端 enabled=true，plugins:changed 在插件页隐藏时到达。
    state.ai = true;
    calls.pushCb({ at: 1 });
    await settle();
    assert.equal(calls.list, 1, "隐藏时 plugins:changed 不刷新（避免无谓请求）");
    assert.equal(actionText(center, "ai-companion"), "启用", "隐藏期间卡片可以还是旧数据");

    // 从宠物页点「打开插件管理与开发」/ 点子 tab 的最终效果：进入插件页，卡片必须已是最新。
    view.classList.add("on");
    await settle();
    assert.equal(calls.list, 2, "隐藏→可见只刷新一次");
    assert.equal(actionText(center, "ai-companion"), "停用", "进入插件页即应显示停用，而不是等点刷新");
    assert.equal(PluginCenter.debug().visible, true);

    // 可见后：无关 class 变化不刷新；plugins:changed 仍刷新（保留原监听）。
    view.classList.add("extra");
    await settle();
    assert.equal(calls.list, 2, "无关 class 变化不触发刷新");
    calls.pushCb({ at: 2 });
    await settle();
    assert.equal(calls.list, 3, "可见时 plugins:changed 仍刷新");
    assert.equal(actionText(center, "ai-companion"), "停用");

    // 隐藏→后端变化（隐藏时事件不算）→再进页：每次进页都重新对齐。
    view.classList.remove("on");
    await settle();
    state.ai = false;
    calls.pushCb({ at: 3 });
    await settle();
    assert.equal(calls.list, 3, "隐藏时 plugins:changed 不刷新");
    view.classList.add("on");
    await settle();
    assert.equal(calls.list, 4, "再次进页刷新一次");
    assert.equal(actionText(center, "ai-companion"), "启用");

    // 页内「开发与示例」状态不因可见性刷新被重置（discoverOpen 保留）。
    const discoverLink = collect(center, "[data-open-discover]", [])[0];
    assert.ok(discoverLink, "缺少「开发与示例」入口");
    discoverLink.click();
    await settle();
    assert.equal(PluginCenter.debug().discover, true);
    view.classList.remove("on");
    await settle();
    view.classList.add("on");
    await settle();
    assert.equal(PluginCenter.debug().discover, true, "进页刷新不得把 discoverOpen 重置");
    assert.equal(actionText(center, "ai-companion"), "启用");

    // 刷新按钮仍在：点它走 pluginRefresh 后重新读取。
    const before = calls.list;
    const refreshBtn = collect(center, "button", []).find((b) => b.textContent.trim() === "刷新");
    assert.ok(refreshBtn, "刷新按钮被保留");
    refreshBtn.click();
    await settle();
    assert.equal(calls.refreshCalls, 1);
    assert.ok(calls.list > before, "刷新按钮触发重新读取");
  });

  it("onAssistantViewPush('plugins') 与可见性变化合并为一次刷新，已可见时仍刷新", async () => {
    const state = { ai: false };
    const calls = {};
    const { view, center } = bootPluginCenter(makeApi(state, calls));
    await settle();
    assert.equal(calls.list, 1);

    // 模拟主进程 push：assistant.js 先注册同一事件并同步把视图切到插件页（class 变 on），
    // plugin-center 的 push 回调随后到达。两者不能各刷一次。
    state.ai = true;
    view.classList.add("on");
    calls.viewCb("plugins");
    await settle();
    assert.equal(calls.list, 2, "push + 可见性观察合并为一次刷新");
    assert.equal(actionText(center, "ai-companion"), "停用");

    // 已经停在插件页时再次 push（没有新的 class 变化）：仍按原行为刷新。
    state.ai = false;
    calls.viewCb("plugins");
    await settle();
    assert.equal(calls.list, 3);
    assert.equal(actionText(center, "ai-companion"), "启用");
  });

  it("UX-05：内置分组说明区分核心不可停用与可选内置可开关，卡片逻辑不动", () => {
    assert.match(renderer, /section\("内置插件", "随应用提供 · 核心不可停用，可选内置可开关"\)/);
    assert.doesNotMatch(renderer, /不可停用或卸载/);
    // 卡片仍按 toggleable 决定是否给启停按钮：核心内置没有启用/停用，可选内置有。
    assert.match(renderer, /if \(p\.toggleable\) \{\s*actions\.append\(button\(p\.enabled \? "停用" : "启用"/);
  });
});
