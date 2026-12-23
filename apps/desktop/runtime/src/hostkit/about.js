// about.js — 「关于小羯」：产品信息、运行环境与原生对话框。
// 托盘与助理面板共用同一份文案，避免两边各写一套版本号/介绍。
"use strict";
const path = require("path");

const PRODUCT = {
  name: "小羯桌宠",
  tagline: "摩羯座科技小羊 · macOS 菜单栏桌宠",
  intro: "一只住在桌面上的小羯：会溜达、会回应你、会累也会回避；提醒、待办、记忆和本地 AI 伴聊都是陪伴的延伸。",
  privacy: "本机优先：聊天、记忆与设置默认只留在这台 Mac。",
};

function aboutInfo({ app, packHost, versions } = {}) {
  const v = versions || process.versions || {};
  let pack = {};
  try {
    pack = (packHost && packHost.info && packHost.info()) || {};
  } catch {
    pack = {};
  }
  return {
    name: PRODUCT.name,
    version: (app && typeof app.getVersion === "function" && app.getVersion()) || "0.0.0",
    tagline: PRODUCT.tagline,
    intro: PRODUCT.intro,
    privacy: PRODUCT.privacy,
    packId: pack.packId || null,
    packName: pack.packName || null,
    electron: v.electron || null,
    chrome: v.chrome || null,
    node: v.node || null,
    platform: process.platform,
    arch: process.arch,
    dataDir: (app && typeof app.getPath === "function" && app.getPath("userData")) || "",
  };
}

function aboutText(info) {
  const osName = info.platform === "darwin" ? "macOS" : info.platform;
  const lines = [info.tagline, "", info.intro, "", info.privacy, ""];
  if (info.packName || info.packId) {
    lines.push(`当前宠物包：${info.packName || info.packId}${info.packId ? ` (${info.packId})` : ""}`);
  }
  lines.push(`运行环境：${osName} ${info.arch || ""} · Electron ${info.electron || "-"} · Chromium ${info.chrome || "-"} · Node ${info.node || "-"}`.replace(/\s+·/g, " ·"));
  if (info.dataDir) lines.push(`数据目录：${info.dataDir}`);
  return lines.join("\n");
}

async function showAbout({ app, dialog, shell, packHost, versions, nativeImage } = {}) {
  const info = aboutInfo({ app, packHost, versions });
  let response = 0;
  if (dialog && typeof dialog.showMessageBox === "function") {
    // macOS NSAlert 默认取系统缓存的应用图标，换新图标后关于页可能还显示旧图；
    // 显式传入打包时生成的 about-icon.png，保证关于页和 .app 图标同源。
    let icon = null;
    try {
      const electron = require("electron");
      const ni = nativeImage || (electron && electron.nativeImage);
      if (ni && typeof ni.createFromPath === "function") {
        const p = path.join(__dirname, "..", "renderer", "assets", "about-icon.png");
        const img = ni.createFromPath(p);
        if (img && (typeof img.isEmpty !== "function" || !img.isEmpty())) icon = img;
      }
    } catch { /* 非 Electron 环境（单测/CLI）：不带 icon 也能弹框 */ }
    const r = await dialog.showMessageBox({
      type: "info",
      title: "关于小羯",
      message: `${info.name} v${info.version}`,
      detail: aboutText(info),
      buttons: ["好", "打开数据目录"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      ...(icon ? { icon } : {}),
    });
    response = r && Number.isInteger(r.response) ? r.response : 0;
  }
  if (response === 1 && shell && typeof shell.openPath === "function" && info.dataDir) {
    await shell.openPath(info.dataDir);
  }
  return { ok: true, info };
}

module.exports = { PRODUCT, aboutInfo, aboutText, showAbout };
