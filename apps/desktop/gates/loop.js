// gates/loop.js — 统一闭环门禁：验证「一个 Intent → 一次 ActionResult → 一次反馈」，
// 以及 DLC 关闭/聊天/安静/减少动态/自主生活这些跨子系统性质。
// 只读探针走 __petDebug / assistant.debug()，不猜哪条路径写了什么。
"use strict";
const { gateCtx } = require("./context.js");

function runLoopGate() {
  const { packHost, win, wait, log, finishGate, assistant, settings, pushSettings } = gateCtx();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] LOOP ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const js = (code) => win.webContents.executeJavaScript(code, true).catch(() => null);
  const dbg = () => Promise.race([
    js("window.__petDebug ? window.__petDebug() : null"),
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
  // 一个 evaluate 里连提两个意图：必然落在同一 tick，用来验「一 tick 一个」
  const act2 = (x1, x2) => js(`(() => {
    const a = window.__petDebug && window.__petDebug.actIntent;
    if (!a) return null;
    return [a(${JSON.stringify(x1)}), a(${JSON.stringify(x2)})];
  })()`);
  const act = (intent) => js(`window.__petDebug && window.__petDebug.actIntent
    ? window.__petDebug.actIntent(${JSON.stringify(intent)}) : null`);
  const driveDebug = (name, opts) => js(`window.__petDebug && window.__petDebug.driveDebug
    ? window.__petDebug.driveDebug(${JSON.stringify(name)}, ${JSON.stringify(opts || {})}) : null`);
  const chatBeat = (beat) => win.webContents.send("pet:cmd", { type: "chatBeat", beat });
  const catalogIds = (d) => (d && Array.isArray(d.catalog) ? d.catalog.slice().sort() : []);
  const hostIds = () => ((packHost && packHost.config && packHost.config.actions) || []).map((a) => a.id).sort();
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  setTimeout(async () => {
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      const ready = await waitDebug((d) => d && d.mind && Array.isArray(d.intentLog), 9000);
      mark("loop-shape", !!ready
        && typeof ready.playingActionId !== "undefined"
        && typeof ready.reducedMotion === "boolean"
        && !!assistant && Array.isArray(assistant.debug().actions),
        ready ? `mind=${!!ready.mind} log=${ready.intentLog.length}` : "timeout");

      // 1) 目录真值：宿主与渲染器同一份（含已启用 DLC）
      await wait(300);
      const d0 = await dbg();
      mark("loop-catalog-parity", !!d0 && same(hostIds(), catalogIds(d0)),
        `host=${hostIds().length} renderer=${catalogIds(d0).length}`);

      // 2) 主动来源（user/ring/story/agent）都经过同一个 act 并落同一种 ActionResult。
      //    这里只证「act 按调用方给的 source 记账」；真实入口分别由
      //    loop-click-intent（点击）、loop-card-intent（卡片）、loop-weather-intents（宿主天气）覆盖。
      const sources = ["ring", "assistant", "story", "agent", "user"];
      let sourceOk = 0;
      const seen = [];
      for (const source of sources) {
        const r = await act({ source, kind: "play", actionHint: "greet", explicit: true });
        await wait(120);
        const d = await dbg();
        if (r && r.status === "acted" && d && d.lastIntent && d.lastIntent.source === source
          && d.lastIntent.explicit === true) sourceOk++;
        seen.push(`${source}:${r && r.status}/${d && d.lastIntent && d.lastIntent.source}`);
      }
      mark("loop-intent-source", sourceOk === sources.length, seen.join(","));

      // 2b) explicit 是唯一旁路：只能点播的动作，自主来源必须被拒（不是「碰巧能选到」）。
      const selfGreet = await act({ source: "self", kind: "seek", actionHint: "greet", explicit: false });
      mark("loop-explicit-guard",
        !!(selfGreet && selfGreet.status === "skipped" && selfGreet.reason === "not-autonomous"),
        `${selfGreet && selfGreet.status}/${selfGreet && selfGreet.reason}`);

      // 3) exactly-once：一次 act 只追加一条终态；宿主也只收一条。
      //    用累计计数而不是 intentLog.length：账本是环形缓冲（slice(-8)），满了长度就不再增长。
      const before = await dbg();
      const hostBefore = assistant.debug().actionCount;
      const r1 = await act({ source: "assistant", kind: "nudge", actionHint: "greet", explicit: true });
      await wait(350);
      const after = await dbg();
      const hostAfter = assistant.debug().actionCount;
      const dup = after && after.intentLog.filter((x) => x.intentId === (r1 && r1.intentId));
      const dupActed = dup ? dup.filter((x) => x.status === "acted").length : 0;
      mark("loop-action-once",
        !!(r1 && r1.status === "acted" && before && after
          && after.intentCount === before.intentCount + 1
          && hostAfter === hostBefore + 1
          && dupActed === 1
          && after.lastIntent.intentId === r1.intentId),
        `intents=${before && before.intentCount}->${after && after.intentCount} host=${hostBefore}->${hostAfter} dup=${dupActed}`);

      // 3.5) 动作预算：一 tick 最多一个 + 每小时上限（explicit 豁免）。
      // 同一个 executeJavaScript 里连提两次 = 保证在同一 tick 内（不等 IPC 抖动）。
      {
        // 门禁探针：注入一条「一定能被自主选中」的动作（无 when、autonomous、最高权重），
        // 这样不用往渲染器塞天气 brief —— 也就不会和 loop-weather-intents 抢同一个动作。
        win.webContents.send("pet:cmd", { type: "testAction", id: "gate-probe", state: "look_left" });
        chatBeat("closed");
        await driveDebug("reset");
        await driveDebug("boredom", { value: 0.9 });
        win.webContents.send("pet:cmd", { type: "arbiter", reset: true, maxPerHour: 100000 });
        win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
        await wait(250);
        const pair = await act2(
          { source: "self", kind: "play", explicit: false },
          { source: "self", kind: "play", explicit: false },
        );
        const a0 = pair ? pair[0] : null, a1 = pair ? pair[1] : null;
        // 一 tick 只演一个：第一个立刻演，第二个进延迟槽（queued），不丢也不抢。
        mark("arbiter-one-per-tick",
          !!(a0 && a0.ok && a0.queued !== true && a1 && a1.queued === true),
          `first=${a0 && (a0.queued ? "queued" : a0.status || a0.reason)}` +
          ` second=${a1 && (a1.queued ? "queued" : a1.status || a1.reason)}`);

        // 来源优先级：同一 tick 先提 self、再提 assistant（hint 同一条探针动作）；
        // self 立刻演，assistant 进延迟槽，下一 tick 补演 —— 两条都不丢，每 tick 只演一个。
        {
          win.webContents.send("pet:cmd", { type: "arbiter", reset: true, maxPerHour: 100000 });
          win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
          await wait(200);
          const pair2 = await act2(
            { source: "self", kind: "play", explicit: false },
            { source: "assistant", kind: "play", explicit: false, actionHint: "gate-probe" },
          );
          const low = pair2 ? pair2[0] : null, high = pair2 ? pair2[1] : null;
          const drained = await (async () => {
            for (let i = 0; i < 25; i++) {
              const d = await dbg();
              const hit = [...((d && d.intentLog) || [])].reverse()
                .find((x) => x && x.source === "assistant" && x.actionId === "gate-probe" && x.status === "acted");
              if (hit) return hit;
              await wait(80);
            }
            return null;
          })();
          mark("arbiter-priority-queue",
            !!(low && low.ok && low.queued !== true && high && high.queued === true && drained),
            `low=${low && (low.queued ? "queued" : low.status || low.reason)}` +
            ` high=${high && (high.queued ? "queued" : high.status || high.reason)}` +
            ` drained=${drained ? drained.source + "/" + drained.actionId : "-"}`);
          win.webContents.send("pet:cmd", { type: "arbiter", reset: true, maxPerHour: null });
          // 探针动作播完再往下走，别和天气用例抢播放
          win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
          for (let i = 0; i < 40; i++) {
            const d = await dbg();
            if (d && d.state === "idle") break;
            await wait(100);
          }
          win.webContents.send("pet:cmd", { type: "clearTestActions", id: "gate-probe" });
        }

        // 每小时上限：把「本小时已演次数」填到上限（2），非 explicit 必须被拒，explicit 仍能演。
        // 用 fill 而不是真跑两个动作：基础包里能被自主动作选中的只有带 when 的那几个，
        // 依赖天气/场景，门禁不该为了测上限去凑这些前置条件。
        win.webContents.send("pet:cmd", { type: "arbiter", reset: true, maxPerHour: 2, fill: 2 });
        await wait(180);
        const rC = await act({ source: "self", kind: "play", explicit: false });
        await wait(120);
        // explicit 不受上限限制：额度用完也要能演
        const rD = await act({ source: "assistant", kind: "nudge", actionHint: "greet", explicit: true });
        await wait(120);
        const st = await dbg();
        mark("arbiter-hourly-cap",
          !!(rC && rC.ok === false && rC.reason === "hourly-cap" && rD && rD.ok),
          `self=${rC && (rC.ok ? "acted" : rC.reason)} explicit=${rD && (rD.ok ? "acted" : rD.reason)}` +
          ` hour=${st && st.arbiter && st.arbiter.hourCount} max=${(st && st.arbiter && st.arbiter.maxPerHour)}`);
        win.webContents.send("pet:cmd", { type: "arbiter", reset: true, maxPerHour: null });
        await wait(180);
      }

      // 4) 反馈：effect 只应用一次。effort 0.5 → boredom 精确 -0.05；双写会变成 -0.10，
      //    只看「降了」拦不住双反馈。宿主 emotion.observations 也只能 +1。
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      await wait(200);
      await driveDebug("reset");
      await driveDebug("boredom", { value: 0.8 });
      await wait(120);
      const fb0 = await dbg();
      const obs0 = assistant.debug().emotion.observations;
      const fbAct = await act({ source: "assistant", kind: "nudge", actionHint: "rise", explicit: true });
      await wait(300);
      const fb1 = await dbg();
      const obs1 = assistant.debug().emotion.observations;
      const fbDelta = fb0 && fb1 ? fb0.mind.boredom - fb1.mind.boredom : -1;
      mark("loop-feedback",
        !!(fbAct && fbAct.status === "acted" && fb0 && fb1
          && Math.abs(fbDelta - 0.05) < 0.02
          && fb1.lastIntent.effect === "effort"
          && obs1 === obs0 + 1),
        `boredom=${fb0 && fb0.mind.boredom}->${fb1 && fb1.mind.boredom} Δ=${fbDelta.toFixed(3)} obs=${obs0}->${obs1} act=${fbAct && fbAct.status}/${fbAct && fbAct.reason} effect=${fb1 && fb1.lastIntent.effect}`);

      // 5) 点击也走 act(source:user)：交互成本仍由 noteInteract 负责，动作结果只记一次
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      await driveDebug("reset");
      await wait(250);
      await js(`document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1, screenX: 64, screenY: 64, clientX: 64, clientY: 64 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, buttons: 0, screenX: 64, screenY: 64, clientX: 64, clientY: 64 }));`);
      const clicked = await waitDebug((d) => d && d.lastIntent && d.lastIntent.source === "user", 3500);
      mark("loop-click-intent",
        !!(clicked && clicked.lastIntent.status === "acted"
          && clicked.lastIntent.explicit === true && clicked.lastIntent.actionId),
        clicked ? `${clicked.lastIntent.source}/${clicked.lastIntent.actionId}/${clicked.lastIntent.status}` : "timeout");

      // 6) 基础包动作链首拍也走 act：chain 只由内置 buildChain 构造，仍记 ActionResult
      // 上一步点击/驱力可能留下 overstim / withdrawn / dragging 等边界，让 source:self 被拒；
      // 同 tick 预算也可能把这条排到下一帧。先等边界清干净，再等 chain 的 ActionResult 真正落下。
      await driveDebug("reset");
      chatBeat("closed");
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      const chainReady = await waitDebug((d) => d && d.mind && d.mind.boundaries
        && !d.mind.boundaries.quiet && !d.mind.boundaries.chat && !d.mind.boundaries.ring
        && !d.mind.boundaries.dragging && !d.mind.boundaries.overstim && !d.mind.boundaries.withdrawn, 2500);
      const chainAct = await act({ source: "self", kind: "play", actionHint: "cheer", chain: true, explicit: false, silent: true });
      const chainD = await waitDebug((d) => d && d.lastIntent
        && d.lastIntent.source === "self" && d.lastIntent.chain === true, 3000) || await dbg();
      mark("loop-chain-intent",
        !!(chainAct && chainAct.ok && chainD && chainD.lastIntent
          && chainD.lastIntent.source === "self" && chainD.lastIntent.chain === true),
        `${chainAct && (chainAct.actionId || chainAct.reason || (chainAct.queued ? "queued" : "unknown"))}/${chainD && chainD.lastIntent && chainD.lastIntent.chain} ready=${!!chainReady}`);

      // 7) 真实天气 → 行为意图（雷暴蹲、雨下沉、雪欢呼、风张望）。
      //    走宿主自己的天气发射器：改 assistant.weather + emitBrief，不手工往渲染器塞 intent，
      //    否则删掉 assistant/host.js 的发射逻辑这条门禁照样 PASS。
      const baseWeather = assistant.debug().weather;
      const weatherCases = [["storm", "crouch"], ["rain", "sink"], ["snow", "cheer"], ["wind", "look-away"]];
      const weatherSeen = [];
      for (const [kind, expected] of weatherCases) {
        win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
        await wait(120);
        assistant.weather = {
          ...(baseWeather || {}),
          storm: kind === "storm", rain: kind === "rain", snow: kind === "snow",
          wind: kind === "wind" ? 55 : 8, rainProb: kind === "rain" ? 90 : 10, desc: kind,
        };
        assistant.emitBrief(true);
        const d = await waitDebug((x) => x && x.lastIntent
          && x.lastIntent.source === "weather" && x.lastIntent.status === "acted"
          && x.lastIntent.kind === "react_weather" && x.lastIntent.actionId === expected, 2500);
        weatherSeen.push(`${kind}:${d ? d.lastIntent.actionId : "-"}`);
        if (!d) break;
      }
      // 同一类别重复 brief 不能重复发意图：天气不变时宠物不该每 2s 动一次。
      const q0 = await dbg();
      assistant.emitBrief(true);
      await wait(300);
      const q1 = await dbg();
      const noDup = !!(q0 && q1 && q1.intentCount === q0.intentCount);
      // 后面的自主/DLC 用例要一个干净 Context：否则基础包 rain 的 sink 会和 DLC 抢选择。
      assistant.weather = { ...(baseWeather || {}), storm: false, rain: false, snow: false, wind: 0, desc: "clear" };
      assistant.emitBrief(true);
      await wait(200);
      mark("loop-weather-intents", weatherSeen.length === weatherCases.length && noDup,
        `${weatherSeen.join(",")} noDup=${noDup}`);

      // 8) 卡片：只响一次 + 卡片动作也真的走 act(source:assistant)
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      await wait(200);
      const cardBefore = assistant.debug().actionCount;
      assistant.showCard({
        id: "gate-card-once", fp: "gate-card-once", kind: "notification",
        title: "闭环卡片 · 只响一次", body: "loop-card-once", priority: "urgent",
        pet: "cheer", status: "pending", actions: ["done"],
      }, true);
      await wait(900);
      const t1 = await dbg();
      const cardToasts = ((t1 && t1.recentToasts) || []).filter((x) => /闭环卡片/.test(x.text || ""));
      const cardIntent = !!(t1 && t1.intentLog.some((x) => x.source === "assistant" && x.actionId === "cheer"));
      mark("loop-card-once",
        !!(cardToasts.length === 1 && cardIntent && assistant.debug().actionCount === cardBefore + 1),
        `toasts=${cardToasts.length} cardIntent=${cardIntent} actions=${cardBefore}->${assistant.debug().actionCount}`);

      // 9) 聊天中自主意图被拒，用户显式仍可
      chatBeat("sent");
      await wait(300);
      const chatSelf = await act({ source: "self", kind: "play", explicit: false });
      const chatUser = await act({ source: "user", kind: "play", actionHint: "cheer", explicit: true });
      chatBeat("closed");
      mark("loop-chat-hold",
        !!(chatSelf && chatSelf.status === "refused" && chatSelf.reason === "chat"
          && chatUser && chatUser.ok),
        `self=${chatSelf && chatSelf.status}/${chatSelf && chatSelf.reason} user=${chatUser && chatUser.ok}`);

      // 10) 安静下自主意图被拒
      const quietBefore = settings.quiet;
      settings.quiet = true;
      if (pushSettings) pushSettings();
      await wait(400);
      const quietSelf = await act({ source: "self", kind: "play", explicit: false });
      settings.quiet = quietBefore;
      if (pushSettings) pushSettings();
      mark("loop-quiet-hold",
        !!(quietSelf && quietSelf.status === "refused" && quietSelf.reason === "quiet"),
        `${quietSelf && quietSelf.status}/${quietSelf && quietSelf.reason}`);

      // 11) DLC 自主：启用 companion-dlc → self 选中 DLC 动作 → 反馈下降
      const en = await packHost.setExtensionEnabled("companion-dlc", true);
      const dOn = await waitDebug((d) => catalogIds(d).includes("heart") || catalogIds(d).includes("spin"), 9000);
      if (assistant && assistant.setScene) { assistant.setScene("home", 60); assistant.emitBrief?.(true); await wait(1200); }
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      await wait(200);
      await driveDebug("reset");
      await driveDebug("boredom", { value: 1 });
      await wait(120);
      const onBefore = await dbg();
      const dlcAct = await act({ source: "self", kind: "play", explicit: false });
      await wait(300);
      const onAfter = await dbg();
      const dlcIds = ["heart", "spin", "friends"];
      mark("loop-dlc-autonomous",
        !!(en && en.ok && dOn && dlcAct && dlcAct.ok && dlcIds.includes(dlcAct.actionId)
          && onAfter && onAfter.lastIntent.source === "self"
          && onAfter.mind && onBefore && onAfter.mind.boredom < onBefore.mind.boredom),
        `enabled=${!!(en && en.ok)} action=${dlcAct && dlcAct.actionId} boredom=${onBefore && onBefore.mind.boredom}->${onAfter && onAfter.mind.boredom}`);

      // 12) 减少动态：自主 spin 被拒，但显式入口仍可（两条都要测，否则「单测拒绝」证明不了边界只压自主）
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      await wait(200);
      await js("window.PetRuntime ? (window.PetRuntime.reducedMotion = true) : null");
      await wait(200);
      let reducedSelf = await act({ source: "self", kind: "play", actionHint: "spin", explicit: false });
      const reducedUser = await act({ source: "user", kind: "play", actionHint: "cheer", explicit: true });
      // 非 explicit 意图撞上同 tick 已有动作时会合法排队（返回 queued，而不是 refused）；
      // 下一帧 drainArbiter 会用同一 intentId 补演并给出终态。门禁等它落地再断言，
      // 不能把排队误判成 reduced-motion 校验失败。
      if (reducedSelf && reducedSelf.queued) {
        const settled = await waitDebug((d) => {
          const hit = (d.intentLog || []).find((x) => x.intentId === reducedSelf.intentId);
          return hit && hit.status ? hit : null;
        }, 2500);
        if (settled) reducedSelf = { ...reducedSelf, ...settled };
      }
      await js("window.PetRuntime ? (window.PetRuntime.reducedMotion = false) : null");
      mark("loop-reduced-no-motion",
        !!(reducedSelf && reducedSelf.status === "refused" && reducedSelf.reason === "reduced-motion"
          && reducedUser && reducedUser.status === "acted"),
        `self=${reducedSelf && reducedSelf.status}/${reducedSelf && reducedSelf.reason} user=${reducedUser && reducedUser.status}/${reducedUser && reducedUser.reason}`);

      // 13) DLC 关闭：目录回到基础包，self 不再选 DLC
      await packHost.setExtensionEnabled("companion-dlc", false);
      const dOff = await waitDebug((d) => !catalogIds(d).includes("heart") && !catalogIds(d).includes("spin"), 9000);
      const offAct = await act({ source: "self", kind: "play", explicit: false });
      const baseIds = hostIds();
      const dBase = await dbg();
      // 停用后场景是 home、天气 clear：基础包没有可自主的动作，self 必须「找不到」而不是
      // 回退去演只能点播的基础动作（那会把「内容参与决策」变成「随机播动画」）。
      mark("loop-dlc-off-base",
        !!(dOff && dBase && same(catalogIds(dBase), baseIds)
          && offAct && offAct.status === "skipped" && offAct.reason === "no-match"),
        `catalog=${dBase && catalogIds(dBase).length} act=${offAct && offAct.status}/${offAct && offAct.reason}`);
      // ---------- S4：终态（completed/interrupted）+ 微反应 + 卡片账本 ----------
      // 14) completed：动作自然播完一轮 → 同一 intentId 补一条 completed，但提交数不增加。
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      await wait(200);
      const beforeDone = await dbg();
      const doneAct = await act({ source: "assistant", kind: "nudge", actionHint: "nod", explicit: true });
      const doneTerm = await waitDebug((d) => d && Array.isArray(d.intentLog)
        && d.intentLog.some((x) => x.intentId === (doneAct && doneAct.intentId) && x.status === "completed"), 6000);
      mark("loop-terminal-completed",
        !!(doneAct && doneAct.status === "acted" && doneTerm
          && doneTerm.intentCount === beforeDone.intentCount + 1),
        `act=${doneAct && doneAct.status} intents=${beforeDone && beforeDone.intentCount}->${doneTerm && doneTerm.intentCount}`);

      // 15) interrupted：播放中被状态抢占 → interrupted，且效果只应用过一次（不二次生效、不回滚）。
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      await driveDebug("reset");
      await wait(150);
      const obsBeforeInt = assistant.emotion.observations;
      const actCountBeforeInt = assistant.debug().actionCount;
      const intAct = await act({ source: "assistant", kind: "nudge", actionHint: "crouch", explicit: true });
      await wait(120);
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      const intTerm = await waitDebug((d) => d && Array.isArray(d.intentLog)
        && d.intentLog.some((x) => x.intentId === (intAct && intAct.intentId) && x.status !== "acted"), 4000);
      const obsAfterInt = assistant.emotion.observations;
      const intEntry = intTerm && intTerm.intentLog.find((x) => x.intentId === (intAct && intAct.intentId) && x.status !== "acted");
      const intLedger = (assistant.actionLog || []).filter((x) => x.intentId === (intAct && intAct.intentId));
      mark("loop-terminal-interrupted",
        !!(intAct && intAct.status === "acted" && intEntry && intEntry.status === "interrupted"
          && assistant.debug().actionCount === actCountBeforeInt + 1
          && intLedger.length >= 2
          && obsAfterInt - obsBeforeInt <= 1),
        `term=${intEntry && intEntry.status} ledger=${intLedger.length} obs=${obsBeforeInt}->${obsAfterInt} count=${actCountBeforeInt}->${assistant.debug().actionCount}`);

      // 16) 本地微反应：滚轮真事件 → 只记账（microCount +1），不写 Mind（observations 不变）。
      win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
      await wait(200);
      const microBefore = assistant.microCount || 0;
      const obsBeforeMicro = assistant.emotion.observations;
      await js(`document.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }))`);
      const microTerm = await (async () => {
        for (let i = 0; i < 20; i++) {
          if ((assistant.microCount || 0) > microBefore) return true;
          await wait(120);
        }
        return false;
      })();
      mark("loop-local-micro",
        !!(microTerm && assistant.emotion.observations === obsBeforeMicro),
        `micro=${microBefore}->${assistant.microCount} obs=${obsBeforeMicro}->${assistant.emotion.observations}`);

      // 17) 卡片动作：完成 → scope=card 的 completed 进账本，cardCount +1。
      const cardsBefore = assistant.cardCount || 0;
      assistant.push({ title: "门禁卡片账本", body: "只验账本", kind: "notification", priority: "urgent", actions: ["done"] }, "internal");
      const cardItem = await (async () => {
        for (let i = 0; i < 25; i++) {
          const it = assistant.debug().items.find((x) => x.title === "门禁卡片账本");
          if (it) return it;
          await wait(100);
        }
        return null;
      })();
      // 走真实用户路径（面板/宠物窗口的 petAPI → IPC handler），而不是直接调 service，
      // 否则测不到「卡片动作进账本」这段宿主出口。
      let cardRes = null;
      if (cardItem) {
        cardRes = await js(`window.petAPI.assistantAct(${JSON.stringify(cardItem.id)}, "done")`);
      }
      await wait(300);
      const cardLedger = (assistant.actionLog || []).filter((x) => x.intentId === (cardItem && `card-${cardItem.id}-done`));
      mark("loop-card-ledger",
        !!(cardItem && cardRes && cardRes.ok && (assistant.cardCount || 0) === cardsBefore + 1
          && cardLedger.length === 1 && cardLedger[0].scope === "card" && cardLedger[0].status === "completed"),
        `card=${!!cardItem} count=${cardsBefore}->${assistant.cardCount} entry=${JSON.stringify(cardLedger[0] || null)}`);

    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] LOOP-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 3500);
}

module.exports = { runLoopGate };
