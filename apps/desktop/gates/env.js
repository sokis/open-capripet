// gates/env.js — 情境门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runEnvGate() {
  const { packHost, win, wait, log, argValue, fs, path, finishGate } = gateCtx();
  if (packHost) {
    packHost.stop(); // 门禁手动 tick，禁用后台 1s tick 防竞态
    // 真实启动场景可能已经 session 停用 skin-alt（HOME + capricorn 无 alt 皮肤）；
    // 门禁需要干净基线，否则 env-skin 永远无法命中。
    packHost.resetSessionDisabled();
  }
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] ENV ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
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
  // 不看配置值，看渲染器相位实际推进速率：fpsEff ≈ 目标 fps。
  const idleFpsOk = async (target) => {
    win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: true });
    const lo = target * 0.6;
    const hi = target * 1.4 + 1;
    for (let i = 0; i < 25; i++) {
      const d = await dbg();
      if (d && d.state === "idle" && d.fpsEff >= lo && d.fpsEff <= hi) return d;
      await wait(200);
    }
    return null;
  };
  const ctxAt = (iso, scene, weather) => ({ now: new Date(iso), scene, weather });

  setTimeout(async () => {
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      const fixture = argValue("--gate-fixture=");
      if (!fixture) throw new Error("缺少 --gate-fixture");
      if (!argValue("--gate-env-fixture=")) throw new Error("缺少 --gate-env-fixture");

      // 回到 capricorn 基线；skin-alt/pack-auto/skin-missing 先禁用，避免 HOME 场景误触发
      await packHost.switchTo({ pack: "capricorn", skin: null });
      await packHost.setPolicy({
        packMode: "pinned", activePack: "capricorn", skinMode: "auto", activeSkin: null,
        disabledEnvs: ["skin-alt", "pack-auto", "skin-missing"], manualEnv: null,
      });

      const info = packHost.info();
      mark("loaded-envs", ["low-fps", "hold-rain", "skin-alt", "pack-auto"].every((id) => info.envs.some((e) => e.id === id)),
        info.envs.map((e) => e.id).join(","));
      mark("bad-whitelist-skipped", !info.envs.some((e) => e.id === "bad-whitelist") &&
        info.envIssues.some((s) => s.includes("bad-whitelist")),
        info.envIssues.join(" | ").slice(0, 180));

      // 手动情境：绕过 when 条件立即生效；固定上下文避免真实天气干扰
      packHost.setGateContext(ctxAt("2026-01-01T11:00:00", "focus", []));
      await packHost.setManualEnv("low-fps");
      const dLow = await waitDebug((d) => d.effective && d.effective.idleFps === 3 &&
        d.effective.envs.includes("low-fps"));
      mark("manual-env", !!dLow, dLow ? JSON.stringify(dLow.effective) : "timeout");
      mark("whitelist-patch", !!dLow && dLow.effective.roamSpeedScale === 0.5,
        dLow ? `speedScale=${dLow.effective.roamSpeedScale}` : "-");
      const hz3 = await idleFpsOk(3);
      mark("manual-env-fps", !!hz3, hz3 ? `fpsEff=${hz3.fpsEff}` : "timeout");

      // 禁用情境：回到基线 fps（取包真值，不硬编码，换包/改配置时门禁不假失败）
      await packHost.setManualEnv(null);
      await packHost.setDisabledEnvs(["low-fps", "skin-alt", "pack-auto", "skin-missing"]);
      const baseFps = packHost.config.animations.idle.fps;
      const dOff = await waitDebug((d) => d.effective && d.effective.idleFps === baseFps);
      mark("disabled-env", !!dOff, dOff ? `idleFps=${dOff.effective.idleFps}` : "timeout");
      const hz15 = await idleFpsOk(baseFps);
      mark("disabled-env-fps", !!hz15, hz15 ? `fpsEff=${hz15.fpsEff} target=${baseFps}` : "timeout");

      // 迟滞：命中后 60s 内保持，超过后释放
      packHost.setGateContext(ctxAt("2026-01-01T12:00:00", "focus", ["rain"]));
      await packHost.tick();
      const dHold = await waitDebug((d) => d.effective && d.effective.idleFps === 4);
      mark("hysteresis-on", !!dHold, dHold ? `idleFps=${dHold.effective.idleFps}` : "timeout");
      packHost.setGateContext(ctxAt("2026-01-01T12:00:10", "focus", []));
      await packHost.tick();
      const dHeld = await waitDebug((d) => d.effective && d.effective.idleFps === 4);
      mark("hysteresis-hold", !!dHeld, dHeld ? `idleFps=${dHeld.effective.idleFps}` : "timeout");
      packHost.setGateContext(ctxAt("2026-01-01T12:01:11", "focus", []));
      await packHost.tick();
      const dDrop = await waitDebug((d) => d.effective && d.effective.idleFps === baseFps);
      mark("hysteresis-release", !!dDrop, dDrop ? `idleFps=${dDrop.effective.idleFps} target=${baseFps}` : "timeout");

      // 皮肤：切到 test-pixel，手动情境换 alt（idle 从 2 帧变 3 帧，是真渲染结果）
      packHost.importFrom(fixture);
      await packHost.setDisabledEnvs(["low-fps", "pack-auto", "skin-missing"]);
      await packHost.switchTo({ pack: "test-pixel", skin: null });
      packHost.setGateContext(ctxAt("2026-01-01T12:02:00", "home", []));
      await packHost.setManualEnv("skin-alt");
      const dSkin = await waitDebug((d) => d.skinId === "alt" && d.frameCounts.idle === 3);
      mark("env-skin", !!dSkin, dSkin ? `skin=${dSkin.skinId} idle=${dSkin.frameCounts.idle}` : "timeout");

      // 换包：auto 模式下目标从 capricorn 切到 test-pixel（真变化，不是空断言）
      await packHost.setManualEnv(null);
      await packHost.setDisabledEnvs(["low-fps", "skin-alt", "skin-missing"]);
      await packHost.setPolicy({ packMode: "pinned", activePack: "capricorn" });
      await packHost.switchTo({ pack: "capricorn", skin: null });
      const back = await packHost.switchTo({ pack: "capricorn", skin: null });
      const dBack = await waitDebug((d) => d.effective.packId === "capricorn");
      mark("auto-baseline", !!back.ok && !!dBack,
        dBack ? `pack=${dBack.effective.packId} ok=${back.ok}` : "timeout");
      packHost.setGateContext(ctxAt("2026-01-01T12:03:00", "work", []));
      await packHost.setPolicy({ packMode: "auto" });
      await packHost.setManualEnv("pack-auto");
      const dAuto = await waitDebug((d) => d.effective.packId === "test-pixel");
      mark("env-pack-auto", !!dAuto && packHost.info().targets.pack === "test-pixel",
        dAuto ? `pack=${dAuto.effective.packId} target=${packHost.info().targets.pack}` : "timeout");

      // pinned 模式忽略情境换包，并留痕
      await packHost.setManualEnv(null);
      await packHost.setPolicy({ packMode: "pinned", activePack: "capricorn" });
      await packHost.switchTo({ pack: "capricorn", skin: null });
      await packHost.setManualEnv("pack-auto");
      const dPinned = await waitDebug((d) => d.effective.packId === "capricorn");
      mark("env-pack-pinned-ignored", !!dPinned &&
        packHost.info().targets.ignoredPackEnvs.includes("pack-auto"),
        dPinned ? `pack=${dPinned.effective.packId} ignored=${packHost.info().targets.ignoredPackEnvs}` : "timeout");

      // 坏皮肤：先真的处在 alt，再请求不存在的皮肤，否则同目标会 no-op 空跑
      const toAlt = await packHost.switchTo({ pack: "test-pixel", skin: "alt" });
      const dAlt = await waitDebug((d) => d.packId === "test-pixel" && d.skinId === "alt");
      mark("bad-skin-precondition", !!toAlt.ok && !!dAlt,
        `switch=${JSON.stringify(toAlt)} skin=${dAlt ? dAlt.skinId : "-"}`);

      const badSkin = await packHost.switchTo({ pack: "test-pixel", skin: "does-not-exist" });
      const dBase = await waitDebug((d) => d.packId === "test-pixel" && !d.skinId);
      mark("bad-skin-fallback", !!badSkin.ok && !!dBase,
        `switch=${JSON.stringify(badSkin)} skin=${dBase ? dBase.skinId : "-"}`);

      // 非 manual：home 命中 skin-alt，真实切到 alt，覆盖 assistantScene 条件匹配
      packHost.setGateContext(ctxAt("2026-01-01T12:04:00", "home", []));
      await packHost.setDisabledEnvs(["low-fps", "pack-auto"]);
      await packHost.setManualEnv(null);
      await packHost.tick();
      const dSceneSkin = await waitDebug((d) => d.packId === "test-pixel" && d.skinId === "alt");
      mark("scene-env-skin", !!dSceneSkin, dSceneSkin ? `skin=${dSceneSkin.skinId}` : "timeout");

      // social 命中 skin-missing：从 alt 回退基础皮肤，并 session 停用该情境
      packHost.setGateContext(ctxAt("2026-01-01T12:05:00", "social", []));
      await packHost.tick();
      const dMissing = await waitDebug((d) => d.packId === "test-pixel" && !d.skinId);
      const missingEnv = packHost.info().envs.find((e) => e.id === "skin-missing");
      mark("env-bad-skin-disabled", !!dSceneSkin && !!dMissing && !!missingEnv && missingEnv.disabled,
        dMissing ? `skin=${dMissing.skinId} disabled=${missingEnv ? missingEnv.disabled : "-"}` : "timeout");
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] ENV-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 4500);
}


module.exports = { runEnvGate };
