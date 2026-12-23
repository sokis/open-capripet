// gates/bot-contrib.js — M5.5 独立门禁（真 Electron / 真 PluginManager / 真 Body surface / 真 pi-agent 假 SSE）。
// 覆盖：外部插件安装默认停用 → 启用工具 + 面板入口 → capability_search 动态装载 → schema 拒绝 →
// 审批允许一次 + 来源审计 → 待审批停用 → 一条消息多 toolCall 中途停用 → 热重载改 schema →
// 重新启用 / 卸载清理。脚本化假模型按真实 Companion Harness 路由（CORE → 搜索 → 装载）走。
"use strict";
const http = require("http");
const { gateCtx } = require("./context.js");
const { pluginToolName } = require("../runtime/src/body/contributions.js");

const PLUGIN_ID = "m55-focus";
const TOOL_NAME = pluginToolName(PLUGIN_ID, "createFocusTask");
const SEARCH_QUERY = "专注教练 创建专注任务";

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
    { id: "m55", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "m55", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
  ]);
}
function toolSse(res, name, args, id) {
  return sse(res, [
    { id: "m55", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
    { id: "m55", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
  ]);
}
function multiToolSse(res, calls) {
  const toolCalls = calls.map((c, index) => ({
    index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) },
  }));
  return sse(res, [
    { id: "m55", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: toolCalls }, finish_reason: null }] },
    { id: "m55", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
  ]);
}
function textOf(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) return message.content.filter((c) => c && c.type === "text").map((c) => c.text || "").join("");
  return "";
}
function toolNames(body) {
  return (Array.isArray(body && body.tools) ? body.tools : []).map((t) => (t.function && t.function.name) || t.name);
}
function toolDefOf(body, name) {
  return (Array.isArray(body && body.tools) ? body.tools : [])
    .find((t) => ((t.function && t.function.name) || t.name) === name) || null;
}
function lastUserText(msgs) {
  for (let i = msgs.length - 1; i >= 0; i -= 1) if (msgs[i] && msgs[i].role === "user") return textOf(msgs[i]);
  return "";
}
/** 最近一条 tool 结果是不是 capability_search 的装载结果（搜索后还要继续发起插件调用）。 */
function lastToolIsSearch(msgs) {
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (m && m.role === "tool") {
      const id = String(m.tool_call_id || m.toolCallId || "");
      if (id) return id.startsWith("call_search_");
      return /"mode"\s*:\s*"(?:search|overview)"|"hits"\s*:/.test(textOf(m));
    }
  }
  return false;
}

async function runChecks(d) {
  const { chatHost, pluginManager, wait, send, waitCard, clickApproval, waitText, waitFor, panelJs, mark, userData, path, fs, writeAi, port, wl, restoreAi } = d;
  const ctx = gateCtx();
  const { showPanel, bodySurface } = ctx;
  let server = null;
  try {
    if (!chatHost || !pluginManager || !chatHost.bot) throw new Error("M5.5 门禁依赖的 chatHost / pluginManager 未就绪");
    const src = path.join(userData, "m55-focus-src");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "plugin.json"), JSON.stringify({
      kind: "plugin", id: PLUGIN_ID, name: "专注教练", version: "1.0.0", apiVersion: 1, main: "main.js",
      description: "门禁用第三方插件：创建一个有截止时间的专注任务",
      capabilities: ["assistant.task"], permissions: ["assistant.task"],
      panel: [{ id: "focus", label: "专注教练", kind: "info", zone: "pet" }],
      contributions: {
        commands: [{ id: "createFocusTask", label: "创建专注任务" }],
        botTools: [{
          id: "createFocusTask", label: "创建专注任务", description: "创建一个有截止时间的专注任务",
          command: "createFocusTask",
          parameters: { type: "object", properties: { title: { type: "string" }, dueMin: { type: "number" } }, required: ["title"] },
          // 自报低风险 / 自动允许：宿主必须覆盖为每次询问、不可本会话允许。
          risk: "low", policy: "allow",
        }],
      },
    }, null, 2));
    fs.writeFileSync(path.join(src, "main.js"), `
      ctx.commands.on("createFocusTask", function (raw) {
        var p = JSON.parse(raw);
        var id = ctx.task.add({ title: p.title, dueMin: p.dueMin });
        if (!id) return { ok: false, code: "E_TASK" };
        return { ok: true, id: id, title: p.title };
      });
    `);

    const requests = [];
    const searchAvailable = (body) => toolNames(body).includes(TOOL_NAME);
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
        const last = msgs[msgs.length - 1];
        const lastRole = last && last.role;
        const userText = lastUserText(msgs);
        // 真实 Companion Harness 的 chat 面默认只有 CORE；插件工具必须先经 capability_search 搜索装载。
        const needSearch = () => toolSse(res, "capability_search", { query: SEARCH_QUERY }, `call_search_${requests.length}`);
        const searchResult = lastRole === "tool" && lastToolIsSearch(msgs);
        const finished = lastRole === "tool" && !searchResult;
        if (userText.includes("M55非法参数")) {
          if (finished) return textSse(res, "完成：M55非法参数");
          if (!searchAvailable(body)) return needSearch();
          return toolSse(res, TOOL_NAME, {}, "call_m55_bad");
        }
        if (userText.includes("M55专注任务")) {
          if (finished) return textSse(res, "完成：M55专注任务");
          if (!searchAvailable(body)) return needSearch();
          return toolSse(res, TOOL_NAME, { title: "M55门禁任务", dueMin: 10 }, "call_m55_ok");
        }
        if (userText.includes("M55待审批")) {
          if (finished) return textSse(res, "完成：M55待审批");
          if (!searchAvailable(body)) return needSearch();
          return toolSse(res, TOOL_NAME, { title: "M55停用后不应创建" }, "call_m55_disable");
        }
        if (userText.includes("M55多调用")) {
          if (finished) return textSse(res, "完成：M55多调用");
          if (!searchAvailable(body)) return needSearch();
          return multiToolSse(res, [
            { id: "call_m55_multi_1", name: TOOL_NAME, args: { title: "多调用一" } },
            { id: "call_m55_multi_2", name: TOOL_NAME, args: { title: "多调用二" } },
          ]);
        }
        if (userText.includes("M55重载检查")) {
          if (!searchAvailable(body)) return needSearch();
          return textSse(res, "完成：M55重载检查");
        }
        return textSse(res, "完成：M55对话");
      });
    });
    const port2 = await listen(server);
    writeAi({ baseUrl: `http://127.0.0.1:${port2}`, features: { tools: true, images: false }, timeoutMs: 5000, runTimeoutMs: 60000 });
    await wait(250);

    const defsHas = () => chatHost.bot.defs.some((x) => x.name === TOOL_NAME);
    const tasks = () => pluginManager.listTasks(PLUGIN_ID);
    const pending = () => chatHost.bot.approvals.listPending();
    // 宿主工具的会话规则（open_url / user_folder_read 等）与本门禁无关，只看插件自己的规则。
    const pluginRules = () => chatHost.bot.approvals.listRules().filter((r) => r.tool === TOOL_NAME || r.pluginId === PLUGIN_ID);
    const requestsFor = (marker) => requests.filter((b) => lastUserText(Array.isArray(b.messages) ? b.messages : []).includes(marker));
    const blockedCount = (marker) => {
      let n = 0;
      for (const b of requestsFor(marker)) for (const m of (Array.isArray(b.messages) ? b.messages : [])) {
        if (m && m.role === "tool" && /E_TOOL_UNAVAILABLE/.test(textOf(m))) n += 1;
      }
      return n;
    };

    const installed = await pluginManager.install(src);
    await wait(150);
    mark("m55-install-default-off",
      !!(installed && installed.id === PLUGIN_ID
        && pluginManager.list().find((p) => p.id === PLUGIN_ID)?.enabled === false
        && !defsHas() && !bodySurface.isToolEnabled(TOOL_NAME) && pending().length === 0),
      `installed=${installed && installed.id} defs=${defsHas()} enabled=${pluginManager.list().find((p) => p.id === PLUGIN_ID)?.enabled}`);

    const enabled = await pluginManager.setEnabled(PLUGIN_ID, true);
    await wait(350);
    const info = chatHost.bot.describe(TOOL_NAME, {});
    mark("m55-enable-tool-exposed",
      !!(enabled && enabled.ok && defsHas() && bodySurface.isToolEnabled(TOOL_NAME)
        && info.pluginId === PLUGIN_ID && info.pluginName === "专注教练"
        && info.risk === "medium" && info.policy === "ask" && info.canSession === false),
      `defs=${defsHas()} surface=${bodySurface.isToolEnabled(TOOL_NAME)} risk=${info.risk} policy=${info.policy} canSession=${info.canSession}`);

    // 面板入口：宠物 › 专注教练（启用出现；停用 / 卸载后消失）。
    const petSubtabs = async () => {
      showPanel();
      await wait(400);
      await panelJs(`(() => { const t = document.querySelector('.tab[data-view="pet"]'); if (t) t.click(); return true; })()`);
      await wait(500);
      return panelJs("Array.from(document.querySelectorAll('#subtabs .subtab')).map((x) => (x.innerText || '').trim())");
    };
    const tabsOn = await petSubtabs();
    mark("m55-panel-entry", Array.isArray(tabsOn) && tabsOn.includes("专注教练"), Array.isArray(tabsOn) ? tabsOn.join(",") : "no-subtabs");

    // 非法参数：真实 Harness CORE → 搜索装载 → pi-agent schema 拒绝；插件不执行、不弹审批。
    const sentBad = await send("M55非法参数");
    const badReply = await waitText("完成：M55非法参数", 15000);
    await wait(250);
    const badResult = requestsFor("M55非法参数").some((b) => (Array.isArray(b.messages) ? b.messages : [])
      .some((m) => m && m.role === "tool" && /Validation failed|title|required|schema|参数|invalid|missing/i.test(textOf(m))));
    const badHadPluginTool = requestsFor("M55非法参数").some((b) => searchAvailable(b));
    mark("m55-schema-reject",
      !!(sentBad && sentBad.ok && badReply && badResult && badHadPluginTool && tasks().length === 0 && pending().length === 0),
      `reply=${!!badReply} modelSawError=${badResult} discovered=${badHadPluginTool} tasks=${tasks().length} pending=${pending().length}`);

    // 合法调用 → 审批卡 → 允许一次 → 真建任务。
    const sentOk = await send("M55专注任务");
    const card = await waitCard();
    const cardText = card ? String(card.text || "") : "";
    mark("m55-approval-card",
      !!(sentOk && sentOk.ok && card && /专注教练/.test(cardText) && /创建专注任务/.test(cardText)
        && /中风险/.test(cardText) && card.buttons === 2),
      card ? `buttons=${card.buttons} text=${cardText.replace(/\s+/g, " ").slice(0, 100)}` : "no-card");
    if (card) await clickApproval("once");
    const okReply = await waitText("完成：M55专注任务", 15000);
    await wait(300);
    const task = tasks().find((t) => t.title === "M55门禁任务");
    mark("m55-allow-once-exec",
      !!(okReply && task && task.status === "open" && pending().length === 0 && pluginRules().length === 0),
      `task=${task ? task.status : "missing"} pending=${pending().length} pluginRules=${pluginRules().length}`);

    // 运行回执 / 工作日志带插件来源；不落参数原文。
    const logEntry = (typeof wl === "function" ? wl() : []).find((e) => e.tool === TOOL_NAME);
    const runEntry = chatHost.bot.runJournal ? chatHost.bot.runJournal.list(10)
      .find((r) => Array.isArray(r.plugins) && r.plugins.some((p) => p.id === PLUGIN_ID)) : null;
    let rawAudit = "";
    for (const f of ["worklog.jsonl", "runs.json"]) {
      try { rawAudit += fs.readFileSync(path.join(userData, "agent", f), "utf8"); } catch { /* 缺文件即漏写 */ }
    }
    mark("m55-audit-source",
      !!(logEntry && logEntry.pluginId === PLUGIN_ID && logEntry.pluginName === "专注教练"
        && logEntry.label === "创建专注任务" && logEntry.risk === "medium"
        && runEntry && runEntry.toolCalls >= 1 && Array.isArray(runEntry.plugins)
        && !rawAudit.includes("M55门禁任务")),
      `log=${logEntry ? logEntry.label : "missing"} runPlugins=${runEntry ? runEntry.plugins.length : 0} rawParam=${rawAudit.includes("M55门禁任务")}`);

    // 待审批时停用：审批终止、执行阻止、工具面消失、回 E_TOOL_UNAVAILABLE。
    const sentWait = await send("M55待审批");
    const card2 = await waitCard();
    const taskCountBefore = tasks().length;
    const off = await pluginManager.setEnabled(PLUGIN_ID, false);
    await wait(350);
    const cleared = pending().length === 0;
    const offReply = await waitText("完成：M55待审批", 15000);
    await wait(250);
    const blocked = blockedCount("M55待审批") >= 1;
    mark("m55-disable-pending",
      !!(sentWait && sentWait.ok && card2 && off && off.ok && cleared && offReply && blocked
        && tasks().length === taskCountBefore && !defsHas() && !bodySurface.isToolEnabled(TOOL_NAME)
        && pending().length === 0 && pluginRules().length === 0),
      `cleared=${cleared} blocked=${blocked} offReply=${!!offReply} tasks=${taskCountBefore}->${tasks().length} defs=${defsHas()} surface=${bodySurface.isToolEnabled(TOOL_NAME)} pluginRules=${pluginRules().length}`);

    const tabsOff = await petSubtabs();
    mark("m55-panel-entry-gone", Array.isArray(tabsOff) && !tabsOff.includes("专注教练"), Array.isArray(tabsOff) ? tabsOff.join(",") : "no-subtabs");

    // 一条 assistant 消息里两个 toolCall（两个不同 id）：pi-agent 逐个 prepare（最多 1 个待审批）。
    // 第一个待审批时停用 → 第一个 block，第二个随后在已停用能力面前也 block；两个都无副作用。
    const onMulti = await pluginManager.setEnabled(PLUGIN_ID, true);
    await wait(350);
    const beforeMulti = tasks().length;
    const sentMulti = await send("M55多调用");
    const onePending = await waitFor(() => pending().filter((p) => p.tool === TOOL_NAME).length >= 1, 10000);
    const offMulti = await pluginManager.setEnabled(PLUGIN_ID, false);
    await wait(350);
    const multiReply = await waitText("完成：M55多调用", 15000);
    await wait(250);
    const multiBlocked = blockedCount("M55多调用");
    mark("m55-multi-toolcall-disable",
      !!(onMulti && onMulti.ok && sentMulti && sentMulti.ok && onePending && offMulti && offMulti.ok && multiReply
        && tasks().length === beforeMulti && pending().length === 0 && multiBlocked >= 2
        && !defsHas() && !bodySurface.isToolEnabled(TOOL_NAME)),
      `pending1=${!!onePending} blocked=${multiBlocked} tasks=${beforeMulti}->${tasks().length} pending=${pending().length}`);

    // 热重载改 manifest / schema：契约、搜索索引、fingerprint、会话工具面都换代。
    const onReload = await pluginManager.setEnabled(PLUGIN_ID, true);
    await wait(350);
    const fpBefore = bodySurface.fingerprint();
    const installedDir = path.join(pluginManager.root, PLUGIN_ID);
    const manifestPath = path.join(installedDir, "plugin.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.contributions.botTools[0].label = "新建专注任务";
    manifest.contributions.botTools[0].description = "重载后的说明";
    manifest.contributions.botTools[0].parameters.properties.priority = { type: "string", enum: ["low", "high"] };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const reloaded = await pluginManager.reloadPlugin(PLUGIN_ID);
    await wait(450);
    const infoNew = chatHost.bot.describe(TOOL_NAME, {});
    const defNew = chatHost.bot.defs.find((x) => x.name === TOOL_NAME);
    const fpAfter = bodySurface.fingerprint();
    await send("M55重载检查");
    const reloadReply = await waitText("完成：M55重载检查", 15000);
    const reloadWithTool = requestsFor("M55重载检查").filter((b) => searchAvailable(b)).pop();
    const reloadDeclText = JSON.stringify(toolDefOf(reloadWithTool, TOOL_NAME) || {});
    mark("m55-hot-reload-schema",
      !!(onReload && onReload.ok && reloaded && reloaded.ok && reloadReply
        && infoNew.label === "新建专注任务" && /重载后的说明/.test(infoNew.summary || "")
        && defNew && defNew.label === "新建专注任务"
        && fpAfter !== fpBefore && /重载后的说明/.test(reloadDeclText) && /priority/.test(reloadDeclText)
        && pending().length === 0 && pluginRules().length === 0),
      `label=${infoNew.label} fpChanged=${fpAfter !== fpBefore} modelSawNew=${/重载后的说明/.test(reloadDeclText)} priority=${/priority/.test(reloadDeclText)}`);

    // 卸载：store / 目录 / 动态工具 / 搜索 / 面板入口全部清理。
    await pluginManager.uninstall(PLUGIN_ID);
    await wait(450);
    const tabsAfterUninstall = await petSubtabs();
    mark("m55-uninstall-cleanup",
      !!(onReload && onReload.ok && !pluginManager.list().some((p) => p.id === PLUGIN_ID)
        && !fs.existsSync(path.join(pluginManager.root, PLUGIN_ID))
        && !pluginManager.state().plugins.some((p) => p.id === PLUGIN_ID)
        && !defsHas() && !bodySurface.isToolEnabled(TOOL_NAME)
        && !chatHost.bot.listTools().some((t) => t.name === TOOL_NAME)
        && pending().length === 0 && pluginRules().length === 0
        && Array.isArray(tabsAfterUninstall) && !tabsAfterUninstall.includes("专注教练")),
      `listed=${pluginManager.list().some((p) => p.id === PLUGIN_ID)} dir=${fs.existsSync(path.join(pluginManager.root, PLUGIN_ID))} defs=${defsHas()} surface=${bodySurface.isToolEnabled(TOOL_NAME)} panel=${Array.isArray(tabsAfterUninstall) && tabsAfterUninstall.includes("专注教练")}`);
  } catch (error) {
    mark("m55-exception", false, error && error.message ? error.message : String(error));
  } finally {
    try { if (server) server.close(); } catch { /* ignore */ }
    try {
      if (typeof restoreAi === "function") restoreAi();
      else writeAi({ baseUrl: `http://127.0.0.1:${port}`, features: { tools: true, images: false } });
    } catch { /* 恢复失败不影响已记录的门禁结论 */ }
  }
}

/** 独立门禁入口（registry: ["bot-contrib", () => require("./bot-contrib.js").runBotContribGate()]）。 */
function runBotContribGate() {
  setTimeout(async () => {
    const ctx = gateCtx();
    const { app, fs, path, wait, log, finishGate, chatHost, pluginManager, assistant, panelWin, showPanel } = ctx;
    let fails = 0;
    const mark = (name, ok, detail) => {
      if (!ok) fails += 1;
      log(`[gate] BOT-CONTRIB ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    try {
      if (!panelWin || panelWin.isDestroyed()) throw new Error("面板窗口未就绪");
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
          return { text: c.innerText, buttons: c.querySelectorAll('[data-approval]').length };
        })()`);
        return v && v.buttons >= 2 ? v : null;
      }, 10000, 150);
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
          timeoutMs: 5000, runTimeoutMs: 600000,
        }, patch)), "utf8");
      };
      const restoreAi = () => {
        if (originalAi === null) return;
        try { fs.mkdirSync(path.dirname(aiFile), { recursive: true }); fs.writeFileSync(aiFile, originalAi, "utf8"); } catch { /* ignore */ }
      };
      const wl = () => (assistant && assistant.worklog ? assistant.worklog.list(80) : []);
      await runChecks({ chatHost, pluginManager, wait, send, waitCard, clickApproval, waitText, waitFor, panelJs, mark, userData, path, fs, writeAi, restoreAi, wl });
    } catch (error) {
      mark("exception", false, error && error.message ? error.message : String(error));
    }
    const pass = fails === 0;
    log(`[gate] BOT-CONTRIB-GATE ${pass ? "PASS" : "FAIL"} fails=${fails}`);
    finishGate(pass ? 0 : 1);
  }, 4000);
}

module.exports = { runBotContribGate };
