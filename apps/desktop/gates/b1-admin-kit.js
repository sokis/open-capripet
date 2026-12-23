// gates/b1-admin-kit.js — --gate-b1-admin 的假 SSE / 断言辅助 / B1 第二波契约常量（不随 .app 交付）。
// 只放纯函数与常量；真 Electron / 真 chatHost.bot / 真 Body surface / 真 pi-agent 的检查仍在 b1-admin.js。
"use strict";
const http = require("http");

const NEW_HIGH = ["routine_update", "routine_run", "skill_update", "skill_use", "skill_remove", "plugin_set_enabled"];
const NEW_MEDIUM = ["routine_cancel"];
const NEW_LOW = ["routine_list", "skill_list", "plugin_list", "plugin_logs", "worklog_list", "run_list", "automation_list"];
const NEW_TOOLS = [...NEW_HIGH, ...NEW_MEDIUM, ...NEW_LOW];
const META_TOOLS = ["capability_search", "guide_start"];
const FAMILY_COUNTS = { pet: 14, memory: 4, workspace: 7, assistant: 18 };
// B1 第三波后 all-only 31：open_url / routine_create / skill_create + 14 个管理面 / 可观测工具 + 14 个收尾工具。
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
  { query: "例程管理", cap: "routine", tools: ["routine_list", "routine_update", "routine_run", "routine_cancel"] },
  { query: "技能模板", cap: "skill", tools: ["skill_list", "skill_update", "skill_use", "skill_remove"] },
  { query: "插件管理", cap: "plugin", tools: ["plugin_list", "plugin_logs", "plugin_set_enabled"] },
  { query: "工作日志", cap: "worklog", tools: ["worklog_list"] },
  { query: "运行回执", cap: "run.receipt", tools: ["run_list"] },
  { query: "自动化触发器", cap: "automation", tools: ["automation_list"] },
];

const ROUTINE_VIEW_KEYS = [
  "id", "name", "prompt", "enabled", "trigger", "triggerLabel", "nextDueAt", "lastRunAt", "lastJobId", "lastStatus",
  "budgetMs", "maxToolCalls", "maxRunsPerDay", "allowedTools", "allowedToolsResolved", "createdAt", "updatedAt",
];
const JOB_VIEW_KEYS = [
  "id", "routineId", "routineName", "source", "status", "triggerLabel", "createdAt", "startedAt", "finishedAt", "error", "artifactCount",
];
const SKILL_VIEW_KEYS = ["id", "name", "instructions", "tools", "createdAt", "updatedAt", "lastRunAt", "lastJobId"];
const PLUGIN_VIEW_KEYS = ["id", "name", "version", "description", "enabled", "builtin", "dev", "tier", "defaultEnabled"];
const WORKLOG_KEYS = ["at", "day", "tool", "label", "ok", "decision", "risk", "ms", "runId", "pluginId", "pluginName"];
const RUN_KEYS = [
  "id", "source", "label", "originKey", "jobId", "routineId",
  "startedAt", "finishedAt", "durationMs", "status", "toolCalls", "toolAttempts", "approvalWaitMs",
  "code", "provider", "model", "usage", "context", "steered", "queuedMs",
  "route", "toolFamily", "reasonCode", "modelTurns", "phantomToolCalls", "firstDeltaMs",
  "estimatedInputTokens", "inputBudgetTokens", "capabilitySearch", "plugins",
];
const EVENT_ROUTINE_KEYS = ["id", "name", "enabled", "trigger", "triggerLabel", "cooldownSec"];
const JOB_ACTIVE = new Set(["queued", "running", "waiting_approval"]);
const JOB_TERMINAL = new Set(["done", "failed", "cancelled", "expired"]);

// 两个模型场景的触发词：刻意用「无工具线索」的闲聊句 + 唯一大写 token，让真实 routeUser 路由到 chat/none
// （首轮工具面只有 CORE，必须由模型自己 capability_search → 装载 → 调用；b1 门禁同款「搜索 → 装载 → 调用」）。
const ALLOW_MARKER = "早间那份按新名字来吧 B1ADMIN-ALLOW";
const DENY_MARKER = "模板那条不用留了 B1ADMIN-DENY";
const SLOW_MARKER = "B1ADMIN-SLOW";
const SLOW_MS = 5000;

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
    { id: "b1a", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "b1a", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
  ]);
}
function toolSse(res, name, args, id) {
  return sse(res, [
    { id: "b1a", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
    { id: "b1a", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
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
function keysExactly(obj, keys) {
  if (!obj || typeof obj !== "object") return false;
  const a = Object.keys(obj).sort();
  const b = keys.slice().sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
}
function keysWithin(obj, keys) {
  if (!obj || typeof obj !== "object") return false;
  const allowed = new Set(keys);
  return Object.keys(obj).every((k) => allowed.has(k));
}

/**
 * 假 OpenAI 兼容 SSE 服务器：按「最后一条 user 文本里的 marker」选场景，脚本化地走完
 * capability_search → 装载后的新工具调用 → 收尾文本；慢例程（SLOW_MARKER）迟迟不回，供 routine_cancel 中止。
 * 场景对象：{ id, marker, query, tool, args, done }。
 */
function createFakeModelServer({ requests, getScenarios }) {
  let searchSeq = 0;
  return http.createServer((req, res) => {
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
      // 慢例程：迟迟不返回，供 routine_cancel 中止「运行中」任务（与 --gate-bot 的 P4慢活 同款）。
      if (userText.includes(SLOW_MARKER)) {
        setTimeout(() => {
          try { if (!res.writableEnded && !res.destroyed) textSse(res, "完成：B1管理慢例程"); } catch { /* 已中止的响应 */ }
        }, SLOW_MS);
        return;
      }
      const sc = (getScenarios() || []).find((x) => userText.includes(x.marker));
      if (!sc) return textSse(res, "完成：B1无关对话");
      const since = msgs.slice(lastUserIndex(msgs) + 1);
      const toolMsgs = since.filter((m) => m && m.role === "tool");
      const ids = toolMsgs.map(toolCallId);
      const searched = ids.some((id) => id.startsWith("call_cap_"));
      const called = ids.some((id) => id.startsWith("call_adm_"));
      // 第一轮：模型自己发起 capability_search（真实 CORE 工具，query 命中新能力）。
      if (!searched) return toolSse(res, "capability_search", { query: sc.query, limit: 5 }, `call_cap_${sc.id}_${++searchSeq}`);
      // 第二轮：搜索装载后，新工具应出现在本轮工具面里，模型再发起真正的工具调用。
      if (!called) {
        if (!toolNames(body).includes(sc.tool)) return textSse(res, `${sc.done}（未装载）`);
        return toolSse(res, sc.tool, sc.args, `call_adm_${sc.id}`);
      }
      // 第三轮：拿到工具结果（允许 / 拒绝）后收尾。
      return textSse(res, sc.done);
    });
  });
}

module.exports = {
  NEW_HIGH, NEW_MEDIUM, NEW_LOW, NEW_TOOLS, META_TOOLS, FAMILY_COUNTS, ALL_ONLY, SEARCH_CASES,
  ROUTINE_VIEW_KEYS, JOB_VIEW_KEYS, SKILL_VIEW_KEYS, PLUGIN_VIEW_KEYS, WORKLOG_KEYS, RUN_KEYS, EVENT_ROUTINE_KEYS,
  JOB_ACTIVE, JOB_TERMINAL, ALLOW_MARKER, DENY_MARKER, SLOW_MARKER, SLOW_MS,
  listen, textOf, toolNames, lastUserText, lastUserIndex, toolCallId, keysExactly, keysWithin, createFakeModelServer,
};
