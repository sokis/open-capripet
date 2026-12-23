"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createReplyPresenter } = require("../../src/chat/reply-presenter.js");
const { createBubbleActions } = require("../../src/host/bubble-actions.js");

function make({ open = false, failRegister = false } = {}) {
  const sent = [];
  const navigation = [];
  const registry = createBubbleActions();
  const bubbleActions = failRegister ? { register: () => ({ ok: false, reason: "test-failure" }) } : registry;
  const presenter = createReplyPresenter({
    pushPet: (channel, payload) => sent.push({ channel, payload }),
    sessionOpen: () => open,
    showPanelIntent: (intent) => { navigation.push(intent); return { ok: true }; },
    bubbleActions,
    log: () => {},
  });
  return { presenter, sent, navigation, registry };
}

test("面板或快捷输入可见时保留首句摘要，但不附动作", () => {
  const { presenter, sent, registry } = make({ open: true });
  assert.equal(presenter.reply("第一句。第二句。", "c1"), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.text, "第一句。");
  assert.equal(sent[0].payload.chatMessageId, "c1");
  assert.equal(sent[0].payload.actions, undefined);
  assert.equal(registry.snapshot().size, 0);
});

test("面板收起时注册继续对话与阅读全文，终态和晚到流式只展示一次", () => {
  const { presenter, sent, registry } = make();
  assert.equal(presenter.allowStream("c1"), true);
  assert.equal(presenter.reply("第一句。第二句。", "c1"), true);
  assert.equal(presenter.allowStream("c1"), false);
  assert.equal(presenter.reply("第一句。第二句。", "c1"), false);
  assert.equal(sent.length, 1);
  const toast = sent[0].payload;
  assert.equal(toast.bubbleId, "h:1");
  assert.deepEqual(toast.actions.map((a) => a.id), ["chat.continue", "panel.open"]);
  assert.deepEqual(toast.actions.map((a) => a.label), ["继续对话", "阅读全文"]);
  assert.equal(JSON.stringify(toast).includes("handler"), false);
  assert.equal(registry.snapshot().entries[0].state, "issued");
});

test("继续对话聚焦输入，看全文只定位同一 chatMessageId", async () => {
  for (const [actionId, focusInput] of [["chat.continue", true], ["panel.open", false]]) {
    const { presenter, sent, navigation, registry } = make();
    presenter.reply("完整回复", "message-42");
    const bubbleId = sent[0].payload.bubbleId;
    registry.report({ bubbleId, generation: 9, visible: true, expiresAt: null });
    const result = await registry.invoke({ bubbleId, generation: 9, actionId });
    assert.equal(result.ok, true);
    assert.deepEqual(navigation, [{ view: "care", messageId: "message-42", focusInput }]);
  }
});

test("动作不可用时降级为普通摘要，不伪造按钮", () => {
  const { presenter, sent } = make({ failRegister: true });
  assert.equal(presenter.reply("仍然可读", "c1"), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.text, "仍然可读");
  assert.equal(sent[0].payload.actions, undefined);
  assert.equal(sent[0].payload.bubbleId, undefined);
});

test("缺失业务 id 时保留普通摘要，重复终态不重复弹气泡", () => {
  const { presenter, sent } = make();
  presenter.reply("没有 id", "");
  assert.equal(sent[0].payload.actions, undefined);
  presenter.reply("一次", "same");
  presenter.reply("一次", "same");
  assert.equal(sent.length, 2);
});