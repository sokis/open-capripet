// host/panel.js — 助理面板窗口（从 main.js 迁出，行为不变）。
"use strict";
const fs = require("fs");
const pathMod = require("path");

const DEFAULT_W = 400, DEFAULT_H = 600, MIN_W = 380, MIN_H = 480;

function readPanelSize(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const width = Math.round(Number(raw.width)), height = Math.round(Number(raw.height));
    if (width >= MIN_W && height >= MIN_H) return { width, height };
  } catch { /* 没存过或文件损坏，用默认尺寸 */ }
  return null;
}

function writePanelSize(file, size) {
  try {
    fs.mkdirSync(pathMod.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      width: Math.round(size.width), height: Math.round(size.height)
    }), "utf8");
  } catch { /* 尺寸记住失败不影响面板使用 */ }
}

function normalizePanelIntent(raw) {
  if (!raw || typeof raw.view !== "string" || !/^[a-z][a-z0-9:-]{0,39}$/.test(raw.view)) return null;
  return {
    view: raw.view,
    ...(typeof raw.messageId === "string" && raw.messageId ? { messageId: raw.messageId.slice(0, 128) } : {}),
    focusInput: raw.focusInput === true,
  };
}

function createPanelApi(deps) {
  const { app, path, gateLog, BrowserWindow, screen, watchRenderer, pushToPanel } = deps;


// ---------- 场景化助理 ----------
// 桌宠窗口是 128pt 的 focusable:false 浮层，塞不下可交互卡片，也不该抢焦点。
// 因此助理面板是**独立窗口**：平时隐藏，收到提醒/邮件时 showInactive 贴到桌宠旁边。
// 400×600 起步：360 宽放不下 13px 正文，9–10px 小字长期不可读（12-03 评审）。
// 用户拖拽后的尺寸落盘到 panel-window.json，下次打开沿用。
const PANEL_SIZE_FILE = "panel-window.json";
let pendingIntent = null;

function flushIntent() {
  if (!pendingIntent || !deps.panelReady || !deps.panelWin || deps.panelWin.isDestroyed()) return;
  const intent = pendingIntent;
  pendingIntent = null;
  pushToPanel("assistant:view", intent);
  if (intent.guide) pushToPanel("assistant:guide", intent.guide);
}

function createPanel() {
  if (deps.panelWin) return;
  const sizeFile = deps.userData ? path.join(deps.userData, PANEL_SIZE_FILE) : null;
  const pet = deps.win ? ((deps.getPetRect && deps.getPetRect()) || deps.win.getBounds()) : null;
  const wa = (pet ? screen.getDisplayMatching(pet) : screen.getPrimaryDisplay()).workArea;
  const saved = sizeFile ? readPanelSize(sizeFile) : null;
  const width = Math.max(MIN_W, Math.min(saved ? saved.width : DEFAULT_W, wa.width - 16));
  const height = Math.max(MIN_H, Math.min(saved ? saved.height : DEFAULT_H, wa.height - 16));
  deps.panelWin = new BrowserWindow({
    width, height, show: false,
    transparent: true, frame: false, hasShadow: false,
    resizable: true, minWidth: MIN_W, minHeight: MIN_H, skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,          // 仅面板可点；桌宠本体仍不抢焦点
    webPreferences: {
      preload: path.join(__dirname, "..", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  // 拖拽缩放有连续 resized 事件，300ms 防抖后落盘，避免频繁写文件。
  let saveTimer = null;
  deps.panelWin.on("resized", () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!sizeFile || !deps.panelWin || deps.panelWin.isDestroyed()) return;
      writePanelSize(sizeFile, deps.panelWin.getBounds());
    }, 300);
  });
  // 面板需要麦克风做语音输入；只放行 media，其他权限一律拒绝。
  deps.panelWin.webContents.session.setPermissionRequestHandler((wc, permission, callback) => {
    callback(permission === "media" && wc === deps.panelWin.webContents);
  });
  // 面板常驻 floating，不用 screen-saver：
  // - 失焦后不能回到 screen-saver，否则会压住系统/其他应用的文件选择框和其他弹窗；
  // - floating 在系统对话框（modal panel）之下，输入法候选窗也正常显示；
  // - 卡片默认不再自动弹面板（autoPanel 默认关），不需要为全屏提醒常驻最高层。
  // 真正需要盖住全屏应用的快捷输入覆盖层仍在 host/quickask.js 单独使用 screen-saver。
  deps.panelWin.setAlwaysOnTop(true, "floating");
  deps.panelWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  deps.panelWin.on("close", (e) => {
    if (deps.quitting) { gateLog("[gate] QUIT panel close allowed"); return; }
    e.preventDefault();
    deps.panelWin.hide();
    if (deps.chatBeat) deps.chatBeat("closed");
    gateLog("[gate] QUIT panel close blocked by hide-on-close");
  });
  deps.panelWin.webContents.on("did-start-loading", () => {
    // 导航/重载开始才使旧渲染器的 ready 失效；不能在 did-finish-load 清零，
    // 因为 assistant.js 的 IPC ready 可能先于该事件到达主进程。
    deps.panelReady = false;
  });
  deps.panelWin.webContents.on("did-finish-load", () => {
    if (deps.lastBrief) deps.panelWin.webContents.send("assistant:brief", deps.lastBrief);
    if (deps.lastCard) deps.panelWin.webContents.send("assistant:card", deps.lastCard);
  });
  deps.panelWin.loadFile(path.join(__dirname, "..", "renderer", "assistant.html"));
  watchRenderer(deps.panelWin, "panel");
}

function placePanel() {
  if (!deps.panelWin || !deps.win) return;
  const b = (deps.getPetRect && deps.getPetRect()) || deps.win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const cur = deps.panelWin.getBounds(), w = cur.width, h = cur.height;
  let x = b.x + b.width + 12;
  if (x + w > wa.x + wa.width) x = b.x - w - 12;
  x = Math.round(Math.max(wa.x + 8, Math.min(wa.x + wa.width - w - 8, x)));
  const y = Math.round(Math.max(wa.y + 8, Math.min(wa.y + wa.height - h - 8, b.y - 80)));
  // 只定位，不重置尺寸：用户拖拽的宽高要保留。
  deps.panelWin.setPosition(x, y);
}

function showPanel() {
  if (typeof deps.forceBubbleCollapse === "function") deps.forceBubbleCollapse("panel");
  if (typeof deps.closeRingFromHost === "function") deps.closeRingFromHost();
  if (!deps.panelWin) createPanel();
  placePanel();
  deps.panelWin.showInactive();     // 显示但不抢走用户正在打字的焦点
  // 打开只发节拍；身体看向使用者，不把面板左右传给渲染器。
  if (deps.chatBeat) deps.chatBeat("open");
  // 面板常驻隐藏，重新打开时补一次刷新（插件任务可能在关闭期间变化）。
  pushToPanel("plugins:changed", { at: Date.now() });
}

/** 可等待的面板意图；view 仍由 renderer 白名单落地，未 ready 时不靠固定延时猜测。 */
function showPanelIntent(raw, guide) {
  const intent = normalizePanelIntent(raw);
  if (!intent) return { ok: false, reason: "bad-panel-intent" };
  pendingIntent = guide ? { ...intent, guide } : intent;
  showPanel();
  if (intent.focusInput) {
    deps.panelWin.show();
    deps.panelWin.focus();
    if (app && typeof app.focus === "function") app.focus({ steal: true });
  }
  flushIntent();
  return { ok: true };
}

/** 托盘「插件管理…」直达面板「插件」页。 */
function showPluginCenter() {
  showPanel();
  setTimeout(() => pushToPanel("assistant:view", "plugins"), 260);
}

  return { createPanel, placePanel, showPanel, showPanelIntent, showPluginCenter, ready: flushIntent };
}

module.exports = { createPanelApi, normalizePanelIntent, readPanelSize, writePanelSize };
