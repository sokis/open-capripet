// companion/memory.js — 「记住你」：本地、可见、可删的结构化记忆 v3。
//
// 五层：① 称呼；② facts（偏好/事实，带来源/时间/核实时间）；③ agreements（用户约定）；
// ④ proposals（模型提议，等用户确认）；⑤ threads（后续事项，等跟进）+ attention（临时免打扰）。
// 另有 recent（近期话题）。v3 由 v2 归一化读入（缺 threads/attention 自动补默认，见 threads.js）。
// 不做语义模型抽取（避免记忆链路依赖 Ollama）、不做向量库、不上云。
// 数据落在 <userData>/companion/memory.json；纯函数负责规则与上限，createMemory 只做 store 适配。
"use strict";
const fs = require("fs");
const path = require("path");
const {
  emptyAttention, normalizeAttention, normalizeThreads,
  addThread, updateThread, removeThread, closeThread, reopenThread,
  dueThreads, expireThreads, markFollowedUp, setQuiet, clearQuiet,
  noteFollowUpShown,
} = require("./threads.js");

const VERSION = 3;
const MAX_FACTS = 50;
const MAX_TEXT = 80;
const MAX_AGREEMENTS = 30;
const MAX_AGREEMENT_TEXT = 160;
const MAX_PROPOSALS = 5;
const MAX_PROPOSAL_TEXT = 160;
const MAX_FILE_BYTES = 64 * 1024;
const RECENT_DAYS = 14;
const DIGEST_MAX = 400;
const MAX_TOPICS_PER_TURN = 2;
const MAX_TOPICS_IN_DIGEST = 4;

// 只认「说得出、删得掉」的主题词；宁可少记，也不要把整句话当话题存起来。
const TOPIC_WORDS = [
  "工作", "写代码", "代码", "项目", "加班", "面试", "考试", "论文", "开会", "出差", "旅行",
  "健身", "跑步", "游戏", "咖啡", "茶", "猫", "狗", "宠物", "做饭", "追剧", "音乐", "电影",
  "睡觉", "失眠", "学习", "英语", "设计", "产品", "桌宠", "天气", "下雨",
];

function dayKey(ms) {
  const d = new Date(Number(ms) || Date.now());
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function empty(now = Date.now()) {
  return {
    version: VERSION,
    profile: { name: "" },
    facts: [],
    agreements: [],
    proposals: [],
    recent: [],
    threads: [],
    attention: emptyAttention(),
    meta: { lastGreetDay: null },
    updatedAt: Number(now) || Date.now(),
  };
}

function cleanText(value, max = MAX_TEXT) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}

/** 反序列化时把任何外部/旧版文件收拢成合法形状；坏字段直接丢弃而不是抛错。 */
function normalize(raw, now = Date.now()) {
  const out = empty(now);
  if (!raw || typeof raw !== "object") return out;
  const profile = raw.profile && typeof raw.profile === "object" ? raw.profile : {};
  out.profile.name = cleanText(profile.name, 20);
  const facts = Array.isArray(raw.facts) ? raw.facts : [];
  for (const f of facts) {
    if (!f || typeof f !== "object") continue;
    const text = cleanText(f.text);
    if (!text) continue;
    out.facts.push({
      id: cleanText(f.id, 24) || `f${out.facts.length}-${Number(f.at) || 0}`,
      text,
      kind: cleanText(f.kind, 16) || "fact",
      source: cleanText(f.source, 16) || "chat",
      at: Number(f.at) || Number(now) || Date.now(),
      // 核实时间：用户手动添加/确认提议时才写入；聊天规则抽取只是「记下了」，不算核实。
      verifiedAt: Number(f.verifiedAt) || 0,
    });
  }
  while (out.facts.length > MAX_FACTS) out.facts.shift();
  const seen = new Set();
  out.facts = out.facts.filter((f) => {
    const key = f.text.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  out.agreements = normalizeAgreements(raw.agreements, now);
  out.proposals = normalizeProposals(raw.proposals, now);
  out.threads = normalizeThreads(raw.threads, now);
  out.attention = normalizeAttention(raw.attention, now);
  const recent = Array.isArray(raw.recent) ? raw.recent : [];
  for (const r of recent) {
    if (!r || typeof r !== "object") continue;
    const day = cleanText(r.day, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    out.recent.push({
      day,
      topics: [...new Set((Array.isArray(r.topics) ? r.topics : []).map((t) => cleanText(t, 16)).filter(Boolean))].slice(0, 8),
      turns: Math.max(0, Math.min(999, Number(r.turns) || 0)),
    });
  }
  out.recent = trimRecent(out.recent, now);
  const meta = raw.meta && typeof raw.meta === "object" ? raw.meta : {};
  out.meta.lastGreetDay = /^\d{4}-\d{2}-\d{2}$/.test(cleanText(meta.lastGreetDay, 10))
    ? cleanText(meta.lastGreetDay, 10) : null;
  out.updatedAt = Number(raw.updatedAt) || Number(now) || Date.now();
  return out;
}

function normalizeAgreements(raw, now = Date.now()) {
  const out = [];
  const seen = new Set();
  for (const a of Array.isArray(raw) ? raw : []) {
    const item = typeof a === "string" ? { text: a } : a;
    if (!item || typeof item !== "object") continue;
    const text = cleanText(item.text, MAX_AGREEMENT_TEXT);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: cleanText(item.id, 24) || `r${out.length}-${Number(item.at) || 0}`,
      text,
      scope: cleanText(item.scope, 24) || "general",
      at: Number(item.at) || Number(now) || Date.now(),
    });
  }
  return out.slice(-MAX_AGREEMENTS);
}

function normalizeProposals(raw, now = Date.now()) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!p || typeof p !== "object") continue;
    const type = p.type === "agreement" ? "agreement" : p.type === "thread" ? "thread" : "fact";
    const text = cleanText(p.text, MAX_PROPOSAL_TEXT);
    if (!text) continue;
    const followUpAt = type === "thread" ? Number(p.followUpAt) : 0;
    if (type === "thread" && (!Number.isFinite(followUpAt) || followUpAt <= 0)) continue;
    const key = `${type}:${text.toLowerCase()}:${type === "thread" ? followUpAt : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: cleanText(p.id, 24) || `p${out.length}-${Number(p.at) || 0}`,
      type,
      text,
      ...(type === "fact" ? { kind: p.kind === "preference" ? "preference" : "fact" } : {}),
      ...(type === "agreement" ? { scope: cleanText(p.scope, 24) || "general" } : {}),
      ...(type === "thread" ? { followUpAt } : {}),
      at: Number(p.at) || Number(now) || Date.now(),
    });
  }
  return out.slice(-MAX_PROPOSALS);
}

function trimRecent(recent, now = Date.now()) {
  const cutoff = dayKey(Number(now) - RECENT_DAYS * 24 * 3600 * 1000);
  const byDay = new Map();
  for (const r of recent) {
    if (r.day < cutoff) continue;
    const prev = byDay.get(r.day);
    if (!prev) byDay.set(r.day, { day: r.day, topics: [...r.topics], turns: r.turns });
    else {
      prev.turns += r.turns;
      prev.topics = [...new Set([...prev.topics, ...r.topics])].slice(0, 8);
    }
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

function addFact(mem, input, now = Date.now()) {
  const text = cleanText(input && input.text);
  if (!text) return { ok: false, error: "E_EMPTY" };
  const exists = mem.facts.find((f) => f.text.toLowerCase() === text.toLowerCase());
  if (exists) {
    const verifiedAt = Number(input && input.verifiedAt) || 0;
    if (verifiedAt && verifiedAt > (exists.verifiedAt || 0)) {
      exists.verifiedAt = verifiedAt;
      if (input.source === "manual" || input.source === "proposal") exists.source = input.source;
      mem.updatedAt = Number(now) || Date.now();
    }
    return { ok: true, fact: exists, duplicate: true };
  }
  // 简单偏好冲突：同一对象换了说法（喜欢咖啡 → 不再喜欢咖啡）就替换旧说法。
  // 只做能明确对上的「我(不)喜欢/讨厌/习惯…」，不做语义推测。
  const pref = preferenceInfo(text);
  const superseded = [];
  if (pref) {
    mem.facts = mem.facts.filter((f) => {
      const old = preferenceInfo(f.text);
      if (old && old.object === pref.object) { superseded.push(f.id); return false; }
      return true;
    });
  }
  const fact = {
    id: `f${(Number(now) || Date.now()).toString(36)}${mem.facts.length}`,
    text,
    kind: cleanText(input && input.kind, 16) || "fact",
    source: cleanText(input && input.source, 16) || "chat",
    at: Number(input && input.at) || Number(now) || Date.now(),
    verifiedAt: Number(input && input.verifiedAt) || 0,
  };
  mem.facts.push(fact);
  while (mem.facts.length > MAX_FACTS) mem.facts.shift();
  mem.updatedAt = Number(now) || Date.now();
  return { ok: true, fact, ...(superseded.length ? { superseded } : {}) };
}

function preferenceInfo(text) {
  const t = String(text == null ? "" : text).replace(/[。.!！]+$/, "").trim();
  const m = /^我(?:现在|一般|平时|通常)?(不|不再)?(喜欢|讨厌|习惯)(.+)$/.exec(t);
  if (!m) return null;
  const object = m[3].replace(/[，,。.!！?？\s]/g, "").toLowerCase();
  if (!object) return null;
  return { negative: !!m[1] || m[2] === "讨厌", object };
}

function removeFact(mem, id, now = Date.now()) {
  const before = mem.facts.length;
  mem.facts = mem.facts.filter((f) => f.id !== id);
  if (mem.facts.length !== before) mem.updatedAt = Number(now) || Date.now();
  return mem.facts.length !== before;
}

function clearMemory(now = Date.now()) {
  return empty(now);
}

function addAgreement(mem, input, now = Date.now()) {
  const text = cleanText(input && input.text, MAX_AGREEMENT_TEXT);
  if (!text) return { ok: false, error: "E_EMPTY" };
  if (mem.agreements.some((a) => a.text.toLowerCase() === text.toLowerCase())) {
    return { ok: false, error: "E_DUPLICATE" };
  }
  if (mem.agreements.length >= MAX_AGREEMENTS) return { ok: false, error: "E_LIMIT" };
  const agreement = {
    id: `r${(Number(now) || Date.now()).toString(36)}${mem.agreements.length}`,
    text,
    scope: cleanText(input && input.scope, 24) || "general",
    at: Number(input && input.at) || Number(now) || Date.now(),
  };
  mem.agreements.push(agreement);
  mem.updatedAt = Number(now) || Date.now();
  return { ok: true, agreement };
}

function removeAgreement(mem, id, now = Date.now()) {
  const before = mem.agreements.length;
  mem.agreements = mem.agreements.filter((a) => a.id !== id);
  const changed = mem.agreements.length !== before;
  if (changed) mem.updatedAt = Number(now) || Date.now();
  return changed;
}

/** 模型只能生成提议；这里绝不改 facts/agreements，必须等用户在面板确认。 */
function propose(mem, input, now = Date.now()) {
  const type = input && input.type === "agreement" ? "agreement"
    : input && input.type === "thread" ? "thread" : "fact";
  const text = cleanText(input && input.text, MAX_PROPOSAL_TEXT);
  if (!text) return { ok: false, error: "E_EMPTY" };
  let followUpAt = 0;
  if (type === "thread") {
    followUpAt = Number(input && input.followUpAt);
    const t = Number(now) || Date.now();
    if (!Number.isFinite(followUpAt) || followUpAt < t - 5 * 60 * 1000
      || followUpAt > t + 365 * 24 * 3600 * 1000) {
      return { ok: false, error: "E_THREAD_TIME" };
    }
  }
  const key = text.toLowerCase();
  const already = type === "agreement"
    ? mem.agreements.some((a) => a.text.toLowerCase() === key)
    : type === "thread"
      ? mem.threads.some((th) => th.status === "open"
        && th.text.toLowerCase() === key && th.followUpAt === followUpAt)
      : mem.facts.some((f) => f.text.toLowerCase() === key);
  if (already) return { ok: false, error: "E_DUPLICATE" };
  const existing = mem.proposals.find((p) => p.type === type && p.text.toLowerCase() === key
    && (type !== "thread" || p.followUpAt === followUpAt));
  if (existing) return { ok: true, proposal: existing, duplicate: true };
  if (mem.proposals.length >= MAX_PROPOSALS) return { ok: false, error: "E_LIMIT" };
  const proposal = {
    id: `p${(Number(now) || Date.now()).toString(36)}${mem.proposals.length}`,
    type,
    text,
    ...(type === "fact" ? { kind: input && input.kind === "preference" ? "preference" : "fact" } : {}),
    ...(type === "agreement" ? { scope: cleanText(input && input.scope, 24) || "general" } : {}),
    ...(type === "thread" ? { followUpAt } : {}),
    at: Number(now) || Date.now(),
  };
  mem.proposals.push(proposal);
  mem.updatedAt = Number(now) || Date.now();
  return { ok: true, proposal };
}

function resolveProposal(mem, id, accept, now = Date.now()) {
  const idx = mem.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, error: "E_NOT_FOUND" };
  const proposal = mem.proposals[idx];
  if (accept) {
    const r = proposal.type === "thread"
      ? addThread(mem, { text: proposal.text, followUpAt: proposal.followUpAt, source: "proposal", at: now }, now)
      : proposal.type === "agreement"
        ? addAgreement(mem, { text: proposal.text, scope: proposal.scope, at: now }, now)
        : addFact(mem, {
          text: proposal.text, kind: proposal.kind || "fact",
          source: "proposal", at: now, verifiedAt: now,
        }, now);
    if (!r.ok && r.error !== "E_DUPLICATE") return r;
  }
  mem.proposals.splice(mem.proposals.findIndex((p) => p.id === id), 1);
  mem.updatedAt = Number(now) || Date.now();
  return { ok: true, accepted: !!accept, proposal };
}

/** 「我是学生/老师」这类自我介绍不是称呼，别把角色当名字记。 */
const NAME_STOP = new Set([
  "学生", "老师", "程序员", "医生", "设计师", "产品经理", "运营", "新人",
  "一个人", "人类", "朋友", "兄弟", "姐妹", "宠物", "机器人", "主人", "家长",
]);

/** 名字清洗：去掉「你/你的」前缀与语气词尾巴；太长的句子、角色词一律不认。 */
function cleanName(raw) {
  let s = cleanText(raw, 12).replace(/^(?:你|你的)/, "");
  // 去掉口语尾巴：「阿泽就行」→「阿泽」、「哥哥～」保留波浪号不处理。
  for (let i = 0; i < 3; i++) {
    const next = s.replace(/(?:就(?:行|好|可以)|好(?:了)?|啊|呀|啦|哦|噢|喔|呢|吧|哈|嘛)+$/, "").trim();
    if (next === s) break;
    s = next;
  }
  if (!s || s.length > 8 || NAME_STOP.has(s)) return "";
  return s;
}

/** 规则抽取：只返回「高置信、可展示、可删除」的内容。 */
function extract(text) {
  const src = String(text == null ? "" : text).slice(0, 2000);
  const out = { name: "", preferences: [], topics: [] };
  // 常见自我介绍：我叫X / 叫我X / 你叫我X / 我是(你/你的)X。
  const patterns = [
    /(?:以后叫我|我的名字是|我叫|你叫我|叫我)\s*([^\s，。,.!！?？、；;:：]{1,12})/,
    /我(?:就)?是(?:你(?:的)?)?\s*([^\s，。,.!！?？、；;:：]{1,12})/,
  ];
  for (const re of patterns) {
    const m = src.match(re);
    const name = m ? cleanName(m[1]) : "";
    if (name) { out.name = name; break; }
  }
  const pref = src.match(/我(?:一般|平时|通常)?(?:喜欢|习惯|讨厌|不喜欢)([^。！？!?；;\n]{2,30})/);
  if (pref) out.preferences.push(cleanText(pref[0], 60));
  // 长词优先：「写代码」命中后不再把子串「代码」当成第二个话题。
  const words = [...TOPIC_WORDS].sort((a, b) => b.length - a.length);
  for (const word of words) {
    if (out.topics.length >= MAX_TOPICS_PER_TURN) break;
    if (out.topics.some((t) => t.includes(word))) continue;
    if (src.includes(word)) out.topics.push(word);
  }
  return out;
}

/** 观察一轮用户输入：更新称呼、偏好、当日话题。返回这一轮真正写入了什么（便于日志/门禁）。 */
function observeChat(mem, text, now = Date.now()) {
  const t = Number(now) || Date.now();
  const ex = extract(text);
  const changed = { name: "", added: [], topics: [], remembered: "" };
  if (ex.name && ex.name !== mem.profile.name) {
    mem.profile.name = ex.name;
    changed.name = ex.name;
  }
  // 用户明确说「记住…」是直接指令：直接存（可删），不需要模型转述或确认。
  // 模型自己提议的记忆仍走 propose → 面板确认。
  const remembered = rememberRequest(text);
  if (remembered) {
    const r = addFact(mem, {
      text: remembered,
      kind: /^我.*(?:喜欢|习惯|讨厌|不喜欢)/.test(remembered) ? "preference" : "fact",
      source: "user",
      at: t,
      verifiedAt: t,
    }, t);
    if (r.ok) changed.added.push(r.fact.text);
    changed.remembered = remembered;
  }
  for (const pref of ex.preferences) {
    const r = addFact(mem, { text: pref, kind: "preference", source: "chat", at: t }, t);
    if (r.ok) changed.added.push(r.fact.text);
  }
  if (ex.topics.length) {
    const day = dayKey(t);
    let entry = mem.recent.find((r) => r.day === day);
    if (!entry) {
      entry = { day, topics: [], turns: 0 };
      mem.recent.push(entry);
    }
    entry.turns += 1;
    for (const topic of ex.topics) {
      if (!entry.topics.includes(topic)) entry.topics.push(topic);
    }
    entry.topics = entry.topics.slice(0, 8);
    mem.recent = trimRecent(mem.recent, t);
    changed.topics = ex.topics;
  }
  if (changed.name || changed.added.length || changed.topics.length || changed.remembered) mem.updatedAt = t;
  return changed;
}

function rememberRequest(text) {
  const m = String(text == null ? "" : text).trim().match(
    /^(?:请|麻烦)?(?:你)?(?:帮我)?(?:记住|记一下|记下)\s*[:：,，]?\s*(.{2,})$/,
  );
  if (!m) return "";
  const body = cleanText(m[1], MAX_TEXT).replace(/[。.!！]+$/, "");
  if (!body || body.length < 2 || /[?？]$/.test(body) || /吗$/.test(body)) return "";
  return body;
}

function recentTopics(mem, days = 3) {
  const list = [];
  for (const r of [...mem.recent].sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, days)) {
    for (const t of r.topics) if (!list.includes(t)) list.push(t);
  }
  return list.slice(0, MAX_TOPICS_IN_DIGEST);
}

/** 给 AI 的 ≤400 字摘要；只在有内容时返回字符串。 */
function digest(mem, max = DIGEST_MAX) {
  const parts = [];
  if (mem.profile.name) parts.push(`用户希望被称为「${mem.profile.name}」。`);
  const prefs = mem.facts.filter((f) => f.kind === "preference").slice(-3).map((f) => f.text);
  if (prefs.length) parts.push(`用户偏好：${prefs.join("；")}。`);
  const facts = mem.facts.filter((f) => f.kind !== "preference").slice(-3).map((f) => f.text);
  if (facts.length) parts.push(`用户说过：${facts.join("；")}。`);
  const topics = recentTopics(mem);
  if (topics.length) parts.push(`最近聊到：${topics.join("、")}。`);
  return parts.join("").slice(0, Math.max(0, Number(max) || DIGEST_MAX));
}

function periodWord(now) {
  const h = new Date(Number(now) || Date.now()).getHours();
  if (h < 5) return "这么晚还没睡";
  if (h < 11) return "早上好";
  if (h < 14) return "中午好";
  if (h < 19) return "下午好";
  return "晚上好";
}

/** 每日首次问候：用称呼 + 最近话题说一句；没有任何记忆时返回空串（不硬凑）。 */
function greeting(mem, now = Date.now()) {
  const name = mem.profile.name;
  const topics = recentTopics(mem, 3);
  if (!name && !topics.length) return "";
  const who = name ? `，${name}` : "";
  const tail = topics.length ? `上次你提到「${topics[0]}」，今天继续？` : "今天也一起待着吧。";
  return `${periodWord(now)}${who}。${tail}`.slice(0, 80);
}

/** 落盘：先收上限再序列化；原子 tmp+rename。 */
function save(file, mem, log = () => {}) {
  const next = normalize(mem, mem.updatedAt || Date.now());
  while (Buffer.byteLength(JSON.stringify(next)) > MAX_FILE_BYTES && next.proposals.length) next.proposals.shift();
  while (Buffer.byteLength(JSON.stringify(next)) > MAX_FILE_BYTES && next.facts.length) next.facts.shift();
  while (Buffer.byteLength(JSON.stringify(next)) > MAX_FILE_BYTES && next.recent.length > 1) next.recent.shift();
  while (Buffer.byteLength(JSON.stringify(next)) > MAX_FILE_BYTES && next.threads.length) next.threads.shift();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next), "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    log(`[memory] 落盘失败：${e.message}`);
    return false;
  }
}

function load(file, now = Date.now(), log = () => {}) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return normalize(raw, now);
  } catch (e) {
    if (e && e.code !== "ENOENT") log(`[memory] 读取失败，按空记忆继续：${e.message}`);
    return empty(now);
  }
}

/** store 适配：宿主只通过它读写，测试可直接用上面的纯函数。 */
function createMemory({ dir, now = Date.now, log = () => {}, onName = null, onChange = null }) {
  const file = path.join(dir, "memory.json");
  const clock = () => now().getTime ? now().getTime() : Number(now()) || Date.now();
  let state = load(file, clock(), log);

  const persist = () => { save(file, state, log); return state; };
  /** 轻量变更通知：只带类型和 id，不带正文（卡片层据此清理/同步）。 */
  const change = (type, id) => {
    if (typeof onChange !== "function") return;
    try { onChange({ type, ...(id ? { id } : {}) }); } catch (e) { log(`[memory] onChange 失败：${e.message}`); }
  };
  const statePublic = () => ({
    profile: { ...state.profile },
    facts: state.facts.map((f) => ({ ...f })),
    agreements: state.agreements.map((a) => ({ ...a })),
    proposals: state.proposals.map((p) => ({ ...p })),
    recent: state.recent.map((r) => ({ ...r, topics: [...r.topics] })),
    threads: state.threads.map((t) => ({ ...t })),
    attention: { ...state.attention },
    digest: digest(state),
    file,
  });

  return {
    get file() { return file; },
    statePublic,
    digest: (max) => digest(state, max),
    observeChat: (text) => {
      const changed = observeChat(state, text, clock());
      persist();
      // 抽到称呼时通知宿主：称呼设置（identity.address）可以跟着一起生效，气泡/AI 才会真的改口。
      if (changed.name && typeof onName === "function") {
        try { onName(changed.name); } catch (e) { log(`[memory] onName 失败：${e.message}`); }
      }
      return changed;
    },
    name: () => state.profile.name,
    /** 用外部权威称呼（设置里的「它怎么叫我」）覆盖学到的名字；force=true 表示设置优先。 */
    seedName: (name, force = false) => {
      const next = cleanName(name) || cleanText(name, 20);
      if (!next || state.profile.name === next) return false;
      if (!force && state.profile.name) return false;
      state.profile.name = next;
      state.updatedAt = clock();
      persist();
      return true;
    },
    add: (input) => { const r = addFact(state, input, clock()); if (r.ok) persist(); return r; },
    remove: (id) => { const ok = removeFact(state, id, clock()); if (ok) persist(); return ok; },
    agreements: () => state.agreements.map((a) => ({ id: a.id, text: a.text, scope: a.scope || "general" })),
    addAgreement: (input) => {
      const r = addAgreement(state, input, clock());
      if (r.ok || r.error === "E_DUPLICATE") persist();
      return r;
    },
    removeAgreement: (id) => {
      const ok = removeAgreement(state, id, clock());
      if (ok) persist();
      return ok;
    },
    propose: (input) => {
      const r = propose(state, input, clock());
      if (r.ok && !r.duplicate) persist();
      return r;
    },
    resolveProposal: (id, accept) => {
      const r = resolveProposal(state, id, accept, clock());
      if (r.ok) {
        persist();
        if (r.accepted && r.proposal && r.proposal.type === "thread") change("thread.changed");
      }
      return r;
    },
    clear: () => { state = clearMemory(clock()); persist(); change("cleared"); return statePublic(); },
    // ---- 后续事项（Thread）与临时免打扰（Attention）----
    threads: () => state.threads.map((t) => ({ ...t })),
    attention: () => ({ ...state.attention }),
    addThread: (input) => {
      const r = addThread(state, input, clock());
      if (r.ok) { persist(); change("thread.changed", r.thread && r.thread.id); }
      return r;
    },
    updateThread: (id, patch) => {
      const r = updateThread(state, id, patch, clock());
      if (r.ok) { persist(); change("thread.changed", id); }
      return r;
    },
    removeThread: (id) => {
      const ok = removeThread(state, id);
      if (ok) { persist(); change("thread.removed", id); }
      return ok;
    },
    closeThread: (id, status) => {
      const r = closeThread(state, id, status, clock());
      if (r.ok) { persist(); change("thread.changed", id); }
      return r;
    },
    reopenThread: (id) => {
      const r = reopenThread(state, id, clock());
      if (r.ok) { persist(); change("thread.changed", id); }
      return r;
    },
    dueThreads: (at) => dueThreads(state, Number(at) || clock()).map((t) => ({ ...t })),
    expireThreads: () => {
      const r = expireThreads(state, clock());
      if (r.expired.length) {
        persist();
        for (const id of r.expired) change("thread.changed", id);
      }
      return r;
    },
    markThreadFollowedUp: (id) => {
      const r = markFollowedUp(state, id, clock());
      if (r.ok) {
        // 实际展示才算跟进：lastFollowUpAt 与全局频控（gap / 日上限）同一刻写入。
        state.attention = noteFollowUpShown(state.attention, clock());
        persist();
        change("thread.changed", id);
        change("attention.changed");
      }
      return r;
    },
    setQuiet: (until) => {
      const r = setQuiet(state, until, clock());
      if (r.ok) { persist(); change("attention.changed"); }
      return r;
    },
    clearQuiet: () => {
      const r = clearQuiet(state);
      persist(); change("attention.changed");
      return r;
    },
    shouldGreet: (at) => {
      const t = Number(at) || clock();
      if (state.meta.lastGreetDay === dayKey(t)) return false;
      return !!greeting(state, t);
    },
    greeting: (at) => greeting(state, Number(at) || clock()),
    markGreeted: (at) => { state.meta.lastGreetDay = dayKey(Number(at) || clock()); persist(); },
    /** 仅测试/诊断：直接换一份状态。 */
    _replace: (next) => { state = normalize(next, clock()); return state; },
    _state: () => state,
  };
}

module.exports = {
  VERSION, MAX_FACTS, MAX_TEXT, MAX_AGREEMENTS, MAX_AGREEMENT_TEXT, MAX_PROPOSALS, MAX_PROPOSAL_TEXT,
  MAX_FILE_BYTES, RECENT_DAYS, DIGEST_MAX, TOPIC_WORDS,
  dayKey, empty, normalize, trimRecent, addFact, removeFact, clearMemory,
  extract, observeChat, rememberRequest, recentTopics, digest, greeting, save, load, createMemory,
  normalizeAgreements, normalizeProposals, addAgreement, removeAgreement, propose, resolveProposal,
};
