// assistant/thread-cards.js — Thread（后续事项）↔ 现有卡片队列的适配层（M3）。
// 只做三件事：到期候选 → 复用 notification 卡片；真实展示 → 记跟进；用户动作 / 记忆变更 → 同步 Thread。
// 不新写一套队列：候选仍进 AssistantService.items / cardQueue，展示仍走 pump → showCard。
"use strict";
const inboxMod = require("./inbox.js");
const { makeThreadCard } = require("../companion/threads.js");
const { followUpGate } = require("../companion/policy.js");

function createThreadCards(svc) {
  const log = (m) => { try { svc.log && svc.log(m); } catch { /* 日志失败不影响主流程 */ } };
  const mem = () => (svc.memory && typeof svc.memory.dueThreads === "function" ? svc.memory : null);
  const memoryOn = () => (typeof svc.featureEnabled === "function" ? !!svc.featureEnabled("pet.memory") : true);

  function threadItems(threadId) {
    const list = Array.isArray(svc.items) ? svc.items : [];
    return list.filter((it) => it && typeof it.threadId === "string" && it.threadId
      && (threadId === undefined || it.threadId === threadId));
  }

  function persist() {
    try { if (svc.store && typeof svc.store.write === "function") svc.store.write("cards.json", svc.items); } catch { /* ignore */ }
  }

  function sync() {
    try { if (typeof svc.emit === "function") svc.emit("items", (svc.items || []).map((x) => svc.publicItem(x))); } catch { /* ignore */ }
    try { if (typeof svc.emitBrief === "function") svc.emitBrief(true); } catch { /* ignore */ }
  }

  /** 移除关联卡片（含正文），用于删除 / 清空 / 过期 / 改时间作废旧卡。 */
  function removeThreadCards(threadId) {
    const ids = new Set(threadItems(threadId).map((it) => it.id));
    if (!ids.size) return 0;
    svc.items = (svc.items || []).filter((it) => !ids.has(it.id));
    if (Array.isArray(svc.cardQueue)) svc.cardQueue = svc.cardQueue.filter((id) => !ids.has(id));
    for (const id of ids) { if (svc.fired && typeof svc.fired === "object") delete svc.fired[id]; }
    persist();
    return ids.size;
  }

  /** Thread 的终态同步到卡片上（不触发 act 的账本 / 情绪反馈）。 */
  function markThreadCards(threadId, status) {
    const t = Number(svc.now ? svc.now().getTime() : Date.now());
    let changed = false;
    for (const it of threadItems(threadId)) {
      if (it.status === status) continue;
      if (it.status === "done" || it.status === "dismissed") continue;
      it.status = status;
      it.completedAt = t;
      if (Array.isArray(svc.cardQueue)) svc.cardQueue = svc.cardQueue.filter((id) => id !== it.id);
      changed = true;
    }
    if (changed) persist();
    return changed;
  }

  /** 记忆变更（memory.onChange，只带类型和 id，不含正文）。 */
  function onMemoryChange(evt) {
    try {
      if (!evt || !evt.type) return;
      if (evt.type === "cleared") {
        const n = removeThreadCards();
        if (n) { sync(); log(`[thread] cleared ${n} card(s)`); }
        return;
      }
      if (evt.type === "thread.removed") {
        const n = removeThreadCards(evt.id);
        if (n) { sync(); log(`[thread] removed ${n} card(s)`); }
        return;
      }
      if (evt.type === "thread.changed") {
        const m = mem();
        if (!m) return;
        const t = m.threads().find((x) => x.id === evt.id);
        if (!t) { removeThreadCards(evt.id); sync(); return; }
        let any = false;
        // 改了 followUpAt → 旧稳定键的卡作废（下一个 tick 用新键重新出候选）。
        for (const it of threadItems(evt.id)) {
          if (Number(it.threadFollowUpAt) !== Number(t.followUpAt)) {
            any = removeThreadCards(evt.id) > 0 || any;
            break;
          }
        }
        if (t.status === "completed") any = markThreadCards(t.id, "done") || any;
        else if (t.status === "dismissed") any = markThreadCards(t.id, "dismissed") || any;
        else if (t.status === "expired") {
          const n = removeThreadCards(t.id);
          any = any || n > 0;
        }
        if (any) sync();
        return;
      }
      if (evt.type === "attention.changed") {
        try { if (typeof svc.emitBrief === "function") svc.emitBrief(true); } catch { /* ignore */ }
      }
    } catch (e) { log(`[thread] onChange 处理失败：${e.message}`); }
  }

  /** 每个 1s tick：先过期未展示的，再为到期 Thread 生成候选卡（复用现有队列 + 20s 节流）。 */
  function evaluate(t) {
    const m = mem();
    if (!m) return;
    try { m.expireThreads(); } catch { /* ignore */ }
    if (!memoryOn()) {
      // 记忆能力关闭：停新候选 + 移除尚未终结的 Thread 卡片（存储保留，用户可再开）。
      if (threadItems().length) { removeThreadCards(); sync(); }
      return;
    }
    const at = Number.isFinite(Number(t)) ? Number(t) : (svc.now ? svc.now().getTime() : Date.now());
    let attention = null;
    try { attention = m.attention(); } catch { attention = null; }
    const settings = svc.settings || {};
    const scene = (svc.sceneState && svc.sceneState.scene) || "home";
    const sceneQuiet = Number((((svc.cfg || {}).scenes || {})[scene] || {}).quiet ?? 0);
    const chatBusy = typeof (svc.ctx || {}).chatBusy === "function" ? !!svc.ctx.chatBusy() : false;
    let due = [];
    try { due = m.dueThreads(at); } catch { due = []; }
    for (const th of due) {
      const gate = followUpGate({ now: at, thread: th, attention, settings, sceneQuiet, chatBusy });
      if (!gate || !gate.ok) {
        if (gate && (gate.reason === "gap" || gate.reason === "daily-cap" || gate.reason === "quiet-mode" || gate.reason === "chat-busy")) {
          if (svc._threadHoldReason !== `${th.id}:${gate.reason}`) {
            svc._threadHoldReason = `${th.id}:${gate.reason}`;
            log(`[thread] held ${th.id} reason=${gate.reason}`);
          }
        }
        continue;
      }
      const card = makeThreadCard(th, { now: at, scene });
      const existing = (svc.items || []).find((x) => x && (x.fp === card.fp || x.id === card.id));
      if (existing) {
        if (!existing.shownAt && existing.status === "pending" && Array.isArray(svc.cardQueue)
          && !svc.cardQueue.includes(existing.id)) svc.cardQueue.push(existing.id);
        continue;
      }
      const merged = inboxMod.merge(svc.items, card, Number(settings.maxCards || 6) * 4);
      if (!merged.added) continue;
      svc.items = merged.list;
      svc.cardQueue.push(card.id);
      svc.stats.notifications = (svc.stats.notifications || 0) + 1;
      persist();
      log(`[thread] candidate ${th.id} due=${new Date(th.followUpAt).toISOString()}`);
    }
  }

  /** showCard 真正展示之后：写 lastFollowUpAt 与全局频控（lastFollowUpAt / followUpDay / followUpCount）。 */
  function onShown(item, t) {
    if (!item || typeof item.threadId !== "string" || !item.threadId) return;
    const m = mem();
    if (!m || typeof m.markThreadFollowedUp !== "function") return;
    // snooze 唤醒的是同一张卡：不算新跟进，不重复计 gap / 日上限。
    const th = m.threads().find((x) => x.id === item.threadId);
    if (th && Number(th.lastFollowUpAt) > 0) return;
    try { m.markThreadFollowedUp(item.threadId); } catch (e) { log(`[thread] shown 记录失败：${e.message}`); }
  }

  /** card-actions.act 成功后：把 done / dismiss / undo 同步回 Thread。snooze 不改 Thread。 */
  function afterAction(item) {
    if (!item || typeof item.threadId !== "string" || !item.threadId) return;
    const m = mem();
    if (!m) return;
    const t = m.threads().find((x) => x.id === item.threadId);
    if (!t) return;
    try {
      if (item.status === "done" && t.status !== "completed") m.closeThread(t.id, "completed");
      else if (item.status === "dismissed" && t.status !== "dismissed") m.closeThread(t.id, "dismissed");
      else if ((t.status === "completed" || t.status === "dismissed")
        && (item.status === "pending" || item.status === "snoozed" || item.status === "opened")) {
        // undo 把卡片恢复成未终结 → Thread 恢复 open（重新获得一次跟进机会）。
        m.reopenThread(t.id);
      }
    } catch (e) { log(`[thread] action 同步失败：${e.message}`); }
  }

  return { evaluate, onShown, afterAction, onMemoryChange };
}

module.exports = { createThreadCards };
