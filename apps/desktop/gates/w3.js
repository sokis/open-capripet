// gates/w3.js — W3 第一波门禁（真 Electron / 真 PluginManager / 真 dev 夹具 / 真 IPC·preload·面板 / 真宿主订阅）。
// 覆盖：统一贡献索引（7 类/统计/过滤/非法 filter/无敏感字段/plugin_list contributions）→ 宿主订阅（来源/回执/新→旧/取消/上限）
// → 事件 ACL（own/command.done/foreign/spoof/chat.clear/weather/note + manager 双保险 acl）→ 限额（4096B/深度 4/60 每秒来源/回环）
// → 面板「插件贡献」区与停用按钮 → 撤销/重启用（声明项 disabled、运行时消失、任务保留、重新可达）→ 60 条封顶 burst → 清理。
// 不安装任何插件（只 loadDev 临时夹具）；不联网；不真发声。
"use strict";
const { gateCtx } = require("./context.js");
const {
  FIXTURE_ID, FIXTURE_NAME, TASK_TITLE, NOTE_TEXT, NOTE_TEXT2, TRAY_IDS, TRAY_LABELS,
  INDEX_KINDS, INDEX_KEYS, SUMMARY_KEYS, SUMMARY_COUNT_PAIRS, SOURCE_KEYS, COUNT_KEYS,
  ITEM_KEYS, DETAIL_KEYS, DROPS_KEYS, RECEIPT_KEYS, RECENT_KEYS, PLUGIN_VIEW_KEYS,
  FIXTURE_MANIFEST, FIXTURE_MAIN, keysExactly, keysWithin, sameJson, expectedSummaryText,
} = require("./w3-kit.js");

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const numKeys = ["sources", "enabledSources", "panels", "settings", "commands", "commandHandlers", "botTools",
  "trayItems", "eventSubscriptions", "tasks", "openTasks", "hostSubscriptions", "hostSubscribers", "timers", "storageKeys"];

/** 索引形状/统计自洽：任何一处不对返回问题串，正常返回 ""。 */
function shapeProblem(r, expectFilter) {
  if (!r || r.ok !== true) return `not-ok:${r && r.error}`;
  if (!keysExactly(r, INDEX_KEYS)) return "top-keys";
  if (typeof r.generatedAt !== "number" || !(r.generatedAt > 0)) return "generatedAt";
  if (typeof r.lifecycleVersion !== "number") return "lifecycleVersion";
  if (!keysExactly(r.filter, ["kind", "pluginId"])) return "filter-keys";
  if (expectFilter && !sameJson(r.filter, expectFilter)) return `filter-echo:${JSON.stringify(r.filter)}`;
  if (!keysExactly(r.summary, SUMMARY_KEYS)) return "summary-keys";
  if (!keysExactly(r.summary.eventDrops, DROPS_KEYS)) return "drops-keys";
  for (const k of numKeys) if (typeof r.summary[k] !== "number") return `summary-num:${k}`;
  for (const k of DROPS_KEYS) if (typeof r.summary.eventDrops[k] !== "number" || r.summary.eventDrops[k] < 0) return `drop-num:${k}`;
  if (!Array.isArray(r.bySource) || !Array.isArray(r.items) || !Array.isArray(r.hostSubscriptions) || !Array.isArray(r.recentEvents)) return "arrays";
  for (const s of r.bySource) {
    if (!keysExactly(s, SOURCE_KEYS)) return "source-keys";
    if (!keysExactly(s.counts, COUNT_KEYS)) return "count-keys";
    if (typeof s.pluginId !== "string" || !s.pluginId || typeof s.pluginName !== "string" || !s.pluginName) return "source-id";
    if (!["builtin", "installed", "manual", "inbox"].includes(s.source)) return `source-kind:${s.source}`;
    if (typeof s.builtin !== "boolean" || typeof s.enabled !== "boolean" || typeof s.tier !== "string" || !s.tier) return "source-types";
    if (!(s.lastError === null || typeof s.lastError === "string")) return "source-lastError";
    for (const k of COUNT_KEYS) if (typeof s.counts[k] !== "number" || s.counts[k] < 0) return `count-num:${k}`;
  }
  for (const it of r.items) {
    if (!keysExactly(it, ITEM_KEYS)) return `item-keys:${it && it.kind}`;
    const allowed = DETAIL_KEYS[it.kind];
    if (!allowed || !keysExactly(it.detail, allowed)) return `detail-keys:${it.kind}`;
    if (typeof it.id !== "string" || !it.id || typeof it.pluginId !== "string" || !it.pluginId) return "item-id";
    if (typeof it.label !== "string" || typeof it.state !== "string" || typeof it.source !== "string") return "item-types";
    if (typeof it.enabled !== "boolean") return "item-enabled";
  }
  for (const h of r.hostSubscriptions) {
    if (!keysExactly(h, ["topic", "count"]) || typeof h.topic !== "string" || typeof h.count !== "number" || h.count < 1) return "hostSub-shape";
  }
  for (let i = 1; i < r.hostSubscriptions.length; i += 1) {
    if (r.hostSubscriptions[i - 1].topic >= r.hostSubscriptions[i].topic) return "hostSub-order";
  }
  for (const e of r.recentEvents) {
    if (!keysExactly(e, RECENT_KEYS)) return "recent-keys";
    if (typeof e.topic !== "string" || typeof e.source !== "string" || typeof e.at !== "number" || typeof e.bytes !== "number") return "recent-types";
  }
  for (let i = 1; i < r.recentEvents.length; i += 1) {
    if (r.recentEvents[i - 1].at < r.recentEvents[i].at) return "recent-order";
  }
  const sum = (key) => r.bySource.reduce((n, s) => n + (s.counts[key] || 0), 0);
  for (const [sk, ck] of SUMMARY_COUNT_PAIRS) if (r.summary[sk] !== sum(ck)) return `sum:${sk}`;
  if (r.summary.sources !== r.bySource.length) return "sources";
  if (r.summary.enabledSources !== r.bySource.filter((s) => s.enabled === true).length) return "enabledSources";
  if (r.summary.hostSubscriptions !== r.hostSubscriptions.length) return "hostSubscriptions";
  if (r.summary.hostSubscribers !== r.hostSubscriptions.reduce((n, h) => n + h.count, 0)) return "hostSubscribers";
  return "";
}

async function runChecks(d) {
  const { manager, panelJs, wait, waitFor, mark, userData, path, fs, chatHost, initialHostSubs, initialEnabled } = d;
  const dir = path.join(userData, FIXTURE_ID);
  const cancels = [];
  const received = [];      // 宿主订阅（基础 4 个）收到的全部 w3-fixture 事件，每个事件一条
  const pingRx = [];
  const doneRx = [];
  const foreignRx = [];
  const loopRx = [];
  let loopCalls = 0;
  let reenterA = null;
  let reenterB = null;
  let clean = null;

  const ipcIndex = (filter) => panelJs(filter === undefined ? "window.petAPI.pluginContributions()" : `window.petAPI.pluginContributions(${JSON.stringify(filter)})`);
  const idx = (filter) => manager.contributionIndex(filter);
  const drops = () => { const r = idx(); return r && r.summary ? r.summary.eventDrops : null; };
  const errCode = (fn) => { try { fn(); return "NO_THROW"; } catch (e) { return e && e.code ? e.code : ((e && e.message) || "ERR"); } };
  const storeMap = () => { try { return manager.loadStorage(FIXTURE_ID); } catch { return new Map(); } };
  const storeGet = (k) => { const m = storeMap(); return m.has(k) ? m.get(k) : null; };
  const trayMap = () => manager.trayItems.get(FIXTURE_ID) || null;
  const clickTray = (id) => { const t = trayMap(); const it = t && t.get(id); if (!it || typeof it.onClick !== "function") return false; it.onClick(); return true; };
  const fxRow = (index) => (index && Array.isArray(index.bySource) ? index.bySource.find((s) => s.pluginId === FIXTURE_ID) : null) || null;
  const fxItemsOf = (index) => (index && Array.isArray(index.items) ? index.items.filter((i) => i.pluginId === FIXTURE_ID) : []);
  const pluginListDef = () => (chatHost.bot.defs || []).find((x) => x && x.name === "plugin_list") || null;
  const runPluginList = async () => { const def = pluginListDef(); return def ? def.run({}) : null; };
  const expectedSubs = (topic, baseCount) => (manager.hostSubscriptions().find((h) => h.topic === topic) || {}).count === baseCount;
  const initialPingCount = (initialHostSubs.find((h) => h.topic === "plugin.w3-fixture.ping") || {}).count || 0;
  const initialDoneCount = (initialHostSubs.find((h) => h.topic === "plugin.command.done") || {}).count || 0;
  const initialForeignCount = (initialHostSubs.find((h) => h.topic === "plugin.foreign-x.ping") || {}).count || 0;
  const initialLoopCount = (initialHostSubs.find((h) => h.topic === "plugin.w3-fixture.loop") || {}).count || 0;

  const fxCounts = (index) => {
    const row = fxRow(index);
    return row ? row.counts : null;
  };

  try {
    // ── 1) 索引基线：plugin:contributions IPC / preload / manager 直读、形状与汇总自洽 ──
    const apiReady = await waitFor(async () => panelJs(
      "!!(window.petAPI && window.petAPI.pluginContributions && window.petAPI.pluginList && window.petAPI.pluginSetEnabled)"
    ), 12000, 150);
    const base = apiReady ? await ipcIndex() : null;
    const pBase = shapeProblem(base, { kind: null, pluginId: null });
    const baseOk = !pBase && base.generatedAt <= Date.now() + 2000
      && !fxRow(base) && !base.items.some((i) => i.pluginId === FIXTURE_ID)
      && base.hostSubscriptions.length === initialHostSubs.length
      && sameJson(base.hostSubscriptions, initialHostSubs)
      && base.recentEvents.length === Math.min((manager.eventLog || []).length, 20)
      && !!idx() && idx().ok === true;
    mark("w3-index-baseline", baseOk,
      pBase || `api=${!!apiReady} sources=${base.bySource.length} items=${base.items.length} hostSubs=${base.hostSubscriptions.length} recent=${base.recentEvents.length}`);

    // ── 2) 夹具：userData/w3-fixture（plugin.json + ES5 main.js）→ manager.loadDev → 7 托盘/3 命令/任务/仅 note 订阅 ──
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(FIXTURE_MANIFEST, null, 2));
    fs.writeFileSync(path.join(dir, "main.js"), FIXTURE_MAIN, "utf8");
    const devRes = await manager.loadDev(dir);
    await wait(120);
    const row0 = manager.list().find((p) => p.id === FIXTURE_ID) || null;
    const panelCall = manager.callCommand(FIXTURE_ID, "w3Panel", {});
    const toolCall = manager.callCommand(FIXTURE_ID, "w3Tool", {});
    const rt0 = manager.runtime(FIXTURE_ID);
    const loadOk = !!(devRes && devRes.ok === true && row0 && row0.enabled === true && row0.source === "manual"
      && row0.dev === true && row0.panel.length === 1 && row0.settings.length === 1
      && row0.contributions.commands.length === 3 && row0.contributions.botTools.length === 1
      && sameJson(manager.itemsOf(FIXTURE_ID).map((i) => i.id), TRAY_IDS)
      && ["w3Panel", "w3Ping", "w3Tool"].every((c) => manager.hasCommand(FIXTURE_ID, c))
      && panelCall.ok === true && panelCall.result && panelCall.result.ok === true && Array.isArray(panelCall.result.items)
      && panelCall.result.items.length === 1 && panelCall.result.items[0].id === "a" && panelCall.result.items[0].label === "A"
      && toolCall.ok === true && toolCall.result && toolCall.result.ok === true
      && sameJson(rt0.events, ["plugin.host.note"])
      && manager.listTasks(FIXTURE_ID).length === 1 && manager.listTasks(FIXTURE_ID)[0].title === TASK_TITLE
      && storeGet("chat_leak") === null && storeGet("weather_leak") === null);
    mark("w3-fixture-load", loadOk,
      `load=${devRes && devRes.ok} enabled=${row0 && row0.enabled} source=${row0 && row0.source} tray=${manager.itemsOf(FIXTURE_ID).length} events=${rt0.events.join(",") || "-"} tasks=${manager.listTasks(FIXTURE_ID).length} panelCall=${panelCall.ok} toolCall=${toolCall.ok}`);
    if (!loadOk) throw new Error("w3-fixture 夹具加载失败，后续断言无意义");

    // ── 3) 索引 7 类：panel1/settings1/commands3/commandHandlers3/botTools1/tray7/event1/task1；来源 manual、运行态、顺序 ──
    const full = await ipcIndex();
    const pFull = shapeProblem(full, { kind: null, pluginId: null });
    const fx = fxRow(full);
    const fxItems = fxItemsOf(full);
    const kindsOrder = fxItems.map((i) => i.kind);
    const expectedKinds = ["panel", "settings", "command", "command", "command", "botTool",
      "tray", "tray", "tray", "tray", "tray", "tray", "tray", "event", "task"];
    const statesOk = fxItems.every((i) => {
      if (i.kind === "panel" || i.kind === "settings") return i.state === "available";
      if (i.kind === "command" || i.kind === "botTool" || i.kind === "tray") return i.state === "registered";
      if (i.kind === "event") return i.state === "subscribed";
      if (i.kind === "task") return i.state === "open";
      return false;
    });
    const expectedIds = new Set([
      "panel:w3-fixture:home", "settings:w3-fixture:step",
      "command:w3-fixture:w3Panel", "command:w3-fixture:w3Ping", "command:w3-fixture:w3Tool",
      "botTool:w3-fixture:ping", "event:w3-fixture:plugin.host.note",
      ...TRAY_IDS.map((id) => `tray:w3-fixture:${id}`),
    ]);
    const idsOk = fxItems.filter((i) => i.kind !== "task").every((i) => expectedIds.has(i.id))
      && expectedIds.size === 14
      && fxItems.filter((i) => i.kind === "task").length === 1
      && /^task:/.test((fxItems.find((i) => i.kind === "task") || {}).id || "")
      && (fxItems.find((i) => i.kind === "task") || {}).label === TASK_TITLE;
    const labelsOk = sameJson(fxItems.filter((i) => i.kind === "tray").map((i) => i.label), TRAY_LABELS)
      && (fxItems.find((i) => i.kind === "panel") || {}).label === "W3 面板"
      && (fxItems.find((i) => i.kind === "settings") || {}).label === "步长"
      && (fxItems.find((i) => i.kind === "botTool") || {}).label === "W3 Ping 工具";
    const detailOk = (() => {
      const by = (k) => fxItems.find((i) => i.kind === k) || {};
      return sameJson(by("panel").detail, { kind: "list", zone: "pet" })
        && sameJson(by("settings").detail, { key: "step", type: "number" })
        && sameJson(by("command").detail, { command: "w3Panel", handler: true })
        && sameJson(by("botTool").detail, { command: "w3Ping" })
        && sameJson(by("tray").detail, { enabled: true })
        && sameJson(by("event").detail, { topic: "plugin.host.note" })
        && by("task").detail.status === "open" && typeof by("task").detail.dueAt === "number" && typeof by("task").detail.createdAt === "number";
    })();
    const expectedFxCounts = {
      panels: 1, settings: 1, commands: 3, commandHandlers: 3, botTools: 1,
      trayItems: 7, eventSubscriptions: 1, tasks: 1, openTasks: 1, timers: 0,
      storageKeys: manager.runtime(FIXTURE_ID).storageKeys.length,
    };
    const countsOk = !!(fx && sameJson(fx.counts, expectedFxCounts));
    const rowOk = !!(fx && fx.pluginName === FIXTURE_NAME && fx.source === "manual" && fx.builtin === false
      && fx.tier === "opt-in" && fx.enabled === true && fx.lastError === null);
    const builtinRows = full.bySource.filter((s) => s.builtin === true);
    const builtinOk = builtinRows.some((s) => s.pluginId === "weather-fx" && s.source === "builtin" && s.enabled === true && s.tier === "default")
      && builtinRows.some((s) => s.pluginId === "telemetry" && s.source === "builtin" && s.enabled === true && s.tier === "core")
      && full.bySource.some((s) => s.pluginId === "ai-companion" && s.source === "builtin" && s.enabled === false && s.tier === "opt-in");
    const allKinds = INDEX_KINDS.every((k) => full.items.some((i) => i.kind === k));
    mark("w3-index-7kinds", !pFull && rowOk && countsOk && sameJson(kindsOrder, expectedKinds) && statesOk && idsOk && labelsOk && detailOk && builtinOk && allKinds,
      pFull || `fx=${kindsOrder.length} kinds=${kindsOrder.filter((k, i) => k !== kindsOrder[i - 1]).join(",")} counts=${JSON.stringify(fx && fx.counts)} states=${statesOk} ids=${idsOk} labels=${labelsOk} detail=${detailOk} builtin=${builtinOk} allKinds=${allKinds} totalItems=${full.items.length}`);

    // ── 4) 过滤：kind 字符串/数组去重、pluginId；summary/bySource 重算；非法 → E_INDEX_FILTER；IPC 非对象当 {} ──
    const onlyPanel = await ipcIndex({ kind: "panel" });
    const fxOnly = idx({ pluginId: FIXTURE_ID });
    const multi = idx({ kind: ["tray", "panel", "tray", "panel"] });
    const unknownKey = idx({ kind: "panel", bogus: 1 });
    const badKind = idx({ kind: "bogus" });
    const badMixed = idx({ kind: ["panel", "bogus"] });
    const badEmptyPid = idx({ pluginId: "" });
    const badLongPid = idx({ pluginId: "x".repeat(65) });
    const badTypePid = idx({ pluginId: 12 });
    const badDirect = idx("panel");
    const badIpc = await ipcIndex({ kind: "bogus" });
    const ipcNonObj = await panelJs("window.petAPI.pluginContributions('panel')");
    const badShape = (r) => !!r && r.ok === false && r.error === "E_INDEX_FILTER" && typeof r.message === "string";
    const itemCountKeys = ["panels", "settings", "commands", "commandHandlers", "botTools", "trayItems", "eventSubscriptions", "tasks", "openTasks"];
    const filterOk = !!onlyPanel && onlyPanel.ok === true && sameJson(onlyPanel.filter, { kind: ["panel"], pluginId: null })
      && onlyPanel.items.length > 0 && onlyPanel.items.every((i) => i.kind === "panel")
      && onlyPanel.items.some((i) => i.id === "panel:w3-fixture:home")
      && onlyPanel.bySource.every((s) => s.counts.panels >= 1 && itemCountKeys.filter((k) => k !== "panels").every((k) => s.counts[k] === 0))
      && onlyPanel.summary.panels === onlyPanel.items.length && onlyPanel.summary.trayItems === 0
      && sameJson(onlyPanel.hostSubscriptions, full.hostSubscriptions)
      && !!fxOnly && fxOnly.ok === true && sameJson(fxOnly.filter, { kind: null, pluginId: FIXTURE_ID })
      && fxOnly.bySource.length === 1 && sameJson(fxOnly.bySource, [fx]) && fxOnly.items.length === 15
      && sameJson(fxOnly.items, fxItems)
      && !!multi && multi.ok === true && sameJson(multi.filter, { kind: ["tray", "panel"], pluginId: null })
      && multi.items.length > 0 && multi.items.every((i) => i.kind === "tray" || i.kind === "panel")
      && multi.bySource.every((s) => itemCountKeys.filter((k) => k !== "trayItems" && k !== "panels").every((k) => s.counts[k] === 0))
      && (fxRow(multi) || { counts: {} }).counts.trayItems === 7 && (fxRow(multi) || { counts: {} }).counts.panels === 1
      && multi.summary.panels === 2 && multi.summary.trayItems === 8 && multi.summary.commands === 0
      && !!unknownKey && unknownKey.ok === true && sameJson(unknownKey.filter, { kind: ["panel"], pluginId: null })
      && badShape(badKind) && badShape(badMixed) && badShape(badEmptyPid) && badShape(badLongPid)
      && badShape(badTypePid) && badShape(badDirect) && badShape(badIpc)
      && !!ipcNonObj && ipcNonObj.ok === true && sameJson(ipcNonObj.filter, { kind: null, pluginId: null });
    mark("w3-index-filter", filterOk,
      `panel=${onlyPanel && onlyPanel.items.length}/${onlyPanel && onlyPanel.bySource.length} src fxOnly=${fxOnly && fxOnly.items.length} multi=${multi && multi.items.length}(${multi && JSON.stringify(fxCounts(multi))}) bad=${[badKind, badMixed, badEmptyPid, badLongPid, badTypePid, badDirect, badIpc].map((r) => r && r.error || "?").join(",")} nonObj=${ipcNonObj && ipcNonObj.ok}`);

    // ── 5) 宿主订阅：注册 4 个；tray ping → ping {n:2} + command.done；callCommand w3Ping → ping {n:1} + done ──
    const pingFn = (ev) => { pingRx.push(ev); received.push(ev); };
    const doneFn = (ev) => { doneRx.push(ev); received.push(ev); };
    const foreignFn = (ev) => { foreignRx.push(ev); received.push(ev); };
    const loopFn = (ev) => {
      loopRx.push(ev); received.push(ev); loopCalls += 1;
      if (loopCalls === 1) {
        reenterA = manager.broadcast("plugin.host.loop", {});
        reenterB = manager.broadcast("plugin.w3-fixture.ping", { n: 99 }, { from: FIXTURE_ID });
      }
    };
    const c1 = manager.hostSubscribe("plugin.w3-fixture.ping", pingFn, { label: "w3-gate-ping" });
    const c2 = manager.hostSubscribe("plugin.command.done", doneFn, { label: "w3-gate-done" });
    const c3 = manager.hostSubscribe("plugin.foreign-x.ping", foreignFn, { label: "w3-gate-foreign" });
    const c4 = manager.hostSubscribe("plugin.w3-fixture.loop", loopFn, { label: "w3-gate-loop" });
    cancels.push(c1, c2, c3, c4);
    const subs0 = manager.hostSubscriptions();
    const subs0Ok = [c1, c2, c3, c4].every((c) => typeof c === "function")
      && expectedSubs("plugin.w3-fixture.ping", initialPingCount + 1)
      && expectedSubs("plugin.command.done", initialDoneCount + 1)
      && expectedSubs("plugin.foreign-x.ping", initialForeignCount + 1)
      && expectedSubs("plugin.w3-fixture.loop", initialLoopCount + 1)
      && subs0.length === initialHostSubs.length + 4
      && subs0.every((h) => keysExactly(h, ["topic", "count"]));

    const pingClicked = clickTray("ping");
    const gotFirst = await waitFor(() => pingRx.length >= 1 && doneRx.length >= 1, 3000, 50);
    const ev = (e) => !!e && keysExactly(e, RECEIPT_KEYS)
      && typeof e.topic === "string" && typeof e.source === "string" && typeof e.at === "number" && "payload" in e;
    const p1 = pingRx[0];
    const d1 = doneRx[0];
    const firstOk = !!(gotFirst && pingClicked && ev(p1) && p1.topic === "plugin.w3-fixture.ping"
      && p1.source === FIXTURE_ID && Math.abs(Date.now() - p1.at) < 5000
      && keysExactly(p1.payload, ["n"]) && p1.payload.n === 2
      && ev(d1) && d1.topic === "plugin.command.done" && d1.source === FIXTURE_ID
      && keysExactly(d1.payload, ["ok", "command"]) && d1.payload.ok === true && d1.payload.command === "w3Ping");
    const callRes = manager.callCommand(FIXTURE_ID, "w3Ping", {});
    const gotSecond = await waitFor(() => pingRx.length >= 2 && doneRx.length >= 2, 3000, 50);
    const p2 = pingRx[1];
    const d2 = doneRx[1];
    const secondOk = !!(gotSecond && callRes && callRes.ok === true && callRes.result && callRes.result.ok === true
      && ev(p2) && p2.topic === "plugin.w3-fixture.ping" && p2.source === FIXTURE_ID
      && keysExactly(p2.payload, ["n"]) && p2.payload.n === 1
      && ev(d2) && d2.topic === "plugin.command.done" && d2.source === FIXTURE_ID
      && keysExactly(d2.payload, ["ok", "command"]) && d2.payload.command === "w3Ping");
    const idxR = await ipcIndex();
    const subs = idxR.hostSubscriptions;
    const rec = idxR.recentEvents;
    const expectedRec = (manager.eventLog || []).slice(-20).reverse();
    const recOk = rec.length >= 4 && sameJson(rec, expectedRec)
      && rec[0].topic === "plugin.command.done" && rec[1].topic === "plugin.w3-fixture.ping"
      && rec[2].topic === "plugin.command.done" && rec[3].topic === "plugin.w3-fixture.ping"
      && rec.slice(0, rec.length).every((e) => e.source === FIXTURE_ID && e.bytes > 0)
      && !JSON.stringify(rec).includes("payload") && !JSON.stringify(rec).includes("\"n\"")
      && rec.every((e) => !String(e.topic).startsWith("plugin.host."));
    const subsIpcOk = sameJson(subs, subs0) && idxR.summary.hostSubscriptions === subs.length
      && idxR.summary.hostSubscribers === subs.reduce((n, h) => n + h.count, 0)
      && subs.every((h) => keysExactly(h, ["topic", "count"]));
    mark("w3-host-receipts", !!(subs0Ok && firstOk && secondOk && recOk && subsIpcOk),
      `subs=${JSON.stringify(subs.map((h) => `${h.topic}:${h.count}`))} ping=${p1 && JSON.stringify(p1.payload)} done=${d1 && JSON.stringify(d1.payload)} call=${callRes && callRes.ok}/${p2 && p2.payload && p2.payload.n} recent=${rec.length} newest=${rec.slice(0, 4).map((e) => e.topic).join(",")}`);

    // ── 6) 索引隐私：无 values/onClick/parameters/绝对路径/描述原文；recentEvents 仅元数据；详情键白名单 ──
    const privIdx = await ipcIndex();
    const privJson = JSON.stringify(privIdx);
    const pathNeedles = [userData, dir, JSON.stringify(userData).slice(1, -1), JSON.stringify(dir).slice(1, -1)];
    const forbidden = ['"onClick"', '"values"', '"parameters"', '"permissions"', '"mainHash"', '"dir"', '"fields"', '"payload"'];
    const noLeak = pathNeedles.every((n) => n && !privJson.includes(n))
      && forbidden.every((k) => !privJson.includes(k))
      && !privJson.includes("门禁夹具：触发")
      && privIdx.recentEvents.length >= 4
      && privIdx.items.every((i) => !["values", "onClick", "parameters", "fields", "permissions", "dir"].some((k) => hasOwn(i.detail, k)))
      && privIdx.items.every((i) => !hasOwn(i.detail, "description"));
    mark("w3-index-privacy", noLeak,
      `bytes=${privJson.length} pathLeak=${pathNeedles.filter((n) => n && privJson.includes(n)).length} forbidden=${forbidden.filter((k) => privJson.includes(k)).join(",") || "-"} recent=${privIdx.recentEvents.length}`);

    // ── 7) 取消订阅：额外回调收 1 次 → off() → 不再收；hostUnsubscribe 幂等；基础回调不受影响 ──
    let extraCalls = 0;
    const extraFn = () => { extraCalls += 1; };
    const off = manager.hostSubscribe("plugin.w3-fixture.ping", extraFn, { label: "w3-cancel-probe" });
    const pingBeforeCancel = pingRx.length;
    const doneBeforeCancel = doneRx.length;
    clickTray("ping");
    const extraGot = await waitFor(() => extraCalls === 1 && pingRx.length === pingBeforeCancel + 1 && doneRx.length === doneBeforeCancel + 1, 2500, 50);
    const offFnOk = typeof off === "function";
    if (offFnOk) off();
    const unsubAgain = manager.hostUnsubscribe("plugin.w3-fixture.ping", extraFn);
    const pingCountAfterOff = (manager.hostSubscriptions().find((h) => h.topic === "plugin.w3-fixture.ping") || {}).count;
    clickTray("ping");
    await wait(160);
    const cancelOk = !!(offFnOk && extraGot && extraCalls === 1 && unsubAgain === false
      && pingCountAfterOff === initialPingCount + 1
      && pingRx.length === pingBeforeCancel + 2 && doneRx.length === doneBeforeCancel + 2
      && manager.hostSubscriptions().length === initialHostSubs.length + 4);
    mark("w3-host-cancel", cancelOk,
      `offFn=${offFnOk} extra=${extraCalls} ping=${pingBeforeCancel}->${pingRx.length} done=${doneBeforeCancel}->${doneRx.length} pingSubs=${pingCountAfterOff} unsubAgain=${unsubAgain}`);

    // ── 8) 订阅上限/参数校验：E_HOST_HANDLER / E_HOST_TOPIC / 每主题 16 → E_HOST_SUBSCRIBER_LIMIT ──
    const noop = () => {};
    const eHandler = errCode(() => manager.hostSubscribe("plugin.w3-fixture.ping", null));
    const eHost = errCode(() => manager.hostSubscribe("plugin.host.x", noop));
    const eHostNote = errCode(() => manager.hostSubscribe("plugin.host.note", noop));
    const eBadTopic = errCode(() => manager.hostSubscribe("not-a-topic", noop));
    const eBadShape = errCode(() => manager.hostSubscribe("plugin..x", noop));
    const loopBaseCount = (manager.hostSubscriptions().find((h) => h.topic === "plugin.w3-fixture.loop") || {}).count || 0;
    const fills = [];
    for (let i = 0; i < 16 - loopBaseCount; i += 1) {
      const c = manager.hostSubscribe("plugin.w3-fixture.loop", () => {}, { label: `w3-fill-${i}` });
      fills.push(c); cancels.push(c);
    }
    const loopAtCap = (manager.hostSubscriptions().find((h) => h.topic === "plugin.w3-fixture.loop") || {}).count;
    const eLimit = errCode(() => manager.hostSubscribe("plugin.w3-fixture.loop", noop));
    for (const c of fills) { try { c(); } catch { /* ignore */ } }
    const loopBack = (manager.hostSubscriptions().find((h) => h.topic === "plugin.w3-fixture.loop") || {}).count;
    const limitOk = !!(eHandler === "E_HOST_HANDLER" && eHost === "E_HOST_TOPIC" && eHostNote === "E_HOST_TOPIC"
      && eBadTopic === "E_HOST_TOPIC" && eBadShape === "E_HOST_TOPIC"
      && loopAtCap === 16 && eLimit === "E_HOST_SUBSCRIBER_LIMIT" && loopBack === loopBaseCount
      && manager.hostSubscriptions().length === initialHostSubs.length + 4);
    mark("w3-host-limits", limitOk,
      `handler=${eHandler} host=${eHost} note=${eHostNote} badTopic=${eBadTopic} badShape=${eBadShape} cap=${loopAtCap} limit=${eLimit} back=${loopBack}`);

    // ── 9) 事件 ACL：spoof/foreign 被内核拒；manager 双保险 acl；chat.clear/weather 不可订阅；note 可订阅；own ping 仍通 ──
    const aclRecv0 = received.length;
    const aclLog0 = (manager.eventLog || []).length;
    const aclDrops0 = drops();
    clickTray("spoof");
    await wait(140);
    const spoofOk = received.length === aclRecv0 && (manager.eventLog || []).length === aclLog0;
    clickTray("foreign");
    await wait(140);
    const foreignOk = foreignRx.length === 0 && received.length === aclRecv0
      && !(manager.eventLog || []).some((e) => e.topic === "plugin.foreign-x.ping");
    const aclRet1 = manager.broadcast("plugin.host.chat", { text: "W3 direct" }, { from: FIXTURE_ID });
    const aclRet2 = manager.broadcast("plugin..bad", {}, { from: FIXTURE_ID });
    await wait(100);
    const aclDrops1 = drops();
    const aclDirectOk = aclRet1 === 0 && aclRet2 === 0 && aclDrops1.acl === aclDrops0.acl + 2
      && received.length === aclRecv0 && !(manager.eventLog || []).some((e) => String(e.topic).startsWith("plugin.host."));
    const chatRet = manager.broadcast("plugin.host.chat.clear", { at: 1 });
    await wait(160);
    const weatherRet = manager.broadcast("plugin.host.weather", { kind: "rain" });
    await wait(160);
    const leaksOk = storeGet("chat_leak") === null && storeGet("weather_leak") === null
      && chatRet === 0 && typeof weatherRet === "number" && weatherRet >= 1;
    const noteBefore = storeGet("note_seen");
    const noteRet = manager.broadcast("plugin.host.note", { text: NOTE_TEXT });
    const noteSeen = await waitFor(() => storeGet("note_seen") === NOTE_TEXT, 3000, 80);
    const noteOk = noteBefore === null && noteRet >= 1 && !!noteSeen;
    const pingBeforeAcl = pingRx.length;
    const doneBeforeAcl = doneRx.length;
    clickTray("ping");
    const ownOk = await waitFor(() => pingRx.length === pingBeforeAcl + 1 && doneRx.length === doneBeforeAcl + 1, 2500, 50);
    const aclIdx = await ipcIndex();
    const aclRecentOk = aclIdx.recentEvents.every((e) => !String(e.topic).startsWith("plugin.host.") && e.topic !== "plugin.foreign-x.ping");
    const rtAcl = manager.runtime(FIXTURE_ID);
    mark("w3-event-acl", !!(spoofOk && foreignOk && aclDirectOk && leaksOk && noteOk && ownOk && aclRecentOk
      && sameJson(rtAcl.events, ["plugin.host.note"]) && fxCounts(aclIdx).eventSubscriptions === 1),
      `spoof=${spoofOk} foreign=${foreignOk} acl=${aclDrops0.acl}->${aclDrops1.acl} chatLeak=${storeGet("chat_leak")} weatherLeak=${storeGet("weather_leak")} note=${noteRet}/${noteSeen ? storeGet("note_seen") : "missing"} own=${!!ownOk} events=${rtAcl.events.join(",")}`);

    // ── 10) payload 上限：big(>4096B) 不收 + drops.size++；recent/eventLog 不变 ──
    const sizeRecv0 = received.length;
    const sizeLog0 = (manager.eventLog || []).length;
    const sizeDrops0 = drops();
    clickTray("big");
    await wait(200);
    const sizeDrops1 = drops();
    const sizeOk = sizeDrops1.size === sizeDrops0.size + 1
      && sizeDrops1.depth === sizeDrops0.depth && sizeDrops1.rate === sizeDrops0.rate && sizeDrops1.loop === sizeDrops0.loop
      && received.length === sizeRecv0 && (manager.eventLog || []).length === sizeLog0
      && !JSON.stringify(manager.eventLog || []).includes("blob");
    mark("w3-event-size", sizeOk,
      `size=${sizeDrops0.size}->${sizeDrops1.size} recv=${sizeRecv0}->${received.length} log=${sizeLog0}->${(manager.eventLog || []).length}`);

    // ── 11) 深度上限：deep(深度 5) 不收 + drops.depth++ ──
    const depthRecv0 = received.length;
    const depthLog0 = (manager.eventLog || []).length;
    const depthDrops0 = drops();
    clickTray("deep");
    await wait(200);
    const depthDrops1 = drops();
    const depthOk = depthDrops1.depth === depthDrops0.depth + 1
      && depthDrops1.size === depthDrops0.size && depthDrops1.rate === depthDrops0.rate && depthDrops1.loop === depthDrops0.loop
      && received.length === depthRecv0 && (manager.eventLog || []).length === depthLog0;
    mark("w3-event-depth", depthOk,
      `depth=${depthDrops0.depth}->${depthDrops1.depth} recv=${depthRecv0}->${received.length} log=${depthLog0}->${(manager.eventLog || []).length}`);

    // ── 12) 回环：loop 宿主回调内同步 broadcast（host 主题 + 插件来源 ping）→ 全丢、只投递一次、drops.loop++、无递归 ──
    const loopRecv0 = received.length;
    const loopPing0 = pingRx.length;
    const loopDrops0 = drops();
    const loopClicked = clickTray("loop");
    await wait(220);
    const loopDrops1 = drops();
    const loopOk = !!(loopClicked && loopRx.length === 1 && loopCalls === 1 && reenterA === 0 && reenterB === 0
      && received.length === loopRecv0 + 1 && pingRx.length === loopPing0
      && loopDrops1.loop >= loopDrops0.loop + 1 && loopDrops1.rate === loopDrops0.rate
      && !received.slice(loopRecv0).some((e) => e.topic === "plugin.w3-fixture.ping")
      && !(manager.eventLog || []).some((e) => String(e.topic).startsWith("plugin.host.")));
    mark("w3-event-loop", loopOk,
      `loopRx=${loopRx.length} calls=${loopCalls} reenter=${reenterA}/${reenterB} dropLoop=${loopDrops0.loop}->${loopDrops1.loop} recv=${loopRecv0}->${received.length} ping=${loopPing0}->${pingRx.length}`);

    // ── 13) plugin_list：contributions {summary,bySource,hostSubscriptions} 与索引同口径；无 items/recentEvents/敏感字段 ──
    const pl = await runPluginList();
    const plIdx = await ipcIndex();
    const pc = pl && pl.contributions;
    const plJson = JSON.stringify(pl || {});
    const plRow = pl && Array.isArray(pl.plugins) ? pl.plugins.find((p) => p.id === FIXTURE_ID) : null;
    const plOk = !!(pl && pl.ok === true && Array.isArray(pl.plugins) && pl.total === pl.plugins.length
      && pl.plugins.length === plIdx.bySource.length && plRow
      && keysWithin(plRow, [...PLUGIN_VIEW_KEYS, "lastError"])
      && PLUGIN_VIEW_KEYS.every((k) => k in plRow)
      && plRow.enabled === true && plRow.dev === true && plRow.builtin === false && plRow.tier === "opt-in" && plRow.name === FIXTURE_NAME
      && pc && keysExactly(pc, ["summary", "bySource", "hostSubscriptions"])
      && sameJson(pc.summary, plIdx.summary) && sameJson(pc.bySource, plIdx.bySource)
      && sameJson(pc.hostSubscriptions, plIdx.hostSubscriptions)
      && !hasOwn(pc, "items") && !hasOwn(pc, "recentEvents")
      && [userData, dir].every((n) => !plJson.includes(n))
      && ['"values"', '"onClick"', '"parameters"', '"permissions"', '"dir"'].every((k) => !plJson.includes(k))
      && !plJson.includes("门禁夹具：触发"));
    mark("w3-plugin-list", plOk,
      `ok=${pl && pl.ok} plugins=${pl && pl.plugins && pl.plugins.length} contributionsKeys=${pc ? Object.keys(pc).join(",") : "-"} summarySame=${!!pc && sameJson(pc.summary, plIdx.summary)} bySourceSame=${!!pc && sameJson(pc.bySource, plIdx.bySource)} noItems=${!!pc && !hasOwn(pc, "items")} row=${plRow && `${plRow.enabled}/${plRow.dev}/${plRow.tier}`}`);

    // 「运行与授权」区块只在 ai-companion 启用时渲染（panel-views 的 aiOn 门）；先启用再进设置 › 高级。
    const aiOnRes = await manager.setEnabled("ai-companion", true);
    const aiOnSeen = await waitFor(() => { const p = manager.list().find((x) => x.id === "ai-companion"); return p && p.enabled === true; }, 4000, 100);
    await wait(800);
    // ── 14) 面板 UI：设置 › 高级 › 运行与授权 → 插件贡献区 DOM（汇总/来源/条目/停用按钮），旧区块保留 ──
    const tabClicked = await panelJs(`(() => {
      const tab = document.querySelector('.tab[data-view="settings"]');
      if (tab) tab.click();
      return !!tab;
    })()`);
    await wait(250);
    const advClicked = await panelJs(`(() => {
      const b = document.querySelector('[data-cmd="open-advanced"]');
      if (b) b.click();
      return !!b;
    })()`);
    const advOpen = !!(tabClicked && advClicked);
    const ui = await waitFor(async () => {
      const v = await panelJs(`(() => {
        const el = document.querySelector('#activity-inner');
        if (!el) return null;
        const root = el.querySelector('[data-contrib-index]');
        const src = el.querySelector('[data-contrib-source="w3-fixture"]');
        const sum = el.querySelector('[data-contrib-summary]');
        const items = [...el.querySelectorAll('[data-contrib-item]')];
        // 条目在折叠 <details> 里：innerText 对未展开内容为空，用 textContent 读真实文本。
        const w3 = items.filter((x) => (x.textContent || x.innerText || '').includes('w3-fixture'));
        return {
          index: !!root,
          source: !!src,
          sourceText: src ? (src.innerText || '') : '',
          summaryText: sum ? (sum.innerText || '') : '',
          items: items.length,
          w3Items: w3.length,
          w3Kinds: [...new Set(w3.map((x) => x.dataset.contribItem || ''))].sort(),
          disableBtn: !!el.querySelector('[data-activity-action="disable-plugin"][data-id="w3-fixture"]'),
          toolRows: el.querySelectorAll('[data-tool-row]').length,
          old: (el.innerText || '').includes('运行与授权') && (el.innerText || '').includes('已注册的工具') && (el.innerText || '').includes('生效中的授权'),
        };
      })()`);
      return v && v.index && v.source ? v : null;
    }, 7000, 120);
    const uiIdx = await ipcIndex();
    const uiExp = expectedSummaryText(uiIdx.summary);
    const srcBits = ["W3 夹具", "w3-fixture", "已启用", "面板 1", "设置 1", "命令 3（已注册 3）", "Bot 工具 1", "托盘 7", "事件 1", "任务 1（未完成 1）"];
    const uiOk = !!(aiOnRes && aiOnRes.ok === true && aiOnSeen && advOpen && ui && ui.index && ui.source && ui.disableBtn && ui.old && ui.toolRows >= 76
      && ui.summaryText === uiExp
      && srcBits.every((b) => ui.sourceText.includes(b))
      && ui.items === Math.min(uiIdx.items.length, 40)
      && ui.w3Items >= 10
      && INDEX_KINDS.every((k) => ui.w3Kinds.includes(k)));
    mark("w3-panel-ui", uiOk,
      `ai=${aiOnRes && aiOnRes.ok}/${!!aiOnSeen} adv=${advOpen} index=${ui && ui.index} source=${ui && ui.source} btn=${ui && ui.disableBtn} old=${ui && ui.old} toolRows=${ui && ui.toolRows} items=${ui && ui.items}/${uiIdx.items.length} w3Items=${ui && ui.w3Items} w3Kinds=${ui && ui.w3Kinds.join(",")} summaryEq=${!!ui && ui.summaryText === uiExp} srcBits=${ui ? srcBits.filter((b) => !ui.sourceText.includes(b)).join(",") || "all" : "missing"}`);

    // ── 15) 面板停用：stub confirm → 点 disable-plugin → 插件停用 → DOM/索引刷新（已停用、按钮消失、计数归零） ──
    const confirmStub = await panelJs("window.confirm = function () { return true; }; true");
    const clicked = await panelJs(`(() => {
      const b = document.querySelector('[data-contrib-source="w3-fixture"] [data-activity-action="disable-plugin"][data-id="w3-fixture"]');
      if (!b) return false;
      b.click();
      return true;
    })()`);
    const offSeen = await waitFor(() => { const p = manager.list().find((x) => x.id === FIXTURE_ID); return p && p.enabled === false; }, 6000, 100);
    const offIdx = await waitFor(async () => {
      const r = await ipcIndex({ pluginId: FIXTURE_ID });
      return r && r.ok === true && fxRow(r) && fxRow(r).enabled === false ? r : null;
    }, 5000, 100);
    const uiOff = await waitFor(async () => {
      const v = await panelJs(`(() => {
        const src = document.querySelector('[data-contrib-source="w3-fixture"]');
        const sum = document.querySelector('#activity-inner [data-contrib-summary]');
        const btn = document.querySelector('[data-contrib-source="w3-fixture"] [data-activity-action="disable-plugin"][data-id="w3-fixture"]');
        return src && sum ? { sourceText: src.innerText || '', summaryText: sum.innerText || '', btn: !!btn } : null;
      })()`);
      return v && v.sourceText.includes('已停用') ? v : null;
    }, 7000, 120);
    const offFresh = await ipcIndex();
    const offSummaryEq = !!(uiOff && uiOff.summaryText === expectedSummaryText(offFresh.summary));
    const offDomBits = ["已停用", "面板 1", "命令 3（已注册 0）", "Bot 工具 1", "托盘 0", "事件 0", "任务 1（未完成 1）"];
    mark("w3-panel-disable", !!(confirmStub && clicked && offSeen && offIdx && uiOff && uiOff.btn === false
      && offSummaryEq && offDomBits.every((b) => uiOff.sourceText.includes(b))),
      `confirm=${confirmStub} click=${clicked} disabled=${!!offSeen} srcOff=${uiOff && uiOff.sourceText.includes("已停用")} btnGone=${uiOff && uiOff.btn === false} summaryEq=${offSummaryEq} missing=${uiOff ? offDomBits.filter((b) => !uiOff.sourceText.includes(b)).join(",") || "-" : "dom"}`);

    // ── 16) 撤销后的索引：enabled=false；tray/event/commandHandlers=0；声明仍列出 state=disabled；task 保留；plugin_list 同口径 ──
    const revIdx = await ipcIndex({ pluginId: FIXTURE_ID });
    const revRow = fxRow(revIdx);
    const revItems = fxItemsOf(revIdx);
    const revKinds = revItems.map((i) => i.kind);
    const revKindsExpected = ["panel", "settings", "command", "command", "command", "botTool", "task"];
    const revStates = revItems.every((i) => {
      if (i.kind === "panel" || i.kind === "settings" || i.kind === "command" || i.kind === "botTool") return i.state === "disabled";
      if (i.kind === "task") return i.state === "open";
      return false;
    });
    const revCmdHandlers = revItems.filter((i) => i.kind === "command").every((i) => i.detail.handler === false);
    const revRt = manager.runtime(FIXTURE_ID);
    const revTasks = manager.listTasks(FIXTURE_ID);
    const revStorage = revRt.storageKeys.length;
    const revCounts = revRow ? revRow.counts : null;
    const revCountsOk = !!revCounts && revCounts.panels === 1 && revCounts.settings === 1 && revCounts.commands === 3
      && revCounts.commandHandlers === 0 && revCounts.botTools === 1 && revCounts.trayItems === 0
      && revCounts.eventSubscriptions === 0 && revCounts.tasks === 1 && revCounts.openTasks === 1
      && revCounts.timers === 0 && revCounts.storageKeys === revStorage && revStorage >= 1;
    const plOff = await runPluginList();
    const plOffIdx = await ipcIndex();
    const plOffRow = plOff && Array.isArray(plOff.plugins) ? plOff.plugins.find((p) => p.id === FIXTURE_ID) : null;
    const plOffOk = !!(plOff && plOff.ok === true && plOffRow && plOffRow.enabled === false && plOffRow.dev === true
      && plOff.contributions && sameJson(plOff.contributions.summary, plOffIdx.summary)
      && sameJson(plOff.contributions.bySource, plOffIdx.bySource)
      && sameJson(plOff.contributions.hostSubscriptions, plOffIdx.hostSubscriptions));
    const revOk = !!(shapeProblem(revIdx, { kind: null, pluginId: FIXTURE_ID }) === ""
      && revRow && revRow.enabled === false && revRow.lastError === null
      && sameJson(revKinds, revKindsExpected) && revStates && revCmdHandlers
      && revCountsOk
      && revItems.filter((i) => i.kind === "tray" || i.kind === "event").length === 0
      && manager.list().find((x) => x.id === FIXTURE_ID).enabled === false
      && manager.hasCommand(FIXTURE_ID, "w3Panel") === false && manager.hasCommand(FIXTURE_ID, "w3Ping") === false
      && manager.hasCommand(FIXTURE_ID, "w3Tool") === false
      && manager.itemsOf(FIXTURE_ID).length === 0 && sameJson(revRt.events, [])
      && revTasks.length === 1 && revTasks[0].title === TASK_TITLE && revTasks[0].status === "open"
      && manager.callCommand(FIXTURE_ID, "w3Ping", {}).ok === false && manager.callCommand(FIXTURE_ID, "w3Ping", {}).code === "E_PLUGIN_DISABLED"
      && sameJson(manager.hostSubscriptions(), subs0) && plOffOk);
    mark("w3-revoke-index", revOk,
      `enabled=${revRow && revRow.enabled} kinds=${revKinds.join(",")} counts=${JSON.stringify(revCounts)} storage=${revStorage} task=${revTasks.length} cmds=${manager.hasCommand(FIXTURE_ID, "w3Ping")} hostSubsKept=${sameJson(manager.hostSubscriptions(), subs0)} pluginList=${plOffOk}`);

    // ── 17) 重启用：运行时条目/状态/命令回来；宿主订阅保留；事件再次可达（ping + note） ──
    const reRes = await manager.setEnabled(FIXTURE_ID, true);
    const reSeen = await waitFor(() => { const p = manager.list().find((x) => x.id === FIXTURE_ID); return p && p.enabled === true; }, 6000, 100);
    const reIdx = await waitFor(async () => {
      const r = await ipcIndex({ pluginId: FIXTURE_ID });
      return r && r.ok === true && fxRow(r) && fxRow(r).enabled === true && fxRow(r).counts.trayItems === 7
        && fxRow(r).counts.commandHandlers === 3 && fxRow(r).counts.eventSubscriptions === 1 ? r : null;
    }, 6000, 100);
    const reItems = fxItemsOf(reIdx || {});
    const reStatesOk = reItems.length === 15 && reItems.every((i) => {
      if (i.kind === "panel" || i.kind === "settings") return i.state === "available";
      if (i.kind === "command" || i.kind === "botTool" || i.kind === "tray") return i.state === "registered";
      if (i.kind === "event") return i.state === "subscribed";
      if (i.kind === "task") return i.state === "open";
      return false;
    });
    const rePing0 = pingRx.length;
    const reDone0 = doneRx.length;
    const reTrayPing = trayMap() ? trayMap().get("ping") : null;
    if (reTrayPing && typeof reTrayPing.onClick === "function") reTrayPing.onClick();
    const reGot = await waitFor(() => pingRx.length === rePing0 + 1 && doneRx.length === reDone0 + 1, 3000, 50);
    const reNoteRet = manager.broadcast("plugin.host.note", { text: NOTE_TEXT2 });
    const reNote = await waitFor(() => storeGet("note_seen") === NOTE_TEXT2, 3000, 80);
    const reCounts = reIdx ? fxRow(reIdx).counts : null;
    const reOk = !!(reRes && reRes.ok === true && reSeen && reIdx && reStatesOk
      && reCounts && reCounts.trayItems === 7 && reCounts.eventSubscriptions === 1 && reCounts.commandHandlers === 3
      && reCounts.commands === 3 && reCounts.botTools === 1 && reCounts.panels === 1 && reCounts.settings === 1
      && reCounts.tasks === 1 && reCounts.openTasks === 1 && reCounts.timers === 0
      && sameJson(manager.runtime(FIXTURE_ID).events, ["plugin.host.note"])
      && sameJson(reIdx.hostSubscriptions, subs0)
      && sameJson(reIdx.hostSubscriptions, manager.hostSubscriptions())
      && reGot && pingRx[rePing0] && pingRx[rePing0].payload && pingRx[rePing0].payload.n === 2
      && pingRx[rePing0].source === FIXTURE_ID
      && reNoteRet >= 1 && !!reNote);
    mark("w3-reenable", reOk,
      `re=${reRes && reRes.ok} enabled=${!!reSeen} states=${reStatesOk} counts=${JSON.stringify(reCounts)} pingAgain=${!!reGot} noteAgain=${!!reNote} hostSubs=${sameJson(reIdx && reIdx.hostSubscriptions, subs0)}`);

    // ── 18) 频率：burst 70 → 本插件 60 秒窗口内宿主成功事件封顶 60、eventDrops.rate++；recentEvents ≤20 新→旧 ──
    const beforeBurst = received.length;
    const rateDrops0 = drops();
    clickTray("burst");
    await wait(350);
    const afterBurst = received.length;
    const rateDrops1 = drops();
    const burstLast = received.slice(beforeBurst);
    const burstAll = received.filter((e) => e.source === FIXTURE_ID);
    const rateIdx = await ipcIndex();
    const rateRec = rateIdx.recentEvents;
    const rateOk = !!(afterBurst === 60 && burstAll.length === 60 && afterBurst <= 60
      && beforeBurst < 60
      && rateDrops1.rate >= 1 && (rateDrops1.rate - rateDrops0.rate) === (beforeBurst + 70 - 60)
      && burstLast.length > 0 && burstLast.every((e) => e.topic === "plugin.w3-fixture.ping" && e.source === FIXTURE_ID)
      && rateDrops1.size === rateDrops0.size && rateDrops1.depth === rateDrops0.depth && rateDrops1.loop === rateDrops0.loop
      && (manager.eventLog || []).length === 20
      && rateRec.length === 20 && rateRec.every((e) => e.topic === "plugin.w3-fixture.ping" && e.source === FIXTURE_ID)
      && rateRec.every((e, i) => i === 0 || rateRec[i - 1].at >= e.at)
      && !JSON.stringify(rateRec).includes("payload"));
    mark("w3-event-rate-burst", rateOk,
      `before=${beforeBurst} after=${afterBurst} accepted=${burstLast.length} dropsRate=${rateDrops0.rate}->${rateDrops1.rate} recent=${rateRec.length} log=${(manager.eventLog || []).length}`);
  } catch (error) {
    mark("w3-exception", false, error && error.stack ? error.stack : String(error));
  } finally {
    clean = { ok: true, bad: [] };
    const check = (name, cond, detail) => { if (!cond) { clean.ok = false; clean.bad.push(`${name}(${detail || ""})`); } };
    try {
      // 取消全部宿主订阅（基础 4 个 + 任何中途创建的探针）；幂等。
      for (const off of cancels) { try { if (typeof off === "function") off(); } catch { /* ignore */ } }
      try {
        if (manager.dev.has(FIXTURE_ID) || manager.list().some((p) => p.id === FIXTURE_ID)) {
          const r = await manager.setEnabled(FIXTURE_ID, false);
          check("disable", !r || r.ok !== false, r && r.error);
        }
      } catch (e) { check("disable", false, e && e.message); }
      try { if (manager.dev.has(FIXTURE_ID)) manager.dev.delete(FIXTURE_ID); } catch (e) { check("dev-delete", false, e && e.message); }
      try { if (manager.lastError && typeof manager.lastError.delete === "function") manager.lastError.delete(FIXTURE_ID); } catch { /* ignore */ }
      try { if (typeof manager.dropTasks === "function") manager.dropTasks(FIXTURE_ID); } catch (e) { check("drop-tasks", false, e && e.message); }
      try {
        if (typeof manager.dropSettings === "function") manager.dropSettings(FIXTURE_ID);
        manager.storage.delete(FIXTURE_ID);
        if (manager.eventRate && typeof manager.eventRate.delete === "function") manager.eventRate.delete(FIXTURE_ID);
        const dataFile = path.join(userData, "plugin-data", `${FIXTURE_ID}.json`);
        fs.rmSync(dataFile, { force: true });
        fs.rmSync(`${dataFile}.tmp`, { force: true });
        if (typeof manager.dropLog === "function") manager.dropLog(FIXTURE_ID);
      } catch (e) { check("drop-data", false, e && e.message); }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { check("rm-dir", false, e && e.message); }
      try {
        const aiCur = manager.list().find((p) => p.id === "ai-companion");
        if (hasOwn(initialEnabled, "ai-companion") && aiCur && aiCur.enabled !== initialEnabled["ai-companion"]) {
          const r = await manager.setEnabled("ai-companion", initialEnabled["ai-companion"]);
          check("ai-restore", !r || r.ok !== false, r && r.error);
        }
      } catch (e) { check("ai-restore", false, e && e.message); }
      try { if (typeof manager.rebuildTray === "function") manager.rebuildTray(); } catch { /* ignore */ }
      try {
        const subsNow = manager.hostSubscriptions();
        check("hostSubs", sameJson(subsNow, initialHostSubs), JSON.stringify(subsNow));
        check("removed-list", !manager.list().some((p) => p.id === FIXTURE_ID), "list");
        check("removed-dev", !manager.dev.has(FIXTURE_ID), "dev");
        check("no-tray", manager.itemsOf(FIXTURE_ID).length === 0, `${manager.itemsOf(FIXTURE_ID).length}`);
        check("no-event-subs", sameJson(manager.runtime(FIXTURE_ID).events, []), manager.runtime(FIXTURE_ID).events.join(","));
        check("no-tasks", manager.listTasks(FIXTURE_ID).length === 0, `${manager.listTasks(FIXTURE_ID).length}`);
        check("no-commands", !manager.hasCommand(FIXTURE_ID, "w3Ping"), "w3Ping");
        check("no-dir", !fs.existsSync(dir), dir);
        check("not-in-store", !(manager.state().plugins || []).some((p) => p.id === FIXTURE_ID), "store");
        const postIdx = idx({ pluginId: FIXTURE_ID });
        check("index-gone", postIdx && postIdx.ok === true && postIdx.bySource.length === 0 && postIdx.items.length === 0, `bySource=${postIdx && postIdx.bySource.length}`);
        const pending = chatHost && chatHost.bot && chatHost.bot.approvals && typeof chatHost.bot.approvals.listPending === "function"
          ? chatHost.bot.approvals.listPending().length : 0;
        check("no-pending", pending === 0, `${pending}`);
        for (const id of ["weather-fx", "telemetry", "ai-companion"]) {
          const cur = manager.list().find((p) => p.id === id);
          if (hasOwn(initialEnabled, id)) check(`builtin-${id}`, !!cur && cur.enabled === initialEnabled[id], `${cur && cur.enabled}/${initialEnabled[id]}`);
        }
      } catch (e) { check("verify", false, e && e.message); }
      const postDrops = drops();
      mark("w3-cleanup", clean.ok, clean.ok
        ? `hostSubs=${manager.hostSubscriptions().length} fixture=removed tasks=0 pending=0 dir=removed drops=${JSON.stringify(postDrops)} recent=${(manager.eventLog || []).length}`
        : clean.bad.join(" "));
    } catch (error) {
      mark("w3-cleanup", false, `cleanup-threw ${error && error.message ? error.message : error}`);
    }
  }
}

/** 独立门禁入口（registry: ["w3", () => require("./w3.js").runW3Gate()]）。 */
function runW3Gate() {
  setTimeout(async () => {
    const ctx = gateCtx();
    const { app, fs, path, wait, log, finishGate, pluginManager, panelWin, showPanel, chatHost } = ctx;
    let fails = 0;
    const mark = (name, ok, detail) => { if (!ok) fails += 1; log(`[gate] W3 ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`); };
    try {
      if (!pluginManager) throw new Error("pluginManager 未就绪");
      if (!panelWin || panelWin.isDestroyed()) throw new Error("面板窗口未就绪");
      if (!chatHost || !chatHost.bot || !Array.isArray(chatHost.bot.defs)) throw new Error("chatHost.bot 未就绪");
      if (typeof showPanel === "function") showPanel();
      await wait(800);
      const panelJs = (js) => panelWin.webContents.executeJavaScript(js, true);
      const waitFor = async (fn, timeout = 10000, step = 150) => {
        const t0 = Date.now();
        while (Date.now() - t0 < timeout) {
          const v = await Promise.resolve().then(fn).catch(() => null);
          if (v) return v;
          await wait(step);
        }
        return null;
      };
      const initialHostSubs = pluginManager.hostSubscriptions();
      const initialEnabled = {};
      for (const p of (pluginManager.list() || [])) initialEnabled[p.id] = p.enabled === true;
      await runChecks({
        manager: pluginManager, panelJs, wait, waitFor, mark,
        userData: app.getPath("userData"), path, fs, chatHost, initialHostSubs, initialEnabled,
      });
    } catch (error) {
      mark("w3-exception", false, error && error.stack ? error.stack : String(error));
    }
    const pass = fails === 0;
    log(`[gate] W3-GATE ${pass ? "PASS" : "FAIL"} fails=${fails}`);
    finishGate(pass ? 0 : 1);
  }, 4000);
}

module.exports = { runW3Gate };
