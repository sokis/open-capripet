// gates/b1-tail-kit.js — --gate-b1-tail 的假 SSE / 断言辅助 / B1 第三波契约常量（不随 .app 交付）。
// 只放纯函数、常量与假模型服务器；真 Electron / 真 chatHost.bot / 真 pi-agent 的检查仍在 b1-tail.js。
"use strict";
const http = require("http");
const { buildTools } = require("../runtime/src/ai/toolset.js");

// B1 第三波 14 个收尾工具：5 高风险 high/ask/canSession:false + 1 中风险 medium/ask（可本会话允许）+ 8 低风险 low/allow。
const NEW_HIGH = ["assistant_rule_update", "voice_auto_read", "location_set", "pet_pack_switch", "pet_env_set"];
const NEW_MEDIUM = ["voice_speak"];
const NEW_LOW = [
  "assistant_rule_list", "voice_status", "inbound_status", "location_get",
  "card_action", "ai_status", "pet_pack_info", "pet_env_info",
];
const NEW_TOOLS = [...NEW_HIGH, ...NEW_MEDIUM, ...NEW_LOW];
const META_TOOLS = ["capability_search", "guide_start"];
const FAMILY_COUNTS = { pet: 14, memory: 4, workspace: 7, assistant: 18 };

// B1 第二波 14 个管理面 / 可观测工具（仍归 all-only；本门禁只验它们在 76/74/31 名册里，不重复深测）。
const ADMIN_ONLY = [
  "routine_list", "routine_update", "routine_run", "routine_cancel",
  "skill_list", "skill_update", "skill_use", "skill_remove",
  "plugin_list", "plugin_logs", "plugin_set_enabled",
  "worklog_list", "run_list", "automation_list",
];
// B1 第三波后 all-only 31：open_url / routine_create / skill_create + 14 管理面 + 14 收尾工具。
const ALL_ONLY = ["open_url", "routine_create", "skill_create", ...ADMIN_ONLY, ...NEW_TOOLS];

// capability_search 用例：query 命中指定能力，命中能力的 tools 与装载结果都要含对应工具。
const SEARCH_CASES = [
  { query: "提醒规则", cap: "assistant.rule", tools: ["assistant_rule_list", "assistant_rule_update"] },
  { query: "语音", cap: "voice", tools: ["voice_status", "voice_speak", "voice_auto_read"] },
  { query: "入站", cap: "assistant.inbound", tools: ["inbound_status"] },
  { query: "天气位置", cap: "assistant.location", tools: ["location_get", "location_set"] },
  { query: "卡片动作", cap: "assistant.cardAction", tools: ["card_action"] },
  { query: "AI 状态", cap: "setting.ai", tools: ["ai_status"] },
  { query: "宠物包", cap: "pet.pack", tools: ["pet_pack_info", "pet_pack_switch"] },
  { query: "情境", cap: "pet.env", tools: ["pet_env_info", "pet_env_set"] },
  { query: "互动", cap: "pet.interaction", tools: ["pet_interact"] },
];

// 返回形状白名单（契约 §0 的精确字段）。
const RULE_KEYS = ["id", "title", "body", "at", "everyMin", "days", "scene", "priority", "actions", "pet", "createdAt"];
const DEFAULT_RULE_KEYS = ["id", "title", "body", "at", "afterMin"];
const RULE_UPDATE_KEYS = ["ok", "rule", "changed", "notice"];
const RULE_LIST_KEYS = ["ok", "rules", "defaults", "notice"];
const VOICE_KEYS = ["ok", "tts", "whisper", "autoRead", "notice"];
const VOICE_SPEAK_KEYS = ["ok", "spoken", "chars", "notice"];
const VOICE_AUTO_KEYS = ["ok", "autoRead", "notice"];
const INBOUND_KEYS = [
  "ok", "webhook", "webhookPort", "webhookTokenConfigured", "mail", "mailPollSec",
  "filedrop", "notifications", "maxCards", "quietHours", "notice",
];
const LOCATION_KEYS = ["ok", "location", "configured", "notice"];
const LOC_OBJ_KEYS = ["name", "latitude", "longitude", "timezone"];
const LOC_SET_KEYS = ["ok", "location", "notice"];
const CARD_RESULT_KEYS = ["ok", "action", "item", "message", "notice"];
const CARD_ITEM_KEYS = ["id", "title", "status", "wakeAt"];
const AI_KEYS = [
  "ok", "provider", "label", "kind", "cloud", "model", "hasKey", "consent", "configured", "online",
  "error", "agent", "runTimeoutMs", "thinkingLevel", "capabilities", "notice",
];
const AI_CAP_KEYS = ["tools", "images", "thinking"];
const PACK_INFO_KEYS = ["ok", "current", "packs", "skins", "languages", "notice"];
const PACK_CURRENT_KEYS = ["packId", "packName", "skinId", "language"];
const PACK_SWITCH_KEYS = ["ok", "current", "changed", "notice"];
const PACK_ROW_KEYS = ["id", "name", "version", "builtin", "active"];
const SKIN_ROW_KEYS = ["id", "name", "active"];
const ENV_INFO_KEYS = ["ok", "manual", "disabled", "active", "envs", "notice"];
const ENV_SET_KEYS = ["ok", "manual", "disabled", "active", "notice"];
const ENV_ROW_KEYS = ["id", "name", "priority", "manual", "active", "disabled", "overrideKeys"];

// 两个模型场景的触发词：刻意用「无工具线索」的闲聊句 + 唯一大写 token，让真实 routeUser 路由到 chat/none
// （首轮工具面只有 CORE，必须由模型自己 capability_search → 装载 → 调用；与 b1 / b1-admin 同款）。
const ALLOW_MARKER = "早间那条按新声音来一遍吧 B1TAIL-ALLOW";
const DENY_MARKER = "城外那处先放着吧 B1TAIL-DENY";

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
    { id: "b1t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "b1t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
  ]);
}
function toolSse(res, name, args, id) {
  return sse(res, [
    { id: "b1t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
    { id: "b1t", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {} },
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
async function rejectInfo(fn) {
  try { await fn(); return { code: null, message: "" }; }
  catch (e) { return { code: e && e.code ? String(e.code) : "", message: e && e.message ? String(e.message) : String(e) }; }
}

/**
 * 假 OpenAI 兼容 SSE 服务器：按「最后一条 user 文本里的 marker」选场景，脚本化走完
 * capability_search → 装载后的新工具调用 → 收尾文本；场景对象：{ id, marker, query, tool, args, done }。
 */
function createTailModelServer({ requests, getScenarios }) {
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
      const sc = (getScenarios() || []).find((x) => userText.includes(x.marker));
      if (!sc) return textSse(res, "完成：B1TAIL 无关对话");
      const since = msgs.slice(lastUserIndex(msgs) + 1);
      const ids = since.filter((m) => m && m.role === "tool").map(toolCallId);
      const searched = ids.some((id) => id.startsWith("call_cap_"));
      const called = ids.some((id) => id.startsWith("call_tail_"));
      // 第一轮：模型自己发起 capability_search（真实 CORE 工具，query 命中新能力）。
      if (!searched) return toolSse(res, "capability_search", { query: sc.query, limit: 5 }, `call_cap_${sc.id}_${++searchSeq}`);
      // 第二轮：搜索装载后，新工具应出现在本轮工具面里，模型再发起真正的工具调用。
      if (!called) {
        if (!toolNames(body).includes(sc.tool)) return textSse(res, `${sc.done}（未装载）`);
        return toolSse(res, sc.tool, sc.args, `call_tail_${sc.id}`);
      }
      // 第三轮：拿到工具结果（允许 / 拒绝）后收尾。
      return textSse(res, sc.done);
    });
  });
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 直接执行段（B1 第三波 14 工具 + 摘要）：由 b1-tail.js 在模型审批与清理之间调用；不挂在独立入口上。 */
async function runDirectChecks(ctx) {
  const { assistant, packHost, voice, aiHost, agentHost, bodyPercept, mark, wait, waitFor, petReady, repo, path, fs, init, run, errorOf, rejectInfo } = ctx;
  const seeded = ctx.seeded;
  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
  const readText = (file) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };
  const rulesMgr = assistant.rules;

      // ── 5) 直接执行：提醒规则 list / update ──
      // 5a) assistant_rule_list：空用户规则 + 默认 6 条；seed 2 条；字段白名单 / 无路径。
      const emptyList = await run("assistant_rule_list", {});
      const emptyOk = !!(emptyList && keysExactly(emptyList, RULE_LIST_KEYS) && emptyList.ok === true
        && Array.isArray(emptyList.rules) && emptyList.rules.length === 0
        && Array.isArray(emptyList.defaults) && emptyList.defaults.length === 6
        && emptyList.defaults.every((x) => keysExactly(x, DEFAULT_RULE_KEYS) && typeof x.id === "string" && typeof x.title === "string"));
      const addA = rulesMgr.add({ title: "B1TAIL 规则甲", body: "原始说明", at: "08:30", scene: "work", priority: "normal", actions: ["done", "snooze"], pet: "rise" });
      const addB = rulesMgr.add({ title: "B1TAIL 规则乙", body: "第二条说明", everyMin: 30, scene: "*", priority: "low", actions: ["dismiss"] });
      if (!addA || !addA.ok || !addB || !addB.ok) throw new Error(`规则种子未创建：${(addA && addA.error) || ""}/${(addB && addB.error) || ""}`);
      seeded.rules = [addA.rule.id, addB.rule.id];
      assistant.userRules = rulesMgr.list();
      const list1 = await run("assistant_rule_list", {});
      const la = (list1.rules || []).find((r) => r.id === addA.rule.id) || null;
      const lb = (list1.rules || []).find((r) => r.id === addB.rule.id) || null;
      const list1Ok = !!(list1 && keysExactly(list1, RULE_LIST_KEYS) && list1.ok === true
        && Array.isArray(list1.rules) && list1.rules.length === 2 && list1.rules.every((r) => keysExactly(r, RULE_KEYS))
        && la && la.title === "B1TAIL 规则甲" && la.body === "原始说明" && la.at === "08:30" && la.everyMin === null
        && la.scene === "work" && la.priority === "normal" && sameJson(la.actions, ["done", "snooze"]) && la.pet === "rise" && la.createdAt > 0
        && lb && lb.title === "B1TAIL 规则乙" && lb.at === null && lb.everyMin === 30 && lb.days.length === 0
        && Array.isArray(list1.defaults) && list1.defaults.length === 6
        && list1.defaults.every((x) => keysExactly(x, DEFAULT_RULE_KEYS))
        && typeof list1.notice === "string" && !("file" in list1)
        && !JSON.stringify(list1).includes(String(rulesMgr.file)));
      mark("b1-tail-rule-list", !!(emptyOk && list1Ok),
        `empty=${emptyOk ? "ok" : "bad"} rules=${(list1.rules || []).length} defaults=${(list1.defaults || []).length} keys=${list1.rules && list1.rules.every((r) => keysExactly(r, RULE_KEYS))} noPath=${list1Ok}`);

      // 5b) assistant_rule_update：title → every_min → at → 多字段 → body；非法组合/未知 key/未知 id/同名均无副作用；userRules 同步。
      const u1 = await run("assistant_rule_update", { id: addA.rule.id, title: "B1TAIL 规则甲改" });
      const r1 = rulesMgr.list().find((r) => r.id === addA.rule.id) || null;
      const u1Ok = !!(u1 && keysExactly(u1, RULE_UPDATE_KEYS) && u1.ok === true && sameJson(u1.changed, ["title"])
        && u1.rule && u1.rule.title === "B1TAIL 规则甲改" && r1 && r1.title === "B1TAIL 规则甲改");
      const u2 = await run("assistant_rule_update", { id: addA.rule.id, every_min: 20 });
      const r2 = rulesMgr.list().find((r) => r.id === addA.rule.id) || null;
      const u2Ok = !!(u2 && u2.ok === true && sameJson(u2.changed, ["at", "everyMin"])
        && u2.rule && u2.rule.everyMin === 20 && u2.rule.at === null && r2 && r2.everyMin === 20 && r2.at === null);
      const u3 = await run("assistant_rule_update", { id: addA.rule.id, at: "07:15" });
      const r3 = rulesMgr.list().find((r) => r.id === addA.rule.id) || null;
      const u3Ok = !!(u3 && u3.ok === true && sameJson(u3.changed, ["at", "everyMin"])
        && u3.rule && u3.rule.at === "07:15" && u3.rule.everyMin === null && r3 && r3.at === "07:15" && r3.everyMin === null);
      const u4 = await run("assistant_rule_update", { id: addA.rule.id, days: [0, 2, 6], scene: "home", priority: "high", actions: ["done", "dismiss"], pet: "rest" });
      const r4 = rulesMgr.list().find((r) => r.id === addA.rule.id) || null;
      const u4Ok = !!(u4 && u4.ok === true && sameJson(u4.changed, ["days", "scene", "priority", "actions", "pet"])
        && sameJson(u4.rule.days, [0, 2, 6]) && r4 && sameJson(r4.days, [0, 2, 6]) && r4.scene === "home" && r4.priority === "high"
        && sameJson(r4.actions, ["done", "dismiss"]) && r4.pet === "rest" && r4.at === "07:15" && r4.everyMin === null);
      const u5 = await run("assistant_rule_update", { id: addA.rule.id, body: "改后的说明" });
      const r5 = rulesMgr.list().find((r) => r.id === addA.rule.id) || null;
      const u5Ok = !!(u5 && u5.ok === true && sameJson(u5.changed, ["body"]) && r5 && r5.body === "改后的说明" && r5.at === "07:15" && r5.everyMin === null);
      const syncOk = sameJson(assistant.userRules, rulesMgr.list());
      const diskRules = readJson(rulesMgr.file);
      const dA = diskRules && Array.isArray(diskRules.rules) ? diskRules.rules.find((r) => r.id === addA.rule.id) : null;
      const diskOk = !!(dA && dA.title === "B1TAIL 规则甲改" && dA.at === "07:15" && dA.everyMin === null && dA.body === "改后的说明" && dA.pet === "rest"
        && diskRules.rules.length === 2);
      const beforeInvalid = JSON.stringify(rulesMgr.list());
      const inv = {};
      inv.empty = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id }));
      inv.missingId = await errorOf(() => run("assistant_rule_update", { title: "x" }));
      inv.unknownKey = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, bogus: 1 }));
      inv.both = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, at: "08:00", every_min: 20 }));
      inv.badAt = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, at: "25:99" }));
      inv.badAtFmt = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, at: "8:5" }));
      inv.badEveryLow = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, every_min: 4 }));
      inv.badEveryHigh = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, every_min: 721 }));
      inv.badEveryFrac = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, every_min: 12.5 }));
      inv.badDays = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, days: [7] }));
      inv.badScene = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, scene: "moon" }));
      inv.badPriority = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, priority: "urgent" }));
      inv.badActions = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, actions: ["open_url"] }));
      inv.emptyActions = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, actions: [] }));
      inv.longTitle = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, title: "x".repeat(41) }));
      inv.longBody = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, body: "x".repeat(121) }));
      inv.longPet = await errorOf(() => run("assistant_rule_update", { id: addA.rule.id, pet: "x".repeat(21) }));
      inv.unknownId = await errorOf(() => run("assistant_rule_update", { id: "__b1tail_no_rule__", title: "x" }));
      const dup = await rejectInfo(() => run("assistant_rule_update", { id: addA.rule.id, title: "B1TAIL 规则乙" }));
      const afterInvalid = JSON.stringify(rulesMgr.list());
      const badExpect = {
        empty: "E_ARGS", missingId: "E_ARGS", unknownKey: "E_ARGS", both: "E_ARGS", badAt: "E_ARGS", badAtFmt: "E_ARGS",
        badEveryLow: "E_ARGS", badEveryHigh: "E_ARGS", badEveryFrac: "E_ARGS", badDays: "E_ARGS", badScene: "E_ARGS",
        badPriority: "E_ARGS", badActions: "E_ARGS", emptyActions: "E_ARGS", longTitle: "E_ARGS", longBody: "E_ARGS",
        longPet: "E_ARGS", unknownId: "E_RULE_NOT_FOUND",
      };
      const badInv = Object.entries(badExpect).filter(([k, want]) => inv[k] !== want).map(([k, want]) => `${k}:${inv[k] || "none"}!=${want}`);
      const dupOk = dup.code === "E_RULE_UPDATE" && /重复/.test(dup.message) && /E_DUPLICATE/.test(dup.message);
      const noSide = beforeInvalid === afterInvalid && sameJson(assistant.userRules, rulesMgr.list()) && sameJson(readJson(rulesMgr.file), diskRules);
      mark("b1-tail-rule-update", !!(u1Ok && u2Ok && u3Ok && u4Ok && u5Ok && syncOk && diskOk && badInv.length === 0 && dupOk && noSide),
        `title=${u1Ok} every=${u2Ok} at=${u3Ok} fields=${u4Ok} body=${u5Ok} sync=${syncOk} disk=${diskOk} invalid=${badInv.join(",") || "ok"} dup=${dupOk ? "ok" : `${dup.code}/${dup.message.slice(0, 40)}`} noSide=${noSide}`);

      // ── 6) 直接执行：语音 status / speak / auto_read ──
      const vs = await run("voice_status", {});
      const vsText = JSON.stringify(vs);
      const vsOk = !!(vs && vs.ok === true && keysExactly(vs, VOICE_KEYS) && vs.tts === true && typeof vs.whisper === "boolean" && vs.autoRead === true
        && typeof vs.notice === "string" && !vsText.includes("whisperBin") && !vsText.includes("modelPath") && !("whisperBin" in vs) && !("modelPath" in vs));
      mark("b1-tail-voice-status", vsOk,
        `keys=${vs ? Object.keys(vs).join(",") : "missing"} tts=${vs && vs.tts} whisper=${vs && vs.whisper} autoRead=${vs && vs.autoRead} noPath=${vsOk}`);

      // 6b) voice_speak：stub voice.speak 记录文本（不真发声）；空 E_VOICE_EMPTY；空白/超长 E_ARGS；TTS 失败 E_VOICE_TTS；不回显全文。
      const spoken = [];
      const speakStub = (text) => { spoken.push(String(text)); return { ok: true }; };
      voice.speak = speakStub;
      const speakText = "小羯朗读测试";
      const sp = await run("voice_speak", { text: speakText });
      const sp1Ok = !!(sp && keysExactly(sp, VOICE_SPEAK_KEYS) && sp.ok === true && sp.spoken === true && sp.chars === speakText.length
        && typeof sp.notice === "string" && spoken.length === 1 && spoken[0] === speakText && !JSON.stringify(sp).includes(speakText));
      const spEmpty = await errorOf(() => run("voice_speak", { text: "" }));
      const spBlank = await errorOf(() => run("voice_speak", { text: "   " }));
      const spLong = await errorOf(() => run("voice_speak", { text: "x".repeat(501) }));
      const spNum = await errorOf(() => run("voice_speak", { text: 123 }));
      const spMiss = await errorOf(() => run("voice_speak", {}));
      voice.speak = () => { throw new Error("B1TAIL TTS boom"); };
      const spThrow = await errorOf(() => run("voice_speak", { text: "会失败的朗读" }));
      voice.speak = () => ({ ok: false, error: "E_VOICE_TTS" });
      const spFail = await errorOf(() => run("voice_speak", { text: "会失败的朗读" }));
      voice.speak = speakStub;
      const sp2 = await run("voice_speak", { text: "继续" });
      const spOk = !!(sp1Ok && spEmpty === "E_VOICE_EMPTY" && spBlank === "E_ARGS" && spLong === "E_ARGS" && spNum === "E_ARGS"
        && spMiss === "E_VOICE_EMPTY" && spThrow === "E_VOICE_TTS" && spFail === "E_VOICE_TTS"
        && sp2 && sp2.ok === true && sp2.chars === 2 && spoken.length === 2 && !spoken.includes("会失败的朗读"));
      mark("b1-tail-voice-speak", spOk,
        `speak=${sp1Ok} chars=${sp && sp.chars} spoken=${spoken.length} empty=${spEmpty} blank=${spBlank} long=${spLong} num=${spNum} miss=${spMiss} throw=${spThrow} fail=${spFail}`);

      // 6c) voice_auto_read：真实写临时 voice.json（true/false）；stub setAutoRead 失败 → E_VOICE_CONFIG；enabled 非布尔 → E_ARGS。
      const eBadBool = await errorOf(() => run("voice_auto_read", { enabled: "yes" }));
      const realSetAuto = voice.setAutoRead;
      voice.setAutoRead = () => ({ ok: false, error: "E_VOICE_CONFIG" });
      const eCfg = await errorOf(() => run("voice_auto_read", { enabled: false }));
      const stillTrue = voice.autoRead() === true;
      voice.setAutoRead = () => { throw new Error("B1TAIL config boom"); };
      const eCfgThrow = await errorOf(() => run("voice_auto_read", { enabled: true }));
      voice.setAutoRead = realSetAuto;
      const vOff = await run("voice_auto_read", { enabled: false });
      const vOffDisk = readJson(voice.configFile);
      const vOffAuto = voice.autoRead() === false;
      const vOffStatus = await run("voice_status", {});
      const vOn = await run("voice_auto_read", { enabled: true });
      const vOnDisk = readJson(voice.configFile);
      const vOnAuto = voice.autoRead() === true;
      const vOnStatus = await run("voice_status", {});
      const vOff2 = await run("voice_auto_read", { enabled: false });
      const vOff2Auto = voice.autoRead() === false;
      const autoOk = !!(eBadBool === "E_ARGS" && eCfg === "E_VOICE_CONFIG" && eCfgThrow === "E_VOICE_CONFIG" && stillTrue
        && vOff && keysExactly(vOff, VOICE_AUTO_KEYS) && vOff.ok === true && vOff.autoRead === false
        && vOffAuto && !!(vOffDisk && vOffDisk.autoRead === false)
        && vOffStatus && vOffStatus.autoRead === false
        && vOn && vOn.ok === true && vOn.autoRead === true && vOnAuto && !!(vOnDisk && vOnDisk.autoRead === true)
        && vOnStatus && vOnStatus.autoRead === true
        && vOff2 && vOff2.ok === true && vOff2.autoRead === false && vOff2Auto);
      mark("b1-tail-voice-auto-read", autoOk,
        `badBool=${eBadBool} cfgFail=${eCfg}/${eCfgThrow} stillTrue=${stillTrue} off=${vOff && vOff.autoRead}/disk=${vOffDisk && vOffDisk.autoRead}/status=${vOffStatus && vOffStatus.autoRead} on=${vOn && vOn.autoRead}/status=${vOnStatus && vOnStatus.autoRead} off2=${vOff2 && vOff2.autoRead}`);

      // ── 7) 直接执行：inbound_status（形状 + 无 token 原文）──
      const ib0 = await run("inbound_status", {});
      const ib0Ok = !!(ib0 && keysExactly(ib0, INBOUND_KEYS) && ib0.ok === true
        && ib0.webhook === false && ib0.webhookPort === 8731 && ib0.webhookTokenConfigured === false
        && ib0.mail === false && ib0.mailPollSec === 60 && ib0.filedrop === true && ib0.notifications === true
        && ib0.maxCards === 6 && sameJson(ib0.quietHours, [23, 7])
        && typeof ib0.notice === "string" && !("webhookToken" in ib0) && !("token" in ib0));
      const secret = "B1TAIL-SECRET-TOKEN-9f3a";
      assistant.settings.webhookToken = secret;
      const ib1 = await run("inbound_status", {});
      const ib1Text = JSON.stringify(ib1);
      const ib1Ok = !!(ib1 && keysExactly(ib1, INBOUND_KEYS) && ib1.webhookTokenConfigured === true
        && !ib1Text.includes(secret) && !("webhookToken" in ib1)
        && Object.keys(ib1).every((k) => !/token/i.test(k) || k === "webhookTokenConfigured"));
      assistant.settings.webhookToken = init.webhookToken;
      const ib2 = await run("inbound_status", {});
      mark("b1-tail-inbound-status", !!(ib0Ok && ib1Ok && ib2 && ib2.webhookTokenConfigured === false),
        `shape=${ib0Ok} noToken=${ib0Ok} configured=${ib1 && ib1.webhookTokenConfigured} leak=${ib1Text.includes(secret)} restored=${ib2 && ib2.webhookTokenConfigured}`);

      // ── 8) 直接执行：location_get / location_set（set 后 brief.location 更新；非法值 E_ARGS 且无副作用）──
      const lg0 = await run("location_get", {});
      const loc0 = lg0 && lg0.location;
      const lg0Ok = !!(lg0 && keysExactly(lg0, LOCATION_KEYS) && lg0.ok === true && lg0.configured === true
        && loc0 && keysExactly(loc0, LOC_OBJ_KEYS)
        && init.location && loc0.name === init.location.name && loc0.latitude === init.location.latitude && loc0.longitude === init.location.longitude);
      const setL = await run("location_set", { name: "B1TAIL 北京", latitude: 39.9042, longitude: 116.4074 });
      const briefL = assistant.brief().location || {};
      const setLOk = !!(setL && keysExactly(setL, LOC_SET_KEYS) && setL.ok === true && setL.location && keysExactly(setL.location, LOC_OBJ_KEYS)
        && setL.location.name === "B1TAIL 北京" && setL.location.latitude === 39.9042 && setL.location.longitude === 116.4074
        && briefL.name === "B1TAIL 北京" && briefL.latitude === 39.9042 && briefL.longitude === 116.4074);
      const lg1 = await run("location_get", {});
      const lg1Ok = !!(lg1 && lg1.ok === true && lg1.configured === true && lg1.location && lg1.location.name === "B1TAIL 北京" && lg1.location.latitude === 39.9042);
      const beforeBadLoc = JSON.stringify(assistant.brief().location);
      const eLatHi = await errorOf(() => run("location_set", { latitude: 90.0001, longitude: 0 }));
      const eLatLo = await errorOf(() => run("location_set", { latitude: -90.0001, longitude: 0 }));
      const eLonHi = await errorOf(() => run("location_set", { latitude: 0, longitude: 180.0001 }));
      const eLonLo = await errorOf(() => run("location_set", { latitude: 0, longitude: -180.0001 }));
      const eLatStr = await errorOf(() => run("location_set", { latitude: "39.9", longitude: 116.4 }));
      const eLatNaN = await errorOf(() => run("location_set", { latitude: NaN, longitude: 0 }));
      const eLonInf = await errorOf(() => run("location_set", { latitude: 0, longitude: Infinity }));
      const eNoLat = await errorOf(() => run("location_set", { longitude: 0 }));
      const eNoLon = await errorOf(() => run("location_set", { latitude: 0 }));
      const eLongName = await errorOf(() => run("location_set", { latitude: 0, longitude: 0, name: "x".repeat(41) }));
      const eUnknownKey = await errorOf(() => run("location_set", { latitude: 0, longitude: 0, bogus: 1 }));
      const locBadAll = [eLatHi, eLatLo, eLonHi, eLonLo, eLatStr, eLatNaN, eLonInf, eNoLat, eNoLon, eLongName, eUnknownKey].every((c) => c === "E_ARGS");
      const locNoSide = beforeBadLoc === JSON.stringify(assistant.brief().location);
      mark("b1-tail-location", !!(lg0Ok && setLOk && lg1Ok && locBadAll && locNoSide),
        `get0=${lg0Ok} set=${setLOk} get1=${lg1Ok} bad=${[eLatHi, eLatLo, eLonHi, eLonLo, eLatStr, eLatNaN, eLonInf, eNoLat, eNoLon, eLongName, eUnknownKey].join("/")} noSide=${locNoSide}`);

      // ── 9) 直接执行：card_action（snooze / dismiss / undo / done→undo；统一账本；未知/终态/非法）──
      const pushCard = (title) => {
        const ok = assistant.push({ title, body: `B1TAIL 卡片内容 ${title}`, priority: "normal", actions: ["done", "snooze", "dismiss"] }, "internal");
        const card = assistant.listCards().find((c) => c.title === title) || null;
        if (!ok || !card) throw new Error(`卡片种子未创建：${title}`);
        return card;
      };
      const kA = pushCard("B1TAIL 卡片A");
      const kB = pushCard("B1TAIL 卡片B");
      const kC = pushCard("B1TAIL 卡片C");
      const kD = pushCard("B1TAIL 卡片D");
      seeded.cards = [kA.id, kB.id, kC.id, kD.id];
      const cardNow = () => Object.fromEntries(assistant.listCards().filter((c) => seeded.cards.includes(c.id)).map((c) => [c.id, c]));
      const dbg0 = assistant.debug();
      const tSnooze = Date.now();
      const sSnooze = await run("card_action", { id: kA.id, action: "snooze", minutes: 30 });
      const aRow = cardNow()[kA.id] || {};
      const snoozeOk = !!(sSnooze && keysExactly(sSnooze, CARD_RESULT_KEYS) && sSnooze.ok === true && sSnooze.action === "snooze"
        && sSnooze.item && keysWithin(sSnooze.item, CARD_ITEM_KEYS) && sSnooze.item.id === kA.id && sSnooze.item.title === "B1TAIL 卡片A"
        && sSnooze.item.status === "snoozed" && typeof sSnooze.item.wakeAt === "number" && sSnooze.item.wakeAt > tSnooze + 29 * 60000
        && sSnooze.item.wakeAt < Date.now() + 31 * 60000 && aRow.status === "snoozed" && aRow.wakeAt === sSnooze.item.wakeAt
        && typeof sSnooze.message === "string" && sSnooze.message.length > 0 && typeof sSnooze.notice === "string");
      const d1 = assistant.debug();
      const dSnoozeOk = d1.cardCount === dbg0.cardCount + 1 && d1.actionCount === dbg0.actionCount;

      const sDismiss = await run("card_action", { id: kB.id, action: "dismiss" });
      const d2 = assistant.debug();
      const eDismissAgain = await errorOf(() => run("card_action", { id: kB.id, action: "dismiss" }));
      const sUndoB = await run("card_action", { id: kB.id, action: "undo" });
      const d2b = assistant.debug();
      const bUndoRow = cardNow()[kB.id] || {};
      const dismissOk = !!(sDismiss && sDismiss.ok === true && sDismiss.item && sDismiss.item.status === "dismissed" && !("wakeAt" in sDismiss.item)
        && eDismissAgain === "E_CARD_ACTION"
        && sUndoB && sUndoB.ok === true && sUndoB.action === "undo" && sUndoB.item && sUndoB.item.status === "pending"
        && bUndoRow.status === "pending"
        && d2.cardCount === d1.cardCount + 1 && d2b.cardCount === d2.cardCount && d2b.actionCount === dbg0.actionCount);

      // done 不是 card_action 的 action：用统一账本 assistant.act(id,"done") 标完成，再用 card_action undo 回 pending。
      const actDoneC = assistant.act(kC.id, "done");
      const d4 = assistant.debug();
      const sUndoC = await run("card_action", { id: kC.id, action: "undo" });
      const d5 = assistant.debug();
      const cRow = cardNow()[kC.id] || {};
      const doneUndoOk = !!(actDoneC && actDoneC.ok === true && actDoneC.item && actDoneC.item.status === "done"
        && sUndoC && sUndoC.ok === true && sUndoC.item && sUndoC.item.status === "pending" && cRow.status === "pending"
        && d4.cardCount === d2b.cardCount + 1 && d5.cardCount === d4.cardCount && d5.actionCount === dbg0.actionCount);

      const actDoneD = assistant.act(kD.id, "done");
      const d6 = assistant.debug();
      const eDismissOnDone = await errorOf(() => run("card_action", { id: kD.id, action: "dismiss" }));
      const eSnoozeOnDone = await errorOf(() => run("card_action", { id: kD.id, action: "snooze", minutes: 10 }));
      const dRow = cardNow()[kD.id] || {};
      const sUndoA = await run("card_action", { id: kA.id, action: "undo" });
      const d7 = assistant.debug();
      const aUndoRow = cardNow()[kA.id] || {};
      const terminalOk = !!(actDoneD && actDoneD.ok === true && actDoneD.item && actDoneD.item.status === "done"
        && eDismissOnDone === "E_CARD_ACTION" && eSnoozeOnDone === "E_CARD_ACTION" && dRow.status === "done"
        && sUndoA && sUndoA.ok === true && sUndoA.item && sUndoA.item.status === "pending" && aUndoRow.status === "pending"
        && d6.cardCount === d5.cardCount + 1 && d7.cardCount === d6.cardCount && d7.actionCount === dbg0.actionCount);

      const statusBeforeErr = JSON.stringify(cardNow());
      const eUnknownCard = await errorOf(() => run("card_action", { id: "__b1tail_no_such_card__", action: "dismiss" }));
      const eMinDismiss = await errorOf(() => run("card_action", { id: kB.id, action: "dismiss", minutes: 10 }));
      const eMinUndo = await errorOf(() => run("card_action", { id: kB.id, action: "undo", minutes: 10 }));
      const eMin0 = await errorOf(() => run("card_action", { id: kB.id, action: "snooze", minutes: 0 }));
      const eMin721 = await errorOf(() => run("card_action", { id: kB.id, action: "snooze", minutes: 721 }));
      const eMinFrac = await errorOf(() => run("card_action", { id: kB.id, action: "snooze", minutes: 1.5 }));
      const eBadAction = await errorOf(() => run("card_action", { id: kB.id, action: "open_url" }));
      const eDoneViaTool = await errorOf(() => run("card_action", { id: kB.id, action: "done" }));
      const eNoId = await errorOf(() => run("card_action", { action: "dismiss" }));
      const eNoAction = await errorOf(() => run("card_action", { id: kB.id }));
      const eCardUnknownKey = await errorOf(() => run("card_action", { id: kB.id, action: "dismiss", bogus: 1 }));
      const cardErrAll = [eUnknownCard, eMinDismiss, eMinUndo, eMin0, eMin721, eMinFrac, eBadAction, eDoneViaTool, eNoId, eNoAction, eCardUnknownKey].every((c) => c === "E_ARGS" || c === "E_CARD_NOT_FOUND");
      const cardErrCodesOk = eUnknownCard === "E_CARD_NOT_FOUND" && [eMinDismiss, eMinUndo, eMin0, eMin721, eMinFrac, eBadAction, eDoneViaTool, eNoId, eNoAction, eCardUnknownKey].every((c) => c === "E_ARGS");
      const cardNoSide = statusBeforeErr === JSON.stringify(cardNow());
      const ledgerOk = d7.cardCount === dbg0.cardCount + 4 && d7.actionCount === dbg0.actionCount
        && (d7.actions || []).some((a) => a.scope === "card" && a.intentId === `card-${kB.id}-dismiss`)
        && (d7.actions || []).some((a) => a.scope === "card" && a.intentId === `card-${kA.id}-snooze`)
        && (d7.actions || []).some((a) => a.scope === "card" && a.intentId === `card-${kC.id}-done`)
        && !(d7.actions || []).some((a) => /-undo$/.test(String(a.intentId || "")));
      mark("b1-tail-card-action", !!(snoozeOk && dSnoozeOk && dismissOk && doneUndoOk && terminalOk && cardErrAll && cardErrCodesOk && cardNoSide && ledgerOk),
        `snooze=${snoozeOk}/${dSnoozeOk} dismissUndo=${dismissOk} doneUndo=${doneUndoOk} terminal=${terminalOk} errCodes=${eUnknownCard}/${eMinDismiss}/${eMinUndo}/${eMin0}/${eMin721}/${eMinFrac}/${eBadAction}/${eDoneViaTool}/${eNoId}/${eNoAction}/${eCardUnknownKey} noSide=${cardNoSide} ledger=${d7.cardCount - dbg0.cardCount}/${d7.actionCount - dbg0.actionCount} undo=${ledgerOk}`);

      // ── 10) 直接执行：ai_status（stub aiHost.status 返回固定对象 + 敏感字段，验证白名单过滤）──
      const SECRET_HINT = "sk-B1TAIL-HINT-DO-NOT-LEAK";
      const SECRET_KEY = "sk-B1TAIL-KEY-DO-NOT-LEAK";
      const SECRET_URL = "http://127.0.0.1:59999/v1";
      let statusCalls = 0;
      aiHost.status = async () => {
        statusCalls += 1;
        return {
          ok: true, provider: "ollama", label: "Ollama", kind: "local", cloud: false, model: "B1TAIL-SAFE-MODEL",
          hasKey: true, keyHint: SECRET_HINT, baseUrl: SECRET_URL, apiKey: SECRET_KEY, Key: SECRET_KEY,
          consent: true, configured: true, online: true, error: "", agent: false, runTimeoutMs: 45000,
          thinkingLevel: "off", requestedThinkingLevel: "off", session: 2, ollama: true,
          capabilities: { tools: true, images: false, thinking: false, contextWindow: 8192 },
        };
      };
      const ai = await run("ai_status", {});
      const aiText = JSON.stringify(ai);
      const aiOk = !!(ai && keysExactly(ai, AI_KEYS) && ai.ok === true && statusCalls === 1
        && ai.provider === "ollama" && ai.label === "Ollama" && ai.kind === "local" && ai.cloud === false && ai.model === "B1TAIL-SAFE-MODEL"
        && ai.hasKey === true && ai.consent === true && ai.configured === true && ai.online === true && ai.error === "" && ai.agent === false
        && ai.runTimeoutMs === 45000 && ai.thinkingLevel === "off"
        && ai.capabilities && keysExactly(ai.capabilities, AI_CAP_KEYS) && ai.capabilities.tools === true && ai.capabilities.images === false && ai.capabilities.thinking === false
        && typeof ai.notice === "string"
        && !aiText.includes(SECRET_HINT) && !aiText.includes(SECRET_KEY) && !aiText.includes(SECRET_URL)
        && !("keyHint" in ai) && !("baseUrl" in ai) && !("apiKey" in ai) && !("Key" in ai)
        && !("requestedThinkingLevel" in ai) && !("session" in ai) && !("ollama" in ai));
      aiHost.status = init.aiStatus;
      mark("b1-tail-ai-status", aiOk,
        `keys=${ai ? Object.keys(ai).join(",") : "missing"} caps=${ai && ai.capabilities ? Object.keys(ai.capabilities).join(",") : "?"} calls=${statusCalls} noLeak=${!aiText.includes(SECRET_HINT) && !aiText.includes(SECRET_KEY) && !aiText.includes(SECRET_URL)}`);

      // ── 11) 直接执行：宠物包 info / 切换（test-pixel 夹具导入；切包 → 皮肤 alt → "" 自动 → 切回 capricorn；language 单独）──
      const p0 = await run("pet_pack_info", {});
      const p0Text = JSON.stringify(p0);
      const p0Ok = !!(p0 && keysExactly(p0, PACK_INFO_KEYS) && p0.ok === true
        && p0.current && keysExactly(p0.current, PACK_CURRENT_KEYS) && p0.current.packId === "capricorn" && p0.current.packName === "小羯"
        && p0.current.skinId === null && p0.current.language === "zh"
        && Array.isArray(p0.packs) && p0.packs.every((x) => keysExactly(x, PACK_ROW_KEYS))
        && p0.packs.some((x) => x.id === "capricorn" && x.active === true && x.builtin === true)
        && Array.isArray(p0.skins) && p0.skins.every((x) => keysExactly(x, SKIN_ROW_KEYS))
        && Array.isArray(p0.languages) && p0.languages.includes("zh") && p0.languages.includes("en")
        && typeof p0.notice === "string" && !p0Text.includes("identity") && !("targets" in p0) && !("packRoot" in p0));
      mark("b1-tail-pet-pack-info", p0Ok,
        `current=${p0 && p0.current ? `${p0.current.packId}/${p0.current.skinId || "-"}/${p0.current.language}` : "?"} packs=${p0 && p0.packs ? p0.packs.length : "?"} skins=${p0 && p0.skins ? p0.skins.length : "?"} langs=${p0 && p0.languages ? p0.languages.join(",") : "?"} noLeak=${p0Ok}`);

      const ePackEmpty = await errorOf(() => run("pet_pack_switch", {}));
      const ePackLang = await errorOf(() => run("pet_pack_switch", { pack: "capricorn", language: "zh" }));
      const eSkinLang = await errorOf(() => run("pet_pack_switch", { skin: "", language: "zh" }));
      const ePackUnknown = await rejectInfo(() => run("pet_pack_switch", { pack: "__b1tail_no_pack__" }));
      const eLangUnknown = await rejectInfo(() => run("pet_pack_switch", { language: "xx" }));
      const eSkinUnknown = await rejectInfo(() => run("pet_pack_switch", { skin: "__b1tail_no_skin__" }));
      const eSkinEmptyOnCapri = await run("pet_pack_switch", { skin: "" });
      const swLangEn = await run("pet_pack_switch", { language: "en" });
      const langAfterEn = packHost.info().language;
      const swLangZh = await run("pet_pack_switch", { language: "zh" });
      const langAfterZh = packHost.info().language;
      const pureErrsOk = ePackEmpty === "E_ARGS" && ePackLang === "E_ARGS" && eSkinLang === "E_ARGS"
        && ePackUnknown.code === "E_ARGS" && /capricorn/.test(ePackUnknown.message)
        && eLangUnknown.code === "E_ARGS" && /zh/.test(eLangUnknown.message)
        && eSkinUnknown.code === "E_ARGS" && eSkinUnknown.message.length > 0;
      const langOk = !!(swLangEn && swLangEn.ok === true && swLangEn.changed && swLangEn.changed.includes("language") && swLangEn.current.language === "en"
        && langAfterEn === "en"
        && swLangZh && swLangZh.ok === true && swLangZh.changed.includes("language") && swLangZh.current.language === "zh" && langAfterZh === "zh");
      const noopOk = !!(eSkinEmptyOnCapri && eSkinEmptyOnCapri.ok === true && Array.isArray(eSkinEmptyOnCapri.changed) && eSkinEmptyOnCapri.changed.length === 0
        && eSkinEmptyOnCapri.current.packId === "capricorn" && eSkinEmptyOnCapri.current.skinId === null);

      let imported = null;
      let importErr = "";
      try { imported = packHost.importFrom(path.join(repo, "packs/test-pixel")); } catch (e) { importErr = e && e.message ? e.message : String(e); }
      const p1 = await run("pet_pack_info", {});
      const importedOk = !!(imported && imported.manifest && imported.manifest.id === "test-pixel"
        && p1 && p1.current.packId === "capricorn" && p1.packs.some((x) => x.id === "test-pixel" && x.active === false)
        && p1.packs.some((x) => x.id === "capricorn" && x.active === true));

      const sw1 = await run("pet_pack_switch", { pack: "test-pixel" });
      const ready1 = await petReady();
      const info1 = packHost.info();
      const p2 = await run("pet_pack_info", {});
      const sw1Ok = !!(sw1 && keysExactly(sw1, PACK_SWITCH_KEYS) && sw1.ok === true && sw1.changed && sw1.changed.includes("pack")
        && sw1.current.packId === "test-pixel" && sw1.current.packName === "像素测试" && sw1.current.skinId === null && sw1.current.language === "zh"
        && ready1 && info1.packId === "test-pixel" && info1.packMode === "pinned" && info1.activePack === "test-pixel"
        && p2.current.packId === "test-pixel" && p2.packs.some((x) => x.id === "test-pixel" && x.active === true)
        && p2.packs.some((x) => x.id === "capricorn" && x.active === false)
        && p2.skins.some((x) => x.id === "alt" && x.active === false) && p2.languages.includes("zh") && !p2.languages.includes("en"));

      const swSkin = await run("pet_pack_switch", { skin: "alt" });
      const pSkin = await run("pet_pack_info", {});
      const skinOk = !!(swSkin && swSkin.ok === true && swSkin.changed && swSkin.changed.includes("skin")
        && swSkin.current.packId === "test-pixel" && swSkin.current.skinId === "alt"
        && pSkin.current.skinId === "alt" && pSkin.skins.some((x) => x.id === "alt" && x.active === true)
        && packHost.info().skinId === "alt");

      const swAuto = await run("pet_pack_switch", { skin: "" });
      const pAuto = await run("pet_pack_info", {});
      const skinAutoOk = !!(swAuto && swAuto.ok === true && swAuto.changed && swAuto.changed.includes("skin")
        && swAuto.current.skinId === null && pAuto.current.skinId === null && pAuto.skins.every((x) => x.active === false)
        && (packHost.info().skinId || null) === null);

      const swBack = await run("pet_pack_switch", { pack: "capricorn" });
      const ready2 = await petReady();
      const infoBack = packHost.info();
      const pBack = await run("pet_pack_info", {});
      const backOk = !!(swBack && swBack.ok === true && swBack.changed && swBack.changed.includes("pack")
        && swBack.current.packId === "capricorn" && swBack.current.packName === "小羯" && swBack.current.skinId === null && swBack.current.language === "zh"
        && ready2 && infoBack.packId === "capricorn" && infoBack.activePack === "capricorn"
        && pBack.current.packId === "capricorn" && pBack.packs.some((x) => x.id === "test-pixel" && x.active === false)
        && pBack.packs.some((x) => x.id === "capricorn" && x.active === true) && !JSON.stringify(pBack).includes("identity"));
      await wait(350);
      mark("b1-tail-pet-pack-switch", !!(pureErrsOk && langOk && noopOk && importedOk && sw1Ok && skinOk && skinAutoOk && backOk),
        `errs=${ePackEmpty}/${ePackLang}/${eSkinLang}/${ePackUnknown.code}/${eLangUnknown.code}/${eSkinUnknown.code} lang=${langOk} noop=${noopOk} import=${importedOk}${importErr ? `(${importErr.slice(0, 40)})` : ""} switch=${sw1Ok} skin=${skinOk} auto=${skinAutoOk} back=${backOk}`);

      // ── 12) 直接执行：情境 pet_env_info / pet_env_set（permissive 门禁 envRoots=[]：门禁内临时注入仓库 envs；互斥/未知 id 校验；恢复 auto/[]）──
      packHost.setGateContext({ now: new Date("2026-01-01T12:00:00"), scene: "rest", weather: [] });
      packHost.envRoots = [path.join(repo, "envs")];
      packHost.loadEnvs(packHost.bundle.pack.manifest);
      await wait(150);
      const ei0 = await run("pet_env_info", {});
      const envIds = ["work-focus", "late-night", "rainy-day"];
      const ei0Ok = !!(ei0 && keysExactly(ei0, ENV_INFO_KEYS) && ei0.ok === true && ei0.manual === null
        && Array.isArray(ei0.disabled) && ei0.disabled.length === 0 && Array.isArray(ei0.active) && ei0.active.length === 0
        && Array.isArray(ei0.envs) && ei0.envs.length === 3 && envIds.every((id) => ei0.envs.some((e) => e.id === id))
        && ei0.envs.every((e) => keysExactly(e, ENV_ROW_KEYS) && typeof e.priority === "number" && typeof e.manual === "boolean"
          && typeof e.active === "boolean" && typeof e.disabled === "boolean" && Array.isArray(e.overrideKeys) && e.overrideKeys.includes("mul"))
        && typeof ei0.notice === "string");
      const eAutoManual = await errorOf(() => run("pet_env_set", { auto: true, manual_env: "work-focus" }));
      const eEnvUnknown = await errorOf(() => run("pet_env_set", { manual_env: "__b1tail_no_env__" }));
      const eEnvDisabledUnknown = await errorOf(() => run("pet_env_set", { disabled_envs: ["__b1tail_no_env__"] }));
      const eEnvEmpty = await errorOf(() => run("pet_env_set", {}));
      const eEnvDisabledType = await errorOf(() => run("pet_env_set", { disabled_envs: "work-focus" }));
      const eEnvDisabledElem = await errorOf(() => run("pet_env_set", { disabled_envs: [123] }));
      const eEnvAutoFalse = await errorOf(() => run("pet_env_set", { auto: false }));
      const eEnvAutoType = await errorOf(() => run("pet_env_set", { auto: "yes" }));
      const envNoSide = packHost.info().manualEnv == null && (packHost.info().disabledEnvs || []).length === 0;
      const envErrAll = [eAutoManual, eEnvUnknown, eEnvDisabledUnknown, eEnvEmpty, eEnvDisabledType, eEnvDisabledElem, eEnvAutoFalse, eEnvAutoType].every((c) => c === "E_ARGS") && envNoSide;

      const em = await run("pet_env_set", { manual_env: "work-focus" });
      const ei1 = await run("pet_env_info", {});
      const emRow = (ei1.envs || []).find((e) => e.id === "work-focus") || null;
      const emOk = !!(em && keysExactly(em, ENV_SET_KEYS) && em.ok === true && em.manual === "work-focus" && em.disabled.length === 0
        && em.active.some((x) => x.id === "work-focus" && x.name === "专注") && packHost.info().manualEnv === "work-focus"
        && (packHost.info().activeEnvIds || []).includes("work-focus")
        && ei1 && ei1.manual === "work-focus" && emRow && emRow.manual === true && emRow.active === true);

      // ── 13) 摘要：pack/env（手工情境生效时）→ ≤1024B、settings 不回归（放在情境恢复前做）──
      await waitFor(() => { const t = bodyPercept.section(); return t && t.includes("身体") ? t : null; }, 8000, 150);
      await wait(2300);
      const snap = bodyPercept.snapshot();
      const sec = bodyPercept.section();
      const secBytes = Buffer.byteLength(sec, "utf8");
      const packViewOk = !!(snap.pack && keysExactly(snap.pack, ["id", "name", "skin", "language"])
        && snap.pack.id === "capricorn" && snap.pack.name === "小羯" && snap.pack.skin === "" && snap.pack.language === "zh");
      const envViewOk = !!(snap.env && keysExactly(snap.env, ["active", "manual", "disabled"])
        && snap.env.manual === "work-focus" && Array.isArray(snap.env.active)
        && snap.env.active.some((x) => x.id === "work-focus" && x.name === "专注")
        && Array.isArray(snap.env.disabled) && snap.env.disabled.length === 0);
      const secOk = typeof sec === "string" && sec.includes("宠物包 小羯") && sec.includes("情境 专注（手动）") && secBytes <= 1024;
      const settingsOk = sameJson(snap.settings, init.settings) && snap.settings && typeof snap.settings.quiet === "boolean"
        && typeof snap.settings.tempoPreset === "string" && typeof snap.settings.autoScene === "boolean"
        && typeof snap.settings.frontmostApp === "boolean" && typeof snap.settings.notifications === "boolean";
      mark("b1-tail-summary", !!(packViewOk && envViewOk && secOk && settingsOk),
        `pack=${JSON.stringify(snap.pack)} env=${JSON.stringify(snap.env)} bytes=${secBytes} section=${secOk} settings=${settingsOk} sec=${String(sec).replace(/\n/g, " | ").slice(0, 150)}`);

      const ea = await run("pet_env_set", { auto: true });
      const eaOk = !!(ea && keysExactly(ea, ENV_SET_KEYS) && ea.ok === true && ea.manual === null && ea.disabled.length === 0
        && !ea.active.some((x) => x.id === "work-focus") && packHost.info().manualEnv == null && !(packHost.info().activeEnvIds || []).includes("work-focus"));
      const ed = await run("pet_env_set", { disabled_envs: ["work-focus"] });
      const ei2 = await run("pet_env_info", {});
      const edRow = (ei2.envs || []).find((e) => e.id === "work-focus") || null;
      const edOk = !!(ed && keysExactly(ed, ENV_SET_KEYS) && ed.ok === true && ed.manual === null && ed.disabled.includes("work-focus")
        && !ed.active.some((x) => x.id === "work-focus") && (packHost.info().disabledEnvs || []).includes("work-focus")
        && edRow && edRow.disabled === true && edRow.active === false);
      const ec = await run("pet_env_set", { disabled_envs: [] });
      const ecOk = !!(ec && keysExactly(ec, ENV_SET_KEYS) && ec.ok === true && ec.manual === null && ec.disabled.length === 0
        && (packHost.info().disabledEnvs || []).length === 0 && packHost.info().manualEnv == null);
      mark("b1-tail-pet-env", !!(ei0Ok && envErrAll && emOk && eaOk && edOk && ecOk),
        `info0=${ei0Ok} envs=${ei0 && ei0.envs ? ei0.envs.length : "?"} bad=${eAutoManual}/${eEnvUnknown}/${eEnvDisabledUnknown}/${eEnvEmpty}/${eEnvDisabledType}/${eEnvDisabledElem}/${eEnvAutoFalse}/${eEnvAutoType} noSide=${envNoSide} manual=${emOk} auto=${eaOk} disabled=${edOk} clear=${ecOk}`);

      // ── 14) 直接执行：pet_interact 无规则 → {ok:false, code:"no-rule"}；lastInteract 仍记录（经真实 toolset 的 pet_interact 闭包）──
      const petTools = buildTools(agentHost.petControl, { count: 0, actionTypes: [], sayTexts: [] }, null, null, {});
      const interactTool = petTools.find((t) => t && t.name === "pet_interact") || null;
      const noRules = typeof packHost.interactions === "function" ? (packHost.interactions() || []).length === 0 : false;
      let ires = null;
      try { ires = interactTool ? await interactTool.execute("call_gate_interact", { type: "click" }) : null; } catch (e) { ires = { details: { ok: false, code: "E_THROW", message: String(e && e.message) } }; }
      const iv = ires && ires.details;
      const qAfter = agentHost.petControl.query();
      const li = qAfter && qAfter.lastInteract;
      const interactOk = !!(interactTool && noRules && iv && iv.ok === false && iv.code === "no-rule" && /没有匹配/.test(String(iv.message || ""))
        && li && li.kind === "click" && typeof li.at === "number" && li.at > 0
        && qAfter.driving && qAfter.driving.mode === "interact" && qAfter.driving.status === "no-rule");
      mark("b1-tail-pet-interact", interactOk,
        `tool=${!!interactTool} noRules=${noRules} result=${iv ? `${iv.ok}/${iv.code}` : "missing"} lastInteract=${li ? `${li.kind}@${li.at}` : "none"} driving=${qAfter && qAfter.driving ? `${qAfter.driving.mode}/${qAfter.driving.status}` : "none"}`);
}

module.exports = {
  NEW_HIGH, NEW_MEDIUM, NEW_LOW, NEW_TOOLS, META_TOOLS, FAMILY_COUNTS, ADMIN_ONLY, ALL_ONLY, SEARCH_CASES,
  RULE_KEYS, DEFAULT_RULE_KEYS, RULE_UPDATE_KEYS, RULE_LIST_KEYS, VOICE_KEYS, VOICE_SPEAK_KEYS, VOICE_AUTO_KEYS,
  INBOUND_KEYS, LOCATION_KEYS, LOC_OBJ_KEYS, LOC_SET_KEYS, CARD_RESULT_KEYS, CARD_ITEM_KEYS, AI_KEYS, AI_CAP_KEYS,
  PACK_INFO_KEYS, PACK_CURRENT_KEYS, PACK_SWITCH_KEYS, PACK_ROW_KEYS, SKIN_ROW_KEYS,
  ENV_INFO_KEYS, ENV_SET_KEYS, ENV_ROW_KEYS, ALLOW_MARKER, DENY_MARKER,
  listen, textOf, toolNames, lastUserText, lastUserIndex, toolCallId, keysExactly, keysWithin, rejectInfo,
  createTailModelServer, runDirectChecks,
};
