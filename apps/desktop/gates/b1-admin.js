// gates/b1-admin.js — B1「管理面 + 可观测性」第二波门禁（真 Electron / 真 chatHost.bot / 真 Body surface / 真 pi-agent 假 SSE）。
// 覆盖：76 名义 / 74 body 契约（B1 第二波 48→62 / 46→60，B1 第三波后 62→76 / 60→74，all-only 17→31）+ 6 高风险（high/ask/canSession:false）+ 1 中风险
// （routine_cancel medium/ask，可本会话允许）+ 7 低风险（low/allow）→ capability_search 命中 6 个新能力（例程管理 / 技能模板 /
// 插件管理 / 工作日志 / 运行回执 / 自动化触发器）→ 真实模型路径（搜索 → routine_update 审批「允许一次」→ 例程改名/启用、
// 无会话规则；skill_remove 审批「拒绝」→ 技能仍在、无会话规则）→ 14 个新工具直接执行（例程 list/update/run/cancel、技能
// list/update/use/remove、插件 list/logs/真实启停（weather-fx 停用再启用）、worklog/run/automation 只读）→ try/finally 清理。
// 不安装任何插件（只用内置插件）；不访问真实网络（假 SSE 只监听 127.0.0.1）。
"use strict";
"use strict";
const { gateCtx } = require("./context.js");
const { listToolContracts, toolContract, canSession } = require("../runtime/src/bot/tool-contracts.js");
const { TOOL_FAMILIES } = require("../runtime/src/companion/policy.js");
const {
  NEW_HIGH, NEW_LOW, NEW_TOOLS, META_TOOLS, FAMILY_COUNTS, ALL_ONLY, SEARCH_CASES,
  ROUTINE_VIEW_KEYS, JOB_VIEW_KEYS, SKILL_VIEW_KEYS, PLUGIN_VIEW_KEYS, WORKLOG_KEYS, RUN_KEYS, EVENT_ROUTINE_KEYS,
  JOB_ACTIVE, JOB_TERMINAL, ALLOW_MARKER, DENY_MARKER, SLOW_MARKER,
  listen, toolNames, lastUserText, keysExactly, keysWithin, createFakeModelServer,
} = require("./b1-admin-kit.js");

async function runChecks(d) {
  const {
    chatHost, pluginManager, assistant, bodySurface, bodyPercept, win,
    wait, send, waitCard, clickApproval, waitText, waitFor, panelJs, mark,
    userData, path, fs, writeAi, restoreAi, aiFile, originalAi, initialPlugins,
  } = d;
  const bot = chatHost.bot;
  const routines = bot.routines;
  const skills = bot.skills;
  const runJournal = bot.runJournal;
  const approvals = bot.approvals;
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
  const rejectInfo = async (fn) => {
    try { await fn(); return { code: null, message: "" }; }
    catch (e) { return { code: e && e.code ? String(e.code) : "", message: e && e.message ? String(e.message) : String(e) }; }
  };
  const requestsFor = (marker) => requests.filter((b) => lastUserText(Array.isArray(b.messages) ? b.messages : []).includes(marker));
  const jobById = (id) => (routines.listJobs() || []).find((j) => j && j.id === id) || null;
  const routineById = (id) => (routines.listRoutines() || []).find((r) => r && r.id === id) || null;
  const skillById = (id) => (skills.list() || []).find((s) => s && s.id === id) || null;
  const waitJob = (id, timeout = 12000) => waitFor(() => {
    const j = jobById(id);
    return j && JOB_TERMINAL.has(j.status) ? j : null;
  }, timeout, 120);
  const pluginEnabled = (id) => {
    const p = (pluginManager.list() || []).find((x) => x && x.id === id);
    return !!(p && p.enabled === true);
  };
  const pluginRow = (id) => (pluginManager.list() || []).find((x) => x && x.id === id) || null;
  const logDir = typeof pluginManager.logDir === "string" && pluginManager.logDir
    ? pluginManager.logDir : path.join(userData, "plugin-logs");
  const aiLogPath = path.join(logDir, "ai-companion.log");
  let aiLogBefore = null;
  try { aiLogBefore = fs.existsSync(aiLogPath) ? fs.readFileSync(aiLogPath, "utf8") : null; } catch { aiLogBefore = null; }
  let logTouched = false;

  const initialPluginState = {};
  for (const p of (Array.isArray(initialPlugins) ? initialPlugins : [])) initialPluginState[p.id] = p.enabled === true;

  let seedRoutineId = null;
  let seedEventRoutineId = null;
  let slowRoutineId = null;
  let seedSkillId = null;
  let seedSkill2Id = null;
  let allowSc = null;
  let denySc = null;
  let scenarios = [];
  const extraRoutineIds = [];

  try {
    if (!bodySurface || !bodyPercept) throw new Error("body 模块未注入 gateCtx");
    if (!routines || !skills || !runJournal || !approvals) throw new Error("chatHost.bot 缺 routines / skills / runJournal / approvals");

    // ── 1) 契约 / 覆盖：76 名义、74 body、all-only 31、14 新工具各恰好一次、families 14/4/7/18、bot.listTools 76、defs 60 含 14 ──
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
      if (t.family && Object.prototype.hasOwnProperty.call(familyActual, t.family)) familyActual[t.family] += 1;
      else allOnlyDeclared += 1;
    }
    const familyPolicy = Object.fromEntries(Object.keys(FAMILY_COUNTS).map((f) => [f, (TOOL_FAMILIES[f] || []).length]));
    const allOnlyNames = bodyNames.filter((n) => !Object.keys(FAMILY_COUNTS).some((f) => (TOOL_FAMILIES[f] || []).includes(n)));
    const allOnlySorted = allOnlyNames.slice().sort();
    const allOnlyExpected = ALL_ONLY.slice().sort();
    const allOnlyRosterOk = allOnlySorted.length === allOnlyExpected.length
      && allOnlySorted.every((n, i) => n === allOnlyExpected[i]);
    const botDefs = bot.defs;
    const defNames = botDefs.map((x) => x && x.name);
    const defNewOk = NEW_TOOLS.every((n) => defNames.includes(n));
    const contractOk = contracts.length === 76 && new Set(names).size === 76
      && bodyNames.length === 74 && declaredNames.length === 74 && declaredCount === declaredNames.length
      && caps.length === 58
      && bodyNames.every((n) => byTool.has(n)) && newCounts.every(([, c]) => c === 1)
      && Object.keys(FAMILY_COUNTS).every((f) => familyActual[f] === FAMILY_COUNTS[f] && familyPolicy[f] === FAMILY_COUNTS[f])
      && allOnlyNames.length === 31 && allOnlyDeclared === 31 && allOnlyRosterOk
      && allOnlyNames.every((n) => byTool.get(n) && byTool.get(n).family == null)
      && META_TOOLS.every((m) => names.includes(m) && !byTool.has(m))
      && chatHost.bot.listTools().length === 76
      && botDefs.length === 60 && defNewOk
      && NEW_TOOLS.every((n) => !!defOf(n));
    mark("b1-admin-contract-62-60", contractOk,
      `contracts=${contracts.length} body=${bodyNames.length} declared=${declaredNames.length}/${declaredCount} caps=${caps.length} new=${newCounts.map(([n, c]) => `${n}:${c}`).join(",")} families=${JSON.stringify(familyActual)} policy=${JSON.stringify(familyPolicy)} allOnly=${allOnlyNames.length}/${ALL_ONLY.length} roster=${allOnlyRosterOk ? "ok" : `bad:${allOnlySorted.filter((n) => !ALL_ONLY.includes(n)).join(",") || "-"}/${ALL_ONLY.filter((n) => !allOnlyNames.includes(n)).join(",") || "-"}`} listTools=${chatHost.bot.listTools().length} defs=${botDefs.length} defNew=${defNewOk}`);

    // ── 2) 风险策略：6 高风险 high/ask/canSession:false（无 scopeOf）；routine_cancel medium/ask/canSession:true；7 低风险 low/allow ──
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
    const med = toolContract("routine_cancel");
    const medDesc = bot.describe("routine_cancel", {});
    const medOk = !!(med && med.risk === "medium" && med.policy === "ask" && canSession(med) === true
      && medDesc && medDesc.risk === "medium" && medDesc.canSession === true
      && /中风险/.test(String(med.description || "")) && /确认/.test(String(med.description || "")));
    const lowInfo = NEW_LOW.map((n) => {
      const c = toolContract(n);
      return { name: n, ok: !!(c && c.risk === "low" && c.policy === "allow" && c.description && /低风险/.test(String(c.description))) };
    });
    mark("b1-admin-risk-policy", highInfo.every((x) => x.ok) && medOk && lowInfo.every((x) => x.ok),
      `high=${highInfo.filter((x) => x.ok).length}/${NEW_HIGH.length} medium=${medOk ? 1 : 0}/1 low=${lowInfo.filter((x) => x.ok).length}/${NEW_LOW.length} bad=${[...highInfo, ...lowInfo].filter((x) => !x.ok).map((x) => x.name).join(",") || (medOk ? "-" : "routine_cancel")}`);

    // ── 3) capability_search：6 个新能力命中 + 对应 tools 含新工具 + 可装载 ──
    const searchFails = [];
    const searchDetails = [];
    for (const sc of SEARCH_CASES) {
      bodySurface.reset("b1-admin-search-case");
      const res = bodySurface.search({ query: sc.query, limit: 5 });
      const hit = (res.hits || []).find((h) => h.id === sc.cap) || null;
      const hitTools = (hit && Array.isArray(hit.tools)) ? hit.tools : [];
      const loadedTools = Array.isArray(res.loadedTools) ? res.loadedTools : [];
      const loaded = Array.isArray(res.loaded) ? res.loaded : [];
      const ok = !!(res.ok && hit && sc.tools.every((t) => hitTools.includes(t))
        && loaded.includes(sc.cap) && sc.tools.every((t) => loadedTools.includes(t)));
      if (!ok) searchFails.push(`${sc.query}→${sc.cap} hit=${hit ? hitTools.join("+") : "missing"} loaded=${loaded.join(",")} loadedTools=${loadedTools.join(",")}`);
      searchDetails.push(`${sc.cap}:${hit ? hitTools.length : 0}${loaded.includes(sc.cap) ? "" : "(not-loaded)"}`);
    }
    mark("b1-admin-search-hits", searchFails.length === 0,
      searchFails.length ? searchFails.slice(0, 3).join(" | ") : searchDetails.join(" "));
    // 真实模型路径前清掉直接 search 的装载状态，让模型必须自己 capability_search → 装载 → 调用。
    bodySurface.reset("b1-admin-pre-model");
    await wait(80);

    // ── 4) 种子：例程（manual 关闭 + 天气事件触发器关闭）、技能（含一个备选用于重名校验） ──
    const seedR = routines.add({ name: "B1管理种子", prompt: "B1 管理门禁用例程：只回一句完成。", trigger: { kind: "manual" }, enabled: false });
    if (!seedR || !seedR.ok) throw new Error(`种子例程未创建：${seedR && seedR.error}`);
    seedRoutineId = seedR.routine.id;
    const evR = routines.add({
      name: "B1 管理事件种子", prompt: "B1ADMIN-EVENT 事件例程：只回一句完成。",
      trigger: { kind: "weather", weather: "rain", cooldownSec: 30 }, enabled: false,
    });
    if (!evR || !evR.ok) throw new Error(`事件例程未创建：${evR && evR.error}`);
    seedEventRoutineId = evR.routine.id;
    const seedS = skills.add({ name: "B1管理技能", instructions: "B1 管理门禁技能：用一句话完成。", tools: ["todo_list"] });
    if (!seedS || !seedS.ok) throw new Error(`种子技能未创建：${seedS && seedS.error}`);
    seedSkillId = seedS.skill.id;
    const seedS2 = skills.add({ name: "B1 备选技能", instructions: "B1 备选技能说明。", tools: [] });
    if (!seedS2 || !seedS2.ok) throw new Error(`备选技能未创建：${seedS2 && seedS2.error}`);
    seedSkill2Id = seedS2.skill.id;

    // ── 5) 真实模型路径 + 审批（假 SSE；chat 路由起步 → 首轮只有 CORE，必须搜索装载）──
    allowSc = {
      id: "allow", marker: ALLOW_MARKER, query: "例程管理", tool: "routine_update",
      args: { id: seedRoutineId, name: "B1管理种子已改", enabled: true },
      done: "完成：B1管理允许",
    };
    denySc = {
      id: "deny", marker: DENY_MARKER, query: "技能模板", tool: "skill_remove",
      args: { id: seedSkillId },
      done: "完成：B1管理拒绝",
    };
    scenarios = [allowSc, denySc];
    server = createFakeModelServer({ requests, getScenarios: () => scenarios });
    const port2 = await listen(server);
    writeAi({ baseUrl: `http://127.0.0.1:${port2}`, features: { tools: true, images: false }, timeoutMs: 5000, runTimeoutMs: 60000 });
    await wait(250);

    // 5a) 允许一次：模型 capability_search → routine_update（改名 + 启用）→ 审批卡（高风险 / 修改例程 / 2 按钮）→ 允许一次。
    const sentA = await send(allowSc.marker);
    const cardA = await waitCard(15000);
    const pendA = await waitFor(() => pending().find((p) => p.tool === "routine_update"), 3000);
    const cardAText = cardA ? String(cardA.text || "") : "";
    mark("b1-admin-model-allow-card",
      !!(sentA && sentA.ok && cardA && /修改例程/.test(cardAText) && /高风险/.test(cardAText)
        && cardAText.includes("名称→B1管理种子已改") && /启用/.test(cardAText)
        && cardA.buttons === 2 && cardA.hasOnce && cardA.hasDeny && !cardA.hasSession
        && pendA && pendA.risk === "high" && pendA.canSession === false),
      cardA ? `buttons=${cardA.buttons} session=${cardA.hasSession} risk=${pendA ? pendA.risk : "?"} text=${cardAText.replace(/\s+/g, " ").slice(0, 120)}` : "no-card");

    const clickA = await clickApproval("once");
    const replyA = await waitText(allowSc.done, 20000);
    await wait(300);
    const reqsA = requestsFor(allowSc.marker);
    const firstToolsA = reqsA[0] ? toolNames(reqsA[0]) : [];
    const secondToolsA = reqsA[1] ? toolNames(reqsA[1]) : [];
    const searchReqA = reqsA.find((b) => (Array.isArray(b.messages) ? b.messages : [])
      .some((m) => m && m.role === "assistant" && JSON.stringify(m).includes("capability_search")));
    const searchLoadOk = !!(reqsA.length >= 3 && !firstToolsA.includes("routine_update") && secondToolsA.includes("routine_update")
      && searchReqA && JSON.stringify(searchReqA).includes(allowSc.query));
    mark("b1-admin-model-search-load", searchLoadOk,
      `reqs=${reqsA.length} firstTools=${firstToolsA.join(",")} secondHasTool=${secondToolsA.includes("routine_update")} searched=${!!searchReqA}`);

    const routineAfterAllow = routineById(seedRoutineId);
    const allowOk = !!(clickA && replyA && !replyA.includes("未装载")
      && routineAfterAllow && routineAfterAllow.name === "B1管理种子已改" && routineAfterAllow.enabled === true
      && pending().length === 0 && rules().length === 0 && newRules().length === 0);
    mark("b1-admin-model-allow-once", allowOk,
      `clicked=${clickA} reply=${!!replyA} routine=${routineAfterAllow ? `${routineAfterAllow.name}/enabled=${routineAfterAllow.enabled}` : "missing"} pending=${pending().length} rules=${rules().map((r) => r.tool).join(",") || "none"}`);
    await wait(200);

    // 5b) 拒绝：清空装载 → 模型 capability_search → skill_remove → 审批卡 → 拒绝 → 技能仍在、无规则残留。
    bodySurface.reset("b1-admin-pre-deny");
    await wait(80);
    const sentD = await send(denySc.marker);
    const cardD = await waitCard(15000);
    const pendD = await waitFor(() => pending().find((p) => p.tool === "skill_remove"), 3000);
    const cardDText = cardD ? String(cardD.text || "") : "";
    mark("b1-admin-model-deny-card",
      !!(sentD && sentD.ok && cardD && /删除技能模板/.test(cardDText) && /高风险/.test(cardDText)
        && cardDText.includes(seedSkillId)
        && cardD.buttons === 2 && cardD.hasOnce && cardD.hasDeny && !cardD.hasSession
        && pendD && pendD.risk === "high" && pendD.canSession === false),
      cardD ? `buttons=${cardD.buttons} session=${cardD.hasSession} risk=${pendD ? pendD.risk : "?"} text=${cardDText.replace(/\s+/g, " ").slice(0, 110)}` : "no-card");

    const clickD = await clickApproval("deny");
    const replyD = await waitText(denySc.done, 20000);
    await wait(300);
    const reqsD = requestsFor(denySc.marker);
    const firstToolsD = reqsD[0] ? toolNames(reqsD[0]) : [];
    const secondToolsD = reqsD[1] ? toolNames(reqsD[1]) : [];
    const skillAfterDeny = skillById(seedSkillId);
    const denyOk = !!(clickD && replyD && !replyD.includes("未装载")
      && reqsD.length >= 3 && !firstToolsD.includes("skill_remove") && secondToolsD.includes("skill_remove")
      && skillAfterDeny && skillAfterDeny.name === "B1管理技能"
      && pending().length === 0 && rules().length === 0
      && rules().every((r) => !NEW_TOOLS.includes(r.tool)));
    mark("b1-admin-model-deny-no-effect", denyOk,
      `clicked=${clickD} reply=${!!replyD} skillStill=${!!skillAfterDeny} reqs=${reqsD.length} firstHasTool=${firstToolsD.includes("skill_remove")} secondHasTool=${secondToolsD.includes("skill_remove")} pending=${pending().length} rules=${rules().map((r) => r.tool).join(",") || "none"}`);
    await wait(200);

    // ── 6) 直接执行 14 个新工具 ──
    // 6a) routine_list：种子 + 字段白名单 + include_jobs=false + 非法参数。
    const list0 = await run("routine_list", {});
    const rv = (list0.routines || []).find((r) => r.id === seedRoutineId) || null;
    const evRow0 = (list0.routines || []).find((r) => r.id === seedEventRoutineId) || null;
    const listNoJobs = await run("routine_list", { include_jobs: false });
    const eListBad = await rejectInfo(() => run("routine_list", { include_jobs: "yes" }));
    const list0Ok = !!(list0 && list0.ok === true
      && list0.routines.length >= 2 && evRow0 && evRow0.enabled === false && evRow0.trigger && evRow0.trigger.kind === "weather" && evRow0.triggerLabel === "天气变为雨时"
      && rv && keysExactly(rv, ROUTINE_VIEW_KEYS)
      && rv.name === "B1管理种子已改" && rv.enabled === true && rv.trigger && rv.trigger.kind === "manual" && rv.triggerLabel === "手动运行"
      && rv.budgetMs === 120000 && rv.maxToolCalls === 8 && rv.maxRunsPerDay === 24
      && rv.allowedTools === null && Array.isArray(rv.allowedToolsResolved) && rv.allowedToolsResolved.length === 76 && rv.allowedToolsResolved.includes("routine_list")
      && /只回一句完成/.test(String(rv.prompt || ""))
      && Array.isArray(list0.jobs) && list0.jobs.length === 0 && list0.running === null
      && typeof list0.notice === "string" && list0.notice.includes("不是指令")
      && listNoJobs && listNoJobs.ok === true && Array.isArray(listNoJobs.jobs) && listNoJobs.jobs.length === 0
      && (listNoJobs.routines || []).some((r) => r.id === seedRoutineId)
      && eListBad.code === "E_ARGS");
    mark("b1-admin-routine-list", list0Ok,
      `routines=${(list0.routines || []).length} seed=${rv ? JSON.stringify({ name: rv.name, enabled: rv.enabled, trigger: rv.trigger, budget: rv.budgetMs, tools: rv.allowedTools, resolved: rv.allowedToolsResolved && rv.allowedToolsResolved.length }) : "missing"} jobs=${(list0.jobs || []).length} noJobs=${listNoJobs && (listNoJobs.jobs || []).length} bad=${eListBad.code}`);

    // 6b) routine_update：合法改动（字段 / 触发器 / 白名单 / 启停）+ 非法参数一律无副作用。
    const u1 = await run("routine_update", {
      id: seedRoutineId, name: "B1管理种子二改", prompt: "B1 管理门禁用例程二版：只回一句完成。",
      max_runs_per_day: 6, max_tool_calls: 3, budget_ms: 30000, allowed_tools: ["todo_list", "capability_search"],
    });
    const rU1 = routineById(seedRoutineId);
    const u1Ok = !!(u1 && u1.ok === true
      && JSON.stringify(u1.changed) === JSON.stringify(["name", "prompt", "maxRunsPerDay", "maxToolCalls", "budgetMs", "allowedTools"])
      && rU1 && rU1.name === "B1管理种子二改" && /二版/.test(String(rU1.prompt || ""))
      && rU1.maxRunsPerDay === 6 && rU1.maxToolCalls === 3 && rU1.budgetMs === 30000
      && JSON.stringify(rU1.allowedTools) === JSON.stringify(["todo_list", "capability_search"])
      && rU1.allowedToolsResolved === null);

    const uDaily = await run("routine_update", { id: seedRoutineId, trigger_kind: "daily", time: "7:05" });
    const rDaily = routineById(seedRoutineId);
    const dailyOk = !!(uDaily && uDaily.ok === true && JSON.stringify(uDaily.changed) === JSON.stringify(["trigger"])
      && rDaily && rDaily.trigger && rDaily.trigger.kind === "daily" && rDaily.trigger.time === "07:05"
      && rDaily.triggerLabel === "每天 07:05" && Number(rDaily.nextDueAt) > Date.now());

    const uInt = await run("routine_update", { id: seedRoutineId, trigger_kind: "interval", every_min: 15 });
    const rInt = routineById(seedRoutineId);
    const intOk = !!(uInt && uInt.ok === true && JSON.stringify(uInt.changed) === JSON.stringify(["trigger"])
      && rInt && rInt.trigger && rInt.trigger.kind === "interval" && rInt.trigger.everyMin === 15
      && rInt.triggerLabel === "每 15 分钟" && Number(rInt.nextDueAt) > Date.now() + 10 * 60000);

    const uManual = await run("routine_update", { id: seedRoutineId, trigger_kind: "manual" });
    const rManual = routineById(seedRoutineId);
    const manualOk = !!(uManual && uManual.ok === true && JSON.stringify(uManual.changed) === JSON.stringify(["trigger"])
      && rManual && rManual.trigger && rManual.trigger.kind === "manual" && rManual.triggerLabel === "手动运行" && Number(rManual.nextDueAt) === 0);

    const uReset = await run("routine_update", { id: seedRoutineId, reset_allowed_tools: true });
    const rReset = routineById(seedRoutineId);
    const resetOk = !!(uReset && uReset.ok === true && JSON.stringify(uReset.changed) === JSON.stringify(["allowedTools"])
      && rReset && rReset.allowedTools === null && Array.isArray(rReset.allowedToolsResolved)
      && rReset.allowedToolsResolved.length === 76 && rReset.allowedToolsResolved.includes("routine_list"));

    const uOff = await run("routine_update", { id: seedRoutineId, enabled: false });
    const rOff = routineById(seedRoutineId);
    const uOn = await run("routine_update", { id: seedRoutineId, enabled: true });
    const rOn = routineById(seedRoutineId);
    const enabledOk = !!(uOff && uOff.ok === true && JSON.stringify(uOff.changed) === JSON.stringify(["enabled"]) && rOff && rOff.enabled === false
      && uOn && uOn.ok === true && JSON.stringify(uOn.changed) === JSON.stringify(["enabled"]) && rOn && rOn.enabled === true);

    const beforeInvalid = JSON.stringify(routines.listRoutines());
    const inv = {};
    inv.empty = await rejectInfo(() => run("routine_update", { id: seedRoutineId }));
    inv.unknownId = await rejectInfo(() => run("routine_update", { id: "__b1_admin_no_such_routine__", name: "x" }));
    inv.timeNoKind = await rejectInfo(() => run("routine_update", { id: seedRoutineId, time: "08:00" }));
    inv.everyNoKind = await rejectInfo(() => run("routine_update", { id: seedRoutineId, every_min: 10 }));
    inv.badTime = await rejectInfo(() => run("routine_update", { id: seedRoutineId, trigger_kind: "daily", time: "25:99" }));
    inv.badEveryLow = await rejectInfo(() => run("routine_update", { id: seedRoutineId, trigger_kind: "interval", every_min: 4 }));
    inv.badEveryHigh = await rejectInfo(() => run("routine_update", { id: seedRoutineId, trigger_kind: "interval", every_min: 1441 }));
    inv.manualWithTime = await rejectInfo(() => run("routine_update", { id: seedRoutineId, trigger_kind: "manual", time: "08:00" }));
    inv.badTool = await rejectInfo(() => run("routine_update", { id: seedRoutineId, allowed_tools: ["__b1_admin_not_a_tool__"] }));
    inv.bothTools = await rejectInfo(() => run("routine_update", { id: seedRoutineId, allowed_tools: ["todo_list"], reset_allowed_tools: true }));
    inv.badBudget = await rejectInfo(() => run("routine_update", { id: seedRoutineId, budget_ms: 999 }));
    inv.badMaxCalls = await rejectInfo(() => run("routine_update", { id: seedRoutineId, max_tool_calls: 0 }));
    inv.badRuns = await rejectInfo(() => run("routine_update", { id: seedRoutineId, max_runs_per_day: 97 }));
    inv.unknownKey = await rejectInfo(() => run("routine_update", { id: seedRoutineId, bogus: 1 }));
    inv.emptyName = await rejectInfo(() => run("routine_update", { id: seedRoutineId, name: "  " }));
    inv.emptyPrompt = await rejectInfo(() => run("routine_update", { id: seedRoutineId, prompt: "   " }));
    inv.dupName = await rejectInfo(() => run("routine_update", { id: seedRoutineId, name: "B1 管理事件种子" }));
    inv.badEnabled = await rejectInfo(() => run("routine_update", { id: seedRoutineId, enabled: "yes" }));
    const afterInvalid = JSON.stringify(routines.listRoutines());
    const noSideUpdate = beforeInvalid === afterInvalid;
    const updateExpect = {
      empty: "E_ARGS", unknownId: "E_ROUTINE_NOT_FOUND", timeNoKind: "E_ARGS", everyNoKind: "E_ARGS",
      badTime: "E_ARGS", badEveryLow: "E_ARGS", badEveryHigh: "E_ARGS", manualWithTime: "E_ARGS",
      badTool: "E_ARGS", bothTools: "E_ARGS", badBudget: "E_ARGS", badMaxCalls: "E_ARGS", badRuns: "E_ARGS",
      unknownKey: "E_ARGS", emptyName: "E_ARGS", emptyPrompt: "E_ARGS", dupName: "E_ROUTINE_UPDATE", badEnabled: "E_ARGS",
    };
    const badInv = Object.entries(updateExpect).filter(([k, want]) => inv[k].code !== want).map(([k, want]) => `${k}:${inv[k].code || "none"}!=${want}`);
    const invalidOk = badInv.length === 0;
    mark("b1-admin-routine-update", !!(u1Ok && dailyOk && intOk && manualOk && resetOk && enabledOk && invalidOk && noSideUpdate),
      `fields=${u1Ok} daily=${dailyOk} interval=${intOk} manual=${manualOk} reset=${resetOk} enabled=${enabledOk} invalid=${invalidOk} noSideEffect=${noSideUpdate} bad=${badInv.join(",") || "-"}`);

    // 6c) routine_run / routine_cancel：种子例程真跑一次；慢例程排队→取消 queued、运行中→中止；错误场景。
    const run1 = await run("routine_run", { id: seedRoutineId });
    const job1Id = run1 && run1.job && run1.job.id;
    const job1InList = job1Id ? jobById(job1Id) : null;
    const run1Ok = !!(run1 && run1.ok === true && job1Id
      && run1.job.routineId === seedRoutineId && run1.job.routineName === "B1管理种子二改"
      && run1.job.source === "manual" && run1.queued === true
      && ["queued", "running", "waiting_approval", "done", "failed"].includes(run1.job.status)
      && job1InList && typeof run1.notice === "string");
    const job1Done = await waitJob(job1Id, 12000);
    const listAfterRun = await run("routine_list", {});
    const job1View = (listAfterRun.jobs || []).find((j) => j.id === job1Id) || null;
    const jobViewOk = !!(job1View && keysExactly(job1View, JOB_VIEW_KEYS)
      && !("prompt" in job1View) && !("text" in job1View) && !("usage" in job1View)
      && job1View.routineId === seedRoutineId && job1Done && job1View.status === job1Done.status
      && (listAfterRun.jobs || []).length >= 1);

    const slowR = routines.add({ name: "B1 慢例程", prompt: `${SLOW_MARKER} 请慢一点完成。`, trigger: { kind: "manual" }, enabled: false });
    if (!slowR || !slowR.ok) throw new Error(`慢例程未创建：${slowR && slowR.error}`);
    slowRoutineId = slowR.routine.id;
    const slowJobA = await run("routine_run", { id: slowRoutineId });
    const slowJobB = await run("routine_run", { id: slowRoutineId });
    const jobAId = slowJobA && slowJobA.job && slowJobA.job.id;
    const jobBId = slowJobB && slowJobB.job && slowJobB.job.id;
    const jobAAtOnce = jobById(jobAId);
    const jobBAtOnce = jobById(jobBId);
    const queueOk = !!(slowJobA && slowJobA.ok === true && slowJobB && slowJobB.ok === true && jobAId && jobBId && jobAId !== jobBId
      && jobAAtOnce && JOB_ACTIVE.has(jobAAtOnce.status) && jobBAtOnce && jobBAtOnce.status === "queued" && slowJobB.queued === true);
    const cancelB = await run("routine_cancel", { job_id: jobBId });
    const jobBAfter = jobById(jobBId);
    const cancelBOk = !!(cancelB && cancelB.ok === true && cancelB.cancelled === true && cancelB.jobId === jobBId && jobBAfter && jobBAfter.status === "cancelled");
    const cancelA = await run("routine_cancel", { job_id: jobAId });
    const jobAAfter = await waitJob(jobAId, 9000);
    const cancelAOk = !!(cancelA && cancelA.ok === true && cancelA.cancelled === true && cancelA.jobId === jobAId && jobAAfter && jobAAfter.status === "cancelled");
    const eCancelAgain = await rejectInfo(() => run("routine_cancel", { job_id: jobBId }));
    const eCancelMissing = await rejectInfo(() => run("routine_cancel", { job_id: "__b1_admin_no_such_job__" }));
    const eCancelEmpty = await rejectInfo(() => run("routine_cancel", {}));
    const eRunMissing = await rejectInfo(() => run("routine_run", { id: "__b1_admin_no_such_routine__" }));
    const eRunEmpty = await rejectInfo(() => run("routine_run", {}));
    mark("b1-admin-routine-run-cancel", !!(run1Ok && job1Done && jobViewOk && queueOk && cancelBOk && cancelAOk
      && eCancelAgain.code === "E_ROUTINE_JOB" && eCancelMissing.code === "E_ROUTINE_JOB" && eCancelEmpty.code === "E_ARGS"
      && eRunMissing.code === "E_ROUTINE_NOT_FOUND" && eRunEmpty.code === "E_ARGS"),
      `runJob=${job1Id || "?"} job=${job1Done ? job1Done.status : "missing"} listShape=${jobViewOk} queuedB=${jobBAtOnce && jobBAtOnce.status} cancelB=${cancelBOk ? "ok" : (cancelB && cancelB.ok)} cancelA=${cancelAOk ? (jobAAfter && jobAAfter.status) : "bad"} again=${eCancelAgain.code} missing=${eCancelMissing.code} runMissing=${eRunMissing.code}`);

    // 6d) 技能：list / update / use / remove + 非法参数无副作用。
    const sl0 = await run("skill_list", {});
    const s0 = (sl0.skills || []).find((s) => s.id === seedSkillId) || null;
    const skillListOk = !!(sl0 && sl0.ok === true && s0 && keysExactly(s0, SKILL_VIEW_KEYS)
      && s0.name === "B1管理技能" && JSON.stringify(s0.tools) === JSON.stringify(["todo_list"])
      && typeof sl0.notice === "string" && (sl0.skills || []).some((s) => s.id === seedSkill2Id));

    const su = await run("skill_update", {
      id: seedSkillId, name: "B1管理技能改", instructions: "B1ADMIN-SKILL 用一句话完成。",
      tools: ["todo_list", "todo_list", "not a tool", "capability_search"],
    });
    const sU = skillById(seedSkillId);
    const skillUpdateOk = !!(su && su.ok === true && sU
      && sU.name === "B1管理技能改" && sU.instructions === "B1ADMIN-SKILL 用一句话完成。"
      && JSON.stringify(sU.tools) === JSON.stringify(["todo_list", "capability_search"])
      && su.skill && su.skill.name === "B1管理技能改");

    const beforeSInv = JSON.stringify(skills.list());
    const sInv = {};
    sInv.empty = await rejectInfo(() => run("skill_update", { id: seedSkillId }));
    sInv.unknownKey = await rejectInfo(() => run("skill_update", { id: seedSkillId, bogus: 1 }));
    sInv.unknownId = await rejectInfo(() => run("skill_update", { id: "__b1_admin_no_such_skill__", name: "x" }));
    sInv.emptyInstr = await rejectInfo(() => run("skill_update", { id: seedSkillId, instructions: "   " }));
    sInv.emptyName = await rejectInfo(() => run("skill_update", { id: seedSkillId, name: "   " }));
    sInv.dupName = await rejectInfo(() => run("skill_update", { id: seedSkillId, name: "B1 备选技能" }));
    const afterSInv = JSON.stringify(skills.list());
    const noSideSkill = beforeSInv === afterSInv;
    const skillExpect = {
      empty: "E_ARGS", unknownKey: "E_ARGS", unknownId: "E_SKILL_NOT_FOUND",
      emptyInstr: "E_SKILL_UPDATE", emptyName: "E_SKILL_UPDATE", dupName: "E_SKILL_UPDATE",
    };
    const badSInv = Object.entries(skillExpect).filter(([k, want]) => sInv[k].code !== want).map(([k, want]) => `${k}:${sInv[k].code || "none"}!=${want}`);
    const skillInvalidOk = badSInv.length === 0;

    const use = await run("skill_use", { id: seedSkillId });
    const useJobId = use && use.job && use.job.id;
    const useJob = useJobId ? await waitJob(useJobId, 12000) : null;
    const sUsed = skillById(seedSkillId);
    const skillUseOk = !!(use && use.ok === true && useJobId && use.job.source === "skill"
      && use.skill && use.skill.id === seedSkillId && useJob && useJob.status === "done"
      && useJob.source === "skill" && useJob.originKey === `skill:${seedSkillId}`
      && JSON.stringify(useJob.allowedTools) === JSON.stringify(["todo_list", "capability_search"])
      && sUsed && sUsed.lastJobId === useJobId && sUsed.lastRunAt > 0);

    const rm = await run("skill_remove", { id: seedSkillId });
    const listAfterRm = await run("skill_list", {});
    const eRemoveAgain = await rejectInfo(() => run("skill_remove", { id: seedSkillId }));
    const eRemoveEmpty = await rejectInfo(() => run("skill_remove", {}));
    const skillRemoveOk = !!(rm && rm.ok === true && rm.id === seedSkillId && rm.removed === true
      && !(listAfterRm.skills || []).some((s) => s.id === seedSkillId)
      && (listAfterRm.skills || []).some((s) => s.id === seedSkill2Id)
      && eRemoveAgain.code === "E_SKILL_NOT_FOUND" && eRemoveEmpty.code === "E_ARGS");
    mark("b1-admin-skill-tools", !!(skillListOk && skillUpdateOk && skillInvalidOk && noSideSkill && skillUseOk && skillRemoveOk),
      `list=${skillListOk} update=${skillUpdateOk} invalid=${skillInvalidOk} noSideEffect=${noSideSkill} use=${skillUseOk ? (useJob && useJob.status) : "bad"} remove=${skillRemoveOk} bad=${badSInv.join(",") || "-"}`);

    // 6e) 插件只读：plugin_list 白名单 shape（无 settings values / 内部字段）；plugin_logs 未知 id / 已知无日志 / 读尾部行。
    const pl = await run("plugin_list", {});
    const plIds = (pl.plugins || []).map((p) => p.id);
    const plShapeOk = !!(pl && pl.ok === true && pl.plugins.length >= 3 && pl.total === pl.plugins.length
      && plIds.includes("telemetry") && plIds.includes("weather-fx") && plIds.includes("ai-companion"));
    const plKeysOk = plShapeOk && pl.plugins.every((p) => keysWithin(p, [...PLUGIN_VIEW_KEYS, "lastError"])
      && PLUGIN_VIEW_KEYS.every((k) => k in p) && String(p.description || "").length <= 200 && typeof p.enabled === "boolean" && typeof p.builtin === "boolean");
    const plNoLeak = plShapeOk && pl.plugins.every((p) => !("values" in p) && !("settings" in p) && !("panel" in p)
      && !("runtime" in p) && !("dir" in p) && !("items" in p) && !("permissions" in p) && !("capabilities" in p));
    const wRow = (pl.plugins || []).find((p) => p.id === "weather-fx") || null;
    const tRow = (pl.plugins || []).find((p) => p.id === "telemetry") || null;
    const plFieldsOk = !!(wRow && wRow.builtin === true && wRow.enabled === true && wRow.tier === "default"
      && tRow && tRow.builtin === true && tRow.enabled === true && tRow.tier === "core");
    const onlyEnabled = await run("plugin_list", { include_disabled: false });
    const onlyEnabledOk = !!(onlyEnabled && onlyEnabled.ok === true && onlyEnabled.total === onlyEnabled.plugins.length
      && onlyEnabled.plugins.every((p) => p.enabled === true)
      && onlyEnabled.plugins.length === (pl.plugins || []).filter((p) => p.enabled).length);

    const eLogUnknown = await rejectInfo(() => run("plugin_logs", { id: "__b1_admin_no_such_plugin__" }));
    const eLogTraversal = await rejectInfo(() => run("plugin_logs", { id: "../telemetry" }));
    const eLogLines0 = await rejectInfo(() => run("plugin_logs", { id: "ai-companion", lines: 0 }));
    const eLogLines81 = await rejectInfo(() => run("plugin_logs", { id: "ai-companion", lines: 81 }));
    const eLogLinesFraction = await rejectInfo(() => run("plugin_logs", { id: "ai-companion", lines: 1.5 }));
    // 临时 userData 内清掉 ai-companion 日志，先验「已知插件无日志 → lines: [] + note」；再真写两行验尾部读取与 lines 限长。
    try { fs.rmSync(aiLogPath, { force: true }); logTouched = true; } catch { logTouched = true; }
    const lg0 = await run("plugin_logs", { id: "ai-companion" });
    const lg0Ok = !!(lg0 && lg0.ok === true && lg0.id === "ai-companion" && Array.isArray(lg0.lines) && lg0.lines.length === 0
      && /还没有日志/.test(String(lg0.note || "")));
    pluginManager.writeLog("ai-companion", "B1ADMIN-LOG-1");
    pluginManager.writeLog("ai-companion", "B1ADMIN-LOG-2");
    const lg1 = await run("plugin_logs", { id: "ai-companion", lines: 1 });
    const lg1Ok = !!(lg1 && lg1.ok === true && Array.isArray(lg1.lines) && lg1.lines.length === 1 && lg1.lines[0].includes("B1ADMIN-LOG-2"));
    const lg2 = await run("plugin_logs", { id: "ai-companion", lines: 40 });
    const lg2Ok = !!(lg2 && lg2.ok === true && Array.isArray(lg2.lines) && lg2.lines.length === 2
      && lg2.lines[0].includes("B1ADMIN-LOG-1") && lg2.lines[1].includes("B1ADMIN-LOG-2")
      && lg2.lines.every((l) => l.length <= 500));
    mark("b1-admin-plugin-list-logs", !!(plShapeOk && plKeysOk && plNoLeak && plFieldsOk && onlyEnabledOk
      && eLogUnknown.code === "E_PLUGIN_NOT_FOUND" && eLogTraversal.code === "E_PLUGIN_NOT_FOUND"
      && eLogLines0.code === "E_ARGS" && eLogLines81.code === "E_ARGS" && eLogLinesFraction.code === "E_ARGS"
      && lg0Ok && lg1Ok && lg2Ok),
      `plugins=${plIds.join(",")} shape=${plShapeOk} keys=${plKeysOk} noLeak=${plNoLeak} fields=${plFieldsOk} onlyEnabled=${onlyEnabledOk} unknown=${eLogUnknown.code} traversal=${eLogTraversal.code} noLog=${lg0Ok} tail1=${lg1Ok} tail2=${lg2Ok}`);

    // 6f) plugin_set_enabled：同值幂等、未知 id、核心内置停用被拒、真实停用→启用可选内置 weather-fx。
    const weatherBefore = pluginEnabled("weather-fx");
    const same = await run("plugin_set_enabled", { id: "weather-fx", enabled: true });
    const sameOk = !!(same && same.ok === true && same.id === "weather-fx" && same.enabled === true && same.unchanged === true && same.changed === undefined);
    const ePlUnknown = await rejectInfo(() => run("plugin_set_enabled", { id: "__b1_admin_no_such_plugin__", enabled: true }));
    const eCore = await rejectInfo(() => run("plugin_set_enabled", { id: "telemetry", enabled: false }));
    const coreStillOn = pluginEnabled("telemetry") === true;
    const coreSame = await run("plugin_set_enabled", { id: "telemetry", enabled: true });
    const coreSameOk = !!(coreSame && coreSame.ok === true && coreSame.unchanged === true);
    const ePlBad = await rejectInfo(() => run("plugin_set_enabled", { id: "weather-fx", enabled: "false" }));
    const ePlNoId = await rejectInfo(() => run("plugin_set_enabled", { enabled: true }));
    const off = await run("plugin_set_enabled", { id: "weather-fx", enabled: false });
    const offOk = !!(off && off.ok === true && off.id === "weather-fx" && off.enabled === false && off.changed === true && pluginEnabled("weather-fx") === false);
    const listOff = await run("plugin_list", { include_disabled: false });
    const listOffOk = !!(listOff && listOff.ok === true && !(listOff.plugins || []).some((p) => p.id === "weather-fx")
      && listOff.plugins.every((p) => p.enabled === true) && listOff.total === listOff.plugins.length);
    const listAllOff = await run("plugin_list", {});
    const wOffRow = (listAllOff.plugins || []).find((p) => p.id === "weather-fx");
    const listAllOffOk = !!(wOffRow && wOffRow.enabled === false);
    const on = await run("plugin_set_enabled", { id: "weather-fx", enabled: true });
    const onOk = !!(on && on.ok === true && on.id === "weather-fx" && on.enabled === true && on.changed === true && pluginEnabled("weather-fx") === true);
    const listOn = await run("plugin_list", {});
    const wOnRow = (listOn.plugins || []).find((p) => p.id === "weather-fx");
    const listOnOk = !!(wOnRow && wOnRow.enabled === true);
    mark("b1-admin-plugin-toggle", !!(weatherBefore === true && sameOk
      && ePlUnknown.code === "E_PLUGIN_NOT_FOUND" && eCore.code === "E_PLUGIN_ENABLE" && /核心内置/.test(String(eCore.message || "")) && coreStillOn
      && coreSameOk && ePlBad.code === "E_ARGS" && ePlNoId.code === "E_ARGS"
      && offOk && listOffOk && listAllOffOk && onOk && listOnOk),
      `weatherBefore=${weatherBefore} same=${same && same.unchanged} unknown=${ePlUnknown.code} core=${eCore.code}/stillOn=${coreStillOn} coreSame=${coreSameOk} off=${offOk} hiddenWhenOff=${listOffOk} on=${onOk} listOn=${listOnOk}`);

    // 6g) worklog_list：真实工具记录（允许一次 / 拒绝 / 例程·技能完成）、白名单字段、无 prompt 原文、limit 边界。
    const wlRes = await run("worklog_list", { limit: 100 });
    const wlEntries = wlRes && Array.isArray(wlRes.entries) ? wlRes.entries : [];
    const wlAllowed = new Set(WORKLOG_KEYS);
    const wlShapeOk = !!(wlRes && wlRes.ok === true && wlEntries.length > 0
      && wlEntries.every((e) => keysWithin(e, WORKLOG_KEYS) && typeof e.tool === "string" && typeof e.at === "number" && typeof e.ok === "boolean" && typeof e.decision === "string"));
    const wlTools = wlEntries.map((e) => e.tool);
    const wlHasReal = ["capability_search", "routine_update", "skill_remove", "routine"].every((t) => wlTools.includes(t));
    const wlAllowedOnce = wlEntries.some((e) => e.tool === "routine_update" && e.decision === "allowed" && e.ok === true && e.risk === "high" && !!e.runId);
    const wlDenied = wlEntries.some((e) => e.tool === "skill_remove" && e.decision === "denied" && e.ok === false && e.risk === "high");
    const wlText = JSON.stringify(wlEntries);
    const wlNoPrompt = !wlText.includes("只回一句完成") && !wlText.includes("B1 管理门禁用例程") && !wlText.includes("用一句话完成") && !wlText.includes("B1ADMIN-");
    const wlLimit1 = await run("worklog_list", { limit: 1 });
    const wlLimitOk = !!(wlLimit1 && wlLimit1.ok === true && wlLimit1.entries.length === 1);
    const eWl0 = await rejectInfo(() => run("worklog_list", { limit: 0 }));
    const eWl101 = await rejectInfo(() => run("worklog_list", { limit: 101 }));
    const eWlStr = await rejectInfo(() => run("worklog_list", { limit: "3" }));
    mark("b1-admin-worklog-list", !!(wlShapeOk && wlHasReal && wlAllowedOnce && wlDenied && wlNoPrompt && wlLimitOk
      && eWl0.code === "E_ARGS" && eWl101.code === "E_ARGS" && eWlStr.code === "E_ARGS"),
      `entries=${wlEntries.length} real=${wlHasReal} allowedOnce=${wlAllowedOnce} denied=${wlDenied} noPrompt=${wlNoPrompt} limit1=${wlLimitOk} bad=${eWl0.code}/${eWl101.code}/${eWlStr.code}`);

    // 6h) run_list：真实 run（chat / routine / skill）、白名单元数据、无原文、limit 边界。
    const rl = await run("run_list", { limit: 50 });
    const runs = rl && Array.isArray(rl.runs) ? rl.runs : [];
    const runAllowed = new Set(RUN_KEYS);
    const rlShapeOk = !!(rl && rl.ok === true && runs.length > 0
      && runs.every((r) => keysWithin(r, RUN_KEYS) && typeof r.id === "string" && typeof r.source === "string" && typeof r.status === "string" && typeof r.durationMs === "number"));
    const sources = new Set(runs.map((r) => r.source));
    const runSourcesOk = ["chat", "routine", "skill"].every((s) => sources.has(s));
    const chatRuns = runs.filter((r) => r.source === "chat");
    const chatRunsOk = chatRuns.length >= 2 && chatRuns.every((r) => r.status === "done" && r.toolCalls >= 1)
      && chatRuns.some((r) => r.toolCalls >= 2) && chatRuns.some((r) => r.route === "chat");
    const runRoutineOk = runs.some((r) => r.source === "routine" && r.status === "done" && r.routineId === seedRoutineId)
      && runs.some((r) => r.source === "routine" && r.status === "cancelled");
    const runSkillOk = runs.some((r) => r.source === "skill" && r.status === "done" && r.jobId === useJobId);
    const runText = JSON.stringify(runs);
    const runNoPrompt = !runText.includes("B1ADMIN-") && !runText.includes("只回一句完成") && !runText.includes("用一句话完成")
      && !runText.includes("B1 管理门禁用例程") && !/\"prompt\"/.test(runText);
    const rlLimit1 = await run("run_list", { limit: 1 });
    const rlLimitOk = !!(rlLimit1 && rlLimit1.ok === true && rlLimit1.runs.length === 1);
    const eRl0 = await rejectInfo(() => run("run_list", { limit: 0 }));
    const eRl51 = await rejectInfo(() => run("run_list", { limit: 51 }));
    const eRlFrac = await rejectInfo(() => run("run_list", { limit: 1.5 }));
    mark("b1-admin-run-list", !!(rlShapeOk && runSourcesOk && chatRunsOk && runRoutineOk && runSkillOk && runNoPrompt && rlLimitOk
      && eRl0.code === "E_ARGS" && eRl51.code === "E_ARGS" && eRlFrac.code === "E_ARGS"),
      `runs=${runs.length} sources=${[...sources].join(",")} chatRuns=${chatRuns.map((r) => r.status + "/" + r.toolCalls).join(",")} routineDone=${runRoutineOk} skill=${runSkillOk} noPrompt=${runNoPrompt} limit1=${rlLimitOk} bad=${eRl0.code}/${eRl51.code}/${eRlFrac.code}`);

    // 6i) automation_list：eventKinds 五类、eventRoutines 只含事件触发、dedupe 计数、无 key 泄露。
    const auto0 = await run("automation_list", {});
    const kinds = auto0 && Array.isArray(auto0.eventKinds) ? auto0.eventKinds : [];
    const kindsOk = JSON.stringify(kinds) === JSON.stringify(["webhook", "mail", "scene", "weather", "task_due"]);
    const evList = auto0 && Array.isArray(auto0.eventRoutines) ? auto0.eventRoutines : [];
    const evRow = evList.find((r) => r.id === seedEventRoutineId) || null;
    const autoShapeOk = !!(auto0 && auto0.ok === true && auto0.dedupe
      && auto0.dedupe.count === 0 && auto0.dedupe.ttlMs === 1800000 && auto0.dedupe.max === 400
      && Array.isArray(evList) && evList.every((r) => keysWithin(r, EVENT_ROUTINE_KEYS) && r.id !== seedRoutineId && r.id !== slowRoutineId));
    const evRowOk = !!(evRow && keysExactly(evRow, EVENT_ROUTINE_KEYS) && evRow.enabled === false
      && evRow.cooldownSec === 30 && evRow.trigger && evRow.trigger.kind === "weather" && evRow.trigger.weather === "rain"
      && /天气变为雨/.test(String(evRow.triggerLabel || "")));
    const eventId = "B1ADMIN-EVENT-SECRET";
    let emitRes = null;
    try { emitRes = routines.emitEvent({ kind: "weather", weather: "rain", id: eventId, at: Date.now() }); }
    catch (e) { emitRes = { ok: false, error: e && e.message }; }
    const auto1 = await run("automation_list", {});
    const auto1Text = JSON.stringify(auto1);
    const auto1Ok = !!(emitRes && emitRes.ok === true && emitRes.accepted === true && emitRes.fired === 0
      && auto1 && auto1.dedupe && auto1.dedupe.count === 1
      && !auto1Text.includes(eventId) && !auto1Text.includes("expiresAt") && !/"key"/.test(auto1Text) && !/"seen"/.test(auto1Text));
    mark("b1-admin-automation-list", !!(kindsOk && autoShapeOk && evRowOk && auto1Ok),
      `kinds=${kinds.join(",")} eventRoutines=${evList.map((r) => r.id).join(",") || "none"} row=${evRowOk} dedupe=${auto0 && auto0.dedupe ? auto0.dedupe.count : "?"}->${auto1 && auto1.dedupe ? auto1.dedupe.count : "?"} noKey=${auto1Ok}`);
  } catch (error) {
    mark("b1-admin-exception", false, error && error.stack ? error.stack : String(error));
  } finally {
    // ── 7) 清理：停 routines/skills 任务、删种子、恢复 plugin 状态 / 日志 / AI 配置 / 假 SSE 服务器、清自动化去重账本 ──
    const clean = { ok: true, bad: [] };
    const check = (name, cond, detail) => { if (!cond) { clean.ok = false; clean.bad.push(`${name}(${detail || ""})`); } };
    try {
      try { if (pending().length) approvals.cancelAll(); } catch (e) { check("cancel-pending", false, e && e.message); }
      try {
        for (const j of (routines.listJobs() || [])) {
          if (j && JOB_ACTIVE.has(j.status)) { try { routines.cancelJob(j.id); } catch { /* ignore */ } }
        }
        await waitFor(() => (routines.listJobs() || []).every((j) => !j || !JOB_ACTIVE.has(j.status)), 6000, 120);
      } catch (e) { check("jobs-stop", false, e && e.message); }
      try {
        for (const id of [seedRoutineId, seedEventRoutineId, slowRoutineId, ...extraRoutineIds]) {
          if (id) { try { routines.remove(id); } catch { /* ignore */ } }
        }
      } catch (e) { check("routine-restore", false, e && e.message); }
      try {
        for (const id of [seedSkillId, seedSkill2Id]) {
          if (id) { try { skills.remove(id); } catch { /* ignore */ } }
        }
      } catch (e) { check("skill-restore", false, e && e.message); }
      try { if (typeof routines.clearAutomation === "function") routines.clearAutomation(); } catch (e) { check("automation-clear", false, e && e.message); }
      try {
        if (logTouched) {
          if (aiLogBefore === null) fs.rmSync(aiLogPath, { force: true });
          else { fs.mkdirSync(path.dirname(aiLogPath), { recursive: true }); fs.writeFileSync(aiLogPath, aiLogBefore, "utf8"); }
        }
      } catch (e) { check("plugin-log-restore", false, e && e.message); }
      try {
        // 恢复本次碰过的内置插件（weather-fx 真实启停、ai-companion 为聊天临时启用）到门禁开始前的状态。
        for (const id of ["weather-fx", "ai-companion"]) {
          if (typeof initialPluginState[id] !== "boolean") continue;
          if (pluginEnabled(id) !== initialPluginState[id]) await pluginManager.setEnabled(id, initialPluginState[id]);
        }
      } catch (e) { check("plugin-restore", false, e && e.message); }
      try { if (server) server.close(); } catch { /* ignore */ }
      try { if (typeof restoreAi === "function") restoreAi(); } catch { /* ignore */ }
      try {
        check("pending", pending().length === 0, `${pending().length}`);
        check("rules", newRules().length === 0, newRules().map((r) => r.tool).join(","));
        const seedRoutineIds = [seedRoutineId, seedEventRoutineId, slowRoutineId, ...extraRoutineIds].filter(Boolean);
        const leftRoutine = (routines.listRoutines() || []).find((r) => seedRoutineIds.includes(r.id));
        check("seed-routines", !leftRoutine, leftRoutine ? leftRoutine.id : "");
        const seedSkillIds = [seedSkillId, seedSkill2Id].filter(Boolean);
        const leftSkill = (skills.list() || []).find((s) => seedSkillIds.includes(s.id));
        check("seed-skills", !leftSkill, leftSkill ? leftSkill.id : "");
        const activeJobs = (routines.listJobs() || []).filter((j) => j && JOB_ACTIVE.has(j.status));
        check("jobs", activeJobs.length === 0, activeJobs.map((j) => j.status).join(","));
        const autoEnd = await run("automation_list", {});
        check("automation", !!(autoEnd && autoEnd.dedupe && autoEnd.dedupe.count === 0), `${autoEnd && autoEnd.dedupe ? autoEnd.dedupe.count : "?"}`);
        for (const id of ["weather-fx", "ai-companion"]) {
          if (typeof initialPluginState[id] === "boolean") check(`plugin:${id}`, pluginEnabled(id) === initialPluginState[id], `${pluginEnabled(id)}`);
        }
        let aiNow = null;
        try { aiNow = fs.readFileSync(aiFile, "utf8"); } catch { aiNow = null; }
        check("ai", aiNow === originalAi, originalAi === null ? `now=${aiNow === null ? "absent" : "present"}` : "content");
        if (logTouched) {
          const logNow = fs.existsSync(aiLogPath) ? fs.readFileSync(aiLogPath, "utf8") : null;
          check("plugin-log", logNow === aiLogBefore, logNow === null ? "absent" : "content");
        }
      } catch (e) { check("verify", false, e && e.message); }
      mark("b1-admin-cleanup", clean.ok, clean.ok
        ? `pending=0 rules=0 routines=0 skills=0 jobs=0 automation=0 plugins=${initialPluginState["weather-fx"] === true ? "weather-fx" : "?"}/restored ai=restored`
        : clean.bad.join(" "));
    } catch (error) {
      mark("b1-admin-cleanup", false, `cleanup-threw ${error && error.message ? error.message : error}`);
    }
  }
}

/** 独立门禁入口（registry: ["b1-admin", () => require("./b1-admin.js").runB1AdminGate()]）。 */
function runB1AdminGate() {
  setTimeout(async () => {
    const ctx = gateCtx();
    const { app, fs, path, wait, log, finishGate, chatHost, pluginManager, assistant, panelWin, showPanel, win } = ctx;
    let fails = 0;
    const mark = (name, ok, detail) => {
      if (!ok) fails += 1;
      log(`[gate] B1-ADMIN ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    try {
      if (!panelWin || panelWin.isDestroyed()) throw new Error("面板窗口未就绪");
      if (!win || win.isDestroyed()) throw new Error("宠物窗口未就绪");
      if (!chatHost || !chatHost.bot || !assistant || !pluginManager) throw new Error("chatHost.bot / assistant / pluginManager 未就绪");
      // 记录门禁前的插件状态，清理时恢复（ai-companion 为聊天临时启用；weather-fx 会被真实启停）。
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
        chatHost, pluginManager, assistant, packHost: ctx.packHost, bodySurface: ctx.bodySurface, bodyPercept: ctx.bodyPercept,
        win, wait, send, waitCard, clickApproval, waitText, waitFor, panelJs, mark,
        userData, path, fs, writeAi, restoreAi, aiFile, originalAi, initialPlugins,
      });
    } catch (error) {
      mark("b1-admin-exception", false, error && error.stack ? error.stack : String(error));
    }
    const pass = fails === 0;
    log(`[gate] B1-ADMIN-GATE ${pass ? "PASS" : "FAIL"} fails=${fails}`);
    finishGate(pass ? 0 : 1);
  }, 4000);
}

module.exports = { runB1AdminGate };
