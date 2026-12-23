import { describe, it, expect } from "vitest";
import {
  SEMANTIC_STATES, FAILED_HOLD_MS, WAITING_HOLD_MS,
  desiredSemanticForBeat, shouldKeepFailedHold,
  microAllowed, SAY_PRIORITY, admitSpeak,
} from "./pet-policy.js";

describe("semantic-policy：语义态", () => {
  it("对话节拍映射到语义态，但只在动画可用时", () => {
    const avail = (n: string) => n === "working";
    expect(desiredSemanticForBeat("listening", avail)).toBe("working");
    expect(desiredSemanticForBeat("open", avail)).toBeNull();
    expect(desiredSemanticForBeat("closed", avail)).toBeNull();
    expect(desiredSemanticForBeat("sent", () => true)).toBe("working");
    expect(desiredSemanticForBeat("open", () => true)).toBe("waiting");
  });
  it("failed 保持期内不被覆盖", () => {
    expect(FAILED_HOLD_MS).toBe(1800);
    expect(WAITING_HOLD_MS).toBe(4000);
    expect(shouldKeepFailedHold("working", 5000, 3000)).toBe(true);
    expect(shouldKeepFailedHold("working", 2000, 3000)).toBe(false);
    expect(shouldKeepFailedHold("failed", 5000, 3000)).toBe(false);
    expect(SEMANTIC_STATES).toContain("review");
  });
});

describe("micro-policy：微表情允许范围", () => {
  it("只在站定 idle 且无干扰时允许", () => {
    expect(microAllowed({ state: "idle" })).toBe(true);
    expect(microAllowed({ state: "walk" })).toBe(false);
    expect(microAllowed({ state: "idle", playingActionId: "x" })).toBe(false);
    expect(microAllowed({ state: "idle", chatBeat: "listening" })).toBe(false);
    expect(microAllowed({ state: "idle", ringOpen: true })).toBe(false);
    expect(microAllowed({ state: "idle", ringClosedAgoMs: 500 })).toBe(false);
    expect(microAllowed({ state: "idle", ringClosedAgoMs: 1300 })).toBe(true);
    expect(microAllowed(null)).toBe(false);
  });
});

describe("say-policy：说话准入", () => {
  it("对话中按优先级决定能否出口", () => {
    expect(SAY_PRIORITY.reply!).toBeGreaterThan(SAY_PRIORITY.idle!);
    expect(admitSpeak({ priority: "task", chatBeat: "listening" })).toMatchObject({ ok: false, queue: true });
    expect(admitSpeak({ priority: "reply", chatBeat: "listening" }).ok).toBe(true);
    expect(admitSpeak({ priority: "idle", chatBeat: "open" }).ok).toBe(false);
    expect(admitSpeak({ priority: "task", chatBeat: "listening", duringChat: true }).ok).toBe(true);
  });
  it("未到期的更高优先气泡挡住低优先", () => {
    expect(admitSpeak({ priority: "idle", now: 100, sayUntil: 200, sayPriority: 20 }).ok).toBe(false);
    expect(admitSpeak({ priority: "reply", now: 100, sayUntil: 200, sayPriority: 20 }).ok).toBe(true);
  });
});
