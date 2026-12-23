import { describe, it, expect } from "vitest";
import { PRIORITY, priorityForSource, createModelScheduler } from "./model-scheduler.js";
import type { SchedulerMeta } from "./model-scheduler.js";

async function flushMicrotasks(n = 4): Promise<void> {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

function takeAndRelease(
  sched: ReturnType<typeof createModelScheduler>,
  meta: SchedulerMeta,
  order: string[],
): Promise<void> {
  return sched.acquire(meta).then((release) => {
    order.push(meta.runId || "");
    release();
  });
}

describe("F4 统一模型调度（TS 真源）", () => {
  it("priorityForSource: 已知来源映射、未知/缺省回退 10", () => {
    expect(PRIORITY).toEqual({ chat: 100, skill: 30, manual: 30, routine: 10, event: 5 });
    expect(Object.isFrozen(PRIORITY)).toBe(true);
    expect(priorityForSource(" Chat ")).toBe(100);
    for (const unknown of ["unknown", "", null, undefined, 0, {}]) {
      expect(priorityForSource(unknown)).toBe(10);
    }
  });

  it("单槽位：只在 release 后按优先级与 FIFO 交给下一个", async () => {
    const s = createModelScheduler();
    const order: string[] = [];
    const releaseHolder = await s.acquire({ source: "event", runId: "holder" });
    const pA = takeAndRelease(s, { source: "routine", runId: "A" }, order);
    const pB = takeAndRelease(s, { source: "routine", runId: "B" }, order);
    const pChat = takeAndRelease(s, { source: "chat", runId: "chat" }, order);
    expect(s.stats().queued.map((q) => q.runId)).toEqual(["chat", "A", "B"]);
    await flushMicrotasks();
    expect(order).toEqual([]);
    releaseHolder();
    await Promise.all([pA, pB, pChat]);
    expect(order).toEqual(["chat", "A", "B"]);
    expect(s.stats().active).toBeNull();
  });

  it("排队中 abort：拒绝 E_SCHED_ABORTED、移出队列且不阻塞下一位", async () => {
    const s = createModelScheduler();
    const releaseOwner = await s.acquire({ source: "chat", runId: "owner" });
    const ac = new AbortController();
    const pAborted = s.acquire({ source: "routine", runId: "aborted" }, ac.signal);
    const pNext = s.acquire({ source: "routine", runId: "next" });
    ac.abort();
    await expect(pAborted).rejects.toMatchObject({ name: "AbortError", code: "E_SCHED_ABORTED" });
    expect(s.stats().queued.map((q) => q.runId)).toEqual(["next"]);
    releaseOwner();
    const releaseNext = await pNext;
    expect(s.stats().active?.runId).toBe("next");
    releaseNext();
    expect(s.stats().active).toBeNull();
  });

  it("release 幂等且旧 holder 的 release 不会误解锁新 holder", async () => {
    const s = createModelScheduler();
    const releaseOne = await s.acquire({ source: "chat", runId: "one" });
    const pTwo = s.acquire({ source: "routine", runId: "two" });
    releaseOne();
    releaseOne();
    const releaseTwo = await pTwo;
    expect(s.stats().active?.runId).toBe("two");
    releaseOne();
    expect(s.stats().active?.runId).toBe("two");
    releaseTwo();
    expect(s.stats().active).toBeNull();
    expect(s.stats().totalAcquired).toBe(2);
  });

  it("clearQueue：只拒等待者，不动 active", async () => {
    const s = createModelScheduler();
    const releaseOwner = await s.acquire({ source: "chat", runId: "owner" });
    const p1 = s.acquire({ source: "routine", runId: "q1" });
    const p2 = s.acquire({ source: "skill", runId: "q2" });
    const e1 = p1.then(() => null, (err: unknown) => err);
    const e2 = p2.then(() => null, (err: unknown) => err);
    expect(s.clearQueue()).toBe(2);
    const [err1, err2] = await Promise.all([e1, e2]);
    expect(err1).toMatchObject({ code: "E_SCHED_ABORTED" });
    expect(err2).toMatchObject({ code: "E_SCHED_ABORTED" });
    expect(s.stats().active?.runId).toBe("owner");
    expect(s.stats().queued).toEqual([]);
    releaseOwner();
    expect(s.stats().active).toBeNull();
  });
});
