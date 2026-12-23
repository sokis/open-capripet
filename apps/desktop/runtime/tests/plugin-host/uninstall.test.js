"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PluginManager } = require("../../src/plugin-host/manager.js");
const tasksMixin = require("../../src/plugin-host/tasks.js");

function writePlugin(dir, id) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    kind: "plugin", id, name: id, version: "1.0.0", apiVersion: 1, main: "main.js",
    capabilities: [], permissions: [],
  }));
  fs.writeFileSync(path.join(dir, "main.js"), 'ctx.log("started");');
  return dir;
}

function taskMgr(dir) {
  return Object.assign({}, tasksMixin, {
    tasks: [], taskSeq: 0,
    tasksFile: path.join(dir, "plugin-tasks.json"),
    emitTask() {}, onTaskEvent() {},
  });
}

function readTasks(file) {
  return JSON.parse(fs.readFileSync(file, "utf8")).tasks;
}

function makeManager(base, extra = {}) {
  return new PluginManager({
    root: path.join(base, "plugins"),
    devInbox: false,
    log: () => {}, toast: () => {}, bubble: () => {}, rebuildTray: () => {},
    ...extra,
  });
}

describe("插件卸载清理：dropTasks", () => {
  it("只删指定插件的任务（含 open/done/failed），其他插件与宿主任务保留并持久化", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pet-drop-tasks-"));
    try {
      const mgr = taskMgr(dir);
      const a1 = mgr.addTask("alpha", { title: "A1" });
      const a2 = mgr.addTask("alpha", { title: "A2" });
      mgr.addTask("alpha", { title: "A3" });
      mgr.completeTask(a1);
      mgr.failTask(a2);
      const b1 = mgr.addTask("beta", { title: "B1" });
      const h1 = mgr.addTask("pack:alpha", { title: "宿主任务" });

      assert.equal(mgr.dropTasks("alpha"), 3);
      assert.equal(mgr.dropTasks("alpha"), 0, "重复清理幂等");
      assert.deepEqual(mgr.listTasks("alpha"), []);
      assert.deepEqual(mgr.listTasks("beta").map((t) => t.id), [b1]);
      assert.deepEqual(mgr.listTasks("pack:alpha").map((t) => t.id), [h1]);

      const disk = readTasks(mgr.tasksFile);
      assert.equal(disk.some((t) => t.pluginId === "alpha"), false, "磁盘上也不能残留");
      assert.equal(disk.length, 2);
      assert.ok(disk.some((t) => t.id === b1));
      assert.ok(disk.some((t) => t.id === h1));

      assert.equal(mgr.dropTasks(""), 0);
      assert.equal(mgr.dropTasks(null), 0);
      assert.equal(mgr.dropTasks(undefined), 0);
      assert.equal(readTasks(mgr.tasksFile).length, 2, "非法参数不写盘");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("落盘失败时回滚内存（返回 0），不留下「内存删了、磁盘还在」的半套", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pet-drop-tasks-fail-"));
    try {
      // 父目录不存在 → saveTasks 的 tmp 写入失败。
      const mgr = taskMgr(path.join(dir, "missing-dir"));
      mgr.tasks = [
        { id: "a", pluginId: "alpha", title: "A", status: "open", dueAt: null, createdAt: 1, updatedAt: 1 },
      ];
      assert.equal(mgr.dropTasks("alpha"), 0);
      assert.equal(mgr.tasks.length, 1, "落盘失败应保留内存任务");
      assert.equal(mgr.tasks[0].id, "a");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("插件卸载清理：installed 路径", () => {
  it("uninstall 清该插件 tasks + 日志，保留其他插件任务/日志/数据/安装", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-uninstall-installed-"));
    const mgr = makeManager(base);
    try {
      await mgr.install(writePlugin(path.join(base, "src-alpha"), "alpha"));
      await mgr.install(writePlugin(path.join(base, "src-beta"), "beta"));

      mgr.addTask("alpha", { title: "A open" });
      const aDone = mgr.addTask("alpha", { title: "A done" });
      mgr.completeTask(aDone);
      const bTask = mgr.addTask("beta", { title: "B open" });
      const hostTask = mgr.addTask("pack:alpha", { title: "宿主任务" });

      mgr.writeLog("alpha", "alpha 的日志");
      mgr.writeLog("beta", "beta 的日志");
      const alphaLog = path.join(mgr.logDir, "alpha.log");
      const betaLog = path.join(mgr.logDir, "beta.log");
      assert.ok(fs.existsSync(alphaLog) && fs.existsSync(betaLog));

      const dataDir = path.join(base, "plugin-data");
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(dataDir, "alpha.json"), "{\"a\":1}");
      fs.writeFileSync(path.join(dataDir, "beta.json"), "{\"b\":1}");

      await mgr.uninstall("alpha");

      // 目标任务与日志已清。
      assert.deepEqual(mgr.listTasks("alpha"), []);
      assert.equal(fs.existsSync(alphaLog), false, "plugin-logs/<id>.log 应删除");
      assert.equal(fs.existsSync(path.join(dataDir, "alpha.json")), false, "既有 plugin-data 清理仍生效");
      assert.equal(mgr.list().some((p) => p.id === "alpha"), false);
      assert.equal(mgr.state().plugins.some((p) => p.id === "alpha"), false);
      assert.equal(fs.existsSync(path.join(mgr.root, "alpha")), false);

      // 别的插件不受影响。
      assert.deepEqual(mgr.listTasks("beta").map((t) => t.id), [bTask]);
      assert.deepEqual(mgr.listTasks("pack:alpha").map((t) => t.id), [hostTask], "宿主任务不误删");
      assert.ok(fs.existsSync(betaLog), "别的插件日志保留");
      assert.equal(fs.readFileSync(betaLog, "utf8").includes("beta 的日志"), true);
      assert.ok(fs.existsSync(path.join(dataDir, "beta.json")), "别的插件数据保留");
      assert.equal(mgr.list().some((p) => p.id === "beta"), true);
      assert.equal(mgr.state().plugins.some((p) => p.id === "beta"), true);
      assert.equal(fs.existsSync(path.join(mgr.root, "beta")), true);
      assert.deepEqual(readTasks(mgr.tasksFile).map((t) => t.id).sort(), [bTask, hostTask].sort());
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("dropLog 只认 logDir 下的 <id>.log：不误删别的文件，拒绝路径穿越", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-droplog-"));
    const mgr = makeManager(base);
    try {
      fs.mkdirSync(mgr.logDir, { recursive: true });
      const other = path.join(base, "evil.log");
      fs.writeFileSync(other, "别删我");
      fs.writeFileSync(path.join(mgr.logDir, "real.log"), "real");
      assert.equal(mgr.dropLog("real"), true);
      assert.equal(fs.existsSync(path.join(mgr.logDir, "real.log")), false);
      assert.equal(mgr.dropLog("real"), false, "不存在时幂等返回 false");
      assert.equal(mgr.dropLog("../evil"), false, "路径穿越被拒");
      assert.equal(mgr.dropLog("..\\evil"), false, "Windows 分隔符穿越被拒");
      assert.equal(mgr.dropLog("."), false);
      assert.equal(mgr.dropLog(""), false);
      assert.equal(mgr.dropLog(null), false);
      assert.equal(fs.existsSync(other), true, "logDir 之外的文件不能被删");
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("插件卸载清理：dev / 收件箱路径（stopDev removeEntry）", () => {
  it("开发插件：stopDev 不停用清理；removeEntry / uninstall 才清该插件 tasks + 日志", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-uninstall-dev-"));
    const mgr = makeManager(base);
    // 只测清理路径，不启动 QuickJS（WASM 句柄会让 node:test 进程无法退出）。
    mgr.startDev = async (entry) => {
      entry.sandbox = { dispose() {} };
      entry.poisoned = false;
      mgr.lastError.delete(entry.manifest.id);
      return { ok: true };
    };
    mgr.watchDev = () => {};
    try {
      writePlugin(path.join(base, "dev-a"), "dev-a");
      writePlugin(path.join(base, "dev-b"), "dev-b");
      assert.equal((await mgr.loadDev(path.join(base, "dev-a"))).ok, true);
      assert.equal((await mgr.loadDev(path.join(base, "dev-b"))).ok, true);

      mgr.addTask("dev-a", { title: "A" });
      mgr.addTask("dev-b", { title: "B" });
      mgr.writeLog("dev-a", "dev-a log");
      mgr.writeLog("dev-b", "dev-b log");
      const aLog = path.join(mgr.logDir, "dev-a.log");
      const bLog = path.join(mgr.logDir, "dev-b.log");

      // 普通 stop（removeEntry:false，等同 setEnabled(false)）不清理任务/日志。
      mgr.stopDev("dev-a", { removeEntry: false });
      assert.equal(mgr.listTasks("dev-a").length, 1, "停用应保留任务");
      assert.ok(fs.existsSync(aLog), "停用应保留日志");
      assert.equal(mgr.dev.has("dev-a"), true);

      // 卸载开发插件：removeEntry → 清任务 + 日志 + 设置；dev-b 不动。
      await mgr.uninstall("dev-a");
      assert.equal(mgr.dev.has("dev-a"), false);
      assert.deepEqual(mgr.listTasks("dev-a"), []);
      assert.equal(fs.existsSync(aLog), false);
      assert.equal(mgr.listTasks("dev-b").length, 1);
      assert.ok(fs.existsSync(bLog));
      assert.equal(fs.readFileSync(bLog, "utf8").includes("dev-b log"), true);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("开发插件启动失败（作者保存了坏代码）只移除运行态，不清已有 tasks/日志", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-loaddev-fail-"));
    const mgr = makeManager(base);
    mgr.startDev = async () => ({ ok: false, error: "沙箱启动失败（模拟语法错误）" });
    mgr.watchDev = () => {};
    try {
      writePlugin(path.join(base, "dev-bad"), "dev-bad");
      mgr.addTask("dev-bad", { title: "作者已有的任务" });
      mgr.writeLog("dev-bad", "启动前的日志");
      const log = path.join(mgr.logDir, "dev-bad.log");
      assert.equal(mgr.listTasks("dev-bad").length, 1);
      assert.ok(fs.existsSync(log));

      const r = await mgr.loadDev(path.join(base, "dev-bad"));
      assert.equal(r.ok, false);
      assert.match(r.error, /沙箱启动失败/);
      assert.equal(mgr.dev.has("dev-bad"), false, "失败的 dev 条目不残留");
      assert.equal(mgr.listTasks("dev-bad").length, 1, "语法错误不能清掉已有任务");
      assert.ok(fs.existsSync(log), "语法错误不能清掉已有日志");
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("收件箱目录被移除 → scanDevInbox stopDev(removeEntry) 清其 tasks + 日志，保留其他插件", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-uninstall-inbox-"));
    const mgr = makeManager(base, { devInbox: true }); // 收件箱目录建在 <base>/plugins-dev
    mgr.startDev = async (entry) => {
      entry.sandbox = { dispose() {} };
      entry.poisoned = false;
      return { ok: true };
    };
    mgr.watchDev = () => {};
    try {
      const inboxDir = path.join(mgr.devInbox, "inbox-a");
      writePlugin(inboxDir, "inbox-a");
      mgr.addTask("inbox-b", { title: "老的 B 任务" });
      mgr.writeLog("inbox-b", "inbox-b log");
      const bLog = path.join(mgr.logDir, "inbox-b.log");
      const bTask = mgr.listTasks("inbox-b")[0].id;

      await mgr.scanDevInbox();
      assert.equal(mgr.isRunning("inbox-a"), true);
      assert.equal(mgr.dev.get("inbox-a").source, "inbox");
      assert.equal(mgr.state().plugins.length, 0, "收件箱不写 store");

      mgr.addTask("inbox-a", { title: "收件箱任务" });
      mgr.writeLog("inbox-a", "inbox-a log");
      const aLog = path.join(mgr.logDir, "inbox-a.log");
      assert.ok(fs.existsSync(aLog));

      // 删除收件箱目录 → 下次扫描自动卸载。
      fs.rmSync(inboxDir, { recursive: true, force: true });
      await mgr.scanDevInbox();

      assert.equal(mgr.dev.has("inbox-a"), false, "收件箱移除后应停止");
      assert.deepEqual(mgr.listTasks("inbox-a"), []);
      assert.equal(fs.existsSync(aLog), false, "收件箱移除应清日志");
      assert.deepEqual(mgr.listTasks("inbox-b").map((t) => t.id), [bTask], "别的插件任务保留");
      assert.ok(fs.existsSync(bLog), "别的插件日志保留");
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("内置插件不可卸载：抛错且不清其 tasks/日志", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-uninstall-builtin-"));
    const builtinRoot = path.join(base, "builtin");
    writePlugin(path.join(builtinRoot, "core-demo"), "core-demo");
    const mgr = makeManager(base, { builtinRoot });
    mgr.startDev = async (entry) => {
      entry.sandbox = { dispose() {} };
      entry.poisoned = false;
      return { ok: true };
    };
    mgr.watchDev = () => {};
    try {
      await mgr.loadBuiltinPlugins(builtinRoot);
      assert.equal(mgr.isRunning("core-demo"), true);
      mgr.addTask("core-demo", { title: "内置任务" });
      mgr.writeLog("core-demo", "内置日志");
      const log = path.join(mgr.logDir, "core-demo.log");
      await assert.rejects(() => mgr.uninstall("core-demo"), /内置插件不可卸载/);
      assert.equal(mgr.listTasks("core-demo").length, 1, "拒绝卸载时任务不能丢");
      assert.ok(fs.existsSync(log), "拒绝卸载时日志不能删");
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
