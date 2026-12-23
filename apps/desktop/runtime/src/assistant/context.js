// assistant/context.js — 宠物感知快照：给 AI 用的场景/情绪/天气/人格摘要。
// 只输出结构化短字段，不含任何用户原文。
"use strict";

const { stamp } = require("./util");

function petContext(assistant, packHost, featureEnabled) {
  let brief = null;
  try { brief = assistant ? assistant.brief() : null; } catch { brief = null; }
  // 包清单（pack.json）才有 animations/persona/traits；packHost.manifest 是雪碧图
  // manifest（只有 states/sheets），拿它取这三个字段会恒为空，导致 AI 状态白名单失守。
  const manifest = (packHost && packHost.bundle && packHost.bundle.pack &&
    packHost.bundle.pack.manifest) || {};
  const persona = manifest.persona || {};
  const traits = manifest.traits && typeof manifest.traits === "object" ? manifest.traits : null;
  // 有效运行时配置含已启用 DLC 的合成状态/动作；缺失时回退基础包清单。
  const cfg = packHost && packHost.config ? packHost.config : null;
  const animations = cfg && cfg.animations ? cfg.animations : (manifest.animations || {});
  const actions = cfg && Array.isArray(cfg.actions)
    ? cfg.actions.map((a) => ({
        id: a.id,
        label: a.label || a.id,
        states: Array.isArray(a.states) ? a.states : [],
      }))
    : [];
  return {
    scene: brief ? {
      id: brief.scene,
      label: brief.sceneLabel,
      reason: brief.sceneReason,
      confidence: brief.sceneConfidence,
    } : null,
    mood: brief && brief.emotion ? {
      key: brief.emotion.key,
      label: brief.emotion.label,
      confidence: brief.emotion.confidence,
      valence: brief.emotion.valence,
      arousal: brief.emotion.arousal,
    } : null,
    weather: brief && brief.weather ? {
      desc: brief.weather.desc,
      temp: brief.weather.temp,
      rain: !!brief.weather.rain,
      snow: !!brief.weather.snow,
    } : null,
    persona: {
      // 用户可在设置里覆盖称呼；运行时配置才是生效值，清单只作缺省。
      name: (cfg && cfg.petName) || persona.name || "",
      address: cfg && typeof cfg.petAddress === "string"
        ? cfg.petAddress
        : (persona.address || ""),
      language: persona.language || "",
      traits,
    },
    states: Object.keys(animations),
    actions,
    // 记忆摘要（≤400 字）：只给 AI 拼上下文用，不含聊天原文；记忆能力关闭时不注入。
    memory: (typeof featureEnabled !== "function" || featureEnabled("pet.memory"))
      && assistant && assistant.memory ? assistant.memory.digest() : '',
    // 用户约定：稳定 system 前缀的一部分（优先级高于记忆事实与现场状态）。
    // 不在 sections 里：约定变更会重建 Agent，这是 P1「稳定前缀」允许的变化。
    agreements: (typeof featureEnabled !== "function" || featureEnabled("pet.memory"))
      && assistant && assistant.memory && typeof assistant.memory.agreements === "function"
      ? assistant.memory.agreements() : [],
    // 本地时间基准：让模型能可靠理解「明天下午」「今天上午」；只进动态上下文，不进稳定 system。
    time: (() => {
      try {
        const t = typeof assistant.now === "function" ? assistant.now() : new Date();
        return {
          now: stamp(t),
          iso: t.toISOString(),
          hour: t.getHours(),
          weekday: t.getDay(),
        };
      } catch { return null; }
    })(),
  };
}

module.exports = { petContext };
