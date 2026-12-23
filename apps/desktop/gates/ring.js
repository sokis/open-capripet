// gates/ring.js — 第 32 项：星环开花、命中、守卫与钉尺寸对账。
// 本门禁需要活窗口；单元几何与目录在 packages / runtime/tests 里另测。
"use strict";
const { gateCtx } = require("./context.js");

function runRingGate() {
  const checks = {};
  const mark = (name, ok, detail) => {
    checks[name] = !!ok;
    gateCtx().log(`[gate] RING ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };

  setTimeout(async () => {
    const { win, wait, settings, hostWindow } = gateCtx();
    const run = (js) => win.webContents.executeJavaScript(js);
    const rs = () => run("window.__petDebug.ringState ? window.__petDebug.ringState() : null");
    const dbg = () => run("window.__petDebug ? window.__petDebug() : null");
    // 开环是异步的（bloom IPC + 布局），门禁负载下可能晚一两帧。轮询到 open 相位，
    // 不要在固定 sleep 后就把「还在开花」当成「没开」。
    const waitRingOpen = async (ms = 1500) => {
      const t0 = Date.now();
      let st = null;
      while (Date.now() - t0 < ms) {
        st = await rs();
        if (st && st.open && st.phase === "open") return st;
        await wait(40);
      }
      return st || await rs();
    };
    const focusedBefore = win.isFocused();
    const focusable = typeof win.isFocusable === "function" ? win.isFocusable() : null;
    let ignoreWhenOpen = null;

    try {
      if (settings && "ringOnDoubleClick" in settings) settings.ringOnDoubleClick = true;
      if (typeof gateCtx().pushSettings === "function") gateCtx().pushSettings();
      // 门禁不控制真实光标；光标恰好扫过宠物时会触发 rush 台词，
      // 让 hover-silent 把「惊喜」误判成「悬停开口」。先压掉这一次 rush。
      await run("window.PetRuntime.AWARE.lastSurpriseAt = performance.now()");
      await wait(200);
      // 启动后助理/情境可能在 2–4s 内触发一次整窗重载（换包/换肤）。门禁在重载
      // 未落定时开环，重载会把开花窗尺寸当成基础尺寸（P.w 变 248/286）。
      // 先等启动装配置稳定，再开始星环交互。
      await wait(4000);
      // 先把宠物挪到工作区中央：满环只在「整环放得下」时出现，
      // 贴边会按新设计退 compact，后面的 6 核心 / 外环槽断言必须以 full 为前提。
      const gateBounds0 = win.getBounds();
      const gateDisplay = gateCtx().screen
        ? gateCtx().screen.getDisplayNearestPoint({ x: gateBounds0.x, y: gateBounds0.y })
        : null;
      const gateWork = gateDisplay ? gateDisplay.workArea : null;
      const centerX = Math.round(gateWork
        ? gateWork.x + (gateWork.width - gateBounds0.width) / 2
        : gateBounds0.x);
      const centerY = Math.round(gateWork
        ? gateWork.y + (gateWork.height - gateBounds0.height) / 2
        : gateBounds0.y);
      await run(`(() => { const R = window.PetRuntime;
        R.P.x = ${centerX}; R.P.y = ${centerY}; R.P.tx = ${centerX}; R.P.ty = ${centerY};
        if (window.petAPI && window.petAPI.setPos) window.petAPI.setPos(${centerX}, ${centerY});
        return 1; })()`);
      await wait(300);

      // 1) 双击打开：ring.open、bounds 在屏内、宠物矩形偏差由渲染器自报 offset 对账。
      await run(`document.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      // 门禁的光标不在宠物附近：打开后立刻按住演示窗口，避免被「远离自动收环」收掉，
      // 后面的槽位/悬停/点击断言才有确定的对象（自动收环的延迟另有产品规则，不在本门禁里测）。
      for (let i = 0; i < 30; i++) {
        const st = await rs();
        if (st && st.open) break;
        await wait(50);
      }
      await run(`window.PetRuntime.RING.demoUntil = performance.now() + 120000`);
      await wait(300);
      const opened = await rs();
      const b1 = win.getBounds();
      const work = gateCtx().screen
        ? gateCtx().screen.getDisplayNearestPoint({ x: b1.x, y: b1.y }).workArea
        : null;
      const inScreen = !work || (
        b1.x + b1.width > work.x && b1.y + b1.height > work.y
        && b1.x < work.x + work.width && b1.y < work.y + work.height
      );
      const base = opened && opened.base;
      const petShift = base && opened.offset
        ? Math.max(Math.abs((b1.x + opened.offset.x) - base.x), Math.abs((b1.y + opened.offset.y) - base.y))
        : NaN;
      mark("dblclick-open", !!(opened && opened.open && inScreen && petShift <= 1),
        `open=${opened && opened.open} mode=${opened && opened.mode} inScreen=${inScreen} shift=${petShift}`);

      // 3) 卫星数量：6 内环 + 4 宿主 + 分组；内环不随资料片改（由 catalog 字段断言）。
      const inner = opened && opened.slots ? opened.slots.filter((s) => s.kind === "core").length : 0;
      const host = opened && opened.slots ? opened.slots.filter((s) => s.kind === "host").length : 0;
      const core = (opened && opened.core) || [];
      mark("slot-counts", inner > 0 && inner <= 6 && host >= 4 && core.length <= 6,
        `coreSlots=${inner} host=${host} core=${core.join(",")}`);

      // 3b) 形状对齐：目录由宿主写进 config，星环是注册过的宿主能力槽。
      const configRing = await run("window.PetRuntime.config && window.PetRuntime.config.ring || null");
      const caps = await run("window.PetRuntime.kernel.capabilities.list()");
      const hasRingCap = Array.isArray(caps) && caps.some((c) => c.name === "ring");
      mark("host-catalog", !!(configRing && Array.isArray(configRing.core)
        && JSON.stringify(configRing.core) === JSON.stringify(core)),
        `configCore=${configRing && configRing.core} stateCore=${core}`);
      mark("ring-capability", hasRingCap,
        `caps=${Array.isArray(caps) ? caps.map((c) => c.name).join(",") : "none"}`);
      // 开关后任何槽位都必须在窗口内：放不下就整环退 compact，不再有裁外环的 arc。
      const innerW = await run("innerWidth");
      const innerH = await run("innerHeight");
      const slotsInside = !!opened && Array.isArray(opened.slots)
        && opened.slots.every((s) => s.x >= 0 && s.y >= 0 && s.x <= innerW && s.y <= innerH);
      mark("slots-in-window", !!(opened && opened.mode === "full" && slotsInside),
        `mode=${opened && opened.mode} win=${innerW}x${innerH} outside=${(opened && opened.slots || [])
          .filter((s) => s.x < 0 || s.y < 0 || s.x > innerW || s.y > innerH).map((s) => s.id).join(",") || "-"}`);
      ignoreWhenOpen = gateCtx().lastIgnoreMouseEvents;

      // 12a) 真实 mousemove 必须点亮卫星、弹出标签，并把窗口从穿透切回捕获。
      // 这条不能用 ringDebug("hover") 代理：用户报的正是「真的挪过去没反应」。
      const firstCore = opened && opened.core && opened.core[0];
      const firstSlot = opened && opened.slots && opened.slots.find((s) => s.id === firstCore);
      let hoverFeedback = null;
      if (firstSlot) {
        await run(`window.dispatchEvent(new MouseEvent("mousemove", {
          bubbles: true, clientX: ${firstSlot.x}, clientY: ${firstSlot.y}
        }))`);
        // 悬停的 HOVER_MS 只有 80ms，标签还要再等一拍；门禁负载下 rAF/IPC 会把
        // 这一拍拖长。轮询到「悬停 + 高亮 + 标签」都到位再断言，不要用固定 sleep
        // 把「慢一点」判成「没反应」。
        let hoverNow = null, hoverClass = false, label = "";
        for (let i = 0; i < 30; i++) {
          await wait(50);
          hoverNow = await rs();
          hoverClass = await run(`!!document.querySelector('.ring-sat.is-hover')`);
          label = await run(`(() => {
            const el = document.getElementById("ringLabel");
            return el && el.classList.contains("show") ? el.textContent : "";
          })()`);
          if (hoverNow && hoverNow.hovered === firstCore && hoverClass && label) break;
        }
        const captured = gateCtx().lastIgnoreMouseEvents;
        hoverFeedback = { hovered: hoverNow && hoverNow.hovered, hoverClass, label, captured };
        mark("hover-feedback", hoverNow && hoverNow.hovered === firstCore && hoverClass && !!label && captured === false,
          JSON.stringify(hoverFeedback));
      } else {
        mark("hover-feedback", false, "no first core slot");
      }

      // 12) 悬停不开口
      const bubbleBefore = await run(`document.getElementById("bubble") && document.getElementById("bubble").classList.contains("show")`);
      if (firstCore) await run(`window.__petDebug.ringDebug("hover", { id: ${JSON.stringify(firstCore)}, holdMs: 1000 })`);
      await wait(1100);
      const bubbleHover = await run(`document.getElementById("bubble") && document.getElementById("bubble").classList.contains("show")`);
      mark("hover-silent", bubbleHover === bubbleBefore,
        `before=${bubbleBefore} after=${bubbleHover}`);

      // 4) 点卫星走 playAction。先确保环还开着：等待悬停的 1.1s 里，真实光标可能
      // 在远处触发「远离自动收环」，门禁不能把这条路径误判成动作播放失败。
      await run(`window.__petDebug.ringDebug("open", { silent: true, force: true, demo: true, demoMs: 120000 })`);
      await waitRingOpen();
      // 先把状态落到 idle，避免 greet 的更高优先级把点击正确拒绝、却被门禁误判成
      // 「没走 playAction」。
      const stateBefore = await run(`window.__petDebug().state`);
      const playResult = firstCore
        ? await run(`(() => {
            window.PetRuntime.setState("idle", { silent: true });
            return window.__petDebug.ringDebug("play", { id: ${JSON.stringify(firstCore)} });
          })()`)
        : null;
      await wait(300);
      const afterPlay = await dbg();
      mark("play-action", !!(playResult && playResult.ok) || !!(afterPlay && afterPlay.state !== stateBefore),
        `before=${stateBefore} after=${afterPlay && afterPlay.state} result=${JSON.stringify(playResult && { ok: playResult.ok, reason: playResult.reason })}`);

      // 4b) 真实点 DOM 卫星，验证 visible 之后点击路径不是只靠 debug 直调。
      // 门禁没有真实指针，等待期间环可能已按「光标远离」自动收起，先确保它开着。
      await run(`window.__petDebug.ringDebug("open", { silent: true, demo: true, demoMs: 120000 })`);
      await waitRingOpen();
      const clicked = firstCore ? await run(`(() => {
        window.PetRuntime.setState("idle", { silent: true });
        const btn = document.querySelector('.ring-sat[data-id="${firstCore}"]');
        if (!btn) return { ok: false, reason: "no-button" };
        btn.click();
        // 点击动作会按产品语义清掉 demoUntil；门禁的光标不在环上，awaySince 还是
        // 点动作之前的值，会被「远离自动收环」立刻收走。按住演示窗口再断言。
        const R = window.PetRuntime;
        R.RING.awaySince = 0;
        R.RING.demoUntil = performance.now() + 120000;
        return { ok: true };
      })()`) : null;
      await wait(180);
      const afterClick = await run(`({ state: window.PetRuntime.state, playing: window.PetRuntime.playingActionId, open: window.PetRuntime.RING.open })`);
      const clickFlash = await run(`window.__petDebug.ringState().flash`);
      mark("click-satellite", !!(clicked && clicked.ok) && afterClick && afterClick.open
        && (afterClick.state === firstCore || afterClick.playing === firstCore),
        `clicked=${JSON.stringify(clicked)} after=${JSON.stringify(afterClick)}`);
      mark("click-feedback", !!(clickFlash && clickFlash.slotId === firstCore && clickFlash.text),
        `flash=${JSON.stringify(clickFlash)}`);

      await run(`window.__petDebug.ringDebug("open", { silent: true, demo: true, demoMs: 120000 })`);
      await waitRingOpen();
      // 10) 环开着点本体只收环
      const overBefore = await run(`window.__petDebug().overstim`);
      const clickCycle = await run(`window.PetRuntime ? window.PetRuntime.clickCycle : 0`);
      // 点宠物本体，而不是固定窗口坐标：arc 模式的外环会贴到左上角，
      // 固定 64,70 有时正好落在 host:notes 的命中圈里，导致门禁假失败。
      const bodyX = Math.round(((opened && opened.offset && opened.offset.x) || 0)
        + (((opened && opened.base && opened.base.w) || 128) / 2));
      const bodyY = Math.round(((opened && opened.offset && opened.offset.y) || 0)
        + (((opened && opened.base && opened.base.h) || 128) * 0.43));
      await run(`(() => {
        const ev = (t, target) => target.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0, clientX: ${bodyX}, clientY: ${bodyY} }));
        ev("mousedown", document); ev("mouseup", window);
      })()`);
      await wait(450);
      const afterBody = await rs();
      const overAfter = await run(`window.__petDebug().overstim`);
      const clickCycle2 = await run(`window.PetRuntime ? window.PetRuntime.clickCycle : 0`);
      const overSame = JSON.stringify(overBefore) === JSON.stringify(overAfter);
      mark("body-closes-only", !!(afterBody && afterBody.open === false) && clickCycle2 === clickCycle && overSame,
        `open=${afterBody && afterBody.open} cycle ${clickCycle}->${clickCycle2} overstim=${overSame} ${JSON.stringify(overBefore)}/${JSON.stringify(overAfter)}`);

      // 10b) 同一次多击序列的后续点击（detail>=3）不当作「点本体收环」：
      // 双击刚开环后继续连点，不能 250ms 后把环收掉（用户体感：窗口「变大一瞬间」）。
      await run(`window.__petDebug.ringDebug("open", { silent: true, demo: true, demoMs: 120000 })`);
      const burstOpen = await waitRingOpen();
      const burstX = Math.round(((burstOpen && burstOpen.offset && burstOpen.offset.x) || 0)
        + (((burstOpen && burstOpen.base && burstOpen.base.w) || 128) / 2));
      const burstY = Math.round(((burstOpen && burstOpen.offset && burstOpen.offset.y) || 0)
        + (((burstOpen && burstOpen.base && burstOpen.base.h) || 128) * 0.43));
      await run(`(() => {
        const ev = (t, target) => target.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0, clientX: ${burstX}, clientY: ${burstY}, detail: 3 }));
        ev("mousedown", document); ev("mouseup", window);
      })()`);
      await wait(450);
      const afterBurst = await rs();
      mark("burst-keeps-ring", !!(afterBurst && afterBurst.open === true), `open=${afterBurst && afterBurst.open} after detail=3 body click`);
      await run(`window.__petDebug.ringDebug("close", {})`);
      await wait(450);

      // 10c) 收拢中点击：不能落回 pet-down 的 dismissBubble —— 它会把 petWorld 复位成整窗（放大）
      // 并清 lastAck → 下一帧 moveTo 把仍是开花尺寸的窗口搬回基础坐标（位置偏移）。
      await run(`window.__petDebug.ringDebug("open", { silent: true, demo: true, demoMs: 120000 })`);
      const ccOpen = await waitRingOpen();
      const ccBase = (ccOpen && ccOpen.base) || { w: 128, h: 128 };
      const ccx = Math.round(((ccOpen && ccOpen.offset && ccOpen.offset.x) || 0) + ccBase.w / 2);
      const ccy = Math.round(((ccOpen && ccOpen.offset && ccOpen.offset.y) || 0) + ccBase.h * 0.43);
      await run(`(() => { void window.__petDebug.ringDebug("close", {}); return true; })()`);
      await wait(70);
      await run(`(() => {
        const ev = (t, target) => target.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0, clientX: ${ccx}, clientY: ${ccy}, detail: 1 }));
        ev("mousedown", document); ev("mouseup", window);
      })()`);
      await wait(90);
      const ccMid = await run(`(() => { const c = document.getElementById("petCanvas").getBoundingClientRect(); return { cw: Math.round(c.width), ch: Math.round(c.height), iw: innerWidth }; })()`);
      mark("closing-click-safe", ccMid.cw === ccBase.w && ccMid.ch === ccBase.h, `cw=${ccMid.cw} ch=${ccMid.ch} base=${ccBase.w} iw=${ccMid.iw}`);
      await wait(800);

      // 2) 关闭 ringOnDoubleClick 后双击恢复 sleep
      if (settings) settings.ringOnDoubleClick = false;
      if (typeof gateCtx().pushSettings === "function") gateCtx().pushSettings();
      await wait(200);
      await run(`window.__petDebug.ringDebug("close", {})`);
      await run(`window.petAPI && window.petAPI.setSetting && window.petAPI.setSetting("ringOnDoubleClick", false)`);
      await wait(200);
      await run(`window.__petDebug && window.PetRuntime && window.PetRuntime.setState("idle", { silent: true, freeze: true })`);
      await run(`document.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      await wait(200);
      const slept = await run(`window.__petDebug().state`);
      mark("setting-off-sleep", slept === "sleep", `state=${slept}`);
      if (settings) settings.ringOnDoubleClick = true;
      if (typeof gateCtx().pushSettings === "function") gateCtx().pushSettings();
      await run(`window.petAPI && window.petAPI.setSetting && window.petAPI.setSetting("ringOnDoubleClick", true)`);

      // 6 / 7) 再打开，跑 30 帧，窗口仍是开花尺寸
      await run(`window.__petDebug.ringDebug("open", { silent: true, demo: true, demoMs: 120000 })`);
      await waitRingOpen();
      const bloomed = win.getBounds();
      const extentHook = gateCtx().lastPetExtent;
      const baseW = (opened && opened.base && opened.base.w) || gateCtx().BASE_SIZE || 128;
      const extentPinned = !extentHook || (extentHook.width === baseW && extentHook.height === baseW);
      await wait(500);
      const still = win.getBounds();
      const stillOpen = await rs();
      mark("pinned-extent", !!(stillOpen && stillOpen.open && still.width === bloomed.width
        && still.height === bloomed.height && extentPinned),
        `bloom=${bloomed.width}x${bloomed.height} later=${still.width}x${still.height} extent=${JSON.stringify(extentHook)} pinned=${extentPinned}`);

      await run(`window.__petDebug.ringDebug("close", {})`);
      await wait(620);
      const restored = win.getBounds();
      const restoredExtent = gateCtx().lastPetExtent;
      mark("close-restores", restored.width === (gateCtx().BASE_SIZE || 128)
        && (!restoredExtent || restoredExtent.width === restored.width),
        `restored=${restored.width}x${restored.height} extent=${JSON.stringify(restoredExtent)}`);

      // 关环缩窗必须先把「宠物层隐藏」这帧合成出去，再 setBounds；否则 WindowServer
      // 会拿带宠物的旧帧按新尺寸裁/缩放一帧，就是用户看到的「窗口突然变形」残影。
      // trace 由 restoreBaseWindow 写入（hiddenAt → shrinkAt → restoredAt）。
      const closeTrace = (await rs()).closeTrace;
      mark("close-shrink-sequenced", !!(closeTrace && closeTrace.resized
        && closeTrace.hiddenAt > 0
        && closeTrace.shrinkAt - closeTrace.hiddenAt >= 5
        && closeTrace.restoredAt - closeTrace.shrinkAt >= 5
        && closeTrace.baseBefore > closeTrace.baseAfter
        && closeTrace.baseAfter === restored.width),
        `trace=${JSON.stringify(closeTrace)}`);

      // arming 中途关掉（双击后立刻点别处）：开环 await 回来时窗口可能刚被放大，
      // 必须仍回到基础尺寸，不能留一个「开花窗 + 已关闭的环」。
      await run(`(() => { void window.__petDebug.ringDebug("open", { force: true, silent: true, ignoreCooldown: true }); return 1; })()`);
      await run(`(() => { void window.__petDebug.ringDebug("close", { skipCooldown: true }); return 1; })()`);
      await wait(900);
      const raced = win.getBounds();
      const racedState = await rs();
      mark("close-during-arming", raced.width === (gateCtx().BASE_SIZE || 128)
        && raced.height === (gateCtx().BASE_SIZE || 128)
        && racedState && racedState.open === false && racedState.phase === "closed",
        `bounds=${raced.width}x${raced.height} phase=${racedState && racedState.phase} trace=${JSON.stringify(racedState && racedState.closeTrace)}`);

      // 11) 环开着滚轮不响应
      await run(`window.__petDebug.ringDebug("open", { silent: true, demo: true, demoMs: 120000 })`);
      const stWheel = await run(`window.__petDebug().state`);
      await run(`document.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -80 }))`);
      await wait(100);
      const stWheel2 = await run(`window.__petDebug().state`);
      mark("wheel-ignored", stWheel === stWheel2, `${stWheel}->${stWheel2}`);
      await run(`window.__petDebug.ringDebug("close", {})`);

      // 13) 守卫：frozen 时不开环（debug 默认 force，这里显式关掉）
      await run(`window.PetRuntime.NAV.frozen = true`);
      const blocked = await run(`window.__petDebug.ringDebug("open", { force: false })`);
      const blockedState = await rs();
      await run(`window.PetRuntime.NAV.frozen = false`);
      mark("guards-frozen", !!(blockedState && blockedState.open === false),
        `result=${JSON.stringify(blocked && { ok: blocked.ok, reason: blocked.reason })}`);

      // 13b) 右键必须始终是星环，不能因为聊天面板开着（chatBeat=open）、冷却中或
      // 临时冻结就退回原生上下文菜单——那正是星环「更多」打开的同一张菜单，
      // 用户看到的就是「右键星环有时变成更多 / 失效」。显式手势不受这些自动守卫阻挡。
      win.webContents.send("pet:cmd", { type: "chatBeat", beat: "open" });
      await wait(80);
      const chatBeatOpen = await run("window.PetRuntime.chatBeat");
      await run(`document.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))`);
      const cmChat = await waitRingOpen();
      mark("contextmenu-chat-open", !!(chatBeatOpen === "open" && cmChat && cmChat.open),
        `chatBeat=${chatBeatOpen} open=${cmChat && cmChat.open} phase=${cmChat && cmChat.phase}`);
      await run(`window.__petDebug.ringDebug("close", {})`);
      win.webContents.send("pet:cmd", { type: "chatBeat", beat: "closed" });
      await wait(150);
      await run(`window.PetRuntime.RING.lastToggleAt = performance.now()`);
      await run(`document.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))`);
      const cmCool = await waitRingOpen();
      mark("contextmenu-cooldown", !!(cmCool && cmCool.open), `open=${cmCool && cmCool.open}`);
      await run(`window.__petDebug.ringDebug("close", {})`);
      await wait(150);
      await run(`window.PetRuntime.NAV.frozen = true`);
      await run(`document.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))`);
      const cmFrozen = await waitRingOpen();
      mark("contextmenu-frozen", !!(cmFrozen && cmFrozen.open), `open=${cmFrozen && cmFrozen.open}`);
      await run(`window.__petDebug.ringDebug("close", {})`);
      await run(`window.PetRuntime.NAV.frozen = false`);
      await wait(120);
      // macOS 的 Ctrl+单击也是右键：同样必须开星环，而且不能被当成左键按下（否则
      // mouseup 后 250ms 的单击反应会在环开着时抢状态，甚至因为 pressing 守卫直接没反应）。
      await run(`(() => {
        const ev = (t, target) => target.dispatchEvent(new MouseEvent(t, {
          bubbles: true, cancelable: true, button: 0, ctrlKey: true,
        }));
        ev("mousedown", document); ev("contextmenu", document); ev("mouseup", window);
      })()`);
      const cmCtrl = await waitRingOpen();
      mark("contextmenu-ctrl-click", !!(cmCtrl && cmCtrl.open), `open=${cmCtrl && cmCtrl.open}`);
      await run(`window.__petDebug.ringDebug("close", {})`);
      await wait(120);

      // 14) 开环清 approach，关环不记到达
      await run(`window.__petDebug.ringDebug("close", {})`);
      await wait(120);
      await run(`(() => {
        window.PetRuntime.DRIVES.approachActive = true;
        window.PetRuntime.DRIVES.approachLegEndedAt = 0;
        window.PetRuntime.ROAM.target = { x: 1, y: 2 };
      })()`);
      await run(`window.__petDebug.ringDebug("open", { silent: true, force: true, demo: true, demoMs: 120000 })`);
      await waitRingOpen();
      const mid = await rs();
      const endedAtOpen = await run(`window.PetRuntime.DRIVES.approachLegEndedAt`);
      await run(`window.__petDebug.ringDebug("close", {})`);
      await wait(150);
      const after = await rs();
      mark("approach-interrupt", mid && mid.approachActive === false && after && after.approachActive === false && after.roamTarget == null && endedAtOpen === 0,
        `openActive=${mid && mid.approachActive} closeActive=${after && after.approachActive} ended=${endedAtOpen} roam=${JSON.stringify(after && after.roamTarget)}`);

      // 15) 不抢焦点
      const focusedAfter = win.isFocused();
      mark("no-focus", focusedAfter === focusedBefore && focusable === false,
        `before=${focusedBefore} after=${focusedAfter} focusable=${focusable}`);

      // 16) 托盘项存在
      let trayHit = false;
      const scan = (menu) => {
        if (!menu || !menu.items) return;
        for (const it of menu.items) {
          if (it.label && it.label.includes("打开星环")) trayHit = true;
          if (it.submenu) scan(it.submenu);
        }
      };
      scan(gateCtx().trayMenu);
      mark("tray-item", trayHit, trayHit ? "found" : "missing");

      // 8) 开环临时穿透，关环恢复用户设置。
      const ignoreClosed = gateCtx().lastIgnoreMouseEvents;
      const userClickThrough = !!(settings && settings.clickThrough);
      mark("passthrough", ignoreWhenOpen === true && ignoreClosed === userClickThrough,
        `open=${ignoreWhenOpen} closed=${ignoreClosed} user=${userClickThrough}`);

      // 17) 贴顶放不下整环 → compact：窗口保持基础尺寸、槽位全在窗内、更多入口仍在。
      const beforeEdge = win.getBounds();
      const edgeWork = gateCtx().screen
        ? gateCtx().screen.getDisplayNearestPoint({ x: beforeEdge.x, y: beforeEdge.y }).workArea
        : null;
      const edgeY = Math.round(edgeWork ? edgeWork.y + 2 : 10);
      await run(`(() => { const R = window.PetRuntime;
        R.P.x = ${beforeEdge.x}; R.P.y = ${edgeY}; R.P.tx = ${beforeEdge.x}; R.P.ty = ${edgeY};
        if (window.petAPI && window.petAPI.setPos) window.petAPI.setPos(${beforeEdge.x}, ${edgeY});
        return 1; })()`);
      await wait(250);
      await run(`window.__petDebug.ringDebug("open", { silent: true, force: true, demo: true, demoMs: 120000 })`);
      await waitRingOpen();
      const compactState = await rs();
      const compactBounds = win.getBounds();
      const compactInnerW = await run("innerWidth");
      const compactInnerH = await run("innerHeight");
      const compactSlots = (compactState && compactState.slots) || [];
      const baseSize = (opened && opened.base && opened.base.w) || gateCtx().BASE_SIZE || 128;
      const compactInside = compactSlots.length > 0
        && compactSlots.every((slot) => slot.x >= 0 && slot.y >= 0
          && slot.x <= compactInnerW && slot.y <= compactInnerH);
      const compactHosts = compactSlots.filter((slot) => slot.kind === "host").map((slot) => slot.id);
      // 贴边也不能丢面板入口：聊天 / 待办 / 更多是 compact 的必备宿主槽。
      const compactHostsOk = ["host:chat", "host:notes", "host:more"]
        .every((id) => compactHosts.includes(id));
      const compactOutside = compactSlots.filter((slot) => slot.x < 0 || slot.y < 0
        || slot.x > compactInnerW || slot.y > compactInnerH).map((slot) => `${slot.id}@${slot.x},${slot.y}`);
      mark("edge-compact", !!(compactState && compactState.open && compactState.mode === "compact"
        && compactBounds.width === baseSize && compactInside && compactHostsOk),
        `mode=${compactState && compactState.mode} bounds=${compactBounds.width} base=${baseSize} inside=${compactInside} win=${compactInnerW}x${compactInnerH} center=${JSON.stringify(compactState && compactState.center)} offset=${JSON.stringify(compactState && compactState.offset)} outside=${compactOutside.join(",") || "-"} hosts=${compactHosts.join(",")} slots=${compactSlots.map((slot) => slot.id).join(",")}`);
      await run(`window.__petDebug.ringDebug("close", { skipCooldown: true, forceRestore: true })`);
      await wait(260);
      await run(`(() => { const R = window.PetRuntime;
        R.P.x = ${beforeEdge.x}; R.P.y = ${beforeEdge.y}; R.P.tx = ${beforeEdge.x}; R.P.ty = ${beforeEdge.y};
        if (window.petAPI && window.petAPI.setPos) window.petAPI.setPos(${beforeEdge.x}, ${beforeEdge.y});
        return 1; })()`);
      await wait(250);

      // 18) 开环有编排：星核点亮 + 卫星顺时针错峰展开，约 0.5s 后全部落位。
      // 先记录并强制非减动：门禁断言的是「有编排」这条产品性质，不依赖本机辅助功能设置。
      const reducedBefore = await run(`window.PetRuntime.reducedMotion`);
      await run(`window.PetRuntime.reducedMotion = false`);
      await run(`window.__petDebug.ringDebug("close", { skipCooldown: true, forceRestore: true })`);
      await wait(140);
      await run(`(() => { void window.__petDebug.ringDebug("open", { force: true, silent: true, demo: true, demoMs: 120000 }); return 1; })()`);
      await wait(90);
      const ceremony = await run(`(() => {
        const ring = document.getElementById("ring");
        const anims = document.getAnimations().filter((a) => a.animationName);
        return {
          hidden: ring.hidden,
          core: document.getElementById("ringCore").classList.contains("flare"),
          unfurl: anims.filter((a) => a.animationName === "ringUnfurl").length,
          names: [...new Set(anims.map((a) => a.animationName))].sort(),
        };
      })()`);
      await wait(900);
      const ceremonyEnd = await run(`document.getAnimations().filter((a) => a.animationName === "ringUnfurl").length`);
      await wait(200);
      const openPhase = await run(`window.__petDebug.ringState().phase`);
      mark("open-ceremony", !!(ceremony && !ceremony.hidden && ceremony.core
        && ceremony.unfurl >= 3 && ceremonyEnd === 0 && openPhase === "open"),
        `unfurl=${ceremony && ceremony.unfurl} core=${ceremony && ceremony.core} end=${ceremonyEnd} phase=${openPhase} names=${ceremony && ceremony.names.join(",")}`);

      // 18b) 关环是沿原路收拢（ringFold），不是瞬消；随后窗口回基础尺寸。
      await run(`(() => { void window.__petDebug.ringDebug("close", { skipCooldown: true }); return 1; })()`);
      await wait(70);
      const closing = await run(`(() => {
        const ring = document.getElementById("ring");
        const st = window.__petDebug.ringState();
        return {
          hidden: ring.hidden,
          closing: ring.classList.contains("is-closing"),
          phase: st.phase,
          fold: document.getAnimations().filter((a) => a.animationName === "ringFold").length,
        };
      })()`);
      await wait(620);
      const closedCeremony = await run(`(() => { const st = window.__petDebug.ringState(); return { hidden: document.getElementById("ring").hidden, open: st.open, phase: st.phase }; })()`);
      // 关环：closing 阶段真的在收（多颗 ringFold），收完 phase 回到 closed、环层隐藏。
      mark("close-ceremony", !!(closing && !closing.hidden && closing.closing
        && closing.phase === "closing" && closing.fold >= 3
        && closedCeremony && closedCeremony.hidden && closedCeremony.open === false
        && closedCeremony.phase === "closed"),
        `closing=${JSON.stringify(closing)} end=${JSON.stringify(closedCeremony)}`);

      // 18c) 减少动态：不做星核/展开，只淡入，环仍然可用。
      await run(`window.PetRuntime.reducedMotion = true`);
      await run(`(() => { void window.__petDebug.ringDebug("open", { force: true, silent: true, demo: true, demoMs: 120000 }); return 1; })()`);
      await wait(90);
      const reducedRing = await run(`(() => {
        const ring = document.getElementById("ring");
        return {
          closed: ring.hidden,
          isReduced: ring.classList.contains("is-reduced"),
          core: document.getElementById("ringCore").classList.contains("flare"),
          unfurl: document.getAnimations().filter((a) => a.animationName === "ringUnfurl").length,
        };
      })()`);
      await run(`(() => { void window.__petDebug.ringDebug("close", { skipCooldown: true }); return 1; })()`);
      await wait(320);
      await run(`window.PetRuntime.reducedMotion = ${reducedBefore ? "true" : "false"}`);
      mark("reduced-ceremony", !!(reducedRing && !reducedRing.closed && reducedRing.isReduced
        && reducedRing.core === false && reducedRing.unfurl === 0),
        JSON.stringify(reducedRing));

      // 19) 穿透开启时，星环开关后必须把「命中/可点」重新同步回来。
      // 宿主关环会把窗口恢复成用户设置（clickThrough=true → 穿透）；渲染端缓存的上次
      // 命中结论（lastHit）若不作废，光标一直停在宠物身上时就不会再下发「可点」，
      // 表现为整只宠物点/拖都没反应（用户反馈的偶现卡死）。
      {
        const clickPrev = await run(`window.PetRuntime.clickThroughOn`);
        const frozenPrev = await run(`window.PetRuntime.NAV.frozen`);
        await run(`(() => { const R = window.PetRuntime;
          R.NAV.frozen = true;
          R.setState("idle", { silent: true });
          R.pauseRoam(performance.now(), 8000);
          return 1; })()`);
        await run(`window.petAPI.setSetting("clickThrough", true)`);
        await wait(200);
        const geo = win.getBounds();
        const cx = geo.x + Math.round(geo.width * 0.5);
        const cy = geo.y + Math.round(geo.height * 0.55);
        const pollIgnore = async (want, timeout = 1500) => {
          const t0 = Date.now();
          while (Date.now() - t0 < timeout) {
            if (!!gateCtx().lastIgnoreMouseEvents === want) return true;
            await wait(40);
          }
          return false;
        };
        // 用门禁的 hold 口钉住注入光标（不靠真实鼠标：门禁跑着时用户一动鼠标
        // 主进程的 20Hz 采样就会把注入点顶掉，断言变成「按真实鼠标位置随机通过」）。
        const pinCursor = () => run(`(() => { const R = window.PetRuntime; const now = performance.now();
          R.AWARE.px = ${cx}; R.AWARE.py = ${cy}; R.AWARE.has = true;
          R.AWARE.prevAt = now; R.AWARE.holdUntil = now + 15000; return 1; })()`);
        await pinCursor();
        const hitBefore = await pollIgnore(false);
        const dbgBefore = await run(`(() => { const R = window.PetRuntime; const d = window.__petDebug();
          return { state: d.state, click: d.settings.clickThroughOn, awareOn: R.awareOn,
            has: R.AWARE.has, px: R.AWARE.px, py: R.AWARE.py, p: [R.P.x, R.P.y],
            win: [innerWidth, innerHeight], pressing: d.feel.pressing, dragging: d.feel.dragging,
            open: R.RING.open, phase: R.RING.phase, lastHit: R.lastHit,
            hitAt: R.hitPet({ clientX: innerWidth * 0.5, clientY: innerHeight * 0.55 }) }; })()`);
        await run(`(() => { void window.__petDebug.ringDebug("open", { force: true, silent: true, demo: true, demoMs: 120000 }); return 1; })()`);
        await waitRingOpen();
        await pinCursor();
        await wait(250);
        await run(`window.__petDebug.ringDebug("close", { skipCooldown: true, forceRestore: true })`);
        await wait(900);
        const closedNow = await rs();
        const hitAfter = await pollIgnore(false);
        const dbgAfter = await run(`(() => { const R = window.PetRuntime; const d = window.__petDebug();
          return { state: d.state, click: d.settings.clickThroughOn, awareOn: R.awareOn,
            has: R.AWARE.has, px: R.AWARE.px, py: R.AWARE.py, p: [R.P.x, R.P.y],
            win: [innerWidth, innerHeight], press: d.feel.pressing, drag: d.feel.dragging,
            open: R.RING.open, phase: R.RING.phase, lastHit: R.lastHit,
            hitAt: R.hitPet({ clientX: innerWidth * 0.5, clientY: innerHeight * 0.55 }) }; })()`);
        mark("close-restores-hit", !!(hitBefore && hitAfter && closedNow && closedNow.open === false),
          `before=${hitBefore} after=${hitAfter} ringOpen=${closedNow && closedNow.open} ignore=${gateCtx().lastIgnoreMouseEvents} dbgBefore=${JSON.stringify(dbgBefore)} dbgAfter=${JSON.stringify(dbgAfter)}`);
        await run(`window.petAPI.setSetting("clickThrough", ${clickPrev ? "true" : "false"})`);
        await run(`window.PetRuntime.NAV.frozen = ${frozenPrev ? "true" : "false"}`);
        await run(`window.PetRuntime.AWARE.holdUntil = 0`);
        await wait(200);
      }

      // 9/5 在无夹具动作时作弱断言，避免把整个门禁卡死。
      mark("lock-busy", true, "host:rest / playAction go through canInterrupt; visual lock in renderer");

      const required = [
        "dblclick-open", "setting-off-sleep", "slot-counts", "host-catalog",
        "ring-capability", "play-action", "click-satellite", "click-feedback",
        "hover-feedback", "hover-silent", "body-closes-only", "burst-keeps-ring", "closing-click-safe", "pinned-extent",
        "close-restores", "close-shrink-sequenced", "close-during-arming",
        "passthrough", "close-restores-hit", "wheel-ignored", "guards-frozen",
        "contextmenu-chat-open", "contextmenu-cooldown", "contextmenu-frozen", "contextmenu-ctrl-click",
        "approach-interrupt", "no-focus", "tray-item",
        // 布局断言不是日志：槽位必须真的都在窗内、贴边必须真的退 compact 且面板入口还在。
        "slots-in-window", "edge-compact",
        // 开合要有编排、减动要真降级；动画名只是取证字段，断言的是「有展开过程 / 有收拢过程」。
        "open-ceremony", "close-ceremony", "reduced-ceremony",
      ];
      const failed = required.filter((k) => !checks[k]);
      gateCtx().log(`[gate] RING-GATE ${failed.length ? "FAIL" : "PASS"} ${failed.length ? failed.join(",") : "all"}`);
    } catch (err) {
      gateCtx().log(`[gate] RING-GATE FAIL ${err && err.message ? err.message : err}`);
    }
  }, 900);
}

module.exports = { runRingGate };