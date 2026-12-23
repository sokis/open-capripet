// runtime/actions.js — 目录动作的唯一播放入口。
// 主进程同名文件是 pack/actions.js（只做查询），播放入口只在这里。

import { state } from "./state.js";
import { actionAutoReturn, actionLinesFor, decidePlayAction, findAction } from "../../../dist/vendor/renderer/pet-action-catalog.js";
import { pick, speak } from "./bubble.js";
import { setState } from "./machine.js";
import { markApproachInterrupted } from "./drives.js";
import { endActive } from "./action-lifecycle.js";

export { findAction };

/**
 * 按动作 id 播放。未知 id / 冷却中 / 不可打断一律拒绝，调用方不得再 setState 兜底。
 * 有 lines（或 opts.bubble）才 speak，优先级 interaction。
 */
export function playAction(id, opts = {}) {
  const actions = Array.isArray(state.config && state.config.actions) ? state.config.actions : [];
  const currentAction = state.playingActionId
    ? findAction(actions, state.playingActionId)
    : null;
  const decided = decidePlayAction({
    actions,
    id,
    now: performance.now(),
    lastPlayedAt: state.actionLastAt[id],
    currentState: state.state,
    currentAction,
    animations: (state.config && state.config.animations) || {},
    preferredState: opts.state,
    cycle: state.actionCycle,
    ignoreBusy: opts.ignoreBusy === true,
  });
  if (!decided.ok) return decided;

  const action = decided.action;
  const next = decided.state;
  state.actionCycle += 1;
  if (typeof opts.dir === "number") state.walkDir = opts.dir >= 0 ? 1 : -1;
  if (opts.freeze !== undefined || opts.holdMs) {
    state.NAV.frozen = opts.freeze !== false;
    state.NAV.forced = !state.NAV.frozen;
    markApproachInterrupted();
    state.ROAM.target = null;
    state.ROAM.pauseUntil = performance.now() + 8000;
    state.MOT.v = 0; state.MOT.ve = 0; state.MOT.peak = 0; state.MOT.turnUntil = 0; state.MOT.turnTo = 0;
    state.BEH.chain.length = 0;
  }
  setState(next, { silent: true });
  state.playingActionId = action.id;
  state.actionLastAt[action.id] = performance.now();
  if (typeof opts.holdMs === "number" && opts.holdMs > 0) {
    // 旧动作的解冻定时器不能解掉新动作的冻结：只认自己那一次。
    const token = ++state.actionFreezeToken;
    setTimeout(() => {
      if (state.actionFreezeToken === token) state.NAV.frozen = false;
    }, Math.min(5000, opts.holdMs));
  }

  // 循环动作（主要是 DLC）看完一轮回 idle；token 保证后续动作不让旧定时器乱收。
  const autoReturn = actionAutoReturn({
    action, state: next, animations: state.config && state.config.animations, holdMs: opts.holdMs,
  });
  if (autoReturn) {
    const endToken = ++state.actionEndToken;
    setTimeout(() => {
      if (state.actionEndToken !== endToken) return;
      if (state.playingActionId !== action.id) return;
      if (!action.states.includes(state.state)) return;
      endActive("completed", "auto-return");
      setState(autoReturn.next, { silent: true });
    }, autoReturn.delayMs);
  }

  const cfg = state.config || {};
  const defaultLang = Array.isArray(cfg.languages) ? cfg.languages[0] : null;
  const lines = actionLinesFor(action, next, state.lines, cfg.language, defaultLang);
  // silent 只给「调用方自己会发这句」的入口用（点击轮播保留 persona 回退），
  // 避免 playAction 与调用方各说一遍。
  const line = opts.silent ? "" : (opts.bubble || (lines.length ? pick(lines) : ""));
  if (line && !state.quiet) {
    const old = state.bubbleTone;
    if (opts.tone) state.bubbleTone = opts.tone;
    speak(line, {
      priority: "interaction",
      instant: opts.instant === true,
      force: opts.force === true,
      // 剧情/预览给了 holdMs：台词跟着这一步同寿，别在动作还在播时提前消失。
      ...(typeof opts.holdMs === "number" && opts.holdMs > 0
        ? { holdMs: Math.max(1600, Math.min(8000, opts.holdMs - 120)) }
        : {}),
    });
    if (opts.tone) state.bubbleTone = old;
  }
  return { ok: true, action, state: next };
}
