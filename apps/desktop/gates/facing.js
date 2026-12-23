// gates/facing.js — 朝向门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runFacingGate() {
  const { evidenceDir } = gateCtx();
  const dir = evidenceDir();
  setTimeout(async () => {
    const { win, screen, fs, path, sourceRoot, wait, log, getCfg } = gateCtx();
    if (!win || win.isDestroyed()) return;
    const send = (c) => win.webContents.send("pet:cmd", c);
    const dbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true
    ).catch(() => null);
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] FACING ${name} ${ok ? "PASS" : "FAIL"} ${detail}`);
    };
    const cfg = getCfg();
    let profile = null;
    try {
      profile = JSON.parse(fs.readFileSync(
        path.join(sourceRoot, "pet-profile.json"), "utf8"));
    } catch (e) { log(`[gate] FACING profile read FAIL ${e.message}`); }
    const pf = profile && profile.facing;
    const pw = pf && pf.walk, pd = pf && pf.dash;
    // v18：先证明朝向标注来自像素实测，而不是拍脑袋写 front
    mark("facing-from-pixels", !!pw && !!pd &&
      cfg.animations.walk.facing === pw.facing &&
      cfg.animations.dash.facing === pd.facing &&
      pw.tailBiasPx > 8 && pd.tailBiasPx > 8,
      `cfg=${cfg.animations.walk.facing}/${cfg.animations.dash.facing}` +
      ` pixel=${pw ? pw.facing : "-"}/${pd ? pd.facing : "-"}` +
      ` bias=${pw ? pw.tailBiasPx : "-"}/${pd ? pd.tailBiasPx : "-"}px`);

    const shot = async (name) => {
      try {
        const img = await win.capturePage();
        fs.writeFileSync(path.join(dir, name), img.toPNG());
        return true;
      } catch (e) { log(`[gate] FACING ${name} capture FAIL ${e.message}`); return false; }
    };
    send({ type: "state", state: "dash", dir: -1 });
    await wait(700);
    const L = await dbg();
    const shotL = await shot("facing-left.png");
    mark("left-keeps-original", !!L && L.dir === -1 && L.flip === false,
      `dir=${L ? L.dir : "-"} flip=${L ? L.flip : "-"}`);
    send({ type: "state", state: "dash", dir: 1 });
    await wait(700);
    const R = await dbg();
    const shotR = await shot("facing-right.png");
    mark("right-mirrors", !!R && R.dir === 1 && R.flip === true,
      `dir=${R ? R.dir : "-"} flip=${R ? R.flip : "-"}`);
    mark("facing-shots", shotL && shotR, "evidence/facing-left.png + facing-right.png");

    // 冲刺位移方向必须跟朝向一致；方向选朝屏幕中心那侧，避免撞边界造成假阴性
    const b = win.getBounds();
    const work = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
    const d1 = b.x < work.x + work.width / 2 ? 1 : -1;
    send({ type: "state", state: "dash", dir: d1, freeze: false });
    const x0 = win.getBounds().x;
    await wait(520);
    const x1 = win.getBounds().x;
    send({ type: "state", state: "dash", dir: -d1, freeze: false });
    await wait(520);
    const x2 = win.getBounds().x;
    mark("drift-follows-dir", (x1 - x0) * d1 > 0 && (x2 - x1) * -d1 > 0,
      `dir=${d1} dx=${x1 - x0}/${x2 - x1}`);
    send({ type: "unfreeze" });
    const all = checks.every((c) => c.pass);
    log(`[gate] FACING-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
  }, 4500);
}

module.exports = { runFacingGate };
