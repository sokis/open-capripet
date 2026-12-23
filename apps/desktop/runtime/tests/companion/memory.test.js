"use strict";
// 记忆模块单测：规则抽取、上限、摘要长度、落盘/回读、损坏回退、每日问候只一次。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const mem = require("../../src/companion/memory.js");

const at = (iso) => new Date(iso).getTime();

describe("记忆：规则抽取", () => {
  it("称呼：我叫 / 叫我 / 以后叫我 / 我是(你)X / 你叫我X", () => {
    assert.equal(mem.extract("我叫阿泽，最近在做桌宠").name, "阿泽");
    assert.equal(mem.extract("以后叫我泽哥").name, "泽哥");
    assert.equal(mem.extract("我的名字是 Lin").name, "Lin");
    // 真实用户会这样说：「我是你四哥」——之前只认「我叫/叫我」，所以没记住。
    assert.equal(mem.extract("我是你四哥").name, "四哥");
    assert.equal(mem.extract("我是四哥").name, "四哥");
    assert.equal(mem.extract("你叫我阿泽就行").name, "阿泽");
    assert.equal(mem.extract("我就是泽哥").name, "泽哥");
    assert.equal(mem.extract("今天好累").name, "");
  });

  it("称呼：角色词不算名字（我是学生 ≠ 叫学生）", () => {
    for (const t of ["我是学生", "我是老师", "我是程序员", "我是一个人", "我是你朋友"]) {
      assert.equal(mem.extract(t).name, "", t);
    }
  });

  it("偏好：喜欢 / 习惯 / 讨厌，不做语义猜测", () => {
    assert.deepEqual(mem.extract("我喜欢喝冰美式").preferences, ["我喜欢喝冰美式"]);
    assert.deepEqual(mem.extract("我习惯晚上写代码").preferences, ["我习惯晚上写代码"]);
    assert.deepEqual(mem.extract("我讨厌开会").preferences, ["我讨厌开会"]);
    assert.deepEqual(mem.extract("今天天气不错").preferences, []);
  });

  it("话题：只取词表命中的词，最多两个", () => {
    assert.deepEqual(mem.extract("今天写代码写到加班").topics, ["写代码", "加班"]);
    assert.deepEqual(mem.extract("随便聊聊").topics, []);
  });
});

describe("记忆：上限与去重", () => {
  it("同一句偏好不会重复记", () => {
    const m = mem.empty(at("2026-12-01T10:00:00+08:00"));
    mem.observeChat(m, "我喜欢喝冰美式", at("2026-12-01T10:00:00+08:00"));
    mem.observeChat(m, "我喜欢喝冰美式", at("2026-12-01T10:01:00+08:00"));
    assert.equal(m.facts.length, 1);
  });

  it("facts 超过 50 条按时间淘汰最旧的", () => {
    const m = mem.empty(at("2026-12-01T10:00:00+08:00"));
    for (let i = 0; i < 60; i++) {
      mem.addFact(m, { text: `事实 ${i}`, kind: "fact" }, at("2026-12-01T10:00:00+08:00") + i);
    }
    assert.equal(m.facts.length, mem.MAX_FACTS);
    assert.ok(!m.facts.some((f) => f.text === "事实 0"), "最旧的一条应被淘汰");
  });

  it("单条文本超过 80 字被截断", () => {
    const m = mem.empty();
    const r = mem.addFact(m, { text: "长".repeat(200) });
    assert.equal(r.ok, true);
    assert.equal(r.fact.text.length, mem.MAX_TEXT);
  });

  it("recent 只保留最近 14 天", () => {
    const m = mem.empty(at("2026-12-07T10:00:00+08:00"));
    mem.observeChat(m, "今天在写代码", at("2026-11-01T10:00:00+08:00"));
    mem.observeChat(m, "今天在加班", at("2026-12-07T10:00:00+08:00"));
    assert.equal(m.recent.length, 1);
    assert.equal(m.recent[0].day, "2026-12-07");
  });
});

describe("记忆：摘要与问候", () => {
  it("digest 带称呼/偏好/话题且不超过 400 字", () => {
    const m = mem.empty(at("2026-12-07T10:00:00+08:00"));
    mem.observeChat(m, "我叫阿泽", at("2026-12-07T10:00:00+08:00"));
    mem.observeChat(m, "我喜欢喝冰美式，最近在写代码", at("2026-12-07T10:05:00+08:00"));
    const d = mem.digest(m);
    assert.match(d, /阿泽/);
    assert.match(d, /冰美式/);
    assert.match(d, /写代码/);
    assert.ok(d.length <= mem.DIGEST_MAX, `digest 长度 ${d.length}`);
  });

  it("没有任何记忆时不硬凑问候", () => {
    assert.equal(mem.greeting(mem.empty()), "");
  });

  it("问候用称呼 + 最近话题，且一天只该说一次", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-greet-"));
    let clock = at("2026-12-07T08:00:00+08:00");
    const store = mem.createMemory({ dir, now: () => clock });
    store.observeChat("我叫阿泽，最近在写代码");
    const first = store.greeting();
    assert.match(first, /早上好/);
    assert.match(first, /阿泽/);
    assert.match(first, /写代码/);
    assert.equal(store.shouldGreet(), true);
    store.markGreeted();
    assert.equal(store.shouldGreet(), false, "同一天不该再说一次");
    clock = at("2026-12-08T08:00:00+08:00");
    assert.equal(store.shouldGreet(), true, "第二天可以再问候");
  });
});

describe("记忆：落盘与回读", () => {
  it("写入后能从新实例读回（模拟重启）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-store-"));
    const now = () => at("2026-12-07T10:00:00+08:00");
    const a = mem.createMemory({ dir, now });
    a.observeChat("我叫阿泽，最近在写代码");
    const file = path.join(dir, "memory.json");
    assert.ok(fs.existsSync(file), "应该已落盘");
    const b = mem.createMemory({ dir, now });
    assert.equal(b.statePublic().profile.name, "阿泽");
    assert.match(b.digest(), /写代码/);
  });

  it("文件损坏时回退空记忆，不阻塞启动", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-bad-"));
    fs.writeFileSync(path.join(dir, "memory.json"), "{not json", "utf8");
    const logs = [];
    const store = mem.createMemory({ dir, log: (m) => logs.push(m) });
    assert.equal(store.statePublic().profile.name, "");
    assert.equal(store.statePublic().facts.length, 0);
    assert.ok(logs.some((l) => /读取失败/.test(l)));
  });

  it("onName：抽到称呼时通知宿主（去改 identity/气泡称呼）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-onname-"));
    const seen = [];
    const store = mem.createMemory({ dir, onName: (n) => seen.push(n) });
    store.observeChat("我是你四哥");
    assert.deepEqual(seen, ["四哥"]);
    assert.equal(store.statePublic().profile.name, "四哥");
  });

  it("seedName：设置里的称呼优先（force），没设过时才填空", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-seed-"));
    const store = mem.createMemory({ dir });
    assert.equal(store.seedName("四哥"), true);
    assert.equal(store.seedName("阿泽"), false, "已有名字时默认不覆盖");
    assert.equal(store.seedName("哥哥～", true), true, "设置是权威，force 覆盖");
    assert.equal(store.statePublic().profile.name, "哥哥～");
    assert.match(store.digest(), /哥哥～/);
  });

  it("remove / clear 之后文件同步更新", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-del-"));
    const store = mem.createMemory({ dir });
    store.observeChat("我喜欢喝冰美式");
    const fact = store.statePublic().facts[0];
    assert.equal(store.remove(fact.id), true);
    assert.equal(store.statePublic().facts.length, 0);
    store.observeChat("我叫阿泽");
    assert.equal(store.clear().profile.name, "");
    const again = mem.createMemory({ dir });
    assert.equal(again.statePublic().profile.name, "");
  });

  it("normalize 对外部脏数据宽容：非法字段丢弃、类型收拢", () => {
    const m = mem.normalize({
      profile: { name: 123 },
      facts: [null, { text: "ok" }, { text: "" }],
      recent: [{ day: "bad" }, { day: "2026-12-07", topics: ["写代码", "写代码"], turns: 3 }],
      meta: { lastGreetDay: "2026-12-07" },
    }, at("2026-12-07T10:00:00+08:00"));
    assert.equal(m.profile.name, "123");
    assert.equal(m.facts.length, 1);
    assert.deepEqual(m.recent[0].topics, ["写代码"]);
    assert.equal(m.meta.lastGreetDay, "2026-12-07");
  });
});

describe("记忆 v3：约定、提议与核实时间（v1→v3 迁移）", () => {
  it("v1 文件无损迁移：保留事实与称呼，补出 agreements/proposals 和 verifiedAt", () => {
    const m = mem.normalize({
      version: 1,
      profile: { name: "阿泽" },
      facts: [{ id: "f1", text: "我喜欢青柠", kind: "preference", source: "chat", at: 123 }],
      recent: [],
      meta: { lastGreetDay: "2026-12-07" },
    }, 456);
    assert.equal(m.version, 3);
    assert.equal(m.profile.name, "阿泽");
    assert.equal(m.facts[0].text, "我喜欢青柠");
    assert.equal(m.facts[0].verifiedAt, 0, "旧的聊天抽取不是用户核实过的");
    assert.deepEqual(m.agreements, []);
    assert.deepEqual(m.proposals, []);
    assert.deepEqual(m.threads, [], "v3：旧文件补出 threads");
    assert.deepEqual(m.attention, { quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 });
  });

  it("用户说「记住…」直接存并带上核实时间；疑问句不误收", () => {
    const m = mem.empty(1000);
    const c = mem.observeChat(m, "记住：我的生日是 12 月 1 日", 2000);
    assert.equal(c.remembered, "我的生日是 12 月 1 日");
    assert.equal(m.facts.length, 1);
    assert.equal(m.facts[0].text, "我的生日是 12 月 1 日");
    assert.equal(m.facts[0].source, "user");
    assert.equal(m.facts[0].verifiedAt, 2000);
    assert.equal(mem.rememberRequest("你记住了吗"), "");
    assert.equal(mem.rememberRequest("记住了吗？"), "");
    assert.equal(mem.rememberRequest("记住这句吗"), "");
  });

  it("约定只有用户路径能加；重复去重；可删；到上限拒绝", () => {
    const m = mem.empty(1000);
    const r = mem.addAgreement(m, { text: "上午九点前别催我" }, 2000);
    assert.equal(r.ok, true);
    assert.equal(r.agreement.scope, "general");
    assert.equal(m.agreements.length, 1);
    assert.equal(mem.addAgreement(m, { text: "上午九点前别催我" }).error, "E_DUPLICATE");
    assert.equal(m.agreements.length, 1);
    for (let i = 1; i < mem.MAX_AGREEMENTS; i++) {
      assert.equal(mem.addAgreement(m, { text: `约定 ${i}` }).ok, true);
    }
    assert.equal(mem.addAgreement(m, { text: "再来一条" }).error, "E_LIMIT");
    const id = m.agreements[0].id;
    assert.equal(mem.removeAgreement(m, id), true);
    assert.equal(m.agreements.length, mem.MAX_AGREEMENTS - 1);
  });

  it("模型只能生成提议，确认前绝不写事实或约定；确认后才落地", () => {
    const m = mem.empty(1000);
    const p = mem.propose(m, { type: "fact", text: "用户喜欢青柠", kind: "preference" }, 2000);
    assert.equal(p.ok, true);
    assert.equal(m.facts.length, 0);
    assert.equal(m.proposals.length, 1);
    assert.equal(m.proposals[0].type, "fact");
    assert.equal(mem.resolveProposal(m, p.proposal.id, true, 3000).ok, true);
    assert.equal(m.proposals.length, 0);
    assert.equal(m.facts[0].text, "用户喜欢青柠");
    assert.equal(m.facts[0].source, "proposal");
    assert.equal(m.facts[0].verifiedAt, 3000);

    const a = mem.propose(m, { type: "agreement", text: "回答别用敬语" }, 3500);
    assert.equal(a.ok, true);
    assert.equal(m.agreements.length, 0);
    assert.equal(mem.resolveProposal(m, a.proposal.id, false, 3600).ok, true);
    assert.equal(m.agreements.length, 0, "忽略提议不保存");
    assert.equal(m.proposals.length, 0);
  });

  it("同一事实去重；用户确认过的旧事实会补上 verifiedAt", () => {
    const m = mem.empty(1000);
    const a = mem.addFact(m, { text: "我喜欢冰美式", kind: "preference", source: "chat", at: 1100 }, 1100);
    assert.equal(a.fact.verifiedAt, 0);
    const b = mem.addFact(m, { text: "我喜欢冰美式", source: "manual", verifiedAt: 2200 }, 2200);
    assert.equal(b.ok, true);
    assert.equal(b.duplicate, true);
    assert.equal(m.facts.length, 1);
    assert.equal(m.facts[0].verifiedAt, 2200);
    assert.equal(m.facts[0].source, "manual");
  });

  it("最新偏好的对立说法覆盖旧说法（同一偏好对象）", () => {
    const m = mem.empty(1000);
    mem.addFact(m, { text: "我喜欢咖啡", kind: "preference" }, 1100);
    const r = mem.addFact(m, { text: "我不喜欢咖啡", kind: "preference" }, 1200);
    assert.equal(r.ok, true);
    assert.equal(m.facts.length, 1);
    assert.equal(m.facts[0].text, "我不喜欢咖啡");
    assert.ok(Array.isArray(r.superseded) && r.superseded.length === 1);
  });

  it("摘要会带上手动/用户事实（不只偏好）且仍 ≤400 字", () => {
    const m = mem.empty(1000);
    mem.addFact(m, { text: "我的生日是 12 月 1 日", kind: "fact", source: "manual" }, 2000);
    const d = mem.digest(m);
    assert.match(d, /生日/);
    assert.ok(d.length <= mem.DIGEST_MAX);
  });

  it("待确认提议有上限；重复提议复用同一条", () => {
    const m = mem.empty(1000);
    const first = mem.propose(m, { type: "fact", text: "提议 0" }, 1100);
    const again = mem.propose(m, { type: "fact", text: "提议 0" }, 1200);
    assert.equal(again.duplicate, true);
    assert.equal(again.proposal.id, first.proposal.id);
    assert.equal(m.proposals.length, 1);
    for (let i = 1; i < mem.MAX_PROPOSALS; i++) {
      assert.equal(mem.propose(m, { type: "fact", text: `提议 ${i}` }).ok, true);
    }
    assert.equal(mem.propose(m, { type: "fact", text: "超出的提议" }).error, "E_LIMIT");
    assert.equal(m.proposals.length, mem.MAX_PROPOSALS);
  });

  it("statePublic 暴露约定/提议，清空时一并清掉", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-v2-"));
    const store = mem.createMemory({ dir, now: () => 5000 });
    store.addAgreement({ text: "回答别用敬语" });
    store.propose({ type: "fact", text: "用户喜欢青柠" });
    const pub = store.statePublic();
    assert.equal(pub.agreements.length, 1);
    assert.equal(pub.proposals.length, 1);
    assert.deepEqual(store.agreements(), [{ id: pub.agreements[0].id, text: "回答别用敬语", scope: "general" }]);
    store.clear();
    assert.equal(store.statePublic().agreements.length, 0);
    assert.equal(store.statePublic().proposals.length, 0);
  });
});
