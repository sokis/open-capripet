"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PluginManager } = require("../../src/plugin-host/manager.js");
const { createCapabilityStore } = require("../../src/catalog/store.js");

function writePlugin(root, id, extra = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    kind: "plugin", id, name: id, version: "1.0.0", apiVersion: 1, main: "main.js",
    capabilities: ["plugin.storage"], permissions: ["plugin.storage"], ...extra,
  }));
  fs.writeFileSync(path.join(dir, "main.js"), 'ctx.log("started");');
}

function makeManager(base, builtinRoot, capabilityStore) {
  const started = [];
  const mgr = new PluginManager({
    root: path.join(base, "plugins"),
    builtinRoot,
    capabilityStore,
    devInbox: false,
    log: () => {},
    toast: () => {},
  });
  // 只测默认档位/启停状态机，不启动 QuickJS（WASM 句柄会让 node:test 进程不退出）。
  mgr.startDev = async (entry) => {
    started.push(entry.manifest.id);
    entry.sandbox = { dispose() {} };
    entry.poisoned = false;
    mgr.lastError.delete(entry.manifest.id);
    return { ok: true };
  };
  mgr.reloadDev = async (id) => {
    const entry = mgr.dev.get(id);
    if (!entry) return { ok: false, error: "开发插件未加载" };
    const r = await mgr.startDev(entry);
    mgr.watchDev(id);
    return r;
  };
  mgr.watchDev = () => {};
  return { mgr, started };
}

describe("内置可选插件停用与默认档位", () => {
  it("opt-in 默认不启动，可启用/停用并持久化；core 不可停用", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-builtin-opt-"));
    const builtinRoot = path.join(base, "builtin");
    writePlugin(builtinRoot, "optional-demo", { tier: "opt-in", defaultEnabled: false });
    writePlugin(builtinRoot, "core-demo", { tier: "core" });
    const capabilityStore = createCapabilityStore({ file: path.join(base, "capabilities.json") });
    const { mgr, started } = makeManager(base, builtinRoot, capabilityStore);
    try {
      await mgr.loadBuiltinPlugins(builtinRoot);
      const list = mgr.list();
      const opt = list.find((p) => p.id === "optional-demo");
      const core = list.find((p) => p.id === "core-demo");
      assert.ok(opt && core, "列表里应保留未启动的内置插件");
      assert.equal(opt.enabled, false, "opt-in 默认不启动");
      assert.equal(opt.toggleable, true);
      assert.equal(core.enabled, true, "core 默认启动");
      assert.equal(core.toggleable, false);
      assert.deepEqual(started, ["core-demo"], "只有 core 在启动时被拉起");

      const on = await mgr.setEnabled("optional-demo", true);
      assert.equal(on.ok, true);
      assert.equal(mgr.list().find((p) => p.id === "optional-demo").enabled, true);
      assert.equal(capabilityStore.get("optional-demo"), true);

      const locked = await mgr.setEnabled("core-demo", false);
      assert.equal(locked.ok, false);
      assert.match(locked.error, /内置/);
      assert.equal(mgr.list().find((p) => p.id === "core-demo").enabled, true);

      const off = await mgr.setEnabled("optional-demo", false);
      assert.equal(off.ok, true);
      assert.equal(mgr.list().find((p) => p.id === "optional-demo").enabled, false);
      assert.equal(capabilityStore.get("optional-demo"), false);

      // 重启后仍保持停用，不会被默认值重新拉起。
      const again = makeManager(base, builtinRoot, capabilityStore);
      await again.mgr.loadBuiltinPlugins(builtinRoot);
      assert.equal(again.mgr.list().find((p) => p.id === "optional-demo").enabled, false);
      // 新进程里显式启用仍能恢复。
      const back = await again.mgr.setEnabled("optional-demo", true);
      assert.equal(back.ok, true);
      assert.equal(again.mgr.list().find((p) => p.id === "optional-demo").enabled, true);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
    }
    fs.rmSync(base, { recursive: true, force: true });
  });
});
