// bot/media.js — 用户主动挑选的一张图片：选择 → 校验/压缩 → 可放进模型请求的 base64。
// 本模块加载时不碰 Electron：dialog / app / BrowserWindow / nativeImage 由调用方注入（测试用假实现）。
// 两个入口都不 throw：成功 {ok:true, name, mimeType, width, height, data, bytes}；失败 {ok:false, code, message}。
// 不写日志里的图片字节或路径；图片只随当轮模型请求发出。
"use strict";

const MAX_SOURCE_BYTES = 20 * 1024 * 1024; // 源文件上限 20MB
const MAX_DATA_CHARS = 1_200_000; // 最终 base64 字符数硬上限
const SOFT_DATA_CHARS = 1_100_000; // 超过就先尝试压缩
const MAX_EDGE = 1280; // 长边上限（px）
const MIN_EDGE = 320;
const JPEG_QUALITY = 82;
const SHRINK_ATTEMPTS = 3;

function fail(code, message) {
  return { ok: false, code, message };
}

function normalizeBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return null;
}

/** 按文件头识别图片格式（不信扩展名）。 */
function detectImageMime(buf) {
  if (!buf || !buf.length) return "";
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) return "image/webp";
  return "";
}

function safeSize(image) {
  try {
    const size = image && typeof image.getSize === "function" ? image.getSize() : null;
    const width = size && Number(size.width);
    const height = size && Number(size.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    return { width: Math.round(width), height: Math.round(height) };
  } catch {
    return null;
  }
}

function isEmptyImage(image) {
  if (!image) return true;
  try {
    return typeof image.isEmpty === "function" ? !!image.isEmpty() : false;
  } catch {
    return true;
  }
}

function encodeImage(image, format, quality) {
  if (!image) return null;
  try {
    const raw = format === "png" ? image.toPNG() : image.toJPEG(quality);
    const buf = normalizeBuffer(raw);
    return buf && buf.length ? buf : null;
  } catch {
    return null;
  }
}

function resizeImage(image, width, height) {
  try {
    const out = image.resize({ width, height, quality: "good" });
    return out || null;
  } catch {
    return null;
  }
}

/**
 * 读取一张用户已选中的图片：校验扩展名 + 文件头 → nativeImage 解码 → 必要时缩放重编码。
 * deps: { fs?, path?, nativeImage, log? }；fs 需提供 statSync/readFileSync（Node 内置 fs 可直接传），
 * path 默认 Node 内置模块。返回的 bytes 是最终编码缓冲区的字节数（= Buffer.from(data, "base64").length）。
 */
async function readImageFile(file, deps = {}) {
  const d = deps && typeof deps === "object" ? deps : {};
  const log = typeof d.log === "function" ? d.log : () => {};
  try {
    const fsp = d.fs || require("fs");
    const pth = d.path || require("path");
    const ni = d.nativeImage;
    if (typeof file !== "string" || !file.trim() || file.includes("\0")) {
      return fail("E_PICK_BAD_IMAGE", "图片路径不合法");
    }
    if (!ni || typeof ni.createFromBuffer !== "function") {
      return fail("E_PICK_UNAVAILABLE", "当前环境不能读取图片");
    }
    const ext = pth.extname(file).toLowerCase();
    let expected = "";
    if (ext === ".png") expected = "image/png";
    else if (ext === ".jpg" || ext === ".jpeg") expected = "image/jpeg";
    else if (ext === ".webp") expected = "image/webp";
    else return fail("E_PICK_BAD_IMAGE", "只支持 PNG、JPEG、WebP 图片");

    let st;
    try {
      st = fsp.statSync(file);
    } catch {
      return fail("E_PICK_READ", "读取图片失败，文件不存在或不可访问");
    }
    if (!st || (typeof st.isFile === "function" && !st.isFile())) return fail("E_PICK_READ", "这不是图片文件");
    if (Number(st.size) > MAX_SOURCE_BYTES) return fail("E_PICK_TOO_LARGE", "图片太大（上限 20MB）");

    let buf;
    try {
      buf = fsp.readFileSync(file);
    } catch {
      log("[media] 读取图片失败");
      return fail("E_PICK_READ", "读取图片失败");
    }
    buf = normalizeBuffer(buf);
    if (!buf) return fail("E_PICK_READ", "读取图片失败");
    if (buf.length > MAX_SOURCE_BYTES) return fail("E_PICK_TOO_LARGE", "图片太大（上限 20MB）");
    if (!buf.length) return fail("E_PICK_BAD_IMAGE", "图片文件是空的");

    const detected = detectImageMime(buf);
    if (!detected) return fail("E_PICK_BAD_IMAGE", "不是支持的图片格式");
    if (detected !== expected) return fail("E_PICK_BAD_IMAGE", "图片格式与扩展名不一致");

    let image = null;
    try {
      image = ni.createFromBuffer(buf);
    } catch {
      image = null;
    }
    if (isEmptyImage(image)) return fail("E_PICK_BAD_IMAGE", "图片无法解码或已损坏");
    const size = safeSize(image);
    if (!size) return fail("E_PICK_BAD_IMAGE", "图片无法解码或已损坏");

    const width = size.width;
    const height = size.height;
    const longEdge = Math.max(width, height);

    // 小 PNG 保留透明通道；其余一律 JPEG 82（webp 也重编码为 JPEG，结果 mimeType 以实际编码为准）。
    let outBuf = null;
    let outMime = "";
    let outW = width;
    let outH = height;
    if (expected === "image/png") {
      const png = encodeImage(image, "png");
      if (png) {
        outBuf = png;
        outMime = "image/png";
      }
    }
    if (!outBuf) {
      const jpg = encodeImage(image, "jpeg", JPEG_QUALITY);
      if (jpg) {
        outBuf = jpg;
        outMime = "image/jpeg";
      }
    }
    if (!outBuf) return fail("E_PICK_BAD_IMAGE", "图片无法编码");
    let data = outBuf.toString("base64");

    // 长边 > 1280 或 base64 偏大：缩到长边 1280 并重编码为 JPEG 82；仍然超标就再缩两档。
    let shrunk = false;
    if (longEdge > MAX_EDGE || data.length > SOFT_DATA_CHARS) {
      let edge = Math.min(MAX_EDGE, longEdge);
      for (let attempt = 0; attempt < SHRINK_ATTEMPTS; attempt++) {
        const scale = Math.min(1, edge / longEdge);
        const tw = Math.max(1, Math.round(width * scale));
        const th = Math.max(1, Math.round(height * scale));
        const resized = resizeImage(image, tw, th);
        if (isEmptyImage(resized)) break;
        const jpg = encodeImage(resized, "jpeg", JPEG_QUALITY);
        if (!jpg) break;
        const rs = safeSize(resized) || { width: tw, height: th };
        outBuf = jpg;
        outMime = "image/jpeg";
        outW = rs.width;
        outH = rs.height;
        data = jpg.toString("base64");
        shrunk = true;
        if (data.length <= MAX_DATA_CHARS) break;
        edge = Math.max(MIN_EDGE, Math.round(Math.min(edge, Math.max(outW, outH)) * 0.7));
      }
    }

    // base64 硬上限始终生效；长边只有在「本来就超限且没能缩成」时才判失败（resize 成功时尺寸以结果为准）。
    if (data.length > MAX_DATA_CHARS || (!shrunk && (outW > MAX_EDGE || outH > MAX_EDGE))) {
      return fail("E_PICK_TOO_LARGE", "图片太大，压缩后仍超过上限");
    }
    return {
      ok: true,
      name: pth.basename(file),
      mimeType: outMime,
      width: outW,
      height: outH,
      data,
      bytes: outBuf.length,
    };
  } catch {
    log("[media] 读取图片失败");
    return fail("E_PICK_READ", "读取图片失败");
  }
}

function windowUsable(w) {
  if (!w) return false;
  try {
    if (typeof w.isDestroyed === "function" && w.isDestroyed()) return false;
    if (typeof w.isVisible === "function" && !w.isVisible()) return false;
  } catch {
    return false;
  }
  return true;
}

/** 父窗口：优先当前聚焦窗口，否则第一个可见且未销毁的窗口；没有就 null。 */
function pickParentWindow(BrowserWindow) {
  if (!BrowserWindow) return null;
  try {
    if (typeof BrowserWindow.getFocusedWindow === "function") {
      const focused = BrowserWindow.getFocusedWindow();
      if (windowUsable(focused)) return focused;
    }
  } catch { /* 继续找可见窗口 */ }
  try {
    const all = typeof BrowserWindow.getAllWindows === "function" ? BrowserWindow.getAllWindows() : [];
    if (Array.isArray(all)) {
      for (const w of all) {
        if (windowUsable(w)) return w;
      }
    }
  } catch { /* 没有可用窗口 */ }
  return null;
}

/**
 * 弹出系统图片选择框（用户主动操作）并读取选中的图片。
 * 注入：{ dialog, app, BrowserWindow, nativeImage, fs?, path?, log? }。取消返回 E_PICK_CANCELLED。
 */
async function pickImageFile(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const log = typeof o.log === "function" ? o.log : () => {};
  try {
    const { dialog, app, BrowserWindow, nativeImage } = o;
    if (
      !dialog || typeof dialog.showOpenDialog !== "function" || !BrowserWindow ||
      (typeof BrowserWindow.getFocusedWindow !== "function" && typeof BrowserWindow.getAllWindows !== "function")
    ) {
      return fail("E_PICK_UNAVAILABLE", "当前环境不能选择图片");
    }
    const parent = pickParentWindow(BrowserWindow);
    if (app && typeof app.focus === "function") {
      try {
        await app.focus({ steal: true });
      } catch { /* 聚焦失败不阻断对话框 */ }
    }
    let picked;
    try {
      picked = await dialog.showOpenDialog(parent || undefined, {
        title: "选择要发给模型的图片",
        properties: ["openFile"],
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }],
      });
    } catch {
      log("[media] 打开图片选择框失败");
      return fail("E_PICK_UNAVAILABLE", "无法打开图片选择框");
    }
    const canceled = !picked || !!picked.canceled;
    const firstPath = !canceled && Array.isArray(picked.filePaths) ? picked.filePaths[0] : "";
    const legacyPath = !canceled && typeof picked.filePath === "string" ? picked.filePath : "";
    const file = typeof firstPath === "string" && firstPath ? firstPath : (legacyPath || "");
    if (!file) return fail("E_PICK_CANCELLED", "已取消选择图片");
    return await readImageFile(file, { fs: o.fs, path: o.path, nativeImage, log });
  } catch {
    log("[media] 选择图片失败");
    return fail("E_PICK_UNAVAILABLE", "选择图片失败");
  }
}

module.exports = {
  pickImageFile,
  readImageFile,
  detectImageMime,
  MAX_SOURCE_BYTES,
  MAX_DATA_CHARS,
  SOFT_DATA_CHARS,
  MAX_EDGE,
  JPEG_QUALITY,
};
