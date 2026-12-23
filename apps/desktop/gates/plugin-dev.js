// gates/plugin-dev.js — 开发模式门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runPluginDevGate() {
  const { app, os, kernel, pluginManager, packHost, assistant, settings, win, panelWin, wait, log, fs, path, screen, finishGate, argValue, currentViewportKind, PLUGIN_POLICY, rebuildTray, resizePet, recallPet, requestQuit, togglePetVisible, petVisible, showPetWindow, hidePetWindow, listExamples, findExample, showPluginCenter, showPanel, pushToPanel, pushToPet, toastUser, ackTask, startTaskDueWatch, augmentBrief, resetGateState, examplesRoot, builtinPluginsRoot, interactionWeather, applyPetPos, stopMonitorTimer, stopPointerTimer } = gateCtx();
  const getTrayMenu = () => gateCtx().trayMenu;
  const getTray = () => gateCtx().tray;
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] PLUGIN-DEV ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const panelDbg = () => Promise.race([
    panelWin && !panelWin.isDestroyed()
      ? panelWin.webContents.executeJavaScript("window.PluginCenter ? window.PluginCenter.debug() : null", true).catch(() => null)
      : Promise.resolve(null),
    wait(1500).then(() => null),
  ]);
  const item = () => getTrayMenu() && getTrayMenu().getMenuItemById("plugin:dev-plugin:ping");
  const waitFor = async (pred, timeout = 7000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const value = pred();
      if (value) return value;
      await wait(200);
    }
    return null;
  };
  const waitBubble = async (text, timeout = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && typeof d.bubbleText === "string" && d.bubbleText.includes(text)) return true;
      await wait(150);
    }
    return false;
  };

  setTimeout(async () => {
    try {
      const devDir = argValue("--gate-plugin-dev=");
      if (!devDir) throw new Error("缺少 --gate-plugin-dev");
      const t0 = Date.now();
      let before = null;
      while (Date.now() - t0 < 15000) {
        before = await dbg();
        if (before && before.bootId) break;
        await wait(200);
      }
      if (!before || !before.bootId) throw new Error("renderer 未就绪");
      const boot0 = before.bootId;

      const loaded = await waitFor(() => item());
      mark("dev-loaded", !!loaded, loaded ? loaded.label : "missing");
      if (loaded) loaded.click(loaded);
      mark("dev-click", await waitBubble("dev-pong"), "bubble");

      // 面板卡片：真的打开「插件」页，看 DOM
      showPluginCenter();
      let pd = null;
      const tp = Date.now();
      while (Date.now() - tp < 15000) {
        pd = await panelDbg();
        // 列表可能先于「插件」页切换完成加载，等到卡片真的可见才算数。
        if (pd && pd.ids.includes("dev-plugin") && pd.visible) break;
        await wait(200);
      }
      mark("dev-panel-card",
        !!pd && pd.ids.includes("dev-plugin") && pd.visible,
        pd ? `${pd.ids.join(",")} visible=${pd.visible}` : "missing");
      // 内置与自己的插件必须分节：调试插件进「我的」，weather-fx 只在「内置」
      mark("dev-panel-separated",
        !!pd && pd.mineIds.includes("dev-plugin") &&
        pd.builtinIds.includes("weather-fx") && !pd.mineIds.includes("weather-fx"),
        pd ? `mine=${pd.mineIds.join(",")} builtin=${pd.builtinIds.join(",")}` : "missing");
      // 「怎么用」要看得见：已启用且有托盘项的插件必须给出一句用法
      mark("dev-panel-usage", !!pd && pd.usage >= 1,
        pd ? `usage=${pd.usage} desc=${pd.descriptions}` : "missing");
      // 按钮收敛：次级动作默认不露，点「更多」才出现
      mark("dev-panel-more-collapsed", !!pd && pd.more === 0, pd ? `more=${pd.more}` : "missing");
      await panelWin.webContents.executeJavaScript(
        `(function(){const c=document.querySelector('[data-plugin-id="dev-plugin"]');if(!c)return false;` +
        `const b=[...c.querySelectorAll('button')].find(x=>x.textContent==='更多');if(!b)return false;b.click();return true;})()`);
      await wait(250);
      const pdMore = await panelDbg();
      mark("dev-panel-more", !!pdMore && pdMore.more >= 1, pdMore ? `more=${pdMore.more}` : "missing");

      // 二级入口：开发/示例不占首页，点进去才展开能力与示例
      await panelWin.webContents.executeJavaScript(
        `(function(){const b=document.querySelector('[data-open-discover]');if(!b)return false;b.click();return true;})()`);
      await wait(300);
      const pdDiscover = await panelDbg();
      mark("dev-panel-discover", !!pdDiscover && pdDiscover.discover === true,
        pdDiscover ? `discover=${pdDiscover.discover}` : "missing");
      mark("dev-panel-catalog",
        !!pdDiscover && pdDiscover.catalog >= 5 && pdDiscover.examples >= 4,
        pdDiscover ? `capabilities=${pdDiscover.catalog} examples=${pdDiscover.examples}` : "missing");

      fs.writeFileSync(path.join(devDir, "main.js"), [
        'const item = ctx.tray.addItem({ id: "ping", label: "开发 ping 2",',
        '  onClick() { ctx.pet.bubble("dev-pong-2"); } });',
        'ctx.onDispose(function () { ctx.tray.removeItem(item.id); });',
        '',
      ].join("\n"));

      const reloaded = await waitFor(() => {
        const it = item();
        return it && it.label.includes("ping 2") ? it : null;
      }, 15000);
      mark("dev-hot-reload-label", !!reloaded, reloaded ? reloaded.label : "missing");
      if (reloaded) reloaded.click(reloaded);
      mark("dev-hot-reload", await waitBubble("dev-pong-2"), "bubble");

      // AI 收件箱：运行中投放目录 → 自动加载；改代码 → 热重载；删除 → 卸载。
      // 先写 .staging 再 rename，模拟 skill 的投放方式，避免加载到半成品。
      const inbox = path.join(app.getPath("userData"), "plugins-dev");
      const staging = path.join(inbox, ".staging-inbox-plugin");
      const inboxDir = path.join(inbox, "inbox-plugin");
      fs.rmSync(staging, { recursive: true, force: true });
      fs.rmSync(inboxDir, { recursive: true, force: true });
      fs.mkdirSync(staging, { recursive: true });
      fs.writeFileSync(path.join(staging, "plugin.json"), JSON.stringify({
        id: "inbox-plugin", name: "收件箱夹具", version: "1.0.0", apiVersion: 1,
        main: "main.js", capabilities: ["tray.contribution"],
        permissions: ["tray.contribution", "notify.bubble"],
      }));
      fs.writeFileSync(path.join(staging, "main.js"), [
        'const item = ctx.tray.addItem({ id: "ping", label: "收件箱 ping",',
        '  onClick() { ctx.pet.bubble("inbox-pong"); } });',
        'ctx.onDispose(function () { ctx.tray.removeItem(item.id); });',
        '',
      ].join("\n"));
      fs.renameSync(staging, inboxDir);
      const inboxItem = () => getTrayMenu() && getTrayMenu().getMenuItemById("plugin:inbox-plugin:ping");
      const inboxLoaded = await waitFor(() => inboxItem(), 15000);
      mark("dev-inbox-load", !!inboxLoaded, inboxLoaded ? inboxLoaded.label : "missing");
      if (inboxLoaded) inboxLoaded.click(inboxLoaded);
      mark("dev-inbox-click", await waitBubble("inbox-pong"), "bubble");
      fs.writeFileSync(path.join(inboxDir, "main.js"), [
        'const item = ctx.tray.addItem({ id: "ping", label: "收件箱 ping 2",',
        '  onClick() { ctx.pet.bubble("inbox-pong-2"); } });',
        'ctx.onDispose(function () { ctx.tray.removeItem(item.id); });',
        '',
      ].join("\n"));
      const inboxReloaded = await waitFor(() => {
        const it = inboxItem();
        return it && it.label.includes("ping 2") ? it : null;
      }, 15000);
      mark("dev-inbox-reload", !!inboxReloaded, inboxReloaded ? inboxReloaded.label : "missing");
      fs.rmSync(inboxDir, { recursive: true, force: true });
      mark("dev-inbox-remove", await waitFor(() => !inboxItem(), 15000), "getTray() item removed");
      mark("dev-inbox-no-store",
        pluginManager.state().plugins.every((p) => p.id !== "inbox-plugin"),
        JSON.stringify(pluginManager.state()));
      const pdAi = await panelDbg();
      mark("dev-panel-ai", !!pdAi && pdAi.discover && pdAi.ai === 1,
        pdAi ? `discover=${pdAi.discover} ai=${pdAi.ai}` : "missing");

      pluginManager.addHostTask("gate", { title: "门禁任务", dueMin: 5 });
      let pdTasks = null;
      const tt = Date.now();
      while (Date.now() - tt < 5000) {
        const cur = await panelDbg();
        if (cur && cur.tasks >= 1) { pdTasks = cur; break; }
        await wait(200);
      }
      mark("dev-panel-tasks", !!pdTasks, pdTasks ? `tasks=${pdTasks.tasks}` : "missing");

      mark("dev-no-store", pluginManager.state().plugins.length === 0,
        JSON.stringify(pluginManager.state()));
      const after = await dbg();
      mark("dev-boot", !!after && after.bootId === boot0, after ? String(after.bootId) : "missing");
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] PLUGIN-DEV-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 3500);
}

// ---------- 插件设置门禁 ----------

module.exports = { runPluginDevGate };
