// action-feedback.js — 渲染器 ActionResult 的宿主账本与效果翻译。
// 从 AssistantService 抽出，避免 index.js 继续膨胀；逻辑仍是宿主策略，不是内容策略。
'use strict';
const { clamp, round2 } = require('./util');
const emotionMod = require('./emotion');

const EFFECT_COOLDOWN_MS = 20000;

function record(service, result) {
  if (!result || typeof result !== 'object') return false;
  const intentId = String(result.intentId || '').slice(0, 80);
  const status = String(result.status || 'acted').slice(0, 16);
  const scope = String(result.scope || 'pet').slice(0, 12);
  const seen = !!(intentId && service.actionSeen.has(intentId));
  // 同一 intentId 的「发生」只记一次；终态（completed/interrupted/cancelled/skipped）
  // 允许补记一条，但绝不重复应用效果——这正是一次交互一个终态的账本契约。
  if (seen && status === 'acted') return false;
  if (intentId && !seen) {
    service.actionSeen.add(intentId);
    while (service.actionSeen.size > 256) service.actionSeen.delete(service.actionSeen.values().next().value);
  }
  const now = service.now().getTime();
  const entry = {
    intentId,
    source: String(result.source || '-').slice(0, 20),
    kind: String(result.kind || '-').slice(0, 20),
    actionId: result.actionId ? String(result.actionId).slice(0, 40) : null,
    status,
    scope,
    effect: result.effect ? String(result.effect).slice(0, 20) : null,
    at: Number(result.at) || now,
  };
  service.actionLog.push(entry);
  while (service.actionLog.length > 64) service.actionLog.shift();
  if (!seen) {
    // 分开计数：动作 Intent / 卡片动作 / 本地微反应各有各的账，门禁按种类断言。
    if (scope === 'card') service.cardCount = (Number(service.cardCount) || 0) + 1;
    else if (scope === 'local') service.microCount = (Number(service.microCount) || 0) + 1;
    else service.actionCount = (Number(service.actionCount) || 0) + 1;
  }
  // 契约：只在 acted/completed 且这条 intent 还没结算过时应用一次效果；
  // interrupted/cancelled 只记账，不回滚也不二次生效。
  if (!seen && (status === 'acted' || status === 'completed') && entry.effect) {
    apply(service, entry.effect, result.strength);
  }
  return true;
}

function apply(service, effect, strength) {
  const eff = service.cfg.emotion?.effects?.[effect];
  if (!eff) return false;
  const now = service.now().getTime();
  if (now - (service.lastEffectAt[effect] || 0) < EFFECT_COOLDOWN_MS) return false;
  service.lastEffectAt[effect] = now;
  const w = Number(eff.weight) || 0.1;
  const s = clamp(Number(strength) || 1, 0, 1);
  const next = {
    ...service.emotion,
    valence: round2(clamp(service.emotion.valence + (Number(eff.valence) || 0) * w * s, -1, 1)),
    arousal: round2(clamp(service.emotion.arousal + (Number(eff.arousal) || 0) * w * s, 0, 1)),
    confidence: round2(clamp((service.emotion.confidence || 0) + 0.02, 0, 1)),
    observations: (service.emotion.observations || 0) + 1,
    updatedAt: now,
    source: `effect:${effect}`,
  };
  return service.commitEmotion(next, emotionMod.entry(service.now(), `effect:${effect}`, next));
}

function bind(service) {
  service.actionLog = [];
  service.actionSeen = new Set();
  service.actionCount = 0;
  service.cardCount = 0;
  service.microCount = 0;
  service.lastEffectAt = {};
  service.onActionResult = (result) => record(service, result);
}

module.exports = { bind, onActionResult: record, applyEffect: apply };
