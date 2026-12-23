// motion.js — 步态/运动模型的纯函数能力。
//
// 只做计算，不持有状态：相位 GAIT、速度 MOT 仍在内核，调用方把当前值传进来、
// 再把返回值写回。这样能力可单测、可替换，内核也不必引入共享 World。
// 不得 require('electron')，不得改画面。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PetMotion = api;
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // 推进-滑行脉冲：均值为 1，只改变节奏、不改变净位移。
  function pulse(theta, o) {
    const opts = o || {};
    const w = Math.pow(Math.max(0, Math.sin(theta + (opts.pulsePhase ?? 0))), 2) - 0.25;
    return 1 + (opts.pulse ?? 0.2) * 4 * w * (opts.moodPulse ?? 1);
  }

  function cruise(o) {
    const opts = o || {};
    return (opts.moveSpeed || 48) * (opts.speedScale || 1.9) * (opts.moodSpeed ?? 1);
  }

  // 站定状态的播放速率调制；walk/dash 的相位由位移锁死，不走这里。
  function rate(o) {
    const opts = o || {};
    if (!opts.phase) return 1;
    const k = clamp(opts.mv / Math.max(1, opts.base), 0, 1.3);
    const lo = opts.phase.min ?? 0.65, hi = opts.phase.max ?? 1.15;
    return lo + (hi - lo) * k;
  }

  // 冲刺速度包络（0..1 的倍率）：加速段 → 巡航 → 收尾收到 endRatio。
  // k0 是入口速度（相对冲刺速度）：从走路交棒过来时 k0>0，包络要接上它再加速。
  // 以前 k 一律从 0 起（等价 k0=0），于是每次进冲刺都先把速度钉一下再重新起步。
  function dashEnvelope(o) {
    const opts = o || {};
    const p = clamp(opts.p ?? 0, 0, 1);
    const up = opts.up ?? 0.22;
    const down = opts.down ?? 0.32;
    const end = opts.endRatio ?? 0.45;
    const k0 = clamp(opts.k0 ?? 0, 0, 1);
    const raw = p < up ? k0 + (1 - k0) * (p / up)
      : (p < 1 - down ? 1 : 1 - (1 - end) * ((p - (1 - down)) / down));
    return raw * raw * (3 - 2 * raw);            // smoothstep，消掉折角
  }

  // 由本帧真实位移推进相位；返回新值，不修改入参。
  function advance(state, dist, o) {
    const s = state || { theta: 0, phase: 0, moved: 0 };
    const opts = o || {};
    if (!(dist > 0)) return { theta: s.theta, phase: s.phase, moved: s.moved || 0 };
    const strokes = dist / (opts.stridePx || 112);
    let theta = (s.theta + strokes * TAU) % (TAU * 1024);
    let phase = s.phase + strokes * (opts.framesPerStroke || 1);
    // 循环状态把累计相位压回若干个整周期，长时间运行不丢浮点精度。
    if (opts.loop && opts.n && phase > opts.n * 1000) phase %= opts.n;
    return { theta, phase, moved: (s.moved || 0) + dist };
  }

  return { TAU, pulse, cruise, rate, advance, dashEnvelope };
});
