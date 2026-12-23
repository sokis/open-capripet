// host/ring-window.js — 星环开花 bounds、工作区夹取、临时穿透。
// 开花不得写入 lastPetExtent / saveState，也不更新 state.P。
// 走位不是开菜单的默认路径：放不下整环时退 compact（不开花、窗口不变）。
"use strict";

const hostWindow = require("./window.js");

const HEAD_OFFSET_RATIO = 0.43;
const SWEEP_DEG = 300;
const START_DEG = 210;

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function scaleK(size) {
  const S = Number(size) || 128;
  const base = clamp(S / 128, 0.85, 2.8);
  // 与渲染器 ring-layout.scaleK 保持一致：无限尺寸超过 600 后继续长大。
  return S <= 600 ? base : Math.max(base, 2.8 * S / 600);
}

function bloomEdge(size) {
  const S = Number(size) || 128;
  return Math.max(S, 2 * Math.ceil(124 * scaleK(S)));
}

function defaultHead(size) {
  const S = Number(size) || 128;
  return { x: S / 2, y: HEAD_OFFSET_RATIO * S };
}

// 0° 向上、顺时针为正（与设计 210/270/330/30/90/150 一致，底部留 60° 给身体）。
function polar(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
}

function slotAngles(n, startDeg = START_DEG, sweepDeg = SWEEP_DEG) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  if (count <= 0) return [];
  if (count === 1) return [startDeg];
  const step = sweepDeg / (count - 1);
  return Array.from({ length: count }, (_, i) => {
    const raw = startDeg + i * step;
    return ((raw % 360) + 360) % 360;
  });
}

function normalizeBase(base, size) {
  if (!base) return null;
  const frame = hostWindow.normalizeFrame({
    x: base.x, y: base.y,
    width: base.w != null ? base.w : base.width,
    height: base.h != null ? base.h : base.height,
  });
  if (frame) return frame;
  const S = Number(size) || 128;
  if (!Number.isFinite(base.x) || !Number.isFinite(base.y)) return null;
  return { x: Math.round(base.x), y: Math.round(base.y), width: S, height: S };
}

function clampRectToWork(rect, work) {
  if (!work || !Number.isFinite(work.width) || work.width <= 0) {
    return { ...rect, clamped: false };
  }
  const width = Math.min(rect.width, work.width);
  const height = Math.min(rect.height, work.height);
  const maxX = work.x + work.width - width;
  const maxY = work.y + work.height - height;
  const x = Math.round(clamp(rect.x, work.x, Math.max(work.x, maxX)));
  const y = Math.round(clamp(rect.y, work.y, Math.max(work.y, maxY)));
  return {
    x, y, width: Math.round(width), height: Math.round(height),
    clamped: x !== Math.round(rect.x) || y !== Math.round(rect.y)
      || width !== rect.width || height !== rect.height,
  };
}

function slotFits(screenX, screenY, radius, work) {
  if (!work) return true;
  return screenX - radius >= work.x
    && screenY - radius >= work.y
    && screenX + radius <= work.x + work.width
    && screenY + radius <= work.y + work.height;
}

/**
 * 纯几何：给定基础窗、头部与工作区，计算开花方案。
 * 不移动宠物；空间不够时返回 compact（窗口保持基础尺寸，全部槽位在窗内）。
 */
function computeBloom(input) {
  const S = Number(input && input.size) || 128;
  const headIn = (input && input.head) || defaultHead(S);
  const head = {
    x: Number.isFinite(headIn.x) ? headIn.x : defaultHead(S).x,
    y: Number.isFinite(headIn.y) ? headIn.y : defaultHead(S).y,
  };
  const base = normalizeBase(input && input.base, S);
  const coreCount = Math.max(1, Math.min(6, Number(input && input.coreCount) || 6));
  const allSlots = slotAngles(coreCount);

  if (input && input.viewportKind === "framed") {
    return {
      ok: true,
      mode: "full",
      bounds: null,
      center: head,
      slots: allSlots,
      reason: "framed",
      offset: { x: 0, y: 0 },
    };
  }

  if (!base) {
    return { ok: false, mode: "compact", bounds: null, center: head, slots: slotAngles(4), reason: "no-base", offset: { x: 0, y: 0 } };
  }

  if (input && input.open === false) {
    return {
      ok: true,
      mode: "full",
      bounds: base,
      center: head,
      slots: allSlots,
      reason: "close",
      offset: { x: 0, y: 0 },
    };
  }

  const k = scaleK(S);
  const B = bloomEdge(S);
  const headScreen = { x: base.x + head.x, y: base.y + head.y };
  const ideal = { x: headScreen.x - B / 2, y: headScreen.y - B / 2, width: B, height: B };
  const work = input && input.workArea;
  const clamped = clampRectToWork(ideal, work);
  const hitR = 20 * k;
  const r1 = 62 * k;
  const visible = allSlots.filter((deg) => {
    const p = polar(headScreen.x, headScreen.y, r1, deg);
    return slotFits(p.x, p.y, hitR, work);
  });

  // 放不下就整环退「紧凑环」：不开花、不缩尺寸，全部槽位都在基础窗内。
  // 不再做「arc 半环」——它只能裁内环，外环（休息/更多/分组）会留在窗口外点不到，
  // 而「更多」是环模式下唯一的原生菜单入口。
  const fits = !work || (!clamped.clamped && visible.length >= allSlots.length);
  if (!fits) {
    return {
      ok: true,
      mode: "compact",
      bounds: base,
      center: head,
      slots: slotAngles(4),
      reason: "compact",
      offset: { x: 0, y: 0 },
    };
  }

  const bounds = {
    x: Math.round(ideal.x), y: Math.round(ideal.y), width: B, height: B,
  };
  const center = { x: headScreen.x - bounds.x, y: headScreen.y - bounds.y };
  return {
    ok: true,
    mode: "full",
    bounds,
    center,
    slots: allSlots,
    reason: "full",
    offset: { x: base.x - bounds.x, y: base.y - bounds.y },
  };
}


/** 开环时按现窗尺寸钉到新的左上角，不改边长，也不写 lastPetExtent。 */
function pinOpenFrame(cur, x, y) {
  if (!cur || !Number.isFinite(Number(cur.width)) || !Number.isFinite(Number(cur.height))) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(cur.width),
    height: Math.round(cur.height),
  };
}

function createRingWindow(deps) {
  let ringBase = null;
  let open = false;
  let forcedIgnore = false;

  function workAreaFor(base) {
    if (typeof deps.getWorkArea === "function") return deps.getWorkArea(base);
    return null;
  }

  function applyIgnore(on) {
    const win = deps.getWin && deps.getWin();
    if (typeof deps.applyIgnore === "function") return deps.applyIgnore(on);
    if (win) return hostWindow.applyIgnoreMouse(win, on);
    return !!on;
  }

  function restoreIgnore() {
    if (!forcedIgnore) return;
    forcedIgnore = false;
    const userOn = typeof deps.getClickThrough === "function" ? !!deps.getClickThrough() : false;
    applyIgnore(userOn);
  }

  function bloom(payload) {
    const win = deps.getWin && deps.getWin();
    const kind = typeof deps.getViewportKind === "function" ? deps.getViewportKind() : "windowed";
    const S = Number(payload && payload.size) || (ringBase && ringBase.width) || 128;
    const head = (payload && payload.head) || defaultHead(S);

    if (!payload || !payload.open) {
      // 优先用当前基础窗位置（拖动后的 payload.base），不要弹回开环时的旧坐标。
      const incoming = normalizeBase(payload && payload.base, S);
      const base = incoming || ringBase;
      ringBase = null;
      open = false;
      restoreIgnore();
      if (base && win && kind !== "framed") {
        // 缩窗这一下必须整窗不可见：渲染端虽然会先隐藏宠物层再发 bloom(false)，
        // 但 setBounds 是跨进程的，再叠加 GPU 合成/重载时，WindowServer 仍可能拿
        // 上一帧按新尺寸裁一帧（只剩宠物右上角）。宿主层用 opacity=0 兜底，
        // 等新尺寸提交后再恢复，任何渲染端时序都漏不出旧帧。
        const cur = win.getBounds ? win.getBounds() : null;
        const resizing = !!(cur && !hostWindow.framesEqual(cur, base));
        let opacity = 1;
        if (resizing && typeof win.setOpacity === "function") {
          try { opacity = win.getOpacity(); win.setOpacity(0); } catch { /* ignore */ }
        }
        const ack = hostWindow.applyFrame(win, base, { animate: false });
        if (resizing && typeof win.setOpacity === "function") {
          setTimeout(() => {
            try { if (!win.isDestroyed()) win.setOpacity(opacity); } catch { /* ignore */ }
          }, 48);
        }
        const got = (ack && ack.ok && win.getBounds) ? win.getBounds() : base;
        return { ok: true, mode: "full", bounds: got, center: head, slots: [], reason: "close", offset: { x: 0, y: 0 } };
      }
      return { ok: true, mode: "full", bounds: base, center: head, slots: [], reason: "close", offset: { x: 0, y: 0 } };
    }

    const live = (win && win.getBounds) ? win.getBounds() : null;
    const incoming = normalizeBase(payload.base, S) || live;
    if (!ringBase && incoming) ringBase = { ...incoming };
    const base = ringBase || incoming;
    const plan = computeBloom({
      open: true,
      head,
      size: S,
      base,
      workArea: workAreaFor(base),
      viewportKind: kind,
      coreCount: payload.coreCount,
    });

    open = true;
    if (plan.bounds && win && kind !== "framed") {
      // 开环时确保透明度回到 1：上一次关环的 opacity 保护定时器可能还没跑完。
      try { if (typeof win.setOpacity === "function") win.setOpacity(1); } catch { /* ignore */ }
      hostWindow.applyFrame(win, plan.bounds, { animate: false });
      if (win.getBounds) {
        const got = win.getBounds();
        plan.bounds = { x: got.x, y: got.y, width: got.width, height: got.height };
        if (base) {
          const headScreen = { x: base.x + head.x, y: base.y + head.y };
          plan.center = { x: headScreen.x - got.x, y: headScreen.y - got.y };
          plan.offset = { x: base.x - got.x, y: base.y - got.y };
        }
      }
    }
    forcedIgnore = true;
    applyIgnore(true);
    return plan;
  }

  function isOpen() { return open; }
  function getBase() { return ringBase ? { ...ringBase } : null; }

  // 关环由渲染器主导：它先隐藏宠物层、等透明帧合成后再缩回窗口，避免透明窗
  // 合成把开花窗的旧帧按新尺寸裁/缩放，闪出「窗口突然变形」。这里的兜底必须
  // 明显晚于正常关环（收拢 ~250ms + 两次合成帧），否则会在渲染器还没隐藏时
  // 抢先缩窗，正好制造那一下残影。只有渲染器真的卡死时才轮到它。
  // onClosed 在窗口真正复位后回调（菜单/面板要等窗口回到基础尺寸再弹）。
  function requestClose(win, opts = {}) {
    if (!open) return false;
    const onClosed = typeof opts === "function" ? opts : (opts && opts.onClosed);
    const delay = Number(opts && opts.delay) > 0 ? Number(opts.delay) : 1200;
    if (win && typeof win.isDestroyed === "function" && !win.isDestroyed()
      && win.webContents && typeof win.webContents.send === "function") {
      win.webContents.send("pet:cmd", { type: "ring", open: false });
    }
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      if (typeof onClosed === "function") onClosed();
    };
    const watch = setInterval(() => { if (!open) settle(); }, 16);
    setTimeout(() => { if (open) bloom({ open: false }); }, delay);
    return true;
  }

  return { bloom, isOpen, getBase, computeBloom, requestClose };
}

module.exports = {
  HEAD_OFFSET_RATIO,
  scaleK,
  bloomEdge,
  defaultHead,
  polar,
  slotAngles,
  computeBloom,
  pinOpenFrame,
  createRingWindow,
};
