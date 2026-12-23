"use strict";
// 后续事项（Thread）与临时免打扰（Attention）纯函数单测：
// 归一化、增删改、状态机、到期/宽限、卡片稳定性、频控计数与免打扰夹取。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const th = require("../../src/companion/threads.js");

// 本地时间构造，避免测试受机器时区影响（dayKey 是本地日期）。
const at = (y, mo, d, h = 10, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s, 0).getTime();
const NOW = at(2026, 12, 20, 10, 0);
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const F = NOW + HOUR;

const emptyMem = () => ({ threads: [], attention: th.emptyAttention() });

let seq = 0;
function rawThread(over = {}) {
  seq += 1;
  return {
    id: `raw-${seq}`,
    text: "明天下午有汇报",
    status: "open",
    source: "user",
    createdAt: NOW - 1000,
    updatedAt: NOW - 500,
    followUpAt: F,
    lastFollowUpAt: 0,
    closedAt: 0,
    ...over,
  };
}

function mkThread(over = {}) {
  return {
    id: "mk-1",
    text: "事项",
    status: "open",
    source: "user",
    createdAt: NOW - 3600000,
    updatedAt: NOW - 3600000,
    followUpAt: NOW,
    lastFollowUpAt: 0,
    closedAt: 0,
    ...over,
  };
}

describe("threads：常量与基础形状", () => {
  it("契约常量齐全且取值正确", () => {
    assert.equal(th.MAX_THREADS, 20);
    assert.equal(th.MAX_THREAD_TEXT, 80);
    assert.equal(th.FOLLOW_UP_GRACE_MS, 24 * HOUR);
    assert.equal(th.FOLLOW_UP_GAP_MS, 30 * 60 * 1000);
    assert.equal(th.MAX_FOLLOW_UPS_PER_DAY, 2);
    assert.equal(th.DEFAULT_QUIET_MS, 2 * HOUR);
    assert.equal(th.MAX_QUIET_MS, 7 * DAY);
    assert.equal(th.MAX_FOLLOW_UP_AHEAD_MS, 365 * DAY);
    assert.equal(th.MIN_FOLLOW_UP_PAST_MS, 5 * 60 * 1000);
    assert.deepEqual(th.STATUSES, ["open", "completed", "dismissed", "expired"]);
    assert.deepEqual(th.SOURCES, ["user", "manual", "proposal"]);
  });

  it("emptyAttention 是独立的新全零对象", () => {
    const a = th.emptyAttention();
    assert.deepEqual(a, { quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 });
    assert.notEqual(a, th.emptyAttention());
    a.quietUntil = 5;
    assert.equal(th.emptyAttention().quietUntil, 0);
  });

  it("dayKey 用本地日期", () => {
    assert.equal(th.dayKey(at(2026, 12, 20, 0, 5)), "2026-12-20");
    assert.equal(th.dayKey(at(2026, 12, 20, 23, 55)), "2026-12-20");
    assert.equal(th.dayKey(at(2027, 1, 1, 0, 0)), "2027-01-01");
    assert.equal(th.dayKey(at(2026, 1, 2, 10, 0)), "2026-01-02");
  });
});

describe("threads：normalizeAttention", () => {
  it("坏输入回落全零形状", () => {
    for (const raw of [null, undefined, 0, "x", [], true]) {
      assert.deepEqual(th.normalizeAttention(raw), th.emptyAttention(), String(raw));
    }
  });

  it("保留合法字段、清掉坏字段、count 夹到 0..99", () => {
    const a = th.normalizeAttention({
      quietUntil: 5000, lastFollowUpAt: 4000, followUpDay: "2026-12-20", followUpCount: 2, extra: 1,
    });
    assert.deepEqual(a, { quietUntil: 5000, lastFollowUpAt: 4000, followUpDay: "2026-12-20", followUpCount: 2 });
    assert.deepEqual(
      th.normalizeAttention({ quietUntil: -1, lastFollowUpAt: "abc", followUpDay: "2026-02-30", followUpCount: 120 }),
      { quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 99 },
    );
    assert.equal(th.normalizeAttention({ followUpCount: -5 }).followUpCount, 0);
    assert.equal(th.normalizeAttention({ followUpCount: 3.9 }).followUpCount, 3);
    assert.equal(th.normalizeAttention({ followUpDay: "2026-13-01" }).followUpDay, "");
    assert.equal(th.normalizeAttention({ followUpDay: "2026-2-3" }).followUpDay, "");
    assert.equal(th.normalizeAttention({ followUpDay: "2024-02-29" }).followUpDay, "2024-02-29");
    assert.equal(th.normalizeAttention({ followUpDay: "2026-02-29" }).followUpDay, "");
  });
});

describe("threads：normalizeThreads", () => {
  it("非数组 / 坏项 / 空文本 / 坏时间一律丢弃", () => {
    assert.deepEqual(th.normalizeThreads(null, NOW), []);
    assert.deepEqual(th.normalizeThreads("x", NOW), []);
    const list = th.normalizeThreads([
      null, "x", 42, [], {},
      { text: "", followUpAt: NOW + 1 },
      { text: "   ", followUpAt: NOW + 1 },
      { text: "无时间" },
      { text: "零时间", followUpAt: 0 },
      { text: "负时间", followUpAt: -1 },
      { text: "坏字符串", followUpAt: "not-a-date" },
      { text: "NaN", followUpAt: NaN },
      { text: "Infinity", followUpAt: Infinity },
      { text: "null 时间", followUpAt: null },
      rawThread(),
    ], NOW);
    assert.equal(list.length, 1);
    assert.equal(list[0].text, "明天下午有汇报");
  });

  it("status/source 白名单：非法回落 open/user，合法值保留", () => {
    const list = th.normalizeThreads([
      rawThread({ id: "a", status: "bogus", source: "bogus" }),
      rawThread({ id: "b", text: "完成项", status: "completed", source: "proposal", closedAt: NOW - 10 }),
      rawThread({ id: "c", text: "忽略项", status: "dismissed", source: "manual" }),
      rawThread({ id: "d", text: "过期项", status: "expired", source: "user" }),
    ], NOW);
    assert.deepEqual(list.map((x) => x.status), ["open", "completed", "dismissed", "expired"]);
    assert.deepEqual(list.map((x) => x.source), ["user", "proposal", "manual", "user"]);
    assert.equal(list[0].closedAt, 0);
    assert.equal(list[1].closedAt, NOW - 10);
  });

  it("text 清洗到 ≤80；字符串 followUpAt 可解析；时间字段补齐/保留", () => {
    const iso = new Date(F).toISOString();
    const list = th.normalizeThreads([
      { text: "  今天   写   报告  ", followUpAt: iso },
      {
        id: "x".repeat(60), text: "长".repeat(120), followUpAt: String(F + 1),
        createdAt: NOW - 5, updatedAt: NOW - 2, lastFollowUpAt: NOW - 1, closedAt: NOW,
      },
    ], NOW);
    assert.equal(list[0].text, "今天 写 报告");
    assert.equal(list[0].followUpAt, Date.parse(iso));
    assert.equal(list[0].createdAt, NOW);
    assert.equal(list[0].updatedAt, NOW);
    assert.equal(list[0].lastFollowUpAt, 0);
    assert.equal(list[0].closedAt, 0);
    assert.ok(list[0].id.startsWith(`t${NOW.toString(36)}`), list[0].id);
    assert.ok(list[0].id.length <= 32);
    assert.equal(list[1].text.length, 80);
    assert.equal(list[1].id.length, 32);
    assert.equal(list[1].followUpAt, F + 1);
    assert.equal(list[1].lastFollowUpAt, NOW - 1);
    assert.equal(list[1].closedAt, NOW);
    assert.equal(list[1].updatedAt, NOW - 2);
  });

  it("id 缺省生成 t+base36(now)+序号；唯一且 ≤32；已有 id 保留", () => {
    const list = th.normalizeThreads([
      { text: "甲", followUpAt: F },
      { text: "乙", followUpAt: F + 1 },
      { id: `t${NOW.toString(36)}0`, text: "丙", followUpAt: F + 2 },
      { id: "keep-me", text: "丁", followUpAt: F + 3 },
    ], NOW);
    assert.equal(new Set(list.map((x) => x.id)).size, 4);
    assert.ok(list.every((x) => x.id.length <= 32));
    assert.equal(list[3].id, "keep-me");
    assert.ok(list[0].id.startsWith(`t${NOW.toString(36)}`));
  });

  it("同 text.toLowerCase()+followUpAt 的 open 项去重；不同时间/终态不去重", () => {
    const list = th.normalizeThreads([
      rawThread({ id: "a", text: "Hello World" }),
      rawThread({ id: "b", text: "  hello   WORLD " }),
      rawThread({ id: "c", text: "hello world", followUpAt: F + HOUR }),
      rawThread({ id: "d", text: "HELLO WORLD", status: "completed", closedAt: NOW }),
    ], NOW);
    assert.deepEqual(list.map((x) => x.id), ["a", "c", "d"]);
  });

  it("超 20 条：先丢最旧终态（即使它比所有 open 都新）", () => {
    const many = [];
    for (let i = 0; i < 20; i += 1) {
      many.push(rawThread({ id: `o${i}`, text: `事项 ${i}`, followUpAt: F + i, createdAt: NOW - 1000 + i }));
    }
    many.push(rawThread({
      id: "term", text: "终态", status: "completed", followUpAt: F + 100,
      createdAt: NOW + 5000, closedAt: NOW + 5000,
    }));
    const list = th.normalizeThreads(many, NOW);
    assert.equal(list.length, 20);
    assert.ok(!list.some((x) => x.id === "term"), "应淘汰终态而不是最旧 open");
    assert.equal(list.filter((x) => x.status === "open").length, 20);
  });

  it("多个终态时丢最旧终态；全是 open 时丢最旧 open", () => {
    const many = [];
    for (let i = 0; i < 19; i += 1) {
      many.push(rawThread({ id: `p${i}`, text: `并行 ${i}`, followUpAt: F + i, createdAt: NOW - 1000 + i }));
    }
    many.push(rawThread({ id: "old-term", text: "旧终态", status: "completed", createdAt: NOW - 5000, followUpAt: F + 50, closedAt: NOW - 4000 }));
    many.push(rawThread({ id: "new-term", text: "新终态", status: "dismissed", createdAt: NOW - 3000, followUpAt: F + 60, closedAt: NOW - 2000 }));
    const r = th.normalizeThreads(many, NOW);
    assert.equal(r.length, 20);
    assert.ok(!r.some((x) => x.id === "old-term"));
    assert.ok(r.some((x) => x.id === "new-term"));

    const opens = [];
    for (let i = 0; i < 25; i += 1) {
      opens.push(rawThread({ id: `q${i}`, text: `全开 ${i}`, followUpAt: F + i, createdAt: NOW - 1000 + i }));
    }
    const r2 = th.normalizeThreads(opens, NOW);
    assert.equal(r2.length, 20);
    for (let i = 0; i < 5; i += 1) assert.ok(!r2.some((x) => x.id === `q${i}`), `最旧 open q${i} 应淘汰`);
    for (let i = 5; i < 25; i += 1) assert.ok(r2.some((x) => x.id === `q${i}`));
  });

  it("保留合法的 lastFollowUpAt / closedAt（normalize 不洗掉已跟进标记）", () => {
    assert.equal(th.normalizeThreads([rawThread({ lastFollowUpAt: NOW - 100 })], NOW)[0].lastFollowUpAt, NOW - 100);
    assert.equal(th.normalizeThreads([rawThread({ lastFollowUpAt: "oops" })], NOW)[0].lastFollowUpAt, 0);
    assert.equal(th.normalizeThreads([rawThread({ closedAt: NOW - 50 })], NOW)[0].closedAt, NOW - 50);
    assert.equal(th.normalizeThreads([rawThread({ closedAt: -1 })], NOW)[0].closedAt, 0);
  });

  it("normalize 幂等：再 normalize 结果完全一致", () => {
    const raw = [
      rawThread({ id: "a" }),
      { text: "新事项", followUpAt: F + 100 },
      rawThread({ id: "c", text: "完成", status: "completed", closedAt: NOW }),
    ];
    const once = th.normalizeThreads(raw, NOW);
    assert.deepEqual(th.normalizeThreads(once, NOW), once);
  });
});

describe("threads：addThread", () => {
  it("成功新增：形状完整、text 清洗/截断、id 唯一", () => {
    const mem = emptyMem();
    const r = th.addThread(mem, { text: "  明天  汇报  ", followUpAt: F }, NOW);
    assert.equal(r.ok, true);
    assert.equal(r.duplicate, undefined);
    assert.deepEqual(r.thread, {
      id: r.thread.id,
      text: "明天 汇报",
      status: "open",
      source: "user",
      createdAt: NOW,
      updatedAt: NOW,
      followUpAt: F,
      lastFollowUpAt: 0,
      closedAt: 0,
    });
    assert.match(r.thread.id, /^t[0-9a-z]+$/);
    assert.ok(r.thread.id.startsWith(`t${NOW.toString(36)}`));
    assert.ok(r.thread.id.length <= 32);
    assert.equal(mem.threads[0], r.thread);
    const r2 = th.addThread(mem, { text: "另一件", followUpAt: F + 1 }, NOW);
    assert.equal(r2.ok, true);
    assert.notEqual(r2.thread.id, r.thread.id);
    const long = th.addThread(emptyMem(), { text: "长".repeat(120), followUpAt: F }, NOW);
    assert.equal(long.thread.text.length, 80);
    // 空 mem（无 threads 数组）也能初始化并写入
    const bare = {};
    assert.equal(th.addThread(bare, { text: "空 mem", followUpAt: F }, NOW).ok, true);
    assert.equal(bare.threads.length, 1);
  });

  it("source 白名单（缺省 user）；at 缺省 now，给了就作 createdAt/updatedAt", () => {
    for (const source of ["user", "manual", "proposal"]) {
      const r = th.addThread(emptyMem(), { text: `来源 ${source}`, followUpAt: F, source }, NOW);
      assert.equal(r.thread.source, source);
    }
    assert.equal(th.addThread(emptyMem(), { text: "坏来源", followUpAt: F, source: "model" }, NOW).thread.source, "user");
    const seeded = th.addThread(emptyMem(), { text: "带 at", followUpAt: F, at: NOW - 60000 }, NOW);
    assert.equal(seeded.thread.createdAt, NOW - 60000);
    assert.equal(seeded.thread.updatedAt, NOW - 60000);
    assert.equal(seeded.thread.followUpAt, F);
  });

  it("E_EMPTY：空文本 / 缺失文本；E_THREAD_TEXT：非字符串文本", () => {
    for (const input of [null, undefined, {}, { text: "" }, { text: "   " }, { text: null }]) {
      const mem = emptyMem();
      const r = th.addThread(mem, input, NOW);
      assert.equal(r.ok, false);
      assert.equal(r.error, "E_EMPTY");
      assert.equal(mem.threads.length, 0);
    }
    for (const text of [123, {}, [], true, false]) {
      const r = th.addThread(emptyMem(), { text, followUpAt: F }, NOW);
      assert.equal(r.ok, false, String(text));
      assert.equal(r.error, "E_THREAD_TEXT");
    }
  });

  it("E_THREAD_TIME：无效时间与 -5min / +365d 边界（端点允许）", () => {
    for (const followUpAt of [undefined, null, "", "not-a-date", 0, -1, NaN, Infinity, true]) {
      const r = th.addThread(emptyMem(), { text: "边界", followUpAt }, NOW);
      assert.equal(r.ok, false, String(followUpAt));
      assert.equal(r.error, "E_THREAD_TIME");
    }
    const pastEdge = th.addThread(emptyMem(), { text: "最早", followUpAt: NOW - th.MIN_FOLLOW_UP_PAST_MS }, NOW);
    assert.equal(pastEdge.ok, true, "now-5min 端点允许");
    const pastOut = th.addThread(emptyMem(), { text: "太早", followUpAt: NOW - th.MIN_FOLLOW_UP_PAST_MS - 1 }, NOW);
    assert.equal(pastOut.error, "E_THREAD_TIME");
    const futureEdge = th.addThread(emptyMem(), { text: "最晚", followUpAt: NOW + th.MAX_FOLLOW_UP_AHEAD_MS }, NOW);
    assert.equal(futureEdge.ok, true, "now+365d 端点允许");
    const futureOut = th.addThread(emptyMem(), { text: "太晚", followUpAt: NOW + th.MAX_FOLLOW_UP_AHEAD_MS + 1 }, NOW);
    assert.equal(futureOut.error, "E_THREAD_TIME");
    const isoOk = th.addThread(emptyMem(), { text: "ISO 时间", followUpAt: new Date(F).toISOString() }, NOW);
    assert.equal(isoOk.ok, true);
    assert.equal(isoOk.thread.followUpAt, F);
    assert.equal(emptyMem().threads.length, 0);
  });

  it("重复：同 text 大小写不敏感 + 同 followUpAt 的 open 返回已有 thread + duplicate:true", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "明天汇报", followUpAt: F }, NOW);
    const b = th.addThread(mem, { text: "  明天汇报  ", followUpAt: F }, NOW + 5000);
    assert.equal(b.ok, true);
    assert.equal(b.duplicate, true);
    assert.equal(b.thread, a.thread);
    assert.equal(mem.threads.length, 1);
    const c = th.addThread(mem, { text: "明天汇报", followUpAt: F + 1 }, NOW);
    assert.equal(c.ok, true);
    assert.equal(c.duplicate, undefined);
    assert.equal(mem.threads.length, 2);
    th.addThread(mem, { text: "Write Report", followUpAt: F }, NOW);
    const d = th.addThread(mem, { text: "write report", followUpAt: F }, NOW);
    assert.equal(d.duplicate, true);
  });

  it("去重只看 open；close 之后同键可重新建立", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "同一件事", followUpAt: F }, NOW).thread;
    th.closeThread(mem, a.id, "completed", NOW + 10);
    const b = th.addThread(mem, { text: "同一件事", followUpAt: F }, NOW + 20);
    assert.equal(b.ok, true);
    assert.equal(b.duplicate, undefined);
    assert.equal(mem.threads.length, 2);
  });

  it("20 条 open 满额 → E_THREAD_LIMIT；重复项仍优先返回 duplicate", () => {
    const mem = emptyMem();
    for (let i = 0; i < 20; i += 1) {
      assert.equal(th.addThread(mem, { text: `事项 ${i}`, followUpAt: F + i }, NOW).ok, true);
    }
    const full = th.addThread(mem, { text: "第 21 条", followUpAt: F + 100 }, NOW);
    assert.deepEqual(full, { ok: false, error: "E_THREAD_LIMIT" });
    assert.equal(mem.threads.length, 20);
    const dup = th.addThread(mem, { text: "事项 0", followUpAt: F }, NOW);
    assert.equal(dup.ok, true);
    assert.equal(dup.duplicate, true);
  });

  it("满额先淘汰最旧终态（不丢 open），并列时按 createdAt", () => {
    const mem = emptyMem();
    const openIds = [];
    for (let i = 0; i < 18; i += 1) {
      const r = th.addThread(mem, { text: `挂起 ${i}`, followUpAt: F + i, at: NOW - 100000 + i }, NOW);
      openIds.push(r.thread.id);
    }
    const t1 = th.addThread(mem, { text: "旧终态", followUpAt: F + 50, at: NOW - 5000 }, NOW).thread;
    th.closeThread(mem, t1.id, "completed", NOW - 4000);
    const t2 = th.addThread(mem, { text: "新终态", followUpAt: F + 51, at: NOW - 3000 }, NOW).thread;
    th.closeThread(mem, t2.id, "dismissed", NOW - 2000);
    assert.equal(mem.threads.length, 20);
    const added = th.addThread(mem, { text: "新事项", followUpAt: F + 100, at: NOW - 1000 }, NOW);
    assert.equal(added.ok, true);
    assert.equal(mem.threads.length, 20);
    assert.ok(!mem.threads.some((x) => x.id === t1.id), "最旧终态先走");
    assert.ok(mem.threads.some((x) => x.id === t2.id), "较新的终态还在");
    for (const id of openIds) assert.ok(mem.threads.some((x) => x.id === id), "open 全部保留");
  });

  it("满额且终态比所有 open 都新时，仍先淘汰终态", () => {
    const mem = emptyMem();
    for (let i = 0; i < 19; i += 1) {
      th.addThread(mem, { text: `老 open ${i}`, followUpAt: F + i, at: NOW - 100000 + i }, NOW);
    }
    const term = th.addThread(mem, { text: "最新终态", followUpAt: F, at: NOW }, NOW).thread;
    th.closeThread(mem, term.id, "completed", NOW);
    const r = th.addThread(mem, { text: "再加一条", followUpAt: F + 200 }, NOW);
    assert.equal(r.ok, true);
    assert.ok(!mem.threads.some((x) => x.id === term.id));
    assert.equal(mem.threads.length, 20);
  });
});

describe("threads：updateThread", () => {
  it("改 text 不动跟进标记；改 followUpAt 把 lastFollowUpAt 归零", () => {
    const mem = emptyMem();
    const t0 = th.addThread(mem, { text: "原事项", followUpAt: F }, NOW).thread;
    th.markFollowedUp(mem, t0.id, NOW + 1000);
    const r1 = th.updateThread(mem, t0.id, { text: "  改过的事项  " }, NOW + 2000);
    assert.equal(r1.ok, true);
    assert.equal(r1.thread, t0);
    assert.equal(t0.text, "改过的事项");
    assert.equal(t0.lastFollowUpAt, NOW + 1000, "只改 text 不动跟进标记");
    assert.equal(t0.updatedAt, NOW + 2000);
    const r2 = th.updateThread(mem, t0.id, { followUpAt: F + HOUR }, NOW + 3000);
    assert.equal(r2.ok, true);
    assert.equal(t0.followUpAt, F + HOUR);
    assert.equal(t0.lastFollowUpAt, 0, "改时间后应重新获得一次首卡");
    assert.equal(t0.updatedAt, NOW + 3000);
  });

  it("followUpAt 未变化时不归零 lastFollowUpAt", () => {
    const mem = emptyMem();
    const t0 = th.addThread(mem, { text: "事项", followUpAt: F }, NOW).thread;
    th.markFollowedUp(mem, t0.id, NOW + 1000);
    th.updateThread(mem, t0.id, { text: "改名", followUpAt: F }, NOW + 2000);
    assert.equal(t0.lastFollowUpAt, NOW + 1000);
    assert.equal(t0.text, "改名");
  });

  it("找不到 id / 坏 text / 坏时间都报错且不改状态", () => {
    const mem = emptyMem();
    assert.deepEqual(th.updateThread(mem, "nope", { text: "x" }, NOW), { ok: false, error: "E_THREAD_NOT_FOUND" });
    const t0 = th.addThread(mem, { text: "原样", followUpAt: F }, NOW).thread;
    assert.equal(th.updateThread(mem, t0.id, { text: "  " }, NOW + 1000).error, "E_EMPTY");
    assert.equal(th.updateThread(mem, t0.id, { text: 123 }, NOW + 1000).error, "E_THREAD_TEXT");
    assert.equal(th.updateThread(mem, t0.id, { followUpAt: "nope" }, NOW + 1000).error, "E_THREAD_TIME");
    assert.equal(th.updateThread(mem, t0.id, { followUpAt: NOW + 1000 - th.MIN_FOLLOW_UP_PAST_MS - 1 }, NOW + 1000).error, "E_THREAD_TIME");
    assert.equal(th.updateThread(mem, t0.id, { followUpAt: NOW + 1000 + th.MAX_FOLLOW_UP_AHEAD_MS + 1 }, NOW + 1000).error, "E_THREAD_TIME");
    assert.equal(t0.text, "原样");
    assert.equal(t0.followUpAt, F);
    assert.equal(t0.updatedAt, NOW);
  });

  it("可同时改 text+followUpAt；不能借 patch 改 status/source；下边界时间可用", () => {
    const mem = emptyMem();
    const t0 = th.addThread(mem, { text: "事项", followUpAt: F }, NOW).thread;
    const r = th.updateThread(mem, t0.id, {
      text: "新文本", followUpAt: NOW + 5000 - th.MIN_FOLLOW_UP_PAST_MS, status: "completed", source: "proposal",
    }, NOW + 5000);
    assert.equal(r.ok, true);
    assert.equal(t0.text, "新文本");
    assert.equal(t0.followUpAt, NOW + 5000 - th.MIN_FOLLOW_UP_PAST_MS);
    assert.equal(t0.status, "open");
    assert.equal(t0.source, "user");
  });
});

describe("threads：closeThread / reopenThread / removeThread", () => {
  it("closeThread：completed/dismissed 写 closedAt；同态重复幂等 ok", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "甲", followUpAt: F }, NOW).thread;
    const r = th.closeThread(mem, a.id, "completed", NOW + 1000);
    assert.equal(r.ok, true);
    assert.equal(r.thread, a);
    assert.equal(a.status, "completed");
    assert.equal(a.closedAt, NOW + 1000);
    assert.equal(a.updatedAt, NOW + 1000);
    const r2 = th.closeThread(mem, a.id, "completed", NOW + 9999);
    assert.equal(r2.ok, true);
    assert.equal(a.closedAt, NOW + 1000, "同态幂等：不改 closedAt");
    assert.equal(a.updatedAt, NOW + 1000);
    const b = th.addThread(mem, { text: "乙", followUpAt: F }, NOW).thread;
    const r3 = th.closeThread(mem, b.id, "dismissed", NOW + 2000);
    assert.equal(r3.ok, true);
    assert.equal(b.status, "dismissed");
    assert.equal(b.closedAt, NOW + 2000);
  });

  it("closeThread：非法状态与不存在的 id", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "甲", followUpAt: F }, NOW).thread;
    for (const status of ["open", "expired", "done", "", undefined]) {
      const r = th.closeThread(mem, a.id, status, NOW + 1000);
      assert.equal(r.ok, false, String(status));
      assert.equal(r.error, "E_THREAD_STATUS");
    }
    assert.equal(a.status, "open");
    assert.equal(a.closedAt, 0);
    assert.deepEqual(th.closeThread(mem, "nope", "completed", NOW), { ok: false, error: "E_THREAD_NOT_FOUND" });
  });

  it("reopenThread：回到 open、closedAt=0、lastFollowUpAt=0、updatedAt=now", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "甲", followUpAt: F }, NOW).thread;
    th.markFollowedUp(mem, a.id, NOW + 1000);
    th.closeThread(mem, a.id, "completed", NOW + 2000);
    const r = th.reopenThread(mem, a.id, NOW + 3000);
    assert.equal(r.ok, true);
    assert.equal(r.thread, a);
    assert.equal(a.status, "open");
    assert.equal(a.closedAt, 0);
    assert.equal(a.lastFollowUpAt, 0);
    assert.equal(a.updatedAt, NOW + 3000);
    assert.equal(a.followUpAt, F, "重开不改时间");
    assert.deepEqual(th.reopenThread(mem, "nope", NOW), { ok: false, error: "E_THREAD_NOT_FOUND" });
  });

  it("reopenThread 也适用于 expired（重新获得首卡）", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "甲", followUpAt: F }, NOW).thread;
    th.expireThreads(mem, F + th.FOLLOW_UP_GRACE_MS + 1);
    assert.equal(a.status, "expired");
    const r = th.reopenThread(mem, a.id, F + th.FOLLOW_UP_GRACE_MS + 2);
    assert.equal(r.ok, true);
    assert.equal(a.status, "open");
    assert.equal(a.lastFollowUpAt, 0);
    assert.equal(a.closedAt, 0);
  });

  it("removeThread 返回 boolean，二次删除 false，不影响其它项与 attention", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "甲", followUpAt: F }, NOW).thread;
    const b = th.addThread(mem, { text: "乙", followUpAt: F + 1 }, NOW).thread;
    th.setQuiet(mem, F, NOW);
    assert.equal(th.removeThread(mem, a.id), true);
    assert.equal(mem.threads.length, 1);
    assert.equal(mem.threads[0], b);
    assert.equal(th.removeThread(mem, a.id), false);
    assert.equal(th.removeThread(mem, "nope"), false);
    assert.equal(mem.attention.quietUntil, F);
    assert.equal(th.threadById(mem, b.id), b);
    assert.equal(th.threadById(mem, a.id), null);
    assert.equal(th.threadById(null, "x"), null);
  });
});

describe("threads：markFollowedUp / expireThreads / dueThreads", () => {
  it("markFollowedUp 写 lastFollowUpAt 与 updatedAt；找不到 id 报错", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "甲", followUpAt: F }, NOW).thread;
    const r = th.markFollowedUp(mem, a.id, NOW + 1234);
    assert.equal(r.ok, true);
    assert.equal(r.thread, a);
    assert.equal(a.lastFollowUpAt, NOW + 1234);
    assert.equal(a.updatedAt, NOW + 1234);
    assert.equal(a.status, "open");
    assert.deepEqual(th.markFollowedUp(mem, "nope", NOW), { ok: false, error: "E_THREAD_NOT_FOUND" });
  });

  it("expireThreads 只过期未跟进的 open；宽限从 followUpAt 起算，恰 24h 不过期", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "未跟进", followUpAt: F }, NOW).thread;
    let r = th.expireThreads(mem, F + th.FOLLOW_UP_GRACE_MS);
    assert.deepEqual(r.expired, []);
    assert.equal(a.status, "open");
    r = th.expireThreads(mem, F + th.FOLLOW_UP_GRACE_MS + 1);
    assert.deepEqual(r.expired, [a.id]);
    assert.equal(a.status, "expired");
    assert.equal(a.closedAt, F + th.FOLLOW_UP_GRACE_MS + 1);
    assert.equal(a.updatedAt, F + th.FOLLOW_UP_GRACE_MS + 1);
    assert.deepEqual(th.expireThreads(mem, F + 10 * th.FOLLOW_UP_GRACE_MS).expired, [], "已过期不重复上报");
  });

  it("已跟进的 open 不因超宽限而过期；终态不受影响", () => {
    const mem = emptyMem();
    const followed = th.addThread(mem, { text: "已跟进", followUpAt: F }, NOW).thread;
    const done = th.addThread(mem, { text: "已完成", followUpAt: F }, NOW).thread;
    const untouched = th.addThread(mem, { text: "未跟进", followUpAt: F }, NOW).thread;
    th.markFollowedUp(mem, followed.id, F + 1000);
    th.closeThread(mem, done.id, "completed", F + 1000);
    const expireAt = F + th.FOLLOW_UP_GRACE_MS + 1;
    const r = th.expireThreads(mem, expireAt);
    assert.deepEqual(r.expired, [untouched.id]);
    assert.equal(followed.status, "open");
    assert.equal(followed.lastFollowUpAt, F + 1000);
    assert.equal(done.status, "completed");
    assert.equal(done.closedAt, F + 1000);
  });

  it("到期前（还没到 followUpAt）不提前过期", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "未来", followUpAt: F }, NOW).thread;
    assert.deepEqual(th.expireThreads(mem, F - 1).expired, []);
    assert.equal(a.status, "open");
  });

  it("dueThreads 过滤：只到期、未跟进、仍在宽限内的 open；按 followUpAt→createdAt 排序", () => {
    const list = [
      mkThread({ id: "future", followUpAt: NOW + 1 }),
      mkThread({ id: "due-now", followUpAt: NOW, createdAt: NOW - 10 }),
      mkThread({ id: "due-2h", followUpAt: NOW - 2 * HOUR, createdAt: NOW - 10 }),
      mkThread({ id: "edge-grace", followUpAt: NOW - th.FOLLOW_UP_GRACE_MS, createdAt: NOW - 10 }),
      mkThread({ id: "too-old", followUpAt: NOW - th.FOLLOW_UP_GRACE_MS - 1, createdAt: NOW - 10 }),
      mkThread({ id: "followed", followUpAt: NOW - 1000, lastFollowUpAt: NOW - 100 }),
      mkThread({ id: "completed", status: "completed", followUpAt: NOW - 1000 }),
      mkThread({ id: "dismissed", status: "dismissed", followUpAt: NOW - 1000 }),
      mkThread({ id: "expired", status: "expired", followUpAt: NOW - 1000 }),
    ];
    const due = th.dueThreads({ threads: list }, NOW);
    assert.deepEqual(due.map((x) => x.id), ["edge-grace", "due-2h", "due-now"]);
  });

  it("dueThreads：followUpAt 并列时按 createdAt 升序；不修改原数组/对象", () => {
    const list = [
      mkThread({ id: "b", followUpAt: NOW - 1000, createdAt: NOW - 50 }),
      mkThread({ id: "a", followUpAt: NOW - 1000, createdAt: NOW - 100 }),
      mkThread({ id: "c", followUpAt: NOW - 2000, createdAt: NOW - 1 }),
    ];
    const before = list.map((x) => ({ ...x }));
    const due = th.dueThreads({ threads: list }, NOW);
    assert.deepEqual(due.map((x) => x.id), ["c", "a", "b"]);
    assert.deepEqual(list.map((x) => ({ ...x })), before);
    assert.deepEqual(th.dueThreads({ threads: [] }, NOW), []);
    assert.deepEqual(th.dueThreads(null, NOW), []);
  });

  it("dueThreads 与 expireThreads 边界互补：恰 24h 仍 due、+1ms 只过期不 due", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "边界", followUpAt: F }, NOW).thread;
    assert.equal(th.dueThreads(mem, F + th.FOLLOW_UP_GRACE_MS).some((x) => x.id === a.id), true);
    assert.equal(th.dueThreads(mem, F + th.FOLLOW_UP_GRACE_MS + 1).some((x) => x.id === a.id), false);
  });
});

describe("threads：跟进卡片", () => {
  const thread = { id: "t-abc", text: "明天下午有汇报", followUpAt: F };

  it("threadCardKey / threadCardId 对同一 (id, followUpAt) 稳定，换任一字段就变", () => {
    assert.equal(th.threadCardKey(thread), `thread:t-abc:${F}`);
    const id1 = th.threadCardId(thread);
    const id2 = th.threadCardId({ id: "t-abc", followUpAt: F });
    assert.equal(id1, id2);
    assert.match(id1, /^thread-followup-[0-9a-z]+$/);
    assert.equal(th.threadCardId({ id: "t2", followUpAt: 42 }), "thread-followup-4ivsbv"); // djb2(base36) 固定值
    assert.notEqual(th.threadCardId({ ...thread, followUpAt: F + 1 }), id1);
    assert.notEqual(th.threadCardId({ ...thread, id: "t-def" }), id1);
    assert.equal(th.threadCardKey(thread), th.threadCardKey({ ...thread }));
  });

  it("makeThreadCard 形状与契约一致，id/key/fp 一致", () => {
    const card = th.makeThreadCard(thread, { now: NOW, scene: "work" });
    assert.deepEqual(card, {
      id: th.threadCardId(thread),
      key: `thread:t-abc:${F}`,
      fp: `thread:t-abc:${F}`,
      kind: "notification",
      source: "companion",
      title: "想问问后续",
      body: "之前你提到「明天下午有汇报」。后来怎么样？",
      priority: "normal",
      rank: 1,
      scene: "work",
      actions: ["done", "snooze", "dismiss"],
      receivedAt: NOW,
      status: "pending",
      wakeAt: 0,
      snoozeCount: 0,
      history: [],
      pet: "greet",
      threadId: "t-abc",
      threadFollowUpAt: F,
    });
    assert.equal(card.fp, card.key);
    assert.equal(card.id, th.threadCardId(thread));
  });

  it("makeThreadCard 默认 scene=home、now；同 (id, followUpAt) 重复生成完全一致", () => {
    const c1 = th.makeThreadCard(thread, { now: NOW });
    assert.equal(c1.scene, "home");
    const c2 = th.makeThreadCard({ ...thread }, { now: NOW });
    assert.deepEqual(c1, c2);
    const c3 = th.makeThreadCard(thread);
    assert.equal(c3.scene, "home");
    assert.ok(Math.abs(c3.receivedAt - Date.now()) < 5000);
    assert.equal(c3.id, c1.id);
    assert.equal(c3.key, c1.key);
  });
});

describe("threads：noteFollowUpShown", () => {
  it("首卡：写 lastFollowUpAt/day/count=1，保留 quietUntil，不改入参", () => {
    const base = { quietUntil: 999, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 };
    const one = th.noteFollowUpShown(base, NOW);
    assert.deepEqual(one, { quietUntil: 999, lastFollowUpAt: NOW, followUpDay: "2026-12-20", followUpCount: 1 });
    assert.deepEqual(base, { quietUntil: 999, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 });
    assert.notEqual(one, base);
  });

  it("同日累加，跨日重置为 1", () => {
    let a = th.noteFollowUpShown(th.emptyAttention(), NOW);
    a = th.noteFollowUpShown(a, NOW + 1000);
    assert.equal(a.followUpCount, 2);
    assert.equal(a.followUpDay, "2026-12-20");
    assert.equal(a.lastFollowUpAt, NOW + 1000);
    const nextDay = at(2026, 12, 21, 10, 0);
    a = th.noteFollowUpShown(a, nextDay);
    assert.deepEqual(a, { quietUntil: 0, lastFollowUpAt: nextDay, followUpDay: "2026-12-21", followUpCount: 1 });
    a = th.noteFollowUpShown(a, nextDay + 1000);
    assert.equal(a.followUpCount, 2);
  });

  it("count 封顶 99；坏 attention 输入从 1 开始", () => {
    assert.equal(th.noteFollowUpShown({ quietUntil: 0, lastFollowUpAt: 0, followUpDay: th.dayKey(NOW), followUpCount: 99 }, NOW).followUpCount, 99);
    const fresh = th.noteFollowUpShown(null, NOW);
    assert.deepEqual(fresh, { quietUntil: 0, lastFollowUpAt: NOW, followUpDay: "2026-12-20", followUpCount: 1 });
  });
});

describe("threads：setQuiet / clearQuiet", () => {
  it("until 缺省：默认 now+2h；写入 mem.attention 并返回同一对象", () => {
    const mem = emptyMem();
    const r = th.setQuiet(mem, undefined, NOW);
    assert.equal(r.ok, true);
    assert.equal(r.attention, mem.attention);
    assert.equal(mem.attention.quietUntil, NOW + th.DEFAULT_QUIET_MS);
    assert.deepEqual(mem.attention, { quietUntil: NOW + th.DEFAULT_QUIET_MS, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 });
  });

  it("非法 / 已过 / 等于 now 的 until 一律回落 now+2h", () => {
    for (const until of [null, "", "not-a-time", 0, -1, NaN, Infinity, NOW, NOW - 1]) {
      const mem = emptyMem();
      mem.attention.quietUntil = 123;
      const r = th.setQuiet(mem, until, NOW);
      assert.equal(r.attention.quietUntil, NOW + th.DEFAULT_QUIET_MS, String(until));
      assert.equal(mem.attention.quietUntil, NOW + th.DEFAULT_QUIET_MS);
    }
  });

  it("合法未来时间按 min(until, now+7d) 夹取（含 ISO 字符串）", () => {
    assert.equal(th.setQuiet(emptyMem(), NOW + HOUR, NOW).attention.quietUntil, NOW + HOUR);
    assert.equal(th.setQuiet(emptyMem(), NOW + th.MAX_QUIET_MS, NOW).attention.quietUntil, NOW + th.MAX_QUIET_MS);
    assert.equal(th.setQuiet(emptyMem(), NOW + th.MAX_QUIET_MS + 1, NOW).attention.quietUntil, NOW + th.MAX_QUIET_MS);
    assert.equal(th.setQuiet(emptyMem(), NOW + 30 * DAY, NOW).attention.quietUntil, NOW + th.MAX_QUIET_MS);
    const iso = new Date(NOW + 2 * HOUR).toISOString();
    assert.equal(th.setQuiet(emptyMem(), iso, NOW).attention.quietUntil, NOW + 2 * HOUR);
  });

  it("保留其它 attention 字段；缺 attention 的 mem 也能设置", () => {
    const mem = { threads: [] };
    const r = th.setQuiet(mem, NOW + HOUR, NOW);
    assert.equal(r.ok, true);
    assert.equal(mem.attention.quietUntil, NOW + HOUR);
    mem.attention.lastFollowUpAt = NOW - 5;
    mem.attention.followUpDay = "2026-12-20";
    mem.attention.followUpCount = 2;
    th.setQuiet(mem, NOW + 2 * HOUR, NOW);
    assert.deepEqual(mem.attention, {
      quietUntil: NOW + 2 * HOUR, lastFollowUpAt: NOW - 5, followUpDay: "2026-12-20", followUpCount: 2,
    });
  });

  it("clearQuiet 把 quietUntil 归零、保留其它字段，返回 {ok:true, attention}", () => {
    const mem = {
      threads: [],
      attention: { quietUntil: NOW + HOUR, lastFollowUpAt: NOW - 5, followUpDay: "2026-12-20", followUpCount: 2 },
    };
    const r = th.clearQuiet(mem);
    assert.equal(r.ok, true);
    assert.equal(mem.attention.quietUntil, 0);
    assert.equal(r.attention, mem.attention);
    assert.deepEqual(mem.attention, { quietUntil: 0, lastFollowUpAt: NOW - 5, followUpDay: "2026-12-20", followUpCount: 2 });
    const bare = { threads: [] };
    const r2 = th.clearQuiet(bare);
    assert.equal(r2.ok, true);
    assert.deepEqual(bare.attention, th.emptyAttention());
  });
});

describe("threads：状态机闭环", () => {
  it("add → due → 展示(markFollowedUp+noteFollowUpShown) → 不再 due → close → reopen 重新给一次首卡", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "明天下午的汇报", followUpAt: F }, NOW).thread;
    assert.deepEqual(th.dueThreads(mem, F).map((x) => x.id), [a.id]);
    const shown = th.markFollowedUp(mem, a.id, F);
    mem.attention = th.noteFollowUpShown(mem.attention, F);
    assert.equal(shown.thread.lastFollowUpAt, F);
    assert.equal(mem.attention.followUpCount, 1);
    assert.deepEqual(th.dueThreads(mem, F + 1), []);
    assert.deepEqual(th.expireThreads(mem, F + th.FOLLOW_UP_GRACE_MS + 1).expired, []);
    assert.equal(a.status, "open");
    th.closeThread(mem, a.id, "completed", F + 1000);
    assert.deepEqual(th.dueThreads(mem, F + 2000), []);
    th.reopenThread(mem, a.id, F + 2000);
    assert.deepEqual(th.dueThreads(mem, F + 2000).map((x) => x.id), [a.id]);
  });

  it("JSON 序列化回读 → normalize：字段保留（含 lastFollowUpAt），卡片稳定", () => {
    const mem = emptyMem();
    const a = th.addThread(mem, { text: "跨重启", followUpAt: F }, NOW).thread;
    th.markFollowedUp(mem, a.id, NOW + 1000);
    const raw = JSON.parse(JSON.stringify({ threads: mem.threads, attention: mem.attention }));
    const back = th.normalizeThreads(raw.threads, NOW + 5000);
    assert.deepEqual(back, mem.threads);
    assert.equal(back[0].lastFollowUpAt, NOW + 1000);
    assert.equal(th.threadCardId(back[0]), th.threadCardId(a));
    assert.deepEqual(th.makeThreadCard(back[0], { now: F }), th.makeThreadCard(a, { now: F }));
  });
});
