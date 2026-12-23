// gates/assistant.js — 助理闭环门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");
const { runAssistantSizeSuite } = require("./assistant-size.js");

function runAssistantGate() {
  const { assistant, pluginManager, packHost, settings, panelWin, showPanel, pushToPanel, win, wait, log, fs, path, screen, platform, evidenceDir, finishGate, argValue, toastUser, rebuildTray, resizePet, resetGateState, interactionWeather, findExample, currentViewportKind, PLUGIN_POLICY, kernel } = gateCtx();
  // 取证固定主题：默认亮色、PANEL_DARK=1 深色，避免跟随开发机系统主题导致截图漂移。
  const darkShot = process.env.PANEL_DARK === "1";
  try { require("electron").nativeTheme.themeSource = darkShot ? "dark" : "light"; } catch { /* 非 Electron 环境 */ }
  const getTrayMenu = () => gateCtx().trayMenu;
  const getTray = () => gateCtx().tray;
  setTimeout(async () => {
    let fails = 0;
    const mark = (name, ok, detail) => {
      if (!ok) fails++;
      log(`[gate] ASSISTANT ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const petDbg = async () => {
      try {
        return await win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null");
      } catch { return null; }
    };
    const panelDbg = async () => {
      try {
        return await panelWin.webContents.executeJavaScript(
          "window.__assistantDebug ? window.__assistantDebug() : null");
      } catch { return null; }
    };

    // UX-02/UX-03 回归：默认轻量档（尚未启用 AI 伙伴、待办为空）的真实面板 → 空态「发现」入口 → 快速输入提醒。
    // 空态/自动展开/2s 推送/手动开合走真实 DOM + 真实 IPC；跑完再显式开启规则页与 AI 伙伴做后续门禁。
    if (panelWin && !panelWin.isDestroyed()) {
      try {
        showPanel();
        await wait(900);
        // 真实天气可能让默认「出门带伞」规则在启动时先落一张卡（out-rain）；
        // 空态 UX 门禁的前置是「没有待处理卡片」，先清掉这类环境自带卡，避免断言随天气变红。
        const ambient = (assistant.items || []).filter(
          (x) => !['done', 'dismissed', 'snoozed'].includes(x.status));
        if (ambient.length) {
          for (const it of ambient) it.status = 'dismissed';
          assistant.persist();
          assistant.emitBrief(true);
          await wait(300);
        }
        let emptyUi = null;
        for (let i = 0; i < 30; i++) {
          emptyUi = await panelWin.webContents.executeJavaScript(`(() => {
            const tab = document.querySelector('.tab[data-view="todo"]'); if (tab) tab.click();
            const link = document.querySelector('#todo-list .empty [data-cmd="open-discover"]');
            return {
              link: !!link,
              text: ((document.querySelector('#todo-list .empty') || {}).textContent || '').replace(/\\s+/g, ' ').trim(),
              events: !!document.querySelector('#events-inner details[data-fold="todo-events"]'),
              tabs: [...document.querySelectorAll('#tabs .tab')].map((t) => t.dataset.view)
            };
          })()`);
          if (emptyUi && emptyUi.link && emptyUi.events) break;
          await wait(120);
        }
        const beforeCount = Number((/已安排\s*(\d+)\s*条/.exec((emptyUi && emptyUi.text) || '') || [])[1] || 0);
        // UX-03：空态「去设置 › 发现」是真实可点入口，点完落到 设置 › 发现，并可切回待办。
        const disc = await panelWin.webContents.executeJavaScript(`(async () => {
          const link = document.querySelector('#todo-list .empty [data-cmd="open-discover"]');
          if (!link) return { clicked: false };
          link.click();
          await new Promise((r) => setTimeout(r, 300));
          const mapOn = !!document.querySelector('#view-map.on');
          const sub = document.querySelector('.subtab[data-sub="map"].on');
          const tabOn = !!document.querySelector('.tab[data-view="settings"].on');
          document.querySelector('.tab[data-view="todo"]').click();
          await new Promise((r) => setTimeout(r, 300));
          return { clicked: true, mapOn, tabOn, sub: sub ? sub.textContent : '', back: !!document.querySelector('#view-todo.on') };
        })()`);
        mark("todo-empty-discover-entry",
          !!(emptyUi && emptyUi.link && beforeCount > 0 && !emptyUi.tabs.includes('care')
            && /已安排\s*\d+\s*条提醒/.test(emptyUi.text) && /发现/.test(emptyUi.text) && /AI 伙伴/.test(emptyUi.text)
            && disc.clicked && disc.mapOn && disc.tabOn && disc.sub === '发现' && disc.back),
          `empty=${JSON.stringify(emptyUi && emptyUi.text)} disc=${JSON.stringify(disc)}`);
        // UX-02：在 todo 真输入框输入并点「记下 / 提醒」，等真实主进程落一条 15 分钟后的喝水事件。
        const qa = await panelWin.webContents.executeJavaScript(`(() => {
          const inp = document.querySelector('#qa-input');
          if (!inp) return { ok: false };
          inp.value = '门禁：15 分钟后提醒我喝水';
          document.querySelector('#qa-go').click();
          return { ok: true };
        })()`);
        let uxEvent = null;
        for (let i = 0; i < 40 && !uxEvent; i++) {
          await wait(100);
          uxEvent = assistant.events.find((e) => /门禁/.test(e.title) && /喝水/.test(e.title)) || null;
        }
        let afterUi = null;
        for (let i = 0; i < 25; i++) {
          await wait(120);
          afterUi = await panelWin.webContents.executeJavaScript(`(() => {
            const fold = document.querySelector('#events-inner details[data-fold="todo-events"]');
            const inner = (document.querySelector('#events-inner') || {}).textContent || '';
            const hit = [...document.querySelectorAll('#events-inner [data-event-id]')].find((n) => /喝水/.test(n.textContent || ''));
            return {
              open: !!fold && fold.open,
              has: /喝水/.test(inner) && /15 分钟后/.test(inner),
              hit: !!hit,
              empty: ((document.querySelector('#todo-list .empty') || {}).textContent || '').replace(/\\s+/g, ' ').trim()
            };
          })()`);
          if (afterUi.open && afterUi.hit && afterUi.has) break;
        }
        const afterCount = Number((/已安排\s*(\d+)\s*条/.exec((afterUi && afterUi.empty) || '') || [])[1] || 0);
        mark("todo-quickadd-expands",
          !!(qa.ok && uxEvent && afterUi && afterUi.open && afterUi.hit && afterUi.has
            && /暂时没有要处理的事项/.test(afterUi.empty) && /已安排/.test(afterUi.empty) && afterCount === beforeCount + 1),
          `event=${uxEvent ? uxEvent.title : 'missing'} count=${beforeCount}->${afterCount} ui=${JSON.stringify(afterUi)}`);
        // 2s brief 推送（以及 2.4s 高亮回落）不得把用户刚看到的新项收起；手动点 summary 仍可开合。
        await wait(2400);
        const stay = await panelWin.webContents.executeJavaScript(`(() => {
          const f = document.querySelector('#events-inner details[data-fold="todo-events"]');
          return { open: !!f && f.open, has: /喝水/.test((document.querySelector('#events-inner') || {}).textContent || '') };
        })()`);
        mark("todo-quickadd-stays-open", stay.open && stay.has, JSON.stringify(stay));
        const fold = await panelWin.webContents.executeJavaScript(`(async () => {
          const d = document.querySelector('#events-inner details[data-fold="todo-events"]');
          if (!d || !d.open) return { ok: false };
          d.querySelector('summary').click();
          await new Promise((r) => setTimeout(r, 150));
          const closedNow = !d.open;
          await new Promise((r) => setTimeout(r, 2400));   // 跨过 2s brief 推送仍保持用户的手动收起
          const stillClosed = !document.querySelector('#events-inner details[data-fold="todo-events"]').open;
          document.querySelector('#events-inner details[data-fold="todo-events"] summary').click();
          await new Promise((r) => setTimeout(r, 2400));   // 手动再展开，推送后也不弹回
          return { ok: true, closedNow, stillClosed, reopened: !!document.querySelector('#events-inner details[data-fold="todo-events"]').open };
        })()`);
        mark("todo-events-manual-fold", fold.ok && fold.closedNow && fold.stillClosed && fold.reopened, JSON.stringify(fold));
        // 清理新增事件，保持后续「每日站会」删除断言与门禁状态干净；面板回到隐藏待命。
        for (const e of assistant.events.filter((x) => /门禁/.test(x.title) && /喝水/.test(x.title))) assistant.removeEvent(e.id);
        assistant.emitBrief(true);
        await wait(500);
        const cleanUi = await panelWin.webContents.executeJavaScript(`!((document.querySelector('#events-inner') || {}).textContent || '').includes('喝水')`);
        mark("todo-quickadd-cleanup", cleanUi && !assistant.events.some((e) => /门禁/.test(e.title) && /喝水/.test(e.title)), `ui=${cleanUi}`);
        panelWin.hide();
      } catch (e) {
        mark("todo-ux-exception", false, e.message);
        log(`[gate] ASSISTANT todo-ux FAIL ${e.message}`);
      }
    }

    // 门禁依赖可选能力：规则页与 AI 伙伴在默认轻量档是关的，测试显式打开。
    try {
      const cap = pluginManager && pluginManager.capabilityStore;
      if (cap) {
        cap.set("assistant.rules", true);
        cap.set("pet.memory", true);
        pushToPanel("capabilities:changed", { at: Date.now() });
      }
      if (pluginManager) await pluginManager.setEnabled("ai-companion", true);
    } catch (e) { log(`[gate] ASSISTANT capability setup FAIL ${e.message}`); }
    await wait(300);

    const before = assistant.brief();
    log(`[gate] ASSISTANT brief scene=${before.scene} emotion=${before.emotion.key} pending=${before.pending.length}`);

    // 0) 安装并启用随手记：后面的随手记断言都走真实示例插件，不是桩。
    let noteReady = false;
    try {
      const ex = findExample("quick-notes");
      if (ex) {
        await pluginManager.install(ex.dir);
        const en = await pluginManager.setEnabled("quick-notes", true);
        noteReady = !!(en && en.ok);
      }
    } catch (e) { log(`[gate] ASSISTANT note-plugin FAIL ${e.message}`); }
    mark("note-plugin", noteReady, noteReady ? "quick-notes enabled" : "missing");
    // A) 普通邮件在深夜 / 休息场景应被压住，只排队不弹
    assistant.push({
      title: "门禁测试邮件 · 季度报表", body: "请查收并在今天下班前确认。",
      sender: "finance@example.com", url: "https://example.com/report",
      kind: "mail", priority: "high", actions: ["open_url", "snooze", "done"]
    }, "internal");
    await wait(1000);
    const held = assistant.debug().items.find((x) => x.title.includes("季度报表"));
    log(`[gate] ASSISTANT quiet-hold received=${!!held} shown=${!!(held && held.shownAt)}`);
    // 造一条 snoozed 项：稍后验证待办页真的把它渲染进「已安排」，
    // 而不是只看那个永远存在的分组标题。
    let snoozedTitle = "";
    if (held) {
      const sn = assistant.act(held.id, "snooze", 10);
      if (sn && sn.ok) snoozedTitle = held.title;
      else log(`[gate] ASSISTANT snooze-setup FAIL ${(sn && sn.error) || "unknown"}`);
    }
    // 面板默认不许被卡片顶出来：卡片只在桌宠头顶冒泡
    log(`[gate] ASSISTANT panel-auto-open=${!!(panelWin && panelWin.isVisible())} want=false`);
    // B) urgent 通知必须立刻弹出，验证「及时」
    assistant.push({
      title: "门禁紧急通知 · 审批", body: "这条需要马上处理。",
      sender: "system", url: "https://example.com/approve",
      kind: "notification", priority: "urgent", actions: ["open_url", "done"]
    }, "internal");
    await wait(600);
    const card = assistant.debug().items.find((x) => x.title.includes("门禁紧急通知"));
    log(`[gate] ASSISTANT urgent-card=${card ? card.id : "MISSING"} shown=${!!(card && card.shownAt)}`);
    // C) 自然语言快速提醒：解析入库 + 明确拒绝 + 到点即弹管道
    const q = assistant.quickAdd("1分钟后 起身活动");
    log(`[gate] ASSISTANT quickadd=${q.ok} at=${(q.event && q.iso) || q.error} pretty=${q.pretty || "-"}`);
    let confirmSeen = false;
    for (let i = 0; i < 20; i++) {
      await wait(100);
      const d = await petDbg();
      if (d && /已设好提醒/.test(d.bubbleText || "")) { confirmSeen = true; break; }
    }
    mark("quickadd-confirm", q.ok && confirmSeen, q.ok ? "bubble seen" : q.error);
    // 有时间但没内容仍然是错误，不能被「随手记」吞掉
    const qBad = assistant.quickAdd("1分钟后");
    mark("quickadd-invalid", !qBad.ok && qBad.error === "no-title", qBad.error || "-");

    // 随手记：无时间文本 → 宿主广播 → 插件建任务
    const qn = assistant.quickAdd("给王工回邮件");
    const noteTasks = pluginManager.listTasks("quick-notes");
    mark("note-task",
      qn.ok && qn.kind === "note" &&
      noteTasks.some((t) => t.title.includes("给王工回邮件")),
      `kind=${qn.kind || qn.error} tasks=${noteTasks.length}`);

    // 核心记录不依赖示例插件：没人接单时宿主也必须建成可持久化的 30 分钟提醒。
    await pluginManager.setEnabled("quick-notes", false);
    const qn2 = assistant.quickAdd("这条没有插件接");
    const fallbackEvent = qn2.event && assistant.events.find((e) => e.id === qn2.event.id);
    mark("note-host-fallback", !!(qn2.ok && qn2.fallback && fallbackEvent),
      `kind=${qn2.kind || qn2.error} event=${fallbackEvent ? fallbackEvent.at : "missing"}`);
    await pluginManager.setEnabled("quick-notes", true);
    // 触发时间钉在当前分钟：评估窗口 [at, at+5] 立刻命中 → 验证事件→卡片整条链路
    const t = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const isoNow = `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}T${p2(t.getHours())}:${p2(t.getMinutes())}:00`;
    assistant.addEvent({
      title: "门禁快速提醒 · 到点即弹", at: isoNow, repeat: "none", leadMin: 0,
      priority: "urgent", scene: "work", body: "quickadd pipeline", actions: ["done"]
    });
    // 卡片队列有 20s 防刷屏节流（上一张 urgent 卡刚弹过），必须等它真的弹出来，
    // 不能用固定短等待把「排队中」误判成「没弹出」。
    let qc = null;
    for (let i = 0; i < 28; i++) {
      await wait(1000);
      qc = assistant.debug().items.find((x) => x.title.includes("到点即弹"));
      if (qc && qc.shownAt) break;
    }
    log(`[gate] ASSISTANT quickadd-card=${qc ? qc.id : "MISSING"} shown=${!!(qc && qc.shownAt)}`);

    // 任务到期：只认气泡元素真实可见。lastToast 在 speak() 之前写入，
    // 被排队/抑制的通知也会留下记录，不能当作送达证据。
    const dueId = pluginManager.addTask("gate", { title: "门禁到期任务", dueAt: Date.now() - 1 });
    let dueSeen = false;
    for (let i = 0; i < 120; i++) {
      await wait(100);
      const d = await petDbg();
      if (d && /门禁到期任务/.test(d.bubbleText || "")) { dueSeen = true; break; }
    }
    mark("task-due-bubble", !!dueId && dueSeen, `${dueId || "-"} bubble=${dueSeen}`);
    // 送达回执：气泡真的显示后，宿主才写 notifiedAt。
    await wait(400);
    const acked = pluginManager.listTasks("gate").find((t) => t.id === dueId);
    mark("task-due-ack", !!acked && typeof acked.notifiedAt === "number",
      `${dueId || "-"} notifiedAt=${acked ? acked.notifiedAt : "missing"}`);

    // 完成反馈：读渲染器真实状态，不读日志
    let greetSeen = false;
    const doneOk = pluginManager.completeTask(dueId);
    for (let i = 0; i < 30; i++) {
      await wait(100);
      const d = await petDbg();
      if (d && d.state === "greet") { greetSeen = true; break; }
    }
    mark("task-done-feedback", doneOk && greetSeen, greetSeen ? "state=greet" : "no greet");
    // 负向：quiet 下到期提醒不冒泡、也不盖 notifiedAt（等关闭安静模式后重试）。
    settings.quiet = true;
    const quietId = pluginManager.addTask("gate", { title: "门禁静默任务", dueAt: Date.now() - 1 });
    await wait(6000);
    const quietTask = pluginManager.listTasks("gate").find((t) => t.id === quietId);
    const quietDbg = await petDbg();
    mark("task-due-quiet-held",
      !!quietId && quietTask && !quietTask.notifiedAt && !/门禁静默任务/.test((quietDbg && quietDbg.bubbleText) || ""),
      `${quietId || "-"} notifiedAt=${quietTask ? quietTask.notifiedAt : "missing"}`);
    settings.quiet = false;
    pluginManager.completeTask(quietId);

    assistant.setScene("work", 60);
    log(`[gate] ASSISTANT scene-after-set=${assistant.brief().scene}`);
    await wait(900);
    if (card) {
      const before = assistant.debug();
      const r = assistant.act(card.id, "done");
      log(`[gate] ASSISTANT action=${r.ok} status=${r.item ? r.item.status : "-"}`);
      // 卡片动作必须进统一账本（scope=card），而且只能记一次、不能算进宠物动作账。
      const after = assistant.debug();
      const last = (after.actions || []).slice(-1)[0] || null;
      mark("card-scope-ledger",
        !!(r.ok && after.cardCount === (before.cardCount || 0) + 1
          && after.actionCount === before.actionCount
          && last && last.scope === "card" && last.status === "completed"
          && /^card:/.test(last.actionId || "")),
        `card=${before.cardCount}->${after.cardCount} pet=${before.actionCount}->${after.actionCount}` +
        ` last=${last ? last.scope + "/" + last.status + "/" + last.actionId : "-"}`);
    }
    await wait(600);
    const b = assistant.brief();
    log(`[gate] ASSISTANT final scene=${b.scene} emotion=${b.emotion.key} cards=${b.stats.cards} actions=${b.stats.actions} weather=${b.weather ? b.weather.summary : "-"}`);
    if (panelWin && !panelWin.isDestroyed()) {
      try {
        // 面板现在不会自己弹了，截图前显式打开一次（走的就是用户主动打开的那条路径）
        showPanel();
        await wait(900);
        // G2 默认信息架构：4 个主视图 + 设置底部单一高级入口；待办分组可见；
        // 手动场景只在设置›通用（远程/强制场景入口不复刻到别处）；心情控制只在
        // 高级诊断抽屉里（「陪伴」只读展示当前心情），所以通用设置里不应出现 mood 写入。
        const nav = await panelWin.webContents.executeJavaScript(`(async () => {
          const tabs = [...document.querySelectorAll('#tabs .tab')]
            .map((t) => (t.textContent || '').replace(/\\d+/g, '').trim());
          document.querySelector('.tab[data-view="settings"]').click();
          const s = document.querySelector('#settings-inner');
          const settingsEntries = {
            scene: s.querySelectorAll('[data-cmd="scene"]').length,
            mood: s.querySelectorAll('[data-cmd="mood"]').length
          };
          const advancedEntries = document.querySelectorAll('[data-cmd="open-advanced"]').length;
          const advancedSubtabs = document.querySelectorAll('.subtab[data-sub="advanced"]').length;
          document.querySelector('[data-cmd="open-advanced"]').click();
          await new Promise((r) => setTimeout(r, 30));
          const advancedOpen = !!document.querySelector('#view-advanced.on');
          const advancedControls = {
            webhook: !!document.querySelector('#advanced-inner [data-cmd="toggle"][data-id="webhook"]'),
            mail: !!document.querySelector('#advanced-inner [data-cmd="toggle"][data-id="mail"]')
          };
          document.querySelector('.tab[data-view="todo"]').click();
          return {
            tabs,
            hasPet: !!document.querySelector('.tab[data-view="pet"]'),
            advancedEntries,
            advancedSubtabs,
            advancedOpen,
            advancedControls,
            hintText: (document.querySelector('#hint-text') || {}).textContent || '',
            chipWeather: (document.querySelector('#chip-weather') || {}).textContent || '',
            noWeatherLine: !document.querySelector('#todo-weather'),
            scheduled: !!document.querySelector('[data-section="todo-scheduled"]'),
            eventsText: (document.querySelector('#events-inner') || {}).textContent || '',
            settingsEntries
          };
        })()`);
        mark("nav-four-views", nav.tabs.length === 4 && nav.hasPet, JSON.stringify(nav.tabs));
        mark("advanced-single-entry", nav.advancedEntries === 1 && nav.advancedSubtabs === 0,
          `entries=${nav.advancedEntries} subtabs=${nav.advancedSubtabs}`);
        mark("advanced-opens", nav.advancedOpen === true, `advancedOpen=${nav.advancedOpen}`);
        mark("advanced-controls", nav.advancedControls.webhook && nav.advancedControls.mail,
          JSON.stringify(nav.advancedControls));
        // 天气只在顶部提示条出现一次；待办页不再重复一行天气。
        // 「已安排」分组里要真的出现刚才那位 snoozed 项的标题。
        const wb = assistant.brief().weather;
        const advice = wb && wb.hints && wb.hints[0] ? wb.hints[0].text : '';
        const chip = nav.chipWeather || '';
        const weatherOk = nav.noWeatherLine && (!wb || (
          chip.includes(wb.desc) &&
          (wb.temp == null || chip.includes(wb.temp + '°')) &&
          (!wb.city || chip.includes(wb.city)) &&
          (wb.rainProb == null || chip.includes(`降水 ${wb.rainProb}%`)) &&
          (!advice || nav.hintText.includes(advice))
        ));
        const snoozedOk = !!snoozedTitle && nav.eventsText.includes(snoozedTitle);
        mark("todo-split", weatherOk && nav.scheduled && snoozedOk,
          `chip=${JSON.stringify(chip)} hint=${JSON.stringify(nav.hintText)} advice=${JSON.stringify(advice)} noWeatherLine=${nav.noWeatherLine} scheduled=${nav.scheduled} snoozed=${snoozedOk}`);
        // 手动场景是设置›通用里的唯一场景写入组；心情写入不能出现在通用设置里（免得和高级诊断重复）。
        mark("settings-scene-single-mood-none", nav.settingsEntries.scene > 0 && nav.settingsEntries.mood === 0,
          JSON.stringify(nav.settingsEntries));
        // 称呼设置必须真的从面板写进 PackHost，而不是只改输入框。
        // 普通门禁的 PackHost 不落盘（getState/patchState 为空），所以这里验「生效配置」；
        // 持久化由 --gate-persona 走真实 setIdentity 覆盖。
        const uiFields = await panelWin.webContents.executeJavaScript(`(async () => {
          document.querySelector('.tab[data-view="settings"]').click();
          await new Promise((r) => setTimeout(r, 300));
          const pet = document.querySelector('#ident-pet');
          const addr = document.querySelector('#ident-addr');
          const save = document.querySelector('[data-cmd="identity-save"]');
          if (pet) pet.value = '阿羯';
          if (addr) addr.value = '老板';
          if (save) save.click();
          return { hasPet: !!pet, hasAddr: !!addr, hasSave: !!save };
        })()`);
        mark("identity-ui-fields", uiFields.hasPet && uiFields.hasAddr && uiFields.hasSave,
          JSON.stringify(uiFields));
        let identAfter = null;
        for (let i = 0; i < 20; i++) {
          identAfter = packHost.info().identity;
          if (identAfter.petName === '阿羯' && identAfter.address === '老板') break;
          await wait(100);
        }
        mark("identity-ui-save", !!identAfter && identAfter.petName === '阿羯'
          && identAfter.address === '老板', JSON.stringify(identAfter));
        await panelWin.webContents.executeJavaScript(`(async () => {
          document.querySelector('#ident-pet').value = '';
          document.querySelector('#ident-addr').value = '';
          document.querySelector('[data-cmd="identity-reset"]').click();
          document.querySelector('.tab[data-view="todo"]').click();
          return true;
        })()`);
        let identReset = null;
        for (let i = 0; i < 20; i++) {
          identReset = packHost.info().identity;
          if (identReset.petName === '小羯' && identReset.address === '') break;
          await wait(100);
        }
        mark("identity-ui-reset", !!identReset && identReset.petName === '小羯'
          && identReset.address === '', JSON.stringify(identReset));
        // 面板「宠物」页改设置必须走与托盘相同的写入路径（settings:set → 主进程真值）。
        const qBefore = settings.roam;
        await panelWin.webContents.executeJavaScript(`(async () => {
          document.querySelector('.tab[data-view="pet"]').click();
          await new Promise((r) => setTimeout(r, 300));
          const el = document.querySelector('#packs-inner [data-cmd="pet-toggle"][data-id="roam"]');
          if (el) el.click();
          return true;
        })()`);
        await wait(400);
        const qAfter1 = settings.roam;
        await panelWin.webContents.executeJavaScript(`(async () => {
          const el = document.querySelector('#packs-inner [data-cmd="pet-toggle"][data-id="roam"]');
          if (el) el.click();
          document.querySelector('.tab[data-view="todo"]').click();
          return true;
        })()`);
        await wait(400);
        const qAfter2 = settings.roam;
        mark("pet-view-toggle", qAfter1 === !qBefore && qAfter2 === qBefore, `${qBefore}->${qAfter1}->${qAfter2}`);
        // 待办页是否真的把插件任务渲染出来：读面板 DOM，不读内存列表
        const pd = await panelDbg();
        const domTasks = (pd && pd.tasks) || [];
        mark("todo-merged",
          domTasks.some((t) => /回看：给王工回邮件/.test(t.text)),
          JSON.stringify(domTasks));
        const img = await panelWin.capturePage();
        fs.writeFileSync(path.join(evidenceDir(), darkShot ? "assistant-panel-dark.png" : "assistant-panel.png"), img.toPNG());
        log("[gate] ASSISTANT panel evidence saved");
        if (darkShot) {
          const dk = await panelWin.webContents.executeJavaScript(`(() => ({
            dark: matchMedia('(prefers-color-scheme: dark)').matches,
            ink: getComputedStyle(document.documentElement).getPropertyValue('--ink').trim()
          }))()`);
          mark("panel-dark-theme", dk.dark && dk.ink === "#e8eef8", JSON.stringify(dk));
        }
        // 删除日程必须两步：第一次点击只进入确认态，事件仍在；点确认后才真的删。
        // 放在截图之后，避免证据图里少一条日程。
        const arm = await panelWin.webContents.executeJavaScript(`(async () => {
          const btn = document.querySelector('[data-cmd="del-event"]');
          if (!btn) return { armed: false, title: '' };
          const title = (btn.closest('.item').querySelector('h3 .evt-title') || btn.closest('.item').querySelector('h3') || {}).textContent || '';
          btn.click();
          await new Promise((r) => setTimeout(r, 60));
          return { armed: !!document.querySelector('[data-cmd="del-event-confirm"]'), title };
        })()`);
        const kept = !!arm.title && assistant.events.some((e) => e.title === arm.title);
        const confirmed = await panelWin.webContents.executeJavaScript(`(() => {
          const b = document.querySelector('[data-cmd="del-event-confirm"]');
          if (!b) return false; b.click(); return true;
        })()`);
        await wait(800);
        const removed = !!arm.title && !assistant.events.some((e) => e.title === arm.title);
        mark("event-delete-confirm", arm.armed && kept && confirmed && removed,
          `title=${JSON.stringify(arm.title)} armed=${arm.armed} kept=${kept} confirmed=${confirmed} removed=${removed}`);
        // Esc 在确认态与输入聚焦时不能收起面板：确认态被清掉，输入框失焦。
        const esc = await panelWin.webContents.executeJavaScript(`(async () => {
          document.querySelector('.tab[data-view="todo"]').click();
          const btn = document.querySelector('[data-cmd="del-event"]');
          if (btn) btn.click();
          await new Promise((r) => setTimeout(r, 60));
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const armedAfter = !!document.querySelector('[data-cmd="del-event-confirm"]');
          const inp = document.querySelector('#qa-input');
          inp.focus();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          return { armedAfter, stillFocused: document.activeElement === inp };
        })()`);
        mark("esc-does-not-hide", !esc.armedAfter && !esc.stillFocused && panelWin.isVisible(),
          `armedAfterEsc=${esc.armedAfter} inputFocused=${esc.stillFocused} visible=${panelWin.isVisible()}`);
        // 清空对话同样两步：第一次只把按钮切到确认态，第二次才真正清空。
        const clear1 = await panelWin.webContents.executeJavaScript(`(() => {
          document.querySelector('.tab[data-view="care"]').click();
          const more = document.querySelector('#chat-more'); if (more) more.click();
          const menu = document.querySelector('#chat-menu');
          const b = document.querySelector('#chat-clear');
          if (!b || !menu || menu.hidden) return null;
          b.click();
          return { text: b.textContent, primary: b.classList.contains('primary'), bg: getComputedStyle(b).backgroundColor,
            menuOpen: !menu.hidden, moreExpanded: (more && more.getAttribute('aria-expanded')) === 'true' };
        })()`);
        await wait(400);
        const clear2 = await panelWin.webContents.executeJavaScript(`(() => {
          const b = document.querySelector('#chat-clear');
          if (!b) return null;
          b.click();
          return true;
        })()`);
        await wait(600);
        const clearText = await panelWin.webContents.executeJavaScript(
          `(document.querySelector('#chat-clear') || {}).textContent || ''`);
        mark("chat-clear-confirm", !!(clear1 && clear1.menuOpen && clear1.moreExpanded && clear1.text === '确认清空' && clear1.primary &&
          clear1.bg !== 'rgba(0, 0, 0, 0)' && clear2 && clearText === '清空对话'),
          `first=${JSON.stringify(clear1 && clear1.text)} bg=${clear1 && clear1.bg} menu=${clear1 && clear1.menuOpen}/${clear1 && clear1.moreExpanded} second=${clear2} after=${JSON.stringify(clearText)}`);
        // 发送后立刻出现「正在想…」并禁用发送；回复到达后由流式推送清掉占位。
        // P1 起发送可排队（不再禁用发送按钮）；发送后异步等宿主 chat:stream 用户消息，
        // 占位气泡在这期间出现，回复到达后由流式推送清掉。
        const pend = await panelWin.webContents.executeJavaScript(`(async () => {
          const form = document.querySelector('#chat-form');
          const inp = document.querySelector('#chat-input');
          const log = document.querySelector('#chat-log');
          if (!form || !inp || !log) return null;
          // 占位可能只出现一瞬（模型失败报错很快）；用 MutationObserver 记录它是否出现过。
          let bubble = false;
          const mo = new MutationObserver(() => {
            if (document.querySelector('.chat-msg.pending')) bubble = true;
          });
          mo.observe(log, { childList: true, subtree: true });
          inp.value = '门禁：占位检查';
          form.requestSubmit();
          await new Promise((r) => setTimeout(r, 1200));
          mo.disconnect();
          return { bubble };
        })()`);
        mark("chat-pending", !!(pend && pend.bubble), JSON.stringify(pend));
        // 面板可缩放：相对当前尺寸放大，再走一次 showPanel，不能被重置回默认。
        // 不硬编码像素值，避免小屏/高 DPI 被工作区夹取后误报。
        const rb = panelWin.getBounds();
        const resizable = panelWin.isResizable();
        try {
          panelWin.setSize(rb.width + 40, rb.height + 40);
          await wait(700);
          showPanel();
          await wait(300);
          const nb = panelWin.getBounds();
          mark("panel-resize-kept", resizable && nb.width > rb.width && nb.height > rb.height,
            `${rb.width}x${rb.height} -> ${nb.width}x${nb.height} resizable=${resizable}`);
        } finally {
          panelWin.setSize(rb.width, rb.height);
          await wait(500);
        }
      } catch (e) {
        // 面板断言整段在 try 里；抛异常时如果不记失败，fails 仍为 0，
        // 元素改名或 executeJavaScript 超时都会被误判成 PASS。
        mark("panel-exception", false, e.message);
        log(`[gate] ASSISTANT panel capture FAIL ${e.message}`);
      }
    }
    // ---------- S3：用户自定义提醒 + 系统通知 ----------
    let restoreSend = null;
    let savedQuietHours = null;
    let quietHoursOverridden = false;
    try {
      const { runtimeRequire } = require("./runtime.js");
      const notifyMod = runtimeRequire("hostkit/notify.js");
      assistant.stop();   // 关掉 1s 心跳：规则测试全部用显式 tick，避免后台 tick 抢卡造成假失败
      // 规则断言不该被真实时钟影响：23:00–07:00 的默认免打扰会正确地拦住 normal 卡片。
      // 这一段只验证规则→卡片→动作→通知，临时放开时段限制，finally 恢复。
      savedQuietHours = assistant.settings.quietHours;
      assistant.settings.quietHours = [];
      quietHoursOverridden = true;
      const calls = [];
      notifyMod._setTransport((n) => { calls.push(n); return true; });
      try {
        const rulesApi = assistant.rules;
        mark("rules-ready", !!(rulesApi && rulesApi.add && Array.isArray(assistant.userRules)),
          rulesApi ? rulesApi.file : "missing");
        // 非法输入必须拒绝：时间/间隔
        const badTime = rulesApi.add({ title: "坏时间", at: "25:99" });
        const badEvery = rulesApi.add({ title: "坏间隔", everyMin: 1 });
        mark("rules-validate", badTime.ok === false && badTime.error === "bad-time" &&
          badEvery.ok === false && badEvery.error === "bad-interval", `${badTime.error}/${badEvery.error}`);
        // 用户规则真的参与调度：everyMin 规则在 tick 后产出一张 rule 卡
        const add = rulesApi.add({ title: "门禁自定义提醒", body: "该起来活动了", everyMin: 60, scene: "*", pet: "nod" });
        assistant.userRules = rulesApi.list();
        mark("rules-add", add.ok === true && rulesApi.list().length === 1, add.ok ? add.rule.id : add.error);
        let disk = null;
        try { disk = JSON.parse(fs.readFileSync(rulesApi.file, "utf8")); } catch { disk = null; }
        mark("rules-persist", !!(disk && Array.isArray(disk.rules) && disk.rules.length === 1),
          disk ? `${disk.rules.length} rule` : "missing");
        // 记录宿主真实下发的 pet:cmd：卡片声明了 pet 就必须有 action（不靠渲染器自证）
        const sent = [];
        const wc = win.webContents;
        const origSend = wc.send.bind(wc);
        wc.send = (ch, payload) => { if (ch === "pet:cmd") sent.push(payload); return origSend(ch, payload); };
        restoreSend = () => { try { wc.send = origSend; } catch { /* 窗口已销毁 */ } };
        sent.length = 0;   // 只记录这张卡引起的下发
        // 窗口隐藏 → 下一 tick 出卡 → 宿主应发系统通知 + 卡片动作
        gateCtx().hidePetWindow();
        for (let i = 0; i < 30 && win.isVisible(); i++) await wait(100);
        assistant.fired = {};
        assistant.lastCardAt = 0;
        assistant.tick();
        let ruleCard = null;
        for (let i = 0; i < 30 && !ruleCard; i++) {
          if (i % 10 === 9) { assistant.lastCardAt = 0; assistant.tick(); }
          ruleCard = assistant.debug().items.find((x) => x.title === "门禁自定义提醒") || null;
          if (!ruleCard) await wait(100);
        }
        mark("rules-fires", !!ruleCard, ruleCard ? `${ruleCard.kind}/${ruleCard.source} pet=${JSON.stringify(ruleCard.pet)}` : "no-card");
        // 显式再 emit 一次同一张卡：只验宿主「卡片 → pet:cmd」接线，不等 pump 时序。
        if (ruleCard) assistant.showCard(ruleCard, true);
        await wait(150);
        const petCmd = sent.find((p) => p && p.type === "action" && p.id === "nod" && p.source === "assistant");
        mark("card-sends-action", !!petCmd && ruleCard && ruleCard.pet === "nod",
          `sent=${JSON.stringify(sent).slice(0, 220)} cardPet=${JSON.stringify(ruleCard && ruleCard.pet)}`);

        mark("notify-on-hidden", calls.length >= 1 && win.isVisible() === false,
          `calls=${calls.length} visible=${win.isVisible()}`);
        // 提醒里的 pet 动作走统一 Intent：intentLog 应有 source=assistant / actionId=nod
        const intent = await (async () => {
          for (let i = 0; i < 25; i++) {
            const d = await petDbg();
            const list = (d && d.intentLog) || [];
            const hit = [...list].reverse().find((x) => x && x.source === "assistant" && x.actionId === "nod");
            if (hit) return hit;
            await wait(100);
          }
          return null;
        })();
        const intentTail = (await petDbg()) ? ((await petDbg()).intentLog || []) : [];
        mark("reminder-intent", !!intent, intent ? `${intent.source}/${intent.kind}/${intent.status}`
          : "no-intent " + JSON.stringify(intentTail.slice(-3).map((x) => ({ s: x.source, k: x.kind, a: x.actionId, st: x.status }))));
        // 系统通知开关：关掉后同一规则的下一张卡不再通知（窗口仍隐藏）
        assistant.setSetting("systemNotify", false);
        assistant.items = assistant.items.filter((x) => x.title !== "门禁自定义提醒");
        assistant.fired = {};
        assistant.lastCardAt = 0;
        const before = calls.length;
        assistant.tick();
        await wait(250);
        const offCard = assistant.debug().items.find((x) => x.title === "门禁自定义提醒");
        mark("notify-off", !!offCard && calls.length === before, `card=${!!offCard} calls ${before}→${calls.length}`);
        assistant.setSetting("systemNotify", true);
        // 删规则后不再产出：清掉旧卡、清冷却，再 tick
        const removed = rulesApi.remove(add.rule.id);
        assistant.userRules = rulesApi.list();
        assistant.items = assistant.items.filter((x) => x.title !== "门禁自定义提醒");
        assistant.fired = {};
        assistant.lastCardAt = 0;
        assistant.tick();
        await wait(200);
        const gone = !assistant.debug().items.some((x) => x.title === "门禁自定义提醒") && removed.ok;
        mark("rules-remove", gone, `ok=${removed.ok} userRules=${assistant.userRules.length}`);
        // 面板「设置 › 提醒规则」：能看到内置规则列表（自定义已删）
        showPanel();
        await wait(500);
        if (panelWin && !panelWin.isDestroyed()) {
          await panelWin.webContents.executeJavaScript(`(() => {
            const t = document.querySelector('.tab[data-view="settings"]'); if (t) t.click(); return true;
          })()`).catch(() => {});
          await wait(600);
          const sub = await panelWin.webContents.executeJavaScript(`(() => {
            const b = document.querySelector('.subtab[data-sub="rules"]'); if (!b) return false; b.click(); return true;
          })()`).catch(() => false);
          let rows = 0;
          for (let i = 0; i < 25 && rows === 0; i++) {
            rows = await panelWin.webContents.executeJavaScript(
              `document.querySelectorAll('#rules-inner [data-default-rule]').length`).catch(() => 0);
            if (!rows) await wait(120);
          }
          mark("rules-panel", !!sub && rows > 0, `sub=${sub} defaults=${rows}`);
        }
      } finally {
        if (restoreSend) restoreSend();
        if (quietHoursOverridden) assistant.settings.quietHours = savedQuietHours;
        notifyMod._setTransport(null);
        if (assistant.rules && assistant.userRules.length) {
          for (const r of assistant.userRules) assistant.rules.remove(r.id);
          assistant.userRules = [];
        }
        gateCtx().showPetWindow();
        try { assistant.start(); } catch { /* 恢复失败不影响门禁结论 */ }
      }
    } catch (e) {
      mark("rules-exception", false, e.message);
    }
    if (panelWin && !panelWin.isDestroyed()) {
      await runAssistantSizeSuite({ win, panelWin, mark, petDbg, wait, log, fs, path, screen, platform, resizePet, evidenceDir });
    }
    const conclusion = `ASSISTANT-GATE ${fails ? "FAIL" : "PASS"} fails=${fails}`;
    log(conclusion);
    // 结论后立即收尾：旧版只靠 --gate-exit 预算退出，门禁时长会被预算拖满。
    finishGate(fails ? 1 : 0);
  }, 5000);
}

// 场景门禁：证明「场景判定」是算出来的，不是写死的文案。
//   S1 前台应用真读到了（lsappinfo，无需辅助功能授权）
//   S2 映射表可反查：每个关键词喂回 appScene 必须还原成同一场景
//   S3 应用线索真参与打分：分差必须正好等于 appHintWeight
//   S4 手动覆盖能切换，且 scene-history 落盘的 from ≠ to（这就是之前写错的那条）
//   S5 quiet 场景真压得住非紧急提醒，urgent 照常放行
//   S6 brief 里判定依据字段齐全（面板才有东西可摊开）

module.exports = { runAssistantGate };
