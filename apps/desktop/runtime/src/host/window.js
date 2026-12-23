// host/window.js — 主进程窗口原语，能力碰系统的唯一端口。
//
// 职责：把「钉尺寸搬窗 / 忽略鼠标」收成可测试的纯函数 + 薄适配，
// 由 main.js 的 IPC handler 调用。setBounds 的第二参必须为 false：
// 系统插值会让连续搬窗在两个位置之间对打。
//
// 不得：实现视口策略（跟随小窗 vs 工作区大窗）、渲染、遥测；
// 不得被渲染器能力直接 require('electron')。本文件是可替换后端——
// 日后若把 setBounds 换成原生实现，应保持这些纯函数契约以便对账。
"use strict";

const DEFAULT_PET_SIZE = 128;
const DESYNC_LOG_PX = 2;

function rememberExtent(last, width, height) {
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return { width, height };
  }
  return last || null;
}

function resolveExtent(last, liveBounds, fallback) {
  if (last && last.width > 0 && last.height > 0) return last;
  if (liveBounds && liveBounds.width > 0 && liveBounds.height > 0) {
    return { width: liveBounds.width, height: liveBounds.height };
  }
  const size = fallback && fallback.width > 0 ? fallback : { width: DEFAULT_PET_SIZE, height: DEFAULT_PET_SIZE };
  return { width: size.width, height: size.height };
}

function buildPinnedBounds(x, y, extent) {
  const ext = resolveExtent(extent, null, { width: DEFAULT_PET_SIZE, height: DEFAULT_PET_SIZE });
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: ext.width,
    height: ext.height
  };
}

function normalizeFrame(b) {
  if (!b || typeof b !== "object") return null;
  const width = Number.isFinite(b.width) ? b.width : b.w;
  const height = Number.isFinite(b.height) ? b.height : b.h;
  if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  return {
    x: Math.round(b.x),
    y: Math.round(b.y),
    width: Math.round(width),
    height: Math.round(height)
  };
}

function framesEqual(a, b) {
  return !!(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

function desyncDelta(got, requested) {
  return {
    dx: (got && requested) ? got.x - requested.x : 0,
    dy: (got && requested) ? got.y - requested.y : 0
  };
}

function isDesyncAnomaly(dx, dy, threshold) {
  const limit = Number.isFinite(threshold) ? threshold : DESYNC_LOG_PX;
  return Math.abs(dx) >= limit || Math.abs(dy) >= limit;
}

function emptyAck(req) {
  const reqX = req && Number.isFinite(req.x) ? Math.round(req.x) : 0;
  const reqY = req && Number.isFinite(req.y) ? Math.round(req.y) : 0;
  return { ok: false, moved: false, reqX, reqY, gotX: 0, gotY: 0, dx: 0, dy: 0 };
}

function ackFrom(cur, requested, moved) {
  const d = desyncDelta(cur, requested);
  return {
    ok: true,
    moved: !!moved,
    reqX: requested.x,
    reqY: requested.y,
    gotX: cur.x,
    gotY: cur.y,
    dx: d.dx,
    dy: d.dy,
    width: cur.width,
    height: cur.height
  };
}

// win 需提供 getBounds / setBounds。animate 默认 false，不得在小窗跟随路径打开。
function applyFrame(win, bounds, opts) {
  const next = normalizeFrame(bounds);
  if (!win || typeof win.getBounds !== "function" || typeof win.setBounds !== "function" || !next) {
    return emptyAck(bounds);
  }
  const cur = win.getBounds();
  if (framesEqual(cur, next)) return ackFrom(cur, next, false);
  const animate = !!(opts && opts.animate);
  win.setBounds(next, animate);
  const got = win.getBounds();
  return ackFrom(got, next, true);
}

function applyIgnoreMouse(win, on) {
  if (!win || typeof win.setIgnoreMouseEvents !== "function") return !!on;
  win.setIgnoreMouseEvents(!!on, { forward: true });
  return !!on;
}

module.exports = {
  DEFAULT_PET_SIZE,
  DESYNC_LOG_PX,
  rememberExtent,
  resolveExtent,
  buildPinnedBounds,
  normalizeFrame,
  framesEqual,
  desyncDelta,
  isDesyncAnomaly,
  emptyAck,
  applyFrame,
  applyIgnoreMouse
};
