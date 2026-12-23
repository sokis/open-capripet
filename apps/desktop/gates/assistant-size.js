// gates/assistant-size.js — 助理门禁的尺寸 / 星环关环 / 贴边弹跳 / 气泡尾巴回归。
// 从 assistant.js 拆出，避免主门禁文件超过 800 行体量上限。
"use strict";

function runAssistantSizeSuite(ctx) {
  const { win, panelWin, mark, petDbg, wait, log, fs, path, screen, platform, resizePet, evidenceDir } = ctx;
  if (!panelWin || panelWin.isDestroyed()) return Promise.resolve();
  return (async () => {
    try {
      const s = await panelWin.webContents.executeJavaScript(`(async () => {
        const p = document.querySelector('.tab[data-view="pet"]'); if (p) p.click();
        await new Promise((r) => setTimeout(r, 200));
        const sub = [...document.querySelectorAll('.subtab')].find((b) => b.dataset.sub === 'packs');
        if (sub) sub.click();
        await new Promise((r) => setTimeout(r, 250));
        const r = document.querySelector('#pet-size-range');
        if (!r) return { ok: false };
        r.value = '141';
        r.dispatchEvent(new Event('input', { bubbles: true }));
        r.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, value: r.value, label: (document.querySelector('#pet-size-value') || {}).textContent || '' };
      })()`);
      await wait(350);
      const dNow = screen.getDisplayNearestPoint((() => { const b = win.getBounds(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })());
      const expected = platform.windowSize(dNow, 141);
      const actual = win.getBounds().width;
      mark("size-slider", s.ok && s.value === "141" && s.label === "141 px" && actual === expected,
        `width=${actual} expected=${expected} label=${s.label}`);
      // 回归：尺寸变更前先开关一次星环，会留下 141 作为上一轮 baseSize。
      // 之后换到 600 再开环，必须按当前 600 的基础窗解析（不能拿旧 141 当开花前尺寸）。
      await win.webContents.executeJavaScript(`window.__petDebug.ringDebug('open', { silent: true, force: true, demo: true, demoMs: 8000 })`);
      await wait(900);
      await win.webContents.executeJavaScript(`window.__petDebug.ringDebug('close', {})`);
      await wait(600);
      await panelWin.webContents.executeJavaScript(`(() => {
        const r = document.querySelector('#pet-size-range');
        if (!r) return false;
        r.value = '600';
        r.dispatchEvent(new Event('input', { bubbles: true }));
        r.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      await wait(350);
      const dMax = screen.getDisplayNearestPoint((() => { const b = win.getBounds(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })());
      const expectedMax = platform.windowSize(dMax, 600);
      const actualMax = win.getBounds().width;
      mark("size-slider-max", actualMax === expectedMax, `width=${actualMax} expected=${expectedMax}`);
      let bigDbg = null;
      for (let i = 0; i < 15; i++) {
        bigDbg = await petDbg();
        if (bigDbg && bigDbg.size && bigDbg.size.w === actualMax) break;
        await wait(80);
      }
      const inBounds = !!(bigDbg && bigDbg.work && bigDbg.size
        && bigDbg.x + bigDbg.size.w <= bigDbg.work.x + bigDbg.work.width + 1
        && bigDbg.y + bigDbg.size.h <= bigDbg.work.y + bigDbg.work.height + 1);
      mark("size-sync", !!(bigDbg && bigDbg.size && bigDbg.size.w === actualMax && inBounds),
        `P=${JSON.stringify({ x: bigDbg && bigDbg.x, y: bigDbg && bigDbg.y, size: bigDbg && bigDbg.size, work: bigDbg && bigDbg.work })}`);
      const look = await win.webContents.executeJavaScript(`(() => {
        const c = document.querySelector('#petCanvas');
        const b = document.querySelector('#bubble');
        const cs = b ? getComputedStyle(b) : null;
        return { cw: c ? c.width : 0, ch: c ? c.height : 0, iw: innerWidth, ih: innerHeight,
          dpr: devicePixelRatio, font: cs ? parseFloat(cs.fontSize) : 0, pad: cs ? parseFloat(cs.paddingTop) : 0 };
      })()`);
      const wantW = Math.round(look.iw * Math.min(look.dpr, 2));
      const wantH = Math.round(look.ih * Math.min(look.dpr, 2));
      mark("size-render-hi", look.cw >= wantW && look.ch >= wantH,
        `buffer=${look.cw}x${look.ch} want>=${wantW}x${wantH} dpr=${look.dpr}`);
      mark("bubble-scales", look.font > 11 && look.pad > 4, `font=${look.font} pad=${look.pad}`);
      const ring = await win.webContents.executeJavaScript(`(async () => {
        const opened = await window.__petDebug.ringDebug('open', { silent: true, force: true, demo: true, demoMs: 8000 });
        await new Promise((r) => setTimeout(r, 900));
        const st = window.__petDebug.ringState();
        const btn = document.querySelector('.ring-sat');
        const label = document.getElementById('ringLabel');
        const el = document.getElementById('ring');
        return { ok: !!opened, open: !!st.open, mode: st.mode,
          slotW: btn ? parseFloat(btn.style.width) : 0,
          k: el ? parseFloat(getComputedStyle(el).getPropertyValue('--ring-k')) : 0,
          labelFont: label ? parseFloat(getComputedStyle(label).fontSize) : 0 };
      })()`);
      mark("ring-large", ring.ok && ring.open && ring.slotW > 45 && ring.k >= 2.7 && ring.labelFont > 20,
        JSON.stringify(ring));
      try {
        const shot = await win.capturePage();
        fs.writeFileSync(path.join(evidenceDir(), "assistant-ring-600.png"), shot.toPNG());
      } catch { /* 取证失败不影响门禁结论 */ }
      await win.webContents.executeJavaScript(`window.__petDebug.ringDebug('close', {})`);
      await wait(700);
      const ringClosedWin = win.getBounds().width;
      let ringClosedP = null;
      for (let i = 0; i < 15; i++) {
        ringClosedP = await petDbg();
        if (ringClosedP && ringClosedP.size && ringClosedP.size.w === actualMax) break;
        await wait(80);
      }
      mark("ring-close-keeps-size",
        ringClosedWin === actualMax && !!(ringClosedP && ringClosedP.size
          && ringClosedP.size.w === actualMax && ringClosedP.size.h === actualMax),
        `win=${ringClosedWin} P=${JSON.stringify(ringClosedP && ringClosedP.size)} want=${actualMax}`);

      // 隐藏设置：连续点尺寸滑块 10 次 → 解锁无限尺寸（数字输入可越过 600）。
      const unlockProbe = await panelWin.webContents.executeJavaScript(`(async () => {
        const range = document.querySelector('#pet-size-range');
        const before = !!document.querySelector('#pet-size-any');
        for (let i = 0; i < 10; i++) range.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        let any = null;
        for (let i = 0; i < 20 && !any; i++) {
          await new Promise((r) => setTimeout(r, 50));
          any = document.querySelector('#pet-size-any');
        }
        const now = document.querySelector('#pet-size-range');
        return { before, after: !!any, unlimited: now ? now.dataset.unlimited || '' : '',
          badge: !!document.querySelector('.size-unlock-badge') };
      })()`);
      mark("size-unlock-10-clicks", !unlockProbe.before && unlockProbe.after
        && unlockProbe.unlimited === "1" && unlockProbe.badge, JSON.stringify(unlockProbe));
      const applyAny = await panelWin.webContents.executeJavaScript(`(() => {
        const any = document.querySelector('#pet-size-any');
        if (!any) return false;
        any.value = '900';
        const btn = document.querySelector('[data-cmd="pet-size-apply"]');
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      let widthAny = 0;
      for (let i = 0; i < 25; i++) {
        await wait(80);
        widthAny = win.getBounds().width;
        if (widthAny === 900) break;
      }
      mark("size-unlimited-apply", applyAny && widthAny === 900, `applied=${applyAny} width=${widthAny}`);
      // 巨大化（解锁后的 900）开关星环一次，不能把窗口或渲染尺寸缩回旧的 141/600。
      await win.webContents.executeJavaScript(`window.__petDebug.ringDebug('open', { silent: true, force: true, demo: true, demoMs: 8000 })`);
      await wait(900);
      await win.webContents.executeJavaScript(`window.__petDebug.ringDebug('close', {})`);
      await wait(700);
      const hugeRingWin = win.getBounds().width;
      let hugeRingP = null;
      for (let i = 0; i < 15; i++) {
        hugeRingP = await petDbg();
        if (hugeRingP && hugeRingP.size && hugeRingP.size.w === 900) break;
        await wait(80);
      }
      mark("ring-close-keeps-unlimited-size",
        hugeRingWin === 900 && !!(hugeRingP && hugeRingP.size
          && hugeRingP.size.w === 900 && hugeRingP.size.h === 900),
        `win=${hugeRingWin} P=${JSON.stringify(hugeRingP && hugeRingP.size)} want=900`);
      const lockAny = await panelWin.webContents.executeJavaScript(`(() => {
        const btn = document.querySelector('[data-cmd="pet-size-lock"]');
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      let widthLocked = 0;
      let anyGone = false;
      for (let i = 0; i < 25; i++) {
        await wait(80);
        widthLocked = win.getBounds().width;
        anyGone = await panelWin.webContents.executeJavaScript(`!document.querySelector('#pet-size-any')`);
        if (widthLocked === 600 && anyGone) break;
      }
      mark("size-unlimited-lock", lockAny && widthLocked === 600 && anyGone === true,
        `locked=${lockAny} width=${widthLocked} anyGone=${anyGone}`);

      // 边缘放大：160 贴在屏幕右下角，调到 600 后整窗必须仍在工作区内。
      resizePet(160);
      await wait(400);
      const dEdge = screen.getDisplayNearestPoint((() => {
        const b = win.getBounds(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      })());
      const waEdge = dEdge.workArea;
      await win.webContents.executeJavaScript(`(() => {
        const R = window.PetRuntime;
        R.NAV.frozen = true;
        R.P.x = R.P.tx = R.P.sx = ${waEdge.x + waEdge.width - 160};
        R.P.y = R.P.ty = R.P.sy = ${waEdge.y + waEdge.height - 160};
        R.P.vx = 0; R.P.vy = 0; R.P.bouncing = false; R.P.dragging = false;
        R.P.work = ${JSON.stringify(waEdge)};
        R.ROAM.target = null;
        return true;
      })()`);
      await wait(300);
      const beforeEdge = win.getBounds();
      resizePet(600);
      await wait(500);
      const afterEdge = win.getBounds();
      const insideEdge = afterEdge.x >= waEdge.x - 1 && afterEdge.y >= waEdge.y - 1
        && afterEdge.x + afterEdge.width <= waEdge.x + waEdge.width + 1
        && afterEdge.y + afterEdge.height <= waEdge.y + waEdge.height + 1;
      mark("resize-at-edge-stays-inside", insideEdge && afterEdge.width === 600,
        `before=${JSON.stringify(beforeEdge)} after=${JSON.stringify(afterEdge)} work=${JSON.stringify(waEdge)}`);
      // 在边缘松手（抛掷/弹跳）也不能把窗口甩出工作区。
      await win.webContents.executeJavaScript(`(() => {
        const R = window.PetRuntime;
        R.P.x = R.P.tx = R.P.sx = ${waEdge.x + waEdge.width - 600};
        R.P.y = R.P.ty = R.P.sy = ${waEdge.y + waEdge.height - 600};
        R.P.groundY = R.P.y;
        R.P.vx = 20; R.P.vy = -7;
        R.P.dragging = false; R.P.bouncing = true;
        return true;
      })()`);
      let maxRight = 0, maxBottom = 0;
      for (let i = 0; i < 100; i++) {
        const b = win.getBounds();
        maxRight = Math.max(maxRight, b.x + b.width);
        maxBottom = Math.max(maxBottom, b.y + b.height);
        await wait(16);
      }
      const waRight = waEdge.x + waEdge.width, waBottom = waEdge.y + waEdge.height;
      mark("bounce-at-edge-stays-inside", maxRight <= waRight + 1 && maxBottom <= waBottom + 1,
        `maxRight=${maxRight} maxBottom=${maxBottom} workRight=${waRight} workBottom=${waBottom}`);
      await win.webContents.executeJavaScript(`(() => {
        const R = window.PetRuntime;
        R.P.bouncing = false; R.P.vx = 0; R.P.vy = 0; R.NAV.frozen = false;
        return true;
      })()`);

      // 气泡尾巴：尺寸随气泡缩放、底色与气泡渐变末端同色、两条斜边带和气泡同色的 1px 边框。
      await win.webContents.executeJavaScript(`PetRuntime.showBubble("你好呀，看看这个气泡的尾巴会不会跟着尺寸一起变大", { instant: true, force: true, holdMs: 60000 })`);
      await wait(400);
      const tail600 = await win.webContents.executeJavaScript(`(() => {
        const el = document.getElementById('bubble');
        const cs = getComputedStyle(el);
        const af = getComputedStyle(el, '::after');
        return { font: cs.fontSize, w: cs.width, tailW: af.width, tailH: af.height,
          tailBg: af.backgroundColor, tailBottom: af.bottom, margin: af.marginLeft,
          tailBorderW: af.borderRightWidth, tailBorder: af.borderRightColor,
          bubbleBorder: cs.borderTopColor, bgImage: cs.backgroundImage };
      })()`);
      log("[gate] TAIL600 " + JSON.stringify(tail600));
      mark("bubble-tail-scales",
        parseFloat(tail600.tailH) >= 27 && parseFloat(tail600.tailW) >= 27,
        `font=${tail600.font} tail=${tail600.tailW}x${tail600.tailH}`);
      mark("bubble-tail-bordered",
        tail600.tailBorderW === "1px" && tail600.tailBorder === tail600.bubbleBorder
          && tail600.tailBg === "rgb(15, 31, 54)" && /rgb\(15, 31, 54\)/.test(tail600.bgImage || ""),
        `border=${tail600.tailBorderW} ${tail600.tailBorder} bubble=${tail600.bubbleBorder} bg=${tail600.tailBg}`);
      try {
        const shotTail600 = await win.capturePage();
        fs.writeFileSync(path.resolve(__dirname, "../../../work/evidence/assistant-bubble-tail-600.png"), shotTail600.toPNG());
      } catch { /* 取证失败不影响门禁结论 */ }
      await win.webContents.executeJavaScript(`PetRuntime.dismissBubble({ reason: 'tail-probe' })`);
      await wait(200);

      resizePet(128);
      await wait(250);
      await win.webContents.executeJavaScript(`PetRuntime.showBubble("小尺寸的气泡尾巴", { instant: true, force: true, holdMs: 60000 })`);
      await wait(300);
      const tail128 = await win.webContents.executeJavaScript(`(() => {
        const el = document.getElementById('bubble');
        const af = getComputedStyle(el, '::after');
        return { tailW: af.width, tailH: af.height, tailBg: af.backgroundColor,
          tailBorderW: af.borderRightWidth, tailBorder: af.borderRightColor,
          bubbleBorder: getComputedStyle(el).borderTopColor };
      })()`);
      mark("bubble-tail-small-unchanged",
        Math.abs(parseFloat(tail128.tailH) - 11.31) < 1
          && Math.abs(parseFloat(tail128.tailW) - 11.31) < 1
          && tail128.tailBorderW === "1px" && tail128.tailBorder === tail128.bubbleBorder
          && tail128.tailBg === "rgb(15, 31, 54)",
        JSON.stringify(tail128));
      await win.webContents.executeJavaScript(`PetRuntime.dismissBubble({ reason: 'tail-probe' })`);
      await wait(200);
    } catch (e) { mark("size-slider", false, e.message); }
  })();
}

module.exports = { runAssistantSizeSuite };
