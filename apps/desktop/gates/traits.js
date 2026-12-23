// gates/traits.js — 特质门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runTraitsGate() {
  const { packHost, assistant, settings, screen, win, wait, log, fs, path, os, argValue, finishGate, getCfg } = gateCtx();
  if (packHost) packHost.stop();
  // 入睡测量必须不受真实系统忙碌与助理场景暗示干扰：夹具的 systemMonitor.enabled
  // 只影响包配置，渲染器的 sys:stats/助理仍会直接改状态。
  try { if (assistant) assistant.stop(); } catch { /* ignore */ }
  settings.monitor = false;
  settings.aware = false;
  gateCtx().stopMonitorTimer();
  gateCtx().stopPointerTimer();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] TRAITS ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true
    ).catch(() => null),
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
  // 冷启动时 __petDebug 可能已可读，但 tick 还没推进；必须等相位真实前进再测。
  const rendererAlive = async () => {
    const a = await dbg();
    if (!a || typeof a.phase !== "number") return false;
    await wait(300);
    const b = await dbg();
    return !!b && typeof b.phase === "number" && Math.abs(b.phase - a.phase) > 0.001;
  };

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

  const speedProbe = async () => {
    win.webContents.send("pet:cmd", { type: "moodRender", on: false });
    const to = await positionForRun();
    win.webContents.send("pet:cmd", { type: "roam", to, dist: 160 });
    let peak = 0;
    let last = null;
    let started = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 3000) {
      const d = await dbg();
      if (d) {
        last = d;
        // IPC 与 executeJavaScript 无顺序保证：先确认 roam 已让状态离开 idle，再采样。
        if (!started && (d.state === "walk" || (d.v || 0) > 0)) started = true;
        if (started) peak = Math.max(peak, d.peak || 0);
        if (started && d.state === "idle") break;
      }
      await wait(80);
    }
    const c = getCfg();
    return {
      peak,
      expected: c.animations.walk.moveSpeed * c.behaviors.roam.speedScale,
      scale: last && last.effective ? last.effective.roamSpeedScale : null,
    };
  };

  const sleepProbe = async () => {
    win.webContents.send("pet:cmd", { type: "state", state: "walk", freeze: true });
    await wait(120);
    win.webContents.send("pet:cmd", { type: "state", state: "idle" });
    const t0 = Date.now();
    while (Date.now() - t0 < 13000) {
      const d = await dbg();
      if (d && d.state === "sleep") {
        return typeof d.sleepAfterMs === "number" ? d.sleepAfterMs : null;
      }
      await wait(100);
    }
    return null;
  };

  setTimeout(async () => {
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      const fixture = argValue("--gate-traits-fixture=");
      if (!fixture) throw new Error("缺少 --gate-traits-fixture");
      const dirs = { low: path.join(fixture, "low"), high: path.join(fixture, "high") };

      const use = async (variant) => {
        const loaded = packHost.importFrom(dirs[variant]);
        const id = loaded.manifest.id;
        const sw = await packHost.switchTo({ pack: id, skin: null });
        const d = await waitDebug((x) => x.packId === id && x.assetSource === "pack");
        let alive = false;
        for (let i = 0; i < 10 && !alive; i++) alive = await rendererAlive();
        return { id, ok: !!sw.ok && !!d && alive, detail: `${JSON.stringify(sw)} alive=${alive}` };
      };

      const low = await use("low");
      mark("low-loaded", low.ok, `${low.id} ${low.detail}`);
      const lowSpeed = await speedProbe();
      mark("speed-low", within(lowSpeed.peak, lowSpeed.expected) &&
        Math.abs((lowSpeed.scale ?? -1) - 1.425) < 1e-9,
        `peak=${lowSpeed.peak.toFixed(1)} expected=${lowSpeed.expected.toFixed(1)} scale=${lowSpeed.scale}`);
      const lowSleep = await sleepProbe();
      mark("sleep-low", lowSleep !== null && lowSleep >= 8500, `${lowSleep}ms`);

      const high = await use("high");
      mark("high-loaded", high.ok, `${high.id} ${high.detail}`);
      const highSpeed = await speedProbe();
      mark("speed-high", within(highSpeed.peak, highSpeed.expected) &&
        Math.abs((highSpeed.scale ?? -1) - 2.375) < 1e-9,
        `peak=${highSpeed.peak.toFixed(1)} expected=${highSpeed.expected.toFixed(1)} scale=${highSpeed.scale}`);
      const highSleep = await sleepProbe();
      mark("sleep-high", highSleep !== null && highSleep <= 7500, `${highSleep}ms`);

      mark("speed-order", lowSpeed.peak > 0 && highSpeed.peak > lowSpeed.peak * 1.3,
        `low=${lowSpeed.peak.toFixed(1)} high=${highSpeed.peak.toFixed(1)}`);
      mark("sleep-order", lowSleep !== null && highSleep !== null && lowSleep - highSleep >= 1500,
        `low=${lowSleep}ms high=${highSleep}ms`);
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] TRAITS-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 4500);
}


module.exports = { runTraitsGate };
