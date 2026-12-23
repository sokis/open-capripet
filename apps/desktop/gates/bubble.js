// 气泡正式发布门禁：真实几何、动作、键盘、流式、重载、资源与性能。
"use strict";
const { gateCtx } = require("./context.js");
const { runBubbleG2Suite, sameRect } = require("./bubble-g2.js");
const { runBubbleG3Suite } = require("./bubble-g3.js");
const { runBubbleG4Suite } = require("./bubble-g4.js");

function percentile(values, ratio) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

function runBubbleGate() {
  setTimeout(async () => {
    const ctx = gateCtx();
    const {
      win, panelWin, chatHost, bubbleActions, petWindow, pushToPet,
      wait, log, fs, path, finishGate,
    } = ctx;
    const repo = path.resolve(__dirname, "../../..");
    const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const out = path.join(repo, "work", "evidence", "bubble", stamp);
    fs.mkdirSync(out, { recursive: true });
    const report = { status: {}, checks: [], suites: [], evidence: out };
    const mark = (name, ok, detail) => {
      report.status[name] = ok ? "PASS" : "FAIL";
      report.checks.push({ name, status: ok ? "PASS" : "FAIL", detail });
      log(`[gate] BUBBLE ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const run = (code) => win.webContents.executeJavaScript(code, true);
    const waitFor = async (code, timeout = 7000) => {
      const started = Date.now();
      while (Date.now() - started < timeout) {
        try { if (await run(code)) return true; } catch { /* reload 期间继续等真实 ready */ }
        await wait(50);
      }
      return false;
    };
    const reply = (id, text) => chatHost.push({ channel: "chat", payload: { id, role: "assistant", text } });
    const stream = (id, text) => pushToPet("assistant:stream", { id, chatMessageId: id, text });
    const dismiss = () => run(`PetRuntime.dismissBubble({ reason:'bubble-gate-cleanup' })`);
    const configure = (quiet) => run(`(async () => {
      await petAPI.setSetting('quiet', ${quiet}); await petAPI.setSetting('roam', false);
      await petAPI.setSetting('clickThrough', false);
      PetRuntime.awareOn = false; PetRuntime.reducedMotion = true;
      PetRuntime.setState('idle', { silent:true }); return true;
    })()`);
    let nativeSetBounds = null;
    try {
      await waitFor(`!!(window.PetRuntime && PetRuntime.P && PetRuntime.P.ready && window.__petDebug)`);
      if (!chatHost || !bubbleActions || !petWindow || !pushToPet) throw new Error("气泡正式门禁宿主依赖未就绪");
      for (const [name, suite] of [
        ["geometry", runBubbleG2Suite],
        ["actions", runBubbleG3Suite],
        ["keyboard", runBubbleG4Suite],
      ]) {
        const result = await suite();
        report.suites.push({ name, pass: result.pass, status: result.report.status, evidence: result.report.evidence });
        mark(`suite-${name}`, result.pass, JSON.stringify(result.report.status));
        if (!result.pass) throw new Error(`${name} 子套件失败`);
      }

      await configure(false);
      await panelWin.webContents.executeJavaScript(`petAPI.assistantHide()`, true);
      if (!await waitFor(`!window.__petDebug().chatBeat`)) throw new Error("面板关闭后 chatBeat 未释放");
      await wait(150);
      stream("bubble-stream", "流式回复第一段，用来建立同一个气泡会话。");
      await waitFor(`window.__petDebug().bubbleBand && window.__petDebug().bubbleBand.chatMessageId === 'bubble-stream'`);
      const streamFirst = await run(`window.__petDebug()`);
      await wait(240);
      stream("bubble-stream", "流式回复需要完整保留。".repeat(36));
      await waitFor(`window.__petDebug().bubbleBand && window.__petDebug().bubbleBand.scrollable`);
      const streamLong = await run(`window.__petDebug()`);
      mark("stream-single-session", !!(
        streamFirst.bubbleId && streamFirst.bubbleId === streamLong.bubbleId
        && streamFirst.bubbleBand.generation === streamLong.bubbleBand.generation
        && streamLong.bubbleBand.granted >= streamFirst.bubbleBand.granted
      ), JSON.stringify({ first: streamFirst, long: streamLong }));

      await run(`(() => { const t=document.getElementById('bubbleText'); t.scrollTop=0; t.dispatchEvent(new Event('scroll')); return true; })()`);
      await wait(100);
      const readingBefore = await run(`document.getElementById('bubbleText').scrollTop`);
      stream("bubble-stream", `${"流式回复需要完整保留。".repeat(36)}追加一段时不能抢走用户阅读位置。`);
      await wait(300);
      const readingAfter = await run(`(() => { const t=document.getElementById('bubbleText'); return { top:t.scrollTop, following:window.__petDebug().bubbleBand.following }; })()`);
      mark("stream-preserves-reading", readingAfter && readingAfter.top === readingBefore && readingAfter.following === false,
        JSON.stringify({ readingBefore, readingAfter }));
      await run(`(() => { const t=document.getElementById('bubbleText'); t.scrollTop=t.scrollHeight; t.dispatchEvent(new Event('scroll')); return true; })()`);
      await wait(100);
      stream("bubble-stream", `${"流式回复需要完整保留。".repeat(36)}回到底部后恢复跟随。`);
      await wait(300);
      const followed = await run(`(() => { const t=document.getElementById('bubbleText'); return { following:window.__petDebug().bubbleBand.following, atEnd:t.scrollHeight-t.clientHeight-t.scrollTop<=1 }; })()`);
      mark("stream-resumes-following", !!(followed && followed.following && followed.atEnd), JSON.stringify(followed));

      reply("bubble-stream", "流式终态。只应出现一次带动作的回复摘要。后续重复终态不能再次弹出。");
      await waitFor(`window.__petDebug().bubbleActions.some(a => a.id === 'chat.continue')`);
      const finalFirst = await run(`window.__petDebug()`);
      reply("bubble-stream", "流式终态。只应出现一次带动作的回复摘要。后续重复终态不能再次弹出。");
      await wait(250);
      const finalSecond = await run(`window.__petDebug()`);
      const finalEntries = bubbleActions.snapshot().entries.filter((entry) => entry.chatMessageId === "bubble-stream");
      mark("stream-final-once", !!(
        finalFirst.bubbleId && finalFirst.bubbleId === finalSecond.bubbleId && finalEntries.length === 1
      ), JSON.stringify({ first: finalFirst, second: finalSecond, entries: finalEntries }));
      await dismiss();

      reply("bubble-reload", "重载前的可交互回复。渲染器重建后旧动作必须关闭，窗口精确恢复。 ");
      await waitFor(`window.__petDebug().bubbleActions.some(a => a.id === 'panel.open')`);
      const reloadEntry = bubbleActions.snapshot().entries.find((entry) => entry.chatMessageId === "bubble-reload");
      const reloadBase = petWindow.petRect();
      await configure(true);
      win.webContents.reload();
      await wait(1500);
      const reloaded = await waitFor(`!!(window.PetRuntime && PetRuntime.P && PetRuntime.P.ready && window.__petDebug)`, 12000);
      await wait(300);
      const reloadWindow = reloaded && sameRect(win.getBounds(), reloadBase)
        && sameRect(petWindow.petRect(), reloadBase) && !petWindow.snapshot().active;
      mark("reload-restores-window", !!reloadWindow, JSON.stringify({ reloaded, base: reloadBase, bounds: win.getBounds(), host: petWindow.snapshot() }));
      const closedEntry = bubbleActions.snapshot().entries.find((entry) => entry.chatMessageId === "bubble-reload");
      const oldResult = await run(`petAPI.invokeBubbleAction(${JSON.stringify({
        bubbleId: reloadEntry.bubbleId, generation: reloadEntry.generation, actionId: "panel.open",
      })})`);
      mark("reload-closes-actions", !!(closedEntry && closedEntry.state === "closed" && oldResult && oldResult.ok === false && oldResult.reason === "closed"),
        JSON.stringify({ closedEntry, oldResult }));
      await configure(false);
      reply("bubble-reload", "重载前的可交互回复。渲染器重建后旧动作必须关闭，窗口精确恢复。 ");
      await wait(250);
      const replayed = bubbleActions.snapshot().entries.filter((entry) => entry.chatMessageId === "bubble-reload");
      mark("reload-no-replay", replayed.length === 1 && replayed[0].state === "closed", JSON.stringify(replayed));

      await configure(true);
      if (panelWin.isVisible()) panelWin.hide();
      await dismiss();
      await wait(150);
      const stressBase = petWindow.petRect();
      const baselineFrames = await run(`(async () => {
        const frames=[]; let last=0;
        await new Promise((resolve) => { const tick=(t)=>{ if(last) frames.push(t-last); last=t; if(frames.length>=60) resolve(); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
        return frames;
      })()`);
      await run(`(() => {
        window.__bubblePerf={ on:true, frames:[] }; let last=0;
        const tick=(t)=>{ const p=window.__bubblePerf; if(!p||!p.on) return; if(last) p.frames.push(t-last); last=t; requestAnimationFrame(tick); };
        requestAnimationFrame(tick); return true;
      })()`);
      const nativeMs = [];
      nativeSetBounds = win.setBounds;
      win.setBounds = function measuredSetBounds(...args) {
        const started = performance.now();
        try { return nativeSetBounds.apply(this, args); } finally { nativeMs.push(performance.now() - started); }
      };
      const memory = await run(`(() => { if(window.gc) window.gc(); return performance.memory ? performance.memory.usedJSHeapSize : null; })()`);
      const cycles = [];
      for (let i = 0; i < 20; i += 1) {
        const id = `bubble-stress-${i}`;
        const shown = await run(`PetRuntime.showBubble(${JSON.stringify("连续扩收压力验收，宠物几何和正文必须稳定。".repeat(5))},
          { instant:true, force:true, holdMs:60000, bubbleId:${JSON.stringify(id)}, bubbleKey:${JSON.stringify(id)} })`);
        const opened = await waitFor(`window.__petDebug().bubbleMode === 'band'`, 2000);
        await wait(80);
        const openBounds = win.getBounds();
        const stable = sameRect(petWindow.petRect(), stressBase)
          && openBounds.x === stressBase.x && openBounds.width === stressBase.width
          && openBounds.y + openBounds.height === stressBase.y + stressBase.height;
        await dismiss();
        await wait(80);
        const restored = sameRect(win.getBounds(), stressBase) && !petWindow.snapshot().active;
        cycles.push({ i, shown, opened, stable, restored });
      }
      win.setBounds = nativeSetBounds;
      nativeSetBounds = null;
      const stress = await run(`(() => {
        window.__bubblePerf.on=false;
        if(window.gc) window.gc();
        return { frames:window.__bubblePerf.frames, heap:performance.memory ? performance.memory.usedJSHeapSize : null,
          bubbleTimer:!!PetRuntime.bubbleTimer, typeTimer:!!PetRuntime.typeTimer,
          leaveTimer:PetRuntime.BUBBLE.leaveTimer, actions:document.querySelectorAll('#bubble .bubble-action').length,
          bound:PetRuntime.bubbleInteractionsBound, bubbleId:window.__petDebug().bubbleId };
      })()`);
      const pendingActions = bubbleActions.snapshot().entries.filter((entry) => entry.state === "issued" || entry.state === "active");
      const resources = stress && !stress.bubbleTimer && !stress.typeTimer && !stress.leaveTimer
        && stress.actions === 0 && stress.bound === true && !stress.bubbleId
        && !petWindow.snapshot().active && pendingActions.length === 0 && !win.isFocusable();
      report.resources = { renderer: stress, host: petWindow.snapshot(), pendingActions };
      mark("stress-resources", !!(resources && cycles.every((cycle) => cycle.shown && cycle.opened && cycle.stable && cycle.restored)),
        JSON.stringify({ cycles, resources: report.resources }));
      const heapGrowth = memory !== null && stress.heap !== null ? stress.heap - memory : null;
      mark("post-gc-memory", heapGrowth !== null && heapGrowth <= 2 * 1024 * 1024,
        JSON.stringify({ before: memory, after: stress.heap, growth: heapGrowth, budget: 2 * 1024 * 1024 }));
      const performanceReport = {
        baseline: { p95: percentile(baselineFrames, 0.95), max: Math.max(...baselineFrames), over50: baselineFrames.filter((n) => n > 50).length },
        stress: { p95: percentile(stress.frames, 0.95), max: Math.max(...stress.frames), over50: stress.frames.filter((n) => n > 50).length },
        nativeSetBounds: { p95: percentile(nativeMs, 0.95), max: Math.max(...nativeMs), count: nativeMs.length },
        budgets: { frameP95Ms: 34, frameOver50: 0, nativeP95Ms: 16 },
      };
      report.performance = performanceReport;
      mark("performance-budget", !!(
        baselineFrames.length >= 60 && stress.frames.length >= 100 && nativeMs.length >= 40
        && performanceReport.stress.p95 <= 34 && performanceReport.stress.over50 === 0
        && performanceReport.nativeSetBounds.p95 <= 16
      ), JSON.stringify(performanceReport));

      const pass = Object.values(report.status).every((status) => status === "PASS");
      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE evidence ${out}`);
      log(`[gate] BUBBLE-GATE ${pass ? "PASS" : "FAIL"} ${JSON.stringify(report.status)}`);
      finishGate(pass ? 0 : 1);
    } catch (error) {
      if (nativeSetBounds) win.setBounds = nativeSetBounds;
      mark("exception", false, error.stack || error.message);
      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE-GATE FAIL ${error.message}`);
      finishGate(1);
    }
  }, 3500);
}

module.exports = { runBubbleGate, percentile };
