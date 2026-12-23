// runtime/drives.js — 驱力状态薄包装：读写 state.DRIVES、准入与快照。
// 纯函数在 drive-model.js；这里只做 store 适配与实际 speak。
import { state } from "./state.js";
import { speak } from "./bubble.js";
import * as model from "./drive-model.js";

const KIND_DEFAULT = "solitude";

export function driveParams() {
  const d = state.config && state.config.behaviors && state.config.behaviors.drives;
  return d && d.patience && d.overstim && d.boredom ? d : null;
}

export function stepDrives(now, dt) {
  const p = driveParams();
  if (!p) return;
  state.DRIVES = model.stepDrives(p, state.DRIVES, now, dt, { chatBeat: state.chatBeat });
}

export function noteInteraction(now, key = "click") {
  state.DRIVES.interactions += 1;
  const p = driveParams();
  if (!p) { state.DRIVES.lastInteractAt = now; return 0; }
  state.DRIVES = model.applyInteraction(p, state.DRIVES, key, now);
  return state.DRIVES.lastCost;
}

export function noteOverstimHit(now) {
  const p = driveParams();
  if (!p) return false;
  const result = model.noteHit(p, state.DRIVES, now);
  state.DRIVES = result.drives;
  return result.refused;
}

export function recordPresence(now) {
  const p = driveParams();
  const drop = p ? p.boredom.dropOnInteract : 0.35;
  state.DRIVES.boredom *= (1 - drop);
  state.DRIVES.lastInteractAt = now;
}

export function postChatQuiet(now) {
  const p = driveParams();
  state.DRIVES.postChatUntil = now + (p ? p.boredom.postChatQuietMs : 8000);
}

export function admitAutonomousSpeak(now, kind = KIND_DEFAULT) {
  const p = driveParams();
  if (!p) return false;
  return model.admitAutonomousSpeak(p, state.DRIVES, now, {
    kind, chatBeat: state.chatBeat, quiet: state.quiet,
  });
}

export function stampChatter(now) {
  state.DRIVES = model.stampChatter(state.DRIVES, now);
}

/** 自主台词唯一出口：先准入、再取词、speak 成功才盖戳。 */
export function sayIdle(kind, lineFactory, now = performance.now()) {
  if (!admitAutonomousSpeak(now, kind)) return false;
  const text = lineFactory();
  if (!text || !speak(text, { priority: "idle" })) return false;
  stampChatter(now);
  return true;
}

export function boredomWants(now = performance.now()) {
  const p = driveParams();
  return p ? model.boredomWants(p, state.DRIVES, now) : { chatter: false, approach: false };
}

export function isWithdrawnNow() {
  const p = driveParams();
  return p ? model.isWithdrawn(p.patience, state.DRIVES.patience) : false;
}

export function shouldSuppressRush(now = performance.now()) {
  const p = driveParams();
  return p ? model.shouldSuppressRush(p, state.DRIVES, now) : false;
}

export function microFactor() {
  const p = driveParams();
  return p ? model.microIntervalFactor(state.DRIVES.boredom, p) : 1;
}

export function chainFactor() {
  const p = driveParams();
  return p ? model.chainIntervalFactor(state.DRIVES.boredom, p) : 1;
}

export function markApproachStart(now) {
  state.DRIVES.approachActive = true;
  state.DRIVES.lastApproachAt = now;
}

export function markApproachArrived(now) {
  state.DRIVES = model.arriveApproach(state.DRIVES, now);
}

export function markApproachInterrupted() {
  state.DRIVES = model.interruptApproach(state.DRIVES);
}

export function overstimSnapshot(now = performance.now()) {
  return { refused: state.DRIVES.refused, annoyed: now < state.DRIVES.annoyedUntil };
}

export function drivesSnapshot(now = performance.now()) {
  const p = driveParams();
  const eff = p ? model.effectiveOverstim(p, state.DRIVES.patience) : null;
  return {
    patience: Math.round(state.DRIVES.patience * 1000) / 1000,
    boredom: Math.round(state.DRIVES.boredom * 1000) / 1000,
    lastCost: Math.round(state.DRIVES.lastCost * 1000) / 1000,
    hitThreshold: eff ? eff.hitThreshold : 0,
    withdrawn: p ? model.isWithdrawn(p.patience, state.DRIVES.patience) : false,
    lastApproachAt: state.DRIVES.lastApproachAt,
    approachActive: state.DRIVES.approachActive,
    approachLegEndedAt: state.DRIVES.approachLegEndedAt,
    postChatUntil: state.DRIVES.postChatUntil,
    lastChatterAt: state.DRIVES.lastChatterAt,
    rushSuppressed: state.DRIVES.rushSuppressed,
    interactions: state.DRIVES.interactions,
  };
}
