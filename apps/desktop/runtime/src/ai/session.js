// ai/session.js — 单会话 Agent：一只宠物只有一段对话，transcript 持久化、重启恢复。
// pi agent 由 packages/pet-agent 打成 vendor/pi-agent.mjs，经动态 import 加载。
// P1：稳定 system + sections 分层（动态上下文不重建）、canonical transcript、
// 按上下文窗口压缩并单独存摘要、单请求超时/单轮预算/取消、模型能力降级。
"use strict";
const fs = require("fs");
const path = require("path");
const { loadAiConfig } = require("./config.js");
const { mapError } = require("./errors.js");
const { resolveModel } = require("./model.js");
const { loadPetAgent } = require("./loader.js");
const { describeAiStatus } = require("./status.js");
const { resolveCapabilities } = require("./capabilities.js");
const { planCompaction, withSummarySection, historySection } = require("./compaction.js");
const {
  MAX_MESSAGES, MAX_SESSION_BYTES, loadTranscript, hydrateMessages, hydrateMessage,
  canonicalizeMessages, saveTranscript,
} = require("./transcript.js");
const { tool, buildTools } = require("./toolset.js");
const { toolContract, retiredToolContract } = require("../bot/tool-contracts.js");
const { mergeUsage } = require("../bot/usage.js");
const { priorityForSource } = require("../../dist/vendor/pet-model-scheduler.cjs");
const { buildContextManifest, noteAccessedFile } = require("../bot/context-manifest.js");
const { receiptFor } = require("./run-receipt.js");
const { cleanSections, promptSections, withPromptSections, lastAssistant } = require("./prompt-context.js");
const { applyPrepared } = require("./run-context.js");
const { prepareRequestContext } = require("./request-context.js");
const { createBodySurface } = require("../body/surface.js");
const { isAvailableTool, modelTurnCapFor, createFinishTurn } = require("./run-guard.js");
const { createToolPolicy } = require("./tool-policy.js");

/**
 * @param {{
 *   userData: string,
 *   log?: (message: string) => void,
 *   emit?: (domain: string, kind: string, fields: Record<string, unknown>) => void,
 *   petControl: { command: (cmd: Record<string, unknown>) => any, query: () => any },
 *   createAgent?: (opts: Record<string, unknown>) => any,
 *   credentials?: { get?: (provider: string) => string, status?: Function },
 *   vendorPath?: string,
 *   getMemory?: () => any,
 *   bot?: any,
 *   sessionFile?: string,
 *   summaryFile?: string,
 *   runJournal?: any,
 *   originKey?: string,
 *   scheduler?: any, bodySurface?: any, bodyActuator?: any, bindBodySurface?: boolean
 * }} options
 */
function createAiSession(options) {
  const { userData, log = () => {}, emit = () => {}, petControl, createAgent, credentials, vendorPath, getMemory, bot, sessionFile, summaryFile: summaryFileOverride, runJournal } = options;
  const scheduler = options.scheduler || null;
  const bodySurface = options.bodySurface && typeof options.bodySurface.search === "function" ? options.bodySurface : createBodySurface();
  const bodyActuator = options.bodyActuator || null;
  if (options.bindBodySurface !== false && typeof bodySurface.bindTools === "function") bodySurface.bindTools({ getRun: () => activeRun, getAgent: () => agent, getTools: () => allTools });
  const defaultOriginKey = typeof options.originKey === "string" && options.originKey ? options.originKey : "chat";
  const configFile = path.join(userData, "agent", "ai.json");
  const file = typeof sessionFile === "string" && sessionFile ? sessionFile : path.join(userData, "agent", "session.json");
  const summaryFile = typeof summaryFileOverride === "string" && summaryFileOverride
    ? summaryFileOverride : path.join(userData, "agent", "session-summary.json");
  const counter = { count: 0, sayTexts: [], actionTypes: [] };
  let agent = null;
  let systemPrompt = "";
  let providerId = "";
  let modelId = "";
  let baseUrl = "";
  let apiKey = "";
  let featuresKey = "";
  let thinkingKey = "";
  let timeoutKey = 0;
  let memoryKey = false, capabilityKey = "";
  let capabilities = null;
  let currentSections = {};
  let summaryText = loadInitialSummary();
  let rebuilds = 0;
  let initing = null;
  let activeRun = null;
  let runSeq = 0;
  let unsub = null;
  let allTools = [];
  let lastRoute = "";

  function loadSummary() {
    try {
      const raw = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
      return typeof raw.summary === "string" ? raw.summary : "";
    } catch { return ""; }
  }

  function loadInitialSummary() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(raw.messages) || !raw.messages.length) return "";
    } catch { return ""; }
    return loadSummary();
  }

  function saveSummary() {
    try {
      fs.mkdirSync(path.dirname(summaryFile), { recursive: true });
      if (!summaryText) {
        try { fs.rmSync(summaryFile, { force: true }); } catch { /* ignore */ }
        return;
      }
      const tmp = `${summaryFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({
        version: 1, updatedAt: new Date().toISOString(), summary: summaryText,
      }), "utf8");
      fs.renameSync(tmp, summaryFile);
    } catch (e) { log(`[ai] summary 落盘失败：${e.message}`); }
  }

  function saveMessages() {
    if (!agent) return;
    const res = saveTranscript(file, agent.state.messages);
    if (!res.ok) log(`[ai] session 落盘失败：${res.error || "unknown"}`);
  }

  function fail(code, message) {
    return Object.assign(new Error(message || code), { code });
  }

  async function loadModule() {
    if (createAgent) return { createPetAgent: createAgent };
    return loadPetAgent(vendorPath);
  }

  /** 从 AssistantMessage 里拼出已生成的纯文本（忽略 thinking/toolcall）。 */
  function textOf(message) {
    return (message && Array.isArray(message.content) ? message.content : [])
      .filter((c) => c && c.type === "text").map((c) => c.text).join("");
  }

  /** F4：累计本轮已发生的 token 用量；同一条 assistant message 只计一次。 */
  function noteUsage(run, message) {
    if (!run || !message || message.role !== "assistant" || !message.usage) return;
    if (!run.counted) run.counted = new WeakSet();
    if (run.counted.has(message)) return;
    run.counted.add(message);
    run.usage = mergeUsage(run.usage, message.usage);
  }
  /** 假 provider / 事件缺失时兜底：从本轮新增的 assistant 消息里收 usage（已计过的跳过）。 */
  function collectStateUsage(run, a, before) {
    const start = Array.isArray(before) ? before.length : 0;
    const msgs = a && a.state && Array.isArray(a.state.messages) ? a.state.messages.slice(start) : [];
    for (const m of msgs) noteUsage(run, m);
  }

  function compactionOptions() {
    const caps = capabilities || {};
    return {
      contextWindow: caps.contextWindow,
      maxTokens: caps.maxTokens,
      previousSummary: summaryText,
      // 给 canonical 包装/系统消息留一点余量，最终落盘仍在 2MB/200 条以内。
      maxMessages: Math.max(2, MAX_MESSAGES - 2),
      maxBytes: Math.max(1024, MAX_SESSION_BYTES - 8192),
    };
  }

  function prepareRequest(request) {
    if (!request || !request.context) return undefined;
    const run = activeRun;
    const summary = run && run.workingSet && typeof run.workingSet.summaryText === "string"
      ? run.workingSet.summaryText : summaryText;
    return {
      context: prepareRequestContext({
        context: request.context, run, sections: currentSections, summary, allTools, surface: bodySurface,
      }),
    };
  }

  async function transformContext(messages) {
    try {
      const plan = planCompaction(messages, compactionOptions());
      const next = [];
      if (plan.system) next.push(withSummarySection(plan.system, plan.summary));
      else if (plan.summary) next.push(withSummarySection(null, plan.summary));
      next.push(...plan.kept);
      return next;
    } catch { return messages; }
  }

  /** 成功一轮后把旧消息真正移出 transcript，摘要写入独立文件。 */
  function applyCompaction(a) {
    const plan = planCompaction(a.state.messages, compactionOptions());
    if (plan.dropped.length) {
      const next = [];
      if (plan.system) next.push(plan.system);
      next.push(...plan.kept);
      a.state.messages = next;
    }
    if (plan.summary !== summaryText) {
      summaryText = plan.summary;
      saveSummary();
    }
    return plan.dropped.length > 0;
  }

  /** 订阅 Agent 流式事件：只把 text_delta、工具与 thinking 开始转给当前这一轮。 */
  function wire(created) {
    if (unsub) { try { unsub(); } catch { /* 旧订阅取消失败不影响新订阅 */ } unsub = null; }
    if (!created || typeof created.subscribe !== "function") return;
    unsub = created.subscribe((event) => {
      const run = activeRun;
      if (!run || !event) return;
      if (event.type === "message_update") {
        const ev = event.assistantMessageEvent;
        if (ev && ev.type === "text_delta" && run.onDelta) {
          if (run.firstDeltaMs == null) run.firstDeltaMs = Date.now() - run.startedAt;
          const text = textOf(ev.partial);
          if (text) run.onDelta(text);
        } else if (ev && ev.type === "thinking_start" && run.onThinking && !run.thinkingSent) {
          run.thinkingSent = true;
          run.onThinking();
        }
      } else if (event.type === "tool_execution_start") {
        run.toolAttempts = (run.toolAttempts || 0) + 1;
        // 本轮工具面之外的「幽灵调用」不算真工具：不触发工具提示 / working / 工作日志 / failed 表情。
        if (run.spec && !isAvailableTool(event.toolName, agent && agent.state.tools)) return;
        run.onTool?.(event.toolName, { phase: "start", toolCallId: event.toolCallId });
        run.onAgentState?.("working", { tool: event.toolName, phase: "start" });
      } else if (event.type === "tool_execution_end") {
        if (run.spec && !isAvailableTool(event.toolName, agent && agent.state.tools)) return;
        const failed = event.isError === true;
        const decided = run.toolDecisions.get(event.toolCallId) || {};
        if (decided.pluginId) {
          if (!Array.isArray(run.plugins)) run.plugins = [];
          if (!run.plugins.some((p) => p && p.id === decided.pluginId)) {
            run.plugins.push({ id: decided.pluginId, ...(decided.pluginName ? { name: decided.pluginName } : {}) });
          }
        }
        run.onToolResult?.(event.toolName, {
          runId: run.id,
          ok: !failed,
          ...(typeof event.durationMs === "number" ? { ms: event.durationMs } : {}),
          ...(decided.decision ? { decision: decided.decision } : {}),
          ...(decided.risk ? { risk: decided.risk } : {}),
          ...(decided.label ? { label: decided.label } : {}),
          ...(decided.pluginId ? { pluginId: decided.pluginId, ...(decided.pluginName ? { pluginName: decided.pluginName } : {}) } : {}),
        });
        run.onAgentState?.(failed ? "failed" : "review", {
          tool: event.toolName,
          phase: "end",
          isError: failed,
          ...(typeof event.durationMs === "number" ? { durationMs: event.durationMs } : {}),
          ...(failed ? { holdMs: 1800 } : {}),
        });
      } else if (event.type === "message_end") {
        if (event.message && event.message.role === "assistant") {
          run.modelTurns = (run.modelTurns || 0) + 1;
        }
        noteUsage(run, event.message);
      }
    });
  }

  // 宿主工具策略（allowedTools / 能力存活 / 审批 / 插件来源）见 ai/tool-policy.js。
  const beforeToolCall = createToolPolicy({ bot, bodySurface, getRun: () => activeRun, getCapabilities: () => capabilities });

  function ensure(system) {
    if (initing) return initing;
    initing = (async () => {
      const cfg = loadAiConfig(configFile);
      const wantedProvider = cfg.provider || "ollama";
      // 本机 Ollama 不用 Key：不要在每次聊天/状态刷新时去探钥匙串。
      const key = wantedProvider !== "ollama" && credentials && typeof credentials.get === "function"
        ? (credentials.get(wantedProvider) || "") : "";
      // 出网许可、同意、Key 都在 resolveModel 里检查；未通过的不会触发模型请求。
      const resolved = await resolveModel(cfg, { apiKey: key });
      // 只有稳定 system（身份/人设/约定）变化才重建；场景/情绪走 sections。
      const wantSystem = typeof system === "string" && system
        ? system
        : (agent ? systemPrompt : "");
      const wantFeatures = JSON.stringify(cfg.features || {});
      const wantThinking = resolved.thinkingLevel || cfg.thinkingLevel || "off";
      const memory = typeof getMemory === "function" ? getMemory() : null; const wantCapabilityKey = typeof bodySurface.fingerprint === "function" ? bodySurface.fingerprint() : "";
      if (agent && resolved.provider === providerId && (resolved.baseUrl || "") === baseUrl
        && resolved.modelId === modelId && key === apiKey && wantSystem === systemPrompt
        && wantFeatures === featuresKey && wantThinking === thinkingKey
        && cfg.timeoutMs === timeoutKey && !!memory === memoryKey && wantCapabilityKey === capabilityKey) return agent;
      const identityChanged = !!agent && (resolved.provider !== providerId || (resolved.baseUrl || "") !== baseUrl || resolved.modelId !== modelId || key !== apiKey);
      if (identityChanged) bodySurface.reset("provider");

      const mod = await loadModule();
      const caps = await resolveCapabilities(cfg, {
        module: mod, provider: resolved.provider, modelId: resolved.modelId,
      });
      const toolsEnabled = caps.tools !== false;
      // 旧 system 消息不进历史；重建前统一清理 provider 专属块（thinking/signature）。
      const source = agent ? agent.state.messages : loadTranscript(file);
      const messages = hydrateMessages(canonicalizeMessages(source));
      let toolList = toolsEnabled ? buildTools(petControl, counter, memory, () => activeRun, {
        capabilitySearch: (p) => bodySurface.search(p),
        petPlayAction: bodyActuator ? (actionId) => bodyActuator.play(actionId) : null, bodyActuator,
      }) : [];
      if (toolsEnabled && bot && Array.isArray(bot.defs)) {
        for (const d of bot.defs) {
          toolList.push(tool(d.name, (p) => d.run(p)));
        }
      }
      for (const t of toolList) {
        if (!t || typeof t.execute !== "function") continue;
        const execute = t.execute;
        t.execute = async (...args) => {
          if (activeRun) activeRun.executedCalls = (activeRun.executedCalls || 0) + 1;
          const out = await execute.apply(t, args);
          const params = args[1] && typeof args[1] === "object" ? args[1] : {};
          const ok = !!(out && out.isError !== true && out.details && out.details.ok !== false);
          if (activeRun && ok) {
            if (t.name === "workspace_write" && typeof params.path === "string") {
              if (!Array.isArray(activeRun.artifacts)) activeRun.artifacts = [];
              if (!activeRun.artifacts.includes(params.path)) activeRun.artifacts.push(params.path);
            }
            // B4 上下文清单：记下本轮真正读/写过的文件（不含绝对路径与内容）。
            if (!Array.isArray(activeRun.files)) activeRun.files = [];
            if (t.name === "workspace_read" || t.name === "workspace_write") {
              noteAccessedFile(activeRun.files, { kind: "workspace", name: String(params.path || ""), path: String(params.path || "") });
            } else if (t.name === "user_folder_read" && out.details && out.details.folder) {
              noteAccessedFile(activeRun.files, {
                kind: "folder", name: String(out.details.folder.name || ""), path: String(out.details.path || params.path || ""),
              });
            } else if (t.name === "user_pick_image" && out.details) {
              noteAccessedFile(activeRun.files, { kind: "image", name: String(out.details.name || "图片") });
            }
            // M1 真实回执：只有白名单成功动作才允许提前收束（terminate）。
            if (activeRun.receiptMode) {
              const receipt = receiptFor({ tool: t.name, args: params, details: out.details, isError: false });
              if (receipt) { out.terminate = true; activeRun.receiptText = receipt; }
            }
            // bot_thread propose 是待确认提议，工作日志不能记成「已完成」。
            if (t.name === "bot_thread" && params.action === "propose") {
              const d = activeRun.toolDecisions.get(args[0]) || {};
              activeRun.toolDecisions.set(args[0], { ...d, decision: "proposed" });
            }
          }
          return out;
        };
      }
      allTools = toolList;
      const created = await mod.createPetAgent({
        provider: resolved.provider,
        baseUrl: resolved.baseUrl || "",
        apiKey: resolved.apiKey || "",
        features: cfg.features || resolved.features,
        thinkingLevel: wantThinking,
        modelId: resolved.modelId,
        systemPrompt: wantSystem,
        tools: toolList,
        messages,
        sessionId: "pet-main",
        prepareRequest,
        transformContext,
        timeoutMs: cfg.timeoutMs,
        ...(bot ? { beforeToolCall } : {}),
        finishTurn: createFinishTurn({ getRun: () => activeRun, getAgent: () => agent }),
      });
      agent = created.agent;
      const model = created.model;
      if (model) {
        const input = Array.isArray(model.input) ? model.input : caps.input;
        capabilities = {
          ...caps,
          contextWindow: Number(model.contextWindow) || caps.contextWindow,
          maxTokens: Number(model.maxTokens) || caps.maxTokens,
          thinking: model.reasoning === true,
          input,
          images: !!(cfg.features && cfg.features.images === true && input.includes("image")),
        };
      } else {
        capabilities = caps;
      }
      wire(agent);
      systemPrompt = wantSystem;
      providerId = resolved.provider;
      modelId = resolved.modelId;
      baseUrl = resolved.baseUrl || "";
      apiKey = key;
      featuresKey = wantFeatures;
      thinkingKey = wantThinking;
      timeoutKey = cfg.timeoutMs;
      memoryKey = !!memory; capabilityKey = wantCapabilityKey;
      rebuilds += 1;
      return agent;
    })();
    return initing.finally(() => { initing = null; });
  }

  function emitTurn(started, ok) {
    emit("chat", "chat.turn", { ms: Date.now() - started, tools: counter.count, ok });
  }

  /**
   * Harness 用：确保 agent 就绪，返回本轮可用的消息 / 摘要 / 能力 / 工具实例快照。
   * 只读快照；不改状态（真正的按 run 切换在 prompt() 的 applyPrepared 里）。
   */
  async function snapshotForRun(system) {
    const a = await ensure(system);
    return {
      messages: a.state.messages.slice(),
      summaryText,
      capabilities: capabilities ? { ...capabilities } : null,
      tools: allTools.slice(),
    };
  }

  async function prompt({ text, system, sections, onDelta, onTool, onAgentState, onThinking, onToolResult,
    source = "chat", budgetMs, maxToolCalls, allowedTools, originKey, label, sourceLabel, jobId, routineId,
    contextMeta, priority, prepared = null }) {
    const t = String(text == null ? "" : text).trim().slice(0, 2000);
    if (!t) return { ok: false, code: "E_CHAT_EMPTY" };
    if (activeRun) return { ok: false, code: "E_CHAT_BUSY", message: "上一轮还没结束" };
    const started = Date.now();
    const run = {
      id: `r${started.toString(36)}-${++runSeq}`,
      startedAt: started,
      originKey: typeof originKey === "string" && originKey ? originKey : defaultOriginKey,
      label: (typeof label === "string" && label.trim()) ? label.trim().slice(0, 80) : (source === "chat" ? "对话" : source),
      sourceLabel: (() => {
        if (typeof sourceLabel === "string" && sourceLabel.trim()) return sourceLabel.trim().slice(0, 160);
        const kind = source === "chat" ? "对话" : source === "skill" ? "技能" : source === "routine" ? "例程" : String(source || "对话");
        const text = (typeof label === "string" && label.trim()) ? label.trim().slice(0, 80) : "";
        return text && text !== kind ? `${kind} · ${text}` : kind;
      })(),
      jobId: jobId || "", routineId: routineId || "",
      onDelta, onTool, onAgentState, onThinking,
      onToolResult,
      toolDecisions: new Map(),
      source,
      maxToolCalls: Number(maxToolCalls) > 0 ? Math.floor(Number(maxToolCalls)) : 0,
      allowedTools: Array.isArray(allowedTools)
        ? Array.from(new Set(allowedTools.filter((x) => typeof x === "string" && x))) : null,
      toolCalls: 0,
      toolAttempts: 0,
      executedCalls: 0,
      approvalWaitMs: 0,
      queuedMs: 0,
      artifacts: [],
      files: [],
      usage: null,
      counted: new WeakSet(),
      steered: 0,
      contextMeta: contextMeta && typeof contextMeta === "object" ? contextMeta : null,
      contextSections: null,
      historyAtStart: "",
      priority: Number.isFinite(Number(priority)) ? Number(priority) : priorityForSource(source),
      schedAbort: new AbortController(),
      terminalCode: "",
      completed: false,
      abortCause: "",
      thinkingSent: false,
      userText: t,
      modelTurnCap: prepared && Number.isFinite(prepared.turnCap) ? prepared.turnCap : modelTurnCapFor(prepared && prepared.spec),
      phantomToolCalls: 0,
      phantomNudged: false,
      spec: prepared && prepared.spec ? prepared.spec : null,
      route: prepared && prepared.spec ? prepared.spec.kind : "",
      toolFamily: prepared && prepared.spec ? prepared.spec.toolFamily : "",
      reasonCode: prepared && prepared.reasonCode ? prepared.reasonCode : "",
      workingSet: null, workingSetApplied: false, surfacePlan: null,
      beforeLen: 0,
      modelTurns: 0,
      firstDeltaMs: null,
      receiptText: "",
      receiptMode: !!(prepared && prepared.spec && prepared.spec.kind === "act" && prepared.spec.reply === "receipt"),
    };
    activeRun = run;
    counter.count = 0;
    counter.sayTexts = [];
    counter.actionTypes = [];
    /** @type {any} */
    let a = null;
    let before = null;
    let timer = null;
    let timerLeft = 0;
    let timerStartedAt = 0;
    let releaseSlot = null;
    try {
      // F4 统一模型调度：一个模型槽；前台（chat）优先，已在跑的 run 不被中途抢占。
      if (scheduler) {
        const waitStart = Date.now();
        releaseSlot = await scheduler.acquire({
          priority: run.priority, source: run.source, runId: run.id, label: run.label,
        }, run.schedAbort.signal);
        run.queuedMs = Math.max(0, Date.now() - waitStart);
      }
      if (run.abortCause) return finishStopped(run, started, null);
      a = await ensure(system);
      if (run.abortCause) return finishStopped(run, started, null);
      // M5.5：例程 / 技能白名单里引用的插件工具已停用 / 卸载 → 整轮失败关闭（E_TOOL_UNAVAILABLE），
      // 不静默缩权、不回退到同名宿主工具；模型根本不会收到调用它的机会。
      if (Array.isArray(run.allowedTools)) {
        const available = new Set(allTools.map((t) => t && t.name).filter(Boolean));
        // 只把「插件工具」判为 stale：B1 原生工具 plugin_task_* 也以 plugin_ 开头，
        // 不能只看前缀；当前契约 / 退役快照的 pluginId 才是来源真值。
        const stale = run.allowedTools.filter((name) => {
          if (available.has(name) || toolContract(name)) return false;
          const retired = retiredToolContract(name);
          if (retired) return !!retired.pluginId;
          return name.startsWith("plugin_");
        });
        if (stale.length) {
          emitTurn(started, false);
          run.terminalCode = "E_TOOL_UNAVAILABLE";
          run.onAgentState?.("failed", { reason: "E_TOOL_UNAVAILABLE", phase: "error", holdMs: 1800 });
          return { ok: false, code: "E_TOOL_UNAVAILABLE", message: `引用的插件工具已停用或不存在：${stale.slice(0, 3).join("、")}`, runId: run.id, artifacts: [], usage: null };
        }
      }
      if (prepared && prepared.spec) { applyPrepared(a.state, run, prepared, allTools); lastRoute = run.route; }
      const cfg = loadAiConfig(configFile);
      currentSections = promptSections(sections, capabilities, run.spec, options.bodySurface ? bodySurface : null);
      run.contextSections = { ...currentSections };
      // B0.1：body digest 单列 ≤1KB 预算，但它仍是本轮真实输入的一部分，计入回执估算。
      if (currentSections && typeof currentSections.body === "string" && currentSections.body) {
        run.estimatedInputTokens = (Number(run.estimatedInputTokens) || 0)
          + Math.ceil(Buffer.byteLength(currentSections.body, "utf8") / 4);
      }
      run.historyAtStart = summaryText;
      before = a.state.messages.slice();
      // 单请求超时由 provider 的 timeoutMs 负责；这里只守「一次 run 的总预算」。
      const cfgBudget = Math.max(Number(cfg.runTimeoutMs) || 600000, Number(cfg.timeoutMs) || 60000);
      const budget = Number(budgetMs);
      const runTimeoutMs = Number.isFinite(budget) && budget >= 1000
        ? Math.min(cfgBudget, Math.floor(budget)) : cfgBudget;
      timerLeft = runTimeoutMs;
      const armTimer = () => {
        if (timer || run.abortCause) return;
        timerStartedAt = Date.now();
        timer = setTimeout(() => {
          timer = null;
          if (!run.abortCause) run.abortCause = "timeout";
          try { if (a && a.abort) a.abort(); } catch { /* 以 run 的结局为准 */ }
        }, Math.max(1, timerLeft));
      };
      // 等用户点审批不算模型时长：挂起总预算，确认/拒绝后接着用剩下的时间。
      run.suspendTimeout = () => {
        if (!timer) return;
        clearTimeout(timer);
        timer = null;
        timerLeft -= Date.now() - timerStartedAt;
        if (timerLeft < 1) timerLeft = 1;
      };
      run.resumeTimeout = armTimer;
      armTimer();
      if (run.abortCause) return finishStopped(run, started, before, a);
      await a.prompt(t);
      collectStateUsage(run, a, before);
      // 纠正提示是宿主临时注入的 synthetic user 消息：不进 canonical transcript（正文回复保留）。
      if (run.phantomNudged) a.state.messages = a.state.messages.filter((m) => !(m && m.synthetic));
      if (run.abortCause) return finishStopped(run, started, before, a);
      const last = lastAssistant(a.state.messages);
      if (last && (last.stopReason === "error" || last.stopReason === "aborted")) {
        if (before) a.state.messages = before;
        emitTurn(started, false);
        const code = last.stopReason === "aborted" ? "E_AI_TIMEOUT" : mapError(last.errorMessage);
        run.terminalCode = code;
        onAgentState?.("failed", { reason: code, phase: "error", holdMs: 1800 });
        return { ok: false, code, message: String(last.errorMessage || ""), runId: run.id,
          artifacts: Array.isArray(run.artifacts) ? run.artifacts.slice() : [], usage: run.usage || null };
      }
      const receiptText = run.receiptText || "";
      let textOut = last ? textOf(last) : "";
      if (receiptText) {
        // 真实回执进 canonical transcript：下一轮模型知道已经回过什么。
        try {
          // 必须带齐 pi-ai 的 assistant 字段（api/provider/model/usage）——否则下次请求转换会读 usage.totalTokens 崩掉。
          const receiptMsg = hydrateMessage({
            role: "assistant", content: [{ type: "text", text: receiptText }],
            stopReason: "stop", timestamp: Date.now(),
          });
          if (receiptMsg) a.state.messages.push(receiptMsg);
        } catch { /* ignore */ }
        if (!textOut) textOut = receiptText;
      }
      const compacted = applyCompaction(a); if (compacted) bodySurface.reset("compaction");
      saveMessages();
      emitTurn(started, true);
      const spoken = counter.sayTexts.filter(Boolean).at(-1) || "";
      const accepted = counter.actionTypes.length ? "已按你的要求发出动作指令。" : "";
      run.completed = true;
      return { ok: true, text: receiptText || textOut || spoken || accepted || "……", toolCalls: [], runId: run.id,
        artifacts: Array.isArray(run.artifacts) ? run.artifacts.slice() : [], usage: run.usage || null };
    } catch (e) {
      if (before && a) {
        try { a.state.messages = before; } catch { /* 恢复失败不影响错误返回 */ }
      }
      emitTurn(started, false);
      if (e && e.code) log(`[ai] session ${e.code}`);
      if (e && e.code === "E_SCHED_ABORTED" && !run.abortCause) run.abortCause = "user";
      const code = run.abortCause === "user" ? "E_AI_ABORTED"
        : run.abortCause === "timeout" ? "E_AI_TIMEOUT"
          : ((e && e.code) || "E_AI_DOWN");
      run.terminalCode = code;
      if (code !== "E_AI_ABORTED") {
        onAgentState?.("failed", { reason: code, phase: "error", holdMs: 1800 });
      }
      return { ok: false, code, message: String((e && e.message) || e), runId: run.id,
        artifacts: Array.isArray(run.artifacts) ? run.artifacts.slice() : [], usage: run.usage || null };
    } finally {
      if (timer) clearTimeout(timer);
      try { if (releaseSlot) releaseSlot(); } catch { /* 释放失败不覆盖本轮结果 */ }
      if (runJournal) {
        try {
          const finishedAt = Date.now();
          let status = "failed";
          if (run.completed) status = "done";
          else if (run.abortCause === "user" || run.terminalCode === "E_AI_ABORTED") status = "cancelled";
          else if (run.abortCause === "timeout" || run.terminalCode === "E_AI_TIMEOUT") status = "timeout";
          const code = status === "done" ? ""
            : (run.terminalCode || (run.abortCause === "user" ? "E_AI_ABORTED" : run.abortCause === "timeout" ? "E_AI_TIMEOUT" : "E_AI_DOWN"));
          // B4 清单按「本轮请求真正带上的 sections / 记忆 id / 文件」生成；不含正文。
          let context = null;
          try {
            context = buildContextManifest({
              sections: run.contextSections || currentSections,
              summaryText: run.historyAtStart || "",
              memory: run.contextMeta && run.contextMeta.memory,
              files: run.files,
            });
          } catch { context = null; }
          runJournal.add({
            id: run.id, source: run.source, label: run.label, originKey: run.originKey,
            jobId: run.jobId, routineId: run.routineId,
            startedAt: run.startedAt, finishedAt, durationMs: finishedAt - run.startedAt,
            status, code: code || undefined,
            toolCalls: run.executedCalls, toolAttempts: run.toolAttempts, approvalWaitMs: run.approvalWaitMs,
            provider: providerId, model: modelId,
            usage: run.usage || undefined, context: context || undefined,
            steered: run.steered || undefined, queuedMs: run.queuedMs || undefined,
            route: run.route || undefined,
            toolFamily: run.toolFamily || undefined,
            reasonCode: run.reasonCode || undefined,
            modelTurns: run.modelTurns || undefined,
            phantomToolCalls: run.phantomToolCalls || undefined,
            firstDeltaMs: run.firstDeltaMs == null ? undefined : run.firstDeltaMs,
            estimatedInputTokens: run.estimatedInputTokens == null ? undefined : run.estimatedInputTokens, capabilitySearch: run.capabilitySearch || undefined,
            inputBudgetTokens: run.inputBudgetTokens == null ? undefined : run.inputBudgetTokens,
            ...(Array.isArray(run.plugins) && run.plugins.length ? { plugins: run.plugins } : {}),
          });
        } catch (e) { log(`[run-journal] 记录失败：${e && e.message ? e.message : e}`); }
      }
      activeRun = null;
    }
  }

  /** 取消 / 单轮预算到期：回滚整轮（含用户消息）并清掉 thinking。 */
  function finishStopped(run, started, before, a) {
    if (before && a) {
      try { a.state.messages = before; } catch { /* ignore */ }
    }
    if (a) { try { a.abort && a.abort(); } catch { /* ignore */ } }
    emitTurn(started, false);
    const extra = { runId: run.id, artifacts: Array.isArray(run.artifacts) ? run.artifacts.slice() : [], usage: run.usage || null };
    if (run.abortCause === "user") {
      return { ok: false, code: "E_AI_ABORTED", message: "已停止", ...extra };
    }
    run.onAgentState?.("failed", { reason: "E_AI_TIMEOUT", phase: "error", holdMs: 1800 });
    return { ok: false, code: "E_AI_TIMEOUT", message: "本轮对话超过总时长", ...extra };
  }

  /** F4：运行中插话（steer）：把新的一句用户消息交给当前 pi-agent 轮次，在下一个回合边界注入。 */
  function steer(text) {
    const t = String(text == null ? "" : text).trim().slice(0, 2000);
    if (!t) return { ok: false, code: "E_CHAT_EMPTY" };
    const run = activeRun;
    if (!run || run.abortCause || !agent || typeof agent.steer !== "function") {
      return { ok: false, code: "E_NO_ACTIVE_RUN" };
    }
    try {
      agent.steer({ role: "user", content: [{ type: "text", text: t }], timestamp: Date.now() });
    } catch (e) {
      return { ok: false, code: "E_STEER", message: String((e && e.message) || e) };
    }
    run.steered = (run.steered || 0) + 1;
    return { ok: true, steered: true, runId: run.id };
  }

  function abort() {
    const run = activeRun;
    if (!run) return { ok: true, aborted: false };
    run.abortCause = run.abortCause || "user";
    try { run.schedAbort && run.schedAbort.abort(); } catch { /* ignore */ }
    try { if (agent && agent.abort) agent.abort(); } catch { /* 结果按 abortCause 处理 */ }
    return { ok: true, aborted: true };
  }

  function reset() {
    if (activeRun) {
      activeRun.abortCause = activeRun.abortCause || "user";
      try { activeRun.schedAbort && activeRun.schedAbort.abort(); } catch { /* ignore */ }
      try { if (agent && agent.abort) agent.abort(); } catch { /* ignore */ }
    }
    if (bot && bot.approvals && typeof bot.approvals.cancelOrigin === "function") bot.approvals.cancelOrigin(defaultOriginKey);
    agent = null;
    activeRun = null;
    if (unsub) { try { unsub(); } catch { /* ignore */ } unsub = null; }
    systemPrompt = "";
    providerId = "";
    modelId = "";
    baseUrl = "";
    apiKey = "";
    featuresKey = "";
    thinkingKey = "";
    timeoutKey = 0;
    memoryKey = false;
    capabilities = null;
    currentSections = {};
    summaryText = "";
    bodySurface.reset("reset");
    try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(summaryFile, { force: true }); } catch { /* ignore */ }
    return { ok: true };
  }

  async function status() {
    const cfg = loadAiConfig(configFile);
    return describeAiStatus({
      cfg, credentials,
      sessionCount: agent ? agent.state.messages.length : 0,
    });
  }

  function dispose() {
    if (activeRun) {
      activeRun.abortCause = activeRun.abortCause || "user";
      try { activeRun.schedAbort && activeRun.schedAbort.abort(); } catch { /* ignore */ }
    }
    activeRun = null;
    if (unsub) { try { unsub(); } catch { /* ignore */ } unsub = null; }
    try { agent && agent.abort && agent.abort(); } catch { /* ignore */ }
  }

  function debug() {
    return {
      rebuilds,
      hasAgent: !!agent,
      active: !!activeRun,
      summaryChars: summaryText.length,
      messages: agent ? agent.state.messages.length : 0,
      capabilities: capabilities ? { ...capabilities } : null,
      route: lastRoute,
      surface: bodySurface.debug(),
    };
  }

  return { prompt, steer, abort, reset, status, dispose, debug, snapshotForRun, /** 仅供测试 */ _state: () => ({ agent, systemPrompt, modelId }) };
}

module.exports = { createAiSession, buildTools, mapError, cleanSections, withPromptSections };
