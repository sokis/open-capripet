// host/bubble-actions.js — 宿主动作会话注册、期限校验与原子消费。
// 这里不维护能力目录；动作键、handler 与 context 只能由宿主调用方注册。
"use strict";

const ACTION_ID = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const DEFAULT_MAX_ENTRIES = 128;
// 已注册但始终没等到 bubble:state visible:true（例如 ring 开着时被 renderer 拒绝展示）的项，
// 必须有 TTL 回收，否则 issued 永占名额，积满后全部回复失去动作。
const ISSUED_TTL_MS = 30000;

function publicAction(action) {
  return { id: action.id, label: action.label, style: action.style === "primary" ? "primary" : "ghost" };
}

function normalizeLabel(raw) {
  const label = typeof raw === "string" ? raw.trim() : "";
  const length = typeof Intl.Segmenter === "function"
    ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(label)].length
    : Array.from(label).length;
  return length >= 1 && length <= 6 ? label : null;
}

function createBubbleActions(deps = {}) {
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  const maxEntries = Math.max(4, Number(deps.maxEntries) || DEFAULT_MAX_ENTRIES);
  const entries = new Map();
  const replyIds = new Map();
  let seq = 0;

  function rememberReply(id, bubbleId) {
    if (!id) return;
    replyIds.delete(id);
    replyIds.set(id, bubbleId);
    while (replyIds.size > maxEntries) replyIds.delete(replyIds.keys().next().value);
  }

  function forget(entry) {
    entries.delete(entry.bubbleId);
    if (entry.chatMessageId && replyIds.get(entry.chatMessageId) === entry.bubbleId) replyIds.delete(entry.chatMessageId);
  }

  function prune() {
    const t = now();
    for (const entry of [...entries.values()]) {
      if (entry.state === "issued" && t - entry.issuedAt >= ISSUED_TTL_MS) { forget(entry); continue; }
      if (entries.size < maxEntries) continue;
      if (entry.state === "issued" || entry.state === "active") continue;
      forget(entry);
    }
  }

  function register(raw = {}) {
    prune();
    const chatMessageId = typeof raw.chatMessageId === "string" && raw.chatMessageId
      ? raw.chatMessageId.slice(0, 128) : null;
    if (chatMessageId && replyIds.has(chatMessageId)) {
      return { ok: true, duplicate: true, bubbleId: replyIds.get(chatMessageId), actions: [] };
    }
    if (!Array.isArray(raw.actions) || !raw.actions.length) return { ok: false, reason: "actions-required" };
    const actions = new Map();
    for (const action of raw.actions.slice(0, 3)) {
      const label = action && normalizeLabel(action.label);
      if (!action || typeof action.id !== "string" || action.id.length > 64 || !ACTION_ID.test(action.id)
        || !label || typeof action.handler !== "function"
        || actions.has(action.id)) return { ok: false, reason: "bad-action" };
      actions.set(action.id, {
        id: action.id, label, style: action.style,
        handler: action.handler, context: action.context,
      });
    }
    if (!actions.size) return { ok: false, reason: "actions-required" };
    if (entries.size >= maxEntries) return { ok: false, reason: "registry-busy" };
    const bubbleId = `h:${++seq}`;
    entries.set(bubbleId, {
      bubbleId, generation: null, state: "issued", expiresAt: null, consumed: false,
      chatMessageId, actions, issuedAt: now(),
    });
    rememberReply(chatMessageId, bubbleId);
    return { ok: true, duplicate: false, bubbleId, actions: [...actions.values()].map(publicAction) };
  }

  function report(raw = {}) {
    const entry = entries.get(raw.bubbleId);
    if (!entry || entry.generation !== null && entry.generation !== raw.generation) return false;
    if (!Number.isInteger(raw.generation) || raw.generation <= 0) return false;
    if (entry.state === "consumed" || entry.state === "closed" || entry.state === "expired") return false;
    if (raw.visible === true) {
      entry.generation = raw.generation;
      entry.state = "active";
      entry.expiresAt = Number.isFinite(raw.expiresAt) ? raw.expiresAt : null;
      return true;
    }
    if (raw.visible === false) {
      entry.state = "closed";
      entry.expiresAt = null;
      return true;
    }
    return false;
  }

  function rendererReady() {
    for (const entry of entries.values()) {
      if (entry.state !== "issued" && entry.state !== "active") continue;
      entry.state = "closed";
      entry.expiresAt = null;
    }
  }

  async function invoke(raw = {}) {
    if (!raw || typeof raw.bubbleId !== "string" || !Number.isInteger(raw.generation)
      || typeof raw.actionId !== "string") return { ok: false, reason: "bad-request" };
    const entry = entries.get(raw.bubbleId);
    if (!entry) return { ok: false, reason: "not-found" };
    if (entry.state === "issued") {
      if (now() - entry.issuedAt >= ISSUED_TTL_MS) { forget(entry); return { ok: false, reason: "expired" }; }
      return { ok: false, reason: "not-active" };
    }
    if (entry.generation !== raw.generation) return { ok: false, reason: "stale" };
    if (entry.state !== "active") return { ok: false, reason: entry.state };
    if (entry.expiresAt !== null && now() >= entry.expiresAt) {
      entry.state = "expired";
      return { ok: false, reason: "expired" };
    }
    const action = entry.actions.get(raw.actionId);
    if (!action) return { ok: false, reason: "unknown-action" };

    // 在执行前消费整个气泡；并发的第二次点击不能再进入 handler。
    entry.state = "consumed";
    entry.consumed = true;
    entry.expiresAt = null;
    try {
      const result = await action.handler(action.context, {
        bubbleId: entry.bubbleId, generation: entry.generation,
        actionId: action.id, chatMessageId: entry.chatMessageId,
      });
      return { ok: true, result };
    } catch (error) {
      log(`[bubble] action ${action.id} 失败：${error && error.message ? error.message : error}`);
      return { ok: false, reason: "handler-error" };
    }
  }

  function snapshot() {
    return {
      size: entries.size, replyIds: replyIds.size,
      entries: [...entries.values()].map((entry) => ({
        bubbleId: entry.bubbleId, generation: entry.generation, state: entry.state,
        expiresAt: entry.expiresAt, consumed: entry.consumed, chatMessageId: entry.chatMessageId,
        actions: [...entry.actions.values()].map(publicAction),
      })),
    };
  }

  return { register, report, invoke, rendererReady, snapshot };
}

module.exports = { ACTION_ID, ISSUED_TTL_MS, createBubbleActions };
