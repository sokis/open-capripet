"use strict";
// W2 内置专用权限前门：dev.js 调 inspectDirectory 时按来源传 source。
// 只有内置插件（source === "builtin"）能声明内置专用权限（如 ai.chat）；
// manual / inbox / installed 等第三方来源必须按 thirdparty 校验并被拒绝。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PluginManager } = require("../../src/plugin-host/manager.js");

function writePlugin(dir, id, permissions) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    kind: "plugin", id, name: id, version: "1.0.0", apiVersion: 1, main: "main.js",
    capabilities: permissions, permissions,
  }));
  fs.writeFileSync(path.join(dir, "main.js"), 'ctx.log("started");');
  return dir;
}

function makeManager(base) {
  const mgr = new PluginManager({
    root: path.join(base, "plugins"), devInbox: false,
    log: () => {}, toast: () => {}, bubble: () => {}, rebuildTray: () => {},
  });
  // 只测来源校验接线，不启动 QuickJS（WASM 句柄会让 node:test 进程无法退出）。
  mgr.startDev = async (entry) => {
    entry.sandbox = { dispose() {} };
    entry.poisoned = false;
    mgr.lastError.delete(entry.manifest.id);
    return { ok: true };
  };
  mgr.watchDev = () => {};
  return mgr;
}

describe("插件来源感知校验（dev.js → inspectDirectory source）", () => {
  it("第三方 loadDev 声明内置专用权限 → 被拒绝（E_PLUGIN_PERMISSION 文案）；不写入 dev", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-dev-source-"));
    const mgr = makeManager(base);
    try {
      writePlugin(path.join(base, "third"), "third-demo", ["ai.chat"]);
      const r = await mgr.loadDev(path.join(base, "third"));
      assert.equal(r.ok, false);
      assert.match(r.error, /权限仅内置插件可用：ai\.chat/);
      assert.equal(mgr.dev.has("third-demo"), false);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("内置插件（loadBuiltinPlugins → loadDev source:builtin）允许内置专用权限；热重载 startDev 同样放行", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-dev-source-builtin-"));
    const mgr = makeManager(base);
    try {
      const builtinRoot = path.join(base, "builtin");
      writePlugin(path.join(builtinRoot, "core-perm-demo"), "core-perm-demo", ["ai.chat"]);
      await mgr.loadBuiltinPlugins(builtinRoot);
      assert.equal(mgr.dev.has("core-perm-demo"), true, "内置插件应通过来源前门");
      assert.equal(mgr.dev.get("core-perm-demo").source, "builtin");
      assert.equal(mgr.isRunning("core-perm-demo"), true);
      assert.equal(mgr.lastError.get("core-perm-demo"), undefined);

      // 重载走 startDev(entry) → 也必须按 entry.source === "builtin" 透传，否则会被拒。
      const reloaded = await mgr.reloadDev("core-perm-demo");
      assert.equal(reloaded.ok, true, JSON.stringify(reloaded));
      assert.equal(mgr.isRunning("core-perm-demo"), true);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("manual loadDev 即使目录在 plugins/builtin 之外也用 thirdparty；inbox 来源不能声明内置权限", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-dev-source-inbox-"));
    const mgr = new PluginManager({
      root: path.join(base, "plugins"), devInbox: true,
      log: () => {}, toast: () => {}, bubble: () => {}, rebuildTray: () => {},
    });
    mgr.startDev = async (entry) => {
      entry.sandbox = { dispose() {} };
      entry.poisoned = false;
      return { ok: true };
    };
    mgr.watchDev = () => {};
    try {
      writePlugin(path.join(mgr.devInbox, "inbox-bad"), "inbox-bad", ["pet.say"]);
      await mgr.scanDevInbox();
      assert.equal(mgr.dev.has("inbox-bad"), false, "收件箱插件不能声明内置专用权限");
      assert.equal(mgr.isRunning("inbox-bad"), false);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
