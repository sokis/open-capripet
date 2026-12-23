"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../src/renderer/panel-discover.js"), "utf8");

function load() {
  const listeners = [];
  const document = { addEventListener: (type, fn) => { if (type === "click") listeners.push(fn); } };
  const window = {};
  vm.runInNewContext(source, { window, document });
  return { PanelDiscover: window.PanelDiscover, listeners };
}

describe("发现页渲染器", () => {
  it("按类型列出条目，只用声明式启停/跳转，不拼插件 HTML", () => {
    const { PanelDiscover } = load();
    const el = { innerHTML: "" };
    PanelDiscover.render(el, {
      catalog: {
        entries: [
          { id: "pet.memory", kind: "feature", name: "记忆", description: "记住你", tier: "opt-in", enabled: false, toggleable: true, manage: "memory" },
          { id: "ai-companion", kind: "plugin", name: "AI 伙伴", description: "对话", tier: "opt-in", source: "builtin", enabled: false, toggleable: true, manage: "plugins" },
          { id: "telemetry", kind: "plugin", name: "遥测记录", description: "记录", tier: "core", source: "builtin", enabled: true, toggleable: false, frozen: true },
          { id: "assistant.todo", kind: "feature", name: "待办", description: "记录", tier: "core", enabled: true, toggleable: false, manage: "todo" },
          { id: "companion-dlc", kind: "dlc", name: "日常陪伴", enabled: false, toggleable: true, manage: "packs" },
        ],
      },
      esc: (s) => String(s == null ? "" : s),
    });
    const html = el.innerHTML;
    assert.match(html, /data-cap-row="pet\.memory"/);
    assert.match(html, /role="switch"[^>]*data-cap-toggle="1" data-cap-kind="feature" data-cap-id="pet\.memory" data-cap-on="0"/);
    assert.match(html, /data-cap-id="ai-companion"/);
    assert.match(html, /data-cap-id="companion-dlc"/);
    assert.match(html, /data-map-jump="todo"/, "始终启用的功能用文字链接去对应页面");
    assert.ok(html.indexOf('data-cap-row="pet.memory"') < html.indexOf('data-cap-row="assistant.todo"'), "可启用项排在始终启用项之前");
    assert.ok(!html.includes('class="btn primary"'), "发现页不应每行摆一颗大主按钮");
    assert.match(html, /可启用/);
    assert.match(html, /5 项能力（3 项可选）/, "发现页头部要说明总数与可选数，避免把 17 项/已启用 1/8 误读");
    assert.match(html, /已开启 0\/3/, "可启用组用「已开启 x/y」");
    assert.match(html, /<details class="fold cap-fixed">/, "始终可用与随包内容默认折叠，让可启用项先入眼");
    assert.match(html, /遥测记录/);
    assert.ok(!html.includes('data-cap-id="telemetry"'), "核心内置插件不能被渲染成可停用");
  });

  it("点击启停走统一 capabilitySetEnabled，成功后刷新目录", async () => {
    const { PanelDiscover, listeners } = load();
    const calls = [];
    let refreshed = 0;
    PanelDiscover.configure({
      api: { capabilitySetEnabled: async (id, enabled) => { calls.push([id, enabled]); return { ok: true }; } },
      refresh: async () => { refreshed += 1; },
      say: () => {},
    });
    const btn = { dataset: { capId: "pet.memory", capOn: "0", capName: "记忆", capKind: "feature" }, disabled: false };
    const ev = { target: { closest: (sel) => (sel === "[data-cap-toggle]" ? btn : null) } };
    await listeners[0](ev);
    assert.deepEqual(calls, [["pet.memory", true]]);
    assert.equal(refreshed, 1);
  });
});
