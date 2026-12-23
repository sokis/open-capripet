"use strict";
// B1 第三波：assistant/rules.js 的 update(id, patch) —— 合并、at/everyMin 自动互斥、同名拒绝、
// 保留 id/createdAt、失败不改内存/文件、跨实例回读；add/remove 既有语义不回归。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const rulesMod = require("../../src/assistant/rules.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "rules-update-"));

function seed(api) {
  const a = api.add({ title: "喝水", body: "该喝水了", everyMin: 60, days: [1, 3], scene: "work", priority: "normal", actions: ["done", "snooze"], pet: "小羯" });
  assert.equal(a.ok, true);
  const b = api.add({ title: "下班", body: "收工", at: "18:00", scene: "*", priority: "low" });
  assert.equal(b.ok, true);
  return { a: a.rule, b: b.rule };
}

test("rules.update：只改 title → 保留 id/createdAt/其它字段，返回 {ok,rule,rules} 并落盘", () => {
  const dir = tmp();
  const api = rulesMod.createRules({ userDataDir: dir });
  const { a } = seed(api);
  const r = api.update(a.id, { title: "多喝水" });
  assert.equal(r.ok, true);
  assert.equal(r.rule.id, a.id);
  assert.equal(r.rule.createdAt, a.createdAt);
  assert.equal(r.rule.title, "多喝水");
  assert.equal(r.rule.everyMin, 60);
  assert.equal(r.rule.at, null);
  assert.deepEqual(r.rule.days, [1, 3]);
  assert.equal(r.rule.body, "该喝水了");
  assert.equal(r.rule.pet, "小羯");
  assert.equal(r.rules.length, 2);
  assert.equal(r.rules.find((x) => x.id === a.id).title, "多喝水");
  // 跨实例回读（真的写盘了）
  const again = rulesMod.createRules({ userDataDir: dir });
  assert.equal(again.list().find((x) => x.id === a.id).title, "多喝水");
  assert.equal(again.list().find((x) => x.id === a.id).everyMin, 60);
});

test("rules.update：只给 at 自动清 everyMin（改定点）；只给 everyMin 自动清 at（改间隔）", () => {
  const api = rulesMod.createRules({ userDataDir: tmp() });
  const { a } = seed(api);
  const toAt = api.update(a.id, { at: "08:30" });
  assert.equal(toAt.ok, true);
  assert.equal(toAt.rule.at, "08:30");
  assert.equal(toAt.rule.everyMin, null);
  assert.equal(toAt.rule.id, a.id);
  const toEvery = api.update(a.id, { everyMin: 45 });
  assert.equal(toEvery.ok, true);
  assert.equal(toEvery.rule.at, null);
  assert.equal(toEvery.rule.everyMin, 45);
  assert.equal(api.list().find((x) => x.id === a.id).everyMin, 45);
  assert.equal(api.list().find((x) => x.id === a.id).at, null);
});

test("rules.update：at 与 everyMin 同时给（非空）→ need-at-or-interval，不改规则；同给但一个为 null 视为合法归一", () => {
  const api = rulesMod.createRules({ userDataDir: tmp() });
  const { a } = seed(api);
  const before = JSON.stringify(api.list());
  const bad = api.update(a.id, { at: "09:00", everyMin: 30 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "need-at-or-interval");
  assert.equal(JSON.stringify(api.list()), before, "失败不得改规则");
  // 只给 at + 显式 everyMin:null 与「只给 at」等价
  const ok = api.update(a.id, { at: "09:00", everyMin: null });
  assert.equal(ok.ok, true);
  assert.equal(ok.rule.at, "09:00");
  assert.equal(ok.rule.everyMin, null);
});

test("rules.update：同名（其它规则）拒绝 duplicate；改回自己原名可以", () => {
  const api = rulesMod.createRules({ userDataDir: tmp() });
  const { a, b } = seed(api);
  const before = JSON.stringify(api.list());
  const r = api.update(a.id, { title: "下班" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "duplicate");
  assert.equal(JSON.stringify(api.list()), before);
  const same = api.update(a.id, { title: "喝水", body: "还是这杯" });
  assert.equal(same.ok, true);
  assert.equal(same.rule.title, "喝水");
  assert.equal(same.rule.body, "还是这杯");
  assert.equal(api.list().find((x) => x.id === b.id).title, "下班");
});

test("rules.update：未知 id → not-found；空 patch → empty-patch；坏字段/坏值 → sanitize 错误且不改规则", () => {
  const api = rulesMod.createRules({ userDataDir: tmp() });
  const { a } = seed(api);
  const before = JSON.stringify(api.list());
  assert.deepEqual(api.update("nope", { title: "x" }), { ok: false, error: "not-found" });
  assert.deepEqual(api.update("", { title: "x" }), { ok: false, error: "not-found" });
  assert.deepEqual(api.update(a.id, {}), { ok: false, error: "empty-patch" });
  assert.deepEqual(api.update(a.id, { id: "hack" }), { ok: false, error: "bad-key" });
  assert.deepEqual(api.update(a.id, { createdAt: 1 }), { ok: false, error: "bad-key" });
  assert.deepEqual(api.update(a.id, { nope: 1 }), { ok: false, error: "bad-key" });
  assert.equal(api.update(a.id, { title: "" }).error, "title-required");
  assert.equal(api.update(a.id, { at: "25:00" }).error, "bad-time");
  assert.equal(api.update(a.id, { scene: "moon" }).error, "bad-scene");
  assert.equal(api.update(a.id, { everyMin: 1 }).error, "bad-interval");
  assert.equal(api.update(a.id, { days: [0, 6] }).ok, true);
  assert.equal(JSON.stringify(api.list()).includes('"title":"喝水"'), true);
  assert.ok(before !== JSON.stringify(api.list()));
});

test("rules.update：id / createdAt 永不被 patch 覆盖；非法 patch 类型拒绝", () => {
  const api = rulesMod.createRules({ userDataDir: tmp() });
  const { a } = seed(api);
  const r = api.update(a.id, { title: "改名", id: undefined, createdAt: undefined });
  assert.equal(r.ok, true);
  assert.equal(r.rule.id, a.id);
  assert.equal(r.rule.createdAt, a.createdAt);
  assert.equal(api.update(a.id, null).error, "bad-patch");
  assert.equal(api.update(a.id, "x").error, "bad-patch");
  assert.equal(api.update(a.id, []).error, "bad-patch");
});

test("rules.update：add / remove / list 既有语义不变（上限 20、remove 不存在 → not-found）", () => {
  const api = rulesMod.createRules({ userDataDir: tmp() });
  const { a } = seed(api);
  assert.equal(api.remove("missing").error, "not-found");
  assert.equal(api.remove(a.id).ok, true);
  assert.equal(api.list().length, 1);
  const added = api.add({ title: "新规则", at: "07:00" });
  assert.equal(added.ok, true);
  assert.ok(added.rules.some((x) => x.title === "新规则"));
  for (let i = 0; i < 20; i++) api.add({ title: `规则 ${i}`, everyMin: 60 });
  assert.equal(api.list().length, rulesMod.MAX_RULES);
  assert.equal(api.add({ title: "第 21 条", everyMin: 60 }).error, "too-many");
});
