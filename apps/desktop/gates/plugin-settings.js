// gates/plugin-settings.js — 插件设置门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runPluginSettingsGate() {
  const { app, os, kernel, pluginManager, packHost, assistant, settings, win, panelWin, wait, log, fs, path, screen, finishGate, argValue, currentViewportKind, PLUGIN_POLICY, rebuildTray, resizePet, recallPet, requestQuit, togglePetVisible, petVisible, showPetWindow, hidePetWindow, listExamples, findExample, showPluginCenter, showPanel, pushToPanel, pushToPet, toastUser, ackTask, startTaskDueWatch, augmentBrief, resetGateState, examplesRoot, builtinPluginsRoot, interactionWeather, applyPetPos, stopMonitorTimer, stopPointerTimer } = gateCtx();
  const getTrayMenu = () => gateCtx().trayMenu;
  const getTray = () => gateCtx().tray;
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] PLUGIN-SETTINGS ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const panelDbg = () => Promise.race([
    panelWin && !panelWin.isDestroyed()
      ? panelWin.webContents.executeJavaScript("window.PluginCenter ? window.PluginCenter.debug() : null", true).catch(() => null)
      : Promise.resolve(null),
    wait(1500).then(() => null),
  ]);
  const trayItem = () => getTrayMenu() && getTrayMenu().getMenuItemById("plugin:settings-demo:value");
  const waitFor = async (pred, timeout = 6000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const value = pred();
      if (value) return value;
      await wait(150);
    }
    return null;
  };
  const settingsFile = () => path.join(path.dirname(pluginManager.root), "plugin-settings.json");
  const saved = () => {
    try { return JSON.parse(fs.readFileSync(settingsFile(), "utf8")); } catch { return null; }
  };

  setTimeout(async () => {
    try {
      if (!pluginManager) throw new Error("pluginManager 未初始化");
      const ex = findExample("settings-demo");
      if (!ex) throw new Error("缺少随包示例 settings-demo");
      mark("example-bundled", listExamples().some((e) => e.id === "settings-demo"), "settings-demo");
      await pluginManager.install(ex.dir);
      const enabled = await pluginManager.setEnabled("settings-demo", true);
      const def = await waitFor(() => {
        const it = trayItem();
        return it && it.label.includes("间隔 30") && it.label.includes("阈值 50") ? it : null;
      });
      mark("settings-default", enabled.ok && !!def, def ? def.label : "missing");

      showPluginCenter();
      let pd = null;
      const tp = Date.now();
      while (Date.now() - tp < 8000) {
        pd = await panelDbg();
        if (pd && pd.ids.includes("settings-demo") && pd.visible) break;
        await wait(200);
      }
      mark("settings-panel", !!pd && pd.ids.includes("settings-demo"), pd ? pd.ids.join(",") : "missing");

      await panelWin.webContents.executeJavaScript(
        `(function(){const c=document.querySelector('[data-plugin-id="settings-demo"]');if(!c)return false;` +
        `const b=[...c.querySelectorAll('button')].find(x=>x.textContent==='设置');if(!b)return false;b.click();return true;})()`);
      await wait(250);
      const pdOpen = await panelDbg();
      mark("settings-ui", !!pdOpen && pdOpen.settingsFields >= 3, pdOpen ? `fields=${pdOpen.settingsFields}` : "missing");
      mark("settings-open", !!pdOpen && pdOpen.settingsOpen >= 1, pdOpen ? `open=${pdOpen.settingsOpen}` : "missing");

      const changed = await panelWin.webContents.executeJavaScript(
        `(function(){const el=document.querySelector('[data-plugin-id="settings-demo"] [data-setting-key="interval"] select');` +
        `if(!el)return false;el.value="10";el.dispatchEvent(new Event("change",{bubbles:true}));return true;})()`);
      const live = await waitFor(() => {
        const it = trayItem();
        return it && it.label.includes("间隔 10") ? it : null;
      });
      mark("settings-live", !!changed && !!live, live ? live.label : "missing");
      const listed = pluginManager.list().find((p) => p.id === "settings-demo");
      mark("settings-persist-value", !!listed && listed.values.interval === "10",
        listed ? JSON.stringify(listed.values) : "missing");

      await pluginManager.setEnabled("settings-demo", false);
      await pluginManager.setEnabled("settings-demo", true);
      const again = await waitFor(() => {
        const it = trayItem();
        return it && it.label.includes("间隔 10") ? it : null;
      });
      mark("settings-persist", !!again, again ? again.label : "missing");

      const clamp = await panelWin.webContents.executeJavaScript(
        `window.petAPI.pluginSetSetting("settings-demo", "threshold", 999)`);
      const clamped = await waitFor(() => {
        const it = trayItem();
        return it && it.label.includes("阈值 100") ? it : null;
      });
      mark("settings-invalid",
        clamp.ok && clamp.values.threshold === 100 && !!clamped,
        clamp.ok ? JSON.stringify(clamp.values) : clamp.error);
      const badKey = await panelWin.webContents.executeJavaScript(
        `window.petAPI.pluginSetSetting("settings-demo", "nope", 1)`);
      mark("settings-unknown-key", !badKey.ok && badKey.code === "E_PLUGIN_SETTINGS", badKey.error || "unexpected");

      await pluginManager.uninstall("settings-demo");
      const data = saved();
      mark("settings-uninstall",
        !data || !data.plugins || !Object.hasOwn(data.plugins, "settings-demo"),
        data ? JSON.stringify(Object.keys(data.plugins || {})) : "no-file");
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] PLUGIN-SETTINGS-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 3500);
}

// ---------- 包级互动规则门禁 ----------
// runInteractionsGate 已迁到 gates/interactions.js。

module.exports = { runPluginSettingsGate };
