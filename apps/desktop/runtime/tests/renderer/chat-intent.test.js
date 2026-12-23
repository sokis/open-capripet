"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../src/renderer/chat.js"), "utf8");

function make(target = null) {
  const window = {};
  const input = { focused: 0, focus() { this.focused += 1; } };
  let lastSelector = null;
  const document = {
    querySelectorAll: (selector) => {
      lastSelector = selector;
      return selector === "#chat-log .chat-msg.assistant[data-message-id]" && target ? [target] : [];
    },
  };
  const context = { window, document };
  vm.runInNewContext(source, context);
  const S = { chat: [] };
  const ui = window.createChatUI({
    api: {}, S, $: (selector) => selector === "#chat-input" ? input : null,
    esc: String, say: () => {}, openSettings: () => {},
  });
  return { ui, input, selector: () => lastSelector };
}

test("看全文按真实 data-message-id 定位，不拼接不可信选择器", () => {
  const target = {
    dataset: { messageId: "message-42" },
    scrolled: 0,
    scrollIntoView(options) { this.scrolled += 1; this.options = options; },
  };
  const { ui, input, selector } = make(target);
  ui.navigate({ view: "care", messageId: "message-42", focusInput: false });
  assert.equal(target.scrolled, 1);
  assert.equal(target.options.block, "center");
  assert.equal(input.focused, 0);
  assert.ok(selector().includes(".chat-msg.assistant"), "只能用 assistant 行，用户消息与回复共用一个 chatMessageId");
});

test("继续对话聚焦真实 chat-input", () => {
  const target = { dataset: { messageId: "c1" }, scrollIntoView: () => {} };
  const { ui, input } = make(target);
  ui.navigate({ view: "care", messageId: "c1", focusInput: true });
  assert.equal(input.focused, 1);
});

test("用户消息与回复同 id 时，看全文滚动的是回复而不是用户消息", () => {
  const mkRow = (role) => {
    const row = { role, dataset: { messageId: "c1" }, scrolled: 0, scrollIntoView() { this.scrolled += 1; } };
    return row;
  };
  const user = mkRow("user");
  const assistant = mkRow("assistant");
  const rows = [user, assistant];
  const window = {};
  const input = { focused: 0, focus() { this.focused += 1; } };
  const document = {
    querySelectorAll: (selector) => selector.includes(".chat-msg.assistant")
      ? rows.filter((row) => row.role === "assistant") : rows,
  };
  const context = { window, document };
  vm.runInNewContext(source, context);
  const ui = window.createChatUI({
    api: {}, S: { chat: [] }, $: (selector) => selector === "#chat-input" ? input : null,
    esc: String, say: () => {}, openSettings: () => {},
  });
  ui.navigate({ view: "care", messageId: "c1", focusInput: false });
  assert.equal(assistant.scrolled, 1);
  assert.equal(user.scrolled, 0);
});
