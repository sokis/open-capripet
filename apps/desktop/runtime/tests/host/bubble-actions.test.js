"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { ISSUED_TTL_MS, createBubbleActions } = require("../../src/host/bubble-actions.js");

function action(handler = () => "done", id = "panel.open") {
  return { id, label: "看全文", style: "ghost", handler, context: { view: "care", messageId: "c1" } };
}

function register(registry, handler, chatMessageId = "c1") {
  const result = registry.register({ chatMessageId, actions: [action(handler)] });
  assert.equal(result.ok, true);
  return result;
}

test("注册只暴露可序列化动作，chatMessageId 有界去重", () => {
  const registry = createBubbleActions();
  const first = register(registry);
  assert.equal(first.bubbleId, "h:1");
  assert.deepEqual(first.actions, [{ id: "panel.open", label: "看全文", style: "ghost" }]);
  assert.equal(JSON.stringify(first).includes("handler"), false);
  assert.equal(JSON.stringify(first).includes("context"), false);
  const duplicate = register(registry, () => "second");
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.bubbleId, first.bubbleId);
  assert.equal(registry.snapshot().size, 1);
});

test("issued 不可执行；active 后使用宿主 context，双击只消费一次", async () => {
  const registry = createBubbleActions();
  const calls = [];
  const issued = register(registry, (context, identity) => { calls.push({ context, identity }); return "opened"; });
  assert.deepEqual(await registry.invoke({ bubbleId: issued.bubbleId, generation: 2, actionId: "panel.open" }),
    { ok: false, reason: "not-active" });
  assert.equal(registry.report({ bubbleId: issued.bubbleId, generation: 2, visible: true, expiresAt: null }), true);
  const request = { bubbleId: issued.bubbleId, generation: 2, actionId: "panel.open", target: "evil", context: { view: "settings" } };
  const result = await registry.invoke(request);
  assert.equal(result.ok, true);
  assert.equal(result.result, "opened");
  assert.deepEqual(calls[0].context, { view: "care", messageId: "c1" });
  assert.equal(calls[0].identity.chatMessageId, "c1");
  assert.deepEqual(await registry.invoke(request), { ok: false, reason: "consumed" });
  assert.equal(calls.length, 1);
});

test("旧代际和旧 visible:false 不能关闭或执行新气泡", async () => {
  const registry = createBubbleActions();
  let calls = 0;
  const issued = register(registry, () => { calls += 1; });
  registry.report({ bubbleId: issued.bubbleId, generation: 8, visible: true, expiresAt: null });
  assert.equal(registry.report({ bubbleId: issued.bubbleId, generation: 7, visible: false, expiresAt: null }), false);
  assert.deepEqual(await registry.invoke({ bubbleId: issued.bubbleId, generation: 7, actionId: "panel.open" }),
    { ok: false, reason: "stale" });
  assert.equal((await registry.invoke({ bubbleId: issued.bubbleId, generation: 8, actionId: "panel.open" })).ok, true);
  assert.equal(calls, 1);
});

test("有限期限会过期；expiresAt:null 暂停期间仍接受动作", async () => {
  let time = 100;
  const registry = createBubbleActions({ now: () => time });
  const paused = register(registry, () => "paused", "paused");
  registry.report({ bubbleId: paused.bubbleId, generation: 1, visible: true, expiresAt: null });
  time = 100000;
  assert.equal((await registry.invoke({ bubbleId: paused.bubbleId, generation: 1, actionId: "panel.open" })).ok, true);

  const expiring = register(registry, () => "expiring", "expiring");
  registry.report({ bubbleId: expiring.bubbleId, generation: 1, visible: true, expiresAt: 200 });
  time = 200;
  assert.deepEqual(await registry.invoke({ bubbleId: expiring.bubbleId, generation: 1, actionId: "panel.open" }),
    { ok: false, reason: "expired" });
});

test("关闭、未知动作、renderer reload 都拒绝执行", async () => {
  const registry = createBubbleActions();
  const closed = register(registry, () => "closed", "closed");
  registry.report({ bubbleId: closed.bubbleId, generation: 1, visible: true, expiresAt: null });
  assert.deepEqual(await registry.invoke({ bubbleId: closed.bubbleId, generation: 1, actionId: "chat.continue" }),
    { ok: false, reason: "unknown-action" });
  registry.report({ bubbleId: closed.bubbleId, generation: 1, visible: false, expiresAt: null });
  assert.deepEqual(await registry.invoke({ bubbleId: closed.bubbleId, generation: 1, actionId: "panel.open" }),
    { ok: false, reason: "closed" });

  const reloaded = register(registry, () => "reloaded", "reloaded");
  registry.report({ bubbleId: reloaded.bubbleId, generation: 4, visible: true, expiresAt: null });
  registry.rendererReady();
  assert.deepEqual(await registry.invoke({ bubbleId: reloaded.bubbleId, generation: 4, actionId: "panel.open" }),
    { ok: false, reason: "closed" });
});

test("异步 handler 并发双击仍只执行一次，失败后也不恢复按钮", async () => {
  const registry = createBubbleActions();
  let release;
  let calls = 0;
  const pending = register(registry, async () => { calls += 1; await new Promise((resolve) => { release = resolve; }); return "ok"; });
  registry.report({ bubbleId: pending.bubbleId, generation: 3, visible: true, expiresAt: null });
  const first = registry.invoke({ bubbleId: pending.bubbleId, generation: 3, actionId: "panel.open" });
  const second = await registry.invoke({ bubbleId: pending.bubbleId, generation: 3, actionId: "panel.open" });
  assert.equal(second.reason, "consumed");
  release();
  assert.equal((await first).ok, true);
  assert.equal(calls, 1);

  const logs = [];
  const failing = createBubbleActions({ log: (line) => logs.push(line) });
  const failed = register(failing, () => { throw new Error("boom"); }, "failed");
  failing.report({ bubbleId: failed.bubbleId, generation: 1, visible: true, expiresAt: null });
  assert.deepEqual(await failing.invoke({ bubbleId: failed.bubbleId, generation: 1, actionId: "panel.open" }),
    { ok: false, reason: "handler-error" });
  assert.equal(failing.snapshot().entries[0].state, "consumed");
  assert.match(logs[0], /boom/);
});

test("拒绝非法动作键、过长 label 与非宿主 handler", () => {
  const registry = createBubbleActions();
  for (const value of [
    { id: "bad", label: "打开", handler: () => {} },
    { id: "panel.open", label: "1234567", handler: () => {} },
    { id: "panel.open", label: "打开", handler: null },
  ]) assert.equal(registry.register({ actions: [value] }).reason, "bad-action");
  assert.equal(registry.snapshot().size, 0);
});

test("注册表只回收终态，活动项不会被容量裁剪", () => {
  const registry = createBubbleActions({ maxEntries: 4 });
  for (let i = 0; i < 4; i += 1) {
    const item = register(registry, () => {}, `c${i}`);
    registry.report({ bubbleId: item.bubbleId, generation: 1, visible: false, expiresAt: null });
  }
  const active = register(registry, () => {}, "active");
  registry.report({ bubbleId: active.bubbleId, generation: 1, visible: true, expiresAt: null });
  assert.equal(registry.snapshot().entries.some((entry) => entry.bubbleId === active.bubbleId), true);
  assert.ok(registry.snapshot().size <= 4);
});

test("未展示的 issued 超过 TTL 会回收，不占满注册表，也不会阻止同 chatMessageId 重试", () => {
  let time = 1000;
  const registry = createBubbleActions({ now: () => time, maxEntries: 4 });
  for (let i = 0; i < 4; i += 1) register(registry, () => {}, `c${i}`);
  assert.equal(registry.register({ chatMessageId: "extra", actions: [action()] }).reason, "registry-busy");
  time += ISSUED_TTL_MS;
  const next = registry.register({ chatMessageId: "c0", actions: [action()] });
  assert.equal(next.ok, true);
  assert.equal(next.duplicate, false);
  assert.equal(registry.snapshot().size, 1);
  assert.equal(registry.snapshot().entries.some((entry) => entry.state === "issued"), true);
});

test("issued 到期后调用会返回 expired 而不是永远 not-active", async () => {
  let time = 5000;
  const registry = createBubbleActions({ now: () => time });
  const issued = register(registry, () => {}, "stale-issued");
  time += ISSUED_TTL_MS + 1;
  assert.deepEqual(await registry.invoke({ bubbleId: issued.bubbleId, generation: 1, actionId: "panel.open" }),
    { ok: false, reason: "expired" });
  assert.equal(registry.snapshot().size, 0);
});
