// gates/plugin-author.js — W2 作者闭环门禁（真 Electron / 真 PluginManager / 真面板 / 随包“专注教练”示例）。
// 覆盖：示例静态清单 → 安装默认停用 → 启用后面板二级页 → 列表空态 → 表单真实建任务并开始专注 →
// 宿主校验拒绝 → 行操作开始/结束/完成 → 设置生效 → 5 个 Bot 工具装载 → 停用/再启用 →
// 卸载清理 → 错误/转义夹具（错误展示、重试、保留输入、纯文本无注入）。
"use strict";
const { gateCtx } = require("./context.js");
const { pluginToolName } = require("../runtime/src/body/contributions.js");

const FOCUS_ID = "focus-timer";
const ERROR_ID = "author-panel-err";
const FOCUS_TOOLS = ["focusStatus", "startFocus", "finishFocus", "addFocusTask", "completeFocusTask"];
const ERROR_PLUGIN = {
  kind: "plugin",
  id: ERROR_ID,
  name: "面板错误示例",
  version: "1.0.0",
  apiVersion: 1,
  main: "main.js",
  capabilities: [],
  permissions: [],
  description: "门禁夹具：列表错误、表单错误、HTML 文本与未声明 action。",
  panel: [
    { id: "safe", label: "安全列表", kind: "list", zone: "pet", order: 90, command: "safeList" },
    { id: "broken", label: "坏列表", kind: "list", zone: "pet", order: 91, command: "badList" },
    {
      id: "form", label: "错误表单", kind: "form", zone: "pet", order: 92, command: "badForm",
      submitLabel: "提交",
      fields: [{ key: "word", label: "一句话", type: "text", required: true, maxLength: 40 }],
    },
  ],
  contributions: {
    commands: [
      { id: "safeList", label: "读取安全列表" },
      { id: "badList", label: "读取失败列表" },
      { id: "badForm", label: "提交错误表单" },
      { id: "badAction", label: "失败操作" },
    ],
  },
};
const ERROR_MAIN = `
ctx.commands.on("safeList", function () {
  return {
    summary: "<b>摘要</b> 不是 HTML",
    empty: "空",
    items: [{
      id: "safe-1",
      title: "<img src=x onerror=\\"window.__ppXss=1\\">纯文本",
      meta: "<b>meta</b>",
      badge: "<i>徽章</i>",
      actions: [
        { id: "gone", label: "不该出现", command: "notDeclared", payload: {} },
        { id: "ok", label: "正常按钮", command: "badAction", payload: {} }
      ]
    }]
  };
});
ctx.commands.on("badList", function () { return { ok: false, error: "读取失败（门禁）" }; });
ctx.commands.on("badForm", function (raw) {
  var p = JSON.parse(raw);
  return { ok: false, error: "输入不被接受：" + String(p.word || "") };
});
ctx.commands.on("badAction", function () { return { ok: false, error: "操作失败（门禁）" }; });
`;

function runPluginAuthorGate() {
  setTimeout(async () => {
    const ctx = gateCtx();
    const { app, fs, path, wait, log, finishGate, pluginManager, chatHost, panelWin, showPanel, findExample, listExamples } = ctx;
    let fails = 0;
    const mark = (name, ok, detail) => {
      if (!ok) fails += 1;
      log(`[gate] PLUGIN-AUTHOR ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const cleanup = async () => {
      for (const id of [FOCUS_ID, ERROR_ID]) {
        try {
          if (pluginManager && pluginManager.list().some((p) => p.id === id)) await pluginManager.uninstall(id);
        } catch { /* 清理失败不覆盖门禁结论 */ }
      }
    };
    try {
      if (!pluginManager || !chatHost || !chatHost.bot || !panelWin || panelWin.isDestroyed()) {
        throw new Error("W2 门禁依赖的 pluginManager / chatHost.bot / panelWin 未就绪");
      }
      const examples = listExamples();
      const ex = findExample(FOCUS_ID);
      mark("author-examples-bundled",
        !!(ex && examples.some((e) => e.id === FOCUS_ID) && examples.some((e) => e.id === "panel-demo")),
        examples.map((e) => e.id).join(","));
      if (!ex) throw new Error("缺少随包示例 focus-timer");
      const manifest = JSON.parse(fs.readFileSync(path.join(ex.dir, "plugin.json"), "utf8"));
      const kinds = (manifest.panel || []).map((p) => `${p.id}:${p.kind}`).join(",");
      mark("author-example-manifest",
        !!(manifest.name === "专注教练" && (manifest.panel || []).some((p) => p.kind === "list")
          && (manifest.panel || []).some((p) => p.kind === "form")
          && ((manifest.contributions || {}).commands || []).length >= 6
          && ((manifest.contributions || {}).botTools || []).length === 5
          && (manifest.settings || []).length >= 3),
        `kinds=${kinds} commands=${((manifest.contributions || {}).commands || []).length} tools=${((manifest.contributions || {}).botTools || []).length}`);

      const aiOn = await pluginManager.setEnabled("ai-companion", true);
      if (!aiOn || aiOn.ok !== true) log(`[gate] PLUGIN-AUTHOR ai-companion 启用：${JSON.stringify(aiOn)}`);
      showPanel();
      await wait(700);
      const panelJs = (js) => panelWin.webContents.executeJavaScript(js, true);
      const waitFor = async (fn, timeout = 12000, step = 150) => {
        const t0 = Date.now();
        while (Date.now() - t0 < timeout) {
          const v = await Promise.resolve().then(fn).catch(() => null);
          if (v) return v;
          await wait(step);
        }
        return null;
      };
      const apiReady = await waitFor(async () => panelJs("!!(window.petAPI && window.petAPI.pluginPanelLoad && window.petAPI.pluginPanelSubmit && window.petAPI.pluginPanelAction)"), 9000, 150);
      if (!apiReady) throw new Error("面板插件 API 就绪超时");

      const enterPet = async () => {
        const ok = await panelJs("(() => { const t = document.querySelector('.tab[data-view=\"pet\"]'); if (!t) return false; t.click(); return true; })()");
        await wait(250);
        return ok;
      };
      const subtabs = async () => {
        await enterPet();
        return panelJs("Array.from(document.querySelectorAll('#subtabs .subtab')).map((x) => (x.innerText || '').trim())");
      };
      const openPanel = async (pluginId, panelId) => {
        const sub = `plugin:${pluginId}:${panelId}`;
        const has = await waitFor(async () => panelJs(`!!document.querySelector('.subtab[data-sub="${sub}"]')`), 8000, 150);
        if (!has) return false;
        const ok = await panelJs(`(() => { const b = document.querySelector('.subtab[data-sub="${sub}"]'); if (!b) return false; b.click(); return true; })()`);
        await wait(350);
        return ok;
      };
      const pageInfo = () => panelJs("(() => { const e = document.querySelector('#plugin-page-inner .pp-page'); if (!e) return null; return { kind: e.dataset.panelKind || '', pluginId: e.dataset.pluginId || '', panelId: e.dataset.panelId || '', text: (e.innerText || '').replace(/\\s+/g, ' ').trim() }; })()");
      const loadPanel = (pluginId, panelId) => panelJs(`window.petAPI.pluginPanelLoad(${JSON.stringify(pluginId)}, ${JSON.stringify(panelId)})`);
      const submitPanel = (pluginId, panelId, values) => panelJs(`window.petAPI.pluginPanelSubmit(${JSON.stringify(pluginId)}, ${JSON.stringify(panelId)}, ${JSON.stringify(values)})`);
      const actionPanel = (pluginId, panelId, command, payload) => panelJs(`window.petAPI.pluginPanelAction(${JSON.stringify(pluginId)}, ${JSON.stringify(panelId)}, ${JSON.stringify(command)}, ${JSON.stringify(payload)})`);
      const setField = (key, value) => {
        const sel = `#plugin-page-inner .pp-page [data-panel-field="${key}"]`;
        return panelJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; if (el.type === "checkbox") { el.checked = ${value ? "true" : "false"}; } else { el.value = ${JSON.stringify(String(value))}; } el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
      };
      const clickSubmit = () => panelJs("(() => { const b = document.querySelector('#plugin-page-inner [data-panel-submit]'); if (!b) return false; b.click(); return true; })()");
      const tasks = () => pluginManager.listTasks(FOCUS_ID);
      const openTask = (title) => tasks().find((t) => t.title === title && t.status === "open");
      const itemActions = (title) => panelJs(`(() => { const it = [...document.querySelectorAll('#plugin-page-inner .pp-item')].find((e) => (e.innerText || '').includes(${JSON.stringify(title)})); if (!it) return null; return { title: (it.querySelector('.pp-item-title') || {}).textContent || '', badge: (it.querySelector('.pp-badge') || {}).textContent || '', actions: [...it.querySelectorAll('[data-panel-action]')].map((b) => ({ id: b.dataset.panelAction, cmd: b.dataset.panelCommand, label: (b.innerText || '').trim() })) }; })()`);
      const waitActions = (title, badgeNeedle, actionId) => waitFor(async () => {
        const a = await itemActions(title);
        return a && a.badge.includes(badgeNeedle) && (!actionId || a.actions.some((x) => x.id === actionId)) ? a : null;
      }, 9000);
      const clickItemAction = (title, actionId) => panelJs(`(() => { const it = [...document.querySelectorAll('#plugin-page-inner .pp-item')].find((e) => (e.innerText || '').includes(${JSON.stringify(title)})); if (!it) return false; const b = it.querySelector('[data-panel-action=${JSON.stringify(actionId)}]'); if (!b) return false; b.click(); return true; })()`);
      const panelMsg = () => panelJs("(() => { const e = document.querySelector('#plugin-page-inner .pp-msg'); return e ? (e.innerText || '').trim() : ''; })()");
      const panelError = () => panelJs("(() => { const e = document.querySelector('#plugin-page-inner .pp-error'); return e ? (e.innerText || '').trim() : ''; })()");

      // 逐项：示例静态 → 安装默认停用 → 启用面板 → 空态 → 表单校验/创建 → 行操作/设置/工具。
      const installed = await pluginManager.install(ex.dir);
      await wait(500);
      const listOff = pluginManager.list().find((p) => p.id === FOCUS_ID);
      const tabsOff = await subtabs();
      mark("author-install-default-off",
        !!(installed && installed.id === FOCUS_ID && listOff && listOff.enabled === false && Array.isArray(tabsOff)
          && !tabsOff.includes("专注") && !tabsOff.includes("新任务") && tasks().length === 0),
        `enabled=${listOff && listOff.enabled} tabs=${Array.isArray(tabsOff) ? tabsOff.join(",") : "none"}`);

      const enabled = await pluginManager.setEnabled(FOCUS_ID, true);
      await wait(500);
      const tabsOn = await subtabs();
      mark("author-enable-panels",
        !!(enabled && enabled.ok && Array.isArray(tabsOn) && tabsOn.includes("专注") && tabsOn.includes("新任务")),
        Array.isArray(tabsOn) ? tabsOn.join(",") : "no-subtabs");

      await openPanel(FOCUS_ID, "focus");
      const emptyUi = await waitFor(async () => {
        const p = await pageInfo();
        return p && p.kind === "list" && p.panelId === "focus" && p.text.includes("还没有专注任务") ? p : null;
      }, 9000);
      const emptyLoad = await loadPanel(FOCUS_ID, "focus");
      mark("author-panel-empty",
        !!(emptyUi && emptyLoad && emptyLoad.ok && Array.isArray(emptyLoad.panel.items) && emptyLoad.panel.items.length === 0
          && /还没有专注任务/.test(emptyLoad.panel.empty || "")),
        emptyUi ? `text=${emptyUi.text.slice(0, 80)}` : "no-empty-page");

      await openPanel(FOCUS_ID, "newtask");
      const formInfo = await waitFor(async () => {
        const fields = await panelJs("Array.from(document.querySelectorAll('#plugin-page-inner .pp-page [data-panel-field]')).map((x) => x.dataset.panelField)");
        const submit = await panelJs("(() => { const b = document.querySelector('#plugin-page-inner [data-panel-submit]'); return b ? (b.innerText || '').trim() : null; })()");
        return fields && fields.length === 3 && submit ? { fields, submit } : null;
      }, 9000);
      mark("author-form-render",
        !!(formInfo && formInfo.fields.includes("title") && formInfo.fields.includes("dueMin") && formInfo.fields.includes("startNow") && /创建/.test(formInfo.submit)),
        formInfo ? `fields=${formInfo.fields.join(",")} submit=${formInfo.submit}` : "no-form");

      const beforeBad = tasks().length;
      const badTitle = await submitPanel(FOCUS_ID, "newtask", { title: "   ", startNow: false });
      const badDue = await submitPanel(FOCUS_ID, "newtask", { title: "不应创建", dueMin: 99999, startNow: false });
      mark("author-form-validation",
        !!(badTitle && badTitle.ok === false && badTitle.code === "E_PANEL_INPUT" && badDue && badDue.ok === false
          && badDue.code === "E_PANEL_INPUT" && tasks().length === beforeBad),
        `title=${JSON.stringify(badTitle)} due=${JSON.stringify(badDue)} tasks=${beforeBad}->${tasks().length}`);

      const setTitle = await setField("title", "写周报");
      const submitted = await clickSubmit();
      const task1 = await waitFor(() => openTask("写周报"), 9000);
      const msg1 = await waitFor(async () => {
        const m = await panelMsg();
        return m && m.includes("写周报") ? m : null;
      }, 7000);
      const state1 = await loadPanel(FOCUS_ID, "focus");
      const item1 = state1 && state1.ok && task1 ? state1.panel.items.find((i) => i.id === task1.id) : null;
      mark("author-form-create",
        !!(setTitle && submitted && task1 && msg1 && state1 && state1.ok
          && /正在专注/.test(state1.panel.summary) && state1.panel.summary.includes("写周报")
          && /还剩 \d+ 分钟/.test(state1.panel.summary) && item1 && item1.badge === "进行中"
          && /还剩 \d+ 分钟/.test(item1.meta || "")),
        task1 ? `task=${task1.id} msg=${msg1 || "none"} summary=${state1 && state1.ok ? state1.panel.summary : "err"}` : "no-task");

      await openPanel(FOCUS_ID, "focus");
      const activeUi = await waitActions("写周报", "进行中", "finish");
      const activeActions = activeUi ? activeUi.actions : [];
      mark("author-list-active",
        !!(activeUi && activeActions.some((a) => a.id === "finish" && a.cmd === "finishFocus")
          && activeActions.some((a) => a.id === "complete" && a.cmd === "completeFocusTask")),
        activeActions.map((a) => `${a.id}/${a.cmd}`).join(","));

      const finishClick = await clickItemAction("写周报", "finish");
      const afterFinish = await waitActions("写周报", "待专注", "start");
      const stateIdle1 = await waitFor(async () => {
        const s = await loadPanel(FOCUS_ID, "focus");
        return s && s.ok && !s.panel.summary.includes("正在专注") ? s : null;
      }, 9000);
      mark("author-row-finish",
        !!(finishClick && afterFinish && stateIdle1 && openTask("写周报") && stateIdle1.panel.summary.includes("默认时长 25 分钟")),
        afterFinish ? `badge=${afterFinish.badge} summary=${stateIdle1 && stateIdle1.ok ? stateIdle1.panel.summary : "err"}` : "no-idle-item");

      await openPanel(FOCUS_ID, "newtask");
      const setTitle2 = await setField("title", "整理笔记");
      const setNoStart = await setField("startNow", false);
      const submit2 = await clickSubmit();
      const task2 = await waitFor(() => openTask("整理笔记"), 9000);
      const state2 = await waitFor(async () => {
        const s = await loadPanel(FOCUS_ID, "focus");
        return s && s.ok && s.panel.items.some((i) => i.title === "整理笔记" && i.badge === "待专注") && !s.panel.summary.includes("正在专注") ? s : null;
      }, 9000);
      mark("author-form-no-start",
        !!(setTitle2 && setNoStart && submit2 && task2 && state2),
        task2 ? `task=${task2.id} summary=${state2 ? state2.panel.summary : "err"}` : "no-task2");

      await openPanel(FOCUS_ID, "focus");
      const startUi = await waitActions("整理笔记", "待专注", "start");
      const startClick = await clickItemAction("整理笔记", "start");
      const state3 = await waitFor(async () => {
        const s = await loadPanel(FOCUS_ID, "focus");
        return s && s.ok && s.panel.summary.includes("正在专注") && s.panel.summary.includes("整理笔记") ? s : null;
      }, 9000);
      const started = await waitActions("整理笔记", "进行中", "finish");
      mark("author-row-start",
        !!(startUi && startUi.actions.some((a) => a.id === "start" && a.cmd === "startFocus") && startClick && state3 && started),
        started ? `badge=${started.badge} summary=${state3 ? state3.panel.summary : "err"}` : "no-start");

      // 设置：focusMinutes=45 影响下一次开始与空闲摘要。
      const setRes = await panelJs('window.petAPI.pluginSetSetting("focus-timer", "focusMinutes", "45")');
      await wait(300);
      const finish2 = await clickItemAction("整理笔记", "finish");
      const idle45 = await waitFor(async () => {
        const s = await loadPanel(FOCUS_ID, "focus");
        return s && s.ok && !s.panel.summary.includes("正在专注") && s.panel.summary.includes("默认时长 45 分钟") ? s : null;
      }, 9000);
      const idleUi45 = await waitActions("写周报", "待专注", "start");
      const startClick2 = idleUi45 ? await clickItemAction("写周报", "start") : false;
      const state45 = await waitFor(async () => {
        const s = await loadPanel(FOCUS_ID, "focus");
        return s && s.ok && s.panel.summary.includes("正在专注") && s.panel.summary.includes("写周报") ? s : null;
      }, 9000);
      const active45Ui = await waitActions("写周报", "进行中", "finish");
      const finish3 = active45Ui ? await clickItemAction("写周报", "finish") : false;
      await waitFor(async () => { const s = await loadPanel(FOCUS_ID, "focus"); return s && s.ok && !s.panel.summary.includes("正在专注"); }, 9000);
      mark("author-settings-effect",
        !!(setRes && setRes.ok && finish2 && idle45 && idleUi45 && startClick2 && state45 && active45Ui && /还剩 \d+ 分钟/.test(state45.panel.summary) && finish3),
        `set=${setRes && setRes.ok} idle=${idle45 ? idle45.panel.summary : "missing"} active=${state45 ? state45.panel.summary : "missing"}`);

      // 5 个 Bot 工具已装载；命令状态可读。
      const defNames = (chatHost.bot.defs || []).map((d) => d.name);
      const expected = FOCUS_TOOLS.map((id) => pluginToolName(FOCUS_ID, id));
      const missingTools = expected.filter((n) => !defNames.includes(n));
      const describe = chatHost.bot.describe(expected[0], {});
      const stat = pluginManager.callCommand(FOCUS_ID, "focusStatus", {});
      mark("author-bot-tools",
        !!(missingTools.length === 0 && describe && describe.pluginId === FOCUS_ID && describe.pluginName === "专注教练"
          && describe.risk === "medium" && describe.policy === "ask" && describe.canSession === false
          && stat && stat.ok && stat.result && stat.result.ok === true
          && Array.isArray(stat.result.tasks) && stat.result.tasks.length === 2
          && stat.result.settings && stat.result.settings.focusMinutes === "45"),
        `missing=${missingTools.join(",") || "none"} defs=${expected.length} tasks=${stat && stat.ok ? stat.result.tasks.length : "err"}`);

      // 停用：页面/入口/工具消失，命令拒绝，任务/设置保留；再启用恢复。
      const offRes = await pluginManager.setEnabled(FOCUS_ID, false);
      const disabledUi = await waitFor(async () => {
        const ts = await subtabs();
        const page = await pageInfo();
        return ts && !ts.includes("专注") && !ts.includes("新任务") && !page ? ts : null;
      }, 7000, 200);
      await wait(250);
      const loadOff = await loadPanel(FOCUS_ID, "focus");
      const defsOff = (chatHost.bot.defs || []).filter((d) => expected.includes(d.name)).length;
      mark("author-disable-state",
        !!(offRes && offRes.ok && disabledUi && loadOff && loadOff.ok === false
          && /E_PLUGIN_DISABLED|E_PANEL_UNKNOWN/.test(loadOff.code || "")
          && defsOff === 0 && tasks().length === 2),
        `tabs=${Array.isArray(disabledUi) ? disabledUi.join(",") : "none"} off=${loadOff && loadOff.code} defs=${defsOff} tasks=${tasks().length}`);

      const reOn = await pluginManager.setEnabled(FOCUS_ID, true);
      const tabsRe = await waitFor(async () => {
        const ts = await subtabs();
        return ts && ts.includes("专注") && ts.includes("新任务") ? ts : null;
      }, 7000, 200);
      await openPanel(FOCUS_ID, "focus");
      const reItems = await waitFor(async () => {
        const a = await itemActions("写周报");
        return a && a.badge.includes("待专注") ? a : null;
      }, 9000);
      const reLoad = await loadPanel(FOCUS_ID, "focus");
      mark("author-reenable-persist",
        !!(reOn && reOn.ok && tabsRe && tabsRe.includes("专注") && reItems && reLoad && reLoad.ok
          && reLoad.panel.items.length === 2 && reLoad.panel.summary.includes("默认时长 45 分钟")),
        reLoad && reLoad.ok ? `items=${reLoad.panel.items.length} summary=${reLoad.panel.summary}` : "reload-failed");

      // 行操作「完成」：非当前项（写周报）→ status=done、条目消失、未完成任务减 1。
      const completeClick = await clickItemAction("写周报", "complete");
      const doneState = await waitFor(async () => {
        const s = await loadPanel(FOCUS_ID, "focus");
        const t = pluginManager.listTasks(FOCUS_ID).find((x) => x.id === task1.id);
        return s && s.ok && t && t.status === "done" && !s.panel.items.some((i) => i.id === task1.id)
          && s.panel.items.length === 1 && s.panel.summary.includes("共 1 个待专注任务") ? { s, t } : null;
      }, 9000);
      const doneUi = await waitFor(async () => {
        const present = await panelJs("(() => [...document.querySelectorAll('#plugin-page-inner .pp-item')].some((e) => (e.innerText || '').includes('写周报')))()");
        const summary = await panelJs("(() => { const e = document.querySelector('#plugin-page-inner .pp-summary'); return e ? e.textContent : ''; })()");
        return present === false && summary.includes("共 1 个待专注任务") ? summary : null;
      }, 9000);
      mark("author-row-complete",
        !!(completeClick && doneState && doneUi),
        completeClick ? `status=${doneState ? doneState.t.status : "missing"} items=${doneState ? doneState.s.panel.items.length : "-"} summary=${doneUi || "missing"}` : "no-complete-click");

      // 卸载：目录/store/plugin-data/settings/tasks/logs/页面/工具全清。
      await pluginManager.uninstall(FOCUS_ID);
      const tabsGone = await waitFor(async () => {
        const ts = await subtabs();
        return ts && !ts.includes("专注") && !ts.includes("新任务") ? ts : null;
      }, 7000, 200);
      await wait(250);
      let settingsAfter = null;
      try { settingsAfter = JSON.parse(fs.readFileSync(pluginManager.settingsFile, "utf8")); } catch { settingsAfter = null; }
      const dataFile = path.join(pluginManager.dataDir, `${FOCUS_ID}.json`);
      const logFile = path.join(pluginManager.logDir, `${FOCUS_ID}.log`);
      const defsGone = (chatHost.bot.defs || []).filter((d) => expected.includes(d.name)).length;
      const loadGone = await loadPanel(FOCUS_ID, "focus");
      mark("author-uninstall-cleanup",
        !!(tabsGone && !tabsGone.includes("专注") && !pluginManager.list().some((p) => p.id === FOCUS_ID)
          && !pluginManager.state().plugins.some((p) => p.id === FOCUS_ID)
          && !fs.existsSync(path.join(pluginManager.root, FOCUS_ID))
          && !fs.existsSync(dataFile) && !fs.existsSync(logFile)
          && !(settingsAfter && settingsAfter.plugins && Object.hasOwn(settingsAfter.plugins, FOCUS_ID))
          && pluginManager.listTasks(FOCUS_ID).length === 0 && defsGone === 0
          && loadGone && loadGone.ok === false),
        `listed=${pluginManager.list().some((p) => p.id === FOCUS_ID)} data=${fs.existsSync(dataFile)} log=${fs.existsSync(logFile)} tasks=${pluginManager.listTasks(FOCUS_ID).length} defs=${defsGone}`);

      // 错误/转义夹具：列表纯文本、未声明 action 丢弃、失败保留旧数据、错误态与重试、表单错误保留输入。
      const errSrc = path.join(app.getPath("userData"), "author-panel-err-src");
      fs.mkdirSync(errSrc, { recursive: true });
      fs.writeFileSync(path.join(errSrc, "plugin.json"), JSON.stringify(ERROR_PLUGIN, null, 2));
      fs.writeFileSync(path.join(errSrc, "main.js"), ERROR_MAIN);
      const errInstalled = await pluginManager.install(errSrc);
      const errOn = await pluginManager.setEnabled(ERROR_ID, true);
      await wait(500);
      const errTabs = await subtabs();
      const errOpen = await openPanel(ERROR_ID, "safe");
      const errUi = await waitFor(async () => {
        const info = await pageInfo();
        return info && info.kind === "list" && info.panelId === "safe" && info.text.includes("纯文本") ? info : null;
      }, 9000);
      const safeDom = await panelJs(`(() => {
        const root = document.querySelector('#plugin-page-inner .pp-page');
        if (!root) return null;
        const item = root.querySelector('.pp-item');
        return {
          img: root.querySelectorAll('img').length,
          bold: root.querySelectorAll('.pp-summary b, .pp-item b, .pp-badge i, .pp-badge b').length,
          xss: typeof window.__ppXss !== 'undefined',
          text: (item && item.innerText || '').replace(/\\s+/g, ' ').trim(),
          buttons: item ? [...item.querySelectorAll('[data-panel-action]')].map((b) => b.dataset.panelAction) : []
        };
      })()`);
      const okClick = await panelJs("(() => { const b = document.querySelector('#plugin-page-inner [data-panel-action=\"ok\"]'); if (!b) return false; b.click(); return true; })()");
      const actionErr = await waitFor(async () => { const e = await panelError(); return e && e.includes("操作失败") ? e : null; }, 7000);
      const keptItem = await panelJs("(() => { const it = document.querySelector('#plugin-page-inner .pp-item'); return !!it && (it.innerText || '').includes('纯文本'); })()");
      mark("author-panel-escape-error",
        !!(errOpen && errUi && safeDom && safeDom.img === 0 && safeDom.bold === 0 && safeDom.xss === false
          && safeDom.text.includes("onerror=") && safeDom.buttons.length === 1 && safeDom.buttons[0] === "ok"
          && okClick && actionErr && keptItem),
        safeDom ? `img=${safeDom.img} bold=${safeDom.bold} xss=${safeDom.xss} buttons=${safeDom.buttons.join(",")} err=${actionErr || "none"}` : "no-safe-dom");

      await openPanel(ERROR_ID, "broken");
      const brokenUi = await waitFor(async () => {
        const info = await pageInfo();
        if (!info || info.kind !== "list" || info.panelId !== "broken") return null;
        const e = await panelError();
        const retry = await panelJs("!!document.querySelector('#plugin-page-inner [data-panel-refresh]')");
        return e && e.includes("读取失败") && retry ? { e, retry } : null;
      }, 9000);
      const retryClick = await panelJs("(() => { const b = document.querySelector('#plugin-page-inner [data-panel-refresh]'); if (!b) return false; b.click(); return true; })()");
      await wait(300);
      const brokenStill = await waitFor(async () => { const e = await panelError(); return e && e.includes("读取失败") ? e : null; }, 5000);
      mark("author-list-error-retry",
        !!(brokenUi && retryClick && brokenStill),
        brokenUi ? `error=${brokenUi.e} retry=${brokenUi.retry}` : "no-error-state");

      await openPanel(ERROR_ID, "form");
      const errFormReady = await waitFor(async () => !!(await setField("word", "保留我")) && !!(await panelJs("!!document.querySelector('#plugin-page-inner [data-panel-submit]')")), 7000);
      const errSubmit = await clickSubmit();
      const formErr = await waitFor(async () => { const e = await panelError(); return e && e.includes("输入不被接受") ? e : null; }, 7000);
      const keptInput = await panelJs("(() => { const el = document.querySelector('#plugin-page-inner [data-panel-field=\"word\"]'); return el ? el.value : null; })()");
      mark("author-form-error-keeps-input",
        !!(errFormReady && errSubmit && formErr && keptInput === "保留我"),
        `err=${formErr || "none"} value=${keptInput}`);

      await pluginManager.uninstall(ERROR_ID);
      const tabsErrGone = await waitFor(async () => {
        const ts = await subtabs();
        return ts && !ts.includes("安全列表") && !ts.includes("错误表单") ? ts : null;
      }, 7000, 200);
      await wait(250);
      mark("author-error-fixture-cleanup",
        !!(errInstalled && errOn && errOn.ok && !pluginManager.list().some((p) => p.id === ERROR_ID)
          && !tabsErrGone.includes("安全列表") && !tabsErrGone.includes("错误表单")),
        `tabs=${Array.isArray(tabsErrGone) ? tabsErrGone.join(",") : "none"}`);

      // UX-01 回归（真实 UI）：在「发现」开启 AI 伙伴时插件页必须是隐藏的，
      // 之后从宠物页点「打开插件管理与开发」进入，AI 伙伴卡片主动作应直接是「停用」。
      // 旧实现只在 plugins:changed 且插件页可见时刷新，这里会停在隐藏前的「启用」。
      const clickTab = (view) => panelJs(`(() => { const t = document.querySelector('.tab[data-view="${view}"]'); if (!t) return false; t.click(); return true; })()`);
      const clickSubtab = (sub) => panelJs(`(() => { const t = document.querySelector('.subtab[data-sub="${sub}"]'); if (!t) return false; t.click(); return true; })()`);
      const pluginsOn = () => panelJs("!!document.querySelector('#view-plugins.on')");
      const aiCard = () => panelJs("(() => { const c = document.querySelector('#plugin-center [data-plugin-id=\"ai-companion\"]'); if (!c) return null; const b = c.querySelector('.pc-actions .pc-btn'); return { text: b ? (b.textContent || '').trim() : '', visible: !!document.querySelector('#view-plugins.on') }; })()");
      const aiSwitch = () => panelJs("(() => { const b = document.querySelector('#view-map [data-cap-toggle][data-cap-id=\"ai-companion\"]'); return b ? { on: b.dataset.capOn === '1', label: b.getAttribute('aria-label') || '' } : null; })()");
      const aiListed = () => !!(pluginManager.list().find((p) => p.id === "ai-companion") || {}).enabled;
      let aiOffCard = null;
      let aiSwitchOff = null;
      let aiOnAfterSwitch = false;
      let aiHiddenWhileEnabling = false;
      let aiFromPetClick = false;
      let aiCardOnEnter = null;
      try {
        // 1) 进插件页（宠物 › 插件）→ 可见时停用 AI 伙伴：plugins:changed 把卡片刷成「启用」。
        await clickTab("pet");
        await waitFor(async () => panelJs("!!document.querySelector('.subtab[data-sub=\"plugins\"]')"), 5000);
        await clickSubtab("plugins");
        await waitFor(async () => pluginsOn(), 5000);
        await pluginManager.setEnabled("ai-companion", false);
        aiOffCard = await waitFor(async () => { const c = await aiCard(); return c && c.visible && c.text === "启用" ? c : null; }, 8000);
        // 2) 离开插件页（先回宠物包，确保之后点宠物 tab 落在有入口的那页），再进 设置 › 发现。
        await clickSubtab("packs");
        await waitFor(async () => panelJs("!!document.querySelector('#view-packs.on')"), 4000);
        await waitFor(async () => !(await pluginsOn()), 4000);
        await clickTab("settings");
        await waitFor(async () => panelJs("!!document.querySelector('.subtab[data-sub=\"map\"]')"), 5000);
        await clickSubtab("map");
        aiSwitchOff = await waitFor(async () => { const s = await aiSwitch(); return s && s.on === false && s.label === "启用 AI 伙伴" ? s : null; }, 8000);
        // 3) 插件页隐藏时从「发现」真实点开关启用（走 capabilitySetEnabled → pluginManager）。
        const aiToggled = await panelJs("(() => { const b = document.querySelector('#view-map [data-cap-toggle][data-cap-id=\"ai-companion\"]'); if (!b) return false; b.click(); return true; })()");
        aiOnAfterSwitch = (await waitFor(async () => {
          if (!aiListed()) return null;
          const s = await aiSwitch();
          return s && s.on === true ? true : null;
        }, 8000)) === true;
        aiHiddenWhileEnabling = !(await pluginsOn());
        // 4) 宠物页 →「打开插件管理与开发」→ 卡片主动作必须立即是「停用」（不等点刷新）。
        await clickTab("pet");
        await waitFor(async () => panelJs("!!document.querySelector('#view-packs.on [data-cmd=\"open-plugins\"]')"), 5000);
        aiFromPetClick = await panelJs("(() => { const b = document.querySelector('#view-packs [data-cmd=\"open-plugins\"]'); if (!b) return false; b.click(); return true; })()");
        await waitFor(async () => pluginsOn(), 5000);
        aiCardOnEnter = await waitFor(async () => { const c = await aiCard(); return c && c.visible && c.text === "停用" ? c : null; }, 6000);
        if (!aiToggled) aiSwitchOff = null;
      } finally {
        // 恢复门禁开头 ai-companion 启用的状态，不影响后续用例/清理。
        if (!aiListed()) { try { await pluginManager.setEnabled("ai-companion", true); } catch { /* 恢复失败不改结论 */ } }
      }
      mark("author-ai-card-refresh-on-enter",
        !!(aiOffCard && aiSwitchOff && aiOnAfterSwitch && aiHiddenWhileEnabling && aiFromPetClick && aiCardOnEnter),
        `off=${aiOffCard ? aiOffCard.text : "missing"} switchOff=${!!aiSwitchOff} on=${aiOnAfterSwitch} hidden=${aiHiddenWhileEnabling} fromPet=${aiFromPetClick} enter=${aiCardOnEnter ? aiCardOnEnter.text : "missing"}`);
    } catch (error) {
      mark("exception", false, error && error.message ? error.message : String(error));
    } finally {
      await cleanup();
    }
    const pass = fails === 0;
    log(`[gate] PLUGIN-AUTHOR-GATE ${pass ? "PASS" : "FAIL"} fails=${fails}`);
    finishGate(pass ? 0 : 1);
  }, 4000);
}

module.exports = { runPluginAuthorGate };
