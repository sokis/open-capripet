// gates/bot-wave3.js — Wave 3 bot gate：B3 工具/文件夹/选图、B4 回忆、F4 用量/清单/插话、F5 数据与恢复。
// 从 gates/bot.js 拆出以守住 800 行上限；只跑真宿主链路（假 provider / 假事件 / 真 IPC）。
"use strict";

async function runBotWave3Gate(d) {
  const { assistant, chatHost, routines, panelJs, waitFor, waitText, waitTextAfter, countText, wait, send, waitCard, clickApproval,
    userData, path, fs, wl, lastReq, writeAi, aiHost, shotData, port, mark, state } = d;
      // ---------- 11) Wave 3：B3 工具 / 文件夹 / 选图，B4 回忆，F4 用量 / 清单 / 插话，F5 数据与恢复 ----------
      // 11.1 B3 待办 / 提醒 / 随手记：模型真实调用工具 → AssistantService → 与面板同一份数据。
      assistant.push({ title: "W3待办甲", body: "甲正文", priority: "high" }, "internal");
      assistant.push({ title: "W3待办乙", body: "乙正文", priority: "normal" }, "internal");
      assistant.push({ title: "W3待办丙", body: "丙正文", priority: "low" }, "internal");
      const sentTodo = await send("W3待办");
      const todoReply = await waitText("完成：W3待办", 15000);
      const w3CardA = assistant.items.find((x) => x.title === "W3待办甲已改");
      const w3CardB = assistant.items.find((x) => String(x.title || "").includes("W3待办乙"));
      const w3CardC = assistant.items.find((x) => String(x.title || "").includes("W3待办丙"));
      mark("w3-todo-tools", !!(sentTodo && sentTodo.ok && todoReply && w3CardA && w3CardA.body === "新说明"
        && w3CardB && w3CardB.status === "done" && !w3CardC
        && wl().some((e) => e.tool === "todo_update") && wl().some((e) => e.tool === "todo_complete")),
        `cardA=${!!w3CardA} cardB=${w3CardB && w3CardB.status} cardC=${!!w3CardC} log=${wl().length}`);

      assistant.addEvent({ title: "W3日程甲", at: "09:30", repeat: "daily", body: "甲", scene: "work" });
      assistant.addEvent({ title: "W3日程乙", at: "11:00", repeat: "daily", body: "乙", scene: "work" });
      const w3SentRem = await send("W3提醒");
      const remReply = await waitText("完成：W3提醒", 15000);
      const evA = (assistant.events || []).find((e) => e.title === "W3日程甲已改");
      const evB = (assistant.events || []).find((e) => String(e.title || "").includes("W3日程乙"));
      mark("w3-reminder-tools", !!(w3SentRem && w3SentRem.ok && remReply && evA && evA.at === "10:15" && !evB
        && wl().some((e) => e.tool === "reminder_update") && wl().some((e) => e.tool === "reminder_delete")),
        `evA=${evA && evA.at} evB=${!!evB}`);

      const qa = assistant.quickAdd("W3随手甲");
      assistant.quickAdd("W3随手乙");
      assistant.quickAdd("W3随手丙");
      const sentNote = await send("W3随手记");
      const noteReply = await waitText("完成：W3随手记", 15000);
      const notesNow = assistant.listNotes({ includeDone: true });
      const nA = notesNow.find((n) => n.text === "W3随手甲");
      const nB = notesNow.find((n) => n.text === "W3随手乙");
      mark("w3-note-tools", !!(qa && qa.kind === "note" && qa.noteId && sentNote && sentNote.ok && noteReply
        && nA && nA.doneAt > 0 && nB && nB.doneAt > 0 && !notesNow.some((n) => String(n.text || "").includes("W3随手丙"))
        && wl().some((e) => e.tool === "note_update") && wl().some((e) => e.tool === "note_complete")),
        `notes=${notesNow.length} a=${nA && nA.doneAt} b=${nB && nB.doneAt}`);

      // 11.2 B3 用户文件夹：只在授权列表内；审批 scope 为可读文件夹名；不同文件夹要重新问；越界拒绝。
      const gateDir = path.join(userData, "gate-w3-docs");
      const gateDir2 = path.join(userData, "gate-w3-docs2");
      try { fs.rmSync(gateDir, { recursive: true, force: true }); fs.rmSync(gateDir2, { recursive: true, force: true }); } catch { /* ignore */ }
      fs.mkdirSync(gateDir, { recursive: true });
      fs.mkdirSync(gateDir2, { recursive: true });
      fs.writeFileSync(path.join(gateDir, "hello.txt"), "W3FOLDER内容", "utf8");
      try { fs.rmSync(path.join(gateDir, "escape.txt"), { force: true }); } catch { /* ignore */ }
      try { fs.symlinkSync(path.join(userData, "agent", "secret.txt"), path.join(gateDir, "escape.txt")); } catch { /* ignore */ }
      fs.writeFileSync(path.join(gateDir2, "hello2.txt"), "W3FOLDER2内容", "utf8");
      for (const f of chatHost.bot.folders.list()) {
        if (/gate-w3-docs/.test(String(f.path || ""))) chatHost.bot.folders.remove(f.id);
      }
      const addF1 = await panelJs(`window.petAPI.botFolders('add', { path: ${JSON.stringify(gateDir)} })`);
      state.folderId = addF1 && addF1.ok && addF1.folder ? addF1.folder.id : "";
      const addF2 = await panelJs(`window.petAPI.botFolders('add', { path: ${JSON.stringify(gateDir2)} })`);
      state.folder2Id = addF2 && addF2.ok && addF2.folder ? addF2.folder.id : "";
      mark("w3-folder-authorized-entry", !!(addF1 && addF1.ok && state.folderId && addF2 && addF2.ok && state.folder2Id
        && fs.existsSync(chatHost.bot.folders.file)), `f1=${state.folderId} f2=${state.folder2Id}`);

      const sentNoFolder = await send("W3越权文件夹");
      const noFolderReply = await waitText("完成：W3越权文件夹", 15000);
      mark("w3-folder-unapproved-blocked", !!(sentNoFolder && sentNoFolder.ok && noFolderReply
        && lastReq().includes("不在用户授权") && chatHost.bot.approvals.listPending().length === 0),
        lastReq().includes("不在用户授权") ? "blocked-before-approval" : "missing-block");

      const sentFolder = await send("W3文件夹");
      const fPending = await waitFor(() => chatHost.bot.approvals.listPending()
        .find((p) => p.tool === "user_folder_read" && p.scope && p.scope.value === state.folderId), 10000);
      const fCard = await waitCard();
      mark("w3-folder-approval-scope", !!(fPending && fPending.scope.label === path.basename(gateDir)
        && fCard && fCard.text.includes("仅 " + path.basename(gateDir))),
        fPending ? `label=${fPending.scope.label}` : "missing");
      const clickF = fPending ? await clickApproval("session") : false;
      const fReply = await waitText("完成：W3文件夹", 15000);
      mark("w3-folder-read-session-scope", !!(sentFolder && sentFolder.ok && clickF && fReply
        && lastReq().includes("W3FOLDER内容")
        && chatHost.bot.approvals.hasAllow("user_folder_read", { folder: state.folderId, path: "x.txt" }, "chat")
        && !chatHost.bot.approvals.hasAllow("user_folder_read", { folder: state.folder2Id, path: "x.txt" }, "chat")),
        fReply ? "read-by-folder-scope" : "missing-read");

      const sentFesc = await send("W3文件夹越界");
      const fescReply = await waitText("完成：W3文件夹越界", 15000);
      mark("w3-folder-escape-denied", !!(sentFesc && sentFesc.ok && fescReply
        && lastReq().includes("E_FOLDER_ESCAPE") && !lastReq().includes("OUTSIDE-SECRET")
        && chatHost.bot.approvals.listPending().length === 0),
        lastReq().includes("E_FOLDER_ESCAPE") ? "E_FOLDER_ESCAPE" : "missing");

      const sentF2 = await send("W3文件夹2");
      const f2Pending = await waitFor(() => chatHost.bot.approvals.listPending()
        .find((p) => p.tool === "user_folder_read" && p.scope && p.scope.value === state.folder2Id), 10000);
      const clickF2 = f2Pending ? await clickApproval("session") : false;
      const f2Reply = await waitText("完成：W3文件夹2", 15000);
      mark("w3-folder-scope-isolation", !!(sentF2 && sentF2.ok && f2Pending && clickF2 && f2Reply
        && lastReq().includes("W3FOLDER2内容")), f2Pending ? "asked-again-for-other-folder" : "missing-ask");

      // 11.3 B3 手工选图：图片能力关闭时先拒；开启后用户点允许 → 图片进模型请求。
      let pickCalls = 0;
      const pickData = shotData;
      chatHost.bot.setImagePicker(async () => {
        pickCalls += 1;
        return { ok: true, name: "gate-pick.png", data: pickData, mimeType: "image/png", width: 1, height: 1 };
      });
      writeAi({ baseUrl: `http://127.0.0.1:${port}`, features: { tools: true, images: false } });
      const sentPickOff = await send("W3选图关闭");
      const pickOffReply = await waitText("完成：W3选图关闭", 15000);
      mark("w3-image-disabled-blocked", !!(sentPickOff && sentPickOff.ok && pickOffReply && pickCalls === 0
        && chatHost.bot.approvals.listPending().length === 0 && lastReq().includes("不能读取图片")),
        `picks=${pickCalls} blocked=${lastReq().includes("不能读取图片")}`);
      writeAi({ baseUrl: `http://127.0.0.1:${port}`, features: { tools: true, images: true } });
      const pickSeen = await countText("完成：W3选图");
      const sentPick = await send("W3选图");
      const pickPending = await waitFor(() => chatHost.bot.approvals.listPending().find((p) => p.tool === "user_pick_image"), 10000);
      const pickCard = await waitCard();
      mark("w3-image-approval", !!(sentPick && sentPick.ok && pickPending && pickCard && /图片|选一张图/.test(pickCard.text)),
        pickCard ? pickCard.text.replace(/\s+/g, " ").slice(0, 90) : "missing");
      const clickPick = pickPending ? await clickApproval("once") : false;
      const pickReply = await waitTextAfter("完成：W3选图", pickSeen, 15000);
      mark("w3-image-to-model", !!(clickPick && pickReply && pickCalls === 1 && lastReq().includes(pickData)),
        `picks=${pickCalls} image=${lastReq().includes(pickData)}`);

      // 11.4 B4 记忆检索：按当前问题带出 digest 之外的事实；删除后下一轮不再出现；历史可回找。
      const flight = "CA" + (Date.now() % 100000);
      const addedFlight = assistant.memory.add({ text: `我的航班号是 ${flight}`, source: "user" });
      assistant.memory.add({ text: "我的车位在 B2", source: "user" });
      assistant.memory.add({ text: "我的工位在 18 楼", source: "user" });
      assistant.memory.add({ text: "我的杯子是蓝色", source: "user" });
      const flightId = addedFlight && addedFlight.fact ? addedFlight.fact.id : "";
      const sentRecall = await send("W3回忆 我的航班号是什么");
      const recallReply = await waitText("完成：W3回忆", 15000);
      const recallReq = lastReq();
      const recallRun = chatHost.bot.runJournal.list(1)[0];
      mark("w3-recall-memory", !!(sentRecall && sentRecall.ok && recallReply && recallReq.includes(flight)
        && recallReq.includes("只作数据参考") && recallRun && recallRun.context && recallRun.context.memory
        && (recallRun.context.memory.facts || []).includes(flightId)
        && (recallRun.context.sections || []).some((s) => s.key === "recall")),
        `flight=${flight} inReq=${recallReq.includes(flight)} idInContext=${!!flightId}`);
      assistant.memory.remove(flightId);
      const recallDelSeen = await countText("完成：W3回忆");
      const sentRecallDel = await send("W3回忆 我的航班号是什么");
      const recallDelReply = await waitTextAfter("完成：W3回忆", recallDelSeen, 15000);
      mark("w3-recall-delete-next-turn", !!(sentRecallDel && sentRecallDel.ok && recallDelReply && !lastReq().includes(flight)),
        lastReq().includes(flight) ? "still-present" : "gone-next-turn");
      const sentHist = await send("上次那件事");
      const histReply = await waitText("完成：上次那件事", 15000);
      mark("w3-recall-history", !!(sentHist && sentHist.ok && histReply
        && lastReq().includes("只作数据参考") && /(任务「|工作记录|例程「)/.test(lastReq())),
        /(任务「|工作记录|例程「)/.test(lastReq()) ? "history-recall" : "missing-history");

      // 11.5 F4：用量 / 上下文清单（真实运行回执）+ 运行中插话（steer，不另起 run）。
      const runsAtW3 = chatHost.bot.runJournal.list(200);
      const ctxRun = [...runsAtW3].reverse().find((r) => r.context && Array.isArray(r.context.files)
        && r.context.files.some((f) => f.path === "notes/gate.txt"));
      mark("w3-usage-receipt", runsAtW3.some((r) => r.source === "chat" && r.usage
        && r.usage.inputTokens > 0 && r.usage.outputTokens > 0 && r.usage.totalTokens > 0),
        `runs=${runsAtW3.length} usage=${JSON.stringify(runsAtW3[0] && runsAtW3[0].usage)}`);
      mark("w3-context-manifest", !!(ctxRun && Array.isArray(ctxRun.context.sections) && ctxRun.context.sections.length > 0),
        ctxRun ? `sections=${ctxRun.context.sections.map((s) => s.key).join(",")} files=${(ctxRun.context.files || []).length}` : "missing");
      mark("w3-scheduler-wired", !!(chatHost.bot.scheduler && typeof chatHost.bot.scheduler.stats === "function"
        && chatHost.bot.scheduler.stats().totalAcquired > 0),
        `acquired=${chatHost.bot.scheduler && chatHost.bot.scheduler.stats().totalAcquired}`);

      const runsBeforeSteer = chatHost.bot.runJournal.list(200).length;
      const sentS1 = await send("W3插话 第一句");
      const activeNow = await waitFor(() => (aiHost && aiHost.debug && aiHost.debug().active ? true : null), 4000, 30);
      await wait(200);
      const s2 = await panelJs(`window.petAPI.chatSend(${JSON.stringify("W3插话 第二句")})`);
      const steerRun = await waitFor(() => chatHost.bot.runJournal.list(200).find((r) => r.steered === 1), 20000);
      const steerReq = lastReq();
      mark("w3-steer", !!(sentS1 && sentS1.ok && activeNow && s2 && s2.steered === true && steerRun
        && chatHost.bot.runJournal.list(200).length === runsBeforeSteer + 1
        && steerReq.includes("W3插话 第一句") && steerReq.includes("W3插话 第二句")),
        `steered=${s2 && s2.steered} run=${steerRun ? steerRun.id : "missing"} runs=${runsBeforeSteer}->${chatHost.bot.runJournal.list(200).length}`);

      // 11.6 UI：数据与恢复 / 运行与授权（文件夹、用量、这一轮带了什么）。
      await panelJs(`(() => {
        const tab = document.querySelector('.tab[data-view="settings"]'); if (tab) tab.click();
        const sub = document.querySelector('.subtab[data-sub="general"]'); if (sub) sub.click();
        return true;
      })()`);
      const dataUi = await waitFor(() => panelJs(`(() => {
        const el = document.querySelector('#data-inner'); if (!el) return null;
        const t = el.innerText || '';
        return t.includes('导出备份') && t.includes('按域清理') && t.includes('不含密钥') ? { ok: true } : null;
      })()`), 5000, 100);
      mark("w3-data-ui", !!dataUi, dataUi ? "data-inner" : "missing");
      await panelJs(`(() => { const b = document.querySelector('[data-cmd="open-advanced"]'); if (b) b.click(); return !!b; })()`);
      const actUi2 = await waitFor(async () => {
        const v = await panelJs(`(() => {
          const el = document.querySelector('#activity-inner'); if (!el) return null;
          const t = el.innerText || '';
          return t.includes('可读文件夹') ? { ok: true } : null;
        })()`);
        if (!v) return null;
        await panelJs(`(() => { const b = document.querySelector('#activity-inner [data-activity-action="refresh"]'); if (b) b.click(); return !!b; })()`);
        return waitFor(() => panelJs(`(() => {
          const el = document.querySelector('#activity-inner'); if (!el) return null;
          const t = el.innerText || '';
          return t.includes('可读文件夹') && t.includes(${JSON.stringify(path.basename(gateDir))})
            && t.includes('tokens') && t.includes('这一轮带了什么') ? { ok: true } : null;
        })()`), 5000, 150);
      }, 5000, 150);
      mark("w3-activity-ui", !!(dataUi && actUi2), actUi2 ? "folders+usage+manifest" : "missing");

      // 11.7 F5：数据导出 / 导入（先校验、先备份）/ 按域清理。
      const ds = await panelJs("window.petAPI.botData('state')");
      mark("w3-data-state", !!(ds && ds.ok && Array.isArray(ds.domains) && ds.domains.length >= 10
        && Array.isArray(ds.excluded) && ds.excluded.some((x) => x && x.id === "credentials")),
        ds ? `domains=${ds.domains && ds.domains.length}` : "missing");
      const backupFile = path.join(userData, "gate-w3-backup.json");
      try { fs.rmSync(backupFile, { force: true }); } catch { /* ignore */ }
      const exp = await panelJs(`window.petAPI.botData('export', { dest: ${JSON.stringify(backupFile)} })`);
      let expText = "";
      try { expText = fs.readFileSync(backupFile, "utf8"); } catch { /* ignore */ }
      mark("w3-export-no-key-no-raw", !!(exp && exp.ok && expText.includes("xiaojie-agent-backup")
        && expText.includes("W2Webhook") && expText.includes("我的车位在 B2")
        && !expText.includes("W3待办甲") && !expText.includes("W3回忆") && !expText.includes("小桌子门禁内容")
        && !expText.includes("W3FOLDER内容") && !expText.includes("OUTSIDE-SECRET") && !expText.includes(shotData)
        && !expText.includes(pickData) && !expText.includes("credentials")),
        exp ? `bytes=${String(expText.length)} domains=${(exp.domains || []).length}` : "missing");
      assistant.memory.add({ text: "W3导入前新增", source: "user" });
      const imp = await panelJs(`window.petAPI.botData('import', { path: ${JSON.stringify(backupFile)} })`);
      let memFile = {};
      try { memFile = JSON.parse(fs.readFileSync(path.join(userData, "companion", "memory.json"), "utf8")); } catch { /* ignore */ }
      const memTexts = (memFile.facts || []).map((f) => String(f.text || ""));
      mark("w3-import-validated-backup", !!(imp && imp.ok && imp.requiresRestart === true
        && Array.isArray(imp.imported) && imp.imported.includes("memory")
        && imp.backupDir && fs.existsSync(imp.backupDir)
        && memTexts.includes("我的车位在 B2") && !memTexts.includes("W3导入前新增")),
        imp ? `imported=${(imp.imported || []).length} backup=${!!imp.backupDir}` : "missing");
      const clearRuns = await panelJs("window.petAPI.botData('clear', { domain: 'runs' })");
      const clearJobs = await panelJs("window.petAPI.botData('clear', { domain: 'jobs' })");
      const clearAuto = await panelJs("window.petAPI.botData('clear', { domain: 'automation' })");
      const clearMem = await panelJs("window.petAPI.botData('clear', { domain: 'memory' })");
      mark("w3-clear-by-domain", !!(clearRuns && clearRuns.ok && clearJobs && clearJobs.ok
        && clearAuto && clearAuto.ok && clearMem && clearMem.ok
        && chatHost.bot.runJournal.list(1).length === 0 && routines.snapshot().jobs.length === 0
        && assistant.memory.statePublic().facts.length === 0),
        `runs=${chatHost.bot.runJournal.list(1).length} jobs=${routines.snapshot().jobs.length} facts=${assistant.memory.statePublic().facts.length}`);
}

module.exports = { runBotWave3Gate };
