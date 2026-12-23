// chat/session.js — 装配伴聊栈，并把五拍接线写清楚。
"use strict";
const { createAiHost } = require("../ai/host.js");
const { createChatHost } = require("./host.js");
const { createVoice } = require("../voice");
const { createQuickAskApi } = require("../host/quickask.js");
const { createReplyPresenter } = require("./reply-presenter.js");
const { createApprovalBroker } = require("../bot/approval.js");
const { createBotRuntime } = require("../bot/tools.js");
const { createRoutineManager } = require("../bot/routines.js");
const { createSkillManager } = require("../bot/skills.js");
const { createAiSession } = require("../ai/session.js");
const { createRunJournal } = require("../bot/run-journal.js");
const { createModelScheduler } = require("../../dist/vendor/pet-model-scheduler.cjs");
const { buildRecall } = require("../companion/recall.js");
const { quietNow } = require("../assistant/reminders.js");
const { createHarness } = require("../companion/harness.js");
const { createBodySurface } = require("../body/surface.js");
const notifyMod = require("../hostkit/notify.js");
const fs = require("fs");

function createChatSession(deps) {
  const {
    userData, log, emit, petControl, chatBeat, safeStorage, keychain,
    BrowserWindow, path, screen, globalShortcut,
    isQuitting, pushPanel, panelVisible, broadcast, pushPet, observeChat,
    getMemory, getWorklog, getAssistant, openExternal, showPanel, showPanelIntent, bubbleActions, isAiEnabled,
    bodyPercept, bodySurface, bodyActuator, createAgent, applyPetSetting, getPluginManager,
  } = deps;
  // B0.2：同一 chat session 共用一份 surface（harness 的 CORE/prefetch/ACTIVATED 与 session 的逐请求工具面同源）。
  const surface = bodySurface || createBodySurface();
  const aiEnabled = typeof isAiEnabled === "function" ? isAiEnabled : () => true;

  // 流式节流：面板 50ms、头顶 200ms，最终完整消息仍走 chatHost 落库。
  let lastDeltaAt = 0, lastHeadAt = 0, lastToolAt = 0;
  let replyPresenter = null;
  // 最近几拍（门禁用）：sent→listening→thinking 在渲染器里可能快到采不到中间态，
  // 宿主这边按顺序记下自己真实发过的节拍，便于断言发送/回复链路。
  const beats = [];
  const beat = (name, extra) => {
    beats.push({ name, at: Date.now() });
    if (beats.length > 32) beats.shift();
    chatBeat(name, extra);
  };
  // 错误/超时走原始 reply，由渲染器清想拍并回稳；成功回复由下方 chatHost 再映射。
  const approvals = createApprovalBroker({
    file: path.join(userData, "agent", "tool-policy.json"),
    log,
    onChange: () => { if (typeof pushPanel === "function") pushPanel("bot:approval-changed", { at: Date.now() }); },
    onPending: (pending) => {
      if (typeof pushPet === "function") {
        pushPet("assistant:toast", {
          text: "有个事想问你，点开面板确认一下", tone: "calm", kind: "approval", holdMs: 4000,
        });
      }
      const visible = typeof panelVisible === "function" && panelVisible();
      if (!visible && typeof notifyMod.notify === "function") {
        notifyMod.notify({
          title: "小羯想问你",
          body: pending.summary || pending.label || "有个操作需要你确认",
          ...(typeof showPanel === "function" ? { onClick: () => showPanel() } : {}),
        }, log);
      }
    },
  });
  let routines = null;
  let skills = null;
  const runJournal = createRunJournal({ file: path.join(userData, "agent", "runs.json"), log });
  // F4：主聊天、例程、技能共用同一个模型槽；聊天优先，已在跑的 run 不中途抢占。
  const scheduler = createModelScheduler({ log });
  // M1：本轮用户消息的三档路由 / 工作集 / 工具族 —— 只为主聊天服务（例程 / 技能不套聊天路由）。
  // 例外：--gate-chat / --gate-bot 的脚本化假模型把「每轮全量工具面 + 固定多步调用」当基线
  // （如 W3 待办要连调 4 个工具），它们测的是工具/审批/会话内部而不是路由；这两项保留原全量工具面。
  // 路由由 policy/harness/session-harness 单测、--gate-memory（走真实路由）与 --gate-companion 覆盖。
  const legacyGateRouting = process.argv.includes("--gate-chat") || process.argv.includes("--gate-bot");
  const harness = legacyGateRouting ? null : createHarness({ now: () => Date.now(), surface });
  const bot = createBotRuntime({
    userData, approvals, openExternal, getAssistant, getRoutines: () => routines,
    getSkills: () => skills, getWorklog, getRunJournal: () => runJournal,
    getVoice: () => voice, getAiHost: () => aiHost,
    bodyActuator, applyPetSetting, getPluginManager, log,
  });
  bot.isEnabled = aiEnabled;
  bot.runJournal = runJournal;
  const aiHost = createAiHost({
    userData, log, emit, petControl, safeStorage, keychain,
    getMemory, getWorklog, bot, runJournal, scheduler, harness, bodyPercept, bodySurface: surface, bodyActuator, createAgent,
    onBeat: (b) => beat(b),
    onDelta: (id, text) => {
      if (!id || !text) return;
      const at = Date.now();
      if (at - lastDeltaAt >= 50) {
        lastDeltaAt = at;
        pushPanel("chat:delta", { id, role: "assistant", text, at });
      }
      if (typeof pushPet === "function" && at - lastHeadAt >= 200
        && (!replyPresenter || replyPresenter.allowStream(id))) {
        lastHeadAt = at;
        pushPet("assistant:stream", { id, chatMessageId: id, text });
      }
    },
    onTool: () => {
      const at = Date.now();
      if (typeof pushPet !== "function" || at - lastToolAt < 3000) return;
      lastToolAt = at;
      pushPet("assistant:stream", { tool: true });
    },
    // thinking 只给面板一个「在想…」提示；完整推理不落到气泡或 transcript。
    onThinking: (id) => { if (id) pushPanel("chat:thinking", { id, at: Date.now() }); },
    // 语义状态（working/waiting/review/failed）只由渲染器按包是否定义了对应动画决定是否显示。
    onAgentState: (state, info) => {
      if (typeof pushPet !== "function") return;
      pushPet("pet:cmd", { type: "agentState", state, ...(info || {}) });
    },
  });
  routines = createRoutineManager({
    userData, log, enabled: aiEnabled,
    isQuiet: (at) => {
      const a = typeof getAssistant === "function" ? getAssistant() : null;
      if (!a || !a.settings) return false;
      if (a.settings.quiet === true) return true;
      try { return quietNow(new Date(at), a.settings.quietHours); } catch { return false; }
    },
    onChange: () => { if (typeof pushPanel === "function") pushPanel("bot:routines-changed", { at: Date.now() }); },
    execute: async (job, hooks) => {
      const rutDir = path.join(userData, "agent", "routines");
      const sessionFile = path.join(rutDir, `${job.id}.session.json`);
      const summaryFile = path.join(rutDir, `${job.id}.summary.json`);
      const memory = typeof getMemory === "function" ? getMemory() : null;
      const agrees = memory && typeof memory.agreements === "function"
        ? memory.agreements().map((a) => a && (a.text || a)).filter(Boolean).slice(0, 30) : [];
      let system = "你是小羯桌宠，一只住在用户 Mac 上的 AI 伙伴。现在是用户设定的「例程」自动执行，不是在和用户当面闲聊。"
        + "按任务说明独立完成一件事，结果简短直接、一两段话即可；不要客套，不要编造工具结果。"
        + "需要外部副作用时照常等待用户在面板确认；没确认就说明还没做。不要把这次例程说成用户此刻发来的消息。";
      if (agrees.length) {
        system += "\n\n用户约定（必须遵守；与安全边界冲突时以安全边界为准）：\n"
          + agrees.map((x) => "- " + x).join("\n");
      }
      const originText = job.source === "manual" ? "你手动立即运行"
        : job.source === "event" ? `事件（${job.triggerLabel || "事件"}${job.eventLabel ? "：" + job.eventLabel : ""}）`
          : job.source === "skill" ? "技能" : `定时器（${job.triggerLabel || "定时"}）`;
      const sections = {
        routine: `${job.source === "skill" ? "技能" : "例程"}「${job.routineName}」由${originText}在 `
          + `${new Date(Date.now()).toLocaleString("zh-CN", { hour12: false })} 触发。请按下面这条例程的任务说明执行。`,
      };
      if (memory && typeof memory.digest === "function") {
        const d = memory.digest();
        if (d) sections.memory = "关于用户（你记住的事）：" + d;
      }
      // B4：按这次任务说明检索相关记忆 / 已结束任务 / 工作日志（只进本轮上下文）。
      let recall = null;
      try {
        if (memory && typeof memory.statePublic === "function") {
          const wl = typeof getWorklog === "function" ? getWorklog() : null;
          recall = buildRecall({
            memory: memory.statePublic(),
            jobs: routines && typeof routines.listJobs === "function" ? routines.listJobs() : [],
            worklog: wl && typeof wl.list === "function" ? wl.list(120) : [],
            query: job.prompt, now: Date.now(),
          });
          if (recall && recall.section) sections.recall = recall.section;
        }
      } catch { recall = null; }
      // B0.1：例程 / 技能同样注入身体感知 digest（与主聊天同一来源、同一 ≤1KB 约束）。
      try {
        const bodyText = bodyPercept && typeof bodyPercept.section === "function" ? bodyPercept.section() : "";
        if (bodyText) sections.body = bodyText;
        else delete sections.body;
      } catch { /* 身体感知失败不能阻断例程 */ }
      const session = createAiSession({
        userData, log, emit: () => {}, petControl, getMemory, bot, runJournal, scheduler, bodyActuator,
        // 例程/技能与主聊天共用同一个 (registry + content) 能力面（M5.5 动态插件工具的 enabledBy 判定才一致）；
        // 但不覆盖主聊天 surface.bindTools 的唯一绑定（搜索装载后同步 agent.state.tools 只属于主会话）。
        bodySurface: surface, bindBodySurface: false,
        credentials: aiHost.credentials, sessionFile, summaryFile, createAgent,
      });
      const onAbort = () => { try { session.abort(); } catch { /* ignore */ } };
      if (hooks.signal) {
        if (hooks.signal.aborted) onAbort();
        else hooks.signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        return await session.prompt({
          text: job.prompt, system, sections,
          source: job.source === "skill" ? "skill" : "routine",
          originKey: job.originKey || (job.source === "skill" ? `skill:${job.id}` : `routine:${job.routineId}`),
          label: job.routineName,
          sourceLabel: [job.source === "skill" ? "技能" : "例程", job.routineName, job.triggerLabel, job.eventLabel].filter(Boolean).join(" · "),
          jobId: job.id, routineId: job.routineId,
          budgetMs: hooks.budgetMs, maxToolCalls: hooks.maxToolCalls,
          allowedTools: job.allowedTools,
          priority: job.source === "manual" ? 30 : job.source === "skill" ? 30 : job.source === "event" ? 5 : 10,
          contextMeta: memory ? {
            memory: {
              digest: typeof sections.memory === "string" && !!sections.memory,
              ...(recall && recall.meta ? recall.meta : {}),
            },
          } : null,
          onAgentState: (state, info) => {
            hooks.setWaiting(state === "waiting" && info && info.reason === "approval");
          },
          onToolResult: (name, info) => {
            const wl = typeof getWorklog === "function" ? getWorklog() : null;
            if (wl && typeof wl.recordTool === "function") wl.recordTool(name, info || {});
          },
        });
      } finally {
        if (hooks.signal) {
          try { hooks.signal.removeEventListener("abort", onAbort); } catch { /* ignore */ }
        }
        try { fs.rmSync(sessionFile, { force: true }); } catch { /* ignore */ }
        try { fs.rmSync(summaryFile, { force: true }); } catch { /* ignore */ }
        try { session.dispose(); } catch { /* ignore */ }
      }
    },
    onFinished: (job) => {
      const ok = job.status === "done";
      const noun = job.source === "skill" ? "技能" : "例程";
      const wl = typeof getWorklog === "function" ? getWorklog() : null;
      if (wl && typeof wl.add === "function") {
        const word = ok ? "完成" : job.status === "cancelled" ? "已取消" : "失败";
        try {
          wl.add({
            tool: "routine", label: `${noun}「${job.routineName}」${word}`.slice(0, 80),
            decision: ok ? "allowed" : "error", ok, at: Date.now(),
          });
        } catch { /* 日志失败不影响例程结果 */ }
      }
      if (typeof chatHost.push === "function") {
        if (ok) {
          const text = String(job.text || "").trim() || "这次没有文字结果。";
          chatHost.push({ channel: "chat", payload: { id: `routine-${job.id}`, role: "assistant", text: `【${noun} · ${job.routineName}】\n${text}` } });
        } else if (job.status === "failed") {
          chatHost.push({ channel: "chat", payload: { id: `routine-${job.id}`, role: "assistant", text: `${noun}「${job.routineName}」没跑成（${job.error || "未知原因"}）。` } });
        }
      }
    },
  });
  bot.routines = routines;
  bot.automation = { emitEvent: (event) => routines.emitEvent(event) };
  bot.scheduler = scheduler;
  skills = createSkillManager({
    userData, log,
    run: (skill) => routines.runAdHoc({ name: skill.name, prompt: skill.instructions, allowedTools: skill.tools, skillId: skill.id }),
  });
  bot.skills = skills;
  setTimeout(() => { try { routines.start(); } catch (e) { log(`[routines] start 失败：${e.message}`); } }, 1500).unref?.();
  const voice = createVoice({ userData, log });
  const quickAsk = createQuickAskApi({
    BrowserWindow, path, screen, globalShortcut, gateLog: log,
    isQuitting,
    onShow: () => beat("open"),
    onHide: () => beat("closed"),
  });
  const sessionOpen = () => !!(typeof panelVisible === "function" && panelVisible())
    || !!(quickAsk && quickAsk.isVisible());
  replyPresenter = createReplyPresenter({
    log, pushPet, sessionOpen, bubbleActions, showPanelIntent,
  });
  const chatHost = createChatHost({
    userData, log, pushPanel,
    reset: () => aiHost.reset(),
    abortRun: () => aiHost.abort(),
    steerRun: (text) => (aiHost && typeof aiHost.steer === "function" ? aiHost.steer(text) : { ok: false }),
    broadcast, observeChat,
    onBeat: (name, extra) => {
      if (name !== "reply") {
        beat(name, extra);
        return;
      }
      // 正常回复：面板或快捷输入还开着就回到 open，否则视为会话结束。
      beat(sessionOpen() ? "open" : "closed");
    },
    // 头顶保留首句摘要但允许多行；全文在面板。面板收起时由宿主注册受控动作。
    onReply: (text, chatMessageId) => replyPresenter.reply(text, chatMessageId),
  });
  chatHost.debug = () => ({ beats: beats.slice() });
  chatHost.bot = bot;
  return { aiHost, voice, quickAsk, chatHost };
}

module.exports = { createChatSession };
