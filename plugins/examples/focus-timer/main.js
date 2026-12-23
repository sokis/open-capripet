// 专注教练 2.0.0 —— W2 作者闭环参考插件。
// 演示：list + form 面板（focusPanel / addFocusTask）、plugin.settings 实时读取、
// plugin.storage 恢复、assistant.task 任务、plugin.timer 到点/休息提醒、托盘项与 5 个 Bot 工具。
// 只使用 QuickJS 沙箱提供的 ctx.*：没有 require / DOM / Node / setTimeout。
var SESSION_KEY = "session";
var BREAK_KEY = "breakEndsAt";
var TRAY_ID = "start";
var DEFAULT_TITLE = "专注";
var MAX_ITEMS = 20;

// 当前专注会话：{ taskId, title, startedAt, endsAt, durationMin }；无专注时为 null。
// taskId 为 null 表示“无任务专注”（标题固定为“专注”）。
var session = null;
// 休息提醒的绝对时间（毫秒）；0 表示没有。
var breakEndsAt = 0;
var focusTimer = 0;
var breakTimer = 0;
var trayAdded = false;

// ---------- 基础小工具 ----------

function now() {
  return Date.now();
}

/** 去控制字符、压空白、trim、截断；只用于纯文本标题。 */
function cleanLine(value, max) {
  var s = value === null || value === undefined ? "" : String(value);
  s = s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (s.length > max) s = s.slice(0, max);
  return s;
}

function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

/** 1–240 之类的整数分钟；非法返回 null。 */
function parseMinutes(raw, min, max) {
  if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") return null;
  var n = typeof raw === "number" ? raw : Number(raw);
  if (!isFinite(n) || n < min || n > max) return null;
  return Math.round(n);
}

// ---------- 设置（每次用时实时读取，不缓存） ----------

function rawFocusMinutes() {
  var v = ctx.settings.get("focusMinutes");
  if (typeof v === "string" && v !== "") return v;
  if (typeof v === "number" && isFinite(v)) return String(Math.round(v));
  return "25";
}

function settingFocusMinutes() {
  var n = parseMinutes(rawFocusMinutes(), 1, 240);
  return n === null ? 25 : n;
}

function settingBreakMinutes() {
  var v = ctx.settings.get("breakMinutes");
  var n = typeof v === "number" ? v : Number(v);
  if (!isFinite(n)) return 5;
  n = Math.round(n);
  if (n < 1) n = 1;
  if (n > 30) n = 30;
  return n;
}

function cheerOn() {
  // 宿主会把 true/false 规整后下发；缺省视为开启。
  return ctx.settings.get("cheer") !== false;
}

// ---------- 存储（只存 session 与 breakEndsAt 字符串；失败不影响主流程） ----------

function readStorage(key) {
  try {
    return ctx.storage.get(key);
  } catch (e) {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    ctx.storage.set(key, value);
    return true;
  } catch (e) {
    ctx.log("存储写入失败：" + String((e && e.message) || e));
    return false;
  }
}

function loadSession() {
  var raw = readStorage(SESSION_KEY);
  if (!raw) return null;
  try {
    var s = JSON.parse(raw);
    if (!s || typeof s !== "object") return null;
    if (typeof s.endsAt !== "number" || !isFinite(s.endsAt)) return null;
    var title = cleanLine(s.title, 80);
    if (!title) return null;
    var startedAt = typeof s.startedAt === "number" && isFinite(s.startedAt) ? s.startedAt : s.endsAt;
    var durationMin = typeof s.durationMin === "number" && isFinite(s.durationMin)
      ? Math.max(1, Math.round(s.durationMin)) : 25;
    return {
      taskId: typeof s.taskId === "string" && s.taskId ? s.taskId : null,
      title: title,
      startedAt: startedAt,
      endsAt: s.endsAt,
      durationMin: durationMin
    };
  } catch (e) {
    return null;
  }
}

function saveSession() {
  writeStorage(SESSION_KEY, session ? JSON.stringify(session) : "");
}

// ---------- 任务（ctx.task 是唯一真源；只读未完成任务） ----------

function listTaskSnapshots() {
  try {
    var list = ctx.task.list();
    return list && typeof list.length === "number" ? list : [];
  } catch (e) {
    return [];
  }
}

function openTasks() {
  var list = listTaskSnapshots();
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if (t && t.status === "open" && typeof t.id === "string" && typeof t.title === "string") out.push(t);
  }
  return out;
}

function findOpenTask(id) {
  if (!id) return null;
  var tasks = openTasks();
  for (var i = 0; i < tasks.length; i++) {
    if (tasks[i].id === id) return tasks[i];
  }
  return null;
}

function findOpenTaskByTitle(title) {
  var tasks = openTasks();
  for (var i = 0; i < tasks.length; i++) {
    if (tasks[i].title === title) return tasks[i];
  }
  return null;
}

function isCurrentTask(id) {
  return !!(session && session.taskId && session.taskId === id);
}

// ---------- 时间文案 ----------

function remainingMinutes(s) {
  var diff = s.endsAt - now();
  var n = Math.ceil(diff / 60000);
  return n < 1 ? 1 : n;
}

function formatClock(ts) {
  var d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  var today = new Date(now());
  var hm = pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  if (d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()) {
    return "今天 " + hm;
  }
  var tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (d.getFullYear() === tomorrow.getFullYear() && d.getMonth() === tomorrow.getMonth() && d.getDate() === tomorrow.getDate()) {
    return "明天 " + hm;
  }
  return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + hm;
}

function dueMeta(task) {
  if (typeof task.dueAt === "number" && isFinite(task.dueAt)) return formatClock(task.dueAt) + " 提醒";
  return "不限时";
}

// ---------- 托盘与定时器 ----------

function trayLabel() {
  return session ? "结束专注" : "开始专注";
}

function syncTray() {
  if (!trayAdded) return;
  try {
    ctx.tray.updateItem(TRAY_ID, { label: trayLabel() });
  } catch (e) {
    ctx.log("托盘标签更新失败：" + String((e && e.message) || e));
  }
}

function clearFocusTimer() {
  if (!focusTimer) return;
  try {
    ctx.timer.clear(focusTimer);
  } catch (e) { /* 定时器可能已触发 */ }
  focusTimer = 0;
}

function clearBreakTimer() {
  if (!breakTimer) return;
  try {
    ctx.timer.clear(breakTimer);
  } catch (e) { /* 同上 */ }
  breakTimer = 0;
}

/** 清掉休息提醒状态（开始新专注、提前结束专注时调用）。 */
function clearBreak() {
  clearBreakTimer();
  breakEndsAt = 0;
  if (readStorage(BREAK_KEY)) writeStorage(BREAK_KEY, "");
}

function armFocusTimer(ms) {
  clearFocusTimer();
  try {
    focusTimer = ctx.timer.after(Math.max(1000, Math.floor(ms)), onFocusTimer);
  } catch (e) {
    focusTimer = 0;
    ctx.log("专注定时器创建失败：" + String((e && e.message) || e));
  }
}

function armBreakTimer(ms) {
  clearBreakTimer();
  try {
    breakTimer = ctx.timer.after(Math.max(1000, Math.floor(ms)), onBreakTimer);
  } catch (e) {
    breakTimer = 0;
    ctx.log("休息定时器创建失败：" + String((e && e.message) || e));
  }
}

// ---------- 核心状态迁移 ----------

/** 自然到点：清 session、按设置冒泡、按 breakMinutes 安排休息提醒；不自动完成任务。 */
function endFocusNaturally() {
  clearFocusTimer();
  session = null;
  saveSession();
  syncTray();
  if (cheerOn()) ctx.pet.bubble("专注结束，起来走两步", { tone: "warn" });
  scheduleBreak();
}

function scheduleBreak() {
  clearBreakTimer();
  var minutes = settingBreakMinutes();
  var endsAt = now() + minutes * 60000;
  breakEndsAt = endsAt;
  writeStorage(BREAK_KEY, String(endsAt));
  armBreakTimer(endsAt - now());
}

function onFocusTimer() {
  focusTimer = 0;
  if (!session) return;
  var remaining = session.endsAt - now();
  // ctx.timer.after 会把超长延时夹到 24h；恢复的 session 若更远，到点后再续一程。
  if (remaining > 500) {
    armFocusTimer(remaining);
    return;
  }
  endFocusNaturally();
}

function onBreakTimer() {
  breakTimer = 0;
  if (!breakEndsAt) return;
  var remaining = breakEndsAt - now();
  if (remaining > 500) {
    armBreakTimer(remaining);
    return;
  }
  breakEndsAt = 0;
  writeStorage(BREAK_KEY, "");
  if (cheerOn()) ctx.pet.bubble("休息结束，回来继续", { tone: "calm" });
}

/** 开始专注：taskId / title / 都不带（无任务会话，标题“专注”）。 */
function doStart(p) {
  if (session) return { ok: false, error: "已经在专注中，先结束当前专注" };

  var durationMin;
  if (p.durationMin === undefined || p.durationMin === null || p.durationMin === "") {
    durationMin = settingFocusMinutes();
  } else {
    durationMin = parseMinutes(p.durationMin, 1, 240);
    if (durationMin === null) return { ok: false, error: "专注时长需为 1–240 分钟" };
  }

  var taskId = null;
  var title = "";
  var rawTaskId = typeof p.taskId === "string" ? p.taskId.trim() : "";
  if (rawTaskId) {
    var found = findOpenTask(rawTaskId);
    if (!found) return { ok: false, error: "找不到未完成的任务" };
    taskId = found.id;
    title = found.title;
  } else {
    var wanted = cleanLine(p.title, 80);
    if (wanted) {
      title = wanted;
      var same = findOpenTaskByTitle(wanted);
      if (same) {
        taskId = same.id;
      } else {
        var createdId = ctx.task.add({ title: wanted });
        if (!createdId) return { ok: false, error: "任务创建失败（可能已达到 50 条未完成上限）" };
        taskId = createdId;
      }
    } else {
      title = DEFAULT_TITLE;
    }
  }

  var startedAt = now();
  var endsAt = startedAt + durationMin * 60000;
  session = { taskId: taskId, title: title, startedAt: startedAt, endsAt: endsAt, durationMin: durationMin };
  saveSession();
  clearBreak();
  armFocusTimer(endsAt - startedAt);
  syncTray();

  if (cheerOn()) {
    var bubble = taskId
      ? ("专注开始：" + title + "，" + durationMin + " 分钟后提醒你")
      : ("专注开始，" + durationMin + " 分钟后提醒你");
    ctx.pet.bubble(bubble, { tone: "calm" });
  }

  var message = taskId
    ? ("已开始专注「" + title + "」，" + durationMin + " 分钟后提醒你")
    : ("已开始专注，" + durationMin + " 分钟后提醒你");
  return { ok: true, message: message };
}

/** 提前结束专注：不排休息提醒。 */
function doFinish() {
  if (!session) return { ok: false, error: "当前没有进行中的专注" };
  var title = session.title;
  clearFocusTimer();
  clearBreak();
  session = null;
  saveSession();
  syncTray();
  if (cheerOn()) ctx.pet.bubble("已结束专注，辛苦了", { tone: "calm" });
  return { ok: true, message: "已结束专注「" + title + "」" };
}

function doAddFocusTask(p) {
  var title = cleanLine(p.title, 80);
  if (!title) return { ok: false, error: "请填写任务标题" };

  var input = { title: title };
  var rawDue = p.dueMin;
  if (rawDue !== undefined && rawDue !== null && rawDue !== "") {
    var dueMin = parseMinutes(rawDue, 1, 1440);
    if (dueMin === null) return { ok: false, error: "提醒时间需为 1–1440 分钟" };
    input.dueMin = dueMin;
  }

  var id = ctx.task.add(input);
  if (!id) return { ok: false, error: "任务创建失败（可能已达到 50 条未完成上限）" };

  var startNow = p.startNow === true;
  if (startNow && !session) {
    var started = doStart({ taskId: id });
    if (started.ok) {
      var minutes = session ? session.durationMin : settingFocusMinutes();
      return { ok: true, message: "已创建任务「" + title + "」并开始专注，" + minutes + " 分钟后提醒你" };
    }
    return { ok: true, message: "已创建任务「" + title + "」；" + started.error };
  }
  if (startNow && session) {
    return { ok: true, message: "已创建任务「" + title + "」；当前正在专注，结束后再开始" };
  }
  return { ok: true, message: "已创建任务「" + title + "」" };
}

function doComplete(p) {
  var taskId = typeof p.taskId === "string" ? p.taskId.trim() : "";
  var task = findOpenTask(taskId);
  if (!task) return { ok: false, error: "找不到未完成的任务" };
  var wasCurrent = isCurrentTask(taskId);
  var title = task.title;
  ctx.task.complete(taskId);
  if (wasCurrent) {
    // 完成当前专注任务 = 同时结束专注；不排休息提醒、不额外冒泡。
    clearFocusTimer();
    clearBreak();
    session = null;
    saveSession();
    syncTray();
  }
  return { ok: true, message: "已完成「" + title + "」" };
}

// ---------- list 面板与状态 ----------

function summaryNow() {
  if (session) {
    return "正在专注「" + session.title + "」 · 还剩 " + remainingMinutes(session) + " 分钟";
  }
  var tasks = openTasks();
  if (tasks.length > 0) {
    return "共 " + tasks.length + " 个待专注任务；默认时长 " + settingFocusMinutes() + " 分钟";
  }
  return "还没有专注任务，去「新任务」创建一个吧";
}

function actionsFor(taskId, current) {
  if (current) {
    // 按门禁/契约：当前项固定 finish + complete（不带 confirm）。
    return [
      { id: "finish", label: "结束", command: "finishFocus", payload: {}, danger: false },
      { id: "complete", label: "完成", command: "completeFocusTask", payload: { taskId: taskId }, danger: false }
    ];
  }
  return [
    { id: "start", label: "开始", command: "startFocus", payload: { taskId: taskId }, danger: false },
    { id: "complete", label: "完成", command: "completeFocusTask", payload: { taskId: taskId }, danger: false }
  ];
}

function buildPanel() {
  var tasks = openTasks();
  var currentItems = [];
  var otherItems = [];
  for (var i = 0; i < tasks.length; i++) {
    var t = tasks[i];
    var current = isCurrentTask(t.id);
    var item = {
      id: t.id,
      title: t.title,
      meta: current ? ("还剩 " + remainingMinutes(session) + " 分钟") : dueMeta(t),
      badge: current ? "进行中" : "待专注",
      actions: actionsFor(t.id, current)
    };
    if (current) currentItems.push(item);
    else otherItems.push(item);
  }
  // 当前专注项永远排最前，避免任务多时被 20 条上限截掉；其余按宿主创建顺序。
  var items = currentItems.concat(otherItems);
  if (items.length > MAX_ITEMS) items = items.slice(0, MAX_ITEMS);
  return {
    ok: true,
    summary: summaryNow(),
    empty: "还没有专注任务。切到「新任务」写一个，或在对话里让 Bot 帮你加。",
    items: items
  };
}

function buildStatus() {
  var tasks = openTasks();
  var list = [];
  for (var i = 0; i < tasks.length; i++) {
    var t = tasks[i];
    list.push({
      id: t.id,
      title: t.title,
      dueAt: typeof t.dueAt === "number" && isFinite(t.dueAt) ? t.dueAt : null,
      current: isCurrentTask(t.id)
    });
  }
  return {
    ok: true,
    summary: summaryNow(),
    active: session ? {
      taskId: session.taskId,
      title: session.title,
      startedAt: session.startedAt,
      endsAt: session.endsAt,
      durationMin: session.durationMin
    } : null,
    tasks: list,
    // focusMinutes 是 select 设置，按宿主规整后的原始字符串返回（如 "45"）；breakMinutes 是 number。
    settings: {
      focusMinutes: rawFocusMinutes(),
      breakMinutes: settingBreakMinutes()
    }
  };
}

// ---------- 命令注册（全部同步、返回可 JSON 序列化的纯对象） ----------

function registerCommand(name, handler) {
  ctx.commands.on(name, function (raw) {
    var payload = {};
    if (typeof raw === "string" && raw) {
      try {
        payload = JSON.parse(raw);
      } catch (e) {
        payload = {};
      }
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) payload = {};
    try {
      var out = handler(payload);
      return out && typeof out === "object" ? out : { ok: false, error: "操作失败" };
    } catch (e) {
      ctx.log("命令 " + name + " 异常：" + String((e && e.message) || e));
      return { ok: false, error: "操作失败：" + String((e && e.message) || e) };
    }
  });
}

function onTrayClick() {
  if (session) doFinish();
  else doStart({});
}

// ---------- 启动：恢复 storage、挂托盘、注册命令与清理 ----------

function restoreState() {
  session = loadSession();

  var rawBreak = readStorage(BREAK_KEY);
  var parsedBreak = 0;
  if (rawBreak) {
    var n = Number(rawBreak);
    if (isFinite(n) && n > now()) parsedBreak = n;
  }
  breakEndsAt = parsedBreak;

  if (session && session.endsAt <= now()) {
    // 已过期：清 session，不自动冒泡。
    session = null;
    saveSession();
  }

  if (session) {
    // 进行中的专注优先；休息提醒只在没有专注时有意义。
    breakEndsAt = 0;
    if (rawBreak) writeStorage(BREAK_KEY, "");
    armFocusTimer(session.endsAt - now());
    return;
  }

  if (breakEndsAt > now()) {
    if (cheerOn()) {
      armBreakTimer(breakEndsAt - now());
    } else {
      // 没有气泡就不恢复提醒（cheer 关闭时休息提醒静默）。
      breakEndsAt = 0;
      if (rawBreak) writeStorage(BREAK_KEY, "");
    }
  } else {
    breakEndsAt = 0;
    if (rawBreak) writeStorage(BREAK_KEY, "");
  }
}

restoreState();

try {
  ctx.tray.addItem({ id: TRAY_ID, label: trayLabel(), onClick: onTrayClick });
  trayAdded = true;
} catch (e) {
  ctx.log("托盘项创建失败：" + String((e && e.message) || e));
}

registerCommand("focusPanel", function () { return buildPanel(); });
registerCommand("addFocusTask", function (p) { return doAddFocusTask(p); });
registerCommand("startFocus", function (p) { return doStart(p); });
registerCommand("finishFocus", function () { return doFinish(); });
registerCommand("focusStatus", function () { return buildStatus(); });
registerCommand("completeFocusTask", function (p) { return doComplete(p); });

ctx.onDispose(function () {
  clearFocusTimer();
  clearBreakTimer();
  if (trayAdded) {
    try {
      ctx.tray.removeItem(TRAY_ID);
    } catch (e) { /* 停用/卸载时托盘可能已重建 */ }
    trayAdded = false;
  }
});
