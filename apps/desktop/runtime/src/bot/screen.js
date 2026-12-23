// bot/screen.js — P5 截屏：Electron desktopCapturer 主屏幕 → 小尺寸 JPEG（base64）。
// 只在用户确认后由 screen_capture 工具调用；图片只进当轮模型请求，不写日志/遥测。
"use strict";

function fail(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

async function captureScreen() {
  let electron;
  try { electron = require("electron"); }
  catch { throw fail("E_SCREEN_UNAVAILABLE", "当前环境不能截屏"); }
  const { desktopCapturer, screen, systemPreferences } = electron;
  if (!desktopCapturer || typeof desktopCapturer.getSources !== "function" || !screen) {
    throw fail("E_SCREEN_UNAVAILABLE", "当前环境不能截屏");
  }
  let access = "";
  try {
    if (systemPreferences && typeof systemPreferences.getMediaAccessStatus === "function") {
      access = systemPreferences.getMediaAccessStatus("screen");
    }
  } catch { access = ""; }
  if (access === "denied" || access === "restricted") {
    throw fail("E_SCREEN_PERMISSION", "没有 macOS 屏幕录制权限");
  }
  const primary = screen.getPrimaryDisplay();
  const size = primary && primary.size ? primary.size : { width: 1280, height: 800 };
  const scale = Math.min(1, 1280 / Math.max(1, size.width));
  const thumbnailSize = {
    width: Math.max(64, Math.round(size.width * scale)),
    height: Math.max(64, Math.round(size.height * scale)),
  };
  let sources = [];
  try {
    sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize, fetchWindowIcons: false });
  } catch (e) {
    throw fail("E_SCREEN_CAPTURE", e && e.message ? e.message : "截屏失败");
  }
  const source = sources.find((s) => String(s.display_id) === String(primary && primary.id)) || sources[0];
  if (!source || !source.thumbnail || source.thumbnail.isEmpty()) {
    throw fail("E_SCREEN_EMPTY", "没有拿到屏幕画面；请检查屏幕录制权限");
  }
  let image = source.thumbnail;
  let jpeg = image.toJPEG(72);
  let mimeType = "image/jpeg";
  if (!jpeg || !jpeg.length) { jpeg = image.toPNG(); mimeType = "image/png"; }
  if (jpeg.length > 700000) {
    try { image = image.resize({ width: 960 }); jpeg = image.toJPEG(60); } catch { /* keep original below */ }
  }
  if (!jpeg || jpeg.length > 1200000) throw fail("E_SCREEN_TOO_LARGE", "截图太大，无法安全发送");
  const out = image.getSize();
  return { data: jpeg.toString("base64"), mimeType, width: out.width, height: out.height };
}

module.exports = { captureScreen };
