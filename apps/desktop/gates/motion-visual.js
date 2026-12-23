// gates/motion-visual.js — 移动画面门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runMotionVisualGate() {
  setTimeout(async () => {
    const { win, screen, wait, log } = gateCtx();
    if (!win || win.isDestroyed()) return;
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] MVIS ${name} ${ok ? "PASS" : "FAIL"} ${detail}`);
    };
    const grab = () => win.webContents.executeJavaScript(
      "window.__petGrab ? window.__petGrab() : Promise.resolve({stats:null})", true).catch(() => null);
    const send = (c) => win.webContents.send("pet:cmd", c);
    // 临时 userData 下窗口会用默认位置，可能贴边导致向右 roam 被 clamp；先居中。
    const b0 = win.getBounds();
    const wa0 = screen.getDisplayMatching(b0).workArea;
    win.setPosition(
      Math.round(wa0.x + (wa0.width - b0.width) / 2),
      Math.round(wa0.y + (wa0.height - b0.height) / 2)
    );
    send({ type: "sync", unfreeze: true });
    await wait(300);

    const collect = async (tag, cmd, n, gap, wantDir) => {
      send({ type: "sync", unfreeze: true });
      await wait(200);
      send(cmd);
      // 批跑时主进程→渲染器的指令延迟会变大，固定 200ms 可能采到转向前的旧朝向。
      // 先轮询到朝向真的转过来再采样；超时也继续，失败仍会被断言抓到。
      const turnT0 = Date.now();
      while (Date.now() - turnT0 < 1500) {
        const g = await grab();
        if (g && g.stats && g.dir === wantDir) break;
        await wait(70);
      }
      const out = [];
      for (let i = 0; i < n; i++) {
        const g = await grab();
        if (g && g.stats) out.push({ dir: g.dir, flip: g.flip, x: g.x,
          hash: g.stats.hash, alpha: g.stats.alphaRatio, state: g.state });
        await wait(gap);
      }
      log(`[gate] MVIS collect ${tag} ${out.length}/${n}`);
      return out;
    };

    const right = await collect("walk-right", { type: "roam", to: 1, dist: 460 }, 12, 70, 1);
    const left  = await collect("walk-left",  { type: "roam", to: -1, dist: 460 }, 12, 70, -1);
    // 冲刺要先起一段 roam 再发 dash（dash 结束后交回 walk 继续走完）
    send({ type: "sync", unfreeze: true }); await wait(150);
    send({ type: "roam", to: 1, dist: 500 }); await wait(150);
    send({ type: "dash", to: 1 });
    const dashSeq = [];
    for (let i = 0; i < 12; i++) {
      const g = await grab();
      if (g && g.stats) dashSeq.push({ dir: g.dir, flip: g.flip, x: g.x,
        hash: g.stats.hash, alpha: g.stats.alphaRatio, state: g.state });
      await wait(55);
    }
    log(`[gate] MVIS collect dash-right ${dashSeq.length}/12`);

    const evalSeg = (name, s, wantDir) => {
      if (s.length < 6) { mark(name + "-samples", false, `n=${s.length}`); return; }
      const flips = new Set(s.map((x) => x.flip));
      const flipsOk = flips.size === 1;
      mark(name + "-facing", flipsOk, `flipSet=${[...flips].join(",")} dir=${wantDir}`);
      const dx = s[s.length - 1].x - s[0].x;
      mark(name + "-direction", dx * wantDir > 20, `dx=${Math.round(dx)} wantDir=${wantDir}`);
      const hashes = new Set(s.map((x) => x.hash));
      mark(name + "-animated", hashes.size >= 3, `distinctFrames=${hashes.size}/${s.length}`);
      const alphas = s.map((x) => x.alpha);
      const intact = alphas.every((a) => a > 0.008 && a < 0.62);
      mark(name + "-intact", intact,
        `alpha=[${Math.min(...alphas).toFixed(3)}..${Math.max(...alphas).toFixed(3)}]`);
    };
    evalSeg("walkR", right, 1);
    evalSeg("walkL", left, -1);
    evalSeg("dashR", dashSeq, 1);

    send({ type: "sync", unfreeze: true });
    const all = checks.every((c) => c.pass);
    log(`[gate] MVIS-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
  }, 3500);  // 与 feel 门禁一致：等 G1 握手 + 首帧稳定，避免冷启动采样假阴性
}

module.exports = { runMotionVisualGate };
