"use strict";
// 用户提醒规则单测：校验、上限、去重、落盘/回读、坏文件回退。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const rules = require("../../src/assistant/rules.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));

describe("提醒规则：校验", () => {
  it("定点必须合法 HH:MM，且 at/everyMin 二选一", () => {
    assert.equal(rules.sanitize({ title: "喝水", at: "15:00" }).ok, true);
    assert.equal(rules.sanitize({ title: "喝水", at: "25:00" }).error, "bad-time");
    assert.equal(rules.sanitize({ title: "喝水", at: "15:00", everyMin: 60 }).error, "need-at-or-interval");
    assert.equal(rules.sanitize({ title: "喝水" }).error, "need-at-or-interval");
  });

  it("间隔夹在 5–720 分钟；非法场景/缺标题都拒绝", () => {
    assert.equal(rules.sanitize({ title: "起身", everyMin: 60 }).ok, true);
    assert.equal(rules.sanitize({ title: "起身", everyMin: 1 }).error, "bad-interval");
    assert.equal(rules.sanitize({ title: "起身", everyMin: 900 }).error, "bad-interval");
    assert.equal(rules.sanitize({ title: "起身", everyMin: 60, scene: "moon" }).error, "bad-scene");
    assert.equal(rules.sanitize({ at: "15:00" }).error, "title-required");
  });

  it("days 收成 0–6 唯一升序；actions 只留白名单", () => {
    const r = rules.sanitize({ title: "开会", at: "09:00", days: [3, 1, 9, 1], actions: ["done", "rm -rf"] });
    assert.deepEqual(r.rule.days, [1, 3]);
    assert.deepEqual(r.rule.actions, ["done"]);
  });
});

describe("提醒规则：存储", () => {
  it("add/remove 落盘，新实例能读回", () => {
    const dir = tmp();
    const api = rules.createRules({ userDataDir: dir });
    const add = api.add({ title: "喝水", body: "该喝水了", at: "15:00" });
    assert.equal(add.ok, true);
    assert.ok(fs.existsSync(path.join(dir, "assistant", "rules.json")));
    const again = rules.createRules({ userDataDir: dir });
    assert.equal(again.list().length, 1);
    assert.equal(again.list()[0].title, "喝水");
    assert.equal(again.remove(add.rule.id).ok, true);
    assert.equal(rules.createRules({ userDataDir: dir }).list().length, 0);
  });

  it("同名拒绝；最多 20 条", () => {
    const api = rules.createRules({ userDataDir: tmp() });
    assert.equal(api.add({ title: "喝水", at: "15:00" }).ok, true);
    assert.equal(api.add({ title: "喝水", at: "16:00" }).error, "duplicate");
    for (let i = 0; i < 20; i++) api.add({ title: `规则 ${i}`, everyMin: 60 });
    assert.equal(api.add({ title: "第 21 条", everyMin: 60 }).error, "too-many");
  });

  it("坏文件回退为空规则，不阻塞启动", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "assistant"), { recursive: true });
    fs.writeFileSync(path.join(dir, "assistant", "rules.json"), "{oops", "utf8");
    const logs = [];
    const api = rules.createRules({ userDataDir: dir, log: (m) => logs.push(m) });
    assert.deepEqual(api.list(), []);
    assert.ok(logs.some((l) => /读取失败/.test(l)));
  });

  it("非法条目在 normalize 时被丢弃（旧文件/手改文件）", () => {
    const out = rules.normalize({
      rules: [null, { title: "好", at: "10:00" }, { title: "坏", at: "99:99" }],
    });
    assert.equal(out.rules.length, 1);
    assert.equal(out.rules[0].title, "好");
  });
});
