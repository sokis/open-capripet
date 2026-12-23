// gates/stage.js — 第 33 项：入场 / 离场（启动落地、登录项淡入、隐藏、显示、退出）。
"use strict";
const { gateCtx } = require("./context.js");

function runStageGate() {
  const checks = {};
  const mark = (name, ok, detail) => {
    checks[name] = !!ok;
    gateCtx().log(`[gate] STAGE ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };

  setTimeout(async () => {
    const { win, wait, log } = gateCtx();
    // executeJavaScript 在页面还没就绪时可能同步抛出；转成 rejected promise，便于轮询。
    const run = (js) => Promise.resolve().then(() => win.webContents.executeJavaScript(js));
    const dbg = () => run("window.__petDebug ? window.__petDebug() : null").catch(() => null);
    const waitReady = async (timeout = 8000) => {
      const t0 = Date.now();
      const probe = `(() => {
        const rt = window.PetRuntime;
        return !!(rt && rt.config && rt.config.animations && rt.config.animations.land
          && rt.P && rt.P.ready && rt.stageEl && window.__petDebug);
      })()`;
      while (Date.now() - t0 < timeout) {
        const ok = await run(probe).catch(() => false);
        if (ok) return dbg();
        await wait(100);
      }
      return null;
    };
    const send = (msg) => win.webContents.send("pet:cmd", msg);
    const focusBefore = win.isFocused();

    try {
      const ready = await waitReady();
      if (!ready) throw new Error("renderer 未就绪（window.__petDebug 不可用）");
      // 1) 手动启动：land + 落差入场，500ms 后 greet。
      await run(`window.PetRuntime.setState("idle", { silent: true, freeze: true })`);
      await wait(80);
      send({ type: "enter", variant: "launch" });
      await wait(100);
      const launchMid = await dbg();
      mark("launch-land",
        !!(launchMid && launchMid.state === "land"
          && /\bentering\b/.test(launchMid.stageClasses || "")
          && /\blaunch\b/.test(launchMid.stageClasses || "")),
        `state=${launchMid && launchMid.state} class=${launchMid && launchMid.stageClasses}`);
      // 入场编排是 playStageAnim 里的 500ms 定时器：固定 wait(500) 再采样会和它同刻竞争，
      // 机器一忙就采到 land（假 FAIL，硬约束 6）。轮询到 greet 为止，断言含义不变：
      // 落地后必须收敛到招手，且 entering/launch 类必须摘掉。
      let launchDone = null;
      for (let i = 0; i < 25; i++) {
        launchDone = await dbg();
        if (launchDone && launchDone.state === "greet" && !/\bentering\b/.test(launchDone.stageClasses || "")) break;
        await wait(100);
      }
      mark("launch-greet",
        !!(launchDone && launchDone.state === "greet"
          && !/\bentering\b/.test(launchDone.stageClasses || "")),
        `state=${launchDone && launchDone.state} class=${launchDone && launchDone.stageClasses}`);

      // 2) 登录项启动：只淡入，不落地 / 不招手。
      await run(`window.PetRuntime.setState("idle", { silent: true, freeze: true })`);
      send({ type: "enter", variant: "login" });
      await wait(80);
      const loginMid = await dbg();
      mark("login-fade",
        !!(loginMid && loginMid.state === "idle"
          && /\bentering\b/.test(loginMid.stageClasses || "")
          && /\blogin\b/.test(loginMid.stageClasses || "")),
        `state=${loginMid && loginMid.state} class=${loginMid && loginMid.stageClasses}`);
      await wait(220);
      const loginDone = await dbg();
      mark("login-no-greet",
        !!(loginDone && loginDone.state === "idle"
          && !/\bentering\b/.test(loginDone.stageClasses || "")),
        `state=${loginDone && loginDone.state} class=${loginDone && loginDone.stageClasses}`);

      // 3) 隐藏：先招手，再缩淡；520ms 后窗口隐藏。
      // 「招手(0ms) → 加 leaving(240ms) → 缩窗(520ms)」是一条时序链，用固定 300ms
      // 采样去卡它，负载高时会假红（实测两连红两连绿）。改成各自轮询到出现：
      // 断言的性质不变（见过 greet、见过 leaving、窗口最终不可见），只是不再赌采样时刻。
      gateCtx().hidePetWindow();
      const poll = async (pred, timeout) => {
        const t0 = Date.now();
        while (Date.now() - t0 < timeout) {
          const d = await dbg();
          if (d && pred(d)) return d;
          await wait(40);
        }
        return null;
      };
      const hideGreet = await poll((d) => d.state === "greet", 600);
      const hideLeaving = await poll((d) => /\bleaving\b/.test(d.stageClasses || ""), 1600);
      for (let i = 0; i < 40 && win.isVisible(); i++) await wait(50);
      mark("hide-greet-fade",
        !!(hideGreet && hideLeaving && !win.isVisible()),
        `greet=${!!hideGreet} leaving=${!!hideLeaving} visible=${win.isVisible()}`);

      // 4) 显示：300ms 内放大淡入，同时 greet。
      gateCtx().showPetWindow();
      await wait(80);
      const showMid = await dbg();
      mark("show-greet",
        !!(showMid && showMid.state === "greet"
          && /\bentering\b/.test(showMid.stageClasses || "")
          && win.isVisible()),
        `state=${showMid && showMid.state} class=${showMid && showMid.stageClasses}`);

      // 5) 退出：sleep + 淡出；这里只验渲染器，不真的退出应用。
      send({ type: "quit" });
      await wait(100);
      const quit = await dbg();
      mark("quit-sleep",
        !!(quit && quit.state === "sleep"
          && /\bleaving\b/.test(quit.stageClasses || "")
          && /\bquit\b/.test(quit.stageClasses || "")),
        `state=${quit && quit.state} class=${quit && quit.stageClasses}`);

      // 6) 减少动态：120ms 淡入，不落地。
      await run(`window.PetRuntime.reducedMotion = true`);
      send({ type: "enter", variant: "launch" });
      await wait(80);
      const reduced = await dbg();
      mark("reduced-fade",
        !!(reduced && reduced.state !== "land"
          && /\breduced\b/.test(reduced.stageClasses || "")
          && /\bentering\b/.test(reduced.stageClasses || "")),
        `state=${reduced && reduced.state} class=${reduced && reduced.stageClasses}`);
      await run(`window.PetRuntime.reducedMotion = false`);

      // 7) 入场/离场不抢焦点。
      mark("no-focus", win.isFocused() === focusBefore,
        `before=${focusBefore} after=${win.isFocused()}`);

      const required = [
        "launch-land", "launch-greet", "login-fade", "login-no-greet",
        "hide-greet-fade", "show-greet", "quit-sleep", "reduced-fade", "no-focus",
      ];
      const failed = required.filter((k) => !checks[k]);
      log(`[gate] STAGE-GATE ${failed.length ? "FAIL" : "PASS"} ${failed.length ? failed.join(",") : "all"}`);
    } catch (err) {
      log(`[gate] STAGE-GATE FAIL ${err && err.message ? err.message : err}`);
    }
  }, 900);
}

module.exports = { runStageGate };
