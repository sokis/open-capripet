// platform.js — 双平台差异适配层。主进程其他代码禁止出现 process.platform 判断。
const { app } = require("electron");
const path = require("path");
const fs = require("fs");
const { execFile } = require("child_process");

const IS_MAC = process.platform === "darwin";
const IS_WIN = process.platform === "win32";

function alwaysOnTopLevel() {
  // macOS: screen-saver 级盖过全屏应用；Windows 仅支持 normal/floating，用 floating
  return IS_MAC ? "screen-saver" : "floating";
}

function trayIconPath() {
  const name = IS_MAC ? "trayTemplate.png" : "tray.png";
  const p = path.join(__dirname, "..", "..", "assets", "tray", name);
  return fs.existsSync(p) ? p : undefined; // Electron 无图标时用默认
}

function windowSize(display, basePt) {
  // Windows 高分屏按 DPI 换算，macOS Electron 用 DIP 无需处理
  if (IS_WIN) {
    const sf = display.scaleFactor || 1;
    return Math.round(basePt * Math.max(1, Math.min(sf, 3)));
  }
  return basePt;
}

// macOS 桌宠不占 Dock，常驻菜单栏；Windows 无 Dock，空实现
function hideDock() {
  if (IS_MAC && app.dock) app.dock.hide();
}

// 磁盘占用率：fs.statfsSync 是 Node 内置，跨平台，无外部命令、无原生模块
function diskUsagePct() {
  try {
    const st = fs.statfsSync(IS_WIN ? "C:\\" : "/");
    const total = st.blocks * st.bsize;
    const free = st.bavail * st.bsize;
    if (!total) return null;
    return Math.round((1 - free / total) * 100);
  } catch {
    return null;
  }
}

function screenshotSupported() {
  // 双平台统一走主进程的 app:capture（win.capturePage），无需外部命令
  return true;
}

function screenshotCommand(outPath) {
  // 保留接口占位；实际取证由 app:capture IPC 完成（跨平台一致）
  return null;
}

// 前台应用名：场景判定要用的唯一「输入信号」。
// macOS 走 lsappinfo（LaunchServices 内置工具，**不需要辅助功能权限**），
// 比 osascript 问 System Events 的门槛低得多——后者默认会弹授权框，
// 这也是之前这条线索一直空着的原因。
function frontAppName(cb) {
  if (IS_MAC) {
    execFile("lsappinfo", ["front"], { timeout: 3000 }, (e1, out1) => {
      const asn = String(out1 || "").trim();
      if (e1 || !asn) return cb(null);
      execFile("lsappinfo", ["info", "-only", "name", asn], { timeout: 3000 }, (e2, out2) => {
        if (e2) return cb(null);
        // 新旧 macOS 两种输出：
        //   旧： "LSDisplayName"="Safari"
        //   新： "Ghostty" ASN:0x0-0x43043: (in front)
        const text = String(out2 || "");
        const m = /"LSDisplayName"="([^"]*)"/i.exec(text) || /^\s*"([^"]+)"/m.exec(text);
        cb(m && m[1] ? m[1].slice(0, 80) : null);
      });
    });
    return;
  }
  if (IS_WIN) {
    const cmd = "Add-Type -Namespace W -Name U -MemberDefinition '[DllImport(\"user32.dll\")] " +
      "public static extern System.IntPtr GetForegroundWindow();'; " +
      "$h=[W.U]::GetForegroundWindow(); (Get-Process | Where-Object {$_.MainWindowHandle -eq $h} | " +
      "Select-Object -First 1).ProcessName";
    execFile("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], { timeout: 2000 },
      (e, out) => cb(!e && out ? String(out).trim().slice(0, 80) || null : null));
    return;
  }
  cb(null);
}

function setLoginItem(enabled) {
  app.setLoginItemSettings({ openAtLogin: enabled });
}

function getLoginItem() {
  return app.getLoginItemSettings().openAtLogin;
}

/** macOS：本次是不是由登录项拉起；非 mac / 取不到时按手动启动处理。 */
function wasOpenedAtLogin() {
  try { return !!app.getLoginItemSettings().wasOpenedAtLogin; } catch { return false; }
}

module.exports = {
  IS_MAC,
  IS_WIN,
  alwaysOnTopLevel,
  trayIconPath,
  windowSize,
  hideDock,
  diskUsagePct,
  screenshotSupported,
  screenshotCommand,
  setLoginItem,
  getLoginItem,
  wasOpenedAtLogin,
  frontAppName
};
