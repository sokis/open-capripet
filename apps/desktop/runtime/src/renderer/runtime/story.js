// runtime/story.js — 剧情节拍器（渲染器侧）。
//
// 为什么节拍器在这儿而不是面板里：只有渲染器知道「现在能不能演」——在拖它、
// 在跟它聊天、开着星环、开了安静模式、它睡着了。打断在本地判定，进度回报宿主落盘；
// 面板只做控制面与阅读器。
import { state } from "./state.js";
import { act } from "./intent.js";
import { speak } from "./bubble.js";

const LINE_MS_PER_CHAR = 90;
const LINE_MIN_MS = 1200;
const LINE_MAX_MS = 4000;
const DEFAULT_WAIT_MS = 900;

const lineMs = (text) => Math.max(LINE_MIN_MS,
  Math.min(LINE_MAX_MS, Array.from(String(text || "")).length * LINE_MS_PER_CHAR));

/** 与宿主 storyWhenOk 同一套语义：整条剧情要求全部命中；单拍 when 不命中则跳过。 */
export function storyWhenOk(when, now) {
  if (!when) return true;
  const brief = state.assistantBrief || {};
  const scene = brief.scene || "home";
  const weather = brief.weather
    ? (brief.weather.snow ? "snow" : brief.weather.storm ? "storm" : brief.weather.rain ? "rain" : "clear")
    : "clear";
  const phase = state.chatBeat || "idle";
  const d = new Date(now || Date.now());
  const hour = d.getHours();
  const band = hour < 6 ? "night" : hour < 12 ? "morning" : hour < 18 ? "day" : hour < 23 ? "evening" : "night";
  if (when.scene && !when.scene.includes(scene)) return false;
  if (when.weather && !when.weather.includes(weather)) return false;
  if (when.chatPhase && !when.chatPhase.includes(phase)) return false;
  if (when.timeRange && !when.timeRange.includes(band)) return false;
  return true;
}

function report(status) {
  const s = state.STORY;
  if (!s || !window.petAPI || typeof window.petAPI.storyProgress !== "function") return;
  try {
    window.petAPI.storyProgress({
      key: s.key,
      beat: s.index,
      status,
      seen: s.seen,
      plays: s.plays,
      total: s.beats.length,
    });
  } catch { /* 进度回报失败不能中断演出 */ }
}

function showLine(now) {
  const s = state.STORY;
  const beat = s.beats[s.index];
  const line = beat && beat.lines[s.line];
  if (!line) return;
  s.lineAt = now;
  if (state.quiet) return;
  // 旁白用不同语气；头顶永远单行（128pt 约束），完整台词在面板。
  speak(line.text, { priority: "interaction", instant: true, force: true, tone: line.who === "narration" ? "calm" : "curious" });
}

function beginBeat(now) {
  const s = state.STORY;
  let beat = s.beats[s.index];
  // 条件不满足或已看过的拍直接跳过（跳过不是中止）。
  while (beat && ((beat.when && !storyWhenOk(beat.when, now)) || (beat.skipIfSeen && s.seen[beat.id]))) {
    s.index += 1;
    beat = s.beats[s.index];
  }
  if (!beat) return finish(now);
  s.seen[beat.id] = true;
  s.line = 0;
  if (beat.action) {
    // 走唯一动作入口 act()（playAction 只允许 intent.js 调用）：
    // explicit=true 越过 autonomous/when，silent=true 让台词由本模块逐行说。
    act({
      source: "story", kind: "play", actionHint: beat.action,
      state: beat.state, holdMs: beat.holdMs,
      explicit: true, ignoreBusy: true, instant: true, force: true, silent: true,
    });
  }
  showLine(now);
  const lines = beat.lines.reduce((sum, l) => sum + lineMs(l.text), 0);
  const actionMs = beat.action ? Math.max(0, Number(beat.holdMs) || 0) : 0;
  const wait = Number.isFinite(beat.waitMs) ? beat.waitMs : (beat.action ? DEFAULT_WAIT_MS : 600);
  s.waitUntil = now + Math.max(lines, actionMs) + wait;
  report("playing");
  return true;
}

function finish(now) {
  const s = state.STORY;
  const end = s && s.end && s.end.lines;
  s.phase = "done";
  if (end && end.length && !state.quiet) {
    const text = end.map((l) => l.text).join(" ");
    speak(text, { priority: "interaction", instant: true, force: true });
  }
  report("done");
  state.STORY = null;
  state.NAV.frozen = false;
  state.NAV.forced = false;
  return false;
}

/** 开始/续播：宿主下发快照（含 beats），from 为断点拍。 */
export function storyStart(story, from = 0) {
  if (!story || !Array.isArray(story.beats) || !story.beats.length) return { ok: false, reason: "bad-story" };
  const prev = state.STORY || {};
  const index = Math.max(0, Math.min(story.beats.length - 1, Number(from) | 0));
  state.STORY = {
    key: String(story.key || prev.key || "story"),
    title: story.title || "",
    beats: story.beats,
    end: story.end || null,
    index,
    line: 0,
    seen: { ...(prev.seen || {}) },
    plays: (Number(prev.plays) || 0) + 1,
    phase: "playing",
    waitUntil: 0,
    lineAt: 0,
    startedAt: performance.now(),
  };
  beginBeat(performance.now());
  return { ok: true, key: state.STORY ? state.STORY.key : story.key, from: index };
}

export function storyStop(reason = "user") {
  const s = state.STORY;
  if (!s) return { ok: false, reason: "not-playing" };
  report(reason === "done" ? "done" : "paused");
  s.phase = "paused";
  state.STORY = null;
  return { ok: true };
}

/** 打断源：拖拽/点击、对话回合、星环、安静模式、入睡。整拍播完再停（半句被掐断更难看）。 */
function interruptReason() {
  if (state.pressing || state.P.dragging) return "user";
  if (state.chatBeat) return "chat";
  if (state.RING && state.RING.open) return "ring";
  if (state.quiet) return "quiet";
  if (state.state === "sleep") return "sleep";
  return null;
}

/** 主循环每帧调用：返回 true 表示剧情正在占用（本帧不做自主漫游）。 */
export function stepStory(now) {
  const s = state.STORY;
  if (!s || s.phase !== "playing") return false;
  const reason = interruptReason();
  if (reason) {
    report("paused");
    s.phase = "paused";
    s.pausedBy = reason;
    return false;
  }
  // 行内推进：一行说完停一下再出下一行（宠物头顶一次只有一行）。
  const beat = s.beats[s.index];
  if (beat && s.line + 1 < beat.lines.length && now - s.lineAt >= lineMs(beat.lines[s.line].text)) {
    s.line += 1;
    showLine(now);
    return true;
  }
  if (now < s.waitUntil) return true;
  s.index += 1;
  return now >= 0 ? beginBeat(now) : true;
}

export function storySnapshot() {
  const s = state.STORY;
  if (!s) return null;
  return {
    key: s.key, title: s.title, phase: s.phase, index: s.index, total: s.beats.length,
    line: s.line, pausedBy: s.pausedBy || null, plays: s.plays, seen: Object.keys(s.seen),
  };
}
