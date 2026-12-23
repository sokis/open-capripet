// ai/host.js — ctx.ai.* 与面板 AI 配置的宿主实现：配置、凭据、出网、超时、遥测。
"use strict";
const path = require("path");
const { THINKING_LEVELS, loadAiConfig, saveAiConfig, normalizeConfig } = require("./config.js");
const { agentCall } = require("./agent-bridge.js");
const { PET_TOOLS } = require("./tools.js");
const { createAiSession } = require("./session.js");
const { createCredentialStore } = require("./credentials.js");
const { loadPetAgent } = require("./loader.js");
const { resolveModel } = require("./model.js");
const { mapError } = require("./errors.js");
const { describeAiStatus } = require("./status.js");
const { buildRecall } = require("../companion/recall.js");
const {
  listProviders, getProvider, isKnownProvider, validateProviderConfig, hasConsent,
} = require("./providers.js");

/** 从 OpenAI 风格 messages 里取最后一条 user 文本（兼容旧 `{messages}` 调用）。 */
function extractText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      return m.content.filter((c) => c && c.type === "text").map((c) => c.text).join("");
    }
  }
  return "";
}

function extractSystem(messages) {
  if (!Array.isArray(messages)) return "";
  const m = messages.find((x) => x && x.role === "system");
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content)) {
    return m.content.filter((c) => c && c.type === "text").map((c) => c.text).join("");
  }
  return "";
}

const MAX_MESSAGES = 40;
const MAX_MESSAGE_BYTES = 64 * 1024;

function validateMessages(messages) {
  if (!Array.isArray(messages) || !messages.length) return "messages 不能为空";
  if (messages.length > MAX_MESSAGES) return "messages 过多";
  let bytes = 0;
  for (const m of messages) {
    if (!m || typeof m !== "object") return "messages 项非法";
    if (m.role !== "system" && m.role !== "user" && m.role !== "assistant" && m.role !== "tool") return "role 非法";
    if (typeof m.content !== "string" && !Array.isArray(m.tool_calls)) return "content 非法";
    bytes += Buffer.byteLength(String(m.content || ""), "utf8");
  }
  return bytes > MAX_MESSAGE_BYTES ? "messages 过大" : null;
}

function createAiHost({
  userData, log = () => {}, emit = () => {}, petControl,
  onBeat, onDelta, onTool, onAgentState, onThinking, safeStorage, agentModule,
  keychain, createAgent, getMemory, getWorklog, bot, runJournal, scheduler,
  harness, bodyPercept, bodySurface, bodyActuator,
}) {
  const beat = (name) => { if (typeof onBeat === "function") onBeat(name); };
  const agentState = (name, info) => { if (typeof onAgentState === "function") onAgentState(name, info || {}); };
  const configFile = path.join(userData, "agent", "ai.json");
  const credentials = createCredentialStore({
    file: path.join(userData, "agent", "credentials.json"),
    safeStorage,
    keychain,
    log,
  });
  const load = () => loadAiConfig(configFile);
  const session = petControl
    ? createAiSession({ userData, log, emit, petControl, credentials, createAgent, getMemory, bot, runJournal, scheduler, bodySurface, bodyActuator })
    : null;
  const wrapError = (e) => {
    const message = String((e && e.message) || e);
    const own = e && typeof e.code === "string" && /^E_[A-Z0-9_]+$/.test(e.code) ? e.code : "";
    return {
      ok: false,
      code: own || mapError(message, { status: e && e.status }),
      message,
    };
  };
  const moduleOf = async () => (agentModule || loadPetAgent());

  function configView(cfg) {
    const provider = getProvider(cfg.provider) || getProvider("ollama");
    const validation = validateProviderConfig(provider.id, cfg.baseUrl);
    const cred = credentials.status(provider.id);
    const consentKey = validation.ok ? validation.consentKey : null;
    const consent = !!(validation.ok && validation.requiresConsent && consentKey
      && cfg.cloudConsent && cfg.cloudConsent[consentKey]);
    return {
      provider: cfg.provider,
      providerLabel: provider.label,
      kind: provider.kind,
      cloud: validation.ok
        && (provider.kind === "cloud" || (provider.kind === "custom" && !validation.local)),
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      thinkingLevel: cfg.thinkingLevel,
      timeoutMs: cfg.timeoutMs,
      runTimeoutMs: cfg.runTimeoutMs,
      features: cfg.features,
      requiresConsent: !!(validation.ok && validation.requiresConsent),
      consent,
      consentKey: consentKey || null,
      hasKey: !!cred.hasKey,
      keyHint: cred.hint || "",
      baseUrlEditable: !!provider.baseUrlEditable,
      validation: validation.ok ? null : { code: validation.code, message: validation.message },
    };
  }

  function configGet() {
    const cfg = load();
    return {
      ok: true,
      config: configView(cfg),
      providers: listProviders(),
      persistentKeys: credentials.persistent(),
    };
  }

  function configSet(patch) {
    const cur = load();
    const p = patch && typeof patch === "object" ? patch : {};
    const providerId = typeof p.provider === "string" && p.provider ? p.provider : cur.provider;
    if (!isKnownProvider(providerId)) return { ok: false, code: "E_ARGS", error: "未知模型服务" };
    const meta = getProvider(providerId);
    let baseUrl = meta.baseUrlEditable
      ? (p.baseUrl !== undefined
        ? String(p.baseUrl || "").trim()
        : (providerId === cur.provider ? cur.baseUrl : (providerId === "ollama" ? meta.defaultBaseUrl : "")))
      : "";
    const validation = validateProviderConfig(providerId, baseUrl);
    if (!validation.ok) return { ok: false, code: validation.code, error: validation.message };
    baseUrl = validation.baseUrl;
    let model = p.model !== undefined ? String(p.model || "").trim() : cur.model;
    // 换服务时不沿用旧服务的模型名，避免拿 A 家的模型去请求 B 家。
    if (providerId !== cur.provider && p.model === undefined) model = "";
    const thinking = p.thinkingLevel !== undefined ? String(p.thinkingLevel) : cur.thinkingLevel;
    if (!THINKING_LEVELS.includes(thinking)) {
      return { ok: false, code: "E_ARGS", error: "推理档位非法" };
    }
    const timeout = p.timeoutMs !== undefined ? Number(p.timeoutMs) : cur.timeoutMs;
    if (!Number.isFinite(timeout) || timeout < 1000 || timeout > 300000) {
      return { ok: false, code: "E_ARGS", error: "超时时间需在 1–300 秒之间" };
    }
    const runTimeout = p.runTimeoutMs !== undefined ? Number(p.runTimeoutMs) : cur.runTimeoutMs;
    if (!Number.isFinite(runTimeout) || runTimeout < 1000 || runTimeout > 3600000) {
      return { ok: false, code: "E_ARGS", error: "单轮总时长需在 1 秒–1 小时之间" };
    }
    const features = p.features && typeof p.features === "object" && !Array.isArray(p.features)
      ? { ...cur.features, ...p.features }
      : cur.features;
    const cloudConsent = { ...cur.cloudConsent };
    if (validation.requiresConsent && validation.consentKey) {
      if (p.consent === true) cloudConsent[validation.consentKey] = new Date().toISOString();
      else if (p.consent === false) delete cloudConsent[validation.consentKey];
    }
    const next = normalizeConfig({
      ...cur,
      provider: providerId,
      model,
      baseUrl,
      thinkingLevel: thinking,
      timeoutMs: timeout,
      runTimeoutMs: runTimeout,
      features,
      cloudConsent,
    });
    const saved = saveAiConfig(configFile, next);
    if (!saved.ok) return { ok: false, code: "E_CONFIG_SAVE", error: saved.message };
    return { ok: true, ...configGet() };
  }

  function keySet(providerId, key) {
    if (!isKnownProvider(providerId)) return { ok: false, code: "E_ARGS", error: "未知模型服务" };
    const r = credentials.set(providerId, key);
    if (!r.ok) return r;
    return { ok: true, hasKey: true, hint: r.hint, persistent: r.persistent };
  }

  function keyClear(providerId) {
    if (!isKnownProvider(providerId)) return { ok: false, code: "E_ARGS", error: "未知模型服务" };
    credentials.clear(providerId);
    return { ok: true, hasKey: false };
  }

  async function models(providerId, baseUrlOverride) {
    if (!isKnownProvider(providerId)) return { ok: false, code: "E_ARGS", error: "未知模型服务" };
    const provider = getProvider(providerId);
    const cfg = load();
    if (provider.kind === "cloud") {
      const mod = await moduleOf();
      if (typeof mod.getProviderModels !== "function") {
        return { ok: false, code: "E_AI_DOWN", error: "模型目录不可用" };
      }
      return { ok: true, provider: providerId, models: mod.getProviderModels(providerId) };
    }
    let baseUrl = typeof baseUrlOverride === "string" && baseUrlOverride.trim()
      ? baseUrlOverride.trim()
      : (providerId === cfg.provider ? cfg.baseUrl : provider.defaultBaseUrl);
    const validation = validateProviderConfig(providerId, baseUrl);
    if (!validation.ok) return { ok: false, code: validation.code, error: validation.message };
    baseUrl = validation.baseUrl;
    if (providerId === "custom" && validation.requiresConsent && !hasConsent(cfg, providerId, baseUrl)) {
      return { ok: false, code: "E_AI_CONSENT", error: "联网获取模型列表前需要先同意该服务" };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      if (providerId === "ollama") {
        const res = await fetch(`${baseUrl}/api/tags`, { signal: ctrl.signal, redirect: "manual" });
        if (res.status >= 300 && res.status < 400) throw Object.assign(new Error("模型服务返回了重定向"), { code: "E_AI_ENDPOINT" });
        if (!res.ok) throw Object.assign(new Error(`Ollama 返回 ${res.status}`), { status: res.status });
        const data = await res.json();
        const list = (Array.isArray(data && data.models) ? data.models : [])
          .map((m) => String((m && m.name) || "")).filter(Boolean)
          .map((id) => ({ id, name: id }));
        return { ok: true, provider: providerId, models: list };
      }
      // 只有会带鉴权头的兼容端点才读 Key；Ollama 不碰钥匙串。
      const key = credentials.get(providerId) || "";
      const headers = {};
      if (key) headers.authorization = `Bearer ${key}`;
      const res = await fetch(`${baseUrl}/models`, { headers, signal: ctrl.signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400) throw Object.assign(new Error("模型服务返回了重定向"), { code: "E_AI_ENDPOINT" });
      if (!res.ok) throw Object.assign(new Error(`模型列表返回 ${res.status}`), { status: res.status });
      const data = await res.json();
      const list = (Array.isArray(data && data.data) ? data.data : (Array.isArray(data) ? data : []))
        .map((m) => String((m && (m.id || m.name)) || "")).filter(Boolean)
        .map((id) => ({ id, name: id }));
      return { ok: true, provider: providerId, models: list };
    } catch (e) {
      if (e && e.name === "AbortError") return { ok: false, code: "E_AI_TIMEOUT", error: "获取模型列表超时" };
      const code = e && typeof e.code === "string" && /^E_AI_/.test(e.code)
        ? e.code : mapError(e && e.message, { status: e && e.status });
      return { ok: false, code, error: String((e && e.message) || e) };
    } finally { clearTimeout(timer); }
  }

  async function test() {
    try {
      const cfg = load();
      const providerId = cfg.provider || "ollama";
      const key = providerId === "ollama" ? "" : (credentials.get(providerId) || "");
      const resolved = await resolveModel(cfg, { apiKey: key });
      const mod = await moduleOf();
      if (typeof mod.testPetProvider !== "function") {
        return { ok: false, code: "E_AI_DOWN", error: "连接测试不可用" };
      }
      const out = await mod.testPetProvider({
        provider: resolved.provider,
        modelId: resolved.modelId,
        baseUrl: resolved.baseUrl || "",
        apiKey: resolved.apiKey || "",
        features: resolved.features,
        timeoutMs: cfg.timeoutMs,
      });
      return {
        ok: true,
        provider: resolved.provider,
        model: resolved.modelId,
        text: out && out.text ? String(out.text).slice(0, 200) : "",
      };
    } catch (e) {
      return wrapError(e);
    }
  }

  function chat(params) {
    return new Promise((resolve) => {
      const cfg = load();
      const p = params && typeof params === "object" ? params : {};
      const bad = validateMessages(p.messages);
      if (bad) return resolve({ ok: false, code: "E_ARGS", message: bad });
      beat("thinking");
      const started = Date.now();
      (async () => {
        const providerId = cfg.provider || "ollama";
        const key = providerId === "ollama" ? "" : (credentials.get(providerId) || "");
        const resolved = await resolveModel(cfg, { apiKey: key });
        const mod = await moduleOf();
        if (typeof mod.petChat !== "function") throw Object.assign(new Error("模型调用不可用"), { code: "E_AI_DOWN" });
        return mod.petChat({
          provider: resolved.provider,
          modelId: typeof p.model === "string" && p.model ? p.model : resolved.modelId,
          baseUrl: resolved.baseUrl || "",
          apiKey: resolved.apiKey || "",
          features: resolved.features,
          messages: p.messages,
          tools: p.tools === true ? PET_TOOLS : null,
          timeoutMs: cfg.timeoutMs,
        });
      })().then((out) => {
        emit("chat", "chat.turn", { ms: Date.now() - started, tools: out.toolCalls.length, ok: true });
        resolve({ ok: true, text: out.text, toolCalls: out.toolCalls });
      }).catch((e) => {
        emit("chat", "chat.turn", { ms: Date.now() - started, tools: 0, ok: false });
        if (e && e.code) log(`[ai] chat ${e.code}`);
        beat("reply");
        resolve(wrapError(e));
      });
    });
  }

  let agentTail = Promise.resolve();
  let activeRequestId = "";

  /** B4：按当前这句话临时检索相关记忆 / 已结束任务 / 工作日志；结果只进本轮 sections，不落盘。 */
  function recallFor(text) {
    try {
      const memory = typeof getMemory === "function" ? getMemory() : null;
      if (!memory || typeof memory.statePublic !== "function") return null;
      const jobs = bot && bot.routines && typeof bot.routines.listJobs === "function" ? bot.routines.listJobs() : [];
      const wl = typeof getWorklog === "function" ? getWorklog() : null;
      const worklog = wl && typeof wl.list === "function" ? wl.list(120) : [];
      const r = buildRecall({ memory: memory.statePublic(), jobs, worklog, query: text, now: Date.now() });
      return r && r.section ? r : null;
    } catch { return null; }
  }

  /**
   * 位置/窗口/屏幕是每次现场都该知道的“我在哪”：从 petControl.query() 取当前真实窗口几何，
   * 作为独立 place section 注入（不进 body digest，不改变 BODY_FIELDS 分级与 1KB 预算）。
   * 只描述宠物自己的窗口与所在屏幕；不包含别的应用窗口。
   */
  function placeFor() {
    try {
      const q = petControl && typeof petControl.query === "function" ? petControl.query() : null;
      const b = q && q.pos && q.size ? q : (q && q.body ? q.body : null);
      if (!b || !b.pos || !b.size) return "";
      const x = Number(b.pos.x), y = Number(b.pos.y), w = Number(b.size.w), h = Number(b.size.h);
      if (![x, y, w, h].every(Number.isFinite)) return "";
      let line = `我当前在屏幕坐标 (${Math.round(x)}, ${Math.round(y)})，我的窗口 ${Math.round(w)}×${Math.round(h)}`;
      const d = b.display && typeof b.display === "object" ? b.display : null;
      const db = d && d.bounds, wa = d && (d.workArea || d.bounds);
      if (db && [db.width, db.height].every((v) => Number.isFinite(Number(v)))) {
        line += `；所在屏幕 ${Math.round(Number(db.width))}×${Math.round(Number(db.height))}`;
      }
      if (wa && [wa.x, wa.y, wa.width, wa.height].every((v) => Number.isFinite(Number(v)))) {
        line += `（可用区域从 (${Math.round(Number(wa.x))}, ${Math.round(Number(wa.y))}) 起 ${Math.round(Number(wa.width))}×${Math.round(Number(wa.height))}）`;
      }
      if (b.cursor && Number.isFinite(Number(b.cursor.x)) && Number.isFinite(Number(b.cursor.y))) {
        line += `；光标 (${Math.round(Number(b.cursor.x))}, ${Math.round(Number(b.cursor.y))})`;
      }
      return line + "。";
    } catch { return ""; }
  }

  async function runAgentOnce(p) {
    const cfg = load();
    beat("thinking");
    const started = Date.now();
    // 配置了外部 pi agent 服务时优先转发；否则走宿主内嵌的单会话 Agent。
    if (cfg.agentEndpoint) {
      try {
        const out = await agentCall(cfg, p);
        emit("chat", "chat.turn", { ms: Date.now() - started, tools: out.steps.length, ok: true });
        return { ok: true, text: out.text, steps: out.steps };
      } catch (e) {
        if (e && e.code === "E_AI_NO_AGENT") {
          agentState("failed", { reason: "E_AI_NO_AGENT", phase: "error", holdMs: 1800 });
          beat("reply");
          return { ok: false, code: "E_AI_NO_AGENT", message: e.message };
        }
        emit("chat", "chat.turn", { ms: Date.now() - started, tools: 0, ok: false });
        agentState("failed", { reason: (e && e.code) || "E_AI_DOWN", phase: "error", holdMs: 1800 });
        beat("reply");
        return wrapError(e);
      }
    }
    if (!session) {
      agentState("failed", { reason: "E_AI_NO_AGENT", phase: "error", holdMs: 1800 });
      beat("reply");
      return { ok: false, code: "E_AI_NO_AGENT", message: "行为原语不可用" };
    }
    const phrase = typeof p.text === "string" ? p.text : extractText(p.messages);
    const baseSections = p.sections && typeof p.sections === "object" && !Array.isArray(p.sections)
      ? { ...p.sections } : {};
    // B0.1：每轮都注入身体感知 digest（≤1KB）；无快照时清掉旧 body，避免拿过期内容冒充现场。
    try {
      const bodyText = bodyPercept && typeof bodyPercept.section === "function" ? bodyPercept.section() : "";
      if (bodyText) baseSections.body = bodyText;
      else delete baseSections.body;
    } catch { /* 身体感知失败不能阻断对话 */ }
    const placeText = placeFor();
    if (placeText) baseSections.place = placeText;
    const recall = recallFor(phrase);
    if (recall) baseSections.recall = recall.section;
    const memory = typeof getMemory === "function" ? getMemory() : null;
    const contextMeta = memory ? {
      memory: {
        digest: typeof baseSections.memory === "string" && !!baseSections.memory,
        ...(recall && recall.meta ? recall.meta : {}),
      },
    } : null;
    const systemText = typeof p.system === "string" ? p.system : extractSystem(p.messages);
    // M1：每轮用户消息先得到 RunSpec + 工作集 + 本轮工具族（Harness.prepareRun）。
    let prepared = null;
    if (harness && typeof harness.prepareRun === "function") {
      try {
        const snapshot = await session.snapshotForRun(systemText);
        prepared = harness.prepareRun({ text: phrase, snapshot, contextMeta });
      } catch { prepared = null; }
    }
    activeRequestId = p.id ? String(p.id) : "";
    let r;
    try {
      r = await session.prompt({
      text: phrase,
      system: systemText,
      sections: Object.keys(baseSections).length ? baseSections : undefined,
      contextMeta,
      ...(prepared ? { prepared } : {}),
      // 流式回调带上 chat id；旧插件不带 id 时不会误推给当前会话。
      onDelta: (text) => { if (typeof onDelta === "function" && p.id) onDelta(p.id, text); },
      onTool: (name) => { if (typeof onTool === "function" && p.id) onTool(p.id, name); },
      onToolResult: (name, info) => {
        const worklog = typeof getWorklog === "function" ? getWorklog() : null;
        if (worklog && typeof worklog.recordTool === "function") worklog.recordTool(name, info || {});
      },
      onThinking: () => { if (typeof onThinking === "function" && p.id) onThinking(p.id); },
      onAgentState: (name, info) => agentState(name, info || {}),
        source: "chat", originKey: "chat", label: "对话",
      });
    } finally {
      activeRequestId = "";
    }
    if (!r || r.ok === false) beat("reply");
    return r;
  }

  /** 串行队列：运行中再次发消息先排队，当前 run 结束后再处理（一段对话内有序）。 */
  function agent(params) {
    const p = params && typeof params === "object" ? params : {};
    const job = agentTail.then(() => runAgentOnce(p), () => runAgentOnce(p));
    agentTail = job.then(() => undefined, () => undefined);
    return job;
  }

  function abort() {
    if (load().agentEndpoint) {
      return { ok: false, code: "E_AI_UNSUPPORTED", message: "外部 Agent 不支持停止" };
    }
    return session ? session.abort() : { ok: true, aborted: false };
  }

  /** F4：运行中插话（只对主聊天会话有效；外部 Agent 桥不支持）。 */
  function steer(text) {
    if (load().agentEndpoint) return { ok: false, code: "E_AI_UNSUPPORTED" };
    if (!session) return { ok: false, code: "E_NO_SESSION" };
    const r = session.steer(text);
    return r && r.ok ? { ...r, id: activeRequestId } : r;
  }

  function reset() {
    return session ? session.reset() : { ok: true };
  }

  async function status() {
    const cfg = load();
    const out = session
      ? await session.status()
      : await describeAiStatus({ cfg, credentials, sessionCount: 0, agentModule });
    return { ...out, model: out.model || cfg.model, agent: !!cfg.agentEndpoint };
  }

  return {
    chat, agent, steer, abort, reset, status,
    configGet, configSet, keySet, keyClear, models, test,
    configFile, credentials,
    debug: () => (session ? session.debug() : {
      rebuilds: 0, hasAgent: false, active: false, summaryChars: 0, messages: 0, capabilities: null,
    }),
  };
}

module.exports = { createAiHost, validateMessages };
