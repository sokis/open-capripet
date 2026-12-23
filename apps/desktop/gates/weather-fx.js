// gates/weather-fx.js — 天气视觉门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runWeatherFxGate() {
  const { packHost, assistant, settings, win, wait, log, fs, path, finishGate, rebuildTray, publishWeather } = gateCtx();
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
    log(`[gate] WEATHER-FX ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitDebug = async (pred, timeout = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(100);
    }
    return null;
  };
  const pixels = () => win.webContents.executeJavaScript(
    "window.__petWeatherPixels ? window.__petWeatherPixels() : -1", true
  ).catch(() => -1);
  const levelCount = (level) => {
    const base = { light: 12, medium: 24, heavy: 36 }[level] || 12;
    const scale = Math.max(0.75, Math.min(2, win.getBounds().width / 128));
    return Math.min(48, Math.round(base * scale));
  };

  setTimeout(async () => {
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      await waitDebug((d) => !!d, 7000);
      const toggleItem = () => getTrayMenu() && getTrayMenu().getMenuItemById("plugin:weather-fx:toggle");
      const toggleClick = () => {
        const item = toggleItem();
        if (item && typeof item.click === "function") item.click(item);
        return !!item;
      };
      const t0 = Date.now();
      while (Date.now() - t0 < 6000 && !toggleItem()) await wait(150);
      mark("builtin-toggle-exists", !!toggleItem(), toggleItem() ? toggleItem().label : "missing");

      publishWeather(null);
      await wait(300);
      const s0 = await dbg();
      const p0 = await pixels();
      mark("no-weather", !!s0 && s0.weatherFx.kind === null && s0.weatherFx.count === 0 && p0 === 0,
        `kind=${s0 && s0.weatherFx.kind} count=${s0 && s0.weatherFx.count} px=${p0}`);

      publishWeather({ rain: true, rainProb: 20 });
      const s1 = await waitDebug((d) => d.weatherFx.kind === "rain" && d.weatherFx.count > 0);
      const f1 = s1 ? s1.weatherFx.frames : -1;
      await wait(600);
      const s1b = await dbg();
      const p1 = await pixels();
      const light = levelCount("light");
      mark("rain-light",
        !!s1 && s1.weatherFx.count === light && s1b.weatherFx.frames > f1 && p1 > 0,
        `count=${s1 && s1.weatherFx.count}/${light} frames=${f1}->${s1b.weatherFx.frames} px=${p1}`);

      publishWeather({ rain: true, rainProb: 90 });
      const s2 = await waitDebug((d) => d.weatherFx.intensity === "heavy" && d.weatherFx.count > 0);
      const heavy = levelCount("heavy");
      mark("rain-heavy", !!s2 && s2.weatherFx.count === heavy && heavy > light,
        `count=${s2 && s2.weatherFx.count}/${heavy}`);

      publishWeather({ snow: true, rainProb: 60 });
      const s3 = await waitDebug((d) => d.weatherFx.kind === "snow" && d.weatherFx.count > 0);
      const p3 = await pixels();
      const medium = levelCount("medium");
      mark("snow", !!s3 && s3.weatherFx.count === medium && p3 > 0,
        `kind=${s3 && s3.weatherFx.kind} count=${s3 && s3.weatherFx.count}/${medium} px=${p3}`);

      // 雷暴：真实雷暴码 → storm，必须有可取的闪电次数（不是只把雨画大一点）
      publishWeather({ storm: true, rain: true, rainProb: 90 });
      const sStorm = await waitDebug((d) => d.weatherFx.kind === "storm" && d.weatherFx.flashCount > 0, 9000);
      const pStorm = await pixels();
      mark("storm-lightning", !!sStorm && sStorm.weatherFx.flashCount > 0 && pStorm > 0,
        `kind=${sStorm && sStorm.weatherFx.kind} flashes=${sStorm && sStorm.weatherFx.flashCount} px=${pStorm}`);

      // 风：真实风速 ≥30km/h → wind，横向粒子必须真的画出来
      publishWeather({ wind: 55 });
      const sWind = await waitDebug((d) => d.weatherFx.kind === "wind" && d.weatherFx.count > 0);
      const pWind = await pixels();
      mark("wind", !!sWind && sWind.weatherFx.count > 0 && pWind > 0,
        `kind=${sWind && sWind.weatherFx.kind} count=${sWind && sWind.weatherFx.count} px=${pWind}`);

      // 重载后天气层必须自己回来：换包/换肤/启停资料片都会重载渲染器，
      // 而覆盖层去重缓存还在宿主手里——不补发的话雨会「消失」到天气类别变一次为止。
      // 这里只 publish 一次，然后直接重载渲染器，期间不再 publish。
      publishWeather({ rain: true, rainProb: 90 });
      const sR0 = await waitDebug((d) => d.weatherFx.kind === "rain" && d.weatherFx.count > 0);
      win.webContents.reload();
      await wait(1500);
      await waitDebug((d) => !!d, 8000);
      const sR1 = await waitDebug((d) => d.weatherFx.kind === "rain" && d.weatherFx.count > 0, 8000);
      const pR = await pixels();
      mark("weather-survives-reload",
        !!sR0 && !!sR1 && pR > 0,
        `before=${sR0 && sR0.weatherFx.count} after=${sR1 && sR1.weatherFx.count} px=${pR}`);

      // 真实开关：点内置插件的托盘项，不是直接改 settings。
      const clickedOff = toggleClick();
      await wait(400);
      const s4 = await dbg();
      const f4 = s4.weatherFx.frames;
      const p4 = await pixels();
      await wait(300);
      const s4b = await dbg();
      const p4b = await pixels();
      mark("toggle-off",
        clickedOff && s4.weatherFx.count === 0 && p4 === 0 && s4b.weatherFx.frames === f4 && p4b === 0,
        `clicked=${clickedOff} count=${s4.weatherFx.count} frames=${f4}->${s4b.weatherFx.frames} px=${p4}->${p4b}`);
      mark("toggle-label-off", !!toggleItem() && toggleItem().label.includes("关"),
        toggleItem() ? toggleItem().label : "missing");

      const clickedOn = toggleClick();
      await wait(300);
      publishWeather(null);
      await wait(400);
      const s5 = await dbg();
      const p5 = await pixels();
      mark("re-enable-no-weather",
        clickedOn && s5.weatherFx.kind === null && s5.weatherFx.count === 0 && p5 === 0,
        `clicked=${clickedOn} kind=${s5.weatherFx.kind} count=${s5.weatherFx.count} px=${p5}`);
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] WEATHER-FX-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 4500);
}

module.exports = { runWeatherFxGate };
