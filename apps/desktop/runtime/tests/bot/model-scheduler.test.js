"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
// 源码在 packages/pet-model-scheduler/src/model-scheduler.ts；这里验 vendored 产物。
const { PRIORITY, priorityForSource, createModelScheduler } = require("../../dist/vendor/pet-model-scheduler.cjs");

/** 断言是调度器等待取消错误（E_SCHED_ABORTED）。 */
function isSchedAbort(err) {
  assert.ok(err instanceof Error, "应是 Error 实例");
  assert.equal(err.code, "E_SCHED_ABORTED");
  assert.equal(err.name, "AbortError");
  assert.ok(err.message.length > 0);
  return true;
}

/** 只排空微任务，不依赖任何真实定时器。 */
async function flushMicrotasks(n = 4) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

/** 入队一个等待者；拿到槽位时记录 runId 并立刻释放，让队列继续流转。 */
function takeAndRelease(sched, meta, order) {
  return sched.acquire(meta).then((release) => {
    order.push(meta.runId);
    release();
  });
}

describe("F4 统一模型调度：单槽位 + 前台优先", () => {
  it("PRIORITY 常量与 priorityForSource 映射（未知/缺省=10）", () => {
    assert.deepEqual({ ...PRIORITY }, { chat: 100, skill: 30, manual: 30, routine: 10, event: 5 });
    assert.ok(Object.isFrozen(PRIORITY));
    for (const [source, want] of Object.entries({ chat: 100, skill: 30, manual: 30, routine: 10, event: 5 })) {
      assert.equal(priorityForSource(source), want, source);
    }
    for (const unknown of ["unknown", "self", "", "  ", null, undefined, 0, {}]) {
      assert.equal(priorityForSource(unknown), 10, String(unknown));
    }
    assert.equal(priorityForSource(" Chat "), 100, "大小写/空白不敏感");
  });

  it("空闲时 acquire 同步占位并立即兑现 release；release 后回到空闲", async () => {
    const s = createModelScheduler({ now: () => 1000 }); // 注入时钟：heldMs 断言不受真实墙钟跳动影响
    assert.deepEqual(s.stats(), { active: null, queued: [], totalAcquired: 0, totalWaited: 0, maxQueued: 0 });
    assert.deepEqual(s.debug(), { active: false, queued: 0 });

    const pending = s.acquire({ source: "chat", runId: "chat-1", label: "主聊天" });
    assert.deepEqual(s.debug(), { active: true, queued: 0 }, "acquire 当下就应占位");
    const release = await pending;
    assert.equal(typeof release, "function");
    assert.equal(s.stats().active.runId, "chat-1");
    assert.equal(s.stats().active.source, "chat");
    assert.equal(s.stats().active.label, "主聊天");
    assert.equal(s.stats().active.priority, 100);
    assert.equal(s.stats().active.acquiredAt, 1000);
    assert.equal(s.stats().active.heldMs, 0);
    assert.equal(s.stats().totalAcquired, 1);

    release();
    assert.equal(s.stats().active, null);
    assert.deepEqual(s.debug(), { active: false, queued: 0 });
  });

  it("一次只跑一个：第二个 acquire 必须等到 release 才拿到槽位", async () => {
    const s = createModelScheduler();
    const releaseFirst = await s.acquire({ source: "chat", runId: "first" });
    let secondStarted = false;
    const pSecond = s.acquire({ source: "routine", runId: "second" }).then((release) => {
      secondStarted = true;
      return release;
    });
    assert.deepEqual(s.debug(), { active: true, queued: 1 });
    assert.equal(secondStarted, false);
    await flushMicrotasks();
    assert.equal(secondStarted, false, "第一个未释放时第二个不得开始");
    assert.equal(s.stats().active.runId, "first");
    assert.equal(s.stats().totalWaited, 0);

    releaseFirst();
    const releaseSecond = await pSecond;
    assert.equal(secondStarted, true);
    assert.equal(s.stats().active.runId, "second");
    assert.equal(s.stats().totalWaited, 1);
    assert.equal(s.stats().queued.length, 0);
    releaseSecond();
    assert.equal(s.stats().active, null);
  });

  it("排队顺序：routine A、routine B、chat -> chat 先，然后 A，再 B", async () => {
    const s = createModelScheduler();
    const order = [];
    const releaseHolder = await s.acquire({ source: "event", runId: "holder" });
    const pA = takeAndRelease(s, { source: "routine", runId: "routine-A" }, order);
    const pB = takeAndRelease(s, { source: "routine", runId: "routine-B" }, order);
    const pChat = takeAndRelease(s, { source: "chat", runId: "chat" }, order);
    assert.deepEqual(
      s.stats().queued.map((q) => q.runId),
      ["chat", "routine-A", "routine-B"],
      "stats.queued 按实际获授顺序展示",
    );
    assert.deepEqual(s.debug(), { active: true, queued: 3 });

    releaseHolder();
    await Promise.all([pA, pB, pChat]);
    assert.deepEqual(order, ["chat", "routine-A", "routine-B"]);
    assert.equal(s.stats().active, null);
    assert.equal(s.stats().maxQueued, 3);
    assert.equal(s.stats().totalAcquired, 4);
    assert.equal(s.stats().totalWaited, 3);
  });

  it("完整优先级：chat > manual/skill > routine > event；同档 FIFO", async () => {
    const s = createModelScheduler();
    const order = [];
    const releaseHolder = await s.acquire({ source: "event", runId: "holder" });
    const queued = [
      { source: "event", runId: "event-1" },
      { source: "routine", runId: "routine-1" },
      { source: "manual", runId: "manual-1" },
      { source: "skill", runId: "skill-1" },
      { source: "chat", runId: "chat-1" },
    ];
    const pending = queued.map((meta) => takeAndRelease(s, meta, order));
    assert.deepEqual(
      s.stats().queued.map((q) => q.runId),
      ["chat-1", "manual-1", "skill-1", "routine-1", "event-1"],
      "manual 与 skill 同为 30，按入队先后",
    );
    releaseHolder();
    await Promise.all(pending);
    assert.deepEqual(order, ["chat-1", "manual-1", "skill-1", "routine-1", "event-1"]);
  });

  it("同优先级严格 FIFO（按入队序号升序）", async () => {
    const s = createModelScheduler();
    const order = [];
    const releaseHolder = await s.acquire({ source: "chat", runId: "holder" });
    const pending = ["q1", "q2", "q3", "q4"].map((runId) => takeAndRelease(s, { source: "routine", runId }, order));
    releaseHolder();
    await Promise.all(pending);
    assert.deepEqual(order, ["q1", "q2", "q3", "q4"]);
  });

  it("不抢占：chat 排在正在跑的 routine 后面，只能等它 release", async () => {
    const s = createModelScheduler();
    const started = [];
    const releaseRoutine = await s.acquire({ source: "routine", runId: "routine-running" });
    const pChat = s.acquire({ source: "chat", runId: "chat-waiting" }).then((release) => {
      started.push("chat");
      return release;
    });
    assert.equal(s.stats().active.source, "routine", "运行中的 routine 仍是 holder");
    assert.deepEqual(s.stats().queued.map((q) => q.source), ["chat"]);
    await flushMicrotasks();
    assert.deepEqual(started, [], "chat 不能抢走运行中 routine 的槽位");
    assert.equal(s.stats().active.runId, "routine-running");

    releaseRoutine();
    const releaseChat = await pChat;
    assert.deepEqual(started, ["chat"]);
    assert.equal(s.stats().active.runId, "chat-waiting");
    releaseChat();
    assert.equal(s.stats().active, null);
  });

  it("release 幂等：重复调用不会多放行或误解锁新 holder", async () => {
    const s = createModelScheduler();
    const releaseOne = await s.acquire({ source: "chat", runId: "one" });
    let grants = 0;
    const pTwo = s.acquire({ source: "routine", runId: "two" }).then((release) => { grants += 1; return release; });
    const pThree = s.acquire({ source: "routine", runId: "three" });
    releaseOne();
    releaseOne();
    releaseOne();
    const releaseTwo = await pTwo;
    assert.equal(grants, 1);
    assert.equal(s.stats().active.runId, "two");
    assert.deepEqual(s.stats().queued.map((q) => q.runId), ["three"], "第二次 release 没有把 three 也提前放行");
    releaseOne(); // 旧 holder 的过期 release 不能放掉新 holder
    assert.equal(s.stats().active.runId, "two");
    assert.equal(s.stats().totalAcquired, 2);
    releaseTwo();
    const releaseThree = await pThree;
    assert.equal(s.stats().active.runId, "three");
    releaseThree();
    releaseThree();
    assert.equal(s.stats().active, null);
    assert.equal(s.stats().totalAcquired, 3);
  });

  it("run：成功返回 fn 结果并释放；同步/异步抛错都释放且原样抛出", async () => {
    const s = createModelScheduler();
    const seen = [];
    const result = await s.run({ source: "chat", runId: "ok" }, async () => {
      seen.push(s.stats().active && s.stats().active.runId);
      return { answer: 42 };
    });
    assert.deepEqual(result, { answer: 42 });
    assert.deepEqual(seen, ["ok"]);
    assert.equal(s.stats().active, null);

    await assert.rejects(s.run({ source: "routine" }, async () => { throw new Error("boom-async"); }), /boom-async/);
    assert.equal(s.stats().active, null, "异步抛错后已释放");

    await assert.rejects(s.run({ source: "routine" }, () => { throw new Error("boom-sync"); }), /boom-sync/);
    assert.equal(s.stats().active, null, "同步抛错后已释放");

    const release = await s.acquire({ source: "chat", runId: "after" });
    assert.equal(s.stats().active.runId, "after", "槽位没有被漏掉，可立即再次取得");
    release();
    assert.equal(s.stats().totalAcquired, 4);
  });

  it("run：排队时等 holder 释放才执行 fn，结果正常返回", async () => {
    const s = createModelScheduler();
    const releaseHolder = await s.acquire({ source: "chat", runId: "holder" });
    let calls = 0;
    const p = s.run({ source: "routine", runId: "job" }, async () => {
      calls += 1;
      assert.equal(s.stats().active.runId, "job");
      return "done";
    });
    await flushMicrotasks();
    assert.equal(calls, 0, "没拿到槽位前不能进模型循环");
    releaseHolder();
    assert.equal(await p, "done");
    assert.equal(calls, 1);
    assert.equal(s.stats().active, null);
    assert.equal(s.stats().totalWaited, 1);
  });

  it("acquire 前 signal 已 abort：直接 E_SCHED_ABORTED，不占槽、不入队；run 不调用 fn", async () => {
    const s = createModelScheduler();
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(s.acquire({ source: "chat", runId: "never" }, ac.signal), isSchedAbort);
    assert.deepEqual(s.debug(), { active: false, queued: 0 });
    assert.deepEqual(s.stats(), { active: null, queued: [], totalAcquired: 0, totalWaited: 0, maxQueued: 0 });

    let called = false;
    await assert.rejects(s.run({ source: "chat" }, () => { called = true; return 1; }, ac.signal), isSchedAbort);
    assert.equal(called, false);
    assert.equal(s.stats().totalAcquired, 0);

    const release = await s.acquire({ source: "chat", runId: "ok" }); // 槽位没被污染
    assert.equal(s.stats().active.runId, "ok");
    release();
  });

  it("排队中 abort：以 E_SCHED_ABORTED 拒绝并移出队列，下一个等待者拿到槽位", async () => {
    const s = createModelScheduler();
    const releaseOwner = await s.acquire({ source: "chat", runId: "owner" });
    const ac = new AbortController();
    const pAborted = s.acquire({ source: "routine", runId: "aborted" }, ac.signal);
    const pNext = s.acquire({ source: "routine", runId: "next" });
    assert.deepEqual(s.stats().queued.map((q) => q.runId), ["aborted", "next"]);

    ac.abort();
    await assert.rejects(pAborted, isSchedAbort);
    assert.deepEqual(s.stats().queued.map((q) => q.runId), ["next"], "已取消的等待者不在队列里");
    assert.equal(s.stats().active.runId, "owner", "owner 不受影响");
    assert.equal(s.stats().totalWaited, 0);

    releaseOwner();
    const releaseNext = await pNext;
    assert.equal(s.stats().active.runId, "next");
    assert.equal(s.stats().totalAcquired, 2);
    assert.equal(s.stats().totalWaited, 1);
    assert.equal(s.stats().maxQueued, 2, "maxQueued 记录历史峰值");
    releaseNext();
    assert.equal(s.stats().active, null);
  });

  it("run 排队时 abort：fn 不被调用，队列清干净，之后其他 run 正常", async () => {
    const s = createModelScheduler();
    const releaseOwner = await s.acquire({ source: "chat", runId: "owner" });
    const ac = new AbortController();
    let called = false;
    const pAbort = s.run({ source: "routine", runId: "job-abort" }, () => { called = true; return "x"; }, ac.signal);
    const pAfter = s.run({ source: "routine", runId: "job-after" }, () => "after");
    ac.abort();
    await assert.rejects(pAbort, isSchedAbort);
    assert.equal(called, false);
    assert.deepEqual(s.stats().queued.map((q) => q.runId), ["job-after"]);
    releaseOwner();
    assert.equal(await pAfter, "after");
    assert.equal(s.stats().active, null);
  });

  it("release 与 abort 同一拍（先 release 后 abort）：被授予者归还槽位再拒绝，下一位仍能拿到", async () => {
    const s = createModelScheduler();
    const releaseOwner = await s.acquire({ source: "chat", runId: "owner" });
    const ac = new AbortController();
    const pAborted = s.acquire({ source: "routine", runId: "B" }, ac.signal);
    const pNext = s.acquire({ source: "routine", runId: "C" });
    releaseOwner(); // B 在这一刻被授予
    ac.abort(); // 同一拍又取消：B 不能占着槽位
    await assert.rejects(pAborted, isSchedAbort);
    const releaseNext = await pNext;
    assert.equal(s.stats().active.runId, "C", "槽位已交到下一个等待者");
    assert.equal(s.stats().queued.length, 0);
    assert.deepEqual(s.debug(), { active: true, queued: 0 });
    releaseNext();
    assert.equal(s.stats().active, null);
    assert.equal(s.stats().totalAcquired, 3, "owner、B（授予后归还）、C 各计一次");
  });

  it("release 与 abort 同一拍（先 abort 后 release）：不会卡在已取消的队首，下一位仍能拿到", async () => {
    const s = createModelScheduler();
    const releaseOwner = await s.acquire({ source: "chat", runId: "owner" });
    const ac = new AbortController();
    const pAborted = s.acquire({ source: "routine", runId: "B" }, ac.signal);
    const pNext = s.acquire({ source: "routine", runId: "C" });
    ac.abort(); // B 先被移出队列
    releaseOwner(); // 再释放：应直接授予 C
    await assert.rejects(pAborted, isSchedAbort);
    const releaseNext = await pNext;
    assert.equal(s.stats().active.runId, "C");
    releaseNext();
    assert.equal(s.stats().active, null);
    assert.equal(s.stats().totalAcquired, 2);
  });

  it("acquire 立刻被授予后同拍 abort：归还槽位并拒绝，不留给已取消的调用方", async () => {
    const s = createModelScheduler();
    const ac = new AbortController();
    const p = s.acquire({ source: "chat", runId: "immediate" }, ac.signal);
    ac.abort();
    await assert.rejects(p, isSchedAbort);
    assert.equal(s.stats().active, null);
    assert.equal(s.stats().totalAcquired, 1);
    const release = await s.acquire({ source: "routine", runId: "next" }); // 下一个 acquire 立即拿到
    assert.equal(s.stats().active.runId, "next");
    release();
  });

  it("clearQueue：拒绝全部等待者、只清队列不动 active；之后 release 与新等待者正常", async () => {
    const s = createModelScheduler();
    const releaseOwner = await s.acquire({ source: "chat", runId: "owner" });
    const p1 = s.acquire({ source: "routine", runId: "q1" });
    const p2 = s.acquire({ source: "skill", runId: "q2" });
    const e1 = p1.then(() => null, (err) => err);
    const e2 = p2.then(() => null, (err) => err);
    assert.equal(s.stats().queued.length, 2);

    assert.equal(s.clearQueue(), 2);
    const [err1, err2] = await Promise.all([e1, e2]);
    assert.ok(isSchedAbort(err1));
    assert.ok(isSchedAbort(err2));
    assert.equal(s.stats().active.runId, "owner", "active 不受 clearQueue 影响");
    assert.deepEqual(s.stats().queued, []);
    assert.deepEqual(s.debug(), { active: true, queued: 0 });
    assert.equal(s.stats().maxQueued, 2);
    assert.equal(s.clearQueue(), 0, "空队列时是空操作");

    let afterStarted = false;
    const pAfter = s.acquire({ source: "chat", runId: "after" }).then((release) => {
      afterStarted = true;
      return release;
    });
    await flushMicrotasks();
    assert.equal(afterStarted, false);
    releaseOwner();
    const releaseAfter = await pAfter;
    assert.equal(afterStarted, true);
    assert.equal(s.stats().active.runId, "after");
    releaseAfter();
    assert.equal(s.stats().active, null);
    assert.equal(s.stats().totalAcquired, 2, "被 clearQueue 的等待者从未获得槽位");
    assert.equal(s.stats().totalWaited, 1, "只有 after 是排队后拿到");

    const releaseNow = await s.acquire({ source: "routine", runId: "now" }); // 清空后立即可得
    assert.equal(s.stats().active.runId, "now");
    releaseNow();
    assert.equal(s.stats().active, null);
  });

  it("stats：active/queued 形状、注入时钟的 heldMs/waitingMs 与计数", async () => {
    let t = 5000;
    const s = createModelScheduler({ now: () => t });
    assert.deepEqual(s.stats(), { active: null, queued: [], totalAcquired: 0, totalWaited: 0, maxQueued: 0 });

    const relChat = await s.acquire({ source: "chat", runId: "chat-1", label: "主聊天" });
    assert.deepEqual(s.stats(), {
      active: { priority: 100, source: "chat", runId: "chat-1", label: "主聊天", acquiredAt: 5000, heldMs: 0 },
      queued: [],
      totalAcquired: 1,
      totalWaited: 0,
      maxQueued: 0,
    });

    t = 5250;
    const pRoutine = s.acquire({ source: "routine", runId: "routine-1", label: "例程" });
    assert.deepEqual(s.stats().queued, [
      { priority: 10, source: "routine", runId: "routine-1", label: "例程", waitingMs: 0 },
    ]);
    t = 5600;
    let st = s.stats();
    assert.equal(st.active.heldMs, 600);
    assert.equal(st.queued[0].waitingMs, 350);
    assert.equal(st.totalWaited, 0, "还没拿到槽位不算 waited 完成");
    assert.equal(st.maxQueued, 1);

    relChat(); // t=5600 时授予 routine
    assert.equal(s.stats().active.acquiredAt, 5600);
    const relRoutine = await pRoutine;
    t = 6000;
    st = s.stats();
    assert.deepEqual(st.active, {
      priority: 10, source: "routine", runId: "routine-1", label: "例程", acquiredAt: 5600, heldMs: 400,
    });
    assert.equal(st.queued.length, 0);
    assert.equal(st.totalAcquired, 2);
    assert.equal(st.totalWaited, 1);
    relRoutine();
    t = 6500;
    assert.equal(s.stats().active, null);
    assert.equal(s.stats().totalAcquired, 2);

    const relEvent = await s.acquire({ source: "event" });
    assert.deepEqual(s.stats().active, {
      priority: 5, source: "event", runId: null, label: null, acquiredAt: 6500, heldMs: 0,
    });
    relEvent();
  });

  it("meta：priority 缺省按 source 映射，可显式覆盖；缺省 source 视为 unknown(10)", async () => {
    const s = createModelScheduler();
    const rel1 = await s.acquire({ source: "routine" });
    assert.equal(s.stats().active.priority, 10);
    rel1();
    const rel2 = await s.acquire({ source: "skill", priority: 70, label: "特调" });
    assert.equal(s.stats().active.priority, 70);
    assert.equal(s.stats().active.source, "skill");
    rel2();
    const rel3 = await s.acquire({});
    assert.deepEqual({ source: s.stats().active.source, priority: s.stats().active.priority }, { source: "unknown", priority: 10 });
    rel3();

    // 显式 priority 真的参与排序：后入队的 70 先于先入队的 30
    const order = [];
    const releaseHolder = await s.acquire({ source: "event", runId: "holder" });
    const pLow = takeAndRelease(s, { source: "skill", runId: "low" }, order);
    const pHigh = takeAndRelease(s, { source: "routine", runId: "high", priority: 70 }, order);
    assert.deepEqual(s.stats().queued.map((q) => q.runId), ["high", "low"]);
    releaseHolder();
    await Promise.all([pLow, pHigh]);
    assert.deepEqual(order, ["high", "low"]);
  });

  it("拿到槽位之后 abort 不会自动释放 holder：由持有者自己决定何时 release", async () => {
    const s = createModelScheduler();
    const ac = new AbortController();
    const release = await s.acquire({ source: "chat", runId: "held" }, ac.signal);
    ac.abort();
    await flushMicrotasks();
    assert.equal(s.stats().active.runId, "held", "已授予后不再处于等待，abort 不会释放槽位");
    assert.deepEqual(s.debug(), { active: true, queued: 0 });
    release();
    assert.equal(s.stats().active, null);
  });
});
