"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createWorkspace, cleanRel, MAX_WRITE_BYTES } = require("../../src/bot/workspace.js");

function tmpWs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-ws-"));
  const root = path.join(dir, "agent", "bot", "workspace");
  return { dir, root, ws: createWorkspace({ root }) };
}

describe("小桌子：相对路径与逃逸拒绝", () => {
  it("cleanRel 只接受小桌子内的相对路径", () => {
    assert.equal(cleanRel("./notes/todo.md"), "notes/todo.md");
    assert.equal(cleanRel("notes\\todo.md"), "notes/todo.md");
    for (const bad of ["../secret", "a/../../secret", "/etc/passwd", "C:\\Windows\\x", "", ".", "a\0b"]) {
      assert.throws(() => cleanRel(bad), (e) => e.code === "E_WORKSPACE_PATH", bad);
    }
  });

  it("write/read/list 在小桌子内可用，目录自动创建", () => {
    const { ws } = tmpWs();
    assert.deepEqual(ws.write("notes/todo.md", "买牛奶\n"), { ok: true, path: "notes/todo.md", bytes: 10 });
    const r = ws.read("notes/todo.md");
    assert.equal(r.content, "买牛奶\n");
    assert.equal(r.path, "notes/todo.md");
    const list = ws.list();
    assert.ok(list.entries.some((e) => e.path === "notes/todo.md"));
    assert.equal(ws.resolve("./notes/todo.md"), "notes/todo.md");
  });

  it(".. 与绝对路径即使存在也不能读/写小桌子外的文件", () => {
    const { dir, ws } = tmpWs();
    fs.mkdirSync(ws.root, { recursive: true });
    fs.writeFileSync(path.join(dir, "secret.txt"), "TOP-SECRET", "utf8");
    for (const bad of ["../../secret.txt", "../../../secret.txt", path.join(dir, "secret.txt")]) {
      assert.throws(() => ws.read(bad), (e) => e.code === "E_WORKSPACE_PATH", bad);
      assert.throws(() => ws.write(bad, "pwned"), (e) => e.code === "E_WORKSPACE_PATH", bad);
    }
    assert.equal(fs.readFileSync(path.join(dir, "secret.txt"), "utf8"), "TOP-SECRET");
  });

  it("符号链接逃逸（文件或目录）被拒", () => {
    const { dir, ws } = tmpWs();
    fs.mkdirSync(ws.root, { recursive: true });
    const outside = path.join(dir, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "secret.txt"), "secret", "utf8");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(ws.root, "link.txt"));
    fs.symlinkSync(outside, path.join(ws.root, "outdir"));
    assert.throws(() => ws.read("link.txt"), (e) => e.code === "E_WORKSPACE_PATH");
    assert.throws(() => ws.write("link.txt", "x"), (e) => e.code === "E_WORKSPACE_PATH");
    assert.throws(() => ws.read("outdir/secret.txt"), (e) => e.code === "E_WORKSPACE_PATH");
    assert.throws(() => ws.write("outdir/new.txt", "x"), (e) => e.code === "E_WORKSPACE_PATH");
    assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "secret");
  });

  it("超出写入大小上限会拒绝，已有文件不受影响", () => {
    const { ws } = tmpWs();
    ws.write("a.txt", "keep");
    assert.throws(() => ws.write("a.txt", "x".repeat(MAX_WRITE_BYTES + 1)), (e) => e.code === "E_WORKSPACE_TOO_LARGE");
    assert.equal(ws.read("a.txt").content, "keep");
  });
});
