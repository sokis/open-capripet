// gates/swim.js — 泳姿/脉冲门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runSwimGate() {
  setTimeout(async () => {
    const { win, screen, wait, log, getCfg } = gateCtx();
    if (!win || win.isDestroyed()) return;
    const send = (c) => win.webContents.send("pet:cmd", c);
    const dbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true
    ).catch(() => null);
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] SWIM ${name} ${ok ? "PASS" : "FAIL"} ${detail}`);
    };
    const cfg = getCfg();
    const stride = cfg.animations.walk.swim.stridePx;
    const strokes = cfg.animations.walk.swim.strokesPerLoop;

    const b = win.getBounds();
    const work = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
    const dir = b.x < work.x + work.width / 2 ? 1 : -1;

    send({ type: "roam", to: dir, dist: 320 });
    const s = [];
    for (let i = 0; i < 40; i++) {
      const d = await dbg();
      const w = win.getBounds();
      if (d) s.push({ ...d, x: w.x, y: w.y });
      await wait(50);
    }
    if (s.length < 10) { log("[gate] SWIM-GATE FAIL 采样不足"); return; }
    const f = s[0], l = s[s.length - 1];
    const dm = l.moved - f.moved;
    const dp = l.phase - f.phase;
    const dx = Math.hypot(l.x - f.x, l.y - f.y);
    const framesPerStroke = (f.frames || 60) / strokes;
    const want = framesPerStroke / stride;
    const ratio = dp / Math.max(1, dm);
    mark("phase-locked", dm > 40 && Math.abs(ratio - want) / want < 0.06,
      `dPhase=${dp.toFixed(1)} dMoved=${dm.toFixed(1)} ratio=${ratio.toFixed(4)} want=${want.toFixed(4)}`);
    mark("dist-sync", Math.abs(dm - dx) < Math.max(8, dx * 0.10),
      `internal=${dm.toFixed(1)} window=${dx.toFixed(1)}`);

    const ps = s.map((v) => v.pulse);
    const pmin = Math.min(...ps), pmax = Math.max(...ps);
    const pavg = ps.reduce((a, v) => a + v, 0) / ps.length;
    mark("stroke-pulse", pmax - pmin > 0.25 && Math.abs(pavg - 1) < 0.12,
      `min=${pmin} max=${pmax} avg=${pavg.toFixed(3)} (纯函数/调试；均值≈1，不再作用于位移)`);

    // 2026-12：位移不再乘推进脉冲——ve 必须恒等于包络速度 v，否则就是「忽快忽慢」回归。
    const mod = s.filter((v) => Math.abs(v.ve - v.v) > 0.2).length;
    mark("ve-steady", mod === 0, `ve!=v frames=${mod}/${s.length}`);
    // 到站/切入 idle 时速度必须一起归零：只清 v 会留下过期的 ve（真实发生过）。
    send({ type: "state", state: "idle", freeze: true });
    await wait(80);
    const idle = await dbg();
    mark("ve-cleared-on-idle", !!(idle && idle.state === "idle" && idle.v === 0 && idle.ve === 0),
      `state=${idle && idle.state} v=${idle && idle.v} ve=${idle && idle.ve}`);

    // v24 切换柔化：旧的双帧 crossfade 会产生灰白鬼影，已取消；
    // 现在验证 uEnter 弹性收势——强制切状态后 100ms 窗口内必须从高到低，
    // 且 uXFade 恒为 0（证明没有任何双帧混合重影）。
    send({ type: "state", state: "greet", freeze: true });
    const ue = [], xf = [];
    for (let i = 0; i < 8; i++) {
      const d = await dbg();
      ue.push(d && typeof d.uEnter === "number" ? d.uEnter : -1);
      xf.push(d ? d.xfade : -1);
      await wait(24);
    }
    mark("transition-settle", ue.some((v) => v > 0.2) && Math.min(...ue) < 0.05,
      `uEnter=[${ue.join(",")}]`);
    mark("no-ghost-crossfade", xf.every((v) => v === 0), `uXFade=[${xf.join(",")}]`);
    mark("cfg-v14", f.cfg >= 14, `version=${f.cfg}`);

    const all = checks.every((c) => c.pass);
    log(`[gate] SWIM-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
  }, 5000);
}

module.exports = { runSwimGate };
