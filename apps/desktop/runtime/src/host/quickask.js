// host/quickask.js — 快捷输入覆盖层：Command+Shift+Space 唤起，回车发送后隐藏。
// 面板仍是兜底入口（历史与设置），这里只负责「一句话快速说」。
"use strict";

function createQuickAskApi(deps) {
  const { BrowserWindow, path, screen, globalShortcut, gateLog, isQuitting, onShow, onHide } = deps;
  let win = null;
  let blurTimer = 0;

  function ensure() {
    if (win && !win.isDestroyed()) return win;
    const wa = screen.getPrimaryDisplay().workArea;
    win = new BrowserWindow({
      x: wa.x, y: wa.y, width: wa.width, height: wa.height,
      show: false, frame: false, transparent: true, hasShadow: false,
      resizable: false, skipTaskbar: true, alwaysOnTop: true, focusable: true,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "..", "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.loadFile(path.join(__dirname, "..", "renderer", "quickask.html"));
    // 失焦延迟关闭：macOS 上透明覆盖层的 focus 偶发被系统抢一下，
    // 立即 hide 会让用户看到「按了快捷键一闪就没」。150ms 内重新聚焦就不关。
    win.on("blur", () => {
      clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        if (win && !win.isDestroyed() && win.isVisible() && !win.isFocused()) hide();
      }, 150);
    });
    win.on("close", (e) => {
      if (isQuitting && isQuitting()) return;
      e.preventDefault();
      hide();
    });
    return win;
  }

  function show() {
    const w = ensure();
    if (w.isVisible()) { w.focus(); return; }
    clearTimeout(blurTimer);
    w.show();
    w.focus();
    w.webContents.send("quickask:show");
    if (onShow) onShow();
    gateLog("[quickask] show");
  }

  function hide() {
    if (win && !win.isDestroyed() && win.isVisible()) {
      win.hide();
      if (onHide) onHide();
      gateLog("[quickask] hide");
    }
  }

  function toggle() {
    if (win && !win.isDestroyed() && win.isVisible()) hide();
    else show();
  }

  function register() {
    try {
      const ok = globalShortcut.register("CommandOrControl+Shift+Space", toggle);
      gateLog(`[quickask] shortcut Command+Shift+Space registered=${ok}`);
      return ok;
    } catch (e) {
      gateLog(`[quickask] shortcut FAIL ${e.message}`);
      return false;
    }
  }

  return {
    show,
    hide,
    toggle,
    register,
    isVisible: () => !!(win && !win.isDestroyed() && win.isVisible()),
    getWin: () => win,
  };
}

module.exports = { createQuickAskApi };
