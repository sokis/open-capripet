// awareness.js — 感知决策的纯函数能力。
//
// 只判断「该不该触发」，不执行动作、不持有状态：冷却时间戳、状态机、气泡、
// 粒子仍由内核处理。这样才能单测阈值与冷却，又不必把 AWARE 搬出内核。
// 不得 require('electron')，不得改画面。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PetAwareness = api;
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  // 光标快速冲过来 → 惊喜。state 排除拖动/落地/睡眠，按下时也不打断。
  function shouldRush(o) {
    const c = (o && o.cfg) || {};
    if (!o) return false;
    if (o.state === "drag" || o.state === "drop" || o.state === "sleep" || o.pressing) return false;
    return o.speed > (c.rushSpeed || 1.05) &&
      o.prox > 0.50 &&
      o.approach > 0.18 &&
      o.now - (o.lastSurpriseAt || 0) > (c.rushCooldownMs || 10000);
  }

  // 游动中被冲近时先记账，站定后再兑现（2s 内有效）。
  function shouldDeferredRush(o) {
    const c = (o && o.cfg) || {};
    if (!o || !o.free || !o.pendingRushAt) return false;
    return o.now - o.pendingRushAt < 2000 &&
      o.stillMs < 900 &&
      o.now - (o.lastSurpriseAt || 0) > (c.rushCooldownMs || 10000);
  }

  // 你很久没动 → 朝你所在方向好奇张望。
  function shouldCurious(o) {
    const c = (o && o.cfg) || {};
    if (!o || !o.free) return false;
    return o.stillMs > (c.stillMs || 11000) &&
      o.now - (o.lastCuriousAt || 0) > (c.curiousCooldownMs || 30000);
  }

  // 光标停在旁边却没点 → 偶尔主动打招呼。rnd 由调用方注入，便于确定性测试。
  function shouldNudge(o) {
    const c = (o && o.cfg) || {};
    if (!o || !o.free) return false;
    return o.prox > 0.62 &&
      o.stillMs < 1800 &&
      o.now - (o.lastNudgeAt || 0) > (c.nudgeCooldownMs || 22000) &&
      (o.rnd ?? 1) < 0.004;
  }

  return { shouldRush, shouldDeferredRush, shouldCurious, shouldNudge };
});
