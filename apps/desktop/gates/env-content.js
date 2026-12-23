// gates/env-content.js — 情境内容门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runEnvContentGate() {
  const { packHost, assistant, settings, panelWin, screen, win, wait, log, fs, path, finishGate, rebuildTray, publishWeather, getCfg, toastUser, showPanel } = gateCtx();
  const getTrayMenu = () => gateCtx().trayMenu;
  const getTray = () => gateCtx().tray;
  if (packHost) packHost.stop();
  try { if (assistant) assistant.stop(); } catch { /* 助理未启动 */ }
  settings.monitor = false;
  settings.aware = false;
  gateCtx().stopMonitorTimer();
  gateCtx().stopPointerTimer();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] ENV-CONTENT ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitDebug = async (pred, timeout = 7000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(100);
    }
    return null;
  };
  const within = (actual, expected) =>
    expected > 0 && Math.abs(actual - expected) / expected <= 0.10;
  const positionForRun = async () => {
    const b = win.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    let to = (b.x + b.width / 2 < wa.x + wa.width / 2) ? 1 : -1;
    const room = to > 0 ? wa.x + wa.width - (b.x + b.width) : b.x - wa.x;
    if (room < 100) {
      win.setPosition(Math.round(wa.x + (wa.width - b.width) / 2), b.y);
      win.webContents.send("pet:cmd", { type: "sync" });
      await wait(400);
      return 1;
    }
    return to;
  };
  const probePeak = async () => {
    win.webContents.send("pet:cmd", { type: "moodRender", on: false });
    const to = await positionForRun();
    win.webContents.send("pet:cmd", { type: "roam", to, dist: 160 });
    let peak = 0;
    let started = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 3000) {
      const d = await dbg();
      if (d) {
        if (!started && (d.state === "walk" || (d.v || 0) > 0)) started = true;
        if (started) peak = Math.max(peak, d.peak || 0);
        if (started && d.state === "idle") break;
      }
      await wait(80);
    }
    return peak;
  };
  // 假时钟必须单调递增且晚于真实时间：否则退出迟滞的 now - since 会变成负数，永远不释放。
  const gateBase = Date.parse("2030-01-01T12:00:00");
  const setCtx = async (offsetMs, scene, weather) => {
    packHost.setGateContext({ now: new Date(gateBase + offsetMs), scene, weather });
    await packHost.tick();
    await wait(200);
  };
  const HOUR = 3600 * 1000;

  setTimeout(async () => {
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      await waitDebug((d) => !!d, 7000);

      const info0 = packHost.info();
      const ids = info0.envs.map((e) => e.id).sort();
      mark("loaded-envs", ids.join(",") === "late-night,rainy-day,work-focus", ids.join(","));

      await setCtx(0, "rest", []);
      const infoDay = packHost.info();
      const cfgDay = getCfg();
      mark("baseline-no-hit", infoDay.activeEnvIds.length === 0, infoDay.activeEnvIds.join(","));
      mark("baseline-values",
        Math.abs(cfgDay.behaviors.roam.speedScale - 1.9) < 1e-9 &&
        cfgDay.behaviors.idleTimeoutSec === 180 && cfgDay.behaviors.idleBubbleSec === 12,
        `speed=${cfgDay.behaviors.roam.speedScale} sleep=${cfgDay.behaviors.idleTimeoutSec} bubble=${cfgDay.behaviors.idleBubbleSec}`);
      const dayPeak = await probePeak();
      mark("baseline-speed", dayPeak > 0, `peak=${dayPeak.toFixed(1)}`);

      await packHost.setDisabledEnvs(["work-focus"]);
      await setCtx(0, "work", []);
      const infoOff = packHost.info();
      rebuildTray();
      const offItem = getTrayMenu() && getTrayMenu().items.find((i) => i.id === "env-state");
      mark("disable-work",
        !infoOff.activeEnvIds.includes("work-focus") && !!offItem && !offItem.label.includes("专注"),
        `active=${infoOff.activeEnvIds.join(",")} getTray()=${offItem ? offItem.label : "missing"}`);
      await packHost.setDisabledEnvs([]);

      await setCtx(0, "work", []);
      const infoW = packHost.info();
      const cfgW = getCfg();
      mark("work-active", infoW.activeEnvIds.includes("work-focus"), infoW.activeEnvIds.join(","));
      mark("work-quiet", cfgW.bubble.enabled === false && cfgW.behaviors.micro.enabled === false,
        `bubble=${cfgW.bubble.enabled} micro=${cfgW.behaviors.micro.enabled}`);
      // 专注情境只该压住闲聊：提醒/插件动作这类明确反馈必须穿透气泡开关
      toastUser("门禁：专注仍能冒泡", "curious");
      const forcedBubble = await waitDebug(
        (d) => (d.bubbleText || "").includes("专注仍能冒泡"), 3000);
      mark("work-bubble-force", !!forcedBubble, forcedBubble ? forcedBubble.bubbleText : "missing");
      const workPeak = await probePeak();
      mark("work-speed", within(workPeak, dayPeak * 0.6),
        `peak=${workPeak.toFixed(1)} base=${dayPeak.toFixed(1)}`);

      // 面板必须能解释「为什么小羯不说话」，不能只让用户猜
      showPanel();
      await wait(500);
      const hintText = await panelWin.webContents.executeJavaScript(
        "document.querySelector('#hint-text') ? document.querySelector('#hint-text').textContent : ''"
      ).catch(() => "");
      mark("work-bubble-hint", /暂停了闲聊气泡/.test(hintText), hintText.slice(0, 80));
      if (panelWin && !panelWin.isDestroyed()) panelWin.hide();

      await setCtx(14 * HOUR, "work", []);
      const infoNW = packHost.info();
      const cfgNW = getCfg();
      mark("night-active",
        infoNW.activeEnvIds.includes("late-night") && infoNW.activeEnvIds.includes("work-focus"),
        infoNW.activeEnvIds.join(","));
      // 优先级：专注的 ×0.6 胜出，不能被深夜 ×0.8 连乘
      mark("priority-no-compound", within(cfgNW.behaviors.roam.speedScale, 1.9 * 0.6),
        `speed=${cfgNW.behaviors.roam.speedScale.toFixed(3)}`);
      mark("night-values",
        Math.abs(cfgNW.behaviors.idleTimeoutSec - 117) < 1e-6 && within(cfgNW.behaviors.idleBubbleSec, 24),
        `sleep=${cfgNW.behaviors.idleTimeoutSec} bubble=${cfgNW.behaviors.idleBubbleSec}`);

      // 时间前进 10 小时，专注/深夜的退出迟滞自然过期
      await setCtx(24 * HOUR, "rest", ["rain"]);
      const infoR = packHost.info();
      const cfgR = getCfg();
      mark("rain-active",
        infoR.activeEnvIds.includes("rainy-day") &&
        !infoR.activeEnvIds.includes("work-focus") && !infoR.activeEnvIds.includes("late-night"),
        infoR.activeEnvIds.join(","));
      mark("rain-values",
        within(cfgR.behaviors.roam.speedScale, 1.9 * 0.85) && within(cfgR.behaviors.idleBubbleSec, 18),
        `speed=${cfgR.behaviors.roam.speedScale.toFixed(3)} bubble=${cfgR.behaviors.idleBubbleSec}`);
      const rainPeak = await probePeak();
      mark("rain-speed", within(rainPeak, dayPeak * 0.85),
        `peak=${rainPeak.toFixed(1)} base=${dayPeak.toFixed(1)}`);

      rebuildTray();
      const item = getTrayMenu() && getTrayMenu().items.find((i) => i.id === "env-state");
      mark("getTray()-explain", !!item && item.label.includes("雨天"), item ? item.label : "missing");
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] ENV-CONTENT-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 4500);
}


module.exports = { runEnvContentGate };
