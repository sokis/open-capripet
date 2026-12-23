import type { PetState } from './pet.ts';

/**
 * 主进程 ↔ 渲染端通道单一真源。
 * P0-B 分两步：本契约先行，preload 在 Task 16 补齐；此前调用方需 feature-detect。
 */
export const IPC = {
  send: [
    'renderer-ready', 'renderer-error', 'window:moveBy', 'window:setPos', 'window:setFrame', 'window:show', 'window:hide', 'host:log', 'perf:fps',
    'telemetry:event',
    'pet:state', 'pet:percept', 'pet:action-result', 'window:setSize', 'click-through:apply', 'app:onboarded',
    'pet:contextmenu', 'pet:drive-state', 'pet:ghost', 'mood:applied', 'assistant:action-result', 'assistant:panel:hide',
    'assistant:toast:ack', 'quickask:hide',
    'ring:host',
    'story:progress',
    'assistant:panel:ready', 'renderer:hotswap',
    'bubble:band', 'bubble:state',
  ],
  invoke: [
    'window:getMoveBounds', 'viewport:kind', 'pet:click', 'settings:get', 'settings:set', 'app:onboarded', 'app:save-capture',
    'app:about', 'app:open-data-dir', 'app:login-item:get', 'app:login-item:set',
    'agent:status', 'agent:scopes:set', 'telemetry:snapshot',
    'ring:bloom', 'bubble:action',
    'assistant:brief', 'assistant:act', 'assistant:scene', 'assistant:scene:auto',
    'assistant:mood', 'assistant:mood:snapshot', 'assistant:mood:nudge',
    'assistant:mood:auto', 'assistant:setting', 'assistant:location',
    'assistant:event:add', 'assistant:event:remove', 'assistant:quickadd',
    'assistant:inject', 'assistant:rules', 'assistant:weather:refresh', 'assistant:debug', 'companion:memory',
    'bot:approval', 'bot:routines', 'bot:skills', 'bot:runs', 'bot:folders', 'bot:data',
    'chat:send', 'chat:history', 'chat:clear', 'chat:status', 'chat:abort',
    'ai:config:get', 'ai:config:set', 'ai:key:set', 'ai:key:clear', 'ai:models:list', 'ai:test',
    'voice:speak', 'voice:status', 'voice:transcribe', 'voice:auto-read',
    'config:get', 'pack:list', 'pack:info', 'pack:import', 'pack:remove', 'pack:switch', 'pack:setLanguage', 'identity:set',
    'extensions:list', 'extensions:setEnabled', 'extensions:install', 'extensions:uninstall',
    'extensions:detail', 'extensions:preview',
    'stories:list', 'stories:start', 'stories:stop',
    'env:list', 'env:setDisabled', 'env:setManual',
    'plugin:list', 'plugin:install', 'plugin:loadDev', 'plugin:new', 'plugin:export',
    'plugin:uninstall', 'plugin:setEnabled', 'plugin:reload', 'plugin:openDir',
    'plugin:logs', 'plugin:refresh', 'plugin:catalog', 'plugin:installExample',
    'plugin:copyExample', 'plugin:openExample', 'plugin:openInbox', 'plugin:copyPrompt',
    'plugin:tasks', 'plugin:taskDone', 'plugin:taskFail', 'plugin:setSetting',
    'plugin:panelLoad', 'plugin:panelSubmit', 'plugin:panelAction', 'plugin:contributions',
    'capabilities:list', 'capabilities:setEnabled',
  ],
  on: [
    'settings:changed', 'sys:stats', 'pointer:global', 'weather:state', 'display:metrics-changed', 'pet:sleep', 'pet:greet',
    'pet:cmd', 'pet:drive', 'story:state', 'assistant:brief', 'assistant:card', 'assistant:toast', 'assistant:stream',
    'assistant:items', 'assistant:quickadd:focus', 'assistant:view', 'assistant:guide',
    'chat:stream', 'chat:delta', 'chat:reset', 'chat:thinking', 'quickask:show',
    'bot:approval-changed', 'bot:routines-changed',
    'config:patch', 'pack:changed', 'skin:hotswap', 'plugins:changed', 'capabilities:changed',
  ],
} as const;

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type WorkArea = WindowBounds;

export interface MoveBounds {
  win: WindowBounds;
  /** 稳定宠物矩形；win 可能包含临时气泡带，base 只保留星环语义。 */
  pet: WindowBounds;
  base: WindowBounds;
  work: WorkArea;
  primary: WorkArea;
  displays: WorkArea[];
}

export interface BubbleBandRequest {
  bubbleId: string;
  generation: number;
  height: number;
}

export interface BubbleBandResult {
  ok: boolean;
  mode: 'band' | 'inline';
  granted: number;
  reason?: string;
  bounds?: WindowBounds;
}

export interface BubbleStateReport {
  bubbleId: string;
  generation: number;
  visible: boolean;
  expiresAt: number | null;
  /** 有 actions 或可滚动正文；宿主只在这时为宠物窗打开（不主动 focus）键盘焦点能力。 */
  interactive?: boolean;
}

export interface BubbleActionRequest {
  bubbleId: string;
  generation: number;
  /** 宿主 registry 的动作键；契约不固化能力清单。 */
  actionId: string;
}

export interface BubbleActionResult {
  ok: boolean;
  reason?: string;
  result?: unknown;
}

export interface PetCommand {
  type: string;
  [key: string]: any;
}

export type JsonRecord = Record<string, any>;
export type AsyncResult = Promise<any>;

/** contextBridge 暴露在 window.petAPI 上的完整形状；TS 化主进程时按此对齐。 */
export interface PetApi {
  rendererReady: (payload: JsonRecord) => void;
  rendererError: (payload: JsonRecord) => void;
  hostLog: (msg: string) => void;
  moveBy: (dx: number, dy: number) => void;
  setPos: (x: number, y: number) => void;
  // framed 实验路径一次性铺窗；默认小窗走 setPos。
  setFrame: (b: WindowBounds) => void;
  setBubbleBand: (request: BubbleBandRequest) => BubbleBandResult;
  reportBubbleState: (report: BubbleStateReport) => void;
  invokeBubbleAction: (request: BubbleActionRequest) => Promise<BubbleActionResult>;
  getMoveBounds: () => Promise<MoveBounds>;
  getViewportKind: () => Promise<string>;
  showWindow: () => void;
  hideWindow: () => void;
  reportFps: (fps: number, seq: string, micro: string, aware: string, pos?: number, extra?: JsonRecord) => void;
  reportState: (state: PetState) => void;
  /** B0.1 身体感知：renderer 1Hz + 变化上报（白名单/夹紧/≤1KB 由宿主再校验）。 */
  reportPercept: (payload: JsonRecord) => void;
  /** B0.3 动作即时 ack：{requestId, ok, code}（不是 assistant:action-result 终态账本）。 */
  reportActionAck: (payload: JsonRecord) => void;
  setSize: (pt: number) => void;
  applyClickThrough: (on: boolean) => void;
  getSettings: () => Promise<JsonRecord>;
  setSetting: (key: string, value: boolean | string) => AsyncResult;
  onSettingsChanged: (cb: (v: JsonRecord) => void) => void;
  onSysStats: (cb: (v: JsonRecord) => void) => void;
  onGlobalPointer: (cb: (v: JsonRecord) => void) => void;
  onDisplayMetrics: (cb: (v: JsonRecord) => void) => void;
  getOnboarded: () => Promise<boolean>;
  markOnboarded: () => void;
  contextMenu: () => void;
  reportPetClick: (state: string) => Promise<{ handled: boolean }>;
  onPetSleep: (cb: () => void) => void;
  onPetGreet: (cb: () => void) => void;
  onPetCmd: (cb: (cmd: PetCommand) => void) => void;
  // AI 驱动：主进程下发指令，渲染器回报 arrived / interrupted。
  onPetDrive: (cb: (cmd: PetCommand) => void) => void;
  petDriveState: (payload: JsonRecord) => void;
  reportGhost: (payload: JsonRecord) => void;
  // Agent 接入：面板查看 socket 状态、勾选授权 scope。
  agentStatus: () => Promise<JsonRecord>;
  agentSetScopes: (scopes: string[]) => Promise<JsonRecord>;
  // 结构化业务事件（宿主白名单校验）；不含用户原文。
  telemetryEvent: (type: string, meta?: JsonRecord) => void;
  telemetrySnapshot: () => AsyncResult;
  saveCapture: (opts?: { desktop?: boolean; reveal?: boolean }) => AsyncResult;
  about: (opts?: { silent?: boolean }) => AsyncResult;
  openDataDir: () => AsyncResult;
  getLoginItem: () => AsyncResult;
  setLoginItem: (enabled: boolean) => AsyncResult;
  ringBloom: (payload: JsonRecord) => AsyncResult;
  ringHost: (cmd: "chat" | "notes" | "more") => void;
  onWeatherState: (cb: (v: JsonRecord) => void) => void;
  reportMoodApplied: (p: JsonRecord) => void;
  onAssistantBrief: (cb: (v: JsonRecord) => void) => void;
  onAssistantCard: (cb: (v: JsonRecord) => void) => void;
  onAssistantToast: (cb: (v: JsonRecord) => void) => void;
  onAssistantStream: (cb: (v: JsonRecord) => void) => void;
  reportActionResult: (result: JsonRecord) => void;
  ackAssistantToast: (token: string) => void;
  companionMemory: (action: string, payload?: JsonRecord) => AsyncResult;
  botApproval: (action: string, payload?: JsonRecord) => AsyncResult;
  botRoutines: (action: string, payload?: JsonRecord) => AsyncResult;
  botRuns: (action: string, payload?: JsonRecord) => AsyncResult;
  botSkills: (action: string, payload?: JsonRecord) => AsyncResult;
  botFolders: (action: string, payload?: JsonRecord) => AsyncResult;
  botData: (action: string, payload?: JsonRecord) => AsyncResult;
  assistantRules: (action: string, payload?: JsonRecord) => AsyncResult;
  assistantBrief: () => AsyncResult;
  assistantAct: (id: string, action: string, value?: unknown) => AsyncResult;
  assistantSetScene: (scene: string, mins?: number) => AsyncResult;
  assistantAutoScene: () => AsyncResult;
  assistantSetMood: (mood: string) => AsyncResult;
  assistantMoodSnapshot: () => AsyncResult;
  assistantNudgeMood: (raw: JsonRecord) => AsyncResult;
  assistantClearMood: () => AsyncResult;
  assistantSetSetting: (key: string, value: unknown) => AsyncResult;
  assistantSetLocation: (loc: { name: string; latitude: number; longitude: number }) => AsyncResult;
  assistantAddEvent: (event: JsonRecord) => AsyncResult;
  assistantRemoveEvent: (id: string) => AsyncResult;
  assistantQuickAdd: (text: string) => AsyncResult;
  assistantInject: (raw: JsonRecord) => AsyncResult;
  assistantRefreshWeather: () => AsyncResult;
  assistantDebug: () => AsyncResult;
  assistantHide: () => void;
  assistantReady: () => void;
  onAssistantBriefPush: (cb: (v: JsonRecord) => void) => void;
  onAssistantCardPush: (cb: (v: JsonRecord) => void) => void;
  onAssistantItemsPush: (cb: (v: any[]) => void) => void;
  onAssistantQuickaddFocus: (cb: () => void) => void;
  onAssistantViewPush: (cb: (v: string | { view: string; messageId?: string; focusInput?: boolean }) => void) => void;
  onAssistantGuide: (cb: (v: { sessionId: string; capabilityId: string; status: string; title?: string; step?: string; target?: string }) => void) => void;
  chatSend: (text: string) => AsyncResult;
  chatHistory: () => AsyncResult;
  chatClear: () => AsyncResult;
  chatStatus: () => AsyncResult;
  chatAbort: () => AsyncResult;
  aiConfigGet: () => AsyncResult;
  aiConfigSet: (patch: JsonRecord) => AsyncResult;
  aiKeySet: (provider: string, key: string) => AsyncResult;
  aiKeyClear: (provider: string) => AsyncResult;
  aiModels: (provider: string, baseUrl?: string) => AsyncResult;
  aiTest: () => AsyncResult;
  onChatStream: (cb: (v: JsonRecord) => void) => void;
  onChatDelta: (cb: (v: JsonRecord) => void) => void;
  onChatReset: (cb: () => void) => void;
  onChatThinking: (cb: (v: JsonRecord) => void) => void;
  onBotApproval: (cb: (v: JsonRecord) => void) => void;
  onBotRoutines: (cb: (v: JsonRecord) => void) => void;
  quickaskHide: () => void;
  onQuickaskShow: (cb: () => void) => void;
  voiceSpeak: (text: string) => AsyncResult;
  voiceStatus: () => AsyncResult;
  voiceTranscribe: (base64: string) => AsyncResult;
  voiceAutoRead: (enabled: boolean) => AsyncResult;
  getConfig: () => AsyncResult;
  setIdentity: (payload: { petName?: string; address?: string }) => AsyncResult;
  onConfigPatch: (cb: (v: JsonRecord) => void) => void;
  rendererHotswap: (payload: JsonRecord) => void;
  onSkinHotswap: (cb: (v: JsonRecord) => void) => void;
  getActivePackInfo: () => AsyncResult;
  onPackChanged: (cb: (v: JsonRecord) => void) => void;
  packList: () => AsyncResult;
  packImport: () => AsyncResult;
  packRemove: (id: string) => AsyncResult;
  packSwitch: (target: { pack?: string; skin?: string | null }) => AsyncResult;
  packSetLanguage: (code: string) => AsyncResult;
  extensionsList: () => AsyncResult;
  extensionsSetEnabled: (id: string, enabled: boolean) => AsyncResult;
  extensionsInstall: () => AsyncResult;
  extensionsUninstall: (id: string) => AsyncResult;
  extensionsDetail: (id: string) => AsyncResult;
  extensionsPreview: (payload: JsonRecord) => AsyncResult;
  storyProgress: (payload: JsonRecord) => void;
  storiesList: () => AsyncResult;
  storiesStart: (key: string) => AsyncResult;
  storiesStop: (key: string) => AsyncResult;
  onStoryState: (cb: (payload: JsonRecord) => void) => void;
  envList: () => AsyncResult;
  envSetDisabled: (ids: string[]) => AsyncResult;
  envSetManual: (id: string | null) => AsyncResult;
  pluginList: () => AsyncResult;
  capabilitiesList: () => AsyncResult;
  capabilitySetEnabled: (id: string, enabled: boolean) => AsyncResult;
  onCapabilitiesChanged: (cb: (v: JsonRecord) => void) => void;
  pluginCatalog: () => AsyncResult;
  pluginInstall: () => AsyncResult;
  pluginInstallExample: (id: string) => AsyncResult;
  pluginCopyExample: (id: string) => AsyncResult;
  pluginOpenExample: (id: string) => AsyncResult;
  pluginOpenInbox: () => AsyncResult;
  pluginCopyPrompt: () => AsyncResult;
  pluginTasks: () => AsyncResult;
  pluginTaskDone: (id: string) => AsyncResult;
  pluginTaskFail: (id: string) => AsyncResult;
  pluginSetSetting: (id: string, key: string, value: unknown) => AsyncResult;
  /** W2 面板：读取 list 页（命令返回经宿主归一化：summary/empty/items/actions）。 */
  pluginPanelLoad: (pluginId: string, panelId: string) => AsyncResult;
  /** W2 面板：提交 form 页（values 由宿主按 manifest.fields 清洗校验后交给命令，不落盘）。 */
  pluginPanelSubmit: (pluginId: string, panelId: string, values: JsonRecord) => AsyncResult;
  /** W2 面板：list 行操作（command 必须在该插件已声明命令内，payload 普通对象且 ≤ 2048 字节）。 */
  pluginPanelAction: (pluginId: string, panelId: string, command: string, payload?: JsonRecord) => AsyncResult;
  /** W3 统一贡献索引：只读视图（7 类条目 / 来源与运行态 / 过滤 / 无敏感字段）；filter 非对象当 {}。 */
  pluginContributions: (filter?: JsonRecord) => AsyncResult;
  pluginLoadDev: () => AsyncResult;
  pluginNew: (template?: string) => AsyncResult;
  pluginExport: (id: string) => AsyncResult;
  pluginUninstall: (id: string) => AsyncResult;
  pluginSetEnabled: (id: string, enabled: boolean) => AsyncResult;
  pluginReload: (id: string) => AsyncResult;
  pluginOpenDir: (id?: string) => AsyncResult;
  pluginLogs: (id: string) => AsyncResult;
  pluginRefresh: () => AsyncResult;
  onPluginsChanged: (cb: (v: JsonRecord) => void) => void;
}
