// behavior.js — 行为选择的纯函数能力：微动作池筛选与加权抽取。
//
// 只做选择，不持有 BEH、不执行动作、不碰画面；随机源由调用方注入，
// 便于确定性测试。动作链生成因依赖较多语义表，仍留内核。
// 不得 require('electron')。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PetBehavior = api;
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  // 移动中只保留允许移动播放的动作，并排除最近播过的；空了就清空去重表重来。
  function filterMicros(micros, moving, recent) {
    const list = micros || [];
    const seen = recent || [];
    let pool = list.filter((m) => (!moving || m.moving) && !seen.includes(m.name));
    let reset = false;
    if (!pool.length) {
      reset = true;
      pool = list.filter((m) => !moving || m.moving);
    }
    return { pool, reset };
  }

  // 按权重抽取；返回 null 表示池为空或权重全零。
  function pickWeighted(pool, weightOf, rnd) {
    const list = pool || [];
    if (!list.length) return null;
    const w = typeof weightOf === "function" ? weightOf : () => 1;
    const total = list.reduce((s, m) => s + w(m), 0);
    if (!(total > 0)) return null;
    let r = (typeof rnd === "function" ? rnd() : Math.random()) * total;
    for (const m of list) {
      r -= w(m);
      if (r <= 0) return m;
    }
    return list[list.length - 1];
  }

  return { filterMicros, pickWeighted };
});
