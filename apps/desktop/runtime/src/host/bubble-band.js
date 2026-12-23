// host/bubble-band.js — 同一宠物窗口的临时向上气泡带。
// 固定的是几何、安全与生命周期；气泡来源和动作能力不进入这一层。
"use strict";

const hostWindow = require("./window.js");

const MIN_BAND_HEIGHT = 24;
const BAND_RATIO = 0.40;
const OPACITY_RESTORE_MS = 48;
const MOVED_SUPPRESS_MS = 100;

function inlineResult(reason, request, bounds) {
  return {
    ok: true, mode: "inline", granted: 0, reason,
    bubbleId: request && request.bubbleId,
    generation: request && request.generation,
    ...(bounds ? { bounds } : {}),
  };
}

/** 纯几何：宠物中心所在工作区由调用方选择，不能用随 band 改变的窗口尺寸。 */
function planBubbleBand(petRect, requestedHeight, workArea, opts = {}) {
  const pet = hostWindow.normalizeFrame(petRect);
  const requested = Math.ceil(Number(requestedHeight));
  if (!pet || !Number.isFinite(requested) || requested <= 0 || !workArea) {
    return { granted: 0, reason: "bad-geometry", petRect: pet, bounds: null };
  }
  const gap = Number.isFinite(opts.screenGap) ? Math.max(0, opts.screenGap) : 0;
  const spaceAbove = pet.y - workArea.y;
  const available = Math.max(0, spaceAbove - gap);
  const maxBand = Math.max(0, Math.floor(workArea.height * BAND_RATIO));
  const granted = Math.max(0, Math.min(requested, maxBand, Math.floor(available)));
  const bounds = {
    x: pet.x, y: pet.y - granted,
    width: pet.width, height: pet.height + granted,
  };
  return {
    granted,
    reason: granted >= MIN_BAND_HEIGHT ? null : "insufficient-space",
    spaceAbove, available, maxBand, petRect: pet, bounds,
  };
}

function validRequest(request) {
  return !!(request && typeof request.bubbleId === "string" && request.bubbleId
    && request.bubbleId.length <= 96 && Number.isInteger(request.generation)
    && request.generation > 0 && Number.isFinite(request.height) && request.height >= 0);
}

function createBubbleBand(deps) {
  let active = null;
  let opacityGeneration = 0;
  let opacityTimer = null;
  let restoreOpacity = null;
  let mutationUntil = 0;
  const now = deps.now || Date.now;
  const later = deps.setTimeout || setTimeout;
  const cancel = deps.clearTimeout || clearTimeout;

  function getWin() {
    const win = deps.getWin && deps.getWin();
    return win && !(typeof win.isDestroyed === "function" && win.isDestroyed()) ? win : null;
  }

  function baseRect() {
    if (active) return { ...active.baseRect };
    const base = deps.getBaseRect && deps.getBaseRect();
    return hostWindow.normalizeFrame(base);
  }

  function petRect() { return baseRect(); }

  function restoreOpacityNow(win) {
    if (opacityTimer) cancel(opacityTimer);
    opacityTimer = null;
    opacityGeneration += 1;
    const value = restoreOpacity;
    restoreOpacity = null;
    if (value === null || !win || typeof win.setOpacity !== "function") return;
    try { win.setOpacity(value); } catch { /* 已销毁窗口无需恢复 */ }
  }

  function scheduleOpacity(win, generation) {
    if (opacityTimer) cancel(opacityTimer);
    opacityTimer = later(() => {
      if (generation !== opacityGeneration) return;
      opacityTimer = null;
      const value = restoreOpacity;
      restoreOpacity = null;
      try {
        if (!win.isDestroyed() && value !== null) win.setOpacity(value);
      } catch { /* 生命周期竞态下不再触碰旧窗口 */ }
    }, OPACITY_RESTORE_MS);
  }

  function mutate(next, protectResize) {
    const win = getWin();
    const target = hostWindow.normalizeFrame(next);
    if (!win || !target) return hostWindow.emptyAck(next || {});
    mutationUntil = now() + MOVED_SUPPRESS_MS;
    const cur = win.getBounds();
    const resizing = protectResize && !hostWindow.framesEqual(cur, target)
      && (cur.width !== target.width || cur.height !== target.height);
    if (!resizing) return hostWindow.applyFrame(win, target, { animate: false });

    // 连续扩收时保留最初的真实透明度，绝不把上一笔事务的 0 当作恢复值。
    if (restoreOpacity === null && typeof win.getOpacity === "function") {
      try { restoreOpacity = win.getOpacity(); } catch { restoreOpacity = 1; }
    }
    if (restoreOpacity === null) restoreOpacity = 1;
    const generation = ++opacityGeneration;
    try { win.setOpacity(0); } catch { /* 不支持透明度时仍执行几何事务 */ }
    const ack = hostWindow.applyFrame(win, target, { animate: false });
    scheduleOpacity(win, generation);
    return ack;
  }

  function collapseCurrent() {
    if (!active) return { ok: true, bounds: baseRect() };
    const previous = active;
    active = null;
    const ack = mutate(previous.baseRect, true);
    return { ...ack, bounds: previous.baseRect };
  }

  function request(raw) {
    if (!validRequest(raw)) return { ok: false, mode: "inline", granted: 0, reason: "bad-request" };
    const req = { bubbleId: raw.bubbleId, generation: raw.generation, height: raw.height };
    const win = getWin();
    if (!win) return { ok: false, mode: "inline", granted: 0, reason: "window-not-ready" };

    if (req.height === 0) {
      if (!active) return inlineResult("closed", req, baseRect());
      if (active.id !== req.bubbleId || active.generation !== req.generation) {
        return { ok: false, mode: "band", granted: active.granted, reason: "stale" };
      }
      const closed = collapseCurrent();
      return { ...closed, ok: closed.ok !== false, mode: "inline", granted: 0,
        bubbleId: req.bubbleId, generation: req.generation };
    }
    if (active && active.id === req.bubbleId && req.generation < active.generation) {
      return { ok: false, mode: "band", granted: active.granted, reason: "stale" };
    }
    if ((deps.getViewportKind && deps.getViewportKind()) === "framed") {
      collapseCurrent();
      return inlineResult("framed", req, baseRect());
    }
    if (deps.isRingOpen && deps.isRingOpen()) {
      collapseCurrent();
      return inlineResult("ring-open", req, baseRect());
    }

    const base = baseRect();
    if (!base) return inlineResult("no-pet-rect", req);
    const work = deps.getWorkArea && deps.getWorkArea(base);
    const plan = planBubbleBand(base, req.height, work, deps.geometry);
    if (plan.granted < MIN_BAND_HEIGHT) {
      collapseCurrent();
      return inlineResult(plan.reason || "insufficient-space", req, base);
    }
    if (active && active.id === req.bubbleId && active.generation === req.generation
      && plan.granted <= active.granted) {
      return { ok: true, mode: "band", granted: active.granted,
        bubbleId: active.id, generation: active.generation, bounds: getWin().getBounds() };
    }

    // 新代际直接基于稳定 petRect 调整，不先缩窗；active 先更新，moved 读取的就是新宠物坐标。
    active = {
      id: req.bubbleId, generation: req.generation, baseRect: base,
      granted: plan.granted, opacityGeneration, expiresAt: active
        && active.id === req.bubbleId && active.generation === req.generation ? active.expiresAt : null,
    };
    const ack = mutate(plan.bounds, true);
    if (!ack.ok) {
      active = null;
      mutate(base, true);
      return { ok: false, mode: "inline", granted: 0, reason: "apply-failed", bounds: base };
    }
    active.opacityGeneration = opacityGeneration;
    return { ok: true, mode: "band", granted: plan.granted,
      bubbleId: req.bubbleId, generation: req.generation, bounds: win.getBounds() };
  }

  function report(raw) {
    if (!active || !raw || raw.bubbleId !== active.id || raw.generation !== active.generation) return false;
    active.expiresAt = raw.visible && Number.isFinite(raw.expiresAt) ? raw.expiresAt : null;
    return true;
  }

  function frameForPet(raw) {
    const pet = hostWindow.normalizeFrame(raw);
    if (!pet) return null;
    if (!active) return pet;
    active.baseRect = pet;
    return { x: pet.x, y: pet.y - active.granted,
      width: pet.width, height: pet.height + active.granted };
  }

  function forceCollapse(reason = "host") {
    const hadBand = !!active;
    const result = collapseCurrent();
    const win = getWin();
    if (!hadBand && restoreOpacity !== null) restoreOpacityNow(win);
    if (hadBand && win && win.webContents && typeof win.webContents.send === "function") {
      win.webContents.send("pet:cmd", { type: "bubbleBandReset", reason: String(reason).slice(0, 40) });
    }
    return { ...result, ok: result.ok !== false, mode: "inline", granted: 0, reason };
  }

  function snapshot() {
    return {
      active: active ? {
        id: active.id, generation: active.generation, baseRect: { ...active.baseRect },
        granted: active.granted, opacityGeneration: active.opacityGeneration, expiresAt: active.expiresAt,
      } : null,
      opacityGeneration, restoreOpacity,
    };
  }

  return {
    request, report, petRect, frameForPet, forceCollapse, snapshot,
    isMutating: () => now() < mutationUntil,
    dispose: () => restoreOpacityNow(getWin()),
  };
}

module.exports = {
  MIN_BAND_HEIGHT, BAND_RATIO, OPACITY_RESTORE_MS,
  planBubbleBand, createBubbleBand,
};
