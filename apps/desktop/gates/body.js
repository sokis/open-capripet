// gates/body.js — Body Contract B0-α 出口门禁（真实 Electron，非 unit）：
// 契约覆盖 / 身体感知真通 / capability_search 装载 pet_play_action / act→playAction 的即时 ack / busy 拒因 / requestId 幂等 / unknown 拒因。
"use strict";
const { gateCtx } = require("./context.js");
const { listToolContracts } = require("../runtime/src/bot/tool-contracts.js");
const { TOOL_FAMILIES } = require("../runtime/src/companion/policy.js");

function runBodyGate() {
  setTimeout(async () => {
    const { win, panelWin, petWindow, wait, log, fs, path, finishGate, packHost, agentHost, bodyPercept, bodySurface, bodyActuator } = gateCtx();
    const repo = path.resolve(__dirname, "../../..");
    const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const out = path.join(repo, "work", "evidence", "body-gate", stamp);
    fs.mkdirSync(out, { recursive: true });
    const report = { status: {}, checks: [], evidence: out };
    const mark = (name, ok, detail) => {
      report.status[name] = ok ? "PASS" : "FAIL";
      report.checks.push({ name, status: ok ? "PASS" : "FAIL", detail });
      log(`[gate] BODY ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const run = (code) => win.webContents.executeJavaScript(code, true);
    const panelRun = (code) => panelWin.webContents.executeJavaScript(code, true);
    const waitFor = async (code, timeout = 6000) => {
      const started = Date.now();
      while (Date.now() - started < timeout) { if (await run(code)) return true; await wait(50); }
      return false;
    };
    const waitPanel = async (code, timeout = 7000) => {
      const started = Date.now();
      while (Date.now() - started < timeout) { try { if (await panelRun(code)) return true; } catch {} await wait(60); }
      return false;
    };
    const waitGuide = async (status) => {
      const started = Date.now();
      while (Date.now() - started < 7000) { const current = bodyActuator.guideStatus(); if (current && current.status === status) return true; await wait(60); }
      return false;
    };
    try {
      await waitFor(`!!(window.PetRuntime && PetRuntime.P && PetRuntime.P.ready && window.__petDebug)`);
      if (!bodyPercept || !bodySurface || !bodyActuator) throw new Error("body 模块未注入 gateCtx");

      // 1) 契约覆盖：registry 的 tools[].tool = 当前 74 个 body 工具（B1 第三波后名义 76 / body 74），无重复；family 与 TOOL_FAMILIES 等价；pet.action→pet_play_action ack。
      bodySurface.sync();
      const caps = bodySurface.registry.list();
      const byTool = new Map();
      let declaredCount = 0;
      for (const c of caps) for (const t of c.tools || []) { declaredCount += 1; if (!byTool.has(t.tool)) byTool.set(t.tool, t); }
      const declared = [...byTool.keys()];
      const contracts = listToolContracts().map((c) => c.name);
      const meta = new Set(["capability_search", "guide_start"]);
      const bodyNames = contracts.filter((n) => !meta.has(n));
      const coverageOk = declaredCount === declared.length && declared.length === bodyNames.length
        && declared.every((n) => bodyNames.includes(n)) && bodyNames.every((n) => declared.includes(n));
      const familyOk = ["pet", "memory", "workspace", "assistant"].every((fam) => {
        const expected = TOOL_FAMILIES[fam].slice().sort();
        const got = [...byTool.entries()].filter(([, t]) => t.family === fam).map(([n]) => n).sort();
        return expected.length === got.length && expected.every((n, i) => n === got[i]);
      });
      const petAction = caps.find((c) => c.id === "pet.action");
      const playDesc = petAction ? [...(petAction.tools || [])].find((t) => t.tool === "pet_play_action") : null;
      const core = bodySurface.coreToolNames();
      const limits = bodySurface.constants;
      mark("contract-coverage", !!(coverageOk && familyOk && playDesc && playDesc.kind === "act" && playDesc.ack === true && bodyNames.length === 74),
        `body=${declared.length} contracts=${bodyNames.length} family=${familyOk} play=${playDesc ? JSON.stringify(playDesc) : "missing"}`);
      mark("core-deferred", !!(core.length === 3 && core.includes("capability_search") && !core.includes("guide_start") && core.includes("pet_query") && !core.includes("pet_play_action") && limits.MAX_ACTIVATED_CAPS === 5 && limits.MAX_LOADED_TOOLS === 8),
        JSON.stringify({ core, caps: limits.MAX_ACTIVATED_CAPS, tools: limits.MAX_LOADED_TOOLS }));

      // 2) 身体感知真通：renderer 的 pet:percept → bodyPercept.section()；pet_query 的 body 是 detailView。
      let section = "";
      const t0 = Date.now();
      while (Date.now() - t0 < 9000) { section = bodyPercept.section(); if (section) break; await wait(150); }
      const q = agentHost && agentHost.petControl && typeof agentHost.petControl.query === "function" ? agentHost.petControl.query() : null;
      const b = q && q.body;
      mark("percept-section", !!(section && section.includes("【身体】") && /无聊/.test(section) && /亲近/.test(section)), section ? section.slice(0, 160).replace(/\n/g, " | ") : "empty");
      mark("pet-query-body", !!(b && typeof b.state === "string" && b.drives && Array.isArray(b.states) && Array.isArray(b.actions) && !("ageMs" in b)),
        b ? `state=${b.state} states=${b.states.length} actions=${b.actions.length}` : "missing");
      mark("domains-summary", typeof bodySurface.domainsSummary() === "string" && bodySurface.domainsSummary().includes("能力域"), bodySurface.domainsSummary().slice(0, 120));

      // 3) 发现：默认没有 pet_play_action；capability_search("动作") 命中 pet.action → 装载 → 工具面多出 pet_play_action。
      const coreArgs = { core: bodySurface.coreToolNames(), prefetch: [] };
      const namesBefore = bodySurface.toolNamesFor(coreArgs);
      const search = bodySurface.search({ query: "动作", limit: 5 });
      const hit = (search.hits || []).find((h) => h.id === "pet.action");
      const namesAfter = bodySurface.toolNamesFor(coreArgs);
      const sdbg = bodySurface.debug();
      mark("search-and-activate", !!(search.ok && hit && (hit.tools || []).includes("pet_play_action") && !namesBefore.includes("pet_play_action")
        && namesAfter.includes("pet_play_action") && sdbg.activated.includes("pet.action")
        && (search.hits || []).length <= 5 && (search.loadedTools || []).length <= 8),
        `hits=${(search.hits || []).map((h) => h.id).join(",")} before=${namesBefore.length} after=${namesAfter.length} activated=${sdbg.activated.join(",")}`);

      // 4) 真播放：bodyActuator.play("greet") → pet:cmd action → actFromCommand → act → playAction → 立即 ack。
      const catalog = (packHost && packHost.config && Array.isArray(packHost.config.actions)) ? packHost.config.actions : [];
      if (!catalog.some((a) => a.id === "greet") || !catalog.some((a) => a.id === "cheer")) throw new Error("capricorn 动作目录缺 greet/cheer");
      await run(`(async () => {
        await petAPI.setSetting("quiet", true); await petAPI.setSetting("roam", false); await petAPI.setSetting("clickThrough", false);
        PetRuntime.awareOn = false; PetRuntime.reducedMotion = false;
        try { if (PetRuntime.MIND) PetRuntime.MIND.nextSelfAt = performance.now() + 60000; if (PetRuntime.BEH) PetRuntime.BEH.nextActionAt = performance.now() + 60000; } catch {}
        PetRuntime.setState("idle", { silent: true }); return true;
      })()`);
      await wait(160);
      const beforePlay = await run(`window.__petDebug().intentCount`);
      const greetRes = await bodyActuator.play("greet");
      const d1 = await run(`window.__petDebug()`);
      const a1 = d1.lastIntent || {};
      mark("play-action-acked", !!(greetRes && greetRes.ok === true && greetRes.accepted === true && greetRes.code === null
        && typeof greetRes.requestId === "string" && greetRes.actionId === "greet" && d1.playingActionId === "greet"), JSON.stringify(greetRes));
      mark("play-intent-acted", !!(d1.intentCount === beforePlay + 1 && a1.actionId === "greet" && a1.status === "acted"
        && a1.source === "agent" && a1.explicit === true), JSON.stringify({ count: `${beforePlay}->${d1.intentCount}`, actionId: a1.actionId, status: a1.status, source: a1.source, explicit: a1.explicit, playing: d1.playingActionId }));

      // 5) 仲裁仍生效：greet（priority 7）还在播时，cheer（priority 3）被拒 → ack code=canInterrupt。
      const busy = await bodyActuator.play("cheer");
      const d2 = await run(`window.__petDebug()`);
      mark("play-rejected-code", !!(busy && busy.ok === false && busy.accepted === false && busy.code === "canInterrupt"
        && d2.lastIntent && d2.lastIntent.status === "skipped" && d2.lastIntent.reason === "busy"), JSON.stringify(busy));

      // 6) 幂等：同一 requestId 重放直接拿缓存，不再下发；intent 计数不变。
      const beforeReplay = await run(`window.__petDebug().intentCount`);
      const replay = await bodyActuator.play("greet", { requestId: greetRes.requestId });
      const afterReplay = await run(`window.__petDebug().intentCount`);
      const ad = bodyActuator.debug();
      mark("ack-idempotent", !!(replay && replay.accepted === true && replay.requestId === greetRes.requestId
        && afterReplay === beforeReplay && ad.replays >= 1), JSON.stringify({ beforeReplay, afterReplay, replays: ad.replays, accepted: replay && replay.accepted }));
      mark("ack-no-timeout", !!(ad.timeouts === 0 && ad.accepted >= 1), JSON.stringify(ad));

      // 7) unknown：不下发，code=unknown。
      const beforeUnknown = await run(`window.__petDebug().intentCount`);
      const unknown = await bodyActuator.play("__body_gate_no_such_action__");
      const afterUnknown = await run(`window.__petDebug().intentCount`);
      mark("unknown-action", !!(unknown && unknown.ok === false && unknown.accepted === false && unknown.code === "unknown" && afterUnknown === beforeUnknown), JSON.stringify(unknown));

      // B0-β：剧情 list/start/stop 与 DLC list/detail 走真实 PackHost / renderer。
      const stories = bodyActuator.story({ action: "list" });
      const story = stories.ok && stories.stories.find((s) => s.available);
      let storyStarted = null, storyStopped = null;
      if (story) {
        storyStarted = bodyActuator.story({ action: "start", key: story.key });
        await wait(120);
        const playing = await run(`window.__petDebug.storyState()`);
        storyStarted.rendererKey = playing && playing.key;
        storyStopped = bodyActuator.story({ action: "stop", key: story.key });
      }
      mark("story-list-start-stop", !!(story && storyStarted && storyStarted.ok && storyStarted.rendererKey === story.key
        && storyStopped && storyStopped.ok && !await run(`window.__petDebug.storyState()`)),
        JSON.stringify({ story, storyStarted, storyStopped }));
      const extList = bodyActuator.extensions({ action: "list" });
      const disabled = extList.ok && extList.extensions.find((e) => !e.enabled);
      const disabledDetail = disabled && bodyActuator.extensions({ action: "detail", id: disabled.id });
      mark("extensions-list-and-disabled-detail", !!(extList.ok && extList.extensions.length >= 3
        && disabledDetail && disabledDetail.ok === false && disabledDetail.code === "not-enabled"), JSON.stringify({ extList, disabledDetail }));
      const beforeFingerprint = bodySurface.fingerprint();
      const enabled = await packHost.setExtensionEnabled("poseidon-dlc", true);
      await waitFor(`!!(window.PetRuntime && PetRuntime.P && PetRuntime.P.ready && window.__petDebug)`);
      const extDetail = bodyActuator.extensions({ action: "detail", id: "poseidon-dlc" });
      const afterFingerprint = bodySurface.fingerprint();
      mark("extension-detail-and-fingerprint", !!(enabled && enabled.ok && extDetail.ok && extDetail.id === "poseidon-dlc"
        && Array.isArray(extDetail.actions) && extDetail.actions.length > 0 && beforeFingerprint !== afterFingerprint),
        JSON.stringify({ enabled, detail: extDetail, beforeFingerprint, afterFingerprint }));

      // Guide：能力总览 + 添加宠物 + 设置尺寸；只有真实状态变化才能完成。
      const overview = bodySurface.search({ query: "", mode: "overview" });
      const petGroup = overview.hits && overview.hits.find((hit) => hit.group === "pet");
      const guideHit = bodySurface.search({ query: "怎么添加宠物" }).hits.find((hit) => hit.id === "pet.pack.add");
      mark("guide-overview-and-search", !!(petGroup && petGroup.guideCount >= 2 && guideHit && guideHit.guide
        && guideHit.guide.manualOnly && bodySurface.toolNamesFor({}).includes("guide_start")), JSON.stringify({ petGroup, guideHit }));

      const packGuide = bodyActuator.guideStart("pet.pack.add");
      const packShown = await waitPanel(`window.__guideDebug && __guideDebug().capabilityId === 'pet.pack.add' && __guideDebug().highlighted`);
      const packView = await panelRun(`window.__assistantDebug().view`);
      let imported = null;
      try { imported = packHost.importFrom(path.join(repo, "packs/test-pixel")); } catch (error) { imported = { error: error.message }; }
      const packDone = await waitGuide("done");
      const packDoneUi = await waitPanel(`window.__guideDebug && __guideDebug().status === 'done'`);
      mark("guide-add-pack-real-completion", !!(packGuide.ok && packShown && packView === "packs" && imported && packDone && packDoneUi),
        JSON.stringify({ packGuide, packShown, packView, imported: imported && (imported.manifest || imported), packDone, packDoneUi }));
      const packShot = await panelWin.capturePage();
      fs.writeFileSync(path.join(out, "guide-pack.png"), packShot.toPNG());

      const oldWidth = petWindow.petRect().width;
      const nextWidth = oldWidth === 160 ? 96 : 160;
      const sizeGuide = bodyActuator.guideStart("pet.size");
      const sizeShown = await waitPanel(`window.__guideDebug && __guideDebug().capabilityId === 'pet.size' && __guideDebug().highlighted`);
      await panelRun(`document.querySelector('[data-cmd="pet-size"][data-id="${nextWidth}"]').click()`);
      const sizeDone = await waitGuide("done");
      const newWidth = petWindow.petRect().width;
      mark("guide-size-real-completion", !!(sizeGuide.ok && sizeShown && sizeDone && newWidth === nextWidth),
        JSON.stringify({ sizeGuide, sizeShown, sizeDone, oldWidth, newWidth, nextWidth }));
      mark("guide-unknown-rejected", bodyActuator.guideStart("not.a.guide").code === "E_GUIDE_UNAVAILABLE");

      fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
      const pass = Object.values(report.status).every((s) => s === "PASS");
      log(`[gate] BODY-GATE ${pass ? "PASS" : "FAIL"} ${JSON.stringify(report.status)}`);
      finishGate(pass ? 0 : 1);
    } catch (error) {
      mark("exception", false, error.stack || error.message);
      try { fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2)); } catch {}
      log(`[gate] BODY-GATE FAIL ${error.message}`);
      finishGate(1);
    }
  }, 3500);
}

module.exports = { runBodyGate };
