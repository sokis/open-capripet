// runtime/agent-state.js — 把 AI 会话/工具事件映射到包的可选语义状态。
//
// 语义态（working/waiting/review/failed）是包的可选动画；只有严格定义了该动画才生效，
// 不走 stateFallbacks。这样老包（capricorn 等）不会因为自动接线突然开始演 interact。
// 状态来源：
//   - 对话节拍 chatBeat：sent/thinking → working，open → waiting，closed → idle
//   - AI 工具事件：tool_execution_start → working；end 成功 → review；error → failed（保持 1.8s）
//   - 会话错误/超时：failed

import { state } from "./state.js";
import { setState } from "./machine.js";
import { FAILED_HOLD_MS, SEMANTIC_STATES, WAITING_HOLD_MS, desiredSemanticForBeat, shouldKeepFailedHold } from "../../../dist/vendor/renderer/pet-policy.js";

const SEMANTIC = new Set(SEMANTIC_STATES);

export function semanticAvailable(name) {
  return !!(name && state.config && state.config.animations && state.config.animations[name]);
}

export function hasAnySemantic() {
  return SEMANTIC_STATES.some((name) => semanticAvailable(name));
}

function agent() {
  if (!state.AGENT) state.AGENT = { state: null, until: 0, timer: 0 };
  return state.AGENT;
}

function clearTimer() {
  const a = agent();
  if (a.timer) {
    clearTimeout(a.timer);
    a.timer = 0;
  }
}

function busyWithUser() {
  return !!(state.P.dragging || state.P.bouncing
    || state.state === "drag" || state.state === "drop"
    || state.playingActionId
    || (state.RING && state.RING.open));
}

function canApply(name) {
  if (!semanticAvailable(name)) return false;
  if (busyWithUser()) return false;
  return state.state === "idle" || state.state === name || SEMANTIC.has(state.state);
}

function setSemanticState(name) {
  const a = agent();
  if (state.state === name) return;
  if (SEMANTIC.has(state.state)) {
    state.BEH.seam = null;
    state.BEH.chain.length = 0;
  }
  setState(name, { silent: true });
}

/** 设置一个语义态；failed 带最短保持。返回是否真正应用。 */
export function applySemantic(name, opts = {}) {
  const a = agent();
  if (!hasAnySemantic() || !semanticAvailable(name)) return false;
  const now = performance.now();
  if (a.state === "failed" && shouldKeepFailedHold(name, a.until, now)) return false;
  if (!canApply(name)) return false;
  clearTimer();
  a.state = name;
  if (name === "failed" || name === "waiting") {
    const fallbackHold = name === "failed" ? FAILED_HOLD_MS : WAITING_HOLD_MS;
    const hold = Number(opts.holdMs) > 0 ? Number(opts.holdMs) : fallbackHold;
    a.until = now + hold;
    a.timer = setTimeout(() => {
      a.timer = 0;
      a.until = 0;
      if (a.state !== name) return;
      a.state = null;
      if (name === "failed") {
        syncSemanticWithChat();
        return;
      }
      // waiting 到点让位 idle/漫游；不能再 sync，否则 open 会立刻重新套上 waiting。
      if (SEMANTIC.has(state.state) && !busyWithUser()) setState("idle", { silent: true });
    }, hold);
  } else {
    a.until = 0;
  }
  setSemanticState(name);
  return true;
}

/** 清掉语义态；若当前正在播语义动画，回 idle（拖拽/动作/开环时让它们自己收尾）。 */
export function clearSemantic() {
  const a = agent();
  clearTimer();
  const wasSemantic = SEMANTIC.has(state.state) || !!a.state;
  a.state = null;
  a.until = 0;
  if (wasSemantic && !busyWithUser() && SEMANTIC.has(state.state)) setState("idle", { silent: true });
}

/** 按当前 chatBeat 重新对齐语义态；failed 保持期内不打扰。 */
export function syncSemanticWithChat() {
  if (!hasAnySemantic()) return;
  const a = agent();
  const now = performance.now();
  if (a.state === "failed" && a.until > now) return;
  const desired = desiredSemanticForBeat(state.chatBeat, semanticAvailable);
  if (desired) {
    applySemantic(desired);
    return;
  }
  if (a.state || SEMANTIC.has(state.state)) clearSemantic();
}

/** 主进程 AI 事件入口（pet:cmd type=agentState）。 */
export function applyAgentEvent(event) {
  if (!event || typeof event !== "object") return;
  const name = event.state;
  if (!SEMANTIC.has(name)) return;
  if (!hasAnySemantic()) return;
  if (name === "working" || name === "review" || name === "failed") {
    applySemantic(name, { holdMs: event.holdMs });
  } else if (name === "waiting") {
    // 等待审批时保持住；holdMs 由宿主按审批超时给，超时/确认后的事件会覆盖它。
    applySemantic(name, { holdMs: event.holdMs });
  }
}
