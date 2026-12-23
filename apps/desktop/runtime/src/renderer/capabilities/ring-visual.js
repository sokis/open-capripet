// capabilities/ring-visual.js — 星环的「画面」层：槽位 DOM、轨道、星核点火、开合动画与标签。
// 状态机/命中/宿主分派留在 ring.js；这里只读 state、写 DOM，方便单独改视觉与编排。
// 容器动画只碰 transform/opacity；命中区从第一帧起就在最终槽位，动画期间点击不落空。

import { state } from "../runtime/state.js";
import { canInterrupt } from "../runtime/machine.js";
import { dismissBubble } from "../runtime/bubble.js";
import {
  defaultHead, unfurlTiming, unfurlOffset, ringCorePoint, orbitBandMarkup,
  labelPosition, LABEL_DELAY_MS, retractTiming, retractDrift, scaleK,
} from "./ring-layout.js";
import { slotMark, RING_CYAN, RING_AMBER } from "./ring-icons.js";

const FLASH_MS = 900;

// 关环：外环先收、内环后收（入场潮水的反向），每个卫星按 retractTiming 的延迟朝环外
// 飘 10px、缩到 .45 后淡掉；轨道/标签/星核同时淡掉，收完再交给窗口缩回。返回总时长给状态机等待。
export function beginRetract(layout = state.RING.layout) {
  const el = state.ringEl;
  if (!el || el.hidden) return 0;
  const plan = retractTiming(layout, { reduced: !!state.reducedMotion });
  if (state.reducedMotion) {
    el.classList.remove("is-open");
    return plan.total;
  }
  el.classList.add("is-closing");
  const byId = new Map(plan.items.map((it) => [it.id, it]));
  const slots = layout && Array.isArray(layout.slots) ? layout.slots : [];
  for (const [id, btn] of ringSlotNodes) {
    const t = byId.get(id);
    btn.style.animationDelay = `${t ? t.delay : 0}ms`;
    btn.style.animationDuration = `${t ? t.dur : 160}ms`;
    const slot = slots.find((s) => s.id === id);
    const drift = slot ? retractDrift(slot, layout) : { x: 0, y: 0 };
    btn.style.setProperty("--out-x", `${drift.x.toFixed(1)}px`);
    btn.style.setProperty("--out-y", `${drift.y.toFixed(1)}px`);
  }
  return plan.total || 160;
}


// 星核落位（不重复点火）：位置只跟「模式 + 中心」有关，同一屏幕位置上换窗口坐标不跳。
export function placeRingCore(point) {
  const el = state.ringCoreEl;
  state.RING.corePoint = point || null;
  if (!el) return;
  if (!point) { el.classList.remove("flare"); return; }
  el.style.left = `${point.x}px`;
  el.style.top = `${point.y}px`;
}

export function flareRingCore() {
  const el = state.ringCoreEl;
  if (!el || state.reducedMotion || !state.RING.corePoint) return;
  if (el.classList.contains("flare")) return;   // 开场那一拍继续，不重播
  void el.offsetWidth;   // 强制回流，让 keyframes 从头跑
  el.classList.add("flare");
}

export function preludeIgnition() {
  const S = state.P.w || 128;
  if (state.ringEl) state.ringEl.style.setProperty("--ring-k", String(scaleK(S)));
  // 头顶气泡会压住星核和上排卫星：开环先把当前这句收掉（内容本身已经说过）。
  dismissBubble();
  showRingLayer(true);
  placeRingCore(ringCorePoint("full", defaultHead(S), S));
  flareRingCore();
}


function slotColor(slot) {
  if (slot.kind === "ext" || slot.kind === "group") return RING_AMBER;
  return RING_CYAN;
}

const ringSlotNodes = new Map();
let ringOrbitKey = "";

export function clearSlotNodes() {
  ringSlotNodes.clear();
  if (state.ringSlotsEl) state.ringSlotsEl.innerHTML = "";
  ringOrbitKey = "";
}

export function renderSlots(layout) {
  const root = state.ringSlotsEl;
  if (!root) return;
  if (state.ringEl) state.ringEl.style.setProperty("--ring-k", String(layout.k || 1));
  const seen = new Set();
  const timing = new Map(
    unfurlTiming(layout, { reduced: !!state.reducedMotion }).items.map((it) => [it.id, it]));
  const swapping = performance.now() < (state.RING.swapUntil || 0);
  let order = 0;
  for (const slot of layout.slots) {
    const size = Math.max(12, Math.round(slot.diameter));
    const iconSize = Math.round(size * (24 / 28));
    const color = slotColor(slot);
    let btn = ringSlotNodes.get(slot.id);
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ring-sat";
      btn.dataset.id = slot.id;
      root.appendChild(btn);
      ringSlotNodes.set(slot.id, btn);
      // 从轨道内侧长出来的向量 + 顺时针错峰；只在创建时写，后续每帧只更新位置。
      const off = unfurlOffset(slot, layout);
      btn.style.setProperty("--from-x", `${off.x.toFixed(1)}px`);
      btn.style.setProperty("--from-y", `${off.y.toFixed(1)}px`);
      btn.dataset.enter = swapping ? "swap" : "unfurl";
      const t = timing.get(slot.id);
      if (t && !state.reducedMotion) {
        if (swapping) {
          // 二级菜单换圈：旧图标缩没的同时新图标弹出来，不要再从轨道内侧长一遍。
          btn.style.animationDelay = `${30 + Math.min(60, order * 8)}ms`;
          btn.style.animationDuration = "160ms";
        } else {
          btn.style.animationDelay = `${t.delay}ms`;
          btn.style.animationDuration = `${t.dur}ms`;
        }
      }
    }
    const key = `${slot.kind}:${slot.id}:${iconSize}`;
    if (btn.dataset.iconKey !== key) {
      btn.innerHTML = `<svg viewBox="0 0 28 28" width="${iconSize}" height="${iconSize}" aria-hidden="true">${slotMark(slot)}</svg>`;
      btn.dataset.iconKey = key;
    }
    const action = ((state.config && state.config.actions) || []).find((a) => a.id === slot.id);
    const busy = action && action.interruptible === false && state.playingActionId && state.playingActionId !== slot.id
      && !canInterrupt(state.state, (action.states && action.states[0]) || state.state, action);
    const cool = cooldownRemaining(action);
    const flash = state.RING.flash;
    const ack = flash && flash.slotId === slot.id && performance.now() - flash.at < FLASH_MS;
    btn.className = [
      "ring-sat",
      slot.kind,
      state.RING.hovered === slot.id ? "is-hover" : "",
      state.RING.pressed === slot.id ? "is-press" : "",
      ack ? (flash.tone === "fail" ? "is-refuse" : "is-ack") : "",
      busy ? "is-locked" : "",
      cool > 0 ? "is-cool" : "",
      slot.dimmed ? "is-dim" : "",
      slot.active ? "is-active" : "",
      btn.dataset.enter === "swap" ? "is-swap" : "",
    ].filter(Boolean).join(" ");
    order += 1;
    btn.setAttribute("aria-label", slot.label);
    btn.style.left = `${slot.x}px`;
    btn.style.top = `${slot.y}px`;
    btn.style.width = `${size}px`;
    btn.style.height = `${size}px`;
    btn.style.setProperty("--ring-ink", color);
    btn.style.opacity = slot.dimmed ? "0.45" : "";
    btn.style.color = "";
    seen.add(slot.id);
  }
  for (const [id, btn] of [...ringSlotNodes]) {
    if (seen.has(id)) continue;
    ringSlotNodes.delete(id);
    if (!btn.isConnected) continue;
    if (state.reducedMotion) { btn.remove(); continue; }
    // 换圈时旧槽位先淡出再移除：直接 remove 会留下一个「内环空洞」。
    btn.classList.add("is-leaving");
    btn.style.animationDelay = "0ms";
    btn.style.animationDuration = "";
    btn.style.pointerEvents = "none";
    setTimeout(() => { if (btn.isConnected) btn.remove(); }, 190);
  }
  drawOrbit(layout);
  updateLabel(layout);
  updateHint(layout);
}

function updateHint(layout) {
  const el = state.ringHintEl;
  if (!el) return;
  const now = performance.now();
  const show = now >= (state.RING.hintFrom || 0) && now < (state.RING.hintUntil || 0)
    && !state.RING.hovered && !state.RING.flash;
  el.classList.toggle("show", show);
  if (!show) return;
  const r = layout.mode === "compact" ? layout.r1 : layout.r2;
  el.style.left = `${layout.center.x}px`;
  el.style.top = `${Math.max(10, layout.center.y - r - 18 * (layout.k || 1))}px`;
}

function cooldownRemaining(action) {
  if (!action || !action.id || !action.cooldownMs) return 0;
  const last = state.actionLastAt && state.actionLastAt[action.id];
  if (!last) return 0;
  return Math.max(0, action.cooldownMs - (performance.now() - last));
}

function drawOrbit(layout) {
  const svg = state.ringOrbitEl;
  if (!svg) return;
  const key = `${layout.mode}:${Math.round(layout.center.x)}:${Math.round(layout.center.y)}:${layout.r1}:${layout.r2}`;
  if (key === ringOrbitKey) return;
  ringOrbitKey = key;
  const c = layout.center;
  const r = layout.mode === "compact" ? layout.r1 : layout.r2;
  // 300° 星尘带本身就是轨道，不画硬刻度尺、封口整圆或穿过身体的准星。
  svg.innerHTML = orbitBandMarkup(c.x, c.y, r);
}

function placeLabel(el, pos) {
  // 贴边槽位的标签不能飞出窗口；字号随 k 放大后按实际宽度/高度夹回来。
  const half = Math.min(Math.max(0, window.innerWidth / 2 - 4), (el.offsetWidth || 64) / 2);
  const x = Math.max(half + 8, Math.min(window.innerWidth - half - 8, pos.x));
  const y = Math.max(el.offsetHeight || 22, Math.min(window.innerHeight - 8, pos.y));
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

function updateLabel(layout) {
  const el = state.ringLabelEl;
  if (!el) return;
  const now = performance.now();
  const flash = state.RING.flash;
  if (flash && now - flash.at < FLASH_MS) {
    const slot = layout.slots.find((s) => s.id === flash.slotId);
    if (slot) {
      if (el.textContent !== flash.text) el.textContent = flash.text;
      el.className = `show is-flash ${flash.tone === "fail" ? "tone-fail" : "tone-ok"}`;
      placeLabel(el, labelPosition(slot, layout.center));
      return;
    }
  }
  const id = state.RING.hovered;
  const slot = id && layout.slots.find((s) => s.id === id);
  const show = slot && now - (state.RING.hoverSince || 0) >= LABEL_DELAY_MS;
  if (!show) {
    el.className = "";
    el.textContent = "";
    return;
  }
  const text = Array.from(slot.label || "").slice(0, 10).join("");
  if (el.textContent !== text) el.textContent = text;
  el.className = "show";
  placeLabel(el, labelPosition(slot, layout.center));
}

/** 光标离开环、等待自动收起时的「退场预告」：整环压暗，让等待看起来是有意的。 */
export function markRingAway(on) {
  if (state.ringEl) state.ringEl.classList.toggle("is-away", !!on);
}

export function showRingLayer(on) {
  const el = state.ringEl;
  if (!el) return;
  el.hidden = !on;
  el.classList.toggle("is-open", !!on);
  el.classList.toggle("has-hover", !!(on && state.RING.hovered));
  if (on) el.classList.remove("is-away");
  // 收拢中被重新打开：清掉 is-closing，否则新圆盘会重播「收回」而不是「展开」。
  if (on) el.classList.remove("is-closing");
  // 减动在开环时统一决定；中途不切，避免已经展开的圆盘重播动画。
  el.classList.toggle("is-reduced", !!state.reducedMotion);
  if (!on && state.ringCoreEl) state.ringCoreEl.classList.remove("flare");
}

