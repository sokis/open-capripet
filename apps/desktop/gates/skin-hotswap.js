// gates/skin-hotswap.js — 热换肤门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runSkinHotswapGate() {
  const { kernel, pluginManager, packHost, assistant, settings, win, wait, log, fs, path, screen, finishGate, argValue, currentViewportKind, stopMonitorTimer, stopPointerTimer } = gateCtx();
  if (packHost) packHost.stop();
  try { if (assistant) assistant.stop(); } catch { /* 助理未启动 */ }
  settings.monitor = false;
  settings.aware = false;
  stopMonitorTimer();
  stopPointerTimer();
  const { createHash } = require("node:crypto");
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] SKIN-HOTSWAP ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitDebug = async (pred, timeout = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(100);
    }
    return null;
  };
  const hashCapture = async () => {
    const img = await win.capturePage();
    return createHash("sha256").update(img.toPNG()).digest("hex");
  };
  const waitBubble = (text) => waitDebug(
    (d) => typeof d.bubbleText === "string" && d.bubbleText.includes(text), 8000);
  // 默认不自主闲聊（S1）；验皮肤台词热换时显式打开 idleChat。
  const enableIdleChat = () => win.webContents.executeJavaScript(
    "if (window.PetRuntime && window.PetRuntime.config && window.PetRuntime.config.behaviors) window.PetRuntime.config.behaviors.idleChat = true; true",
  ).catch(() => null);

  setTimeout(async () => {
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      const fixture = argValue("--gate-persona-fixture=");
      if (!fixture) throw new Error("缺少 --gate-persona-fixture");

      const loaded = packHost.importFrom(fixture);
      await packHost.switchTo({ pack: loaded.manifest.id, skin: null });
      const d0 = await waitDebug((d) => d.packId === "persona-pack" && d.frameCounts.idle === 2);
      mark("baseline", !!d0, d0 ? `boot=${String(d0.bootId).slice(0, 8)} idle=${d0.frameCounts.idle}` : "timeout");
      const boot0 = d0 && d0.bootId;
      await wait(250);
      const hashBefore = await hashCapture();

      const alt = await packHost.switchTo({ pack: "persona-pack", skin: "alt" });
      await enableIdleChat();
      const d1 = await waitDebug((d) => d.skinId === "alt" && d.frameCounts.idle === 3);
      await wait(250);
      const hashAfter = await hashCapture();
      mark("hotswap-no-reload", !!alt.ok && !!d1 && d1.bootId === boot0,
        `boot=${d1 ? String(d1.bootId).slice(0, 8) : "-"} expected=${String(boot0).slice(0, 8)}`);
      mark("frames-changed", !!d1 && d0.frameCounts.idle === 2 && d1.frameCounts.idle === 3,
        `idle ${d0 ? d0.frameCounts.idle : "-"}→${d1 ? d1.frameCounts.idle : "-"}`);
      mark("hotswap-count", !!d1 && d1.kernel.hotswap.count >= 1,
        d1 ? String(d1.kernel.hotswap.count) : "-");
      const skinBubble = await waitBubble("换了皮肤的");
      mark("skin-lines-hot", !!skinBubble, skinBubble ? skinBubble.bubbleText : "timeout");
      mark("pixels-changed", hashBefore !== hashAfter, `${hashBefore.slice(0, 8)}→${hashAfter.slice(0, 8)}`);

      await packHost.switchTo({ pack: "persona-pack", skin: null });
      const d2 = await waitDebug((d) => d.skinId === null && d.frameCounts.idle === 2);
      mark("hotswap-back", !!d2 && d2.bootId === boot0 && d2.kernel.hotswap.count >= 2,
        d2 ? `boot=${String(d2.bootId).slice(0, 8)} count=${d2.kernel.hotswap.count}` : "timeout");

      // 强制热换失败 → 必须自动回退整窗重载（bootId 变化）
      packHost.forceHotswapFail = true;
      const forced = await packHost.switchTo({ pack: "persona-pack", skin: "alt" });
      packHost.forceHotswapFail = false;
      const d3 = await waitDebug((d) => d.skinId === "alt" && d.frameCounts.idle === 3, 12000);
      mark("fallback-reload", !!forced.ok && !!d3 && d3.bootId !== boot0,
        d3 ? `boot=${String(d3.bootId).slice(0, 8)}` : "timeout");
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] SKIN-HOTSWAP-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 4500);
}

// 只为取证：把真实菜单弹出来停 6 秒，供外部 screencapture 抓取。
// 菜单内容无法在窗口内自绘，只有真的弹一次才能证明「用户看到的就是这些」。
function runTrayMenuShot() {
  setTimeout(() => {
    const { tray, log } = gateCtx();
    if (!tray) { log("[gate] TRAYMENU FAIL 无托盘"); return; }
    log("[gate] TRAYMENU popup");
    tray.popUpContextMenu();
  }, 4200);
}


module.exports = { runSkinHotswapGate, runTrayMenuShot };
