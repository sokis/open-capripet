// gates/settings.js — 设置完整性门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runSettingsGate() {
  const { log: _log } = gateCtx();
  const getIgnoreMouse = () => gateCtx().lastIgnoreMouseEvents;
  const getTrayMenu = () => gateCtx().trayMenu;
  const getTray = () => gateCtx().tray;
  const checks = {};
  const mark = (name, ok, detail) => {
    checks[name] = !!ok;
    _log(`[gate] SETTINGS ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  setTimeout(async () => {
    const { win, fs, wait, settings,
      statePath, loadState, flushState, saveState, discardPending, pushSettings } = gateCtx();
    // 门禁跑在真实 userData 上：先备份磁盘与内存，结束前无条件恢复，绝不污染正式实例设置
    let backup = null;
    try { backup = fs.readFileSync(statePath(), "utf8"); } catch { backup = null; }
    const snapshot = JSON.parse(JSON.stringify(settings));
    const find = (label) => {
      let hit = null;
      const scan = (m) => m.items.forEach((it) => {
        if (it.label && it.label.includes(label)) hit = it;
        if (it.submenu) scan(it.submenu);
      });
      if (getTrayMenu()) scan(getTrayMenu());
      return hit;
    };
    // Electron 的 MenuItem.click 是包装函数：直接调用就按真实点击语义自动翻转 checked。
    // 千万别手动改 item.checked —— 会连翻两次，等于没点（v31 调试实测）。
    const clickToggle = async (label) => {
      const it = find(label);
      if (!it) return null;
      _log(`[gate] SETTINGS click "${label}" checkedBefore=${it.checked}`);
      it.click(it);
      await wait(300);
      return it;
    };
    const dbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null");
    try {
      // 1) 持久化：先清干净 pending，保证读到的磁盘是稳定基线
      flushState();
      const baseTech = (loadState().settings || {}).tech;
      const target = !baseTech;
      settings.tech = target;
      saveState({ settings: { ...settings } });
      const diskBefore = loadState();     // 同步读，500ms debounce 还没到
      mark("debounce-not-flushed", (diskBefore.settings || {}).tech !== target,
        `disk=${(diskBefore.settings || {}).tech} expect!=${target}`);
      flushState();                       // 模拟退出前的同步落盘
      const diskAfter = loadState();
      mark("flush-on-quit", (diskAfter.settings || {}).tech === target,
        `disk=${(diskAfter.settings || {}).tech} expect=${target}`);

      // 2) 两个 patch 连写不互相覆盖（原来 onboarded 会被 settings 吃掉，引导重复播放）
      saveState({ onboarded: true });
      saveState({ settings: { ...settings } });
      flushState();
      const diskMerge = loadState();
      mark("patch-merge",
        diskMerge.onboarded === true && (diskMerge.settings || {}).tech === target,
        `onboarded=${diskMerge.onboarded} tech=${(diskMerge.settings || {}).tech}`);

      // 3) 鼠标穿透：点两次，主进程 / 渲染端 / 窗口 API 三处真值必须同向
      const ct = find("鼠标穿透");
      mark("getTray()-has-clickthrough", !!ct, ct ? "菜单项存在" : "菜单项缺失");
      if (ct) {
        // 每次点击都要真的翻转，且主进程 / 渲染端 / 窗口 API 三处同向
        for (let i = 0; i < 2; i++) {
          const before = settings.clickThrough;
          const it = await clickToggle("鼠标穿透");
          const after = settings.clickThrough;
          const d = await dbg();
          const rs = d && d.settings && d.settings.clickThroughOn;
          mark(`clickthrough-toggle-${i}`,
            !!it && before !== after && rs === after,
            `main ${before}->${after} renderer=${rs}`);
          mark(`clickthrough-window-${i}`,
            getIgnoreMouse() === !!after,
            `setIgnoreMouseEvents=${getIgnoreMouse()} want=${!!after}`);
        }
      }

      // 4) quiet / hud 也要运行时跟随，不能只有重启才生效
      const qBefore = settings.quiet;
      const qt = await clickToggle("安静模式");
      const dq = await dbg();
      mark("quiet-runtime",
        !!qt && settings.quiet === !qBefore && !!dq && dq.settings.quiet === settings.quiet,
        `main ${qBefore}->${settings.quiet} renderer=${dq && dq.settings.quiet}`);
      await clickToggle("安静模式");
      const hBefore = settings.hud;
      const ht = await clickToggle("显示状态数值");
      const dh = await dbg();
      mark("hud-runtime",
        !!ht && settings.hud === !hBefore && !!dh && dh.settings.hud === settings.hud,
        `main ${hBefore}->${settings.hud} renderer=${dh && dh.settings.hud}`);
      await clickToggle("显示状态数值");
    } catch (e) {
      mark("gate-exception", false, e.message);
    } finally {
      // 清掉 pending，避免 500ms timer / before-quit 再写一次把备份覆盖掉
      discardPending();
      Object.keys(snapshot).forEach((k) => { settings[k] = snapshot[k]; });
      try {
        if (backup === null) { try { fs.unlinkSync(statePath()); } catch { /* 本来就没有 */ } }
        else fs.writeFileSync(statePath(), backup, "utf8");
      } catch (e) { _log(`[gate] SETTINGS restore FAIL ${e.message}`); }
      pushSettings();
      const names = Object.keys(checks);
      const all = names.length >= 8 && names.every((k) => checks[k]);
      _log(`[gate] SETTINGS-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    }
  }, 3200);
}

module.exports = { runSettingsGate };
