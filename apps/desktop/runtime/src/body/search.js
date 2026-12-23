// body/search.js — B0.2 确定性词法检索（中文 bigram + 英文/数字小写单词，BM25 风格，无依赖、无 embedding）。
// 只负责「索引 + 打分」；权限 / enabledBy / 工具面 / 装载上限由 surface.js 管。
// 每个 capability 一条核心文档；它的 resources（动作/story/…）各自成独立文档，命中后归属同一个 capability。
"use strict";

const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const WORD_RUN = /[a-z0-9]+/g;
const K1 = 1.2;
const B = 0.75;

/** 中文按 bigram（单字成词保留单字），英文/数字按小写单词；不做同义词扩展。 */
function tokenizeSearch(text) {
  const s = String(text == null ? "" : text).toLowerCase();
  if (!s.trim()) return [];
  const out = [];
  for (const run of s.match(CJK_RUN) || []) {
    if (run.length === 1) { out.push(run); continue; }
    for (let i = 0; i < run.length - 1; i += 1) out.push(run.slice(i, i + 2));
  }
  for (const word of s.match(WORD_RUN) || []) out.push(word);
  return out;
}

/** 给一个文档累加 token 权重（同 token 出现多次按权重累加）。 */
function addWeighted(map, text, weight) {
  for (const token of tokenizeSearch(text)) {
    map.set(token, (map.get(token) || 0) + weight);
  }
}

function docOf(cap, resource) {
  const terms = new Map();
  if (resource) {
    addWeighted(terms, resource.label, 5);
    addWeighted(terms, resource.id, 2);
    addWeighted(terms, Array.isArray(resource.keywords) ? resource.keywords.join(" ") : "", 3);
    addWeighted(terms, Array.isArray(resource.states) ? resource.states.join(" ") : "", 2);
    addWeighted(terms, resource.kind, 1);
  } else {
    addWeighted(terms, cap.id, 3);
    addWeighted(terms, cap.label, 4);
    addWeighted(terms, cap.summary, 1);
    addWeighted(terms, Array.isArray(cap.keywords) ? cap.keywords.join(" ") : "", 4);
    if (cap.guide) {
      addWeighted(terms, cap.guide.title, 4);
      addWeighted(terms, cap.guide.oneLiner, 2);
      addWeighted(terms, (cap.guide.questions || []).join(" "), 5);
      addWeighted(terms, (cap.guide.steps || []).map((step) => step.text).join(" "), 1);
    }
    addWeighted(terms, cap.group, 1);
  }
  let length = 0;
  for (const tf of terms.values()) length += tf;
  return { cap, resource: resource || null, terms, length };
}

/**
 * 由 capabilities 构建词法索引。索引字段：id / label / summary / keywords / group / resources(label+keywords+id+states)。
 * 返回纯数据（可 JSON 序列化），不持有外部引用。
 */
function buildCapabilityIndex(capabilities) {
  const docs = [];
  const caps = [];
  const df = new Map();
  let totalLength = 0;
  for (const cap of Array.isArray(capabilities) ? capabilities : []) {
    if (!cap || typeof cap !== "object") continue;
    caps.push(cap);
    const list = [docOf(cap, null)];
    for (const r of Array.isArray(cap.resources) ? cap.resources : []) {
      if (r && typeof r === "object") list.push(docOf(cap, r));
    }
    for (const doc of list) {
      docs.push(doc);
      for (const token of doc.terms.keys()) df.set(token, (df.get(token) || 0) + 1);
      totalLength += doc.length;
    }
  }
  return { docs, caps, df, avgdl: docs.length ? totalLength / docs.length : 1, N: docs.length };
}

function idfOf(index, token) {
  const df = index.df.get(token) || 0;
  return Math.log(1 + (index.N - df + 0.5) / (df + 0.5));
}

/**
 * 检索：query 为空返回 []；group 过滤（"all"/空 = 不过滤）；limit 由调用方夹好。
 * 返回 [{ cap, score, resources: [{ resource, score }] }] 按分数降序（平分保持 capabilities 原顺序）。
 * 一个 capability 的核心文档与 resource 文档按 cap 聚合：score = max(核心分, 资源分)，资源按分数降序。
 */
function searchCapabilityIndex(index, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const query = o.query; const group = o.group; const limit = o.limit;
  const qTokens = tokenizeSearch(query);
  if (!qTokens.length || !index || !Array.isArray(index.docs)) return [];
  const counts = new Map();
  for (const token of qTokens) counts.set(token, (counts.get(token) || 0) + 1);
  const onlyGroup = group && group !== "all" ? String(group) : null;
  const byCap = new Map();
  for (const doc of index.docs) {
    if (onlyGroup && doc.cap.group !== onlyGroup) continue;
    let score = 0;
    for (const [token, qn] of counts) {
      const tf = doc.terms.get(token);
      if (!tf) continue;
      const norm = 1 - B + B * (doc.length / (index.avgdl || 1));
      score += qn * idfOf(index, token) * ((tf * (K1 + 1)) / (tf + K1 * norm));
    }
    if (!(score > 0)) continue;
    let entry = byCap.get(doc.cap.id);
    if (!entry) { entry = { cap: doc.cap, score: 0, coreScore: 0, resources: [] }; byCap.set(doc.cap.id, entry); }
    if (doc.resource) entry.resources.push({ resource: doc.resource, score });
    else entry.coreScore = score;
    entry.score = Math.max(entry.score, score);
  }
  const scored = [...byCap.values()];
  scored.sort((a, b) => b.score - a.score);
  const n = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : scored.length;
  return scored.slice(0, n).map((entry) => ({
    cap: entry.cap,
    score: entry.score,
    resources: entry.resources.sort((a, b) => b.score - a.score),
  }));
}

const GROUP_LABELS = { pet: "宠物", assistant: "助理", memory: "记忆", workspace: "工作区", platform: "平台" };
const GROUP_ORDER = ["pet", "assistant", "memory", "workspace", "platform"];

/**
 * 空 query 的总览：按域汇总 enabled capabilities（≤5 组，每组一句，不 dump 全部条目）。
 * 只返回 group 过滤下的域；无 enabled 的域不出现。
 */
function overviewCapabilityIndex(index, opts) {
  const group = opts && typeof opts === "object" ? opts.group : undefined;
  const only = group && group !== "all" ? String(group) : null;
  const caps = index && Array.isArray(index.caps) ? index.caps : [];
  const hits = [];
  for (const g of GROUP_ORDER) {
    if (only && g !== only) continue;
    const list = caps.filter((c) => c && c.group === g);
    if (!list.length) continue;
    const available = list.filter((c) => c.kind !== "not-applicable");
    const labels = available.map((c) => c.label).slice(0, 6);
    const naCount = list.length - available.length;
    const guideCount = available.filter((c) => c.kind === "guide" || c.kind === "both").length;
    const summary = `${GROUP_LABELS[g] || g}域共 ${available.length} 项可用能力：${labels.join("、")}${available.length > labels.length ? " 等" : ""}。`
      + `其中 ${available.length - guideCount} 项可直接由助手执行，${guideCount} 项可带路。用 capability_search 加中文关键词查询。`;
    hits.push({
      id: `group:${g}`, label: `${GROUP_LABELS[g] || g}（${g}）`, summary, group: g,
      kind: "group", tools: [], count: available.length, guideCount, ...(naCount ? { notApplicable: naCount } : {}),
    });
  }
  return hits;
}

module.exports = {
  tokenizeSearch, buildCapabilityIndex, searchCapabilityIndex, overviewCapabilityIndex,
  GROUP_LABELS, GROUP_ORDER,
};