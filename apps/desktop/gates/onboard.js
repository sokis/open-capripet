// gates/onboard.js — 可发现性门禁：首次引导（步数 / 真跑 / 可跳过 / 只写一次）+ 应用内功能地图。
//
// 测的是「新用户真的能看到并跳转」：引导台词来自真实 bubbleText，地图数据来自面板里的
// 同一份 feature-map.js，跳转走真实 click 后读面板 activeView——不是读常量数组自证。
"use strict";
const { gateCtx } = require("./context.js");

function runOnboardGate() {
  const checks = {};
  const mark = (name, ok, detail) => {
    checks[name] = !!ok;
    gateCtx().log(`[gate] ONBOARD ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };

  setTimeout(async () => {
    const { win, panelWin, showPanel, wait, log, finishGate, ipcMain } = gateCtx();
    const run = (js) => Promise.resolve().then(() => win.webContents.executeJavaScript(js));
    const runPanel = (js) => Promise.resolve().then(() => panelWin.webContents.executeJavaScript(js));
    const dbg = () => run("window.__petDebug ? window.__petDebug() : null").catch(() => null);
    const panelView = () => runPanel("window.__assistantDebug ? window.__assistantDebug().view : ''").catch(() => "");
    const waitReady = async (timeout = 8000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const ok = await run("!!(window.PetRuntime && window.PetRuntime.runOnboarding && window.__petDebug)").catch(() => false);
        if (ok) return true;
        await wait(100);
      }
      return false;
    };

    try {
      if (!(await waitReady())) throw new Error("渲染器未就绪");

      // 1) 步骤表：≥6 步，且第 4 步是「真开一次星环」而不是又一句台词。
      const steps = await run("window.__petDebug.onboardSteps || null");
      mark("onboard-steps",
        Array.isArray(steps) && steps.length >= 6 && steps.some((s) => s && s.ring === true),
        `n=${Array.isArray(steps) ? steps.length : "-"}`);

      // 2) 真跑一遍（不 await：先收前两句真实台词），台词必须从第一步开始递进出现。
      const firstRun = run("window.PetRuntime.runOnboarding()");
      const seen = [];
      for (let i = 0; i < 40 && seen.length < 2; i++) {
        await wait(150);
        const d = await dbg();
        const t = d && d.bubbleText;
        if (t && t.length >= 4 && !seen.some((s) => t.startsWith(s) || s.startsWith(t))) seen.push(t);
      }
      mark("onboard-runs", seen.length >= 2, seen.slice(0, 2).map((s) => s.slice(0, 10)).join(" / "));

      // 3) 跳过：点屏幕任意处的入口（skipOnboarding 是同一个开关）必须立刻收口并只写一次 onboarded。
      let markCount = 0, firstMarkAt = 0;
      const originalMarkListeners = ipcMain.listeners("app:onboarded");
      ipcMain.removeAllListeners("app:onboarded");
      ipcMain.on("app:onboarded", (event, ...args) => {
        markCount += 1; if (!firstMarkAt) firstMarkAt = Date.now() - t0;
        for (const listener of originalMarkListeners) listener.call(ipcMain, event, ...args);
      });
      const t0 = Date.now();
      const skipRunning = await run("window.PetRuntime.skipOnboarding()");
      let onboarded = false;
      for (let i = 0; i < 30 && !onboarded; i++) {
        await wait(150);
        onboarded = await run("window.petAPI.getOnboarded()").catch(() => false);
      }
      const took = Date.now() - t0;
      mark("onboard-skip", onboarded && skipRunning === true && took < 1500, `onboarded=${onboarded} running=${skipRunning} took=${took}ms firstMarkAt=${firstMarkAt}ms`);

      // 4) 第一次运行必须已经自行结束（不会在跳过之后继续排队说台词）。
      const settled = await Promise.race([
        firstRun.then(() => true).catch(() => false),
        new Promise((res) => setTimeout(() => res(false), 3000)),
      ]);
      mark("onboard-settles", settled === true, `settled=${settled}`);
      ipcMain.removeAllListeners("app:onboarded");
      for (const listener of originalMarkListeners) ipcMain.on("app:onboarded", listener);
      mark("onboard-write-once", markCount === 1, `writes=${markCount}`);

      // 5) 功能地图：同一份数据源、条目合法、真的渲染进面板。
      if (!panelWin || panelWin.isDestroyed()) throw new Error("面板窗口未就绪");
      showPanel();
      let map = null;
      for (let i = 0; i < 40 && !map; i++) {
        await wait(150);
        map = await runPanel("window.PanelFeatureMap ? window.PanelFeatureMap.debug() : null").catch(() => null);
      }
      const uniqueIds = map && new Set(map.ids).size === map.count;
      mark("map-data", !!(map && map.count >= 25 && map.groups >= 5 && uniqueIds),
        map ? `count=${map.count} groups=${map.groups} unique=${uniqueIds}` : "missing");
      const badTargets = map ? map.jumps.filter((j) => j.to && !map.allowed.includes(j.to)) : [];
      mark("map-targets", !!map && badTargets.length === 0,
        badTargets.map((j) => `${j.id}→${j.to}`).join(",") || "-");
      await runPanel(`(() => { const t = document.querySelector('.tab[data-view="settings"]'); if (t) t.click(); return true; })()`);
      await wait(200);
      const rows = await runPanel("document.querySelectorAll('#feature-map [data-map-id]').length").catch(() => 0);
      mark("map-rendered", rows >= 25, `rows=${rows}`);

      // 6) 真点一次跳转：插件页 + 待办页各一次，证明不是只对一个目标生效。
      await runPanel(`(() => { const b = document.querySelector('[data-map-jump="plugins"]'); if (b) b.click(); return !!b; })()`);
      let jumped = "";
      for (let i = 0; i < 20; i++) {
        await wait(120);
        jumped = await panelView();
        if (jumped === "plugins") break;
      }
      mark("map-jump", jumped === "plugins", `view=${jumped}`);
      await runPanel(`(() => { const t = document.querySelector('.tab[data-view="settings"]'); if (t) t.click(); return true; })()`);
      await wait(150);
      await runPanel(`(() => { const b = document.querySelector('[data-map-jump="todo"]'); if (b) b.click(); return !!b; })()`);
      let jumpedTodo = "";
      for (let i = 0; i < 20; i++) {
        await wait(120);
        jumpedTodo = await panelView();
        if (jumpedTodo === "todo") break;
      }
      mark("map-jump-todo", jumpedTodo === "todo", `view=${jumpedTodo}`);
      // 地图在「设置 › 发现」里点「设置」目标时必须真的回到通用设置，不能因为已在 settings
      // 组里就停在发现子页（与 advanced 隐藏页同类的导航静默失败）。
      await runPanel(`(() => { const t = document.querySelector('.tab[data-view="settings"]'); if (t) t.click(); return true; })()`);
      await wait(150);
      await runPanel(`(() => { const t = document.querySelector('.subtab[data-sub="map"]'); if (t) t.click(); return true; })()`);
      await wait(150);
      await runPanel(`(() => { const b = document.querySelector('#feature-map [data-map-id="identity"] [data-map-jump="settings"]'); if (b) b.click(); return !!b; })()`);
      let jumpedSettings = "";
      for (let i = 0; i < 20; i++) {
        await wait(120);
        jumpedSettings = await panelView();
        if (jumpedSettings === "settings") break;
      }
      mark("map-jump-settings", jumpedSettings === "settings", `view=${jumpedSettings}`);

      const required = [
        "onboard-steps", "onboard-runs", "onboard-skip", "onboard-settles", "onboard-write-once",
        "map-data", "map-targets", "map-rendered", "map-jump", "map-jump-todo", "map-jump-settings",
      ];
      const failed = required.filter((k) => !checks[k]);
      log(`[gate] ONBOARD-GATE ${failed.length ? "FAIL" : "PASS"} ${failed.length ? failed.join(",") : "all"}`);
      // 主动收尾：不调它就只能等 auto-exit 预算（单跑 ~60s），gate:all 里会白白拖时间。
      finishGate(failed.length ? 1 : 0);
    } catch (err) {
      log(`[gate] ONBOARD-GATE FAIL ${err && err.message ? err.message : err}`);
      finishGate(1);
    }
  }, 900);
}

module.exports = { runOnboardGate };
