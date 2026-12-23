// gates/pack.js — 宠物包门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runPackGate() {
  const { packHost, win, wait, log } = gateCtx();
  if (packHost) packHost.stop(); // 门禁期间禁用 1s tick，避免与显式切换并发 reload
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] PACK ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  // executeJavaScript 可能在 reload 期间永不结算；每次调用加硬超时，
  // 避免整个门禁卡住后被 AUTO-EXIT 以 exit 0 误判为 PASS。
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true
    ).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitDebug = async (pred, timeout = 7000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(200);
    }
    return null;
  };

  setTimeout(async () => {
    const { fs, path, os, app, argValue, flushState, loadState, finishGate } = gateCtx();
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      const fixture = argValue("--gate-fixture=");
      if (!fixture) throw new Error("缺少 --gate-fixture=<packs/test-pixel>");

      const info0 = packHost.info();
      mark("default-pack", info0.packId === "capricorn", `pack=${info0.packId}`);
      mark("builtin-listed", info0.packs.some((p) => p.id === "capricorn" && p.builtin), "capricorn builtin");
      const d0 = await waitDebug((d) => d.packId === "capricorn" &&
        d.assetSource === "pack" && d.frameCounts && d.frameCounts.idle > 0);
      mark("default-rendered", !!d0,
        d0 ? `source=${d0.assetSource} idle=${d0.frameCounts.idle} walk=${d0.frameCounts.walk}` : "timeout");

      let imported = null;
      let importErr = null;
      try { imported = packHost.importFrom(fixture); }
      catch (e) { importErr = e; }
      mark("import", !!imported && imported.manifest.id === "test-pixel",
        importErr ? importErr.message : imported ? imported.manifest.id : "-");

      // 坏 sheet：已安装包被破坏后切换必须失败，且当前包保持 capricorn。
      // 路径取 importFrom 返回的 root，不硬编码安装布局。
      const installed = path.join(imported.root, "sprites", "idle.png");
      let goodSheet = null;
      let broken = null;
      try {
        goodSheet = fs.readFileSync(installed);
        fs.writeFileSync(installed, "not a png");
        broken = await packHost.switchTo({ pack: "test-pixel", skin: null });
      } finally {
        if (goodSheet) fs.writeFileSync(installed, goodSheet);
      }
      mark("reject-broken-sheet", !!broken && !broken.ok && packHost.info().packId === "capricorn",
        broken ? JSON.stringify(broken) : "no result");

      const sw = await packHost.switchTo({ pack: "test-pixel", skin: null });
      mark("switch", !!sw.ok, JSON.stringify(sw));
      const d1 = await waitDebug((d) => d.packId === "test-pixel" &&
        d.assetSource === "pack" && Object.keys(d.frameCounts || {}).length === 4);
      mark("renderer-pack", !!d1,
        d1 ? `source=${d1.assetSource} states=${Object.keys(d1.frameCounts).length}` : "timeout");
      mark("frame-counts", !!d1 &&
        d1.frameCounts.idle === 2 && d1.frameCounts.walk === 2 &&
        d1.frameCounts.drag === 2 && d1.frameCounts.drop === 2,
        d1 ? JSON.stringify(d1.frameCounts) : "-");

      // 非法包：删掉必填 drop 后导入，必须被拒绝且不改变当前包。
      // id 改成 test-bad，避免与已安装的 test-pixel 撞 id，让「拒绝原因」不产生歧义。
      const bad = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-bad-pack-"));
      try {
        fs.cpSync(fixture, bad, { recursive: true });
        const badJson = JSON.parse(fs.readFileSync(path.join(bad, "pack.json"), "utf8"));
        badJson.id = "test-bad";
        delete badJson.animations.drop;
        fs.writeFileSync(path.join(bad, "pack.json"), JSON.stringify(badJson, null, 2));
        let badErr = null;
        try { packHost.importFrom(bad); } catch (e) { badErr = e; }
        mark("reject-invalid", !!badErr && /drop/.test(badErr.message),
          badErr ? badErr.message.split("\n")[0] : "accepted");
        const badInstalled = fs.existsSync(path.join(app.getPath("userData"), "packs", "test-bad"));
        mark("still-active",
          packHost.info().packId === "test-pixel" && !badInstalled,
          `pack=${packHost.info().packId} badInstalled=${badInstalled}`);
      } finally {
        try { fs.rmSync(bad, { recursive: true, force: true }); } catch { /* ignore */ }
      }

      const rm = await packHost.remove("test-pixel");
      mark("remove-switch", !!rm.ok && packHost.info().packId === "capricorn",
        JSON.stringify(rm));
      const d2 = await waitDebug((d) => d.packId === "capricorn");
      mark("renderer-back", !!d2, d2 ? `pack=${d2.packId}` : "timeout");

      flushState(); // saveState 是 500ms debounce；门禁读盘前必须同步落盘
      const st = loadState();
      mark("persisted", st.lastKnownGoodPack === "capricorn" && st.activePack === "capricorn",
        `active=${st.activePack} lkg=${st.lastKnownGoodPack}`);
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] PACK-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1); // 必须走 finishGate：停 tick、落盘、清临时 userData，不要用裸 app.exit
  }, 4500);
}

module.exports = { runPackGate };
