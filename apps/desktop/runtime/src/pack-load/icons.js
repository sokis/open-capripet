// pack/icons.js — 宠物包头像元数据（petpack://icon/<packId>/meta.json 与 atlas.webp）。
// 面板卡片头像是各包单图集里首帧 idle 的裁剪来源：这里只读两份白名单文件
// （sprites/atlas.json / sprites/atlas.webp），不开放任意路径；包目录按
// builtinRoot → userRoot 解析且必须带 pack.json。渲染/裁剪在面板侧（panel-portraits.js）。
"use strict";
const fs = require("fs");
const path = require("path");
const { coreRef, ensureCore, headers } = require("./constants");

const ICON_META_FILE = "meta.json";
const ICON_SHEET_FILE = "atlas.webp";
const MAX_ATLAS_META_BYTES = 4 * 1024 * 1024;
const MAX_ATLAS_BYTES = 64 * 1024 * 1024;

function core() {
  if (!coreRef.value) ensureCore();
  return coreRef.value;
}

function isValidPackId(id) {
  return typeof id === "string" && core().PACK_ID_PATTERN.test(id);
}

function textResponse(text, status) {
  return new Response(text, { status, headers: headers("text/plain; charset=utf-8") });
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v > 0;
}

function isNonNegativeInt(v) {
  return Number.isInteger(v) && v >= 0;
}

// 单图集只认 sprites/atlas.webp 这一张图；sheet 尺寸来自 atlas.atlas.width/height。
function readSheet(atlas) {
  const a = atlas && atlas.atlas;
  if (!a || a.file !== ICON_SHEET_FILE) return null;
  if (!isPositiveInt(a.width) || !isPositiveInt(a.height)) return null;
  return { file: ICON_SHEET_FILE, width: a.width, height: a.height };
}

// 帧矩形必须是非负整数坐标、正整数宽高，且完全落在 sheet 内。
function normalizeFrame(frame, sheet) {
  if (!frame || typeof frame !== "object") return null;
  const { x, y, w, h } = frame;
  if (!isNonNegativeInt(x) || !isNonNegativeInt(y) || !isPositiveInt(w) || !isPositiveInt(h)) return null;
  if (x + w > sheet.width || y + h > sheet.height) return null;
  return { x, y, w, h };
}

// 首帧 idle 选择顺序：states.idle.frameStart（下标合法时）→ 第一条 state==="idle"
// → frames[0]；候选逐个做矩形与越界校验，都不合法时返回 null（路由落 404）。
function pickIdleFrame(atlas) {
  const sheet = readSheet(atlas);
  const frames = atlas && Array.isArray(atlas.frames) ? atlas.frames : [];
  if (!sheet || !frames.length) return null;
  const start = atlas.states && atlas.states.idle ? atlas.states.idle.frameStart : undefined;
  const candidates = [];
  if (Number.isInteger(start) && start >= 0 && start < frames.length) candidates.push(frames[start]);
  const idle = frames.find((f) => f && f.state === "idle");
  if (idle) candidates.push(idle);
  candidates.push(frames[0]);
  for (const cand of candidates) {
    const frame = normalizeFrame(cand, sheet);
    if (frame) return frame;
  }
  return null;
}

// 包目录解析：packId 先过 PACK_ID_PATTERN（无斜杠/点号），再依次看 builtinRoot、
// userRoot；目录必须是真实目录（不跟随符号链接）且带普通文件 pack.json。
function resolveIconPackRoot(packId, roots) {
  if (!isValidPackId(packId)) return null;
  const { builtinRoot, userRoot } = roots || {};
  for (const [root, builtin] of [[builtinRoot, true], [userRoot, false]]) {
    if (typeof root !== "string" || !root) continue;
    try {
      const rootAbs = path.resolve(root);
      const packRoot = path.join(rootAbs, packId);
      if (path.dirname(packRoot) !== rootAbs) continue;
      const dirStat = fs.lstatSync(packRoot);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) continue;
      const manifestStat = fs.lstatSync(path.join(packRoot, "pack.json"));
      if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) continue;
      return { root: packRoot, builtin };
    } catch { /* 这个根没有可用包，换下一个根 */ }
  }
  return null;
}

// 只允许包内 sprites/ 目录下的普通文件：目录本身和文件都不能是符号链接，
// 路径再由 pet-core 的 resolveInside 做一次包根包含校验。
function resolveSpritesFile(packRoot, name) {
  try {
    const spritesDir = path.join(packRoot, "sprites");
    const dirStat = fs.lstatSync(spritesDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;
    const abs = core().resolveInside(packRoot, `sprites/${name}`);
    const stat = fs.lstatSync(abs);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return { abs, size: stat.size };
  } catch {
    return null;
  }
}

// 读指定包目录的 icon 元数据；任何缺失/损坏/越界都返回 null（调用方回 404）。
function readIconMeta(packRoot, packId) {
  if (typeof packRoot !== "string" || !packRoot || !isValidPackId(packId)) return null;
  try {
    const atlas = resolveSpritesFile(packRoot, "atlas.json");
    if (!atlas || atlas.size > MAX_ATLAS_META_BYTES) return null;
    const sheet = resolveSpritesFile(packRoot, ICON_SHEET_FILE);
    if (!sheet) return null;
    const raw = JSON.parse(fs.readFileSync(atlas.abs, "utf8"));
    const sheetInfo = readSheet(raw);
    if (!sheetInfo) return null;
    const frame = pickIdleFrame(raw);
    if (!frame) return null;
    return { ok: true, packId, frame, sheet: sheetInfo };
  } catch {
    return null;
  }
}

module.exports = {
  // 纯函数：单测可直接 require 调用；Object.assign 到 prototype 上也无副作用。
  isValidPackId,
  pickIdleFrame,
  readIconMeta,
  resolveIconPackRoot,

  // petpack://icon/<packId>/meta.json 与 /atlas.webp 的宿主实现。
  handleIcon(url) {
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return textResponse("not found", 404);
    }
    const m = /^\/([^/]+)\/(meta\.json|atlas\.webp)$/.exec(pathname);
    if (!m) return textResponse("not found", 404);
    const packId = m[1];
    if (!isValidPackId(packId)) return textResponse("not found", 404);
    const hit = resolveIconPackRoot(packId, { builtinRoot: this.builtinRoot, userRoot: this.userRoot });
    if (!hit) return textResponse("not found", 404);
    if (m[2] === ICON_META_FILE) {
      const meta = readIconMeta(hit.root, packId);
      return meta ? this.json(meta) : textResponse("not found", 404);
    }
    return this.iconAtlas(hit.root, packId);
  },

  iconAtlas(packRoot, packId) {
    // 直接 GET atlas.webp 也先过同一份 meta 校验：坏 atlas.json / 越界帧的包不返回图片字节。
    if (!readIconMeta(packRoot, packId)) return textResponse("not found", 404);
    const hit = resolveSpritesFile(packRoot, ICON_SHEET_FILE);
    if (!hit || hit.size > MAX_ATLAS_BYTES) return textResponse("not found", 404);
    try {
      return new Response(fs.readFileSync(hit.abs), { headers: headers("image/webp") });
    } catch {
      return textResponse("not found", 404);
    }
  },
};
