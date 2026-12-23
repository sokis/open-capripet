// gates/viewport.js — 视口能力门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

// 视口门禁：先验默认小窗路径的坐标偏差、残影分、pos=frame+offset、边缘 clamp、
// 以及窗口可以离开主屏工作区。不把「窗口从未移动」当成通过条件。
// framed 只在显式打开时加验窗口矩形保持不变。
function runViewportGate() {
  const { win, screen, wait, log, currentViewportKind, applyPetPos, finishGate } = gateCtx();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] VIEWPORT ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => win.webContents.executeJavaScript(
    "window.__petDebug ? window.__petDebug() : null", true
  ).catch(() => null);
  const peek = () => win.webContents.executeJavaScript(
    "window.__petTelemetry && window.__petTelemetry.peek ? window.__petTelemetry.peek() : null", true
  ).catch(() => null);
  const send = (c) => win.webContents.send("pet:cmd", c);
  setTimeout(async () => {
    try {
      if (!win || win.isDestroyed()) throw new Error("window missing");
      const kind = currentViewportKind();
      const framed = kind === "framed";
      mark("default-is-windowed", framed || kind === "windowed", `kind=${kind}`);
      if (!framed) mark("unset-is-not-framed", kind === "windowed", kind);

      const b0 = win.getBounds();
      const primary = screen.getPrimaryDisplay();
      const wa = primary.workArea;
      const small = b0.width <= 200 && b0.height <= 200 && b0.width < wa.width / 2 && b0.height < wa.height / 2;
      if (!framed) {
        mark("small-follow-window", small, `bounds=${b0.width}x${b0.height} work=${wa.width}x${wa.height}`);
        mark("not-work-area-frame", b0.width !== wa.width && b0.height !== wa.height,
          `bounds=${b0.width}x${b0.height}`);
      } else {
        mark("framed-covers-workarea",
          Math.abs(b0.width - wa.width) <= 2 && Math.abs(b0.height - wa.height) <= 2,
          `bounds=${b0.width}x${b0.height} work=${wa.width}x${wa.height}`);
      }

      let d = null;
      for (let i = 0; i < 40; i++) {
        d = await dbg();
        if (d && Number.isFinite(d.x) && d.viewport) break;
        await wait(100);
      }
      mark("debug-logical-pos", !!(d && Number.isFinite(d.x)), d ? `x=${d.x} y=${d.y}` : "missing");
      if (d && d.viewport) {
        const v = d.viewport;
        const ok = Math.abs((v.frame.x + v.offset.x) - v.pos.x) <= 1 &&
                   Math.abs((v.frame.y + v.offset.y) - v.pos.y) <= 1;
        mark("pos-frame-offset", ok, JSON.stringify(v));
        mark("reported-kind", framed ? v.kind === "framed" : v.kind === "windowed", v.kind);
      } else {
        mark("pos-frame-offset", false, "no viewport snapshot");
      }

      await win.webContents.executeJavaScript(
        "window.__petTelemetry && window.__petTelemetry.resetSession && window.__petTelemetry.resetSession()",
        true
      ).catch(() => null);

      send({ type: "state", state: "greet", freeze: true });
      await wait(900);
      send({ type: "state", state: "cheer", freeze: true });
      await wait(900);
      send({ type: "state", state: "idle", freeze: true });
      await wait(200);

      const b1 = win.getBounds();
      const near = screen.getDisplayNearestPoint({ x: b1.x, y: b1.y }).workArea;
      const goRight = b1.x < near.x + near.width / 2;
      send({ type: "roam", to: goRight ? 1 : -1, dist: 220 });

      let desyncObs = 0, inconsistent = 0, blobStreak = 0, blobBad = false;
      let frameChanged = false;
      const frame0 = { x: b1.x, y: b1.y, width: b1.width, height: b1.height };
      for (let i = 0; i < 40; i++) {
        const snap = await dbg();
        const telp = await peek();
        const live = win.getBounds();
        if (framed && (live.x !== frame0.x || live.y !== frame0.y || live.width !== frame0.width || live.height !== frame0.height)) {
          frameChanged = true;
        }
        if (telp) {
          desyncObs = Math.max(desyncObs, telp.desyncMax || 0, (telp.session && telp.session.desyncMax) || 0);
        }
        if (snap && snap.viewport) {
          const v = snap.viewport;
          if (Math.abs((v.frame.x + v.offset.x) - v.pos.x) > 1 ||
              Math.abs((v.frame.y + v.offset.y) - v.pos.y) > 1) inconsistent++;
        }
        // 只认「大小相近的两团」= 旧/新剪影叠加；角色固有鳍/水滴小团不算残影。
        if (telp && (((telp.session && telp.session.doubleMax) || 0) > 0)) {
          blobStreak++;
          if (blobStreak >= 3) blobBad = true;
        } else blobStreak = 0;
        await wait(80);
      }
      mark("desync-le-1", desyncObs <= 1, `desyncMax=${desyncObs}`);
      mark("pos-consistent-during-move", inconsistent === 0, `inconsistent=${inconsistent}`);
      mark("no-stable-double-blob", !blobBad, `stableDoubleBlob=${blobBad}`);
      const telEnd = await peek();
      mark("fps-observed", !!(telEnd && ((telEnd.session && telEnd.session.reports > 0) || telEnd.fpsCount > 0)),
        JSON.stringify(telEnd && { fpsCount: telEnd.fpsCount, session: telEnd.session }));

      send({ type: "roam", to: 1, dist: 50000 });
      await wait(240);
      const after = await dbg();
      if (after && after.roamTarget && after.work && after.size) {
        const maxX = after.work.x + after.work.width - after.size.w;
        const maxY = after.work.y + after.work.height - after.size.h;
        const ok = after.roamTarget.x <= maxX + 1 && after.roamTarget.x >= after.work.x - 1 &&
                   after.roamTarget.y <= maxY + 1 && after.roamTarget.y >= after.work.y - 1;
        mark("clamp-target", ok,
          `target=${JSON.stringify(after.roamTarget)} work=${JSON.stringify(after.work)} size=${JSON.stringify(after.size)}`);
      } else {
        mark("clamp-target", false, after ? "missing roamTarget/work" : "no debug");
      }

      if (!framed) {
        const yKeep = win.getBounds().y;
        const xKeep = win.getBounds().x;
        const outsideX = wa.x - 16;
        const ack = applyPetPos(outsideX, yKeep);
        const got = win.getBounds();
        const left = got.x < wa.x;
        mark("leave-primary-workarea",
          ack.ok && (left || Math.abs(ack.gotX - outsideX) <= 1) && got.width <= 200,
          `req=${outsideX} got=${got.x} wa.x=${wa.x} size=${got.width}x${got.height}`);
        applyPetPos(xKeep, yKeep);
        await win.webContents.executeJavaScript(
          `window.__petDebug && window.__petViewport && window.__petViewport.moveTo(${xKeep}, ${yKeep})`,
          true
        ).catch(() => null);
      } else {
        mark("framed-bounds-stable", !frameChanged, `changed=${frameChanged}`);
      }

      // 穿透命中必须跟着「光标在哪 + 宠物在哪」走，不能只跟着 mousemove 走。
      // 鼠标不动、宠物自己走到光标底下时不会产生任何 mousemove：旧实现会把窗口
      // 一直留在「穿透」里，用户点宠物没有任何反应，看起来像宠物脱离了鼠标。
      // 这里只推全局光标（不发 mousemove），验窗口在 1.5s 内真的从穿透切到可点、再切回穿透。
      {
        const geo = win.getBounds();
        const cx = geo.x + Math.round(geo.width / 2);
        const cy = geo.y + Math.round(geo.height * 0.55);
        const farX = geo.x - 700, farY = geo.y + 500;
        const pollIgnore = async (want, timeout = 1500) => {
          const t0 = Date.now();
          while (Date.now() - t0 < timeout) {
            if (!!gateCtx().lastIgnoreMouseEvents === want) return true;
            await wait(50);
          }
          return false;
        };
        await win.webContents.executeJavaScript(
          'window.petAPI.setSetting("clickThrough", true)', true
        ).catch(() => null);
        await wait(300);
        win.webContents.send("pointer:global", { x: farX, y: farY });
        const away = await pollIgnore(true);
        win.webContents.send("pointer:global", { x: cx, y: cy });
        const overPet = await pollIgnore(false);
        win.webContents.send("pointer:global", { x: farX, y: farY });
        const backAway = await pollIgnore(true);
        mark("clickthrough-follows-global-cursor", away && overPet && backAway,
          `away=${away} overPet=${overPet} backAway=${backAway} ignore=${!!gateCtx().lastIgnoreMouseEvents}`);
        await win.webContents.executeJavaScript(
          'window.petAPI.setSetting("clickThrough", false)', true
        ).catch(() => null);
        await pollIgnore(false);
      }

      // 穿透命中掩码必须覆盖「整段动画」里出现过的可见像素，不能只拿每个状态的
      // 首帧 alpha。挥手/跳跃时伸出的手臂、尾巴不在首帧掩码里：光标落在那些像素上
      // 会被判成「不在宠物身上」→ 窗口整块穿透 → 点不到、也拖不起来（偶现）。
      {
        const cov = await win.webContents.executeJavaScript(`(() => {
          const R = window.PetRuntime;
          const sp = R.sprite();
          const W = R.W, H = R.H;
          const c = document.createElement("canvas");
          c.width = W; c.height = H;
          const g = c.getContext("2d", { willReadFrequently: true });
          const states = {};
          let missingTotal = 0;
          for (const [st, frames] of Object.entries(sp.frames || {})) {
            const mask = sp.masks && sp.masks[st];
            if (!mask || !Array.isArray(frames) || !frames.length) {
              states[st] = "no-mask";
              missingTotal += 1;
              continue;
            }
            let miss = 0;
            for (const f of frames) {
              g.clearRect(0, 0, W, H);
              g.drawImage(f, 0, 0, W, H);
              const d = g.getImageData(0, 0, W, H).data;
              for (let i = 3; i < d.length; i += 4) {
                if (d[i] > 20 && !(mask[i] > 20)) miss++;
              }
            }
            states[st] = miss;
            missingTotal += miss;
          }
          return { ok: missingTotal === 0, missingTotal, states };
        })()`, true).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
        mark("hitmask-covers-animation", !!(cov && cov.ok), JSON.stringify(cov));
      }
    } catch (e) {
      mark("exception", false, e && e.message ? e.message : String(e));
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] VIEWPORT-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 4000);
}

module.exports = { runViewportGate };
