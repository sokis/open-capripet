// catalog/catalog.js — 宿主能力目录：把「功能 / 插件 / 资料片 / 宠物包 / 皮肤 / 情境」
// 汇成一份可发现的统一清单。这里只做纯数据整理；启停动作仍走各自的真实入口。
"use strict";
const { listFeatures } = require("./features");

const KIND_LABEL = {
  feature: "功能",
  plugin: "插件",
  dlc: "内容扩展",
  pack: "宠物包",
  skin: "皮肤",
  env: "情境",
};

const TIER_LABEL = {
  core: "核心",
  default: "默认",
  "opt-in": "可选",
  experimental: "实验",
};

function text(value, max = 140) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function pluginEntry(p) {
  const builtin = !!p.builtin;
  const tier = p.tier || (builtin ? "core" : "opt-in");
  const toggleable = builtin ? tier !== "core" : true;
  // 内置聊天插件启用后，发现页的「打开」直接去陪伴页，而不是插件管理。
  const chatPage = builtin && Array.isArray(p.panel)
    && p.panel.some((c) => c && c.zone === "main" && c.kind === "chat");
  return {
    id: String(p.id || ""),
    kind: "plugin",
    name: text(p.name || p.id, 64),
    description: text(p.description, 160),
    version: text(p.version, 24),
    source: builtin ? "builtin" : (p.dev ? "dev" : "installed"),
    builtin,
    tier,
    defaultEnabled: typeof p.defaultEnabled === "boolean" ? p.defaultEnabled : undefined,
    enabled: p.enabled === true,
    toggleable,
    manage: chatPage ? "chat" : "plugins",
    manageLabel: chatPage ? "打开陪伴" : "管理",
    frozen: builtin && tier === "core",
  };
}

/**
 * @param {object} input
 * @param {{get:Function}} input.capabilityStore 宿主功能启用状态
 * @param {Array} input.plugins PluginManager.list() 的形状
 * @param {Array} input.packs   packHost.listPacks()
 * @param {Array} input.skins   packHost.listSkins()
 * @param {Array} input.envs    packHost.listEnvs()
 * @param {Array} input.extensions packHost.extensionList()
 */
function buildCatalog({ capabilityStore, plugins = [], packs = [], skins = [], envs = [], extensions = [] } = {}) {
  const entries = [];

  for (const f of listFeatures(capabilityStore)) {
    entries.push({
      ...f,
      source: "core",
      toggleable: !!f.toggleable,
      manage: f.manage || null,
    });
  }
  for (const p of plugins || []) {
    if (!p || typeof p.id !== "string") continue;
    entries.push(pluginEntry(p));
  }
  for (const x of extensions || []) {
    if (!x || typeof x.id !== "string") continue;
    entries.push({
      id: x.id, kind: "dlc", name: text(x.name || x.id, 64), description: "",
      version: text(x.version, 24), source: x.builtin ? "builtin" : "installed",
      builtin: !!x.builtin, enabled: x.enabled === true, toggleable: true, manage: "packs",
    });
  }
  for (const p of packs || []) {
    if (!p || typeof p.id !== "string") continue;
    entries.push({
      id: p.id, kind: "pack", name: text(p.name || p.id, 64), description: "",
      version: text(p.version, 24), source: p.builtin ? "builtin" : "installed",
      builtin: !!p.builtin, enabled: p.active === true, toggleable: false, manage: "packs",
    });
  }
  for (const s of skins || []) {
    if (!s || typeof s.id !== "string") continue;
    entries.push({
      id: s.id, kind: "skin", name: text(s.name || s.id, 64), description: "",
      source: "installed", enabled: s.active === true, toggleable: false, manage: "packs",
    });
  }
  for (const e of envs || []) {
    if (!e || typeof e.id !== "string") continue;
    entries.push({
      id: e.id, kind: "env", name: text(e.name || e.id, 64), description: "",
      source: "installed", enabled: e.disabled !== true, toggleable: false, manage: "advanced",
      active: e.active === true, priority: Number.isFinite(e.priority) ? e.priority : 0,
    });
  }

  const counts = {};
  for (const e of entries) counts[e.kind] = (counts[e.kind] || 0) + 1;
  return { entries, counts, kindLabel: KIND_LABEL, tierLabel: TIER_LABEL };
}

module.exports = { buildCatalog, KIND_LABEL, TIER_LABEL };
