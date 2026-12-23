// G4 键盘/焦点探针：可交互气泡临时 focusable（不主动 focus），Tab → 按钮 → Enter/Space，Escape 收回。
// 可独立运行的工具探针；正式发布验收由 bubble.js 串起本套件与其余出口。
"use strict";
const { gateCtx } = require("./context.js");

async function runBubbleG4Suite() {
    const { win, panelWin, chatHost, bubbleActions, pluginManager, showPanel, wait, log, fs, path, app } = gateCtx();
    const repo = path.resolve(__dirname, "../../..");
    const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const out = path.join(repo, "work", "evidence", "bubble-g0", `${stamp}-g4`);
    fs.mkdirSync(out, { recursive: true });
    const report = { status: {}, checks: [], evidence: out };
    const mark = (name, ok, detail) => {
      report.status[name] = ok ? "PASS" : "FAIL";
      report.checks.push({ name, status: ok ? "PASS" : "FAIL", detail });
      log(`[gate] BUBBLE-G4 ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const run = (code) => win.webContents.executeJavaScript(code, true);
    const waitFor = async (code, timeout = 5000) => {
      const started = Date.now();
      while (Date.now() - started < timeout) {
        if (await run(code)) return true;
        await wait(50);
      }
      return false;
    };
    const waitHost = async (fn, timeout = 5000) => {
      const started = Date.now();
      while (Date.now() - started < timeout) {
        if (fn()) return true;
        await wait(50);
      }
      return false;
    };
    const reply = (id, text) => chatHost.push({ channel: "chat", payload: { id, role: "assistant", text } });
    const press = async (keyCode) => {
      win.webContents.sendInputEvent({ type: "keyDown", keyCode });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode });
      await wait(140);
    };
    const active = () => run(`(() => { const a = document.activeElement; return a && a.dataset ? (a.dataset.actionId || a.id || a.tagName) : ""; })()`);
    try {
      await waitFor(`!!(window.PetRuntime && PetRuntime.P && PetRuntime.P.ready && window.__petDebug)`);
      if (!chatHost || !bubbleActions || !panelWin || !pluginManager) throw new Error("G4 宿主依赖未就绪");
      await run(`(async () => {
        await petAPI.setSetting('quiet', false); await petAPI.setSetting('roam', false);
        await petAPI.setSetting('clickThrough', false);
        PetRuntime.awareOn = false; PetRuntime.reducedMotion = true; PetRuntime.setState('idle', { silent: true }); return true;
      })()`);
      if (panelWin.isVisible()) panelWin.hide();
      await wait(150);

      // 1) 可交互气泡让窗口 focusable，但不主动 focus；焦点可由我们显式拿来做键盘测试。
      reply("g4-tab", "第一条带动作的回复：Tab 应能到达继续对话和阅读全文两个按钮。");
      await waitFor(`window.__petDebug().bubbleActions.some(a => a.id === 'chat.continue')`);
      // 气泡外观与布局回归：动作一行两枚药丸、正文不再被测量缩放裁掉、深色玻璃材质。
      const ui = await run(`(() => {
        const b = document.getElementById('bubble');
        const t = document.getElementById('bubbleText');
        const bs = [...document.querySelectorAll('#bubble .bubble-action')];
        const br = b.getBoundingClientRect();
        const cs = getComputedStyle(b);
        const rows = new Set(bs.map((x) => Math.round(x.getBoundingClientRect().top)));
        const inside = bs.every((x) => { const r = x.getBoundingClientRect(); return r.left >= br.left - .5 && r.right <= br.right + .5 && r.top >= br.top - .5 && r.bottom <= br.bottom + .5; });
        const dbg = window.__petDebug();
        return { labels: bs.map((x) => x.textContent), count: bs.length, rows: rows.size, inside,
          scrollable: !!(dbg.bubbleBand && dbg.bubbleBand.scrollable), clipped: t.scrollHeight > t.clientHeight + 1,
          color: cs.color, bg: cs.backgroundImage };
      })()`);
      const lumOf = (triple) => (0.2126 * triple[0] + 0.7152 * triple[1] + 0.0722 * triple[2]) / 255;
      const textTriple = (/(\d+),\s*(\d+),\s*(\d+)/.exec(ui.color || "") || []).slice(1, 4).map(Number);
      const gradientStops = [...String(ui.bg || "").matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g)].map((m) => lumOf(m.slice(1, 4).map(Number)));
      mark("actions-one-row", ui.count === 2 && ui.rows === 1 && ui.inside && ui.labels.includes("阅读全文") && ui.labels.includes("继续对话"), JSON.stringify(ui));
      mark("text-not-clipped", !ui.clipped && !ui.scrollable, JSON.stringify({ clipped: ui.clipped, scrollable: ui.scrollable }));
      mark("dark-glass-material", textTriple.length === 3 && lumOf(textTriple) > 0.75 && gradientStops.some((l) => l < 0.25), JSON.stringify({ textLum: textTriple.length === 3 ? lumOf(textTriple) : null, stops: gradientStops }));
      const focusableOn = await waitHost(() => win.isFocusable());
      const notAutoFocused = !win.isFocused();
      win.focus();
      await wait(200);
      // macOS 后台激活偶尔被系统拒一次：用 app.focus({steal:true}) 显式拿到前台后再验（不逃避断言）。
      if (!win.isFocused()) { try { app.focus({ steal: true }); } catch { /* ignore */ } win.focus(); await wait(300); }
      const windowFocused = win.isFocused();
      await run(`window.__g4keys = []; document.addEventListener('keydown', (e) => {
        window.__g4keys.push({ key: e.key, code: e.code, target: e.target && e.target.dataset ? (e.target.dataset.actionId || e.target.id || e.target.tagName) : '' });
      }, true);`);
      mark("interactive-focusable", !!(focusableOn && windowFocused), JSON.stringify({ focusableOn, windowFocused, notAutoFocused }));
      await press("Tab");
      const first = await active();
      if (first !== "chat.continue") await press("Tab");
      const activeId = await active();
      mark("tab-reaches-actions", activeId === "chat.continue" || activeId === "panel.open", JSON.stringify({ first, activeId }));
      const paused = await waitHost(() => {
        const e = bubbleActions.snapshot().entries.find((x) => x.chatMessageId === "g4-tab");
        return !!(e && e.expiresAt === null);
      });
      mark("focus-pauses-expiry", paused, JSON.stringify(bubbleActions.snapshot().entries.find((x) => x.chatMessageId === "g4-tab")));
      await press(activeId === "chat.continue" ? "Tab" : "Tab");
      const second = await active();
      mark("tab-reaches-second-action", second !== activeId && (second === "chat.continue" || second === "panel.open"), JSON.stringify({ activeId, second }));
      await press("Enter");
      const enterActivated = await waitHost(() => panelWin.isVisible());
      mark("enter-activates", enterActivated, JSON.stringify({ panelVisible: panelWin.isVisible(), active: await active(), keys: await run("window.__g4keys"), entry: bubbleActions.snapshot().entries.find((x) => x.chatMessageId === "g4-tab") }));
      if (panelWin.isVisible()) panelWin.hide();
      await wait(120);
      await run(`PetRuntime.dismissBubble({ reason: 'g4-cleanup' })`);
      await waitFor(`!window.__petDebug().bubbleId`);
      await waitHost(() => win.isFocusable() === false);

      // 2) Escape 走同一 dismiss，并恢复窗口不可聚焦。
      reply("g4-escape", "第二条带动作的回复：焦点在气泡里按 Escape 应收起气泡并恢复焦点能力。");
      await waitFor(`window.__petDebug().bubbleActions.some(a => a.id === 'chat.continue')`);
      await waitHost(() => win.isFocusable());
      win.focus();
      await wait(180);
      await press("Tab");
      const beforeEscape = await active();
      await press("Escape");
      const dismissed = await waitFor(`!window.__petDebug().bubbleId`);
      const unfocusable = await waitHost(() => win.isFocusable() === false);
      mark("escape-dismisses-and-restores", !!(dismissed && unfocusable), JSON.stringify({ beforeEscape, dismissed, unfocusable, focused: win.isFocused() }));

      // 3) Space 激活按钮也要走同一 bubble:action 闭环。
      reply("g4-space", "第三条带动作的回复：Space 激活同一个动作入口。");
      await waitFor(`window.__petDebug().bubbleActions.some(a => a.id === 'chat.continue')`);
      await waitHost(() => win.isFocusable());
      win.focus();
      await wait(180);
      let beforeSpace = "";
      for (let i = 0; i < 4; i += 1) {
        await press("Tab");
        beforeSpace = await active();
        if (beforeSpace === "chat.continue" || beforeSpace === "panel.open") break;
      }
      await press("Space");
      const spaceActivated = await waitHost(() => panelWin.isVisible());
      mark("space-activates", spaceActivated, JSON.stringify({ beforeSpace, panelVisible: panelWin.isVisible(), keys: await run("window.__g4keys") }));
      if (panelWin.isVisible()) panelWin.hide();
      await wait(100);
      await run(`PetRuntime.dismissBubble({ reason: 'g4-cleanup' })`);

      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE-G4 evidence ${out}`);
      const pass = Object.values(report.status).every((status) => status === "PASS");
      log(`[gate] BUBBLE-G4-GATE ${pass ? "PASS" : "FAIL"} ${JSON.stringify(report.status)}`);
      return { pass, report };
    } catch (error) {
      mark("exception", false, error.stack || error.message);
      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE-G4-GATE FAIL ${error.message}`);
      return { pass: false, report };
    }
}

function runBubbleG4Gate() {
  setTimeout(async () => {
    const { pass } = await runBubbleG4Suite();
    gateCtx().finishGate(pass ? 0 : 1);
  }, 3500);
}

module.exports = { runBubbleG4Gate, runBubbleG4Suite };