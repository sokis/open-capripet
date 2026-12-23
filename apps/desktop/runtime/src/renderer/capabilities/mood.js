// mood.js — 情绪插值的纯数学能力（临界阻尼弹簧）。
//
// 只算「下一帧的 cur/vel」并返回，不持有 MOOD、不读配置、不碰画面。
// MOOD 快照仍在内核，避免改动 30+ 处 uniform 读取点。
// 不得 require('electron')。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PetMood = api;
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // 临界阻尼解析解：无过冲、无振荡；dt 上限 64ms，掉帧也不会炸。
  function step(cur, vel, target, o) {
    const opts = o || {};
    const tau = Math.max(0.12, (opts.springMs || 1350) / 1000);
    const s = Math.min(opts.dt ?? 16.67, 64) / 1000;
    const omega = 2 / tau, decay = Math.exp(-omega * s);
    const nextVel = { v: vel.v, a: vel.a };
    const nextCur = { v: cur.v, a: cur.a };
    for (const k of ["v", "a"]) {
      const x = cur[k] - target[k];
      const temp = (vel[k] + omega * x) * s;
      nextVel[k] = (vel[k] - omega * temp) * decay;
      nextCur[k] = target[k] + (x + temp) * decay;
    }
    nextCur.v = clamp(nextCur.v, -1, 1);
    nextCur.a = clamp(nextCur.a, 0, 1);
    return { cur: nextCur, vel: nextVel };
  }

  return { step };
});
