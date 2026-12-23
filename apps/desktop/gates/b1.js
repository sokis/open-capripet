// gates/b1.js — B1「宠物能力 → Bot」第一波门禁（真 Electron / 真 chatHost.bot / 真 Body surface / 真 pi-agent 假 SSE）。
// 覆盖：76 名义 / 74 body 工具契约（B1 第三波后；本门禁只深测第一波 10 个新工具，第二波 14 个归 --gate-b1-admin，第三波 14 个归 --gate-b1-tail）
// + 5 高风险（high/ask/canSession:false）+ 5 低风险（low/allow）→
// capability_search 命中新能力并装载 → 真实模型路径（搜索 → pet_setting 审批「允许一次」→ settings.quiet=true；
// pet_scene 审批「拒绝」→ 场景不变、无会话规则）→ 10 个新工具直接执行（设置/场景/心情/资料片/待办/随手记/插件任务）→
// Body 摘要 settings / pending.pluginTasks → try/finally 清理（设置/场景/心情/资料片/AI/服务器）。
// 不安装任何合成插件；不访问真实网络（假 SSE 只监听 127.0.0.1）。
"use strict";
const http = require("http");
const { gateCtx } = require("./context.js");
const { listToolContracts, toolContract, canSession } = require("../runtime/src/bot/tool-contracts.js");
const { TOOL_FAMILIES } = require("../runtime/src/companion/policy.js");

const NEW_HIGH = ["pet_setting", "assistant_setting", "pet_scene", "pet_mood", "pet_extension_toggle"];
const NEW_LOW = ["todo_create", "note_create", "plugin_task_list", "plugin_task_complete", "plugin_task_fail"];
const NEW_TOOLS = [...NEW_HIGH, ...NEW_LOW];
const META_TOOLS = ["capability_search", "guide_start"];
const FAMILY_COUNTS = { pet: 14, memory: 4, workspace: 7, assistant: 18 };
// B1 第三波后 all-only 31：open_url / routine_create / skill_create + 14 个管理面工具 + 14 个收尾工具。
// （契约 76 = meta 2 + body 74 = pet 14 + memory 4 + workspace 7 + assistant 18 + all-only 31。）
const ALL_ONLY = [
  "open_url", "routine_create", "skill_create",
  "routine_list", "routine_update", "routine_run", "routine_cancel",
  "skill_list", "skill_update", "skill_use", "skill_remove",
  "plugin_list", "plugin_logs", "plugin_set_enabled",
  "worklog_list", "run_list", "automation_list",
  "assistant_rule_list", "assistant_rule_update", "voice_status", "voice_speak", "voice_auto_read",
  "inbound_status", "location_get", "location_set", "card_action", "ai_status",
  "pet_pack_info", "pet_pack_switch", "pet_env_info", "pet_env_set",
];

// capability_search 用例：query 必须命中指定 capability，且命中能力的 tools 与装载结果含新工具。
const SEARCH_CASES = [
  { query: "安静模式 宠物设置", cap: "setting.pet", tools: ["pet_setting"] },
  { query: "宠物设置", cap: "setting.pet", tools: ["pet_setting"] },
  { query: "助理设置", cap: "setting.assistant", tools: ["assistant_setting"] },
  { query: "宠物场景 切换场景", cap: "pet.scene", tools: ["pet_scene"] },
  { query: "心情 设置心情", cap: "pet.emotion", tools: ["pet_mood"] },
  { query: "资料片 启停", cap: "pet.extension", tools: ["pet_extensions", "pet_extension_toggle"] },
  { query: "新建待办", cap: "assistant.todo", tools: ["todo_create"] },
  { query: "随手记", cap: "assistant.note", tools: ["note_create"] },
  { query: "插件任务", cap: "assistant.pluginTask", tools: ["plugin_task_list", "plugin_task_complete", "plugin_task_fail"] },
];

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function sse(res, chunks) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}
function textSse(res, text) {
  return sse(res, [
    { id: "b1", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "b1", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
  ]);
}
function toolSse(res, name, args, id) {
  return sse(res, [
    { id: "b1", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
    { id: "b1", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
  ]);
}
function textOf(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) return message.content.filter((c) => c && c.type === "text").map((c) => c.text || "").join("");
  return "";
}
function toolNames(body) {
  return (Array.isArray(body && body.tools) ? body.tools : []).map((t) => (t.function && t.function.name) || t.name).filter(Boolean);
}
function lastUserText(msgs) {
  for (let i = msgs.length - 1; i >= 0; i -= 1) if (msgs[i] && msgs[i].role === "user") return textOf(msgs[i]);
  return "";
}
function lastUserIndex(msgs) {
  for (let i = msgs.length - 1; i >= 0; i -= 1) if (msgs[i] && msgs[i].role === "user") return i;
  return -1;
}
function toolCallId(message) {
  return String((message && (message.tool_call_id || message.toolCallId)) || "");
}

async function runChecks(d) {
  const {
    chatHost, pluginManager, assistant, packHost, bodySurface, bodyPercept, win,
    wait, send, waitCard, clickApproval, waitText, waitFor, panelJs, mark,
    userData, path, fs, writeAi, restoreAi, aiFile, originalAi,
  } = d;
  const S = () => gateCtx().settings;
  let server = null;
  let searchSeq = 0;
  const requests = [];
  const pending = () => chatHost.bot.approvals.listPending();
  const rules = () => chatHost.bot.approvals.listRules();
  const newHighRules = () => rules().filter((r) => NEW_HIGH.includes(r.tool));
  const defOf = (name) => chatHost.bot.defs.find((x) => x && x.name === name) || null;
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

  const initial = {
    quiet: S().quiet === true,
    tempo: ["calm", "normal", "lively"].includes(S().tempoPreset) ? S().tempoPreset : "normal",
    notifications: assistant.settings.notifications !== false,
    frontmostApp: assistant.settings.frontmostApp !== false,
    manual: assistant.brief().manual === true,
    mood: assistant.brief().mood && assistant.brief().mood.manual ? assistant.brief().mood.manual : null,
  };
  const extList = () => { try { return packHost.extensionList() || []; } catch { return []; } };
  const extInitial = extList().find((e) => e && e.id === "poseidon-dlc") || null;
  const initialExtEnabled = !!(extInitial && extInitial.enabled === true);
  const state = { extTouched: false };

  const petReady = () => waitFor(async () => {
    try { return !!(await win.webContents.executeJavaScript("!!(window.PetRuntime && PetRuntime.P && PetRuntime.P.ready && window.__petDebug)", true)); }
    catch { return false; }
  }, 15000, 150);

  let scenarios = [];
  try {
    if (!bodySurface || !bodyPercept || !packHost) throw new Error("body / packHost 未注入 gateCtx");

    // ── 1) 契约 / 覆盖：76 名义、74 body、新 10 个各恰好一次、families pet14 / assistant18 / ...、all-only 31 ──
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
    const contractOk = contracts.length === 76 && new Set(names).size === 76
      && bodyNames.length === 74 && declaredNames.length === 74 && declaredCount === declaredNames.length
      && bodyNames.every((n) => byTool.has(n)) && newCounts.every(([, c]) => c === 1)
      && Object.keys(FAMILY_COUNTS).every((f) => familyActual[f] === FAMILY_COUNTS[f] && familyPolicy[f] === FAMILY_COUNTS[f])
      && allOnlyNames.length === 31 && allOnlyDeclared === 31 && allOnlyRosterOk
      && allOnlyNames.every((n) => byTool.get(n) && byTool.get(n).family == null)
      && META_TOOLS.every((m) => names.includes(m) && !byTool.has(m))
      && chatHost.bot.listTools().length === 76
      && NEW_TOOLS.every((n) => !!defOf(n));
    // 历史 mark 名保留（19 条 mark 名不变，便于既有明细/文档对照）；断言语义已随第三波更新为 76 / 74 / all-only 31。
    mark("b1-contract-48-46", contractOk,
      `contracts=${contracts.length} body=${bodyNames.length} declared=${declaredNames.length}/${declaredCount} new=${newCounts.map(([n, c]) => `${n}:${c}`).join(",")} families=${JSON.stringify(familyActual)} policy=${JSON.stringify(familyPolicy)} allOnly=${allOnlyNames.length}/${ALL_ONLY.length} roster=${allOnlyRosterOk ? "ok" : `bad:${allOnlySorted.filter((n) => !ALL_ONLY.includes(n)).join(",") || "-"}/${ALL_ONLY.filter((n) => !allOnlyNames.includes(n)).join(",") || "-"}`}`);

    // ── 2) 风险策略：5 高风险 high/ask/canSession:false（无 scopeOf/会话规则）；5 低风险 low/allow ──
    const highInfo = NEW_HIGH.map((n) => {
      const c = toolContract(n);
      const desc = chatHost.bot.describe(n, {});
      return {
        name: n, c,
        ok: !!(c && c.risk === "high" && c.policy === "ask" && canSession(c) === false
          && !("scopeOf" in c) && !c.scopeOf
          && desc && desc.risk === "high" && desc.canSession === false
          && /高风险/.test(String(c.description || "")) && /确认/.test(String(c.description || ""))),
      };
    });
    const lowInfo = NEW_LOW.map((n) => {
      const c = toolContract(n);
      return { name: n, ok: !!(c && c.risk === "low" && c.policy === "allow") };
    });
    mark("b1-risk-policy", highInfo.every((x) => x.ok) && lowInfo.every((x) => x.ok),
      `high=${highInfo.filter((x) => x.ok).length}/${NEW_HIGH.length} low=${lowInfo.filter((x) => x.ok).length}/${NEW_LOW.length} bad=${[...highInfo, ...lowInfo].filter((x) => !x.ok).map((x) => x.name).join(",") || "-"}`);

    // ── 3) capability_search：新能力命中 + 对应 tools 含新工具 + 可装载 ──
    const searchFails = [];
    const searchDetails = [];
    for (const sc of SEARCH_CASES) {
      bodySurface.reset("b1-search-case");
      const res = bodySurface.search({ query: sc.query, limit: 5 });
      const hit = (res.hits || []).find((h) => h.id === sc.cap) || null;
      const hitTools = (hit && Array.isArray(hit.tools)) ? hit.tools : [];
      const loadedTools = Array.isArray(res.loadedTools) ? res.loadedTools : [];
      const loaded = Array.isArray(res.loaded) ? res.loaded : [];
      const ok = !!(res.ok && hit && sc.tools.every((t) => hitTools.includes(t))
        && loaded.includes(sc.cap) && sc.tools.every((t) => loadedTools.includes(t)));
      if (!ok) searchFails.push(`${sc.query}→${sc.cap} hit=${hit ? hitTools.join("+") : "missing"} loaded=${loaded.join(",")}`);
      searchDetails.push(`${sc.cap}:${hit ? hitTools.length : 0}`);
    }
    mark("b1-search-hits", searchFails.length === 0,
      searchFails.length ? searchFails.slice(0, 3).join(" | ") : searchDetails.join(" "));
    // 真实模型路径前把直接 search 的装载状态清掉，让模型必须自己 capability_search → 装载 → 调用。
    bodySurface.reset("b1-pre-model");
    await wait(80);

    // ── 4) 真实模型路径 + 审批（假 SSE；两条都从 chat 路由起步 → 首轮只有 CORE，必须搜索装载）──
    const brief0 = assistant.brief();
    const scene0 = brief0.scene;
    const sceneTarget = (brief0.scenes || []).map((s) => s && s.id).find((id) => id && id !== scene0) || "work";
    scenarios = [
      {
        id: "quiet", marker: "安静模式，谢谢", tool: "pet_setting",
        args: { key: "quiet", value: "true" }, query: "安静模式 宠物设置", done: "完成：B1安静模式",
      },
      {
        id: "scene", marker: "换个工作氛围，谢谢", tool: "pet_scene",
        args: { action: "set", scene: sceneTarget, minutes: 30 }, query: "宠物场景 切换场景", done: "完成：B1场景",
      },
    ];
    server = http.createServer((req, res) => {
      if (String(req.url).includes("/api/tags")) { res.end(JSON.stringify({ models: [{ name: "gate-model" }] })); return; }
      if (String(req.url).includes("/models")) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ data: [{ id: "gate-model" }] })); return; }
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
        requests.push(body);
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        const userText = lastUserText(msgs);
        const sc = scenarios.find((x) => userText.includes(x.marker));
        if (!sc) return textSse(res, "完成：B1无关对话");
        const since = msgs.slice(lastUserIndex(msgs) + 1);
        const toolMsgs = since.filter((m) => m && m.role === "tool");
        const ids = toolMsgs.map(toolCallId);
        const searched = ids.some((id) => id.startsWith("call_cap_"));
        const called = ids.some((id) => id.startsWith("call_b1_"));
        // 第一轮：模型自己发起 capability_search（真实 CORE 工具，query 命中新能力）。
        if (!searched) return toolSse(res, "capability_search", { query: sc.query, limit: 5 }, `call_cap_${sc.id}_${++searchSeq}`);
        // 第二轮：搜索装载后，新工具应出现在本轮工具面里，模型再发起真正的工具调用。
        if (!called) {
          if (!toolNames(body).includes(sc.tool)) return textSse(res, `${sc.done}（未装载）`);
          return toolSse(res, sc.tool, sc.args, `call_b1_${sc.id}`);
        }
        // 第三轮：拿到工具结果（允许/拒绝/成功）后收尾。
        return textSse(res, sc.done);
      });
    });
    const port2 = await listen(server);
    writeAi({ baseUrl: `http://127.0.0.1:${port2}`, features: { tools: true, images: false }, timeoutMs: 5000, runTimeoutMs: 60000 });
    await wait(250);

    // 4a) 允许一次：发送 “安静模式，谢谢” → 模型 capability_search → pet_setting → 审批卡（高风险 / 2 按钮）→ 允许一次。
    const allowSc = scenarios[0];
    const sentA = await send(allowSc.marker);
    const cardA = await waitCard(15000);
    const pendA = await waitFor(() => pending().find((p) => p.tool === "pet_setting"), 3000);
    const cardAText = cardA ? String(cardA.text || "") : "";
    mark("b1-model-approval-card",
      !!(sentA && sentA.ok && cardA && /修改宠物设置/.test(cardAText) && /高风险/.test(cardAText)
        && /quiet/.test(cardAText) && cardA.buttons === 2 && cardA.hasOnce && cardA.hasDeny && !cardA.hasSession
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
    const searchLoadOk = !!(reqsA.length >= 3 && !firstToolsA.includes("pet_setting") && secondToolsA.includes("pet_setting")
      && searchReqA && JSON.stringify(searchReqA).includes(allowSc.query));
    mark("b1-model-search-load", searchLoadOk,
      `reqs=${reqsA.length} firstTools=${firstToolsA.join(",")} secondHasTool=${secondToolsA.includes("pet_setting")} searched=${!!searchReqA}`);
    const quietNow = S().quiet === true;
    const quietSnap = bodyPercept.snapshot().settings.quiet === true;
    const allowOk = !!(clickA && replyA && !replyA.includes("未装载") && quietNow && quietSnap
      && pending().length === 0 && newHighRules().length === 0);
    mark("b1-model-allow-once", allowOk,
      `clicked=${clickA} reply=${!!replyA} quiet=${S().quiet} snapQuiet=${quietSnap} pending=${pending().length} highRules=${newHighRules().map((r) => r.tool).join(",") || "none"}`);
    await wait(200);

    // 4b) 拒绝：发送 “换个工作氛围，谢谢” → capability_search → pet_scene set → 审批卡 → 拒绝 → 场景不变、无规则残留。
    // 允许场景的搜索可能已装满 MAX_ACTIVATED_CAPS（首轮 5 个能力）；清空 ACTIVATED 让 deny 必须重新搜索装载。
    bodySurface.reset("b1-deny-pre");
    await wait(80);
    const denySc = scenarios[1];
    const briefBeforeDeny = assistant.brief();
    const sceneBeforeDeny = briefBeforeDeny.scene;
    const sentD = await send(denySc.marker);
    const cardD = await waitCard(15000);
    const pendD = await waitFor(() => pending().find((p) => p.tool === "pet_scene"), 3000);
    const cardDText = cardD ? String(cardD.text || "") : "";
    mark("b1-model-deny-card",
      !!(sentD && sentD.ok && cardD && /切换场景/.test(cardDText) && /高风险/.test(cardDText)
        && cardD.buttons === 2 && cardD.hasOnce && cardD.hasDeny && !cardD.hasSession
        && pendD && pendD.risk === "high" && pendD.canSession === false),
      cardD ? `buttons=${cardD.buttons} session=${cardD.hasSession} risk=${pendD ? pendD.risk : "?"} text=${cardDText.replace(/\s+/g, " ").slice(0, 110)}` : "no-card");

    const clickD = await clickApproval("deny");
    const replyD = await waitText(denySc.done, 20000);
    await wait(300);
    const reqsD = requestsFor(denySc.marker);
    const firstToolsD = reqsD[0] ? toolNames(reqsD[0]) : [];
    const secondToolsD = reqsD[1] ? toolNames(reqsD[1]) : [];
    const briefAfterDeny = assistant.brief();
    const denyOk = !!(clickD && replyD && !replyD.includes("未装载")
      && reqsD.length >= 3 && !firstToolsD.includes("pet_scene") && secondToolsD.includes("pet_scene")
      && briefAfterDeny.scene === sceneBeforeDeny && briefAfterDeny.manual === briefBeforeDeny.manual
      && pending().length === 0 && newHighRules().length === 0
      && rules().every((r) => !NEW_HIGH.includes(r.tool)));
    mark("b1-model-deny-no-effect", denyOk,
      `clicked=${clickD} reply=${!!replyD} scene=${sceneBeforeDeny}->${briefAfterDeny.scene} manual=${briefBeforeDeny.manual}->${briefAfterDeny.manual} reqs=${reqsD.length} pending=${pending().length} highRules=${newHighRules().map((r) => r.tool).join(",") || "none"}`);
    await wait(200);

    // ── 5) 直接执行 10 个新工具 ──
    // 5a) pet_setting：禁止 key 被拒且无副作用；tempoPreset 合法改值；非法 value → E_ARGS。
    const forbBefore = { alwaysOnTop: S().alwaysOnTop, clickThrough: S().clickThrough, petSizeUnlimited: S().petSizeUnlimited };
    const eAot = await rejectInfo(() => run("pet_setting", { key: "alwaysOnTop", value: "true" }));
    const eCt = await rejectInfo(() => run("pet_setting", { key: "clickThrough", value: "true" }));
    const eSize = await rejectInfo(() => run("pet_setting", { key: "petSizeUnlimited", value: "true" }));
    const eUnknown = await rejectInfo(() => run("pet_setting", { key: "b1NotASetting", value: "true" }));
    const forbUnchanged = S().alwaysOnTop === forbBefore.alwaysOnTop && S().clickThrough === forbBefore.clickThrough
      && S().petSizeUnlimited === forbBefore.petSizeUnlimited;
    const tempoRes = await run("pet_setting", { key: "tempoPreset", value: "calm" });
    const tempoAfter = S().tempoPreset;
    const eTempoBad = await rejectInfo(() => run("pet_setting", { key: "tempoPreset", value: "wild" }));
    const eBoolBad = await rejectInfo(() => run("pet_setting", { key: "quiet", value: "maybe" }));
    mark("b1-pet-setting",
      !!(eAot.code === "E_PET_SETTING" && eCt.code === "E_PET_SETTING" && eSize.code === "E_PET_SETTING"
        && eUnknown.code === "E_PET_SETTING" && forbUnchanged && tempoRes && tempoRes.ok === true
        && tempoRes.key === "tempoPreset" && tempoRes.value === "calm" && tempoAfter === "calm"
        && eTempoBad.code === "E_ARGS" && eBoolBad.code === "E_ARGS"),
      `forbiddenCodes=${[eAot.code, eCt.code, eSize.code, eUnknown.code].join("/")} unchanged=${forbUnchanged} tempo=${tempoAfter} badValue=${eTempoBad.code}/${eBoolBad.code}`);

    // 5b) assistant_setting：白名单/类型；notifications=false 进摘要；source=bot 的 todo_create 不受通知总开关拦截；frontmostApp。
    const eAsstKey = await rejectInfo(() => run("assistant_setting", { key: "quiet", value: false }));
    const eAsstVal = await rejectInfo(() => run("assistant_setting", { key: "notifications", value: "false" }));
    const notifRes = await run("assistant_setting", { key: "notifications", value: false });
    const notifBrief = assistant.brief().settings.notifications === false;
    const notifSnap = bodyPercept.snapshot().settings.notifications === false;
    const silentTodo = await run("todo_create", { title: "B1 静默待办", body: "通知关闭时仍应创建" });
    const silentCard = assistant.listCards().find((c) => c.id === (silentTodo && silentTodo.card && silentTodo.card.id)) || null;
    const silentOk = !!(silentTodo && silentTodo.ok === true && silentCard && silentCard.source === "bot" && silentCard.kind === "task");
    const notifResBack = await run("assistant_setting", { key: "notifications", value: initial.notifications });
    const frontRes = await run("assistant_setting", { key: "frontmostApp", value: false });
    const frontBrief = assistant.brief().settings.frontmostApp === false;
    const frontSnap = bodyPercept.snapshot().settings.frontmostApp === false;
    const frontResBack = await run("assistant_setting", { key: "frontmostApp", value: initial.frontmostApp });
    mark("b1-assistant-setting",
      !!(eAsstKey.code === "E_ASSISTANT_SETTING" && eAsstVal.code === "E_ARGS"
        && notifRes && notifRes.ok === true && notifRes.key === "notifications" && notifRes.value === false
        && notifBrief && notifSnap && silentOk
        && notifResBack && notifResBack.ok === true && assistant.brief().settings.notifications === initial.notifications
        && frontRes && frontRes.ok === true && frontBrief && frontSnap
        && frontResBack && frontResBack.ok === true && assistant.brief().settings.frontmostApp === initial.frontmostApp),
      `badKey=${eAsstKey.code} badVal=${eAsstVal.code} notif=${notifBrief}/${notifSnap} silentTodo=${silentOk} front=${frontBrief}/${frontSnap}`);

    // 5c) pet_scene / pet_mood：set → auto；未知 id 拒绝且带可用 id。
    const curScene = assistant.brief().scene;
    const directScene = (assistant.brief().scenes || []).map((s) => s && s.id).find((id) => id && id !== curScene) || "work";
    const setS = await run("pet_scene", { action: "set", scene: directScene, minutes: 30 });
    const briefS = assistant.brief();
    const sceneSetOk = !!(setS && setS.ok === true && setS.action === "set" && setS.scene === directScene
      && briefS.scene === directScene && briefS.manual === true && Number(setS.until) > Date.now());
    const badScene = await rejectInfo(() => run("pet_scene", { action: "set", scene: "__b1_no_such_scene__" }));
    const badMin = await rejectInfo(() => run("pet_scene", { action: "set", scene: directScene, minutes: 0 }));
    const autoS = await run("pet_scene", { action: "auto" });
    const sceneAutoOk = !!(autoS && autoS.ok === true && autoS.action === "auto" && assistant.brief().manual === false);
    const moods = (assistant.brief().moods || []).map(String);
    const curMood = assistant.brief().mood && assistant.brief().mood.manual ? assistant.brief().mood.manual : null;
    const moodTarget = moods.find((m) => m !== curMood) || moods[0] || "";
    const setM = await run("pet_mood", { action: "set", mood: moodTarget });
    const briefM = assistant.brief();
    const moodSetOk = !!(setM && setM.ok === true && setM.action === "set" && setM.mood === moodTarget
      && briefM.mood && briefM.mood.manual === moodTarget && setM.manual === true);
    const badMood = await rejectInfo(() => run("pet_mood", { action: "set", mood: "__b1_no_such_mood__" }));
    const autoM = await run("pet_mood", { action: "auto" });
    const moodAutoOk = !!(autoM && autoM.ok === true && autoM.action === "auto" && assistant.brief().mood && assistant.brief().mood.manual === null);
    mark("b1-pet-scene-mood",
      !!(sceneSetOk && badScene.code === "E_ARGS" && /可用 id/.test(badScene.message) && badMin.code === "E_ARGS"
        && sceneAutoOk && moodSetOk && badMood.code === "E_ARGS" && /可用 id/.test(badMood.message) && moodAutoOk),
      `scene=${curScene}->${directScene}->${assistant.brief().scene} set=${sceneSetOk} auto=${sceneAutoOk} bad=${badScene.code}/${badMin.code} mood=${moodTarget} set=${moodSetOk} auto=${moodAutoOk} bad=${badMood.code}`);

    // 5d) todo_create：进 assistant.listCards()（kind=task/source=bot）；同 title+body 幂等（duplicate:true 同 id 不新增）；不同 title 新建。
    const todoTitle = "B1 门禁待办";
    const todoBody = "B1 门禁待办说明";
    const t1 = await run("todo_create", { title: todoTitle, body: todoBody, priority: "high" });
    const cards1 = assistant.listCards();
    const card1 = cards1.find((c) => c.title === todoTitle) || null;
    const firstOk = !!(t1 && t1.ok === true && t1.card && /^bot-/.test(t1.card.id) && t1.card.kind === "task"
      && card1 && card1.kind === "task" && card1.source === "bot" && card1.status !== "done" && card1.status !== "dismissed");
    const t2 = await run("todo_create", { title: todoTitle, body: todoBody, priority: "high" });
    const cards2 = assistant.listCards();
    const sameTitleCards = cards2.filter((c) => c.title === todoTitle);
    const dupOk = !!(t2 && t2.ok === true && t2.duplicate === true && t2.card && card1
      && t2.card.id === card1.id && sameTitleCards.length === 1 && cards2.length === cards1.length);
    const t3 = await run("todo_create", { title: "B1 门禁待办二", priority: "low" });
    const cards3 = assistant.listCards();
    const t3Ok = !!(t3 && t3.ok === true && t3.card && card1 && t3.card.id !== card1.id
      && cards3.filter((c) => c.title === "B1 门禁待办二").length === 1 && cards3.length === cards2.length + 1);
    mark("b1-todo-create",
      !!(firstOk && dupOk && t3Ok),
      `first=${firstOk} id=${card1 ? card1.id : "?"} kind=${card1 ? card1.kind : "?"} source=${card1 ? card1.source : "?"} duplicate=${t2 && t2.duplicate} cards=${cards1.length}->${cards2.length}->${cards3.length}`);

    // 5e) note_create：进 listNotes({includeDone:true})；空/全空白 E_NOTE_EMPTY 且无副作用。
    const noteText = "B1 门禁随手记";
    const n1 = await run("note_create", { text: noteText });
    const notes1 = assistant.listNotes({ includeDone: true });
    const noteOk = !!(n1 && n1.ok === true && n1.note && n1.note.done === false && n1.note.text === noteText
      && notes1.some((n) => n.text === noteText));
    const eNoteEmpty = await rejectInfo(() => run("note_create", { text: "   " }));
    const notes2 = assistant.listNotes({ includeDone: true });
    mark("b1-note-create",
      !!(noteOk && eNoteEmpty.code === "E_NOTE_EMPTY" && notes2.length === notes1.length),
      `note=${noteOk} count=${notes1.length}->${notes2.length} empty=${eNoteEmpty.code}`);

    // 5f) 插件任务：seed 插件任务（无安装插件）→ 列出；complete/fail 各一条；宿主 pack: 不列出且不能操作；未知 id 无副作用。
    const seedA = pluginManager.addTask("b1-seed", { title: "B1 插件任务甲" });
    const seedB = pluginManager.addTask("b1-seed", { title: "B1 插件任务乙" });
    const seedC = pluginManager.addTask("b1-seed", { title: "B1 插件任务丙" });
    const hostT = pluginManager.addTask("pack:b1", { title: "B1 宿主任务" });
    if (!seedA || !seedB || !seedC || !hostT) throw new Error("pluginManager.addTask 未返回任务 id");
    const list1 = await run("plugin_task_list", {});
    const ids1 = (list1.tasks || []).map((t) => t.id);
    const list1Ok = !!(list1 && list1.ok === true && ids1.includes(seedA) && ids1.includes(seedB) && ids1.includes(seedC)
      && !ids1.includes(hostT) && (list1.tasks || []).every((t) => t.pluginId !== "pack:b1"));
    const seedRowA = (list1.tasks || []).find((t) => t.id === seedA) || null;
    const list1Shape = !!(seedRowA && seedRowA.pluginId === "b1-seed" && seedRowA.pluginName === "b1-seed"
      && seedRowA.title === "B1 插件任务甲" && seedRowA.status === "open"
      && (seedRowA.dueAt === null || typeof seedRowA.dueAt === "number"));
    const c1 = await run("plugin_task_complete", { id: seedA });
    const f1 = await run("plugin_task_fail", { id: seedB });
    const rowsAfter = pluginManager.listTasks();
    const rowA = rowsAfter.find((t) => t.id === seedA) || null;
    const rowB = rowsAfter.find((t) => t.id === seedB) || null;
    const finishOk = !!(c1 && c1.ok === true && c1.id === seedA && c1.status === "done"
      && c1.task && c1.task.status === "done" && rowA && rowA.status === "done"
      && f1 && f1.ok === true && f1.id === seedB && f1.status === "failed"
      && f1.task && f1.task.status === "failed" && rowB && rowB.status === "failed");
    const list2 = await run("plugin_task_list", {});
    const ids2 = (list2.tasks || []).map((t) => t.id);
    const list2Ok = !!(!ids2.includes(seedA) && !ids2.includes(seedB) && ids2.includes(seedC) && !ids2.includes(hostT));
    const list3 = await run("plugin_task_list", { include_done: true });
    const rows3 = (list3.tasks || []);
    const row3A = rows3.find((t) => t.id === seedA) || null;
    const row3B = rows3.find((t) => t.id === seedB) || null;
    const list3Ok = !!(row3A && row3A.status === "done" && row3B && row3B.status === "failed"
      && rows3.some((t) => t.id === seedC) && !rows3.some((t) => t.id === hostT));
    mark("b1-plugin-task-list",
      !!(list1Ok && list1Shape && list2Ok && list3Ok),
      `seed=${seedA}/${seedB}/${seedC} hostExcluded=${!ids1.includes(hostT)} shape=${list1Shape} openAfter=${ids2.join(",")} includeDone=${list3Ok}`);

    const beforeMissing = JSON.stringify(pluginManager.listTasks());
    const eHost = await rejectInfo(() => run("plugin_task_complete", { id: hostT }));
    const eMissing = await rejectInfo(() => run("plugin_task_complete", { id: "t-b1-no-such-task" }));
    const eMissingFail = await rejectInfo(() => run("plugin_task_fail", { id: "t-b1-no-such-task" }));
    const eTerminal = await rejectInfo(() => run("plugin_task_fail", { id: seedA }));
    const afterMissingRows = pluginManager.listTasks();
    const hostRowAfter = afterMissingRows.find((t) => t.id === hostT) || null;
    const missingNoSideEffect = beforeMissing !== "[]" && (() => {
      // 只比较除 seedC/seedB/seedA/hostT 之外的行数与 id 序列；上述 finish 已改写 A/B，仍应与操作前一致。
      const before = JSON.parse(beforeMissing);
      return JSON.stringify(before) === JSON.stringify(afterMissingRows);
    })();
    const hostStillOpen = !!(hostRowAfter && hostRowAfter.status === "open");
    const aStillDone = (afterMissingRows.find((t) => t.id === seedA) || {}).status === "done";
    mark("b1-plugin-task-finish",
      !!(finishOk && eHost.code === "E_PLUGIN_TASK" && hostStillOpen
        && eMissing.code === "E_PLUGIN_TASK" && eMissingFail.code === "E_PLUGIN_TASK"
        && eTerminal.code === "E_PLUGIN_TASK" && aStillDone && missingNoSideEffect),
      `complete=${c1 && c1.ok} fail=${f1 && f1.ok} host=${eHost.code}/${hostStillOpen} missing=${eMissing.code}/${eMissingFail.code} terminal=${eTerminal.code} noSideEffect=${missingNoSideEffect}`);

    // ── 6) 摘要：settings / pending.pluginTasks ──
    await waitFor(() => { try { return !!bodyPercept.section(); } catch { return false; } }, 9000);
    await wait(200);
    const snap = bodyPercept.snapshot();
    const sec = bodyPercept.section();
    const expectSettings = { quiet: true, tempoPreset: "calm", autoScene: true, frontmostApp: true, notifications: true };
    const settingsOk = !!(snap.settings && Object.keys(expectSettings).every((k) => snap.settings[k] === expectSettings[k]));
    const secSettingsOk = typeof sec === "string" && sec.includes("偏好 安静 开") && sec.includes("节奏 calm")
      && sec.includes("自动场景 开") && sec.includes("前台感知 开") && sec.includes("通知 开");
    mark("b1-summary-settings", !!(settingsOk && secSettingsOk),
      `snapshot=${JSON.stringify(snap.settings)} sectionHas=${secSettingsOk}`);

    const briefExp = assistant.brief();
    const expectCards = briefExp.pending.length;
    const expectReminders = assistant.listEvents().filter((e) => e && e.enabled !== false).length;
    const expectNotes = assistant.listNotes().length;
    const expectPluginTasks = pluginManager.listTasks().filter((t) => t && t.status === "open"
      && typeof t.pluginId === "string" && t.pluginId && !t.pluginId.startsWith("pack:")).length;
    const pendingOk = !!(snap.pending && snap.pending.cards === expectCards && snap.pending.reminders === expectReminders
      && snap.pending.notes === expectNotes && snap.pending.pluginTasks === expectPluginTasks && expectPluginTasks === 1);
    const secPendingOk = typeof sec === "string" && sec.includes(`待办 ${expectCards}`)
      && sec.includes(`随手记 ${expectNotes}`) && sec.includes("插件任务 1");
    mark("b1-summary-pending", !!(pendingOk && secPendingOk),
      `snapshot=${JSON.stringify(snap.pending)} expect=${JSON.stringify({ cards: expectCards, reminders: expectReminders, notes: expectNotes, pluginTasks: expectPluginTasks })} sectionHas=${secPendingOk}`);

    // ── 7) pet_extension_toggle：开启 poseidon-dlc → renderer ready + 指纹变化 → 同值幂等 → 未知 id 拒绝 → 禁用回去 ──
    const ext0 = extList().find((e) => e.id === "poseidon-dlc") || null;
    const fpBefore = bodySurface.fingerprint();
    state.extTouched = true;
    let enableRes = null;
    try { enableRes = await run("pet_extension_toggle", { id: "poseidon-dlc", enabled: true }); }
    catch (e) { enableRes = { ok: false, code: e && e.code, message: e && e.message }; }
    const ready1 = await petReady();
    await wait(350);
    const ext1 = extList().find((e) => e.id === "poseidon-dlc") || null;
    const fpAfter = bodySurface.fingerprint();
    let sameRes = null;
    try { sameRes = await run("pet_extension_toggle", { id: "poseidon-dlc", enabled: true }); }
    catch (e) { sameRes = { ok: false, code: e && e.code, message: e && e.message }; }
    const fpSame = bodySurface.fingerprint();
    let unknownRes = null;
    try { unknownRes = await run("pet_extension_toggle", { id: "__b1_no_such_dlc__", enabled: true }); }
    catch (e) { unknownRes = { ok: false, code: e && e.code, message: e && e.message }; }
    const fpUnknown = bodySurface.fingerprint();
    let disableRes = null;
    try { disableRes = await run("pet_extension_toggle", { id: "poseidon-dlc", enabled: false }); }
    catch (e) { disableRes = { ok: false, code: e && e.code, message: e && e.message }; }
    const ready2 = await petReady();
    await wait(350);
    const ext2 = extList().find((e) => e.id === "poseidon-dlc") || null;
    const fpDisabled = bodySurface.fingerprint();
    if (ext2 && ext2.enabled === false) state.extTouched = false;
    const extOk = !!(ext0 && ext0.enabled === false
      && enableRes && enableRes.ok === true && enableRes.enabled === true && enableRes.unchanged !== true
      && Array.isArray(enableRes.extensions) && enableRes.extensions.some((e) => e.id === "poseidon-dlc" && e.enabled === true)
      && ready1 && ext1 && ext1.enabled === true && fpAfter !== fpBefore
      && sameRes && sameRes.ok === true && sameRes.unchanged === true && fpSame === fpAfter
      && unknownRes && unknownRes.ok === false && unknownRes.code === "E_EXTENSION" && fpUnknown === fpSame
      && disableRes && disableRes.ok === true && disableRes.enabled === false && ready2
      && ext2 && ext2.enabled === false && fpDisabled !== fpAfter);
    mark("b1-extension-toggle", extOk,
      `beforeEnabled=${ext0 ? ext0.enabled : "missing"} enable=${enableRes && enableRes.ok}/${enableRes && enableRes.code || ""} ready=${ready1} enabled=${ext1 && ext1.enabled} fp=${fpBefore}->${fpAfter} same=${sameRes && sameRes.unchanged} unknown=${unknownRes && unknownRes.code} disable=${disableRes && disableRes.ok} ready2=${ready2} disabled=${ext2 && ext2.enabled} fpBackChanged=${fpDisabled !== fpAfter}`);
  } catch (error) {
    mark("b1-exception", false, error && error.stack ? error.stack : String(error));
  } finally {
    // ── 8) 清理：恢复设置 / 场景 / 心情 / 资料片 / AI 配置 / 假 SSE 服务器 ──
    const clean = { ok: true, bad: [] };
    const check = (name, cond, detail) => { if (!cond) { clean.ok = false; clean.bad.push(`${name}(${detail || ""})`); } };
    try { if (S().quiet !== initial.quiet) await run("pet_setting", { key: "quiet", value: String(initial.quiet) }); } catch (e) { check("quiet-restore", false, e && e.message); }
    try { if (S().tempoPreset !== initial.tempo) await run("pet_setting", { key: "tempoPreset", value: initial.tempo }); } catch (e) { check("tempo-restore", false, e && e.message); }
    try { if (assistant.settings.notifications !== initial.notifications) await run("assistant_setting", { key: "notifications", value: initial.notifications }); } catch (e) { check("notifications-restore", false, e && e.message); }
    try { if (assistant.settings.frontmostApp !== initial.frontmostApp) await run("assistant_setting", { key: "frontmostApp", value: initial.frontmostApp }); } catch (e) { check("frontmost-restore", false, e && e.message); }
    try { if ((assistant.brief().manual === true) !== initial.manual) assistant.clearScene(); } catch (e) { check("scene-restore", false, e && e.message); }
    try {
      const curMoodNow = assistant.brief().mood && assistant.brief().mood.manual ? assistant.brief().mood.manual : null;
      if (curMoodNow !== initial.mood) assistant.clearMood();
    } catch (e) { check("mood-restore", false, e && e.message); }
    try {
      const curExt = extList().find((e) => e.id === "poseidon-dlc") || null;
      if (curExt && curExt.enabled !== initialExtEnabled) {
        await packHost.setExtensionEnabled("poseidon-dlc", initialExtEnabled);
        await petReady();
        await wait(300);
      }
    } catch (e) { check("ext-restore", false, e && e.message); }
    try { if (server) server.close(); } catch { /* ignore */ }
    try { if (typeof restoreAi === "function") restoreAi(); } catch { /* ignore */ }
    try {
      check("quiet", S().quiet === initial.quiet, `${S().quiet}`);
      check("tempo", S().tempoPreset === initial.tempo, `${S().tempoPreset}`);
      check("notifications", assistant.settings.notifications === initial.notifications, `${assistant.settings.notifications}`);
      check("frontmostApp", assistant.settings.frontmostApp === initial.frontmostApp, `${assistant.settings.frontmostApp}`);
      check("scene", (assistant.brief().manual === true) === initial.manual, `manual=${assistant.brief().manual}`);
      const moodEnd = assistant.brief().mood && assistant.brief().mood.manual ? assistant.brief().mood.manual : null;
      check("mood", moodEnd === initial.mood, `${moodEnd}`);
      const extEnd = extList().find((e) => e.id === "poseidon-dlc") || null;
      check("extension", !!extEnd && extEnd.enabled === initialExtEnabled, `${extEnd && extEnd.enabled}`);
      let aiNow = null;
      try { aiNow = fs.readFileSync(aiFile, "utf8"); } catch { aiNow = null; }
      check("ai", aiNow === originalAi, originalAi === null ? `now=${aiNow === null ? "absent" : "present"}` : "content");
      check("rules", newHighRules().length === 0, newHighRules().map((r) => r.tool).join(","));
    } catch (e) { check("verify", false, e && e.message); }
    mark("b1-cleanup", clean.ok, clean.ok ? `quiet=${S().quiet} tempo=${S().tempoPreset} ext=${initialExtEnabled} ai=restored` : clean.bad.join(" "));
  }
}

/** 独立门禁入口（registry: ["b1", () => require("./b1.js").runB1Gate()]）。 */
function runB1Gate() {
  setTimeout(async () => {
    const ctx = gateCtx();
    const { app, fs, path, wait, log, finishGate, chatHost, pluginManager, assistant, panelWin, showPanel, win } = ctx;
    let fails = 0;
    const mark = (name, ok, detail) => {
      if (!ok) fails += 1;
      log(`[gate] B1 ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    try {
      if (!panelWin || panelWin.isDestroyed()) throw new Error("面板窗口未就绪");
      if (!win || win.isDestroyed()) throw new Error("宠物窗口未就绪");
      if (!chatHost || !chatHost.bot || !assistant || !pluginManager) throw new Error("chatHost.bot / assistant / pluginManager 未就绪");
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
        userData, path, fs, writeAi, restoreAi, aiFile, originalAi,
      });
    } catch (error) {
      mark("b1-exception", false, error && error.stack ? error.stack : String(error));
    }
    const pass = fails === 0;
    log(`[gate] B1-GATE ${pass ? "PASS" : "FAIL"} fails=${fails}`);
    finishGate(pass ? 0 : 1);
  }, 4000);
}

module.exports = { runB1Gate };
