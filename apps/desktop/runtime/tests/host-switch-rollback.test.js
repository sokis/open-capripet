"use strict";
// 扩展切换的事务性：证「失败一定回滚」这条路径还在（真实门禁归 --gate-extensions）。
// 价值：任何人都不能把 setExtensionEnabled 改回「先写 store、失败就算了」。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// 实现已抽成 mixin（host.js 到了 800 行上限，按仓库惯例拆分）
const host = fs.readFileSync(
  path.join(__dirname, "../src/pack-load/extension-switch.js"), "utf8");

describe("packHost.setExtensionEnabled 事务性", () => {
  it("切换前先快照 store 与 bundle", () => {
    assert.match(host, /const prevEnabled = this\.extensionStore\(\)\.enabled\.slice\(\)/);
    assert.match(host, /const prevBundle = this\.bundle/);
  });

  it("失败时把 store 退回去并从旧 bundle 重建派生态", () => {
    assert.match(host, /setExtensionEnabled\(this\.extensionStoreFile, id, !enabled\)/);
    assert.match(host, /this\.install\(prevBundle, \{ notify: false \}\)/);
    assert.match(host, /rolledBack: true/);
  });

  it("渲染器没就绪也算失败，不只是抛错", () => {
    assert.match(host, /failure = "renderer-not-ready"/);
  });

  it("一次性失败注入只给门禁用，且被 reloadRenderer 消费", () => {
    assert.match(host, /failNextReload: false,/);
    // 消费点在 host.reloadRenderer：注入一次就清，不会一直失败
    const reload = fs.readFileSync(
      path.join(__dirname, "../src/pack-load/host.js"), "utf8");
    assert.match(reload, /if \(this\.failNextReload\) \{/);
    assert.match(reload, /this\.failNextReload = false;\n      this\.log/);
  });
});
