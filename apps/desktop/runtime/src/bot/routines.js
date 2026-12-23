// bot/routines.js — P4 常驻例程与后台任务：触发器 + 任务队列（单并发、预算、重启恢复）。
// 例程是「让 AI 按计划跑一次任务」，和 assistant/rules.js 的确定性提醒是两回事。
// 数据：<userData>/agent/routines.json（例程）与 agent/jobs.json（任务历史/队列）。
"use strict";
const fs = require("fs");
const path = require("path");
const { normalizeEventTrigger, isEventTrigger, isClockTrigger, matchEvent,
  createAutomationKernel, SCENE_LABELS, WEATHER_LABELS } = require("./automation.js");
const { normalizeUsage } = require("./usage.js");
const { listToolContracts } = require("./tool-contracts.js");

const MAX_ROUTINES = 20;
const MAX_JOBS = 60;
const MAX_NAME = 40;
const MAX_PROMPT = 1000;
const MIN_INTERVAL_MIN = 5;
const MAX_INTERVAL_MIN = 1440;
const DEFAULT_GRACE_MS = 30 * 60 * 1000;
const DEFAULT_BUDGET_MS = 120000;
const DEFAULT_MAX_TOOL_CALLS = 8;
const DEFAULT_DAILY_CAP = 24;
const DEFAULT_TICK_MS = 15000;
const JOB_STATUSES = new Set(["queued", "running", "waiting_approval", "done", "failed", "cancelled", "expired"]);

// B0-α §3.6：allowedTools:null 的语义 = 「创建时冻结的 host 原生工具名单」。创建 / 重设 null 时把
// 当时的全部宿主工具写进 allowedToolsResolved；之后新增的工具不会自动进入这个例程。
// M5.5：第三方插件工具（plugin_*，带 pluginId）不进入 null 快照——例程/技能要用必须显式列名，
// 停用即按 E_TOOL_UNAVAILABLE 失败关闭，不能靠 null 自动获得插件权限。
// 存量 null 例程在加载时迁移到 B0 前 33 工具快照（不含 B0.2 的 capability_search / B0.3 的 pet_play_action）。
const LEGACY_NULL_TOOL_SNAPSHOT = Object.freeze([
  "pet_move", "pet_follow", "pet_wander", "pet_pose", "pet_interact", "pet_say", "pet_query",
  "bot_remember", "bot_add_rule", "bot_thread", "bot_attention",
  "workspace_list", "workspace_read", "workspace_write",
  "reminder_create", "screen_capture", "skill_create", "routine_create", "open_url",
  "todo_list", "todo_update", "todo_complete", "todo_delete",
  "reminder_list", "reminder_update", "reminder_delete",
  "note_list", "note_update", "note_complete", "note_delete",
  "user_folder_list", "user_folder_read", "user_pick_image",
]);
function currentHostToolNames() {
  const names = listToolContracts().filter((t) => t && !t.pluginId).map((t) => t.name);
  return names.length ? names : LEGACY_NULL_TOOL_SNAPSHOT.slice();
}

const TEMPLATES = Object.freeze([
  {
    id: "morning-brief", name: "早间简报", description: "每天早上用两三句话说说今天可以先做什么",
    prompt: "给我一句简短的早间开场：结合当前时间，用两三句话问我今天最想先做什么。不要编造日程或待办。",
    trigger: { kind: "daily", time: "08:30" },
  },
  {
    id: "midday-stretch", name: "午后停一停", description: "下午提醒我站起来、喝水，再继续",
    prompt: "用一两句话提醒我站起来活动一下、喝口水，再决定下一件事。不要催我加班。",
    trigger: { kind: "daily", time: "14:30" },
  },
  {
    id: "inbox-triage", name: "收件箱整理", description: "收到新邮件时，先概括这封邮件想让我做什么",
    prompt: "刚刚收到新邮件。不要打开链接或做外部动作，用一两句话概括它想让我做什么，并问我要不要处理。",
    trigger: { kind: "mail" },
  },
  {
    id: "leave-work-review", name: "下班收个尾", description: "进入居家场景时，提醒我收尾并离开工作",
    prompt: "我可能刚离开工作状态。用一句简短的话提醒我保存进度、收好今天的尾巴，不要催我继续加班。",
    trigger: { kind: "scene", scene: "home" },
  },
  {
    id: "rainy-day", name: "下雨带伞", description: "天气变成雨时，简短提醒我带伞",
    prompt: "外面开始下雨了。用一句简短的话提醒我带伞，不要长篇说教。",
    trigger: { kind: "weather", weather: "rain" },
  },
]);

function fail(code, message) { return Object.assign(new Error(message || code), { code }); }
function clean(value, max) { return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max); }
function dayKey(ms) {
  const d = new Date(Number(ms) || Date.now());
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function hhmm(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value == null ? "" : value).trim());
  if (!m) return "";
  const h = Number(m[1]), mi = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(mi) || h < 0 || h > 23 || mi < 0 || mi > 59) return "";
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}
function normalizeTrigger(raw) {
  const t = raw && typeof raw === "object" ? raw : {};
  if (t.kind === "manual") return { ok: true, trigger: { kind: "manual" } };
  if (t.kind === "daily") {
    const time = hhmm(t.time);
    if (!time) return { ok: false, error: "bad-trigger" };
    return { ok: true, trigger: { kind: "daily", time } };
  }
  if (t.kind === "interval") {
    const everyMin = Math.floor(Number(t.everyMin));
    if (!Number.isFinite(everyMin) || everyMin < MIN_INTERVAL_MIN || everyMin > MAX_INTERVAL_MIN) {
      return { ok: false, error: "bad-trigger" };
    }
    return { ok: true, trigger: { kind: "interval", everyMin } };
  }
  const ev = normalizeEventTrigger(t);
  if (ev) return ev;
  return { ok: false, error: "bad-trigger" };
}
function nextDailyAt(time, afterMs) {
  const hm = hhmm(time);
  if (!hm) return 0;
  const [h, m] = hm.split(":").map(Number);
  const d = new Date(Number(afterMs) || Date.now());
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= Number(afterMs)) d.setDate(d.getDate() + 1);
  return d.getTime();
}
function computeNextDue(trigger, at) {
  if (!trigger || trigger.kind === "manual") return 0;
  if (trigger.kind === "daily") return nextDailyAt(trigger.time, at);
  if (trigger.kind === "interval") return Number(at) + Number(trigger.everyMin) * 60000;
  return 0;
}
function triggerText(trigger) {
  if (!trigger) return "未设置";
  if (trigger.kind === "manual") return "手动运行";
  if (trigger.kind === "daily") return `每天 ${trigger.time}`;
  if (trigger.kind === "interval") return `每 ${trigger.everyMin} 分钟`;
  if (trigger.kind === "webhook") return "收到 webhook / 文件投递时";
  if (trigger.kind === "mail") return "收到新邮件时";
  if (trigger.kind === "task_due") return "任务到期时";
  if (trigger.kind === "scene") return `进入${SCENE_LABELS[trigger.scene] || trigger.scene}场景时`;
  if (trigger.kind === "weather") return `天气变为${WEATHER_LABELS[trigger.weather] || trigger.weather}时`;
  return "未设置";
}

function normalizeAllowedTools(raw) {
  if (raw == null) return null;
  const list = Array.isArray(raw) ? raw : String(raw).split(/[\s,，]+/);
  const out = [];
  for (const x of list) {
    const n = clean(x, 60);
    if (n && !out.includes(n)) out.push(n);
    if (out.length >= 40) break;
  }
  return out;
}

function normalizeRoutine(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  const tr = normalizeTrigger(raw.trigger);
  if (!tr.ok) return null;
  const name = clean(raw.name, MAX_NAME);
  const prompt = String(raw.prompt == null ? "" : raw.prompt).trim().slice(0, MAX_PROMPT);
  if (!name || !prompt) return null;
  const t = Number(raw.createdAt) || Number(now) || Date.now();
  return {
    id: clean(raw.id, 40) || `r${t.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name,
    prompt,
    enabled: raw.enabled === true,
    trigger: tr.trigger,
    createdAt: t,
    updatedAt: Number(raw.updatedAt) || t,
    nextDueAt: Number(raw.nextDueAt) || 0,
    lastRunAt: Number(raw.lastRunAt) || 0,
    lastJobId: clean(raw.lastJobId, 40) || "",
    lastStatus: JOB_STATUSES.has(raw.lastStatus) ? raw.lastStatus : "",
    consecutiveFailures: Math.max(0, Math.min(99, Number(raw.consecutiveFailures) || 0)),
    graceMs: Math.max(60000, Math.min(7200000, Number(raw.graceMs) || DEFAULT_GRACE_MS)),
    budgetMs: Math.max(1000, Math.min(3600000, Number(raw.budgetMs) || DEFAULT_BUDGET_MS)),
    maxToolCalls: Math.max(1, Math.min(50, Math.floor(Number(raw.maxToolCalls) || DEFAULT_MAX_TOOL_CALLS))),
    maxRunsPerDay: Math.max(0, Math.min(96, Number(raw.maxRunsPerDay) || DEFAULT_DAILY_CAP)),
    allowedTools: normalizeAllowedTools(raw.allowedTools),
    allowedToolsResolved: normalizeAllowedTools(raw.allowedToolsResolved),
    lastTriggeredAt: Number(raw.lastTriggeredAt) || 0,
  };
}

function normalizeJob(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  const id = clean(raw.id, 48);
  if (!id) return null;
  const status = JOB_STATUSES.has(raw.status) ? raw.status : "failed";
  return {
    id,
    routineId: clean(raw.routineId, 40),
    routineName: clean(raw.routineName, MAX_NAME),
    prompt: String(raw.prompt == null ? "" : raw.prompt).trim().slice(0, MAX_PROMPT),
    source: raw.source === "manual" || raw.source === "skill" || raw.source === "event" ? raw.source : "schedule",
    originKey: clean(raw.originKey, 120),
    triggerLabel: clean(raw.triggerLabel, 80),
    eventLabel: clean(raw.eventLabel, 120),
    artifacts: Array.isArray(raw.artifacts) ? raw.artifacts.filter((x) => typeof x === "string" && x.length <= 240).slice(0, 20) : [],
    usage: raw.usage && typeof raw.usage === "object" ? normalizeUsage(raw.usage) : null,
    allowedTools: Array.isArray(raw.allowedTools)
      ? raw.allowedTools.filter((x) => typeof x === "string" && x.length <= 60).slice(0, 40) : null,
    status,
    dueAt: Number(raw.dueAt) || 0,
    createdAt: Number(raw.createdAt) || Number(now) || Date.now(),
    startedAt: Number(raw.startedAt) || 0,
    finishedAt: Number(raw.finishedAt) || 0,
    expiresAt: Number(raw.expiresAt) || 0,
    budgetMs: Math.max(1000, Math.min(3600000, Number(raw.budgetMs) || DEFAULT_BUDGET_MS)),
    maxToolCalls: Math.max(1, Math.min(50, Math.floor(Number(raw.maxToolCalls) || DEFAULT_MAX_TOOL_CALLS))),
    text: String(raw.text == null ? "" : raw.text).slice(0, 2000),
    error: clean(raw.error, 48),
  };
}

function readJson(file, log) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { if (e && e.code !== "ENOENT") log(`[routines] 读取失败，按空数据继续：${e.message}`); return null; }
}
function writeJson(file, value, log) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) { log(`[routines] 落盘失败：${e.message}`); }
}

function createRoutineManager({
  userData, execute, now = Date.now, log = () => {}, isQuiet = () => false,
  onChange = () => {}, onFinished = () => {}, tickMs = DEFAULT_TICK_MS,
  enabled = () => true,
}) {
  const isOn = () => { try { return typeof enabled === "function" ? enabled() !== false : enabled !== false; } catch { return false; } };
  const dir = path.join(userData, "agent");
  const routinesFile = path.join(dir, "routines.json");
  const jobsFile = path.join(dir, "jobs.json");
  let clock = typeof now === "function" ? now : () => Number(now);
  const nowMs = () => { const v = clock(); return v && v.getTime ? v.getTime() : Number(v) || Date.now(); };
  const automation = createAutomationKernel({ file: path.join(dir, "automation.json"), now: () => nowMs(), log });

  let routines = [];
  let migratedRoutines = 0;
  const rawRoutines = readJson(routinesFile, log);
  for (const raw of Array.isArray(rawRoutines && rawRoutines.routines) ? rawRoutines.routines : []) {
    const r = normalizeRoutine(raw, nowMs());
    if (r) {
      // 存量 null（没有 allowedToolsResolved）= B0 之前创建的无限制例程：冻结成 33 工具快照。
      if (r.allowedTools == null && !Array.isArray(r.allowedToolsResolved)) {
        r.allowedToolsResolved = LEGACY_NULL_TOOL_SNAPSHOT.slice();
        migratedRoutines += 1;
      }
      routines.push(r);
    }
  }
  routines = routines.slice(-MAX_ROUTINES);
  for (const r of routines) {
    if (r.enabled && !r.nextDueAt) r.nextDueAt = computeNextDue(r.trigger, nowMs());
    if (!r.enabled) r.nextDueAt = 0;
  }
  if (migratedRoutines) persistRoutines();

  let jobs = [];
  let migratedJobs = 0;
  const rawJobs = readJson(jobsFile, log);
  for (const raw of Array.isArray(rawJobs && rawJobs.jobs) ? rawJobs.jobs : []) {
    const j = normalizeJob(raw, nowMs());
    if (j) {
      // 旧队列里还没跑的任务同样冻结为 B0 前快照；新任务在 makeJob 时已写入具体名单。
      if (j.allowedTools == null) { j.allowedTools = LEGACY_NULL_TOOL_SNAPSHOT.slice(); migratedJobs += 1; }
      jobs.push(j);
    }
  }
  jobs = jobs.slice(-MAX_JOBS);
  if (migratedJobs) persistJobs();

  let running = null;
  let timer = null;
  let seq = 0;

  function persistRoutines() { writeJson(routinesFile, { version: 1, routines }, log); }
  function persistJobs() { writeJson(jobsFile, { version: 1, jobs }, log); }
  function viewRoutine(r) { return { ...r, triggerLabel: triggerText(r.trigger) }; }
  function viewJob(j) { return { ...j }; }
  function findRoutine(id) { return routines.find((r) => r.id === id) || null; }
  function findJob(id) { return jobs.find((j) => j.id === id) || null; }
  function emit() { try { onChange(); } catch (e) { log(`[routines] onChange 失败：${e.message}`); } }
  function snapshot() {
    const recent = jobs.slice(-30).reverse().map(viewJob);
    return {
      routines: routines.map(viewRoutine), jobs: recent,
      running: running ? viewJob(running.job) : null,
      templates: TEMPLATES.map((t) => ({ ...t, trigger: { ...t.trigger } })),
      limits: { routines: MAX_ROUTINES, jobs: MAX_JOBS, intervalMin: MIN_INTERVAL_MIN },
      now: nowMs(),
    };
  }

  function trimJobs() { if (jobs.length > MAX_JOBS) jobs = jobs.slice(-MAX_JOBS); }
  function runsToday(routineId, at) {
    const day = dayKey(at);
    return jobs.filter((j) => j.routineId === routineId && dayKey(j.createdAt) === day
      && j.status !== "expired" && j.status !== "cancelled").length;
  }
  function makeJob(r, source, dueAt, expiresAt, at, event) {
    seq += 1;
    return {
      id: `j${Number(at).toString(36)}-${seq}-${Math.random().toString(36).slice(2, 6)}`,
      routineId: r.id, routineName: r.name, prompt: r.prompt, source,
      originKey: source === "skill" ? "skill" : `routine:${r.id}`,
      triggerLabel: triggerText(r.trigger), eventLabel: event && event.label ? clean(event.label, 120) : "",
      status: "queued", dueAt, createdAt: Number(at), startedAt: 0, finishedAt: 0, expiresAt,
      budgetMs: r.budgetMs, maxToolCalls: r.maxToolCalls,
      allowedTools: Array.isArray(r.allowedTools) ? r.allowedTools.slice()
        : (Array.isArray(r.allowedToolsResolved) ? r.allowedToolsResolved.slice() : null),
      artifacts: [], usage: null, text: "", error: "",
    };
  }

  // 重启恢复：未完成的任务不能假装还在跑；排队任务保留，但每个例程只留最新一条，过期的记为 expired。
  function recoverJobs() {
    const first = nowMs();
    const queuedByRoutine = new Map();
    for (const j of jobs) {
      if (j.status === "queued") {
        const prev = queuedByRoutine.get(j.routineId);
        if (!prev || j.createdAt >= prev.createdAt) queuedByRoutine.set(j.routineId, j);
      }
    }
    for (const j of jobs) {
      if (j.status === "running" || j.status === "waiting_approval") {
        j.status = "failed"; j.error = "E_RESTARTED"; j.finishedAt = j.finishedAt || first;
      } else if (j.status === "queued") {
        if (queuedByRoutine.get(j.routineId) !== j) { j.status = "expired"; j.error = "E_SUPERSEDED"; j.finishedAt = first; }
        else if (j.expiresAt && j.expiresAt <= first) { j.status = "expired"; j.error = "E_EXPIRED"; j.finishedAt = first; }
      }
    }
    persistJobs();
  }
  recoverJobs();

  function drain() {
    if (running) return;
    if (!isOn()) return;
    let next = null;
    for (const j of jobs) {
      if (j.status !== "queued") continue;
      if (j.expiresAt && j.expiresAt <= nowMs()) {
        j.status = "expired"; j.error = "E_EXPIRED"; j.finishedAt = nowMs();
      } else { next = j; break; }
    }
    persistJobs();
    if (!next) { emit(); return; }
    const controller = new AbortController();
    const state = { job: next, controller, cancelled: false };
    running = state;
    next.status = "running"; next.startedAt = nowMs(); next.error = "";
    persistJobs();
    emit();
    let settled = false;
    const hooks = {
      signal: controller.signal,
      budgetMs: next.budgetMs,
      maxToolCalls: next.maxToolCalls,
      setWaiting: (waiting) => {
        if (running !== state || next.status === "done" || next.status === "cancelled" || next.status === "failed") return;
        const want = waiting ? "waiting_approval" : "running";
        if (next.status === want) return;
        next.status = want; persistJobs(); emit();
      },
    };
    Promise.resolve()
      .then(() => execute(next, hooks))
      .catch((e) => ({ ok: false, code: (e && e.code) || "E_JOB", message: String((e && e.message) || e) }))
      .then((res) => {
        if (settled) return;
        settled = true;
        const finishedAt = nowMs();
        const wasCancelled = state.cancelled || (res && res.code === "E_AI_ABORTED");
        // 失败 / 取消 / 超时也保留已发生的用量与产物；停止模型 ≠ 撤销副作用。
        next.artifacts = Array.isArray(res && res.artifacts)
          ? res.artifacts.filter((x) => typeof x === "string" && x.length <= 240).slice(0, 20) : next.artifacts;
        next.usage = normalizeUsage(res && res.usage) || next.usage || null;
        if (wasCancelled) { next.status = "cancelled"; next.error = "E_AI_ABORTED"; }
        else if (res && res.ok) {
          next.status = "done"; next.text = String(res.text || "").slice(0, 2000); next.error = "";
        }
        else {
          next.status = "failed";
          next.error = (res && res.code) || "E_FAILED";
          next.text = String((res && res.message) || "").slice(0, 500);
        }
        next.finishedAt = finishedAt;
        const r = findRoutine(next.routineId);
        if (r) {
          r.lastRunAt = finishedAt; r.lastJobId = next.id; r.lastStatus = next.status;
          if (next.status === "done") r.consecutiveFailures = 0;
          else if (next.status === "failed") {
            r.consecutiveFailures = Math.min(99, (r.consecutiveFailures || 0) + 1);
            if (r.trigger.kind === "interval" && r.consecutiveFailures >= 2) {
              const f = Math.min(4, 1 + Math.floor(r.consecutiveFailures / 2));
              r.nextDueAt = Math.max(r.nextDueAt || 0, finishedAt + r.trigger.everyMin * 60000 * f);
            }
          }
          persistRoutines();
        }
        trimJobs();
        persistJobs();
        running = null;
        emit();
        try { onFinished(viewJob(next)); } catch (e) { log(`[routines] onFinished 失败：${e.message}`); }
        drain();
      });
  }

  function tick(at = nowMs()) {
    if (!isOn()) return { ok: true, fired: 0, skipped: 0, disabled: true };
    const t = Number(at) || nowMs();
    let fired = 0, skipped = 0, changed = false;
    if (isQuiet(t)) return { ok: true, fired: 0, skipped: 0, quiet: true };
    for (const r of routines) {
      if (!r.enabled || !isClockTrigger(r.trigger)) continue;
      if (!r.nextDueAt) { r.nextDueAt = computeNextDue(r.trigger, t); changed = true; continue; }
      if (t < r.nextDueAt) continue;
      const due = r.nextDueAt;
      const late = t - due;
      const expired = late > (r.graceMs || DEFAULT_GRACE_MS);
      const cap = Number(r.maxRunsPerDay) || 0;
      const capHit = cap > 0 && runsToday(r.id, t) >= cap;
      if (!expired && !capHit) {
        const job = makeJob(r, "schedule", due, due + (r.graceMs || DEFAULT_GRACE_MS), t);
        jobs.push(job); trimJobs(); r.lastJobId = job.id;
        fired += 1;
      } else skipped += 1;
      r.nextDueAt = computeNextDue(r.trigger, t);
      r.updatedAt = t;
      changed = true;
    }
    if (changed) persistRoutines();
    if (fired) persistJobs();
    if (changed) emit();
    if (fired) drain();
    return { ok: true, fired, skipped };
  }

  function add(input, at = nowMs()) {
    const p = input && typeof input === "object" ? input : {};
    const tr = normalizeTrigger(p.trigger);
    if (!tr.ok) return { ok: false, error: tr.error };
    const name = clean(p.name, MAX_NAME);
    const prompt = String(p.prompt == null ? "" : p.prompt).trim().slice(0, MAX_PROMPT);
    if (!name) return { ok: false, error: "E_ROUTINE_NAME" };
    if (!prompt) return { ok: false, error: "E_ROUTINE_PROMPT" };
    if (routines.length >= MAX_ROUTINES) return { ok: false, error: "E_LIMIT" };
    if (routines.some((r) => r.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: "E_DUPLICATE" };
    const enabled = p.enabled === true;
    const t = Number(at) || nowMs();
    const r = {
      id: `r${t.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name, prompt, enabled, trigger: tr.trigger, createdAt: t, updatedAt: t,
      nextDueAt: enabled ? computeNextDue(tr.trigger, t) : 0,
      lastRunAt: 0, lastJobId: "", lastStatus: "", consecutiveFailures: 0,
      graceMs: DEFAULT_GRACE_MS,
      budgetMs: Math.max(1000, Math.min(3600000, Number(p.budgetMs) || DEFAULT_BUDGET_MS)),
      maxToolCalls: Math.max(1, Math.min(50, Math.floor(Number(p.maxToolCalls) || DEFAULT_MAX_TOOL_CALLS))),
      maxRunsPerDay: Math.max(0, Math.min(96, Number(p.maxRunsPerDay) || DEFAULT_DAILY_CAP)),
      allowedTools: normalizeAllowedTools(p.allowedTools),
      allowedToolsResolved: normalizeAllowedTools(p.allowedTools) == null ? currentHostToolNames() : null,
      lastTriggeredAt: 0,
    };
    routines.push(r); persistRoutines(); emit();
    return { ok: true, routine: viewRoutine(r) };
  }

  function setEnabled(id, enabled, at = nowMs()) {
    const r = findRoutine(id);
    if (!r) return { ok: false, error: "E_NOT_FOUND" };
    const t = Number(at) || nowMs();
    r.enabled = enabled === true;
    r.updatedAt = t;
    r.nextDueAt = r.enabled ? computeNextDue(r.trigger, t) : 0;
    persistRoutines(); emit();
    return { ok: true, routine: viewRoutine(r) };
  }

  function update(id, patch, at = nowMs()) {
    const r = findRoutine(id);
    if (!r) return { ok: false, error: "E_NOT_FOUND" };
    const p = patch && typeof patch === "object" ? patch : {};
    if (p.name !== undefined) {
      const name = clean(p.name, MAX_NAME);
      if (!name) return { ok: false, error: "E_ROUTINE_NAME" };
      if (routines.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: "E_DUPLICATE" };
      r.name = name;
    }
    if (p.prompt !== undefined) {
      const prompt = String(p.prompt).trim().slice(0, MAX_PROMPT);
      if (!prompt) return { ok: false, error: "E_ROUTINE_PROMPT" };
      r.prompt = prompt;
    }
    if (p.trigger !== undefined) {
      const tr = normalizeTrigger(p.trigger);
      if (!tr.ok) return { ok: false, error: tr.error };
      r.trigger = tr.trigger;
      r.nextDueAt = r.enabled ? computeNextDue(r.trigger, Number(at) || nowMs()) : 0;
    }
    if (p.maxRunsPerDay !== undefined) r.maxRunsPerDay = Math.max(0, Math.min(96, Number(p.maxRunsPerDay) || 0));
    if (p.maxToolCalls !== undefined) r.maxToolCalls = Math.max(1, Math.min(50, Math.floor(Number(p.maxToolCalls) || DEFAULT_MAX_TOOL_CALLS)));
    if (p.budgetMs !== undefined) r.budgetMs = Math.max(1000, Math.min(3600000, Number(p.budgetMs) || DEFAULT_BUDGET_MS));
    if (p.allowedTools !== undefined) {
      r.allowedTools = normalizeAllowedTools(p.allowedTools);
      r.allowedToolsResolved = r.allowedTools == null ? currentHostToolNames() : null;
    }
    r.updatedAt = Number(at) || nowMs();
    persistRoutines(); emit();
    return { ok: true, routine: viewRoutine(r) };
  }

  function remove(id) {
    const idx = routines.findIndex((r) => r.id === id);
    if (idx < 0) return { ok: false, error: "E_NOT_FOUND" };
    routines.splice(idx, 1);
    const t = nowMs();
    for (const j of jobs) {
      if (j.routineId === id && j.status === "queued") { j.status = "cancelled"; j.error = "E_ROUTINE_REMOVED"; j.finishedAt = t; }
    }
    if (running && running.job.routineId === id) cancelJob(running.job.id);
    persistRoutines(); persistJobs(); emit();
    return { ok: true };
  }

  function runNow(id) {
    if (!isOn()) return { ok: false, error: "E_FEATURE_OFF" };
    const r = findRoutine(id);
    if (!r) return { ok: false, error: "E_NOT_FOUND" };
    const t = nowMs();
    const job = makeJob(r, "manual", t, 0, t);
    jobs.push(job); trimJobs(); r.lastJobId = job.id;
    persistRoutines(); persistJobs(); emit(); drain();
    return { ok: true, job: viewJob(job) };
  }

  /** P5 技能模板的一次性运行：不进 routines 列表；allowedTools 交给任务 session 的 beforeToolCall。 */
  function runAdHoc({ name, prompt, allowedTools, skillId } = {}) {
    if (!isOn()) return { ok: false, error: "E_FEATURE_OFF" };
    const text = String(prompt == null ? "" : prompt).trim().slice(0, MAX_PROMPT);
    if (!text) return { ok: false, error: "E_SKILL_INSTRUCTIONS" };
    const t = nowMs();
    const tmp = {
      id: "skill", name: clean(name, MAX_NAME) || "技能", prompt: text,
      budgetMs: DEFAULT_BUDGET_MS, maxToolCalls: DEFAULT_MAX_TOOL_CALLS,
    };
    const job = makeJob(tmp, "skill", t, 0, t);
    job.allowedTools = Array.isArray(allowedTools)
      ? Array.from(new Set(allowedTools.filter((x) => typeof x === "string" && x.length <= 60))).slice(0, 40)
      : [];
    job.originKey = `skill:${clean(skillId, 40)}`;
    job.triggerLabel = "手动运行";
    jobs.push(job); trimJobs(); persistJobs(); emit(); drain();
    return { ok: true, job: viewJob(job) };
  }

  function retryJob(id) {
    if (!isOn()) return { ok: false, error: "E_FEATURE_OFF" };
    const j = findJob(id);
    if (!j) return { ok: false, error: "E_NOT_FOUND" };
    if (j.status === "queued" || j.status === "running" || j.status === "waiting_approval") {
      return { ok: false, error: "E_JOB_ACTIVE" };
    }
    const key = j.originKey || (j.source === "skill" ? "skill" : `routine:${j.routineId}`);
    if (jobs.some((x) => x.id !== j.id && (x.status === "queued" || x.status === "running" || x.status === "waiting_approval")
      && (x.originKey || (x.source === "skill" ? "skill" : `routine:${x.routineId}`)) === key)) {
      return { ok: false, error: "E_JOB_ACTIVE" };
    }
    if (j.source === "skill") {
      const sid = String(j.originKey || "").replace(/^skill:/, "");
      return runAdHoc({ name: j.routineName, prompt: j.prompt, allowedTools: j.allowedTools || [], skillId: sid });
    }
    const r = findRoutine(j.routineId);
    if (!r) return { ok: false, error: "E_ROUTINE_NOT_FOUND" };
    return runNow(r.id);
  }

  /** 事件入口：去重 -> 匹配触发器 -> 冷却/每日上限 -> 入队（沿用单并发 / 预算 / 安静 / 重启语义）。 */
  function emitEvent(event) {
    if (!isOn()) return { ok: false, error: "E_FEATURE_OFF" };
    const e = event && typeof event === "object" ? event : {};
    const t = Number(e.at) || nowMs();
    const acc = automation.accept({ ...e, at: t });
    if (!acc.ok) return { ok: false, error: acc.error || "E_EVENT_KIND" };
    if (!acc.accepted) return { ok: true, accepted: false, duplicate: true, fired: 0 };
    if (isQuiet(t)) return { ok: true, accepted: true, fired: 0, quiet: true };
    let fired = 0, skipped = 0;
    for (const r of routines) {
      if (!r.enabled || !isEventTrigger(r.trigger) || !matchEvent(r.trigger, e)) continue;
      const cd = Math.max(0, Number(r.trigger.cooldownSec) || 0) * 1000;
      if (cd && t - (r.lastTriggeredAt || 0) < cd) { skipped += 1; continue; }
      const cap = Number(r.maxRunsPerDay) || 0;
      if (cap > 0 && runsToday(r.id, t) >= cap) { skipped += 1; continue; }
      const job = makeJob(r, "event", t, 0, t, e);
      jobs.push(job); trimJobs(); r.lastJobId = job.id; r.lastTriggeredAt = t; r.updatedAt = t;
      fired += 1;
    }
    if (fired) { persistRoutines(); persistJobs(); emit(); drain(); }
    return { ok: true, accepted: true, fired, skipped };
  }

  function cancelJob(id) {
    const job = findJob(id);
    if (!job) return { ok: false, error: "E_NOT_FOUND" };
    if (job.status === "queued") {
      job.status = "cancelled"; job.error = "E_CANCELLED"; job.finishedAt = nowMs();
      persistJobs(); emit(); return { ok: true };
    }
    if (running && running.job.id === id) {
      running.cancelled = true;
      try { running.controller.abort(); } catch { /* ignore */ }
      return { ok: true };
    }
    return { ok: false, error: "E_JOB_NOT_ACTIVE" };
  }

  /** F5：按域清理已结束的任务（活动中的任务不动）。 */
  function clearFinished() {
    const active = new Set(["queued", "running", "waiting_approval"]);
    const before = jobs.length;
    jobs = jobs.filter((j) => active.has(j.status));
    persistJobs(); emit();
    return { ok: true, removed: before - jobs.length, kept: jobs.length };
  }

  /** F5：清空事件去重账本（只影响幂等记忆，不动例程与任务）。 */
  function clearAutomation() {
    const n = automation.clear();
    return { ok: true, cleared: n };
  }

  function addTemplate(templateId) {
    const tpl = TEMPLATES.find((x) => x.id === templateId);
    if (!tpl) return { ok: false, error: "E_NOT_FOUND" };
    return add({ name: tpl.name, prompt: tpl.prompt, trigger: tpl.trigger, enabled: false });
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { try { tick(); } catch (e) { log(`[routines] tick 失败：${e.message}`); } }, tickMs);
    timer.unref?.();
    try { tick(); } catch (e) { log(`[routines] tick 失败：${e.message}`); }
    try { drain(); } catch (e) { log(`[routines] drain 失败：${e.message}`); }
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }
  function setNowForTest(fn) { if (typeof fn === "function") clock = fn; }

  return {
    start, stop, tick, drain, add, addTemplate, update, setEnabled, remove, runNow, runAdHoc, retryJob, emitEvent, cancelJob,
    clearFinished, clearAutomation,
    snapshot, listRoutines: () => routines.map(viewRoutine), listJobs: () => jobs.map(viewJob),
    setNowForTest, files: { routines: routinesFile, jobs: jobsFile, automation: path.join(dir, "automation.json") },
  };
}

module.exports = {
  MAX_ROUTINES, MAX_JOBS, DEFAULT_GRACE_MS, DEFAULT_BUDGET_MS, DEFAULT_MAX_TOOL_CALLS, DEFAULT_TICK_MS,
  TEMPLATES, triggerText, hhmm, normalizeTrigger, nextDailyAt, computeNextDue,
  normalizeRoutine, normalizeJob, normalizeAllowedTools, createRoutineManager,
  LEGACY_NULL_TOOL_SNAPSHOT,
};