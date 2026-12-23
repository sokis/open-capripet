// body/percept.js — B0.1 身体感知（BodyPercept）：renderer report → host 汇总 → snapshot()/section()。
//
// 数据源：
//   - renderer：1Hz + 状态/动作/故事变化经 `pet:percept` 上报（state/stateForMs/action/drives/warmth/story）；
//   - host：petDrive.query()（detail）、assistant.brief()（emotion/scene/weather/attention/pending/settings）、
//     getSettings（quiet/tempoPreset）、getPluginManager（pluginTasks 计数）、
//     packHost（extensions/story/actions/pack/env，TTL 缓存，别 1Hz 读盘）、memory（threads）。
// 安全：report 只收白名单字段并夹紧；section 只含 digest 文本，不含 internal / 用户原文 / 路径 / 密钥 / 截图。
// 预算：sections.body ≤ 1KB UTF-8（含 stale 前缀）；超限逐步丢可选段，最后按 UTF-8 边界硬截断。
// 新鲜度：renderer report 1Hz + 变化；ageMs > 5000 → 首行 `[stale Ns]`（动态字段只作 last-known）；
//   bootId 变 / reset()（renderer-ready）→ 丢旧快照。
"use strict";

const BODY_PERCEPT_V = 1;
const STALE_MS = 5000;
const MAX_SECTION_BYTES = 1024;
const MAX_REPORT_BYTES = 1024;
const MAX_RAW_REPORT_BYTES = 4096;
const PACK_CACHE_MS = 2000;

const STRIP_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const DROP_ORDER = ["actionCatalog", "pack", "env", "settings", "attention", "threads", "story", "extensions", "weather", "scene", "warmth", "emotion", "action"];
const INTERNAL_KEYS = new Set(["v", "at", "ageMs", "bootId", "capabilityFingerprint"]);

function squash(value) {
  return String(value == null ? "" : value).replace(STRIP_RE, " ").replace(/\s+/g, " ").trim();
}

/** 按 Unicode 码点截断，避免把代理对切成半个字符。 */
function clip(value, max) {
  const s = squash(value);
  if (s.length <= max) return s;
  return Array.from(s).slice(0, max).join("");
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const round3 = (n) => Math.round(n * 1000) / 1000;
const f2 = (n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(2) : "0.00");

function durText(ms) {
  const v = Math.max(0, Number(ms) || 0);
  if (v < 1000) return `${Math.round(v)}ms`;
  if (v < 60000) return `${(v / 1000).toFixed(1)}s`;
  if (v < 3600000) return `${Math.round(v / 60000)}min`;
  return `${(v / 3600000).toFixed(1)}h`;
}

function clockText(ts) {
  const d = new Date(Number(ts));
  if (!Number.isFinite(d.getTime())) return "-";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** report 白名单：只留 9 个 renderer 字段（含 v/bootId），其余一律丢。 */
function sanitizeReport(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const bootId = clip(raw.bootId, 64);
  if (!bootId) return null;
  const state = clip(raw.state, 40);
  if (!state) return null;
  let action = null;
  if (raw.action && typeof raw.action === "object" && !Array.isArray(raw.action)) {
    const id = clip(raw.action.id, 48);
    if (id) action = { id, label: clip(raw.action.label || id, 24) || id };
  }
  const d = raw.drives && typeof raw.drives === "object" && !Array.isArray(raw.drives) ? raw.drives : {};
  const drives = {
    boredom: round3(clamp(d.boredom, 0, 1, 0)),
    patience: round3(clamp(d.patience, 0, 1, 0)),
    withdrawn: d.withdrawn === true,
    annoyed: d.annoyed === true,
    refused: Math.round(clamp(d.refused, 0, 9999, 0)),
  };
  let story = null;
  if (raw.story && typeof raw.story === "object" && !Array.isArray(raw.story)) {
    const key = clip(raw.story.key, 80);
    if (key) {
      const phase = ["playing", "paused", "done"].includes(raw.story.phase) ? raw.story.phase : "playing";
      story = {
        key,
        title: clip(raw.story.title, 40),
        phase,
        index: Math.round(clamp(raw.story.index, 0, 999, 0)),
        total: Math.round(clamp(raw.story.total, 0, 999, 0)),
      };
    }
  }
  const report = {
    v: BODY_PERCEPT_V,
    bootId,
    state,
    stateForMs: raw.stateForMs == null ? null : Math.round(clamp(raw.stateForMs, 0, 7 * 24 * 3600 * 1000, 0)),
    action,
    drives,
    warmth: round3(clamp(raw.warmth, 0, 1, 0)),
    story,
  };
  return Buffer.byteLength(JSON.stringify(report), "utf8") <= MAX_REPORT_BYTES ? report : null;
}

/** 按 UTF-8 边界硬截断，末尾补 …（预留 3 字节）。 */
function truncateUtf8(text, maxBytes) {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  if (maxBytes <= 3) return "";
  const budget = maxBytes - 3;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const b = Buffer.byteLength(ch, "utf8");
    if (used + b > budget) break;
    out += ch;
    used += b;
  }
  return `${out}…`;
}

/**
 * 创建 body 感知聚合器。deps 里的 getAssistant/getPackHost/getMemory/getDrive 都是惰性 getter：
 * 创建顺序上 createChatSession / agentHost 早于 startAssistant，不能在这里提前取对象。
 */
function createBodyPercept(deps = {}) {
  const clock = typeof deps.now === "function" ? deps.now : () => Date.now();
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const packCacheMs = Number.isFinite(Number(deps.packCacheMs)) ? Math.max(0, Number(deps.packCacheMs)) : PACK_CACHE_MS;

  let latest = null;    // sanitize 后的最新 renderer report
  let latestAt = 0;     // 收到时刻（host 时钟）
  let bootId = "";
  let packCache = null;
  let resets = 0;

  const safeGet = (name) => {
    try { return typeof deps[name] === "function" ? deps[name]() : null; } catch { return null; }
  };

  function ingest(raw) {
    try {
      const rawBytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
      if (rawBytes > MAX_RAW_REPORT_BYTES) return false;
      const next = sanitizeReport(raw);
      if (!next) return false;
      if (next.bootId !== bootId) {
        // 新一代 renderer：旧快照立刻作废（不把上一代的 state/drives 合进新快照）。
        latest = null; latestAt = 0; packCache = null; bootId = next.bootId;
      }
      latest = next;
      latestAt = clock();
      return true;
    } catch { return false; }
  }

  /** renderer-ready：丢掉旧快照；可用 payload.bootId 预置下一代（首个 percept 到来前 section() 为空）。 */
  function reset(nextBootId = "") {
    latest = null; latestAt = 0; packCache = null;
    bootId = typeof nextBootId === "string" ? clip(nextBootId, 64) : "";
    resets += 1;
    return true;
  }

  function ageMs(now = clock()) {
    return latest ? Math.max(0, Number(now) - latestAt) : null;
  }

  function driveView() {
    const drive = safeGet("getDrive");
    try { return drive && typeof drive.query === "function" ? (drive.query() || {}) : {}; } catch { return {}; }
  }

  function readBrief(assistant) {
    try { return assistant && typeof assistant.brief === "function" ? assistant.brief() : null; } catch { return null; }
  }

  function storyContext(brief, now) {
    const w = brief && brief.weather;
    const weather = w ? (w.snow ? "snow" : w.storm ? "storm" : w.rain ? "rain" : "clear") : "clear";
    return { scene: brief && brief.scene ? brief.scene : "home", weather, hour: new Date(now).getHours() };
  }

  /**
   * packHost.info() → pack / env digest 视图（B1 第三波）：只留白名单字段，绝不带 identity / targets / paths。
   * 缺 host / 缺 info / info 抛错 → { pack: null, env: null }；缺 env 数据 → env: null。
   */
  function packEnvViews(packHost) {
    let info = null;
    try {
      if (packHost && typeof packHost.info === "function") info = packHost.info();
    } catch (e) {
      log(`[body] packHost.info 失败：${e.message}`);
      return { pack: null, env: null };
    }
    if (!info || typeof info !== "object" || Array.isArray(info)) return { pack: null, env: null };
    const packId = clip(info.packId, 40);
    const pack = packId ? {
      id: packId,
      name: clip(info.packName || info.packId, 30) || packId,
      skin: clip(info.skinId, 40),
      language: clip(info.language, 20),
    } : null;
    const envs = Array.isArray(info.envs) ? info.envs : [];
    const hasEnvData = Array.isArray(info.envs) || Array.isArray(info.activeEnvIds)
      || info.manualEnv !== undefined || Array.isArray(info.disabledEnvs);
    if (!hasEnvData) return { pack, env: null };
    const activeIds = Array.isArray(info.activeEnvIds)
      ? info.activeEnvIds
      : envs.filter((e) => e && e.active === true).map((e) => e.id);
    const active = [];
    for (const e of envs) {
      if (!e || typeof e !== "object" || !activeIds.includes(e.id)) continue;
      const id = clip(e.id, 40);
      if (!id || active.some((x) => x.id === id)) continue;
      active.push({ id, name: clip(e.name || e.id, 24) || id });
      if (active.length >= 6) break;
    }
    const disabled = (Array.isArray(info.disabledEnvs) ? info.disabledEnvs : [])
      .map((x) => clip(x, 40)).filter(Boolean).slice(0, 10);
    const env = { active, manual: info.manualEnv ? (clip(info.manualEnv, 40) || null) : null, disabled };
    return { pack, env };
  }

  /** packHost 的 extensionList/storyLibrary/actions/info 会读盘：TTL 缓存（默认 2s），换 bootId / reset 清空。 */
  function readPack(now, brief) {
    const packHost = safeGet("getPackHost");
    if (!packHost) return { at: now, enabled: [], stories: [], actionCount: null, states: [], actions: [], pack: null, env: null };
    if (packCache && packCache.owner === packHost && now >= packCache.at && now - packCache.at < packCacheMs) return packCache;
    let enabled = [];
    let stories = [];
    let actionCount = null;
    let states = [];
    let actions = [];
    const views = packEnvViews(packHost);
    try {
      if (typeof packHost.extensionList === "function") {
        enabled = (packHost.extensionList() || [])
          .filter((e) => e && e.enabled === true)
          .map((e) => ({ id: clip(e.id, 40), name: clip(e.name || e.id, 24) || clip(e.id, 40) }))
          .filter((e) => e.id)
          .slice(0, 16);
      }
    } catch (e) { log(`[body] extensionList 失败：${e.message}`); }
    try {
      if (typeof packHost.storyLibrary === "function") stories = packHost.storyLibrary(storyContext(brief, now)) || [];
    } catch (e) { log(`[body] storyLibrary 失败：${e.message}`); }
    try {
      if (typeof packHost.actions === "function") {
        const list = packHost.actions() || [];
        actionCount = list.length;
        actions = list.slice(0, 200).map((a) => ({
          id: clip(a && a.id, 60),
          label: clip((a && a.label) || (a && a.id), 40),
          states: Array.isArray(a && a.states) ? a.states.slice(0, 20).map((x) => clip(x, 40)) : [],
        }));
      }
    } catch (e) { log(`[body] actions 失败：${e.message}`); }
    try {
      const cfg = packHost.config || null;
      if (cfg && cfg.animations && typeof cfg.animations === "object") states = Object.keys(cfg.animations).slice(0, 200);
    } catch { states = []; }
    packCache = { owner: packHost, at: now, enabled, stories, actionCount, states, actions, pack: views.pack, env: views.env };
    return packCache;
  }

  function emotionView(brief) {
    const e = brief && brief.emotion;
    if (!e || typeof e !== "object") return null;
    const manual = brief.mood && brief.mood.manual ? clip(brief.mood.manual, 32) : null;
    return {
      key: clip(e.key, 32) || "neutral",
      label: clip(e.label, 20) || clip(e.key, 32) || "未知",
      valence: round3(clamp(e.valence, -1, 1, 0)),
      arousal: round3(clamp(e.arousal, 0, 1, 0)),
      source: manual ? "manual" : (clip(e.source, 20) || "baseline"),
      manual,
    };
  }

  function sceneView(brief) {
    if (!brief || typeof brief.scene !== "string" || !brief.scene) return null;
    return {
      id: clip(brief.scene, 32),
      label: clip(brief.sceneLabel, 20) || clip(brief.scene, 32),
      reason: clip(brief.sceneReason, 24) || "-",
      confidence: round3(clamp(brief.sceneConfidence, 0, 1, 0)),
      manual: brief.manual === true,
    };
  }

  function weatherView(brief) {
    const w = brief && brief.weather;
    if (!w || typeof w !== "object") return null;
    const temp = w.temp !== null && w.temp !== undefined && Number.isFinite(Number(w.temp)) ? Math.round(Number(w.temp)) : null;
    return { desc: clip(w.desc, 20) || "未知", temp, rain: w.rain === true, snow: w.snow === true };
  }

  function attentionView(brief) {
    const a = brief && brief.attention;
    return { quietUntil: Math.max(0, Math.round(Number(a && a.quietUntil) || 0)) };
  }

  /**
   * 设置偏好摘要（B1）：主 settings 提供 quiet / tempoPreset，assistant.brief().settings 提供
   * autoScene / frontmostApp / notifications。任何一侧缺失都退安全默认值（不抛、不崩）。
   */
  function settingsView(brief) {
    const pet = safeGet("getSettings");
    const s = pet && typeof pet === "object" ? pet : {};
    const a = brief && brief.settings && typeof brief.settings === "object" ? brief.settings : {};
    const tempo = ["calm", "normal", "lively"].includes(s.tempoPreset) ? s.tempoPreset : "normal";
    return {
      quiet: !!s.quiet,
      tempoPreset: tempo,
      autoScene: a.autoScene !== false,
      frontmostApp: a.frontmostApp !== false,
      notifications: a.notifications !== false,
    };
  }

  /** 插件任务计数（B1）：只数 open 且 pluginId 不以 pack: 开头的插件任务；无 manager 记 0。 */
  function pluginTasksView() {
    const mgr = safeGet("getPluginManager");
    if (!mgr || typeof mgr.listTasks !== "function") return 0;
    try {
      return (mgr.listTasks() || []).filter((t) => t && t.status === "open"
        && typeof t.pluginId === "string" && t.pluginId && !t.pluginId.startsWith("pack:")).length;
    } catch { return 0; }
  }

  /** pending 只计数，不带标题（用户原文不进 digest）。 */
  function pendingView(assistant, brief) {
    const mgr = safeGet("getPluginManager");
    const hasPluginTasks = !!(mgr && typeof mgr.listTasks === "function");
    if (!assistant && !brief && !hasPluginTasks) return null;
    let cards = null;
    let reminders = null;
    let notes = null;
    if (brief && Array.isArray(brief.pending)) cards = brief.pending.length;
    else if (assistant && typeof assistant.listCards === "function") {
      try { cards = (assistant.listCards() || []).filter((x) => x && !["done", "dismissed"].includes(x.status)).length; } catch { cards = null; }
    }
    if (assistant && typeof assistant.listEvents === "function") {
      try { reminders = (assistant.listEvents() || []).filter((e) => e && e.enabled !== false).length; } catch { reminders = null; }
    }
    if (assistant && typeof assistant.listNotes === "function") {
      try { notes = (assistant.listNotes() || []).length; } catch { notes = null; }
    }
    if (cards == null && reminders == null && notes == null && !hasPluginTasks) return null;
    return {
      cards: cards == null ? 0 : cards,
      reminders: reminders == null ? 0 : reminders,
      notes: notes == null ? 0 : notes,
      pluginTasks: pluginTasksView(),
    };
  }

  /** threads 只计数；memory 关闭 / 不可用时返回 null。 */
  function threadsView(now) {
    const mem = safeGet("getMemory");
    if (!mem || typeof mem.threads !== "function") return null;
    let list;
    try { list = mem.threads() || []; } catch { return null; }
    const open = list.filter((t) => t && t.status === "open").length;
    let due = 0;
    try {
      if (typeof mem.dueThreads === "function") due = (mem.dueThreads(now) || []).length;
      else due = list.filter((t) => t && t.status === "open" && Number(t.followUpAt) > 0 && Number(t.followUpAt) <= now).length;
    } catch { due = 0; }
    return { open, due };
  }

  /** story 来自 renderer report（当前演出）；renderer 停演后回退 storyLibrary 里最近一条 paused 进度。 */
  function storyView(report, stories) {
    const list = Array.isArray(stories) ? stories : [];
    const r = report && report.story;
    if (r) {
      const entry = list.find((s) => s && s.key === r.key) || null;
      return {
        key: clip(r.key, 80),
        title: clip(r.title || (entry && entry.title) || "", 40),
        phase: r.phase,
        index: r.index,
        total: r.total || (entry && Number(entry.total)) || 0,
        available: entry ? entry.available !== false : false,
      };
    }
    let paused = null;
    for (const s of list) {
      if (!s || !s.progress || s.progress.status !== "paused") continue;
      if (!paused || Number(s.progress.updatedAt) > Number(paused.progress.updatedAt)) paused = s;
    }
    if (!paused) return null;
    return {
      key: clip(paused.key, 80),
      title: clip(paused.title, 40),
      phase: "paused",
      index: Math.round(clamp(paused.progress.beat, 0, 999, 0)),
      total: Math.round(clamp(paused.total, 0, 999, 0)),
      available: paused.available !== false,
    };
  }

  function cleanAction(a) {
    if (!a || typeof a !== "object") return null;
    return {
      id: clip(a.id, 60),
      label: clip(a.label || a.id, 40),
      states: Array.isArray(a.states) ? a.states.slice(0, 20).map((x) => clip(x, 40)) : [],
    };
  }

  function cleanPoint(p) {
    if (!p || typeof p !== "object") return null;
    const x = Number(p.x);
    const y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  }

  function cleanDriving(d) {
    if (!d || typeof d !== "object") return null;
    return { mode: d.mode ? clip(d.mode, 20) : null, status: clip(d.status, 20) || "idle", at: Math.round(Number(d.at) || 0) };
  }

  function cleanLastInteract(i) {
    if (!i || typeof i !== "object") return null;
    return { kind: clip(i.kind, 20) || "click", at: Math.round(Number(i.at) || 0) };
  }

  /** 全量快照：digest + detail + internal（internal 只给 host；detailView() 会剥掉）。 */
  function snapshot(now = clock()) {
    const t = Number.isFinite(Number(now)) ? Number(now) : clock();
    const drive = driveView();
    const assistant = safeGet("getAssistant");
    const brief = readBrief(assistant);
    const packState = readPack(t, brief);
    const enabled = Array.isArray(packState.enabled) ? packState.enabled : [];
    const states = Array.isArray(drive.states) && drive.states.length
      ? drive.states.slice(0, 200).map((s) => clip(s, 40)) : (packState.states || []);
    const actions = Array.isArray(drive.actions) && drive.actions.length
      ? drive.actions.slice(0, 200).map(cleanAction).filter(Boolean) : (packState.actions || []);
    const display = drive.display && typeof drive.display === "object" ? drive.display : null;
    return {
      // ── digest ──
      state: latest ? latest.state : (typeof drive.state === "string" && drive.state ? drive.state : null),
      stateForMs: latest ? latest.stateForMs : null,
      action: latest ? latest.action : null,
      drives: latest ? latest.drives : null,
      warmth: latest ? latest.warmth : null,
      emotion: emotionView(brief),
      scene: sceneView(brief),
      weather: weatherView(brief),
      attention: attentionView(brief),
      extensions: { enabled },
      story: storyView(latest, packState.stories),
      settings: settingsView(brief),
      pending: pendingView(assistant, brief),
      threads: threadsView(t),
      actionCatalog: packState.actionCount == null ? null : { count: packState.actionCount },
      pack: packState.pack || null,
      env: packState.env || null,
      // ── detail（pet_query）──
      states,
      actions,
      pos: cleanPoint(drive.pos),
      size: drive.size && Number.isFinite(Number(drive.size.w)) && Number.isFinite(Number(drive.size.h))
        ? { w: Number(drive.size.w), h: Number(drive.size.h) } : null,
      display,
      cursor: cleanPoint(drive.cursor),
      driving: cleanDriving(drive.driving),
      lastInteract: cleanLastInteract(drive.lastInteract),
      // ── internal（host 自用；永不进 prompt）──
      at: t,
      ageMs: latest ? Math.max(0, t - latestAt) : null,
      bootId,
      v: BODY_PERCEPT_V,
    };
  }

  /** pet_query.body：digest + detail，不含 internal（返回值会进模型上下文）。 */
  function detailView(now = clock()) {
    const full = snapshot(now);
    const out = {};
    for (const key of Object.keys(full)) if (!INTERNAL_KEYS.has(key)) out[key] = full[key];
    return out;
  }

  function storyPhase(phase) {
    return phase === "paused" ? "已暂停" : phase === "done" ? "已播完" : "播放中";
  }

  function sectionUnits(s, now) {
    const units = [];
    const add = (key, text, line) => units.push({ key, text, line });
    add("head", `【身体】${clip(s.state || "未知", 40) || "未知"}${s.stateForMs != null ? ` ${durText(s.stateForMs)}` : ""}`, 0);
    add("action", `动作 ${s.action ? clip(s.action.label || s.action.id, 24) || "无" : "无"}`, 0);
    if (s.drives) {
      const d = s.drives;
      let text = `无聊 ${f2(d.boredom)} / 耐心 ${f2(d.patience)}（${d.annoyed ? "烦躁" : "未过刺激"}${d.withdrawn ? "，抽离" : ""}）`;
      if (d.refused > 0) text += ` / 已拒绝 ${d.refused}`;
      add("drives", text, 0);
    }
    if (s.warmth != null) add("warmth", `亲近 ${f2(s.warmth)}`, 0);
    if (s.emotion) {
      add("emotion", `情绪 ${s.emotion.label || s.emotion.key}（valence ${f2(s.emotion.valence)} / arousal ${f2(s.emotion.arousal)}）`, 1);
    }
    if (s.scene) {
      add("scene", `场景 ${s.scene.label || s.scene.id}（置信 ${f2(s.scene.confidence)}${s.scene.reason && s.scene.reason !== "-" ? `，${s.scene.reason}` : ""}）`, 1);
    }
    if (s.weather) {
      add("weather", `天气 ${s.weather.desc || "未知"}${s.weather.temp != null ? ` ${s.weather.temp}°` : ""}${s.weather.rain ? " 雨" : ""}${s.weather.snow ? " 雪" : ""}`, 1);
    }
    if (s.settings) {
      const st = s.settings;
      add("settings", `偏好 安静 ${st.quiet ? "开" : "关"} · 节奏 ${st.tempoPreset || "normal"} · 自动场景 ${st.autoScene ? "开" : "关"} · 前台感知 ${st.frontmostApp ? "开" : "关"} · 通知 ${st.notifications ? "开" : "关"}`, 2);
    }
    if (s.extensions) {
      const list = s.extensions.enabled || [];
      const names = [];
      let chars = 0;
      for (const e of list) {
        const name = e.name || e.id;
        if (names.length >= 4 || chars + name.length > 40) break;
        names.push(name); chars += name.length;
      }
      const extra = list.length - names.length;
      add("extensions", `DLC 已启用 ${list.length}${names.length ? `（${names.join("、")}${extra > 0 ? ` 等 ${list.length} 个` : ""}）` : ""}`, 2);
    }
    if (s.pack) {
      const p = s.pack;
      const meta = [];
      if (p.skin) meta.push(`皮肤 ${p.skin}`);
      if (p.language) meta.push(`语言 ${p.language}`);
      add("pack", `宠物包 ${p.name || p.id}${meta.length ? `（${meta.join(" · ")}）` : ""}`, 2);
    }
    if (s.env) {
      const e = s.env;
      const names = (e.active || []).map((x) => x.name || x.id).filter(Boolean);
      let text = `情境 ${names.length ? names.join("、") : "无"}`;
      if (e.manual) text += "（手动）";
      if ((e.disabled || []).length) text += ` · 停用 ${e.disabled.length}`;
      add("env", text, 2);
    }
    if (s.story) {
      const st = s.story;
      const total = st.total || 0;
      const pos = Math.min((st.index || 0) + 1, total || 1);
      add("story", `剧情 ${st.title || st.key}（${storyPhase(st.phase)}，${pos}/${total || "?"}）${st.available === false ? " · 当前不可播" : ""}`, 2);
    } else {
      add("story", "剧情 无", 2);
    }
    if (s.pending) add("pending", `待办 ${s.pending.cards} · 提醒 ${s.pending.reminders} · 随手记 ${s.pending.notes} · 插件任务 ${s.pending.pluginTasks || 0}`, 2);
    if (s.threads) add("threads", `后续 ${s.threads.open}（到期 ${s.threads.due}）`, 2);
    if (s.attention && s.attention.quietUntil > now) add("attention", `安静至 ${clockText(s.attention.quietUntil)}`, 2);
    if (s.actionCatalog) add("actionCatalog", `动作目录 ${s.actionCatalog.count} 个`, 2);
    return units;
  }

  function renderUnits(units, dropped) {
    const lines = [[], [], []];
    for (const u of units) if (!dropped.has(u.key)) lines[u.line].push(u.text);
    return `${lines.filter((l) => l.length).map((l) => l.join("；")).join("\n")}。`;
  }

  /** §3.2 digest 文本（只含 digest 字段）；≤1KB UTF-8；无 report → 空串（旧快照已丢）。 */
  function section(now = clock()) {
    const t = Number.isFinite(Number(now)) ? Number(now) : clock();
    if (!latest) return "";
    const s = snapshot(t);
    const age = s.ageMs;
    const stale = age != null && age > STALE_MS;
    const prefix = stale ? `[stale ${Math.floor(age / 1000)}s]\n` : "";
    const budget = MAX_SECTION_BYTES - Buffer.byteLength(prefix, "utf8");
    const units = sectionUnits(s, t);
    const dropped = new Set();
    let text = renderUnits(units, dropped);
    for (const key of DROP_ORDER) {
      if (Buffer.byteLength(text, "utf8") <= budget) break;
      if (!dropped.has(key) && units.some((u) => u.key === key)) {
        dropped.add(key);
        text = renderUnits(units, dropped);
      }
    }
    if (Buffer.byteLength(text, "utf8") > budget) text = truncateUtf8(text, budget);
    let out = prefix + text;
    if (Buffer.byteLength(out, "utf8") > MAX_SECTION_BYTES) out = truncateUtf8(out, MAX_SECTION_BYTES);
    return out;
  }

  return {
    ingest,
    reset,
    snapshot,
    detailView,
    section,
    ageMs,
    bootId: () => bootId,
    report: () => (latest ? JSON.parse(JSON.stringify(latest)) : null),
    debug: () => ({ bootId, hasReport: !!latest, ageMs: latest ? Math.max(0, clock() - latestAt) : null, resets, packCached: !!packCache }),
  };
}

module.exports = { createBodyPercept, MAX_SECTION_BYTES, MAX_REPORT_BYTES, STALE_MS };
