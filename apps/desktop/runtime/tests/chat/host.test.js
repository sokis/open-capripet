"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChatHost } = require("../../src/chat/host.js");

function make() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-host-"));
  const pushed = [];
  const broadcasts = [];
  const host = createChatHost({
    userData: dir,
    log: () => {},
    pushPanel: (channel, payload) => pushed.push([channel, payload]),
    broadcast: (topic, payload) => { broadcasts.push([topic, payload]); return 1; },
    now: () => 1700000000000,
  });
  return { host, pushed, broadcasts, dir };
}

test("send 追加 user、推面板、广播只带本轮输入（上下文归插件）", () => {
  const { host, pushed, broadcasts } = make();
  const r = host.send("  你好  ");
  assert.equal(r.ok, true);
  assert.equal(pushed[0][0], "chat:stream");
  assert.equal(pushed[0][1].role, "user");
  assert.equal(pushed[0][1].text, "你好");
  assert.equal(broadcasts[0][0], "plugin.host.chat");
  assert.deepEqual(Object.keys(broadcasts[0][1]).sort(), ["id", "text"]);
  assert.equal(broadcasts[0][1].text, "你好");
});

test("send：上一轮还在跑时走 steerRun 插话，沿用当前 chat id，不再广播新回合", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-host-steer-"));
  const pushed = [];
  const broadcasts = [];
  const steered = [];
  const host = createChatHost({
    userData: dir, log: () => {}, now: () => 1700000000000,
    pushPanel: (channel, payload) => pushed.push([channel, payload]),
    broadcast: (topic, payload) => { broadcasts.push([topic, payload]); return 1; },
    steerRun: (text) => { steered.push(text); return { ok: true, steered: true, id: "c1-old" }; },
  });
  const r = host.send("  顺便把这个也办了  ");
  assert.equal(r.ok, true);
  assert.equal(r.steered, true);
  assert.deepEqual(steered, ["顺便把这个也办了"]);
  assert.equal(broadcasts.length, 0, "插话不另起插件回合");
  const user = pushed.find((p) => p[0] === "chat:stream" && p[1].role === "user");
  assert.equal(user[1].id, "c1-old", "用户消息沿用当前 run 的 chat id，等待态才能在同一 id 收尾");
  assert.equal(user[1].steered, true);
  assert.equal(user[1].text, "顺便把这个也办了");
  assert.equal(host.snapshot().messages.length, 1);
});

test("send：steerRun 不可用 / 返回非 ok 时退回正常广播与排队", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-host-steer2-"));
  const broadcasts = [];
  let calls = 0;
  const host = createChatHost({
    userData: dir, log: () => {}, now: () => 1700000000000,
    pushPanel: () => {}, broadcast: (topic, payload) => { broadcasts.push([topic, payload]); return 1; },
    steerRun: () => { calls += 1; return { ok: false, code: "E_NO_ACTIVE_RUN" }; },
  });
  const r = host.send("新的一句");
  assert.equal(r.ok, true);
  assert.equal(r.steered, undefined);
  assert.equal(calls, 1);
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0][0], "plugin.host.chat");
});

test("push 只接受 chat 通道，写入 assistant 镜像并推面板", () => {
  const { host, pushed } = make();
  const ok = host.push({ channel: "chat", payload: { id: "c1", role: "assistant", text: "在呢" } });
  assert.equal(ok.ok, true);
  assert.equal(pushed[pushed.length - 1][1].text, "在呢");
  const bad = host.push({ channel: "nope", payload: { text: "x" } });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "E_UI_CHANNEL");
  const empty = host.push({ channel: "chat", payload: { text: "  " } });
  assert.equal(empty.ok, false);
});

test("没有插件接单时给出可理解的兜底回复", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-host-"));
  const pushed = [];
  const host = createChatHost({
    userData: dir, log: () => {},
    pushPanel: (c, p) => pushed.push([c, p]),
    broadcast: () => 0,
    now: () => 1,
  });
  host.send("在吗");
  const last = pushed[pushed.length - 1][1];
  assert.equal(last.role, "assistant");
  assert.match(last.text, /ai-companion/);
});

test("clear 清空历史、落盘并广播插件清空事件", () => {
  const { host, dir, broadcasts } = make();
  host.send("x");
  assert.equal(host.send("   ").ok, false);
  host.clear();
  assert.equal(host.snapshot().messages.length, 0);
  assert.equal(broadcasts[broadcasts.length - 1][0], "plugin.host.chat.clear");
  const file = path.join(dir, "chat-history.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), []);
});


test("assistant 回复把稳定 id 传给气泡，并在历史快照中保留", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-host-id-"));
  const replies = [];
  const host = createChatHost({
    userData: dir, log: () => {}, pushPanel: () => {}, broadcast: () => 1,
    onReply: (text, id) => replies.push({ text, id }), now: () => 1700000000000,
  });
  host.push({ channel: "chat", payload: { id: "c42", role: "assistant", text: "完整回复" } });
  assert.deepEqual(replies, [{ text: "完整回复", id: "c42" }]);
  assert.equal(host.snapshot().messages[0].id, "c42");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "chat-history.json"), "utf8"))[0].id, "c42");
});

test("assistant 回复缺少 id 时由宿主生成，不把空身份交给动作闭环", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-host-generated-id-"));
  const replies = [];
  const host = createChatHost({
    userData: dir, log: () => {}, pushPanel: () => {}, broadcast: () => 1,
    onReply: (_text, id) => replies.push(id), now: () => 7,
  });
  host.push({ channel: "chat", payload: { role: "assistant", text: "回复" } });
  assert.equal(replies.length, 1);
  assert.match(replies[0], /^m1-7$/);
});
