// chat/reply-presenter.js — 回复摘要、业务去重与宿主动作注册。
// 模型只产生文本；这里的两个 handler/context 都是宿主代码创建的受控导航。
"use strict";

const { firstSentence } = require("./summary.js");
const MAX_FINAL_IDS = 128;

function createReplyPresenter(deps) {
  const finalIds = new Map();
  const log = deps.log || (() => {});

  function idOf(raw) {
    return typeof raw === "string" && raw ? raw.slice(0, 128) : null;
  }

  function remember(id) {
    if (!id) return;
    finalIds.delete(id);
    finalIds.set(id, true);
    while (finalIds.size > MAX_FINAL_IDS) finalIds.delete(finalIds.keys().next().value);
  }

  function allowStream(id) {
    const key = idOf(id);
    return !key || !finalIds.has(key);
  }

  function openPanel(context) {
    return deps.showPanelIntent(context);
  }

  function register(chatMessageId) {
    if (!deps.bubbleActions || typeof deps.bubbleActions.register !== "function"
      || typeof deps.showPanelIntent !== "function") return { ok: false, reason: "actions-unavailable" };
    return deps.bubbleActions.register({
      chatMessageId,
      actions: [
        {
          id: "chat.continue", label: "继续对话", style: "primary", handler: openPanel,
          context: { view: "care", messageId: chatMessageId, focusInput: true },
        },
        {
          id: "panel.open", label: "阅读全文", style: "ghost", handler: openPanel,
          context: { view: "care", messageId: chatMessageId, focusInput: false },
        },
      ],
    });
  }

  function reply(text, rawId) {
    const chatMessageId = idOf(rawId);
    if (chatMessageId && finalIds.has(chatMessageId)) return false;
    remember(chatMessageId);
    const shown = firstSentence(text);
    if (!shown || typeof deps.pushPet !== "function") return false;
    const toast = {
      text: shown, tone: "calm", kind: "reply", panel: true,
      ...(chatMessageId ? { chatMessageId } : {}),
    };
    // 保留现有策略：会话可见时仍给首句摘要，但不附动作。
    if ((typeof deps.sessionOpen === "function" && deps.sessionOpen()) || !chatMessageId) {
      deps.pushPet("assistant:toast", toast);
      return true;
    }
    const registered = register(chatMessageId);
    if (registered.ok && registered.duplicate) return false;
    if (!registered.ok) {
      log(`[chat] 回复动作注册失败：${registered.reason || "unknown"}`);
      deps.pushPet("assistant:toast", toast);
      return true;
    }
    deps.pushPet("assistant:toast", {
      ...toast, bubbleId: registered.bubbleId, actions: registered.actions,
    });
    return true;
  }

  return { reply, allowStream };
}

module.exports = { createReplyPresenter, MAX_FINAL_IDS };
