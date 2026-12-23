// hostkit/notify.js — 系统通知（macOS 通知中心）：只负责「该不该弹 / 怎么弹」。
//
// 提醒调度在 assistant/reminders.js，这里不做业务判断。
// 门禁通过 _setTransport() 注入假 transport，验「该弹时调了、不该弹时没调」；
// 真实 macOS 送达无法在门禁可靠断言，这里不假装验过。
"use strict";

let transport = null;   // (opts) => boolean，门禁注入用

function defaultTransport() {
  try {
    const { Notification } = require("electron");
    if (!Notification || typeof Notification.isSupported === "function" && !Notification.isSupported()) return null;
    return ({ title, body, onClick }) => {
      const n = new Notification({ title: String(title || "").slice(0, 80), body: String(body || "").slice(0, 200) });
      if (typeof onClick === "function") n.on("click", onClick);
      n.show();
      return true;
    };
  } catch {
    return null;   // 非 Electron 环境（单测）没有系统通知，按「不可用」处理
  }
}

/** 发送一条系统通知；没有可用 transport（非 Electron / 系统不支持）时返回 false。 */
function notify(opts, log = () => {}) {
  const t = transport || defaultTransport();
  if (!t) return false;
  try {
    return t(opts || {}) !== false;
  } catch (e) {
    log(`[notify] 发送失败：${e.message}`);
    return false;
  }
}

/**
 * 该不该走系统通知（纯函数，便于单测）：
 * - 只在提醒类卡片上（rule / event / notification），普通 toast 不进通知中心；
 * - 开关 `systemNotify` 关掉就不弹；
 * - 宠物窗口可见且聚焦时不弹（用户正看着它，头顶气泡已经够了）。
 * 窗口隐藏或只可见但没聚焦（用户在别的 App 里）都算「需要系统通知」。
 */
function shouldNotify({ kind, settings, petVisible, petFocused } = {}) {
  if (settings && settings.systemNotify === false) return false;
  if (kind !== "rule" && kind !== "event" && kind !== "notification") return false;
  if (petVisible === true && petFocused === true) return false;
  return true;
}

/** 门禁/单测注入假 transport；传 null 恢复默认。 */
function _setTransport(fn) { transport = typeof fn === "function" ? fn : null; }

module.exports = { notify, shouldNotify, _setTransport };
