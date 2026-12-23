// viewport.js — 位置 / 视口能力。对外只暴露 moveTo，以及 pos / frame / offset。
//
// 默认 windowed：约 128pt 跟随小窗 + 同步搬窗。offset 基本恒定（角色居中于画布）。
// framed 仅在 settings / 环境变量 / --viewport=framed 显式打开时启用，不得作为
// 失败回退，也不是残影的根治手段。
//
// 不得 require('electron')；搬窗只走 ctx.host.window。不得直接调用其他能力。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PetViewport = api;
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  const DEFAULT_KIND = "windowed";
  const DEFAULT_PET_SIZE = 128;
  const KINDS = { windowed: "windowed", framed: "framed" };

  function petSize(size) {
    const width = size && Number.isFinite(size.width) ? size.width : (size && Number.isFinite(size.w) ? size.w : DEFAULT_PET_SIZE);
    const height = size && Number.isFinite(size.height) ? size.height : (size && Number.isFinite(size.h) ? size.h : width);
    return { width, height };
  }

  function point(x, y) {
    return { x: Number(x) || 0, y: Number(y) || 0 };
  }

  function argValue(argv, prefix) {
    if (!Array.isArray(argv)) return null;
    const hit = argv.find((a) => typeof a === "string" && a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : null;
  }

  // 只有精确的 "framed" 才打开实验实现；其余一切（未设、空、拼写错误）都是 windowed。
  function coerceKind(raw) {
    if (raw == null) return null;
    const v = String(raw).trim().toLowerCase();
    if (!v) return null;
    return v === KINDS.framed ? KINDS.framed : KINDS.windowed;
  }

  function resolveViewportKind(input) {
    const src = input || {};
    const fromArgv = argValue(src.argv, "--viewport=");
    const env = src.env || {};
    const fromEnv = env.CAPRICORN_VIEWPORT || env.XPET_VIEWPORT;
    const fromSettings = src.settings && src.settings.viewport;
    const picked = coerceKind(src.explicit) || coerceKind(fromSettings) || coerceKind(fromEnv) || coerceKind(fromArgv);
    return picked || DEFAULT_KIND;
  }

  function clampPos(pos, work, size) {
    const p = point(pos && pos.x, pos && pos.y);
    const s = petSize(size);
    if (!work || !Number.isFinite(work.x) || !Number.isFinite(work.width)) return p;
    const maxX = work.x + work.width - s.width;
    const maxY = work.y + work.height - s.height;
    return {
      x: Math.min(Math.max(p.x, work.x), Math.max(work.x, maxX)),
      y: Math.min(Math.max(p.y, work.y), Math.max(work.y, maxY))
    };
  }

  function offsetFrom(pos, frame) {
    return { x: pos.x - frame.x, y: pos.y - frame.y };
  }

  function screenFrom(frame, offset) {
    return { x: frame.x + offset.x, y: frame.y + offset.y };
  }

  function posConsistent(pos, frame, offset, tolerance) {
    const got = screenFrom(frame, offset);
    const lim = Number.isFinite(tolerance) ? tolerance : 1;
    return Math.abs(got.x - pos.x) <= lim && Math.abs(got.y - pos.y) <= lim;
  }

  // frame 跟随 pos，角色画在 128 画布正中，offset 为 (0,0)。
  function windowedLayout(pos, size) {
    const s = petSize(size);
    const frame = {
      x: Math.round(pos.x),
      y: Math.round(pos.y),
      width: s.width,
      height: s.height
    };
    const next = { x: frame.x, y: frame.y };
    return { pos: next, frame, offset: { x: 0, y: 0 } };
  }

  // frame 钉在工作区，只改 pos / offset。不得当作默认。
  function framedLayout(pos, work, size) {
    const s = petSize(size);
    const wa = work || { x: 0, y: 0, width: s.width, height: s.height };
    const frame = {
      x: Math.round(wa.x),
      y: Math.round(wa.y),
      width: Math.round(wa.width),
      height: Math.round(wa.height)
    };
    const next = clampPos(pos, frame, s);
    const rounded = { x: Math.round(next.x), y: Math.round(next.y) };
    return { pos: rounded, frame, offset: offsetFrom(rounded, frame) };
  }

  function snapshotOf(vp) {
    return {
      kind: vp.kind,
      pos: { x: vp.pos.x, y: vp.pos.y },
      frame: { x: vp.frame.x, y: vp.frame.y, width: vp.frame.width, height: vp.frame.height },
      offset: { x: vp.offset.x, y: vp.offset.y }
    };
  }

  function attachCommon(vp) {
    vp.disabled = false;
    vp.snapshot = function () { return snapshotOf(vp); };
    vp.dispose = function () { vp.ctx = null; };
    return vp;
  }

  function createWindowedViewport() {
    const vp = attachCommon({
      id: "viewport.windowed",
      kind: KINDS.windowed,
      pos: { x: 0, y: 0 },
      frame: { x: 0, y: 0, width: DEFAULT_PET_SIZE, height: DEFAULT_PET_SIZE },
      offset: { x: 0, y: 0 },
      size: petSize(),
      work: null,
      lastAck: null,
      ctx: null,
      setup(ctx, init) {
        this.ctx = ctx;
        if (init && init.size) this.size = petSize(init.size);
        if (init && init.work) this.work = init.work;
        const start = init && init.pos ? init.pos : this.pos;
        const layout = windowedLayout(start, this.size);
        this.pos = layout.pos;
        this.frame = layout.frame;
        this.offset = layout.offset;
      },
      moveTo(x, y) {
        const layout = windowedLayout({ x, y }, this.size);
        const same = layout.pos.x === this.pos.x && layout.pos.y === this.pos.y;
        this.pos = layout.pos;
        this.frame = layout.frame;
        this.offset = layout.offset;
        if (!this.ctx || !this.ctx.host || !this.ctx.host.window || typeof this.ctx.host.window.setPos !== "function") {
          this.lastAck = { ok: false, moved: false, dx: 0, dy: 0, reqX: layout.pos.x, reqY: layout.pos.y, gotX: layout.pos.x, gotY: layout.pos.y };
          return this.lastAck;
        }
        if (same && this.lastAck && this.lastAck.ok) {
          this.lastAck = { ...this.lastAck, moved: false, dx: 0, dy: 0 };
          return this.lastAck;
        }
        const ack = this.ctx.host.window.setPos(layout.frame.x, layout.frame.y) || { ok: true, moved: !same, dx: 0, dy: 0 };
        this.lastAck = ack;
        return ack;
      },
      // 开环时只搬开花窗位置，不把内部 frame 改回基础 128（尺寸由主进程保持现窗）。
      pinBloom(x, y) {
        const nx = Math.round(x), ny = Math.round(y);
        const prev = this.frame || { x: 0, y: 0, width: this.size.width, height: this.size.height };
        const same = prev.x === nx && prev.y === ny;
        this.frame = { x: nx, y: ny, width: prev.width, height: prev.height };
        if (!this.ctx || !this.ctx.host || !this.ctx.host.window || typeof this.ctx.host.window.setPos !== "function") {
          this.lastAck = { ok: false, moved: false, dx: 0, dy: 0, reqX: nx, reqY: ny, gotX: nx, gotY: ny };
          return this.lastAck;
        }
        if (same && this.lastAck && this.lastAck.ok) {
          this.lastAck = { ...this.lastAck, moved: false, dx: 0, dy: 0 };
          return this.lastAck;
        }
        const ack = this.ctx.host.window.setPos(nx, ny) || { ok: true, moved: !same, dx: 0, dy: 0 };
        this.lastAck = ack;
        return ack;
      },
      step(frame) {
        if (!frame || !frame.pos) return;
        const ack = (frame.ringOpen && frame.ringPin)
          ? this.pinBloom(frame.ringPin.x, frame.ringPin.y)
          : this.moveTo(Math.round(frame.pos.x), Math.round(frame.pos.y));
        frame.moved = !!(ack && ack.moved);
        frame.ack = ack;
        frame.viewport = this.snapshot();
      }
    });
    return vp;
  }

  function createFramedViewport() {
    const vp = attachCommon({
      id: "viewport.framed",
      kind: KINDS.framed,
      pos: { x: 0, y: 0 },
      frame: { x: 0, y: 0, width: DEFAULT_PET_SIZE, height: DEFAULT_PET_SIZE },
      offset: { x: 0, y: 0 },
      size: petSize(),
      work: null,
      lastAck: null,
      framed: true,
      ctx: null,
      setup(ctx, init) {
        this.ctx = ctx;
        if (init && init.size) this.size = petSize(init.size);
        const work = (init && init.work) || this.work;
        if (!work) throw new Error("framed 需要工作区，不得在缺失时回退为默认大窗猜测");
        this.work = work;
        const start = init && init.pos ? init.pos : { x: work.x, y: work.y };
        const layout = framedLayout(start, work, this.size);
        this.pos = layout.pos;
        this.frame = layout.frame;
        this.offset = layout.offset;
        if (ctx && ctx.host && ctx.host.window && typeof ctx.host.window.setFrame === "function") {
          this.lastAck = ctx.host.window.setFrame(layout.frame);
        }
      },
      moveTo(x, y) {
        const layout = framedLayout({ x, y }, this.work || this.frame, this.size);
        this.pos = layout.pos;
        this.frame = layout.frame;
        this.offset = layout.offset;
        // 实验路径只改内容偏移，窗口矩形保持不变。
        this.lastAck = { ok: true, moved: false, dx: 0, dy: 0, reqX: layout.pos.x, reqY: layout.pos.y, gotX: this.frame.x, gotY: this.frame.y };
        return this.lastAck;
      },
      step(frame) {
        if (!frame || !frame.pos) return;
        this.moveTo(Math.round(frame.pos.x), Math.round(frame.pos.y));
        frame.moved = false;
        frame.ack = this.lastAck;
        frame.viewport = this.snapshot();
      }
    });
    return vp;
  }

  function createViewport(kind, opts) {
    const resolved = resolveViewportKind({ explicit: kind, ...(opts || {}) });
    return resolved === KINDS.framed ? createFramedViewport() : createWindowedViewport();
  }

  return {
    DEFAULT_KIND,
    DEFAULT_PET_SIZE,
    resolveViewportKind,
    coerceKind,
    clampPos,
    offsetFrom,
    screenFrom,
    posConsistent,
    windowedLayout,
    framedLayout,
    createWindowedViewport,
    createFramedViewport,
    createViewport
  };
});
