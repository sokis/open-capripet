// runtime/frame-quality.js — 素材质量体检（只报告，不改帧）+ 外部宠物步态校准。
//
// 对齐外部宠物 QA 规范：不裁切、不忽大忽小、idle 与移动行尺寸接近。官方运行时
// 直接按固定格显示原图，素材问题应在导入/验收阶段暴露，而不是在播放时偷偷替换帧。
// 这里在加载/热换肤时做一次轻量检测，结果写进日志与 G1（`sprite().quality`），
// 播放仍使用原帧；有问题的包由用户决定继续用还是换包。
// 末尾的 calibrateExternalGait 只改步幅/速度参数，同样不碰任何帧像素。

const ALPHA_VISIBLE = 24;
const ALPHA_SOLID = 64;
const MIN_MARGIN = 6;
const MIN_CUT_RATIO = 0.35;
const MIN_CUT_PIXELS = 12;
const MIN_CONTENT_HEIGHT = 24;

const WALK_HEIGHT_RATIO_WARN = 1.3;
const IDLE_WALK_HEIGHT_RATIO_WARN = 1.35;

/**
 * 从 RGBA 像素里判断帧是否在左右两侧被内部硬切，并返回尺寸/基线指标。
 * 纯函数：不碰 DOM，便于单测。
 */
export function clipInfoFromRGBA(data, w, h) {
  const empty = {
    clipped: false, left: false, right: false, width: w, height: h,
    contentW: 0, contentH: 0, area: 0, bottom: 0, lowerSpan: 0,
  };
  if (!data || !w || !h || data.length < w * h * 4) return empty;
  let x0 = w;
  let x1 = -1;
  let y0 = h;
  let y1 = -1;
  let area = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const a = data[row + x * 4 + 3];
      if (a > 16) area += 1;
      if (a > ALPHA_VISIBLE) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0 || y1 < 0) return { ...empty, area };
  const contentH = y1 - y0 + 1;
  const contentW = x1 - x0 + 1;
  let leftSolid = 0;
  let rightSolid = 0;
  for (let y = y0; y <= y1; y++) {
    const row = y * w * 4;
    if (data[row + x0 * 4 + 3] > ALPHA_SOLID) leftSolid += 1;
    if (data[row + x1 * 4 + 3] > ALPHA_SOLID) rightSolid += 1;
  }
  const minSolid = Math.max(MIN_CUT_PIXELS, contentH * MIN_CUT_RATIO);
  let left = false;
  let right = false;
  if (contentH >= MIN_CONTENT_HEIGHT) {
    left = x0 >= MIN_MARGIN && leftSolid >= minSolid;
    right = (w - 1 - x1) >= MIN_MARGIN && rightSolid >= minSolid;
  }
  // 下半身横向跨度：取脚/腿张开最大的一帧，用来估计跑步循环的真实步幅。
  // 只给外部宠物步态校准用；纯诊断，不影响帧内容。
  let lowerSpan = 0;
  const lowerTop = y0 + Math.floor(contentH * 0.72);
  let lx0 = w;
  let lx1 = -1;
  for (let y = lowerTop; y <= y1; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3] > ALPHA_VISIBLE) {
        if (x < lx0) lx0 = x;
        if (x > lx1) lx1 = x;
      }
    }
  }
  if (lx1 >= 0) lowerSpan = lx1 - lx0 + 1;
  return {
    clipped: left || right, left, right, width: w, height: h,
    contentW, contentH, area, bottom: y1, lowerSpan,
  };
}

const scratch = { c: null };

/** 读取一张已按 256 画布 fit 好的帧（canvas 或 image）的 alpha 指标。 */
export function frameClipInfo(image) {
  const w = Number(image && (image.width || image.naturalWidth)) || 0;
  const h = Number(image && (image.height || image.naturalHeight)) || 0;
  const empty = {
    clipped: false, left: false, right: false, width: w, height: h,
    contentW: 0, contentH: 0, area: 0, bottom: 0, lowerSpan: 0,
  };
  if (!w || !h) return empty;
  let data = null;
  try {
    let ctx = null;
    if (typeof image.getContext === "function") {
      ctx = image.getContext("2d", { willReadFrequently: true });
    } else {
      if (!scratch.c) scratch.c = document.createElement("canvas");
      scratch.c.width = w;
      scratch.c.height = h;
      ctx = scratch.c.getContext("2d", { willReadFrequently: true });
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(image, 0, 0, w, h);
    }
    data = ctx.getImageData(0, 0, w, h).data;
  } catch {
    return empty;
  }
  return clipInfoFromRGBA(data, w, h);
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function statsOf(list, analyze) {
  const infos = list.map((frame) => analyze(frame) || {});
  const heights = infos.map((i) => i.contentH || 0).filter((n) => n > 0);
  const areas = infos.map((i) => i.area || 0).filter((n) => n > 0);
  const lowerSpans = infos.map((i) => i.lowerSpan || 0).filter((n) => n > 0);
  return {
    total: list.length,
    clipped: infos.filter((i) => i.clipped).length,
    heightRatio: heights.length ? Math.max(...heights) / Math.min(...heights) : 0,
    medianHeight: median(heights),
    areaRatio: areas.length ? Math.max(...areas) / Math.min(...areas) : 0,
    maxLowerSpan: lowerSpans.length ? Math.max(...lowerSpans) : 0,
  };
}

/**
 * 体检 idle / walk / dash / walkLeft 行。只产出 warnings，不改动 frames。
 * analyze 可注入（单测用）；返回 { ok, warnings:[{code,state,message}], metrics }。
 */
export function assessFrameQuality(frames, analyze = frameClipInfo) {
  const warnings = [];
  const metrics = {};
  if (!frames || typeof frames !== "object") return { ok: true, warnings, metrics };
  const inspect = (name) => {
    const list = frames[name];
    if (!Array.isArray(list) || !list.length) return null;
    const stats = statsOf(list, analyze);
    metrics[name] = stats;
    return stats;
  };
  const idle = inspect("idle");
  const walk = inspect("walk");
  inspect("dash");
  const walkLeft = inspect("walkLeft");
  for (const name of ["walk", "dash", "walkLeft"]) {
    const s = metrics[name];
    if (!s) continue;
    if (s.clipped > 0) {
      warnings.push({
        code: "clip",
        state: name,
        message: `${name} 有 ${s.clipped}/${s.total} 帧被图集格子内部裁切`,
      });
    }
    if (s.heightRatio > WALK_HEIGHT_RATIO_WARN) {
      warnings.push({
        code: "scale",
        state: name,
        message: `${name} 帧间高度差 ${s.heightRatio.toFixed(2)} 倍（>${WALK_HEIGHT_RATIO_WARN}），播放会忽大忽小`,
      });
    }
  }
  if (idle && walk && walk.medianHeight > 0 && idle.medianHeight > 0) {
    const ratio = idle.medianHeight / walk.medianHeight;
    if (ratio > IDLE_WALK_HEIGHT_RATIO_WARN || ratio < 1 / IDLE_WALK_HEIGHT_RATIO_WARN) {
      warnings.push({
        code: "idle-walk-scale",
        state: "idle/walk",
        message: `idle 与 walk 身高比 ${ratio.toFixed(2)} 倍（>${IDLE_WALK_HEIGHT_RATIO_WARN}），停下/起步会明显变大变小`,
      });
    }
  }
  return { ok: warnings.length === 0, warnings, metrics };
}

export function formatQualityWarnings(report) {
  if (!report || !report.warnings || !report.warnings.length) return "";
  return report.warnings.map((w) => w.message).join("；");
}

// ── 外部宠物步态校准 ─────────────────────────────────────────────
// 官方 running 行只按固定帧时展示（拖拽用），没有约定地面速度；小羯会自主漫游，
// 若直接沿用摩羯的 swim 步幅，8 帧跑步循环会被 minFps 钉在 8fps，而地面速度只有
// 55~91px/s，脚底就会明显打滑。这里在加载后用“下半身最大横向跨度”估步幅：
// 8 帧跑步循环大致跨 1.6 个脚/腿跨度，再用位移锁相把步频与真实速度重新绑在一起。
// 只对导入时声明 autoStride 的外部宠物生效；内置包/手工包原样不动。
const STRIDE_FROM_LOWER_SPAN = 1.6;
const WALK_SPEED_FACTOR = 1.35;       // 常态（无情境减速）速度 = 1.35×自然步速
const BASE_ROAM_SPEED_SCALE = 1.9;    // 运行时默认 roam.speedScale
const STROKES_PER_LOOP = 4;
const DASH_PEAK_FACTOR = 1.8;
const DASH_FPS = 12;

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * 按实际帧的脚/腿跨度校准外部宠物步幅与速度。
 * 返回校准结果（便于日志/调试）；非 autoStride 或没有步态指标时返回 null。
 */
export function calibrateExternalGait(config, quality, viewportWidth = 160) {
  const swim = config && config.behaviors && config.behaviors.swim;
  if (!swim || swim.autoStride !== true) return null;
  const walk = config.animations && config.animations.walk;
  const walkStats = quality && quality.metrics && quality.metrics.walk;
  if (!walk || !walkStats || !(walkStats.maxLowerSpan > 0)) return null;
  const viewport = Number(viewportWidth) > 0 ? Number(viewportWidth) : 160;
  // 画布 256 → 窗口坐标；脚/腿跨度按窗口实际显示尺寸换算。
  const displaySpan = walkStats.maxLowerSpan * (viewport / 256);
  const strideLoop = Math.max(48, displaySpan * STRIDE_FROM_LOWER_SPAN);
  const walkFrames = Math.max(1, Number(walkStats.total) || 8);
  const walkFps = Number(walk.fps) > 0 ? Number(walk.fps) : 8;
  const naturalSpeed = strideLoop * (walkFps / walkFrames);
  const normalSpeed = naturalSpeed * WALK_SPEED_FACTOR;
  walk.moveSpeed = round2(normalSpeed / BASE_ROAM_SPEED_SCALE);
  walk.swim = { stridePx: round2(strideLoop / STROKES_PER_LOOP), strokesPerLoop: STROKES_PER_LOOP };
  // 低帧包允许步频随速度降下来（否则 minFps 会再次把脚钉在固定帧率上）。
  if (!(Number(swim.minFps) > 0) || Number(swim.minFps) > 4) swim.minFps = 4;
  const result = {
    strideLoop: round2(strideLoop),
    displaySpan: round2(displaySpan),
    walkMoveSpeed: walk.moveSpeed,
    walkSwim: walk.swim,
  };
  const dash = config.animations && config.animations.dash;
  const dashStats = quality.metrics && quality.metrics.dash;
  if (dash && dashStats && dashStats.total > 0) {
    const dashFrames = Math.max(1, Number(dashStats.total) || 16);
    const dashStrideLoop = strideLoop * (dashFrames / walkFrames);
    dash.fps = DASH_FPS;
    dash.moveSpeed = round2(strideLoop * DASH_PEAK_FACTOR);
    dash.swim = { stridePx: round2(dashStrideLoop / STROKES_PER_LOOP), strokesPerLoop: STROKES_PER_LOOP };
    result.dashFps = dash.fps;
    result.dashMoveSpeed = dash.moveSpeed;
    result.dashSwim = dash.swim;
  }
  return result;
}
