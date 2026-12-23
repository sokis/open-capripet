// gates/b1-tail.js — B1「收尾」第三波门禁（真 Electron / 真 chatHost.bot / 真 assistant·voice·aiHost·packHost·body / 真 pi-agent 假 SSE）。
// 覆盖：76 名义 / 74 body 契约（all-only 31、families 14/4/7/18、14 新工具各一次、listTools 76、defs 60、capability 58、BODY_FIELDS 30）
// + 风险策略（5 高风险 high/ask/canSession:false 无 scopeOf；voice_speak medium/ask 可本会话允许；8 低风险 low/allow）
// + capability_search 9 能力（先启用 assistant.rules）：规则/语音/入站/位置/卡片/AI 状态/宠物包/情境/互动
// + 真实模型路径（假 SSE：capability_search → voice_auto_read 允许一次 → autoRead=true、无规则；location_set 拒绝 → 位置不变、无规则）
// + 14 工具直接执行：规则 list/update、语音 status/speak/auto_read、入站状态、位置 get/set、卡片 snooze/dismiss/undo、
//   AI 状态、宠物包 info/真实切 test-pixel↔capricorn（含皮肤 auto）、情境 manual/auto/disabled、pet_interact no-rule
// + 摘要 pack/env（宠物包 … / 情境 …、≤1024B、settings 不回归）→ try/finally 清理（规则/卡片/语音/位置/情境/包/AI/能力/插件/stub）。
// 不安装任何插件（只用内置 ai-companion 临时启用）；不访问真实网络（假 SSE 只监听 127.0.0.1）；不真发声（stub voice.speak）。
"use strict";
const { gateCtx } = require("./context.js");
const { listToolContracts, toolContract, canSession } = require("../runtime/src/bot/tool-contracts.js");
const { TOOL_FAMILIES } = require("../runtime/src/companion/policy.js");
const { BODY_FIELDS } = require("../runtime/src/body/contracts.js");
const { buildTools } = require("../runtime/src/ai/toolset.js");
const {
  NEW_HIGH, NEW_MEDIUM, NEW_LOW, NEW_TOOLS, META_TOOLS, FAMILY_COUNTS, ALL_ONLY, SEARCH_CASES,
  RULE_KEYS, DEFAULT_RULE_KEYS, RULE_UPDATE_KEYS, RULE_LIST_KEYS, VOICE_KEYS, VOICE_SPEAK_KEYS, VOICE_AUTO_KEYS,
  INBOUND_KEYS, LOCATION_KEYS, LOC_OBJ_KEYS, LOC_SET_KEYS, CARD_RESULT_KEYS, CARD_ITEM_KEYS, AI_KEYS, AI_CAP_KEYS,
  PACK_INFO_KEYS, PACK_CURRENT_KEYS, PACK_SWITCH_KEYS, PACK_ROW_KEYS, SKIN_ROW_KEYS,
  ENV_INFO_KEYS, ENV_SET_KEYS, ENV_ROW_KEYS, ALLOW_MARKER, DENY_MARKER,
  listen, toolNames, lastUserText, toolCallId, keysExactly, keysWithin, rejectInfo, createTailModelServer, runDirectChecks,
} = require("./b1-tail-kit.js");

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function runChecks(d) {
  const {
    chatHost, pluginManager, assistant, packHost, voice, aiHost, agentHost, bodySurface, bodyPercept, win,
    wait, send, waitCard, clickApproval, waitText, waitFor, panelJs, mark, petReady, repo,
    userData, path, fs, writeAi, restoreAi, aiFile, originalAi, initialPlugins,
  } = d;
  const bot = chatHost.bot;
  const approvals = bot.approvals;
  const rulesMgr = assistant.rules;
  let server = null;
  let searchSeq = 0;
  const requests = [];
  const pending = () => approvals.listPending();
  const rules = () => approvals.listRules();
  const newRules = () => rules().filter((r) => NEW_TOOLS.includes(r.tool));
  const defOf = (name) => bot.defs.find((x) => x && x.name === name) || null;
  const run = async (name, args) => {
    const def = defOf(name);
    if (!def) throw new Error(`缺少工具定义 ${name}`);
    return def.run(args);
  };
  const requestsFor = (marker) => requests.filter((b) => lastUserText(Array.isArray(b.messages) ? b.messages : []).includes(marker));
  const errorOf = async (fn) => { const r = await rejectInfo(fn); return r.code; };
  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
  const readText = (file) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };
  const capRulesOn = () => (typeof assistant.featureEnabled === "function" ? assistant.featureEnabled("assistant.rules") === true : false);

  // ── 初始快照（清理严格对照）──
  const info0 = packHost.info();
  const init = {
    autoRead: voice.autoRead() === true,
    speak: voice.speak, setAutoRead: voice.setAutoRead, aiStatus: aiHost.status,
    location: assistant.brief().location ? { ...assistant.brief().location } : null,
    rules: rulesMgr.list(), userRules: assistant.userRules,
    cards: assistant.listCards().map((c) => c.id),
    rulesCap: capRulesOn(),
    packId: info0.packId, skinId: info0.skinId || null, language: info0.language,
    packMode: info0.packMode, skinMode: info0.skinMode, activePack: info0.activePack, activeSkin: info0.activeSkin || null,
    packManual: info0.manualEnv == null ? null : info0.manualEnv,
    packDisabled: Array.isArray(info0.disabledEnvs) ? info0.disabledEnvs.slice() : [],
    envRoots: Array.isArray(packHost.envRoots) ? packHost.envRoots.slice() : [],
    gateContext: packHost.gateContext || null,
    webhookToken: assistant.settings.webhookToken,
    rulesFile: rulesMgr.file, rulesFileBefore: readText(rulesMgr.file),
    voiceFile: voice.configFile, voiceFileBefore: readText(voice.configFile),
    settings: bodyPercept.snapshot().settings,
  };

  let scenarios = [];
  const seeded = { rules: [], cards: [] };
  let logTouched = false;
  const pluginLogPath = path.join(typeof pluginManager.logDir === "string" && pluginManager.logDir ? pluginManager.logDir : path.join(userData, "plugin-logs"), "ai-companion.log");
  let pluginLogBefore = readText(pluginLogPath);

  try {
    if (!bodySurface || !bodyPercept) throw new Error("body 模块未注入 gateCtx");
    if (!voice || !aiHost || !agentHost || !packHost) throw new Error("voice / aiHost / agentHost / packHost 未注入 gateCtx");
    if (!rulesMgr || typeof rulesMgr.list !== "function" || typeof rulesMgr.update !== "function") throw new Error("assistant.rules（含 update）未就绪");

    // ── 1) 契约 / 覆盖：76 名义、74 body、all-only 31、14 新工具各恰好一次、families 14/4/7/18、listTools 76、defs 60、capability 58、BODY_FIELDS 30 ──
    bodySurface.sync();
    const contracts = listToolContracts();
    const names = contracts.map((c) => c.name);
    const bodyNames = names.filter((n) => !META_TOOLS.includes(n));
    const caps = bodySurface.registry.list();
    const byTool = new Map();
    const toolCounts = new Map();
    let declaredCount = 0;
    for (const c of caps) {
      for (const t of c.tools || []) {
        declaredCount += 1;
        toolCounts.set(t.tool, (toolCounts.get(t.tool) || 0) + 1);
        if (!byTool.has(t.tool)) byTool.set(t.tool, t);
      }
    }
    const declaredNames = [...byTool.keys()];
    const newCounts = NEW_TOOLS.map((n) => [n, toolCounts.get(n) || 0]);
    const familyActual = { pet: 0, memory: 0, workspace: 0, assistant: 0 };
    let allOnlyDeclared = 0;
    for (const t of byTool.values()) {
      if (t.family && hasOwn(familyActual, t.family)) familyActual[t.family] += 1;
      else allOnlyDeclared += 1;
    }
    const familyPolicy = Object.fromEntries(Object.keys(FAMILY_COUNTS).map((f) => [f, (TOOL_FAMILIES[f] || []).length]));
    const allOnlyNames = bodyNames.filter((n) => !Object.keys(FAMILY_COUNTS).some((f) => (TOOL_FAMILIES[f] || []).includes(n)));
    const allOnlySorted = allOnlyNames.slice().sort();
    const allOnlyExpected = ALL_ONLY.slice().sort();
    const allOnlyRosterOk = allOnlySorted.length === allOnlyExpected.length && allOnlySorted.every((n, i) => n === allOnlyExpected[i]);
    const defNames = bot.defs.map((x) => x && x.name);
    const defsOk = bot.defs.length === 60 && NEW_TOOLS.every((n) => defNames.includes(n));
    const bf = BODY_FIELDS || {};
    const levels = Object.values(bf).reduce((acc, spec) => { const lv = spec && spec.level; acc[lv] = (acc[lv] || 0) + 1; return acc; }, {});
    const bodyFieldsOk = Object.keys(bf).length === 30 && levels.digest === 17 && levels.detail === 8 && levels.internal === 5
      && bf.pack && bf.pack.level === "digest" && /id,name,skin,language/.test(String(bf.pack.shape || ""))
      && bf.env && bf.env.level === "digest" && /active/.test(String(bf.env.shape || "")) && /disabled/.test(String(bf.env.shape || ""));
    const contractOk = contracts.length === 76 && new Set(names).size === 76
      && bodyNames.length === 74 && declaredNames.length === 74 && declaredCount === declaredNames.length
      && caps.length === 58
      && bodyNames.every((n) => byTool.has(n)) && newCounts.every(([, c]) => c === 1)
      && Object.keys(FAMILY_COUNTS).every((f) => familyActual[f] === FAMILY_COUNTS[f] && familyPolicy[f] === FAMILY_COUNTS[f])
      && allOnlyNames.length === 31 && allOnlyDeclared === 31 && allOnlyRosterOk
      && allOnlyNames.every((n) => byTool.get(n) && byTool.get(n).family == null)
      && META_TOOLS.every((m) => names.includes(m) && !byTool.has(m))
      && chatHost.bot.listTools().length === 76 && defsOk && bodyFieldsOk;
    mark("b1-tail-contract-76-74", contractOk,
      `contracts=${contracts.length} body=${bodyNames.length} declared=${declaredNames.length}/${declaredCount} caps=${caps.length} new=${newCounts.map(([n, c]) => `${n}:${c}`).join(",")} families=${JSON.stringify(familyActual)} policy=${JSON.stringify(familyPolicy)} allOnly=${allOnlyNames.length}/${ALL_ONLY.length} roster=${allOnlyRosterOk ? "ok" : "bad"} listTools=${chatHost.bot.listTools().length} defs=${bot.defs.length}/${defsOk} bodyFields=${Object.keys(bf).length}/${JSON.stringify(levels)} packEnv=${bodyFieldsOk}`);

    // ── 2) 风险策略：5 高风险 high/ask/canSession:false（无 scopeOf）；voice_speak medium/ask/canSession:true；8 低风险 low/allow ──
    const highInfo = NEW_HIGH.map((n) => {
      const c = toolContract(n);
      const desc = bot.describe(n, {});
      return {
        name: n,
        ok: !!(c && c.risk === "high" && c.policy === "ask" && canSession(c) === false
          && !("scopeOf" in c) && !c.scopeOf
          && desc && desc.risk === "high" && desc.canSession === false
          && /高风险/.test(String(c.description || "")) && /确认/.test(String(c.description || ""))),
      };
    });
    const med = toolContract("voice_speak");
    const medDesc = bot.describe("voice_speak", {});
    const medOk = !!(med && med.risk === "medium" && med.policy === "ask" && canSession(med) === true
      && medDesc && medDesc.risk === "medium" && medDesc.canSession === true
      && /中风险/.test(String(med.description || "")) && /确认/.test(String(med.description || "")));
    const lowInfo = NEW_LOW.map((n) => {
      const c = toolContract(n);
      return { name: n, ok: !!(c && c.risk === "low" && c.policy === "allow" && c.description && /低风险/.test(String(c.description))) };
    });
    mark("b1-tail-risk-policy", highInfo.every((x) => x.ok) && medOk && lowInfo.every((x) => x.ok),
      `high=${highInfo.filter((x) => x.ok).length}/${NEW_HIGH.length} medium=${medOk ? 1 : 0}/1 low=${lowInfo.filter((x) => x.ok).length}/${NEW_LOW.length} bad=${[...highInfo, ...lowInfo].filter((x) => !x.ok).map((x) => x.name).join(",") || (medOk ? "-" : "voice_speak")}`);

    // ── 3) capability_search：先启用 assistant.rules（默认 opt-in 关闭）；9 能力命中 + tools 含新工具 + 可装载 ──
    const capOn = await panelJs("window.petAPI.capabilitySetEnabled('assistant.rules', true)");
    await wait(250);
    const capSeen = await waitFor(() => capRulesOn(), 4000, 100);
    bodySurface.sync();
    const searchFails = [];
    const searchDetails = [];
    for (const sc of SEARCH_CASES) {
      bodySurface.reset("b1-tail-search-case");
      const res = bodySurface.search({ query: sc.query, limit: 5 });
      const hit = (res.hits || []).find((h) => h.id === sc.cap) || null;
      const hitTools = (hit && Array.isArray(hit.tools)) ? hit.tools : [];
      const loadedTools = Array.isArray(res.loadedTools) ? res.loadedTools : [];
      const loaded = Array.isArray(res.loaded) ? res.loaded : [];
      const ok = !!(res.ok && hit && sc.tools.every((t) => hitTools.includes(t))
        && loaded.includes(sc.cap) && sc.tools.every((t) => loadedTools.includes(t)));
      if (!ok) searchFails.push(`${sc.query}→${sc.cap} hit=${hit ? hitTools.join("+") : "missing"} loaded=${loaded.join(",")} loadedTools=${loadedTools.join(",")}`);
      searchDetails.push(`${sc.cap}:${hit ? hitTools.length : 0}`);
    }
    mark("b1-tail-search-hits", !!(capOn && capOn.ok === true && capSeen && searchFails.length === 0),
      searchFails.length ? searchFails.slice(0, 3).join(" | ") : `rulesCap=${capSeen} ${searchDetails.join(" ")}`);
    bodySurface.reset("b1-tail-pre-model");
    await wait(80);

    // ── 4) 真实模型路径 + 审批（假 SSE；chat 路由起步 → 首轮只有 CORE，必须搜索装载）──
    const allowSc = {
      id: "allow", marker: ALLOW_MARKER, query: "语音", tool: "voice_auto_read",
      args: { enabled: true }, done: "完成：B1TAIL 允许",
    };
    const denySc = {
      id: "deny", marker: DENY_MARKER, query: "天气位置", tool: "location_set",
      args: { name: "B1TAIL 拒绝位置", latitude: 31.2304, longitude: 121.4737 }, done: "完成：B1TAIL 拒绝",
    };
    scenarios = [allowSc, denySc];
    server = createTailModelServer({ requests, getScenarios: () => scenarios });
    const port = await listen(server);
    writeAi({ baseUrl: `http://127.0.0.1:${port}`, features: { tools: true, images: false }, timeoutMs: 5000, runTimeoutMs: 60000 });
    await wait(250);

    // 4a) 允许一次：voice_auto_read enabled=true → 审批卡（高风险 / 自动朗读 / 2 按钮 / 无 session）→ 允许一次 → autoRead=true。
    const sentA = await send(allowSc.marker);
    const cardA = await waitCard(15000);
    const pendA = await waitFor(() => pending().find((p) => p.tool === "voice_auto_read"), 3000);
    const cardAText = cardA ? String(cardA.text || "") : "";
    mark("b1-tail-model-allow-card",
      !!(sentA && sentA.ok && cardA && /自动朗读/.test(cardAText) && /高风险/.test(cardAText)
        && cardA.buttons === 2 && cardA.hasOnce && cardA.hasDeny && !cardA.hasSession
        && pendA && pendA.risk === "high" && pendA.canSession === false),
      cardA ? `buttons=${cardA.buttons} session=${cardA.hasSession} risk=${pendA ? pendA.risk : "?"} text=${cardAText.replace(/\s+/g, " ").slice(0, 110)}` : "no-card");

    const clickA = await clickApproval("once");
    const replyA = await waitText(allowSc.done, 20000);
    await wait(300);
    const reqsA = requestsFor(allowSc.marker);
    const firstToolsA = reqsA[0] ? toolNames(reqsA[0]) : [];
    const secondToolsA = reqsA[1] ? toolNames(reqsA[1]) : [];
    const searchReqA = reqsA.find((b) => (Array.isArray(b.messages) ? b.messages : [])
      .some((m) => m && m.role === "assistant" && JSON.stringify(m).includes("capability_search")));
    const searchLoadOk = !!(reqsA.length >= 3 && !firstToolsA.includes("voice_auto_read") && secondToolsA.includes("voice_auto_read")
      && searchReqA && JSON.stringify(searchReqA).includes(allowSc.query));
    mark("b1-tail-model-search-load", searchLoadOk,
      `reqs=${reqsA.length} firstTools=${firstToolsA.length} secondHasTool=${secondToolsA.includes("voice_auto_read")} searched=${!!searchReqA}`);

    const voiceDisk = readJson(voice.configFile);
    const allowOk = !!(clickA && replyA && !replyA.includes("未装载")
      && voice.autoRead() === true && !!(voiceDisk && voiceDisk.autoRead === true)
      && pending().length === 0 && rules().length === 0 && newRules().length === 0);
    mark("b1-tail-model-allow-once", allowOk,
      `clicked=${clickA} reply=${!!replyA} autoRead=${voice.autoRead()} disk=${voiceDisk ? voiceDisk.autoRead : "?"} pending=${pending().length} rules=${rules().map((r) => r.tool).join(",") || "none"}`);
    await wait(200);

    // 4b) 拒绝：清空装载 → capability_search → location_set → 审批卡 → 拒绝 → 位置不变、无规则残留。
    bodySurface.reset("b1-tail-pre-deny");
    await wait(80);
    const locBeforeDeny = { ...assistant.brief().location };
    const sentD = await send(denySc.marker);
    const cardD = await waitCard(15000);
    const pendD = await waitFor(() => pending().find((p) => p.tool === "location_set"), 3000);
    const cardDText = cardD ? String(cardD.text || "") : "";
    mark("b1-tail-model-deny-card",
      !!(sentD && sentD.ok && cardD && /设置位置/.test(cardDText) && /高风险/.test(cardDText) && cardDText.includes("B1TAIL 拒绝位置")
        && cardD.buttons === 2 && cardD.hasOnce && cardD.hasDeny && !cardD.hasSession
        && pendD && pendD.risk === "high" && pendD.canSession === false),
      cardD ? `buttons=${cardD.buttons} session=${cardD.hasSession} risk=${pendD ? pendD.risk : "?"} text=${cardDText.replace(/\s+/g, " ").slice(0, 110)}` : "no-card");

    const clickD = await clickApproval("deny");
    const replyD = await waitText(denySc.done, 20000);
    await wait(300);
    const reqsD = requestsFor(denySc.marker);
    const firstToolsD = reqsD[0] ? toolNames(reqsD[0]) : [];
    const secondToolsD = reqsD[1] ? toolNames(reqsD[1]) : [];
    const locAfterDeny = assistant.brief().location;
    const denyOk = !!(clickD && replyD && !replyD.includes("未装载")
      && reqsD.length >= 3 && !firstToolsD.includes("location_set") && secondToolsD.includes("location_set")
      && sameJson(locAfterDeny, locBeforeDeny) && voice.autoRead() === true
      && pending().length === 0 && rules().length === 0 && newRules().length === 0);
    mark("b1-tail-model-deny-no-effect", denyOk,
      `clicked=${clickD} reply=${!!replyD} location=${locBeforeDeny.name}->${locAfterDeny ? locAfterDeny.name : "null"} reqs=${reqsD.length} pending=${pending().length} rules=${rules().map((r) => r.tool).join(",") || "none"}`);
    await wait(200);

    await runDirectChecks({ assistant, packHost, voice, aiHost, agentHost, bodyPercept, mark, wait, waitFor, petReady, repo, path, fs, init, run, errorOf, rejectInfo, seeded });
  } catch (error) {
    mark("b1-tail-exception", false, error && error.stack ? error.stack : String(error));
  } finally {
    // ── 15) 清理：规则/卡片/语音/位置/情境/包（回 capricorn）/AI/能力/插件/stub/临时日志 ──
    const clean = { ok: true, bad: [] };
    const check = (name, cond, detail) => { if (!cond) { clean.ok = false; clean.bad.push(`${name}(${detail || ""})`); } };
    try {
      try { if (pending().length) approvals.cancelAll(); } catch (e) { check("cancel-pending", false, e && e.message); }
      try {
        for (const id of seeded.cards) {
          if (assistant.listCards().some((c) => c.id === id)) { try { assistant.removeCard(id); } catch { /* ignore */ } }
        }
      } catch (e) { check("cards-clean", false, e && e.message); }
      try {
        for (const id of seeded.rules) { if (rulesMgr.list().some((r) => r.id === id)) { try { rulesMgr.remove(id); } catch { /* ignore */ } } }
        try { assistant.userRules = rulesMgr.list(); } catch { /* ignore */ }
      } catch (e) { check("rules-clean", false, e && e.message); }
      try {
        if (voice.autoRead() !== init.autoRead) {
          const rr = voice.setAutoRead(init.autoRead);
          if (rr && rr.ok === false) throw new Error("setAutoRead failed");
        }
      } catch (e) { check("auto-read-restore", false, e && e.message); }
      try { voice.speak = init.speak; voice.setAutoRead = init.setAutoRead; aiHost.status = init.aiStatus; } catch (e) { check("stub-restore", false, e && e.message); }
      try { if (init.location) assistant.setLocation({ ...init.location }); } catch (e) { check("location-restore", false, e && e.message); }
      try {
        await packHost.setManualEnv(init.packManual);
        await packHost.setDisabledEnvs(init.packDisabled.slice());
        packHost.setGateContext(init.gateContext);
        packHost.envRoots = init.envRoots.slice();
        try { packHost.loadEnvs(packHost.bundle.pack.manifest); } catch { /* ignore */ }
      } catch (e) { check("env-restore", false, e && e.message); }
      try {
        const cur = packHost.info();
        if (cur.packId !== init.packId || (cur.skinId || null) !== init.skinId) {
          const sw = await packHost.switchTo({ pack: init.packId, skin: init.skinId });
          if (!sw || sw.ok !== true) throw new Error(`switchTo ${init.packId}: ${sw && sw.error}`);
          await petReady();
          await wait(250);
        }
        if (init.language && packHost.info().language !== init.language) {
          const lr = packHost.setLanguage(init.language);
          if (lr && lr.ok === false) throw new Error(`setLanguage: ${lr.error}`);
        }
        // 恢复门禁前的包状态语义（切包会 pin；初始通常是 auto）。
        try {
          packHost.patchState({ packMode: init.packMode, activePack: init.activePack, skinMode: init.skinMode, activeSkin: init.activeSkin });
        } catch { /* ignore */ }
      } catch (e) { check("pack-restore", false, e && e.message); }
      try {
        if (init.rulesCap === false) {
          await panelJs("window.petAPI.capabilitySetEnabled('assistant.rules', false)");
          await wait(250);
          bodySurface.sync();
        }
      } catch (e) { check("rules-cap-restore", false, e && e.message); }
      try {
        for (const p of (Array.isArray(initialPlugins) ? initialPlugins : [])) {
          if (p.id !== "ai-companion") continue;
          const curP = (pluginManager.list() || []).find((x) => x && x.id === p.id);
          if (curP && (curP.enabled === true) !== (p.enabled === true)) await pluginManager.setEnabled(p.id, p.enabled === true);
        }
      } catch (e) { check("plugin-restore", false, e && e.message); }
      try {
        if (init.rulesFileBefore === null) fs.rmSync(init.rulesFile, { force: true });
        else fs.writeFileSync(init.rulesFile, init.rulesFileBefore, "utf8");
        if (init.voiceFileBefore === null) fs.rmSync(init.voiceFile, { force: true });
        else fs.writeFileSync(init.voiceFile, init.voiceFileBefore, "utf8");
      } catch (e) { check("file-restore", false, e && e.message); }
      try {
        if (logTouched) {
          if (pluginLogBefore === null) fs.rmSync(pluginLogPath, { force: true });
          else fs.writeFileSync(pluginLogPath, pluginLogBefore, "utf8");
        } else if (readText(pluginLogPath) !== pluginLogBefore) {
          if (pluginLogBefore === null) fs.rmSync(pluginLogPath, { force: true });
          else fs.writeFileSync(pluginLogPath, pluginLogBefore, "utf8");
        }
      } catch (e) { check("plugin-log-restore", false, e && e.message); }
      try { if (server) server.close(); } catch { /* ignore */ }
      try { if (typeof restoreAi === "function") restoreAi(); } catch { /* ignore */ }
      try {
        check("pending", pending().length === 0, `${pending().length}`);
        check("rules", newRules().length === 0 && rules().length === 0, rules().map((r) => r.tool).join(",") || "none");
        const leftRule = rulesMgr.list().find((r) => seeded.rules.includes(r.id));
        check("seed-rules", !leftRule && rulesMgr.list().length === init.rules.length, leftRule ? leftRule.id : `${rulesMgr.list().length}/${init.rules.length}`);
        check("rules-sync", sameJson(assistant.userRules, rulesMgr.list()), `${(assistant.userRules || []).length}/${rulesMgr.list().length}`);
        const leftCard = assistant.listCards().find((c) => seeded.cards.includes(c.id) || /^B1TAIL 卡片/.test(String(c.title || "")));
        check("seed-cards", !leftCard, leftCard ? `${leftCard.id}/${leftCard.title}` : "none");
        check("autoRead", voice.autoRead() === init.autoRead, `${voice.autoRead()}`);
        check("voice-speak-stub", voice.speak === init.speak && voice.setAutoRead === init.setAutoRead, "restored");
        check("ai-status-stub", aiHost.status === init.aiStatus, "restored");
        const locNow = assistant.brief().location || null;
        const locSame = !init.location ? locNow === null
          : !!(locNow && locNow.name === init.location.name && locNow.latitude === init.location.latitude && locNow.longitude === init.location.longitude);
        check("location", locSame, locNow ? `${locNow.name}` : "null");
        const pi = packHost.info();
        check("pack", pi.packId === init.packId && (pi.skinId || null) === init.skinId && pi.language === init.language, `${pi.packId}/${pi.skinId || "-"}/${pi.language}`);
        check("pack-state", pi.packMode === init.packMode && pi.activePack === init.activePack && pi.activeSkin === init.activeSkin, `${pi.packMode}/${pi.activePack}/${pi.activeSkin}`);
        check("env", (pi.manualEnv == null ? null : pi.manualEnv) === init.packManual && sameJson(pi.disabledEnvs || [], init.packDisabled), `${pi.manualEnv || "-"}/${(pi.disabledEnvs || []).length}`);
        check("env-roots", sameJson(packHost.envRoots || [], init.envRoots) && packHost.gateContext === init.gateContext, `${(packHost.envRoots || []).length}`);
        check("rules-cap", capRulesOn() === init.rulesCap, `${capRulesOn()}`);
        let aiNow = null;
        try { aiNow = fs.readFileSync(aiFile, "utf8"); } catch { aiNow = null; }
        check("ai", aiNow === originalAi, originalAi === null ? `now=${aiNow === null ? "absent" : "present"}` : "content");
        const curPlugin = (pluginManager.list() || []).find((x) => x && x.id === "ai-companion");
        const initPlugin = (Array.isArray(initialPlugins) ? initialPlugins : []).find((x) => x.id === "ai-companion");
        if (initPlugin) check("plugin", !!curPlugin && (curPlugin.enabled === true) === (initPlugin.enabled === true), `${curPlugin && curPlugin.enabled}`);
        check("rules-file", readText(init.rulesFile) === init.rulesFileBefore, init.rulesFileBefore === null ? "absent" : "content");
        check("voice-file", readText(init.voiceFile) === init.voiceFileBefore, init.voiceFileBefore === null ? "absent" : "content");
      } catch (e) { check("verify", false, e && e.message); }
      mark("b1-tail-cleanup", clean.ok, clean.ok
        ? `pending=0 rules=0 cards=0 autoRead=${init.autoRead} location=${init.location ? "restored" : "null"} pack=${init.packId}/${init.packMode} env=auto/[] ai=${originalAi === null ? "absent" : "restored"} rulesCap=${init.rulesCap ? "on" : "off"} stubs=restored plugin=ai-companion/${(Array.isArray(initialPlugins) ? initialPlugins : []).find((p) => p.id === "ai-companion") ? "restored" : "?"}`
        : clean.bad.join(" "));
    } catch (error) {
      mark("b1-tail-cleanup", false, `cleanup-threw ${error && error.message ? error.message : error}`);
    }
  }
}

/** 独立门禁入口（registry: ["b1-tail", () => require("./b1-tail.js").runB1TailGate()]）。 */
function runB1TailGate() {
  setTimeout(async () => {
    const ctx = gateCtx();
    const { app, fs, path, wait, log, finishGate, chatHost, pluginManager, assistant, panelWin, showPanel, win, voice, aiHost, agentHost, packHost, bodySurface, bodyPercept } = ctx;
    let fails = 0;
    const mark = (name, ok, detail) => {
      if (!ok) fails += 1;
      log(`[gate] B1-TAIL ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    try {
      if (!panelWin || panelWin.isDestroyed()) throw new Error("面板窗口未就绪");
      if (!win || win.isDestroyed()) throw new Error("宠物窗口未就绪");
      if (!chatHost || !chatHost.bot || !assistant || !pluginManager || !packHost || !voice || !aiHost || !agentHost) throw new Error("chatHost.bot / assistant / pluginManager / packHost / voice / aiHost / agentHost 未就绪");
      const initialPlugins = (pluginManager.list() || []).map((p) => ({ id: p.id, enabled: p.enabled === true }));
      if (pluginManager) await pluginManager.setEnabled("ai-companion", true);
      if (typeof showPanel === "function") showPanel();
      await wait(700);
      const panelJs = (js) => panelWin.webContents.executeJavaScript(js, true);
      const waitFor = async (fn, timeout = 10000, step = 150) => {
        const t0 = Date.now();
        while (Date.now() - t0 < timeout) {
          const v = await Promise.resolve().then(fn).catch(() => null);
          if (v) return v;
          await wait(step);
        }
        return null;
      };
      const panelChatText = async () => {
        try { return await panelJs("document.querySelector('#chat-log') ? document.querySelector('#chat-log').innerText : ''"); }
        catch { return ""; }
      };
      const waitText = (needle, timeout = 15000) => waitFor(async () => {
        const t = await panelChatText();
        return t && t.includes(needle) ? t : null;
      }, timeout, 150);
      const ready = await waitFor(async () => panelJs("!!(window.petAPI && window.petAPI.chatSend)"), 9000, 150);
      if (!ready) throw new Error("面板 API 就绪超时");
      const send = async (text) => {
        showPanel();
        await wait(300);
        await panelJs(`(() => {
          var tab = document.querySelector('.tab[data-view="care"]'); if (tab) tab.click();
          var sub = document.querySelector('.subtab[data-sub="chat"]'); if (sub) sub.click();
          return true;
        })()`);
        await wait(250);
        return panelJs(`window.petAPI.chatSend(${JSON.stringify(text)})`);
      };
      const waitCard = () => waitFor(async () => {
        const v = await panelJs(`(() => {
          const c = document.querySelector('#chat-approvals .approval-card');
          if (!c) return null;
          return { text: c.innerText, buttons: c.querySelectorAll('[data-approval]').length,
            hasOnce: !!c.querySelector('[data-approval="once"]'), hasDeny: !!c.querySelector('[data-approval="deny"]'),
            hasSession: !!c.querySelector('[data-approval="session"]') };
        })()`);
        return v && v.buttons >= 2 ? v : null;
      }, 15000, 150);
      const clickApproval = (decision) => panelJs(`(() => {
        const b = document.querySelector('#chat-approvals [data-approval="${decision}"]');
        if (!b) return false; b.click(); return true;
      })()`);
      const petReady = () => waitFor(async () => {
        try { return !!(await win.webContents.executeJavaScript("!!(window.PetRuntime && PetRuntime.P && PetRuntime.P.ready && window.__petDebug)", true)); }
        catch { return false; }
      }, 15000, 150);
      const userData = app.getPath("userData");
      const aiFile = path.join(userData, "agent", "ai.json");
      let originalAi = null;
      try { originalAi = fs.readFileSync(aiFile, "utf8"); } catch { originalAi = null; }
      const writeAi = (patch) => {
        fs.mkdirSync(path.dirname(aiFile), { recursive: true });
        fs.writeFileSync(aiFile, JSON.stringify(Object.assign({
          provider: "ollama", baseUrl: "http://127.0.0.1:9", model: "gate-model", agentEndpoint: "",
          timeoutMs: 5000, runTimeoutMs: 60000,
        }, patch)), "utf8");
      };
      const restoreAi = () => {
        try {
          if (originalAi === null) { fs.rmSync(aiFile, { force: true }); return; }
          fs.mkdirSync(path.dirname(aiFile), { recursive: true });
          fs.writeFileSync(aiFile, originalAi, "utf8");
        } catch { /* ignore */ }
      };
      await runChecks({
        chatHost, pluginManager, assistant, packHost, voice, aiHost, agentHost,
        bodySurface, bodyPercept, win, wait, send, waitCard, clickApproval, waitText, waitFor, panelJs, mark, petReady,
        repo: path.resolve(__dirname, "../../.."),
        userData, path, fs, writeAi, restoreAi, aiFile, originalAi, initialPlugins,
      });
    } catch (error) {
      mark("b1-tail-exception", false, error && error.stack ? error.stack : String(error));
    }
    const pass = fails === 0;
    log(`[gate] B1-TAIL-GATE ${pass ? "PASS" : "FAIL"} fails=${fails}`);
    finishGate(pass ? 0 : 1);
  }, 4000);
}

module.exports = { runB1TailGate };
