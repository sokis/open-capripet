// model-scheduler.ts — F4 统一模型调度：所有内嵌单会话模型运行（主聊天 / 例程 / 技能 / 临时任务）
// 共用唯一槽位。优先级：chat(100) > skill/manual(30) > routine/未知(10) > event(5)；同级按入队顺序 FIFO。
// 契约：已持有槽位的 run 绝不中途抢占（chat 也只能排在它后面等释放）；释放后由「排队中优先级最高、
// 同级最早」的等待者接手。所有时间取自注入的 now()，不使用定时器。
//
// 2026-12-18：从 apps/desktop/runtime/src/bot/model-scheduler.js 抽出（有状态宿主边界第一例）。
// 构建为 CJS vendor；现有运行时测试直接验证产物。

export const PRIORITY: Readonly<Record<string, number>> = Object.freeze({
  chat: 100,
  skill: 30,
  manual: 30,
  routine: 10,
  event: 5,
});
const DEFAULT_PRIORITY = 10;

/** 来源 -> 优先级；未知/缺省按 10（与 routine 同档）。 */
export function priorityForSource(source: unknown): number {
  const key = typeof source === "string" ? source.trim().toLowerCase() : "";
  return Object.prototype.hasOwnProperty.call(PRIORITY, key)
    ? (PRIORITY[key] ?? DEFAULT_PRIORITY)
    : DEFAULT_PRIORITY;
}

/** 统一的等待取消错误：code 供程序判断，name 兼容 AbortError 习惯。 */
export interface SchedulerAbortError extends Error {
  name: "AbortError";
  code: "E_SCHED_ABORTED";
}

function abortError(): SchedulerAbortError {
  return Object.assign(new Error("模型调度等待已取消"), {
    name: "AbortError" as const,
    code: "E_SCHED_ABORTED" as const,
  });
}

export interface SchedulerMeta {
  source?: string | null;
  priority?: number;
  runId?: string | null;
  label?: string | null;
}

export interface SchedulerOptions {
  log?: (msg: string) => void;
  now?: () => number | Date;
}

export interface ActiveSnapshot {
  priority: number;
  source: string;
  runId: string | null;
  label: string | null;
  acquiredAt: number;
  heldMs: number;
}

export interface QueuedSnapshot {
  priority: number;
  source: string;
  runId: string | null;
  label: string | null;
  waitingMs: number;
}

export interface SchedulerStats {
  active: ActiveSnapshot | null;
  queued: QueuedSnapshot[];
  totalAcquired: number;
  totalWaited: number;
  maxQueued: number;
}

export interface SchedulerDebug {
  active: boolean;
  queued: number;
}

export type SchedulerRelease = () => void;

export interface ModelScheduler {
  acquire(meta?: SchedulerMeta | string | null, signal?: AbortSignal | null): Promise<SchedulerRelease>;
  run<T>(meta: SchedulerMeta | string | null | undefined, fn: () => T | Promise<T>, signal?: AbortSignal | null): Promise<T>;
  stats(): SchedulerStats;
  debug(): SchedulerDebug;
  clearQueue(): number;
}

interface Meta {
  priority: number;
  source: string;
  runId: string | null;
  label: string | null;
}

interface Waiter extends Meta {
  signal: AbortSignal | null;
  seq: number;
  waited: boolean;
  enqueuedAt: number;
  acquiredAt: number;
  granted: boolean;
  settled: boolean;
  onAbort: (() => void) | null;
  release: SchedulerRelease | null;
  resolve: (release: SchedulerRelease) => void;
  reject: (reason?: unknown) => void;
}

/**
 * 创建统一模型调度器。
 * @param options 可注入日志与时钟（测试用）
 */
export function createModelScheduler({ log = () => {}, now = Date.now }: SchedulerOptions = {}): ModelScheduler {
  const clock = (): number => {
    const v = now();
    const n = v instanceof Date ? v.getTime() : Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const say = (msg: string): void => {
    try { log(msg); } catch { /* 日志失败不影响调度 */ }
  };

  let active: Waiter | null = null; // 当前 holder（waiter 对象）
  const queue: Waiter[] = []; // 始终按 priority 降序、seq 升序
  let seq = 0;
  let totalAcquired = 0; // 成功授予槽位的次数（含授予后同拍 abort 又归还的）
  let totalWaited = 0; // 排队后才成功拿到槽位的次数（被 abort / clearQueue 的不算）
  let maxQueued = 0; // 历史最大排队长度（不含 active）

  function metaOf(raw: SchedulerMeta | string | null | undefined): Meta {
    const m: Record<string, unknown> = typeof raw === "string"
      ? { source: raw }
      : (raw && typeof raw === "object" ? raw as Record<string, unknown> : {});
    const sourceRaw = m.source;
    const source = sourceRaw == null || String(sourceRaw).trim() === "" ? "unknown" : String(sourceRaw).trim();
    let priority = priorityForSource(source);
    if (typeof m.priority === "number" && Number.isFinite(m.priority)) priority = m.priority;
    return {
      priority,
      source,
      runId: m.runId == null || m.runId === "" ? null : String(m.runId),
      label: m.label == null ? null : String(m.label),
    };
  }

  function detachAbort(waiter: Waiter): void {
    const s = waiter.signal;
    if (!s || !waiter.onAbort || typeof s.removeEventListener !== "function") return;
    try { s.removeEventListener("abort", waiter.onAbort); } catch { /* 已断开 */ }
    waiter.onAbort = null;
  }

  /** 还没拿到槽位的等待者被取消：出队、解绑 abort、以 E_SCHED_ABORTED 拒绝。 */
  function failQueued(waiter: Waiter, why: string): void {
    if (waiter.settled) return; // 已授予 / 已被拒绝：不重复处理
    waiter.settled = true;
    const i = queue.indexOf(waiter);
    if (i >= 0) queue.splice(i, 1);
    detachAbort(waiter);
    waiter.reject(abortError());
    say(`[model-scheduler] 等待已取消（${why}）：${waiter.source}${waiter.runId ? `/${waiter.runId}` : ""}`);
  }

  function grant(waiter: Waiter): void {
    waiter.settled = true;
    waiter.granted = true;
    waiter.acquiredAt = clock();
    active = waiter;
    totalAcquired += 1;
    if (waiter.waited) totalWaited += 1;
    let released = false;
    const release: SchedulerRelease = () => {
      if (released) return; // 幂等：同一 grant 只让位一次，重复调用是空操作
      released = true;
      if (active !== waiter) return; // 过期 release 不会误伤后来的 holder
      active = null;
      pump(); // 释放后立即把槽位交给队首
    };
    waiter.release = release;
    waiter.resolve(release);
  }

  /** 槽位空闲时从队首依次授予；跳过已取消/已结算的等待者，保证不会卡死。 */
  function pump(): void {
    while (!active && queue.length > 0) {
      const waiter = queue.shift();
      if (!waiter) break;
      if (waiter.settled) continue;
      if (waiter.signal && waiter.signal.aborted) { failQueued(waiter, "aborted"); continue; }
      grant(waiter);
    }
  }

  function enqueue(waiter: Waiter): void {
    waiter.waited = true;
    waiter.enqueuedAt = clock();
    waiter.seq = ++seq;
    queue.push(waiter);
    queue.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
    if (queue.length > maxQueued) maxQueued = queue.length;
    const s = waiter.signal;
    if (s && typeof s.addEventListener === "function") {
      waiter.onAbort = () => failQueued(waiter, "abort");
      s.addEventListener("abort", waiter.onAbort);
    }
  }

  /**
   * 申请唯一槽位；返回的 release() 幂等。
   * signal 已 abort 或排队期间 abort：以 code=E_SCHED_ABORTED 拒绝并移出队列。
   * 若 grant 与 abort 撞在同一拍（含同步 abort 紧跟 acquire）：立即归还槽位给下一个等待者，再拒绝。
   */
  function acquire(meta?: SchedulerMeta | string | null, signal?: AbortSignal | null): Promise<SchedulerRelease> {
    const info = metaOf(meta);
    if (signal && signal.aborted) return Promise.reject(abortError());
    let waiter!: Waiter;
    const pending = new Promise<SchedulerRelease>((resolve, reject) => {
      waiter = {
        ...info, signal: signal || null, seq: 0, waited: false, enqueuedAt: 0, acquiredAt: 0,
        granted: false, settled: false, onAbort: null, release: null, resolve, reject,
      };
      if (!active && queue.length === 0) {
        grant(waiter); // 空闲直通：同步占位，Promise 立即兑现
      } else {
        enqueue(waiter);
        if (!active) pump(); // 防御：队列非空却没有 holder 时立刻补位
      }
    });
    return pending.then(
      (release) => {
        detachAbort(waiter);
        if (signal && signal.aborted) {
          // 授予与 abort 同一拍：不能把槽位留给已取消的调用方，先归还（交给下一位）再拒绝
          release();
          throw abortError();
        }
        return release;
      },
      (err) => { detachAbort(waiter); throw err; },
    );
  }

  /** 便捷封装：拿到槽位后执行 fn，无论成败都释放；返回 fn 的结果 / 原样抛出。 */
  async function run<T>(
    meta: SchedulerMeta | string | null | undefined,
    fn: () => T | Promise<T>,
    signal?: AbortSignal | null,
  ): Promise<T> {
    const release = await acquire(meta, signal);
    if (signal && signal.aborted) {
      release(); // await 恢复前的空档里被 abort：还没跑 fn，直接归还
      throw abortError();
    }
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** 当前状态快照；heldMs / waitingMs 按注入时钟现算。queued 按实际获授顺序排列。 */
  function stats(): SchedulerStats {
    const t = clock();
    return {
      active: active ? {
        priority: active.priority,
        source: active.source,
        runId: active.runId,
        label: active.label,
        acquiredAt: active.acquiredAt,
        heldMs: Math.max(0, t - active.acquiredAt),
      } : null,
      queued: queue.map((w) => ({
        priority: w.priority,
        source: w.source,
        runId: w.runId,
        label: w.label,
        waitingMs: Math.max(0, t - w.enqueuedAt),
      })),
      totalAcquired,
      totalWaited,
      maxQueued,
    };
  }

  /** 给测试/门禁的最小探针：是否占用中、当前排队长度。 */
  function debug(): SchedulerDebug {
    return { active: !!active, queued: queue.length };
  }

  /** 拒绝并清空所有等待者（E_SCHED_ABORTED）；active 不受影响，之后 release 照常工作。 */
  function clearQueue(): number {
    const list = queue.splice(0, queue.length);
    for (const waiter of list) {
      if (waiter.settled) continue;
      waiter.settled = true;
      detachAbort(waiter);
      waiter.reject(abortError());
    }
    if (list.length) say(`[model-scheduler] clearQueue 取消 ${list.length} 个等待者`);
    return list.length;
  }

  return { acquire, run, stats, debug, clearQueue };
}
