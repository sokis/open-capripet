// ipc/index.js — 主进程 IPC 注册（从 main.js 迁出，行为不变）。
// 只做通道接线：读写一律走 deps 上的 getter/setter，不持有运行时状态。
"use strict";

const { applyPetSetting } = require("../hostkit/pet-settings.js");
const { aboutInfo, showAbout } = require("../hostkit/about.js");
const { registerCatalogIpc } = require("../catalog/ipc.js");
const { registerCompanionIpc } = require("../companion/ipc.js");
const { registerBotIpc } = require("../bot/ipc.js");
const { registerPluginIpc } = require("../plugin-host/ipc.js");

function registerIpc(deps) {
  const {
    ipcMain, app, path, fs, screen, dialog, shell, clipboard,
    hostWindow, gateLog, saveState, loadState, validPackId,
    telemetryPayload, STATE_LABEL,
    resizePet, applyPetPos, applyPetFrame, currentViewportKind, saveCapture,
    toastUser, augmentBrief, ackTask, ackTaskDue, pushToPanel, showPetContextMenu,
    runInteractionClick, packSwitchSkinPatch,
    platform, pushSettings, rebuildTray, closeRingFromHost, showPanel, sendBootEnter,
  } = deps;

  const catalogIpc = registerCatalogIpc({ ipcMain, deps });
  const featureOn = catalogIpc.featureOn;

  // 面板是 alwaysOnTop 的独立窗口；无父窗口的打开对话框可能被前台应用挡住。
  // 让文件选择以当前可见面板为父窗口（macOS 会附成 sheet），并在打开前激活应用。
  const dialogParent = () => {
    const panel = deps.panelWin;
    if (!panel || panel.isDestroyed() || !panel.isVisible()) return null;
    try {
      panel.show();
      panel.focus();
      if (deps.app && typeof deps.app.focus === "function") deps.app.focus({ steal: true });
    } catch { /* 窗口已销毁时直接退回无父窗口 */ }
    return panel;
  };
  const showOpenDialog = (options) => {
    const parent = dialogParent();
    return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options);
  };
  const showSaveDialog = (options) => {
    const parent = dialogParent();
    return parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options);
  };
  const showMessageBox = (options) => {
    const parent = dialogParent();
    return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  };

  ipcMain.on("renderer:hotswap", (_e, payload) => {
    if (deps.packHost) deps.packHost.notifyHotSwapResult(payload);
  });
  ipcMain.on("renderer-ready", (_e, payload) => {
    if (deps.petWindow) deps.petWindow.forceCollapse("renderer-ready");
    if (deps.bubbleActions) deps.bubbleActions.rendererReady();
    if (deps.packHost) deps.packHost.notifyRendererReady(payload);
    // B0.1 身体感知：renderer-ready = 新一代渲染器，旧 percept 快照立刻作废。
    if (deps.bodyPercept) deps.bodyPercept.reset(payload && payload.bootId);
    if (deps.bodyActuator) deps.bodyActuator.reset("renderer-ready");
    // 面板先于宠物渲染器打开时，showPanel 发出的 chatBeat("open") 会落空（渲染器还没挂监听）；
    // 渲染器就绪时补发一次，避免面板开着、宠物却照常漫游。
    if (typeof deps.chatBeat === "function" && deps.panelWin && !deps.panelWin.isDestroyed() && deps.panelWin.isVisible()) {
      deps.chatBeat("open");
    }
    // 渲染器重载后要补发当前天气，否则换包/换肤后天气层消失
    if (deps.win && !deps.win.isDestroyed()) deps.win.webContents.send("weather:state", deps.lastWeatherFxState);
    if (typeof sendBootEnter === "function") sendBootEnter();
    gateLog(`[gate] G1 PASS frames=${JSON.stringify(payload && payload.frames)} mode=${(payload && payload.mode) || "unknown"} cfg=v${(payload && payload.configVersion) || "?"} pack=${(payload && payload.packId) || "-"} skin=${(payload && payload.skinId) || "-"}`);
    if (payload && payload.quality && payload.quality.ok === false && Array.isArray(payload.quality.warnings)) {
      gateLog(`[gate] G1 QUALITY ${JSON.stringify(payload.quality.warnings)}`);
    }
    if (payload && payload.gait) gateLog(`[gate] G1 GAIT ${JSON.stringify(payload.gait)}`);
    if (deps.telemetryEmit) {
      deps.telemetryEmit("lifecycle", "renderer.boot", {
        bootId: String((payload && payload.bootId) || "").slice(0, 40),
        cfg: Number(payload && payload.configVersion) || 0,
        packId: String((payload && payload.packId) || "").slice(0, 40),
        skinId: String((payload && payload.skinId) || "").slice(0, 40),
        mode: String((payload && payload.mode) || "unknown").slice(0, 10),
      });
    }
  });
  ipcMain.on("renderer-error", (_e, payload) => {
    gateLog(`[gate] G1 FAIL ${JSON.stringify(payload)}`);
    if (deps.telemetryEmit) {
      const p = payload && typeof payload === "object" ? payload : {};
      deps.telemetryEmit("error", "error.renderer", {
        reason: String(p.reason || "uncaught").slice(0, 40),
        code: String(p.code || "-").slice(0, 40),
        msgLen: String(p.message || "").length,
      });
    }
  });
  ipcMain.on("window:moveBy", (_e, dx, dy) => {
    const b = deps.petWindow && deps.petWindow.petRect();
    if (b) applyPetPos(b.x + dx, b.y + dy);
  });
  // 物理引擎用绝对定位。渲染端走 sendSync，必须在本回调里 setBounds 并 returnValue，
  // 这样开画前窗口已经接到新坐标，避免「新姿态画在旧窗口位置」的残影/来回跳。
  ipcMain.on("window:setPos", (e, x, y) => {
    try {
      e.returnValue = applyPetPos(x, y);
    } catch {
      e.returnValue = hostWindow.emptyAck({ x, y });
    }
  });
  ipcMain.on("window:setFrame", (e, b) => {
    try {
      e.returnValue = applyPetFrame(b);
    } catch {
      e.returnValue = hostWindow.emptyAck(b || {});
    }
  });
  const petSender = (e) => !!(deps.win && !deps.win.isDestroyed() && e.sender === deps.win.webContents);
  ipcMain.on("bubble:band", (e, request) => {
    if (!petSender(e) || !deps.petWindow) {
      e.returnValue = { ok: false, mode: "inline", granted: 0, reason: "bad-sender" };
      return;
    }
    try { e.returnValue = deps.petWindow.request(request); }
    catch { e.returnValue = { ok: false, mode: "inline", granted: 0, reason: "band-error" }; }
  });
  ipcMain.on("bubble:state", (e, report) => {
    if (!petSender(e)) return;
    if (deps.petWindow) deps.petWindow.report(report);
    if (deps.bubbleActions) deps.bubbleActions.report(report);
    if (deps.petWindow && typeof deps.petWindow.setBubbleFocusable === "function") {
      deps.petWindow.setBubbleFocusable(!!(report && report.visible === true && report.interactive === true));
    }
  });
  ipcMain.handle("bubble:action", async (e, request) => {
    if (!petSender(e)) return { ok: false, reason: "bad-sender" };
    return deps.bubbleActions ? deps.bubbleActions.invoke(request) : { ok: false, reason: "actions-unavailable" };
  });
  ipcMain.handle("viewport:kind", () => currentViewportKind());
  ipcMain.on("window:show", () => {
    if (deps.win && !deps.win.isDestroyed()) deps.win.showInactive();
  });
  ipcMain.on("window:hide", () => {
    if (deps.petWindow) deps.petWindow.forceCollapse("hide");
    if (deps.win && !deps.win.isDestroyed()) deps.win.hide();
  });
  ipcMain.on("host:log", (_e, msg) => gateLog(String(msg)));
  ipcMain.on("perf:fps", (_e, n, seq, micro, aware, pos, extra) => {
    const xtra = extra && typeof extra === "object" ? extra : {};
    const bits = [];
    if (xtra.desyncMax != null) bits.push(`desyncMax=${xtra.desyncMax}`);
    if (xtra.ghostMax != null) bits.push(`ghostMax=${xtra.ghostMax}`);
    if (xtra.blobsMax != null) bits.push(`blobsMax=${xtra.blobsMax}`);
    if (xtra.poseStill != null) bits.push(`poseStill=${xtra.poseStill}`);
    gateLog(`[perf] renderer ${n} fps pos=${pos || 0}/s micro=${micro || "-"} aware=${aware || "-"} states=${seq || "-"}${bits.length ? " " + bits.join(" ") : ""}`);
    if (deps.telemetryMetric) deps.telemetryMetric(telemetryPayload(n, seq, micro, aware, pos, xtra));
    // 指标统一走遥测总线：按档位限速后再分发给订阅者（含 telemetry.read 插件）。
  });
  ipcMain.on("pet:ghost", (_e, p) => {
    const d = p || {};
    const parts = [`[ghost] ${d.kind || "spike"} state=${d.state || "-"}`];
    if (d.score != null) parts.push(`score=${d.score}`);
    if (d.blobs != null) parts.push(`blobs=${d.blobs}`);
    if (d.persist != null) parts.push(`persist=${d.persist}`);
    if (d.masses != null) parts.push(`masses=${Array.isArray(d.masses) ? d.masses.join(",") : d.masses}`);
    if (d.solid != null) parts.push(`solid=${d.solid}`);
    if (d.note) parts.push(String(d.note).slice(0, 120));
    gateLog(parts.join(" "));
    if (deps.telemetryEmit) {
      deps.telemetryEmit("perf", "telemetry.ghost", {
        score: Number(d.score) || 0,
        blobs: Number(d.blobs) || 0,
        double: !!d.double,
      });
    }
  });
  // 渲染器主动上报的结构化业务事件；domain/type 在宿主侧按白名单校验。
  ipcMain.on("telemetry:event", (_e, type, meta) => {
    if (!deps.telemetryEmit || typeof type !== "string") return;
    if (!/^(app|renderer|ui|assistant|tray|pack|skin|env|plugin|gate|error|telemetry)\./.test(type)) return;
    const domain = type.startsWith("ui.") ? "ui"
      : type.startsWith("assistant.") ? "assistant"
      : type.startsWith("tray.") ? "tray"
      : type.startsWith("plugin.") ? "plugin"
      : type.startsWith("gate.") ? "gate"
      : type.startsWith("error.") ? "error"
      : type.startsWith("telemetry.") ? "perf"
      : type.startsWith("pack.") || type.startsWith("skin.") || type.startsWith("env.") ? "pack"
      : "lifecycle";
    deps.telemetryEmit(domain, type, meta || {});
  });
  ipcMain.handle("telemetry:snapshot", () => {
    try { return { ok: true, snapshot: deps.telemetrySnapshot ? deps.telemetrySnapshot() : null }; }
    catch (error) { return { ok: false, error: error.message }; }
  });
  // 托盘实时显示当前动作，也便于从日志核对「是否真的不往复」
  ipcMain.on("pet:state", (_e, st) => {
    const label = STATE_LABEL[st] || st || "-";
    deps.lastPetState = st || "idle";
    if (deps.petStateItem) {
      deps.petStateItem.label = `此刻：${label}`;
      if (deps.tray && deps.trayMenu) deps.tray.setContextMenu(deps.trayMenu);
    }
    if (deps.tray) deps.tray.setToolTip(`${(deps.cfg && deps.cfg.petName) || "小羯"} · ${label}`);
    gateLog(`[state] ${st}`);
  });
  // B0.1 身体感知：renderer 1Hz + 变化上报（单向）。只收宠物窗；白名单/夹紧/≤1KB 在 body/percept.js。
  ipcMain.on("pet:percept", (e, payload) => {
    if (!petSender(e) || !deps.bodyPercept) return;
    deps.bodyPercept.ingest(payload);
  });
  // B0.3 动作即时回执：actFromCommand / playAction 的结果（只收宠物窗；不是 assistant:action-result 终态账本）。
  ipcMain.on("pet:action-result", (e, payload) => { if (petSender(e) && deps.bodyActuator) deps.bodyActuator.ack(payload); });
  // Agent 接入状态与授权（面板「Agent」页用）；授权改动立即写盘并热加载。
  ipcMain.handle("agent:status", () => (deps.agentHost ? deps.agentHost.status() : { running: false }));
  ipcMain.handle("agent:scopes:set", (_e, scopes) => (
    deps.agentHost ? deps.agentHost.setScopes(scopes) : { running: false }
  ));
  // AI 驱动回执：arrived / interrupted / accepted；只有前两种值得记日志。
  ipcMain.on("pet:drive-state", (_e, payload) => {
    const drive = deps.petDrive || (deps.agentHost && deps.agentHost.petDrive);
    if (drive) drive.driveState(payload);
    const status = payload && payload.status;
    if (status === "arrived" || status === "interrupted") {
      gateLog(`[drive] ${status} mode=${(payload && payload.mode) || "-"}`);
    }
  });
  ipcMain.handle("window:getMoveBounds", () => {
    const b = deps.win.getBounds();
    const pet = deps.petWindow.petRect() || b;
    const nearest = screen.getDisplayNearestPoint({ x: pet.x + pet.width / 2, y: pet.y + pet.height / 2 });
    // base 只保留星环语义；pet 才是 windowed 的运动与尺寸真源，band 不得污染 P。
    const ringBase = deps.ringWindow && typeof deps.ringWindow.getBase === "function"
      ? deps.ringWindow.getBase()
      : null;
    return {
      win: b,
      base: ringBase || pet,
      pet,
      work: nearest.workArea,
      primary: screen.getPrimaryDisplay().workArea,
      displays: screen.getAllDisplays().map((d) => d.workArea)
    };
  });
  ipcMain.on("window:setSize", (_e, pt) => resizePet(pt));
  ipcMain.on("click-through:apply", (_e, on) => {
    // on: 空白处穿透；鼠标悬停在宠物本体上时渲染端会恢复可点
    deps.lastIgnoreMouseEvents = hostWindow.applyIgnoreMouse(deps.win, on);
  });
  ipcMain.on("pet:contextmenu", () => showPetContextMenu());
  // 包级点击规则由宿主求值并回 handled；渲染器据此决定是否还要跑自己的点击轮播，
  // 否则同一击会产出两条 ActionResult（规则动作 + 轮播动作）。
  ipcMain.handle("pet:click", (_e, state) => ({
    handled: typeof runInteractionClick === "function" ? runInteractionClick(state) === true : false,
  }));
  ipcMain.handle("ring:bloom", (_e, payload) => {
    if (!deps.ringWindow) return { ok: false, reason: "no-ring" };
    if (payload && payload.open && deps.petWindow) deps.petWindow.forceCollapse("ring-open");
    const plan = deps.ringWindow.bloom(payload || {});
    // 宿主兜底关窗（渲染端没发 fromRenderer）时，通知渲染端按实际窗复位宠物尺寸/位置；
    // 否则窗口缩回 160 后宠物仍按开花尺寸 286 画，只会露出左上角一块。
    if (payload && payload.open === false && !payload.fromRenderer
      && deps.win && !deps.win.isDestroyed()) {
      deps.win.webContents.send("pet:cmd", { type: "ringReset", base: plan && plan.bounds });
    }
    return plan;
  });
  ipcMain.on("ring:host", (_e, cmd) => {
    if (cmd === "more") {
      // 先收环，等窗口真正缩回基础尺寸再弹菜单；开花窗坐标下弹出的菜单会离宠物很远。
      const closing = typeof closeRingFromHost === "function" && closeRingFromHost(() => showPetContextMenu({ anchor: "pet" }));
      if (!closing) showPetContextMenu();
      return;
    }
    if (typeof closeRingFromHost === "function") closeRingFromHost();
    if (cmd === "chat" || cmd === "notes") {
      if (typeof deps.showPanel === "function") deps.showPanel();
      else if (typeof showPanel === "function") showPanel();
      const view = cmd === "notes" ? "todo" : "care";
      setTimeout(() => pushToPanel("assistant:view", view), 260);
    }
  });
  ipcMain.handle("settings:get", () => deps.settings);
  // 面板「宠物」页改桌宠设置：与托盘共用 core/pet-settings 的单源写入。
  ipcMain.handle("settings:set", (_e, key, value) => {
    const r = applyPetSetting({
      settings: deps.settings, win: deps.win, platform,
      saveState, pushSettings,
    }, key, value);
    if (r.ok) rebuildTray();
    return r;
  });
  // 称呼：宠物名字 + 对用户的称呼。与包 persona 默认值合并，写 pet-state.json。
  ipcMain.handle("identity:set", (_e, payload) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    return deps.packHost.setIdentity(payload);
  });
  ipcMain.handle("app:onboarded", () => !!deps.currentState().onboarded);
  ipcMain.on("app:onboarded", () => saveState({ onboarded: true }));
  ipcMain.handle("app:save-capture", async (_e, opts) => {
    const args = opts && typeof opts === "object" ? opts : {};
    let out;
    if (args.desktop) {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      out = path.join(app.getPath("desktop"), `${app.getName()}-${stamp}.png`);
    }
    const p = await saveCapture(out);
    if (p && args.reveal) shell.showItemInFolder(p);
    return p;
  });
  ipcMain.handle("app:about", async (_e, opts) => {
    if (opts && opts.silent) return { ok: true, ...aboutInfo({ app, packHost: deps.packHost }) };
    return showAbout({ app, dialog, shell, packHost: deps.packHost });
  });
  ipcMain.handle("app:open-data-dir", async () => {
    const dir = app.getPath("userData");
    const err = await shell.openPath(dir);
    return err ? { ok: false, error: err } : { ok: true, path: dir };
  });
  ipcMain.handle("app:login-item:get", () => {
    try { return { ok: true, enabled: !!platform.getLoginItem() }; }
    catch (e) { return { ok: false, enabled: false, error: e.message }; }
  });
  ipcMain.handle("app:login-item:set", (_e, enabled) => {
    try {
      platform.setLoginItem(!!enabled);
      const actual = !!platform.getLoginItem();
      rebuildTray();
      return { ok: true, enabled: actual };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // ---------- 宠物包 / 皮肤 / 情境 IPC ----------
  ipcMain.handle("config:get", () => deps.cfg);
  ipcMain.handle("pack:list", () => deps.packHost ? { ok: true, packs: deps.packHost.listPacks() } : { ok: false, error: "pack-host-not-ready" });
  ipcMain.handle("pack:info", () => deps.packHost ? { ok: true, ...deps.packHost.info() } : { ok: false, error: "pack-host-not-ready" });
  ipcMain.handle("pack:import", async () => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    const r = await showOpenDialog({
      properties: ["openDirectory"],
      title: "选择小羯宠物包或外部宠物目录",
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, error: "canceled" };
    try {
      const loaded = deps.packHost.importFrom(r.filePaths[0]);
      return { ok: true, id: loaded.manifest.id };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle("pack:remove", async (_e, id) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    if (!validPackId(id)) return { ok: false, error: "bad-id" };
    try { return await deps.packHost.remove(id); }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle("pack:switch", async (_e, target) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    if (!target || typeof target !== "object" || Array.isArray(target)) return { ok: false, error: "bad-target" };
    if (target.pack !== undefined && !validPackId(target.pack)) return { ok: false, error: "bad-pack" };
    if (target.skin !== undefined && target.skin !== null && !validPackId(target.skin)) return { ok: false, error: "bad-skin" };
    const next = {};
    if (target.pack !== undefined) next.pack = target.pack;
    if (target.skin !== undefined) next.skin = target.skin;
    try {
      const before = deps.packHost.info();
      const result = await deps.packHost.switchTo(next);
      if (!result.ok) return result;
      if (next.pack) {
        const skinPatch = packSwitchSkinPatch(before, next);
        saveState({ packMode: "pinned", activePack: next.pack, ...(skinPatch || {}) });
      }
      if (next.skin !== undefined) {
        const actual = deps.packHost.info().skinId;
        if (next.skin && actual !== next.skin) {
          // 皮肤加载失败会回退基础皮肤；写“实际生效”的模式与皮肤，别把坏 id 写回状态。
          saveState({ skinMode: "auto", activeSkin: null });
          toastUser("皮肤不可用，已回退基础皮肤");
        } else {
          saveState({ skinMode: next.skin ? "pinned" : "auto", activeSkin: actual });
        }
      }
      return result;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle("pack:setLanguage", (_e, code) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    const r = deps.packHost.setLanguage(code);
    if (r && r.ok) rebuildTray();
    return r;
  });
  ipcMain.handle("extensions:list", () => deps.packHost
    ? { ok: true, extensions: deps.packHost.extensionList(), errors: deps.packHost.extensionErrors }
    : { ok: false, error: "pack-host-not-ready" });
  ipcMain.handle("extensions:setEnabled", async (_e, id, enabled) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    if (!validPackId(id) || typeof enabled !== "boolean") return { ok: false, error: "bad-args" };
    try { return await deps.packHost.setExtensionEnabled(id, enabled); }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle("extensions:install", async () => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    const r = await showOpenDialog({ properties: ["openDirectory"], title: "选择内容扩展包目录" });
    if (r.canceled || !r.filePaths[0]) return { ok: false, error: "canceled" };
    return deps.packHost.installExtension(r.filePaths[0]);
  });
  ipcMain.handle("extensions:uninstall", async (_e, id) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    if (!validPackId(id)) return { ok: false, error: "bad-id" };
    try { return await deps.packHost.uninstallExtension(id); }
    catch (e) { return { ok: false, error: e.message }; }
  });
  // 剧情：列表带进度与「现在适不适合演」；开始/停止只下发命令，节拍器在渲染器。
  ipcMain.handle("stories:list", () => deps.packHost
    ? { ok: true, stories: featureOn("pet.stories") ? deps.packHost.storyLibrary() : [] }
    : { ok: false, error: "pack-host-not-ready" });
  ipcMain.handle("stories:start", (_e, key) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    if (!featureOn("pet.stories")) return { ok: false, error: "feature-disabled" };
    if (typeof key !== "string" || !key || key.length > 120) return { ok: false, error: "bad-key" };
    return deps.packHost.storyStart(key);
  });
  ipcMain.handle("stories:stop", (_e, key) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    return deps.packHost.storyStop(typeof key === "string" ? key : null);
  });
  ipcMain.on("story:progress", (_e, payload) => {
    if (!deps.packHost) return;
    try { deps.packHost.storyReport(payload); } catch { /* 进度写失败不能影响播放 */ }
  });
  ipcMain.handle("extensions:detail", (_e, id) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    if (!validPackId(id)) return { ok: false, error: "bad-id" };
    try { return deps.packHost.extensionDetail(id); }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle("extensions:preview", (_e, payload) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    if (!payload || typeof payload !== "object" || !validPackId(payload.id)) {
      return { ok: false, error: "bad-args" };
    }
    try { return deps.packHost.extensionPreview(payload.id, payload); }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle("env:list", () => deps.packHost ? { ok: true, envs: deps.packHost.listEnvs(), issues: deps.packHost.envIssues } : { ok: false, error: "pack-host-not-ready" });
  ipcMain.handle("env:setDisabled", async (_e, ids) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    if (!Array.isArray(ids) || !ids.every(validPackId)) return { ok: false, error: "bad-ids" };
    // 除了格式，还要确认情境确实存在；未知 id 不写状态。
    const known = new Set(deps.packHost.info().envs.map((x) => x.id));
    if (!ids.every((x) => known.has(x))) return { ok: false, error: "bad-ids" };
    try {
      // PackHost 内部 patchState + tick；外层不再重复 saveState。
      await deps.packHost.setDisabledEnvs(ids);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle("env:setManual", async (_e, id) => {
    if (!deps.packHost) return { ok: false, error: "pack-host-not-ready" };
    if (id !== null && !validPackId(id)) return { ok: false, error: "bad-id" };
    if (id !== null) {
      const known = new Set(deps.packHost.info().envs.map((x) => x.id));
      if (!known.has(id)) return { ok: false, error: "bad-id" };
    }
    try {
      await deps.packHost.setManualEnv(id);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // ---------- 场景化助理 IPC ----------
  // 全部走 handle(invoke) 拿返回值，面板任何按钮都能得到明确结果，不会「点了没反应」。
  const ok = (fn) => async (_e, ...args) => {
    if (!deps.assistant) return { ok: false, error: "assistant-not-ready" };
    try { return await fn(...args); } catch (e) { return { ok: false, error: e.message }; }
  };
  // 「记住你」：本地记忆/约定/提议/工作日志的读与用户确认；不写遥测。
  registerCompanionIpc({ ipcMain, deps, featureOn });
  registerBotIpc({ ipcMain, deps });
  registerPluginIpc({
    deps, ipcMain, app, path, fs, shell, clipboard,
    showOpenDialog, showSaveDialog, showMessageBox,
  });
  ipcMain.handle("assistant:brief", ok(() => augmentBrief(deps.assistant.brief())));
  ipcMain.handle("assistant:act", ok((id, action, value) => {
    const r = deps.assistant.act(id, action, value);
    if (r && r.ok && action === "done") ackTask("done", r.item && r.item.title);
    // 卡片动作的账本记录在 AssistantService.act() 里发（单一来源，别在这里再记一遍）
    return r;
  }));
  ipcMain.handle("assistant:scene", ok((s, mins) => deps.assistant.setScene(s, mins)));
  ipcMain.handle("assistant:scene:auto", ok(() => deps.assistant.clearScene()));
  ipcMain.handle("assistant:mood", ok((m) => deps.assistant.setMood(m)));
  // v16 情绪工具：快照 / 外部微调 / 回到自动；写操作同样返回明确结果
  ipcMain.handle("assistant:mood:snapshot", ok(() => deps.assistant.moodSnapshot()));
  ipcMain.handle("assistant:mood:nudge", ok((raw) => deps.assistant.nudgeMood(raw)));
  ipcMain.handle("assistant:mood:auto", ok(() => deps.assistant.clearMood()));
  ipcMain.handle("assistant:setting", ok((k, v) => deps.assistant.setSetting(k, v)));
  ipcMain.handle("assistant:location", ok((loc) => deps.assistant.setLocation(loc)));
  ipcMain.handle("assistant:event:add", ok((e) => deps.assistant.addEvent(e)));
  ipcMain.handle("assistant:event:remove", ok((id) => deps.assistant.removeEvent(id)));
  ipcMain.handle("assistant:quickadd", ok((text) => deps.assistant.quickAdd(text)));
  ipcMain.handle("assistant:inject", ok((raw) => ({ ok: deps.assistant.push(raw, "internal") })));
  // 用户自定义提醒规则：默认 6 条只读，这里只管用户自己加的；写入后下一 tick 生效。
  ipcMain.handle("assistant:rules", ok((action, payload) => {
    const rules = deps.assistant.rules;
    if (!rules) return { ok: false, error: "rules-not-ready" };
    const defaults = (deps.assistant.cfg.reminderRules || []).map((r) => ({
      id: r.id, title: r.title, body: r.body, at: r.at || null, afterMin: r.afterMin ?? null,
    }));
    if (action === "add") {
      const r = rules.add(payload || {});
      if (!r.ok) return { ok: false, error: r.error, rules: rules.list(), defaults };
      deps.assistant.userRules = rules.list();
      return { ok: true, rule: r.rule, rules: r.rules, defaults };
    }
    if (action === "remove") {
      const r = rules.remove(payload && payload.id);
      deps.assistant.userRules = rules.list();
      return { ok: r.ok, error: r.ok ? undefined : r.error, rules: rules.list(), defaults };
    }
    return { ok: true, rules: rules.list(), defaults, file: rules.file };
  }));
  ipcMain.handle("assistant:weather:refresh", ok(async () => { await deps.assistant.refreshWeather(); return { ok: true }; }));
  ipcMain.handle("assistant:debug", ok(() => deps.assistant.debug()));
  ipcMain.handle("chat:send", ok((text) => deps.chatHost.send(text)));
  ipcMain.handle("chat:history", ok(() => deps.chatHost.snapshot()));
  ipcMain.handle("chat:abort", ok(() => deps.chatHost.abort()));
  ipcMain.handle("chat:clear", ok(() => deps.chatHost.clear()));
  ipcMain.handle("chat:status", ok(async () => deps.aiHost.status()));
  ipcMain.handle("ai:config:get", ok(() => deps.aiHost.configGet()));
  ipcMain.handle("ai:config:set", ok((patch) => deps.aiHost.configSet(patch)));
  ipcMain.handle("ai:key:set", ok((provider, key) => deps.aiHost.keySet(provider, key)));
  ipcMain.handle("ai:key:clear", ok((provider) => deps.aiHost.keyClear(provider)));
  ipcMain.handle("ai:models:list", ok((provider, baseUrl) => deps.aiHost.models(provider, baseUrl)));
  ipcMain.handle("ai:test", ok(() => deps.aiHost.test()));
  ipcMain.handle("voice:speak", ok((text) => deps.voice.speak(text)));
  ipcMain.handle("voice:status", ok(async () => deps.voice.status()));
  ipcMain.handle("voice:transcribe", ok(async (base64) => deps.voice.transcribe(base64)));
  ipcMain.handle("voice:auto-read", ok((enabled) => deps.voice.setAutoRead(enabled === true)));
  ipcMain.on("quickask:hide", () => { if (deps.quickAsk) deps.quickAsk.hide(); });
  ipcMain.on("assistant:panel:hide", () => {
    if (deps.panelWin && !deps.panelWin.isDestroyed()) deps.panelWin.hide();
    // 面板 UI 走 hide 而不是 close：必须补 closed，否则 chatBeat / 30 分钟 pauseUntil 会一直卡住自主游。
    const qaOpen = deps.quickAsk && typeof deps.quickAsk.isVisible === "function" && deps.quickAsk.isVisible();
    if (!qaOpen && typeof deps.chatBeat === "function") deps.chatBeat("closed");
  });
  ipcMain.on("assistant:panel:ready", () => {
    deps.panelReady = true;
    if (deps.lastBrief) pushToPanel("assistant:brief", deps.lastBrief);
    if (deps.lastCard) pushToPanel("assistant:card", deps.lastCard);
    if (typeof deps.panelIntentReady === "function") deps.panelIntentReady();
  });
  ipcMain.on("assistant:action-result", (_e, r) => {
    if (r && typeof r === "object" && deps.assistant && deps.assistant.onActionResult) deps.assistant.onActionResult(r);
  });
  // 任务到期气泡的送达回执：只有渲染器确认真的显示了，宿主才写 notifiedAt。
  ipcMain.on("assistant:toast:ack", (_e, token) => {
    if (typeof ackTaskDue === "function") ackTaskDue(token);
  });
  // 渲染端上报的是「本帧实际生效的倍率」，面板据此展示运行态真值
  ipcMain.on("mood:applied", (_e, p) => { if (deps.assistant) deps.assistant.noteMoodApplied(p); });
}

module.exports = { registerIpc };
