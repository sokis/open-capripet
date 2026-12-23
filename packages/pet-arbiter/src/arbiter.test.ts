import { describe, it, expect } from "vitest";
import {
  HOUR_MS,
  DEFAULT_MAX_PER_HOUR,
  admit,
  noteAction,
  rankOf,
  shouldReplace,
} from "./arbiter.js";

const T = 1000000;
const base = { explicit: false, tick: 7, last: null, hourLog: [], now: T, maxPerHour: 3 };

describe("arbiter.admit", () => {
  it("allows the first action of a tick", () => {
    expect(admit(base).ok).toBe(true);
  });

  it("refuses a second non-explicit action in the same tick", () => {
    const r = admit({ ...base, last: { tick: 7 } });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("tick-arbitration");
  });

  it("a new tick clears the slot", () => {
    expect(admit({ ...base, last: { tick: 6 } }).ok).toBe(true);
  });

  it("explicit intents ignore both tick and hourly limits", () => {
    expect(admit({ ...base, explicit: true, last: { tick: 7 } }).ok).toBe(true);
    const full = [T - 10, T - 20, T - 30];
    expect(admit({ ...base, hourLog: full }).ok).toBe(false);
    expect(admit({ ...base, explicit: true, hourLog: full }).ok).toBe(true);
  });

  it("enforces the hourly cap and drops stale entries", () => {
    const full = [T - 10, T - 20, T - 30];
    const denied = admit({ ...base, hourLog: full });
    expect(denied.ok).toBe(false);
    expect(denied.reason).toBe("hourly-cap");
    const stale = [T - 10, T - 20, T - HOUR_MS - 1];
    const ok = admit({ ...base, hourLog: stale });
    expect(ok.ok).toBe(true);
    expect(ok.hourLog.length).toBe(2);
  });

  it("falls back to the default cap when the override is nonsense", () => {
    const over = Array.from({ length: DEFAULT_MAX_PER_HOUR + 9 }, (_, i) => T - i * 100);
    const under = over.slice(0, DEFAULT_MAX_PER_HOUR - 1);
    expect(admit({ ...base, hourLog: over, maxPerHour: NaN }).ok).toBe(false);
    expect(admit({ ...base, hourLog: over, maxPerHour: 0 }).ok).toBe(false);
    expect(admit({ ...base, hourLog: under, maxPerHour: undefined }).ok).toBe(true);
  });
});

describe("arbiter.noteAction", () => {
  it("only records real actions and keeps the window clean", () => {
    expect(noteAction([T - 10], T)).toEqual([T - 10, T]);
    expect(noteAction([T - HOUR_MS - 1], T)).toEqual([T]);
  });
});

describe("arbiter 来源优先级（排队时用）", () => {
  it("reply/task 最高，self 最低", () => {
    expect(rankOf({ source: "assistant", kind: "reply" }))
      .toBeGreaterThan(rankOf({ source: "assistant", kind: "nudge" }));
    expect(rankOf({ source: "assistant", kind: "nudge" }))
      .toBeGreaterThan(rankOf({ source: "weather", kind: "react_weather" }));
    expect(rankOf({ source: "weather", kind: "react_weather" }))
      .toBeGreaterThan(rankOf({ source: "self", kind: "play" }));
  });

  it("同分保留先到的（稳定），高分才顶掉", () => {
    expect(shouldReplace(null, { source: "self" })).toBe(true);
    expect(shouldReplace({ source: "self" }, { source: "self" })).toBe(false);
    expect(shouldReplace({ source: "self" }, { source: "assistant" })).toBe(true);
    expect(shouldReplace({ source: "assistant" }, { source: "self" })).toBe(false);
  });
});
