// tray-icon.js — 无图标资源时的托盘图标兜底（代码内嵌青色圆点）。
"use strict";
const { nativeImage } = require("electron");

function makeTrayIcon() {
  const S = 32, cx = (S - 1) / 2, cy = (S - 1) / 2, r = 13;
  const buf = Buffer.alloc(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy <= r * r) {
        buf[i] = 20; buf[i + 1] = 190; buf[i + 2] = 235; buf[i + 3] = 255;
      }
    }
  }
  return nativeImage.createFromBuffer(buf, { width: S, height: S });
}

module.exports = { makeTrayIcon };
