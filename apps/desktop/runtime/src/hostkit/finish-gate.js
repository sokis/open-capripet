// core/finish-gate.js — 门禁统一收尾（从 main.js 迁出，行为不变）。
"use strict";

function createFinishApi(deps) {
  const { flushState, releaseGuard, fs, gateLog } = deps;


// 门禁统一收尾：停掉 pack 轮询、同步落盘、撤窗、释放实例锁、尽力清理临时 userData，再退出。
// 先撤窗再退：直接 app.exit 会让透明置顶窗口残留在 WindowServer 合成层里（SIGTERM 路径已有此教训）。
// 旧门禁仍直接 app.exit（保持既有行为不变）；Task 17/18 的新门禁走这里。
function finishGate(code = 0) {
  try {
    if (deps.emitEvent) {
      const flag = process.argv.find((a) => a.startsWith("--gate-")) || "--gate-unknown";
      deps.emitEvent("gate", "gate.result", { flag: flag.replace(/^--gate-/, "").slice(0, 40), pass: code === 0, ms: 0 });
    }
  } catch { /* 遥测失败不影响门禁结论 */ }
  // 门禁进程马上退出，不在这里 dispose QuickJS：连续门禁时原生 DisposeRuntime 偶发卡住，
  // 会出现「结论已 PASS 却超时未退出」。进程退出由内核回收；生产停用/卸载仍走 sandbox.dispose。
  const hadPanel = !!(deps.panelWin && !deps.panelWin.isDestroyed());
  try { if (deps.packHost) deps.packHost.stop(); } catch { /* ignore */ }
  try { flushState(); } catch { /* ignore */ }
  try { if (deps.win && !deps.win.isDestroyed()) deps.win.destroy(); } catch { /* ignore */ }
  try { if (deps.panelWin && !deps.panelWin.isDestroyed()) deps.panelWin.destroy(); } catch { /* ignore */ }
  try { releaseGuard(); } catch { /* ignore */ }
  // 尽力清理临时 userData（Chromium 退出阶段可能重建空目录）。
  if (deps.GATE_USER_DATA) {
    try { fs.rmSync(deps.GATE_USER_DATA, { recursive: true, force: true }); } catch { /* ignore */ }
    deps.GATE_USER_DATA = null;
  }
  // 超时/OOM 过的 QuickJS runtime 会让原生退出路径卡住；窗口已撤、状态已落盘，
  // 直接 SIGKILL 结束进程。没有毒化 runtime 时仍走正常 process.exit。
  if (deps.pluginManager && deps.pluginManager.poisonLeaks > 0) {
    gateLog(`[gate] hard exit after ${deps.pluginManager.poisonLeaks} poisoned sandbox(es)`);
    process.kill(process.pid, "SIGKILL");
    return;
  }
  // 面板窗口存在时，Electron 原生退出偶发卡在 process.exit（结论已 PASS 也不返回）。
  // 挂一个 1.5s 的看门狗硬杀；正常退出时看门狗醒来只看到进程已消失。
  if (hadPanel) {
    try {
      const { spawn } = require("child_process");
      const killer = spawn("/bin/sh", ["-c", `sleep 1.5; kill -9 ${process.pid} 2>/dev/null`], {
        detached: true,
        stdio: "ignore",
      });
      killer.unref();
    } catch { /* 看门狗失败不影响正常退出 */ }
  }
  process.exit(code);
}

  return { finishGate };
}

module.exports = { createFinishApi };
