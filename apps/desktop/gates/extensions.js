// gates/extensions.js — 内容扩展包（DLC）门禁：启用/渲染/停用/冲突/安装/卸载/store。
"use strict";
const { gateCtx } = require("./context.js");

const ID = "sea-dlc";
const STATE = "seagate";
const ACTION = "seagate-act";

function runExtensionsGate() {
  const { packHost, win, wait, log } = gateCtx();
  if (packHost) packHost.stop(); // 门禁手动驱动，禁用 1s tick 防竞态

  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] EXT ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true,
    ).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitDebug = async (pred, timeout = 9000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(200);
    }
    return null;
  };

  setTimeout(async () => {
    const { fs, path, os, argValue, finishGate } = gateCtx();
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      const fixtureRoot = argValue("--gate-extensions-fixture=");
      if (!fixtureRoot) throw new Error("缺少 --gate-extensions-fixture=<dir>");
      const source = path.join(fixtureRoot, ID);

      // 基线：内置夹具被列出但未启用，配置里没有新状态。
      const entry0 = packHost.extensionList().find((e) => e.id === ID);
      mark("builtin-listed", !!entry0 && entry0.builtin && entry0.enabled === false, JSON.stringify(entry0 || null));
      mark("baseline-clean", !packHost.config.animations[STATE], "no state before enable");

      // 启用：状态进 config/manifest、动作进目录、取图根指向扩展、渲染器真实加载。
      const en = await packHost.setExtensionEnabled(ID, true);
      mark("enable", !!en.ok, String(en.ok));
      mark("state-in-config", !!packHost.config.animations[STATE], "animation present");
      // 情境 tick 会每秒重建配置：必须同样走扩展合成，否则启用后 1 秒状态就被覆盖。
      await packHost.tick();
      mark("config-survives-env-tick", !!packHost.config.animations[STATE]
        && (packHost.config.actions || []).some((a) => a.id === ACTION),
        "state+action after env tick");
      mark("state-in-manifest", !!(packHost.manifest.sheets && packHost.manifest.sheets[STATE]), "sheet present");
      mark("action-merged", (packHost.config.actions || []).some((a) => a.id === ACTION), ACTION);
      const loc = packHost.sheetLocation(STATE);
      mark("sheet-located", !!loc && /sprites\/seagate\.png$/.test(loc.rel || ""), loc ? loc.rel : "null");
      const dOn = await waitDebug((d) => d.frameCounts && d.frameCounts[STATE] >= 1);
      mark("renderer-loaded", !!dOn, dOn ? `frames=${dOn.frameCounts[STATE]}` : "timeout");

      // 详情：简介、步骤与动作来自包内数据。
      const detail = packHost.extensionDetail(ID);
      mark("detail", !!detail.ok && detail.steps.length === 1
        && detail.steps[0].action === ACTION && /海神/.test(detail.intro),
        detail.ok ? `steps=${detail.steps.length}` : detail.error);
      mark("detail-disabled", packHost.extensionDetail("no-such-dlc").ok === false, "not-enabled");

      // 显式预览：真实切到扩展状态；未知动作拒绝。
      // 启用会重载渲染器并重跑 boot 的开场招呼（greet）；必须先确认 greet 已出现、再等它结束，
      // 否则 greet（优先级 7）会压掉预览动作（优先级 5）。只看「当前不是 greet」会因重载后
      // 状态尚未进入 greet 而立即返回，等于没等。
      let sawGreet = false;
      await waitDebug((d) => {
        if (d.state === "greet") sawGreet = true;
        return sawGreet && d.state !== "greet";
      }, 6000);
      const prev = packHost.extensionPreview(ID, { action: ACTION, state: STATE, line: "下潜", holdMs: 1200 });
      mark("preview-ok", !!prev.ok, prev.error || "sent");
      const dPrev = await waitDebug((d) => d.state === STATE);
      mark("preview-played", !!dPrev, dPrev ? `state=${dPrev.state}` : "timeout");
      // 连续预览：低优先级动作也必须能接上（剧情序列会跨越优先级）。
      const lower = packHost.extensionPreview(ID, { action: "crouch", state: "crouch" });
      mark("preview-overrides-priority", !!lower.ok, lower.error || "sent");
      const dLower = await waitDebug((d) => d.state === "crouch");
      mark("preview-lower-played", !!dLower, dLower ? `state=${dLower.state}` : "timeout");
      const badPrev = packHost.extensionPreview(ID, { action: "no-such-action" });
      mark("preview-reject", badPrev.error === "bad-action", badPrev.error || "unexpected ok");

      // 循环动作收尾：扩展动作素材是 loop 的，预览/剧情结束后必须自己回到 idle，
      // 不能永远停在最后一个动作里（用户报的「剧情播完卡住」就是这条）。
      await wait(1100);   // ACTION 有 1s 冷却，等它过
      const settlePrev = packHost.extensionPreview(ID, { action: ACTION, state: STATE, line: "收尾", holdMs: 700 });
      const dMid = await waitDebug((d) => d.state === STATE, 2000);
      const dBack = dMid ? await waitDebug((d) => d.state !== STATE, 3000) : null;
      mark("preview-returns-idle", !!(settlePrev.ok && dMid && dBack),
        `preview=${JSON.stringify(settlePrev && { ok: settlePrev.ok, error: settlePrev.error })} mid=${dMid && dMid.state} after=${dBack && dBack.state}`);

      // 剧情 v2 端到端：库里有条目 → 能开始 → 渲染器真在推进 → 进度真落盘 → 能停。
      // 只测「链路真的通了」，不测台词内容（内容归 pack:check/单测）。
      {
        const en2 = { ok: true };   // 夹具资料片已在上面启用
        const lib = (packHost.storyLibrary && packHost.storyLibrary()) || [];
        const entry = lib.find((x) => x.owner && x.owner.kind === "extension" && x.owner.id === ID);
        mark("story-in-library", !!(en2 && en2.ok && entry && entry.total >= 1),
          entry ? `key=${entry.key} beats=${entry.total}` : `library=${lib.length}`);
        let started = null;
        let snap = null;
        if (entry) {
          started = packHost.storyStart(entry.key);
          for (let i = 0; i < 30; i++) {
            snap = await win.webContents.executeJavaScript(
              "window.__petDebug && window.__petDebug.storyState ? window.__petDebug.storyState() : null", true
            ).catch(() => null);
            if (snap && snap.phase === "playing") break;
            await wait(100);
          }
        }
        mark("story-plays-in-renderer", !!(started && started.ok && snap && snap.phase === "playing"),
          JSON.stringify({ started, snap }));
        // 进度落盘：文件真的出现在 userData/stories/progress.json
        const progressFile = path.join(os.tmpdir(), "xpet-gate-story-progress.json");
        let saved = null;
        for (let i = 0; i < 40; i++) {
          try {
            const fp = packHost.storyProgressPath && packHost.storyProgressPath();
            if (fp && fs.existsSync(fp)) {
              const raw = JSON.parse(fs.readFileSync(fp, "utf8"));
              if (entry && raw.stories && raw.stories[entry.key]) { saved = raw.stories[entry.key]; break; }
            }
          } catch { /* 半截 JSON 继续等 */ }
          await wait(100);
        }
        mark("story-progress-persisted", !!(saved && Number.isFinite(saved.beat)),
          saved ? `beat=${saved.beat} status=${saved.status}` : "no progress file");
        const stopped = entry ? packHost.storyStop(entry.key) : null;
        await wait(250);
        const after = await win.webContents.executeJavaScript(
          "window.__petDebug && window.__petDebug.storyState ? window.__petDebug.storyState() : null", true
        ).catch(() => null);
        mark("story-stops", !!(stopped && stopped.ok && !after), JSON.stringify({ stopped, after }));
      }

      // 停用：状态从配置与渲染器消失。
      const dis = await packHost.setExtensionEnabled(ID, false);
      mark("disable", !!dis.ok, String(dis.ok));
      mark("state-gone", !packHost.config.animations[STATE], "removed from config");
      // 剧情隔离：停用后支线从剧情库消失，但进度必须保留（不能因为关了 DLC 就把看过丢了）。
      {
        const lib = (packHost.storyLibrary && packHost.storyLibrary()) || [];
        const still = lib.find((x) => x.owner && x.owner.kind === "extension" && x.owner.id === ID);
        const progress = packHost.readStoryProgress ? packHost.readStoryProgress() : {};
        const kept = Object.keys(progress).some((k) => k.includes(`/${ID}:`));
        mark("story-hidden-after-disable", !still, still ? `still listed ${still.key}` : "gone from library");
        mark("story-progress-kept", kept, kept ? "progress retained" : "progress lost");
      }
      mark("detail-after-disable", packHost.extensionDetail(ID).ok === false, "disabled -> not-enabled");
      const previewOff = packHost.extensionPreview(ID, { action: ACTION });
      mark("preview-after-disable", !previewOff.ok, previewOff.error || "unexpected ok");
      const dOff = await waitDebug((d) => d.frameCounts && !(STATE in d.frameCounts));
      mark("renderer-unloaded", !!dOff, "gone from renderer");

      // 冲突：新增一个基础包已存在的 `idle` 状态，安装必须被拒绝。
      const conflict = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-ext-conflict-"));
      try {
        for (const rel of ["extension.json", "actions.json", "sprites/manifest.json", "sprites/seagate.png"]) {
          fs.mkdirSync(path.dirname(path.join(conflict, rel)), { recursive: true });
          fs.copyFileSync(path.join(source, rel), path.join(conflict, rel));
        }
        const extJson = JSON.parse(fs.readFileSync(path.join(conflict, "extension.json"), "utf8"));
        extJson.id = "conflict-dlc";
        // 冲突副本未复制 story.json，删掉避免因缺文件先于状态冲突报错。
        delete extJson.story;
        delete extJson.actions;
        fs.writeFileSync(path.join(conflict, "extension.json"), JSON.stringify(extJson));
        const sp = JSON.parse(fs.readFileSync(path.join(conflict, "sprites", "manifest.json"), "utf8"));
        sp.sheets.idle = { ...sp.sheets.seagate, file: "idle.png" };
        delete sp.sheets.seagate;
        sp.states.idle = { ...sp.states.seagate };
        delete sp.states.seagate;
        fs.writeFileSync(path.join(conflict, "sprites", "manifest.json"), JSON.stringify(sp));
        fs.copyFileSync(path.join(conflict, "sprites", "seagate.png"), path.join(conflict, "sprites", "idle.png"));
        const bad = await packHost.installExtension(conflict);
        mark("reject-conflict", !bad.ok && /存在|E_EXT_STATE_EXISTS|冲突/.test(String(bad.error)), bad.error || "unexpected ok");
      } finally {
        fs.rmSync(conflict, { recursive: true, force: true });
      }

      // 安装 / 卸载：用户根复制、列表可见、卸载后清理。
      const inst = await packHost.installExtension(source);
      mark("install", !!inst.ok && inst.id === ID, inst.error || "id=sea-dlc");
      const listed = packHost.extensionList().find((e) => e.id === ID);
      mark("install-listed", !!listed && listed.builtin === false, JSON.stringify(listed || null));
      const un = await packHost.uninstallExtension(ID);
      mark("uninstall", !!un.ok, un.error || "ok");

      // store 与 pack 状态分离：启用集合只存在于扩展 store。
      mark("store-isolated", Array.isArray(packHost.extensionStore().enabled), "extensions/store.json");

      // 切换失败必须回滚：store / 派生态 / 渲染器都回到切换前，再启用一次能恢复。
      // 失败用一次性注入制造（渲染器不就绪是真实存在的失败模式；门禁没法稳定等它超时）。
      {
        const storeBefore = packHost.extensionStore().enabled.slice();
        const statesBefore = Object.keys((packHost.manifest && packHost.manifest.states) || {}).length;
        const cfgBefore = Object.keys((packHost.config && packHost.config.animations) || {}).length;
        packHost.failNextReload = true;
        const failed = await packHost.setExtensionEnabled(ID, true);
        const storeAfter = packHost.extensionStore().enabled.slice();
        const statesAfter = Object.keys((packHost.manifest && packHost.manifest.states) || {}).length;
        const cfgAfter = Object.keys((packHost.config && packHost.config.animations) || {}).length;
        mark("switch-rollback",
          failed.ok === false && failed.rolledBack === true
            && JSON.stringify(storeAfter) === JSON.stringify(storeBefore)
            && statesAfter === statesBefore && cfgAfter === cfgBefore,
          `ok=${failed.ok} rolledBack=${failed.rolledBack} err=${failed.error}` +
          ` store=${storeBefore.length}->${storeAfter.length}` +
          ` states=${statesBefore}->${statesAfter} cfg=${cfgBefore}->${cfgAfter}`);
        // 回滚完之后链路还得好使：同一动作再启用一次要成功
        const again = await packHost.setExtensionEnabled(ID, true);
        const statesAgain = Object.keys((packHost.manifest && packHost.manifest.states) || {}).length;
        mark("switch-recovers", again.ok === true && statesAgain > statesBefore,
          `ok=${again.ok} states=${statesBefore}->${statesAgain}`);
        await packHost.setExtensionEnabled(ID, false);
      }
    } catch (e) {
      mark("gate-crash", false, e && e.message);
    }
    const all = checks.length > 0 && checks.every((c) => c.pass);
    // 失败时必须说是哪几条红的（以前只有一行 FAIL，排障要翻 app 日志）
    const bad = checks.filter((c) => !c.pass).map((c) => c.name);
    log(`EXTENSIONS-GATE ${all ? "PASS" : "FAIL"}${bad.length ? " " + bad.join(",") : ""}`);
    finishGate(all ? 0 : 1);
  }, 400);
}

module.exports = { runExtensionsGate };
