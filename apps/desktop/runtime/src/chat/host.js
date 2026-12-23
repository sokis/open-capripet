// chat/host.js — 面板聊天管道：消息镜像、推送与插件广播。
// 上下文拼装与人设属于插件（ai-companion）；这里只维护面板展示所需的消息镜像。
"use strict";
const fs = require("fs");
const path = require("path");

const MAX_HISTORY = 40;
const CHANNELS = new Set(["chat"]);

function loadHistory(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string")
      .slice(-MAX_HISTORY)
      .map((m) => ({ id: String(m.id || "").slice(0, 128), role: m.role, text: m.text.slice(0, 4000), at: String(m.at || "") }));
  } catch { return []; }
}

function createChatHost({
  userData, log = () => {}, pushPanel, broadcast, reset, abortRun, steerRun, onBeat, onReply,
  observeChat, now = Date.now,
}) {
  const beat = (name, extra) => { if (typeof onBeat === "function") onBeat(name, extra); };
  // 展示身份与业务身份分开；回复摘要和动作去重使用稳定的 chatMessageId。
  const replyBubble = (text, id) => { if (typeof onReply === "function") onReply(text, id); };
  const file = path.join(userData, "chat-history.json");
  let history = loadHistory(file);
  let seq = 0;

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(history), "utf8");
      fs.renameSync(tmp, file);
    } catch (e) { log(`[chat] 历史落盘失败：${e.message}`); }
  }

  function push(role, text, id = "") {
    history.push({ id: String(id || "").slice(0, 128), role, text, at: new Date(now()).toISOString() });
    if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY);
    save();
  }

  function send(text) {
    const t = String(text == null ? "" : text).trim().slice(0, 2000);
    if (!t) return { ok: false, error: "E_CHAT_EMPTY" };
    const id = `c${++seq}-${now()}`;
    // 「记住你」：只对用户自己说的话做规则抽取（称呼/偏好/话题），不碰回复与原文。
    if (typeof observeChat === "function") {
      try { observeChat(t); } catch (e) { log(`[chat] memory observe fail: ${e.message}`); }
    }
    push("user", t, id);
    // F4：上一轮还在跑时，把这句话作为「插话」交给当前轮（下一个回合边界注入），不再另起一轮。
    // 插话沿用当前 run 的 chat id，面板的「等待回复」状态才能在同一 id 上收尾。
    let steered = null;
    if (typeof steerRun === "function") {
      try { steered = steerRun(t); } catch (e) { log(`[chat] steer fail: ${e.message}`); steered = null; }
    }
    if (steered && steered.ok) {
      pushPanel("chat:stream", { id: steered.id || id, role: "user", text: t, at: now(), steered: true });
      beat("sent", { len: t.length, steer: true });
      return { ok: true, id, steered: true };
    }
    pushPanel("chat:stream", { id, role: "user", text: t, at: now() });
    // 插件自己拼上下文（system prompt / 历史裁剪 / 人设），这里只给本轮输入。
    const handled = broadcast("plugin.host.chat", { id, text: t });
    // 只给渲染器一个语气提示，不把原文送过去；思考台词据此更像在回应这句话。
    beat("sent", {
      len: t.length,
      ask: /[?？]\s*$/.test(t),
      cmd: /^(帮我|给我|去|把|让|自己|走|跳|别|开始|停)/.test(t),
    });
    if (!handled) {
      const fallback = "AI 伙伴暂时不可用，请在「宠物 › 插件」检查 ai-companion。";
      push("assistant", fallback, id);
      pushPanel("chat:stream", { id, role: "assistant", text: fallback, at: now() });
      beat("reply");
      replyBubble(fallback, id);
    }
    return { ok: true, id };
  }

  /** 插件经 ctx.ui.push 推来的消息；M2.5 只接受 chat 通道。 */
  function pushMessage(msg) {
    const m = msg && typeof msg === "object" ? msg : {};
    const channel = String(m.channel || "");
    if (!CHANNELS.has(channel)) return { ok: false, error: "E_UI_CHANNEL" };
    const payload = m.payload && typeof m.payload === "object" ? m.payload : {};
    const text = String(payload.text == null ? "" : payload.text).trim().slice(0, 4000);
    if (!text) return { ok: false, error: "E_CHAT_EMPTY" };
    const role = payload.role === "user" ? "user" : "assistant";
    const id = String(payload.id || `m${++seq}-${now()}`).slice(0, 128);
    push(role, text, id);
    pushPanel("chat:stream", { id, role, text, at: now() });
    if (role === "assistant") {
      beat("reply");
      replyBubble(text, id);
    }
    return { ok: true };
  }

  function clear() {
    history = [];
    save();
    // 单会话：清空展示镜像的同时重置 Agent transcript（宿主直接做，插件不必参与）。
    if (typeof reset === "function") {
      try { reset(); } catch (e) { log(`[chat] 重置会话失败：${e.message}`); }
    }
    pushPanel("chat:reset", { at: now() });
    broadcast("plugin.host.chat.clear", { at: now() });
    beat("closed");
    return { ok: true };
  }

  function snapshot() {
    return { ok: true, messages: history.map(({ id, role, text, at }) => ({ id, role, text, at })) };
  }

  function abort() {
    if (typeof abortRun !== "function") return { ok: false, code: "E_AI_UNSUPPORTED", message: "当前不支持停止" };
    return abortRun();
  }

  return { send, push: pushMessage, clear, snapshot, abort, historyFile: file };
}

module.exports = { createChatHost };
