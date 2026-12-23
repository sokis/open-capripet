// G0 技术探针：复用真实 setFrame(sendSync)→setBounds，不修改生产气泡实现。
// 真实鼠标由独立 CGEvent helper 提供；sendInputEvent 仅诊断内部状态机，不替代原生命中验收。
"use strict";
const { spawnSync } = require("child_process");
const { gateCtx } = require("./context.js");

function stats(values) {
  const a = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return { count: 0, p95: null, max: null, over50: 0 };
  return {
    count: a.length,
    p95: Math.round(a[Math.min(a.length - 1, Math.floor(a.length * 0.95))] * 100) / 100,
    max: Math.round(a[a.length - 1] * 100) / 100,
    over50: a.filter((n) => n > 50).length,
  };
}

function alphaBounds(img, rect) {
  const size = img.getSize();
  const data = img.toBitmap();
  const x0 = Math.max(0, rect ? rect.x : 0);
  const y0 = Math.max(0, rect ? rect.y : 0);
  const x1 = Math.min(size.width, rect ? rect.x + rect.width : size.width);
  const y1 = Math.min(size.height, rect ? rect.y + rect.height : size.height);
  let minX = x1, minY = y1, maxX = -1, maxY = -1, count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (data[(y * size.width + x) * 4 + 3] <= 20) continue;
      count++;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, count };
}

function runBubbleG0Gate() {
  setTimeout(async () => {
    const { win, wait, log, fs, path, screen, finishGate, argValue } = gateCtx();
    const repo = path.resolve(__dirname, "../../..");
    const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const out = path.join(repo, "work", "evidence", "bubble-g0", stamp);
    fs.mkdirSync(out, { recursive: true });
    const report = { status: {}, geometry: [], checks: [], evidence: out };
    const inputOnly = argValue("--gate-g0-input-only=") === "1";
    const manualArg = argValue("--gate-g0-manual-drag=");
    const manualOnly = !!manualArg;
    const manualMs = Math.max(10000, Number(manualArg) || 30000);
    report.mode = manualOnly ? "manual-drag" : inputOnly ? "input-only" : "full";
    const mark = (name, status, detail) => {
      report.status[name] = status;
      report.checks.push({ name, status, detail });
      log(`[gate] BUBBLE-G0 ${name} ${status} ${detail || ""}`);
    };
    const run = (code) => win.webContents.executeJavaScript(code, true);
    const waitFor = async (code, timeout = 4000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        if (await run(code)) return true;
        await wait(50);
      }
      return false;
    };
    let originalSetBounds = null;
    const setBoundsMs = [];
    const capture = async (name, iteration, phase, base) => {
      const img = await win.capturePage();
      const file = `${String(iteration).padStart(2, "0")}-${phase}.png`;
      fs.writeFileSync(path.join(out, file), img.toPNG());
      const scale = img.getSize().width / Math.max(1, win.getBounds().width);
      const size = img.getSize();
      const pet = alphaBounds(img, { x: 0, y: size.height - Math.round(base.height * scale),
        width: Math.round(base.width * scale), height: Math.round(base.height * scale) });
      const row = { iteration, phase, file, image: img.getSize(), scale, bounds: win.getBounds(), pet };
      report.geometry.push(row);
      return row;
    };
    try {
      await wait(5000);
      await run(`(async () => {
        await window.petAPI.setSetting("quiet", true);
        await window.petAPI.setSetting("roam", false);
        window.PetRuntime.awareOn = false;
        window.PetRuntime.reducedMotion = true;
        return true;
      })()`);
      const initial = win.getBounds();
      const wa = screen.getDisplayNearestPoint({ x: initial.x, y: initial.y }).workArea;
      const x = Math.round(wa.x + (wa.width - initial.width) / 2);
      const y = Math.round(wa.y + (wa.height - initial.height) / 2);
      await run(`(() => { window.PetRuntime.P.x=${x}; window.PetRuntime.P.y=${y};
        window.PetRuntime.P.tx=${x}; window.PetRuntime.P.ty=${y};
        return window.petAPI.setPos(${x},${y}); })()`);
      await wait(250);
      const base = win.getBounds();
      report.base = base;
      report.display = { workArea: wa, scaleFactor: screen.getDisplayNearestPoint({ x, y }).scaleFactor };
      if (base.width !== 128 || base.height !== 128) throw new Error(`G0 需要 128px 基线，实际 ${base.width}x${base.height}`);

      originalSetBounds = win.setBounds.bind(win);
      win.setBounds = (bounds, animate) => {
        const t0 = performance.now();
        const previous = win.getBounds();
        const resizing = previous.width!==bounds.width || previous.height!==bounds.height;
        let opacity = 1;
        // 只有扩缩需要合成保护；纯拖拽移动若也隐藏，会把 opacity=0 错记为待恢复值。
        if (resizing) { try { opacity = win.getOpacity(); win.setOpacity(0); } catch { /* capture-only fallback */ } }
        originalSetBounds(bounds, false);
        setBoundsMs.push(performance.now() - t0);
        if (resizing) setTimeout(() => { try { if (!win.isDestroyed()) win.setOpacity(opacity); } catch { /* ignore */ } }, 48);
      };

      await run(`(() => {
        const old = document.getElementById('g0-style'); if (old) old.remove();
        const style = document.createElement('style'); style.id = 'g0-style';
        style.textContent = '#g0-band{position:absolute;left:6px;width:116px;bottom:140px;z-index:20;display:none;background:rgba(247,251,255,.97);color:#16233a;border:1px solid #8cb4e1;border-radius:10px;padding:6px;box-sizing:border-box;font:500 11px/1.35 -apple-system,sans-serif;pointer-events:auto}' +
          '#g0-text{max-height:58px;overflow-y:auto;white-space:normal;overflow-wrap:anywhere;pointer-events:auto}' +
          '#g0-actions{display:flex;flex-wrap:wrap;gap:6px;padding-top:6px}' +
          '#g0-button{min-height:24px;font:11px -apple-system,sans-serif;pointer-events:auto}';
        document.head.appendChild(style);
        const band = document.createElement('div'); band.id = 'g0-band';
        const text = document.createElement('div'); text.id = 'g0-text'; text.tabIndex = 0;
        const actions = document.createElement('div'); actions.id = 'g0-actions';
        const button = document.createElement('button'); button.id = 'g0-button'; button.type = 'button'; button.textContent = '继续对话';
        actions.appendChild(button); band.append(text, actions); document.getElementById('stage').appendChild(band);
        const original = document.getElementById('bubble'); original.classList.remove('show'); original.style.display = 'none';
        const G = window.__g0 = { base: ${JSON.stringify(base)}, generation: 0, active: false, height: 0,
          syncMs: [], frames: [], marks: [], clicks: [], staleRejected: 0, petDowns: 0,
          sawDragging: false, collapsedByPet: 0, inputTrace: [], capture: true };
        const world = document.getElementById('petWorld');
        const layout = (h) => {
          world.style.inset = 'auto'; world.style.left = '0px'; world.style.top = h + 'px';
          world.style.width = G.base.width + 'px'; world.style.height = G.base.height + 'px';
          band.style.display = h > 0 ? 'block' : 'none';
        };
        G.apply = (h, generation) => {
          if (generation !== G.generation) { G.staleRejected++; return { ok:false, reason:'stale' }; }
          const t0 = performance.now();
          const ack = window.petAPI.setFrame({ x:G.base.x, y:G.base.y-h, width:G.base.width, height:G.base.height+h });
          G.syncMs.push(performance.now()-t0); G.height = h; layout(h);
          G.marks.push({ t:performance.now(), generation, h, ok:!!ack.ok });
          return ack;
        };
        G.show = (h) => {
          G.generation++; G.active = true;
          text.textContent = 'G0 透明气泡带：同一窗口向上展开，宠物矩形和脚底屏幕位置保持不变。';
          return G.apply(h, G.generation);
        };
        G.grow = (h) => G.apply(h, G.generation);
        G.collapse = (generation) => {
          const ack = G.apply(0, generation);
          if (ack.ok !== false) G.active = false;
          return ack;
        };
        G.snapshot = () => ({ generation:G.generation, active:G.active, height:G.height,
          clicks:G.clicks.length, trusted:G.clicks.filter(x=>x).length, staleRejected:G.staleRejected,
          petDowns:G.petDowns, sawDragging:G.sawDragging, collapsedByPet:G.collapsedByPet,
          P:{x:PetRuntime.P.x,y:PetRuntime.P.y,w:PetRuntime.P.w,h:PetRuntime.P.h},
          pressing:!!PetRuntime.pressing, dragging:!!PetRuntime.P.dragging });
        button.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
        button.addEventListener('click', e => {
          e.preventDefault(); e.stopPropagation(); G.clicks.push(e.isTrusted);
          G.collapse(G.generation);
        });
        text.addEventListener('mousedown', e => e.stopPropagation());
        document.addEventListener('mousedown', e => {
          G.inputTrace.push({ type:'down-capture', x:e.screenX, y:e.screenY, active:G.active,
            target:e.target && e.target.id, trusted:e.isTrusted });
          if (!G.active) return;
          if (world.contains(e.target)) { G.collapsedByPet++; G.collapse(G.generation); }
          else if (band.contains(e.target) && e.target !== button && !text.contains(e.target)) {
            e.preventDefault(); e.stopImmediatePropagation();
          }
        }, true);
        document.addEventListener('mousedown', () => { if (PetRuntime.pressing) G.petDowns++; });
        window.addEventListener('mousemove', e => {
          if (PetRuntime.P.dragging) G.sawDragging = true;
          G.inputTrace.push({ type:'move', x:e.screenX, y:e.screenY, buttons:e.buttons, trusted:e.isTrusted,
            pressing:!!PetRuntime.pressing, dragging:!!PetRuntime.P.dragging });
          if (G.inputTrace.length > 60) G.inputTrace.shift();
        });
        document.addEventListener('mousemove', e => {
          if (!G.capture) return;
          const el = document.elementFromPoint(e.clientX, e.clientY);
          const interactive = !!(el && (world.contains(el) || el === button || text.contains(el)));
          window.petAPI.applyClickThrough(!interactive);
        }, true);
        let last = 0;
        const tick = t => { if (last) G.frames.push(t-last); last=t; requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
        return true;
      })()`);
      if (!manualOnly) {
      await capture("base", 0, "base", base);
      await wait(600);
      const emptyFrames = await run(`(() => { const a=window.__g0.frames.splice(0); return a; })()`);
      report.emptyFrames = stats(emptyFrames);

      const transitions = [];
      for (let i = 1; i <= 20; i++) {
        const show = await run(`window.__g0.show(56)`);
        await wait(90);
        await capture("show", i, "show", base);
        const grow = await run(`window.__g0.grow(${88 + (i % 3) * 8})`);
        await wait(90);
        await capture("grow", i, "grow", base);
        const generation = await run(`window.__g0.generation`);
        const collapse = await run(`window.__g0.collapse(${generation})`);
        await wait(90);
        await capture("collapse", i, "collapse", base);
        const snap = await run(`window.__g0.snapshot()`);
        transitions.push({ i, show: show && show.ok, grow: grow && grow.ok, collapse: collapse && collapse.ok, snap, bounds: win.getBounds() });
      }
      const bandFrames = await run(`window.__g0.frames.splice(0)`);
      report.bandFrames = stats(bandFrames);
      report.sendSync = stats(await run(`window.__g0.syncMs.splice(0)`));
      report.setBounds = stats(setBoundsMs);
      report.transitions = transitions;
      const geometryOk = transitions.every((t) => t.show && t.grow && t.collapse &&
        t.bounds.x === base.x && t.bounds.y === base.y && t.bounds.width === base.width && t.bounds.height === base.height &&
        t.snap.P.x === base.x && t.snap.P.y === base.y && t.snap.P.w === 128 && t.snap.P.h === 128 && !t.snap.active);
      const petStable = report.geometry.every((g) => g.pet && g.pet.width <= 128 * g.scale && g.pet.height <= 128 * g.scale);
      mark("transparent-20x", geometryOk && petStable ? "PASS" : "FAIL",
        `cycles=${transitions.length} geometry=${geometryOk} pet=${petStable}`);

      const race = await run(`(async () => {
        const G=window.__g0; G.show(56); const a=G.generation;
        await new Promise(r=>setTimeout(r,30)); G.show(72); const b=G.generation;
        const old=G.collapse(a); const current=G.snapshot();
        return { a,b,old,current };
      })()`);
      const raceOk = race.b === race.a + 1 && race.old && race.old.ok === false &&
        race.current.generation === race.b && race.current.active && race.current.staleRejected > 0;
      await run(`window.__g0.collapse(window.__g0.generation)`);
      await wait(100);
      await run(`window.__g0.show(64); window.__g0.collapse(window.__g0.generation); window.__petDebug.ringDebug("open")`);
      const ringOpen = await waitFor(`window.__petDebug.ringState().open`, 5000);
      await run(`window.__petDebug.ringDebug("close")`);
      const ringClosed = await waitFor(`!window.__petDebug.ringState().open`, 5000);
      await wait(150);
      const ringFinal = win.getBounds();
      const ringP = await run(`window.__g0.snapshot()`);
      const ringOk = ringOpen && ringClosed && ["x","y","width","height"].every((k) => ringFinal[k] === base[k]) &&
        ringP.P.x === base.x && ringP.P.y === base.y && ringP.P.w === 128 && ringP.P.h === 128;
      mark("generation-ring-race", raceOk && ringOk ? "PASS" : "FAIL",
        `race=${raceOk} ringOpen=${ringOpen} ringClosed=${ringClosed} final=${JSON.stringify(ringFinal)}`);
      }

      const cursor = screen.getCursorScreenPoint();
      const helper = argValue("--gate-g0-mouse=");
      let mouseAvailable = false;
      if (helper && fs.existsSync(helper)) {
        const preflight = spawnSync(helper, ["move", String(cursor.x), String(cursor.y)], { encoding: "utf8", timeout: 5000 });
        mouseAvailable = preflight.status === 0;
        report.mousePreflight = { status: preflight.status, stderr: preflight.stderr };
      }
      if (mouseAvailable && !inputOnly && !manualOnly) {
        await run(`(() => { const G=window.__g0; if(G.active) G.collapse(G.generation);
          G.inputTrace=[]; G.sawDragging=false; G.petDowns=0; return true; })()`);
        const controlWorld = await run(`(() => { const r=document.getElementById('petWorld').getBoundingClientRect();
          return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
        const controlBounds = win.getBounds();
        spawnSync(helper, ["drag", String(controlBounds.x+controlWorld.x), String(controlBounds.y+controlWorld.y), "60", "20"],
          { encoding:"utf8", timeout:5000 });
        await wait(150);
        const control = await run(`({snap:window.__g0.snapshot(),trace:window.__g0.inputTrace})`);
        mark("real-drag-control", control.snap.sawDragging ? "PASS":"FAIL", JSON.stringify(control));
        await run(`(() => { const G=window.__g0; PetRuntime.P.x=G.base.x; PetRuntime.P.y=G.base.y;
          PetRuntime.P.tx=G.base.x; PetRuntime.P.ty=G.base.y; return petAPI.setPos(G.base.x,G.base.y); })()`);
        for (const through of [false, true]) {
          await run(`(async()=>{ await petAPI.setSetting("clickThrough",${through});
            window.__g0.capture=${through}; if(${through}) { PetRuntime.clickThroughOn=false; petAPI.applyClickThrough(true); } return true; })()`);
          for (let i = 1; i <= 10; i++) {
            await run(`window.__g0.show(64)`); await wait(100);
            const b = win.getBounds();
            const r = await run(`(() => { const r=document.getElementById('g0-button').getBoundingClientRect();
              return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
            spawnSync(helper, ["move", String(b.x+r.x), String(b.y+r.y)], { encoding:"utf8", timeout:5000 });
            const captureStart = Date.now();
            while (through && gateCtx().lastIgnoreMouseEvents && Date.now()-captureStart < 1000) await wait(25);
            const captureWaitMs = Date.now()-captureStart;
            const ignoreBefore = !!gateCtx().lastIgnoreMouseEvents;
            const result = spawnSync(helper, ["click", String(b.x+r.x), String(b.y+r.y)], { encoding:"utf8", timeout:5000 });
            await wait(100);
            const snap = await run(`window.__g0.snapshot()`);
            const ignoreAfter = !!gateCtx().lastIgnoreMouseEvents;
            report.checks.push({ name:`real-click-${through}-${i}`, status:result.status===0 && snap.clicks===i && !snap.active ? "PASS":"FAIL",
              detail:JSON.stringify({ captureWaitMs, ignoreBefore, ignoreAfter, clicks:snap.clicks, active:snap.active }) });
          }
          const snap = await run(`window.__g0.snapshot()`);
          mark(`real-click-${through}`, snap.clicks===10 && snap.trusted===10 ? "PASS":"FAIL", JSON.stringify(snap));
          await run(`(() => { const G=window.__g0; G.clicks=[]; G.petDowns=0; G.sawDragging=false;
            G.collapsedByPet=0; G.show(104); return true; })()`);
          await wait(100);
          const b = win.getBounds();
          const rects = await run(`(() => { const r=id=>{ const b=document.getElementById(id).getBoundingClientRect();
            return {left:b.left,top:b.top,right:b.right,width:b.width,height:b.height}; };
            return { band:r('g0-band'), text:r('g0-text'), button:r('g0-button'), world:r('petWorld') }; })()`);
          const points = [
            ["blank", rects.band.left+2, rects.band.top+2],
            ["gap", Math.min(rects.band.right-3, rects.button.right+3), rects.button.top+rects.button.height/2],
            ["scroll", rects.text.right-2, rects.text.top+rects.text.height/2],
          ];
          let regionsOk = true;
          for (const [name, px, py] of points) {
            const result = spawnSync(helper, ["click", String(b.x+px), String(b.y+py)], { encoding:"utf8", timeout:5000 });
            await wait(80);
            const s = await run(`window.__g0.snapshot()`);
            const ok = result.status===0 && s.clicks===0 && s.petDowns===0 && s.active;
            regionsOk = regionsOk && ok;
            report.checks.push({ name:`real-region-${through}-${name}`, status:ok?"PASS":"FAIL" });
          }
          const pet = await run(`window.__g0.snapshot()`);
          const drag = spawnSync(helper, ["drag", String(b.x+rects.world.left+rects.world.width/2),
            String(b.y+rects.world.top+rects.world.height/2), "60", "20"], { encoding:"utf8", timeout:5000 });
          await wait(150);
          const afterDrag = await run(`window.__g0.snapshot()`);
          const dragOk = drag.status===0 && pet.active && afterDrag.collapsedByPet===1 &&
            afterDrag.petDowns===1 && afterDrag.sawDragging && !afterDrag.active &&
            win.getBounds().width===base.width && win.getBounds().height===base.height;
          mark(`real-regions-${through}`, regionsOk ? "PASS":"FAIL");
          const dragTrace = await run(`window.__g0.inputTrace`);
          mark(`real-drag-${through}`, dragOk ? "PASS":"FAIL", JSON.stringify({ afterDrag, dragTrace }));
          await run(`(() => { const G=window.__g0; if(G.active) G.collapse(G.generation);
            PetRuntime.P.x=G.base.x; PetRuntime.P.y=G.base.y; PetRuntime.P.tx=G.base.x; PetRuntime.P.ty=G.base.y;
            return petAPI.setPos(G.base.x,G.base.y); })()`);
        }
      } else if (!inputOnly && !manualOnly) {
        mark("real-click-and-drag", "BLOCKED", "macOS 辅助功能权限未授权；未用 DOM 合成事件替代");
      }

      if (!manualOnly) {
      // Chromium 输入只验证 mousedown 收 band 后的 pressing/dragging 状态机；
      // 它绕过 macOS 原生 hit-test，不能替代上面的真实鼠标门禁。
      const sendInputDrag = async (through, withBand) => {
        await run(`(async()=>{ const G=window.__g0;
          if(G.active) G.collapse(G.generation);
          await petAPI.setSetting("clickThrough",${through}); G.capture=${through};
          PetRuntime.setState("idle",{silent:true}); PetRuntime.pressing=false; PetRuntime.moved=false;
          PetRuntime.P.dragging=false; PetRuntime.P.bouncing=false;
          PetRuntime.P.vx=0; PetRuntime.P.vy=0; PetRuntime.P.mouseVx=0; PetRuntime.P.mouseVy=0;
          PetRuntime.P.x=G.base.x; PetRuntime.P.y=G.base.y;
          PetRuntime.P.tx=G.base.x; PetRuntime.P.ty=G.base.y; PetRuntime.P.groundY=G.base.y;
          document.body.classList.remove("dragging"); PetRuntime.stageEl.classList.remove("pressed");
          await petAPI.setPos(G.base.x,G.base.y);
          G.inputTrace=[]; G.sawDragging=false; G.petDowns=0; G.collapsedByPet=0; return true; })()`);
        if (mouseAvailable) spawnSync(helper, ["move", String(wa.x+8), String(wa.y+8)], { encoding:"utf8", timeout:5000 });
        await wait(100);
        const showAck = withBand ? await run(`window.__g0.show(104)`) : null;
        await wait(100);
        const beforeBounds = win.getBounds();
        const point = () => run(`(() => { const r=document.getElementById('petWorld').getBoundingClientRect();
          return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}; })()`);
        const input = (type, p, extra={}) => {
          const b=win.getBounds();
          win.webContents.sendInputEvent({ type, x:p.x, y:p.y, globalX:b.x+p.x, globalY:b.y+p.y, ...extra });
        };
        const start = await point();
        const startTarget = await run(`(() => { const el=document.elementFromPoint(${start.x},${start.y});
          return {id:el&&el.id,tag:el&&el.tagName,insideWorld:!!el&&document.getElementById('petWorld').contains(el)}; })()`);
        const before = await run(`window.__g0.snapshot()`);
        input("mouseMove", start);
        input("mouseDown", start, { button:"left", clickCount:1, modifiers:["leftButtonDown"] });
        await wait(30);
        const afterDown = await run(`window.__g0.snapshot()`);
        const downBounds = win.getBounds();
        const dragStart = await point();
        let last = dragStart;
        for (let i = 1; i <= 12; i++) {
          const global = { x:downBounds.x+dragStart.x+Math.round(i*5), y:downBounds.y+dragStart.y+Math.round(i*20/12) };
          const b = win.getBounds();
          last = { x:global.x-b.x, y:global.y-b.y };
          input("mouseMove", last, { ...global, button:"left", modifiers:["leftButtonDown"] });
          await wait(10);
        }
        const afterMove = await run(`window.__g0.snapshot()`);
        const target = await run(`({x:PetRuntime.P.tx,y:PetRuntime.P.ty})`);
        input("mouseUp", last, { button:"left", clickCount:1 });
        await wait(100);
        const afterUp = await run(`window.__g0.snapshot()`);
        const trace = await run(`window.__g0.inputTrace`);
        const geometryReady = !withBand || (showAck && showAck.ok && before.active &&
          beforeBounds.x===base.x && beforeBounds.y===base.y-104 &&
          beforeBounds.width===base.width && beforeBounds.height===base.height+104);
        const bandOk = !withBand || (geometryReady && afterDown.collapsedByPet===1 && !afterDown.active &&
          ["x","y","width","height"].every((k)=>downBounds[k]===base[k]));
        const ok = bandOk && afterDown.petDowns===1 && afterDown.pressing && afterMove.sawDragging &&
          (target.x!==base.x || target.y!==base.y) && !afterUp.pressing && !afterUp.dragging;
        return { ok, showAck, beforeBounds, start, startTarget, before, afterDown, downBounds, afterMove, target, afterUp, trace };
      };
      for (const withBand of [false, true]) {
        for (const through of [false, true]) {
          const name = withBand ? `input-drag-${through}` : `input-drag-control-${through}`;
          const result = await sendInputDrag(through, withBand);
          mark(name, result.ok ? "PASS" : "FAIL", JSON.stringify(result));
        }
      }
      }

      if (manualOnly) {
        for (const [index, through] of [false, true].entries()) {
          await run(`(async()=>{ const G=window.__g0;
            if(G.active) G.collapse(G.generation);
            await petAPI.setSetting("clickThrough",${through}); G.capture=${through};
            PetRuntime.setState("idle",{silent:true}); PetRuntime.pressing=false; PetRuntime.moved=false;
            PetRuntime.P.dragging=false; PetRuntime.P.bouncing=false;
            PetRuntime.P.vx=0; PetRuntime.P.vy=0; PetRuntime.P.mouseVx=0; PetRuntime.P.mouseVy=0;
            PetRuntime.P.x=G.base.x; PetRuntime.P.y=G.base.y;
            PetRuntime.P.tx=G.base.x; PetRuntime.P.ty=G.base.y; PetRuntime.P.groundY=G.base.y;
            document.body.classList.remove("dragging"); PetRuntime.stageEl.classList.remove("pressed");
            await petAPI.setPos(G.base.x,G.base.y);
            G.inputTrace=[]; G.sawDragging=false; G.petDowns=0; G.collapsedByPet=0;
            if(${through}) { PetRuntime.clickThroughOn=false; petAPI.applyClickThrough(true); }
            return true; })()`);
          if (mouseAvailable) spawnSync(helper, ["move", String(wa.x+8), String(wa.y+8)], { encoding:"utf8", timeout:5000 });
          await wait(100);
          const showAck = await run(`(() => { const G=window.__g0; const ack=G.show(104);
            document.getElementById('g0-text').textContent='第 ${index+1}/2 轮（穿透${through?"开":"关"}）：请按住下方宠物，向右下拖动，松手后自动继续。';
            const b=document.getElementById('g0-button'); b.disabled=true; b.textContent='等待人工拖拽'; return ack; })()`);
          await wait(100);
          const before = await run(`window.__g0.snapshot()`);
          const beforeBounds = win.getBounds();
          const visibilityBefore = { visible:win.isVisible(), opacity:win.getOpacity() };
          const deadline = Date.now()+manualMs;
          let afterDown = null, downBounds = null, after = before;
          while (Date.now() < deadline) {
            await wait(20);
            after = await run(`window.__g0.snapshot()`);
            if (!afterDown && after.petDowns>0) { afterDown=after; downBounds=win.getBounds(); }
            if (after.sawDragging && !after.pressing && !after.dragging) break;
          }
          const target = await run(`({x:PetRuntime.P.tx,y:PetRuntime.P.ty})`);
          const trace = await run(`window.__g0.inputTrace`);
          const visibilityAfter = { visible:win.isVisible(), opacity:win.getOpacity(), bounds:win.getBounds() };
          const geometryReady = showAck && showAck.ok && before.active &&
            beforeBounds.x===base.x && beforeBounds.y===base.y-104 &&
            beforeBounds.width===base.width && beforeBounds.height===base.height+104;
          const trusted = trace.length>0 && trace.every((e)=>e.trusted===true) &&
            trace.some((e)=>e.type==='move' && e.buttons===1 && e.dragging);
          const downOk = afterDown && afterDown.collapsedByPet===1 && afterDown.petDowns===1 && !afterDown.active &&
            Math.abs(afterDown.P.x-base.x)<=1 && Math.abs(afterDown.P.y-base.y)<=1 && downBounds &&
            ["x","y","width","height"].every((k)=>downBounds[k]===base[k]);
          const ok = geometryReady && visibilityBefore.visible && visibilityBefore.opacity===1 &&
            visibilityAfter.visible && visibilityAfter.opacity===1 && trusted && downOk && after.sawDragging && !after.active &&
            !after.pressing && !after.dragging && (target.x!==base.x || target.y!==base.y);
          mark(`manual-drag-${through}`, ok ? "PASS" : "FAIL", JSON.stringify({
            showAck, beforeBounds, visibilityBefore, before, afterDown, downBounds, after, target, visibilityAfter, trace }));
          await run(`(async()=>{ const G=window.__g0; if(G.active) G.collapse(G.generation);
            PetRuntime.setState("idle",{silent:true}); PetRuntime.pressing=false; PetRuntime.moved=false;
            PetRuntime.P.dragging=false; PetRuntime.P.bouncing=false; PetRuntime.P.vx=0; PetRuntime.P.vy=0;
            PetRuntime.P.x=G.base.x; PetRuntime.P.y=G.base.y; PetRuntime.P.tx=G.base.x; PetRuntime.P.ty=G.base.y;
            document.body.classList.remove("dragging"); PetRuntime.stageEl.classList.remove("pressed");
            document.getElementById('g0-button').disabled=false;
            await petAPI.setPos(G.base.x,G.base.y); return true; })()`);
        }
      }
      await run(`(async()=>{ const G=window.__g0; if(G.active) G.collapse(G.generation);
        PetRuntime.P.x=G.base.x; PetRuntime.P.y=G.base.y; PetRuntime.P.tx=G.base.x; PetRuntime.P.ty=G.base.y;
        await petAPI.setPos(G.base.x,G.base.y); return true; })()`);
      await run(`(async()=>{ window.__g0.capture=false; await petAPI.setSetting("clickThrough",false); return true; })()`);
      if (helper && fs.existsSync(helper)) spawnSync(helper, ["move", String(cursor.x), String(cursor.y)], { timeout:5000 });
      if (!manualOnly) {
        const costOk = report.sendSync.max <= 16 && report.bandFrames.over50 === 0;
        mark("cost-baseline", costOk ? "PASS" : "FAIL",
          `sendSync=${JSON.stringify(report.sendSync)} frames=${JSON.stringify(report.bandFrames)}`);
      }
      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE-G0 evidence ${out}`);
      const pass = Object.values(report.status).every((s) => s === "PASS");
      const conclusion = manualOnly ? "BUBBLE-G0-MANUAL-DRAG" : inputOnly ? "BUBBLE-G0-INPUT-DIAG" : "BUBBLE-G0-GATE";
      log(`[gate] ${conclusion} ${pass ? "PASS" : "FAIL"} ${JSON.stringify(report.status)}`);
      finishGate(pass ? 0 : 1);
    } catch (e) {
      mark("exception", "FAIL", e.stack || e.message);
      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE-G0-GATE FAIL ${e.message}`);
      finishGate(1);
    }
  }, 3500);
}

module.exports = { runBubbleG0Gate, stats, alphaBounds };
