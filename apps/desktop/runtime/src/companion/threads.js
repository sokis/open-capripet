// companion/threads.js — 后续事项（Thread）与临时免打扰（Attention）的纯函数。
//
// 零 I/O：所有变更函数直接改传入的 mem（{ threads: [], attention: {...} }）并返回结果；
// 不读写文件、不依赖 Electron，便于单测、门禁回放与跨重启稳定重建。
"use strict";

const MAX_THREADS = 20;
const MAX_THREAD_TEXT = 80;
const FOLLOW_UP_GRACE_MS = 24 * 3600 * 1000;
const FOLLOW_UP_GAP_MS = 30 * 60 * 1000;
const MAX_FOLLOW_UPS_PER_DAY = 2;
const DEFAULT_QUIET_MS = 2 * 3600 * 1000;
const MAX_QUIET_MS = 7 * 24 * 3600 * 1000;
const MAX_FOLLOW_UP_AHEAD_MS = 365 * 24 * 3600 * 1000;
const MIN_FOLLOW_UP_PAST_MS = 5 * 60 * 1000;

const STATUSES = ["open", "completed", "dismissed", "expired"];
const SOURCES = ["user", "manual", "proposal"];
const OPEN = "open";
const CLOSE_STATUSES = ["completed", "dismissed"];

/** 空白折叠 + 去首尾空白 + 截断；所有文本入 mem 前都过这里。 */
function clean(value, max = MAX_THREAD_TEXT) {
  const limit = Number.isFinite(Number(max)) ? Math.max(0, Math.floor(Number(max))) : MAX_THREAD_TEXT;
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, limit);
}

/** 本地时区的 YYYY-MM-DD（频控按用户当地的「同一天」算）。 */
function dayKey(ms) {
  const d = new Date(Number(ms) || Date.now());
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 只认真实存在的本地日期串（2026-02-30 / 2026-13-01 一律不算）。 */
function isDayKey(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** 时间入参：数字毫秒、Date、或可 Date.parse 的字符串（纯数字串也当毫秒收）。 */
function toMs(value) {
  if (value && typeof value === "object" && typeof value.getTime === "function") {
    const n = value.getTime();
    return Number.isFinite(n) ? n : NaN;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value === "string") {
    const s = value.trim();
    if (!s) return NaN;
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) return parsed;
    if (/^-?\d+$/.test(s)) {
      const n = Number(s);
      if (Number.isFinite(n)) return n;
    }
  }
  return NaN;
}

/** 统一把 now 变成有限毫秒；缺省/非法回落 Date.now()。 */
function nowOf(now) {
  if (now === undefined || now === null) return Date.now();
  if (now && typeof now === "object" && typeof now.getTime === "function") {
    const n = now.getTime();
    return Number.isFinite(n) ? n : Date.now();
  }
  const n = Number(now);
  return Number.isFinite(n) ? n : Date.now();
}

/** Attention 的数值字段：只收有限、>0 的毫秒（数字或数字串），否则 0。 */
function positiveMs(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  return 0;
}

function emptyAttention() {
  return { quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 };
}

/** 任意外部/旧版 attention 收拢成合法形状：坏字段回落 0/空，count 夹到 0..99。 */
function normalizeAttention(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const rawCount = typeof src.followUpCount === "number" ? src.followUpCount
    : typeof src.followUpCount === "string" && src.followUpCount.trim() !== "" ? Number(src.followUpCount) : NaN;
  const count = Number.isFinite(rawCount) ? Math.max(0, Math.min(99, Math.trunc(rawCount))) : 0;
  return {
    quietUntil: positiveMs(src.quietUntil),
    lastFollowUpAt: positiveMs(src.lastFollowUpAt),
    followUpDay: isDayKey(src.followUpDay) ? src.followUpDay : "",
    followUpCount: count,
  };
}

/**
 * 最旧一项的下标（createdAt 升序；并列取数组里靠前的）。pred 不命中返回 -1。
 * @param {any[]} list
 * @param {(item: any) => boolean} [pred]
 */
function oldestIndex(list, pred = () => true) {
  let found = -1;
  for (let i = 0; i < list.length; i += 1) {
    if (!pred(list[i])) continue;
    if (found < 0 || list[i].createdAt < list[found].createdAt) found = i;
  }
  return found;
}

/** 反序列化时收拢 Thread：坏项丢弃、白名单枚举、去重、超 20 条先淘汰最旧终态。 */
function normalizeThreads(raw, now = Date.now()) {
  const t = nowOf(now);
  const out = [];
  const seenOpen = new Set();
  const usedIds = new Set();
  const list = Array.isArray(raw) ? raw : [];
  const base = `t${Math.max(0, Math.trunc(t)).toString(36)}`;
  let seq = 0;
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const text = clean(item.text, MAX_THREAD_TEXT);
    if (!text) continue;
    const followUpAt = toMs(item.followUpAt);
    if (!Number.isFinite(followUpAt) || followUpAt <= 0) continue;
    const status = STATUSES.includes(item.status) ? item.status : OPEN;
    const source = SOURCES.includes(item.source) ? item.source : "user";
    if (status === OPEN) {
      const key = `${text.toLowerCase()}\u0000${followUpAt}`;
      if (seenOpen.has(key)) continue;
      seenOpen.add(key);
    }
    let id = item.id == null ? "" : String(item.id).trim().slice(0, 32);
    if (!id || usedIds.has(id)) {
      do {
        id = `${base}${seq.toString(36)}`.slice(0, 32);
        seq += 1;
      } while (!id || usedIds.has(id));
    }
    usedIds.add(id);
    const createdAt = positiveMs(item.createdAt) || t;
    const updatedAt = positiveMs(item.updatedAt) || createdAt;
    out.push({
      id,
      text,
      status,
      source,
      createdAt,
      updatedAt,
      followUpAt,
      // 已展示标记必须跨重启保留：save() 每次都会 normalize，归零会把「已跟进」洗掉。
      lastFollowUpAt: positiveMs(item.lastFollowUpAt),
      closedAt: positiveMs(item.closedAt),
    });
  }
  while (out.length > MAX_THREADS) {
    let idx = oldestIndex(out, (th) => th.status !== OPEN);
    if (idx < 0) idx = oldestIndex(out, () => true);
    if (idx < 0) break;
    out.splice(idx, 1);
  }
  return out;
}

// 进程内递增序号：删掉最旧项后不复用旧 id（否则旧卡片的 threadId 会指到新事项上）。
let idCounter = 0;

function nextThreadId(threads, now) {
  const base = `t${Math.max(0, Math.trunc(now)).toString(36)}`;
  let id = "";
  do {
    id = `${base}${idCounter.toString(36)}`.slice(0, 32);
    idCounter += 1;
  } while (threads.some((th) => th && th.id === id));
  return id;
}

/** followUpAt 合法区间：[now-5min, now+365d]（两端都含）。非法返回 null。 */
function validFollowUpAt(value, now) {
  const at = toMs(value);
  if (!Number.isFinite(at) || at <= 0) return null;
  if (at < now - MIN_FOLLOW_UP_PAST_MS) return null;
  if (at > now + MAX_FOLLOW_UP_AHEAD_MS) return null;
  return at;
}

/** 新增一个 open Thread：校验 → 去重 → 满额先淘汰最旧终态 → 写入。 */
function addThread(mem, input, now = Date.now()) {
  const t = nowOf(now);
  if (!mem || typeof mem !== "object") return { ok: false, error: "E_MEM" };
  if (!Array.isArray(mem.threads)) mem.threads = [];
  const threads = mem.threads;
  const input0 = input && typeof input === "object" ? input : {};
  const rawText = input0.text;
  if (rawText == null) return { ok: false, error: "E_EMPTY" };
  if (typeof rawText !== "string") return { ok: false, error: "E_THREAD_TEXT" };
  const text = clean(rawText, MAX_THREAD_TEXT);
  if (!text) return { ok: false, error: "E_EMPTY" };
  const followUpAt = validFollowUpAt(input0.followUpAt, t);
  if (followUpAt == null) return { ok: false, error: "E_THREAD_TIME" };
  const key = text.toLowerCase();
  const existing = threads.find((th) => th && th.status === OPEN && th.followUpAt === followUpAt
    && String(th.text == null ? "" : th.text).toLowerCase() === key);
  if (existing) return { ok: true, thread: existing, duplicate: true };
  if (threads.length >= MAX_THREADS) {
    // 满额：先淘汰最旧终态腾位置；全是 open 才拒绝（不能悄悄丢用户的待办）。
    while (threads.length >= MAX_THREADS) {
      const idx = oldestIndex(threads, (th) => th && th.status !== OPEN);
      if (idx < 0) break;
      threads.splice(idx, 1);
    }
    if (threads.length >= MAX_THREADS) return { ok: false, error: "E_THREAD_LIMIT" };
  }
  const source = SOURCES.includes(input0.source) ? input0.source : "user";
  const atRaw = toMs(input0.at);
  const at = Number.isFinite(atRaw) && atRaw > 0 ? atRaw : t;
  const thread = {
    id: nextThreadId(threads, t),
    text,
    status: OPEN,
    source,
    createdAt: at,
    updatedAt: at,
    followUpAt,
    lastFollowUpAt: 0,
    closedAt: 0,
  };
  threads.push(thread);
  return { ok: true, thread };
}

function findThread(mem, id) {
  const threads = mem && Array.isArray(mem.threads) ? mem.threads : [];
  return threads.find((th) => th && th.id === id) || null;
}

/** 改 text / followUpAt；followUpAt 真变了就把 lastFollowUpAt 归零（重新获得一次首卡）。 */
function updateThread(mem, id, patch, now = Date.now()) {
  const t = nowOf(now);
  const thread = findThread(mem, id);
  if (!thread) return { ok: false, error: "E_THREAD_NOT_FOUND" };
  const p = patch && typeof patch === "object" ? patch : {};
  let nextText;
  if (p.text !== undefined) {
    if (p.text == null) return { ok: false, error: "E_EMPTY" };
    if (typeof p.text !== "string") return { ok: false, error: "E_THREAD_TEXT" };
    nextText = clean(p.text, MAX_THREAD_TEXT);
    if (!nextText) return { ok: false, error: "E_EMPTY" };
  }
  let nextFollowUpAt;
  if (p.followUpAt !== undefined) {
    nextFollowUpAt = validFollowUpAt(p.followUpAt, t);
    if (nextFollowUpAt == null) return { ok: false, error: "E_THREAD_TIME" };
  }
  if (nextText !== undefined && nextText !== thread.text) thread.text = nextText;
  if (nextFollowUpAt !== undefined && nextFollowUpAt !== thread.followUpAt) {
    thread.followUpAt = nextFollowUpAt;
    thread.lastFollowUpAt = 0;
  }
  thread.updatedAt = t;
  return { ok: true, thread };
}

function removeThread(mem, id) {
  const threads = mem && Array.isArray(mem.threads) ? mem.threads : [];
  const idx = threads.findIndex((th) => th && th.id === id);
  if (idx < 0) return false;
  threads.splice(idx, 1);
  return true;
}

/** 只允许 completed|dismissed；同态重复调用幂等（不改原 closedAt）。 */
function closeThread(mem, id, status, now = Date.now()) {
  const t = nowOf(now);
  const thread = findThread(mem, id);
  if (!thread) return { ok: false, error: "E_THREAD_NOT_FOUND" };
  if (!CLOSE_STATUSES.includes(status)) return { ok: false, error: "E_THREAD_STATUS" };
  if (thread.status === status) return { ok: true, thread };
  thread.status = status;
  thread.closedAt = t;
  thread.updatedAt = t;
  return { ok: true, thread };
}

function reopenThread(mem, id, now = Date.now()) {
  const t = nowOf(now);
  const thread = findThread(mem, id);
  if (!thread) return { ok: false, error: "E_THREAD_NOT_FOUND" };
  thread.status = OPEN;
  thread.closedAt = 0;
  thread.lastFollowUpAt = 0;
  thread.updatedAt = t;
  return { ok: true, thread };
}

function markFollowedUp(mem, id, now = Date.now()) {
  const t = nowOf(now);
  const thread = findThread(mem, id);
  if (!thread) return { ok: false, error: "E_THREAD_NOT_FOUND" };
  thread.lastFollowUpAt = t;
  thread.updatedAt = t;
  return { ok: true, thread };
}

/** 只过期「从未跟进」的 open Thread；宽限从 followUpAt 起算，恰 24h 不过期。 */
function expireThreads(mem, now = Date.now()) {
  const t = nowOf(now);
  const threads = mem && Array.isArray(mem.threads) ? mem.threads : [];
  const expired = [];
  for (const th of threads) {
    if (!th || th.status !== OPEN || th.lastFollowUpAt !== 0) continue;
    if (t - th.followUpAt > FOLLOW_UP_GRACE_MS) {
      th.status = "expired";
      th.closedAt = t;
      th.updatedAt = t;
      expired.push(th.id);
    }
  }
  return { expired };
}

/** 到期候选：open 且未跟进、followUpAt 已到、仍在 24h 宽限内；先 followUpAt 后 createdAt 升序。 */
function dueThreads(mem, now = Date.now()) {
  const t = nowOf(now);
  const threads = mem && Array.isArray(mem.threads) ? mem.threads : [];
  return threads
    .filter((th) => th && th.status === OPEN && th.lastFollowUpAt === 0
      && th.followUpAt <= t && t - th.followUpAt <= FOLLOW_UP_GRACE_MS)
    .sort((a, b) => (a.followUpAt - b.followUpAt) || (a.createdAt - b.createdAt));
}

function threadById(mem, id) {
  return findThread(mem, id);
}

function threadCardKey(thread) {
  return `thread:${thread.id}:${thread.followUpAt}`;
}

/** djb2（32 位，base36）；只用于卡片稳定 id，不做安全散列。 */
function djb2(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = (Math.imul(h, 33) + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function threadCardId(thread) {
  return `thread-followup-${djb2(`${thread.id}:${thread.followUpAt}`)}`;
}

/** 复用现有 notification 卡片形状；同一 (id, followUpAt) 重启/重复 tick 都得到同一张卡。 */
function makeThreadCard(thread, { now = Date.now(), scene = "home" } = {}) {
  const t = nowOf(now);
  const key = threadCardKey(thread);
  return {
    id: threadCardId(thread),
    key,
    fp: key,
    kind: "notification",
    source: "companion",
    title: "想问问后续",
    body: `之前你提到「${thread.text}」。后来怎么样？`,
    priority: "normal",
    rank: 1,
    scene: scene || "home",
    actions: ["done", "snooze", "dismiss"],
    receivedAt: t,
    status: "pending",
    wakeAt: 0,
    snoozeCount: 0,
    history: [],
    pet: "greet",
    threadId: thread.id,
    threadFollowUpAt: thread.followUpAt,
  };
}

/** 实际展示后记一笔：返回新 Attention（不改入参）；同日累加，跨日归 1。 */
function noteFollowUpShown(attention, now = Date.now()) {
  const t = nowOf(now);
  const att = normalizeAttention(attention);
  const day = dayKey(t);
  const sameDay = att.followUpDay === day;
  return {
    quietUntil: att.quietUntil,
    lastFollowUpAt: t,
    followUpDay: day,
    followUpCount: sameDay ? Math.min(99, att.followUpCount + 1) : 1,
  };
}

/** 临时免打扰：合法且未来 → min(until, now+7d)；缺省/非法/已过 → now+2h。 */
function setQuiet(mem, until, now = Date.now()) {
  const t = nowOf(now);
  const att = normalizeAttention(mem && mem.attention);
  const parsed = toMs(until);
  att.quietUntil = Number.isFinite(parsed) && parsed > t
    ? Math.min(parsed, t + MAX_QUIET_MS)
    : t + DEFAULT_QUIET_MS;
  if (mem && typeof mem === "object") mem.attention = att;
  return { ok: true, attention: att };
}

function clearQuiet(mem) {
  const att = normalizeAttention(mem && mem.attention);
  att.quietUntil = 0;
  if (mem && typeof mem === "object") mem.attention = att;
  return { ok: true, attention: att };
}

module.exports = {
  MAX_THREADS, MAX_THREAD_TEXT, FOLLOW_UP_GRACE_MS, FOLLOW_UP_GAP_MS, MAX_FOLLOW_UPS_PER_DAY,
  DEFAULT_QUIET_MS, MAX_QUIET_MS, MAX_FOLLOW_UP_AHEAD_MS, MIN_FOLLOW_UP_PAST_MS,
  STATUSES, SOURCES,
  dayKey, emptyAttention, normalizeAttention, normalizeThreads,
  addThread, updateThread, removeThread, closeThread, reopenThread, markFollowedUp,
  expireThreads, dueThreads, threadById,
  threadCardKey, threadCardId, makeThreadCard,
  noteFollowUpShown, setQuiet, clearQuiet,
};
