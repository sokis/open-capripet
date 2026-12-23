// 动作预算：一 tick 最多一个动作 + 全局每小时上限。
//
// 一 tick 最多一个动作；同帧多 Intent 排序后其余排队/合并。
// 这里只做**预算**，不做排序：
//   - 非 explicit：同一 tick 只允许一个；超过每小时上限直接拒。
//   - explicit（用户点播/剧情/AI 显式命令）：不受这两条限制。
// 纯函数、零 I/O；真源在本包，构建后 输出到桌面运行时 dist/vendor/renderer/。

export const HOUR_MS = 3600 * 1000;
export const DEFAULT_MAX_PER_HOUR = 120;

export interface AdmitInput {
  explicit?: boolean;
  tick?: number;
  last?: { tick: number } | null;
  hourLog?: unknown;
  now?: number;
  maxPerHour?: number;
}

export interface AdmitResult {
  ok: boolean;
  reason: "tick-arbitration" | "hourly-cap" | null;
  /** 已裁剪的一小时窗口，调用方直接写回。 */
  hourLog: number[];
}

/** 只保留一小时内的记录（数组按时间升序）。 */
export function hourWindow(hourLog: unknown, now: number): number[] {
  const list: unknown[] = Array.isArray(hourLog) ? hourLog : [];
  return list.filter(
    (t): t is number => Number.isFinite(t) && (t as number) <= now && now - (t as number) < HOUR_MS,
  );
}

/**
 * 准入判断。返回 { ok, reason, hourLog }；hourLog 已裁剪，调用方直接写回。
 * 行为与原 JS 等价：now 非有限数按 0 处理；explicit 放行但仍返回裁剪后的窗口。
 */
export function admit(o: AdmitInput | null | undefined): AdmitResult {
  const input: AdmitInput = o || {};
  const now = Number(input.now) || 0;
  const hourLog = hourWindow(input.hourLog, now);
  if (input.explicit) return { ok: true, reason: null, hourLog };
  const last = input.last;
  if (last && typeof last.tick === "number" && last.tick === input.tick) {
    return { ok: false, reason: "tick-arbitration", hourLog };
  }
  const override = input.maxPerHour;
  const max = typeof override === "number" && Number.isFinite(override) && override > 0
    ? override : DEFAULT_MAX_PER_HOUR;
  if (hourLog.length >= max) return { ok: false, reason: "hourly-cap", hourLog };
  return { ok: true, reason: null, hourLog };
}

/** 记一次已发生的动作（只有真正播了才记，被拒的不占额度）。 */
export function noteAction(hourLog: unknown, now: number): number[] {
  const next = hourWindow(hourLog, now);
  next.push(now);
  return next;
}

// ---------- 来源优先级（spec §9.5 第 3 条） ----------
// 只在**排队**时生效：已经播出去的动作不会被抢回来（抢占归 canPlayOver/priority）。
export const SOURCE_RANK: Record<string, number> = {
  user: 5, ring: 5, story: 5, agent: 5,   // 显式来源（本来也豁免预算）
  assistant: 4, card: 4,                  // reply/task：宿主的答复/任务
  weather: 2, self: 1,                    // 被动反应 / 无聊自己找事
};

export interface IntentLike {
  kind?: string;
  source?: string;
}

export function rankOf(intent: IntentLike | null | undefined): number {
  if (!intent) return 0;
  if (intent.kind === "reply" || intent.kind === "task") return 5;
  return SOURCE_RANK[intent.source || ""] || 1;
}

/** 新候选要不要顶掉已排队的那个：同分保留先到的（稳定）。 */
export function shouldReplace(
  queued: IntentLike | null | undefined,
  next: IntentLike | null | undefined,
): boolean {
  if (!queued) return true;
  return rankOf(next) > rankOf(queued);
}
