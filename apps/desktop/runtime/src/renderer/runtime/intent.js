// runtime/intent.js — 唯一的动作提交入口。
//
// 所有入口（click/ring/card/story/agent/self/weather）先产出 Intent，
// 这里做「选动作 → 否决 → 播放 → 回写 → 记账」。播放仍走 playAction（唯一播放入口）。
// 纯决策在 intent-model.js，状态投影在 mind.js；这里只做副作用与结果记录。
//
// explicit 是唯一允许越过 autonomous/when 的开关：user/ring/story/card/agent 的点播为 true；
// 自主生活（self）与天气旁路永远为 false，不能选中只能点播的动作。

import { state } from "./state.js";
import { playAction } from "./actions.js";
import { reportActionAck } from "./action-ack.js";
import { actionResult, contextNow, selectAction } from "../../../dist/vendor/renderer/pet-intent-model.js";
import { trackAction } from "./action-lifecycle.js";
import { mindNow, vetoReason, applyFeedbackToState } from "./mind.js";
import { admit, noteAction, DEFAULT_MAX_PER_HOUR, shouldReplace } from "../../../dist/vendor/renderer/pet-arbiter.js";

let seq = 0;
const HOUR_MS = 3600 * 1000;

export function newIntentId(source, kind) {
  seq += 1;
  return `${source || "self"}-${kind || "play"}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

function usage() {
  if (!state.MIND.actionTimes) state.MIND.actionTimes = {};
  return state.MIND.actionTimes;
}

function usedThisHour(actionId, now) {
  const table = usage();
  const stamp = actionId ? (table[actionId] || []) : [];
  const fresh = stamp.filter((t) => now - t < HOUR_MS);
  if (actionId) table[actionId] = fresh;
  const out = {};
  for (const [id, list] of Object.entries(table)) {
    const kept = (Array.isArray(list) ? list : []).filter((t) => now - t < HOUR_MS);
    if (kept.length) out[id] = kept.length;
  }
  return out;
}

function rememberAction(action, now, source) {
  if (!action || source !== "self") return;
  const table = usage();
  if (!table[action.id]) table[action.id] = [];
  table[action.id].push(now);
}

function remember(result) {
  state.INTENT_COUNT = (Number(state.INTENT_COUNT) || 0) + 1;
  state.INTENT_LOG.push(result);
  while (state.INTENT_LOG.length > 32) state.INTENT_LOG.shift();
  state.LAST_INTENT = result;
  // 宿主只记结构（动作/来源/状态/效果），不记文本；失败不影响渲染。
  try {
    if (window.petAPI && typeof window.petAPI.reportActionResult === "function") {
      window.petAPI.reportActionResult(result);
    }
  } catch { /* 遥测/情绪反馈失败不能阻断动作 */ }
  return result;
}

function finish(intent, action, status, now, reason, played) {
  const result = actionResult(intent, action, status, now, reason);
  remember(result);
  if (status === "acted") rememberAction(action, now, intent.source);
  if (status !== "acted") return { ok: false, ...result };
  return { ok: true, ...result, state: played ? played.state : null };
}

/**
 * 统一提交。intent 字段：
 *   source: user|ring|agent|assistant|weather|self|story
 *   kind:   rest|seek|play|comfort|react_weather|nudge|avoid|refuse|celebrate|showoff
 *   explicit: 只有 user/ring/story/card/agent 的显式点播为 true
 *   actionHint?: 显式动作 id
 */
export function act(intent) {
  if (!intent || typeof intent !== "object") return { ok: false, reason: "bad-intent" };
  const now = performance.now();
  const it = {
    ...intent,
    id: intent.id || newIntentId(intent.source, intent.kind),
    source: intent.source || "self",
    kind: intent.kind || "play",
    explicit: intent.explicit === true,
  };
  // 动作预算（§9.5 第 6 条）：一 tick 最多一个动作 + 全局每小时上限。
  // explicit 不受限制：用户点播/剧情/AI 显式命令是直接后果，不能被「演够了」挡住。
  const A = state.ARBITER;
  const adm = admit({
    explicit: it.explicit,
    tick: A.tick,
    last: A.last,
    hourLog: A.hourLog,
    now,
    maxPerHour: Number(A.maxPerHour) || Number(state.config && state.config.behaviors
      && state.config.behaviors.arbiter && state.config.behaviors.arbiter.maxPerHour)
      || DEFAULT_MAX_PER_HOUR,
  });
  A.hourLog = adm.hourLog;
  if (!adm.ok) {
    // 同一 tick 挤不下 → 排队而不是丢掉：按来源优先级只留一个候选，
    // 下一 tick 开头由 loop 的 drainArbiter() 补演（延迟 ~16ms，肉眼不可见）。
    if (adm.reason === "tick-arbitration" && !it.explicit && !A.draining) {
      if (shouldReplace(A.deferred && A.deferred.intent, it)) A.deferred = { intent: it };
      A.queuedTotal += 1;
      return { ok: true, queued: true, reason: adm.reason, intentId: it.id };
    }
    A.refusals += 1;
    return finish(it, null, "refused", now, adm.reason, null);
  }
  const mind = mindNow(now);
  const context = contextNow(state.assistantBrief, state.chatBeat);

  const early = vetoReason(it, mind, null);
  if (early) return finish(it, null, "refused", now, early, null);

  const picked = selectAction(
    Array.isArray(state.config && state.config.actions) ? state.config.actions : [],
    it, context, mind, now,
    { lastPlayedAt: state.actionLastAt || {}, usedThisHour: usedThisHour(null, now) },
  );
  if (!picked.ok) return finish(it, picked.action, "skipped", now, picked.reason, null);

  const veto = vetoReason(it, mind, picked.action);
  if (veto) return finish(it, picked.action, "refused", now, veto, null);

  const played = playAction(picked.action.id, {
    state: it.state,
    bubble: it.bubble,
    tone: it.tone,
    holdMs: it.holdMs,
    freeze: it.freeze,
    dir: it.dir,
    instant: it.instant !== false,
    force: it.force !== false,
    ignoreBusy: it.ignoreBusy === true,
    silent: it.silent === true,
  });
  if (!played.ok) return finish(it, picked.action, "skipped", now, played.reason, null);

  // 登记生命周期：跑完一轮 → completed；被抢占 → interrupted；用户打断 → cancelled。
  trackAction(it, picked.action, played.state || it.state);
  // 内容只通过声明的 effect 影响 Mind；没有 feedback 就只记结果。
  if (picked.action.feedback) applyFeedbackToState(picked.action.feedback, "acted", now);
  state.MOOD.actionWant = null;   // 情绪偏好已被这次动作消费
  state.MIND.lastActionAt = now;
  // 只有真正播了才占额度：被拒/被跳过的意图不该挤掉下一拍
  A.last = { tick: A.tick, at: now, source: it.source };
  A.hourLog = noteAction(A.hourLog, now);
  return finish(it, picked.action, "acted", now, null, played);
}

/** 宿主命令（卡片/剧情/状态）的薄适配：只产出标准 Intent；默认显式。 */
export function actFromCommand(cmd) {
  if (!cmd || typeof cmd !== "object" || !cmd.id) return null;
  const result = act({
    source: cmd.source || "assistant",
    kind: cmd.intentKind || "nudge",
    actionHint: cmd.id,
    explicit: cmd.explicit !== false,
    state: cmd.state,
    bubble: cmd.bubble,
    tone: cmd.tone,
    holdMs: cmd.holdMs,
    freeze: cmd.freeze,
    dir: cmd.dir,
    instant: true,
    force: true,
    ignoreBusy: cmd.ignoreBusy === true,
    silent: cmd.silent === true,
  });
  // B0.3：带 requestId 的 pet:cmd action 立刻回即时 ack（pet:action-result，不是终态账本）；旧命令不带 requestId 不受影响。
  if (cmd.requestId) reportActionAck(cmd.requestId, result);
  return result;
}

/**
 * 自主生活入口：高无聊且面板/聊天/星环都不在抢戏时，尝试让内容自己发生。
 * 先看 MOOD.actionWant（情绪偏好的动作），没有就从目录里按 intents + Context 选。
 */
export function maybeSelfAction(now = performance.now()) {
  if (!state.MIND || now < (Number(state.MIND.nextSelfAt) || 0)) return false;
  const mind = mindNow(now);
  if (mind.boundaries.chat || mind.boundaries.quiet || mind.boundaries.ring
    || mind.boundaries.dragging || mind.boundaries.overstim) return false;
  // 地板只挡「完全不无聊」；真正能不能演由 selectAction 按动作来源判定
  // （基础内容 0.45 / 资料片 0.22，见 intent-model.selfMinBoredom）。
  if (mind.boredom < 0.2) return false;

  const catalog = Array.isArray(state.config && state.config.actions) ? state.config.actions : [];
  const context = contextNow(state.assistantBrief, state.chatBeat);
  const selfIntent = { source: "self", kind: "play", explicit: false };
  // 情绪偏好：把 MOOD.actionWant（基础状态名）映射回目录动作，避免死字段。
  const want = state.MOOD.actionWant;
  if (want) {
    const preferred = catalog.find((a) => Array.isArray(a.states) && a.states.includes(want));
    if (preferred) {
      const r = act({ ...selfIntent, actionHint: preferred.id });
      if (r.ok) { state.MIND.nextSelfAt = now + 9000 + Math.random() * 11000; return true; }
    }
  }
  const probe = selectAction(catalog, selfIntent, context, mind, now, {
    lastPlayedAt: state.actionLastAt || {},
    usedThisHour: usedThisHour(null, now),
  });
  if (!probe.ok) {
    // 没有可自主动作时别每帧重算；给一个短退避，旧包/低无聊仍然走原链。
    state.MIND.nextSelfAt = now + 5000;
    return false;
  }
  const r = act({ ...selfIntent, actionHint: probe.action.id });
  if (!r.ok) {
    // 被优先级/冷却拒绝时也退避，避免 refused 刷满 intentLog。
    state.MIND.nextSelfAt = now + 3000;
    return false;
  }
  state.MIND.nextSelfAt = now + 9000 + Math.random() * 11000;
  return true;
}

/** 下一 tick 开头：把排队的那条补演掉（只演一条，保持「一 tick 一个」）。 */
export function drainArbiter() {
  const A = state.ARBITER;
  const d = A.deferred;
  if (!d) return false;
  A.deferred = null;
  A.draining = true;
  try { act(d.intent); } catch { /* 补演失败不影响主循环 */ }
  A.draining = false;
  return true;
}

/** 门禁/调试：直接提交一个意图，返回真实结果。 */
export function debugAct(intent) {
  return act(intent);
}

export function intentSnapshot(now = performance.now()) {
  return {
    last: state.LAST_INTENT,
    log: state.INTENT_LOG.slice(-16),
    nextSelfAt: state.MIND ? state.MIND.nextSelfAt : 0,
    seq: state.MIND ? state.MIND.seq : 0,
    usage: usedThisHour(null, now),
  };
}
