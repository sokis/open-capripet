// host/boot-enter.js — 启动入场只发一次：手动启动走落地，登录项只淡入。
"use strict";

const platform = require("../hostkit/platform");

function createBootEnter({ getWin, isGateRun }) {
  let sent = false;
  return function sendBootEnter() {
    if (sent || isGateRun) return;
    const win = getWin();
    if (!win || win.isDestroyed()) return;
    sent = true;
    const variant = platform.wasOpenedAtLogin() ? "login" : "launch";
    win.webContents.send("pet:cmd", { type: "enter", variant });
  };
}

module.exports = { createBootEnter };
