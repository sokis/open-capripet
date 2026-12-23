// core/monitor.js — 系统状态采样与全局光标感知（从 main.js 迁出，行为不变）。
"use strict";

function createMonitorApi(deps) {
  const { collectStats, gateLog, monCfg, screen, getCfg } = deps;


// ---------- 系统状态采样 ----------
// cpuPct / collectStats 已迁到 sys.js。

function startMonitor() {
  clearInterval(deps.monitorTimer);
  deps.monitorTimer = setInterval(() => {
    if (!deps.win || deps.win.isDestroyed() || !deps.settings.monitor) return;
    deps.lastStats = collectStats(deps.settings.busyCpuPct);
    deps.win.webContents.send("sys:stats", deps.lastStats);
    if (deps.assistant) deps.assistant.setSysStats(deps.lastStats);   // CPU 持续忙 → 情绪/休息提醒输入
    // 托盘里直接显示实时数值，不必打开 HUD 也能看
    if (deps.sysInfoItem) {
      const m = deps.lastStats.mem == null ? "--" : deps.lastStats.mem + "%";
      const d = deps.lastStats.disk == null ? "--" : deps.lastStats.disk + "%";
      deps.sysInfoItem.label = `CPU ${deps.lastStats.cpu}% · 内存 ${m} · 磁盘 ${d}`;
      if (deps.tray && deps.trayMenu) deps.tray.setContextMenu(deps.trayMenu);
    }
    if (!deps.monitorLogged) {
      deps.monitorLogged = true;
      gateLog(`[gate] SYS ${JSON.stringify(deps.lastStats)}`);
    }
  }, monCfg().intervalMs || 2000);
}

// ---------- 全局光标感知 ----------
// 只在坐标变化时推 IPC（20Hz 上限），静止时不产生任何消息，
// 渲染端据此自行判断「你很久没动了」，进而主动探头张望。
function startPointerWatch() {
  const AW = (getCfg().behaviors && getCfg().behaviors.aware) || {};
  clearInterval(deps.pointerTimer);
  deps.pointerTimer = setInterval(() => {
    if (!deps.win || deps.win.isDestroyed() || !deps.settings.aware || !deps.win.isVisible()) return;
    try {
      const p = screen.getCursorScreenPoint();
      if (deps.lastPointer && p.x === deps.lastPointer.x && p.y === deps.lastPointer.y) return;
      deps.lastPointer = p;
      deps.win.webContents.send("pointer:global", { x: p.x, y: p.y });
    } catch { /* 无辅助功能权限时静默降级，不影响桌宠主体 */ }
  }, AW.sampleMs || 50);
  gateLog(`[gate] AWARENESS ${deps.settings.aware ? "ON" : "OFF"} sample=${AW.sampleMs || 50}ms`);
}

  return { startMonitor, startPointerWatch };
}

module.exports = { createMonitorApi };
