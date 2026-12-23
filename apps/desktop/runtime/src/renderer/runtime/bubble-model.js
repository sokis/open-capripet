// runtime/bubble-model.js — 气泡的纯逻辑： grapheme、动作载荷、期限与滚动。

// renderer 只校验可序列化载荷的形状；能否执行由 G3 宿主 registry 按 bubbleId/generation 决定。
// 这里不维护能力清单，新增宿主动作不需要改渲染器。
export const BUBBLE_ACTION_ID = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;

/** 按用户感知字符切分，避免打字机拆开 emoji、组合字符或旗帜。 */
export function segmentGraphemes(text) {
  const source = String(text == null ? "" : text);
  if (typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(segmenter.segment(source), (part) => part.segment);
  }
  return Array.from(source);
}

/**
 * 只接受宿主传入的命名空间动作；id 去重，label 限制为 1–6 个 grapheme。
 * 返回值只含可序列化字段，不带 handler、HTML、目标页面或任意上下文。
 */
export function normalizeBubbleActions(actions) {
  if (!Array.isArray(actions)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of actions) {
    if (!raw || typeof raw !== "object" || typeof raw.id !== "string"
      || raw.id.length > 64 || !BUBBLE_ACTION_ID.test(raw.id)) continue;
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    const labelLength = segmentGraphemes(label).length;
    if (!labelLength || labelLength > 6 || seen.has(raw.id)) continue;
    seen.add(raw.id);
    out.push({ id: raw.id, label, style: raw.style === "primary" ? "primary" : "ghost" });
    if (out.length === 3) break;
  }
  return out;
}

/** 交互内容至少留 8 秒；打字耗时额外加入，不与 8 秒下限相互吞掉。 */
export function bubbleHoldMs({ holdMs = 2600, interactive = false, typingMs = 0 } = {}) {
  const base = Number.isFinite(holdMs) ? Math.max(0, holdMs) : 2600;
  const typing = Number.isFinite(typingMs) ? Math.max(0, typingMs) : 0;
  return Math.max(base, interactive ? 8000 : 0) + typing;
}

/** 1px 舍入容差；只有位于底部时才允许流式更新自动跟随。 */
/** band 高度含尾巴间距；正文框只能用扣除 `TAIL_GAP + tail/2` 之后的部分，否则顶边会被窗口裁掉。 */
export function bubbleBodyLimit(granted, tail, gap = 8) {
  const g = Number.isFinite(granted) ? Math.max(0, granted) : 0;
  const t = Number.isFinite(tail) ? Math.max(0, tail) : 0;
  const s = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  return Math.max(0, g - s - t / 2);
}

export function isBubbleAtBottom({ scrollTop = 0, clientHeight = 0, scrollHeight = 0 } = {}) {
  return scrollHeight - clientHeight - scrollTop <= 1;
}

/** 流式写入后的滚动目标：上翻时严格保留原位置，跟随时停在新正文底部。 */
export function nextStreamScrollTop({ following, previousScrollTop = 0, scrollHeight = 0, clientHeight = 0 }) {
  if (!following) return previousScrollTop;
  return Math.max(0, scrollHeight - clientHeight);
}

/** IPC 使用 epoch ms；renderer 内部 deadline 使用 performance.now()，两者只在这里换算。 */
export function bubbleEpochExpiry(deadline, nowPerformance, nowEpoch) {
  if (deadline === null) return null;
  if (!Number.isFinite(deadline) || !Number.isFinite(nowPerformance) || !Number.isFinite(nowEpoch)) return null;
  return Math.max(0, Math.round(nowEpoch + deadline - nowPerformance));
}
