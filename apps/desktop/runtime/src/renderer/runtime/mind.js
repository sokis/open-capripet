// runtime/mind.js — Mind 的只读投影 + 唯一反馈写入口。
//
// 状态所有权：
//   mood/energy  宿主（本文件只读 state.MOOD 镜像，不写）
//   patience/boredom  渲染器（本文件唯一写入口，写 state.DRIVES）
//   boundaries   渲染器（quiet/chat 五拍/ring/drag/overstim/withdrawn）
// Context（scene/weather/chatPhase）不属于 Mind，见 intent-model.contextNow。

import { state } from "./state.js";
import { applyFeedback } from "../../../dist/vendor/renderer/pet-intent-model.js";

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// 减少动态时不允许自主动作带位移/腾空；显式入口仍可播。
const MOTION_STATES = new Set(["cheer", "rise", "land", "hop", "spin", "dash"]);

export function mindNow(now = performance.now()) {
  const valence = Number(state.MOOD && state.MOOD.cur && state.MOOD.cur.v) || 0;
  const arousal = Number(state.MOOD && state.MOOD.cur && state.MOOD.cur.a) || 0;
  const drivesCfg = state.config && state.config.behaviors && state.config.behaviors.drives;
  const withdrawAt = Number(drivesCfg && drivesCfg.patience && drivesCfg.patience.withdrawAt) || 0.4;
  // 临时免打扰（Attention）：宿主 brief 里的 epoch 截止时间；压住自主生活，不影响用户显式操作。
  const attention = state.assistantBrief && state.assistantBrief.attention;
  const attentionQuiet = Number(attention && attention.quietUntil) > 0
    && Date.now() < Number(attention.quietUntil);
  return {
    mood: { valence, arousal },
    energy: clamp01(0.5 + valence * 0.5),
    patience: clamp01(Number(state.DRIVES.patience) || 0),
    boredom: clamp01(Number(state.DRIVES.boredom) || 0),
    boundaries: {
      quiet: !!state.quiet,
      attentionQuiet,
      chat: !!state.chatBeat,
      chatPhase: state.chatBeat || "idle",
      reducedMotion: !!state.reducedMotion,
      ring: !!(state.RING && state.RING.open),
      dragging: !!state.P.dragging,
      overstim: now < (Number(state.DRIVES.annoyedUntil) || 0),
      withdrawn: (Number(state.DRIVES.patience) || 0) < withdrawAt,
    },
    seq: Number(state.MIND.seq) || 0,
  };
}

export function bumpMindSeq() {
  state.MIND.seq = (Number(state.MIND.seq) || 0) + 1;
}

/** 自主生活/非用户入口的统一否决；返回原因字符串或 null。 */
export function vetoReason(intent, mind, action) {
  if (!intent) return "bad-intent";
  const src = intent.source || "self";
  const b = mind.boundaries;
  // 用户显式操作永远保留；安静/聊天/星环/减少动态只压自主生活与旁路。
  if (src === "self") {
    if (b.quiet) return "quiet";
    if (b.attentionQuiet) return "attention-quiet";
    if (b.chat) return "chat";
    if (b.ring) return "ring";
    if (b.dragging) return "dragging";
    if (b.overstim) return "overstim";
    if (b.withdrawn) return "withdrawn";
  }
  if (b.reducedMotion && src !== "user" && action) {
    const states = Array.isArray(action.states) ? action.states : [];
    if (states.some((s) => MOTION_STATES.has(s))) return "reduced-motion";
  }
  return null;
}

/**
 * 应用动作反馈：只写驱力；mood 由 ActionResult 交给宿主（renderer 不写宿主情绪）。
 * 非 acted/completed 不应用反馈（refused/interrupted/cancelled 不改 Mind）。
 */
export function applyFeedbackToState(feedback, status = "acted", now = performance.now()) {
  const next = applyFeedback(mindNow(now), feedback, status);
  state.DRIVES.patience = next.patience;
  state.DRIVES.boredom = next.boredom;
  bumpMindSeq();
  return next;
}

/** 门禁/面板只读探针。 */
export function mindSnapshot(now = performance.now()) {
  return mindNow(now);
}
