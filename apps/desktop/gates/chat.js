// gates/chat.js — 第 29 项门禁：面板聊天 → pi agent（单会话）→ 假 Ollama / 假 pi agent → 真实移动。
"use strict";
const http = require("http");
const { gateCtx } = require("./context.js");

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function sse(res, chunks) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function runChatGate() {
  const { app, fs, path, win, panelWin, showPanel, screen, wait, log, finishGate, telemetrySnapshot, voice, quickAsk, agentHost, aiHost, chatHost, pluginManager, assistant, petWindow } = gateCtx();
  setTimeout(async () => {
    let fails = 0;
    const mark = (name, ok, detail) => {
      if (!ok) fails++;
      log(`[gate] CHAT ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const servers = [];
    const aiFile = () => path.join(app.getPath("userData"), "agent", "ai.json");
    const writeAi = (patch) => {
      fs.mkdirSync(path.dirname(aiFile()), { recursive: true });
      fs.writeFileSync(aiFile(), JSON.stringify(Object.assign({
        ollamaBaseUrl: "http://127.0.0.1:9", model: "gate-model", agentEndpoint: "", timeoutMs: 5000,
      }, patch)), "utf8");
    };
    const bodyOf = (req) => new Promise((resolve) => {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); } });
    });
    const petPos = () => {
      // 气泡带会把窗口顶边临时抬高；宠物几何必须读稳定的 petRect，不能读 win.getBounds()。
      try { const b = (petWindow && petWindow.petRect && petWindow.petRect()) || win.getBounds(); return { x: b.x, y: b.y }; } catch { return null; }
    };
    const panelText = async () => {
      try {
        return await panelWin.webContents.executeJavaScript(
          "document.querySelector('#chat-log') ? document.querySelector('#chat-log').innerText : ''");
      } catch { return ""; }
    };
    const waitText = async (needle, ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const text = await panelText();
        if (text.includes(needle)) return text;
        await wait(200);
      }
      return "";
    };
    const waitFor = async (pred, timeout = 9000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const v = pred();
        if (v) return v;
        await wait(120);
      }
      return null;
    };
    const waitForAsync = async (pred, timeout = 9000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const v = await pred();
        if (v) return v;
        await wait(150);
      }
      return null;
    };
    const petDbg = async () => {
      try { return await win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null"); } catch { return null; }
    };
    const petBubble = async () => {
      try {
        return await win.webContents.executeJavaScript(
          "window.__petDebug ? (window.__petDebug().bubbleText || '') : ''");
      } catch { return ""; }
    };
    const send = async (text) => {
      showPanel();
      await wait(400);
      await panelWin.webContents.executeJavaScript(`
        document.querySelector('.tab[data-view="care"]').click();
        var sub = document.querySelector('.subtab[data-sub="chat"]');
        if (sub) sub.click();
        true;
      `);
      await wait(300);
      return panelWin.webContents.executeJavaScript(`window.petAPI.chatSend(${JSON.stringify(text)})`);
    };

    try {
      if (!panelWin || panelWin.isDestroyed()) throw new Error("面板窗口未就绪");
      // AI 伙伴是可选内置插件（默认轻量档关闭）；门禁显式启用后再验证聊天与工具链。
      if (pluginManager) await pluginManager.setEnabled("ai-companion", true);
      await wait(400);
      // 打开对话：停住安顿并看向使用者（不是看向面板），不继续漫游。
      showPanel();
      await wait(600);
      const opened = await waitForAsync(async () => {
        const d = await petDbg();
        // 打开面板时如果正播一个 look_* 微动作，settleTowardUser 可能还要等它收完；
        // 这里等它真正安顿下来（仍要求 roamPaused），不再在拍到的第一帧上碰运气。
        return d && d.chatBeat === "open" && d.roamPaused
          && d.state !== "look_left" && d.state !== "look_right" ? d : null;
      }, 6000);
      const openSeen = opened || await petDbg();
      mark("chat-open", !!(opened && opened.roamPaused && opened.state !== "look_left" && opened.state !== "look_right"),
        openSeen ? `beat=${openSeen.chatBeat} paused=${openSeen.roamPaused} state=${openSeen.state}` : "missing");

      // 听拍：直接驱动 sent，确认渲染器进入 listening 并停住漫游。
      await win.webContents.executeJavaScript(`
        (function () {
          var rt = window.PetRuntime;
          if (!rt || !rt.applyChatBeat) return false;
          rt.applyChatBeat("sent");
          return true;
        })()
      `);
      await wait(200);
      const listening = await petDbg();
      mark("chat-listening-renderer",
        !!(listening && listening.chatBeat === "listening" && listening.roamPaused),
        listening ? `beat=${listening.chatBeat} paused=${listening.roamPaused}` : "missing");
      // 想拍不得做成左右张望循环。直接驱动渲染器节拍，不依赖模型快慢。
      await win.webContents.executeJavaScript("window.PetRuntime && window.PetRuntime.applyChatBeat && window.PetRuntime.applyChatBeat('thinking')");
      await wait(1600);
      const thinking = await petDbg();
      mark("chat-thinking", !!(thinking && thinking.chatBeat === "thinking" && !thinking.chatBeatTimer
        && thinking.state !== "look_left" && thinking.state !== "look_right"),
        thinking ? `beat=${thinking.chatBeat} timer=${thinking.chatBeatTimer} state=${thinking.state}` : "missing");
      mark("chat-think-bubble",
        !!(thinking && /嗯…我想想|让我理一下|我在听|稍等，我组织下/.test(thinking.bubbleText || "")),
        thinking ? `bubble=${JSON.stringify(thinking.bubbleText || "")}` : "missing");
      await win.webContents.executeJavaScript("window.PetRuntime && window.PetRuntime.applyChatBeat && window.PetRuntime.applyChatBeat('open')");

      const requests = [];
      let target = null;
      let lastAuth = "";
      // 假 Ollama：OpenAI 兼容 + SSE（pi-ai 固定 stream:true）。
      const ollama = http.createServer(async (req, res) => {
        if (String(req.url).includes("/api/tags")) {
          res.end(JSON.stringify({ models: [{ name: "gate-model" }] }));
          return;
        }
        if (String(req.url).includes("/models")) {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ data: [{ id: "gate-model" }] }));
          return;
        }
        if (req.headers.authorization) lastAuth = String(req.headers.authorization);
        const body = await bodyOf(req);
        const msgs = body.messages || [];
        requests.push(msgs);
        // 只看本轮：历史里只要有旧的 tool 消息，全量判断会让后续轮永远不再调用工具。
        const lastMsg = msgs[msgs.length - 1];
        const hasToolResult = !!(lastMsg && lastMsg.role === "tool");
        const lastUser = [...msgs].reverse().find((m) => m.role === "user");
        const wantsInteract = !!(lastUser && JSON.stringify(lastUser.content || "").includes("互动"));
        const userText = lastUser ? (typeof lastUser.content === "string"
          ? lastUser.content : JSON.stringify(lastUser.content || "")) : "";
        const delayed = (ms, fn) => {
          const timer = setTimeout(() => {
            if (!res.writableEnded && !res.destroyed) fn();
          }, ms);
          res.on("close", () => clearTimeout(timer));
        };
        // P1：快速直答、慢回复（取消用）、两段（单请求超时用）。
        if (userText.includes("直答")) {
          sse(res, [
            { id: "chatcmpl-d", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: "直答完成" }, finish_reason: null }] },
            { id: "chatcmpl-d", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
          ]);
          return;
        }
        if (userText.includes("慢等")) {
          delayed(12000, () => sse(res, [
            { id: "chatcmpl-s", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: "慢回复到了" }, finish_reason: null }] },
            { id: "chatcmpl-s", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
          ]));
          return;
        }
        if (userText.includes("两段")) {
          if (!hasToolResult) {
            delayed(1800, () => sse(res, [
              { id: "chatcmpl-t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_q", type: "function", function: { name: "pet_query", arguments: "{}" } }] }, finish_reason: null }] },
              { id: "chatcmpl-t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
            ]));
          } else {
            delayed(1800, () => sse(res, [
              { id: "chatcmpl-t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: "两段完成" }, finish_reason: null }] },
              { id: "chatcmpl-t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
            ]));
          }
          return;
        }
        if (userText.includes("自定义端点")) {
          sse(res, [
            { id: "chatcmpl-c", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: "自定义端点完成" }, finish_reason: null }] },
            { id: "chatcmpl-c", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
          ]);
          return;
        }
        if (userText.includes("记忆提议")) {
          if (!hasToolResult) {
            sse(res, [
              { id: "chatcmpl-m", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_mem", type: "function", function: { name: "bot_remember", arguments: JSON.stringify({ text: "用户喜欢青柠", kind: "preference" }) } }] }, finish_reason: null }] },
              { id: "chatcmpl-m", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
            ]);
          } else {
            sse(res, [
              { id: "chatcmpl-m", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: "我想记住这件事，等你确认。" }, finish_reason: null }] },
              { id: "chatcmpl-m", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
            ]);
          }
          return;
        }
        if (userText.includes("记忆回顾")) {
          sse(res, [
            { id: "chatcmpl-mr", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: "记忆回顾完成" }, finish_reason: null }] },
            { id: "chatcmpl-mr", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
          ]);
          return;
        }
        if (!hasToolResult) {
          if (wantsInteract) {
            sse(res, [
              { id: "chatcmpl-i", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_i", type: "function", function: { name: "pet_interact", arguments: JSON.stringify({ type: "click" }) } }] }, finish_reason: null }] },
              { id: "chatcmpl-i", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
            ]);
            return;
          }
          // 水平偏移 ~180px 且夹在工作区内：足够看出移动，又能在 12s 内走到。
          const wa = screen.getDisplayMatching((petWindow && petWindow.petRect && petWindow.petRect()) || win.getBounds()).workArea;
          const p = petPos() || { x: wa.x + wa.width / 2, y: wa.y + wa.height / 2 };
          const clampX = (v) => Math.min(wa.x + wa.width - 24, Math.max(wa.x + 24, v));
          const y = Math.round(Math.min(wa.y + wa.height - 24, Math.max(wa.y + 24, p.y + 50)));
          const dirs = p.x < wa.x + wa.width / 2 ? [1, -1] : [-1, 1];
          const tx = dirs.map((d) => clampX(p.x + d * 180)).find((v) => Math.abs(v - p.x) >= 120) ?? clampX(p.x + 180);
          target = { x: Math.round(tx), y };
          sse(res, [
            { id: "chatcmpl-1", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "pet_move", arguments: JSON.stringify(target) } }] }, finish_reason: null }] },
            { id: "chatcmpl-1", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
          ]);
        } else {
          const text = wantsInteract ? "门禁回复：互动完成" : "门禁回复：我挪过去了。马上就到。";
          sse(res, [
            { id: "chatcmpl-2", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
            { id: "chatcmpl-2", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
          ]);
        }
      });
      servers.push(ollama);
      const ollamaPort = await listen(ollama);

      writeAi({ ollamaBaseUrl: `http://127.0.0.1:${ollamaPort}` });
      const beatBase = chatHost && chatHost.debug ? chatHost.debug().beats.length : 0;
      const r1 = await send("门禁：往右下走一点");
      mark("send-accepted", !!(r1 && r1.ok), JSON.stringify(r1));
      const afterSend = await waitForAsync(() => {
        const beats = chatHost && chatHost.debug ? chatHost.debug().beats.slice(beatBase) : [];
        return beats.some((b) => b && b.name === "sent") ? { beats } : null;
      }, 4000);
      mark("chat-listening", !!(afterSend && afterSend.beats.length),
        afterSend ? `host sent beats=${afterSend.beats.map((b) => b.name).join(",")}` : "missing");
      const reply1 = await waitText("门禁回复：我挪过去了", 25000);
      mark("chat-reply", !!reply1, reply1 ? "seen" : "missing");
      // 面板开着时全文只在面板；头顶允许首句摘要，但不得复读第二句。
      let head = "";
      const echoEnd = Date.now() + 2500;
      while (Date.now() < echoEnd) {
        const t = await petBubble();
        if (t && t.includes("我挪过去了")) { head = t; break; }
        await wait(200);
      }
      mark("panel-summary", !!head && !head.includes("马上就到"),
        head ? `head=${JSON.stringify(head.slice(0, 40))}` : "missing");
      // 面板流式：同 id 的 delta 就地增长，最终消息替换 partial，不产生第二条气泡。
      panelWin.webContents.send("chat:delta", { id: "gate-delta", role: "assistant", text: "流式第一段" });
      await wait(300);
      const part = await panelWin.webContents.executeJavaScript(`(() => {
        const els = [...document.querySelectorAll('.chat-msg.assistant')];
        const last = els[els.length - 1];
        return { count: els.length, text: last ? last.textContent : '', streaming: !!(last && last.classList.contains('streaming')) };
      })()`);
      panelWin.webContents.send("chat:stream", { id: "gate-delta", role: "assistant", text: "流式第一段，完整回复" });
      await wait(300);
      const fin = await panelWin.webContents.executeJavaScript(`(() => {
        const els = [...document.querySelectorAll('.chat-msg.assistant')];
        const last = els[els.length - 1];
        return { count: els.length, text: last ? last.textContent : '', streaming: !!(last && last.classList.contains('streaming')) };
      })()`);
      mark("chat-delta-inplace",
        part.streaming && part.text.includes("流式第一段") &&
        fin.count === part.count && !fin.streaming && fin.text.includes("完整回复"),
        `part=${JSON.stringify(part)} fin=${JSON.stringify(fin)}`);
      // 回复到达不等于走完：轮询窗口位置，与 pet-drive 门禁同一容差。
      const arrived = await waitFor(() => {
        const p = petPos();
        return p && target && Math.hypot(p.x - target.x, p.y - target.y) < 40 ? p : null;
      }, 12000);
      mark("tool-move", !!arrived, arrived ? `at=${JSON.stringify(arrived)}` : `target=${JSON.stringify(target)}`);
      // 回复落地后回到 open：面板还开着，但不在听/想回合中；短暂安顿后自主漫游应恢复。
      const idleRoam = await waitForAsync(async () => {
        const d = await petDbg();
        return d && d.chatBeat === "open" && !d.roamPaused ? d : null;
      }, 8000);
      mark("chat-idle-roam-open", !!idleRoam,
        idleRoam ? `beat=${idleRoam.chatBeat} paused=${idleRoam.roamPaused}` : "still-paused");

      // 伴聊互动工具曾经落到 E_TOOL_UNKNOWN：现在必须真的走宿主的互动回调。
      await send("门禁：跟我们互动一下");
      const replyI = await waitText("门禁回复：互动完成", 25000);
      const qI = agentHost && agentHost.petControl ? agentHost.petControl.query() : null;
      // 用宿主自己的互动记录验证：移动的 arrived 回执会覆盖 driving.mode，
      // lastInteract 只由 interact 分支写入，能证明工具真的调到了宿主回调。
      mark("pet-interact",
        !!(replyI && qI && qI.lastInteract && qI.lastInteract.kind === "click"),
        `${replyI ? "reply" : "missing"} lastInteract=${JSON.stringify(qI && qI.lastInteract)}`);

      // 单会话：第二轮请求里应带第一轮 user/assistant。
      await send("门禁：还记得刚才吗");
      await waitText("门禁回复：我挪过去了", 25000);
      const lastReq = requests[requests.length - 1] || [];
      const hasUser = lastReq.some((m) => m.role === "user" && JSON.stringify(m.content).includes("往右下走一点"));
      const hasAssistant = lastReq.some((m) => m.role === "assistant");
      mark("session-continuity", !!(hasUser && hasAssistant), `messages=${lastReq.length}`);

      // 假 pi agent：配置后优先走外部桥（JSON，非流式）。
      const agentServer = http.createServer(async (req, res) => {
        const body = await bodyOf(req);
        res.end(JSON.stringify({
          text: "pi agent 已回填",
          steps: [{ tool: "pet.query", ok: true, seen: body.tools === true }],
        }));
      });
      servers.push(agentServer);
      const agentPort = await listen(agentServer);
      writeAi({ ollamaBaseUrl: `http://127.0.0.1:${ollamaPort}`, agentEndpoint: `http://127.0.0.1:${agentPort}/run` });
      await send("门禁：走 agent");
      const reply2 = await waitText("pi agent 已回填", 20000);
      mark("agent-bridge", !!reply2, reply2 ? "seen" : "missing");

      // 快捷输入场景：面板收起后，主回复要在头顶说一次（面板开着则只留面板）。
      panelWin.hide();
      await wait(300);
      await win.webContents.executeJavaScript("window.petAPI.chatSend('门禁：快捷说一句')");
      const quickBubble = await waitForAsync(async () => {
        const t = await petBubble();
        return t && t.includes("pi agent 已回填") ? t : null;
      }, 15000);
      mark("bubble-say", !!quickBubble, quickBubble ? quickBubble.slice(0, 40) : "missing");

      // Ollama 不可用：面板给出明确提示，不崩。
      // 现在才取已关闭端口：若在 agentServer 启动前取，它可能被系统复用到那个端口，
      // 「服务挂了」就会打到一个还活着的 server 上，成为偶发假失败。
      const deadServer = http.createServer(() => {});
      const deadPort = await listen(deadServer);
      deadServer.close();
      writeAi({ ollamaBaseUrl: `http://127.0.0.1:${deadPort}` });
      await send("门禁：服务挂了");
      const reply3 = await waitText("E_AI_DOWN", 15000);
      mark("ollama-down", !!reply3, reply3 ? "seen" : "missing");

      // 非本机地址被拒。
      writeAi({ ollamaBaseUrl: "http://10.1.2.3:11434" });
      await send("门禁：外网地址");
      const reply4 = await waitText("E_AI_ENDPOINT", 15000);
      mark("local-only", !!reply4, reply4 ? "seen" : "missing");

      // 语音：TTS 用 output 模式写文件（不发声）；STT 未装时状态与按钮都要正确。
      const aiff = path.join(app.getPath("userData"), "gate-voice.aiff");
      const tts = voice ? voice.speak("门禁语音", { output: aiff }) : { ok: false };
      const ttsFile = await waitFor(() => {
        try { return fs.statSync(aiff).size > 1024 ? true : null; } catch { return null; }
      }, 15000);
      mark("tts-output", !!(tts && tts.ok && ttsFile), `ok=${!!(tts && tts.ok)} size=${ttsFile ? ">1KB" : "missing"}`);
      const vst = voice ? await voice.status() : { ok: false };
      let micDisabled = null;
      try {
        micDisabled = await panelWin.webContents.executeJavaScript(
          "document.querySelector('#chat-mic') ? document.querySelector('#chat-mic').disabled : null");
      } catch { micDisabled = null; }
      // 断言「状态与按钮一致」而不是「一定没装」：装了 whisper 的机器同样应 PASS。
      mark("stt-detect", !!(vst.ok && micDisabled === !vst.whisper),
        `whisper=${vst.whisper} micDisabled=${micDisabled}`);

      // 快捷输入：覆盖层能唤起且输入框就绪（快捷键本身是系统级，不在门禁测）。
      if (quickAsk) {
        try { app.focus({ steal: true }); } catch { /* 无法抢焦点时仍按下面轮询判断 */ }
        await wait(150);
        quickAsk.show();
        // 覆盖层是聚焦型窗口：轮询到可见即可，不用固定 sleep 去赌窗口焦点。
        let qaVisible = false;
        const qaEnd = Date.now() + 1500;
        while (Date.now() < qaEnd) {
          if (quickAsk.isVisible()) { qaVisible = true; break; }
          await wait(50);
        }
        let hasInput = false;
        try {
          hasInput = await quickAsk.getWin().webContents.executeJavaScript("!!document.querySelector('#q')");
        } catch { hasInput = false; }
        quickAsk.hide();
        mark("quickask", !!(qaVisible && hasInput), `visible=${qaVisible} input=${hasInput}`);
      }

      // ---------- 模型接入：设置页、Key 只写不读、自定义端点、云端同意 ----------
      // 启动/未进设置通用时不得初始化 AI 设置（那会读 ai.json 与凭据，触发钥匙串授权）。
      const lazyAi = await panelWin.webContents.executeJavaScript(`(() => {
        const el = document.querySelector('#ai-models-inner');
        return el ? { present: true, children: el.children.length } : { present: false, children: -1 };
      })()`);
      mark("ai-settings-lazy", !!(lazyAi && lazyAi.present && lazyAi.children === 0), JSON.stringify(lazyAi));
      showPanel();
      await wait(400);
      await panelWin.webContents.executeJavaScript(`
        document.querySelector('.tab[data-view="settings"]').click();
        var sub = [...document.querySelectorAll('.subtab')].find((x) => x.dataset.sub === 'general');
        if (sub) sub.click();
        true;
      `);
      await wait(400);
      const aiUi = await waitForAsync(async () => {
        const v = await panelWin.webContents.executeJavaScript(`(() => {
          const sel = document.querySelector('#am-provider');
          if (!sel) return null;
          return {
            options: [...sel.options].map((o) => o.value),
            hasSave: !!document.querySelector('[data-ai-cmd="save"]')
          };
        })()`);
        return v && v.options.length ? v : null;
      }, 6000);
      const wantProviders = ["deepseek", "moonshotai-cn", "minimax-cn", "openai", "custom", "ollama"];
      mark("ai-config-ui",
        !!(aiUi && wantProviders.every((p) => aiUi.options.includes(p)) && aiUi.hasSave),
        aiUi ? aiUi.options.join(",") : "missing");

      const gateKey = `sk-gate-${Date.now()}-abcd`;
      const setCustom = await panelWin.webContents.executeJavaScript(
        `window.petAPI.aiConfigSet(${JSON.stringify({
          provider: "custom", model: "gate-model", baseUrl: `http://127.0.0.1:${ollamaPort}/v1`, consent: false,
        })})`);
      mark("ai-config-set", !!(setCustom && setCustom.ok),
        setCustom && setCustom.config
          ? `provider=${setCustom.config.provider} model=${setCustom.config.model}` : "failed");
      const setKey = await panelWin.webContents.executeJavaScript(
        `window.petAPI.aiKeySet("custom", ${JSON.stringify(gateKey)})`);
      mark("ai-key-set", !!(setKey && setKey.ok && setKey.hasKey),
        setKey ? `hasKey=${!!setKey.hasKey} persistent=${!!setKey.persistent}` : "failed");
      const cfgView = await panelWin.webContents.executeJavaScript("window.petAPI.aiConfigGet()");
      const keyLeak = JSON.stringify(cfgView || {}).includes(gateKey);
      mark("ai-key-not-readable",
        !!(cfgView && cfgView.ok && cfgView.config && cfgView.config.hasKey && !keyLeak),
        keyLeak ? "leak" : "hidden");
      const modelList = await panelWin.webContents.executeJavaScript(
        "window.petAPI.aiModels('custom')");
      mark("ai-models-list",
        !!(modelList && modelList.ok && (modelList.models || []).some((m) => m.id === "gate-model")),
        modelList ? JSON.stringify((modelList.models || []).map((m) => m.id)) : "failed");
      await send("门禁：自定义端点回一句");
      const customReply = await waitText("自定义端点完成", 25000);
      mark("ai-custom-provider-chat", !!customReply, customReply ? "seen" : "missing");
      mark("ai-custom-key-sent", /^Bearer sk-gate-/.test(lastAuth),
        lastAuth ? "Authorization: Bearer <redacted>" : "missing");

      // 云端未同意：必须在模型请求之前被挡住，插件把 E_AI_CONSENT 变成人话。
      const cloudKey = `sk-cloud-${Date.now()}-wxyz`;
      await panelWin.webContents.executeJavaScript(
        `window.petAPI.aiConfigSet(${JSON.stringify({
          provider: "deepseek", model: "deepseek-chat", consent: false,
        })})`);
      await panelWin.webContents.executeJavaScript(
        `window.petAPI.aiKeySet("deepseek", ${JSON.stringify(cloudKey)})`);
      await send("门禁：云端未同意");
      const consentReply = await waitText("E_AI_CONSENT", 15000);
      mark("ai-cloud-consent", !!consentReply, consentReply ? "seen" : "missing");
      const cloudView = await panelWin.webContents.executeJavaScript("window.petAPI.aiConfigGet()");
      mark("ai-cloud-key-hidden", !JSON.stringify(cloudView || {}).includes(cloudKey),
        JSON.stringify(cloudView || {}).includes(cloudKey) ? "leak" : "hidden");

      // 聊天内容不进遥测：确认有 chat.turn 记录，且不含唯一串。
      const secret = `门禁机密-${Date.now()}`;
      writeAi({ ollamaBaseUrl: `http://127.0.0.1:${ollamaPort}` });
      await send(secret);
      await waitText("门禁回复：我挪过去了", 25000);
      await wait(600);
      const snap = telemetrySnapshot ? telemetrySnapshot() : null;
      const blob = JSON.stringify(snap || {});
      const hasTurn = blob.includes("chat.turn");
      mark("no-telemetry-leak", hasTurn && !blob.includes(secret), `turn=${hasTurn} len=${blob.length}`);

      // ---------- P1 运行时：sections 不重建、单请求超时、取消入口、能力提示 ----------
      writeAi({ ollamaBaseUrl: `http://127.0.0.1:${ollamaPort}`, timeoutMs: 5000 });
      const systemTextOf = (msgs) => {
        const sys = [...(msgs || [])].reverse().find((m) => m && (m.role === "system" || m.role === "developer"));
        if (!sys) return "";
        if (typeof sys.content === "string") return sys.content;
        if (Array.isArray(sys.content)) return sys.content.map((x) => (x && x.text) || "").join("");
        return JSON.stringify(sys.content || "");
      };
      const dbg0 = aiHost && aiHost.debug ? aiHost.debug() : { rebuilds: 0 };
      const directA = await aiHost.agent({
        system: "门禁稳定人设", sections: { presence: "场景：A" }, text: "门禁：直答A",
      });
      const buildsA = aiHost.debug().rebuilds;
      const sysA = systemTextOf(requests[requests.length - 1]);
      const directB = await aiHost.agent({
        system: "门禁稳定人设", sections: { presence: "场景：B" }, text: "门禁：直答B",
      });
      const buildsB = aiHost.debug().rebuilds;
      const sysB = systemTextOf(requests[requests.length - 1]);
      mark("ai-sections-no-rebuild",
        !!(directA && directA.ok && directB && directB.ok
          && buildsA > dbg0.rebuilds && buildsB === buildsA
          && sysA.includes("门禁稳定人设") && sysA.includes("场景：A")
          && sysB.includes("场景：B")),
        `rebuilds=${dbg0.rebuilds}->${buildsA}->${buildsB} sysA=${sysA.includes("场景：A")} sysB=${sysB.includes("场景：B")}`);

      writeAi({ ollamaBaseUrl: `http://127.0.0.1:${ollamaPort}`, timeoutMs: 3000 });
      const slowStarted = Date.now();
      const twoStep = await aiHost.agent({ system: "门禁稳定人设", text: "门禁：两段" });
      mark("ai-request-timeout-per-request",
        !!(twoStep && twoStep.ok && String(twoStep.text || "").includes("两段完成")),
        `ok=${!!(twoStep && twoStep.ok)} ms=${Date.now() - slowStarted} text=${(twoStep && twoStep.text) || ""}`);

      writeAi({ ollamaBaseUrl: `http://127.0.0.1:${ollamaPort}`, timeoutMs: 10000 });
      await panelWin.webContents.executeJavaScript(
        "window.dispatchEvent(new CustomEvent('ai-model-config-changed')); true");
      await wait(200);
      const stopMarker = `门禁：慢等-${Date.now()}`;
      await send(stopMarker);
      const stopEntry = await waitForAsync(async () => {
        const v = await panelWin.webContents.executeJavaScript(`(() => {
          const b = document.querySelector('#chat-stop');
          return b ? { hidden: b.hidden, disabled: b.disabled } : null;
        })()`);
        return v && !v.hidden ? v : null;
      }, 6000);
      mark("ai-stop-entry", !!stopEntry, stopEntry ? JSON.stringify(stopEntry) : "missing");
      if (stopEntry) {
        await panelWin.webContents.executeJavaScript("document.querySelector('#chat-stop').click(); true");
      }
      const stoppedText = await waitText("已停止", 8000);
      const afterStop = await panelWin.webContents.executeJavaScript(`(() => {
        const b = document.querySelector('#chat-stop');
        const els = [...document.querySelectorAll('.chat-msg.assistant')];
        const last = els[els.length - 1];
        return {
          stopHidden: !b || b.hidden,
          streaming: document.querySelectorAll('.chat-msg.streaming').length,
          last: last ? last.textContent : '',
        };
      })()`);
      let sessionRaw = "";
      try { sessionRaw = fs.readFileSync(path.join(app.getPath("userData"), "agent", "session.json"), "utf8"); } catch { /* 没落盘更符合取消 */ }
      mark("ai-abort-no-partial",
        !!(stoppedText && afterStop.stopHidden && afterStop.streaming === 0 && !sessionRaw.includes(stopMarker)),
        `stopped=${!!stoppedText} streaming=${afterStop.streaming} fileHasMarker=${sessionRaw.includes(stopMarker)}`);

      const toolsOff = await panelWin.webContents.executeJavaScript(
        "window.petAPI.aiConfigSet({ features: { tools: false, images: false } })");
      await panelWin.webContents.executeJavaScript(
        "window.dispatchEvent(new CustomEvent('ai-model-config-changed')); true");
      const toolsOffStatus = await waitForAsync(async () => {
        const s = await panelWin.webContents.executeJavaScript("window.petAPI.chatStatus()");
        return s && s.ok && s.capabilities && s.capabilities.tools === false ? s : null;
      }, 5000);
      const toolsOffText = await waitForAsync(async () => {
        const t = await panelWin.webContents.executeJavaScript(
          "document.querySelector('#chat-status') ? document.querySelector('#chat-status').textContent : ''");
        return t && t.includes("未启用工具调用") ? t : null;
      }, 5000);
      mark("ai-tools-off-notice",
        !!(toolsOff && toolsOff.ok && toolsOffStatus && toolsOffText),
        toolsOffText ? toolsOffText.slice(0, 100) : "missing");
      await panelWin.webContents.executeJavaScript(
        "window.petAPI.aiConfigSet({ features: { tools: true, images: false } });"
        + " window.dispatchEvent(new CustomEvent('ai-model-config-changed')); true");

      // ---------- P2：模型只能提议记忆；确认后落盘；约定进稳定 system；工作日志脱敏 ----------
      const panelJs = (js) => panelWin.webContents.executeJavaScript(js);
      const memState = () => (assistant && assistant.memory ? assistant.memory.statePublic() : null);
      const capOn = await panelJs("window.petAPI.capabilitySetEnabled('pet.memory', true)");
      await wait(500);
      const proposalSent = await send("记忆提议：请记下这条");
      const proposal = await waitForAsync(async () => {
        const s = memState();
        return s && (s.proposals || []).find((p) => p.text === "用户喜欢青柠") || null;
      }, 20000);
      mark("memory-proposal-tool",
        !!(capOn && capOn.ok && proposalSent && proposalSent.ok && proposal),
        proposal ? `id=${proposal.id} type=${proposal.type}` : "missing");
      mark("memory-proposal-not-saved",
        !!(memState() && !(memState().facts || []).some((f) => f.text === "用户喜欢青柠")),
        `facts=${(memState() && memState().facts || []).length}`);
      const proposalCard = await waitForAsync(async () => {
        const out = await panelJs(`(() => {
          const c = document.querySelector('#chat-proposals .proposal-card');
          return c ? { text: c.textContent.slice(0, 80), buttons: c.querySelectorAll('[data-proposal]').length } : null;
        })()`);
        return out && out.buttons >= 2 ? out : null;
      }, 8000);
      mark("memory-proposal-card", !!proposalCard, proposalCard ? proposalCard.text : "missing");
      if (proposalCard) {
        await panelJs(`(() => {
          const b = document.querySelector('#chat-proposals [data-proposal="accept"]');
          if (b) b.click();
          return !!b;
        })()`);
      }
      const confirmed = await waitForAsync(async () => {
        const s = memState();
        if (!s) return null;
        const fact = (s.facts || []).find((f) => f.text === "用户喜欢青柠");
        return fact && fact.source === "proposal" && fact.verifiedAt > 0
          && !(s.proposals || []).some((p) => p.text === "用户喜欢青柠") ? s : null;
      }, 8000);
      mark("memory-proposal-confirmed", !!confirmed,
        confirmed ? "fact=proposal verifiedAt>0" : "not-confirmed");
      const worklogNow = assistant && assistant.worklog ? assistant.worklog.list(40) : [];
      mark("memory-worklog-decisions",
        worklogNow.some((e) => e.tool === "bot_remember" && e.decision === "proposed")
          && worklogNow.some((e) => e.tool === "bot_remember" && e.decision === "accepted"),
        `entries=${worklogNow.length}`);
      let worklogRaw = "";
      try { worklogRaw = fs.readFileSync(path.join(app.getPath("userData"), "agent", "worklog.jsonl"), "utf8"); } catch { /* missing */ }
      mark("memory-worklog-privacy",
        !!worklogRaw && !worklogRaw.includes("青柠"),
        worklogRaw ? `${worklogRaw.length} bytes` : "missing");

      const addRule = await panelJs("window.petAPI.companionMemory('addRule', { text: '回答别用敬语' })");
      const ruleSaved = await waitForAsync(async () => {
        const s = memState();
        return s && (s.agreements || []).some((a) => a.text === "回答别用敬语") ? s : null;
      }, 4000);
      mark("memory-agreement-added", !!(addRule && addRule.ok && ruleSaved), "回答别用敬语");
      const recallSent = await send("记忆回顾");
      const recalled = recallSent && recallSent.ok ? await waitText("记忆回顾完成", 20000) : "";
      const sys = systemTextOf(requests[requests.length - 1]);
      mark("memory-agreement-in-system", !!recalled && sys.includes("用户约定") && sys.includes("回答别用敬语"),
        `recalled=${!!recalled} hasRule=${sys.includes("回答别用敬语")}`);
      mark("memory-digest-in-system", !!recalled && sys.includes("青柠"),
        `sysHasFact=${sys.includes("青柠")}`);
    } catch (e) {
      mark("exception", false, e.message);
    } finally {
      for (const s of servers) { try { s.close(); } catch { /* ignore */ } }
    }
    const pass = fails === 0;
    log(`[gate] CHAT-GATE ${pass ? "PASS" : "FAIL"} fails=${fails}`);
    finishGate(pass ? 0 : 1);
  }, 4500);
}

module.exports = { runChatGate };
