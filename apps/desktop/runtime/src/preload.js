// preload.js — 最小暴露面，contextIsolation 开启。
const { contextBridge, ipcRenderer } = require("electron");

/** @type {import('@xpet/contracts', { with: { 'resolution-mode': 'import' } }).PetApi} */
const petApi = {
  // 门禁与窗口
  rendererReady: (payload) => ipcRenderer.send("renderer-ready", payload),
  rendererError: (payload) => ipcRenderer.send("renderer-error", payload),
  moveBy: (dx, dy) => ipcRenderer.send("window:moveBy", dx, dy),
  // sendSync：先让主进程 setBounds，再继续本帧渲染，避免新姿态画在旧窗口位置。
  setPos: (x, y) => ipcRenderer.sendSync("window:setPos", x, y),
  // framed 实验路径一次性铺窗；默认小窗走 setPos，不经过这里。
  setFrame: (b) => ipcRenderer.sendSync("window:setFrame", b),
  setBubbleBand: (request) => ipcRenderer.sendSync("bubble:band", request),
  reportBubbleState: (report) => ipcRenderer.send("bubble:state", report),
  invokeBubbleAction: (request) => ipcRenderer.invoke("bubble:action", request),
  getMoveBounds: () => ipcRenderer.invoke("window:getMoveBounds"),
  getViewportKind: () => ipcRenderer.invoke("viewport:kind"),
  showWindow: () => ipcRenderer.send("window:show"),
  hideWindow: () => ipcRenderer.send("window:hide"),
  hostLog: (msg) => ipcRenderer.send("host:log", String(msg)),
  onDisplayMetrics: (cb) => ipcRenderer.on("display:metrics-changed", (_e, v) => cb(v)),
  reportFps: (n, seq, micro, aware, pos, extra) => ipcRenderer.send("perf:fps", n, seq, micro, aware, pos, extra),
  reportState: (st) => ipcRenderer.send("pet:state", st),
  // B0.1 身体感知：1Hz + 变化上报（单向 send；不是 pet:state 语义，不进遥测）。
  reportPercept: (payload) => ipcRenderer.send("pet:percept", payload),
  // B0.3 动作即时 ack（只给带 requestId 的 pet:cmd action 用；不是 assistant:action-result 终态账本）。
  reportActionAck: (payload) => ipcRenderer.send("pet:action-result", payload),
  // AI 驱动：主进程下发指令，渲染器回报 arrived / interrupted。
  onPetDrive: (cb) => ipcRenderer.on("pet:drive", (_e, cmd) => cb(cmd)),
  petDriveState: (payload) => ipcRenderer.send("pet:drive-state", payload),
  // Agent 接入：面板查看 socket 状态、勾选授权 scope。
  agentStatus: () => ipcRenderer.invoke("agent:status"),
  agentSetScopes: (scopes) => ipcRenderer.invoke("agent:scopes:set", scopes),
  reportGhost: (payload) => ipcRenderer.send("pet:ghost", payload),
  // 剧情：渲染器是节拍器，进度上报由宿主落盘（<userData>/stories/progress.json）。
  storyProgress: (payload) => ipcRenderer.send("story:progress", payload),
  onStoryState: (cb) => ipcRenderer.on("story:state", (_e, v) => cb(v)),
  // 结构化业务事件（宿主白名单校验）；不含用户原文。
  telemetryEvent: (type, meta) => ipcRenderer.send("telemetry:event", String(type), meta || {}),
  telemetrySnapshot: () => ipcRenderer.invoke("telemetry:snapshot"),
  setSize: (pt) => ipcRenderer.send("window:setSize", pt),
  applyClickThrough: (on) => ipcRenderer.send("click-through:apply", on),
  ringBloom: (payload) => ipcRenderer.invoke("ring:bloom", payload),
  ringHost: (cmd) => ipcRenderer.send("ring:host", cmd),
  // 设置
  // 设置：单一真源。所有开关（含鼠标穿透 / 安静模式）都走 settings:changed，
  // v31 删掉了两条 main 侧从未发送过的死通道（onClickThroughChanged / onQuietChanged）。
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSetting: (key, value) => ipcRenderer.invoke("settings:set", key, value),
  onSettingsChanged: (cb) => ipcRenderer.on("settings:changed", (_e, v) => cb(v)),
  // 系统状态联动（CPU / 内存 / 磁盘）
  onSysStats: (cb) => ipcRenderer.on("sys:stats", (_e, v) => cb(v)),
  // 天气视觉：主进程把助理天气快照映射成 {kind,intensity}，变化时才推送
  onWeatherState: (cb) => ipcRenderer.on("weather:state", (_e, v) => cb(v)),
  // 贴图级热换肤：主进程推 skin:hotswap，渲染器回报结果
  onSkinHotswap: (cb) => ipcRenderer.on("skin:hotswap", (_e, v) => cb(v)),
  rendererHotswap: (payload) => ipcRenderer.send("renderer:hotswap", payload),
  // 全局光标：主进程 20Hz 采样，宠物即使没被指着也能「看见」你
  onGlobalPointer: (cb) => ipcRenderer.on("pointer:global", (_e, v) => cb(v)),
  // 交互与取证。包级点击规则由宿主求值；返回 handled 让渲染器不要再用轮播动作重复响应。
  getOnboarded: () => ipcRenderer.invoke("app:onboarded"),
  markOnboarded: () => ipcRenderer.send("app:onboarded"),
  contextMenu: () => ipcRenderer.send("pet:contextmenu"),
  reportPetClick: (state) => ipcRenderer.invoke("pet:click", state),
  onPetSleep: (cb) => ipcRenderer.on("pet:sleep", () => cb()),
  onPetGreet: (cb) => ipcRenderer.on("pet:greet", () => cb()),
  onPetCmd: (cb) => ipcRenderer.on("pet:cmd", (_e, v) => cb(v)),
  saveCapture: (opts) => ipcRenderer.invoke("app:save-capture", opts),
  about: (opts) => ipcRenderer.invoke("app:about", opts),
  openDataDir: () => ipcRenderer.invoke("app:open-data-dir"),
  getLoginItem: () => ipcRenderer.invoke("app:login-item:get"),
  setLoginItem: (enabled) => ipcRenderer.invoke("app:login-item:set", enabled),

  // ---------- 宠物包 / 情境 ----------
  getConfig: () => ipcRenderer.invoke("config:get"),
  setIdentity: (payload) => ipcRenderer.invoke("identity:set", payload),
  onConfigPatch: (cb) => ipcRenderer.on("config:patch", (_e, v) => cb(v)),
  getActivePackInfo: () => ipcRenderer.invoke("pack:info"),
  onPackChanged: (cb) => ipcRenderer.on("pack:changed", (_e, v) => cb(v)),
  packList: () => ipcRenderer.invoke("pack:list"),
  packImport: () => ipcRenderer.invoke("pack:import"),
  packRemove: (id) => ipcRenderer.invoke("pack:remove", id),
  packSwitch: (target) => ipcRenderer.invoke("pack:switch", target),
  packSetLanguage: (code) => ipcRenderer.invoke("pack:setLanguage", code),
  extensionsList: () => ipcRenderer.invoke("extensions:list"),
  extensionsSetEnabled: (id, enabled) => ipcRenderer.invoke("extensions:setEnabled", id, enabled),
  extensionsInstall: () => ipcRenderer.invoke("extensions:install"),
  extensionsUninstall: (id) => ipcRenderer.invoke("extensions:uninstall", id),
  extensionsDetail: (id) => ipcRenderer.invoke("extensions:detail", id),
  extensionsPreview: (payload) => ipcRenderer.invoke("extensions:preview", payload),
  storiesList: () => ipcRenderer.invoke("stories:list"),
  storiesStart: (key) => ipcRenderer.invoke("stories:start", key),
  storiesStop: (key) => ipcRenderer.invoke("stories:stop", key),
  envList: () => ipcRenderer.invoke("env:list"),
  envSetDisabled: (ids) => ipcRenderer.invoke("env:setDisabled", ids),
  envSetManual: (id) => ipcRenderer.invoke("env:setManual", id),

  // ---------- 场景化助理 ----------
  // 桌宠渲染端：只收 brief/toast，保持单向数据流
  // 反向只上报「实际生效的情绪倍率」，供面板展示运行态真值
  reportMoodApplied: (p) => ipcRenderer.send("mood:applied", p),
  onAssistantBrief: (cb) => ipcRenderer.on("assistant:brief", (_e, v) => cb(v)),
  onAssistantCard: (cb) => ipcRenderer.on("assistant:card", (_e, v) => cb(v)),
  onAssistantToast: (cb) => ipcRenderer.on("assistant:toast", (_e, v) => cb(v)),
  onAssistantStream: (cb) => ipcRenderer.on("assistant:stream", (_e, v) => cb(v)),
  ackAssistantToast: (token) => ipcRenderer.send("assistant:toast:ack", token),
  reportActionResult: (result) => ipcRenderer.send("assistant:action-result", result),

  // 助理面板：读写分离，写操作一律返回明确结果
  companionMemory: (action, payload) => ipcRenderer.invoke("companion:memory", action, payload),
  botApproval: (action, payload) => ipcRenderer.invoke("bot:approval", action, payload),
  botRoutines: (action, payload) => ipcRenderer.invoke("bot:routines", action, payload),
  botSkills: (action, payload) => ipcRenderer.invoke("bot:skills", action, payload),
  botRuns: (action, payload) => ipcRenderer.invoke("bot:runs", action, payload),
  botFolders: (action, payload) => ipcRenderer.invoke("bot:folders", action, payload),
  botData: (action, payload) => ipcRenderer.invoke("bot:data", action, payload),
  assistantRules: (action, payload) => ipcRenderer.invoke("assistant:rules", action, payload),
  assistantBrief: () => ipcRenderer.invoke("assistant:brief"),
  assistantAct: (id, action, value) => ipcRenderer.invoke("assistant:act", id, action, value),
  assistantSetScene: (s, mins) => ipcRenderer.invoke("assistant:scene", s, mins),
  assistantAutoScene: () => ipcRenderer.invoke("assistant:scene:auto"),
  assistantSetMood: (m) => ipcRenderer.invoke("assistant:mood", m),
  // v16 情绪工具：快照 / 外部微调 / 回到自动
  assistantMoodSnapshot: () => ipcRenderer.invoke("assistant:mood:snapshot"),
  assistantNudgeMood: (raw) => ipcRenderer.invoke("assistant:mood:nudge", raw),
  assistantClearMood: () => ipcRenderer.invoke("assistant:mood:auto"),
  assistantSetSetting: (k, v) => ipcRenderer.invoke("assistant:setting", k, v),
  assistantSetLocation: (loc) => ipcRenderer.invoke("assistant:location", loc),
  assistantAddEvent: (e) => ipcRenderer.invoke("assistant:event:add", e),
  assistantRemoveEvent: (id) => ipcRenderer.invoke("assistant:event:remove", id),
  assistantQuickAdd: (text) => ipcRenderer.invoke("assistant:quickadd", text),
  assistantInject: (raw) => ipcRenderer.invoke("assistant:inject", raw),
  assistantRefreshWeather: () => ipcRenderer.invoke("assistant:weather:refresh"),
  assistantDebug: () => ipcRenderer.invoke("assistant:debug"),
  assistantHide: () => ipcRenderer.send("assistant:panel:hide"),
  assistantReady: () => ipcRenderer.send("assistant:panel:ready"),
  onAssistantBriefPush: (cb) => ipcRenderer.on("assistant:brief", (_e, v) => cb(v)),
  onAssistantCardPush: (cb) => ipcRenderer.on("assistant:card", (_e, v) => cb(v)),
  onAssistantItemsPush: (cb) => ipcRenderer.on("assistant:items", (_e, v) => cb(v)),
  onAssistantQuickaddFocus: (cb) => ipcRenderer.on("assistant:quickadd:focus", () => cb()),
  // 主进程可以指定面板初始页（门禁截「场景」页取证、托盘直达某页）
  onAssistantViewPush: (cb) => ipcRenderer.on("assistant:view", (_e, v) => cb(v)),
  onAssistantGuide: (cb) => ipcRenderer.on("assistant:guide", (_e, v) => cb(v)),

  // ---------- 聊天（陪伴 › 聊天） ----------
  chatSend: (text) => ipcRenderer.invoke("chat:send", text),
  chatHistory: () => ipcRenderer.invoke("chat:history"),
  chatClear: () => ipcRenderer.invoke("chat:clear"),
  chatStatus: () => ipcRenderer.invoke("chat:status"),
  chatAbort: () => ipcRenderer.invoke("chat:abort"),
  // AI 模型接入：Key 只写不读；配置读取不含密钥。
  aiConfigGet: () => ipcRenderer.invoke("ai:config:get"),
  aiConfigSet: (patch) => ipcRenderer.invoke("ai:config:set", patch),
  aiKeySet: (provider, key) => ipcRenderer.invoke("ai:key:set", provider, key),
  aiKeyClear: (provider) => ipcRenderer.invoke("ai:key:clear", provider),
  aiModels: (provider, baseUrl) => ipcRenderer.invoke("ai:models:list", provider, baseUrl),
  aiTest: () => ipcRenderer.invoke("ai:test"),
  onChatStream: (cb) => ipcRenderer.on("chat:stream", (_e, v) => cb(v)),
  onChatDelta: (cb) => ipcRenderer.on("chat:delta", (_e, v) => cb(v)),
  onChatReset: (cb) => ipcRenderer.on("chat:reset", () => cb()),
  onChatThinking: (cb) => ipcRenderer.on("chat:thinking", (_e, v) => cb(v)),
  onBotApproval: (cb) => ipcRenderer.on("bot:approval-changed", (_e, v) => cb(v)),
  onBotRoutines: (cb) => ipcRenderer.on("bot:routines-changed", (_e, v) => cb(v)),
  voiceSpeak: (text) => ipcRenderer.invoke("voice:speak", text),
  voiceStatus: () => ipcRenderer.invoke("voice:status"),
  voiceTranscribe: (base64) => ipcRenderer.invoke("voice:transcribe", base64),
  voiceAutoRead: (enabled) => ipcRenderer.invoke("voice:auto-read", enabled),
  quickaskHide: () => ipcRenderer.send("quickask:hide"),
  onQuickaskShow: (cb) => ipcRenderer.on("quickask:show", () => cb()),

  // ---------- 插件中心 ----------
  pluginList: () => ipcRenderer.invoke("plugin:list"),
  pluginContributions: (filter) => ipcRenderer.invoke("plugin:contributions", filter),
  capabilitiesList: () => ipcRenderer.invoke("capabilities:list"),
  capabilitySetEnabled: (id, enabled) => ipcRenderer.invoke("capabilities:setEnabled", id, enabled),
  onCapabilitiesChanged: (cb) => ipcRenderer.on("capabilities:changed", (_e, v) => cb(v)),
  pluginCatalog: () => ipcRenderer.invoke("plugin:catalog"),
  pluginInstall: () => ipcRenderer.invoke("plugin:install"),
  pluginInstallExample: (id) => ipcRenderer.invoke("plugin:installExample", id),
  pluginCopyExample: (id) => ipcRenderer.invoke("plugin:copyExample", id),
  pluginOpenExample: (id) => ipcRenderer.invoke("plugin:openExample", id),
  pluginOpenInbox: () => ipcRenderer.invoke("plugin:openInbox"),
  pluginCopyPrompt: () => ipcRenderer.invoke("plugin:copyPrompt"),
  pluginTasks: () => ipcRenderer.invoke("plugin:tasks"),
  pluginTaskDone: (id) => ipcRenderer.invoke("plugin:taskDone", id),
  pluginTaskFail: (id) => ipcRenderer.invoke("plugin:taskFail", id),
  pluginSetSetting: (id, key, value) => ipcRenderer.invoke("plugin:setSetting", id, key, value),
  // W2 面板：list 读取 / form 提交 / list 行操作（宿主校验后统一走插件命令通道）
  pluginPanelLoad: (pluginId, panelId) => ipcRenderer.invoke("plugin:panelLoad", pluginId, panelId),
  pluginPanelSubmit: (pluginId, panelId, values) => ipcRenderer.invoke("plugin:panelSubmit", pluginId, panelId, values),
  pluginPanelAction: (pluginId, panelId, command, payload) => ipcRenderer.invoke("plugin:panelAction", pluginId, panelId, command, payload),
  pluginLoadDev: () => ipcRenderer.invoke("plugin:loadDev"),
  pluginNew: (template) => ipcRenderer.invoke("plugin:new", template),
  pluginExport: (id) => ipcRenderer.invoke("plugin:export", id),
  pluginUninstall: (id) => ipcRenderer.invoke("plugin:uninstall", id),
  pluginSetEnabled: (id, enabled) => ipcRenderer.invoke("plugin:setEnabled", id, enabled),
  pluginReload: (id) => ipcRenderer.invoke("plugin:reload", id),
  pluginOpenDir: (id) => ipcRenderer.invoke("plugin:openDir", id),
  pluginLogs: (id) => ipcRenderer.invoke("plugin:logs", id),
  pluginRefresh: () => ipcRenderer.invoke("plugin:refresh"),
  onPluginsChanged: (cb) => ipcRenderer.on("plugins:changed", (_e, v) => cb(v))
};

contextBridge.exposeInMainWorld("petAPI", petApi);
