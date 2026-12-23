// body-report-model.js — renderer 身体感知上报的纯逻辑（不 import state/DOM，node 测试可直接 import）。
// 真实字段来源在 body-report.js：drivesSnapshot() / overstimSnapshot() / storySnapshot() / state.*。
// 白名单 + 夹紧 + ≤1KB；1Hz 定时 + 状态/动作/故事变化时立即（签名去重）。

export const BODY_REPORT_V = 1;
export const MAX_REPORT_BYTES = 1024;
const MAX_BOOT_ID = 64;
const MAX_STATE = 40;
const MAX_ACTION_ID = 48;
const MAX_ACTION_LABEL = 24;
const MAX_STORY_KEY = 80;
const MAX_STORY_TITLE = 40;
const STRIP_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const encoder = new TextEncoder();

function squash(value) {
  return String(value == null ? "" : value).replace(STRIP_RE, " ").replace(/\s+/g, " ").trim();
}

function clip(value, max) {
  const s = squash(value);
  if (s.length <= max) return s;
  return Array.from(s).slice(0, max).join("");
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const round3 = (n) => Math.round(n * 1000) / 1000;

/**
 * state + 真实快照函数结果 → pet:percept 白名单 payload。
 * 字段只有 §3.2 的 renderer 侧 digest：state / stateForMs / action / drives / warmth / story（+ v/bootId）。
 * @param {any} stateLike
 * @param {number} now performance.now()（与 state.stateStart 同一时钟）
 * @param {{ drives?: any, overstim?: any, story?: any }} snap
 */
export function buildBodyReport(stateLike, now, snap = {}) {
  const s = stateLike && typeof stateLike === "object" ? stateLike : {};
  const drives = snap.drives && typeof snap.drives === "object" ? snap.drives : {};
  const over = snap.overstim && typeof snap.overstim === "object" ? snap.overstim : {};
  const story = snap.story && typeof snap.story === "object" ? snap.story : null;

  let action = null;
  if (s.playingActionId) {
    const id = clip(s.playingActionId, MAX_ACTION_ID);
    if (id) {
      const list = s.config && Array.isArray(s.config.actions) ? s.config.actions : [];
      const found = list.find((a) => a && a.id === s.playingActionId) || null;
      action = { id, label: clip((found && found.label) || id, MAX_ACTION_LABEL) || id };
    }
  }

  const start = Number(s.stateStart);
  const t = Number(now);
  const stateForMs = Number.isFinite(start) && start > 0 && Number.isFinite(t)
    ? Math.round(clamp(t - start, 0, 7 * 24 * 3600 * 1000, 0)) : null;

  let storyOut = null;
  if (story) {
    const key = clip(story.key, MAX_STORY_KEY);
    if (key) {
      storyOut = {
        key,
        title: clip(story.title, MAX_STORY_TITLE),
        phase: ["playing", "paused", "done"].includes(story.phase) ? story.phase : "playing",
        index: Math.round(clamp(story.index, 0, 999, 0)),
        total: Math.round(clamp(story.total, 0, 999, 0)),
      };
    }
  }

  const report = {
    v: BODY_REPORT_V,
    bootId: clip(s.RENDERER_BOOT_ID, MAX_BOOT_ID) || "unknown",
    state: clip(s.state || "idle", MAX_STATE) || "idle",
    stateForMs,
    action,
    drives: {
      boredom: round3(clamp(drives.boredom, 0, 1, 0)),
      patience: round3(clamp(drives.patience, 0, 1, 0)),
      withdrawn: drives.withdrawn === true,
      annoyed: over.annoyed === true,
      refused: Math.round(clamp(over.refused, 0, 9999, 0)),
    },
    warmth: round3(clamp(s.MEMORY && s.MEMORY.warmth, 0, 1, 0)),
    story: storyOut,
  };
  return fitReport(report);
}

/** 极端长 label 下仍保证 ≤1KB：先丢故事标题，再丢动作 label / 故事，最后丢动作。 */
export function fitReport(report) {
  if (reportBytes(report) <= MAX_REPORT_BYTES) return report;
  const next = { ...report };
  if (next.story) next.story = { ...next.story, title: "" };
  if (reportBytes(next) <= MAX_REPORT_BYTES) return next;
  if (next.action) next.action = { id: clip(next.action.id, 24), label: "" };
  if (reportBytes(next) <= MAX_REPORT_BYTES) return next;
  next.story = null;
  if (reportBytes(next) <= MAX_REPORT_BYTES) return next;
  next.action = next.action ? { id: clip(next.action.id, 16), label: "" } : null;
  if (reportBytes(next) <= MAX_REPORT_BYTES) return next;
  next.state = clip(next.state, 16);
  next.bootId = clip(next.bootId, 32);
  return next;
}

export function reportBytes(report) {
  return encoder.encode(JSON.stringify(report)).length;
}

/** 去重签名：状态 / 动作 / 故事（key+phase+index）+ 离散驱力位；stateForMs/warmth 不参与（否则每帧都变）。 */
export function perceptSignature(report) {
  const a = report && report.action ? report.action.id : "-";
  const st = report && report.story ? `${report.story.key}:${report.story.phase}:${report.story.index}` : "-";
  const d = report && report.drives ? report.drives : {};
  return [report && report.state, a, st, d.withdrawn ? 1 : 0, d.annoyed ? 1 : 0, d.refused || 0].join("|");
}

/**
 * 上报节拍器：每 step 调 build(now)；签名不变就只在间隔到点（默认 1s）才 send；
 * 签名变了（状态/动作/故事/离散驱力）立即 send。send 抛错不更新签名，下帧可重试。
 */
export function createBodyReporter(opts = {}) {
  const build = opts.build;
  const send = opts.send;
  const intervalMs = Number.isFinite(Number(opts.intervalMs)) ? Math.max(1, Number(opts.intervalMs)) : 1000;
  let lastAt = -Infinity;
  let lastSig = "";
  let lastReport = null;
  let sent = 0;
  let skipped = 0;

  function step(now) {
    if (typeof build !== "function" || typeof send !== "function") return false;
    let report;
    try { report = build(now); } catch { return false; }
    if (!report) return false;
    const at = Number.isFinite(Number(now)) ? Number(now) : 0;
    const sig = perceptSignature(report);
    const due = at - lastAt >= intervalMs;
    if (!due && sig === lastSig) { skipped += 1; return false; }
    try { send(report); } catch { return false; }
    lastAt = at;
    lastSig = sig;
    lastReport = report;
    sent += 1;
    return true;
  }

  return {
    step,
    reset() { lastAt = -Infinity; lastSig = ""; },
    stats: () => ({ sent, skipped }),
    lastSignature: () => lastSig,
    lastReport: () => lastReport,
  };
}
