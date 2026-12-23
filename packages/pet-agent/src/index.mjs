// pet-agent — 把 pi-agent-core 与 pi-ai provider 装配成单会话 Agent。
// 宿主只通过本模块接触 pi 生态；工具由宿主注入，执行在宿主侧，沙箱不参与。
// 模型接入约定：provider 为 pi-ai 内置 id（deepseek / moonshotai-cn / … / openai），
// 或本项目的 ollama / custom（OpenAI 兼容端点）。apiKey 由宿主从系统钥匙串读出后传入，
// 本模块不落盘、不打印密钥。
import { Agent } from "@earendil-works/pi-agent-core";
import { createModels, createProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { moonshotaiCnProvider } from "@earendil-works/pi-ai/providers/moonshotai-cn";
import { moonshotaiProvider } from "@earendil-works/pi-ai/providers/moonshotai";
import { minimaxCnProvider } from "@earendil-works/pi-ai/providers/minimax-cn";
import { minimaxProvider } from "@earendil-works/pi-ai/providers/minimax";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";

const BUILTIN = {
  deepseek: deepseekProvider,
  "moonshotai-cn": moonshotaiCnProvider,
  moonshotai: moonshotaiProvider,
  "minimax-cn": minimaxCnProvider,
  minimax: minimaxProvider,
  openai: openaiProvider,
};

// 不自动跟随重定向：避免请求头里的 API Key 被带到另一个地址。
async function guardedFetch(input, init) {
  const res = await fetch(input, { ...(init || {}), redirect: "manual" });
  if (res.status >= 300 && res.status < 400) {
    throw new Error("E_AI_ENDPOINT 模型服务返回了重定向，已拒绝跟随");
  }
  return res;
}

// Ollama 的 OpenAI 兼容端点对 thinking 模型（如 gemma4:e4b）默认开启隐藏推理；
// 应用内 thinking 关闭时，若不显式关闭，模型会先跑一段 reasoning 才给可见文本，
// 本地会话首 token 会从 ~0.2s 拖到 3-8s。`reasoning_effort:"none"` 在 Ollama 0.40+
// 的 /v1 已实测生效；同时带上原生 `think:false` 兼容已修复该参数的版本。
// keep_alive 让本地模型在两次对话间保持热态，避免闲置 5 分钟后首条消息冷加载。
const OLLAMA_KEEP_ALIVE = "30m";
function ollamaFetch(thinkingOff) {
  return async (input, init) => {
    if (init && typeof init.body === "string") {
      try {
        const body = JSON.parse(init.body);
        if (body && typeof body === "object" && !Array.isArray(body)) {
          if (body.keep_alive === undefined) body.keep_alive = OLLAMA_KEEP_ALIVE;
          if (thinkingOff) {
            if (body.reasoning_effort === undefined) body.reasoning_effort = "none";
            if (body.think === undefined) body.think = false;
          }
          init = { ...init, body: JSON.stringify(body) };
        }
      } catch { /* 非 JSON 请求原样转发，别让补丁阻断调用 */ }
    }
    return guardedFetch(input, init);
  };
}

function fail(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function normalizeFeatures(features) {
  const f = features && typeof features === "object" ? features : {};
  const ctx = Number(f.contextWindow);
  const max = Number(f.maxTokens);
  return {
    tools: f.tools !== false,
    images: f.images === true,
    contextWindow: Number.isFinite(ctx) && ctx >= 1024 ? Math.floor(ctx) : 128000,
    maxTokens: Number.isFinite(max) && max > 0 ? Math.floor(max) : 8192,
  };
}

function customModel({ provider, modelId, baseUrl, features }) {
  const f = normalizeFeatures(features);
  return {
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider,
    baseUrl,
    reasoning: false,
    input: f.images ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: f.contextWindow,
    maxTokens: f.maxTokens,
  };
}

function customProvider({ provider, label, baseUrl, modelId, apiKey, features }) {
  const key = typeof apiKey === "string" && apiKey ? apiKey : "local";
  return createProvider({
    id: provider,
    name: label || provider,
    baseUrl,
    auth: {
      apiKey: {
        name: label || provider,
        resolve: async () => ({ auth: { apiKey: key }, source: key === "local" ? "local" : "stored" }),
      },
    },
    models: [customModel({ provider, modelId, baseUrl, features })],
    api: openAICompletionsApi(),
  });
}

async function buildModels({ provider, modelId, baseUrl, apiKey, features }) {
  if (typeof provider !== "string" || !provider) throw fail("E_AI_ENDPOINT", "缺少模型服务");
  const credentials = new InMemoryCredentialStore();
  const models = createModels({ credentials });
  const builtin = Object.prototype.hasOwnProperty.call(BUILTIN, provider);
  if (builtin) {
    if (!modelId) throw fail("E_AI_NO_MODEL", "缺少模型");
    if (typeof apiKey === "string" && apiKey) {
      await credentials.modify(provider, async () => ({ type: "api_key", key: apiKey }));
    }
    models.setProvider(BUILTIN[provider]());
  } else if (provider === "ollama" || provider === "custom") {
    if (!modelId) throw fail("E_AI_NO_MODEL", "缺少模型");
    if (!baseUrl) throw fail("E_AI_ENDPOINT", "缺少模型服务地址");
    models.setProvider(customProvider({
      provider,
      label: provider === "ollama" ? "Ollama" : "Custom",
      baseUrl,
      modelId,
      apiKey,
      features,
    }));
  } else {
    throw fail("E_AI_ENDPOINT", `未知模型服务：${provider}`);
  }
  const model = models.getModel(provider, modelId);
  if (!model) throw fail("E_AI_NO_MODEL", `模型不存在：${modelId}`);
  return { models, model };
}

/** pi-ai 内置 provider 的静态模型目录（不联网、不含密钥）。 */
export function getProviderModels(provider) {
  const factory = BUILTIN[provider];
  if (!factory) return [];
  try {
    return factory().getModels().map((m) => ({
      id: m.id,
      name: m.name || m.id,
      reasoning: !!m.reasoning,
      input: Array.isArray(m.input) ? m.input : ["text"],
      contextWindow: Number(m.contextWindow) || 0,
      maxTokens: Number(m.maxTokens) || 0,
    }));
  } catch {
    return [];
  }
}

export function getBuiltinProviderIds() {
  return Object.keys(BUILTIN);
}

/**
 * 创建/重建单会话 Agent。
 * @param {{ provider: string, modelId: string, baseUrl?: string, apiKey?: string, features?: object,
 *   thinkingLevel?: string, systemPrompt?: string, tools?: any[], messages?: any[], sessionId?: string }} opts
 */
export async function createPetAgent({
  provider, modelId, baseUrl, apiKey, features, thinkingLevel,
  systemPrompt, tools = [], messages, sessionId, prepareRequest, transformContext, timeoutMs,
  beforeToolCall, afterToolCall, finishTurn,
}) {
  const { models, model } = await buildModels({ provider, modelId, baseUrl, apiKey, features });
  const level = model.reasoning && typeof thinkingLevel === "string" && thinkingLevel
    ? thinkingLevel : "off";
  const agent = new Agent({
    initialState: {
      systemPrompt, model, tools, thinkingLevel: level,
      // messages 交给 initialState：Agent 会在开头补上带工具声明的 system 消息；
      // 不能再建好后整数组覆盖 state.messages，否则 system prompt 会被丢掉。
      ...(Array.isArray(messages) && messages.length ? { messages } : {}),
    },
    streamFn: (m, context, options) => models.streamSimple(m, context, {
      ...(options || {}),
      ...(Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
        ? { timeoutMs: Math.floor(Number(timeoutMs)) } : {}),
      fetch: provider === "ollama" ? ollamaFetch(level === "off") : guardedFetch, maxRetries: 0,
    }),
    ...(sessionId ? { sessionId } : {}),
    ...(typeof prepareRequest === "function" ? { prepareRequest } : {}),
    ...(typeof transformContext === "function" ? { transformContext } : {}),
    ...(typeof beforeToolCall === "function" ? { beforeToolCall } : {}),
    ...(typeof afterToolCall === "function" ? { afterToolCall } : {}),
    ...(typeof finishTurn === "function" ? { finishTurn } : {}),
  });
  return { agent, model };
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c && c.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("");
}

function dataUrlImage(url) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(String(url || ""));
  if (!m) return null;
  return { type: "image", data: m[2], mimeType: m[1] };
}

function userContent(content, imagesAllowed) {
  if (!Array.isArray(content)) return String(content == null ? "" : content);
  const parts = [];
  for (const c of content) {
    if (!c || typeof c !== "object") continue;
    if (c.type === "text") {
      parts.push({ type: "text", text: String(c.text || "") });
    } else if (c.type === "image" || c.type === "image_url") {
      if (!imagesAllowed) throw fail("E_AI_UNSUPPORTED", "当前模型未启用或不支持图片输入");
      if (c.type === "image" && typeof c.data === "string" && typeof c.mimeType === "string") {
        parts.push({ type: "image", data: c.data, mimeType: c.mimeType });
      } else {
        const url = c.type === "image_url"
          ? (typeof c.image_url === "string" ? c.image_url : c.image_url && c.image_url.url)
          : "";
        const img = dataUrlImage(url);
        if (!img) throw fail("E_AI_UNSUPPORTED", "只支持 data URL 形式的图片输入");
        parts.push(img);
      }
    }
  }
  return parts.length ? parts : "";
}

/** 把宿主旧的 OpenAI 风格 messages 转成 pi-ai 的 Message[]（只给无状态 chat 用）。 */
function toPiMessages(messages, now, { model, features } = {}) {
  const system = [];
  const out = [];
  const callNames = new Map();
  const imagesAllowed = !!(model && Array.isArray(model.input) && model.input.includes("image")
    && features && features.images === true);
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "system") {
      const text = contentText(m.content);
      if (text) system.push(text);
    } else if (m.role === "user") {
      out.push({ role: "user", content: userContent(m.content, imagesAllowed), timestamp: now });
    } else if (m.role === "assistant") {
      const items = [];
      const text = contentText(m.content);
      if (text) items.push({ type: "text", text });
      for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        const fn = tc && tc.function ? tc.function : {};
        let args = fn.arguments;
        if (typeof args === "string") {
          try { args = JSON.parse(args); } catch { args = {}; }
        }
        if (!args || typeof args !== "object" || Array.isArray(args)) args = {};
        const id = String(tc && tc.id || `call_${out.length}_${items.length}`);
        const name = String(fn.name || "");
        callNames.set(id, name);
        items.push({ type: "toolCall", id, name, arguments: args });
      }
      out.push({
        role: "assistant",
        content: items,
        api: "openai-completions",
        provider: "history",
        model: "history",
        usage: {
          input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: items.some((i) => i.type === "toolCall") ? "toolUse" : "stop",
        timestamp: now,
      });
    } else if (m.role === "tool") {
      const id = String(m.tool_call_id || m.toolCallId || "");
      out.push({
        role: "toolResult",
        toolCallId: id,
        toolName: callNames.get(id) || "tool",
        content: [{ type: "text", text: String(m.content == null ? "" : contentText(m.content)) }],
        isError: false,
        timestamp: now,
      });
    }
  }
  return { systemPrompt: system.join("\n\n"), messages: out };
}

function toPiTools(tools) {
  return (Array.isArray(tools) ? tools : [])
    .map((t) => {
      if (!t || typeof t !== "object") return null;
      const fn = t.function && typeof t.function === "object" ? t.function : t;
      const name = String(fn.name || "");
      if (!name) return null;
      return {
        name,
        description: String(fn.description || ""),
        parameters: fn.parameters && typeof fn.parameters === "object"
          ? fn.parameters : { type: "object", properties: {} },
      };
    })
    .filter(Boolean);
}

function failedResult(out, stopReason) {
  if (!out || out.stopReason === "error" || out.stopReason === "aborted") {
    const code = out && out.stopReason === "aborted" ? "E_AI_TIMEOUT" : "E_AI_DOWN";
    return fail(code, String(out && out.errorMessage || "模型请求失败"));
  }
  return null;
}

/**
 * 无状态单轮/多轮模型调用（ctx.ai.chat 的兼容路径；也支持工具定义但只返回 toolCalls，不执行）。
 * 会话主路径请用 createPetAgent。
 */
export async function petChat({
  provider, modelId, baseUrl, apiKey, features, messages, tools, maxTokens, timeoutMs,
}) {
  const { models, model } = await buildModels({ provider, modelId, baseUrl, apiKey, features });
  const { systemPrompt, messages: converted } = toPiMessages(messages, Date.now(), { model, features });
  const toolDefs = toPiTools(tools);
  const context = {
    messages: converted,
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(toolDefs.length ? { tools: toolDefs } : {}),
  };
  const options = {};
  if (Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0) options.maxTokens = Math.floor(Number(maxTokens));
  if (Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0) options.timeoutMs = Math.floor(Number(timeoutMs));
  const fetchImpl = provider === "ollama" ? ollamaFetch(true) : guardedFetch;
  const out = await models.completeSimple(model, context, { ...options, fetch: fetchImpl, maxRetries: 0 });
  const bad = failedResult(out);
  if (bad) throw bad;
  const text = messageText(out);
  const toolCalls = (Array.isArray(out.content) ? out.content : [])
    .filter((c) => c && c.type === "toolCall")
    .map((c) => ({ name: String(c.name || ""), arguments: c.arguments && typeof c.arguments === "object" ? c.arguments : {} }))
    .filter((c) => c.name);
  return { text, toolCalls };
}

/** 设置页「测试连接」：用已保存的 provider/model/key 发一条极短请求。 */
export async function testPetProvider({ provider, modelId, baseUrl, apiKey, features, timeoutMs }) {
  const { models, model } = await buildModels({ provider, modelId, baseUrl, apiKey, features });
  const out = await models.completeSimple(model, {
    systemPrompt: "You are a connectivity test. Reply with OK.",
    messages: [{ role: "user", content: "ping", timestamp: Date.now() }],
  }, {
    maxTokens: 16,
    ...(Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? { timeoutMs: Math.floor(Number(timeoutMs)) } : {}),
    fetch: provider === "ollama" ? ollamaFetch(true) : guardedFetch, maxRetries: 0,
  });
  const bad = failedResult(out);
  if (bad) throw bad;
  return { ok: true, provider: model.provider, model: model.id, text: messageText(out) };
}

/** 拼出助手消息里的纯文本（忽略 thinking 段）。 */
export function messageText(message) {
  return (message && Array.isArray(message.content) ? message.content : [])
    .filter((c) => c && c.type === "text")
    .map((c) => c.text)
    .join("");
}

/** 最后一条 assistant 消息；没有返回 null。 */
export function lastAssistant(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i] && messages[i].role === "assistant") return messages[i];
  }
  return null;
}
