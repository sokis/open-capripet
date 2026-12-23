// ai/capabilities.js — 当前模型能做什么：工具/图片/推理/上下文窗口。
// 目录优先（pi-ai 静态模型表），本机/自定义缺失时用安全默认值 + ai.json 的 features 覆盖。
"use strict";
const { getProvider } = require("./providers.js");
const { loadPetAgent } = require("./loader.js");
const { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS } = require("./compaction.js");

function validWindow(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : fallback;
}

function normalizeFeatures(features) {
  const f = features && typeof features === "object" && !Array.isArray(features) ? features : {};
  return {
    tools: f.tools !== false,
    images: f.images === true,
    contextWindow: validWindow(f.contextWindow, DEFAULT_CONTEXT_WINDOW, 1024, 2_000_000),
    maxTokens: validWindow(f.maxTokens, DEFAULT_MAX_TOKENS, 16, 200_000),
  };
}

/**
 * @param {object} cfg 已归一化的 ai.json
 * @param {{module?: any, provider?: string, modelId?: string}} [opts]
 * @returns {Promise<{tools:boolean, images:boolean, thinking:boolean, input:string[],
 *   contextWindow:number, maxTokens:number}>}
 */
async function resolveCapabilities(cfg, opts = {}) {
  const c = cfg && typeof cfg === "object" ? cfg : {};
  const providerId = opts.provider || c.provider || "ollama";
  const meta = getProvider(providerId);
  const features = normalizeFeatures(c.features);
  const modelId = typeof opts.modelId === "string" && opts.modelId
    ? opts.modelId : (typeof c.model === "string" ? c.model.trim() : "");
  const base = {
    tools: features.tools,
    images: false,
    thinking: false,
    input: ["text"],
    contextWindow: features.contextWindow,
    maxTokens: features.maxTokens,
  };
  if (!meta) return base;
  let mod = opts.module || null;
  if (!mod && meta.kind === "cloud") {
    try { mod = await loadPetAgent(); } catch { mod = null; }
  }
  if (mod && typeof mod.getProviderModels === "function" && modelId) {
    let list = [];
    try { list = mod.getProviderModels(providerId) || []; } catch { list = []; }
    const info = list.find((m) => m && m.id === modelId);
    if (info) {
      const input = Array.isArray(info.input) && info.input.length ? info.input : ["text"];
      const thinking = info.reasoning === true;
      return {
        ...base,
        thinking,
        input,
        contextWindow: validWindow(info.contextWindow, base.contextWindow, 1024, 2_000_000),
        maxTokens: validWindow(info.maxTokens, base.maxTokens, 16, 200_000),
        images: features.images && input.includes("image"),
      };
    }
  }
  // 本机 / 自定义 / 目录里找不到的模型：没有推理能力元数据，图片由 features 决定。
  return {
    ...base,
    images: features.images,
    input: features.images ? ["text", "image"] : ["text"],
  };
}

module.exports = { resolveCapabilities, normalizeFeatures };
