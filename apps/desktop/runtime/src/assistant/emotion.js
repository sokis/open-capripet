// emotion.js — 情绪状态系统。
//
// 模型：二维连续量 valence（愉悦度 -1..1）+ arousal（唤醒度 0..1），再映射成可读标签。
// 为什么不用单一标签：标签硬切会造成反馈忽冷忽热，连续量 + 迟滞才能「切换自然」。
//
// 输入只有三种，全部可追溯：
//   observe(state, signalKey, cfg, now, meta)  来自交互/系统/环境的弱信号
//   explicit(state, moodKey, cfg, now)         用户在面板里明确选择心情（强信号）
//   decay(state, dtMs, cfg)                    随时间回归基线
// 每次输入都会产出一条 history entry（source / confidence / 时间），由服务层落盘。
'use strict';

const { clamp, round2 } = require('./util');

function initial(cfg) {
  const b = cfg.emotion?.baseline || { valence: 0.06, arousal: 0.34 };
  return {
    valence: round2(b.valence), arousal: round2(b.arousal),
    confidence: 0.2, observations: 0, updatedAt: 0, source: 'baseline'
  };
}

// 标签判定顺序固定，边界留一点重叠区做天然迟滞。
function labelOf(state) {
  const v = state.valence, a = state.arousal;
  if (v >= 0.45 && a >= 0.60) return 'excited';
  if (v >= 0.35) return 'happy';
  if (a >= 0.68 && v < 0.05) return 'stressed';
  if (a >= 0.56 && v >= 0.08) return 'focused';
  if (v <= -0.38 && a < 0.32) return 'low';
  if (a <= 0.24 || (v < -0.14 && a < 0.44)) return 'tired';
  return 'calm';
}

function feedback(state, cfg) {
  const key = labelOf(state);
  const f = (cfg.emotion?.labels || {})[key] || {
    label: key, tone: 'calm', bubble: '我在这儿', pet: 'idle', intensity: 0.7
  };
  return { key, ...f };
}

function entry(now, source, state, extra = {}) {
  return {
    at: now.getTime ? now.getTime() : Number(now),
    source,
    valence: state.valence,
    arousal: state.arousal,
    label: labelOf(state),
    confidence: state.confidence,
    ...extra
  };
}

function observe(state, signalKey, cfg, now, meta = {}) {
  const sig = (cfg.emotion?.signals || {})[signalKey];
  if (!sig) return { state, record: null, reason: 'unknown-signal' };
  const w = Number(sig.weight) || 0.1;
  const next = {
    valence: round2(clamp(state.valence + (Number(sig.valence) || 0) * w, -1, 1)),
    arousal: round2(clamp(state.arousal + (Number(sig.arousal) || 0) * w, 0, 1)),
    confidence: round2(clamp(state.confidence + 0.04 * w, 0, 1)),
    observations: (state.observations || 0) + 1,
    updatedAt: now.getTime ? now.getTime() : Number(now),
    source: signalKey
  };
  return { state: next, record: entry(now, signalKey, next, meta), reason: 'ok' };
}

function explicit(state, moodKey, cfg, now) {
  const target = (cfg.emotion?.explicitMoods || {})[moodKey];
  if (!target) return { state, record: null, reason: 'unknown-mood' };
  const w = Number(cfg.emotion?.signals?.explicit?.weight ?? 0.85);
  const next = {
    valence: round2(clamp(state.valence + (target.valence - state.valence) * w, -1, 1)),
    arousal: round2(clamp(state.arousal + (target.arousal - state.arousal) * w, 0, 1)),
    confidence: 1,
    observations: (state.observations || 0) + 1,
    updatedAt: now.getTime ? now.getTime() : Number(now),
    source: 'explicit'
  };
  return { state: next, record: entry(now, 'explicit', next, { mood: moodKey }), reason: 'ok' };
}

// 指数回归基线：halfLifeMs 后偏差减半。dt 由服务层传入，绝不用 Date.now() 隐式取值。
function decay(state, dtMs, cfg) {
  const half = Math.max(1000, Number(cfg.emotion?.halfLifeMs || 1200000));
  const k = Math.pow(0.5, Math.max(0, dtMs) / half);
  const b = cfg.emotion?.baseline || { valence: 0.06, arousal: 0.34 };
  return {
    ...state,
    valence: round2(b.valence + (state.valence - b.valence) * k),
    arousal: round2(b.arousal + (state.arousal - b.arousal) * k),
    confidence: round2(clamp(state.confidence * Math.pow(0.5, Math.max(0, dtMs) / (half * 3)), 0, 1))
  };
}

// 情绪对提醒强度的影响：低落/疲惫/紧绷时自动降级为「少打扰」。
function interruptLevel(state, cfg) {
  const f = feedback(state, cfg);
  const q = Number(f.intensity ?? 0.7);
  if (f.key === 'low' || f.key === 'tired') return 0;
  if (f.key === 'stressed') return 1;
  return q >= 0.8 ? 2 : 1;
}

module.exports = { initial, labelOf, feedback, observe, explicit, decay, interruptLevel, entry };
