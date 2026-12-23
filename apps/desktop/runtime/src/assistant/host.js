// assistant/host.js — 助理宿主胶水：推送、气泡、任务到期（从 main.js 迁出，行为不变）。
"use strict";
const rulesMod = require("./rules.js");
const { coreRef } = require("../pack-load/constants");
const notifyMod = require("../hostkit/notify.js");

// 对话进行中（听/想）不抢戏：任务到期留到 reply/closed 再提醒。
function isChatBusy(beat) {
  return beat === "sent" || beat === "listening" || beat === "thinking";
}

// 停机期间到期的任务不集中补发；只有 bootAt 前 60s 内的算 misfire，仍提醒一次。
function splitDueByBoot(due, bootAt, graceMs = 60 * 1000) {
  const fresh = [], stale = [];
  for (const t of due) (t.dueAt >= bootAt - graceMs ? fresh : stale).push(t);
  return { fresh, stale };
}

function shouldHoldDue({ quiet, chatBeat } = {}) {
  return !!quiet || isChatBusy(chatBeat);
}

function createAssistantHostApi(deps) {
  const {
    gateLog, path, app, fs, shell, showPanel, getCfg, emitEvent,
    AssistantService, kernel, settings, runAssistantGate,
  } = deps;
  let chatState = null;
  let lastIdentityName = null;

  function forwardAutomation(event) {
    try {
      const bot = deps.chatHost && deps.chatHost.bot;
      if (bot && bot.automation && typeof bot.automation.emitEvent === "function") bot.automation.emitEvent(event);
    } catch { /* 自动化触发失败不影响助理主流程 */ }
  }



function pushToPet(channel, payload) {
  if (deps.win && !deps.win.isDestroyed()) deps.win.webContents.send(channel, payload);
}
function pushToPanel(channel, payload) {
  if (deps.panelWin && !deps.panelWin.isDestroyed() && deps.panelReady) deps.panelWin.webContents.send(channel, payload);
}
function toastUser(text, tone = "warn", opts = {}) {
  if (deps.win && !deps.win.isDestroyed()) {
    deps.win.webContents.send("assistant:toast", {
      text,
      tone,
      kind: opts.kind || "notice",
      panel: !!opts.panel,
      ...(opts.holdMs ? { holdMs: opts.holdMs } : {}),
      ...(opts.token ? { token: opts.token } : {}),
    });
  }
  // 遥测只记「发生过 + 长度」，绝不落用户可见文本。
  if (deps.emitEvent) deps.emitEvent("assistant", "assistant.notify", { kind: "toast", len: String(text || "").length });
}

// 任务完成的统一反馈：完成有动作，失败只给一句轻的，不惩罚。
function ackTask(status, title) {
  const name = String(title || "").slice(0, 40);
  if (status === "done") {
    if (deps.win && !deps.win.isDestroyed()) {
      // 完成反馈是卡片动作的伴随表现，不是宠物动作：只 greet，不再叠加一条 ActionResult/情绪效果。
      deps.win.webContents.send("pet:cmd", { type: "state", state: "greet", freeze: true, holdMs: 1600, source: "assistant" });
    }
    toastUser(name ? `好，又清掉一件：${name}` : "好，又清掉一件", "calm");
  } else {
    toastUser("先放一放也行", "calm");
  }
}

// 对话节拍 → 宠物窗口。复用 pet:cmd，不新增 IPC 通道。
function chatBeat(beat, extra) {
  if (!beat) return;
  chatState = beat;
  pushToPet("pet:cmd", { type: "chatBeat", beat, ...(extra || {}) });
}

// 插件任务到期提醒：任何插件建的任务都走这一条，不区分来源。
const DUE_INTERVAL_MS = 5000;
const DUE_RETRY_MS = 15000;
const DUE_ACK_TTL_MS = 60000;
let taskDueTimer = null;
let dueBootAt = 0;
let dueLastSendAt = 0;
let dueSeq = 0;
const dueAcks = new Map();
function startTaskDueWatch() {
  if (taskDueTimer) return;
  dueBootAt = Date.now();
  taskDueTimer = setInterval(() => {
    if (!deps.pluginManager) return;
    const now = Date.now();
    if (shouldHoldDue({ quiet: !!(deps.settings && deps.settings.quiet), chatBeat: chatState })) return;
    for (const [token, rec] of dueAcks) if (now - rec.at > DUE_ACK_TTL_MS) dueAcks.delete(token);
    const due = deps.pluginManager.dueTasks(now);
    if (!due.length) return;
    const { fresh, stale } = splitDueByBoot(due, dueBootAt);
    // 停机期间到期的任务不补发，直接记为已处理，避免每次启动集中轰炸。
    if (stale.length) deps.pluginManager.markNotified(stale.map((t) => t.id), now);
    if (!fresh.length || now - dueLastSendAt < DUE_RETRY_MS) return;
    dueLastSendAt = now;
    const token = `due-${now.toString(36)}-${(++dueSeq).toString(36)}`;
    dueAcks.set(token, { ids: fresh.map((t) => t.id), at: now });
    forwardAutomation({ kind: "task_due", at: now,
      id: "task_due:" + fresh.map((t) => String(t.id || "")).sort().join(","),
      label: String(fresh[0].title || "任务到期").slice(0, 120) });
    const first = String(fresh[0].title || "").slice(0, 40);
    const text = fresh.length > 1 ? `该做：${first} 等 ${fresh.length} 件` : `该做：${first}`;
    toastUser(text, "curious", { token });
  }, DUE_INTERVAL_MS);
  if (taskDueTimer.unref) taskDueTimer.unref();
}

/** 渲染器确认气泡真的显示后回执；只有回执过的任务才写 notifiedAt。 */
function ackTaskDue(token) {
  const rec = dueAcks.get(String(token || ""));
  if (!rec) return false;
  dueAcks.delete(String(token));
  if (!deps.pluginManager) return false;
  deps.pluginManager.markNotified(rec.ids, Date.now());
  return true;
}

// 门禁用固定天气样本，保证验收不受外网波动影响
const MOCK_WEATHER = {
  current: { temperature_2m: 26.8, relative_humidity_2m: 78, weather_code: 61, wind_speed_10m: 14.2, is_day: 1 },
  daily: { precipitation_probability_max: [76], temperature_2m_max: [29], temperature_2m_min: [23] }
};

// 门禁专用目录 + 每轮重置：否则上一次门禁留下的「手动场景覆盖 / 已弹卡片」
// 会跨轮污染结果（曾导致 quiet-hold 被误判成 shown=true）。只写我们自己的状态文件。
function resetGateState(dir) {
  const a = path.join(dir, "assistant");
  fs.mkdirSync(a, { recursive: true });
  const files = {
    "scene.json": {},
    "emotion.json": { valence: 0.06, arousal: 0.34, confidence: 0.2, observations: 0, updatedAt: 0, source: "baseline" },
    "fired.json": {}, "cards.json": [], "manual.json": {},
    "weather.json": null, "settings.json": {},
    "notes.json": { version: 1, notes: [] },
    "emotion-history.json": [], "scene-history.json": [], "action-history.json": []
  };
  for (const [name, value] of Object.entries(files)) {
    fs.writeFileSync(path.join(a, name), JSON.stringify(value), "utf8");
  }
}

function augmentBrief(raw) {
  const cfgNow = getCfg();
  const info = deps.packHost && deps.packHost.info ? deps.packHost.info() : null;
  return {
    ...raw,
    bubblePaused: !!(cfgNow && cfgNow.bubble && cfgNow.bubble.enabled === false),
    activeEnvs: info ? (info.activeEnvIds || []) : [],
  };
}

function startAssistant() {
  const gate = process.argv.includes("--gate-assistant") ||
    process.argv.includes("--gate-scene") ||
    process.argv.includes("--gate-interactions") ||
    process.argv.includes("--gate-plugins") ||
    process.argv.includes("--gate-loop");
  const dirName = process.argv.includes("--gate-scene") ? "gate-scene" : "gate-assistant";
  const dataDir = gate ? path.join(app.getPath("userData"), dirName) : app.getPath("userData");
  if (gate) resetGateState(dataDir);
  deps.assistant = new AssistantService({
    userDataDir: dataDir,
    featureEnabled: deps.featureEnabled,
    ctx: {
      log: (s) => gateLog(s),
      selfApp: [app.getName(), "小羯桌宠", "Electron", "capricorn-pet"],
      open: (u) => shell.openExternal(u),
      openPath: (p) => shell.openPath(p),
      openPanel: () => showPanel(),
      // 聊天里抽到「我叫/我是 X」时，若用户还没手动设过称呼，就把它写进 identity：
      // 这样气泡、AI 提示词和记忆摘要用的是同一个称呼，不再各说各的。
      onMemoryName: (name) => {
        try {
          const ph = deps.packHost;
          if (!ph || typeof ph.setIdentity !== "function") return;
          const identity = typeof ph.identity === "function" ? (ph.identity() || {}) : {};
          if (!identity.address) ph.setIdentity({ address: name });
        } catch (e) { gateLog(`[memory] 称呼联动失败：${e.message}`); }
      },
      // 随手记：宿主只广播原文，存不存、怎么提醒由订阅的插件决定。
      note: (text) => (deps.pluginManager
        ? deps.pluginManager.broadcast("plugin.host.note", { text, at: Date.now() })
        : 0),
      // M3：Thread 跟进要避开对话节拍（sent/listening/thinking）。
      chatBusy: () => isChatBusy(chatState)
    },
    fetchImpl: gate ? (async () => MOCK_WEATHER) : null
  });
  // 用户自定义提醒规则：与默认规则在 evaluate 里合并；改动后立刻生效（下一 tick）。
  deps.assistant.rules = rulesMod.createRules({ userDataDir: dataDir, log: (m) => gateLog(m) });
  deps.assistant.userRules = deps.assistant.rules.list();
  // 没被 mock 覆盖的门禁也不能打真实网络：否则断网/外网波动会把真实天气意图塞进
  // 正在断言的 lastIntent，门禁从「确定性」退化成「看今天天气」。
  const isAnyGate = process.argv.some((a) => a.startsWith("--gate"));
  const isSettingsGate = process.argv.includes("--gate-settings");
  if (isAnyGate && !gate && !isSettingsGate) deps.assistant.settings.weather = false;

  let lastScene = null;
  let lastWeatherKind = null;
  deps.assistant.on("brief", (raw) => {
    // 面板要能解释「为什么小羯不说话」：情境可能把闲聊气泡关了。
    const b = augmentBrief(raw);
    deps.lastBrief = b;
    if (b && b.scene !== lastScene) {
      if (deps.emitEvent) deps.emitEvent("assistant", "assistant.scene", {
        from: String(lastScene || "-").slice(0, 20),
        to: String(b.scene || "-").slice(0, 20),
        reason: String(b.sceneReason || "unknown").slice(0, 30),
      });
      lastScene = b.scene;
    }
    const weatherVisual = kernel.capabilities.get("weather.visual");
    if (weatherVisual && typeof weatherVisual.apply === "function") weatherVisual.apply(b.weather);
    pushToPet("assistant:brief", b);
    pushToPanel("assistant:brief", b);
    // 记忆能力关掉后：不向记忆同步称呼、不做每日问候（页面也隐藏）。
    const memoryOn = typeof deps.featureEnabled === "function" ? deps.featureEnabled("pet.memory") : true;
    // 设置里的「它怎么叫我」是权威称呼：变了就同步进记忆，先于每日问候生效。
    if (memoryOn && deps.assistant.memory && deps.packHost && typeof deps.packHost.identity === "function") {
      const addr = (deps.packHost.identity() || {}).address || "";
      // 设置优先：既处理「设置刚变」，也处理「聊天抽取把记忆名字改成了别的」。
      if (addr && (addr !== lastIdentityName || deps.assistant.memory.name() !== addr)) {
        lastIdentityName = addr;
        deps.assistant.memory.seedName(addr, true);
      }
    }
    // 每日首次：用记忆里的称呼/最近话题说一句；一天只说一次，没有记忆不硬凑。
    const memory = memoryOn ? deps.assistant.memory : null;
    if (memory && memory.shouldGreet()) {
      const att = typeof memory.attention === "function" ? memory.attention() : null;
      const quietUntil = Number(att && att.quietUntil) || 0;
      if (quietUntil > Date.now()) {
        // 临时免打扰期间不问候；今天这一声就算被压住（不补弹），到点后也不会迟到地冒出来。
        memory.markGreeted();
      } else {
        const hello = memory.greeting();
        if (hello) pushToPet("assistant:toast", { text: hello, tone: "calm", kind: "greet", holdMs: 3200 });
        memory.markGreeted();
      }
    }
    // 真实天气 → 一个行为意图，而不是只画粒子；只在天气类别变化时发一次。
    // 天气关掉或只是离线缓存（stale）时不许假装「真实天气」，否则会把旧缓存当现状驱动行为。
    const w = b.weather;
    const weatherOn = !deps.assistant || deps.assistant.settings.weather !== false;
    // 单一真源在 pet-spec 的 weatherKey（雪>雷暴>雨>风>晴，stale 视为无天气）
    const weatherKind = (!weatherOn || !w) ? "clear" : coreRef.value.weatherKey(w);
    if (weatherKind !== lastWeatherKind) {
      const hadWeather = lastWeatherKind !== null;
      lastWeatherKind = weatherKind;
      if (hadWeather && weatherOn) {
        forwardAutomation({ kind: "weather", at: Date.now(), weather: weatherKind,
          id: `weather:${weatherKind}:${Date.now()}`, label: `天气变为${weatherKind}` });
      }
      if (weatherKind !== "clear") {
        pushToPet("pet:cmd", { type: "intent", intent: { source: "weather", kind: "react_weather" } });
      }
    }
    if (deps.assistantStateItem) {
      const w = b.weather ? ` · ${b.weather.summary}` : "";
      deps.assistantStateItem.label = `助理：${b.sceneLabel} / ${b.emotion.label}${w}`;
      if (deps.tray && deps.trayMenu) deps.tray.setContextMenu(deps.trayMenu);
    }
  });
  deps.assistant.on("card", (c) => {
    deps.lastCard = c;
    // 卡片只在桌宠头顶冒一句，不再把面板顶上来。
    // 之前每张卡片都 showInactive()，一天能弹几十次，等于强行打断。
    // 规则声明了 pet（起身/应答）时顺手做一个动作：提醒不该只躺在待办里，
    // 宠物得真的「有反应」。动作由渲染器按 canInterrupt / 优先级决定放不放。
    const cardWc = deps.win && !deps.win.isDestroyed() ? deps.win.webContents : null;
    if (c.pet && cardWc && (typeof cardWc.isDestroyed !== "function" || !cardWc.isDestroyed())) {
      cardWc.send("pet:cmd", { type: "action", id: c.pet, source: "assistant", instant: true, force: true });
    }
    pushToPet("assistant:toast", { text: c.title, tone: c.priority === "high" ? "warn" : "curious", kind: "task" });
    // 系统通知：宠物窗口隐藏或没聚焦时才走通知中心；可见且聚焦时头顶气泡已经够了。
    if (notifyMod.shouldNotify({
      kind: c.kind,
      settings: deps.assistant.settings,
      petVisible: !!(deps.win && (typeof deps.win.isDestroyed !== "function" || !deps.win.isDestroyed())
        && typeof deps.win.isVisible === "function" && deps.win.isVisible()),
      petFocused: !!(deps.win && (typeof deps.win.isDestroyed !== "function" || !deps.win.isDestroyed())
        && typeof deps.win.isFocused === "function" && deps.win.isFocused()),
    })) {
      notifyMod.notify({
        title: c.title, body: c.body,
        onClick: () => { try { showPanel(); } catch { /* 面板关不上也不影响通知 */ } },
      }, (m) => gateLog(m));
    }
    pushToPanel("assistant:card", c);          // 面板本来就开着时，内容照样更新
    if (settings.autoPanel) showPanel();       // 想要旧行为的人在托盘里自己勾
  });
  deps.assistant.on("toast", (t) => pushToPet("assistant:toast", t));
  deps.assistant.on("items", (list) => pushToPanel("assistant:items", list));
  deps.assistant.on("scene", (s) => {
    gateLog(`[gate] SCENE -> ${s.scene} (${s.reason})`);
    forwardAutomation({ kind: "scene", at: Date.now(), scene: s.scene,
      id: `scene:${s.scene}:${Date.now()}`, label: String(s.reason || s.scene || "") });
  });
  deps.assistant.on("inbound", (ev) => {
    const src = ev && ev.source;
    if (src !== "mail" && src !== "webhook" && src !== "filedrop") return;
    const item = ev.item || {};
    forwardAutomation({ kind: src === "mail" ? "mail" : "webhook", at: Date.now(),
      id: String(item.fp || item.id || ""), label: String(item.title || src) });
  });
  deps.assistant.start();
  if (process.argv.includes("--gate-assistant")) runAssistantGate();
}

  return { pushToPet, pushToPanel, toastUser, ackTask, ackTaskDue, startTaskDueWatch, resetGateState, augmentBrief, startAssistant, chatBeat, currentChatBeat: () => chatState };
}

module.exports = { createAssistantHostApi, isChatBusy, splitDueByBoot, shouldHoldDue };
