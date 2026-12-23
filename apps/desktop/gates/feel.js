// gates/feel.js — 手感门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runFeelGate() {
  setTimeout(async () => {
    const { win, screen, wait, log, getCfg } = gateCtx();
    if (!win || win.isDestroyed()) return;
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] FEEL ${name} ${ok ? "PASS" : "FAIL"} ${detail}`);
    };
    const dbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true
    ).catch(() => null);
    const run = (code) => win.webContents.executeJavaScript(code, true).catch((e) => null);

    await wait(1200);
    // 1) 帧顺序：render 已连续跑过很多帧，且没有一次读到「render 之前的真值」不一致
    const base = await dbg();
    const feel0 = base && base.feel;
    mark("frame-coherent", !!feel0 && feel0.checks > 30 && feel0.mismatches === 0 && feel0.frameCoherent === true,
      `checks=${feel0 ? feel0.checks : "-"} mismatches=${feel0 ? feel0.mismatches : "-"}`);

    // 2) 按下即时压缩：mousedown 落地当帧 pressSquash 就 > 0（旧的要等 250ms 且只 set poke）
    const press = await run(`(async () => {
      const ev = (t, x, y) => new MouseEvent(t, { bubbles: true, cancelable: true,
        screenX: x, screenY: y, clientX: x, clientY: y, button: 0,
        buttons: t === 'mouseup' ? 0 : 1 });
      document.dispatchEvent(ev('mousedown', 120, 120));
      const d = window.__petDebug();
      window.dispatchEvent(ev('mouseup', 120, 120));
      return d && d.feel ? d.feel.pressSquash : -1;
    })()`);
    mark("press-immediate", typeof press === "number" && press > 0.15,
      `pressSquash=${press}`);

    // 3) 抛掷平滑：连续多帧同向 mousemove 后松手，探针应记录 >=3 个速度样本
    const toss = await run(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const ev = (t, x, y) => new MouseEvent(t, { bubbles: true, cancelable: true,
        screenX: x, screenY: y, clientX: x, clientY: y, button: 0,
        buttons: t === 'mouseup' ? 0 : 1 });
      let x = 100;
      document.dispatchEvent(ev('mousedown', x, 100));
      // 同帧连发：慢 runner 上 setTimeout(18) 会把样本间隔拉出 90ms 窗口，只剩 2 个样本。
      // 断言的是同向速度采样 >=3，不依赖真实帧间隔。
      for (let i = 0; i < 8; i++) { x += 22; window.dispatchEvent(ev('mousemove', x, 100)); }
      window.dispatchEvent(ev('mouseup', x, 100));
      const d = window.__petDebug();
      return d && d.feel ? d.feel.toss : null;
    })()`);
    mark("toss-smoothed", !!toss && toss.samples >= 3 && toss.vx > 0,
      `samples=${toss ? toss.samples : "-"} vx=${toss ? toss.vx : "-"} last=${toss ? toss.last : "-"}`);

    // 4) 游动中被鼠标冲近：强制 walk(冻结) 后注入「远处→近处」两次 pointer，
    //    state 不应被硬切成 cheer/rise，而是记进 pendingRush 排队。
    //    先等 700ms：press 测试那次点击埋了 250ms 的动作定时器、长按埋了 620ms
    //    定时器，不清干净会在 freeze 之后把 state 改成 cheer，污染本项断言。
    await wait(700);
    win.webContents.send("pet:cmd", { type: "state", state: "walk", dir: -1, freeze: true });
    await wait(260);
    const b = win.getBounds();
    // 先给一个远处基准点，建立 AWARE 的速度基线
    win.webContents.send("pointer:global", { x: b.x - 680, y: b.y + 60 });
    await wait(28);
    win.webContents.send("pointer:global", { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    await wait(120);
    const rush = await dbg();
    const rushOk = !!rush && (rush.state === "walk" || rush.state === "dash") && rush.feel && rush.feel.pendingRush === true;
    mark("rush-queued", rushOk,
      `state=${rush ? rush.state : "-"} pending=${rush && rush.feel ? rush.feel.pendingRush : "-"}`);

    // 5) v21 双击睡眠不被单击残留回调打断：从 idle 注入 dblclick 进 sleep，
    //    等 400ms（超过 250ms 单击回调）后必须仍在 sleep。旧逻辑会被切回 greet。
    win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: true });
    // 注意：PetRuntime.state 是「宠物当前状态」这个字符串（state.state），不是 store；
    // 之前往它上面写 ringOnDoubleClick 是空操作，这里以前只是因为 frozen 守卫把双击
    // 退化成 sleep 才碰巧通过。显式双击现在不再被守卫接管，必须真的关掉这个设置。
    await run(`window.PetRuntime.ringOnDoubleClick = false`);
    await wait(200);
    const dbl = await run(`(async () => {
      const ev = (t) => new MouseEvent(t, { bubbles: true, cancelable: true,
        screenX: 140, screenY: 140, clientX: 140, clientY: 140, button: 0 });
      // 模拟真实双击：两下 mouseup + 一个 dblclick
      document.dispatchEvent(ev('mousedown')); window.dispatchEvent(ev('mouseup'));
      document.dispatchEvent(ev('mousedown')); window.dispatchEvent(ev('mouseup'));
      document.dispatchEvent(ev('dblclick'));
      const at = window.__petDebug().state;
      await new Promise(r => setTimeout(r, 400));
      return { at, after: window.__petDebug().state };
    })()`);
    mark("dblclick-sleep", !!dbl && dbl.at === "sleep" && dbl.after === "sleep",
      `at=${dbl ? dbl.at : "-"} after400ms=${dbl ? dbl.after : "-"}`);
    await run(`window.PetRuntime.ringOnDoubleClick = true`);

    // 6) v21 空文本不弹空白气泡。主进程经 pet:cmd:bubbleProbe 直接调 showBubble 入口，
    //    确定性地验证「空文本守卫」；先推非空确认气泡机制在工作，再推空文本确认不弹。
    win.webContents.send("pet:cmd", { type: "bubbleProbe", text: "自检" });
    await wait(100);
    const withText = await run(`document.getElementById('bubble').classList.contains('show')`);
    await run(`document.getElementById('bubble').classList.remove('show')`);
    win.webContents.send("pet:cmd", { type: "bubbleProbe", text: "" });
    await wait(100);
    const withEmpty = await run(`document.getElementById('bubble').classList.contains('show')`);
    mark("no-empty-bubble", withText === true && withEmpty === false,
      `withText=${withText} withEmpty=${withEmpty}`);

    // 6.5) 掉头是「两拍」：先沿原航向刹住、站定，才翻面。
    // 以前速度还在巡航时就把 walkDir 翻过去，画面上是「朝旧方向滑着走却已经翻面」，
    // 而且刹车那几百 ms 还在朝新方向倒退。断言直接读渲染器每帧的 v 与 dir，
    // 不读配置：config 里写了刹车参数也不代表转身真的发生在零速点。
    const cfgFeel = getCfg();
    const cruise = cfgFeel.animations.walk.moveSpeed * cfgFeel.behaviors.roam.speedScale;
    const b1 = win.getBounds();
    const w1 = screen.getDisplayNearestPoint({ x: b1.x, y: b1.y }).workArea;
    const inward = b1.x < w1.x + w1.width / 2 ? 1 : -1;   // 先朝屏幕内侧走，两边都留余量
    const probeStart = `(() => {
      window.__feelProbe = { on: true, t: [], v: [], s: [], dir: [] };
      const tick = () => {
        const p = window.__feelProbe;
        if (!p || !p.on) return;
        const d = window.__petDebug && window.__petDebug();
        if (d) { p.t.push(performance.now()); p.v.push(d.v); p.s.push(d.state); p.dir.push(d.dir); }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return true;
    })()`;
    const probeStop = `(() => {
      const p = window.__feelProbe;
      if (!p) return null;
      p.on = false;
      return { t: p.t, v: p.v, s: p.s, dir: p.dir };
    })()`;
    const send = (c) => win.webContents.send("pet:cmd", c);

    win.webContents.send("pet:cmd", { type: "roam", to: inward, dist: 320 });
    await wait(900);                       // 先稳定巡航，再要求它在全速时掉头
    await run(probeStart);
    await wait(120);
    send({ type: "roam", to: -inward, dist: 320 });
    await wait(1100);
    const tr = await run(probeStop);
    const tv = (tr && tr.v) || [], td = (tr && tr.dir) || [], tt = (tr && tr.t) || [];
    let fi = -1;
    for (let i = 1; i < td.length; i++) if (td[i] !== td[i - 1]) { fi = i; break; }
    // 取翻转点附近的最小速度：翻转判定那一帧就已经在重新加速，
    // 单看 fi 这一帧会被采样相位抬高零点几个 px/s。
    const vFlip = fi > 0 ? Math.min(...tv.slice(Math.max(0, fi - 2), fi + 3)) : -1;
    // 这条断言要证的是「转身发生在零速点」：翻转瞬间速度必须已经落到 12% 巡航以下，
    // 翻转前是从巡航连续减下来的（不是一帧翻面），翻转后要能看到重新加速。
    // 旧实现是全速翻面（vAtFlip≈巡航），所以这条会红。
    const before = fi > 0 ? tv.slice(Math.max(0, fi - 30), fi) : [];
    let maxDrop = 0;
    for (let i = 1; i < before.length; i++) maxDrop = Math.max(maxDrop, before[i - 1] - before[i]);
    const after = fi > 0 ? tv.slice(fi, fi + 45) : [];
    const rise = after.length ? Math.max(...after) : 0;
    mark("turn-stops-first",
      fi > 0 && vFlip <= cruise * 0.12 && before.length >= 5 &&
      maxDrop <= cruise * 0.35 && rise >= cruise * 0.6,
      `vMinAtFlip=${vFlip.toFixed(2)}/${cruise.toFixed(1)} maxDrop=${maxDrop.toFixed(1)}` +
      ` riseAfter=${rise.toFixed(1)} want>=${(cruise * 0.6).toFixed(1)}` +
      ` samples=${td.length} at=${fi}`);

    // 6.6) 冲刺入口不能「钉住」：从巡航切 dash 时，速度要从当前值接上并继续加速，
    // 不是先掉到 0 再从 0 起步（旧包络 k 从 0 开始，实测在入口掉到个位数）。
    send({ type: "roam", to: inward, dist: 700 });
    await wait(900);
    await run(probeStart);
    await wait(120);
    send({ type: "dash", to: inward });
    await wait(750);
    const dd = await run(probeStop);
    const dv = (dd && dd.v) || [], ds = (dd && dd.s) || [];
    const di = ds.indexOf("dash");
    const preV = di > 0 ? dv[di - 1] : -1;
    // 入口 14 个采样（约 230ms @60Hz）里的最低速，必须仍在入口速度的 60% 以上
    const head = di > 0 ? dv.slice(di, di + 14) : [];
    const minV = head.length ? Math.min(...head) : -1;
    mark("dash-entry-no-stall", di > 2 && preV > cruise * 0.5 && minV >= preV * 0.6,
      `preV=${preV} minV=${minV.toFixed(1)} want>=${(preV * 0.6).toFixed(1)}` +
      ` samples=${head.length}`);

    // 复位，避免门禁进程残留冻结态
    win.webContents.send("pet:cmd", { type: "sync", unfreeze: true });

    const all = checks.every((c) => c.pass);
    log(`[gate] FEEL-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
  }, 3500);
}

module.exports = { runFeelGate };
