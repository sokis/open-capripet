// body/actuator.js — B0.3 pet_play_action 宿主执行体：目录校验 → pet:cmd action → 等 renderer 即时 ack。
//
// 流程：packHost.findAction(actionId) 校验 → 发 pet:cmd {type:"action", id, source:"agent", requestId}
//       → renderer 的 actFromCommand / playAction 即时结果经新通道 pet:action-result 回 host。
// ack 是「即时结果」，不是 assistant:action-result 的终态账本；等不到（500–800ms）就 accepted:null，不谎报已播。
// requestId 幂等：同一 requestId 只下发一次（重放拿缓存结果 / 同一 pending Promise），重复 ack 忽略。
// 宿主不重做仲裁：cooldown / canPlayOver（canInterrupt）/ arbiter 仍由 renderer 的 act → playAction 决定。
"use strict";

const { createBodyGuide } = require("./guide.js");

const DEFAULT_ACK_TIMEOUT_MS = 650;
const MIN_ACK_TIMEOUT_MS = 20;
const MAX_ACK_TIMEOUT_MS = 5000;
const MAX_SETTLED = 64;
const MAX_ACTION_ID = 64;
const MAX_REQUEST_ID = 80;

/** renderer 的 reason / 旧 code → 稳定 ack code（契约 §3.4：unknown / cooldown / canInterrupt / arbiter）。 */
const CODE_BY_REASON = Object.freeze({
  "unknown-action": "unknown",
  "unknown": "unknown",
  "no-match": "unknown",
  "cooldown": "cooldown",
  "busy": "canInterrupt",
  "tick-arbitration": "arbiter",
  "hourly-cap": "arbiter",
  "no-state": "no-state",
  "reduced-motion": "reduced-motion",
  "not-autonomous": "not-allowed",
  "when": "not-allowed",
  "not-bored": "not-allowed",
});
const KNOWN_CODES = new Set([
  "unknown", "cooldown", "canInterrupt", "arbiter", "no-state", "reduced-motion", "not-allowed", "rejected",
]);
const CODE_MESSAGE = Object.freeze({
  cooldown: "动作还在冷却中，这次没播；过一会儿再试。",
  canInterrupt: "宠物现在正忙（当前动作不可打断 / 优先级更高），这次没播。",
  arbiter: "动作仲裁 / 预算拒绝了这次动作，这次没播。",
  unknown: "没有这个动作 id；先用 capability_search 或 pet_query 的 actions 查目录。",
  "no-state": "这个动作没有可用的状态动画，没法播。",
  "reduced-motion": "系统开启了减少动态效果，这个动作不能播。",
  "not-allowed": "当前来源不允许播放这个动作。",
  rejected: "渲染器拒绝了这次动作。",
});

/** 把 renderer 回来的 code / reason 归一成稳定、非空的 code。 */
function ackCodeFor(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return "rejected";
  if (KNOWN_CODES.has(s)) return s;
  const mapped = CODE_BY_REASON[s];
  if (mapped) return mapped;
  return s.slice(0, 40);
}

// ---------- B1 第三波：宠物包 / 情境的只读视图与切换（只经 packHost 公开方法，不直接读文件）----------
const MAX_ENV_DISABLED = 20;

function plainText(value, max) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}
function errorText(error) {
  return String(error && error.message ? error.message : error || "未知错误").replace(/\s+/g, " ").slice(0, 200);
}
function hostResultOk(r) { return r === true || (!!r && r.ok === true); }

/** 宠物包视图白名单：id/name/version/builtin/active；绝不透传 identity / targets / 磁盘路径。 */
function packListView(list) {
  return (Array.isArray(list) ? list : []).filter((p) => p && typeof p.id === "string" && p.id).slice(0, 60).map((p) => ({
    id: String(p.id).slice(0, 80),
    name: plainText(p.name == null ? p.id : p.name, 60) || String(p.id).slice(0, 80),
    version: plainText(p.version, 24) || "-",
    builtin: p.builtin === true,
    active: p.active === true,
  }));
}
function skinListView(list) {
  return (Array.isArray(list) ? list : []).filter((s) => s && typeof s.id === "string" && s.id).slice(0, 60).map((s) => ({
    id: String(s.id).slice(0, 80),
    name: plainText(s.name == null ? s.id : s.name, 60) || String(s.id).slice(0, 80),
    active: s.active === true,
  }));
}
function packCurrentView(info) {
  const packId = info && typeof info.packId === "string" && info.packId ? info.packId : null;
  return {
    packId,
    packName: plainText(info && info.packName ? info.packName : (packId || ""), 60) || null,
    skinId: info && typeof info.skinId === "string" && info.skinId ? info.skinId : null,
    language: info && typeof info.language === "string" && info.language ? info.language : null,
  };
}
function envListView(envs) {
  return (Array.isArray(envs) ? envs : []).filter((e) => e && typeof e.id === "string" && e.id).slice(0, 60).map((e) => ({
    id: String(e.id).slice(0, 64),
    name: plainText(e.name == null ? e.id : e.name, 60) || String(e.id).slice(0, 64),
    priority: typeof e.priority === "number" && Number.isFinite(e.priority) ? e.priority : 0,
    manual: e.manual === true,
    active: e.active === true,
    disabled: e.disabled === true,
    overrideKeys: Array.isArray(e.overrideKeys) ? e.overrideKeys.map((k) => String(k).slice(0, 40)).slice(0, 20) : [],
  }));
}
function envSnapshot(info) {
  const envs = envListView(info && info.envs);
  return {
    manual: info && typeof info.manualEnv === "string" && info.manualEnv ? info.manualEnv : null,
    disabled: Array.isArray(info && info.disabledEnvs) ? info.disabledEnvs.filter((x) => typeof x === "string").slice(0, 40) : [],
    active: envs.filter((e) => e.active).map((e) => ({ id: e.id, name: e.name })),
    envs,
  };
}

/**
 * @param {{
 *   findAction?: (id: string) => any,
 *   sendAction?: (cmd: Record<string, unknown>) => boolean,
 *   now?: () => number,
 *   timeoutMs?: number,
 *   log?: (message: string) => void,
 * }} [deps]
 */
function createBodyActuator(deps = {}) {
  const findAction = typeof deps.findAction === "function" ? deps.findAction : () => null;
  const sendAction = typeof deps.sendAction === "function" ? deps.sendAction : null;
  const getPackHost = typeof deps.getPackHost === "function" ? deps.getPackHost : () => null;
  const guide = deps.guide ? createBodyGuide(deps.guide) : null;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const rawTimeout = Number(deps.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(MAX_ACK_TIMEOUT_MS, Math.max(MIN_ACK_TIMEOUT_MS, Math.floor(rawTimeout)))
    : DEFAULT_ACK_TIMEOUT_MS;

  /** @type {Map<string, any>} */
  const pending = new Map();
  /** @type {Map<string, any>} */
  const settled = new Map();
  let seq = 0;
  let acceptedCount = 0, rejectedCount = 0, timeouts = 0, duplicates = 0, ignoredAcks = 0, replays = 0;

  function remember(requestId, result) {
    settled.delete(requestId);
    settled.set(requestId, result);
    while (settled.size > MAX_SETTLED) settled.delete(settled.keys().next().value);
  }

  function nextRequestId() {
    seq += 1;
    return `act-${now().toString(36)}-${seq.toString(36)}`;
  }

  /**
   * 播放一个动作 id。返回 { ok, accepted, code, actionId?, requestId? }：
   *   accepted=true 才是真的播了；被拒 accepted=false + code；超时 accepted=null（已下发未确认）。
   * requestId 只供宿主内部重放/测试（模型不传）；传入同一个 requestId 不会重复下发。
   */
  function play(actionId, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const raw = typeof actionId === "string" ? actionId.trim() : "";
    if (!raw || raw.length > MAX_ACTION_ID || /[\u0000-\u001f]/.test(raw)) {
      return Promise.resolve({ ok: false, accepted: false, code: "E_ARGS", message: "actionId 需要是动作目录里的 id（1–64 个字符）" });
    }
    let action = null;
    try { action = findAction(raw) || null; } catch { action = null; }
    if (!action) {
      return Promise.resolve({
        ok: false, accepted: false, code: "unknown", actionId: raw,
        message: "没有这个动作 id；先用 capability_search 查「动作」或 pet_query 看 actions 目录。",
      });
    }
    const given = typeof o.requestId === "string" ? o.requestId.trim().slice(0, MAX_REQUEST_ID) : "";
    const requestId = given || nextRequestId();
    if (settled.has(requestId)) { replays += 1; return Promise.resolve(settled.get(requestId)); }
    const inflight = pending.get(requestId);
    if (inflight) { replays += 1; return inflight.promise; }
    if (!sendAction) {
      const result = { ok: false, accepted: false, code: "E_ACTUATOR_UNAVAILABLE", actionId: raw, requestId };
      remember(requestId, result);
      return Promise.resolve(result);
    }
    let resolveFn;
    const promise = new Promise((resolve) => { resolveFn = resolve; });
    /** @type {any} */
    const entry = { actionId: raw, requestId, timer: null, promise, resolve: resolveFn };
    entry.timer = setTimeout(() => {
      if (pending.get(requestId) !== entry) return;
      pending.delete(requestId);
      timeouts += 1;
      const result = {
        ok: true, accepted: null, code: null, actionId: raw, requestId, timeout: true,
        message: `已下发给渲染器，但 ${timeoutMs}ms 内没收到回执——是否真的播放未知，不要声称已经播放。`,
      };
      remember(requestId, result);
      log(`[body] pet_play_action ack 超时（${timeoutMs}ms）：${raw} ${requestId}`);
      entry.resolve(result);
    }, timeoutMs);
    pending.set(requestId, entry);
    let sent = false;
    try {
      // sendAction 约定：返回 false = 没发出去（无窗口）；undefined / 其他值按已发处理，避免误伤只做记录的调用方。
      sent = sendAction({ type: "action", id: raw, source: "agent", requestId }) !== false;
    } catch (e) {
      log(`[body] pet_play_action 下发失败：${e && e.message ? e.message : e}`);
      sent = false;
    }
    if (!sent && pending.get(requestId) === entry) {
      clearTimeout(entry.timer);
      pending.delete(requestId);
      const result = { ok: false, accepted: false, code: "E_APP_NOT_READY", actionId: raw, requestId };
      remember(requestId, result);
      entry.resolve(result);
    }
    return promise;
  }

  /**
   * renderer 的即时 ack（pet:action-result）。只认当前 pending 的 requestId；
   * 同一 requestId 的重复 ack 不再改结果（幂等）；超时后的迟到 ack 只记 duplicate。
   */
  function ack(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    const requestId = typeof p.requestId === "string" ? p.requestId.trim().slice(0, MAX_REQUEST_ID) : "";
    if (!requestId) return { ok: false, code: "E_ARGS" };
    const prior = settled.get(requestId);
    if (prior) {
      duplicates += 1;
      return { ok: true, duplicate: true, accepted: prior.accepted, code: prior.code };
    }
    const entry = pending.get(requestId);
    if (!entry) {
      ignoredAcks += 1;
      return { ok: true, ignored: true };
    }
    clearTimeout(entry.timer);
    pending.delete(requestId);
    const ok = p.ok === true || p.accepted === true;
    const code = ok ? null : ackCodeFor(p.code != null ? p.code : p.reason);
    const result = ok
      ? { ok: true, accepted: true, code: null, actionId: entry.actionId, requestId }
      : { ok: false, accepted: false, code, actionId: entry.actionId, requestId, message: CODE_MESSAGE[code] || CODE_MESSAGE.rejected };
    if (ok) acceptedCount += 1; else rejectedCount += 1;
    remember(requestId, result);
    entry.resolve(result);
    return { ok: true, accepted: result.accepted, code };
  }

  /** renderer 重载 / 退出：所有还没等到 ack 的请求按 accepted:null 收场（不谎报已播）。 */
  function reset(reason) {
    const ids = [...pending.keys()];
    for (const id of ids) {
      const entry = pending.get(id);
      clearTimeout(entry.timer);
      pending.delete(id);
      const result = {
        ok: true, accepted: null, code: null, actionId: entry.actionId, requestId: id,
        reset: String(reason || "reset").slice(0, 40),
      };
      remember(id, result);
      entry.resolve(result);
    }
    return ids.length;
  }

  function guideStart(id) {
    return guide ? guide.start(id) : { ok: false, code: "E_GUIDE_UNAVAILABLE" };
  }

  function contentHost() {
    try { return getPackHost() || null; } catch { return null; }
  }

  function story(params) {
    const p = params && typeof params === "object" ? params : {};
    const host = contentHost();
    if (!host) return { ok: false, code: "E_APP_NOT_READY" };
    if (p.action === "list") {
      const stories = typeof host.storyLibrary === "function" ? host.storyLibrary() : [];
      return { ok: true, stories: stories.slice(0, 64).map((s) => ({
        key: s.key, title: s.title || s.key, intro: s.intro || "", owner: s.owner || null,
        total: s.total, available: s.available === true, progress: s.progress || null,
      })) };
    }
    if (p.action === "start") {
      const key = typeof p.key === "string" ? p.key.trim() : "";
      if (!key || key.length > 120) return { ok: false, code: "E_ARGS", message: "start 需要剧情 list 返回的完整 key" };
      const result = host.storyStart(key);
      return result && result.ok === false ? { ...result, code: result.code || result.error || "bad-story" } : result;
    }
    if (p.action === "stop") {
      const result = host.storyStop(typeof p.key === "string" && p.key.trim() ? p.key.trim() : undefined);
      return result && result.ok === false ? { ...result, code: result.code || result.error || "story-stop" } : result;
    }
    return { ok: false, code: "E_ARGS", message: "action 只能是 list / start / stop" };
  }

  function extensions(params) {
    const p = params && typeof params === "object" ? params : {};
    const host = contentHost();
    if (!host || typeof host.extensionList !== "function") return { ok: false, code: "E_APP_NOT_READY" };
    const list = host.extensionList().map((ext) => ({ id: ext.id, name: ext.name || ext.id, enabled: ext.enabled === true }));
    if (p.action === "list") return { ok: true, extensions: list };
    if (p.action !== "detail") return { ok: false, code: "E_ARGS", message: "action 只能是 list / detail" };
    const id = typeof p.id === "string" ? p.id.trim() : "";
    if (!id || id.length > 64) return { ok: false, code: "E_ARGS", message: "detail 需要资料片 list 返回的 id" };
    if (!list.some((ext) => ext.id === id && ext.enabled)) return { ok: false, code: "not-enabled", message: "资料片不存在或尚未启用" };
    const detail = host.extensionDetail(id);
    if (!detail || detail.ok === false) return { ok: false, code: (detail && (detail.code || detail.error)) || "not-enabled" };
    return {
      ok: true, id: detail.id, name: detail.name, intro: detail.intro || "", actions: detail.actions || [],
      storyKey: detail.storyKey || null,
      story: detail.story ? {
        title: detail.story.title || null, total: detail.story.total,
        ...(detail.story.progress ? { progress: detail.story.progress } : {}), available: detail.story.available === true,
      } : null,
    };
  }

  /**
   * B1：启停资料片（事务，复用 packHost.setExtensionEnabled 的回滚语义）。
   * 同值幂等；参数错 E_ARGS；无 host / 未知 id / 切换失败 E_EXTENSION（失败带 rolledBack）。
   * 不抛未捕获异常：工具层拿结果判断，失败时不得谎报已切换。
   */
  async function extensionSet(id, enabled) {
    const rawId = typeof id === "string" ? id.trim() : "";
    if (!rawId || rawId.length > MAX_ACTION_ID || /[\u0000-\u001f]/.test(rawId)) {
      return { ok: false, code: "E_ARGS", message: "id 需要是资料片列表里的 1–64 个字符的 id" };
    }
    if (typeof enabled !== "boolean") return { ok: false, code: "E_ARGS", message: "enabled 必须是 true / false" };
    const host = contentHost();
    if (!host || typeof host.extensionList !== "function" || typeof host.setExtensionEnabled !== "function") {
      return { ok: false, code: "E_EXTENSION", message: "当前环境不能切换资料片" };
    }
    let list = [];
    try {
      list = host.extensionList();
    } catch (error) {
      log(`[body] extensionList 失败：${error && error.message ? error.message : error}`);
      return { ok: false, code: "E_EXTENSION", message: "读取资料片列表失败，暂时不能切换" };
    }
    if (!Array.isArray(list)) list = [];
    const current = list.find((ext) => ext && ext.id === rawId);
    if (!current) {
      return { ok: false, code: "E_EXTENSION", message: "没有这个资料片 id；只能用资料片列表里的 id" };
    }
    if ((current.enabled === true) === enabled) {
      return {
        ok: true, id: rawId, enabled, unchanged: true,
        extensions: list.map((ext) => ({ id: ext.id, name: ext.name || ext.id, enabled: ext.enabled === true })),
      };
    }
    let r = null;
    try {
      r = await host.setExtensionEnabled(rawId, enabled);
    } catch (error) {
      log(`[body] extensionSet ${rawId} 抛错：${error && error.message ? error.message : error}`);
      return {
        ok: false, code: "E_EXTENSION",
        message: `切换资料片失败：${error && error.message ? error.message : "未知错误"}`,
        rolledBack: false,
      };
    }
    if (r && r.ok === true) {
      let next = Array.isArray(r.extensions) ? r.extensions : null;
      if (!next) { try { next = host.extensionList(); } catch { next = []; } }
      if (!Array.isArray(next)) next = [];
      return {
        ok: true, id: rawId, enabled, unchanged: false,
        extensions: next.map((ext) => ({ id: ext.id, name: ext.name || ext.id, enabled: ext.enabled === true })),
      };
    }
    const reason = r && (r.message || r.error) ? String(r.message || r.error) : "切换没有成功";
    return {
      ok: false, code: "E_EXTENSION", message: `切换资料片失败：${reason}`.slice(0, 240),
      rolledBack: !!(r && r.rolledBack === true),
    };
  }

  // ---------- B1 第三波：宠物包 / 情境（只经 packHost 公开方法；失败返回 {ok:false,code}，不抛未捕获）----------

  /** 读 packHost.info() 并挡掉抛错/坏返回；失败返回 null（调用方映射 E_PACK_UNAVAILABLE / E_ENV_UNAVAILABLE）。 */
  function readHostInfo(host) {
    if (!host || typeof host.info !== "function") return null;
    try {
      const info = host.info();
      return info && typeof info === "object" ? info : null;
    } catch (error) {
      log(`[body] packHost.info 失败：${errorText(error)}`);
      return null;
    }
  }

  /** 当前包 / 皮肤 / 语言 + 可选包 / 皮肤 / 语言。只读白名单，不暴露路径、identity、targets。 */
  async function packInfo() {
    const host = contentHost();
    if (!host || typeof host.info !== "function") {
      return { ok: false, code: "E_PACK_UNAVAILABLE", message: "当前环境还拿不到宠物包宿主，请稍后再试。" };
    }
    const info = readHostInfo(host);
    if (!info) return { ok: false, code: "E_PACK_UNAVAILABLE", message: "读取宠物包信息失败，请稍后再试。" };
    return {
      ok: true,
      current: packCurrentView(info),
      packs: packListView(info.packs),
      skins: skinListView(info.skins),
      languages: Array.isArray(info.languages) ? info.languages.filter((x) => typeof x === "string") : [],
    };
  }

  /**
   * 切换宠物包 / 皮肤 / 语言（一次只做一组：language 不能与 pack/skin 同给）。
   * pack/skin 走既有事务 host.switchTo（失败保留原状态），成功后 patchState 持久化
   * packMode/skinMode/activePack/activeSkin（参照 IPC pack:switch）；language 走 host.setLanguage。
   * 不 import/remove 包，不改 identity；参数错 E_ARGS，宿主失败 E_PACK_SWITCH / E_PACK_UNAVAILABLE。
   */
  async function packSwitch(params) {
    const p = params && typeof params === "object" && !Array.isArray(params) ? params : {};
    const hasPack = p.pack !== undefined;
    const hasSkin = p.skin !== undefined;
    const hasLang = p.language !== undefined;
    const host = contentHost();
    if (!host || typeof host.info !== "function") {
      return { ok: false, code: "E_PACK_UNAVAILABLE", message: "当前环境还拿不到宠物包宿主，请稍后再试。" };
    }
    const before = readHostInfo(host);
    if (!before) return { ok: false, code: "E_PACK_UNAVAILABLE", message: "读取宠物包信息失败，请稍后再试。" };
    if (!hasPack && !hasSkin && !hasLang) {
      return { ok: false, code: "E_ARGS", message: "至少要给 pack / skin / language 之一。" };
    }
    if (hasLang && (hasPack || hasSkin)) {
      return { ok: false, code: "E_ARGS", message: "language 不能与 pack / skin 同时给（一次只做一组：换语言或换包/皮肤）。" };
    }
    if (hasLang) {
      const languages = Array.isArray(before.languages) ? before.languages.filter((x) => typeof x === "string") : [];
      const language = typeof p.language === "string" ? p.language.trim() : "";
      if (!language || !languages.includes(language)) {
        return { ok: false, code: "E_ARGS", message: `未知语言：${language || "（空）"}；可用语言：${languages.join(", ") || "（暂无）"}` };
      }
      if (typeof host.setLanguage !== "function") {
        return { ok: false, code: "E_PACK_SWITCH", message: "当前环境不能切换语言。" };
      }
      let lr = null;
      try { lr = host.setLanguage(language); } catch (error) {
        log(`[body] setLanguage 失败：${errorText(error)}`);
        return { ok: false, code: "E_PACK_SWITCH", message: `切换语言失败：${errorText(error)}` };
      }
      if (!hostResultOk(lr)) {
        const why = (lr && (lr.error || lr.message)) || "宠物包宿主没有返回成功";
        return { ok: false, code: "E_PACK_SWITCH", message: `切换语言失败：${String(why).slice(0, 200)}` };
      }
      const after = readHostInfo(host) || { ...before, language };
      const current = packCurrentView(after);
      return { ok: true, current, changed: current.language !== before.language ? ["language"] : [] };
    }
    // ---- pack / skin：参数校验（未知 id → E_ARGS，消息列可用 id）----
    const packs = Array.isArray(before.packs) ? before.packs : [];
    const packIds = packs.map((x) => (x && typeof x.id === "string" ? x.id : "")).filter(Boolean);
    let pack;
    if (hasPack) {
      pack = typeof p.pack === "string" ? p.pack.trim() : "";
      if (!pack || !packIds.includes(pack)) {
        return { ok: false, code: "E_ARGS", message: `未知宠物包：${pack || "（空）"}；可用 id：${packIds.join(", ") || "（暂无）"}` };
      }
    }
    const skins = Array.isArray(before.skins) ? before.skins : [];
    const skinIds = skins.map((x) => (x && typeof x.id === "string" ? x.id : "")).filter(Boolean);
    let skin;
    if (hasSkin) {
      if (p.skin === null) skin = null;
      else if (typeof p.skin === "string") {
        const raw = p.skin.trim();
        skin = raw === "" ? null : raw;
      } else {
        return { ok: false, code: "E_ARGS", message: "skin 必须是皮肤 id 字符串；空字符串 \"\"（或 null）= 回到自动皮肤。" };
      }
      if (skin !== null && !skinIds.includes(skin)) {
        return { ok: false, code: "E_ARGS", message: `未知皮肤：${skin}；可用 id：${skinIds.join(", ") || "（暂无）"}` };
      }
    }
    if (typeof host.switchTo !== "function") {
      return { ok: false, code: "E_PACK_SWITCH", message: "当前环境不能切换宠物包。" };
    }
    const target = {};
    if (hasPack) target.pack = pack;
    if (hasSkin) target.skin = skin;
    let r = null;
    try {
      r = await host.switchTo(target);
    } catch (error) {
      log(`[body] packSwitch switchTo 抛错：${errorText(error)}`);
      return { ok: false, code: "E_PACK_SWITCH", message: `切换失败：${errorText(error)}` };
    }
    if (!r || r.ok !== true) {
      const why = (r && (r.error || r.message)) || "宠物包宿主没有返回成功";
      return { ok: false, code: "E_PACK_SWITCH", message: `切换失败：${String(why).slice(0, 200)}` };
    }
    // 成功：按实际生效值持久化（参照 IPC pack:switch 的 packSwitchSkinPatch / skin 回退语义）。
    const after = readHostInfo(host) || { ...before };
    const patch = {};
    if (hasPack) {
      patch.packMode = "pinned";
      patch.activePack = after.packId || pack;
      // 原本锁定具体皮肤、新包回退基础皮肤（skinId=null）→ 写回 auto/null，别把坏皮肤 id 留在状态里。
      if (!hasSkin && before.skinMode === "pinned" && before.skinId && !after.skinId) {
        patch.skinMode = "auto";
        patch.activeSkin = null;
      }
    }
    if (hasSkin) {
      const actual = after.skinId || null;
      if (skin && actual !== skin) {
        // 皮肤不可用回退基础皮肤：写实际生效的 auto/null。
        patch.skinMode = "auto";
        patch.activeSkin = null;
      } else {
        patch.skinMode = skin ? "pinned" : "auto";
        patch.activeSkin = actual;
      }
    }
    if (Object.keys(patch).length && typeof host.patchState === "function") {
      try {
        await host.patchState(patch);
      } catch (error) {
        // 切换已成功；持久化失败只记日志，不谎报切换失败（状态文件可能在下次启动回退）。
        log(`[body] packSwitch patchState 失败：${errorText(error)}`);
      }
    }
    const current = packCurrentView(after);
    const changed = [];
    if (hasPack && before.packId !== after.packId) changed.push("pack");
    if (hasSkin) {
      const modeChanged = patch.skinMode !== undefined && patch.skinMode !== before.skinMode;
      if (before.skinId !== after.skinId || modeChanged) changed.push("skin");
    }
    return { ok: true, current, changed };
  }

  /** 情境状态：manual / disabled / active / envs（白名单视图）。无 host → E_ENV_UNAVAILABLE。 */
  async function envInfo() {
    const host = contentHost();
    if (!host || typeof host.info !== "function") {
      return { ok: false, code: "E_ENV_UNAVAILABLE", message: "当前环境还拿不到宠物包宿主，请稍后再试。" };
    }
    const info = readHostInfo(host);
    if (!info) return { ok: false, code: "E_ENV_UNAVAILABLE", message: "读取情境信息失败，请稍后再试。" };
    return { ok: true, ...envSnapshot(info) };
  }

  /**
   * 设置情境：manualEnv（null/"" = 恢复自动；字符串 = 指定情境）与 disabledEnvs（停用 id 列表）；
   * 只调用给出的那一项（undefined 不动），按 manual → disabled 顺序调 setManualEnv / setDisabledEnvs。
   * 未知 id / 类型错 → E_ARGS；host 失败/抛错 → E_ENV_SET；无 host → E_ENV_UNAVAILABLE。
   */
  async function envSet(params) {
    const p = params && typeof params === "object" && !Array.isArray(params) ? params : {};
    const hasManual = p.manualEnv !== undefined;
    const hasDisabled = p.disabledEnvs !== undefined;
    const host = contentHost();
    if (!host || typeof host.info !== "function") {
      return { ok: false, code: "E_ENV_UNAVAILABLE", message: "当前环境还拿不到宠物包宿主，请稍后再试。" };
    }
    const before = readHostInfo(host);
    if (!before) return { ok: false, code: "E_ENV_UNAVAILABLE", message: "读取情境信息失败，请稍后再试。" };
    if (!hasManual && !hasDisabled) {
      return { ok: false, code: "E_ARGS", message: "至少要给 manualEnv / disabledEnvs 之一。" };
    }
    const envs = Array.isArray(before.envs) ? before.envs : [];
    const known = envs.map((e) => (e && typeof e.id === "string" ? e.id : "")).filter(Boolean);
    const knownSet = new Set(known);
    const idsText = known.join(", ") || "（暂无）";
    let manual;
    if (hasManual) {
      if (p.manualEnv === null || p.manualEnv === "") {
        manual = null;
      } else if (typeof p.manualEnv !== "string") {
        return { ok: false, code: "E_ARGS", message: "manualEnv 必须是情境 id 字符串；null / 空字符串表示恢复自动。" };
      } else {
        const id = p.manualEnv.trim();
        if (!id || !knownSet.has(id)) {
          return { ok: false, code: "E_ARGS", message: `未知情境：${id || "（空）"}；可用 id：${idsText}` };
        }
        manual = id;
      }
    }
    let disabled;
    if (hasDisabled) {
      if (!Array.isArray(p.disabledEnvs)) {
        return { ok: false, code: "E_ARGS", message: "disabledEnvs 必须是情境 id 字符串数组。" };
      }
      const seen = new Set();
      const list = [];
      for (const raw of p.disabledEnvs) {
        if (typeof raw !== "string") {
          return { ok: false, code: "E_ARGS", message: "disabledEnvs 的元素必须是情境 id 字符串。" };
        }
        const id = raw.trim();
        if (!id || !knownSet.has(id)) {
          return { ok: false, code: "E_ARGS", message: `未知情境：${id || "（空）"}；可用 id：${idsText}` };
        }
        if (!seen.has(id)) { seen.add(id); list.push(id); }
      }
      if (list.length > MAX_ENV_DISABLED) {
        return { ok: false, code: "E_ARGS", message: `disabledEnvs 去重后最多 ${MAX_ENV_DISABLED} 个。` };
      }
      disabled = list;
    }
    if (hasManual) {
      if (typeof host.setManualEnv !== "function") {
        return { ok: false, code: "E_ENV_SET", message: "当前环境不能设置手动情境。" };
      }
      let r = null;
      try {
        r = await host.setManualEnv(manual === "" ? null : manual);
      } catch (error) {
        log(`[body] envSet setManualEnv 抛错：${errorText(error)}`);
        return { ok: false, code: "E_ENV_SET", message: `设置手动情境失败：${errorText(error)}` };
      }
      if (r === false || (r && r.ok === false)) {
        const why = (r && (r.error || r.message)) || "情境宿主没有返回成功";
        return { ok: false, code: "E_ENV_SET", message: `设置手动情境失败：${String(why).slice(0, 200)}` };
      }
    }
    if (hasDisabled) {
      if (typeof host.setDisabledEnvs !== "function") {
        return { ok: false, code: "E_ENV_SET", message: "当前环境不能设置停用情境。" };
      }
      let r = null;
      try {
        r = await host.setDisabledEnvs(disabled);
      } catch (error) {
        log(`[body] envSet setDisabledEnvs 抛错：${errorText(error)}`);
        return { ok: false, code: "E_ENV_SET", message: `设置停用情境失败：${errorText(error)}` };
      }
      if (r === false || (r && r.ok === false)) {
        const why = (r && (r.error || r.message)) || "情境宿主没有返回成功";
        return { ok: false, code: "E_ENV_SET", message: `设置停用情境失败：${String(why).slice(0, 200)}` };
      }
    }
    let after = readHostInfo(host);
    if (!after) {
      after = {
        ...before,
        ...(hasManual ? { manualEnv: manual } : {}),
        ...(hasDisabled ? { disabledEnvs: disabled } : {}),
      };
    }
    return { ok: true, ...envSnapshot(after) };
  }

  function debug() {
    return {
      timeoutMs, pending: pending.size, settled: settled.size, seq,
      accepted: acceptedCount, rejected: rejectedCount, timeouts, duplicates, ignored: ignoredAcks, replays,
    };
  }

  return {
    play, story, extensions, extensionSet, packInfo, packSwitch, envInfo, envSet,
    guideStart, ack, reset, debug, timeoutMs, guideStatus: () => guide && guide.status(),
  };
}

module.exports = {
  createBodyActuator, ackCodeFor, DEFAULT_ACK_TIMEOUT_MS, MIN_ACK_TIMEOUT_MS, MAX_ACK_TIMEOUT_MS,
  MAX_SETTLED, CODE_BY_REASON, KNOWN_CODES,
};
