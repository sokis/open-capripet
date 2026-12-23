"use strict";

const fs = require("fs");
const path = require("path");
const { startPluginSandbox } = require("../../dist/vendor/pet-kernel.cjs");
const pluginStore = require("../../dist/vendor/pet-plugins.cjs");
const { createCapabilityStore } = require("../catalog/store.js");

const {
  MAX_ENABLED, MAX_ITEMS, MAX_TIMERS, MAX_STORAGE_VALUE, MAX_STORAGE_TOTAL,
  MAX_LOG, MAX_HOST_SUBSCRIBERS, MAX_HOST_SUBS_PER_TOPIC, HOST_EVENT_MAX_PAYLOAD,
  HOST_EVENT_MAX_DEPTH, PLUGIN_EVENT_RATE_PER_MIN, HOST_EVENT_LOG, TONES, safeJson,
} = require("./constants");

// 与 kernel EVENT_TOPIC 同形状；宿主订阅只接受非宿主主题（`plugin.host` 根与 `plugin.host.*` 都算宿主主题）。
const HOST_EVENT_TOPIC = /^plugin\.[a-z0-9-]+(\.[a-z0-9-]+)*$/;
const EVENT_RATE_WINDOW_MS = 60 * 1000;
// 宿主主题命名空间：`plugin.host` 根主题与 `plugin.host.*` 同等对待（不能订，插件来源不能发）。
const isHostEventTopic = (topic) => topic === "plugin.host" || topic.startsWith("plugin.host.");

function hostEventError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** 对象/数组嵌套深度：容器本身从 1 起算，原始值 0；循环引用按超限处理。 */
function jsonDepth(value) {
  const seen = new WeakSet();
  let max = 0;
  const walk = (node, depth) => {
    if (!node || typeof node !== "object") return;
    if (seen.has(node)) { max = Number.POSITIVE_INFINITY; return; }
    seen.add(node);
    const next = depth + 1;
    if (next > max) max = next;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, next);
    } else {
      for (const child of Object.values(node)) walk(child, next);
    }
    seen.delete(node);
  };
  walk(value, 0);
  return max;
}

/**
 * 运行时插件管理器：安装/启用/禁用/卸载、宿主 API、托盘贡献。
 * 插件代码只在 QuickJS 沙箱里执行；本类只负责授权范围内的宿主副作用。
 */
class PluginManager {
  constructor(opts) {
    this.root = opts.root;
    this.log = opts.log || (() => {});
    this.bubble = opts.bubble || (() => {});
    this.toast = opts.toast || (() => {});
    this.rebuildTray = opts.rebuildTray || (() => {});
    this.getWeather = opts.getWeather || (() => null);
    this.setWeatherFx = opts.setWeatherFx || (() => {});
    this.telemetrySink = opts.telemetrySink || null;
    this.petControl = opts.petControl || null;
    this.ai = opts.ai || null;
    this.uiPush = opts.uiPush || null;
    this.voice = opts.voice || null;
    this.emitEvent = opts.emitEvent || (() => {});
    this.onTaskEvent = opts.onTaskEvent || (() => {});
    this.onLifecycle = opts.onLifecycle || (() => {});
    this.lifecycleVersion = 0; // 插件启停/重载/致命 → 通知宿主刷新贡献；lazy sync 只在变化后重算
    this.builtinRoot = opts.builtinRoot || null;
    // 能力启用状态：内置可选插件与宿主功能共用 <userData>/capabilities.json。
    this.capabilityStore = opts.capabilityStore
      || createCapabilityStore({ file: path.join(path.dirname(this.root), "capabilities.json") });
    this.tasksFile = path.join(path.dirname(this.root), "plugin-tasks.json");
    this.tasks = this.loadTasks();
    this.taskSeq = this.tasks.length;
    this.policy = { userCodeEnabled: true, sandbox: "quickjs-wasm", maxEnabled: MAX_ENABLED };
    this.storeFile = path.join(this.root, "store.json");
    this.settingsFile = path.join(path.dirname(this.root), "plugin-settings.json");
    this.settingValuesMap = this.loadSettingsFile(); // pluginId -> { key: typed value }
    this.schemas = new Map();                        // pluginId -> schema[]
    this.settingsSubs = new Map();                   // pluginId -> Set<fn>
    this.dataDir = path.join(path.dirname(this.root), "plugin-data");
    this.logDir = path.join(path.dirname(this.root), "plugin-logs");
    this.sandboxes = new Map();      // id -> sandbox
    this.trayItems = new Map();      // pluginId -> Map(itemId -> item)
    this.timers = new Map();         // pluginId -> Map(timerId -> Node Timeout)
    this.timerSeq = 0;
    this.storage = new Map();        // pluginId -> Map(key -> string)
    this.eventSubs = new Map();      // topic -> Set({ pluginId, fn })
    this.hostSubs = new Map();       // topic -> Set({ fn, label })；宿主级，不随插件停用清理
    this.hostDispatching = false;    // 宿主订阅回调期间的回环护栏
    this.eventRate = new Map();      // source -> 60s 滑动窗口时间戳数组
    this.eventDrops = { rate: 0, size: 0, depth: 0, acl: 0, loop: 0 };
    this.eventLog = [];              // 最近 ≤20 条宿主已收事件元数据（旧→新）
    this.commandHandlers = new Map(); // `${pluginId}:${command}` -> 定向同步回调
    this.emitDepth = 0;
    this.fatalQueued = new Set();
    this.poisoned = new Set();       // 因超时/OOM 被弃置 runtime 的插件
    this.poisonLeaks = 0;
    this.dev = new Map();            // id -> { dir, manifest, sandbox, watchers, timer, poisoned, source }
    this.lastError = new Map();      // id -> string（启用/重载失败与致命错误）
    // AI/开发者收件箱：写进这里的插件目录会自动以开发模式加载（不写 store）。
    // 普通门禁不启用，避免读取/执行用户真实的 plugins-dev。
    this.devInbox = path.join(path.dirname(this.root), "plugins-dev");
    this.devInboxEnabled = opts.devInbox !== false;
    this.devInboxWatcher = null;
    this.devInboxTimer = null;
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.logDir, { recursive: true });
    if (this.devInboxEnabled) fs.mkdirSync(this.devInbox, { recursive: true });
  }
  state() {
    return pluginStore.loadStore(this.storeFile);
  }

  list() {
    const installed = pluginStore.listInstalled({ root: this.root }).map((p) => {
      const schema = p.settings || [];
      this.schemas.set(p.id, schema);
      return {
        ...p,
        settings: schema,
        values: this.valuesFor(schema, p.id),
        panel: Array.isArray(p.panel) ? p.panel : [],
        tier: p.tier || "opt-in",
        defaultEnabled: typeof p.defaultEnabled === "boolean" ? p.defaultEnabled : undefined,
        builtin: false,
        toggleable: true,
        enabled: this.sandboxes.has(p.id),
        dev: false,
        lastError: this.lastError.get(p.id) || null,
        items: this.itemsOf(p.id),
        runtime: this.runtime(p.id),
      };
    });
    const dev = [...this.dev.values()].map((d) => {
      const schema = d.manifest.settings || [];
      const builtin = d.source === "builtin";
      const tier = d.manifest.tier || (builtin ? "core" : "opt-in");
      this.schemas.set(d.manifest.id, schema);
      return {
        id: d.manifest.id,
        name: d.manifest.name,
        description: d.manifest.description || "",
        version: d.manifest.version,
        permissions: d.manifest.permissions,
        capabilities: Array.isArray(d.manifest.capabilities) ? d.manifest.capabilities : [],
        contributions: d.manifest.contributions || {},
        panel: Array.isArray(d.manifest.panel) ? d.manifest.panel : [],
        tier,
        defaultEnabled: typeof d.manifest.defaultEnabled === "boolean" ? d.manifest.defaultEnabled : undefined,
        settings: schema,
        values: this.valuesFor(schema, d.manifest.id),
        enabled: !!d.sandbox,
        installedAt: '',
        mainHash: '',
        dir: d.dir,
        dev: true,
        source: d.source,
        builtin,
        // 内置 core 不可停用；内置 opt-in/default 与普通插件可切换。
        core: builtin && tier === "core",
        toggleable: builtin ? tier !== "core" : true,
        lastError: this.lastError.get(d.manifest.id) || null,
        items: this.itemsOf(d.manifest.id),
        runtime: this.runtime(d.manifest.id),
      };
    });
    return [...installed, ...dev];
  }

  /** 运行详情：让用户看见插件实际注册了什么，而不是只有一个「运行中」。 */
  runtime(id) {
    const events = [];
    for (const [topic, subs] of this.eventSubs) {
      if ([...subs].some((sub) => sub.pluginId === id)) events.push(topic);
    }
    return {
      trayItems: this.itemsOf(id).map((item) => item.label),
      timers: this.timers.get(id)?.size || 0,
      events,
      commands: [...this.commandHandlers.values()].filter((entry) => entry.pluginId === id).length,
      storageKeys: [...this.loadStorage(id).keys()],
      openTasks: this.tasks.filter((t) => t.pluginId === id && t.status === "open").length,
    };
  }
  itemsOf(pluginId) {
    return [...(this.trayItems.get(pluginId)?.values() || [])].map((i) => ({
      id: i.id, label: i.label, enabled: i.enabled,
    }));
  }

  contributions() {
    const names = new Map(this.list().map((p) => [p.id, p.name]));
    const out = [];
    for (const [pluginId, items] of this.trayItems) {
      for (const item of items.values()) {
        out.push({
          key: `plugin:${pluginId}:${item.id}`,
          pluginId,
          pluginName: names.get(pluginId) || pluginId,
          id: item.id,
          label: item.label,
          enabled: item.enabled,
          click: item.onClick,
        });
      }
    }
    return out;
  }

  async init() {
    for (const entry of this.state().plugins.filter((p) => p.enabled)) {
      const r = await this.enable(entry.id, { quiet: true });
      if (!r.ok) this.log(`[plugin] 启动启用失败 ${entry.id}：${r.error}`);
    }
    if (this.builtinRoot) await this.loadBuiltinPlugins(this.builtinRoot);
    if (this.devInboxEnabled) {
      await this.scanDevInbox();
      this.startDevInboxWatch();
    }
  }

  /** 内置插件：随应用发布，走同一套沙箱/权限/生命周期，不允许卸载或停用。 */
  async loadBuiltinPlugins(root) {
    let names = [];
    try { names = fs.readdirSync(root); } catch { return; }
    for (const name of names) {
      const dir = path.join(root, name);
      try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
      if ([...this.dev.values()].some((e) => path.resolve(e.dir) === path.resolve(dir))) continue;
      const r = await this.loadDev(dir, { source: "builtin" });
      if (!r.ok) this.log(`[plugin] 内置插件加载失败 ${dir}：${r.error}`);
    }
  }

  /** 重新读取 store：先停掉全部已安装沙箱，再按新状态启用；开发插件保持不变。 */
  async reload() {
    for (const id of [...this.sandboxes.keys()]) await this.disable(id);
    const devIds = new Set(this.dev.keys());
    for (const [topic, subs] of this.eventSubs) {
      for (const sub of [...subs]) if (!devIds.has(sub.pluginId)) subs.delete(sub);
      if (!subs.size) this.eventSubs.delete(topic);
    }
    for (const id of [...this.trayItems.keys()]) if (!devIds.has(id)) this.trayItems.delete(id);
    await this.init();
    this.rebuildTray();
  }

  async install(source) {
    const installed = pluginStore.installPlugin(source, { root: this.root });
    // 已存在同 id 的开发/内置插件时，安装会制造两个同名运行时，直接回滚。
    if (this.dev.has(installed.id)) {
      pluginStore.uninstallPlugin(installed.id, { root: this.root });
      throw new Error(`插件 id 与开发/内置插件冲突：${installed.id}`);
    }
    this.rebuildTray();
    this.emitEvent("plugin", "plugin.install", { id: installed.id, builtin: false, ok: true });
    this.bubble(`插件「${installed.name}」已安装，在插件中心点「启用」`, { tone: "calm" });
    return installed;
  }

  async uninstall(id) {
    if (this.dev.has(id)) {
      const entry = this.dev.get(id);
      if (entry.source === "builtin") throw new Error("内置插件不可卸载");
      this.emitEvent("plugin", "plugin.uninstall", { id, builtin: false, ok: true });
      this.stopDev(id, { removeEntry: true });
      this.bubble(`插件「${entry.manifest.name}」已卸载`, { tone: "calm" });
      return;
    }
    const meta = this.list().find((p) => p.id === id);
    await this.disable(id, { quiet: true });
    pluginStore.uninstallPlugin(id, { root: this.root });
    this.storage.delete(id);
    this.dropSettings(id);
    this.dropTasks(id);
    this.dropLog(id);
    this.emitEvent("plugin", "plugin.uninstall", { id, builtin: false, ok: true });
    this.rebuildTray();
    this.bubble(`插件「${meta ? meta.name : id}」已卸载`, { tone: "calm" });
  }

  async setEnabled(id, enabled) {
    const entry = this.dev.get(id);
    const builtin = entry?.source === "builtin";
    let result;
    if (this.dev.has(id)) {
      const tier = entry.manifest.tier || (builtin ? "core" : "opt-in");
      if (builtin && tier === "core") {
        result = { ok: false, error: "核心内置插件不可停用" };
      } else if (enabled) {
        // 可选内置插件可能在启动时按默认档位没启动；启用时补启动。
        result = entry.sandbox ? { ok: true } : await this.reloadDev(id);
        if (builtin && result && result.ok !== false) this.persistCapability(id, true);
      } else {
        this.stopDev(id, { removeEntry: false });
        if (builtin) this.persistCapability(id, false);
        result = { ok: true };
      }
    } else {
      result = enabled ? await this.enable(id) : await this.disable(id);
    }
    this.emitEvent("plugin", enabled ? "plugin.enable" : "plugin.disable",
      { id, builtin: !!builtin, ok: !!(result && result.ok !== false) });
    return result;
  }

  persistCapability(id, enabled) {
    try {
      const r = this.capabilityStore.set(id, enabled);
      if (r && r.ok === false) this.log(`[plugin] 保存能力状态失败 ${id}：${r.error || "unknown"}`);
    } catch (error) {
      this.log(`[plugin] 保存能力状态失败 ${id}：${error.message}`);
    }
  }

  /** 清掉某插件在宿主侧产生的全部运行时副作用（定时器、托盘项、事件订阅）。 */
  clearRuntime(id) {
    for (const handle of (this.timers.get(id) || new Map()).values()) clearTimeout(handle);
    this.timers.delete(id);
    this.trayItems.delete(id);
    this.settingsSubs.delete(id);
    for (const key of [...this.commandHandlers.keys()]) if (this.commandHandlers.get(key).pluginId === id) this.commandHandlers.delete(key);
    for (const [topic, subs] of this.eventSubs) {
      for (const sub of [...subs]) if (sub.pluginId === id) subs.delete(sub);
      if (!subs.size) this.eventSubs.delete(topic);
    }
  }
  async reloadPlugin(id) {
    if (this.dev.has(id)) return this.reloadDev(id);
    await this.disable(id);
    return this.enable(id);
  }

  async enable(id, opts = {}) {
    if (this.sandboxes.has(id)) return { ok: true };
    if (!this.policy.userCodeEnabled) return this.fail(id, "本次会话已停止启用插件（沙箱毒化次数过多），请重启应用");
    if (this.poisoned.has(id)) return this.fail(id, "插件已因超时/内存错误停用，重启应用后再试");
    if (this.sandboxes.size >= MAX_ENABLED) return this.fail(id, `同时最多启用 ${MAX_ENABLED} 个插件`);
    const entry = this.state().plugins.find((p) => p.id === id);
    if (!entry) return this.fail(id, "插件未安装");
    let inspected;
    try {
      inspected = pluginStore.inspectDirectory(path.join(this.root, id));
    } catch (error) {
      return this.fail(id, `插件校验失败：${error.message}`);
    }
    if (inspected.mainHash !== entry.mainHash) {
      return this.fail(id, "主文件与安装记录不一致，请卸载后重装");
    }
    let code;
    try {
      code = pluginStore.readPluginMain(id, { root: this.root });
    } catch (error) {
      return this.fail(id, `读取插件失败：${error.message}`);
    }
    this.schemas.set(id, inspected.manifest.settings || []);

    const result = await startPluginSandbox({
      id,
      code,
      permissions: inspected.manifest.permissions,
      host: this.createHost(id),
      onFatal: (error) => this.queueFatal(id, error),
    });
    if (!result.ok) {
      const error = result.error || "插件激活失败";
      if (/沙箱超时|内存/.test(error)) {
        this.poisoned.add(id);
        this.poisonLeaks += 1;
        this.log(`[plugin] ${id} 沙箱被毒化，丢弃 runtime（累计 ${this.poisonLeaks}）`);
        if (this.poisonLeaks >= 4) {
          this.policy.userCodeEnabled = false;
          this.log("[plugin] 毒化 runtime 达到上限，本次会话停止启用新插件");
        }
      }
      this.clearRuntime(id);
      return this.fail(id, error);
    }
    this.sandboxes.set(id, result.sandbox);
    this.lastError.delete(id);
    pluginStore.setEnabledEntry(this.storeFile, id, true);
    this.log(`[plugin] 已启用 ${id}`);
    this.rebuildTray();
    if (!opts.quiet) this.bubble(`插件「${inspected.manifest.name}」已启用`, { tone: "calm" });
    this.notifyLifecycle(id, "enabled");
    return { ok: true };
  }

  async disable(id, opts = {}) {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox) return { ok: true };
    const meta = this.list().find((p) => p.id === id);
    this.sandboxes.delete(id);
    try {
      sandbox.dispose();
    } catch (error) {
      this.log(`[plugin] ${id} 沙箱释放失败：${error.message}`);
    }
    const items = this.trayItems.get(id);
    if (items) {
      for (const item of items.values()) this.log(`[plugin] 移除托盘项 ${id}/${item.id}`);
    }
    this.clearRuntime(id);
    pluginStore.setEnabledEntry(this.storeFile, id, false);
    this.rebuildTray();
    if (!opts.quiet) this.bubble(`插件「${meta ? meta.name : id}」已停用`, { tone: "calm" });
    this.notifyLifecycle(id, "disabled");
    return { ok: true };
  }

  queueFatal(id, error) {
    if (this.fatalQueued.has(id)) return;
    this.fatalQueued.add(id);
    this.log(`[plugin] ${id} 致命错误，自动禁用：${error}`);
    this.toast(`插件 ${id} 出错已停用：${error}`, "warn");
    setImmediate(() => {
      this.fatalQueued.delete(id);
      void this.disable(id);
    });
  }

  fail(id, error) {
    this.lastError.set(id, error);
    pluginStore.setEnabledEntry(this.storeFile, id, false);
    this.log(`[plugin] ${id} 启用失败：${error}`);
    this.toast(`插件 ${id} 启用失败：${error}`, "warn");
    this.rebuildTray();
    return { ok: false, error };
  }
  /** 生命周期通知统一入口：先递增版本，再通知宿主（贡献注册 / 撤销审批）。 */
  notifyLifecycle(id, event) {
    this.lifecycleVersion += 1;
    try { this.onLifecycle(id, event); } catch (error) { this.log(`[plugin] 生命周期回调失败 ${id}：${error.message}`); }
  }
  /** 已安装插件在 sandboxes；内置 / 开发插件在 dev（entry.sandbox）。命令通道两者都要认。 */
  isRunning(id) {
    if (this.sandboxes.has(id)) return true;
    const entry = this.dev.get(id);
    return !!(entry && entry.sandbox && !entry.poisoned);
  }
  hasCommand(id, command) {
    return this.isRunning(id) && this.commandHandlers.has(`${id}:${command}`);
  }
  callCommand(id, command, payload = {}) {
    if (!this.isRunning(id)) return { ok: false, code: "E_PLUGIN_DISABLED" };
    const handler = this.commandHandlers.get(`${id}:${command}`);
    if (!handler) return { ok: false, code: "E_COMMAND_UNKNOWN" };
    let input;
    try { input = JSON.stringify(payload ?? null); } catch { return { ok: false, code: "E_PAYLOAD_LIMIT" }; }
    if (!input || Buffer.byteLength(input) > 8192) return { ok: false, code: "E_PAYLOAD_LIMIT" };
    let result;
    try { result = handler.fn(payload ?? null); } catch { return { ok: false, code: "E_COMMAND_FAILED" }; }
    if (result === undefined) return { ok: false, code: "E_COMMAND_FAILED" };
    let output;
    try { output = JSON.stringify(result === null ? null : result); } catch { return { ok: false, code: "E_RESULT_LIMIT" }; }
    if (!output || Buffer.byteLength(output) > 16384) return { ok: false, code: "E_RESULT_LIMIT" };
    return { ok: true, result };
  }

  /** M5.3 宿主订阅：只供宿主代码调用（不暴露给沙箱）；返回取消函数。
   *  校验顺序：handler → topic → 上限。topic 合法且不能是 `plugin.host` 根或 `plugin.host.*`。 */
  hostSubscribe(topic, fn, opts = {}) {
    if (typeof fn !== "function") throw hostEventError("E_HOST_HANDLER", "宿主事件回调必须是函数");
    if (typeof topic !== "string" || !HOST_EVENT_TOPIC.test(topic) || isHostEventTopic(topic)) {
      throw hostEventError("E_HOST_TOPIC", "宿主订阅主题必须是非宿主 plugin.* 主题");
    }
    let total = 0;
    for (const subs of this.hostSubs.values()) total += subs.size;
    const current = this.hostSubs.get(topic);
    if (total >= MAX_HOST_SUBSCRIBERS || (current ? current.size : 0) >= MAX_HOST_SUBS_PER_TOPIC) {
      throw hostEventError("E_HOST_SUBSCRIBER_LIMIT",
        `宿主订阅已达上限（总计 ${MAX_HOST_SUBSCRIBERS} / 单主题 ${MAX_HOST_SUBS_PER_TOPIC}）`);
    }
    const label = opts && typeof opts.label === "string" ? opts.label.slice(0, 40) : "";
    const entry = { fn, label };
    if (current) current.add(entry); else this.hostSubs.set(topic, new Set([entry]));
    return () => {
      const subs = this.hostSubs.get(topic);
      if (!subs) return false;
      const removed = subs.delete(entry);
      if (!subs.size) this.hostSubs.delete(topic);
      return removed;
    };
  }

  /** 取消宿主订阅（幂等）：移除该 topic 下所有同一 fn 的登记。 */
  hostUnsubscribe(topic, fn) {
    const subs = this.hostSubs.get(topic);
    if (!subs || typeof fn !== "function") return false;
    let removed = false;
    for (const entry of [...subs]) {
      if (entry.fn === fn) { subs.delete(entry); removed = true; }
    }
    if (!subs.size) this.hostSubs.delete(topic);
    return removed;
  }

  /** 当前宿主订阅概况：按 topic 排序，只暴露 topic/count（不含 fn/label）。 */
  hostSubscriptions() {
    return [...this.hostSubs.entries()]
      .filter(([, subs]) => subs.size > 0)
      .map(([topic, subs]) => ({ topic, count: subs.size }))
      .sort((a, b) => (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0));
  }

  /** W3 统一贡献索引：构建逻辑在 contribution-index.js（按需 require 避免加载顺序耦合）。 */
  contributionIndex(filter) {
    return require("./contribution-index.js").buildContributionIndex(this, filter);
  }

  /** 宿主/插件向所有订阅者广播事件（与 ctx.events.emit 同一套订阅表）。
   *  meta.from 标识来源：缺省 "host"（旧 2 参宿主调用行为不变）；插件来源走 ACL/大小/深度/频率限制。
   *  返回真正调用成功的订阅者数（插件订阅 + 宿主订阅）：宿主据此判断「有没有人接住」这件事。 */
  broadcast(topic, payload, meta) {
    // 回环护栏：宿主订阅回调内同步重入一律丢弃，并计入 eventDrops.loop。
    if (this.hostDispatching) {
      this.eventDrops.loop += 1;
      return 0;
    }
    if (this.emitDepth > 8) return 0;
    this.emitDepth += 1;
    try {
      const from = meta && typeof meta.from === "string" && meta.from ? meta.from : "host";
      // 显式 plugin:true 优先：遗留插件 id 恰为 "host" 时 source 仍为 "host"，但仍按插件来源限额/投递。
      const fromPlugin = !!(meta && meta.plugin === true) || from !== "host";
      const now = Date.now();
      let bytes = 0;
      if (fromPlugin) {
        // 双保险：插件不得伪造宿主主题（沙箱事件 ACL 已先拦一道）。
        if (typeof topic !== "string" || !HOST_EVENT_TOPIC.test(topic) || isHostEventTopic(topic)) {
          this.eventDrops.acl += 1;
          return 0;
        }
        let json;
        try {
          json = JSON.stringify(payload ?? null);
        } catch {
          json = undefined;
        }
        if (typeof json !== "string") {
          this.eventDrops.size += 1;
          return 0;
        }
        bytes = Buffer.byteLength(json);
        if (bytes > HOST_EVENT_MAX_PAYLOAD) {
          this.eventDrops.size += 1;
          return 0;
        }
        if (jsonDepth(payload ?? null) > HOST_EVENT_MAX_DEPTH) {
          this.eventDrops.depth += 1;
          return 0;
        }
        // 每来源 60 秒滑动窗口：已在窗口内接受 60 条后，后续一律丢弃。
        const stamps = (this.eventRate.get(from) || []).filter((at) => now - at < EVENT_RATE_WINDOW_MS);
        if (stamps.length >= PLUGIN_EVENT_RATE_PER_MIN) {
          this.eventRate.set(from, stamps);
          this.eventDrops.rate += 1;
          return 0;
        }
        stamps.push(now);
        this.eventRate.set(from, stamps);
      }
      let handled = 0;
      // 1) 既有插件订阅：异常写该插件日志，旧逻辑保留。
      for (const sub of [...(this.eventSubs.get(topic) || [])]) {
        try {
          sub.fn(payload);
          handled += 1;
        } catch (error) {
          this.writeLog(sub.pluginId, `事件回调异常：${error.message}`);
        }
      }
      // 2) 宿主订阅：只观测插件来源事件（宿主 2 参调用保持旧行为，不命中宿主订阅）。
      if (fromPlugin) {
        const hostSubs = [...(this.hostSubs.get(topic) || [])];
        let hostHandled = 0;
        if (hostSubs.length) {
          this.hostDispatching = true;
          try {
            for (const sub of hostSubs) {
              try {
                sub.fn({ topic, source: from, at: now, payload });
                hostHandled += 1;
              } catch (error) {
                this.log(`[host-event] ${topic} 回调异常：${error && error.message ? error.message : String(error)}`);
              }
            }
          } finally {
            this.hostDispatching = false;
          }
        }
        handled += hostHandled;
        // 仅当有宿主订阅成功投递（≥1）时记录元数据；只存主题/来源/时间/字节数。
        if (hostHandled > 0) {
          this.eventLog.push({ topic, source: from, at: now, bytes });
          if (this.eventLog.length > HOST_EVENT_LOG) this.eventLog.splice(0, this.eventLog.length - HOST_EVENT_LOG);
        }
      }
      return handled;
    } finally {
      this.emitDepth -= 1;
    }
  }
  writeLog(id, message) {
    const line = `${new Date().toISOString()} ${message}\n`;
    try {
      const file = path.join(this.logDir, `${id}.log`);
      if (fs.existsSync(file) && fs.statSync(file).size > MAX_LOG) fs.truncateSync(file, 0);
      fs.appendFileSync(file, line, "utf8");
    } catch {
      /* 日志不可写不影响运行 */
    }
    this.log(`[plugin:${id}] ${message}`);
  }

  /** 删除某插件的日志文件（卸载 / 开发收件箱移除时清理）；只认 logDir 下的 `<id>.log`，不误删其他插件。 */
  dropLog(id) {
    if (typeof id !== "string" || !id || id === "." || id === ".." || /[\\/]/.test(id)) return false;
    const dir = path.resolve(this.logDir);
    const file = path.resolve(dir, `${id}.log`);
    if (path.dirname(file) !== dir) return false;
    try {
      fs.unlinkSync(file);
      return true;
    } catch {
      return false;
    }
  }

  debug() {
    return {
      policy: this.policy,
      installed: this.list(),
      store: this.state(),
      enabled: [...this.sandboxes.keys()],
      poisoned: [...this.poisoned],
      poisonLeaks: this.poisonLeaks,
      devInbox: this.devInbox,
      dev: this.list().filter((p) => p.dev).map((p) => ({ id: p.id, enabled: p.enabled, dir: p.dir, lastError: p.lastError })),
      contributions: this.contributions().map((c) => ({ key: c.key, label: c.label, enabled: c.enabled })),
    };
  }

  dispose() {
    for (const [id, sandbox] of this.sandboxes) {
      try {
        sandbox.dispose();
      } catch (error) {
        this.log(`[plugin] ${id} 退出来不及释放：${error.message}`);
      }
    }
    this.sandboxes.clear();
    for (const map of this.timers.values()) for (const handle of map.values()) clearTimeout(handle);
    this.timers.clear();
    this.eventSubs.clear();
    this.settingsSubs.clear();
    this.trayItems.clear();
    if (this.devInboxTimer) clearTimeout(this.devInboxTimer);
    this.devInboxTimer = null;
    if (this.devInboxWatcher) {
      try { this.devInboxWatcher.close(); } catch { /* 退出时尽力 */ }
      this.devInboxWatcher = null;
    }
    for (const entry of this.dev.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.sandbox && !entry.poisoned) {
        try { entry.sandbox.dispose(); } catch { /* 退出时尽力 */ }
      }
      this.unwatchDev(entry);
    }
    this.dev.clear();
  }
}

Object.assign(
  PluginManager.prototype,
  require("./settings.js"),
  require("./tasks.js"),
  require("./dev.js"),
  require("./host-api.js"),
  require("./storage.js"),
);

module.exports = { PluginManager, MAX_ENABLED };
