// host/pet-window.js — petRect、真实窗口与气泡带的统一协调。
// 能力只拿到稳定宠物几何；临时展示矩形绝不进入运动状态或持久化。
"use strict";

const { createBubbleBand } = require("./bubble-band.js");

function createPetWindow(deps) {
  const { hostWindow, pinOpenFrame, gateLog, saveState, BASE_SIZE } = deps;
  let lastPetExtent = null;
  let lastPosDesyncLogAt = 0;
  let bubbleFocusable = false;
  const getWin = () => {
    const win = deps.getWin();
    return win && !win.isDestroyed() ? win : null;
  };

  function rememberPetExtent(width, height) {
    lastPetExtent = hostWindow.rememberExtent(lastPetExtent, width, height) || lastPetExtent;
  }

  function basePetRect() {
    const win = getWin();
    if (!win) return null;
    const ring = deps.getRingWindow && deps.getRingWindow();
    const ringBase = ring && typeof ring.getBase === "function" ? ring.getBase() : null;
    const live = ringBase || win.getBounds();
    const extent = hostWindow.resolveExtent(lastPetExtent, live, { width: BASE_SIZE, height: BASE_SIZE });
    return { x: live.x, y: live.y, width: extent.width, height: extent.height };
  }

  const band = createBubbleBand({
    getWin,
    getBaseRect: basePetRect,
    getWorkArea: (pet) => {
      const point = { x: pet.x + pet.width / 2, y: pet.y + pet.height / 2 };
      return deps.screen.getDisplayNearestPoint(point).workArea;
    },
    getViewportKind: deps.getViewportKind,
    isRingOpen: () => {
      const ring = deps.getRingWindow && deps.getRingWindow();
      return !!(ring && ring.isOpen());
    },
  });

  function petExtent() {
    const extent = hostWindow.resolveExtent(lastPetExtent, band.petRect(), { width: BASE_SIZE, height: BASE_SIZE });
    rememberPetExtent(extent.width, extent.height);
    return extent;
  }

  function applyPetPos(x, y) {
    const ring = deps.getRingWindow && deps.getRingWindow();
    if (ring && ring.isOpen()) {
      const win = getWin();
      const cur = win ? win.getBounds() : null;
      const next = cur && pinOpenFrame(cur, x, y);
      if (!win || !next) return hostWindow.emptyAck({ x, y });
      return hostWindow.applyFrame(win, next, { animate: false });
    }
    const pet = hostWindow.buildPinnedBounds(x, y, petExtent());
    const next = band.frameForPet(pet) || pet;
    const win = getWin();
    if (!win) return hostWindow.emptyAck(next);
    const ack = hostWindow.applyFrame(win, next, { animate: false });
    if (ack.ok && hostWindow.isDesyncAnomaly(ack.dx, ack.dy)) {
      const time = Date.now();
      if (time - lastPosDesyncLogAt >= 250) {
        lastPosDesyncLogAt = time;
        gateLog(`[ghost] desync req=${ack.reqX},${ack.reqY} got=${ack.gotX},${ack.gotY} d=${ack.dx},${ack.dy} size=${ack.width}x${ack.height} state=${(deps.getPetState && deps.getPetState()) || "-"}`);
      }
    }
    if (ack.moved) saveState({ x: pet.x, y: pet.y });
    return ack;
  }

  function applyPetFrame(raw) {
    band.forceCollapse("set-frame");
    const next = hostWindow.normalizeFrame(raw);
    const win = getWin();
    if (!win || !next) return hostWindow.emptyAck(raw || {});
    const ack = hostWindow.applyFrame(win, next, { animate: false });
    if (ack.moved) saveState({ x: next.x, y: next.y });
    return ack;
  }

  // 只有可交互气泡（按钮 / 可滚动正文）才临时允许宠物窗拿键盘焦点；展示时不主动 focus，
  // 不打断用户正在打字。焦点由用户点击气泡获得；dismiss / 强制收回 / renderer reload 恢复。
  function setBubbleFocusable(on) {
    const win = getWin();
    const want = !!on;
    if (!win || typeof win.setFocusable !== "function" || want === bubbleFocusable) return bubbleFocusable;
    try {
      if (!want && typeof win.isFocused === "function" && win.isFocused()) win.blur();
      win.setFocusable(want);
    } catch { return bubbleFocusable; }
    bubbleFocusable = want;
    return bubbleFocusable;
  }

  return {
    rememberPetExtent, petExtent, applyPetPos, applyPetFrame,
    petRect: () => band.petRect(),
    request: (request) => band.request(request),
    report: (report) => band.report(report),
    forceCollapse: (reason) => { setBubbleFocusable(false); return band.forceCollapse(reason); },
    setBubbleFocusable,
    isMutating: () => band.isMutating(),
    snapshot: () => band.snapshot(),
    get lastPetExtent() { return lastPetExtent; },
  };
}

module.exports = { createPetWindow };
