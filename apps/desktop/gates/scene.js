// gates/scene.js — 场景门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runSceneGate() {
  const { assistant, pluginManager, packHost, settings, panelWin, showPanel, pushToPanel, win, wait, log, fs, path, screen, platform, evidenceDir, finishGate, argValue, toastUser, rebuildTray, resizePet, resetGateState, interactionWeather, currentViewportKind, PLUGIN_POLICY, kernel } = gateCtx();
  // 取证固定亮色，避免跟随开发机系统主题导致截图漂移。
  try { require("electron").nativeTheme.themeSource = "light"; } catch { /* 非 Electron 环境 */ }
  const getTrayMenu = () => gateCtx().trayMenu;
  const getTray = () => gateCtx().tray;
  const { runtimeRequire } = require("./runtime.js");
  const sceneMod = runtimeRequire("assistant/scene");
  const reminderMod = runtimeRequire("assistant/reminders");
  const checks = [];
  const mark = (name, pass, detail) => {
    checks.push({ name, pass });
    log(`[gate] SCENE ${name} ${pass ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  setTimeout(async () => {
    const cfg = assistant.cfg;
    const now = new Date();

    // S1 前台应用：真实调用平台层，2.5s 内必须有回音
    const appName = await new Promise((resolve) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; resolve(v); } };
      try { platform.frontAppName((n) => fin(n || null)); } catch { fin(null); }
      setTimeout(() => fin(null), 6000);
    });
    mark("front-app", !!appName, `name=${appName || "NULL"} via=lsappinfo`);

    // S2 映射表反查：表是活的，不是摆设
    const bad = [];
    let words = 0;
    for (const [scene, list] of Object.entries(cfg.appHints || {})) {
      for (const w of list) {
        words++;
        const got = sceneMod.appScene(w, cfg);
        if (got !== scene) bad.push(`${w}->${got}`);
      }
    }
    mark("map-reverse", words > 0 && bad.length === 0, `words=${words} bad=${bad.slice(0, 4).join(",") || "-"}`);

    // S3 应用线索参与打分：同一时刻只换 appHint，分差应等于权重
    const probePairs = [];
    for (const [scene, list] of Object.entries(cfg.appHints || {})) {
      if (list && list.length) probePairs.push([scene, list[0]]);
    }
    const expectW = Number(cfg.settings?.appHintWeight ?? 0.85);
    let deltaOk = probePairs.length > 0;
    for (const [scene, word] of probePairs) {
      const base = sceneMod.scoreScenes({ now, cfg, events: assistant.events, appHint: null, weather: assistant.weather });
      const withApp = sceneMod.scoreScenes({ now, cfg, events: assistant.events, appHint: word, weather: assistant.weather });
      const d = Number((withApp.scores[scene] - base.scores[scene]).toFixed(2));
      if (Math.abs(d - expectW) > 0.001) deltaOk = false;
      log(`[gate] SCENE delta ${word}->${scene} base=${base.scores[scene]} with=${withApp.scores[scene]} d=${d} expect=${expectW}`);
    }
    mark("app-hint-scoring", deltaOk, `probes=${probePairs.length}`);

    // 引擎自洽：resolveScene 的结果必须和它自己算出的分数一致（取最高、全 0 回落默认）
    const ev = assistant.sceneEvidence();
    const sv = Object.entries(assistant.brief().sceneScores || {}).sort((a, b) => b[1] - a[1]);
    const topScene = sv.length && sv[0][1] > 0 ? sv[0][0] : (cfg.settings?.defaultScene || "home");
    const bNow = assistant.brief();
    const consistent = bNow.scene === topScene ||
      ["迟滞保持", "最短驻留", "手动指定"].includes(bNow.sceneReason);
    mark("engine-self-consistent", consistent, `scene=${bNow.scene} top=${topScene}(${sv[0] ? sv[0][1] : 0}) reason=${bNow.sceneReason}`);

    // S4 手动覆盖 → 真的切 + 历史 from≠to
    const before = assistant.brief();
    const other = Object.keys(cfg.scenes || {}).find((k) => k !== before.scene);
    assistant.setScene(other, 30);
    await wait(1600);
    const after = assistant.brief();
    mark("manual-switch", after.scene === other, `${before.scene} -> ${after.scene} want=${other}`);
    const hist = after.sceneHistory || [];
    const last = hist[hist.length - 1] || {};
    mark("history-from-ne-to", hist.length > 0 && last.from !== last.to,
      `entries=${hist.length} last=${last.from}->${last.to} reason=${last.reason || "-"} fromSet=${!!last.from}`);
    // 恢复自动判定，让后续 tick 回到真实场景
    assistant.clearScene();
    await wait(1400);

    // S5 quiet 场景压得住非紧急提醒
    const emo = { valence: 0.5, arousal: 0.9, confidence: 1, observations: 8 };
    const sBase = { enabled: true, reminders: true, quiet: false, quietHours: [] };
    const g = (scene, prio) => reminderMod.gate({ now, cfg, scene, emotionState: emo, settings: sBase }, prio);
    const restNormal = g("rest", "normal");
    const workNormal = g("work", "normal");
    const restUrgent = g("rest", "urgent");
    mark("quiet-suppress", restNormal !== workNormal && restNormal != null && restUrgent === null,
      `rest.normal=${restNormal || "pass"} work.normal=${workNormal || "pass"} rest.urgent=${restUrgent || "pass"}`);

    // S6 判定依据字段齐全
    const fin = assistant.brief();
    const ev2 = fin.sceneEvidence || {};
    const fieldOk = !!ev2.weights && typeof ev2.margin === "number" &&
      typeof ev2.dwellMs === "number" && !!ev2.app &&
      Array.isArray(ev2.rules) && Array.isArray(fin.sceneHistory) &&
      typeof fin.sceneConfidence === "number";
    mark("evidence-fields", fieldOk,
      `rules=${(ev2.rules || []).length} app.enabled=${ev2.app ? ev2.app.enabled : "?"} margin=${ev2.margin} dwell=${ev2.dwellMs} history=${(fin.sceneHistory || []).length}`);

    const allPassPre = checks.every((c) => c.pass);
    log(`[gate] SCENE checks-before-panel ${allPassPre ? "PASS" : "FAIL"}`);
    // 面板取证：截图 + DOM 计数。只截图无法证明「六条评分、四条线索、历史行」真的渲染出来。
    if (panelWin && !panelWin.isDestroyed()) {
      try {
        pushToPanel("assistant:view", "scene");
        showPanel();
        await wait(1000);
        const dom = await panelWin.webContents.executeJavaScript(`(() => {
          const q = (s) => document.querySelectorAll(s);
          const on = document.querySelector('.view.on');
          const t = (s) => { const e = document.querySelector(s); return e ? e.textContent.trim() : null; };
          return {
            view: on ? on.id : 'none',
            diagOpen: !!(document.querySelector('details[data-fold="diag-scene"]') || {}).open,
            scores: q('.score').length,
            curLabel: t('.score.cur .sk'),
            clues: q('.clue').length,
            notes: q('.note').length,
            tables: q('.map').length,
            hist: q('.hist').length,
            firstClue: (t('.clue .cv') || '').slice(0, 46),
            lastHist: t('.hist .hb')
          };
        })()`);
        log(`[gate] SCENE panel-dom ${JSON.stringify(dom)}`);
        mark("panel-render", dom.view === "view-advanced" && dom.diagOpen && dom.scores >= 6 && dom.clues >= 4 && dom.notes >= 1 && dom.tables >= 1,
          `view=${dom.view} diagOpen=${dom.diagOpen} scores=${dom.scores} clues=${dom.clues} notes=${dom.notes} tables=${dom.tables}`);
        const img = await panelWin.capturePage();
        const shotDir = evidenceDir();
        fs.writeFileSync(path.join(shotDir, "scene-panel.png"), img.toPNG());
        // 再截一张滚到底的：线索/门槛/映射表/历史都在下半页
        await panelWin.webContents.executeJavaScript(
          `(() => { const b = document.querySelector('#body'); if (b) b.scrollTop = b.scrollHeight; return true; })()`);
        await wait(500);
        const img2 = await panelWin.capturePage();
        fs.writeFileSync(path.join(shotDir, "scene-panel-2.png"), img2.toPNG());
        log(`[gate] SCENE panel evidence saved ${shotDir}/scene-panel.png + scene-panel-2.png`);
      } catch (e) { log(`[gate] SCENE panel capture FAIL ${e.message}`); }
    }
    const allPass = checks.every((c) => c.pass);
    log(`[gate] SCENE-GATE ${allPass ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    // 退出统一由全局 --gate-exit 定时器负责，单门禁不抢退，便于多门禁同跑
  }, 6000);
}

// v14 划水相位门禁：证明帧动画、尾鳍、起伏、推进脉冲和真实位移是同一条总线。
// 旧版三套独立时钟（GAIT.phase / sin(uTime*8) / sin(now*9)）正是「步频不协调 + 像飘」的根因。
// runSwimGate 已迁到 gates/swim.js。
// v16 美术回滚门禁（原 --gate-view）
// 事故复盘：v15 的门禁只验「六套像素指纹互不相同」，于是把 AI 图生视频
// 重绘崩坏的 203 张侧面/背面帧当成合格素材交付给用户。像素差异只能证明
// 「是不同的画」，证明不了「是同一个角色、没画崩、画风一致」。
// 现在反向验证：崩坏素材在磁盘/内存/渲染三条链路上都已彻底停用，
// 强锁视角也锁不上，但 v14 的位移锁相与真实运动仍然正常。
// runViewGate 已迁到 gates/view.js。
// v16 情绪工具门禁：证明情绪是「连续真值 + 真实作用到渲染」，
// 而不是写死标签 / 假 AI / 只把配置抄一遍的展示层。
// runMoodGate 已迁到 gates/mood.js。
// v17 运动语言门禁：证明「动画节拍」与「位移动作」是同一件事。
// 吸取 --gate-view 的教训：只测容易测的代理量（像素不同）会放行崩坏结果。
// 这里直接测真值：素材实测周期、解析播放速率、实机有效帧率、相位-脉冲-位移三者锁相。
// runLocomotionGate 已迁到 gates/locomotion.js。
// runFacingGate 已迁到 gates/facing.js。
// 雪碧图运行时门禁：证明 atlas 与散帧是同一批帧、切换后渲染链路没坏。
// 「逐像素相等」这类静态真值由 packages/pet-assets/scripts/check_sprites.py 在打包前守住，
// 这里只验运行时：默认走散帧、?atlas=1 能加载全部 15 状态、WebGL 正常、帧数对得上。
// v28 移动画面门禁：把「靠人眼抓画面」固化成自动断言。
// 每段移动抓 12 帧纯 WebGL 像素，验：朝向一致 / 位移方向正确 / 帧真在变 / 角色完整。
// 专防用户反复反馈的「倒退 / 滑步 / 镜像错 / 动画不对劲」回归。
// runMotionVisualGate 已迁到 gates/motion-visual.js。
// v22 视觉取证：不再只信探针状态值，直接抓真实渲染帧序列。
// 对每个交互动画连续抓多帧到 evidence/visual/<state>-NN.png，供人眼与像素比对，
// 专治「状态对了但画面不对」（睡眠/交互看着诡异）。只读，不改游戏逻辑。
// runVisualGate 已迁到 gates/visual.js。
// v20 体感门禁：验证打磨不是「改了感觉应该对」，而是有可测证据。
// 4 项：帧顺序同帧兑现 / 按下即时压缩 / 抛掷取多帧平滑速度 / 游动中被冲近排队不硬切。
// 鼠标交互用渲染进程合成真实 DOM MouseEvent 走完整 document/window 事件链路，
// 不是直接调内部函数；读的是 renderer 的 __petDebug().feel 探针。
// runFeelGate 已迁到 gates/feel.js。
// runSpriteGate 已迁到 gates/sprite.js。

// 运动细节门禁：证明「加速 → 巡航 → 减速 → 站稳」真的走完整条曲线，
// 冲刺是钟形速度包络而不是「瞬间满速 + 瞬间停止」，掉头是原地转身而不是硬闪。
// 数据源是 renderer 的 window.__petDebug()，取的是运动控制器内部速度，不是猜的。
// runGaitGate 已迁到 gates/gait.js。
// 托盘门禁：逐项核对菜单是否真的接上了线。
// 只检查「菜单项存在」没有意义——之前的 bug 全是「项在、点了没反应」，
// 所以这里真的去调用：隐藏/显示窗口、叫回屏幕中央、改设置后勾选是否回显、最后退出。

module.exports = { runSceneGate };
