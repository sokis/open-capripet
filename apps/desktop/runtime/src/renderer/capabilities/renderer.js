// renderer.js — 绘制能力：输入本帧贴图、offset、已算好的姿态，输出 canvas 像素。
//
// 不重写 shader，不搬姿态计算。预乘 alpha + 每帧全透明清除属于此能力的默认
// 清除路径，拆分时不得丢失。画布定位按 viewport 的 offset（windowed 下恒为 0）。
// 不得 require('electron')；需要视口状态时用 ctx.capabilities.get("viewport")。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PetRenderer = api;
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  function createRenderer(hooks) {
    const h = hooks || {};
    return {
      id: "renderer.default",
      disabled: false,
      ctx: null,
      setup(ctx) { this.ctx = ctx; },
      draw(frame) {
        const vp = this.ctx && this.ctx.capabilities && this.ctx.capabilities.get("viewport");
        const snap = vp && typeof vp.snapshot === "function" ? vp.snapshot() : (frame && frame.viewport) || null;
        if (typeof h.place === "function" && snap) h.place(snap);
        if (typeof h.draw === "function") h.draw(frame);
        if (typeof h.captureGhost === "function") h.captureGhost(frame);
      },
      dispose() { this.ctx = null; }
    };
  }

  return { createRenderer };
});
