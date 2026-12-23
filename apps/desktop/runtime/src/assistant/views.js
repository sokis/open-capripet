// assistant/views.js — 从 assistant/index.js 抽出的只读视图/回报方法（mixin，保住 800 行上限）。
"use strict";
const emotionMod = require("./emotion");

module.exports = {
  // 渲染端上报：情绪真的作用到了哪些表现量（速度、呼吸、色温…）
  noteMoodApplied(payload) {
    if (!payload || typeof payload !== 'object') return false;
    this.moodApplied = payload;
    this.moodAppliedAt = this.now().getTime();
    return true;
  },

  moodSnapshot() {
    const fb = emotionMod.feedback(this.emotion, this.cfg);
    return {
      ok: true,
      state: { ...this.emotion },
      feedback: fb,
      manual: this.manualMood ? { ...this.manualMood } : null,
      moods: Object.keys(this.cfg.emotion?.explicitMoods || {}),
      labels: this.cfg.emotion?.labels || {},
      providers: this.moodBus.providers(),
      inputs: this.moodBus.inputs.slice(-12),
      applied: this.moodApplied,
      appliedAt: this.moodAppliedAt,
      track: this.track24h(),
      ai: {
        enabled: this.settings.moodAi === true && !!this.settings.moodAiEndpoint,
        endpoint: this.settings.moodAiEndpoint || '',
        schema: 'mood-input/1',
        note: '把结构化上下文 POST 给外部模型，返回 {valence, arousal, confidence, reason} 即可接入；未启用时不产生任何请求或假数据。'
      }
    };
  }

};
