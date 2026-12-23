// 桌宠时间节奏纯函数（timing / tempo 合并）。零依赖。
// 真源在本包，构建后 输出到桌面运行时 dist/vendor/renderer/。

// ============ timing.js ============
export const MAX_DURATION_STEP_MS = 120;

export function isValidFrameDurations(durations: unknown, frameCount: unknown): boolean {
  return Array.isArray(durations)
    && durations.length > 0
    && durations.length === frameCount
    && durations.every((ms) => typeof ms === "number" && Number.isFinite(ms) && ms > 0);
}

export function totalDurationMs(durations: number[]): number {
  let sum = 0;
  for (const ms of durations) sum += ms;
  return sum;
}

export function advanceDurTime(durTime: unknown, elapsedMs: unknown): number {
  const base = typeof durTime === "number" && Number.isFinite(durTime) && durTime > 0 ? durTime : 0;
  const step = typeof elapsedMs === "number" && Number.isFinite(elapsedMs)
    ? Math.max(0, Math.min(elapsedMs, MAX_DURATION_STEP_MS))
    : 0;
  return base + step;
}

export interface PhaseResult { phase: number; complete: boolean }

export function phaseFromDurations(durations: unknown, elapsedMs: unknown, loop: unknown): PhaseResult {
  const n = Array.isArray(durations) ? durations.length : 0;
  if (!n) return { phase: 0, complete: false };
  const total = totalDurationMs(durations as number[]);
  if (!(total > 0)) return { phase: 0, complete: false };
  let t = typeof elapsedMs === "number" && Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  if (loop) {
    t = t % total;
  } else if (t >= total) {
    return { phase: n, complete: true };
  }
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const d = (durations as number[])[i]!;
    if (t < acc + d) return { phase: i + (t - acc) / d, complete: false };
    acc += d;
  }
  return loop ? { phase: 0, complete: false } : { phase: n, complete: true };
}

export function phaseStep(prevPhase: unknown, nextPhase: unknown, frameCount: unknown, loop: unknown): number {
  const n = typeof frameCount === "number" && frameCount > 0 ? frameCount : 0;
  let delta = (nextPhase as number) - (prevPhase as number);
  if (loop && n > 0 && delta < 0) delta += n;
  return Math.max(0, delta);
}

// ============ tempo.js ============
export const TEMPO_PRESETS = {
  calm: { seam: 1.4, arrive: 1.35, roam: 1.25 },
  normal: { seam: 1, arrive: 1, roam: 1 },
  lively: { seam: 0.7, arrive: 0.75, roam: 0.75 },
};

const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d);

export interface TempoResult { preset: string; seam: number; arrive: number; roam: number }

export function resolveTempo(cfg: any): TempoResult {
  const t = (cfg && cfg.behaviors && cfg.behaviors.tempo) || {};
  const base = TEMPO_PRESETS[String(t.preset || "normal") as keyof typeof TEMPO_PRESETS] || TEMPO_PRESETS.normal;
  return {
    preset: TEMPO_PRESETS[String(t.preset || "normal") as keyof typeof TEMPO_PRESETS] ? String(t.preset || "normal") : "normal",
    seam: num(t.seam, base.seam),
    arrive: num(t.arrive, base.arrive),
    roam: num(t.roam, base.roam),
  };
}

export function scaleMs(cfg: any, base: unknown, which = "roam"): number {
  const t = resolveTempo(cfg);
  const mul = num((t as any)[which], 1);
  return Math.max(1, Math.round(num(base, 1) * mul));
}
