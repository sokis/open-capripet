"use strict";
// B1 第三波：AssistantService.act() 的 undo 终态修复 —— done/dismissed 也能 undo 回 pending；
// undo 是回退，不进统一账本（actionCount/cardCount 不增）；snooze 不终态；终态再 done/dismiss 仍 terminal。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AssistantService } = require("../../src/assistant/index.js");

const NOW = new Date("2026-12-21T10:00:00+08:00");

function make(dir) {
  const d = dir || fs.mkdtempSync(path.join(os.tmpdir(), "assistant-card-undo-"));
  const svc = new AssistantService({
    userDataDir: d, ctx: { log: () => {}, selfApp: ["test"] }, now: () => new Date(NOW),
  });
  return { svc, dir: d };
}

function seedCard(svc, id, extra = {}) {
  const raw = {
    id, kind: "task", title: `卡片 ${id}`, body: "b",
    actions: ["done", "snooze", "dismiss"], ...extra,
  };
  assert.equal(svc.push(raw, "internal"), true, `seed ${id}`);
  const item = svc.items.find((x) => x.id === id);
  assert.ok(item, `seed 后能找到 ${id}`);
  return item;
}

test("done → undo 回 pending；不改 id/标题；可再次 done", () => {
  const { svc } = make();
  seedCard(svc, "c-done");
  const done = svc.act("c-done", "done");
  assert.equal(done.ok, true);
  assert.equal(done.item.status, "done");
  assert.equal(svc.items.find((x) => x.id === "c-done").status, "done");
  assert.equal(svc.debug().cardCount, 1);
  assert.equal(svc.debug().actionCount, 0, "卡片动作只记 card 账本");

  const undo = svc.act("c-done", "undo");
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.equal(undo.item.status, "pending");
  assert.equal(undo.item.id, "c-done");
  assert.equal(undo.item.title, "卡片 c-done");
  assert.equal(svc.items.find((x) => x.id === "c-done").status, "pending");
  assert.equal(svc.debug().cardCount, 1, "undo 不得再记一条卡片账");
  assert.equal(svc.debug().actionCount, 0, "undo 不得记成动作账");
  assert.equal(svc.debug().items.find((x) => x.id === "c-done").history.length, 0, "done 的历史被撤销掉");

  // 可以再次完成（同一 id+action 的 intentId 之前已记过，账本不重复计）
  const again = svc.act("c-done", "done");
  assert.equal(again.ok, true);
  assert.equal(again.item.status, "done");
  assert.equal(svc.debug().cardCount, 1, "同一 intentId（card-id-done）只记一次");
});

test("dismiss → undo 回 pending；dismiss 之后 undo 后还能 dismiss 一次", () => {
  const { svc } = make();
  seedCard(svc, "c-dismiss");
  const dis = svc.act("c-dismiss", "dismiss");
  assert.equal(dis.ok, true);
  assert.equal(dis.item.status, "dismissed");
  assert.equal(svc.debug().cardCount, 1);

  const undo = svc.act("c-dismiss", "undo");
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.equal(undo.item.status, "pending");
  assert.equal(svc.debug().cardCount, 1);
  assert.equal(svc.debug().actionCount, 0);

  const dis2 = svc.act("c-dismiss", "dismiss");
  assert.equal(dis2.ok, true);
  assert.equal(dis2.item.status, "dismissed");
  assert.equal(svc.debug().cardCount, 1, "同一 intentId 不重复计；undo 本身也不计");
});

test("snooze 不终态：snoozed + wakeAt；可 undo 回 pending；也允许 snooze 后再 done", () => {
  const { svc } = make();
  seedCard(svc, "c-snooze");
  const s = svc.act("c-snooze", "snooze", 10);
  assert.equal(s.ok, true);
  assert.equal(s.item.status, "snoozed");
  assert.equal(s.item.wakeAt, NOW.getTime() + 10 * 60000);
  assert.equal(s.item.snoozeCount, 1);
  assert.equal(svc.debug().cardCount, 1);

  // snoozed 不是终态：done 可以直接执行
  const done = svc.act("c-snooze", "done");
  assert.equal(done.ok, true, "snoozed 不是终态，done 应被允许");
  assert.equal(done.item.status, "done");

  // done → undo 回到 done 之前的 snoozed，wakeAt/snoozeCount 原样恢复
  const undo = svc.act("c-snooze", "undo");
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.equal(undo.item.status, "snoozed");
  assert.equal(undo.item.wakeAt, NOW.getTime() + 10 * 60000);
  assert.equal(undo.item.snoozeCount, 1);
  assert.equal(svc.debug().cardCount, 2, "snooze + done 共 2 条；undo 不计");
});

test("终态再 done / dismiss 仍 terminal；undo 后不再 terminal", () => {
  const { svc } = make();
  seedCard(svc, "c-term");
  assert.equal(svc.act("c-term", "done").ok, true);
  const d1 = svc.act("c-term", "done");
  assert.deepEqual(d1, { ok: false, error: "terminal" });
  const d2 = svc.act("c-term", "dismiss");
  assert.deepEqual(d2, { ok: false, error: "terminal" });
  assert.equal(svc.items.find((x) => x.id === "c-term").status, "done");
  assert.equal(svc.debug().cardCount, 1, "被 terminal 拒绝的动作不记账");

  assert.equal(svc.act("c-term", "undo").ok, true);
  assert.equal(svc.items.find((x) => x.id === "c-term").status, "pending");
  // undo 后可正常再 dismiss
  const after = svc.act("c-term", "dismiss");
  assert.equal(after.ok, true);
  assert.equal(after.item.status, "dismissed");
  assert.deepEqual(svc.act("c-term", "dismiss"), { ok: false, error: "terminal" });
  assert.equal(svc.debug().cardCount, 2);
});

test("undo 无历史 → manager 失败（没有可撤销的动作），不改状态不记账；未知 id → not-found", () => {
  const { svc } = make();
  seedCard(svc, "c-fresh");
  const before = JSON.stringify(svc.items);
  const r = svc.act("c-fresh", "undo");
  assert.equal(r.ok, false);
  assert.match(r.message || "", /没有可撤销/);
  assert.equal(JSON.stringify(svc.items), before);
  assert.equal(svc.debug().cardCount, 0);
  assert.deepEqual(svc.act("nope", "undo"), { ok: false, error: "not-found" });
  assert.deepEqual(svc.act("nope", "done"), { ok: false, error: "not-found" });
});

test("undo 结果跨重启保留（pending 写回 cards.json）", () => {
  const { svc, dir } = make();
  seedCard(svc, "c-persist");
  assert.equal(svc.act("c-persist", "done").ok, true);
  assert.equal(svc.act("c-persist", "undo").ok, true);
  const { svc: again } = make(dir);
  const restored = again.items.find((x) => x.id === "c-persist");
  assert.equal(restored.status, "pending");
  assert.equal(restored.history.length, 0);
});

test("undo 对非终态（snoozed）也回退且不记 actionCount/cardCount；actionLog 不因 undo 增长", () => {
  const { svc } = make();
  seedCard(svc, "c-log");
  assert.equal(svc.act("c-log", "snooze", 5).ok, true);
  const logAfterSnooze = svc.debug().actions.length;
  assert.equal(logAfterSnooze, 1);
  assert.equal(svc.act("c-log", "undo").ok, true);
  assert.equal(svc.items.find((x) => x.id === "c-log").status, "pending");
  assert.equal(svc.debug().actions.length, logAfterSnooze, "undo 不写 actionLog");
  assert.equal(svc.debug().cardCount, 1);
  assert.equal(svc.debug().actionCount, 0);
  assert.equal(svc.debug().microCount, 0);
});
