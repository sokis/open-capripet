// gates/drives.js — 驱力门禁：真实 capricorn 包 + config:patch 短窗参数。
"use strict";
const { gateCtx } = require("./context.js");

function runDrivesGate() {
  const { finishGate, getCfg, win, wait, log, packHost, assistant } = gateCtx();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] DRIVES ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitDebug = async (pred, timeout = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(150);
    }
    return null;
  };
  const js = (code) => win.webContents.executeJavaScript(code, true).catch(() => null);
  const driveDebug = (name, opts) => js(
    `window.__petDebug && window.__petDebug.driveDebug ? window.__petDebug.driveDebug(${JSON.stringify(name)}, ${JSON.stringify(opts || {})}) : null`,
  );
  const click = () => js(`
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1, screenX: 64, screenY: 64, clientX: 64, clientY: 64 }));
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, buttons: 0, screenX: 64, screenY: 64, clientX: 64, clientY: 64 }));
  `);
  const chatBeat = (beat) => win.webContents.send("pet:cmd", { type: "chatBeat", beat });
  const forceIdle = () => win.webContents.send("pet:cmd", { type: "state", state: "idle", freeze: false });
  // 点击后的交互成本有 250ms 延迟；固定 sleep 在负载高时会读到旧值，改为轮询 lastCost。
  const clickUntilCost = async (prev, timeout = 2500) => {
    await click();
    return waitDebug((d) => d && d.drives && d.drives.lastCost > prev + 1e-6, timeout);
  };

  setTimeout(async () => {
    try {
      const base = getCfg();
      const shortDrives = {
        patience: { baseCost: 0.3, repeatCost: 0.3, repeatWindowMs: 20000, refillPerSec: 0.6, quietMs: 1200, withdrawAt: 0.4 },
        overstim: { windowMs: 1200, hits: 4, minHits: 2, annoyedMs: 1500, maxAnnoyedMs: 3000 },
        boredom: {
          riseAfterMs: 300, risePerSec: 0.5, chatterAt: 0.4, chatterGapMs: 1200,
          approachAt: 0.75, approachCooldownMs: 2000, approachRushGraceMs: 400, approachWalkPx: 80,
          microScale: 0.45, chainScale: 0.45, dropOnInteract: 0.35, postChatQuietMs: 1500,
        },
      };
      const patch = (drives) => win.webContents.send("config:patch", {
        config: {
          ...base,
          behaviors: {
            ...base.behaviors,
            drives,
            micro: { ...(base.behaviors.micro || {}), idleActionMs: [400, 900], intervalMs: [300, 600] },
            aware: { ...(base.behaviors.aware || {}), rushCooldownMs: 300 },
          },
        },
      });

      // 1) 契约真的到渲染器（默认值来自 pet-spec）
      const d0 = await waitDebug((d) => d && d.drives && d.drivesConfig, 8000);
      const baseDrives = d0 && d0.drivesConfig;
      mark("drive-loaded",
        !!(baseDrives && baseDrives.patience.baseCost === 0.08 && baseDrives.boredom.riseAfterMs === 45000
          && d0.effective && d0.effective.packId === "capricorn"),
        JSON.stringify(baseDrives && baseDrives.patience));

      patch(shortDrives);
      const d1 = await waitDebug((d) => d.drivesConfig && d.drivesConfig.patience.baseCost === 0.3, 5000);
      mark("drive-patched", !!d1, d1 ? "short" : "timeout");

      // 2) 一次点击扣耐心，lastCost = baseCost
      const c1 = await clickUntilCost(0);
      mark("drive-consume", !!(c1 && c1.drives.patience < 1 && Math.abs(c1.drives.lastCost - 0.3) < 0.01),
        c1 ? `patience=${c1.drives.patience} cost=${c1.drives.lastCost}` : "no debug");

      // 3) 重复耐受：间隔 > windowMs 避免过刺激，但仍在 repeatWindowMs 内
      await wait(1300);
      const r1 = await clickUntilCost(c1 ? c1.drives.lastCost : 0.3);
      await wait(1300);
      const r2 = await clickUntilCost(r1 ? r1.drives.lastCost : 0.6);
      const costs = [c1 && c1.drives.lastCost, r1 && r1.drives.lastCost, r2 && r2.drives.lastCost];
      mark("drive-repeat", !!(costs[1] > costs[0] && costs[2] > costs[1]), JSON.stringify(costs));

      // 4) 低耐心阈值变小
      const low = await dbg();
      mark("drive-low-patience", !!(low && low.drives.hitThreshold === 2),
        low ? `hit=${low.drives.hitThreshold} patience=${low.drives.patience}` : "no debug");

      // 5) 过刺激否决：窗口内连点
      await click(); await wait(150); await click(); await wait(400);
      const ov = await dbg();
      mark("drive-overstim",
        !!(ov && ov.overstim.refused >= 1 && ov.overstim.annoyed && ov.state !== "cheer" && ov.state !== "rise"),
        ov ? `${JSON.stringify(ov.overstim)} state=${ov.state}` : "no debug");

      // 6) 恢复
      const rec = await waitDebug((d) => d.drives && d.drives.patience >= 0.9 && !d.overstim.annoyed, 6000);
      mark("drive-recover", !!rec, rec ? `patience=${rec.drives.patience}` : "timeout");

      // 7) 无聊开口：新盖戳 + 气泡文本确实来自 persona idle 台词
      const idleText = String(await js("fetch('petpack://active/persona/idle.txt').then(r => r.ok ? r.text() : '')") || "");
      const pre = await dbg();
      const chatter = await waitDebug((d) => d.drives && d.drives.boredom >= 0.4
        && d.drives.lastChatterAt > ((pre && pre.drives && pre.drives.lastChatterAt) || 0)
        && typeof d.bubbleText === "string" && d.bubbleText.trim() !== ""
        && idleText.includes(d.bubbleText.trim()), 10000);
      mark("drive-boredom-chatter", !!chatter,
        chatter ? `boredom=${chatter.drives.boredom} bubble=${chatter.bubbleText.slice(0, 12)}` : "timeout");

      // 8) 动作链：只看链队列，链首播放期间 BEH.chain 非空，是「动作链在跑」的真实信号
      const chain = await waitDebug((d) => Array.isArray(d.chain) && d.chain.length > 0, 10000);
      mark("drive-boredom-chain", !!chain, chain ? `chain=${JSON.stringify(chain.chain)}` : "timeout");
      // 链首必须留下一条 chain ActionResult。查账本历史而不是 lastIntent：
      // 链跑完后任何后续动作都会覆盖 lastIntent，用 lastIntent 会把「已经记过」误判成没记。
      const chainHit = await waitDebug((d) => d && Array.isArray(d.intentLog)
        && d.intentLog.some((x) => x && x.chain === true && x.source === "self"
          && x.status === "acted" && x.actionId), 5000);
      const chainEntries = ((chainHit && chainHit.intentLog) || [])
        .filter((x) => x && x.chain === true)
        .map((x) => `${x.source}/${x.actionId}/${x.status}`);
      mark("drive-chain-intent", !!chainHit, chainEntries.join(",") || "timeout");

      // 9) 主动靠近自然触发（只有无聊路径会写 lastApproachAt）；先停链，避免 idle 窗口被占满。
      await forceIdle();
      await driveDebug("pauseChain");
      const approach = await waitDebug((d) => d.drives && d.drives.lastApproachAt > 0
        && d.drives.boredom >= 0.75, 12000);
      mark("drive-approach", !!approach,
        approach ? `state=${approach.state} at=${approach.drives.lastApproachAt}` : "timeout");

      // 10) 对话中无聊暂停（先点一下压低 boredom，确保断言不是「本来就低」）
      await click(); await wait(300);
      chatBeat("open");
      await wait(300);
      const q0 = await dbg();
      await wait(1500);
      const q1 = await dbg();
      mark("drive-chat-pause",
        !!(q0 && q1 && q0.drives.boredom < 0.95 && q1.drives.boredom - q0.drives.boredom < 0.05 && q1.drives.lastChatterAt === q0.drives.lastChatterAt),
        q0 && q1 ? `delta=${(q1.drives.boredom - q0.drives.boredom).toFixed(3)}` : "no debug");

      // 11) 关掉后短冷却内不开口
      chatBeat("closed");
      const q2 = await dbg();
      await wait(300);
      const q3 = await dbg();
      mark("drive-chat-close",
        !!(q2 && q3 && q3.drives.lastChatterAt === q2.drives.lastChatterAt),
        q2 && q3 ? `chatter=${q3.drives.lastChatterAt}` : "no debug");
      await wait(1600);

      // 12) 自主台词配额：先确保一句（curious）真的新出口，再验证 gap 内第二句被拒
      let s0 = null;
      for (let i = 0; i < 8 && !s0; i++) {
        await wait(400);
        const pre = await dbg();
        await driveDebug("curious");
        await wait(150);
        const cur = await dbg();
        if (pre && cur && cur.drives.lastChatterAt > pre.drives.lastChatterAt) s0 = cur;
      }
      await driveDebug("nudge");
      await wait(200);
      const s1 = await dbg();
      mark("drive-speech-quota",
        !!(s0 && s1 && s1.drives.lastChatterAt === s0.drives.lastChatterAt),
        s0 && s1 ? `chatter=${s0.drives.lastChatterAt}` : "no debug");

      // 13) 靠近腿进行中不把自己移动兑成 rush（禁用自然靠近，只走强制口）
      patch({ ...shortDrives, boredom: { ...shortDrives.boredom, approachAt: 1.1, approachCooldownMs: 300 } });
      await wait(200);
      // 前面的连点可能把耐心压到 withdrawAt 以下，startApproach 会直接拒绝，
      // 那样这条断言测到的是「耐心够不够」的竞态。先等回充到安全值再测抑制。
      await waitDebug((d) => d.drives && d.drives.patience > 0.6, 3000);
      // 靠近腿需要「有光标」才走路（无光标只张望，不会置 approachActive）：
      // 不能依赖门禁机上的真实鼠标是否动过，先注入一个远光标。
      await driveDebug("cursor", { dist: 400, rush: false });
      await wait(100);
      let a0 = null;
      for (let i = 0; i < 4 && !a0; i++) {
        await driveDebug("approach");
        a0 = await waitDebug((d) => d.drives && d.drives.approachActive === true, 1000);
        if (!a0) await wait(500);
      }
      const before = await dbg();
      await driveDebug("cursor", { dist: 40 });
      await wait(300);
      const a1 = await dbg();
      mark("drive-no-self-rush",
        !!(a0 && a1 && a1.drives.rushSuppressed > before.drives.rushSuppressed
          && a1.state !== "cheer" && a1.state !== "rise"
          && !/呀，你来啦/.test(a1.bubbleText || "")
          && a1.drives.lastApproachAt === before.drives.lastApproachAt),
        a1 ? `a0=${!!a0} sup=${before.drives.rushSuppressed}->${a1.drives.rushSuppressed} state=${a1.state} p=${before.drives.patience} at=${before.drives.lastApproachAt}->${a1.drives.lastApproachAt}` : "no debug");

      // 14) 低耐心：不靠近 + 真实 rush 走克制反应
      await wait(500);
      // 15) 低耐心：测试期内禁止回充，保持 withdrawn
      patch({
        ...shortDrives,
        patience: { ...shortDrives.patience, quietMs: 60000 },
        boredom: { ...shortDrives.boredom, approachAt: 1.1, approachCooldownMs: 300 },
      });
      await wait(200);
      await click(); await wait(1300); await click(); await wait(1300); await click(); await wait(400);
      const w0 = await dbg();
      const approached = await driveDebug("approach");
      await wait(200);
      const w1 = await dbg();
      mark("drive-withdraw",
        !!(w0 && w0.drives.withdrawn && approached !== true
          && w1.drives.approachActive === false && w1.drives.lastApproachAt === w0.drives.lastApproachAt),
        w0 ? `state=${w0.state} withdrawn=${w0.drives.withdrawn} approached=${approached}` : "no debug");

      await wait(600);
      forceIdle();
      await driveDebug("pauseChain");
      await wait(250);
      const wPre = await dbg();
      await driveDebug("cursor", { dist: 40 });
      const w2 = await waitDebug((d) => d && wPre && d.state !== "cheer" && d.state !== "rise"
        && (d.state === "look_left" || d.state === "look_right"), 4000) || await dbg();
      mark("drive-withdraw-rush",
        !!(w2 && wPre && w2.drives.interactions > wPre.drives.interactions
          && !/呀，你来啦/.test(w2.bubbleText || "") && w2.state !== "cheer" && w2.state !== "rise"
          && (w2.state === "look_left" || w2.state === "look_right")),
        w2 ? `state=${w2.state} bubble=${(w2.bubbleText || "").slice(0, 12)}` : "no debug");

      // 16) DLC 进入自主生活：启用 companion-dlc → 目录合并 → self 意图选中 DLC 动作并回写反馈。
      // 这是「内容参与决策」的最小闭环证据：不是点击，也不是剧情，而是宠物自己选。
      const hasCompanionDlc = !!(packHost && Array.isArray(packHost.extensions)
        && packHost.extensions.some((ext) => ext && ext.id === "companion-dlc"));
      if (hasCompanionDlc) {
        const en = await packHost.setExtensionEnabled("companion-dlc", true);
        const dOn = await waitDebug((d) => Array.isArray(d.catalog)
          && (d.catalog.includes("heart") || d.catalog.includes("spin") || d.catalog.includes("friends")), 9000);
        // 注意：不要再用 gate 开头缓存的 base 去 config:patch，否则会把 DLC 合并后的目录覆盖回基础包。
        // DLC 动作的 when 是 Context：先切到 home，证明「场景匹配才自己发生」。
        if (assistant && assistant.setScene) { assistant.setScene("home", 60); assistant.emitBrief?.(true); await wait(2200); }
        await driveDebug("reset");
        await driveDebug("boredom", { value: 1 });
        await wait(120);
        const beforeMind = await dbg();
        const r = await js("window.__petDebug && window.__petDebug.actIntent ? window.__petDebug.actIntent({ source: 'self', kind: 'play', explicit: false }) : null");
        await wait(350);
        const afterMind = await dbg();
        const dlcIds = ["heart", "spin", "friends"];
        mark("drive-dlc-autonomous",
          !!(en && en.ok && dOn && r && r.ok && dlcIds.includes(r.actionId)
            && afterMind && afterMind.lastIntent
            && afterMind.lastIntent.source === "self"
            && afterMind.lastIntent.explicit === false
            && afterMind.mind && beforeMind && afterMind.mind.boredom < beforeMind.mind.boredom),
          JSON.stringify({
            enabled: !!(en && en.ok), catalog: !!(dOn), dOn: !!dOn,
            extensions: en && en.extensions,
            hostCatalog: packHost && packHost.config && (packHost.config.actions || []).length,
            result: r && { ok: r.ok, reason: r.reason, actionId: r.actionId, effect: r.effect },
            boredom: `${beforeMind && beforeMind.mind && beforeMind.mind.boredom}->${afterMind && afterMind.mind && afterMind.mind.boredom}`,
            scene: afterMind && afterMind.mind && afterMind.mind.scene,
            catalog: afterMind && afterMind.catalog,
          }));
        // 17) 工作场景也要能自己用。历史问题：DLC 动作 when 只有 home/leisure，
        // 白天在 work 场景里永远选不到——用户会以为「DLC 只能点」。
        if (assistant && assistant.setScene) { assistant.setScene("work", 60); assistant.emitBrief?.(true); await wait(2200); }
        await driveDebug("reset");
        await driveDebug("boredom", { value: 1 });
        await wait(120);
        const workBefore = await dbg();
        const rw = await js("window.__petDebug && window.__petDebug.actIntent ? window.__petDebug.actIntent({ source: 'self', kind: 'play', explicit: false }) : null");
        await wait(320);
        const workAfter = await dbg();
        mark("drive-dlc-work",
          !!(rw && rw.ok && dlcIds.includes(rw.actionId) && workAfter
            && workAfter.lastIntent && workAfter.lastIntent.source === "self"
            && workAfter.lastIntent.explicit === false
            && workAfter.mind && workBefore && workAfter.mind.boredom < workBefore.mind.boredom),
          JSON.stringify({
            scene: workAfter && workAfter.mind && workAfter.mind.scene,
            result: rw && { ok: rw.ok, actionId: rw.actionId, reason: rw.reason },
            boredom: `${workBefore && workBefore.mind && workBefore.mind.boredom}->${workAfter && workAfter.mind && workAfter.mind.boredom}`,
          }));
        // 18) 资料片的自主门槛必须比基础内容低：无聊值只到 0.3（基础门槛 0.45）
        // 时，用户装的 DLC 也要能自己演——否则「启用 DLC 后宠物毫无变化」正是用户报的问题。
        if (assistant && assistant.setScene) { assistant.setScene("leisure", 60); assistant.emitBrief?.(true); await wait(1200); }
        await driveDebug("reset");
        await driveDebug("boredom", { value: 0.3 });
        await wait(120);
        const lowBefore = await dbg();
        const rl = await js("window.__petDebug && window.__petDebug.actIntent ? window.__petDebug.actIntent({ source: 'self', kind: 'play', explicit: false }) : null");
        await wait(300);
        const lowAfter = await dbg();
        mark("drive-dlc-low-boredom",
          !!(rl && rl.ok && dlcIds.includes(rl.actionId) && lowAfter
            && lowAfter.lastIntent && lowAfter.lastIntent.source === "self"
            && lowAfter.mind && lowBefore && lowBefore.mind.boredom < 0.45
            && lowAfter.mind.boredom < lowBefore.mind.boredom),
          JSON.stringify({
            scene: lowAfter && lowAfter.mind && lowAfter.mind.scene,
            boredom: `${lowBefore && lowBefore.mind && lowBefore.mind.boredom}->${lowAfter && lowAfter.mind && lowAfter.mind.boredom}`,
            result: rl && { ok: rl.ok, actionId: rl.actionId, reason: rl.reason },
          }));
        await packHost.setExtensionEnabled("companion-dlc", false);
      } else {
        log("[gate] DRIVES DLC checks SKIP（公开快照不含 companion-dlc）");
      }
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] DRIVES-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 3500);
}

module.exports = { runDrivesGate };
