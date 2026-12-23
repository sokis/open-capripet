// G3 真实动作闭环：chat reply → registry → DOM button → IPC → panel intent。
// 只覆盖本轮动作与导航；完整键盘、原生命中、资源和性能发布验收归 G4。
"use strict";
const { gateCtx } = require("./context.js");

async function runBubbleG3Suite() {
    const { win, panelWin, panelReady, chatHost, bubbleActions, pluginManager, showPanel, pushToPanel, wait, log, fs, path } = gateCtx();
    const repo = path.resolve(__dirname, "../../..");
    const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const out = path.join(repo, "work", "evidence", "bubble-g0", `${stamp}-g3`);
    fs.mkdirSync(out, { recursive: true });
    const report = { status: {}, checks: [], evidence: out };
    const mark = (name, ok, detail) => {
      report.status[name] = ok ? "PASS" : "FAIL";
      report.checks.push({ name, status: ok ? "PASS" : "FAIL", detail });
      log(`[gate] BUBBLE-G3 ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const run = (code) => win.webContents.executeJavaScript(code, true);
    const panelRun = (code) => panelWin.webContents.executeJavaScript(code, true);
    const waitFor = async (code, target = run, timeout = 6000) => {
      const started = Date.now();
      while (Date.now() - started < timeout) {
        if (await target(code)) return true;
        await wait(50);
      }
      return false;
    };
    const reply = (id, text) => chatHost.push({ channel: "chat", payload: { id, role: "assistant", text } });
    const entry = (id) => bubbleActions.snapshot().entries.find((item) => item.chatMessageId === id);
    const clickTwice = (actionId) => run(`(() => {
      const b = document.querySelector('.bubble-action[data-action-id="${actionId}"]');
      if (!b) return false;
      b.click(); b.click(); return true;
    })()`);
    try {
      await waitFor(`!!(window.PetRuntime && PetRuntime.P && PetRuntime.P.ready && window.__petDebug)`);
      if (!chatHost || !bubbleActions || !panelWin || !pluginManager) throw new Error("G3 宿主依赖未就绪");
      showPanel();
      await wait(200);
      await pluginManager.setEnabled("ai-companion", true);
      pushToPanel("plugins:changed", { at: Date.now() });
      await wait(400);
      const chatTab = await waitFor(`!!document.querySelector('.tab[data-view="care"]')`, panelRun);
      if (!chatTab) {
        report.panelHost = { panelReady };
        report.panelDebug = await panelRun(`(async () => ({ debug:window.__assistantDebug(), tabs:document.getElementById('tabs').textContent, plugins:await petAPI.pluginList() }))()`);
        throw new Error(`陪伴页未就绪 ${JSON.stringify(report.panelDebug)}`);
      }
      await run(`(async () => {
        await petAPI.setSetting('quiet', false);
        await petAPI.setSetting('roam', false);
        await petAPI.setSetting('clickThrough', false);
        PetRuntime.awareOn = false; PetRuntime.reducedMotion = true;
        PetRuntime.setState('idle', { silent:true }); return true;
      })()`);
      if (panelWin.isVisible()) panelWin.hide();

      reply("g3-open", "第一句完整回复。后续正文只应在面板展开。第二句用于验证全文保留。");
      const opened = await waitFor(`(() => {
        const d=window.__petDebug();
        return d.bubbleId && d.bubbleActions.some(a=>a.id==='panel.open')
          && d.bubbleActions.some(a=>a.id==='chat.continue') && d.bubbleBand;
      })()`);
      const active = entry("g3-open");
      mark("reply-actions-active", !!(opened && active && active.state === "active"), JSON.stringify(active));
      const generation = active && active.generation;
      const stale = await run(`petAPI.invokeBubbleAction({bubbleId:${JSON.stringify(active.bubbleId)},generation:${generation + 1},actionId:'panel.open'})`);
      mark("stale-rejected", stale && stale.ok === false && stale.reason === "stale", JSON.stringify(stale));

      mark("dom-double-click", await clickTwice("panel.open"), "真实按钮事件处理路径");
      const panelOpened = await waitFor(`window.__assistantDebug().view === 'chat'`, panelRun);
      await wait(150);
      // 用户消息与回复可能共用 chatMessageId；看全文必须定位到 assistant 行。
      const openMessage = await panelRun(`!!document.querySelector('#chat-log .chat-msg.assistant[data-message-id="g3-open"]')`);
      const openNotFocused = await panelRun(`document.activeElement !== document.getElementById('chat-input')`);
      const consumed = entry("g3-open");
      mark("open-full-message", !!(panelOpened && panelWin.isVisible() && openMessage && openNotFocused),
        JSON.stringify({ panelOpened, visible: panelWin.isVisible(), openMessage, openNotFocused }));
      mark("double-click-consumed", !!(consumed && consumed.state === "consumed"), JSON.stringify(consumed));

      panelWin.hide();
      await wait(100);
      reply("g3-continue", "继续这句对话。输入框应在动作完成后获得焦点。");
      await waitFor(`window.__petDebug().bubbleActions.some(a=>a.id==='chat.continue')`);
      await run(`document.querySelector('.bubble-action[data-action-id="chat.continue"]').click()`);
      const focused = await waitFor(`document.activeElement && document.activeElement.id === 'chat-input'`, panelRun);
      const continueMessage = await panelRun(`!!document.querySelector('[data-message-id="g3-continue"]')`);
      mark("continue-focuses-input", !!(focused && panelWin.isVisible() && continueMessage),
        JSON.stringify({ focused, visible: panelWin.isVisible(), continueMessage }));

      panelWin.hide();
      await wait(100);
      const beforeDuplicate = bubbleActions.snapshot().size;
      reply("g3-continue", "继续这句对话。输入框应在动作完成后获得焦点。");
      await wait(200);
      const noDuplicateBubble = await run(`!window.__petDebug().bubbleId`);
      mark("duplicate-final-suppressed", !!(noDuplicateBubble && bubbleActions.snapshot().size === beforeDuplicate),
        JSON.stringify({ beforeDuplicate, after: bubbleActions.snapshot().size, noDuplicateBubble }));

      reply("g3-expiry", "这条回复用于验证过期动作。按钮不能越过宿主期限。");
      await waitFor(`window.__petDebug().bubbleActions.some(a=>a.id==='panel.open')`);
      const expiring = entry("g3-expiry");
      bubbleActions.report({ bubbleId: expiring.bubbleId, generation: expiring.generation, visible: true, expiresAt: Date.now() - 1 });
      const expired = await run(`petAPI.invokeBubbleAction({bubbleId:${JSON.stringify(expiring.bubbleId)},generation:${expiring.generation},actionId:'panel.open'})`);
      mark("expired-rejected", !!(expired && expired.ok === false && expired.reason === "expired" && !panelWin.isVisible()), JSON.stringify(expired));
      await run(`PetRuntime.dismissBubble({reason:'g3-cleanup'})`);

      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE-G3 evidence ${out}`);
      const pass = Object.values(report.status).every((status) => status === "PASS");
      log(`[gate] BUBBLE-G3-GATE ${pass ? "PASS" : "FAIL"} ${JSON.stringify(report.status)}`);
      return { pass, report };
    } catch (error) {
      mark("exception", false, error.stack || error.message);
      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      log(`[gate] BUBBLE-G3-GATE FAIL ${error.message}`);
      return { pass: false, report };
    }
}

function runBubbleG3Gate() {
  setTimeout(async () => {
    const { pass } = await runBubbleG3Suite();
    gateCtx().finishGate(pass ? 0 : 1);
  }, 3500);
}

module.exports = { runBubbleG3Gate, runBubbleG3Suite };
