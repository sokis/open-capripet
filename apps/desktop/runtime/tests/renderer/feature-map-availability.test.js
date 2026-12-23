"use strict";
// 功能地图「去看看」不能在没有启用可选能力时变成死入口或静默跳去待办。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "../../src/renderer/feature-map.js"), "utf8");

function load() {
  const window = {};
  const document = { addEventListener() {} };
  vm.runInNewContext(SRC, { window, document });
  return window.PanelFeatureMap;
}

function renderWith(S) {
  const map = load();
  map.init({ S, setView() {}, render() {} });
  const el = { innerHTML: "" };
  map.render(el, { esc: (s) => String(s == null ? "" : s) });
  return el.innerHTML;
}

describe("功能地图：依赖可选能力的入口", () => {
  it("AI 伙伴关闭时，chat 行保留说明但不再是死链，也不显示去看看", () => {
    const html = renderWith({ plugins: [], features: {} });
    assert.match(html, /data-map-id="chat"/);
    assert.match(html, /data-map-unavailable="chat"/);
    assert.ok(!html.includes('data-map-jump="chat"'));
    assert.match(html, /data-map-jump="plugins"/, "核心目标仍可跳转");
  });

  it("AI 伙伴启用后，chat 行恢复为可跳转按钮", () => {
    const html = renderWith({
      plugins: [{ id: "ai-companion", enabled: true, builtin: true,
        panel: [{ id: "companion", zone: "main", kind: "chat" }] }],
      features: {},
    });
    assert.match(html, /data-map-jump="chat"/);
    assert.ok(!html.includes('data-map-unavailable="chat"'));
  });
});
