// story.js — 剧情库、进度与播放控制（PackHost mixin）。
//
// 剧情来源两条：宠物包主线 `packs/<id>/story.json`，与已启用资料片自带的 story
// （pet-core 已校验并归一成 beats）。宿主只做三件事：合成剧情库、持久化进度、
// 把「开始/停止」经 pet:cmd 下发给渲染器；节拍器在渲染器。
"use strict";
const fs = require("fs");
const path = require("path");

const MAX_STORY_RECORDS = 64;
const MAX_PACK_STORY_BYTES = 64 * 1024;

function asLines(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l) => l && typeof l.text === "string" && l.text.trim())
    .slice(0, 4)
    .map((l) => ({ who: l.who === "narration" ? "narration" : "pet", text: String(l.text).slice(0, 80) }));
}

function asWhen(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const out = {};
  for (const key of ["scene", "weather", "chatPhase", "timeRange"]) {
    const list = raw[key];
    if (Array.isArray(list) && list.length) out[key] = list.filter((x) => typeof x === "string").slice(0, 8);
  }
  return Object.keys(out).length ? out : undefined;
}

/** 把任意版本的 story 文件归一成宿主/渲染器共用的 beat 列表（校验已在 spec 层做过，这里防御性收口）。 */
function normalizeBeat(raw, index) {
  if (!raw || typeof raw !== "object") return null;
  const lines = asLines(raw.lines);
  const action = typeof raw.action === "string" && raw.action ? raw.action : undefined;
  const stepLine = typeof raw.line === "string" && raw.line.trim() ? raw.line.trim().slice(0, 80) : "";
  if (!lines.length && stepLine) lines.push({ who: "pet", text: stepLine });
  if (!lines.length && !action) return null;
  const beat = { id: typeof raw.id === "string" && raw.id ? raw.id : `b${index + 1}`, lines };
  if (action) beat.action = action;
  if (typeof raw.state === "string" && raw.state) beat.state = raw.state;
  if (Number.isFinite(raw.holdMs)) beat.holdMs = Math.max(800, Math.min(12000, Math.round(raw.holdMs)));
  if (Number.isFinite(raw.waitMs)) beat.waitMs = Math.max(0, Math.min(4000, Math.round(raw.waitMs)));
  const when = asWhen(raw.when);
  if (when) beat.when = when;
  if (raw.skipIfSeen === true) beat.skipIfSeen = true;
  return beat;
}

function normalizeStoryFile(raw, fallbackId) {
  if (!raw || typeof raw !== "object") return null;
  const source = Array.isArray(raw.beats) ? raw.beats : (Array.isArray(raw.steps) ? raw.steps : null);
  if (!source) return null;
  const beats = source.map(normalizeBeat).filter(Boolean).slice(0, 64);
  if (!beats.length) return null;
  const story = { id: typeof raw.id === "string" && raw.id ? raw.id : fallbackId, beats };
  if (typeof raw.title === "string" && raw.title.trim()) story.title = raw.title.trim().slice(0, 40);
  if (typeof raw.intro === "string" && raw.intro.trim()) story.intro = raw.intro.trim().slice(0, 280);
  const when = asWhen(raw.when);
  if (when) story.when = when;
  const endLines = raw.end && asLines(raw.end.lines);
  if (endLines && endLines.length) story.end = { lines: endLines };
  return story;
}

module.exports = {
  /** 读宠物包主线剧情（`<packRoot>/story.json`，可选）。 */
  packStory() {
    const root = this.bundle && this.bundle.pack && this.bundle.pack.root;
    const packId = this.bundle && this.bundle.pack && this.bundle.pack.manifest.id;
    if (!root) return null;
    const file = path.join(root, "story.json");
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_PACK_STORY_BYTES) return null;
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const story = normalizeStoryFile(raw, "main");
      if (!story) return null;
      story.key = `pack:${packId}:${story.id}`;
      story.owner = { kind: "pack", packId, id: packId, name: "主线" };
      return story;
    } catch {
      return null; // 没有主线剧情是正常状态，不是错误
    }
  },

  /** 合成剧情库：包主线 + 已启用资料片支线；附带进度与「当前是否适合演」。 */
  storyLibrary(context) {
    const ctx = context || this.getContext();
    const packId = this.bundle && this.bundle.pack && this.bundle.pack.manifest.id;
    const list = [];
    const main = this.packStory();
    if (main) list.push(main);
    for (const ext of this.extensions || []) {
      if (!ext.story) continue;
      const story = normalizeStoryFile(ext.story, "story");
      if (!story) continue;
      story.key = `extension:${packId}/${ext.id}:${story.id}`;
      story.owner = { kind: "extension", packId, id: ext.id, name: ext.name || ext.id };
      list.push(story);
    }
    const progress = this.readStoryProgress();
    for (const story of list) {
      story.total = story.beats.length;
      story.progress = progress[story.key] || null;
      story.available = this.storyWhenOk(story.when, ctx);
    }
    return list;
  },

  storyEntry(key) {
    return this.storyLibrary().find((s) => s.key === key) || null;
  },

  /** 与渲染器同一套条件语义：给了 when 就要求全部命中（单拍 when 是「不满足则跳过」）。 */
  storyWhenOk(when, context) {
    if (!when) return true;
    const ctx = context || {};
    const scene = ctx.scene || "home";
    const weather = String((ctx.weather && ctx.weather.key) || ctx.weather || "clear");
    const phase = ctx.chatPhase || "idle";
    const hour = Number(ctx.hour);
    const band = !Number.isFinite(hour) ? null
      : hour < 6 ? "night" : hour < 12 ? "morning" : hour < 18 ? "day" : hour < 23 ? "evening" : "night";
    if (when.scene && !when.scene.includes(scene)) return false;
    if (when.weather && !when.weather.includes(weather)) return false;
    if (when.chatPhase && !when.chatPhase.includes(phase)) return false;
    if (when.timeRange && (!band || !when.timeRange.includes(band))) return false;
    return true;
  },

  storyProgressPath() {
    return this.storyProgressFile || null;
  },

  readStoryProgress() {
    const file = this.storyProgressPath();
    if (!file) return {};
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      return raw && typeof raw.stories === "object" && raw.stories ? raw.stories : {};
    } catch {
      return {};
    }
  },

  /** 写一条进度：裁剪键/值，超过 64 条淘汰最久没更新的。 */
  writeStoryProgress(key, patch) {
    const file = this.storyProgressPath();
    if (!file || typeof key !== "string" || !key || key.length > 120) return false;
    const stories = this.readStoryProgress();
    const prev = stories[key] || {};
    const next = { ...prev };
    if (Number.isFinite(patch.beat)) next.beat = Math.max(0, Math.min(63, Math.round(patch.beat)));
    if (typeof patch.status === "string" && ["idle", "paused", "done"].includes(patch.status)) next.status = patch.status;
    if (patch.seen && typeof patch.seen === "object") {
      next.seen = { ...(prev.seen || {}) };
      let n = 0;
      for (const id of Object.keys(patch.seen)) {
        if (typeof id !== "string" || !id || n >= 64) continue;
        if (patch.seen[id]) { next.seen[id] = true; n += 1; }
      }
    }
    if (Number.isFinite(patch.plays)) next.plays = Math.max(0, Math.min(9999, Math.round(patch.plays)));
    next.updatedAt = Date.now();
    stories[key] = next;
    const keys = Object.keys(stories);
    if (keys.length > MAX_STORY_RECORDS) {
      keys.sort((a, b) => (stories[a].updatedAt || 0) - (stories[b].updatedAt || 0));
      for (const old of keys.slice(0, keys.length - MAX_STORY_RECORDS)) delete stories[old];
    }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, stories }), "utf8");
      fs.renameSync(tmp, file);
      return true;
    } catch (e) {
      this.log(`[story] 进度落盘失败 ${e.message}`);
      return false;
    }
  },

  /** 开始/续播一条剧情：渲染器是节拍器，宿主只下发快照。 */
  storyStart(key) {
    const story = this.storyEntry(key);
    if (!story) return { ok: false, error: "bad-story" };
    if (!story.available) return { ok: false, error: "not-now" };
    const win = this.getWin && this.getWin();
    if (!win || win.isDestroyed()) return { ok: false, error: "no-window" };
    const from = story.progress && story.progress.status === "paused" ? (story.progress.beat || 0) : 0;
    win.webContents.send("pet:cmd", { type: "story", op: "start", story, from });
    this.log(`[story] start ${key} from=${from}/${story.total}`);
    return { ok: true, key, from, total: story.total };
  },

  storyStop(key) {
    const win = this.getWin && this.getWin();
    if (!win || win.isDestroyed()) return { ok: false, error: "no-window" };
    win.webContents.send("pet:cmd", { type: "story", op: "stop", key: key || null });
    return { ok: true };
  },

  /** 渲染器上报：宿主只落盘，不做策略（节拍器在渲染器）。 */
  storyReport(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    if (typeof p.key !== "string" || !p.key) return false;
    const ok = this.writeStoryProgress(p.key, {
      beat: p.beat,
      status: p.status,
      seen: p.seen,
      plays: p.plays,
    });
    if (ok && this.emitStoryState) this.emitStoryState(p);
    return ok;
  },
};
