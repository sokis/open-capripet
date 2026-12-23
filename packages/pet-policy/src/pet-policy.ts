// 桌宠行为策略纯函数（semantic-policy / micro-policy / say-policy 合并）。零依赖。
// 真源在本包，构建后 输出到桌面运行时 dist/vendor/renderer/。

// ============ semantic-policy.js ============
export const SEMANTIC_STATES = Object.freeze(["working", "waiting", "review", "failed"]);
export const FAILED_HOLD_MS = 1800;
export const WAITING_HOLD_MS = 4000;

export function desiredSemanticForBeat(
  beat: unknown,
  available: (name: string) => boolean,
): string | null {
  if (beat === "sent" || beat === "listening" || beat === "thinking") {
    return available("working") ? "working" : null;
  }
  if (beat === "open") {
    return available("waiting") ? "waiting" : null;
  }
  return null;
}

export function shouldKeepFailedHold(eventState: unknown, failedUntil: number, now: number): boolean {
  return eventState !== "failed" && failedUntil > now;
}

// ============ micro-policy.js ============
export function microAllowed(s: any): boolean {
  if (!s) return false;
  if (s.microOn === false) return false;
  if (s.reducedMotion) return false;
  if (s.playingActionId) return false;
  if (s.chatBeat) return false;
  if (s.dragging) return false;
  if (s.state !== "idle") return false;
  if (s.ringOpen) return false;
  if (Number.isFinite(s.ringClosedAgoMs) && s.ringClosedAgoMs < 1200) return false;
  return true;
}

// ============ say-policy.js ============
export const SAY_PRIORITY: Record<string, number> = { reply: 40, chat: 35, task: 30, interaction: 20, idle: 10 };

export interface SpeakInput {
  chatBeat?: unknown;
  priority?: string;
  duringChat?: boolean;
  now?: number;
  sayUntil?: number;
  sayPriority?: number;
}
export interface SpeakResult { ok: boolean; queue: boolean; rank: number }

export function admitSpeak({
  chatBeat, priority, duringChat, now, sayUntil, sayPriority,
}: SpeakInput): SpeakResult {
  const rank = SAY_PRIORITY[priority as string] ?? SAY_PRIORITY.idle!;
  if (!duringChat) {
    if (chatBeat === "listening" || chatBeat === "thinking") {
      if (priority === "task") return { ok: false, queue: true, rank };
      if (priority !== "reply" && priority !== "chat") return { ok: false, queue: false, rank };
    } else if (chatBeat && priority !== "reply" && priority !== "task") {
      return { ok: false, queue: false, rank };
    }
  }
  if ((now as number) < (sayUntil as number) && rank < (sayPriority as number)) return { ok: false, queue: false, rank };
  return { ok: true, queue: false, rank };
}
