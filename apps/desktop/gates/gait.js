// gates/gait.js — 运动细节门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runGaitGate() {
  setTimeout(async () => {
    const { win, screen, fs, path, evidenceDir, wait, log } = gateCtx();
    if (!win || win.isDestroyed()) return;
    const send = (c) => win.webContents.send("pet:cmd", c);
    const dbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true
    ).catch(() => null);
    // until(s, i) 返回 true 就提前结束采样（比如刚抵达终点），避免把下一段路混进曲线里
    const sample = async (n, ms, until) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const d = await dbg();
        const s = { x: d && Number.isFinite(d.x) ? d.x : 0, v: d ? d.v : 0, st: d ? d.state : "?",
                    ph: d ? d.phase : 0, tr: d ? d.turn : false,
                    dashDist: d ? d.dashDist : 0, dashEdge: d ? d.dashEdge : 0 };
        out.push(s);
        if (until && until(s, i)) break;
        await wait(ms);
      }
      return out;
    };

    const b = win.getBounds();
    const work = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
    const goRight = b.x < work.x + work.width / 2;
    const dir = goRight ? 1 : -1;

    // 连续回归时上一个实例可能还停在 walk 稳态，v[0] 已经是巡航速度，
    // 会让「0 → 爬升」的 ramp 断言假阴性。显式先站定，再从静止测完整曲线。
    send({ type: "state", state: "idle", freeze: true });
    await wait(260);

    // 1) 行走一整段（起点 → 终点）：必须看到 0 → 爬升 → 巡航 → 回落到 0
    send({ type: "roam", to: dir, dist: 240 });
    const walk = await sample(90, 60, (s, i) => i > 6 && s.st !== "walk");
    const vs = walk.map(s => s.v);
    const peak = Math.max(...vs);
    const last = vs[vs.length - 1];
    const rampOk = vs[0] < peak * 0.5 && vs.some(v => v >= peak * 0.9);
    const brakeOk = last < peak * 0.4;
    const phaseMax = Math.max(...walk.map(x => x.ph));
    const phaseOk = phaseMax > 3;
    log(`[gate] GAIT walk dir=${dir > 0 ? "+1" : "-1"} peak=${peak} last=${last} ` +
        `dx=${walk[walk.length - 1].x - walk[0].x} n=${walk.length} v=[${vs.join(",")}]`);
    log(`[gate] GAIT walk ramp ${rampOk ? "PASS" : "FAIL"} ` +
        `brake ${brakeOk ? "PASS" : "FAIL"} ` +
        `phase max=${phaseMax} ` +
        `${phaseOk ? "PASS" : "FAIL"}`);

    // 1b) 行走连拍：视觉核对步态在推进、身体随速度前倾，而不是定帧滑行
    const filmDir = evidenceDir();
    send({ type: "roam", to: dir, dist: 380 });
    let filmOk = true;
    for (let i = 0; i < 6; i++) {
      await wait(150);
      try {
        const img = await win.capturePage();
        fs.writeFileSync(path.join(filmDir, `gait_${i}.png`), img.toPNG());
      } catch (e) { filmOk = false; log(`[gate] GAIT film FAIL ${e.message}`); }
    }
    if (filmOk) log("[gate] GAIT film 6 frames saved");
    else log("[gate] GAIT film frames not all saved");

    // 2) 掉头：先走到巡航，再反向给目标 → 应当出现 turn 标记且速度先塌陷再重建
    send({ type: "roam", to: dir, dist: 420 });
    await sample(10, 70);
    send({ type: "roam", to: -dir, dist: 420 });
    const turn = await sample(16, 70);
    const held = turn.filter(s => s.tr).length;
    const vTurn = Math.min(...turn.slice(0, 8).map(s => s.v));
    const turnOk = held > 0;
    log(`[gate] GAIT turn holdFrames=${held} minDuring=${vTurn} ` +
        `v=[${turn.map(s => s.v).join(",")}] ${turnOk ? "PASS" : "FAIL"}`);

    // 3) 冲刺：钟形包络 + 单向位移 + 收尾把速度交回行走（不归零）
    send({ type: "roam", to: dir, dist: 460 });
    await sample(6, 60);
    send({ type: "dash", to: dir });
    const dash = await sample(30, 55, (s, i) => i > 4 && s.st !== "dash");
    const dv = dash.map(s => s.v);
    const mx = Math.max(...dv);
    const iMax = dv.indexOf(mx);
    const xs = dash.map(s => s.x);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const netX = xs[xs.length - 1] - xs[0];
    const bell = iMax > 1 && iMax < dv.length - 2 && dv[0] < mx * 0.55 &&
                 dv[dv.length - 1] > 0 && dv[dv.length - 1] < mx * 0.85;
    // 位移对账：包络积分与实际窗口位移必须同量级，否则就是「动画在游、窗口没跟上」
    const integ = dash[dash.length - 1].dashDist || 0;
    const sync = integ > 0 && Math.abs(netX) > integ * 0.75;
    log(`[gate] GAIT dash v=[${dv.join(",")}] peak=${mx}@${iMax} netX=${netX} spanX=${spanX} ` +
        `integ=${integ} edge=${dash[dash.length - 1].dashEdge} ` +
        `${bell ? "PASS" : "FAIL"} sync ${sync ? "PASS" : "FAIL"}`);

    // 统一结论行：执行器按契约要求 GAIT-GATE。聚合本门禁全部子检查，任一 FAIL 即 FAIL。
    const all = rampOk && brakeOk && phaseOk && filmOk && turnOk && bell && sync;
    log(`[gate] GAIT-GATE ${all ? "PASS" : "FAIL"} all=${all} ` +
        `ramp=${rampOk} brake=${brakeOk} phase=${phaseOk} film=${filmOk} ` +
        `turn=${turnOk} bell=${bell} sync=${sync}`);

    send({ type: "unfreeze" });
  }, 5000);
}

module.exports = { runGaitGate };
