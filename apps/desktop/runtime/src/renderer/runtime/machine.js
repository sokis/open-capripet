// runtime/machine.js — 状态机：切状态与打断优先级。

import { state } from "./state.js";
import { canPlayOver, findAction, isActionActive } from "../../../dist/vendor/renderer/pet-action-catalog.js";
import { pick, speak } from "./bubble.js";
import { sayIdle } from "./drives.js";
import { snapView } from "./view.js";
import { interruptActive } from "./action-lifecycle.js";

// ---------- 状态机 ----------
/** 缺失的可选语义状态按宿主算好的 stateFallbacks 落到已有姿态。 */
function resolveState(next) {
  if (state.config.animations[next]) return next;
  const fallback = state.config.stateFallbacks && state.config.stateFallbacks[next];
  return fallback && state.config.animations[fallback] ? fallback : next;
}

export function setState(next, opts = {}) {
  next = resolveState(next);
  const spec = state.config.animations[next];
  if (!spec) return;
  // 同状态重入也要重置相位，否则非循环动作播完会被反复 setState 卡死
  if (state.state === next) {
    state.stateStart = performance.now();
    state.GAIT.phase = 0; state.GAIT.at = state.stateStart; state.GAIT.durTime = 0;
    return;
  }
  const now = performance.now();
  // 切换前留住上一状态的当前帧：FRAG 用它做 190ms 交叉淡化，
  // 而不是「旧帧瞬间消失、新帧瞬间出现」的硬切。
  if (state.SWIM.lastTex) { state.SWIM.prevTex = state.SWIM.lastTex; state.SWIM.xfadeAt = now; }
  // switchAt 驱动 uEnter 的 100ms 弹性收势；2D 降级路径保持直接切帧。
  state.switchAt = now;
  state.state = next;
  state.stateStart = now;
  if (state.playingActionId) {
    const playing = findAction(state.config.actions || [], state.playingActionId);
    if (!playing || !playing.states.includes(next)) {
      // 离开动作状态 = 被打断（用户主动打断在拖拽/关环入口已提前记 cancelled）。
      interruptActive("state-change");
      state.playingActionId = null;
    }
  }
  // 相位必须跟状态一起重置：各状态帧数不同，沿用旧相位就会从动作中段开播
  state.GAIT.phase = 0; state.GAIT.at = now; state.GAIT.durTime = 0;
  // 冲刺包络只在 dash 期间有效，离开就关，避免下次沿用旧进度
  if (next !== "dash") state.DASH.on = false;
  // 站定 / 入睡时速度清零，下次起步重新走加速曲线；没做完的掉头也一起作废
  if (next === "idle" || next === "sleep") { state.MOT.v = 0; state.MOT.ve = 0; state.MOT.turnUntil = 0; state.MOT.turnTo = 0; }
  if (next === "walk" || next === "dash") { state.P.vx = 0; state.P.vy = 0; }
  // 起步先摆对朝向：不然第一帧还是上一段路的视角，会看到一次「忽然转身」
  if (next === "walk" || next === "dash") snapView(now);
  state.bubbleTone = state.TONE[next] || "calm";
  state.BEH.history.push(next);
  while (state.BEH.history.length > 48) state.BEH.history.shift();
  window.petAPI.reportState(next);
  if (next === "walk") { state.walkTotal = state.walkRemain = 2200 + Math.random() * 2600; }
  if (next === "idle") { state.sleepSince = now; }
  if (next === "sleep") {
    state.sleepEnteredAt = now;
  }
  emitStateLine(next, opts, now);
}

function emitStateLine(next, opts, now) {
  // silent 优先：动作链抽到「不说」时，即使带 speakKind 也不进准入。
  // 排除 sleep 是刻意的旧语义：睡眠台词仍要开口（fallback「星图进入低功耗」），别误删。
  if (opts.silent && next !== "sleep") return;
  const lines = state.lines && state.lines[next];
  const fallback = next === "sleep" ? "呼，星图进入低功耗" : null;
  if (typeof opts.speakKind === "string") {
    // 自主调用点：过开口导演；未获准就不说。
    sayIdle(opts.speakKind, () => (lines && lines.length ? pick(lines) : fallback), now);
    return;
  }
  const text = lines && lines.length ? pick(lines) : fallback;
  if (text) speak(text, { priority: "idle" });
}

// 打断规则唯一真源在 action-catalog.canPlayOver；这里只负责补当前动作上下文。
export function canInterrupt(cur, next, nextAction = null) {
  next = resolveState(next);
  const actions = Array.isArray(state.config.actions) ? state.config.actions : [];
  const currentAction = isActionActive(findAction(actions, state.playingActionId), cur)
    ? findAction(actions, state.playingActionId)
    : null;
  return canPlayOver({
    currentState: cur, currentAction, nextState: next, nextAction,
    animations: state.config.animations,
  });
}
