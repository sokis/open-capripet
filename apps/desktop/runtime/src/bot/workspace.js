// bot/workspace.js — Bot 的「小桌子」：<userData>/agent/bot/workspace/ 的有界读写。
// 只能通过 workspace_* 工具访问；绝对路径、..、符号链接逃逸都会被拒。
"use strict";
const fs = require("fs");
const path = require("path");

const MAX_READ_BYTES = 128 * 1024;
const MAX_WRITE_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 200;
const MAX_LIST = 100;
const MAX_REL = 240;

function fail(code, message) {
  return Object.assign(new Error(message || code), { code });
}

/** 只接受小桌子内的相对路径；返回去掉 ./ 的规范形式。 */
function cleanRel(input) {
  if (typeof input !== "string" || !input.trim()) throw fail("E_WORKSPACE_PATH", "需要小桌子内的相对路径");
  const raw = input.trim().replace(/\\/g, "/");
  if (raw.length > MAX_REL || raw.includes("\0")) throw fail("E_WORKSPACE_PATH", "路径不合法");
  if (raw.startsWith("/") || /^[A-Za-z]:\//.test(raw)) throw fail("E_WORKSPACE_PATH", "只能使用小桌子内的相对路径");
  const parts = raw.split("/");
  if (parts.some((p) => p === "..")) throw fail("E_WORKSPACE_PATH", "不能离开小桌子");
  const rel = parts.filter((p) => p && p !== ".").join("/");
  if (!rel) throw fail("E_WORKSPACE_PATH", "不能直接操作小桌子目录");
  return rel;
}

function createWorkspace({ root, log = () => {} }) {
  const rootAbs = path.resolve(String(root));

  function ensureRoot() { fs.mkdirSync(rootAbs, { recursive: true }); }
  function realRoot() { ensureRoot(); return fs.realpathSync(rootAbs); }

  function assertInside(abs) {
    const rr = realRoot();
    if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
      throw fail("E_WORKSPACE_PATH", "不能访问小桌子外的文件");
    }
    // 最近的已存在祖先的真实路径仍必须在小桌子内；这挡住目录/文件符号链接逃逸。
    let cur = abs;
    for (let i = 0; i < 64; i++) {
      try { fs.lstatSync(cur); break; } catch (e) {
        if (!e || e.code !== "ENOENT") throw e;
        const up = path.dirname(cur);
        if (up === cur) break;
        cur = up;
      }
    }
    let real;
    try { real = fs.realpathSync(cur); } catch { throw fail("E_WORKSPACE_PATH", "路径不可访问"); }
    if (real !== rr && !real.startsWith(rr + path.sep)) throw fail("E_WORKSPACE_PATH", "不能访问小桌子外的文件");
  }

  function resolvePath(input) {
    const rel = cleanRel(input);
    const abs = path.resolve(rootAbs, rel);
    if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
      throw fail("E_WORKSPACE_PATH", "不能访问小桌子外的文件");
    }
    assertInside(abs);
    return { rel, abs };
  }

  function usage(absDir, state) {
    let entries = [];
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (state.count >= MAX_FILES + 1) return;
      if (e.isSymbolicLink()) continue;
      const p = path.join(absDir, e.name);
      if (e.isDirectory()) { usage(p, state); continue; }
      if (!e.isFile()) continue;
      try { const st = fs.statSync(p); state.count += 1; state.bytes += st.size; } catch { /* ignore */ }
    }
  }

  function list() {
    ensureRoot();
    const out = [];
    function walk(dir, rel, depth) {
      if (out.length >= MAX_LIST || depth > 4) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        if (out.length >= MAX_LIST) return;
        const one = rel ? rel + "/" + e.name : e.name;
        if (e.isSymbolicLink()) { out.push({ path: one, link: true }); continue; }
        if (e.isDirectory()) {
          out.push({ path: one + "/", dir: true });
          walk(path.join(dir, e.name), one, depth + 1);
        } else if (e.isFile()) {
          try { out.push({ path: one, size: fs.statSync(path.join(dir, e.name)).size }); } catch { /* ignore */ }
        }
      }
    }
    walk(rootAbs, "", 0);
    return { entries: out, truncated: out.length >= MAX_LIST };
  }

  function read(input) {
    const p = resolvePath(input);
    let st;
    try { st = fs.statSync(p.abs); } catch {
      throw fail("E_WORKSPACE_NOT_FOUND", "小桌子里没有这个文件");
    }
    if (!st.isFile()) throw fail("E_WORKSPACE_NOT_FILE", "这不是文件");
    if (st.size > MAX_READ_BYTES) throw fail("E_WORKSPACE_TOO_LARGE", "文件太大（上限 128KB）");
    const buf = fs.readFileSync(p.abs);
    if (buf.includes(0)) throw fail("E_WORKSPACE_BINARY", "这是二进制文件，不能当文本读");
    return { ok: true, path: p.rel, bytes: buf.length, content: buf.toString("utf8") };
  }

  function write(input, content) {
    const p = resolvePath(input);
    const body = String(content == null ? "" : content);
    const bytes = Buffer.byteLength(body, "utf8");
    if (bytes > MAX_WRITE_BYTES) throw fail("E_WORKSPACE_TOO_LARGE", "内容太大（上限 128KB）");
    let existing = null;
    try { existing = fs.statSync(p.abs); } catch { /* new file */ }
    if (existing && existing.isDirectory()) throw fail("E_WORKSPACE_NOT_FILE", "不能覆盖目录");
    const st = { count: 0, bytes: 0 };
    usage(rootAbs, st);
    if (!existing && st.count >= MAX_FILES) throw fail("E_WORKSPACE_QUOTA", "小桌子文件数到上限");
    if (st.bytes - (existing ? existing.size : 0) + bytes > MAX_TOTAL_BYTES) {
      throw fail("E_WORKSPACE_QUOTA", "小桌子空间已满（上限 5MB）");
    }
    fs.mkdirSync(path.dirname(p.abs), { recursive: true });
    assertInside(p.abs);
    const tmp = `${p.abs}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.writeFileSync(tmp, body, "utf8");
      fs.renameSync(tmp, p.abs);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      log(`[workspace] 写入失败：${e.message}`);
      throw fail("E_WORKSPACE_WRITE", "小桌子写入失败");
    }
    return { ok: true, path: p.rel, bytes };
  }

  return {
    get root() { return rootAbs; },
    ensure: ensureRoot,
    cleanRel,
    resolve: (input) => resolvePath(input).rel,
    list,
    read,
    write,
    limits: { MAX_READ_BYTES, MAX_WRITE_BYTES, MAX_TOTAL_BYTES, MAX_FILES, MAX_LIST },
  };
}

module.exports = {
  MAX_READ_BYTES, MAX_WRITE_BYTES, MAX_TOTAL_BYTES, MAX_FILES, MAX_LIST,
  cleanRel, createWorkspace,
};
