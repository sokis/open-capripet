// W3 统一贡献索引：把插件的「声明面」与「运行态」汇总成只读、可过滤、无敏感字段的视图。
// 只读取 manager 的公开字段/方法（list / hasCommand / trayItems / itemsOf / eventSubs /
// commandHandlers / listTasks / runtime / hostSubscriptions / eventLog / eventDrops /
// lifecycleVersion），不修改任何状态；manager.contributionIndex(filter) 委托到这里。
"use strict";

const INDEX_KINDS = Object.freeze(["panel", "settings", "command", "botTool", "tray", "event", "task"]);
const MAX_LABEL = 120;
const MAX_LAST_ERROR = 200;
const MAX_PLUGIN_ID = 64;
const MAX_RECENT_EVENTS = 20;

/** 文本只做轻量清洗/截断：去控制字符、压空白；不改变正常标签。 */
function text(value, max) {
  const s = String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? s.slice(0, max) : s;
}

/** 来源：显式 source 优先（manual/inbox/builtin）；否则 builtin ? builtin : installed。 */
function sourceOf(p) {
  return typeof p.source === "string" && p.source ? p.source : (p.builtin ? "builtin" : "installed");
}

function tierOf(p) {
  if (typeof p.tier === "string" && p.tier) return p.tier;
  return p.builtin ? "core" : "opt-in";
}

function emptyCounts() {
  return {
    panels: 0, settings: 0, commands: 0, commandHandlers: 0, botTools: 0,
    trayItems: 0, eventSubscriptions: 0, tasks: 0, openTasks: 0, timers: 0, storageKeys: 0,
  };
}

/** 过滤归一化：kind 可为 string 或 string[]（去重、只认 INDEX_KINDS）；pluginId 非空 ≤64；未知 key 忽略。 */
function normalizeFilter(filter) {
  const bad = (message) => ({ ok: false, error: "E_INDEX_FILTER", message });
  if (filter === undefined || filter === null) return { ok: true, value: { kind: null, pluginId: null } };
  if (typeof filter !== "object" || Array.isArray(filter)) return bad("filter 必须是对象");
  let kind = null;
  if (filter.kind !== undefined && filter.kind !== null) {
    const raw = typeof filter.kind === "string" ? [filter.kind]
      : (Array.isArray(filter.kind) ? filter.kind : null);
    if (!raw) return bad("kind 必须是字符串或字符串数组");
    const seen = new Set();
    const out = [];
    for (const k of raw) {
      if (typeof k !== "string" || !INDEX_KINDS.includes(k)) {
        return bad(`未知的贡献类型：${typeof k === "string" ? k.slice(0, 40) : typeof k}`);
      }
      if (!seen.has(k)) { seen.add(k); out.push(k); }
    }
    kind = out.length ? out : null;
  }
  let pluginId = null;
  if (filter.pluginId !== undefined && filter.pluginId !== null) {
    if (typeof filter.pluginId !== "string" || filter.pluginId.trim() === "" || filter.pluginId.length > MAX_PLUGIN_ID) {
      return bad(`pluginId 必须是非空字符串且不超过 ${MAX_PLUGIN_ID} 字符`);
    }
    pluginId = filter.pluginId;
  }
  return { ok: true, value: { kind, pluginId } };
}

/** 命令是否已注册：优先 manager.hasCommand（真实实现还检查运行态），否则回退 commandHandlers。 */
function makeCommandCheck(manager) {
  if (typeof manager.hasCommand === "function") {
    return (pluginId, command) => {
      try { return manager.hasCommand(pluginId, command) === true; } catch { return false; }
    };
  }
  const set = new Set();
  const handlers = manager.commandHandlers;
  if (handlers && typeof handlers.forEach === "function") {
    for (const [key, entry] of handlers) {
      // commandHandlers 的 key 就是 `${pluginId}:${command}`。
      if (typeof key === "string" && key && entry) set.add(key);
    }
  }
  return (pluginId, command) => set.has(`${pluginId}:${command}`);
}

/** 托盘项只取运行时注册表（停用后 clearRuntime 清空 → 条目自然消失）；顺序按 itemsOf/Map 插入序。 */
function trayItemsOf(manager, pluginId) {
  if (typeof manager.itemsOf === "function") {
    try {
      const list = manager.itemsOf(pluginId);
      if (Array.isArray(list)) return list;
    } catch { /* 回退 trayItems */ }
  }
  const map = manager.trayItems;
  if (map && typeof map.get === "function") {
    const items = map.get(pluginId);
    if (items && typeof items.values === "function") {
      try { return [...items.values()]; } catch { return []; }
    }
  }
  return [];
}

/** 该插件在 eventSubs 中订阅的主题：去重 + 按 topic 排序。 */
function eventTopicsOf(manager, pluginId) {
  const topics = new Set();
  const map = manager.eventSubs;
  if (map && typeof map.forEach === "function") {
    for (const [topic, subs] of map) {
      if (typeof topic !== "string" || !topic) continue;
      let matched = false;
      if (subs && typeof subs[Symbol.iterator] === "function") {
        for (const sub of subs) {
          if (sub && sub.pluginId === pluginId) { matched = true; break; }
        }
      }
      if (matched) topics.add(topic);
    }
  }
  return [...topics].sort();
}

function runtimeOf(manager, pluginId) {
  if (typeof manager.runtime !== "function") return {};
  try {
    const rt = manager.runtime(pluginId);
    return rt && typeof rt === "object" ? rt : {};
  } catch { return {}; }
}

function allTasksOf(manager) {
  if (typeof manager.listTasks !== "function") return [];
  try {
    const tasks = manager.listTasks();
    return Array.isArray(tasks) ? tasks : [];
  } catch { return []; }
}

/** 宿主订阅：只回 {topic,count}（绝不含 fn/label），按 topic 排序；manager 无此方法时容错为空。 */
function readHostSubscriptions(manager) {
  let raw = [];
  if (typeof manager.hostSubscriptions === "function") {
    try { raw = manager.hostSubscriptions(); } catch { raw = []; }
  }
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const sub of raw) {
    if (!sub || typeof sub.topic !== "string" || !sub.topic) continue;
    const count = Number(sub.count);
    out.push({ topic: sub.topic, count: Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0 });
  }
  out.sort((a, b) => (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0));
  return out;
}

/** 最近事件只回元数据（新→旧，≤20）；绝不透传 payload 原文。 */
function readRecentEvents(manager) {
  const log = Array.isArray(manager.eventLog) ? manager.eventLog : [];
  const out = [];
  for (const e of log.slice(-MAX_RECENT_EVENTS).reverse()) {
    if (!e || typeof e !== "object") continue;
    out.push({
      topic: typeof e.topic === "string" ? e.topic : "",
      source: typeof e.source === "string" ? e.source : "",
      at: Number.isFinite(Number(e.at)) ? Number(e.at) : 0,
      bytes: Number.isFinite(Number(e.bytes)) ? Number(e.bytes) : 0,
    });
  }
  return out;
}

function readEventDrops(manager) {
  const d = manager.eventDrops && typeof manager.eventDrops === "object" ? manager.eventDrops : {};
  const n = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : 0; };
  return { rate: n(d.rate), size: n(d.size), depth: n(d.depth), acl: n(d.acl), loop: n(d.loop) };
}

/**
 * 构建统一贡献索引。
 * @param {object} manager 插件管理器（只读公开字段/方法）
 * @param {object} [filter] { kind?: string|string[], pluginId?: string }
 * @returns {object} 契约 §3.1 的索引；非法 filter → E_INDEX_FILTER；list() 抛错 → E_INDEX。
 */
function buildContributionIndex(manager, filter) {
  const normalized = normalizeFilter(filter);
  if (!normalized.ok) return normalized;
  const f = normalized.value;
  if (!manager || typeof manager !== "object" || typeof manager.list !== "function") {
    return { ok: false, error: "E_INDEX" };
  }
  let plugins;
  try {
    plugins = manager.list();
  } catch {
    return { ok: false, error: "E_INDEX" };
  }
  if (!Array.isArray(plugins)) plugins = [];

  const hasCommand = makeCommandCheck(manager);
  const allTasks = allTasksOf(manager);
  const kinds = f.kind ? new Set(f.kind) : null;
  const items = [];
  const bySource = [];

  for (const p of plugins) {
    if (!p || typeof p.id !== "string" || !p.id) continue;
    if (f.pluginId && p.id !== f.pluginId) continue;
    const pluginId = p.id;
    const pluginName = text(p.name || p.id, 80) || pluginId;
    const source = sourceOf(p);
    const enabled = p.enabled === true;
    const lastError = p.lastError ? text(p.lastError, MAX_LAST_ERROR) : null;
    const counts = emptyCounts();
    const srcItems = [];
    const emit = (kind, item) => {
      if (kinds && !kinds.has(kind)) return;
      srcItems.push({
        id: item.id, kind, pluginId, pluginName, source, enabled,
        label: item.label, state: item.state, detail: item.detail,
      });
      if (kind === "panel") counts.panels += 1;
      else if (kind === "settings") counts.settings += 1;
      else if (kind === "command") {
        counts.commands += 1;
        if (item.detail && item.detail.handler === true) counts.commandHandlers += 1;
      } else if (kind === "botTool") counts.botTools += 1;
      else if (kind === "tray") counts.trayItems += 1;
      else if (kind === "event") counts.eventSubscriptions += 1;
      else if (kind === "task") {
        counts.tasks += 1;
        if (item.state === "open") counts.openTasks += 1;
      }
    };

    // 1) panel —— 声明项：停用后保留，state=disabled。
    for (const panel of Array.isArray(p.panel) ? p.panel : []) {
      if (!panel || typeof panel !== "object") continue;
      const panelId = panel.id == null ? "" : String(panel.id);
      if (!panelId) continue;
      emit("panel", {
        id: `panel:${pluginId}:${panelId}`,
        label: text(panel.label || panelId, MAX_LABEL) || panelId,
        state: enabled ? "available" : "disabled",
        detail: {
          kind: typeof panel.kind === "string" && panel.kind ? panel.kind : "info",
          zone: typeof panel.zone === "string" && panel.zone ? panel.zone : "pet",
        },
      });
    }

    // 2) settings —— 只列键/标签/类型；绝不读 values。
    for (const field of Array.isArray(p.settings) ? p.settings : []) {
      if (!field || typeof field !== "object") continue;
      const key = field.key == null ? "" : String(field.key);
      if (!key) continue;
      emit("settings", {
        id: `settings:${pluginId}:${key}`,
        label: text(field.label || key, MAX_LABEL) || key,
        state: enabled ? "available" : "disabled",
        detail: { key, type: typeof field.type === "string" && field.type ? field.type : "text" },
      });
    }

    const contributions = p.contributions && typeof p.contributions === "object" ? p.contributions : {};

    // 3) command —— 声明数 vs 已注册数（handler 运行态）。
    for (const c of Array.isArray(contributions.commands) ? contributions.commands : []) {
      if (!c || typeof c !== "object") continue;
      const commandId = c.id == null ? "" : String(c.id);
      if (!commandId) continue;
      const handler = hasCommand(pluginId, commandId);
      emit("command", {
        id: `command:${pluginId}:${commandId}`,
        label: text(c.label || commandId, MAX_LABEL) || commandId,
        state: !enabled ? "disabled" : handler ? "registered" : "unregistered",
        detail: { command: commandId, handler },
      });
    }

    // 4) botTool —— 只列声明 + 是否注册；不含 parameters/description 原文。
    for (const tool of Array.isArray(contributions.botTools) ? contributions.botTools : []) {
      if (!tool || typeof tool !== "object") continue;
      const toolId = tool.id == null ? "" : String(tool.id);
      if (!toolId) continue;
      const command = typeof tool.command === "string" ? tool.command : "";
      const registered = enabled && !!command && hasCommand(pluginId, command);
      emit("botTool", {
        id: `botTool:${pluginId}:${toolId}`,
        label: text(tool.label || toolId, MAX_LABEL) || toolId,
        state: !enabled ? "disabled" : registered ? "registered" : "unregistered",
        detail: { command },
      });
    }

    // 5) tray —— 运行时注册表：停用后消失；只列 id/label/enabled。
    for (const item of trayItemsOf(manager, pluginId)) {
      if (!item || typeof item !== "object") continue;
      const itemId = item.id == null ? "" : String(item.id);
      if (!itemId) continue;
      emit("tray", {
        id: `tray:${pluginId}:${itemId}`,
        label: text(item.label || itemId, MAX_LABEL) || itemId,
        state: item.enabled === false ? "disabled" : "registered",
        detail: { enabled: item.enabled !== false },
      });
    }

    // 6) event —— 当前订阅的主题（运行时注册表，停用后消失）。
    for (const topic of eventTopicsOf(manager, pluginId)) {
      emit("event", {
        id: `event:${pluginId}:${topic}`,
        label: topic,
        state: "subscribed",
        detail: { topic },
      });
    }

    // 7) task —— 任务数据不受停用清理（保留 open/done/failed）；按 listTasks 顺序。
    for (const task of allTasks) {
      if (!task || task.pluginId !== pluginId || task.id == null || task.id === "") continue;
      const status = typeof task.status === "string" && task.status ? task.status : "open";
      emit("task", {
        id: `task:${task.id}`,
        label: text(task.title || task.id, MAX_LABEL) || String(task.id),
        state: status,
        detail: { status, dueAt: task.dueAt ?? null, createdAt: task.createdAt ?? null },
      });
    }

    // kind 过滤时只保留「有匹配条目」的来源；无 kind 过滤（含仅 pluginId）时保留每个匹配插件。
    if (kinds && srcItems.length === 0) continue;

    // timers/storageKeys 是来源运行态事实，不对应任何 kind：按 kind 过滤时随过滤结果归零，
    // 只按 pluginId 过滤（或不按 kind）时保留（与「host* 仍全局」的显式例外相对）。
    if (!kinds) {
      const rt = runtimeOf(manager, pluginId);
      const timers = Number(rt.timers);
      counts.timers = Number.isFinite(timers) && timers > 0 ? Math.trunc(timers) : 0;
      counts.storageKeys = Array.isArray(rt.storageKeys) ? rt.storageKeys.length : 0;
    }

    items.push(...srcItems);
    bySource.push({
      pluginId, pluginName, source, builtin: p.builtin === true, tier: tierOf(p),
      enabled, lastError, counts,
    });
  }

  const hostSubscriptions = readHostSubscriptions(manager);
  const recentEvents = readRecentEvents(manager);
  let hostSubscribers = 0;
  for (const sub of hostSubscriptions) hostSubscribers += sub.count;
  const total = (key) => bySource.reduce((n, s) => n + (s.counts[key] || 0), 0);
  const summary = {
    sources: bySource.length,
    enabledSources: bySource.filter((s) => s.enabled).length,
    panels: total("panels"),
    settings: total("settings"),
    commands: total("commands"),
    commandHandlers: total("commandHandlers"),
    botTools: total("botTools"),
    trayItems: total("trayItems"),
    eventSubscriptions: total("eventSubscriptions"),
    tasks: total("tasks"),
    openTasks: total("openTasks"),
    hostSubscriptions: hostSubscriptions.length,
    hostSubscribers,
    timers: total("timers"),
    storageKeys: total("storageKeys"),
    eventDrops: readEventDrops(manager),
  };

  const lifecycle = Number(manager.lifecycleVersion);
  return {
    ok: true,
    generatedAt: Date.now(),
    lifecycleVersion: Number.isFinite(lifecycle) ? lifecycle : 0,
    filter: { kind: f.kind, pluginId: f.pluginId },
    summary,
    bySource,
    items,
    hostSubscriptions,
    recentEvents,
  };
}

module.exports = { buildContributionIndex, INDEX_KINDS };
