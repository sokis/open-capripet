// tray/index.js — 托盘装配、菜单模板与窗口显隐（从 main.js 迁出，行为不变）。
// 所有共享状态都通过 deps 的 getter/setter 读写，模块自己不持有主进程变量。
"use strict";

const { applyPetSetting } = require("../hostkit/pet-settings.js");
const { showAbout } = require("../hostkit/about.js");
const { shortExtensionLabel } = require("../host/ring-catalog.js");

function createTrayApi(deps) {
  const {
    app, path, Menu, Tray, nativeImage, screen, shell, dialog, platform,
    gateLog, saveState, flushState, makeTrayIcon, toastUser, pushToPanel,
    showPanel, showPluginCenter, saveCapture, resizePet, pushSettings,
    getCfg, releaseGuard, BASE_SIZE, LEAVE_ANIM_MS, DEFAULT_SETTINGS,
    STATE_LABEL, isGateRun,
  } = deps;
  // 只改「指代当前这只宠物」的文案；产品名、应用菜单与数据目录不跟着改。
  const petName = () => {
    const c = typeof getCfg === "function" ? getCfg() : null;
    return (c && c.petName) || "小羯";
  };
function createTray() {
  const p = platform.trayIconPath();
  const icon = p ? nativeImage.createFromPath(p) : makeTrayIcon();
  // 模板图：macOS 会按菜单栏明暗自动反色，深色桌面下也不会变成一团黑
  if (p && platform.IS_MAC) icon.setTemplateImage(true);
  deps.tray = new Tray(icon);
  deps.tray.setToolTip(`${petName()} · 摩羯座科技小羊`);
  gateLog(`[gate] TRAY icon=${p ? "asset" : "fallback"} ` +
          `size=${icon.getSize().width}x${icon.getSize().height} empty=${icon.isEmpty()}`);
  rebuildTray();
}

// 托盘是桌宠唯一稳定的入口：窗口不抢焦点、不占 Dock、还可能被隐藏。
// 所以每一项都必须点得动、并且状态回显准确。菜单在状态变化时**整份重建**——
// 复用同一个 Menu 对象不会刷新 checked，勾选状态会永远停在启动那一刻。
function rebuildTray() {
  if (!deps.tray || deps.tray.isDestroyed()) return;
  const menu = Menu.buildFromTemplate(trayTemplate());
  deps.trayMenu = menu;
  deps.sysInfoItem = menu.getMenuItemById("sys-info");
  deps.petStateItem = menu.getMenuItemById("pet-state");
  deps.assistantStateItem = menu.getMenuItemById("assistant-state");
  deps.tray.setContextMenu(menu);
}

// 离场动画期间窗口仍然 isVisible，但用户意图已经是「隐藏」。
// 托盘文案和「叫回来」都按这个逻辑可见性判断，否则会闪回「隐藏小羯」。
function petVisible() {
  return !!(deps.win && !deps.win.isDestroyed() && deps.win.isVisible() && !deps.winLeaving);
}

function showPetWindow() {
  if (!deps.win || deps.win.isDestroyed()) return;
  const wasHidden = !deps.win.isVisible() || deps.winLeaving;
  clearTimeout(deps.winHideTimer);
  deps.winHideTimer = 0;
  deps.winLeaving = false;
  deps.win.showInactive();                                     // 不抢焦点，桌宠不该打断打字
  deps.win.setAlwaysOnTop(deps.settings.alwaysOnTop, platform.alwaysOnTopLevel());
  deps.win.moveTop();
  if (wasHidden) {
    // 从隐藏回到桌面：淡入 + 打一声招呼；门禁里跳过招呼，避免抢气泡断言。
    deps.win.webContents.send("pet:cmd", { type: "enter" });
    if (!isGateRun) deps.win.webContents.send("pet:greet");
  }
}

function hidePetWindow() {
  if (typeof deps.forceBubbleCollapse === "function") deps.forceBubbleCollapse("hide");
  if (typeof deps.closeRingFromHost === "function") deps.closeRingFromHost();
  if (!deps.win || deps.win.isDestroyed() || !deps.win.isVisible()) return;
  deps.winLeaving = true;
  deps.win.webContents.send("pet:cmd", { type: "leave" });
  clearTimeout(deps.winHideTimer);
  deps.winHideTimer = setTimeout(() => {
    deps.winHideTimer = 0;
    deps.winLeaving = false;
    try { if (deps.win && !deps.win.isDestroyed()) deps.win.hide(); } catch { /* ignore */ }
    rebuildTray();
  }, LEAVE_ANIM_MS);
}

function togglePetVisible() {
  if (!deps.win) return;
  if (petVisible()) hidePetWindow();
  else showPetWindow();
  rebuildTray();
}

// 「叫回来」：宠物走到屏幕外/被其他窗口盖住的逃生口。窗口位置由渲染端持有，
// 主进程直接 setBounds 会被下一帧覆盖，所以必须让渲染端重新同步一次。
function recallPet() {
  if (typeof deps.forceBubbleCollapse === "function") deps.forceBubbleCollapse("recall");
  if (typeof deps.closeRingFromHost === "function") deps.closeRingFromHost();
  if (!deps.win) return;
  const d = screen.getPrimaryDisplay(), wa = d.workArea;
  const b = (deps.getPetRect && deps.getPetRect()) || deps.win.getBounds();
  const x = Math.round(wa.x + (wa.width - b.width) / 2);
  const y = Math.round(wa.y + (wa.height - b.height) / 2);
  deps.win.setBounds({ x, y, width: b.width, height: b.height });
  saveState({ x, y });
  if (!petVisible()) showPetWindow();
  deps.win.moveTop();
  deps.win.webContents.send("pet:cmd", { type: "sync", unfreeze: true });
  rebuildTray();
}

function requestQuit() {
  if (typeof deps.forceBubbleCollapse === "function") deps.forceBubbleCollapse("quit");
  if (typeof deps.closeRingFromHost === "function") deps.closeRingFromHost();
  gateLog(`[gate] QUIT request pid=${process.pid} panel=${!!deps.panelWin} pet=${!!deps.win}`);
  flushState();                // v31：退出前同步落盘，别让 500ms debounce 吃掉最后一次设置改动
  deps.quitting = true;                 // 放行 panelWin 的 close，否则退出会被拦回去
  try { if (deps.assistant) deps.assistant.stop(); } catch (e) { gateLog(`[gate] QUIT stop FAIL ${e.message}`); }
  // 有过超时/OOM 的插件 runtime 时，Electron 的原生退出可能卡住；状态已落盘，硬退出。
  if (deps.pluginManager && deps.pluginManager.poisonLeaks > 0) {
    try { if (deps.win && !deps.win.isDestroyed()) deps.win.destroy(); } catch { /* ignore */ }
    try { if (deps.panelWin && !deps.panelWin.isDestroyed()) deps.panelWin.destroy(); } catch { /* ignore */ }
    try { releaseGuard(); } catch { /* ignore */ }
    process.kill(process.pid, "SIGKILL");
    return;
  }
  // 退出前让宠物蜷起道晚安；门禁不播动画，直接退出，避免拖慢 32 项门禁。
  if (!deps.isGateRun && deps.win && !deps.win.isDestroyed() && deps.win.isVisible()) {
    deps.win.webContents.send("pet:cmd", { type: "quit" });
    setTimeout(() => app.quit(), 700);
    setTimeout(() => gateLog(`[gate] QUIT still alive 1.5s after quit animation`), 1500);
    return;
  }
  app.quit();
  setTimeout(() => gateLog(`[gate] QUIT still alive 1.2s after app.quit()`), 1200);
}

async function importPackDialog() {
  if (!deps.packHost) return;
  // 与面板入口一样：先保证面板可见并作为父窗口，否则托盘唤起的选择框可能被前台挡住。
  if (typeof showPanel === "function") showPanel();
  const panel = deps.panelWin;
  const parent = panel && !panel.isDestroyed() && panel.isVisible() ? panel : null;
  try {
    if (deps.app && typeof deps.app.focus === "function") deps.app.focus({ steal: true });
    if (parent) { parent.show(); parent.focus(); }
  } catch { /* 窗口已销毁时退回无父窗口 */ }
  const options = { properties: ["openDirectory"], title: "选择小羯宠物包或外部宠物目录" };
  const r = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  if (r.canceled || !r.filePaths[0]) return;
  try {
    const loaded = deps.packHost.importFrom(r.filePaths[0]);
    gateLog(`[pack] imported from tray ${loaded.manifest.id}`);
  } catch (e) {
    gateLog(`[pack] import FAIL ${e.message}`);
    if (deps.win) deps.win.webContents.send("assistant:toast", { text: `导入失败：${e.message.split("\n")[0]}`, tone: "warn" });
  }
  if (deps.tray) rebuildTray();
}

// 换包未显式指定皮肤时，判断是否需要把“皮肤已被迫回退”写回状态。
// 只在「原本锁定具体皮肤 + 新包实际生效为基础皮肤」时返回补丁；pinned 基础皮肤保持 pinned。
function packSwitchSkinPatch(before, target) {
  if (target.skin !== undefined) return null;   // 显式换肤由调用方单独处理
  if (before.skinMode === "pinned" && before.skinId && deps.packHost.info().skinId === null) {
    toastUser("皮肤在新包不可用，已回退基础皮肤");
    return { skinMode: "auto", activeSkin: null };
  }
  return null;
}

async function switchPackFromTray(id) {
  if (!deps.packHost) return;
  const before = deps.packHost.info();
  if (id === before.packId) {
    // 同包点击也要能退出「自动换包」：走 setPolicy 锁到当前包，不传 skin 避免掉皮肤。
    try { await deps.packHost.setPolicy({ packMode: "pinned", activePack: id }); }
    catch (e) { gateLog(`[pack] pin pack FAIL ${e.message}`); toastUser(e.message); }
    if (deps.tray) rebuildTray();
    return;
  }
  // 不传 skin：能兼容的皮肤跟过去，不兼容时由 PackHost 回退基础皮肤。
  const r = await deps.packHost.switchTo({ pack: id });
  if (deps.emitEvent) deps.emitEvent("pack", "pack.switch", { from: before.packId || "-", to: id || "-", ok: !!r.ok });
  if (!r.ok) {
    gateLog(`[pack] tray switch FAIL ${r.error}`);
    toastUser(`切换宠物包失败：${String(r.error).split("\n")[0]}`);
  } else {
    const skinPatch = packSwitchSkinPatch(before, { pack: id });
    saveState({ packMode: "pinned", activePack: id, ...(skinPatch || {}) });
  }
  if (deps.tray) rebuildTray();
}

async function switchSkinFromTray(id) {
  if (!deps.packHost) return;
  const info = deps.packHost.info();
  const r = await deps.packHost.switchTo({ pack: info.packId, skin: id });
  if (deps.emitEvent) deps.emitEvent("pack", "skin.swap", { from: info.skinId || "-", to: id || "base", ok: !!r.ok });
  if (!r.ok) {
    gateLog(`[pack] tray skin FAIL ${r.error}`);
    toastUser(`切换皮肤失败：${String(r.error).split("\n")[0]}`);
  } else {
    const actual = deps.packHost.info().skinId;
    if (id && actual !== id) {
      // 请求的皮肤被拒绝，PackHost 已回退基础皮肤：状态按“实际生效”写。
      saveState({ skinMode: "auto", activeSkin: null });
      toastUser("皮肤不可用，已回退基础皮肤");
    } else {
      saveState({ skinMode: id ? "pinned" : "auto", activeSkin: actual });
    }
  }
  if (deps.tray) rebuildTray();
}

// 明确选“基础皮肤”并锁定（与“跟随情境自动换肤”区分）。
async function switchBaseSkinFromTray() {
  if (!deps.packHost) return;
  const info = deps.packHost.info();
  const r = await deps.packHost.switchTo({ pack: info.packId, skin: null });
  if (deps.emitEvent) deps.emitEvent("pack", "skin.swap", { from: info.skinId || "-", to: "base", ok: !!r.ok });
  if (!r.ok) {
    gateLog(`[pack] tray base skin FAIL ${r.error}`);
    toastUser(`切换皮肤失败：${String(r.error).split("\n")[0]}`);
  } else {
    saveState({ skinMode: "pinned", activeSkin: null });
  }
  if (deps.tray) rebuildTray();
}

async function removePackFromTray(id) {
  if (!deps.packHost) return;
  try {
    const r = await deps.packHost.remove(id);
    if (!r.ok) throw new Error(r.error);
  } catch (e) {
    gateLog(`[pack] remove FAIL ${e.message}`);
    toastUser(`卸载失败：${String(e.message).split("\n")[0]}`);
  }
  if (deps.tray) rebuildTray();
}

function packSubmenu() {
  const info = deps.packHost.info();
  return [
    ...info.packs.map((p) => ({
      label: `${p.name}${p.builtin ? "（内置）" : ""}`,
      type: "radio",
      checked: info.packId === p.id,
      click: () => { void switchPackFromTray(p.id); },
    })),
    { type: "separator" },
    {
      label: "跟随情境自动换包",
      type: "radio",
      checked: info.packMode === "auto",
      click: () => {
        // 走 PackHost.setPolicy：它负责 patchState + tick，并在切目标前清理 failedTargets。
        void (async () => {
          try { await deps.packHost.setPolicy({ packMode: "auto" }); }
          catch (e) { gateLog(`[pack] auto pack FAIL ${e.message}`); toastUser(e.message); }
          setTimeout(rebuildTray, 150);
        })();
      },
    },
    { type: "separator" },
    { label: "导入宠物包…", click: () => { void importPackDialog(); } },
    {
      label: "卸载当前包",
      enabled: !info.builtin && info.packId !== "capricorn",
      click: () => { void removePackFromTray(info.packId); },
    },
  ];
}

function skinSubmenu() {
  const info = deps.packHost.info();
  return [
    {
      label: "跟随情境自动换肤",
      type: "radio",
      checked: info.skinMode === "auto",
      click: () => { void switchSkinFromTray(null); },
    },
    { type: "separator" },
    {
      label: "基础皮肤",
      type: "radio",
      checked: info.skinMode !== "auto" && !info.skinId,
      click: () => { void switchBaseSkinFromTray(); },
    },
    ...info.skins.map((s) => ({
      label: s.name,
      type: "radio",
      checked: info.skinMode === "pinned" && info.skinId === s.id,
      click: () => { void switchSkinFromTray(s.id); },
    })),
  ];
}

const LANG_LABEL = { zh: "中文", en: "English" };
function languageSubmenu() {
  const info = deps.packHost.info();
  return (info.languages || []).map((code) => ({
    label: LANG_LABEL[code] || code.toUpperCase(),
    type: "radio",
    checked: info.language === code,
    click: () => {
      const r = deps.packHost.setLanguage(code);
      if (!r.ok) toastUser(r.error);
      if (deps.tray) rebuildTray();
    },
  }));
}

function envSubmenu() {
  const info = deps.packHost.info();
  return [
    {
      label: "自动（按条件匹配）",
      type: "radio",
      checked: !info.manualEnv,
      click: () => {
        // setManualEnv 内部 patchState + tick，避免外层重复 saveState。
        void (async () => {
          try { await deps.packHost.setManualEnv(null); }
          catch (e) { gateLog(`[env] auto FAIL ${e.message}`); toastUser(e.message); }
          setTimeout(rebuildTray, 150);
        })();
      },
    },
    { type: "separator" },
    ...info.envs.map((e) => ({
      label: `强制 ${e.name}`,
      type: "radio",
      checked: info.manualEnv === e.id,
      click: () => {
        void (async () => {
          try { await deps.packHost.setManualEnv(e.id); }
          catch (err) { gateLog(`[env] manual FAIL ${err.message}`); toastUser(err.message); }
          setTimeout(rebuildTray, 150);
        })();
      },
    })),
    { type: "separator" },
    ...info.envs.map((e) => ({
      label: `启用 ${e.name}`,
      type: "checkbox",
      checked: !e.disabled,
      click: (item) => {
        const disabled = new Set(info.disabledEnvs);
        if (item.checked) disabled.delete(e.id); else disabled.add(e.id);
        void (async () => {
          try { await deps.packHost.setDisabledEnvs([...disabled]); }
          catch (err) { gateLog(`[env] disabled FAIL ${err.message}`); toastUser(err.message); }
          setTimeout(rebuildTray, 150);
        })();
      },
    })),
  ];
}

function trayTemplate() {
  const dflt = require("../assistant/defaults.json");
  const as = deps.assistant ? deps.assistant.settings : dflt.settings;
  const b = deps.lastBrief || null;
  const visible = petVisible();
  const curW = deps.win ? ((deps.getPetRect && deps.getPetRect()) || deps.win.getBounds()).width : BASE_SIZE;
  const extActions = extensionActionMenu();
  const d = screen.getPrimaryDisplay();

  const sceneSub = Object.entries(dflt.scenes).map(([id, v]) => ({
    label: v.label, type: "radio", checked: !!b && b.scene === id,
    click: () => {
      if (!deps.assistant) return;
      deps.assistant.setScene(id, 120);
      setTimeout(rebuildTray, 150);
    }
  }));
  const moodSub = Object.keys(dflt.emotion.explicitMoods).map((m) => ({
    // 手动心情的真源是 brief.mood.manual；emotion.key 是派生情绪，会随时间漂移。
    label: m, type: "radio", checked: !!(b && b.mood && b.mood.manual === m),
    click: () => {
      if (!deps.assistant) return;
      deps.assistant.setMood(m);
      setTimeout(rebuildTray, 150);
    }
  }));
  // 助理侧设置：勾选值来自 assistant.settings，改完重建菜单让勾选立刻对上。
  // webhook / mail 默认关闭，必须用 === true；其余默认开启，用 !== false。
  const aToggle = (label, key, opts = {}) => ({
    label, type: "checkbox", checked: opts.offByDefault ? as[key] === true : as[key] !== false,
    click: (item) => {
      if (deps.assistant) deps.assistant.setSetting(key, item.checked);
      setTimeout(rebuildTray, 150);
    }
  });
  // 桌宠侧设置：统一走 settings + saveState + pushSettings，重建菜单同步勾选
  const pToggle = (label, key) => ({
    // 用默认值表判勾选：`settings[key] !== false` 会把「默认关」的键（hud / autoPanel）显示成已勾选
    label, type: "checkbox", checked: (key in deps.settings ? deps.settings[key] : DEFAULT_SETTINGS[key]) === true,
    click: (item) => {
      // 与面板「宠物」页共用同一写入路径，避免两套副作用。
      applyPetSetting(deps, key, item.checked);
      setTimeout(rebuildTray, 120);
    }
  });

  let loginChecked = false;
  try { loginChecked = platform.getLoginItem(); } catch { /* 未签名 / 开发态可能取不到 */ }

  const stats = deps.lastStats
    ? `CPU ${deps.lastStats.cpu}% · 内存 ${deps.lastStats.mem == null ? "--" : deps.lastStats.mem + "%"}` +
      ` · 磁盘 ${deps.lastStats.disk == null ? "--" : deps.lastStats.disk + "%"}`
    : "系统状态：采样中…";
  const petLabel = `此刻：${STATE_LABEL[deps.lastPetState] || deps.lastPetState}`;
  // 情境可解释：只列真正生效的（停用的不会出现在 activeEnvIds 里）
  let envLabel = "情境：无";
  if (deps.packHost) {
    const info = deps.packHost.info();
    const names = new Map(info.envs.map((e) => [e.id, e.name]));
    const active = info.activeEnvIds.map((id) => names.get(id) || id);
    const cfgNow = getCfg();
    const bubblePaused = !!(cfgNow && cfgNow.bubble && cfgNow.bubble.enabled === false);
    if (active.length) {
      envLabel = `情境：${active.join(" + ")}${bubblePaused ? " · 气泡只用于提醒" : ""}`;
    }
  }
  const asLabel = b
    ? `助理：${b.sceneLabel} / ${b.emotion.label}` + (b.weather ? ` · ${b.weather.summary}` : "")
    : "助理：初始化…";
  const sizeItem = (label, pt) => ({
    label, type: "radio", checked: curW === platform.windowSize(d, pt),
    click: () => resizePet(pt)
  });

  // 右键菜单只保留 5 个常用直达 + 5 个分组二级菜单 + 顶部状态行。
  // 具体开关与子功能全部收进二级，避免一屏 30 行；完整设置仍在助理面板。
  const packItems = deps.packHost ? [
    { label: "宠物包", submenu: packSubmenu() },
    { label: "皮肤", submenu: skinSubmenu() },
    // 没有情境时不渲染空壳子菜单
    ...(deps.packHost.info().envs.length ? [{ label: "情境", submenu: envSubmenu() }] : []),
    // 单语言包也显示单项，明确告知当前包的支持范围
    { label: "语言", submenu: languageSubmenu() },
    {
      label: "尺寸",
      submenu: [sizeItem("小 96", 96), sizeItem("中 128", 128), sizeItem("大 160", 160), sizeItem("超大 600", 600)],
    },
    ...(extActions ? [extActions] : []),
  ] : [];
  const assistantItems = [
    { label: "打开 / 定位面板", click: () => showPanel() },
    {
      // 快速提醒：打开面板待办页并聚焦输入框，一句话建提醒
      label: "提醒我…",
      click: () => {
        showPanel();
        setTimeout(() => pushToPanel("assistant:quickadd:focus", null), 260);
      }
    },
    pToggle("卡片到达时自动打开面板", "autoPanel"),
    { type: "separator" },
    {
      label: "切换场景",
      submenu: [
        {
          label: "自动判定（按时间 / 日程）",
          click: () => { if (deps.assistant) { deps.assistant.clearScene(); setTimeout(rebuildTray, 150); } }
        },
        { type: "separator" },
        ...sceneSub
      ]
    },
    { label: "设置我的心情", submenu: moodSub },
    {
      label: "打开情绪工具",
      click: () => {
        showPanel();
        setTimeout(() => pushToPanel("assistant:view", "mood"), 260);
      }
    },
    { label: "回到自动情绪", click: () => { if (deps.assistant) { deps.assistant.clearMood(); setTimeout(rebuildTray, 150); } } },
    { type: "separator" },
    {
      label: "提醒与通知",
      submenu: [
        aToggle("主动提醒", "reminders"),
        aToggle("天气与场景化提示", "weather"),
        aToggle("邮件 / 通知接入", "notifications"),
        aToggle("自动场景切换", "autoScene"),
        { type: "separator" },
        aToggle("本地通知接口（webhook）", "webhook", { offByDefault: true }),
        aToggle("Mail.app 未读轮询", "mail", { offByDefault: true }),
        { type: "separator" },
        {
          label: "发一封测试邮件提醒",
          click: () => deps.assistant && deps.assistant.push({
            title: "测试邮件 · 项目周报", body: "这是一条本地演示通知，可点按钮走完后续处理。",
            sender: "demo@example.com", kind: "mail", priority: "high",
            url: "https://example.com/weekly", actions: ["open_url", "snooze", "done"]
          }, "internal")
        },
        { label: "立即刷新天气", click: () => deps.assistant && deps.assistant.refreshWeather() }
      ]
    }
  ];
  const appearanceItems = [
    pToggle("窗口置顶", "alwaysOnTop"),
    pToggle("鼠标穿透（空白处）", "clickThrough"),
    pToggle("双击打开星环", "ringOnDoubleClick"),
    pToggle("安静模式（少冒泡）", "quiet"),
    pToggle("自主溜达（自己在桌面走动）", "roam"),
    pToggle("感知全局鼠标（视线跟随 / 主动互动）", "aware"),
    { type: "separator" },
    pToggle("3D 立体光照 / 视差", "threeD"),
    pToggle("灵动小动作（微表情 / 粒子）", "micro"),
    pToggle("科技流光 / 昼夜色温", "tech"),
  ];
  const systemItems = [
    {
      label: "开机自启", type: "checkbox", checked: loginChecked,
      click: (item) => {
        platform.setLoginItem(item.checked);
        setTimeout(rebuildTray, 120);       // 以系统真实状态回读为准
      }
    },
    { type: "separator" },
    pToggle("系统状态联动", "monitor"),
    pToggle("显示状态数值（CPU/内存/磁盘）", "hud"),
    { type: "separator" },
    {
      label: "保存当前画面…",
      click: async () => {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        const p = await saveCapture(path.join(app.getPath("desktop"), `${petName()}-${stamp}.png`));
        if (p) shell.showItemInFolder(p);
      }
    },
    {
      label: "打开数据目录",
      click: () => shell.openPath(app.getPath("userData"))
    },
  ];
  const pluginItems = [
    { label: "插件管理…", click: () => showPluginCenter() },
    ...(deps.pluginManager && deps.pluginManager.contributions().length ? [
      { type: "separator" },
      ...deps.pluginManager.contributions().map((c) => ({
        id: c.key,
        label: `[${c.pluginName}] ${c.label}`,
        enabled: c.enabled,
        click: () => { try { c.click(); } catch (e) { gateLog(`[plugin] tray click FAIL ${e.message}`); } },
      })),
    ] : []),
  ];

  return [
    { label: `${visible ? "隐藏" : "显示"}${petName()}`, click: () => togglePetVisible() },
    { label: "打开星环", click: () => { if (deps.win) deps.win.webContents.send("pet:cmd", { type: "ring", open: true }); } },
    { label: "打开助理面板", click: () => showPanel() },
    { label: "能做什么？", click: () => { showPanel(); setTimeout(() => pushToPanel("assistant:view", "map"), 260); } },
    { label: `把${petName()}叫回来（居中）`, click: () => recallPet() },
    { type: "separator" },
    ...(packItems.length ? [{ label: "宠物", submenu: packItems }] : []),
    { label: "场景化助理", submenu: assistantItems },
    { label: "外观与互动", submenu: appearanceItems },
    { label: "系统与数据", submenu: systemItems },
    { label: "插件", submenu: pluginItems },
    { type: "separator" },
    { id: "pet-state", label: petLabel, enabled: false },
    { id: "env-state", label: envLabel, enabled: false },
    { id: "assistant-state", label: asLabel, enabled: false },
    { id: "sys-info", label: stats, enabled: false },
    { type: "separator" },
    { label: "关于小羯…", click: () => { void showAbout({ app, dialog, shell, packHost: deps.packHost }).catch(() => {}); } },
    { label: "退出小羯　⌥⌘Q", click: () => requestQuit() }
  ];
}

// 星环「更多」与宠物右键共用的资料片动作入口：目录有 6 个上限，这里给全部动作兜底。
function extensionActionMenu() {
  const exts = (deps.packHost && deps.packHost.extensions) || [];
  const groups = [];
  for (const ext of exts) {
    const actions = (ext.actions && ext.actions.actions) || [];
    if (!actions.length) continue;
    groups.push({
      label: shortExtensionLabel(ext.manifest && ext.manifest.name, ext.id),
      submenu: actions.map((a) => ({
        label: a.label || a.id,
        click: () => {
          if (!deps.win || deps.win.isDestroyed()) return;
          if (typeof deps.closeRingFromHost === "function") deps.closeRingFromHost();
          deps.win.webContents.send("pet:cmd", { type: "action", id: a.id, tone: "curious" });
        },
      })),
    });
  }
  return groups.length ? { label: "资料片动作", submenu: groups } : null;
}

// 右键宠物本体弹出的快捷菜单（由渲染端触发）
function showPetContextMenu(anchor) {
  if (!deps.win) return;
  if (typeof deps.forceBubbleCollapse === "function") deps.forceBubbleCollapse("pet-menu");
  const extMenu = extensionActionMenu();
  const menu = Menu.buildFromTemplate([
    { label: "打个招呼", click: () => deps.win.webContents.send("pet:greet") },
    { label: "睡觉 / 唤醒", click: () => deps.win.webContents.send("pet:sleep") },
    ...(extMenu ? [extMenu] : []),
    { type: "separator" },
    { label: `${petVisible() ? "隐藏" : "显示"}${petName()}`, click: () => togglePetVisible() },
    { label: `把${petName()}叫回来（居中）`, click: () => recallPet() },
    {
      label: "保存当前画面…",
      click: async () => {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        const p = await saveCapture(path.join(app.getPath("desktop"), `${petName()}-${stamp}.png`));
        if (p) shell.showItemInFolder(p);
      }
    },
    { type: "separator" },
    { label: "打开助理面板", click: () => showPanel() },
    { type: "separator" },
    { label: "退出小羯", click: () => requestQuit() }
  ]);
  // 右键菜单默认在光标处弹出（右键时光标就在宠物身上）。
  // 星环「更多」是从窗口外的卫星点触发的，光标不在宠物窗口里，必须显式锚到宠物。
  const opts = { window: deps.win };
  if (anchor === "pet") {
    const b = (deps.getPetRect && deps.getPetRect()) || deps.win.getBounds();
    opts.x = Math.round(b.width / 2);
    opts.y = Math.round(b.height * 0.55);
  }
  menu.popup(opts);
}
  return {
    createTray,
    rebuildTray,
    petVisible,
    showPetWindow,
    hidePetWindow,
    togglePetVisible,
    recallPet,
    requestQuit,
    showPetContextMenu,
    packSwitchSkinPatch,
  };
}

module.exports = { createTrayApi };
