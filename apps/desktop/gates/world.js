// gates/world.js — 世界感门禁（ADR 判据 4：对屏幕边缘/前台窗口有反应）。
//
// 只测两条可观测的性质，不测「好不好看」：
//   1) 你换了前台应用 → 空闲时抬头看一眼；短时间内再换一次不再抽（冷却）。
//   2) 走到桌沿停下 → 探头回望桌面内侧（不是只有「巡逻」这种意图才会看）。
// 采样在渲染器里按 rAF 记整条时间线（executeJavaScript 轮询会错过 100ms 级的状态），
// 门禁最后读一次时间线再断言；真实入口：brief 走 assistant 的 applyBrief，
// 边缘走真实 roam 指令走到桌沿。
"use strict";
const { gateCtx } = require("./context.js");

function runWorldGate() {
  const { finishGate, win, screen, wait, log, getCfg } = gateCtx();
  const baseCfg = getCfg();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] WORLD ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const js = (code) => win.webContents.executeJavaScript(code, true).catch(() => null);
  const dbg = () => js("window.__petDebug ? window.__petDebug() : null");
  const waitDebug = async (pred, timeout = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(60);
    }
    return null;
  };
  const send = (c) => win.webContents.send("pet:cmd", c);
  const forceIdle = async (freeze = false) => {
    send({ type: "state", state: "idle", freeze });
    return waitDebug((d) => d.state === "idle", 3000);
  };
  const briefOf = (frontApp, scene) => ({
    enabled: true, scene, sceneLabel: scene, sceneTone: "calm", sceneHint: "",
    sceneReason: "gate", sceneConfidence: 1, sceneScores: {}, sceneSince: 0,
    sceneAgeMin: 0, frontApp, frontAppScene: null, sceneHistory: [],
    manual: false, manualUntil: 0,
    emotion: { key: "calm", label: "安静", tone: "calm", bubble: "", valence: 0, arousal: 0.4, confidence: 1, intensity: 0.6, pet: "idle", source: "baseline" },
    mood: { aiEnabled: false, manual: null },
    settings: { moodRender: false },
  });
  const recorderStart = `(() => {
    const rec = { on: true, t: [], s: [], kind: [] };
    window.__worldRec = rec;
    const tick = () => {
      if (!rec.on) return;
      const d = window.__petDebug && window.__petDebug();
      if (d) { rec.t.push(performance.now()); rec.s.push(d.state); rec.kind.push(d.world ? d.world.lastKind : null); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  })()`;
  const recorderRead = `(() => {
    const r = window.__worldRec; if (!r) return null;
    const last = r.s[r.s.length - 1];
    r.on = false;                       // 读一次就停，避免长跑拖慢渲染
    return { s: r.s, kind: r.kind };
  })()`;
  // 时间线里「kind 变成某值且状态是 look_*」的段数（每个 kind 只数一次）
  const countLooks = (rec, kind) => {
    if (!rec || !rec.s) return 0;
    let n = 0, prev = null;
    for (let i = 0; i < rec.s.length; i++) {
      const k = rec.kind[i];
      if (k === kind && /^look_/.test(rec.s[i]) && prev !== kind) n++;
      prev = k;
    }
    return n;
  };

  setTimeout(async () => {
    try {
      await js(recorderStart);
      const scene0 = (await js(
        "(() => { const r = window.PetRuntime; const b = r && r.state && r.state.assistantBrief; return b ? b.scene : 'home'; })()",
      )) || "home";
      // 真实 brief 流（每 2s 一张）也在跑：先等它上一次「注意到」的冷却过去
      const cool0 = await dbg();
      const age = cool0 && cool0.world ? cool0.world.frontNoticeAgeMs : null;
      if (age != null && age < 9000) await wait(9000 - age + 300);

      // 1) 换前台应用 → 抬头看一眼；再立刻换一次 → 冷却压住，不许再抽
      await forceIdle(true);
      send({ type: "briefProbe", brief: briefOf("Code", scene0) });
      await wait(250);
      send({ type: "briefProbe", brief: briefOf("Finder", scene0) });
      await wait(1400);
      send({ type: "briefProbe", brief: briefOf("Safari", scene0) });   // 冷却期内
      await wait(900);
      const frontRec = await js(recorderRead);
      const frontLooks = countLooks(frontRec, "front");
      const frontNotices = frontRec ? frontRec.kind.filter((k, i) => k === "front"
        && (i === 0 || frontRec.kind[i - 1] !== "front")).length : 0;
      mark("front-app-noticed", frontLooks >= 1,
        `looks=${frontLooks} kindSeq=${frontRec ? [...new Set(frontRec.kind)].join(",") : "-"}` +
        ` states=${frontRec ? [...new Set(frontRec.s)].join(",") : "-"}` +
        ` world=${JSON.stringify((await dbg() || {}).world)}`);
      mark("front-app-cooldown", frontNotices === 1,
        `notices=${frontNotices}（两次变化里只该反应一次）`);

      // 2) 走到桌沿停下 → 探头
      await forceIdle(false);
      // 这一段验的是「站定在桌沿 → 探头」的真实入口（stepRoam idle → pokeEdge）。
      // 不再依赖从任意起点长途跋涉 25s+：初始位置可能在屏幕最右，途中还会被自主动作链 /
      // 场景情境的 config:patch 打断，导致门禁看天吃饭。这里把真实窗口放到左桌沿附近，
      // 再走宿主 sync（渲染器从 getMoveBounds 读回 P.x），随后渲染器停在 idle 由 stepRoam
      // 主动触发 pokeEdge —— 改 pokeEdge / edgePeekDecision 任一环仍会红。
      const b0 = win.getBounds();
      const w0 = screen.getDisplayNearestPoint({ x: b0.x, y: b0.y }).workArea;
      await js(recorderStart);
      await js(`window.petAPI.setPos(${w0.x + 20}, ${b0.y})`);
      win.webContents.send("pet:cmd", { type: "sync", unfreeze: true });
      const t0 = Date.now();
      let lastSim = null;
      while (Date.now() - t0 < 12000) {
        await wait(300);
        const sim = await dbg();
        lastSim = sim;
        if (sim && sim.world && sim.world.lastKind === "edge") break;
      }
      const edgeRec = await js(recorderRead);
      const edgeLooks = countLooks(edgeRec, "edge");
      const nb = win.getBounds();
      const work = screen.getDisplayNearestPoint({ x: nb.x, y: nb.y }).workArea;
      const atEdge = nb.x <= work.x + 70 || nb.x + nb.width >= work.x + work.width - 70;
      mark("edge-peek", atEdge && edgeLooks >= 1,
        `atEdge=${atEdge} x=${nb.x} workX=${work.x} edgeLooks=${edgeLooks}` +
        ` states=${edgeRec ? [...new Set(edgeRec.s)].join(",") : "-"}` +
        ` world=${JSON.stringify((await dbg() || {}).world)}`);
      win.webContents.send("config:patch", { config: baseCfg });
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] WORLD-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 3500);
}

module.exports = { runWorldGate };
