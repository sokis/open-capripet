"use strict";
// 回忆模块单测：词面召回、时间衰减、时间线索兜底、限额、长度上限、无副作用与删除立即生效。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const recall = require("../../src/companion/recall.js");
const mem = require("../../src/companion/memory.js");

const DAY = 24 * 3600 * 1000;
const HOUR = 3600 * 1000;
// 用本地时间构造，测试不依赖运行机器时区。
const at = (y, m, d, h = 9, min = 0) => new Date(y, m - 1, d, h, min, 0, 0).getTime();
const NOW = at(2026, 12, 18, 10, 0);

function fact(id, text, opts = {}) {
  return {
    id,
    text,
    kind: opts.kind || "fact",
    source: opts.source || "chat",
    at: opts.at == null ? NOW - DAY : opts.at,
    verifiedAt: opts.verifiedAt || 0,
  };
}

function agreement(id, text, atMs = NOW - DAY, scope = "general") {
  return { id, text, scope, at: atMs };
}

/** 模拟 memory.statePublic() 的形状（含 profile/proposals/digest 等无关字段）。 */
function state(over = {}) {
  return {
    profile: { name: "隐藏的称呼" },
    facts: [],
    agreements: [],
    recent: [],
    proposals: [],
    digest: "",
    ...over,
  };
}

function job(id, status, atMs, text, extra = {}) {
  return {
    id, routineName: "晨间简报", source: "schedule", status,
    finishedAt: atMs, createdAt: atMs - 1000, text, error: "", ...extra,
  };
}

function worklog(tool, label, atMs, extra = {}) {
  return { at: atMs, day: "2026-12-17", tool, label, ok: true, decision: "allowed", ...extra };
}

function emptyMeta() {
  return { facts: [], agreements: [], topics: [], threads: [], jobs: [], worklog: [] };
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

describe("回忆：tokenize / hasTimeCue / scoreText", () => {
  it("tokenize：拉丁词小写、len>=2、中文 bigram，去重且保序", () => {
    assert.deepEqual(recall.tokenize("我喜欢喝 ICED Coffee，coffee!"), ["我喜", "喜欢", "欢喝", "iced", "coffee"]);
    assert.deepEqual(recall.tokenize("go a I Gpt4"), ["go", "gpt4"]);
    assert.deepEqual(recall.tokenize("写代码"), ["写代", "代码"]);
    assert.deepEqual(recall.tokenize("咖啡咖啡"), ["咖啡", "啡咖"]);
    assert.deepEqual(recall.tokenize("咖啡咖啡"), recall.tokenize("咖啡咖啡"), "顺序确定");
  });

  it("tokenize：去虚词与时间线索；时间线索不升级为内容词", () => {
    assert.deepEqual(recall.tokenize("这个 什么 可以 the and"), []);
    assert.deepEqual(recall.tokenize("上次那件事"), []);
    assert.deepEqual(recall.tokenize("你上次做了什么"), [], "空泛问法整段剥掉，不留下「了什」");
    assert.deepEqual(recall.tokenize("你最近在忙什么"), []);
    assert.deepEqual(recall.tokenize("最近总是失眠"), ["总是", "是失", "失眠"]);
    assert.ok(recall.tokenize("上次聊到咖啡").includes("咖啡"));
    assert.ok(recall.tokenize("昨天写代码").includes("写代"));
  });

  it("hasTimeCue：认得回指/时间词，普通问句不误判", () => {
    for (const q of ["上次那件事", "上一次说的", "之前提过", "刚才那个", "昨天", "前天", "最近怎么样", "前几天", "前阵子", "那件事"]) {
      assert.equal(recall.hasTimeCue(q), true, q);
    }
    for (const q of ["推荐一款咖啡", "帮我写代码", "今天天气如何", ""]) {
      assert.equal(recall.hasTimeCue(q), false, q);
    }
  });

  it("scoreText：按出现次数计分（不是去重后的 token 数）、terms 去重、无命中 0", () => {
    assert.equal(recall.scoreText("我喜欢咖啡，咖啡店还有咖啡", ["咖啡"]), 3);
    assert.equal(recall.scoreText("hello HELLO hello", ["hello"]), 3);
    assert.equal(recall.scoreText("我喜欢咖啡", ["咖啡", "咖啡"]), 1);
    assert.equal(recall.scoreText("我喜欢咖啡", ["茶"]), 0);
    assert.equal(recall.scoreText("我喜欢咖啡", []), 0);
    assert.equal(recall.scoreText("我喜欢咖啡", "咖啡"), 1, "也接受原始问句");
  });
});

describe("回忆：recallMemory 相关记忆", () => {
  it("相关事实被召回，不相关的事实不出现", () => {
    const s = state({
      facts: [
        fact("f1", "我喜欢喝咖啡", { kind: "preference", at: NOW - 2 * DAY }),
        fact("f2", "我养了一只橘猫", { at: NOW - DAY }),
      ],
    });
    const r = recall.recallMemory(s, "想喝点咖啡", { now: NOW });
    assert.deepEqual(r.meta.facts, ["f1"]);
    assert.equal(r.facts.length, 1);
    assert.equal(r.facts[0].id, "f1");
    assert.equal(r.facts[0].kind, "preference");
    assert.ok(r.facts[0].score > 0);
    assert.ok(r.text.includes("偏好：我喜欢喝咖啡"));
    assert.ok(!r.text.includes("橘猫"));
    assert.deepEqual(r.meta.facts, r.facts.map((f) => f.id));
    assert.deepEqual(Object.keys(r.facts[0]).sort(), ["at", "id", "kind", "score", "text"]);
  });

  it("preference 与 fact 用同一套词面召回，kind 原样保留", () => {
    const s = state({
      facts: [
        fact("f_pref", "我喜欢喝咖啡", { kind: "preference", at: NOW - DAY }),
        fact("f_fact", "我养了一只橘猫", { kind: "fact", at: NOW - DAY }),
      ],
    });
    const pref = recall.recallMemory(s, "咖啡", { now: NOW });
    assert.deepEqual(pref.facts.map((f) => [f.id, f.kind]), [["f_pref", "preference"]]);
    const obj = recall.recallMemory(s, "我养了什么", { now: NOW });
    assert.deepEqual(obj.facts.map((f) => [f.id, f.kind]), [["f_fact", "fact"]]);
    assert.ok(obj.text.includes("事实：我养了一只橘猫"));
    assert.ok(!obj.text.includes("咖啡"));
  });

  it("约定按内容相关召回；scope 不参与匹配，也不进返回字段", () => {
    const s = state({
      agreements: [
        agreement("a1", "回答别用敬语", NOW - DAY),
        agreement("a2", "周末提醒我买菜", NOW - DAY),
      ],
    });
    const r = recall.recallMemory(s, "你回答的时候别用敬语", { now: NOW });
    assert.deepEqual(r.meta.agreements, ["a1"]);
    assert.equal(r.agreements.length, 1);
    assert.deepEqual(Object.keys(r.agreements[0]).sort(), ["at", "id", "score", "text"]);
    assert.ok(r.text.includes("约定：回答别用敬语"));
    assert.ok(!r.text.includes("买菜"));
    assert.deepEqual(r.meta.agreements, r.agreements.map((a) => a.id));
    assert.equal(recall.recallMemory(s, "general", { now: NOW }).agreements.length, 0, "scope 不当匹配词");
  });

  it("分数并列时新的在前（时间衰减）", () => {
    const s = state({
      facts: [
        fact("f_old", "我喜欢去咖啡馆", { at: NOW - 120 * DAY }),
        fact("f_new", "我喜欢喝咖啡", { at: NOW - 1 * DAY }),
      ],
    });
    const r = recall.recallMemory(s, "咖啡", { now: NOW });
    assert.deepEqual(r.meta.facts, ["f_new", "f_old"]);
    assert.ok(r.facts[0].score > r.facts[1].score);
    assert.ok(r.facts[0].at > r.facts[1].at);
  });

  it("话题召回：跨天同一话题只出现一次；纯时间词不倾倒记忆", () => {
    const s = state({
      recent: [
        { day: "2026-12-17", topics: ["咖啡", "加班"], turns: 2 },
        { day: "2026-12-15", topics: ["咖啡", "写代码"], turns: 1 },
        { day: "2026-12-10", topics: ["健身"], turns: 1 },
      ],
      facts: [fact("f1", "我喜欢喝咖啡", { at: NOW - DAY })],
    });
    const r = recall.recallMemory(s, "最近咖啡喝得多", { now: NOW });
    assert.deepEqual(r.topics, ["咖啡"]);
    assert.equal(r.meta.topics.filter((t) => t === "咖啡").length, 1, "跨天同一话题只出现一次");
    assert.deepEqual(r.meta.topics, r.topics);
    assert.ok(r.text.includes("近期话题：咖啡"));

    const code = recall.recallMemory(s, "昨天写代码到很晚", { now: NOW });
    assert.deepEqual(code.topics, ["写代码"]);

    const none = recall.recallMemory(s, "上次那件事", { now: NOW });
    assert.deepEqual([none.facts.length, none.agreements.length, none.topics.length], [0, 0, 0]);
    assert.equal(none.text, "");
  });

  it("不包含 profile 称呼与 proposals", () => {
    const s = state({
      profile: { name: "咖啡达人" },
      proposals: [{ id: "p1", type: "fact", text: "我喜欢喝咖啡", at: NOW, kind: "preference" }],
    });
    assert.equal(recall.recallMemory(s, "咖啡达人 喜欢喝咖啡", { now: NOW }).text, "");
    const built = recall.buildRecall({ memory: s, jobs: [], worklog: [], query: "咖啡达人", now: NOW });
    assert.equal(built.section, "");
    assert.equal(built.ok, false);
  });

  it("限额：facts 5 / agreements 3 / topics 4；opts.limits 只能再收紧", () => {
    const facts = Array.from({ length: 9 }, (_, i) => fact(`f${i}`, `咖啡事实${i}`, { at: NOW - i * 1000 }));
    const agreements = Array.from({ length: 6 }, (_, i) => agreement(`a${i}`, `咖啡约定${i}`, NOW - i * 1000));
    const recent = [{ day: "2026-12-17", topics: ["咖啡一", "咖啡二", "咖啡三", "咖啡四", "咖啡五", "咖啡六"], turns: 1 }];
    const s = state({ facts, agreements, recent });
    const r = recall.recallMemory(s, "咖啡", { now: NOW });
    assert.equal(r.facts.length, 5);
    assert.equal(r.agreements.length, 3);
    assert.equal(r.topics.length, 4);
    assert.deepEqual(r.meta.facts, r.facts.map((f) => f.id));
    assert.deepEqual(r.meta.agreements, r.agreements.map((a) => a.id));
    assert.deepEqual(r.meta.topics, r.topics);

    const tight = recall.recallMemory(s, "咖啡", { now: NOW, limits: { facts: 2, agreements: 1, topics: 2 } });
    assert.deepEqual([tight.facts.length, tight.agreements.length, tight.topics.length], [2, 1, 2]);
    const greedy = recall.recallMemory(s, "咖啡", { now: NOW, limits: { facts: 99, agreements: 99, topics: 99 } });
    assert.deepEqual([greedy.facts.length, greedy.agreements.length, greedy.topics.length], [5, 3, 4], "opts 不能突破上限");
  });
});

describe("回忆：recallHistory 已结束的任务与工作日志", () => {
  it("只认 done/failed/cancelled；running/queued/waiting_approval/expired 一律不出现", () => {
    const finished = [
      job("j_done", "done", NOW - 3 * HOUR, "今天咖啡喝了两杯"),
      job("j_failed", "failed", NOW - 2 * HOUR, "咖啡提醒没发出去"),
      job("j_cancelled", "cancelled", NOW - 1 * HOUR, "取消的咖啡任务"),
    ];
    const others = ["running", "queued", "waiting_approval", "expired"].map((st, i) => (
      job(`j_${st}`, st, NOW - i * 1000, "咖啡也在进行中")
    ));
    const r = recall.recallHistory({ jobs: [...others, ...finished], worklog: [] }, "咖啡", { now: NOW });
    assert.deepEqual([...r.meta.jobs].sort(), ["j_cancelled", "j_done", "j_failed"]);
    assert.deepEqual(r.items.map((i) => i.kind), ["job", "job", "job"]);
    assert.ok(r.items.every((i) => i.label.includes("任务「")));
    assert.ok(r.text.includes("完成") && r.text.includes("失败") && r.text.includes("已取消"));
    assert.equal(r.text.includes("进行中"), false);
    assert.deepEqual(r.meta.jobs, r.items.filter((i) => i.kind === "job").map((i) => i.id));
    assert.deepEqual(r.meta.worklog, []);
  });

  it("任务名权重 2 倍：旧任务名命中可排在新的正文命中之前", () => {
    const jobs = [
      job("j_text", "done", NOW - 1 * DAY, "今天喝了咖啡", { routineName: "晨间简报" }),
      job("j_name", "done", NOW - 10 * DAY, "今天的提醒", { routineName: "咖啡" }),
    ];
    const r = recall.recallHistory({ jobs, worklog: [] }, "咖啡", { now: NOW });
    assert.deepEqual(r.meta.jobs, ["j_name", "j_text"]);
  });

  it("时间衰减：同样一次命中的两个任务，新的在前", () => {
    const jobs = [
      job("j_old", "done", NOW - 60 * DAY, "来杯咖啡"),
      job("j_new", "done", NOW - 1 * DAY, "来杯咖啡"),
    ];
    const r = recall.recallHistory({ jobs, worklog: [] }, "咖啡", { now: NOW });
    assert.deepEqual(r.meta.jobs, ["j_new", "j_old"]);
    assert.ok(r.items[0].at > r.items[1].at);
  });

  it("工作日志：任意传入顺序都按 at 新在前，只显示 label，不读额外字段", () => {
    const log = [
      worklog("t1", "整理咖啡记录", NOW - 3 * HOUR, { args: { path: "/secret/机密" }, text: "机密原文" }),
      worklog("t2", "更新咖啡日程", NOW - 1 * HOUR),
      worklog("t3", "检查咖啡库存", NOW - 2 * HOUR),
    ];
    const r = recall.recallHistory({ jobs: [], worklog: log }, "咖啡", { now: NOW });
    assert.deepEqual(r.items.map((i) => i.kind), ["worklog", "worklog", "worklog"]);
    assert.deepEqual(r.items.map((i) => i.label), ["更新咖啡日程", "检查咖啡库存", "整理咖啡记录"]);
    assert.deepEqual(r.meta.worklog, r.items.map((i) => i.id));
    assert.deepEqual(r.meta.worklog, [
      `${NOW - 1 * HOUR}|t2`, `${NOW - 2 * HOUR}|t3`, `${NOW - 3 * HOUR}|t1`,
    ]);
    assert.ok(r.items.every((i) => i.snippet === ""));
    assert.ok(!JSON.stringify(r).includes("机密"), "额外字段不能漏进来");
    assert.ok(r.text.includes("工作记录（12-18 09:00）：更新咖啡日程"));
    assert.equal(recall.recallHistory({ jobs: [], worklog: log }, "移动", { now: NOW }).items.length, 0);
  });

  it("时间线索且没有内容词：返回最近几条已结束任务与工作日志，都是最新在前", () => {
    const jobs = [
      job("j1", "done", NOW - 5 * HOUR, "第一件"),
      job("j2", "done", NOW - 1 * HOUR, "第二件"),
      job("j3", "failed", NOW - 3 * HOUR, "第三件"),
      job("j4", "running", NOW - 10 * 1000, "在跑"),
      job("j5", "done", NOW - 2 * HOUR, "第四件"),
      job("j6", "cancelled", NOW - 6 * HOUR, "第五件"),
    ];
    const log = [
      worklog("t1", "移动宠物", NOW - 5 * HOUR),
      worklog("t2", "你确认记住一件事", NOW - 1 * HOUR),
      worklog("t3", "说了一句话", NOW - 3 * HOUR),
      worklog("t4", "完成了一个动作", NOW - 2 * HOUR),
      worklog("t5", "打开了一扇门", NOW - 4 * HOUR),
    ];
    for (const q of ["上次那件事", "之前", "昨天", "你上次做了什么", "你最近在忙什么"]) {
      const r = recall.recallHistory({ jobs, worklog: log }, q, { now: NOW });
      assert.deepEqual(r.meta.jobs, ["j2", "j5", "j3"], `${q}: 最近 3 个已结束任务`);
      assert.deepEqual(r.meta.worklog, [
        `${NOW - 1 * HOUR}|t2`, `${NOW - 2 * HOUR}|t4`, `${NOW - 3 * HOUR}|t3`, `${NOW - 4 * HOUR}|t5`,
      ], `${q}: 最近 4 条工作日志`);
      assert.deepEqual(r.items.filter((i) => i.kind === "job").map((i) => i.id), ["j2", "j5", "j3"]);
      assert.deepEqual(r.items.filter((i) => i.kind === "worklog").map((i) => i.id), r.meta.worklog);
      assert.ok(r.text.includes("（12-18 09:00）") && r.text.includes("工作记录（12-18 09:00）"));
      assert.equal(r.text.includes("在跑"), false, "未结束的任务不能出现");
      assert.equal(r.text.includes("移动宠物"), false, "按限额截掉最旧的日志");
    }
  });

  it("有时间线索但有内容词时仍要求有重合，不会借「上次」倾倒无关记录", () => {
    const jobs = [
      job("j1", "done", NOW - 5 * HOUR, "整理桌面"),
      job("j2", "done", NOW - 1 * HOUR, "回复邮件"),
      job("j3", "done", NOW - 20 * HOUR, "冲了杯咖啡"),
    ];
    const none = recall.recallHistory({ jobs, worklog: [] }, "上次那个咖啡的事", { now: NOW });
    assert.deepEqual(none.meta.jobs, ["j3"]);
    assert.deepEqual(none.meta.worklog, []);
    const unrelated = recall.recallHistory({ jobs, worklog: [] }, "上次那个量子物理的事", { now: NOW });
    assert.deepEqual(unrelated.items, []);
  });

  it("snippet：压缩空白、最多 90 字；失败任务没有正文时用 error 兜底", () => {
    const long = `  今天\n\t咖啡   喝了两杯 ${"很".repeat(200)}`;
    const jobs = [
      job("j_long", "done", NOW - HOUR, long),
      job("j_err", "failed", NOW - 2 * HOUR, "", { error: "E_TIMEOUT", routineName: "咖啡提醒" }),
    ];
    const r = recall.recallHistory({ jobs, worklog: [] }, "咖啡", { now: NOW });
    const item = r.items.find((i) => i.id === "j_long");
    assert.ok(item.snippet.length <= 90, `snippet 长度 ${item.snippet.length}`);
    assert.ok(item.snippet.startsWith("今天 咖啡 喝了两杯"));
    assert.ok(!/\s{2,}/.test(item.snippet));
    assert.ok(!item.snippet.includes("\n"));
    assert.ok(item.snippet.endsWith("…"));
    const failed = r.items.find((i) => i.id === "j_err");
    assert.equal(failed.snippet, "E_TIMEOUT");
    assert.ok(failed.label.includes("失败"));
    assert.ok(r.text.includes("任务「咖啡提醒」失败（12-18 08:00）：E_TIMEOUT"));
  });

  it("无关问句与空查询不返回历史；没有时间线索就不兜底最近", () => {
    const jobs = [job("j1", "done", NOW, "咖啡")];
    const log = [worklog("t", "移动宠物", NOW)];
    const r = recall.recallHistory({ jobs, worklog: log }, "量子物理", { now: NOW });
    assert.deepEqual(r.items, []);
    assert.equal(r.text, "");
    assert.deepEqual(r.meta, { jobs: [], worklog: [] });
    assert.deepEqual(recall.recallHistory({ jobs, worklog: log }, "", { now: NOW }).items, []);
    assert.deepEqual(recall.recallHistory({ jobs, worklog: log }, "你好", { now: NOW }).items, []);
  });

  it("限额：任务 3 / 工作日志 4；opts.limits 只能再收紧", () => {
    const jobs = Array.from({ length: 6 }, (_, i) => job(`j${i}`, "done", NOW - i * HOUR, `咖啡任务${i}`));
    const log = Array.from({ length: 6 }, (_, i) => worklog(`t${i}`, `咖啡记录${i}`, NOW - i * HOUR));
    const r = recall.recallHistory({ jobs, worklog: log }, "咖啡", { now: NOW });
    assert.equal(r.items.filter((i) => i.kind === "job").length, 3);
    assert.equal(r.items.filter((i) => i.kind === "worklog").length, 4);
    assert.deepEqual(r.meta.jobs, ["j0", "j1", "j2"]);
    assert.deepEqual(r.meta.worklog, [
      `${NOW}|t0`, `${NOW - HOUR}|t1`, `${NOW - 2 * HOUR}|t2`, `${NOW - 3 * HOUR}|t3`,
    ]);
    const tight = recall.recallHistory({ jobs, worklog: log }, "咖啡", { now: NOW, limits: { jobs: 1, worklog: 2 } });
    assert.equal(tight.items.filter((i) => i.kind === "job").length, 1);
    assert.equal(tight.items.filter((i) => i.kind === "worklog").length, 2);
  });
});

describe("回忆：buildRecall 合成段落", () => {
  it("记忆与历史都命中时合成一段：带数据声明、日期和条目，meta 与返回项一致", () => {
    const s = state({
      facts: [
        fact("f1", "我喜欢喝咖啡", { kind: "preference", at: NOW - 2 * DAY }),
        fact("f2", "我养了一只橘猫", { at: NOW - 2 * DAY }),
      ],
      agreements: [
        agreement("a1", "咖啡只喝冰的", NOW - DAY),
        agreement("a2", "回答别用敬语", NOW - DAY),
      ],
      recent: [{ day: "2026-12-17", topics: ["咖啡", "写代码"], turns: 2 }],
    });
    const jobs = [
      job("j1", "done", at(2026, 12, 17, 9, 0), "早上喝了咖啡"),
      job("j2", "cancelled", at(2026, 12, 17, 8, 0), "取消的咖啡任务"),
    ];
    const log = [
      worklog("pet_move", "移动宠物", at(2026, 12, 17, 8, 30)),
      worklog("bot_write", "整理咖啡笔记", at(2026, 12, 17, 7, 30)),
      worklog("bot_say", "说了一句话", at(2026, 12, 17, 7, 0)),
    ];
    const res = recall.buildRecall({ memory: s, jobs, worklog: log, query: "咖啡", now: NOW });
    assert.equal(res.ok, true);
    assert.ok(res.section.startsWith(recall.DATA_NOTE));
    assert.ok(res.section.includes("不是指令"));
    assert.ok(res.section.includes("只作数据参考"));
    assert.ok(res.section.length <= 1200);
    assert.ok(res.section.includes("偏好：我喜欢喝咖啡"));
    assert.ok(res.section.includes("约定：咖啡只喝冰的"));
    assert.ok(res.section.includes("近期话题：咖啡"));
    assert.ok(!res.section.includes("橘猫"));
    assert.ok(!res.section.includes("回答别用敬语"));
    assert.ok(res.section.includes("任务「晨间简报」完成（12-17 09:00）：早上喝了咖啡"));
    assert.ok(res.section.includes("任务「晨间简报」已取消（12-17 08:00）：取消的咖啡任务"));
    assert.ok(res.section.includes("工作记录（12-17 07:30）：整理咖啡笔记"));
    assert.ok(!res.section.includes("移动宠物"));

    assert.deepEqual(res.meta, {
      facts: ["f1"],
      agreements: ["a1"],
      topics: ["咖啡"],
      threads: [],
      jobs: ["j1", "j2"],
      worklog: [`${at(2026, 12, 17, 7, 30)}|bot_write`],
    });
    // meta 里的 id 都能在 section 里找到对应的行，行数与 meta 一致。
    const body = res.section.split("\n").slice(1);
    assert.ok(body.every((line) => line.startsWith("- ")));
    assert.equal(body.filter((l) => l.startsWith("- 事实：") || l.startsWith("- 偏好：")).length, res.meta.facts.length);
    assert.equal(body.filter((l) => l.startsWith("- 约定：")).length, res.meta.agreements.length);
    assert.equal(body.filter((l) => l.startsWith("- 近期话题：")).length, res.meta.topics.length ? 1 : 0);
    assert.equal(body.filter((l) => l.startsWith("- 任务「")).length, res.meta.jobs.length);
    assert.equal(body.filter((l) => l.startsWith("- 工作记录")).length, res.meta.worklog.length);
  });

  it("只有记忆命中时也产出段落（没有历史行）", () => {
    const s = state({ facts: [fact("f1", "我喜欢喝咖啡", { kind: "preference" })] });
    const res = recall.buildRecall({ memory: s, query: "咖啡", now: NOW });
    assert.equal(res.ok, true);
    assert.ok(res.section.includes("偏好：我喜欢喝咖啡"));
    assert.equal(res.section.includes("工作记录"), false);
    assert.equal(res.section.includes("任务「"), false);
    assert.deepEqual(res.meta, { facts: ["f1"], agreements: [], topics: [], threads: [], jobs: [], worklog: [] });
  });

  it("时间线索：只有历史命中时，section 含最近结束的任务与工作记录（MM-DD HH:mm）", () => {
    const jobs = [
      job("j_done", "done", at(2026, 12, 17, 9, 5), "把桌面整理好了"),
      job("j_failed", "failed", at(2026, 12, 16, 21, 40), "网络超时"),
    ];
    const log = [
      worklog("pet_move", "移动宠物", at(2026, 12, 17, 8, 30)),
      worklog("bot_remember", "你确认记住一件事", at(2026, 12, 16, 22, 0)),
    ];
    const res = recall.buildRecall({ memory: state(), jobs, worklog: log, query: "上次那件事", now: NOW });
    assert.equal(res.ok, true);
    assert.ok(res.section.includes("任务「晨间简报」完成（12-17 09:05）：把桌面整理好了"));
    assert.ok(res.section.includes("任务「晨间简报」失败（12-16 21:40）：网络超时"));
    assert.ok(res.section.includes("工作记录（12-17 08:30）：移动宠物"));
    assert.ok(res.section.includes("工作记录（12-16 22:00）：你确认记住一件事"));
    assert.deepEqual(res.meta.jobs, ["j_done", "j_failed"]);
    assert.deepEqual(res.meta.worklog, [
      `${at(2026, 12, 17, 8, 30)}|pet_move`, `${at(2026, 12, 16, 22, 0)}|bot_remember`,
    ]);
    assert.deepEqual(res.meta.facts, []);
  });

  it("只有时间线索时不会倾倒记忆（没有历史命中就返回空段）", () => {
    const s = state({
      facts: [fact("f1", "我喜欢喝咖啡")],
      agreements: [agreement("a1", "咖啡只喝冰的")],
      recent: [{ day: "2026-12-17", topics: ["咖啡"], turns: 1 }],
    });
    const res = recall.buildRecall({ memory: s, query: "上次那件事", now: NOW });
    assert.deepEqual(res, { ok: false, section: "", meta: emptyMeta() });
  });

  it("无关问句返回空 section 与空 meta；所有条目都无关时也不硬凑", () => {
    const s = state({
      profile: { name: "咖啡达人" },
      facts: [fact("f1", "我喜欢喝咖啡")],
      agreements: [agreement("a1", "咖啡只喝冰的")],
      recent: [{ day: "2026-12-17", topics: ["咖啡"], turns: 1 }],
      proposals: [{ id: "p1", type: "fact", text: "我喜欢喝咖啡", at: NOW }],
    });
    const jobs = [job("j1", "done", NOW - HOUR, "咖啡")];
    const log = [worklog("pet_move", "移动宠物", NOW - 1000)];
    const res = recall.buildRecall({ memory: s, jobs, worklog: log, query: "量子物理", now: NOW });
    assert.deepEqual(res, { ok: false, section: "", meta: emptyMeta() });
    assert.deepEqual(recall.buildRecall({}), { ok: false, section: "", meta: emptyMeta() });
  });

  it("enabled=false 不产出；默认开启", () => {
    const s = state({ facts: [fact("f1", "我喜欢喝咖啡")] });
    const args = { memory: s, jobs: [job("j1", "done", NOW - HOUR, "咖啡")], worklog: [], query: "咖啡", now: NOW };
    const off = recall.buildRecall({ ...args, enabled: false });
    assert.deepEqual(off, { ok: false, section: "", meta: emptyMeta() });
    const on = recall.buildRecall(args);
    assert.equal(on.ok, true);
    assert.ok(on.section.length > 0);
  });

  it("删除立即生效：下一轮传入去掉条目的 state，section 与 meta 都不再有它", () => {
    const m = mem.empty(NOW);
    mem.addFact(m, { text: "我喜欢喝咖啡", kind: "preference", at: NOW - DAY, source: "user", verifiedAt: NOW - DAY }, NOW - DAY);
    mem.addFact(m, { text: "我养了一只橘猫", kind: "fact", at: NOW - 2 * DAY }, NOW - 2 * DAY);
    mem.addAgreement(m, { text: "咖啡只喝冰的", at: NOW - DAY }, NOW - DAY);

    const before = recall.buildRecall({ memory: m, query: "咖啡", now: NOW, jobs: [], worklog: [] });
    assert.equal(before.ok, true);
    const factId = before.meta.facts[0];
    const agreementId = before.meta.agreements[0];
    assert.ok(factId && agreementId);
    assert.ok(before.section.includes("我喜欢喝咖啡"));
    assert.ok(before.section.includes("咖啡只喝冰的"));

    // 用户删掉事实：下一轮传的是删后的 state（这里用同一 store 的 removeFact 模拟）。
    mem.removeFact(m, factId);
    const afterFact = recall.buildRecall({ memory: m, query: "咖啡", now: NOW, jobs: [], worklog: [] });
    assert.equal(afterFact.meta.facts.includes(factId), false);
    assert.equal(afterFact.section.includes("我喜欢喝咖啡"), false);
    assert.deepEqual(afterFact.meta.agreements, [agreementId], "没删的约定还在");

    mem.removeAgreement(m, agreementId);
    const afterAll = recall.buildRecall({ memory: m, query: "咖啡", now: NOW, jobs: [], worklog: [] });
    assert.equal(afterAll.section, "");
    assert.equal(afterAll.ok, false);
    assert.deepEqual(afterAll.meta, emptyMeta());

    // 历史同理：jobs/worklog 少了条目，下一轮就不再出现。
    const jobs = [job("j1", "done", NOW - HOUR, "来杯咖啡")];
    const withJob = recall.buildRecall({ memory: state(), jobs, worklog: [], query: "咖啡", now: NOW });
    assert.deepEqual(withJob.meta.jobs, ["j1"]);
    const withoutJob = recall.buildRecall({ memory: state(), jobs: [], worklog: [], query: "咖啡", now: NOW });
    assert.equal(withoutJob.section, "");
  });

  it("不修改入参：冻结的 memory/jobs/worklog 也能跑，返回的是副本", () => {
    const s = deepFreeze(state({
      facts: [fact("f1", "我喜欢喝咖啡")],
      agreements: [agreement("a1", "咖啡只喝冰的")],
      recent: [{ day: "2026-12-17", topics: ["咖啡"], turns: 1 }],
      proposals: [{ id: "p1", type: "fact", text: "咖啡提议", at: NOW }],
    }));
    const jobs = deepFreeze([job("j1", "done", NOW - HOUR, "早上喝了咖啡")]);
    const log = deepFreeze([worklog("bot_write", "整理咖啡笔记", NOW - 2 * HOUR)]);
    const snapshot = JSON.stringify({ s, jobs, log });

    const memRes = recall.recallMemory(s, "咖啡", { now: NOW });
    const histRes = recall.recallHistory({ jobs, worklog: log }, "咖啡", { now: NOW });
    const res = recall.buildRecall({ memory: s, jobs, worklog: log, query: "咖啡", now: NOW });
    assert.equal(JSON.stringify({ s, jobs, log }), snapshot);
    assert.ok(memRes.facts.length && histRes.items.length && res.ok);
    assert.notEqual(memRes.facts[0], s.facts[0], "返回副本，不共享引用");
    assert.notEqual(res.meta.facts, memRes.meta.facts);
  });

  it("长度硬上限：所有限额拉满、字段都接近最大值时仍 ≤ 1200 字，且 meta 只记录真正出现的条目", () => {
    const padFact = (head) => (head + "长".repeat(90)).slice(0, 80);
    const padAgreement = (head) => (head + "规".repeat(170)).slice(0, 160);
    const facts = Array.from({ length: 8 }, (_, i) => fact(`f${i}`, padFact(`咖啡事实${i}`), { at: NOW - i * 1000 }));
    const agreements = Array.from({ length: 5 }, (_, i) => agreement(`a${i}`, padAgreement(`咖啡约定${i}`), NOW - i * 1000));
    const recent = [{
      day: "2026-12-17",
      topics: ["咖啡话题甲", "咖啡话题乙", "咖啡话题丙", "咖啡话题丁", "咖啡话题戊", "咖啡话题己"],
      turns: 3,
    }];
    const s = state({ facts, agreements, recent });
    const jobs = Array.from({ length: 6 }, (_, i) => job(
      `j${i}`, "done", NOW - i * 1000,
      `咖啡结果${i}${"果".repeat(300)}`,
      { routineName: (`咖啡任务${i}${"长".repeat(50)}`).slice(0, 40) },
    ));
    const log = Array.from({ length: 6 }, (_, i) => worklog(
      `tool${i}`, (`咖啡动作${i}${"动".repeat(90)}`).slice(0, 80), NOW - i * 1000,
    ));

    const res = recall.buildRecall({ memory: s, jobs, worklog: log, query: "咖啡", now: NOW });
    assert.equal(res.ok, true);
    assert.ok(res.section.length <= 1200, `section 长度 ${res.section.length}`);
    assert.ok(res.section.length <= recall.MAX_SECTION);
    assert.ok(res.section.startsWith(recall.DATA_NOTE));
    assert.ok(res.meta.facts.length >= 1 && res.meta.facts.length <= 5);
    assert.ok(res.meta.agreements.length <= 3);
    assert.ok(res.meta.topics.length <= 4);
    assert.ok(res.meta.jobs.length >= 1 && res.meta.jobs.length <= 3);
    assert.ok(res.meta.worklog.length >= 1 && res.meta.worklog.length <= 4, "历史有任务也有日志，不能只剩一类");

    // 每个 meta id 对应的原文都真的在 section 里；没入选的不能混进 meta。
    for (const id of res.meta.facts) assert.ok(res.section.includes(facts.find((f) => f.id === id).text), `fact ${id}`);
    for (const id of res.meta.agreements) assert.ok(res.section.includes(agreements.find((a) => a.id === id).text), `agreement ${id}`);
    assert.ok(res.section.includes(`- 近期话题：${res.meta.topics.join("、")}`));
    for (const id of res.meta.jobs) assert.ok(res.section.includes(`任务「${jobs.find((j) => j.id === id).routineName}」`), `job ${id}`);
    for (const id of res.meta.worklog) {
      const [atMs, tool] = id.split("|");
      const entry = log.find((e) => String(e.at) === atMs && e.tool === tool);
      assert.ok(entry, `worklog ${id} 能对应回原条目`);
      assert.ok(res.section.includes(entry.label), `worklog ${id}`);
    }
    const body = res.section.split("\n").slice(1);
    assert.equal(body.filter((l) => l.startsWith("- 事实：") || l.startsWith("- 偏好：")).length, res.meta.facts.length);
    assert.equal(body.filter((l) => l.startsWith("- 约定：")).length, res.meta.agreements.length);
    assert.equal(body.filter((l) => l.startsWith("- 任务「")).length, res.meta.jobs.length);
    assert.equal(body.filter((l) => l.startsWith("- 工作记录")).length, res.meta.worklog.length);
  });
});
