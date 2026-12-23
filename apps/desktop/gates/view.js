// gates/view.js — 视角/美术回滚门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runViewGate() {
  setTimeout(async () => {
    const { win, screen, fs, path, sourceRoot, evidenceDir, wait, log, getCfg } = gateCtx();
    if (!win || win.isDestroyed()) return;
    const send = (c) => win.webContents.send("pet:cmd", c);
    const dbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true
    ).catch(() => null);
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] VIEW ${name} ${ok ? "PASS" : "FAIL"} ${detail}`);
    };
    const cfg = getCfg();
    const dir = evidenceDir();
    const petDir = sourceRoot;
    // 临时 userData 下窗口位置是默认值，可能贴边把 roam 距离 clamp 到 0；先居中。
    const b0 = win.getBounds();
    const wa0 = screen.getDisplayMatching(b0).workArea;
    win.setPosition(
      Math.round(wa0.x + (wa0.width - b0.width) / 2),
      Math.round(wa0.y + (wa0.height - b0.height) / 2)
    );
    send({ type: "sync" });
    await wait(300);

    // 1. 配置闸门：不靠人记得关，门禁直接读 config
    const vs = cfg.viewSets || {};
    mark("viewsets-disabled", vs.enabled === false, `enabled=${vs.enabled}`);
    const mood = (cfg.behaviors || {}).mood || {};
    mark("mood-frozen", mood.enabled === false, `enabled=${mood.enabled}（美术复核前冻结）`);
    mark("cfg-v16", cfg.version >= 16, `version=${cfg.version}`);

    // 2. 磁盘闸门：交付包里不允许再出现任何一套崩坏视角素材
    const banned = ["walk_side_r", "walk_side_l", "walk_3q_r", "walk_3q_l", "walk_back"];
    const leftovers = banned.filter((k) => fs.existsSync(path.join(petDir, k)));
    const dirs = fs.existsSync(petDir)
      ? fs.readdirSync(petDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
      : [];
    mark("assets-clean", leftovers.length === 0 && dirs.length >= 10,
      `dirs=${dirs.length} leftovers=${leftovers.join(",") || "-"}`);

    // 3. 内存闸门：loadAll 根本没加载视角库
    const d0 = await dbg();
    const loaded = (d0 && d0.viewFrames) || {};
    mark("views-unloaded", Object.keys(loaded).length === 0,
      `viewFrames=${JSON.stringify(loaded)}`);

    // 4. 渲染闸门：即使有人强行锁 side_r，画面也必须还是原版正面 60 帧
    send({ type: "view", key: "side_r", state: "walk", freeze: true });
    await wait(320);
    const d1 = await dbg();
    mark("forced-view-ignored", d1 && d1.view === "front" && d1.frames === 60,
      `view=${d1 ? d1.view : "-"} frames=${d1 ? d1.frames : "-"} want=front/60`);
    try {
      const img = await win.capturePage();
      fs.writeFileSync(path.join(dir, "rollback-front.png"), img.toPNG());
    } catch (e) { log(`[gate] VIEW capture FAIL ${e.message}`); }

    // 5. 运动没有因为回滚一起坏掉：真实漫游仍推进位移与划水相位
    send({ type: "sync" });
    await wait(200);
    const before = await dbg();
    send({ type: "view", key: null, freeze: false });
    send({ type: "roam", to: 1, dist: 240, dy: 0 });
    await wait(1500);
    const after = await dbg();
    const dmoved = (after && before) ? after.moved - before.moved : 0;
    const dtheta = (after && before) ? after.theta - before.theta : 0;
    mark("motion-intact", dmoved > 20 && Math.abs(dtheta) > 0.01,
      `dmoved=${dmoved.toFixed(1)} dtheta=${dtheta.toFixed(3)} v=${after ? after.v : "-"}`);
    mark("phase-locked", after && after.moved > 0 && Math.abs(after.theta) > 0,
      `theta=${after ? after.theta : "-"} moved=${after ? after.moved : "-"}`);

    send({ type: "unfreeze" });
    const all = checks.every((c) => c.pass);
    log(`[gate] VIEW-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    log(`[gate] ART-ROLLBACK ${all ? "PASS" : "FAIL"} 崩坏视角已停用，仅原版正面帧上屏`);
    // 退出统一由全局 --gate-exit 定时器负责
  }, 5000);
}

module.exports = { runViewGate };
