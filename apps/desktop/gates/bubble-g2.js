// G2 生产路径几何验收：真实 showBubble → bubble:band → setBounds → dismiss。
// 不使用 G0 的替代 DOM 或 window:setFrame 探针，也不替代 G4 完整发布门禁。
"use strict";
const { gateCtx } = require("./context.js");

function sameRect(a, b) {
  return !!a && !!b && ["x", "y", "width", "height"].every((key) => a[key] === b[key]);
}

function near(a, b, tolerance = 1) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance;
}

async function runBubbleG2Suite() {
    const {
      win, wait, log, fs, path, screen, petWindow, agentHost,
      statePath, flushState,
    } = gateCtx();
    const repo = path.resolve(__dirname, "../../..");
    const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const out = path.join(repo, "work", "evidence", "bubble-g0", `${stamp}-g2`);
    fs.mkdirSync(out, { recursive: true });
    const report = { status: {}, checks: [], evidence: out };
    const mark = (name, ok, detail) => {
      report.status[name] = ok ? "PASS" : "FAIL";
      report.checks.push({ name, status: ok ? "PASS" : "FAIL", detail });
      log(`[gate] BUBBLE-G2 ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const run = (code) => win.webContents.executeJavaScript(code, true);
    const waitFor = async (code, timeout = 5000) => {
      const started = Date.now();
      while (Date.now() - started < timeout) {
        if (await run(code)) return true;
        await wait(50);
      }
      return false;
    };
    const canvasRect = () => run(`(() => {
      const r = PetRuntime.canvas.getBoundingClientRect();
      return { x:r.left, y:r.top, width:r.width, height:r.height };
    })()`);
    const snapshot = () => run(`(() => {
      const d = window.__petDebug();
      const worldEl = document.getElementById('petWorld');
      const world = worldEl.getBoundingClientRect();
      const css = getComputedStyle(worldEl);
      const stage = document.getElementById('stage').getBoundingClientRect();
      return { bubbleId:d.bubbleId, mode:d.bubbleMode, band:d.bubbleBand,
        P:{x:d.x,y:d.y,w:d.size.w,h:d.size.h}, pressing:d.feel.pressing,
        world:{x:world.x,y:world.y,width:world.width,height:world.height},
        layout:{ inner:{w:innerWidth,h:innerHeight}, stage:{x:stage.x,y:stage.y,width:stage.width,height:stage.height},
          inline:{inset:worldEl.style.inset,top:worldEl.style.top,bottom:worldEl.style.bottom,height:worldEl.style.height},
          computed:{position:css.position,inset:css.inset,top:css.top,bottom:css.bottom,height:css.height} } };
    })()`);
    const show = (id) => run(`PetRuntime.showBubble(
      ${JSON.stringify("G2 真实向上气泡带。完整正文用于测量、滚动与流式增长；宠物画布和底边必须保持稳定。".repeat(4))},
      { instant:true, force:true, holdMs:60000, bubbleId:${JSON.stringify(id)}, bubbleKey:${JSON.stringify(id)} }
    )`);
    try {
      await waitFor(`!!(window.PetRuntime && PetRuntime.P && PetRuntime.P.ready && window.__petDebug)`);
      await wait(1000);
      await run(`(async () => {
        await petAPI.setSetting('quiet', true);
        await petAPI.setSetting('roam', false);
        await petAPI.setSetting('clickThrough', false);
        PetRuntime.awareOn = false;
        PetRuntime.reducedMotion = true;
        PetRuntime.setState('idle', { silent:true });
        return true;
      })()`);
      const initial = petWindow.petRect() || win.getBounds();
      const area = screen.getDisplayNearestPoint({
        x: initial.x + initial.width / 2, y: initial.y + initial.height / 2,
      }).workArea;
      const x = Math.round(area.x + (area.width - initial.width) / 2);
      const y = Math.round(area.y + (area.height - initial.height) / 2);
      await run(`(() => {
        PetRuntime.P.x=PetRuntime.P.tx=PetRuntime.P.sx=${x};
        PetRuntime.P.y=PetRuntime.P.ty=PetRuntime.P.sy=${y};
        PetRuntime.P.groundY=${y};
        PetRuntime.P.dragging=false; PetRuntime.P.bouncing=false; PetRuntime.pressing=false;
        return petAPI.setPos(${x},${y});
      })()`);
      await wait(150);
      const base = petWindow.petRect();
      const baseCanvas = await canvasRect();
      report.base = base;
      report.baseCanvas = baseCanvas;
      if (!base || !sameRect(base, win.getBounds())) throw new Error("无法建立稳定 petRect 基线");

      mark("show-production", await show("g2:geometry") === true, "真实 showBubble 入口");
      const opened = await waitFor(`window.__petDebug().bubbleMode === 'band'`);
      await wait(100);
      const openBounds = win.getBounds();
      const openPet = petWindow.petRect();
      const openSnapshot = await snapshot();
      const openCanvas = await canvasRect();
      const granted = openSnapshot.band && openSnapshot.band.granted;
      const openGeometry = opened && Number.isFinite(granted) && granted >= 24
        && openBounds.x === base.x && openBounds.y === base.y - granted
        && openBounds.width === base.width && openBounds.height === base.height + granted
        && sameRect(openPet, base)
        && openBounds.y + openBounds.height === base.y + base.height;
      const canvasStable = near(openBounds.x + openCanvas.x, base.x + baseCanvas.x)
        && near(openBounds.y + openCanvas.y, base.y + baseCanvas.y)
        && near(openCanvas.width, baseCanvas.width) && near(openCanvas.height, baseCanvas.height)
        && near(openSnapshot.world.width, base.width) && near(openSnapshot.world.height, base.height);
      const query = agentHost && agentHost.petDrive ? agentHost.petDrive.query() : null;
      const queryStable = query && query.pos.x === base.x && query.pos.y === base.y
        && query.size.w === base.width && query.size.h === base.height;
      report.open = { openBounds, openPet, openSnapshot, openCanvas, query };
      mark("expand-geometry", openGeometry, JSON.stringify({ openBounds, base, granted }));
      mark("canvas-and-query", !!(canvasStable && queryStable), JSON.stringify({ canvasStable, queryStable, query }));

      const moved = { x: base.x + 40, y: base.y + 20 };
      await run(`(() => {
        PetRuntime.P.x=PetRuntime.P.tx=PetRuntime.P.sx=${moved.x};
        PetRuntime.P.y=PetRuntime.P.ty=PetRuntime.P.sy=${moved.y};
        PetRuntime.P.groundY=${moved.y};
        return petAPI.setPos(${moved.x},${moved.y});
      })()`);
      await wait(120);
      flushState();
      const saved = JSON.parse(fs.readFileSync(typeof statePath === "function" ? statePath() : statePath, "utf8"));
      const movedPet = petWindow.petRect();
      const movedBounds = win.getBounds();
      const movedOk = sameRect(movedPet, { ...moved, width: base.width, height: base.height })
        && movedBounds.x === moved.x && movedBounds.y === moved.y - granted
        && movedBounds.width === base.width && movedBounds.height === base.height + granted
        && saved.x === moved.x && saved.y === moved.y;
      report.moved = { movedPet, movedBounds, saved: { x: saved.x, y: saved.y } };
      mark("move-and-persist", movedOk, JSON.stringify(report.moved));

      await run(`PetRuntime.dismissBubble({ reason:'g2-normal-close' })`);
      await wait(100);
      const closedBounds = win.getBounds();
      const closedSnapshot = await snapshot();
      const closedCanvas = await canvasRect();
      const closedOk = sameRect(closedBounds, movedPet) && !closedSnapshot.bubbleId
        && closedSnapshot.P.x === moved.x && closedSnapshot.P.y === moved.y
        && closedSnapshot.P.w === base.width && closedSnapshot.P.h === base.height
        && near(closedBounds.x + closedCanvas.x, moved.x + baseCanvas.x)
        && near(closedBounds.y + closedCanvas.y, moved.y + baseCanvas.y);
      report.closed = { closedBounds, closedSnapshot, closedCanvas };
      mark("normal-collapse", closedOk, JSON.stringify(report.closed));

      await show("g2:force");
      await waitFor(`window.__petDebug().bubbleMode === 'band'`);
      petWindow.forceCollapse("g2-gate");
      await waitFor(`!window.__petDebug().bubbleId`);
      await wait(100);
      const forcedBounds = win.getBounds();
      const forcedSnapshot = await snapshot();
      const forcedOk = sameRect(forcedBounds, movedPet) && !forcedSnapshot.bubbleId
        && sameRect(petWindow.petRect(), movedPet);
      report.forced = { forcedBounds, forcedSnapshot, host: petWindow.snapshot() };
      mark("forced-collapse", forcedOk, JSON.stringify(report.forced));

      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE-G2 evidence ${out}`);
      const pass = Object.values(report.status).every((status) => status === "PASS");
      log(`[gate] BUBBLE-G2-GATE ${pass ? "PASS" : "FAIL"} ${JSON.stringify(report.status)}`);
      return { pass, report };
    } catch (error) {
      mark("exception", false, error.stack || error.message);
      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE-G2-GATE FAIL ${error.message}`);
      return { pass: false, report };
    }
}

function runBubbleG2Gate() {
  setTimeout(async () => {
    const { pass } = await runBubbleG2Suite();
    gateCtx().finishGate(pass ? 0 : 1);
  }, 3500);
}

module.exports = { runBubbleG2Gate, runBubbleG2Suite, sameRect, near };
