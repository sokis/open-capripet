// gate-motion.js — 门禁进程的 prefers-reduced-motion 兜底。
//
// GitHub 的 macOS runner 默认开启「减少动态」，会让按普通动效断言的门禁在 CSS 媒体查询和
// 首次 matchMedia 处都进入 reduced 分支。门禁验证的是产品默认动效；在门禁进程里通过 CDP
// 把 prefers-reduced-motion 模拟成 no-preference，需要验证减动的门禁仍可显式设为 true。
"use strict";

function forceGateNoReducedMotion(app, log) {
  app.on("web-contents-created", (_event, contents) => {
    try {
      contents.debugger.attach("1.3");
      void contents.debugger
        .sendCommand("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
        })
        .catch((err) => log(`[gate] prefers-reduced-motion emulation failed: ${err && err.message}`));
    } catch (err) {
      log(`[gate] prefers-reduced-motion emulation unavailable: ${err && err.message}`);
    }
  });
}

module.exports = { forceGateNoReducedMotion };
