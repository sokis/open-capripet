// 桌宠渲染工具纯函数（util / render-resolution / patchable-fallback 合并）。零依赖。
// 真源在本包，构建后 输出到桌面运行时 dist/vendor/renderer/。

// ============ util.js ============
export const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

// ============ render-resolution.js ============
export function renderResolution({
  width, height, logical = 256, dpr = 1,
}: {
  width: unknown;
  height: unknown;
  logical?: number;
  dpr?: number;
}): { width: number; height: number; pixelRatio: number } {
  const w = Math.max(1, Math.round(Number(width) || logical));
  const h = Math.max(1, Math.round(Number(height) || logical));
  const ratio = Math.max(1, Math.min(3, Number(dpr) || 1));
  const minEdge = logical * ratio;
  const pixelRatio = Math.min(8, Math.max(ratio, minEdge / Math.min(w, h)));
  return { width: w, height: h, pixelRatio };
}

// ============ patchable-fallback.js ============
// 真源是 pet-spec 的 ENV_BEHAVIOR_KEYS，经 config.json 的 patchableKeys 下发；
// 这份列表只在旧配置没有该字段时垫底，测试锁死它与 vendor 的 ENV_BEHAVIOR_KEYS 一致。
export const PATCHABLE_FALLBACK = [
  "idleTimeoutSec",
  "idleBubbleSec",
  "sleepAutoWakeSec",
  "roam",
  "motion",
  "micro",
  "aware",
  "drives",
];
