// capture.js — 窗口画面截图落盘（门禁 G4 取证 / 手动「保存当前画面」）。
"use strict";
const fs = require("fs");
const path = require("path");

async function saveCapture(win, outPath, opts) {
  if (!win || (typeof win.isDestroyed === "function" && win.isDestroyed())) return null;
  const evidenceDir = opts && opts.evidenceDir;
  const log = (opts && opts.log) || (() => {});
  try {
    const img = await win.capturePage();
    // 门禁要固定路径（工程内 g4-evidence.png）；手动保存写桌面，
    // 绝不能写进 .app 包内部——打包后那是在改自己的安装包。
    const p = outPath || path.join(evidenceDir(), "g4-evidence.png");
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, img.toPNG());
    return p;
  } catch (e) {
    log(`[capture] FAIL ${e.message}`);
    return null;
  }
}

module.exports = { saveCapture };
