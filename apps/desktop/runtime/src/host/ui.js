// host/ui.js — 主窗口创建与渲染器生命周期（从 main.js 迁出，行为不变）。
"use strict";

const { registerRendererProtocol, rendererIndexURL } = require("./renderer-protocol");

function createUiApi(deps) {
  const {
    screen, gateLog, wait, path, evidenceDir, fs, platform, BASE_SIZE,
    loadState, BrowserWindow, isGateRun, saveCapture, saveState, rememberPetExtent,
    clampNum, hostWindow, rebuildTray,
  } = deps;


// ---------- 窗口 ----------
// 渲染进程守护：崩了就自动重载，并把原因写进日志。
// 没有这段的话，renderer 挂掉只会留下一片透明窗口，用户看到的是「桌宠消失了/崩了」，
// 而日志里干干净净，只能靠猜。
function watchRenderer(w, tag) {
  const wc = w.webContents;
  wc.on("render-process-gone", (_e, d) => {
    gateLog(`[gate] ${tag} renderer-gone reason=${d.reason} exitCode=${d.exitCode}`);
    if (d.reason === "clean-exit") return;
    setTimeout(() => { try { if (!w.isDestroyed()) w.reload(); } catch { /* ignore */ } }, 800);
  });
  wc.on("unresponsive", () => gateLog(`[gate] ${tag} unresponsive`));
  wc.on("responsive", () => gateLog(`[gate] ${tag} responsive-again`));
  wc.on("did-fail-load", (_e, code, desc, url) =>
    gateLog(`[gate] ${tag} did-fail-load ${code} ${desc} ${String(url).slice(-60)}`));
  wc.on("preload-error", (_e, p, err) => gateLog(`[gate] ${tag} preload-error ${p} ${err && err.message}`));
}

function createWindow() {
  const display = screen.getPrimaryDisplay();
  const size = platform.windowSize(display, BASE_SIZE);
  const saved = loadState();
  const wa = display.workArea;

  // 计算初始位置；若保存位置不在任何显示器内（如显示器已断开），回退到主屏右下角
  let x = Number.isFinite(saved.x) ? saved.x : wa.x + wa.width - size - 40;
  let y = Number.isFinite(saved.y) ? saved.y : wa.y + wa.height - size - 20;
  const onAnyScreen = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return x >= a.x - size && x < a.x + a.width && y >= a.y - size && y < a.y + a.height;
  });
  if (!onAnyScreen) { x = wa.x + wa.width - size - 40; y = wa.y + wa.height - size - 20; }

  deps.win = new BrowserWindow({
    width: saved.width || size,
    height: saved.height || size,
    x,
    y,
    transparent: true,
    frame: false,
    hasShadow: false,
    // 圆角在 macOS 透明置顶小窗上会多出一层合成蒙版，移动时容易留下边角残影。
    roundedCorners: false,
    // 透明窗在 macOS 上若不显式给全透明底，WindowServer 移动时可能留下上一帧残影。
    backgroundColor: "#00000000",
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: deps.settings.alwaysOnTop,
    focusable: false, // 不抢焦点：绝不打断打字办公
    // 可交互气泡会把 focusable 临时置 true；第一次点击仍须直接落在按钮上，不能只激活窗口。
    acceptFirstMouse: true,
    show: false,      // 先不显示，加载完用 showInactive() 出场，避免把本应用变成「前台应用」
    webPreferences: {
      preload: path.join(__dirname, "..", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  deps.win.setAlwaysOnTop(deps.settings.alwaysOnTop, platform.alwaysOnTopLevel());
  deps.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  {
    const b = deps.win.getBounds();
    rememberPetExtent(b.width, b.height);
  }
  deps.lastIgnoreMouseEvents = false;
  deps.win.setIgnoreMouseEvents(false);
  // 渲染端 shader / JS 报错转发到门禁日志：WebGL 黑屏时不用开 DevTools 也能定位
  const consoleSeen = new Map();
  deps.win.webContents.on("console-message", (...args) => {
    const first = args[0];
    const info = (first && typeof first === "object" && "message" in first)
      ? { level: first.level, message: first.message }
      : { level: args[1], message: args[2] };
    const lv = String(info.level).toLowerCase();
    if (!(Number(info.level) >= 2 || lv === "warning" || lv === "error")) return;
    // WebGL 每帧都可能刷同一条警告，同文案最多记 3 次，别把门禁日志冲爆
    const msg = String(info.message);
    const key = msg.slice(0, 160);
    const n = consoleSeen.get(key) || 0;
    if (n >= 3) return;
    consoleSeen.set(key, n + 1);
    gateLog(`[console:${info.level}] ${msg.slice(0, 1800)}${n ? ` (x${n + 1})` : ""}`);
  });
  // 门禁不播新手引导/启动招呼：它们会在断言窗口里抢气泡，造成假失败。
  // xpet:// 特权协议：渲染器 ESM import 在 file:// 下会被 CORS 拦住。
  registerRendererProtocol();
  deps.win.loadURL(rendererIndexURL(isGateRun));

  // 无焦点出场：show:true 会让 macOS 把本应用置为前台，于是「前台应用线索」
  // 读回来永远是自己（Electron），场景判断等于瞎掉。showInactive 不激活应用。
  const appear = () => { try { if (!deps.win.isDestroyed() && !deps.win.isVisible()) deps.win.showInactive(); } catch { /* ignore */ } };
  deps.win.once("ready-to-show", appear);
  setTimeout(appear, 1500);   // ready-to-show 万一不触发（透明窗偶发），兜底也要出现
  watchRenderer(deps.win, "pet");

  // G3 自检：ready 后 2s
  setTimeout(() => {
    const b = deps.win.getBounds();
    const inScreen = screen.getAllDisplays().some((d) => {
      const wa2 = d.workArea;
      return b.x >= wa2.x - b.width && b.x < wa2.x + wa2.width &&
             b.y >= wa2.y - b.height && b.y < wa2.y + wa2.height;
    });
    const checks = {
      visible: deps.win.isVisible(),
      alwaysOnTop: deps.win.isAlwaysOnTop(),
      notFocusable: !deps.win.isFocusable(),
      inScreen,
      transparent: true,
      width: b.width,
      height: b.height
    };
    const pass = Object.values(checks).every(Boolean);
    gateLog(`[gate] G3 ${pass ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
  }, 2000);

  // G4 取证：带 --gate-capture 启动时自动保存窗口画面到工程目录
  if (process.argv.includes("--gate-capture")) {
    setTimeout(async () => {
      const p = await saveCapture();
      gateLog(`[gate] G4 evidence ${p || "FAILED"}`);
    }, 3500);
  }
  // 动画连续性取证：连续采 6 张，用于确认补间后帧间是渐变而非跳切
  if (process.argv.includes("--gate-motion")) {
    setTimeout(async () => {
      const dir = evidenceDir();
      for (let i = 0; i < 8; i++) {
        const img = await deps.win.capturePage();
        fs.writeFileSync(path.join(dir, `motion_${i}.png`), img.toPNG());
        await new Promise(r => setTimeout(r, 280));
      }
      gateLog("[gate] MOTION 8 frames saved");
    }, 4000);
  }

  // 物理引擎取证：合成一次「按下 → 拖动 → 松手」，采样窗口真实位移曲线。
  // 用来验证弹簧滞后跟随、抛掷初速度、重力/弹跳、空气阻力确实生效，而不只是代码存在。
  if (process.argv.includes("--gate-physics")) {
    setTimeout(async () => {
      const wc = deps.win.webContents;
      const trace = [];
      const snap = (tag) => { const b = deps.win.getBounds(); trace.push([tag, b.x, b.y]); };
      const ev = (el, type, x, y, buttons) => wc.executeJavaScript(
        `${el}.dispatchEvent(new MouseEvent('${type}',{bubbles:true,screenX:${x},` +
        `screenY:${y},clientX:100,clientY:100,buttons:${buttons}}))`, true
      );
      await ev("document", "mousedown", 800, 500, 1);
      snap("down");
      // 往左上拖，远离屏幕右下角，给抛掷/弹跳留足可视空间
      for (let i = 1; i <= 14; i++) {
        await ev("window", "mousemove", 800 - i * 10, 500 - i * 4, 1);
        await wait(28);
        if (i % 2 === 0) snap("drag" + i);
      }
      await ev("window", "mouseup", 660, 444, 0);
      snap("up");
      for (let i = 0; i < 18; i++) { await wait(80); snap("free" + i); }
      fs.writeFileSync(
        path.join(evidenceDir(), "physics-trace.json"),
        JSON.stringify(trace, null, 1)
      );
      gateLog("[gate] PHYSICS trace " + trace.map((t) => `${t[0]}:${t[1]},${t[2]}`).join(" "));
    }, 4500);
  }

  // 自主漫游取证：不开任何人工输入，纯采样窗口位置，验证宠物自己会走动
  if (process.argv.includes("--gate-roam")) {
    setTimeout(async () => {
      const trace = [];
      for (let i = 0; i < 22; i++) {
        const b = deps.win.getBounds();
        trace.push([b.x, b.y]);
        await new Promise((r) => setTimeout(r, 650));
      }
      fs.writeFileSync(path.join(evidenceDir(), "roam-trace.json"), JSON.stringify(trace));
      const xs = trace.map(t => t[0]), ys = trace.map(t => t[1]);
      gateLog(`[gate] ROAM trace spanX=${Math.max(...xs) - Math.min(...xs)} spanY=${Math.max(...ys) - Math.min(...ys)} ` +
              trace.map(t => `${t[0]},${t[1]}`).join(" "));
    }, 1000);
  }

  // 主动互动取证：合成「快速靠近 / 滚轮 / 长按松手」，从 perf 日志的
  // aware= 字段核对事件真的进了状态机，而不是只写在代码里。
  if (process.argv.includes("--gate-awareness")) {
    setTimeout(async () => {
      const wc = deps.win.webContents;
      const b = deps.win.getBounds();
      const cx = Math.round(b.x + b.width / 2), cy = Math.round(b.y + b.height / 2);
      const ev = (el, expr) => wc.executeJavaScript(`${el}.dispatchEvent(${expr})`, true);
      wc.send("pointer:global", { x: cx + 900, y: cy - 60 });
      await wait(60);
      wc.send("pointer:global", { x: cx + 40, y: cy - 30 });
      gateLog("[gate] AWARENESS rush dispatched");
      await wait(900);
      await ev("document", "new WheelEvent('wheel',{bubbles:true,deltaY:-120})");
      await wait(500);
      await ev("document", "new WheelEvent('wheel',{bubbles:true,deltaY:120})");
      await wait(600);
      await ev("document", `new MouseEvent('mousedown',{bubbles:true,screenX:${cx},screenY:${cy},clientX:64,clientY:64,buttons:1})`);
      await wait(780);
      await ev("window", `new MouseEvent('mouseup',{bubbles:true,screenX:${cx},screenY:${cy},clientX:64,clientY:64,buttons:0})`);
      gateLog("[gate] AWARENESS wheel + longpress dispatched");
    }, 6000);
  }

  deps.win.on("moved", () => {
    if (deps.isBubbleBandMutating && deps.isBubbleBandMutating()) return;
    const b = (deps.getPetRect && deps.getPetRect()) || deps.win.getBounds();
    saveState({ x: b.x, y: b.y });
  });

  const pushDisplayMetrics = () => {
    if (!deps.win || deps.win.isDestroyed()) return;
    if (deps.forceBubbleCollapse) deps.forceBubbleCollapse("display-change");
    const b = (deps.getPetRect && deps.getPetRect()) || deps.win.getBounds();
    const nearest = screen.getDisplayNearestPoint({ x: b.x, y: b.y });
    deps.win.webContents.send("display:metrics-changed", {
      work: nearest.workArea,
      primary: screen.getPrimaryDisplay().workArea,
      displays: screen.getAllDisplays().map((d) => d.workArea)
    });
  };
  screen.on("display-metrics-changed", pushDisplayMetrics);
  screen.on("display-added", pushDisplayMetrics);
  screen.on("display-removed", pushDisplayMetrics);
}

// 按逻辑边长（CSS px）重置宠物窗口正方尺寸并持久化
function resizePet(pt) {
  if (!deps.win) return;
  if (deps.forceBubbleCollapse) deps.forceBubbleCollapse("resize");
  // 普通上限 600；隐藏设置（连点尺寸滑块 10 次解锁）打开后放开到防崩溃的保护值。
  const unlimited = !!(deps.settings && deps.settings.petSizeUnlimited);
  const asked = Math.round(Number(pt));
  if (!Number.isFinite(asked)) return;
  pt = Math.max(96, Math.min(unlimited ? 4096 : 600, asked));
  const b = deps.win.getBounds();
  const d = screen.getDisplayNearestPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  const s = platform.windowSize(d, pt);
  // 以「脚底中心」为锚点缩放：否则 setBounds 只认左上角，放大时角色会往下掉一截
  const cx = b.x + b.width / 2, by = b.y + b.height;
  const wa = d.workArea;
  const x = Math.round(clampNum(cx - s / 2, wa.x, wa.x + wa.width - s));
  const y = Math.round(clampNum(by - s, wa.y, wa.y + wa.height - s));
  rememberPetExtent(s, s);
  hostWindow.applyFrame(deps.win, { x, y, width: s, height: s }, { animate: false });
  saveState({ x, y, width: s, height: s });
  // 渲染器持有自己的 P.w/P.h 与漫游边界；不同步就会继续按旧尺寸巡逻，把大窗推出屏幕。
  if (deps.win.webContents && !deps.win.webContents.isDestroyed()) {
    deps.win.webContents.send("pet:cmd", { type: "sync" });
  }
  setTimeout(rebuildTray, 120);        // 「尺寸」里的勾选要跟着变（延后一拍，避开菜单收起时机）
}

  return { createWindow, watchRenderer, resizePet };
}

module.exports = { createUiApi };
