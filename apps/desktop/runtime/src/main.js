// main.js — 小羯桌宠主进程：窗口、托盘、持久化、系统状态联动、门禁记录。
// 平台差异一律调 platform.js，本文件零 process.platform 判断。
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, shell, nativeImage, globalShortcut, protocol, dialog, clipboard, safeStorage } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const platform = require("./hostkit/platform");
const hostWindow = require("./host/window");
const { STATE_FILE, setLogger: setStateLogger, statePath, loadState, flushState, saveState, currentState, discardPending } = require("./hostkit/state.js");
const { GATE_LOG, IN_BUNDLE, gateStamp, gateLog, evidenceDir } = require("./hostkit/gate-log.js");
const { collectStats } = require("./hostkit/sys.js");
const { wait } = require("./hostkit/gate-kit.js");
const { argValue, mapWeatherFx, clampNum, telemetryPayload } = require("./hostkit/util.js");
// 门禁实现不随 .app 交付；仅 gate.mjs 启动时经 PET_GATE_ROOT 指向仓库门禁套件。
const { loadGateSuite } = require("./hostkit/gate-suite"); const { forceGateNoReducedMotion } = require("./hostkit/gate-motion");
const { makeTrayIcon } = require("./hostkit/tray-icon.js");
const { registerIpc } = require("./ipc");
const { createRingWindow, pinOpenFrame } = require("./host/ring-window.js");
const { createPetWindow } = require("./host/pet-window.js");
const { createBubbleActions } = require("./host/bubble-actions.js");
const { createTrayApi } = require("./tray");
const { createClickApi } = require("./pack-load/click");
const { createAssistantHostApi } = require("./assistant/host");
const { createPanelApi } = require("./host/panel");
const { createUiApi } = require("./host/ui");
const { createBootEnter } = require("./host/boot-enter.js");
const { createWeatherApi } = require("./hostkit/weather");
const { findRepoRoot } = require("./hostkit/repo-root");
const { createMonitorApi } = require("./hostkit/monitor");
const { createFinishApi } = require("./hostkit/finish-gate");
const { createExamplesApi } = require("./plugin-host/examples");
const { storyWiring } = require("./hostkit/story-wiring.js");
const { createGuardApi } = require("./app/guard");
const { createBus } = require("./telemetry/bus.js");
const capture = require("./hostkit/capture.js");
const { resolveViewportKind } = require("./renderer/capabilities/viewport.js");
const { AssistantService } = require("./assistant");
const { PackHost } = require("./pack-load/host");
const { PluginManager } = require("./plugin-host/manager.js");
const { createAgentHost } = require("./agent/host.js");
const { migrateLegacyWeatherFx } = require("./plugin-host/migrate.js");
const { wireTaskEvents } = require("./hostkit/kernel-task-events.js");
const catalogRuntime = require("./catalog/runtime.js");
const { petContext } = require("./assistant/context.js");
const { createChatSession } = require("./chat/session.js");
const { createBodyPercept } = require("./body/percept.js");
const { createBodySurface } = require("./body/surface.js");
const { createBodyActuator } = require("./body/actuator.js"); const { createContributionLifecycle } = require("./body/contribution-wiring.js");
const { createMacKeychain } = require("./ai/keychain.js");
const { scaffoldPlugin, packPlugin, inspectDirectory, CAPABILITY_CATALOG } = require("../dist/vendor/pet-plugins.cjs");
const { Kernel } = require("../dist/vendor/pet-kernel.cjs");
let cfg = require("./renderer/config.json");        // bootstrap：窗口创建前托盘/助理可用
const getCfg = () => cfg;
const setCfg = (next) => { cfg = next; };
const monCfg = () => (getCfg().behaviors && getCfg().behaviors.systemMonitor) || {};
const gateSuite = loadGateSuite();
if (gateSuite) process.env.PET_RUNTIME_ROOT = __dirname;
// assistant 门禁在 assistant/host.js 里自行注册，只需把运行函数注入宿主依赖。
const runAssistantGate = gateSuite
  ? (...args) => gateSuite.loadGate("assistant.js").runAssistantGate(...args)
  : () => {};
// 门禁模块共享上下文；win/packHost 用 getter，注入时不要求已初始化。
// 必须放在 getCfg/setCfg 定义之后，否则模块加载时 TDZ 异常会让主进程弹框卡住。
if (gateSuite) gateSuite.setGateContext({
  get win() { return win; },
  get packHost() { return packHost; },
  packRoot: path.join(__dirname, ".."),
  // 源帧/实测档案是构建输入，不随 .app 交付；门禁在仓库内运行时从仓库根取。
  sourceRoot: (() => {
    const repo = findRepoRoot(__dirname);
    return repo
      ? path.join(repo, "packs", "capricorn", "source")
      : path.join(__dirname, "..", "packs", "capricorn", "source");
  })(),
  fs, path, screen, platform, evidenceDir, wait, log: gateLog,
  getCfg, setCfg,
  get assistant() { return assistant; },
  get panelWin() { return panelWin; },
  get panelReady() { return panelReady; },
  showPanel, pushToPanel,
  get settings() { return settings; },
  get tray() { return tray; },
  get trayMenu() { return trayMenu; },
  get lastIgnoreMouseEvents() { return lastIgnoreMouseEvents; },
  get lastPetExtent() { return petWindow ? petWindow.lastPetExtent : null; },
  get petWindow() { return petWindow; },
  get ringWindow() { return ringWindow; },
  get BASE_SIZE() { return BASE_SIZE; },
  statePath, loadState, flushState, saveState, discardPending,
  pushSettings, argValue, os, app, ipcMain, finishGate,
  rebuildTray, publishWeather, currentViewportKind,
  get kernel() { return kernel; }, get aiHost() { return aiHost; }, get chatHost() { return chatHost; }, get voice() { return voice; }, get quickAsk() { return quickAsk; }, get agentHost() { return agentHost; }, get bubbleActions() { return bubbleActions; },
  get bodyPercept() { return bodyPercept; }, get bodySurface() { return bodySurface; }, get bodyActuator() { return bodyActuator; },
  get pluginManager() { return pluginManager; },
  get PLUGIN_POLICY() { return PLUGIN_POLICY; },
  toastUser, interactionWeather, findExample, applyPetPos,
  stopMonitorTimer, stopPointerTimer,
  petVisible, showPetWindow, hidePetWindow, togglePetVisible, recallPet, requestQuit,
  resizePet, listExamples, showPluginCenter, examplesRoot, builtinPluginsRoot,
  pushToPet, ackTask, startTaskDueWatch, augmentBrief, resetGateState,
  telemetrySnapshot,
  get telemetryConfigPath() { return telemetryBus.configFile; }
});
const BASE_SIZE = 128; // 256@2x 显示为 128pt
// 托盘隐藏时先让渲染器淡出，再把窗口藏起来；门禁的等待窗口比这个值长。
const LEAVE_ANIM_MS = 520;
const isGateRun = !!gateSuite && process.argv.some((a) => a.startsWith("--gate"));
const gateFlags = new Set(gateSuite ? gateSuite.activeGates(process.argv) : []);
const isGate = (name) => gateFlags.has(name);
// 这些门禁要真实的包/情境/插件环境：不能强制 capricorn 基线，也不能清空 envs。
const isPermissiveGate = gateSuite ? gateSuite.PERMISSIVE_GATES.some(isGate) : false;
// 所有门禁（含 settings）都在隔离的临时 userData 上跑：settings 门禁仍验真实的落盘 /
// 重启读取，但不再要求写真实用户目录（CI / 沙箱 EPERM 的根因），也绝不污染正式设置。
let GATE_USER_DATA = null;
if (isGateRun) {
  GATE_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-gate-"));
  app.setPath("userData", GATE_USER_DATA);
  forceGateNoReducedMotion(app, gateLog);
}
let packHost = null;
protocol.registerSchemesAsPrivileged(["petpack", "xpet"].map((scheme) => ({
  scheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
})));
// PACK_ID_PATTERN 的真源是 packages/pet-spec/src/types.ts；vendor 缺失时保守拒绝。
let packIdPattern = null;
function validPackId(id) {
  if (typeof id !== "string") return false;
  if (!packIdPattern) {
    try { packIdPattern = require("../dist/vendor/pet-core.cjs").PACK_ID_PATTERN; }
    catch { return false; }
  }
  return packIdPattern.test(id);
}

let win = null;
let winHideTimer = 0;
let winLeaving = false;
let tray = null;
let trayMenu = null;
let pluginManager = null;
let agentHost = null, aiHost = null, chatHost = null, voice = null, quickAsk = null, bubbleActions = null;
let bodyPercept = null, bodySurface = null, bodyActuator = null, contributionWiring = null; // B0.1 感知 + B0.2 能力面 + B0.3 动作 ack + M5.5
let sysInfoItem = null;
let petStateItem = null;
// 退出闸门：panelWin 的 close 处理是「关=隐藏」，必须知道这次是整app退出还是用户关窗，
// 否则 app.quit() 关窗时会被 preventDefault 拦下，表现就是「点退出没反应」。
let quitting = false;
let lastPetState = "idle";
let monitorTimer = null;
let pointerTimer = null;
// 门禁模块只通过这两个函数停采样，避免把模块级 timer 变量暴露出去。
function stopMonitorTimer() { if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; } }
function stopPointerTimer() { if (pointerTimer) { clearInterval(pointerTimer); pointerTimer = null; } }
let lastPointer = null;
let assistant = null;          // 场景化助理服务
let panelWin = null;           // 独立的助理面板（与桌宠窗口解耦）
let panelReady = false;
let lastBrief = null, lastCard = null;
// 天气视觉：主进程是唯一映射点，渲染器只消费 {kind,intensity}
let lastWeatherFxState = { kind: null, intensity: null };let weatherApi = null;
function weatherDeps() {
  return {
    get assistant() { return assistant; },
    get win() { return win; },
    get pluginManager() { return pluginManager; },
    get lastWeatherFxState() { return lastWeatherFxState; },
    set lastWeatherFxState(v) { lastWeatherFxState = v; },
  };
}
function weatherSnapshot(...a) { return weatherApi.weatherSnapshot(...a); }
function applyWeatherOverlay(...a) { return weatherApi.applyWeatherOverlay(...a); }
function publishWeather(...a) { return weatherApi.publishWeather(...a); }

let assistantStateItem = null;
let monitorLogged = false;
let lastStats = null;
let settings = {
  alwaysOnTop: true,
  clickThrough: false,
  quiet: false,
  // monitor/busyCpuPct 只是初始默认值；落盘后以用户设置为准，PackHost 的
  // config（含情境覆盖）不会改写这里——用户设置优先。
  monitor: monCfg().enabled !== false,
  hud: false,          // CPU/内存/磁盘 状态条：默认不显示，要用再从托盘开
  autoPanel: false,    // 卡片到达时是否自动弹助理面板：默认不弹，面板由用户主动打开
  busyCpuPct: monCfg().busyCpuPct || 55,
  roam: true,      // 自主溜达：自己选目标点在桌面上走动
  threeD: true,    // WebGL 立体光照 / 顶点隆起 / 视差
  micro: true,     // 灵动小动作：微表情形变 + 原子动作链 + 粒子
  aware: true,     // 全局鼠标感知：视线跟随 / 主动搭话
  tech: true,      // 科技流光 / 昼夜色温 / 全息入场
  ringOnDoubleClick: true, petSizeUnlimited: false  // 隐藏：连点尺寸滑块 10 次解锁；无上限尺寸
};
// 盘上没存过时用它判勾选；缺了它，`!== false` 会把「默认关」的开关显示成已勾选
const DEFAULT_SETTINGS = { ...settings };
// v31：记录 win.setIgnoreMouseEvents 的真实调用值，门禁拿它证明穿透链路真的走到了窗口 API，
// 而不是只抄了一遍 settings 里的布尔值。
let lastIgnoreMouseEvents = false;

const STATE_LABEL = {
  idle: "待机", walk: "溜达中", drag: "被拎起来", drop: "落地回弹",
  sleep: "打盹", greet: "打招呼", interact: "回应你",
  crouch: "蓄力", cheer: "欢呼", land: "着陆",
  look_left: "看向左边", look_right: "看向右边",
  rise: "上浮", sink: "下沉", dash: "冲刺"
};

// ---------- 持久化 ----------
// pet-state.json 读写原语已迁到 state.js；日志在 gateLog 定义后注入。

function pushSettings() {   // 设置单一真源：所有开关都经这里下发
  if (!win || win.isDestroyed()) return;
  win.webContents.send("settings:changed", settings);
  // 节奏档位在 settings 里（不在 pack 配置里）：每次推设置都补一遍，否则重载/换包后回到 normal
  win.webContents.send("pet:cmd", { type: "tempo", preset: settings.tempoPreset || "normal" });
}


// ---------- 门禁记录 ----------（gateLog/gateStamp/evidenceDir 在 gate-log.js）

// v2 微内核：插件代码在 QuickJS-WASM 沙箱中执行，只拿到宿主中介 API。
const kernel = new Kernel({ log: (m) => gateLog(`[kernel] ${m}`) });
// 任务事件走内核总线：内置/助理侧与插件共用同一套事件，不另起通道。
wireTaskEvents(kernel.events, { gateLog, ackTask });
const PLUGIN_POLICY = { userCodeEnabled: true, sandbox: "quickjs-wasm", maxEnabled: 16 };
void kernel.plugins.activate({
  id: "weather-visual",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["weather.visual"],
  permissions: ["weather.visual"],
  setup: (ctx) => {
    const sub = ctx.kernel.capabilities.register("weather.visual", {
      id: "weather-visual",
      apply: (weather) => publishWeather(weather),
      state: () => lastWeatherFxState,
    });
    ctx.onDispose(() => sub.dispose());
  },
});

setStateLogger(gateLog);

// 遥测总线：只做边界（schema/限流/脱敏）与快照；采集策略在 plugins/builtin/telemetry。
const telemetryBus = createBus({
  dir: path.join(app.getPath("userData"), "telemetry"),
  homes: [os.homedir(), app.getPath("userData")],
  publish: (topic, payload) => (pluginManager ? pluginManager.broadcast(topic, payload) : 0),
});
function telemetrySnapshot() { return telemetryBus.snapshot(); }
function telemetryEmit(domain, type, payload) { return telemetryBus.emitEvent(domain, type, payload); }
function telemetryMetric(payload) { return telemetryBus.emitMetric(payload); }
let finishApi = null;
function finishDeps() {
  return {
    flushState, releaseGuard, fs, gateLog, emitEvent: telemetryEmit,
    get panelWin() { return panelWin; },
    get win() { return win; },
    get GATE_USER_DATA() { return GATE_USER_DATA; },
    set GATE_USER_DATA(v) { GATE_USER_DATA = v; },
    get pluginManager() { return pluginManager; },
    get packHost() { return packHost; },
  };
}
function finishGate(...a) { return finishApi.finishGate(...a); }
let monitorApi = null;
function monitorDeps() {
  return {
    collectStats, gateLog, monCfg, screen, getCfg,
    get lastStats() { return lastStats; },
    set lastStats(v) { lastStats = v; },
    get win() { return win; },
    get lastPointer() { return lastPointer; },
    set lastPointer(v) { lastPointer = v; },
    get settings() { return settings; },
    get monitorTimer() { return monitorTimer; },
    set monitorTimer(v) { monitorTimer = v; },
    get pointerTimer() { return pointerTimer; },
    set pointerTimer(v) { pointerTimer = v; },
    get assistant() { return assistant; },
    get sysInfoItem() { return sysInfoItem; },
    get tray() { return tray; },
    get trayMenu() { return trayMenu; },
    get monitorLogged() { return monitorLogged; },
    set monitorLogged(v) { monitorLogged = v; },
  };
}
function startMonitor(...a) { return monitorApi.startMonitor(...a); }
function startPointerWatch(...a) { return monitorApi.startPointerWatch(...a); }
let uiApi = null;
function uiDeps() {
  return {
    screen, gateLog, wait, path, evidenceDir, fs, platform, BASE_SIZE,
    loadState, BrowserWindow, isGateRun, saveCapture, saveState, rememberPetExtent,
    clampNum, hostWindow, rebuildTray,
    forceBubbleCollapse: (reason) => petWindow.forceCollapse(reason),
    getPetRect: () => petWindow.petRect(), isBubbleBandMutating: () => petWindow.isMutating(),
    get win() { return win; },
    set win(v) { win = v; },
    get lastIgnoreMouseEvents() { return lastIgnoreMouseEvents; },
    set lastIgnoreMouseEvents(v) { lastIgnoreMouseEvents = v; },
    get settings() { return settings; },
  };
}
function createWindow(...a) { return uiApi.createWindow(...a); }
function watchRenderer(...a) { return uiApi.watchRenderer(...a); }
function resizePet(...a) { return uiApi.resizePet(...a); }

function saveCapture(outPath) {
  return capture.saveCapture(win, outPath, { evidenceDir, log: gateLog });
}let panelApi = null;
function panelDeps() {
  return {
    app, path, gateLog, BrowserWindow, platform, screen, watchRenderer, pushToPanel, chatBeat, closeRingFromHost,
    forceBubbleCollapse: (reason) => petWindow.forceCollapse(reason), getPetRect: () => petWindow.petRect(),
    userData: app.getPath("userData"),
    get panelWin() { return panelWin; },
    set panelWin(v) { panelWin = v; },
    get lastBrief() { return lastBrief; },
    get lastCard() { return lastCard; },
    get win() { return win; },
    get quitting() { return quitting; },
    get panelReady() { return panelReady; },
    set panelReady(v) { panelReady = v; },
  };
}
function createPanel(...a) { return panelApi.createPanel(...a); }
function showPanel(...a) { return panelApi.showPanel(...a); }
function showPanelIntent(...a) { return panelApi.showPanelIntent(...a); }
function showPluginCenter(...a) { return panelApi.showPluginCenter(...a); }let examplesApi = null;
function examplesDeps() {
  return { path, fs, inspectDirectory };
}
function builtinPluginsRoot(...a) { return examplesApi.builtinPluginsRoot(...a); }
function examplesRoot(...a) { return examplesApi.examplesRoot(...a); }
function listExamples(...a) { return examplesApi.listExamples(...a); }
function findExample(...a) { return examplesApi.findExample(...a); }
let clickApi = null;
function clickDeps() {
  return {
    gateLog,
    get assistant() { return assistant; },
    get win() { return win; },
    get packHost() { return packHost; },
    get pluginManager() { return pluginManager; },
    get lastPetState() { return lastPetState; },
  };
}
function interactionWeather(...a) { return clickApi.interactionWeather(...a); }
function runInteractionClick(...a) { return clickApi.runInteractionClick(...a); }let assistantHostApi = null;
function assistantHostDeps() {
  return {
    gateLog, path, app, fs, shell, showPanel, getCfg, emitEvent: telemetryEmit,
    AssistantService, kernel, settings, runAssistantGate, featureEnabled: catalogRuntime.featureOn,
    get win() { return win; },
    get assistant() { return assistant; },
    set assistant(v) { assistant = v; },
    get chatHost() { return chatHost; },
    get packHost() { return packHost; },
    get pluginManager() { return pluginManager; },
    get panelWin() { return panelWin; },
    get assistantStateItem() { return assistantStateItem; },
    get tray() { return tray; },
    get trayMenu() { return trayMenu; },
    get lastPetState() { return lastPetState; },
    get panelReady() { return panelReady; },
    get lastBrief() { return lastBrief; },
    set lastBrief(v) { lastBrief = v; },
    get lastCard() { return lastCard; },
    set lastCard(v) { lastCard = v; },
  };
}
function pushToPet(...a) { return assistantHostApi.pushToPet(...a); }
function pushToPanel(...a) { return assistantHostApi.pushToPanel(...a); }
function toastUser(...a) { return assistantHostApi.toastUser(...a); }
function ackTask(...a) { return assistantHostApi.ackTask(...a); }
function ackTaskDue(...a) { return assistantHostApi.ackTaskDue(...a); }
function startTaskDueWatch(...a) { return assistantHostApi.startTaskDueWatch(...a); }
function chatBeat(...a) { return assistantHostApi.chatBeat(...a); }
function resetGateState(...a) { return assistantHostApi.resetGateState(...a); }
function augmentBrief(...a) { return assistantHostApi.augmentBrief(...a); }
function startAssistant(...a) { return assistantHostApi.startAssistant(...a); }

// 集成门禁从 main.js 拆出：assistant / scene / tray / plugins / plugin-dev / plugin-settings。
let trayApi = null;

function trayDeps() {
  return {
    app, path, Menu, Tray, nativeImage, screen, shell, dialog, platform,
    gateLog, saveState, flushState, makeTrayIcon, toastUser, pushToPanel,
    showPanel, showPluginCenter, saveCapture, resizePet, pushSettings,
    closeRingFromHost,
    forceBubbleCollapse: (reason) => petWindow.forceCollapse(reason), getPetRect: () => petWindow.petRect(),
    getCfg, releaseGuard, BASE_SIZE, LEAVE_ANIM_MS, DEFAULT_SETTINGS,
    STATE_LABEL, isGateRun, emitEvent: telemetryEmit,
    get win() { return win; },
    get packHost() { return packHost; },
    get assistant() { return assistant; },
    get settings() { return settings; },
    get pluginManager() { return pluginManager; },
    get panelWin() { return panelWin; },
    get lastStats() { return lastStats; },
    get lastPetState() { return lastPetState; },
    get lastBrief() { return lastBrief; },
    get tray() { return tray; },
    set tray(v) { tray = v; },
    get trayMenu() { return trayMenu; },
    set trayMenu(v) { trayMenu = v; },
    get sysInfoItem() { return sysInfoItem; },
    set sysInfoItem(v) { sysInfoItem = v; },
    get petStateItem() { return petStateItem; },
    set petStateItem(v) { petStateItem = v; },
    get assistantStateItem() { return assistantStateItem; },
    set assistantStateItem(v) { assistantStateItem = v; },
    get winHideTimer() { return winHideTimer; },
    set winHideTimer(v) { winHideTimer = v; },
    get winLeaving() { return winLeaving; },
    set winLeaving(v) { winLeaving = v; },
    get quitting() { return quitting; },
    set quitting(v) { quitting = v; },
  };
}

function createTray() { return trayApi.createTray(); }
function rebuildTray() { return trayApi.rebuildTray(); }
function petVisible() { return trayApi.petVisible(); }
function showPetWindow(...a) { return trayApi.showPetWindow(...a); }
function hidePetWindow(...a) { return trayApi.hidePetWindow(...a); }
function togglePetVisible() { return trayApi.togglePetVisible(); }
function recallPet(...a) { return trayApi.recallPet(...a); }
function requestQuit() { return trayApi.requestQuit(); }
function showPetContextMenu(...a) { return trayApi.showPetContextMenu(...a); }
function packSwitchSkinPatch(...a) { return trayApi.packSwitchSkinPatch(...a); }

// ---------- IPC ----------

// pet-window 统一协调 petRect / bandRect；渲染端同步搬窗，避免新姿态画在旧位置。
let ringWindow = null;
let petWindow = null;
function rememberPetExtent(...a) { return petWindow.rememberPetExtent(...a); }
function currentViewportKind() {
  return resolveViewportKind({ settings, env: process.env, argv: process.argv });
}
function closeRingFromHost(onClosed) {
  if (petWindow) petWindow.forceCollapse("ring-host");
  if (!ringWindow) return false;
  return ringWindow.requestClose(win, { onClosed });
}
const sendBootEnter = createBootEnter({ getWin: () => win, isGateRun });
function applyPetPos(...a) { return petWindow.applyPetPos(...a); }
function applyPetFrame(...a) { return petWindow.applyPetFrame(...a); }

const guardApi = createGuardApi({ app, os, path, fs });
weatherApi = createWeatherApi(weatherDeps());
monitorApi = createMonitorApi(monitorDeps());
finishApi = createFinishApi(finishDeps());
examplesApi = createExamplesApi(examplesDeps());
function guardInstance(...a) { return guardApi.guardInstance(...a); }
function releaseGuard(...a) { return guardApi.releaseGuard(...a); }
petWindow = createPetWindow({
  hostWindow, pinOpenFrame, gateLog, saveState, screen, BASE_SIZE,
  getWin: () => win, getRingWindow: () => ringWindow, getViewportKind: currentViewportKind,
  getPetState: () => lastPetState,
});

const gotLock = isGateRun ? true : app.requestSingleInstanceLock();
if (!gotLock || !guardInstance()) {
  gateLog(`[gate] another instance is running, quit (pid=${process.pid})`);
  app.quit();
} else {
  app.whenReady().then(async () => {
    catalogRuntime.init({ userData: app.getPath("userData"), fs, path });
    // 恢复上次的设置（置顶/穿透/安静/系统联动），让 config.json 的 persist.settings 名副其实
    const saved0 = loadState();
    const savedSettings = saved0.settings;
    if (savedSettings && typeof savedSettings === "object") {
      settings = { ...settings, ...savedSettings };
    }
    // rev2 迁移：CPU/内存/磁盘 状态条改成「默认不显示」。
    // 老逻辑 pToggle 用 `!== false` 判勾选，默认关的键会显示成勾选，
    // 于是它看起来像本来就该开着。这里一次性关掉，之后完全按用户选择。
    if (Number(saved0.rev || 1) < 2) {
      settings.hud = false;
      saveState({ settings, rev: 2 });
      gateLog("[gate] migrate rev2: hud=off (状态条默认不显示)");
    }
    try {
      const gateEnvFixture = argValue("--gate-env-fixture=");
      let envRoots;
      if (isGate("env")) {
        // env 门禁只加载夹具，避免未来生产 env 遮蔽/污染门禁。
        envRoots = gateEnvFixture ? [gateEnvFixture] : [];
      } else if (isGate("env-content")) {
        // 内容门禁只加载随包内置的 envs，不碰用户目录
        envRoots = [path.join(__dirname, "..", "envs")];
      } else if (isPermissiveGate) {
        envRoots = [];
      } else {
        const repoRoot = findRepoRoot(__dirname);
        envRoots = [
          path.join(__dirname, "..", "envs"),
          ...(repoRoot ? [path.join(repoRoot, "envs")] : []),
          path.join(app.getPath("userData"), "envs"),
        ];
        if (gateEnvFixture) envRoots.push(gateEnvFixture);
      }
      const routineGate = isGateRun && !isGate("env") && !isGate("env-content") && !isGate("extensions") && !isPermissiveGate;
      const repoRoot = findRepoRoot(__dirname);
      const builtinCandidates = [
        path.join(__dirname, "..", "packs"),
        ...(repoRoot ? [path.join(repoRoot, "packs")] : []),
      ];
      const builtinRoot = builtinCandidates.find((p) =>
        fs.existsSync(path.join(p, "capricorn", "pack.json"))) || builtinCandidates[0];
      // 内容扩展包根：extensions 门禁可用夹具替换内置根（与 env 门禁一致）。
      const gateExtFixture = argValue("--gate-extensions-fixture=");
      const builtinExtCandidates = [
        path.join(__dirname, "..", "extensions"),
        ...(repoRoot ? [path.join(repoRoot, "extensions")] : []),
      ];
      const extensionBuiltinRoot = isGate("extensions")
        ? (gateExtFixture || builtinExtCandidates[0])
        : (builtinExtCandidates.find((p) => fs.existsSync(p)) || builtinExtCandidates[0]);
      packHost = new PackHost({
        getWin: () => win,
        // 普通门禁不得读写真实包状态；pack/env 门禁本身已用临时 userData。
        getState: routineGate ? () => ({}) : currentState,
        patchState: routineGate ? () => {} : saveState,
        log: gateLog,
        toast: (text) => toastUser(text, "warn"),
        getContext: () => {
          const b = assistant && assistant.brief ? assistant.brief() : null;
          return {
            now: new Date(),
            scene: b ? b.scene : null,
            weather: b && b.weather ? [b.weather.rain ? "rain" : "clear"] : [],
            hour: new Date().getHours(), chatPhase: assistantHostApi && assistantHostApi.currentChatBeat ? (assistantHostApi.currentChatBeat() || "idle") : "idle",
          };
        },
        onConfig: (config, info) => {
          setCfg(config);
          // 情境可覆盖 aware.sampleMs / systemMonitor.intervalMs，采样器按新配置重建
          if (pointerTimer) startPointerWatch();
          if (monitorTimer) startMonitor();
          if (win && !win.isDestroyed()) {
            win.webContents.send("config:patch", { config, info });
          }
        },
        onChanged: (info) => {
          if (tray) rebuildTray();
          if (win && !win.isDestroyed()) win.webContents.send("pack:changed", info);
        },
        ...storyWiring({ app, path, getPanelWin: () => panelWin }),
        builtinRoot,
        userRoot: path.join(app.getPath("userData"), "packs"),
        extensionRoots: {
          builtin: extensionBuiltinRoot,
          user: path.join(app.getPath("userData"), "extensions"),
        },
        extensionStoreFile: path.join(app.getPath("userData"), "extensions", "store.json"),
        envRoots,
        fallbackSvg: path.join(__dirname, "..", "assets", "fallback", "pet.svg"),
      });
      await packHost.init();
      if (routineGate) packHost.forceCapricornBaseline();
      setCfg(packHost.config);
    } catch (e) {
      gateLog(`[pack] init FAIL ${e.message}`);
      packHost = null;
    }
    platform.hideDock(); // macOS 不占 Dock，常驻菜单栏
    gateLog(`[gate] app starting ${app.getVersion()}`);
    bubbleActions = createBubbleActions({ log: gateLog });
    // B0.1：assistant / packHost / agentHost 都晚于这里创建 → 一律 getter 延迟取（不提前解引用）。
    bodyPercept = createBodyPercept({
      getDrive: () => (agentHost ? agentHost.petDrive : null), getAssistant: () => assistant, getPackHost: () => packHost,
      getMemory: () => (catalogRuntime.featureOn("pet.memory") && assistant ? assistant.memory : null), getSettings: () => settings, getPluginManager: () => pluginManager,
      log: gateLog,
    });
    bodySurface = createBodySurface({
      getActions: () => (packHost && packHost.config && Array.isArray(packHost.config.actions) ? packHost.config.actions : (packHost && typeof packHost.actions === "function" ? packHost.actions() : [])),
      getExtensions: () => (packHost && typeof packHost.extensionList === "function" ? packHost.extensionList() : []), getStories: () => (packHost && typeof packHost.storyLibrary === "function" ? packHost.storyLibrary() : []),
      featureOn: (id) => catalogRuntime.featureOn(id), syncContributions: () => { if (contributionWiring) contributionWiring.sync({ ifChanged: true }); },
    });
    bodyActuator = createBodyActuator({
      getPackHost: () => packHost, guide: { getCapability: (id) => bodySurface.getCapability(id), showPanelIntent, pushToPanel, sample: (id) => id === "pet.pack.add" ? (packHost ? packHost.listPacks().length : 0) : (petWindow.petRect() || { width: 128 }).width },
      findAction: (id) => (packHost && typeof packHost.findAction === "function" ? packHost.findAction(id) : null),
      sendAction: (cmd) => { if (!win || win.isDestroyed()) return false; win.webContents.send("pet:cmd", cmd); return true; },
      log: gateLog,
    });
    registerIpc({
      ipcMain, app, path, fs, screen, dialog, shell, clipboard,
      hostWindow, gateLog, saveState, loadState, currentState, validPackId, findExample,
      listExamples, CAPABILITY_CATALOG, telemetryPayload, STATE_LABEL,
      resizePet, applyPetPos, applyPetFrame, currentViewportKind, saveCapture,
      toastUser, augmentBrief, ackTask, ackTaskDue, pushToPanel, showPetContextMenu,
      runInteractionClick, packSwitchSkinPatch, scaffoldPlugin, packPlugin,
      platform, pushSettings, rebuildTray, closeRingFromHost, showPanel, sendBootEnter,
      petWindow, bubbleActions, panelIntentReady: () => panelApi && panelApi.ready(),
      get ringWindow() { return ringWindow; },
      get win() { return win; },
      get tray() { return tray; },
      get trayMenu() { return trayMenu; },
      get petStateItem() { return petStateItem; },
      get pluginManager() { return pluginManager; },
      get agentHost() { return agentHost; },
      get aiHost() { return aiHost; }, get chatHost() { return chatHost; }, get voice() { return voice; }, get quickAsk() { return quickAsk; }, chatBeat, bodyPercept, bodyActuator,
      get packHost() { return packHost; },
      get assistant() { return assistant; },
      get panelWin() { return panelWin; },
      get settings() { return settings; },
      get lastBrief() { return lastBrief; },
      get lastCard() { return lastCard; },
      get lastWeatherFxState() { return lastWeatherFxState; },
      get lastPetState() { return lastPetState; },
      set lastPetState(v) { lastPetState = v; },
      get lastIgnoreMouseEvents() { return lastIgnoreMouseEvents; },
      set lastIgnoreMouseEvents(v) { lastIgnoreMouseEvents = v; },
      get lastPetExtent() { return petWindow.lastPetExtent; },
      get panelReady() { return panelReady; },
      set panelReady(v) { panelReady = v; },
      get cfg() { return cfg; },
      telemetryMetric, telemetryEmit, telemetrySnapshot,
  });
    uiApi = createUiApi(uiDeps());
    panelApi = createPanelApi(panelDeps());
    assistantHostApi = createAssistantHostApi(assistantHostDeps());
    clickApi = createClickApi(clickDeps());
    trayApi = createTrayApi(trayDeps());
    createWindow();
    ringWindow = createRingWindow({
      getWin: () => win,
      getWorkArea: (base) => {
        const pet = base || petWindow.petRect();
        const pt = pet ? { x: pet.x + (pet.width || 0) / 2, y: pet.y + (pet.height || 0) / 2 } : { x: 0, y: 0 };
        return screen.getDisplayNearestPoint(pt).workArea;
      },
      getViewportKind: currentViewportKind,
      getClickThrough: () => !!settings.clickThrough,
      applyIgnore: (on) => {
        if (!win || win.isDestroyed()) return !!on;
        lastIgnoreMouseEvents = hostWindow.applyIgnoreMouse(win, on);
        return lastIgnoreMouseEvents;
      },
    });
    createTray();
    createPanel();          // 隐藏待命，收到卡片再显示
    // 迁移：旧版 settings.weatherFx=false 的用户，首次启动时把「关」种进内置插件存储。
    migrateLegacyWeatherFx({ userData: app.getPath("userData"), settings });
    // AI 驱动：插件沙箱只发意图，宿主负责校验/限流/跟随节奏/感知快照。
    agentHost = createAgentHost({
      app, screen, log: gateLog, emit: telemetryEmit, getWin: () => win, getPetRect: () => petWindow.petRect(), getState: () => lastPetState, getContext: () => petContext(assistant, packHost, catalogRuntime.featureOn),
      say: (text, tone, opts) => toastUser(text, tone, opts),
      interact: (kind) => runInteractionClick(kind === "click" ? undefined : kind),
      getBody: () => bodyPercept,
    });
    ({ aiHost, voice, quickAsk, chatHost } = createChatSession({
      // 门禁绝不碰系统钥匙串：safeStorage 在 macOS 上也可能触发授权窗口；
      // 门禁只需要 hasKey/hint 的行为，Key 允许只存在本次进程内存。
      userData: app.getPath("userData"), log: gateLog, emit: telemetryEmit,
      safeStorage: isGateRun ? null : safeStorage,
      keychain: isGateRun ? null : createMacKeychain(),
      petControl: agentHost.petControl, chatBeat, bodyPercept, BrowserWindow, path, screen, globalShortcut,
      isQuitting: () => quitting, showPanel, showPanelIntent, bubbleActions, openExternal: (u) => shell.openExternal(u), getAssistant: () => assistant, pushPanel: pushToPanel, pushPet: (ch, p) => pushToPet(ch, p),
      panelVisible: () => !!(panelWin && !panelWin.isDestroyed() && panelWin.isVisible()),
      broadcast: (t, p) => (pluginManager ? pluginManager.broadcast(t, p) : 0), observeChat: (text) => { if (catalogRuntime.featureOn("pet.memory") && assistant && assistant.memory) assistant.memory.observeChat(text); },
      getMemory: () => (catalogRuntime.featureOn("pet.memory") && assistant ? assistant.memory : null),
      getWorklog: () => (assistant ? assistant.worklog : null), isAiEnabled: () => !!(pluginManager && pluginManager.list().some((p) => p && p.id === "ai-companion" && p.enabled === true)), bodySurface, bodyActuator, applyPetSetting: (key, value) => { const r = require("./hostkit/pet-settings.js").applyPetSetting({ settings, win, platform, saveState, pushSettings }, key, value); if (r && r.ok) rebuildTray(); return r; }, getPluginManager: () => pluginManager,
    }));
    pluginManager = new PluginManager({
      root: path.join(app.getPath("userData"), "plugins"),
      petControl: agentHost.petControl, ai: aiHost, uiPush: (msg) => chatHost.push(msg), voice,
      // 普通门禁不扫描用户真实收件箱；只有开发门禁需要验证自动加载。
      devInbox: !isGateRun || isGate("plugin-dev"),
      log: (m) => gateLog(m),
      bubble: (text, opts) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send("assistant:toast", { text, tone: opts && opts.tone ? opts.tone : "calm" });
        }
      },
      toast: (text, tone) => toastUser(text, tone || "warn"),
      getWeather: () => weatherSnapshot(),
      setWeatherFx: (kind, intensity) => applyWeatherOverlay(kind, intensity),
      telemetrySink: (record, opts2) => telemetryBus.sink.record(record, opts2),
      emitEvent: telemetryEmit,
      capabilityStore: catalogRuntime.getStore(),
      builtinRoot: builtinPluginsRoot(),
      onTaskEvent: (topic, payload) => {
        kernel.events.emit(topic, payload);
        pushToPanel("plugins:changed", { at: Date.now() });
      },
      rebuildTray: () => { rebuildTray(); pushToPanel("plugins:changed", { at: Date.now() }); },
      onLifecycle: (id) => { if (contributionWiring) contributionWiring.onLifecycle(id); },
    });
    await pluginManager.init(); contributionWiring = createContributionLifecycle({ getChatHost: () => chatHost, log: gateLog }); contributionWiring.attach(pluginManager, bodySurface.registry);
    telemetryBus.start(); telemetryEmit("lifecycle", "app.lifecycle", { phase: "ready" });

    // Agent 通道：本机 socket → 行为动作。授权文件默认全拒绝，CLI 连上也会被挡。
    await agentHost.start();
    startTaskDueWatch();
    // 开发模式入口：面板「加载开发插件…」；高级用法是启动参数 --plugin-dev=<dir>。
    const devDir = argValue("--plugin-dev=") || argValue("--gate-plugin-dev=");
    if (devDir) {
      const r = await pluginManager.loadDev(devDir);
      if (!r.ok) gateLog(`[plugin] dev load FAIL ${r.error}`);
    }
    // 面板可能先于插件管理器加载完成；补一次列表刷新。
    pushToPanel("plugins:changed", { at: Date.now() });
    rebuildTray();
    startMonitor();
    startPointerWatch();
    startAssistant();
    // 助理就绪后立刻按真实 scene/weather 解析一次情境，别等首个 1s tick。
    // env 门禁启动阶段用中性上下文，避免真实 scene 命中夹具并 session 停用。
    if (packHost && isGate("env")) {
      packHost.setGateContext({ now: new Date("2026-01-01T00:00:00"), scene: "rest", weather: [] });
    }
    // 内容门禁的基线是白天（12:00），避免真实时间的深夜/天气在门禁开始前先激活环境
    if (packHost && isGate("env-content")) {
      packHost.setGateContext({ now: new Date("2030-01-01T12:00:00"), scene: "rest", weather: [] });
    }
    if (packHost) void packHost.tick();
    if (packHost) packHost.start();
    // GPU / utility 进程挂掉不会让主进程退出，但会让画面卡住或闪白。记下来，别再靠猜。
    app.on("child-process-gone", (_e, d) =>
      gateLog(`[gate] child-process-gone type=${d.type} reason=${d.reason} exitCode=${d.exitCode}`));
    if (gateSuite) gateSuite.registerGates(process.argv, (flag, message) => {
      gateLog(`[gate] ${flag} crash ${message}`);
      app.exit(1);
    });
    // 回归自动化：--gate-exit 让门禁进程跑完自己的断言后自动退出。
    if (gateSuite && process.argv.includes("--gate-exit")) {
      const ms = gateSuite.autoExitBudget(process.argv);
      setTimeout(() => { gateLog(`[gate] AUTO-EXIT after ${ms}ms`); app.quit(); }, ms);
    }
    // 逃生口：菜单栏图标被系统挤掉、又开了鼠标穿透时，仍能用快捷键退出
    try {
      const ok = globalShortcut.register("Alt+Command+Q", () => {
        gateLog("[gate] quit via global shortcut");
        app.quit();
      });
      gateLog(`[gate] quit shortcut Alt+Cmd+Q registered=${ok}`); quickAsk.register();
    } catch (e) { gateLog(`[gate] quit shortcut FAIL ${e.message}`); }

    // 面板获得焦点时 ⌘Q 也能退出（LSUIElement 应用没有默认应用菜单）
    try {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        {
          label: "小羯",
          submenu: [
            { label: "打开助理面板", accelerator: "Command+Shift+A", click: () => showPanel() },
            { type: "separator" },
            { label: "退出小羯", accelerator: "Command+Q", click: () => app.quit() }
          ]
        },
        // 面板是 LSUIElement 应用；没有 Edit role 时 ⌘C/⌘V/⌘A 在输入框里不可靠。
        { role: "editMenu" }
      ]));
    } catch { /* 菜单失败不影响主流程 */ }
  });

  app.on("will-quit", () => {
    gateLog("[gate] QUIT will-quit");
    releaseGuard();
    try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
    if (GATE_USER_DATA) {
      try { fs.rmSync(GATE_USER_DATA, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });
  // SIGTERM 默认不会触发 Electron 优雅退出，会留下实例锁和半截助理状态。
  // 信号里先同步落盘再 app.exit(0)：app.quit() 走完整 teardown 会拖过 3 秒被判超时强杀。
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(sig, () => {
      gateLog(`[gate] quit via ${sig}`);
      flushState();              // v31：注释一直写「先同步落盘」，原来其实没落盘
      try { if (assistant) assistant.stop(); } catch { /* ignore */ }
      // 先撤窗再退：直接 app.exit(0) 会让透明置顶窗口的画面残留在 WindowServer 合成层里，
      // 用户看到的就是「桌面上卡着一只不会动的僵尸小羯」，很像崩溃。
      try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* ignore */ }
      try { if (panelWin && !panelWin.isDestroyed()) panelWin.destroy(); } catch { /* ignore */ }
      releaseGuard();
      // 统一收尾（停 pack 轮询 + 落盘 + 清临时 userData）；旧门禁的 app.exit 保持原样。
      finishGate(0);
    });
  }
  app.on("before-quit", () => {
    closeRingFromHost();
    gateLog("[gate] QUIT before-quit");
    telemetryEmit("lifecycle", "app.lifecycle", { phase: "quit" });
    flushState();                // v31：--gate-exit / ⌘Q / 系统退出都经过这里，统一兜底
    if (agentHost) agentHost.dispose(); if (voice) voice.stop();
    if (packHost) packHost.stop();
    quitting = true;
    if (assistant) assistant.stop();
  });
  app.on("window-all-closed", () => {
    // 桌宠常驻：关窗不退出，从托盘退出
  });
}
