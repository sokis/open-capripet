// gates/visual.js — 视觉取证门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runVisualGate() {
  setTimeout(async () => {
    const { win, fs, path, evidenceDir, wait, log } = gateCtx();
    if (!win || win.isDestroyed()) return;
    const dir = path.join(evidenceDir(), "visual");
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { log(`[gate] VISUAL mkdir FAIL ${e.message}`); }
    const send = (c) => win.webContents.send("pet:cmd", c);
    const dbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true).catch(() => null);
    const manifest = [];
    let frames = 0;
    // v22：抓纯 WebGL canvas 像素，不含气泡 DOM——这是判断动画真实性的唯一可靠来源。
    const shot = async (name) => {
      try {
        const g = await win.webContents.executeJavaScript(
          "window.__petGrab ? window.__petGrab() : Promise.resolve({png:null})", true).catch(() => null);
        if (!g || !g.png || String(g.png).startsWith("ERR:")) {
          log(`[gate] VISUAL shot ${name} FAIL ${g && g.error || (g && g.png) || "no grab"}`);
          return false;
        }
        fs.writeFileSync(path.join(dir, name + ".png"),
          Buffer.from(String(g.png).split(",")[1] || "", "base64"));
        manifest.push({ name, state: g.state, phase: Math.round((g.phase || 0) * 100) / 100,
                        frames: g.frames, dir: g.dir, flip: g.flip, x: g.x,
                        v: g.v, ve: g.ve, theta: g.theta });
        return true;
      } catch (e) { log(`[gate] VISUAL shot ${name} FAIL ${e.message}`); return false; }
    };
    // VISUAL_MOVE=1：让角色真实走/冲刺，在移动中抓帧，对账「画面朝向 vs 位移方向」。
    // 专查用户历史反复提的：倒退/滑步/镜像错/游泳不像游。
    if (process.env.VISUAL_MOVE === "1") {
      const moveShot = async (tag, n, gap) => {
        for (let i = 0; i < n; i++) {
          if (await shot(`${tag}-${String(i).padStart(2, "0")}`)) frames++;
          await wait(gap);
        }
        log(`[gate] VISUAL move ${tag} shot ${n} frames`);
      };
      // 向右走：先在左侧起步，走一段，抓加速→巡航
      send({ type: "sync", unfreeze: true });
      await wait(200);
      send({ type: "roam", to: 1, dist: 460 });
      await moveShot("walk-right", 12, 70);
      await wait(300);
      // 向左走
      send({ type: "roam", to: -1, dist: 460 });
      await moveShot("walk-left", 12, 70);
      await wait(300);
      // 冲刺向右
      send({ type: "roam", to: 1, dist: 500 });
      await wait(200);
      send({ type: "dash", to: 1 });
      await moveShot("dash-right", 12, 55);
      try { fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2)); }
      catch (e) { log(`[gate] VISUAL manifest FAIL ${e.message}`); }
      send({ type: "sync", unfreeze: true });
      log(`[gate] VISUAL-MOVE done frames=${frames} dir=${dir}`);
      return;
    }
    // 每个状态先强制进入并冻结漫游，等 crossfade(190ms)+settle(100ms) 落定，
    // 再按该状态真实 fps 的节奏抓 12 帧，覆盖至少一个小循环。
    const allPlan = [
      ["sleep", 2, 420], ["greet", 18, 70], ["interact", 18, 70],
      ["cheer", 20, 60], ["look_left", 16, 70], ["look_right", 16, 70],
      ["land", 20, 60], ["crouch", 16, 70], ["drop", 24, 50], ["rise", 16, 70],
    ];
    const only = process.env.VISUAL_STATES ? process.env.VISUAL_STATES.split(",") : null;
    const plan = only ? allPlan.filter(([st]) => only.includes(st)) : allPlan;
    // VISUAL_TRANSITION=1：切状态后立刻高频抓帧，覆盖 190ms crossfade 窗口，
    // 专看「两个姿态叠加的重影」。正常模式则是等落定后抓稳态。
    const transMode = process.env.VISUAL_TRANSITION === "1";
    for (const [st, fps, gap] of plan) {
      send({ type: "state", state: st, freeze: true });
      await wait(transMode ? 0 : 360);
      const n = transMode ? 10 : 12;
      const g = transMode ? 22 : gap;
      for (let i = 0; i < n; i++) {
        if (await shot(`${st}-${String(i).padStart(2, "0")}`)) frames++;
        await wait(g);
      }
      log(`[gate] VISUAL state=${st} fps=${fps} shot ${n} frames trans=${transMode}`);
    }
    try { fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2)); }
    catch (e) { log(`[gate] VISUAL manifest FAIL ${e.message}`); }
    send({ type: "sync", unfreeze: true });
    log(`[gate] VISUAL-GATE done frames=${frames} dir=${dir}`);
  }, 3000);
}


module.exports = { runVisualGate };
