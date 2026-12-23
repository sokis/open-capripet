// capabilities/ring-gesture.js — 用户显式开环手势（右键 / 双击）。
// 右键被聊天、临时冻结、冷却等「守卫」拦下时会退回原生上下文菜单——
// 那正是星环里「更多」打开的同一张菜单，用户看到的就是「右键星环有时变成更多」。
// 显式手势优先于这些自动守卫；只等抛掷落地（环开着时窗口被钉住，不跟弹跳跑）。

import { state } from "../runtime/state.js";
import { openRing, closeRing } from "./ring.js";

let bounceTimer = 0;

function openNow(opts) {
  return openRing({ ...opts, force: true, ignoreCooldown: true });
}

function openAfterBounce() {
  if (bounceTimer) return;
  bounceTimer = setTimeout(() => {
    bounceTimer = 0;
    if (state.RING && state.RING.open) return;
    if (state.P.dragging || state.pressing) return;
    if (state.P.bouncing) { openAfterBounce(); return; }
    void openNow({});
  }, 60);
}

export function openRingByGesture(opts = {}) {
  if (state.RING && state.RING.open) return Promise.resolve({ ok: true, already: true });
  if (state.P.dragging) return Promise.resolve({ ok: false, reason: "dragging" });
  if (state.P.bouncing) { openAfterBounce(); return Promise.resolve({ ok: true, pending: "bounce" }); }
  return openNow(opts);
}

export function toggleRingByGesture(opts = {}) {
  if (state.RING && state.RING.open) return closeRing({ ...opts, skipCooldown: true });
  return openRingByGesture(opts);
}
