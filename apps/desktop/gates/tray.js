// gates/getTray().js — 托盘门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runTrayGate() {
  const { app, os, kernel, pluginManager, packHost, assistant, settings, win, wait, log, fs, path, screen, platform, finishGate, argValue, currentViewportKind, PLUGIN_POLICY, rebuildTray, resizePet, recallPet, requestQuit, togglePetVisible, petVisible, showPetWindow, hidePetWindow, listExamples, findExample, showPluginCenter, showPanel, pushToPanel, pushToPet, toastUser, ackTask, startTaskDueWatch, augmentBrief, resetGateState, examplesRoot, builtinPluginsRoot, interactionWeather, applyPetPos, stopMonitorTimer, stopPointerTimer } = gateCtx();
  const getTrayMenu = () => gateCtx().trayMenu;
  const getTray = () => gateCtx().tray;
  // 门禁中途抛异常时绝不能静默退出：没有 FAIL 行会被执行器当成 PASS。
  setTimeout(() => {
    (async () => {
    if (!getTray() || !getTrayMenu()) { log("[gate] TRAY FAIL 没有托盘"); app.exit(2); return; }
    const rows = [];
    const walk = (m, d) => m.items.forEach((it) => {
      const pad = "  ".repeat(d);
      if (it.type === "separator") { rows.push(`${pad}---`); return; }
      const flag = it.type === "checkbox" ? (it.checked ? " [x]" : " [ ]")
        : it.type === "radio" ? (it.checked ? " (o)" : " ( )") : "";
      rows.push(`${pad}${it.label}${flag}`);
      if (it.submenu) walk(it.submenu, d + 1);
    });
    walk(getTrayMenu(), 0);
    log(`[gate] TRAY items=${rows.length}`);
    rows.forEach((l) => log(`[gate] TRAY  ${l}`));

    const find = (label) => {
      let hit = null;
      const scan = (m) => m.items.forEach((it) => {
        if (it.label && it.label.includes(label)) hit = it;
        if (it.submenu) scan(it.submenu);
      });
      scan(getTrayMenu());
      return hit;
    };
    // 首项文案随可见性变化（显示/隐藏小羯），单独判定，其余按固定文案核对
    const need = ["打开助理面板", "把小羯叫回来", "场景化助理", "窗口置顶",
                  "鼠标穿透", "自主溜达", "尺寸", "保存当前画面", "关于小羯", "退出小羯"];
    const missing = need.filter((n) => !find(n));
    const first = (getTrayMenu().items[0] && getTrayMenu().items[0].label) || "";
    const firstOk = /^(显示|隐藏)小羯$/.test(first);
    log(`[gate] TRAY 结构 ${!missing.length && firstOk ? "PASS" : "FAIL"}` +
            `${missing.length ? " missing=" + missing.join(",") : ""} first="${first}"`);
    // 菜单不能重新长回一屏 30 行：首屏只允许常用直达 + 分组二级 + 状态行/退出。
    const topRows = getTrayMenu().items.filter((it) => it.type !== "separator");
    const topGroups = ["宠物", "场景化助理", "外观与互动", "系统与数据", "插件"];
    const grouped = topGroups.every((g) => topRows.some((it) => it.label === g && Array.isArray(it.submenu && it.submenu.items)));
    log(`[gate] TRAY 精简 ${topRows.length <= 22 && grouped ? "PASS" : "FAIL"} ` +
      `top=${topRows.length} groups=${grouped} (${topGroups.map((g) => `${g}:${topRows.some((it) => it.label === g && it.submenu) ? "y" : "n"}`).join(",")})`);

    // 显示 / 隐藏：不是改 label 就算数，要真的 isVisible 翻转；
    // 隐藏前渲染器要先播 360ms 离场动画，所以等待窗口必须大于 LEAVE_ANIM_MS。
    const trayDbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null").catch(() => null);
    const v0 = win.isVisible();
    togglePetVisible();
    await wait(560);
    const v1 = win.isVisible();
    const label1 = (find("显示小羯") && find("显示小羯").label) || "";
    const dHide = await trayDbg();
    togglePetVisible();
    await wait(560);
    const v2 = win.isVisible();
    const dShow = await trayDbg();
    log(`[gate] TRAY 显示/隐藏 ${v0}->${v1}->${v2} 隐藏时标签="${label1}" ` +
            `${v0 !== v1 && v2 === v0 ? "PASS" : "FAIL"}`);
    log(`[gate] TRAY 标签回显 ${label1.includes("显示小羯") ? "PASS" : "FAIL"}`);
    // 真播了动画，而不是只改窗口可见性：读渲染器记下的时间戳。
    const leaveOk = !!(dHide && dHide.leaveAt && dHide.stageAnim === "leaving");
    const enterOk = !!(dShow && dShow.enterAt && dShow.enterAt >= (dHide && dHide.leaveAt || 0));
    log(`[gate] TRAY 离场动画 leaveAt=${dHide && dHide.leaveAt || 0} ${leaveOk ? "PASS" : "FAIL"}`);
    log(`[gate] TRAY 入场动画 enterAt=${dShow && dShow.enterAt || 0} ${enterOk ? "PASS" : "FAIL"}`);

    // 叫回来：先丢到屏幕角上，再居中
    const d = screen.getPrimaryDisplay(), wa = d.workArea, b0 = win.getBounds();
    const corner = { x: wa.x + 4, y: wa.y + 4 };
    win.setBounds({ x: corner.x, y: corner.y, width: b0.width, height: b0.height });
    await wait(120);
    recallPet();
    // recallPet 发的 sync 是跨进程异步的，它的 .then() 带 unfreeze:true。
    // 若紧接着就发 freeze，sync 回调后落地会把冻结覆盖掉，桌宠继续漫游把窗口推走，
    // 于是「叫回来」被误判成 FAIL（连续回归时偶发）。先等 sync 落地再冻结。
    await wait(220);
    win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: true });
    const cx = wa.x + wa.width / 2, cy = wa.y + wa.height / 2;
    let b1 = win.getBounds();
    // recallPet 的 sync 带 unfreeze:true，叫回来后桌宠会继续溜达几像素，
    // 所以不能要求「像素级静止居中」。真正要保的是：确实从屏幕角落回到了中心区域。
    const centered = () => Math.abs(b1.x + b1.width / 2 - cx) < 20 &&
                           Math.abs(b1.y + b1.height / 2 - cy) < 20;
    for (let i = 0; i < 12 && !centered(); i++) {
      await wait(120);
      b1 = win.getBounds();
    }
    // 窗口服务器偶发吞掉一次 setBounds（连续门禁时出现过），重试一次再说失败。
    if (!centered()) {
      recallPet();
      await wait(400);
      b1 = win.getBounds();
      for (let i = 0; i < 12 && !centered(); i++) {
        await wait(120);
        b1 = win.getBounds();
      }
    }
    const moved = Math.hypot(b1.x - corner.x, b1.y - corner.y);
    const ok = centered() && moved > 100;
    log(`[gate] TRAY 叫回来 center=(${b1.x + b1.width / 2 | 0},${b1.y + b1.height / 2 | 0}) ` +
            `期望=(${cx | 0},${cy | 0}) 离角落=${moved | 0}px ${ok ? "PASS" : "FAIL"}`);

    // 勾选回显：改设置后重建，菜单里的 checked 必须跟着变（这是原来最明显的坏点）
    const before = settings.hud;
    settings.hud = !before;
    rebuildTray();
    await wait(200);
    const hudItem = find("显示状态数值");
    log(`[gate] TRAY 勾选回显 hud ${before}->${hudItem && hudItem.checked} ` +
            `${hudItem && hudItem.checked === settings.hud ? "PASS" : "FAIL"}`);
    settings.hud = before;
    rebuildTray();

    // 尺寸：radio 勾选要落在当前尺寸上
    const sizeOf128 = platform.windowSize(d, 128);
    const cur = win.getBounds().width;
    const sizeItem = find("128");
    log(`[gate] TRAY 尺寸回显 width=${cur} item128.checked=${sizeItem && sizeItem.checked} ` +
            `${(cur === sizeOf128) === !!(sizeItem && sizeItem.checked) ? "PASS" : "FAIL"}`);

    // 换尺寸：宽度必须真的变，且「脚底中心」不动（否则放大后角色会往下掉）
    const bR = win.getBounds();
    const feetX = bR.x + bR.width / 2, feetY = bR.y + bR.height;
    resizePet(96);
    await wait(420);
    const bS = win.getBounds();
    const sizeOk = bS.width === platform.windowSize(d, 96);
    const anchorOk = Math.abs(bS.x + bS.width / 2 - feetX) < 4 && Math.abs(bS.y + bS.height - feetY) < 4;
    log(`[gate] TRAY 尺寸切换 ${bR.width}->${bS.width} 脚底(${feetX | 0},${feetY | 0})` +
            `->(${(bS.x + bS.width / 2) | 0},${(bS.y + bS.height) | 0}) ` +
            `${sizeOk && anchorOk ? "PASS" : "FAIL"}`);
    resizePet(128);
    await wait(300);

    log("[gate] TRAY quit-test 触发退出");
    await wait(300);
    requestQuit();                    // 真按一次退出：必须能结束进程
  })().catch((e) => { log(`[gate] TRAY FAIL exception ${e.message}`); app.exit(2); });
  }, 5200);
}

// ---------- v31 设置完整性门禁 ----------
// 不验「菜单项存在」、不验「把配置抄一遍」，只验真实链路与磁盘真值：
// 托盘点击 → settings:changed → renderer 运行态 → win.setIgnoreMouseEvents，
// 以及「退出前真的落盘」「两个 patch 连写不互相覆盖」。
// 教训来自 v29/v30：状态探针通过不等于功能可用，必须验链路末端和磁盘。
// runSettingsGate 已迁到 gates/settings.js。
// ---------- 宠物包门禁 ----------
// 默认包 / 导入 / 切换 / 非法拒绝 / 卸载回退：
// 只验真实链路（导入落盘、坏 sheet 切换失败、非法包被拒、卸载回默认且状态落盘），
// 不把 packHost 的返回值当成「渲染器真的换了角色」——渲染端帧数走 __petDebug 对账。
// runPackGate 已迁到 gates/pack.js。
// ---------- 情境门禁 ----------
// 条件匹配 / 白名单 / 迟滞 / 皮肤 / 换包 / 停用：
// 断言都落在渲染器真实运行态上——fps 看 fpsEff 实际推进速率，皮肤看真实帧数，
// 换包看目标 pack 真的变了，pinned 看忽略留痕，坏皮肤看回退且 session 停用。
// runEnvGate 已迁到 gates/env.js。
// ---------- 特质门禁 ----------
// 同一套夹具（low/high 天赋包）走两遍，断言渲染器真实运行态：
// 移动峰值速度服从 traits 派生的 roamSpeedScale，入睡延迟受 sleep 特质影响，
// 且高低两端要拉开单调差，避免「两边都调成一样」的空断言。
// runTraitsGate 已迁到 traits.js。
// ---------- 人格/多语言门禁 ----------
// 验的是真实结果：气泡 DOM 文本含称呼替换后的内容、petpack 返回的语言文件、
// 换皮肤后逐文件回退、换到单语言包时的有效语言回退。
// runPersonaGate 已迁到 persona.js。
// ---------- 情境内容门禁 ----------
// 验的是真实运动：不同情境下的漫游峰值比例，而不是「配置里写了 0.6」。
// runEnvContentGate 已迁到 env-content.js。
// ---------- 天气视觉门禁 ----------
// 验真实像素：粒子数按真实窗口宽度计算，alpha>0 像素与帧计数都取自画布本身。
// runWeatherFxGate 已迁到 weather-fx.js。
// ---------- 内核门禁 ----------
// runKernelGate 已迁到 kernel.js。
// ---------- 插件平台门禁 ----------

module.exports = { runTrayGate };
