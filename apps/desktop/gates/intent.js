// gates/intent.js — 行为意图门禁（ADR 判据 2：让它「有理由地走」）。
//
// 这条门禁只测一件性质：**每一段路都能说出为什么，而且落点/到站反应与那个理由一致**。
// 它不测「好不好看」，也不测「多久该走一次」——那是驱力的活（--gate-drives）。
// 旧实现（随机取点、到站按概率乱抽）在这三条上必然失败，改前已实测红灯。
"use strict";
const { gateCtx } = require("./context.js");

function runIntentGate() {
  const { finishGate, win, screen, wait, log } = gateCtx();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] INTENT ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitDebug = async (pred, timeout = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(120);
    }
    return null;
  };
  const send = (c) => win.webContents.send("pet:cmd", c);
  const forceIdle = async () => {
    // 先冻住漫游再回 idle：否则 idle 后自主漫游可能抢在下一条 roamGoal 之前起步，
    // forceGoal 只能等下一段路才生效，nest 断言会偶发 "no-goal"（首次全量门禁实测）。
    // 后续 roamGoal 的 now:true 自己会解冻并启动，不影响其它断言。
    send({ type: "state", state: "idle", freeze: true });
    await waitDebug((d) => d.state === "idle", 3000);
  };
  const js = (code) => win.webContents.executeJavaScript(code, true).catch(() => null);
  const driveDebug = (name, opts) => win.webContents.executeJavaScript(
    `window.__petDebug && window.__petDebug.driveDebug ? window.__petDebug.driveDebug(${JSON.stringify(name)}, ${JSON.stringify(opts || {})}) : null`,
    true,
  ).catch(() => null);

  // 走一段并记录状态序列。到站后先有一拍 idle（空拍/收势），再做点什么——
  // 所以不能把「第一个非 walk 状态」当成反应，要跳过 idle 继续看。
  const moving = (s) => s === "walk" || s === "dash";
  const legStates = async (ms, stopWhen) => {
    const seen = [];
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const d = await dbg();
      if (d && seen[seen.length - 1] !== d.state) seen.push(d.state);
      if (d && seen.includes("walk") && stopWhen && stopWhen(seen)) return seen;
      await wait(60);
    }
    return seen;
  };
  // 到站反应：walk 之后第一个既不是移动也不是 idle 的状态
  const firstActionState = (seen) => {
    const i = seen.indexOf("walk");
    if (i < 0) return null;
    for (let i2 = i + 1; i2 < seen.length; i2++) {
      const s2 = seen[i2];
      if (s2 !== "idle" && !moving(s2)) return s2;
    }
    return null;
  };

  setTimeout(async () => {
    try {
      // 1) 每段路都带意图：强制一次巡逻，落点必须真的贴桌沿，到站必须探头。
      //    旧实现是随机取点，落点不会落在桌沿，这条必红。
      const b = win.getBounds();
      const work = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
      const petW = b.width;
      await forceIdle();
      send({ type: "roamGoal", kind: "patrol", now: true });
      const patrol = await waitDebug((d) => d.roamGoal && d.roamGoal.kind === "patrol", 2500);
      const nearLeftEdge = patrol ? Math.abs(patrol.roamGoal.x - (work.x + 18)) <= 26 : false;
      const nearRightEdge = patrol ? Math.abs(patrol.roamGoal.x - (work.x + work.width - petW - 18)) <= 26 : false;
      const states = patrol ? await legStates(14000, (seen) => seen.some((s) => /^look_/.test(s))) : [];
      const peek = states.find((s) => /^look_/.test(s)) || null;
      mark("intent-patrol-has-reason",
        !!patrol && (nearLeftEdge || nearRightEdge) && !!patrol.roamGoal.reason
          && /^edge/.test(patrol.roamGoal.reason) && !!peek,
        patrol
          ? `kind=${patrol.roamGoal.kind} reason=${patrol.roamGoal.reason}` +
            ` x=${patrol.roamGoal.x} edges=${work.x + 18}/${work.x + work.width - petW - 18}` +
            ` peek=${peek} states=${states.join(">")}`
          : "timeout: 没有 roamGoal");

      // 2) 「找个地方待着」到了就要做点什么——不是按 38% 概率掷骰子。
      //    两次都要在到站后立刻进入动作（不是停在 idle），旧实现两次都空的概率约 0.38。
      let nestOk = 0;
      const nestDump = [];
      for (let i = 0; i < 2; i++) {
        await forceIdle();
        send({ type: "roamGoal", kind: "nest", now: true });
        const g = await waitDebug((d) => d.roamGoal && d.roamGoal.kind === "nest", 2500);
        if (!g) { nestDump.push("no-goal"); continue; }
        const seq = await legStates(14000, (seen) => !!firstActionState(seen));
        // 跳过到站那一拍 idle：真正「做了点什么」是后面的动作状态
        const afterWalk = firstActionState(seq);
        const did = !!afterWalk;
        if (did) nestOk += 1;
        nestDump.push(`${seq.join(">")}`);
      }
      mark("intent-nest-does-something", nestOk >= 2, `ok=${nestOk}/2 ${nestDump.join(" | ")}`);

      // 3) 靠近是「朝你走」：注入一个 420px 外的光标，强制一段 approach，
      //    落点必须在朝光标的方向上，且真的把距离拉近了。
      await driveDebug("cursor", { dist: 420, rush: false, holdMs: 30000 });
      await wait(150);
      await forceIdle();
      const distOf = (d) => {
        if (!d || !d.cursor) return null;
        const bb = win.getBounds();
        return Math.hypot(d.cursor.x - (bb.x + bb.width / 2), d.cursor.y - (bb.y + bb.height / 2));
      };
      const before = await dbg();
      // d0 必须在走之前量：distOf 读的是当前窗口 bounds，走完再算两次就一样了
      const d0 = distOf(before);
      send({ type: "roamGoal", kind: "approach", now: true });
      // 先等它真的起步（命令是异步下发的，forceIdle 之后第一次采样可能还是 idle），
      // 再等这段路结束——否则 arrived 会立刻命中「还没开始」的 idle。
      const goal = await waitDebug((d) => (d.state === "walk" || d.state === "dash")
        && d.roamGoal && d.roamGoal.kind === "approach", 4000);
      const arrived = await waitDebug((d) => d.state !== "walk" && d.state !== "dash", 16000);
      const after = arrived || await dbg();
      const d1 = distOf(after);
      mark("intent-approach-goes-to-you",
        !!goal && goal.roamGoal.reason === "cursor" && d0 != null && d1 != null
          && d1 <= d0 - 150,
        goal
          ? `kind=${goal.roamGoal.kind} reason=${goal.roamGoal.reason}` +
            ` dist=${d0 == null ? "-" : d0.toFixed(0)}->${d1 == null ? "-" : d1.toFixed(0)}`
          : "timeout: 没有 approach 意图");

      // 3.5) 动作之间有缝：到站后先站一拍再反应；链内两拍之间也要有空拍。
      // 旧实现是「walk 最后一帧 → look 第一帧」同帧硬切，这条必红。
      // 采样在渲染器里按 rAF 记（executeJavaScript 每 25ms 往返一次会把 200ms 的
      // 空拍量成 0ms——IPC 抖动比被测的缝还大），门禁只在最后读一次结果。
      await forceIdle();
      await js(`(() => {
        const rec = { on: true, segs: [] };
        window.__intentRec = rec;
        const tick = () => {
          if (!rec.on) return;
          const d = window.__petDebug && window.__petDebug();
          if (d) {
            const t = performance.now();
            const last = rec.segs[rec.segs.length - 1];
            if (last && last.s === d.state) last.t1 = t;
            else rec.segs.push({ s: d.state, t0: t, t1: t });
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        return true;
      })()`);
      send({ type: "roamGoal", kind: "nest", now: true });
      // 等到两段空拍都出现（到站 + 链内），最多 16s
      {
        const t0 = Date.now();
        while (Date.now() - t0 < 16000) {
          await wait(250);
          const got = await js(`(() => {
            const r = window.__intentRec; if (!r) return 0;
            let n = 0;
            for (let i = 1; i < r.segs.length - 1; i++) {
              if (r.segs[i].s === "idle" && r.segs[i - 1].s !== "idle" && r.segs[i + 1].s !== "idle") n++;
            }
            return n;
          })()`);
          if (got >= 2) break;
        }
      }
      const segs = (await js(`(() => {
        const r = window.__intentRec; if (!r) return null;
        r.on = false;
        return r.segs.map((x) => ({ s: x.s, ms: Math.round(x.t1 - x.t0) }));
      })()`)) || [];
      const idleGaps = [];
      for (let i = 1; i < segs.length - 1; i++) {
        if (segs[i].s !== "idle" || segs[i - 1].s === "idle" || segs[i + 1].s === "idle") continue;
        idleGaps.push({ prev: segs[i - 1].s, next: segs[i + 1].s, ms: segs[i].ms });
      }
      const isMove = (s2) => s2 === "walk" || s2 === "dash";
      const afterLeg = idleGaps.find((g) => isMove(g.prev));
      const inChain = idleGaps.find((g) => !isMove(g.prev) && !isMove(g.next));
      mark("action-has-entry-exit",
        !!afterLeg && afterLeg.ms >= 100 && !!inChain && inChain.ms >= 100,
        `arrivalGap=${afterLeg ? afterLeg.ms + "ms" : "-"} chainGap=${inChain ? inChain.ms + "ms" : "-"}` +
        ` states=${segs.map((x) => x.s).join(">")}` +
        ` timing=${segs.map((x) => x.s + ":" + x.ms).join(",")}`);

      // 4) 意图会进调试快照并被下一段路替换（不是写死的一次性字段）
      const g1 = await dbg();
      mark("intent-goal-recorded",
        !!(g1 && g1.roamGoal && typeof g1.roamGoal.kind === "string"
          && Array.isArray(g1.roamGoalRecent) && g1.roamGoalRecent.length >= 3),
        g1 ? `kind=${g1.roamGoal && g1.roamGoal.kind} recent=${(g1.roamGoalRecent || []).join(",")}` : "no debug");

      // 节奏档位：同一段「到站空拍」在 calm / lively 下长度必须不同，
      // 而且 normal 要等于当前默认——证明倍数真的作用在时序上，不是写进配置就完事。
      // 节奏档位：这里只验「命令 → 生效值」的接线（数值换算在 tempo 单测里）。
      // 空拍时长本身不适合做门禁断言：它是 150–1200ms 的瞬时窗口，靠 IPC 轮询采样会读到
      // 上一档的尾巴（实测 8× 读 187、4× 读 473），红绿取决于时序而不是性质。
      // 时序效果已实测记录在 roadmap §9.4：8×(1200ms) → 读到 1176–1187ms，2×(300ms) → 283–297ms。
      win.webContents.send("pet:cmd", { type: "tempo", preset: "calm", seam: 6, arrive: 2 });
      await wait(200);
      const tempoSet = ((await dbg()) || {}).tempo;
      win.webContents.send("pet:cmd", { type: "tempo", preset: "normal", seam: 1, arrive: 1, roam: 1 });
      await wait(200);
      const tempoReset = ((await dbg()) || {}).tempo;
      mark("intent-tempo-wired",
        !!(tempoSet && tempoSet.preset === "calm" && tempoSet.seam === 6 && tempoSet.arrive === 2
          && tempoReset && tempoReset.preset === "normal" && tempoReset.seam === 1 && tempoReset.arrive === 1),
        `set=${JSON.stringify(tempoSet)} reset=${JSON.stringify(tempoReset)}`);
      win.webContents.send("pet:cmd", { type: "tempo", preset: "normal", seam: 1, arrive: 1, roam: 1 });
      await wait(120);
      // 顺带验 preset 切档本身（读生效值，不读配置）
      win.webContents.send("pet:cmd", { type: "tempo", preset: "calm" });
      await wait(150);
      mark("intent-tempo-preset-name", (await dbg()).tempo.preset === "calm", JSON.stringify((await dbg()).tempo));
      // 收尾还原：后面的门禁/整批运行不该被留在慢档
      win.webContents.send("pet:cmd", { type: "tempo", preset: "normal", seam: 1, arrive: 1, roam: 1 });
      await wait(120);
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] INTENT-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 3500);
}

module.exports = { runIntentGate };
