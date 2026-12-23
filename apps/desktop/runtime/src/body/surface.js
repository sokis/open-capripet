// body/surface.js — B0.2 运行时能力面：registry + content action resources + enabled 过滤 + capability_search + ACTIVATED 状态。
//
// 数据流：provider 注册表（无 I/O）→ 合并 packHost 动作目录为 pet.action.resources → featureOn 过滤 → 词法索引。
// 每轮工具面 = CORE（常驻 ≤5）∪ ROUTE_PREFETCH（routeUser 的 hint）∪ ACTIVATED（搜索装载，≤5 能力 / ≤8 工具）。
// ACTIVATED 跨回合保留，直到 reset / compaction / provider 变化 / registry 或内容变化（sync 检测）。
"use strict";

const { createInitialBodyRegistry } = require("./snapshot.js");
const { buildCapabilityIndex, searchCapabilityIndex, overviewCapabilityIndex, GROUP_LABELS } = require("./search.js");
const { toolContract } = require("../bot/tool-contracts.js");

/** 常驻核心（≤5）：capability_search 必在；pet_play_action 保持 deferred（不进 CORE，由搜索 pet.action 装载）。 */
const CORE_TOOL_NAMES = Object.freeze(["capability_search", "pet_query", "todo_list"]);
const MAX_ACTIVATED_CAPS = 5;
const MAX_LOADED_TOOLS = 8;
const DEFAULT_SEARCH_LIMIT = 5;
const MAX_SEARCH_LIMIT = 8;
const SEARCH_GROUPS = Object.freeze(["pet", "assistant", "memory", "workspace", "platform"]);
const GROUP_ORDER = ["pet", "assistant", "memory", "workspace", "platform"];

function safeArray(v) { return Array.isArray(v) ? v : []; }
function uniqueStrings(list) {
  const out = [];
  for (const x of list) if (typeof x === "string" && x && !out.includes(x)) out.push(x);
  return out;
}

/** 工具集合里最高风险：high > medium > low；没有工具则 undefined（hit.risk 可选）。 */
function riskForTools(toolNames) {
  let rank = 0;
  for (const name of toolNames) {
    const c = toolContract(name);
    if (!c) continue;
    rank = Math.max(rank, c.risk === "high" ? 3 : c.risk === "medium" ? 2 : 1);
  }
  return rank === 3 ? "high" : rank === 2 ? "medium" : rank === 1 ? "low" : undefined;
}

/** packHost 动作目录 → pet.action.resources（kind=action，含 id/label/states + 搜索关键词）。 */
function actionResources(actions, extensionNames) {
  const out = [];
  const seen = new Set();
  for (const a of safeArray(actions)) {
    if (!a || typeof a !== "object") continue;
    const id = typeof a.id === "string" ? a.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof a.label === "string" && a.label.trim() ? a.label.trim() : id;
    const states = Array.isArray(a.states) ? a.states.filter((s) => typeof s === "string" && s).slice(0, 12) : [];
    const keywords = [];
    if (a.extension) {
      const extName = extensionNames && extensionNames.get(a.extension);
      if (extName) keywords.push(extName);
      keywords.push(String(a.extension));
    }
    for (const s of states) keywords.push(s);
    for (const x of [...safeArray(a.tags), ...safeArray(a.intents)]) if (typeof x === "string" && x) keywords.push(x);
    out.push({ kind: "action", id, label, keywords: uniqueStrings(keywords), states });
  }
  return out;
}

function storyResources(stories) {
  return safeArray(stories).filter((s) => s && typeof s.key === "string" && s.key).map((s) => ({
    kind: "story", id: s.key, label: s.title || s.key,
    keywords: uniqueStrings([s.key, s.title, s.owner && s.owner.name, s.owner && s.owner.id]),
  }));
}

function extensionResources(extensions) {
  return safeArray(extensions).filter((e) => e && typeof e.id === "string" && e.id).map((e) => ({
    kind: "extension", id: e.id, label: e.name || e.id,
    keywords: uniqueStrings([e.id, e.name, "资料片", "DLC", e.enabled === true ? "已启用" : "已停用"]),
  }));
}

function contentFingerprint(actions, stories, extensions) {
  const actionText = safeArray(actions).map((a) => `${a && a.id}:${a && a.label}:${(a && a.extension) || ""}:${a && Array.isArray(a.states) ? a.states.join(",") : ""}`).join("|");
  const storyText = safeArray(stories).map((s) => `${s && s.key}:${s && s.title}:${s && s.available}:${s && s.progress && `${s.progress.status}:${s.progress.beat}`}`).join("|");
  const extensionText = safeArray(extensions).map((e) => `${e && e.id}:${e && e.name}:${e && e.enabled}`).join("|");
  return `${actionText}#${storyText}#${extensionText}`;
}

function hashText(value) {
  let hash = 2166136261;
  for (const char of String(value)) { hash ^= char.codePointAt(0); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(36);
}

/**
 * @param {{ registry?: any, featureOn?: (id: string) => boolean, getActions?: () => any[], getExtensions?: () => any[], getStories?: () => any[], syncContributions?: () => void }} [options]
 */
function createBodySurface(options = {}) {
  const registry = options.registry || createInitialBodyRegistry();
  const featureOn = typeof options.featureOn === "function" ? options.featureOn : null;
  const getActions = typeof options.getActions === "function" ? options.getActions : () => [];
  const getExtensions = typeof options.getExtensions === "function" ? options.getExtensions : () => [];
  const getStories = typeof options.getStories === "function" ? options.getStories : () => [];
  const featureWarning = featureOn ? "" : "featureOn 不可用：enabledBy 未在运行时过滤（按静态 provider 全量索引）";
  let initialized = false;
  let capsSourceGen = -1;
  let capsAll = [];
  let lastContentFp = null;
  let actions = [];
  let stories = [];
  let extensions = [];
  let enabledCaps = [];
  let lastEnabledKey = "";
  let index = null;
  let activated = [];
  let resets = 0;
  let lastResetReason = "";
  let bound = null;

  function isEnabled(cap) {
    const need = cap && cap.enabledBy;
    if (!Array.isArray(need) || !need.length) return true;
    if (!featureOn) return true;
    try { return need.every((id) => featureOn(id) !== false); } catch { return true; }
  }

  function buildEffective() {
    const extNames = new Map();
    for (const e of safeArray(extensions)) if (e && typeof e.id === "string") extNames.set(e.id, e.name || e.id);
    const resourceList = actionResources(actions, extNames);
    const storyList = storyResources(stories);
    const extensionList = extensionResources(extensions);
    const out = [];
    for (const cap of capsAll) {
      const dynamic = cap.id === "pet.action" ? resourceList
        : cap.id === "pet.story" ? storyList : cap.id === "pet.extension" ? extensionList : [];
      const withRes = dynamic.length ? { ...cap, resources: [...safeArray(cap.resources), ...dynamic] } : cap;
      if (isEnabled(withRes)) out.push(withRes);
    }
    return out;
  }

  function invalidate(reason) {
    activated = [];
    index = null;
    resets += 1;
    lastResetReason = String(reason || "invalidate");
    return { ok: true, reason: lastResetReason };
  }

  /** 同步 registry / 内容 / 开关变化；任一变化 → 清空 ACTIVATED 并重建索引。 */
  function sync() {
    const changes = [];
    // M5.5：插件启停 / 重载的贡献注册可能先于 surface 的下一次读取；每次 sync 顺手收口（幂等）。
    if (typeof options.syncContributions === "function") {
      try { options.syncContributions(); } catch { /* 动态工具同步失败由 ContributionRegistry 失败关闭 */ }
    }
    if (capsSourceGen !== registry.generation) {
      capsSourceGen = registry.generation;
      capsAll = registry.list();
      changes.push("registry");
    }
    const nextActions = safeArray(getActions());
    let nextStories = [], nextExtensions = [];
    try { nextStories = safeArray(getStories()); } catch { nextStories = []; }
    try { nextExtensions = safeArray(getExtensions()); } catch { nextExtensions = []; }
    const fp = contentFingerprint(nextActions, nextStories, nextExtensions);
    if (fp !== lastContentFp) {
      lastContentFp = fp;
      actions = nextActions;
      stories = nextStories;
      extensions = nextExtensions;
      changes.push("content");
    }
    const effective = buildEffective();
    const enabledKey = effective.map((c) => c.id).join("|");
    if (enabledKey !== lastEnabledKey) { lastEnabledKey = enabledKey; changes.push("enabled"); }
    enabledCaps = effective;
    if (!initialized) { initialized = true; index = buildCapabilityIndex(enabledCaps); return null; }
    if (changes.length) invalidate(changes.join("+"));
    if (!index) index = buildCapabilityIndex(enabledCaps);
    return changes.length ? changes.join("+") : null;
  }

  /** 当前 ACTIVATED 能力带来的工具名（按激活顺序去重；只算仍 enabled 的能力）。 */
  function activeToolNames() {
    const byId = new Map(enabledCaps.map((c) => [c.id, c]));
    const out = [];
    for (const id of activated) {
      const cap = byId.get(id);
      if (!cap) continue;
      for (const t of safeArray(cap.tools)) if (t && t.tool && !out.includes(t.tool)) out.push(t.tool);
      if (cap.guide && !out.includes("guide_start")) out.push("guide_start");
    }
    return out;
  }

  function enabledToolNames() {
    const names = enabledCaps.flatMap((cap) => safeArray(cap.tools).map((t) => t.tool));
    if (enabledCaps.some((cap) => !!cap.guide)) names.push("guide_start");
    return uniqueStrings(names);
  }

  function isToolEnabled(name) {
    sync();
    return CORE_TOOL_NAMES.includes(name) || enabledToolNames().includes(name)
      || (name === "guide_start" && enabledCaps.some((cap) => !!cap.guide));
  }

  function hydrateHit(cap, matched) {
    const tools = safeArray(cap.tools).map((t) => t.tool).filter(Boolean);
    const risk = riskForTools(tools);
    const list = safeArray(matched);
    const top = list.length ? list[0].score : 0;
    // 同一能力里只带回最相关的资源（分数 ≥ 最高分 * 0.5），避免把同域全部动作都塞进结果。
    const resources = list.filter((x) => x.score >= top * 0.5).slice(0, 5).map(({ resource: r }) => ({
      kind: r.kind, id: r.id, label: r.label, ...(Array.isArray(r.states) ? { states: r.states.slice() } : {}),
    }));
    return {
      id: cap.id, label: cap.label, summary: cap.summary, group: cap.group, kind: cap.kind, tools,
      ...(risk ? { risk } : {}),
      ...(resources.length ? { resources } : {}),
      ...(cap.guide ? { guide: {
        title: cap.guide.title, oneLiner: cap.guide.oneLiner, manualOnly: cap.guide.manualOnly === true,
        steps: safeArray(cap.guide.steps).slice(0, 2).map((step) => step.text),
      } } : {}),
    };
  }

  /** 命中结果自动装载：按 hit 顺序，≤5 能力 / ≤8 工具；超限只装前面的，其余进 notLoaded + note。 */
  function activateHits(hits) {
    const newly = [];
    const skipped = [];
    for (const hit of hits) {
      if ((!Array.isArray(hit.tools) || !hit.tools.length) && !hit.guide) continue; // 无工具且无 guide 不占名额
      if (activated.includes(hit.id)) continue;
      const union = uniqueStrings([...activeToolNames(), ...hit.tools]);
      if (activated.length >= MAX_ACTIVATED_CAPS || union.length > MAX_LOADED_TOOLS) { skipped.push(hit.id); continue; }
      activated.push(hit.id);
      newly.push(hit.id);
    }
    return { newly, skipped };
  }

  function syncBoundTools() {
    if (!bound) return;
    try {
      const run = typeof bound.getRun === "function" ? bound.getRun() : null;
      const agent = typeof bound.getAgent === "function" ? bound.getAgent() : null;
      const all = typeof bound.getTools === "function" ? bound.getTools() : [];
      if (!run || !run.surfacePlan || !agent || !agent.state) return;
      const names = new Set(toolNamesFor({ core: run.surfacePlan.core, prefetch: run.surfacePlan.prefetch }));
      agent.state.tools = safeArray(all).filter((t) => t && names.has(t.name));
    } catch { /* 同步失败不改变搜索结果 */ }
  }

  function noteSearch(hits, newly) {
    try {
      const run = bound && typeof bound.getRun === "function" ? bound.getRun() : null;
      if (!run) return;
      const current = run.capabilitySearch && typeof run.capabilitySearch === "object"
        ? run.capabilitySearch : { calls: 0, hits: 0, loaded: [] };
      current.calls += 1;
      current.hits += hits.length;
      current.loaded = uniqueStrings([...current.loaded, ...newly]);
      run.capabilitySearch = current;
    } catch { /* 可观测性不影响搜索与执行 */ }
  }

  /** capability_search 的执行体：query/group/limit/mode；空 query → overview（只 enabled）。 */
  function search(params) {
    sync();
    const p = params && typeof params === "object" ? params : {};
    const query = typeof p.query === "string" ? p.query.trim().slice(0, 200) : "";
    const group = p.group == null || p.group === "" ? "all" : String(p.group);
    if (group !== "all" && !SEARCH_GROUPS.includes(group)) {
      return { ok: false, code: "E_ARGS", message: `group 只能是 ${SEARCH_GROUPS.join(" / ")} / all` };
    }
    if (p.mode === "overview" && query) return { ok: false, code: "E_ARGS", message: "overview 模式 query 必须为空" };
    const mode = p.mode === "overview" || !query ? "overview" : "search";
    const notes = featureWarning ? [featureWarning] : [];
    if (mode === "overview") {
      const hits = overviewCapabilityIndex(index, { group });
      noteSearch(hits, []);
      if (group !== "all" && !hits.length) notes.push(`group=${group} 没有可用的能力（可能被停用）。`);
      return {
        ok: true, mode, hits, loaded: activated.slice(), loadedTools: activeToolNames(), newlyLoaded: [],
        ...(notes.length ? { note: notes.join("；") } : {}),
      };
    }
    const rawLimit = Number(p.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(rawLimit))) : DEFAULT_SEARCH_LIMIT;
    const scored = searchCapabilityIndex(index, { query, group, limit });
    const hits = scored.map(({ cap, resources }) => hydrateHit(cap, resources));
    const { newly, skipped } = activateHits(hits);
    noteSearch(hits, newly);
    if (newly.length) syncBoundTools();
    if (!hits.length) {
      notes.push("没有找到匹配的能力。可用域：pet 宠物 / assistant 助理 / memory 记忆 / workspace 工作区 / platform 平台；可换更短的中文关键词再搜（如 动作、待办、提醒、文件）。");
    }
    if (skipped.length) {
      notes.push(`not loaded: ${skipped.join(", ")}（已达上限：最多 ${MAX_ACTIVATED_CAPS} 个能力 / ${MAX_LOADED_TOOLS} 个工具；只装载了前面的命中）`);
    }
    return {
      ok: true, mode, hits, loaded: activated.slice(), loadedTools: activeToolNames(), newlyLoaded: newly,
      ...(skipped.length ? { notLoaded: skipped } : {}),
      ...(notes.length ? { note: notes.join("；") } : {}),
    };
  }

  /** harness 用：CORE ∪ prefetch（routeUser 的 hint）∪ ACTIVATED。 */
  function plan(prefetchNames) {
    sync();
    const enabledTools = new Set(enabledToolNames());
    const prefetch = uniqueStrings(safeArray(prefetchNames)).filter((name) => enabledTools.has(name));
    const activatedTools = activeToolNames();
    return {
      core: CORE_TOOL_NAMES.slice(), prefetch, activated: activated.slice(), activatedTools,
      names: uniqueStrings([...CORE_TOOL_NAMES, ...prefetch, ...activatedTools]),
    };
  }

  /** prepareRequest 每次模型请求按当前 surface 重算工具名（搜索激活后立即生效）。 */
  function toolNamesFor(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    sync();
    const enabledTools = new Set(enabledToolNames());
    return uniqueStrings([
      ...(Array.isArray(o.core) ? o.core : CORE_TOOL_NAMES),
      ...safeArray(o.prefetch).filter((name) => enabledTools.has(name)),
      ...activeToolNames(),
    ]);
  }

  /** 能力域摘要（≤100 token）：进 sections.capabilityDomains；只列当前 enabled 的域。 */
  function domainsSummary() {
    sync();
    const groups = GROUP_ORDER.filter((g) => enabledCaps.some((c) => c.group === g));
    if (!groups.length) return "";
    return `【能力域】${groups.map((g) => `${g} ${GROUP_LABELS[g] || g}`).join(" · ")}。用 capability_search 查具体能力（中文关键词即可）；命中后相关工具下一轮自动装载。`;
  }

  /** session 把 run/agent/allTools 绑进来：搜索激活后立即同步 agent.state.tools（幽灵判定/执行都要看到新工具）。 */
  function bindTools(deps = {}) { bound = { getRun: deps.getRun, getAgent: deps.getAgent, getTools: deps.getTools }; }

  function getCapability(id) {
    sync();
    return enabledCaps.find((cap) => cap.id === id) || null;
  }

  function fingerprint() {
    sync();
    const capabilities = enabledCaps.map((cap) => `${cap.id}:${safeArray(cap.tools).map((t) => `${t.tool}:${t.family}`).join(",")}`).join("|");
    return `b0-${hashText(`${registry.generation}#${lastContentFp}#${capabilities}`)}`;
  }

  function debug() {
    sync();
    return {
      generation: registry.generation, enabledCapabilities: enabledCaps.length,
      featureFilter: !!featureOn, core: CORE_TOOL_NAMES.slice(),
      activated: activated.slice(), activatedTools: activeToolNames(),
      resets, lastResetReason, docs: index ? index.docs.length : 0, capabilityFingerprint: fingerprint(),
    };
  }

  return {
    registry, search, plan, toolNamesFor, isToolEnabled, getCapability, fingerprint, sync, reset: invalidate, invalidate, bindTools, debug, domainsSummary,
    coreToolNames: () => CORE_TOOL_NAMES.slice(),
    constants: { CORE_TOOL_NAMES, MAX_ACTIVATED_CAPS, MAX_LOADED_TOOLS, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT, SEARCH_GROUPS, GROUP_ORDER },
  };
}

module.exports = {
  createBodySurface, CORE_TOOL_NAMES, MAX_ACTIVATED_CAPS, MAX_LOADED_TOOLS,
  DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT, SEARCH_GROUPS, actionResources,
};
