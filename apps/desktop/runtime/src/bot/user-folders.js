// bot/user-folders.js — 用户明确添加的只读文件夹：登记表 + 受限目录浏览 / 文本读取。
// 数据：<userData>/agent/user-folders.json（version 1）。绝对路径只给本机 UI/IPC（list/state）；
// listDir/readText 的结果只带 id/name 与相对路径，可以安全地交给模型。
"use strict";
const fs = require("fs");
const path = require("path");

const MAX_FOLDERS = 10;
const MAX_LIST = 200;
const MAX_READ_BYTES = 128 * 1024;
const MAX_REL = 1024;
const MAX_PATH = 4096;
const MAX_SCAN = 2000; // 单次列目录最多检查的 dirent 数，防超大/全逃逸目录拖死

function fail(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function isInside(root, target) {
  if (target === root) return true;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return target.startsWith(prefix);
}

/** 只接受已批准文件夹内的相对 POSIX 路径；返回去掉 ./ 与多余斜杠的规范形式（空串 = 根）。 */
function normalizeRel(input) {
  const value = input == null ? "" : input;
  if (typeof value !== "string") throw fail("E_FOLDER_BAD", "需要文件夹内的相对路径");
  const raw = value.trim().replace(/\\/g, "/");
  if (raw.length > MAX_REL || raw.includes("\0")) throw fail("E_FOLDER_BAD", "路径不合法");
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw fail("E_FOLDER_BAD", "只能使用已批准文件夹内的相对路径");
  }
  const parts = raw.split("/");
  if (parts.some((p) => p === "..")) throw fail("E_FOLDER_BAD", "不能离开已批准的文件夹");
  return parts.filter((p) => p && p !== ".").join("/");
}

function copyFolder(f) {
  return { id: f.id, name: f.name, path: f.path, addedAt: f.addedAt };
}

/** 载入时重新校验每条记录；坏条目丢弃，缺目录的条目保留（访问时再报 E_FOLDER_NOT_FOUND）。 */
function cleanStored(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const abs = typeof raw.path === "string" ? raw.path : "";
  if (!id || id.length > 80 || !abs || abs.length > MAX_PATH || abs.includes("\0") || !path.isAbsolute(abs)) return null;
  const base = path.basename(abs);
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 200) : (base || abs);
  const addedAt = Number(raw.addedAt);
  return { id, name, path: abs, addedAt: Number.isFinite(addedAt) && addedAt > 0 ? Math.floor(addedAt) : 0 };
}

function loadFolders(file, log) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e && e.code !== "ENOENT") log(`[folders] 读取失败，按空数据继续：${e && e.message ? e.message : e}`);
    return [];
  }
  if (!raw || typeof raw !== "object" || raw.version !== 1 || !Array.isArray(raw.folders)) {
    log("[folders] 数据格式不可识别，按空数据继续");
    return [];
  }
  const out = [];
  const ids = new Set();
  const paths = new Set();
  for (const item of raw.folders) {
    const f = cleanStored(item);
    if (!f || ids.has(f.id) || paths.has(f.path)) continue;
    if (out.length >= MAX_FOLDERS) break;
    ids.add(f.id);
    paths.add(f.path);
    out.push(f);
  }
  if (out.length !== raw.folders.length) log(`[folders] 已忽略 ${raw.folders.length - out.length} 条无效记录`);
  return out;
}

/** 列出目录项：跳过逃出根目录的符号链接、坏链接、管道/设备等，只留普通文件与目录。 */
function describeEntry(root, dirReal, parentRel, name) {
  if (typeof name !== "string" || !name || name === "." || name === "..") return null;
  // 反斜杠在 normalizeRel 里会变成分隔符，这类文件名读不回来，干脆不列。
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return null;
  const entryAbs = path.join(dirReal, name);
  let real;
  try {
    real = fs.realpathSync(entryAbs);
  } catch {
    return null;
  }
  if (!isInside(root, real)) return null;
  let st;
  try {
    st = fs.statSync(real);
  } catch {
    return null;
  }
  const rel = parentRel ? parentRel + "/" + name : name;
  if (rel.length > MAX_REL) return null; // normalizeRel 读不回来的超长相对路径不列
  if (st.isDirectory()) return { name, rel, type: "dir", size: 0 };
  if (st.isFile()) return { name, rel, type: "file", size: st.size };
  return null;
}

function createUserFolders({ userData, log = () => {}, now = Date.now } = {}) {
  if (!userData) throw new TypeError("createUserFolders 需要 userData");
  const file = path.resolve(String(userData), "agent", "user-folders.json");
  const logger = typeof log === "function" ? log : () => {};
  const clock = () => {
    let v;
    try {
      v = typeof now === "function" ? now() : now;
    } catch {
      v = null;
    }
    if (v && typeof v.getTime === "function") v = v.getTime();
    const n = Number(v);
    return Number.isFinite(n) ? Math.floor(n) : Date.now();
  };

  let folders = loadFolders(file, logger);

  function persist() {
    const dir = path.dirname(file);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, folders }, null, 2), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, file);
      try { fs.chmodSync(file, 0o600); } catch { /* 权限收紧失败不阻断 */ }
      return true;
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      logger(`[folders] 落盘失败：${e && e.message ? e.message : e}`);
      return false;
    }
  }

  function list() {
    return folders.map(copyFolder);
  }

  function state() {
    return { version: 1, folders: folders.map(copyFolder) };
  }

  function get(id) {
    const f = typeof id === "string" ? folders.find((x) => x.id === id) : null;
    return f ? copyFolder(f) : null;
  }

  function add(input) {
    if (typeof input !== "string") return { ok: false, error: "E_FOLDER_BAD", message: "需要一个文件夹路径" };
    const raw = input.trim();
    if (!raw || raw.length > MAX_PATH || raw.includes("\0")) return { ok: false, error: "E_FOLDER_BAD", message: "路径不合法" };
    let real;
    try {
      real = fs.realpathSync(path.resolve(raw));
    } catch {
      return { ok: false, error: "E_FOLDER_NOT_DIR", message: "文件夹不存在或无法访问" };
    }
    let st;
    try {
      st = fs.statSync(real);
    } catch {
      return { ok: false, error: "E_FOLDER_NOT_DIR", message: "文件夹不存在或无法访问" };
    }
    if (!st.isDirectory()) return { ok: false, error: "E_FOLDER_NOT_DIR", message: "只能添加文件夹" };
    const dup = folders.find((f) => f.path === real);
    if (dup) return { ok: true, folder: copyFolder(dup), duplicate: true };
    if (folders.length >= MAX_FOLDERS) {
      return { ok: false, error: "E_FOLDER_LIMIT", message: `最多添加 ${MAX_FOLDERS} 个文件夹` };
    }
    const t = clock();
    let id = "";
    for (let i = 0; i < 16 && !id; i++) {
      const cand = `f${t.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      if (!folders.some((f) => f.id === cand)) id = cand;
    }
    if (!id) id = `f${t.toString(36)}-${folders.length}`;
    const folder = { id, name: path.basename(real) || real, path: real, addedAt: t };
    folders.push(folder);
    persist();
    return { ok: true, folder: copyFolder(folder) };
  }

  function remove(id) {
    const i = typeof id === "string" ? folders.findIndex((f) => f.id === id) : -1;
    if (i < 0) return { ok: false, error: "E_NOT_FOUND" };
    folders.splice(i, 1);
    persist();
    return { ok: true };
  }

  /** 找到登记的根目录并确认它仍然是当初那个真实目录（被移走/换成软链就拒绝）。 */
  function getRoot(id) {
    const folder = typeof id === "string" ? folders.find((f) => f.id === id) : null;
    if (!folder) return { error: { ok: false, error: "E_FOLDER_NOT_FOUND", message: "没有这个已批准的文件夹" } };
    let root;
    try {
      root = fs.realpathSync(folder.path);
    } catch {
      return { error: { ok: false, error: "E_FOLDER_NOT_FOUND", message: "文件夹不存在或已被移动" } };
    }
    if (root !== folder.path) {
      return { error: { ok: false, error: "E_FOLDER_ESCAPE", message: "文件夹路径已变化，请重新添加" } };
    }
    let st;
    try {
      st = fs.statSync(root);
    } catch {
      return { error: { ok: false, error: "E_FOLDER_NOT_FOUND", message: "文件夹不存在或已被移动" } };
    }
    if (!st.isDirectory()) return { error: { ok: false, error: "E_FOLDER_NOT_FOUND", message: "文件夹不存在或已被移动" } };
    return { folder, root };
  }

  /** 相对路径 → 真实路径；解析符号链接后仍必须在根目录内，否则 E_FOLDER_ESCAPE。 */
  function resolveRel(root, relPath) {
    let rel;
    try {
      rel = normalizeRel(relPath);
    } catch (e) {
      return { error: { ok: false, error: e.code || "E_FOLDER_BAD", message: e.message } };
    }
    const abs = rel ? path.resolve(root, rel) : root;
    if (!isInside(root, abs)) {
      return { error: { ok: false, error: "E_FOLDER_ESCAPE", message: "不能访问已批准文件夹之外的文件" } };
    }
    let real;
    try {
      real = fs.realpathSync(abs);
    } catch (e) {
      const code = e && e.code;
      if (code === "ELOOP") return { error: { ok: false, error: "E_FOLDER_ESCAPE", message: "符号链接无法解析" } };
      if (code === "EACCES" || code === "EPERM") return { error: { ok: false, error: "E_FOLDER_READ", message: "没有权限访问该路径" } };
      return { error: { ok: false, error: "E_FOLDER_NOT_FOUND", message: "文件或目录不存在" } };
    }
    if (!isInside(root, real)) {
      return { error: { ok: false, error: "E_FOLDER_ESCAPE", message: "不能访问已批准文件夹之外的文件" } };
    }
    return { rel, real };
  }

  function listDir(id, relPath = "") {
    const g = getRoot(id);
    if (g.error) return g.error;
    const { folder, root } = g;
    const r = resolveRel(root, relPath);
    if (r.error) return r.error;
    let st;
    try {
      st = fs.statSync(r.real);
    } catch {
      return { ok: false, error: "E_FOLDER_NOT_FOUND", message: "目录不存在" };
    }
    if (!st.isDirectory()) return { ok: false, error: "E_FOLDER_NOT_DIR", message: "这不是文件夹" };
    let dirents;
    try {
      dirents = fs.readdirSync(r.real, { withFileTypes: true });
    } catch (e) {
      const code = e && e.code;
      if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, error: "E_FOLDER_NOT_FOUND", message: "目录不存在" };
      logger(`[folders] 读取目录失败：${code || "unknown"}`);
      return { ok: false, error: "E_FOLDER_READ", message: "无法读取这个文件夹" };
    }
    // 先按 dirent 粗排（真目录优先、再按名字），这样截断时留下的是排序靠前的项。
    const ordered = dirents.slice().sort((a, b) => {
      const ad = a && typeof a.isDirectory === "function" && a.isDirectory() ? 0 : 1;
      const bd = b && typeof b.isDirectory === "function" && b.isDirectory() ? 0 : 1;
      if (ad !== bd) return ad - bd;
      const an = a && typeof a.name === "string" ? a.name : "";
      const bn = b && typeof b.name === "string" ? b.name : "";
      return an < bn ? -1 : an > bn ? 1 : 0;
    });
    const entries = [];
    let truncated = false;
    let scanned = 0;
    for (const d of ordered) {
      if (scanned >= MAX_SCAN) {
        truncated = true;
        break;
      }
      scanned += 1;
      const name = d && typeof d.name === "string" ? d.name : "";
      const entry = describeEntry(root, r.real, r.rel, name);
      if (!entry) continue;
      if (entries.length >= MAX_LIST) {
        truncated = true;
        break;
      }
      entries.push(entry);
    }
    // 解析软链后类型才准确，最后再排一次：目录在前，同类按名字。
    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    return { ok: true, folder: { id: folder.id, name: folder.name }, path: r.rel, entries, truncated };
  }

  function readText(id, relPath) {
    const g = getRoot(id);
    if (g.error) return g.error;
    const { folder, root } = g;
    const r = resolveRel(root, relPath);
    if (r.error) return r.error;
    if (!r.rel) return { ok: false, error: "E_FOLDER_NOT_FILE", message: "只能读取普通文本文件" };
    let st;
    try {
      st = fs.statSync(r.real);
    } catch {
      return { ok: false, error: "E_FOLDER_NOT_FOUND", message: "文件不存在" };
    }
    if (!st.isFile()) return { ok: false, error: "E_FOLDER_NOT_FILE", message: "只能读取普通文本文件" };
    if (st.size > MAX_READ_BYTES) return { ok: false, error: "E_FOLDER_TOO_LARGE", message: "文件太大（上限 128KB）" };
    let buf;
    try {
      buf = fs.readFileSync(r.real);
    } catch (e) {
      const code = e && e.code;
      if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, error: "E_FOLDER_NOT_FOUND", message: "文件不存在" };
      logger(`[folders] 读取文件失败：${code || "unknown"}`);
      return { ok: false, error: "E_FOLDER_READ", message: "读取文件失败" };
    }
    if (buf.length > MAX_READ_BYTES) return { ok: false, error: "E_FOLDER_TOO_LARGE", message: "文件太大（上限 128KB）" };
    if (buf.includes(0)) return { ok: false, error: "E_FOLDER_BINARY", message: "这是二进制文件，不能当文本读" };
    return {
      ok: true,
      folder: { id: folder.id, name: folder.name },
      path: r.rel,
      name: path.posix.basename(r.rel),
      text: buf.toString("utf8"),
      bytes: buf.length,
      truncated: false,
    };
  }

  return { file, list, state, get, add, remove, listDir, readText };
}

module.exports = {
  MAX_FOLDERS,
  MAX_LIST,
  MAX_READ_BYTES,
  normalizeRel,
  createUserFolders,
};
