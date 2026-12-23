// gates/bot.js — P3：小桌子、工具注册表、审批（拒绝/一次/本会话/撤销/超时/取消）、等待不占模型超时。
// 假 provider 只负责发起真实工具调用；走的是 chatHost.send → plugin → aiHost → pi-agent → beforeToolCall 全链路。
"use strict";
const http = require("http");
const { gateCtx } = require("./context.js");
const { runBotWave3Gate } = require("./bot-wave3.js");

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function sse(res, chunks) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function runBotGate() {
  const ctx = gateCtx();
  const { app, fs, path, panelWin, showPanel, wait, log, finishGate, chatHost, aiHost, pluginManager, assistant } = ctx;
  const panelJs = (js) => panelWin.webContents.executeJavaScript(js);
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
  // 同一句提示/回复在一轮门禁内出现多次时（或一条是另一条的前缀），waitText 会
  // 立刻命中的上一轮文本。先记出现次数，再等它增加，才算等到这一轮的新回复。
  const countText = async (needle) => {
    const t = await panelChatText();
    return t ? t.split(needle).length - 1 : 0;
  };
  const waitTextAfter = (needle, before, timeout = 15000) => waitFor(async () => {
    const t = await panelChatText();
    return t && t.split(needle).length - 1 > before ? t : null;
  }, timeout, 150);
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
  setTimeout(async () => {
    let fails = 0;
    const mark = (name, ok, detail) => {
      if (!ok) fails++;
      log(`[gate] BOT ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    let server = null;
    let savedQuietHours = null;
    try {
      if (!panelWin || panelWin.isDestroyed()) throw new Error("面板窗口未就绪");
      const requests = [];
      const bodies = [];
      const opened = [];
      if (pluginManager) await pluginManager.setEnabled("ai-companion", true);
      await wait(500);
      showPanel();
      await wait(500);
      const capOn = await panelJs("window.petAPI.capabilitySetEnabled('pet.memory', true)");
      await wait(250);
      // W2 例程/事件门禁假定随时可触发；默认 23:00–07:00 安静时段会拦下 webhook。
      // 与 assistant gate 一样临时解除，finally 原样恢复（只改本次隔离的临时 userData）。
      if (assistant && assistant.settings) {
        savedQuietHours = assistant.settings.quietHours;
        assistant.settings.quietHours = [];
      }
      chatHost.bot.setExternalOpener(async (u) => { opened.push(u); });
      const userData = app.getPath("userData");
      const secret = path.join(userData, "agent", "secret.txt");
      fs.mkdirSync(path.dirname(secret), { recursive: true });
      fs.writeFileSync(secret, "OUTSIDE-SECRET", "utf8");
      const wsRoot = chatHost.bot.workspace.root;
      fs.mkdirSync(wsRoot, { recursive: true });
      try { fs.rmSync(path.join(wsRoot, "link.txt"), { force: true }); } catch { /* ignore */ }
      fs.symlinkSync(secret, path.join(wsRoot, "link.txt"));

      const urlFor = "https://example.com/gate-bot";
      const bodyOf = (req) => new Promise((resolve) => {
        let raw = "";
        req.on("data", (c) => { raw += c; });
        req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); } });
      });
      const toolCall = (res, name, args, id = "call_gate") => sse(res, [
        { id: "chatcmpl-b", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
        { id: "chatcmpl-b", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 } },
      ]);
      const done = (res, text) => sse(res, [
        { id: "chatcmpl-b", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
        { id: "chatcmpl-b", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 } },
      ]);
      // W3：文件夹 id 在流程里才登记；fakeprovider 闭包按当前值选择。
      const w3State = { folderId: "", folder2Id: "", steps: {} };
      const w3n = (key) => { const n = w3State.steps[key] || 0; w3State.steps[key] = n + 1; return n; };

      server = http.createServer(async (req, res) => {
        if (String(req.url).includes("/api/tags")) { res.end(JSON.stringify({ models: [{ name: "gate-model" }] })); return; }
        if (String(req.url).includes("/models")) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ data: [{ id: "gate-model" }] })); return; }
        const body = await bodyOf(req);
        bodies.push(body);
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        requests.push(msgs);
        const last = msgs[msgs.length - 1];
        // OpenAI-completions：带图片的工具结果会在 tool 消息后再插一条 user 图片消息。
        const hasImageToolResult = !!(last && last.role === "user" && Array.isArray(last.content)
          && last.content.some((c) => c && (c.type === "image_url" || c.type === "image")));
        const hasToolResult = !!(last && (last.role === "tool" || hasImageToolResult));
        const textOf = (m) => (typeof m.content === "string" ? m.content
          : Array.isArray(m.content) ? m.content.filter((c) => c && (c.type === "text" || c.type === "input_text"))
            .map((c) => c.text || "").join("") : "");
        const lastUser = [...msgs].reverse().find((m) => m && m.role === "user"
          && !textOf(m).startsWith("Attached image(s) from tool result:"));
        const userText = lastUser ? textOf(lastUser) : "";
        const marker = (userText.match(/(写文件|读文件|路径逃逸|软链逃逸|建提醒|打开链接[A-Za-z0-9\u4e00-\u9fff]*)/) || [])[0] || "对话";
        const finish = () => done(res, `完成：${marker}`);
        if (userText.includes("写文件")) {
          if (!hasToolResult) return toolCall(res, "workspace_write", { path: "notes/gate.txt", content: "小桌子门禁内容" });
          return finish();
        }
        if (userText.includes("读文件")) {
          if (!hasToolResult) return toolCall(res, "workspace_read", { path: "notes/gate.txt" });
          return finish();
        }
        if (userText.includes("路径逃逸")) {
          if (!hasToolResult) return toolCall(res, "workspace_read", { path: "../../secret.txt" });
          return finish();
        }
        if (userText.includes("软链逃逸")) {
          if (!hasToolResult) return toolCall(res, "workspace_read", { path: "link.txt" });
          return finish();
        }
        if (userText.includes("建提醒")) {
          if (!hasToolResult) return toolCall(res, "reminder_create", { text: "明天 9 点提醒我开会" });
          return finish();
        }
        if (userText.includes("P4例行检查")) {
          if (!hasToolResult) return toolCall(res, "workspace_read", { path: "notes/gate.txt" });
          return done(res, "例行结果：一切正常");
        }
        if (userText.includes("P4慢活")) {
          const timer = setTimeout(() => { if (!res.writableEnded && !res.destroyed) done(res, "慢活完成"); }, 5000);
          res.on("close", () => clearTimeout(timer));
          return;
        }
        if (userText.includes("P4审批例程")) {
          if (!hasToolResult) return toolCall(res, "open_url", { url: urlFor });
          return done(res, "P4审批完成");
        }
        if (userText.includes("P5截屏")) {
          if (!hasToolResult) return toolCall(res, "screen_capture", {});
          return done(res, userText.includes("P5截屏B") ? "完成：P5截屏B" : "完成：P5截屏");
        }
        if (userText.includes("P5朗读")) return done(res, "P5朗读结果");
        if (userText.includes("P5技能任务")) {
          const toolCount = msgs.filter((m) => m && m.role === "tool").length;
          if (toolCount === 0) return toolCall(res, "open_url", { url: urlFor });
          if (toolCount === 1) return toolCall(res, "workspace_read", { path: "notes/gate.txt" });
          return done(res, "技能结果：已读");
        }
        if (userText.includes("提议技能")) {
          if (!hasToolResult) return toolCall(res, "skill_create", {
            name: "P5技能", instructions: "P5技能任务：先看看屏幕再读小桌子", tools: ["workspace_read"],
          });
          return done(res, "完成：提议技能");
        }
        if (userText.includes("提议例程")) {
          if (!hasToolResult) return toolCall(res, "routine_create", { name: "P4模型例程", prompt: "P4例行检查", trigger: "manual" });
          return done(res, "完成：提议例程");
        }
        // ---------- W3：B3 助理数据域 / 文件夹 / 选图；B4 回忆；F4 插话 ----------
        if (userText.includes("W3待办")) {
          const n = w3n("todo");
          const cards = assistant.items || [];
          const find = (t) => (cards.find((c) => String(c.title || "").includes(t)) || {}).id;
          if (n === 0) return toolCall(res, "todo_list", {});
          if (n === 1) return toolCall(res, "todo_update", { id: find("W3待办甲"), title: "W3待办甲已改", body: "新说明" });
          if (n === 2) return toolCall(res, "todo_complete", { id: find("W3待办乙") });
          if (n === 3) return toolCall(res, "todo_delete", { id: find("W3待办丙") });
          return done(res, "完成：W3待办");
        }
        if (userText.includes("W3提醒")) {
          const n = w3n("reminder");
          const evs = assistant.events || [];
          const find = (t) => (evs.find((e) => String(e.title || "").includes(t)) || {}).id;
          if (n === 0) return toolCall(res, "reminder_list", {});
          if (n === 1) return toolCall(res, "reminder_update", { id: find("W3日程甲"), title: "W3日程甲已改", at: "10:15" });
          if (n === 2) return toolCall(res, "reminder_delete", { id: find("W3日程乙") });
          return done(res, "完成：W3提醒");
        }
        if (userText.includes("W3随手记")) {
          const n = w3n("note");
          const notes = typeof assistant.listNotes === "function" ? assistant.listNotes({ includeDone: true }) : [];
          const find = (t) => (notes.find((x) => String(x.text || "").includes(t)) || {}).id;
          if (n === 0) return toolCall(res, "note_list", {});
          if (n === 1) return toolCall(res, "note_update", { id: find("W3随手甲"), done: true });
          if (n === 2) return toolCall(res, "note_complete", { id: find("W3随手乙") });
          if (n === 3) return toolCall(res, "note_delete", { id: find("W3随手丙") });
          return done(res, "完成：W3随手记");
        }
        if (userText.includes("W3越权文件夹")) {
          if (!hasToolResult) return toolCall(res, "user_folder_read", { folder: "no-such-folder", path: "a.txt" });
          return done(res, "完成：W3越权文件夹");
        }
        if (userText.includes("W3文件夹越界")) {
          if (!hasToolResult) return toolCall(res, "user_folder_read", { folder: w3State.folderId, path: "escape.txt" });
          return done(res, "完成：W3文件夹越界");
        }
        if (userText.includes("W3文件夹2")) {
          if (!hasToolResult) return toolCall(res, "user_folder_read", { folder: w3State.folder2Id, path: "hello2.txt" });
          return done(res, "完成：W3文件夹2");
        }
        if (userText.includes("W3文件夹")) {
          if (!hasToolResult) return toolCall(res, "user_folder_read", { folder: w3State.folderId, path: "hello.txt" });
          return done(res, "完成：W3文件夹");
        }
        if (userText.includes("W3选图关闭")) {
          if (!hasToolResult) return toolCall(res, "user_pick_image", {});
          return done(res, "完成：W3选图关闭");
        }
        if (userText.includes("W3选图")) {
          if (!hasToolResult) return toolCall(res, "user_pick_image", {});
          return done(res, "完成：W3选图");
        }
        if (userText.includes("W3回忆")) return done(res, "完成：W3回忆");
        if (userText.trim() === "上次那件事") return done(res, "完成：上次那件事");
        if (userText.includes("W3插话")) {
          const timer = setTimeout(() => { if (!res.writableEnded && !res.destroyed) done(res, "插话完成"); }, 900);
          res.on("close", () => clearTimeout(timer));
          return;
        }
        if (userText.includes("打开链接")) {
          if (!hasToolResult) return toolCall(res, "open_url", { url: urlFor });
          return finish();
        }
        return done(res, `完成：${marker}`);
      });
      const port = await listen(server);
      const aiFile = path.join(userData, "agent", "ai.json");
      const writeAi = (patch) => {
        fs.mkdirSync(path.dirname(aiFile), { recursive: true });
        fs.writeFileSync(aiFile, JSON.stringify(Object.assign({
          provider: "ollama", baseUrl: "http://127.0.0.1:9", model: "gate-model", agentEndpoint: "",
          timeoutMs: 5000, runTimeoutMs: 600000,
        }, patch)), "utf8");
      };
      writeAi({ baseUrl: `http://127.0.0.1:${port}` });

      const toolsSeen = () => {
        const names = [];
        for (const b of bodies) for (const t of (b.tools || [])) {
          const n = (t && t.function && t.function.name) || (t && t.name);
          if (n && !names.includes(n)) names.push(n);
        }
        return names;
      };
      const lastReq = () => JSON.stringify(requests[requests.length - 1] || {});
      const policyFile = path.join(userData, "agent", "tool-policy.json");
      const wl = () => (assistant && assistant.worklog ? assistant.worklog.list(80) : []);

      // 1) 小桌子内读写（自动允许），然后逃逸被拒。每个场景都要等真模型回复而不是只看工具返回。
      const sentWrite = await send("写文件");
      const wrote = await waitText("完成：写文件");
      mark("workspace-write", !!(sentWrite && sentWrite.ok && wrote && fs.existsSync(path.join(wsRoot, "notes", "gate.txt"))),
        fs.existsSync(path.join(wsRoot, "notes", "gate.txt")) ? "file" : "missing");
      mark("workspace-write-no-approval", chatHost.bot.approvals.listPending().length === 0, "pending=0");
      const sentRead = await send("读文件");
      const read = await waitText("完成：读文件");
      mark("workspace-read", !!(sentRead && sentRead.ok && read && lastReq().includes("小桌子门禁内容")),
        read ? "model-saw-content" : "missing");
      const names = toolsSeen();
      mark("bot-tools-exposed", ["workspace_read", "workspace_write", "workspace_list", "reminder_create", "open_url", "routine_create", "screen_capture", "skill_create"].every((n) => names.includes(n))
        && !names.some((n) => /policy/i.test(n)),
        `names=${names.join(",").slice(0, 120)}`);
      const sentEsc = await send("路径逃逸");
      const escaped = await waitText("完成：路径逃逸");
      mark("workspace-escape-denied", !!(sentEsc && sentEsc.ok && escaped && lastReq().includes("E_WORKSPACE_PATH") && !lastReq().includes("OUTSIDE-SECRET")),
        lastReq().includes("E_WORKSPACE_PATH") ? "E_WORKSPACE_PATH" : "missing");
      const sentLink = await send("软链逃逸");
      const linked = await waitText("完成：软链逃逸");
      mark("workspace-symlink-denied", !!(sentLink && sentLink.ok && linked && lastReq().includes("E_WORKSPACE_PATH") && !lastReq().includes("OUTSIDE-SECRET")),
        lastReq().includes("E_WORKSPACE_PATH") ? "E_WORKSPACE_PATH" : "missing");
      const eventsBefore = assistant.events.length;
      const sentRem = await send("建提醒");
      const reminded = await waitText("完成：建提醒");
      mark("reminder-create", !!(sentRem && sentRem.ok && reminded && assistant.events.length > eventsBefore
        && assistant.events.some((e) => /开会/.test(e.title || ""))),
        `events=${eventsBefore}->${assistant.events.length}`);

      // 2) 拒绝：open_url 在执行前等用户；拒绝后模型继续，浏览器 opener 0 次。
      const sentA = await send("打开链接A");
      const pA = await waitFor(() => chatHost.bot.approvals.listPending()[0], 10000);
      const cardA = await waitCard();
      mark("approval-pending", !!(pA && cardA && /打开链接/.test(cardA.text) && /https:\/\/example\.com\/gate-bot/.test(cardA.text)),
        cardA ? cardA.text.replace(/\s+/g, " ").slice(0, 90) : "missing");
      const clickA = pA ? await clickApproval("deny") : false;
      const afterA = await waitText("完成：打开链接A");
      mark("approval-deny-continues", !!(sentA && sentA.ok && clickA && afterA && opened.length === 0 && chatHost.bot.approvals.listPending().length === 0),
        `opened=${opened.length}`);
      await wait(250);
      mark("approval-deny-worklog", wl().some((e) => e.tool === "open_url" && e.decision === "denied" && e.risk === "medium"),
        `log=${wl().length}`);
      const denyRun = chatHost.bot.runJournal && chatHost.bot.runJournal.list(1)[0];
      mark("run-blocked-not-executed", !!(denyRun && denyRun.status === "done"
        && denyRun.toolCalls === 0 && denyRun.toolAttempts >= 1),
        denyRun ? `tools=${denyRun.toolCalls} attempts=${denyRun.toolAttempts}` : "missing");
      mark("policy-user-only", !fs.existsSync(policyFile), "no file before user grants");

      // 3) 允许一次：执行一次；下一次还要问。
      const sentB = await send("打开链接B");
      const pB = await waitFor(() => chatHost.bot.approvals.listPending()[0], 10000);
      const cardB = await waitCard();
      const clickB = pB ? await clickApproval("once") : false;
      const afterB = await waitText("完成：打开链接B");
      const firstOpened = opened.length;
      mark("approval-once", !!(sentB && sentB.ok && pB && cardB && clickB && afterB && firstOpened === 1 && opened[0] === urlFor),
        `opened=${firstOpened}`);
      const sentC = await send("打开链接C");
      const pC = await waitFor(() => (chatHost.bot.approvals.listPending().length === 1 ? true : null), 8000);
      const cardC = await waitCard();
      mark("approval-once-not-remembered", !!(pC && cardC), pC ? "asked-again" : "auto-allowed");
      if (pC) await clickApproval("deny");
      await waitText("完成：打开链接C");

      // 4) 本会话允许：写入 tool-policy.json，下一次自动执行；从面板撤销后又需要确认。
      const sentD = await send("打开链接D");
      const pD = await waitFor(() => chatHost.bot.approvals.listPending()[0], 10000);
      const cardD = await waitCard();
      const clickD = pD ? await clickApproval("session") : false;
      const afterD = await waitText("完成：打开链接D");
      let saved = null;
      try { saved = JSON.parse(fs.readFileSync(policyFile, "utf8")); } catch { saved = null; }
      mark("approval-session", !!(sentD && sentD.ok && pD && cardD && clickD && afterD && opened.length === 2
        && saved && saved.rules && saved.rules.some((r) => r.tool === "open_url" && r.scope === "session")),
        saved ? `rules=${saved.rules.length}` : "no-policy");
      const savedRule = saved && saved.rules && saved.rules.find((r) => r.tool === "open_url");
      mark("approval-session-scoped", !!(savedRule && savedRule.originKey === "chat"
        && savedRule.match && savedRule.match.kind === "host" && savedRule.match.value === "example.com"),
        savedRule ? `origin=${savedRule.originKey} host=${savedRule.match && savedRule.match.value}` : "no-rule");
      const chatAllowed = chatHost.bot.approvals.hasAllow("open_url", { url: urlFor }, "chat");
      const routineAllowed = chatHost.bot.approvals.hasAllow("open_url", { url: urlFor }, "routine:gate");
      mark("approval-origin-isolated", !!(chatAllowed && !routineAllowed), `chat=${chatAllowed} routine=${routineAllowed}`);
      const sentE = await send("打开链接E");
      const afterE = await waitText("完成：打开链接E");
      mark("approval-session-auto", !!(sentE && sentE.ok && afterE && opened.length === 3 && chatHost.bot.approvals.listPending().length === 0),
        `opened=${opened.length}`);
      const ruleUi = await waitFor(async () => {
        const v = await panelJs(`(() => {
          const b = document.querySelector('#chat-approvals [data-policy-revoke]');
          return b ? { count: document.querySelectorAll('#chat-approvals [data-policy-revoke]').length } : null;
        })()`);
        return v && v.count >= 1 ? v : null;
      }, 5000);
      let revoke = null;
      if (ruleUi) revoke = await panelJs(`(() => { const b = document.querySelector('#chat-approvals [data-policy-revoke]'); if (b) b.click(); return !!b; })()`);
      const revoked = await waitFor(() => (chatHost.bot.approvals.listRules().length === 0 ? true : null), 5000);
      mark("approval-revoke", !!(ruleUi && revoke && revoked), ruleUi ? `chips=${ruleUi.count}` : "no-ui");
      const sentF = await send("打开链接F");
      const pF = await waitFor(() => (chatHost.bot.approvals.listPending().length === 1 ? true : null), 8000);
      mark("approval-revoke-asks-again", !!(sentF && sentF.ok && pF), pF ? "card" : "missing");
      if (pF) await clickApproval("deny");
      await waitText("完成：打开链接F");

      // 5) 等待审批期间 runTimeoutMs 暂停：等 2.5s（> 1.8s 总预算）后再允许，仍然成功。
      writeAi({ baseUrl: `http://127.0.0.1:${port}`, runTimeoutMs: 1800, timeoutMs: 5000 });
      const sentW = await send("打开链接W");
      const pW = await waitFor(() => chatHost.bot.approvals.listPending()[0], 10000);
      await wait(2500);
      const wAlive = await panelJs("true").then(() => chatHost.bot.approvals.listPending().length === 1);
      const clickW = pW && wAlive ? await clickApproval("once") : false;
      const afterW = await waitText("完成：打开链接W", 15000);
      mark("approval-wait-not-counted", !!(sentW && sentW.ok && pW && wAlive && clickW && afterW && opened.length === 4),
        `alive=${wAlive} opened=${opened.length}`);
      writeAi({ baseUrl: `http://127.0.0.1:${port}`, runTimeoutMs: 600000, timeoutMs: 5000 });

      // 6) 审批超时自动拒绝（默认 10 分钟，这里缩短等待以验证同一逻辑）。
      chatHost.bot.approvals.setTimeoutMs(700);
      const sentT = await send("打开链接T");
      const pT = await waitFor(() => chatHost.bot.approvals.listPending()[0], 8000);
      const afterT = await waitText("完成：打开链接T", 15000);
      mark("approval-timeout", !!(sentT && sentT.ok && pT && afterT && opened.length === 4
        && chatHost.bot.approvals.listPending().length === 0
        && wl().some((e) => e.tool === "open_url" && e.decision === "expired")),
        `opened=${opened.length}`);
      chatHost.bot.approvals.setTimeoutMs(600000);

      // 7) 等待中取消（停止）：审批消失，不执行。
      const sentK = await send("打开链接K");
      const pK = await waitFor(() => chatHost.bot.approvals.listPending()[0], 8000);
      const cardK = await waitCard();
      if (pK) chatHost.abort();
      const gone = await waitFor(() => (chatHost.bot.approvals.listPending().length === 0 ? true : null), 5000);
      await wait(300);
      mark("approval-cancel", !!(sentK && sentK.ok && pK && cardK && gone && opened.length === 4),
        `opened=${opened.length}`);

      // ---------- P4：例程 + 后台任务（假时钟、预算、取消、审批、模型确认） ----------
      const routines = chatHost.bot && chatHost.bot.routines;
      if (!routines) throw new Error("routines manager 未装配");
      routines.stop();
      let fake = new Date(2026, 11, 18, 10, 0, 0).getTime();
      routines.setNowForTest(() => fake);
      const mainSessionFile = path.join(userData, "agent", "session.json");
      const mainBefore = fs.existsSync(mainSessionFile) ? fs.readFileSync(mainSessionFile, "utf8") : null;

      const rtAdd = routines.add({ name: "P4定时", prompt: "P4例行检查", trigger: { kind: "interval", everyMin: 5 }, enabled: true });
      const due = rtAdd.ok ? rtAdd.routine.nextDueAt : 0;
      mark("routine-add", !!(rtAdd.ok && due > fake), `due=${due - fake}ms`);
      mark("routine-not-due", routines.tick(due - 1).fired === 0, "before due");
      fake = due;
      mark("routine-fires", routines.tick(fake).fired === 1, `fake=${new Date(fake).toISOString()}`);
      const routineJob = await waitFor(() => routines.snapshot().jobs.find((j) => j.routineName === "P4定时"
        && (j.status === "done" || j.status === "failed")), 15000);
      mark("routine-run", !!(routineJob && routineJob.status === "done" && String(routineJob.text || "").includes("例行结果")),
        routineJob ? `${routineJob.status} ${String(routineJob.text || "").slice(0, 20)}` : "missing");
      await wait(300);
      const mainAfter = fs.existsSync(mainSessionFile) ? fs.readFileSync(mainSessionFile, "utf8") : null;
      mark("routine-main-transcript-untouched", mainBefore !== null && mainBefore === mainAfter,
        mainBefore === mainAfter ? "same" : "changed");
      mark("routine-result-delivered", chatHost.snapshot().messages.some((m) => /例行结果/.test(m.text || "")), "chat result");
      mark("routine-worklog", wl().some((e) => e.tool === "routine" && /P4定时/.test(e.label || "")), `log=${wl().length}`);

      const slow = routines.add({ name: "P4慢活", prompt: "P4慢活", trigger: { kind: "manual" } }).routine;
      routines.update(slow.id, { budgetMs: 1000, maxToolCalls: 2 });
      const slowRun = routines.runNow(slow.id);
      const slowStart = Date.now();
      const slowJob = slowRun.ok ? await waitFor(() => routines.snapshot().jobs.find((j) => j.id === slowRun.job.id
        && (j.status === "failed" || j.status === "done")), 12000) : null;
      mark("routine-budget", !!(slowJob && slowJob.status === "failed" && slowJob.error === "E_AI_TIMEOUT"
        && Date.now() - slowStart < 10000), slowJob ? slowJob.error : "missing");

      const cancelJob = routines.runNow(slow.id).job;
      const runningSlow = await waitFor(() => (routines.snapshot().running && routines.snapshot().running.id === cancelJob.id
        ? routines.snapshot().running : null), 4000, 60);
      const cancelResult = runningSlow ? routines.cancelJob(cancelJob.id) : null;
      const cancelledJob = await waitFor(() => routines.snapshot().jobs.find((j) => j.id === cancelJob.id
        && j.status === "cancelled"), 5000, 60);
      mark("routine-cancel", !!(runningSlow && cancelResult && cancelResult.ok && cancelledJob), runningSlow ? "aborted" : "not-running");

      chatHost.bot.approvals.setTimeoutMs(1500);
      const apRoutine = routines.add({ name: "P4审批", prompt: "P4审批例程", trigger: { kind: "manual" } }).routine;
      const apRun = routines.runNow(apRoutine.id).job;
      const waitingJob = await waitFor(() => {
        const j = routines.snapshot().jobs.find((x) => x.id === apRun.id);
        return j && j.status === "waiting_approval" ? j : null;
      }, 5000, 60);
      const apPending = chatHost.bot.approvals.listPending().find((p) => p.source === "routine");
      const apSourceUi = await waitFor(async () => {
        const t = await panelJs("(() => { const c = document.querySelector('#chat-approvals .approval-card'); return c ? c.innerText : ''; })()");
        return /来源：例程/.test(t || "") ? t : null;
      }, 4000, 100);
      mark("routine-waiting-approval", !!(waitingJob && apPending && apSourceUi), waitingJob ? "waiting_approval" : "missing");
      const apDone = await waitFor(() => routines.snapshot().jobs.find((j) => j.id === apRun.id && j.status === "done"), 9000);
      mark("routine-approval-timeout", !!(apDone && opened.length === 4), apDone ? "done-after-timeout" : "missing");
      chatHost.bot.approvals.setTimeoutMs(600000);

      const routineCount = routines.listRoutines().filter((r) => r.name === "P4模型例程").length;
      const voted = await send("提议例程");
      const pendingCreate = await waitFor(() => chatHost.bot.approvals.listPending().find((p) => p.tool === "routine_create"), 10000);
      const cardCreate = await waitCard();
      const notYetCreated = routines.listRoutines().filter((r) => r.name === "P4模型例程").length === routineCount;
      mark("routine-create-approval", !!(voted && voted.ok && pendingCreate && cardCreate && notYetCreated),
        pendingCreate ? "needs-confirmation" : "missing");
      const clickCreate = pendingCreate ? await clickApproval("once") : false;
      const createdReply = await waitText("完成：提议例程", 10000);
      const createdRoutine = await waitFor(() => routines.listRoutines().find((r) => r.name === "P4模型例程"), 5000);
      mark("routine-model-create", !!(clickCreate && createdReply && createdRoutine && createdRoutine.triggerLabel === "手动运行"),
        createdRoutine ? createdRoutine.triggerLabel : "missing");

      // ---------- P5：截屏（图片能力 + 每次审批）与自动朗读（默认关） ----------
      const shotData = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=";
      const shots = [];
      chatHost.bot.setScreenCapturer(async () => {
        shots.push(1);
        return { data: shotData, mimeType: "image/png", width: 1, height: 1 };
      });
      writeAi({ baseUrl: `http://127.0.0.1:${port}`, features: { tools: true, images: false } });
      const sentShotOff = await send("P5截屏");
      const shotOffDone = await waitText("完成：P5截屏", 15000);
      const shotOffReq = JSON.stringify(requests[requests.length - 1] || "");
      mark("screen-disabled", !!(sentShotOff && sentShotOff.ok && shotOffDone && shots.length === 0
        && chatHost.bot.approvals.listPending().length === 0 && shotOffReq.includes("图片输入")),
        `captures=${shots.length} blocked=${shotOffReq.includes("图片输入")}`);
      writeAi({ baseUrl: `http://127.0.0.1:${port}`, features: { tools: true, images: true } });
      const sentShotOn = await send("P5截屏B");
      const shotPending = await waitFor(() => chatHost.bot.approvals.listPending().find((p) => p.tool === "screen_capture"), 10000);
      const shotCard = await waitCard();
      mark("screen-approval", !!(sentShotOn && sentShotOn.ok && shotPending && shotCard
        && /截屏/.test(shotCard.text) && /主屏幕/.test(shotCard.text)),
        shotCard ? shotCard.text.replace(/\s+/g, " ").slice(0, 90) : "missing");
      const shotClick = shotPending ? await clickApproval("once") : false;
      const shotDone = await waitText("完成：P5截屏B", 15000);
      const shotReq = JSON.stringify(requests[requests.length - 1] || "");
      mark("screen-image-to-model", !!(shotClick && shotDone && shots.length === 1 && shotReq.includes(shotData)),
        shotReq.includes(shotData) ? "image-in-request" : "image-missing");

      const voiceMod = ctx.voice;
      const spoken = [];
      const realSpeak = voiceMod.speak;
      voiceMod.speak = (text) => { spoken.push(String(text)); return { ok: true, voice: "gate", rate: 180 }; };
      const vd = await panelJs("window.petAPI.voiceStatus()");
      mark("auto-read-default-off", !!(vd && vd.ok && vd.autoRead === false), `autoRead=${vd && vd.autoRead}`);
      const autoClick = await panelJs("(() => { const m = document.querySelector('#chat-more'); if (m) m.click(); const b = document.querySelector('#chat-auto-read'); if (!b) return false; b.click(); return true; })()");
      const autoOn = await waitFor(async () => {
        const v = await panelJs("window.petAPI.voiceStatus()");
        return v && v.autoRead === true ? v : null;
      }, 4000);
      mark("auto-read-toggle", !!(autoClick && autoOn), `autoRead=${autoOn && autoOn.autoRead}`);
      const sentSay = await send("P5朗读");
      const voiceReply = await waitText("P5朗读结果", 10000);
      const spoke = await waitFor(() => (spoken.some((t) => t.includes("P5朗读结果")) ? spoken.slice() : null), 3000);
      mark("auto-read-speaks", !!(sentSay && sentSay.ok && voiceReply && spoke), `spoken=${spoken.length}`);
      await panelJs("(() => { const menu = document.querySelector('#chat-menu'); const m = document.querySelector('#chat-more'); if (menu && menu.hidden && m) m.click(); const b = document.querySelector('#chat-auto-read'); if (b) b.click(); if (menu && !menu.hidden && m) m.click(); return true; })()");
      await waitFor(async () => {
        const v = await panelJs("window.petAPI.voiceStatus()");
        return v && v.autoRead === false ? v : null;
      }, 4000);
      voiceMod.speak = realSpeak;

      // ---------- P5：技能模板（模型确认前不保存；允许工具集只缩小范围） ----------
      const skillMgr = chatHost.bot.skills;
      if (!skillMgr) throw new Error("skills manager 未装配");
      const priorSkills = skillMgr.list().filter((s) => s.name === "P5技能").length;
      const sentSkill = await send("提议技能");
      const skillPending = await waitFor(() => chatHost.bot.approvals.listPending().find((p) => p.tool === "skill_create"), 10000);
      const skillCard = await waitCard();
      const skillNotYet = skillMgr.list().filter((s) => s.name === "P5技能").length === priorSkills;
      mark("skill-create-approval", !!(sentSkill && sentSkill.ok && skillPending && skillCard && skillNotYet),
        skillPending ? "needs-confirmation" : "missing");
      const clickSkill = skillPending ? await clickApproval("once") : false;
      const skillReply = await waitText("完成：提议技能", 10000);
      const createdSkill = await waitFor(() => skillMgr.list().find((s) => s.name === "P5技能"), 5000);
      mark("skill-model-create", !!(clickSkill && skillReply && createdSkill
        && createdSkill.tools.length === 1 && createdSkill.tools[0] === "workspace_read"),
        createdSkill ? createdSkill.tools.join(",") : "missing");
      let skillUse = null;
      if (createdSkill) skillUse = await panelJs(`window.petAPI.botSkills('use', { id: ${JSON.stringify(createdSkill.id)} })`);
      const skillJob = skillUse && skillUse.ok && skillUse.job ? skillUse.job : null;
      const skillDone = skillJob ? await waitFor(() => routines.snapshot().jobs.find((j) => j.id === skillJob.id
        && (j.status === "done" || j.status === "failed")), 15000) : null;
      mark("skill-use-allowed-tools", !!(skillJob && skillDone && skillDone.status === "done"
        && skillDone.source === "skill" && Array.isArray(skillDone.allowedTools)
        && skillDone.allowedTools.length === 1 && skillDone.allowedTools[0] === "workspace_read"
        && String(skillDone.text || "").includes("技能结果") && opened.length === 4),
        `use=${skillUse && skillUse.ok}/${(skillUse && skillUse.error) || ""} job=${skillJob ? skillJob.id : "no"} `
        + `done=${skillDone ? `${skillDone.status} tools=${(skillDone.allowedTools || []).join(",")}` : "missing"} opened=${opened.length}`);
      const skillReq = JSON.stringify(requests[requests.length - 1] || "");
      mark("skill-denied-tool-blocked", skillReq.includes("当前技能没有允许工具 open_url")
        && chatHost.bot.approvals.listPending().length === 0,
        skillReq.includes("当前技能没有允许工具") ? "blocked" : "missing");
      mark("skill-worklog", wl().some((e) => e.tool === "routine" && /^技能「P5技能」完成/.test(e.label || "")),
        `log=${wl().length}`);

      // 7.5) W1.0/F4：运行回执、来源、worklog 关联；runId 与原文边界。
      const allRuns = chatHost.bot.runJournal ? chatHost.bot.runJournal.list(200) : [];
      mark("runs-chat-receipt", allRuns.some((r) => r.source === "chat" && r.status === "done" && r.toolCalls > 0),
        `runs=${allRuns.length}`);
      mark("runs-routine-skill-receipt", allRuns.some((r) => r.source === "routine" && r.label === "P4定时")
        && allRuns.some((r) => r.source === "skill" && r.label === "P5技能"),
        `sources=${[...new Set(allRuns.map((r) => r.source))].join(",")}`);
      mark("runs-origin-keys", allRuns.some((r) => r.originKey === "chat")
        && allRuns.some((r) => String(r.originKey || "").startsWith("routine:"))
        && allRuns.some((r) => String(r.originKey || "").startsWith("skill:")),
        `origins=${[...new Set(allRuns.map((r) => r.originKey).filter(Boolean))].slice(0, 4).join(",")}`);
      mark("runs-approval-wait", allRuns.some((r) => r.approvalWaitMs > 0),
        `maxWait=${Math.max(0, ...allRuns.map((r) => r.approvalWaitMs || 0))}`);
      mark("worklog-runid-linked", wl().some((e) => e.runId && allRuns.some((r) => r.id === e.runId)), `log=${wl().length}`);

      // 8) 隐私：工具参数（URL/文件内容）不进工作日志，聊天/参数不进遥测。
      let wraw = "";
      try { wraw = fs.readFileSync(path.join(userData, "agent", "worklog.jsonl"), "utf8"); } catch { /* missing */ }
      mark("worklog-no-args", !!wraw && !wraw.includes("https://example.com/gate-bot") && !wraw.includes("OUTSIDE-SECRET") && !wraw.includes("小桌子门禁内容"),
        wraw ? `${wraw.length} bytes` : "missing");
      let tele = "";
      try { tele = JSON.stringify(ctx.telemetrySnapshot ? ctx.telemetrySnapshot() : {}); } catch { tele = ""; }
      mark("telemetry-no-tool-args", !tele.includes("https://example.com/gate-bot") && !tele.includes("小桌子门禁内容"), `${tele.length} bytes`);
      mark("screen-image-not-logged", !wraw.includes(shotData) && !tele.includes(shotData), `${wraw.length}/${tele.length} bytes`);
      let rraw = "";
      try { rraw = fs.readFileSync(path.join(userData, "agent", "runs.json"), "utf8"); } catch { /* missing */ }
      mark("run-journal-no-raw", !!rraw && !rraw.includes("https://example.com/gate-bot")
        && !rraw.includes("OUTSIDE-SECRET") && !rraw.includes("小桌子门禁内容") && !rraw.includes(shotData),
        rraw ? `${rraw.length} bytes` : "missing");

      // 9) W1.0：worklog 与记忆解耦；AI 停用真正停调度、拒 IPC、隐藏入口。
      await panelJs("window.petAPI.capabilitySetEnabled('pet.memory', false)");
      await wait(200);
      const wlBeforeOff = wl().length;
      const noMemSeen = await countText("完成：写文件");
      const sentNoMem = await send("写文件");
      const noMemReply = await waitTextAfter("完成：写文件", noMemSeen, 15000);
      const wlApi = await panelJs("window.petAPI.companionMemory('worklogState')");
      const memApi = await panelJs("window.petAPI.companionMemory('state')");
      mark("worklog-without-memory", !!(sentNoMem && sentNoMem.ok && noMemReply && wl().length > wlBeforeOff
        && wlApi && wlApi.ok && Array.isArray(wlApi.worklog) && wlApi.worklog.length > 0
        && memApi && memApi.error === "E_FEATURE_OFF"),
        `log=${wlBeforeOff}->${wl().length} mem=${memApi && memApi.error}`);
      await panelJs("window.petAPI.capabilitySetEnabled('pet.memory', true)");
      await wait(200);

      const advOpen = await panelJs(`(() => {
        const tab = document.querySelector('.tab[data-view="settings"]');
        if (tab) tab.click();
        const b = document.querySelector('[data-cmd="open-advanced"]');
        if (b) b.click();
        return !!(tab && b);
      })()`);
      const actUi = await waitFor(async () => {
        const v = await panelJs(`(() => {
          const el = document.querySelector('#activity-inner');
          if (!el) return null;
          const txt = el.innerText || '';
          return txt.includes('运行与授权') && txt.includes('已注册的工具')
            ? { rows: el.querySelectorAll('[data-tool-row]').length } : null;
        })()`);
        return v && v.rows === 76 ? v : null;
      }, 5000, 100);
      mark("activity-panel", !!(advOpen && actUi && actUi.rows === 76), actUi ? `tools=${actUi.rows}` : "missing");
      const runsIpc = await panelJs("window.petAPI.botRuns('state')");
      mark("runs-ipc-state", !!(runsIpc && runsIpc.ok && Array.isArray(runsIpc.runs) && runsIpc.runs.length > 0),
        runsIpc && runsIpc.runs ? `runs=${runsIpc.runs.length}` : "missing");

      const reqBeforeOff = requests.length;
      const jobsBeforeOff = routines.snapshot().jobs.length;
      await pluginManager.setEnabled("ai-companion", false);
      await wait(300);
      const offState = await panelJs("window.petAPI.botRoutines('state')");
      const offTick = routines.tick(Date.now() + 86400000);
      const advancedGone = await waitFor(async () => panelJs("!document.querySelector('#activity-inner') && !document.querySelector('#routines-inner')"), 3000, 100);
      mark("ai-disable-gates", !!(chatHost.bot.isEnabled() === false && offState && offState.error === "E_FEATURE_OFF"
        && offTick && offTick.disabled === true && offTick.fired === 0
        && requests.length === reqBeforeOff && routines.snapshot().jobs.length === jobsBeforeOff && advancedGone),
        `off=${offState && offState.error} tick=${offTick && offTick.fired} req=${reqBeforeOff}->${requests.length} ui=${advancedGone}`);
      await pluginManager.setEnabled("ai-companion", true);
      await wait(300);
      mark("ai-re-enable", chatHost.bot.isEnabled() === true, `on=${chatHost.bot.isEnabled()}`);

      // 10) Wave 2：真实宿主事件 -> 例程；每例程工具白名单；产物/重试。
      const wh = routines.add({ name: "W2Webhook", prompt: "写文件", trigger: { kind: "webhook" },
        allowedTools: ["workspace_write"], enabled: true }).routine;
      const whPush = assistant.push({ id: "gate-w2-webhook", title: "W2通知", body: "W2正文" }, "webhook");
      const whJob = await waitFor(() => routines.snapshot().jobs.find((x) => x.routineId === wh.id && x.status === "done"), 15000);
      mark("w2-webhook-event", !!(whPush && whJob && whJob.source === "event"
        && whJob.triggerLabel === "收到 webhook / 文件投递时"), whJob ? `${whJob.status} ${whJob.triggerLabel}` : "missing");
      mark("w2-routine-allowed-tools-artifacts", !!(whJob && Array.isArray(whJob.allowedTools)
        && whJob.allowedTools.length === 1 && whJob.allowedTools[0] === "workspace_write"
        && Array.isArray(whJob.artifacts) && whJob.artifacts.includes("notes/gate.txt")),
        whJob ? `tools=${(whJob.allowedTools || []).join(",")} artifacts=${(whJob.artifacts || []).join(",")}` : "missing");
      const beforeDupJobs = routines.snapshot().jobs.length;
      const whDup = assistant.push({ id: "gate-w2-webhook", title: "W2通知", body: "W2正文" }, "webhook");
      await wait(300);
      mark("w2-webhook-dedupe", whDup === false && routines.snapshot().jobs.length === beforeDupJobs,
        `dup=${whDup} jobs=${routines.snapshot().jobs.length}/${beforeDupJobs}`);
      const retry1 = routines.retryJob(whJob.id);
      const retry2 = routines.retryJob(whJob.id);
      mark("w2-retry-no-duplicate", !!(retry1 && retry1.ok && retry2 && retry2.error === "E_JOB_ACTIVE"),
        retry1 && retry1.job ? `job=${retry1.job.id}` : "no-job");
      await waitFor(() => routines.snapshot().jobs.filter((x) => x.routineId === wh.id && x.status === "done").length >= 2, 15000);

      const mailRoutine = routines.add({ name: "W2Mail", prompt: "打开链接W2", trigger: { kind: "mail" },
        allowedTools: ["workspace_read"], enabled: true }).routine;
      const mailPush = assistant.push({ id: "gate-w2-mail", kind: "mail", title: "W2邮件", body: "W2邮件正文" }, "mail");
      const mailJob = await waitFor(() => routines.snapshot().jobs.find((x) => x.routineId === mailRoutine.id && x.status === "done"), 15000);
      await wait(200);
      mark("w2-mail-event-allowlist", !!(mailPush && mailJob && lastReq().includes("当前技能没有允许工具 open_url")),
        mailJob ? `${mailJob.status} ${lastReq().includes("当前技能没有允许工具") ? "blocked" : "missing-block"}` : "missing");

      routines.add({ name: "W2Scene", prompt: "场景任务", trigger: { kind: "scene", scene: "home", cooldownSec: 0 }, enabled: true });
      assistant.emit("scene", { scene: "home", reason: "w2-gate" });
      const sceneJob = await waitFor(() => routines.snapshot().jobs.find((x) => x.routineName === "W2Scene" && x.status === "done"), 15000);
      mark("w2-scene-event", !!(sceneJob && sceneJob.source === "event"), sceneJob ? sceneJob.triggerLabel : "missing");

      routines.add({ name: "W2Weather", prompt: "天气任务", trigger: { kind: "weather", weather: "rain" }, enabled: true });
      assistant.emit("brief", { ...assistant.brief(), weather: null });
      const oldWeather = assistant.settings.weather;
      const baseBrief = assistant.brief();
      assistant.settings.weather = true;
      assistant.emit("brief", { ...baseBrief, weather: { ...(baseBrief.weather || {}), rain: true, snow: false, storm: false,
        wind: 0, stale: false, summary: "雨" } });
      assistant.settings.weather = oldWeather;
      const weatherJob = await waitFor(() => routines.snapshot().jobs.find((x) => x.routineName === "W2Weather" && x.status === "done"), 15000);
      mark("w2-weather-event", !!(weatherJob && weatherJob.source === "event"), weatherJob ? weatherJob.triggerLabel : "missing");

      routines.add({ name: "W2TaskDue", prompt: "到期任务", trigger: { kind: "task_due" }, enabled: true });
      const tdRes = chatHost.bot.automation.emitEvent({ kind: "task_due", id: "gate-w2-task-due",
        at: Date.now(), label: "gate 任务到期" });
      const tdJob = await waitFor(() => routines.snapshot().jobs.find((x) => x.routineName === "W2TaskDue" && x.status === "done"), 15000);
      mark("w2-task-due-event", !!(tdRes && tdRes.fired === 1 && tdJob && tdJob.source === "event"),
        tdJob ? `fired=${tdRes.fired} ${tdJob.triggerLabel}` : "missing");

      await runBotWave3Gate({ assistant, chatHost, routines, panelJs, waitFor, waitText, waitTextAfter, countText, wait, send, waitCard, clickApproval,
        userData, path, fs, wl, lastReq, writeAi, aiHost, shotData, port, mark, state: w3State });
    } catch (e) {
      mark("exception", false, e && e.message ? e.message : String(e));
    } finally {
      try {
        if (savedQuietHours !== null && assistant && assistant.settings) assistant.settings.quietHours = savedQuietHours;
      } catch { /* 清理失败不影响门禁结论 */ }
      try { if (server) server.close(); } catch { /* ignore */ }
    }
    const pass = fails === 0;
    log(`[gate] BOT-GATE ${pass ? "PASS" : "FAIL"} fails=${fails}`);
    finishGate(pass ? 0 : 1);
  }, 4000);
}

module.exports = { runBotGate };
