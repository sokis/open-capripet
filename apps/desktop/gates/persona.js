// gates/persona.js — 人格/多语言门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runPersonaGate() {
  const { packHost, assistant, settings, screen, win, wait, log, fs, path, os, argValue, finishGate } = gateCtx();
  if (packHost) packHost.stop();
  try { if (assistant) assistant.stop(); } catch { /* 助理未启动 */ }
  settings.monitor = false;
  settings.aware = false;
  gateCtx().stopMonitorTimer();
  gateCtx().stopPointerTimer();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] PERSONA ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitDebug = async (pred, timeout = 7000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(100);
    }
    return null;
  };
  const waitBubble = (text) =>
    waitDebug((d) => typeof d.bubbleText === "string" && d.bubbleText.includes(text), 8000);
  // 默认不自主闲聊（S1）；验台词热换时显式打开 idleChat，让 persona 台词按间隔进入气泡。
  const enableIdleChat = () => win.webContents.executeJavaScript(
    "if (window.PetRuntime && window.PetRuntime.config && window.PetRuntime.config.behaviors) window.PetRuntime.config.behaviors.idleChat = true; true",
  ).catch(() => null);
  const fetchPersona = (name) => win.webContents.executeJavaScript(
    `fetch('petpack://active/persona/${name}').then(r => r.ok ? r.text() : ('HTTP ' + r.status))`, true
  ).catch(() => null);

  setTimeout(async () => {
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      const demo = argValue("--gate-persona-fixture=");
      const fallback = argValue("--gate-fallback-pack=");
      if (!demo || !fallback) throw new Error("缺少 persona 夹具参数");

      const loaded = packHost.importFrom(demo);
      const sw = await packHost.switchTo({ pack: loaded.manifest.id, skin: null });
      await enableIdleChat();
      const d0 = await waitDebug((d) => d.packId === "persona-pack" && d.assetSource === "pack");
      mark("loaded", !!sw.ok && !!d0, JSON.stringify(sw));
      // {address} 缺省不是角色名：夹具的 address 是「主人」，必须真的替换掉
      const zhBubble = await waitBubble("主人");
      mark("address-zh", !!zhBubble && !zhBubble.bubbleText.includes("{"),
        zhBubble ? zhBubble.bubbleText : "timeout");

      const setEn = packHost.setLanguage("en");
      await enableIdleChat();
      const dEn = await waitDebug((d) => d.effective && d.effective.language === "en", 3000);
      mark("language-en-effective", !!dEn, dEn ? "effective=en" : "timeout");
      const enRaw = await fetchPersona("idle.txt");
      mark("language-en-file", typeof enRaw === "string" && enRaw.includes("Hello"),
        String(enRaw).slice(0, 40));
      // 必须同时验到英文文件生效（Hello）与 {name} 真的替换成角色名（方块）
      const enBubble = await waitBubble("Hello, 方块");
      mark("language-en", !!setEn.ok && !!enBubble && !enBubble.bubbleText.includes("{"),
        setEn.ok ? (enBubble ? enBubble.bubbleText : "timeout") : setEn.error);
      const bad = packHost.setLanguage("ja");
      mark("reject-language", !bad.ok && packHost.info().language === "en", JSON.stringify(bad));

      // 切回中文再验皮肤覆盖（皮肤台词只有中英 idle）
      const back = packHost.setLanguage("zh");
      const dZh = await waitDebug((d) => d.effective && d.effective.language === "zh", 3000);
      mark("language-zh-back", !!back.ok && !!dZh, JSON.stringify(back));

      const alt = await packHost.switchTo({ pack: "persona-pack", skin: "alt" });
      await enableIdleChat();
      const dAlt = await waitDebug((d) => d.packId === "persona-pack" && d.skinId === "alt");
      const skinBubble = await waitBubble("换了皮肤的");
      mark("skin-persona", !!alt.ok && !!dAlt && !!skinBubble,
        skinBubble ? skinBubble.bubbleText : "timeout");
      // 皮肤没提供 walk 台词：必须回退到 pack 同语言，而不是 404
      const walk = await fetchPersona("walk.txt");
      mark("skin-fallback", typeof walk === "string" && !walk.startsWith("HTTP") && walk.includes("散步"),
        String(walk).slice(0, 40));

      // 非默认语言下同样逐文件回退：皮肤只有 idle_en，walk 必须回退到 pack 的 walk_en
      packHost.setLanguage("en");
      await enableIdleChat();
      const skinEn = await waitBubble("Skin alt, 方块");
      mark("skin-persona-en", !!skinEn && !skinEn.bubbleText.includes("{"),
        skinEn ? skinEn.bubbleText : "timeout");
      const walkEn = await fetchPersona("walk.txt");
      mark("skin-fallback-en", typeof walkEn === "string" && !walkEn.startsWith("HTTP") && walkEn.includes("Walking"),
        String(walkEn).slice(0, 40));

      // 此时用户选择是 en，换到只支持 zh 的包应回退默认语言（选择本身保留）
      const fb = packHost.importFrom(fallback);
      await packHost.switchTo({ pack: fb.manifest.id, skin: null });
      const dFb = await waitDebug((d) => d.packId === fb.manifest.id);
      const info = packHost.info();
      mark("pack-fallback-language", !!dFb && info.language === "zh" && info.languages.length === 1,
        `lang=${info.language} langs=${info.languages.join(",")}`);

      // 回退不该清掉用户选择：换回支持 en 的包应自动恢复 en，无需重新点
      await packHost.switchTo({ pack: "persona-pack", skin: null });
      const restored = await waitDebug((d) => d.packId === "persona-pack");
      const infoBack = packHost.info();
      mark("restore-user-choice", !!restored && infoBack.language === "en",
        `lang=${infoBack.language}`);

      // 用户称呼覆盖：把包默认的「方块/主人」改成「阿羯/老板」，气泡必须真的替换；
      // 清空覆盖后必须回到包默认，而不是停在旧值。
      packHost.setLanguage("zh");
      const ident = packHost.setIdentity({ petName: "阿羯", address: "老板" });
      await enableIdleChat();
      const idBubble = await waitBubble("老板");
      const idCfg = await win.webContents.executeJavaScript(
        "fetch('petpack://active/config.json').then(r => r.json())", true).catch(() => null);
      const idState = packHost.identity();
      mark("identity-set", !!ident.ok && !!idCfg &&
        idCfg.petName === "阿羯" && idCfg.petAddress === "老板" &&
        idState.petName === "阿羯" && idState.address === "老板",
        idCfg ? `name=${idCfg.petName} address=${idCfg.petAddress} state=${JSON.stringify(idState)}` : "timeout");
      mark("identity-bubble", !!idBubble && !idBubble.bubbleText.includes("{"),
        idBubble ? idBubble.bubbleText : "timeout");
      const cleared = packHost.setIdentity({ petName: "", address: "" });
      const clearCfg = await win.webContents.executeJavaScript(
        "fetch('petpack://active/config.json').then(r => r.json())", true).catch(() => null);
      const clearState = packHost.identity();
      mark("identity-cleared", !!cleared.ok && !!clearCfg &&
        clearCfg.petName === "方块" && clearCfg.petAddress === "主人" &&
        clearState.petName === "" && clearState.address === "",
        clearCfg ? `name=${clearCfg.petName} address=${clearCfg.petAddress} state=${JSON.stringify(clearState)}` : "timeout");
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] PERSONA-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 4500);
}


module.exports = { runPersonaGate };
