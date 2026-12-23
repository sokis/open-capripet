// telemetry.js — 运行时探针：fps、搬窗速率、状态序列、残影分。
//
// 经 host.perf.report 上报；主进程照旧写带时间戳的 [perf] / [ghost] 日志。
// 不得降级已有探针（desyncMax / ghostMax / blobsMax / poseStill）。
// 本期不对第三方插件开放。不得 require('electron')，不得改画面。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PetTelemetry = api;
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  const ACTION_PROBE = /^(walk|dash|greet|interact|cheer|look_left|look_right|rise|sink|crouch|land)/;
  const GHOST_EVERY = 8;
  const ALPHA_TH = 128;   // 脚底阴影峰值 alpha≈0.38，必须剔掉，否则会常年报一个约 14 格的假 blob
  const MIN_MASS = 8;
  const BLOB_SECONDARY = 16;
  // 真残影是「同一个角色」的旧/新剪影叠加，两团大小相近；角色本身的鳍、水滴等
  // 固有分离部件远小于主体（walk 帧实测 1160 vs 10+9）。只看 secondary 会把正常
  // 动作判成双团，因此用「第二大团 mass 及其相对主体的占比」来区分。
  const DOUBLE_MIN = 32;
  const DOUBLE_RATIO = 0.3;
  const PERSIST_MIN = 12;
  const GHOST_LOG_GAP_MS = 400;
  const REPORT_EVERY_MS = 2000;

  function analyzeGhost(data, tw, th, prev) {
    const N = tw * th;
    const solid = new Uint8Array(N);
    let count = 0, sx = 0, sy = 0;
    for (let i = 0; i < N; i++) {
      if (data[i * 4 + 3] >= ALPHA_TH) {
        solid[i] = 1;
        count++;
        sx += i % tw;
        sy += (i / tw) | 0;
      }
    }
    if (count === 0) {
      return { score: 0, blobs: 0, persist: 0, masses: [], solid: 0, secondary: 0, secondMass: 0, secondRatio: 0, mask: solid };
    }
    const cx = sx / count, cy = sy / count;
    const seen = new Uint8Array(N);
    const masses = [];
    for (let i = 0; i < N; i++) {
      if (!solid[i] || seen[i]) continue;
      let mass = 0;
      const stack = [i];
      seen[i] = 1;
      while (stack.length) {
        const p = stack.pop();
        mass++;
        const x = p % tw;
        if (x + 1 < tw && solid[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
        if (x > 0 && solid[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
        if (p + tw < N && solid[p + tw] && !seen[p + tw]) { seen[p + tw] = 1; stack.push(p + tw); }
        if (p - tw >= 0 && solid[p - tw] && !seen[p - tw]) { seen[p - tw] = 1; stack.push(p - tw); }
      }
      if (mass >= MIN_MASS) masses.push(mass);
    }
    masses.sort((a, b) => b - a);
    const blobs = masses.length;
    const radius = Math.sqrt(count / Math.PI) * 1.55 + 2;
    const r2 = radius * radius;
    let persist = 0;
    if (prev && prev.length === N) {
      for (let i = 0; i < N; i++) {
        if (!prev[i] || !solid[i]) continue;
        const dx = (i % tw) - cx, dy = ((i / tw) | 0) - cy;
        if (dx * dx + dy * dy > r2) persist++;
      }
    }
    const secondary = masses.length > 1 ? masses.slice(1).reduce((a, b) => a + b, 0) : 0;
    const secondMass = masses.length > 1 ? masses[1] : 0;
    const secondRatio = masses.length > 1 && masses[0] > 0 ? masses[1] / masses[0] : 0;
    return { score: secondary + persist, blobs, persist, masses, solid: count, secondary, secondMass, secondRatio, mask: solid };
  }

  function isGhostAnomaly(sample) {
    if (!sample) return false;
    const double = sample.secondMass >= DOUBLE_MIN && sample.secondRatio >= DOUBLE_RATIO;
    return double || sample.persist >= PERSIST_MIN;
  }

  function createTelemetry() {
    const t = {
      id: "telemetry.default",
      disabled: false,
      ctx: null,
      fpsCount: 0,
      fpsAt: 0,
      posSent: 0,
      desyncMax: 0,
      poseStill: 0,
      ghostMax: 0,
      blobsMax: 0,
      doubleMax: 0,
      session: { desyncMax: 0, ghostMax: 0, blobsMax: 0, poseStill: 0, doubleMax: 0, reports: 0 },
      ghostTick: 0,
      ghostPrev: null,
      lastGhostLogAt: 0,
      setup(ctx) {
        this.ctx = ctx;
        this.fpsAt = (ctx && ctx.host && ctx.host.clock && ctx.host.clock.now()) || Date.now();
        this.resetWindow(this.fpsAt);
      },
      resetWindow(now) {
        this.fpsCount = 0;
        this.posSent = 0;
        this.desyncMax = 0;
        this.poseStill = 0;
        this.ghostMax = 0;
        this.blobsMax = 0;
        this.doubleMax = 0;
        this.fpsAt = now || Date.now();
      },
      resetSession() {
        this.session = { desyncMax: 0, ghostMax: 0, blobsMax: 0, poseStill: 0, doubleMax: 0, reports: 0 };
        this.resetWindow(Date.now());
      },
      peek() {
        return {
          desyncMax: this.desyncMax,
          ghostMax: this.ghostMax,
          blobsMax: this.blobsMax,
          doubleMax: this.doubleMax,
          poseStill: this.poseStill,
          posSent: this.posSent,
          fpsCount: this.fpsCount,
          session: { ...this.session }
        };
      },
      ingestGhost(data, tw, th, meta) {
        this.ghostTick++;
        if (this.ghostTick % GHOST_EVERY !== 0) return null;
        const sample = analyzeGhost(data, tw, th, this.ghostPrev);
        this.ghostPrev = sample.mask;
        this.ghostMax = Math.max(this.ghostMax, sample.score);
        this.blobsMax = Math.max(this.blobsMax, sample.blobs);
        this.session.ghostMax = Math.max(this.session.ghostMax, sample.score);
        this.session.blobsMax = Math.max(this.session.blobsMax, sample.blobs);
        if (sample.secondMass >= DOUBLE_MIN && sample.secondRatio >= DOUBLE_RATIO) {
          this.doubleMax = Math.max(this.doubleMax, sample.secondMass);
          this.session.doubleMax = Math.max(this.session.doubleMax, sample.secondMass);
        }
        if (isGhostAnomaly(sample)) {
          const now = Date.now();
          if (now - this.lastGhostLogAt >= GHOST_LOG_GAP_MS) {
            this.lastGhostLogAt = now;
            const payload = {
              kind: sample.blobs >= 2 ? "blobs" : "persist",
              state: meta && meta.state,
              score: sample.score,
              blobs: sample.blobs,
              persist: sample.persist,
              masses: sample.masses.slice(0, 3),
              solid: sample.solid
            };
            const perf = this.ctx && this.ctx.host && this.ctx.host.perf;
            if (perf && typeof perf.ghost === "function") perf.ghost(payload);
          }
        }
        return sample;
      },
      collect(frame) {
        const now = (this.ctx && this.ctx.host && this.ctx.host.clock && this.ctx.host.clock.now()) || Date.now();
        this.fpsCount++;
        const ack = frame && frame.ack;
        if (!(frame && frame.ringOpen)) {
          if (ack && ack.moved) this.posSent++;
          if (ack && (Math.abs(ack.dx) >= 2 || Math.abs(ack.dy) >= 2)) {
            const d = Math.max(Math.abs(ack.dx), Math.abs(ack.dy));
            this.desyncMax = Math.max(this.desyncMax, d);
            this.session.desyncMax = Math.max(this.session.desyncMax, d);
          }
        }
        if (frame && frame.poseChanged && !frame.moved) {
          this.poseStill++;
          this.session.poseStill++;
        }
        if (frame && frame.ghostPixels && frame.ghostSize) {
          const state = frame.state || (frame.meta && frame.meta.state);
          if (ACTION_PROBE.test(state || "")) {
            this.ingestGhost(frame.ghostPixels, frame.ghostSize.width, frame.ghostSize.height, { state });
          }
        }
        const elapsed = now - this.fpsAt;
        if (elapsed >= REPORT_EVERY_MS) {
          const sent = this.posSent;
          const fps = Math.round(this.fpsCount * 1000 / elapsed);
          const pos = Math.round(sent * 1000 / elapsed);
          const extra = {
            desyncMax: this.desyncMax,
            ghostMax: this.ghostMax,
            blobsMax: this.blobsMax,
            doubleMax: this.doubleMax,
            poseStill: this.poseStill
          };
          const perf = this.ctx && this.ctx.host && this.ctx.host.perf;
          if (perf && typeof perf.report === "function") {
            perf.report({
              fps,
              seq: (frame && frame.seq) || "-",
              micro: (frame && frame.micro) || "-",
              aware: (frame && frame.aware) || "-",
              pos,
              extra
            });
          }
          this.session.reports++;
          if (frame && typeof frame.onReport === "function") frame.onReport();
          this.resetWindow(now);
        }
      },
      dispose() { this.ctx = null; this.ghostPrev = null; }
    };
    return t;
  }

  return {
    ACTION_PROBE,
    GHOST_EVERY,
    ALPHA_TH,
    MIN_MASS,
    BLOB_SECONDARY,
    DOUBLE_MIN,
    DOUBLE_RATIO,
    PERSIST_MIN,
    analyzeGhost,
    isGhostAnomaly,
    createTelemetry
  };
});
