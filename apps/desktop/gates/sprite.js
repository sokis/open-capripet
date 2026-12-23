// gates/sprite.js — 雪碧图/包素材门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runSpriteGate() {
  setTimeout(async () => {
    const { win, packHost, packRoot, fs, path, evidenceDir, wait, log } = gateCtx();
    if (!win || win.isDestroyed()) return;
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] SPRITE ${name} ${ok ? "PASS" : "FAIL"} ${detail}`);
    };
    const dbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true
    ).catch(() => null);

    const activePack = packHost ? packHost.info().packId : "capricorn";
    const spritesDir = path.join(packRoot, "packs", activePack, "sprites");
    const atlasPath = path.join(spritesDir, "atlas.json");
    const mfPath = path.join(spritesDir, "manifest.json");
    let mf = null;
    const usingAtlas = fs.existsSync(atlasPath);
    try { mf = JSON.parse(fs.readFileSync(usingAtlas ? atlasPath : mfPath, "utf8")); }
    catch (e) { log(`[gate] SPRITE manifest read FAIL ${e.message}`); }
    // 判据动态取自 manifest：状态/帧数可增长，门禁只锁「运行时与 manifest 一致」。
    const sheetCount = mf ? Object.keys(usingAtlas ? (mf.states || {}) : (mf.sheets || {})).length : 0;
    const declaredFrames = mf ? (usingAtlas ? mf.frameCount : mf.source?.frameCount) : 0;
    const contractOk = !!mf && (usingAtlas
      ? mf.format === "xpet-single-atlas" && mf.formatVersion === 1
      : mf.schemaVersion === 2)
      && declaredFrames > 0 && sheetCount > 0;
    mark(usingAtlas ? "atlas-v1" : "manifest-v2", contractOk,
      `${usingAtlas ? "format" : "schema"}=${usingAtlas ? (mf ? mf.formatVersion : "-") : (mf ? mf.schemaVersion : "-")} frames=${declaredFrames} states=${sheetCount}`);

    let now = null;
    for (let i = 0; i < 40; i++) {
      const d = await dbg();
      if (d && d.assetSource === "pack" && d.glOk && d.packId === "capricorn" &&
          Object.keys(d.frameCounts || {}).length === sheetCount) { now = d; break; }
      await wait(200);
    }
    mark("pack-atlas-loaded", !!now,
      `assetSource=${now ? now.assetSource : "-"} glOk=${now ? now.glOk : "-"} pack=${now ? now.packId : "-"}`);

    const want = mf ? (usingAtlas
      ? Object.fromEntries(Object.entries(mf.states || {}).map(([k, v]) => [k, v.frames]))
      : Object.fromEntries(Object.entries(mf.sheets || {}).map(([k, v]) => [k, v.frames.length]))) : {};
    const got = now ? now.frameCounts : {};
    const bad = Object.keys(want).filter((k) => got[k] !== want[k]);
    mark("frame-counts", !!now && Object.keys(want).length === sheetCount && bad.length === 0,
      `states=${Object.keys(want).length} mismatch=${bad.length ? bad.join(",") : "-"}`);

    try {
      const img = await win.capturePage();
      fs.writeFileSync(path.join(evidenceDir(), "sprite-pack.png"), img.toPNG());
      mark("pack-shot", true, "evidence/sprite-pack.png");
    } catch (e) { mark("pack-shot", false, e.message); }

    const all = checks.every((c) => c.pass);
    log(`[gate] SPRITE-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
  }, 4500);
}

module.exports = { runSpriteGate };
