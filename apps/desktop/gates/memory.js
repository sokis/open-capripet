// gates/memory.js — 「记住你」闭环门禁：真实聊天入口 → 落盘 → AI 上下文 → 每日问候 → 面板可删可清。
//
// 不测「常量里有个 memory 字段」：这里走 chatHost.send 的真实入口，读 assistant.memory
// 与磁盘文件，再用 petContext 验 AI 拿到的是同一段摘要；最后在面板里真删/真加/真清。
"use strict";
const { gateCtx } = require("./context.js");

function runMemoryGate() {
  const checks = {};
  const mark = (name, ok, detail) => {
    checks[name] = !!ok;
    gateCtx().log(`[gate] MEMORY ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };

  setTimeout(async () => {
    const {
      assistant, packHost, win, panelWin, showPanel, wait, log, finishGate,
      fs, path, telemetrySnapshot, chatHost, pluginManager, pushToPanel,
    } = gateCtx();
    const run = (js) => Promise.resolve().then(() => win.webContents.executeJavaScript(js));
    const runPanel = (js) => Promise.resolve().then(() => panelWin.webContents.executeJavaScript(js));
    const dbg = () => run("window.__petDebug ? window.__petDebug() : null").catch(() => null);
    const waitReady = async (timeout = 8000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const ok = await run("!!(window.PetRuntime && window.__petDebug)").catch(() => false);
        if (ok) return true;
        await wait(100);
      }
      return false;
    };
    const until = async (fn, timeout = 4000, step = 120) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const v = await fn();
        if (v) return v;
        await wait(step);
      }
      return null;
    };

    try {
      if (!(await waitReady())) throw new Error("渲染器未就绪");
      // 记忆是新默认轻量档里的可选能力；门禁显式启用后再验证真实路径。
      const cap = pluginManager && pluginManager.capabilityStore;
      if (cap) {
        cap.set("pet.memory", true);
        if (typeof pushToPanel === "function") pushToPanel("capabilities:changed", { id: "pet.memory", enabled: true });
      }
      await wait(200);
      const memory = assistant && assistant.memory;
      mark("memory-ready", !!(memory && typeof memory.digest === "function" && memory.file),
        memory ? memory.file : "missing");
      if (!memory) throw new Error("assistant.memory 未装配");
      const shape0 = memory.statePublic();
      mark("v2-shape", Array.isArray(shape0.agreements) && Array.isArray(shape0.proposals),
        `agreements=${Array.isArray(shape0.agreements)} proposals=${Array.isArray(shape0.proposals)}`);

      // 1) 每日首次问候：先喂一条真实记忆，再等 assistant:toast 真的说在气泡里。
      //    先做这一步，避免紧接着的聊天兜底气泡把 task 级问候压进队列（真用户首启时也没有别的气泡）。
      memory.observeChat("我叫阿泽，最近在写代码");
      const greet = await until(async () => {
        const d = await dbg();
        const t = d && d.bubbleText;
        return t && /阿泽/.test(t) ? t : null;
      }, 6000);
      if (!greet) {
        const d = await dbg();
        log(`[gate] MEMORY greeting-debug shouldGreet=${memory.shouldGreet()} quiet=${d && d.quiet} bubble=${JSON.stringify(d && d.bubbleText)}`);
      }
      mark("daily-greeting", !!greet, greet ? String(greet).slice(0, 40) : "no-bubble");
      mark("greeting-once-a-day", memory.shouldGreet() === false, `shouldGreet=${memory.shouldGreet()}`);

      // 2) 真实聊天入口：chatHost.send 必须触发记录（不是直接调 memory）。
      const chat = chatHost && typeof chatHost.send === "function";
      mark("chat-wired", !!chat, chat ? "chatHost.send" : "missing");
      if (chat) chatHost.send("我喜欢喝冰美式");
      const named = await until(() => (memory.statePublic().profile.name === "阿泽" ? memory.statePublic() : null), 4000);
      mark("observe-name", !!named, named ? `name=${named.profile.name}` : "no-name");
      const pub = memory.statePublic();
      mark("observe-fact", pub.facts.some((f) => /冰美式/.test(f.text)),
        `facts=${pub.facts.map((f) => f.text).join("|").slice(0, 60)}`);
      mark("observe-topic", (pub.recent[0] && (pub.recent[0].topics || []).includes("写代码")) === true,
        JSON.stringify(pub.recent[0] && pub.recent[0].topics));
      const dg = memory.digest();
      mark("digest-shape", /阿泽/.test(dg) && /写代码/.test(dg) && dg.length <= 400,
        `len=${dg.length}`);
      if (chat) {
        chatHost.send("记住：我对花生过敏");
        const directRemember = await until(() => {
          const f = memory.statePublic().facts.find((x) => x.text === "我对花生过敏");
          return f && f.source === "user" && f.verifiedAt > 0 ? f : null;
        }, 4000);
        mark("explicit-remember", !!directRemember,
          directRemember ? `source=${directRemember.source} verifiedAt=${directRemember.verifiedAt}` : "missing");
      }

      // 2) 落盘 + 新进程等价回读（同一模块 load，证明文件是唯一真源）。
      const file = memory.file;
      let onDisk = null;
      try { onDisk = JSON.parse(fs.readFileSync(file, "utf8")); } catch { onDisk = null; }
      mark("persist-file", !!(onDisk && onDisk.profile && onDisk.profile.name === "阿泽"),
        onDisk ? `bytes=${fs.statSync(file).size}` : "missing");
      const { runtimeRequire } = require("./runtime.js");
      const reloaded = runtimeRequire("companion/memory.js").load(file);
      mark("reload", reloaded.profile.name === "阿泽" && reloaded.facts.some((f) => /冰美式/.test(f.text)),
        `name=${reloaded.profile.name} facts=${reloaded.facts.length}`);

      // 3) AI 上下文：petContext 是 AI 插件/工具链读的同一份快照，必须带摘要。
      const { petContext } = runtimeRequire("assistant/context.js");
      const ctxSnap = petContext(assistant, packHost);
      mark("ai-context", !!(ctxSnap.memory && /阿泽/.test(ctxSnap.memory) && /写代码/.test(ctxSnap.memory)),
        ctxSnap.memory ? `memory=${String(ctxSnap.memory).slice(0, 40)}…` : "empty");

      // 4) （问候已在第 1 步验证）

      // 5) 面板：宠物 › 记忆，行数、删除、手动添加、清空。
      if (!panelWin || panelWin.isDestroyed()) throw new Error("面板窗口未就绪");
      showPanel();
      const panelReady = await until(async () => {
        const ok = await runPanel("!!(window.PanelMemory && window.petAPI.companionMemory)").catch(() => false);
        return ok ? true : null;
      }, 6000);
      mark("panel-ready", !!panelReady, panelReady ? "ok" : "missing");
      // 二级 tab 由下一次 render 重建，所以要等 sub 出现再点，不能一次点完就断言。
      const subbed = await until(async () => {
        await runPanel(`(() => { var pet = document.querySelector('.tab[data-view="pet"]'); if (pet) pet.click(); return true; })()`);
        const ok = await runPanel(`(() => { var sub = document.querySelector('.subtab[data-sub="memory"]'); if (!sub) return false; sub.click(); return true; })()`).catch(() => false);
        return ok ? true : null;
      }, 6000, 250);
      mark("panel-subtab", !!subbed, subbed ? "memory" : "missing");
      const rows = await until(async () => {
        const n = await runPanel("document.querySelectorAll('#memory-inner [data-mem-id]').length").catch(() => 0);
        return n >= 1 ? n : null;
      }, 5000);
      let diag = null;
      if (!rows) {
        diag = await runPanel(`(async () => {
          const r = await window.petAPI.companionMemory("state");
          const el = document.querySelector('#memory-inner');
          return { ok: r && r.ok, facts: r && r.state ? r.state.facts.length : -1, html: el ? el.innerHTML.slice(0, 260) : -1 };
        })()`).catch((e) => ({ err: String(e && e.message) }));
      }
      mark("panel-rows", !!rows, `rows=${rows || 0} diag=${JSON.stringify(diag)}`);
      const firstId = await runPanel("(() => { var el = document.querySelector('#memory-inner [data-mem-id]'); return el ? el.dataset.memId : ''; })()").catch(() => "");
      const before = memory.statePublic().facts.length;
      if (firstId) {
        await runPanel(`(() => { var b = document.querySelector('[data-mem="remove"][data-id="${firstId}"]'); if (b) b.click(); return true; })()`);
      }
      const removed = await until(() => (memory.statePublic().facts.length < before ? true : null), 3000);
      mark("panel-remove", removed !== null, `facts ${before}→${memory.statePublic().facts.length}`);

      await runPanel(`(() => { var i = document.querySelector('#mem-add'); if (i) i.value = '我一般下午喝咖啡'; var b = document.querySelector('[data-mem="add"]'); if (b) b.click(); return true; })()`);
      const added = await until(() => (memory.statePublic().facts.some((f) => /咖啡/.test(f.text)) ? true : null), 3000);
      mark("panel-add", !!added, added ? "咖啡" : "missing");

      await runPanel(`(() => { var b = document.querySelector('[data-mem="clear"]'); if (b) b.click(); return true; })()`);
      await wait(200);
      await runPanel(`(() => { var b = document.querySelector('[data-mem="clear"]'); if (b) b.click(); return true; })()`);
      const cleared = await until(() => (memory.statePublic().profile.name === "" && memory.statePublic().facts.length === 0 ? true : null), 3000);
      mark("panel-clear", !!cleared, cleared ? "empty" : "still-has");

      // 6) 隐私：用户原文/称呼不进遥测快照。
      let snapText = "";
      try { snapText = JSON.stringify(telemetrySnapshot ? telemetrySnapshot() : {}); } catch { snapText = ""; }
      mark("telemetry-clean", !/阿泽/.test(snapText) && !/冰美式/.test(snapText),
        `${snapText.length} bytes`);

      // 8) 记忆 v2 面板：约定、提议确认、它做过什么（同一页内的分区，不新增一级入口）。
      await runPanel(`(() => { var t = document.querySelector('[data-memview="rules"]'); if (t) t.click(); return !!t; })()`);
      const rulesView = await until(() => runPanel("!!document.querySelector('#rule-add')").catch(() => false), 3000);
      mark("panel-rule-view", !!rulesView, rulesView ? "rules" : "missing");
      await runPanel(`(() => {
        var i = document.querySelector('#rule-add'); if (i) i.value = '回答别用敬语';
        var b = document.querySelector('[data-mem="addRule"]'); if (b) b.click();
        return true;
      })()`);
      const ruleAdded = await until(() => (memory.statePublic().agreements.some((a) => a.text === "回答别用敬语") ? true : null), 3000);
      mark("panel-rule-add", !!ruleAdded, ruleAdded ? "回答别用敬语" : "missing");
      const ctxWithRule = petContext(assistant, packHost);
      mark("agreement-context", !!(ctxWithRule.agreements && ctxWithRule.agreements.some((a) => a.text === "回答别用敬语")),
        `agreements=${(ctxWithRule.agreements || []).length}`);
      await runPanel(`(() => { var b = document.querySelector('[data-mem="removeRule"]'); if (b) b.click(); return true; })()`);
      const ruleRemoved = await until(() => (memory.statePublic().agreements.length === 0 ? true : null), 3000);
      mark("panel-rule-remove", !!ruleRemoved, `left=${memory.statePublic().agreements.length}`);

      await runPanel(`(() => { var t = document.querySelector('[data-memview="facts"]'); if (t) t.click(); return !!t; })()`);
      const proposed = memory.propose({ type: "fact", text: "用户喜欢青柠", kind: "preference" });
      await runPanel("(async () => { if (window.PanelMemory) await window.PanelMemory.refresh(); return true; })()");
      const proposalBtn = await until(() => runPanel(`!!document.querySelector('[data-mem="proposalOk"]')`).catch(() => false), 3000);
      if (proposalBtn) {
        await runPanel(`(() => { var b = document.querySelector('[data-mem="proposalOk"]'); if (b) b.click(); return true; })()`);
      }
      const proposalAccepted = await until(() => {
        const s = memory.statePublic();
        return s.facts.some((f) => f.text === "用户喜欢青柠" && f.verifiedAt > 0) && s.proposals.length === 0 ? true : null;
      }, 3000);
      mark("panel-proposal-confirm", !!(proposed.ok && proposalBtn && proposalAccepted),
        proposalAccepted ? "confirmed" : "missing");

      if (assistant.worklog) assistant.worklog.recordTool("pet_move", { ok: true, ms: 7 });
      await runPanel(`(() => { var t = document.querySelector('[data-memview="log"]'); if (t) t.click(); return !!t; })()`);
      const worklogView = await until(() => runPanel(`!!document.querySelector('[data-log-tool="pet_move"]')`).catch(() => false), 3000);
      const worklogText = worklogView ? await runPanel("document.querySelector('#memory-inner').innerText") : "";
      mark("worklog-ui", !!worklogView && /移动宠物/.test(worklogText) && /完成/.test(worklogText),
        worklogView ? "rendered" : "missing");
      await runPanel(`(() => { var b = document.querySelector('[data-mem="worklogClear"]'); if (b) b.click(); return true; })()`);
      await wait(160);
      await runPanel(`(() => { var b = document.querySelector('[data-mem="worklogClear"]'); if (b) b.click(); return true; })()`);
      const worklogCleared = await until(() => (assistant.worklog && assistant.worklog.list(10).length === 0 ? true : null), 3000);
      mark("worklog-clear", !!worklogCleared, worklogCleared ? "empty" : "still-has");

      // 7) 记忆反馈（判据 5）：聊过之后更愿意主动凑近你。
      // 走真实入口：聊天节拍（sent/reply 各记一次亲近）+ 真实的漫游意图选择。
      // 冷/暖两次都强制 boredom=0，排除「无聊才靠近」这条驱力路径。
      {
        const cmd = (c) => win.webContents.send("pet:cmd", c);
        const driveDebug = (name, opts) => run(
          `window.__petDebug && window.__petDebug.driveDebug ? window.__petDebug.driveDebug(${JSON.stringify(name)}, ${JSON.stringify(opts || {})}) : null`,
        ).catch(() => null);
        const forceIdle = async () => {
          cmd({ type: "state", state: "idle", freeze: false });
          return until(async () => {
            const d = await dbg();
            return d && d.state === "idle" ? d : null;
          }, 3000, 80);
        };
        await driveDebug("reset");
        await driveDebug("boredom", { value: 0 });
        await driveDebug("cursor", { dist: 420, rush: false, holdMs: 30000 });
        // 前面的聊天入口可能已经让「记性暖」升上来；冷态必须从 0 开始，
        // 否则会错把残留温度当成「没聊天也会靠近」。
        cmd({ type: "memoryDebug", reset: true });
        await until(async () => {
          const d = await dbg();
          return d && d.memory && d.memory.warmth === 0 ? true : null;
        }, 2000, 60);
        await wait(200);
        // 冷：没有亲近度，也不无聊 → 随机意图里不该出现「朝你走」
        await forceIdle();
        cmd({ type: "roamGoal", now: true });
        const cold = await until(async () => {
          const d = await dbg();
          return d && d.roamGoal ? d.roamGoal : null;
        }, 2000, 80);
        // 真实入口：两轮聊天把亲近度顶到门槛以上（0.28 × 2 = 0.56）
        cmd({ type: "chatBeat", beat: "sent" });
        await wait(150);
        cmd({ type: "chatBeat", beat: "reply" });
        await wait(200);
        cmd({ type: "chatBeat", beat: "closed" });
        await wait(250);
        const warmed = await dbg();
        const warmth = warmed && warmed.memory ? warmed.memory.warmth : 0;
        // 暖：同一场景下（boredom 仍是 0）它愿意朝你走
        await forceIdle();
        cmd({ type: "roamGoal", now: true });
        const hot = await until(async () => {
          const d = await dbg();
          return d && d.roamGoal && d.roamGoal.kind === "approach" ? d.roamGoal : null;
        }, 3000, 80);
        // 记性会退：放一会儿再看亲近度
        await wait(2500);
        const later = await dbg();
        const laterWarmth = later && later.memory ? later.memory.warmth : 0;
        mark("interaction-colors-reaction",
          !!cold && cold.kind !== "approach" && warmth >= 0.35 && !!hot
            && hot.reason === "cursor" && laterWarmth < warmth,
          `cold=${cold && cold.kind} warmth=${warmth} hot=${hot ? hot.kind + "/" + hot.reason : "-"}` +
          ` decay=${warmth}->${laterWarmth}`);
      }

      const required = [
        "memory-ready", "chat-wired", "observe-name", "observe-fact", "observe-topic",
        "v2-shape", "explicit-remember", "digest-shape", "persist-file", "reload", "ai-context", "daily-greeting",
        "greeting-once-a-day", "panel-ready", "panel-subtab", "panel-rows", "panel-remove",
        "panel-add", "panel-clear", "telemetry-clean", "panel-rule-view", "panel-rule-add",
        "agreement-context", "panel-rule-remove", "panel-proposal-confirm", "worklog-ui", "worklog-clear",
        "interaction-colors-reaction",
      ];
      const failed = required.filter((k) => !checks[k]);
      log(`[gate] MEMORY-GATE ${failed.length ? "FAIL" : "PASS"} ${failed.length ? failed.join(",") : "all"}`);
      finishGate(failed.length ? 1 : 0);
    } catch (err) {
      log(`[gate] MEMORY-GATE FAIL ${err && err.message ? err.message : err}`);
      finishGate(1);
    }
  }, 900);
}

module.exports = { runMemoryGate };
