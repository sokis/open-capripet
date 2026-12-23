"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  createUserFolders, normalizeRel, MAX_FOLDERS, MAX_LIST, MAX_READ_BYTES,
} = require("../../src/bot/user-folders.js");

const FIXED_NOW = 1700000000000;

function tmpDir(t, prefix = "bot-folders-") {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  if (t && typeof t.after === "function") t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t, extra = {}) {
  const base = tmpDir(t);
  const userData = path.join(base, "userData");
  const approved = path.join(base, "approved");
  fs.mkdirSync(approved, { recursive: true });
  const logs = [];
  const folders = createUserFolders({
    userData,
    log: (m) => logs.push(String(m)),
    now: () => FIXED_NOW,
    ...extra,
  });
  return { base, userData, approved, logs, folders, file: folders.file };
}

describe("用户文件夹：登记表", () => {
  it("add 登记真实路径并落盘 0600；重复（含软链别名）返回 duplicate；remove 后重载消失", (t) => {
    const { approved, folders, userData, logs, file } = setup(t);
    assert.equal(file, path.join(userData, "agent", "user-folders.json"));
    assert.equal(path.isAbsolute(file), true);
    assert.deepEqual(logs, [], "没有登记文件时不打日志");

    const r = folders.add(approved);
    assert.equal(r.ok, true);
    assert.equal(r.folder.path, approved);
    assert.equal(r.folder.name, "approved");
    assert.equal(r.folder.addedAt, FIXED_NOW);
    assert.match(r.folder.id, /^f[0-9a-z]+-[0-9a-z]+$/);
    assert.deepEqual(folders.list(), [r.folder]);
    assert.deepEqual(folders.state(), { version: 1, folders: [r.folder] });
    assert.deepEqual(folders.get(r.folder.id), r.folder);
    assert.equal(folders.get("nope"), null);

    // 落盘位置 / 内容 / 权限 / 无残留 tmp
    const disk = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(disk, { version: 1, folders: [r.folder] });
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["user-folders.json"]);

    // 重载仍在
    const again = createUserFolders({ userData, log: () => {} });
    assert.deepEqual(again.list(), [r.folder]);
    assert.deepEqual(again.state(), { version: 1, folders: [r.folder] });

    // 同一路径 / 指向同一目录的软链 → ok + duplicate，不新增
    const dup = folders.add(approved);
    assert.equal(dup.ok, true);
    assert.equal(dup.duplicate, true);
    assert.equal(dup.folder.id, r.folder.id);
    const alias = path.join(path.dirname(approved), "alias");
    fs.symlinkSync(approved, alias);
    const dup2 = folders.add(alias);
    assert.equal(dup2.duplicate, true);
    assert.equal(dup2.folder.id, r.folder.id);
    assert.equal(folders.list().length, 1);

    // list/state/get 都是副本，改不到内部
    const copy = folders.list();
    copy[0].name = "changed";
    copy.push({ id: "x" });
    const state = folders.state();
    state.folders[0].path = "/nope";
    folders.get(r.folder.id).name = "changed-again";
    assert.equal(folders.get(r.folder.id).name, "approved");
    assert.equal(folders.get(r.folder.id).path, approved);
    assert.equal(folders.list().length, 1);

    // remove 落盘
    assert.deepEqual(folders.remove(r.folder.id), { ok: true });
    assert.deepEqual(folders.list(), []);
    assert.deepEqual(createUserFolders({ userData }).list(), []);
    assert.equal(folders.remove(r.folder.id).error, "E_NOT_FOUND");
    assert.equal(folders.remove("nope").error, "E_NOT_FOUND");
    assert.equal(folders.remove(null).error, "E_NOT_FOUND");
  });

  it("add 拒绝非字符串 / 空 / NUL / 不存在 / 文件；根目录与带尾斜杠的路径可登记", (t) => {
    const { base, approved, folders } = setup(t);
    const plain = path.join(base, "plain.txt");
    fs.writeFileSync(plain, "x");
    for (const bad of [null, undefined, 123, {}, [], "", "   ", `x\0y`]) {
      const r = folders.add(bad);
      assert.equal(r.ok, false, `应拒绝 ${String(bad)}`);
      assert.equal(r.error, "E_FOLDER_BAD", `应报 E_FOLDER_BAD：${String(bad)}`);
    }
    assert.equal(folders.list().length, 0);
    assert.equal(folders.add(path.join(base, "missing")).error, "E_FOLDER_NOT_DIR");
    assert.equal(folders.add(plain).error, "E_FOLDER_NOT_DIR");
    assert.equal(folders.list().length, 0, "失败的 add 不往登记表里写");

    // 带尾斜杠 → 存真实路径
    const r = folders.add(approved + path.sep);
    assert.equal(r.ok, true);
    assert.equal(r.folder.path, approved);
    assert.equal(r.folder.name, "approved");

    // 根目录：basename 为空时 name 回退为路径本身；相对路径按 cwd 解析后登记真实路径
    const root = folders.add("/");
    assert.equal(root.ok, true);
    assert.equal(root.folder.path, "/");
    assert.equal(root.folder.name, "/");
    assert.equal(folders.remove(root.folder.id).ok, true);
    const rel = folders.add(path.relative(process.cwd(), approved));
    assert.equal(rel.ok, true);
    assert.equal(rel.folder.path, approved);
  });

  it("最多 10 个；已登记的重复项仍返回 duplicate，不占新名额，且重载保持上限", (t) => {
    const { base, folders, userData } = setup(t);
    const dirs = [];
    for (let i = 0; i <= MAX_FOLDERS; i++) {
      const d = path.join(base, `folder-${i}`);
      fs.mkdirSync(d);
      dirs.push(d);
    }
    const ids = [];
    for (let i = 0; i < MAX_FOLDERS; i++) {
      const r = folders.add(dirs[i]);
      assert.equal(r.ok, true, `第 ${i + 1} 个应成功`);
      ids.push(r.folder.id);
    }
    assert.equal(new Set(ids).size, MAX_FOLDERS, "id 各不相同");
    assert.equal(folders.list().length, MAX_FOLDERS);

    const over = folders.add(dirs[MAX_FOLDERS]);
    assert.equal(over.ok, false);
    assert.equal(over.error, "E_FOLDER_LIMIT");
    assert.equal(folders.list().length, MAX_FOLDERS);

    const dup = folders.add(dirs[0]);
    assert.equal(dup.ok, true);
    assert.equal(dup.duplicate, true);
    assert.equal(dup.folder.id, ids[0]);
    assert.equal(folders.list().length, MAX_FOLDERS);

    assert.equal(createUserFolders({ userData }).list().length, MAX_FOLDERS);
    // 删除一个后又能添加
    assert.equal(folders.remove(ids[0]).ok, true);
    assert.equal(folders.add(dirs[MAX_FOLDERS]).ok, true);
    assert.equal(folders.list().length, MAX_FOLDERS);
  });
});

describe("用户文件夹：listDir / readText", () => {
  it("listDir 只列一层、目录优先再按名排序；内部软链可用、逃逸软链不出现；rel 能直接喂给 readText", (t) => {
    const { base, approved, folders } = setup(t);
    const outside = path.join(base, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "secret.txt"), "TOP-SECRET");
    fs.mkdirSync(path.join(approved, "sub", "deep"), { recursive: true });
    fs.mkdirSync(path.join(approved, "empty-dir"));
    fs.writeFileSync(path.join(approved, "a.txt"), "A");
    fs.writeFileSync(path.join(approved, "b.txt"), "B");
    fs.writeFileSync(path.join(approved, ".hidden"), "H");
    fs.writeFileSync(path.join(approved, "note.md"), "hello");
    fs.writeFileSync(path.join(approved, "big.bin"), Buffer.from([0x41, 0x00, 0x42]));
    fs.writeFileSync(path.join(approved, "sub", "c.txt"), "C");
    fs.writeFileSync(path.join(approved, "sub", "deep", "d.txt"), "D");
    fs.symlinkSync(path.join(approved, "a.txt"), path.join(approved, "in-link.txt"));
    fs.symlinkSync(path.join(approved, "sub"), path.join(approved, "in-dir"));
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(approved, "out-link.txt"));
    fs.symlinkSync(outside, path.join(approved, "out-dir"));

    const { folder } = folders.add(approved);
    const rootList = folders.listDir(folder.id);
    assert.equal(rootList.ok, true);
    assert.deepEqual(rootList.folder, { id: folder.id, name: "approved" });
    assert.equal(rootList.path, "");
    assert.equal(rootList.truncated, false);
    assert.deepEqual(rootList.entries.map((e) => [e.name, e.type, e.size]), [
      ["empty-dir", "dir", 0],
      ["in-dir", "dir", 0],
      ["sub", "dir", 0],
      [".hidden", "file", 1],
      ["a.txt", "file", 1],
      ["b.txt", "file", 1],
      ["big.bin", "file", 3],
      ["in-link.txt", "file", 1],
      ["note.md", "file", 5],
    ]);
    assert.equal(rootList.entries.some((e) => e.name === "out-link.txt" || e.name === "out-dir"), false, "逃逸软链不进列表");

    // 子目录：rel 带父路径，可直接 readText
    const subList = folders.listDir(folder.id, "sub");
    assert.equal(subList.ok, true);
    assert.equal(subList.path, "sub");
    assert.deepEqual(subList.entries.map((e) => [e.name, e.type, e.rel]), [
      ["deep", "dir", "sub/deep"],
      ["c.txt", "file", "sub/c.txt"],
    ]);
    const cEntry = subList.entries.find((e) => e.name === "c.txt");
    assert.deepEqual(folders.readText(folder.id, cEntry.rel), {
      ok: true,
      folder: { id: folder.id, name: "approved" },
      path: "sub/c.txt",
      name: "c.txt",
      text: "C",
      bytes: 1,
      truncated: false,
    });

    // 非递归：sub 里只有 deep 与 c.txt；deep 里只有 d.txt
    assert.deepEqual(folders.listDir(folder.id, "sub/deep").entries.map((e) => e.rel), ["sub/deep/d.txt"]);
    assert.equal(folders.listDir(folder.id, "sub/deep").entries[0].type, "file");

    // 内部软链（文件与目录）照常列、照常读
    assert.equal(folders.readText(folder.id, "in-link.txt").text, "A");
    assert.equal(folders.readText(folder.id, "in-dir/c.txt").text, "C");
    assert.deepEqual(folders.listDir(folder.id, "in-dir").entries.map((e) => e.rel), ["in-dir/deep", "in-dir/c.txt"]);

    // ./、尾斜杠、反斜杠都能规整
    assert.equal(folders.listDir(folder.id, "./sub/").path, "sub");
    assert.equal(folders.listDir(folder.id, "sub\\deep").entries[0].rel, "sub/deep/d.txt");
    assert.equal(folders.readText(folder.id, "sub\\c.txt").text, "C");

    // 给模型的结果里不能出现绝对根路径
    for (const res of [rootList, subList, folders.readText(folder.id, "sub/c.txt")]) {
      assert.equal(JSON.stringify(res).includes(approved), false, "不能回传绝对路径");
      assert.equal(JSON.stringify(res).includes(base), false);
    }
  });

  it("相对路径拒绝 .. / 绝对路径 / 盘符 / NUL；未知 id、缺失项、类型不符各有错误码", (t) => {
    const { approved, folders } = setup(t);
    fs.writeFileSync(path.join(approved, "a.txt"), "A");
    fs.mkdirSync(path.join(approved, "sub"));
    const { folder } = folders.add(approved);
    for (const bad of [
      "../x", "a/../../x", "..", "sub/../..", "/etc/passwd",
      "C:/Windows/win.ini", "C:\\Windows\\x", "\\\\server\\share", "a\0b", 42, {},
    ]) {
      assert.equal(folders.listDir(folder.id, bad).error, "E_FOLDER_BAD", `listDir: ${String(bad)}`);
      assert.equal(folders.readText(folder.id, bad).error, "E_FOLDER_BAD", `readText: ${String(bad)}`);
    }
    assert.equal(folders.listDir("missing-id").error, "E_FOLDER_NOT_FOUND");
    assert.equal(folders.readText("missing-id", "a.txt").error, "E_FOLDER_NOT_FOUND");
    assert.equal(folders.listDir(folder.id, "nope").error, "E_FOLDER_NOT_FOUND");
    assert.equal(folders.readText(folder.id, "nope.txt").error, "E_FOLDER_NOT_FOUND");
    assert.equal(folders.readText(folder.id, "").error, "E_FOLDER_NOT_FILE");
    assert.equal(folders.readText(folder.id, "sub").error, "E_FOLDER_NOT_FILE");
    assert.equal(folders.listDir(folder.id, "a.txt").error, "E_FOLDER_NOT_DIR");

    // 空串 / "." / "./" = 根目录
    assert.equal(folders.listDir(folder.id).ok, true);
    assert.equal(folders.listDir(folder.id, "").ok, true);
    assert.equal(folders.listDir(folder.id, ".").ok, true);
    assert.equal(folders.readText(folder.id, "./a.txt").text, "A");

    // normalizeRel 纯函数
    assert.equal(normalizeRel("./a//b/./c"), "a/b/c");
    assert.equal(normalizeRel("a\\b"), "a/b");
    assert.equal(normalizeRel(""), "");
    assert.equal(normalizeRel(undefined), "");
    for (const bad of ["../x", "/abs", "C:\\x", "a\0b", 7]) {
      assert.throws(() => normalizeRel(bad), (e) => e.code === "E_FOLDER_BAD", String(bad));
    }
  });

  it("符号链接逃逸（文件 / 目录）报 E_FOLDER_ESCAPE；根被换软链或移走时拒绝继续用", (t) => {
    const { base, approved, folders } = setup(t);
    const outside = path.join(base, "outside");
    fs.mkdirSync(path.join(outside, "deep"), { recursive: true });
    fs.writeFileSync(path.join(outside, "secret.txt"), "TOP-SECRET");
    fs.writeFileSync(path.join(approved, "ok.txt"), "OK");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(approved, "link.txt"));
    fs.symlinkSync(outside, path.join(approved, "outdir"));
    const { folder } = folders.add(approved);

    const escape = folders.readText(folder.id, "link.txt");
    assert.equal(escape.ok, false);
    assert.equal(escape.error, "E_FOLDER_ESCAPE");
    assert.equal(JSON.stringify(escape).includes("TOP-SECRET"), false);
    assert.equal(folders.readText(folder.id, "outdir/secret.txt").error, "E_FOLDER_ESCAPE");
    assert.equal(folders.readText(folder.id, "outdir/deep").error, "E_FOLDER_ESCAPE");
    assert.equal(folders.listDir(folder.id, "outdir").error, "E_FOLDER_ESCAPE");
    assert.deepEqual(folders.listDir(folder.id).entries.map((e) => e.name), ["ok.txt"]);

    // 根目录被换成指向外部的软链：不能再访问
    const moved = approved + "-moved";
    fs.renameSync(approved, moved);
    fs.symlinkSync(outside, approved);
    assert.equal(folders.listDir(folder.id).error, "E_FOLDER_ESCAPE");
    assert.equal(folders.readText(folder.id, "secret.txt").error, "E_FOLDER_ESCAPE");

    // 根被删掉：E_FOLDER_NOT_FOUND（登记保留）
    fs.unlinkSync(approved);
    assert.equal(folders.listDir(folder.id).error, "E_FOLDER_NOT_FOUND");
    assert.equal(folders.readText(folder.id, "ok.txt").error, "E_FOLDER_NOT_FOUND");
    assert.equal(folders.list().length, 1, "缺根的登记不自动删除");

    // 目录放回原处后恢复可用
    fs.renameSync(moved, approved);
    assert.deepEqual(folders.listDir(folder.id).entries.map((e) => e.name), ["ok.txt"]);
  });

  it("listDir 每层最多 200 项并置 truncated；恰好 200 不算截断；不递归", (t) => {
    const { approved, folders } = setup(t);
    fs.mkdirSync(path.join(approved, "many"));
    fs.mkdirSync(path.join(approved, "exact"));
    fs.mkdirSync(path.join(approved, "nested", "deeper", "deepest"), { recursive: true });
    fs.writeFileSync(path.join(approved, "nested", "deeper", "deepest", "leaf.txt"), "leaf");
    for (let i = 0; i < 205; i++) fs.writeFileSync(path.join(approved, "many", `file-${String(i).padStart(3, "0")}.txt`), "x");
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(approved, "exact", `file-${String(i).padStart(3, "0")}.txt`), "x");
    const { folder } = folders.add(approved);

    const many = folders.listDir(folder.id, "many");
    assert.equal(many.ok, true);
    assert.equal(many.entries.length, MAX_LIST);
    assert.equal(many.truncated, true);
    assert.equal(many.entries[0].name, "file-000.txt");
    assert.equal(many.entries[199].name, "file-199.txt");
    assert.equal(many.entries.some((e) => e.name === "file-200.txt"), false);

    const exact = folders.listDir(folder.id, "exact");
    assert.equal(exact.entries.length, MAX_LIST);
    assert.equal(exact.truncated, false);

    const nested = folders.listDir(folder.id, "nested");
    assert.deepEqual(nested.entries, [{ name: "deeper", rel: "nested/deeper", type: "dir", size: 0 }]);
    assert.equal(nested.truncated, false);
  });

  it("readText：UTF-8 文本、空文件、128KB 边界、二进制与缺失", (t) => {
    const { approved, folders } = setup(t);
    fs.mkdirSync(path.join(approved, "notes"));
    const text = "第一行\nsecond line\n";
    fs.writeFileSync(path.join(approved, "notes", "readme.txt"), text, "utf8");
    fs.writeFileSync(path.join(approved, "empty.txt"), "");
    fs.writeFileSync(path.join(approved, "exact.txt"), "x".repeat(MAX_READ_BYTES));
    fs.writeFileSync(path.join(approved, "over.txt"), "x".repeat(MAX_READ_BYTES + 1));
    fs.writeFileSync(path.join(approved, "bin.dat"), Buffer.from([0x41, 0x00, 0x42, 0xff]));
    const { folder } = folders.add(approved);

    const r = folders.readText(folder.id, "notes/readme.txt");
    assert.deepEqual(r, {
      ok: true,
      folder: { id: folder.id, name: "approved" },
      path: "notes/readme.txt",
      name: "readme.txt",
      text,
      bytes: Buffer.byteLength(text),
      truncated: false,
    });
    const empty = folders.readText(folder.id, "empty.txt");
    assert.equal(empty.ok, true);
    assert.equal(empty.text, "");
    assert.equal(empty.bytes, 0);

    const exact = folders.readText(folder.id, "exact.txt");
    assert.equal(exact.ok, true);
    assert.equal(exact.bytes, MAX_READ_BYTES);
    assert.equal(exact.text.length, MAX_READ_BYTES);
    assert.equal(exact.truncated, false);

    const over = folders.readText(folder.id, "over.txt");
    assert.equal(over.ok, false);
    assert.equal(over.error, "E_FOLDER_TOO_LARGE");
    const bin = folders.readText(folder.id, "bin.dat");
    assert.equal(bin.ok, false);
    assert.equal(bin.error, "E_FOLDER_BINARY");
    assert.equal(folders.readText(folder.id, "missing.txt").error, "E_FOLDER_NOT_FOUND");

    for (const res of [r, empty, exact, over, bin]) {
      assert.equal(JSON.stringify(res).includes(approved), false, "错误与结果都不带绝对路径");
    }
  });
});

describe("用户文件夹：持久化容错", () => {
  it("坏 JSON / 坏版本 / 坏 shapes → 空列表并留日志；之后仍可正常 add", (t) => {
    const { userData, approved } = setup(t);
    const file = path.join(userData, "agent", "user-folders.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });

    fs.writeFileSync(file, "{not json", "utf8");
    const logs1 = [];
    const f1 = createUserFolders({ userData, log: (m) => logs1.push(m) });
    assert.deepEqual(f1.list(), []);
    assert.ok(logs1.some((m) => m.includes("按空数据继续")), "损坏文件要留日志");
    assert.equal(f1.state().version, 1);

    // 坏文件会被下一次成功写入覆盖为合法数据
    const added = f1.add(approved);
    assert.equal(added.ok, true);
    assert.equal(createUserFolders({ userData }).list().length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).folders.length, 1);

    for (const bad of [
      '{"version":2,"folders":[]}',
      '{"version":1,"folders":"nope"}',
      "[]",
      "null",
      '{"folders":[]}',
    ]) {
      fs.writeFileSync(file, bad, "utf8");
      const logs = [];
      const f = createUserFolders({ userData, log: (m) => logs.push(m) });
      assert.deepEqual(f.list(), [], bad);
      assert.ok(logs.some((m) => m.includes("按空数据继续")), `应记录坏格式：${bad}`);
    }
  });

  it("载入时逐条校验：丢弃坏形状/重复 id/重复路径/超出上限的记录；缺根条目保留，访问时报 NOT_FOUND", (t) => {
    const { base, userData, approved } = setup(t);
    const file = path.join(userData, "agent", "user-folders.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const gone = path.join(base, "gone-folder");
    const raw = {
      version: 1,
      folders: [
        { id: "f-ok", name: "approved", path: approved, addedAt: 100 },
        { id: "", name: "empty-id", path: approved, addedAt: 100 },
        { id: "f-rel", name: "relative", path: "relative/path", addedAt: 100 },
        { id: "f-gone", name: "gone", path: gone, addedAt: 200 },
        null,
        { id: "f-ok", name: "dup-id", path: base, addedAt: 100 },
        { id: "f-dup-path", name: "dup-path", path: approved, addedAt: 100 },
      ],
    };
    fs.writeFileSync(file, JSON.stringify(raw), "utf8");
    const logs = [];
    const f = createUserFolders({ userData, log: (m) => logs.push(m) });
    assert.deepEqual(f.list().map((x) => x.id), ["f-ok", "f-gone"]);
    assert.equal(f.list()[0].path, approved);
    assert.equal(f.list()[1].path, gone);
    assert.ok(logs.some((m) => m.includes("无效记录")));
    assert.equal(f.listDir("f-gone").error, "E_FOLDER_NOT_FOUND");
    assert.equal(f.listDir("f-ok").ok, true);

    // 删掉缺根条目后重新落盘，重载就是干净的一份
    assert.equal(f.remove("f-gone").ok, true);
    assert.deepEqual(createUserFolders({ userData }).list().map((x) => x.id), ["f-ok"]);

    // 文件里写了超过 10 条：只取前 10
    const many = [];
    for (let i = 0; i < 12; i++) many.push({ id: `f-${i}`, name: `n${i}`, path: path.join(base, `p${i}`), addedAt: 1 });
    fs.writeFileSync(file, JSON.stringify({ version: 1, folders: many }), "utf8");
    const f10 = createUserFolders({ userData, log: () => {} });
    assert.equal(f10.list().length, MAX_FOLDERS);
    assert.equal(f10.list()[0].id, "f-0");
    assert.equal(f10.list()[9].id, "f-9");
  });
});
