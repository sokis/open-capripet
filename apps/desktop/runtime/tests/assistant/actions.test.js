"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { runAction, availableActions } = require("../../src/assistant/actions.js");

const CFG = { actionLabels: {} };
const NOW = { getTime: () => 1000 };

function item(over = {}) {
  return {
    id: "n1", title: "测试", status: "pending", actions: ["open_url", "done"],
    history: [], url: "https://example.com", ...over,
  };
}

function ctx() {
  const calls = [];
  return {
    calls,
    open: (u) => calls.push(["open", u]),
    openPath: (p) => calls.push(["openPath", p]),
    openPanel: () => calls.push(["openPanel"]),
    addEvent: () => calls.push(["addEvent"]),
    log: () => {},
  };
}

test("open_url 只接受 http/https", () => {
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "ftp://x", "example.com"]) {
    const c = ctx();
    const r = runAction(item({ url: bad }), "open_url", c, CFG, NOW);
    assert.equal(r.ok, false, `应拒绝 ${bad}`);
    assert.equal(c.calls.length, 0, `不得打开 ${bad}`);
  }
  const c = ctx();
  const r = runAction(item(), "open_url", c, CFG, NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(c.calls[0], ["open", "https://example.com"]);
});

test("open_mail 只接受 mailto", () => {
  for (const bad of ["https://example.com", "javascript:alert(1)", "file:///tmp/x"]) {
    const c = ctx();
    const r = runAction(item({ mailto: bad }), "open_mail", c, CFG, NOW);
    assert.equal(r.ok, false, `应拒绝 ${bad}`);
    assert.equal(c.calls.length, 0);
  }
  const c = ctx();
  const r = runAction(item({ mailto: "mailto:a@b.c" }), "open_mail", c, CFG, NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(c.calls[0], ["open", "mailto:a@b.c"]);
});

test("open_file 只接受绝对路径，不接受 file:// 或裸命令", () => {
  for (const bad of ["relative/path.txt", "file:///tmp/a.txt", "~/secret", "/tmp/a\u0000b"]) {
    const c = ctx();
    const r = runAction(item({ filePath: bad, actions: ["open_file"] }), "open_file", c, CFG, NOW);
    assert.equal(r.ok, false, `应拒绝 ${JSON.stringify(bad)}`);
    assert.equal(c.calls.length, 0);
  }
  const c = ctx();
  const r = runAction(item({ filePath: "/Users/example/Documents/a.txt", actions: ["open_file"] }), "open_file", c, CFG, NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(c.calls[0], ["openPath", "/Users/example/Documents/a.txt"]);
});

test("不安全目标的打开按钮不出现在可用动作里", () => {
  const unsafe = item({ url: "javascript:alert(1)", actions: ["open_url", "done"] });
  const safe = item({ url: "https://example.com", actions: ["open_url", "done"] });
  assert.deepEqual(availableActions(unsafe, CFG).map((a) => a.type), ["done"]);
  assert.deepEqual(availableActions(safe, CFG).map((a) => a.type), ["open_url", "done"]);
});

test("没有目标的打开/文件动作不出现（点了也不会自动执行）", () => {
  const noTarget = item({ url: null, filePath: null, actions: ["open_url", "open_file", "done"] });
  assert.deepEqual(availableActions(noTarget, CFG).map((a) => a.type), ["done"]);
  const c = ctx();
  const r = runAction(noTarget, "open_file", c, CFG, NOW);
  assert.equal(r.ok, false);
  assert.equal(c.calls.length, 0);
});

test("完成后可撤销回上一个状态", () => {
  const c = ctx();
  const done = runAction(item({ status: "pending" }), "done", c, CFG, NOW);
  assert.equal(done.ok, true);
  assert.equal(done.item.status, "done");
  assert.equal(done.item.completedAt, 1000);

  const undo = runAction(done.item, "undo", c, CFG, NOW);
  assert.equal(undo.ok, true);
  assert.equal(undo.item.status, "pending");
  assert.equal(undo.item.completedAt, undefined);
});

test("没有可撤销动作时明确失败", () => {
  const r = runAction(item(), "undo", ctx(), CFG, NOW);
  assert.equal(r.ok, false);
  assert.match(r.message, /撤销/);
});

test("旧通知用 url 保存 mailto 时按钮与执行保持一致", () => {
  const legacy = item({ actions: ["open_mail"], mailto: null, url: "mailto:a@b.c" });
  assert.deepEqual(availableActions(legacy, CFG).map((a) => a.type), ["open_mail"]);
  const c = ctx();
  const r = runAction(legacy, "open_mail", c, CFG, NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(c.calls[0], ["open", "mailto:a@b.c"]);
});
