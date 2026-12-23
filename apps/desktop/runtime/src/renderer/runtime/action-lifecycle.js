// runtime/action-lifecycle.js — 目录动作的终态：completed / interrupted / cancelled。
//
// 之前全仓只有 acted：用户看到动作被打断，系统却仍按「已发生」记账。
// 这里给每次 playAction 挂一个生命周期：
//   - 跑完一轮 → completed（姿态保留，但账本上这条 Intent 已终态）
//   - 自动收尾（loop 动作）→ completed（reason=auto-return）
//   - 被更高优先级 Intent/状态抢占 → interrupted
//   - 用户主动打断（拖拽/关环）→ cancelled
// 本地微反应（滚轮/长按/张望/探头）不产生 Intent，但同样要进账本：noteLocal 只记账。
import { state } from "./state.js";
import { actionResult } from "../../../dist/vendor/renderer/pet-intent-model.js";
import { reportTerminal } from "./action-report.js";

let active = null;   // { intent, action, token }
let seq = 0;

function cycleMs(stateId) {
  const spec = state.config && state.config.animations ? state.config.animations[stateId] : null;
  const frames = spec && Number(spec.frames) > 0 ? Number(spec.frames) : 24;
  const fps = spec && Number(spec.fps) > 0 ? Number(spec.fps) : 12;
  return Math.max(400, Math.min(10000, Math.round(frames / fps * 1000)));
}

/** playAction 成功后登记这条 Intent；一轮片长后自动 completed。 */
export function trackAction(intent, action, stateId) {
  if (!intent || !action) return;
  if (active) endActive("cancelled", "replaced");   // 同一时刻只跟踪一条，旧的不静默丢
  const token = ++seq;
  active = { intent, action, token };
  setTimeout(() => {
    if (!active || active.token !== token) return;
    if (state.playingActionId !== action.id) return;
    // 播完一轮：姿态保留（rise/crouch 这类站定动作本来就不回 idle），但账本收口。
    state.playingActionId = null;
    endActive("completed", "elapsed");
  }, cycleMs(stateId));
}

export function endActive(status, reason) {
  if (!active) return null;
  const { intent, action } = active;
  active = null;
  return reportTerminal(actionResult(intent, action, status, performance.now(), reason));
}

export function interruptActive(reason = "state-change") { return endActive("interrupted", reason); }
export function cancelActive(reason = "user") { return endActive("cancelled", reason); }
export function activeActionId() { return active ? active.action.id : null; }

/** 本地微反应：进账本、不进 Mind（effect 为空），也不算一次 Intent 提交。 */
export function noteLocal(kind, actionId = null) {
  const now = performance.now();
  return reportTerminal({
    intentId: `local-${kind}-${(++seq).toString(36)}-${now.toString(36)}`,
    source: "local",
    kind: "micro",
    actionId: actionId || null,
    status: "acted",
    scope: "local",
    explicit: true,
    chain: false,
    at: now,
  });
}
