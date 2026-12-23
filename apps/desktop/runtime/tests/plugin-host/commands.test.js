"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PluginManager } = require("../../src/plugin-host/manager.js");

function externalPlugin(base) {
  const dir = path.join(base, "external-focus");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    kind: "plugin", id: "focus-coach", name: "专注教练", version: "1.0.0", apiVersion: 1, main: "main.js",
    capabilities: ["assistant.task"], permissions: ["assistant.task"],
    contributions: { commands: [{ id: "createFocusTask", label: "创建专注任务" }] },
  }));
  fs.writeFileSync(path.join(dir, "main.js"), `
    ctx.commands.on("createFocusTask", function (raw) {
      const p = JSON.parse(raw); const id = ctx.task.add({ title: p.title });
      return { ok: !!id, id };
    });
  `);
  return dir;
}

describe("宿主定向插件命令", () => {
  it("默认停用 → 声明并启用后执行 → 越权无副作用 → 停用立即失效", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-command-host-"));
    const mgr = new PluginManager({ root: path.join(base, "plugins"), devInbox: false, log: () => {}, toast: () => {} });
    try {
      const source = externalPlugin(base);
      await mgr.install(source);
      assert.equal(mgr.list().find((p) => p.id === "focus-coach").enabled, false);
      assert.equal(mgr.callCommand("focus-coach", "createFocusTask", { title: "A" }).code, "E_PLUGIN_DISABLED");
      assert.equal(mgr.listTasks("focus-coach").length, 0);

      const enabled = await mgr.setEnabled("focus-coach", true);
      assert.equal(enabled.ok, true, enabled.error);
      const out = mgr.callCommand("focus-coach", "createFocusTask", { title: "写完这一段" });
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.equal(out.result.ok, true);
      assert.equal(mgr.listTasks("focus-coach").length, 1);

      const before = mgr.listTasks("focus-coach").length;
      assert.equal(mgr.callCommand("focus-coach", "missing", {}).code, "E_COMMAND_UNKNOWN");
      assert.equal(mgr.callCommand("focus-coach", "createFocusTask", { title: "x".repeat(20000) }).code, "E_PAYLOAD_LIMIT");
      assert.equal(mgr.listTasks("focus-coach").length, before);

      await mgr.setEnabled("focus-coach", false);
      assert.equal(mgr.callCommand("focus-coach", "createFocusTask", { title: "B" }).code, "E_PLUGIN_DISABLED");
      assert.equal(mgr.listTasks("focus-coach").length, before);
    } finally {
      try { mgr.dispose(); } catch {}
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});


describe("宿主定向插件命令：开发模式 / 越权 / 有界返回", () => {
  function writePlugin(base, id, main) {
    const dir = path.join(base, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
      kind: "plugin", id, name: "专注教练", version: "1.0.0", apiVersion: 1, main: "main.js",
      capabilities: ["assistant.task"], permissions: ["assistant.task"],
      contributions: {
        commands: [{ id: "createFocusTask", label: "创建专注任务" }, { id: "big", label: "大结果" }],
        botTools: [{
          id: "createFocusTask", label: "创建专注任务", description: "创建一个专注任务", command: "createFocusTask",
          parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
        }],
      },
    }));
    fs.writeFileSync(path.join(dir, "main.js"), main);
    return dir;
  }

  it("开发模式插件走同一命令通道；加载 / 停止都触发 onLifecycle", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-command-dev-"));
    const events = [];
    const mgr = new PluginManager({
      root: path.join(base, "plugins"), devInbox: false, log: () => {}, toast: () => {},
      onLifecycle: (id, event) => events.push(`${id}:${event}`),
    });
    try {
      const dir = writePlugin(base, "focus-dev", `
        ctx.commands.on("createFocusTask", function (raw) {
          const p = JSON.parse(raw); const id = ctx.task.add({ title: p.title });
          return { ok: !!id, id };
        });
      `);
      const loaded = await mgr.loadDev(dir);
      assert.equal(loaded.ok, true, loaded.error);
      assert.equal(mgr.isRunning("focus-dev"), true);
      assert.equal(mgr.hasCommand("focus-dev", "createFocusTask"), true);
      const out = mgr.callCommand("focus-dev", "createFocusTask", { title: "开发插件任务" });
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.equal(out.result.ok, true);
      assert.equal(mgr.listTasks("focus-dev").length, 1);
      assert.ok(events.includes("focus-dev:loaded"));

      mgr.stopDev("focus-dev");
      assert.equal(mgr.isRunning("focus-dev"), false);
      assert.equal(mgr.hasCommand("focus-dev", "createFocusTask"), false);
      assert.equal(mgr.callCommand("focus-dev", "createFocusTask", { title: "x" }).code, "E_PLUGIN_DISABLED");
      assert.ok(events.includes("focus-dev:stopped"));
    } finally {
      try { mgr.dispose(); } catch {}
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("未在清单声明的命令不能注册；结果超过 16KB 拒绝且不泄露", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-command-bounds-"));
    const mgr = new PluginManager({ root: path.join(base, "plugins"), devInbox: false, log: () => {}, toast: () => {} });
    try {
      const dir = writePlugin(base, "focus-bounds", `
        var blocked = false;
        try { ctx.commands.on("undeclared", function () { return { ok: true }; }); } catch (e) { blocked = true; }
        if (!blocked) throw new Error("undeclared accepted");
        ctx.commands.on("createFocusTask", function (raw) { return { ok: true, raw: raw }; });
        ctx.commands.on("big", function () { return { blob: "x".repeat(20000) }; });
      `);
      const source = dir;
      const installed = await mgr.install(source);
      assert.equal(installed.id, "focus-bounds");
      const enabled = await mgr.setEnabled("focus-bounds", true);
      assert.equal(enabled.ok, true, enabled.error);
      assert.equal(mgr.hasCommand("focus-bounds", "undeclared"), false);
      assert.equal(mgr.callCommand("focus-bounds", "undeclared", {}).code, "E_COMMAND_UNKNOWN");
      assert.equal(mgr.callCommand("focus-bounds", "createFocusTask", { title: "ok" }).ok, true);
      const big = mgr.callCommand("focus-bounds", "big", {});
      assert.deepEqual(big, { ok: false, code: "E_RESULT_LIMIT" });
    } finally {
      try { mgr.dispose(); } catch {}
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
