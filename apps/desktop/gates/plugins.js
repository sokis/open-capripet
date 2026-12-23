// gates/plugins.js — 插件平台门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runPluginsGate() {
  const { app, os, kernel, pluginManager, packHost, assistant, settings, win, wait, log, fs, path, screen, finishGate, argValue, currentViewportKind, PLUGIN_POLICY, rebuildTray, resizePet, recallPet, requestQuit, togglePetVisible, petVisible, showPetWindow, hidePetWindow, listExamples, findExample, showPluginCenter, showPanel, pushToPanel, pushToPet, toastUser, ackTask, startTaskDueWatch, augmentBrief, resetGateState, examplesRoot, builtinPluginsRoot, interactionWeather, applyPetPos, stopMonitorTimer, stopPointerTimer } = gateCtx();
  const getTrayMenu = () => gateCtx().trayMenu;
  const getTray = () => gateCtx().tray;
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] PLUGINS ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitBubble = async (text, timeout = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && typeof d.bubbleText === "string" && d.bubbleText.includes(text)) return true;
      await wait(150);
    }
    return false;
  };
  // 明确通知可能被后一条覆盖：用 lastToast 验证「送达过」，不依赖当前气泡文本。
  const waitToast = async (text, timeout = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      const list = (d && Array.isArray(d.recentToasts)) ? d.recentToasts
        : (d && d.lastToast ? [d.lastToast] : []);
      if (list.some((t) => t && typeof t.text === "string" && t.text.includes(text))) return true;
      await wait(150);
    }
    return false;
  };
  const trayHas = (id) => !!(getTrayMenu() && getTrayMenu().getMenuItemById(id));
  const trayClick = (id) => {
    const item = getTrayMenu() && getTrayMenu().getMenuItemById(id);
    if (item && typeof item.click === "function") item.click(item);
    return !!item;
  };

  setTimeout(async () => {
    try {
      if (!pluginManager) throw new Error("pluginManager 未初始化");
      const fixtureRoot = argValue("--gate-plugin-fixture=");
      const exampleRoot = argValue("--gate-plugin-example=");
      if (!fixtureRoot || !exampleRoot) throw new Error("缺少 --gate-plugin-fixture / --gate-plugin-example");
      const fix = (name) => path.join(fixtureRoot, name);
      const example = (name) => path.join(exampleRoot, name);
      const bundled = listExamples();
      mark("example-bundled",
        ["focus-timer", "sticky-notes", "water-reminder", "event-ping", "event-relay", "weather-greeter", "task-demo"]
          .every((id) => bundled.some((e) => e.id === id)),
        bundled.map((e) => e.id).join(","));
      const builtins = pluginManager.list().filter((p) => p.builtin);
      const fx = builtins.find((p) => p.id === "weather-fx");
      const tel = builtins.find((p) => p.id === "telemetry");
      mark("builtin-loaded", !!fx && fx.enabled && !!tel && tel.enabled,
        builtins.map((p) => `${p.id}=${p.enabled}`).join(",") || "missing");
      mark("builtin-no-store",
        !pluginManager.state().plugins.some((p) => p.id === "weather-fx"),
        JSON.stringify(pluginManager.state()));
      // 核心内置插件（遥测）仍然锁定；weather-fx/ai-companion 是可选内置插件。
      const lock = await pluginManager.setEnabled("telemetry", false);
      let uninstallErr = null;
      try { await pluginManager.uninstall("telemetry"); } catch (e) { uninstallErr = e.message; }
      mark("builtin-locked",
        !lock.ok && /内置/.test(lock.error || "") && /内置/.test(uninstallErr || ""),
        `${lock.error || "-"} / ${uninstallErr || "-"}`);
      // 能力治理：新默认轻量档下 AI 伙伴是 opt-in（不在启动时启用），但可一键开/关。
      const aiBefore = builtins.find((p) => p.id === "ai-companion");
      mark("cap-default-light",
        !!(aiBefore && aiBefore.enabled === false && aiBefore.toggleable === true
          && fx.enabled && tel.enabled),
        aiBefore ? `ai=${aiBefore.enabled} toggle=${aiBefore.toggleable} fx=${fx.enabled} tel=${tel.enabled}` : "missing");
      const aiOn = await pluginManager.setEnabled("ai-companion", true);
      mark("cap-optional-enable",
        !!(aiOn && aiOn.ok && pluginManager.list().find((p) => p.id === "ai-companion")?.enabled),
        JSON.stringify(aiOn));
      const aiOff = await pluginManager.setEnabled("ai-companion", false);
      mark("cap-optional-disable",
        !!(aiOff && aiOff.ok && pluginManager.list().find((p) => p.id === "ai-companion")?.enabled === false),
        JSON.stringify(aiOff));
      const installBundled = async (id) => {
        const ex = findExample(id);
        if (!ex) throw new Error(`缺少随包示例 ${id}`);
        return pluginManager.install(ex.dir);
      };

      // 冷启动时固定延迟可能还没拿到 renderer 的 bootId；先轮询到就绪再采样。
      const t0 = Date.now();
      let before = null;
      while (Date.now() - t0 < 8000) {
        before = await dbg();
        if (before && before.bootId) break;
        await wait(200);
      }
      if (!before || !before.bootId) throw new Error("renderer 未就绪，拿不到 bootId");
      const boot0 = before.bootId;

      const installed = await pluginManager.install(example("focus-timer"));
      mark("plugin-install",
        installed.id === "focus-timer" &&
        pluginManager.state().plugins.some((p) => p.id === "focus-timer" && !p.enabled),
        JSON.stringify(pluginManager.state()));
      mark("plugin-no-getTray()-before-enable", !trayHas("plugin:focus-timer:start"), "getTray() clean");

      const enabled = await pluginManager.setEnabled("focus-timer", true);
      await wait(250);
      const d1 = await dbg();
      mark("plugin-enable",
        enabled.ok && trayHas("plugin:focus-timer:start") && !!d1 && d1.bootId === boot0,
        `ok=${enabled.ok} boot=${!!d1 && d1.bootId === boot0}`);
      // 启用不能只写日志：桌宠头顶要真的冒一句，否则用户完全没感知
      mark("plugin-enable-bubble", await waitToast("已启用", 4000), "toast");

      const clicked = trayClick("plugin:focus-timer:start");
      const bubble = clicked ? await waitBubble("专注开始") : false;
      mark("plugin-click-bubble", clicked && bubble, `clicked=${clicked}`);

      await pluginManager.install(fix("timer-plugin"));
      await pluginManager.setEnabled("timer-plugin", true);
      const fired = await waitBubble("timer-fired", 5000);
      mark("plugin-timer-cross-vm", fired, "timer callback");

      await pluginManager.setEnabled("focus-timer", false);
      await wait(200);
      const d2 = await dbg();
      mark("plugin-disable",
        !trayHas("plugin:focus-timer:start") && !!d2 && d2.bootId === boot0,
        `boot=${!!d2 && d2.bootId === boot0}`);
      mark("plugin-disable-bubble", await waitToast("已停用", 2000), "toast");

      const expectRejectSource = async (source) => {
        try {
          await pluginManager.install(source);
          return null;
        } catch (e) {
          log(`[gate] reject ${source} code=${e.code || "-"} msg=${e.message}`);
          return e.code || e.message;
        }
      };
      const expectReject = (name) => expectRejectSource(fix(name));
      mark("plugin-reject-permission", (await expectReject("bad-permission")) === "E_PLUGIN_PERMISSION", "permission");
      mark("plugin-reject-capability", (await expectReject("bad-capability")) === "E_PLUGIN_CAPABILITY", "capability");
      mark("plugin-reject-path", (await expectReject("bad-path")) === "E_PLUGIN_PATH", "path");
      mark("builtin-id-conflict", /冲突/.test(await expectReject("conflict-builtin") || ""),
        "同 id 安装被拒");

      const symRoot = path.join(app.getPath("userData"), "symlink-fixture");
      fs.mkdirSync(symRoot, { recursive: true });
      fs.writeFileSync(path.join(symRoot, "plugin.json"), JSON.stringify({
        id: "sym-plugin", name: "符号链接", version: "1.0.0", apiVersion: 1,
        main: "main.js", capabilities: [], permissions: [],
      }));
      fs.writeFileSync(path.join(symRoot, "main.js"), "ctx.log('x')");
      fs.symlinkSync("/etc/passwd", path.join(symRoot, "leak.txt"));
      const symCode = await expectRejectSource(symRoot);
      mark("plugin-reject-symlink", symCode === "E_PLUGIN_PATH", String(symCode));

      await pluginManager.install(fix("bad-timeout"));
      const timeout = await pluginManager.setEnabled("bad-timeout", true).catch((e) => ({ ok: false, error: e.message }));
      const alive = !!(await dbg());
      mark("plugin-timeout",
        !timeout.ok && /沙箱超时/.test(timeout.error || "") && alive,
        timeout.error || "unexpected");

      await pluginManager.install(fix("bad-memory"));
      const memory = await pluginManager.setEnabled("bad-memory", true);
      mark("plugin-memory", !memory.ok && /内存/.test(memory.error || ""), memory.error || "unexpected");

      await pluginManager.install(fix("bad-node"));
      const node = await pluginManager.setEnabled("bad-node", true);
      mark("plugin-no-node", !node.ok, node.error || "unexpected");

      await pluginManager.uninstall("focus-timer");
      mark("plugin-uninstall",
        !trayHas("plugin:focus-timer:start") &&
        !fs.existsSync(path.join(pluginManager.root, "focus-timer")) &&
        !pluginManager.state().plugins.some((p) => p.id === "focus-timer"),
        "removed");
      mark("plugin-uninstall-bubble", await waitToast("已卸载", 2000), "toast");

      // 生态示例：真安装、真点托盘、真跨 VM，而不是只做静态检查。
      await installBundled("sticky-notes");
      await pluginManager.setEnabled("sticky-notes", true);
      trayClick("plugin:sticky-notes:pick");
      const note1 = await waitBubble("先做最重要", 4000);
      trayClick("plugin:sticky-notes:pick");
      const note2 = await waitBubble("喝口水", 4000);
      mark("example-notes", !!trayHas("plugin:sticky-notes:pick") && note1 && note2,
        `first=${note1} second=${note2}`);
      await pluginManager.setEnabled("sticky-notes", false);

      await installBundled("water-reminder");
      await pluginManager.setEnabled("water-reminder", true);
      trayClick("plugin:water-reminder:toggle");
      const waterOn = await waitBubble("45 分钟", 4000);
      const waterItem = getTrayMenu() && getTrayMenu().getMenuItemById("plugin:water-reminder:toggle");
      mark("example-water-reminder", waterOn && !!waterItem && waterItem.label.includes("开"),
        waterItem ? waterItem.label : "missing");
      await pluginManager.setEnabled("water-reminder", false);

      await installBundled("weather-greeter");
      await pluginManager.setEnabled("weather-greeter", true);
      trayClick("plugin:weather-greeter:weather");
      mark("example-weather", await waitBubble("小雨", 4000), "weather snapshot");
      await pluginManager.setEnabled("weather-greeter", false);

      await installBundled("event-ping");
      await installBundled("event-relay");
      await pluginManager.setEnabled("event-relay", true);
      await pluginManager.setEnabled("event-ping", true);
      trayClick("plugin:event-ping:ping");
      mark("example-event-relay", await waitBubble("收到 ping", 4000), "cross-plugin event");
      await pluginManager.setEnabled("event-ping", false);
      await pluginManager.setEnabled("event-relay", false);

      const taskEvents = [];
      const taskSub = kernel.events.on("task.created", (p) => taskEvents.push(p));
      await installBundled("task-demo");
      await pluginManager.setEnabled("task-demo", true);
      trayClick("plugin:task-demo:add");
      const taskBubble = await waitBubble("任务已创建", 4000);
      const createdTask = pluginManager.listTasks("task-demo").find((t) => t.status === "open");
      const completed = createdTask ? pluginManager.completeTask(createdTask.id) : false;
      mark("example-task",
        taskBubble && !!createdTask && completed &&
        pluginManager.listTasks("task-demo").some((t) => t.id === createdTask.id && t.status === "done") &&
        taskEvents.length > 0,
        createdTask ? createdTask.id : "missing");
      taskSub.dispose();
      await pluginManager.setEnabled("task-demo", false);

      fs.writeFileSync(path.join(pluginManager.root, "store.json"), "{broken");
      await pluginManager.reload();
      mark("plugin-store-corrupt",
        pluginManager.state().plugins.length === 0 && pluginManager.debug().enabled.length === 0,
        JSON.stringify(pluginManager.debug().enabled));
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] PLUGINS-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 3500);
}

// ---------- 开发模式门禁 ----------

module.exports = { runPluginsGate };
