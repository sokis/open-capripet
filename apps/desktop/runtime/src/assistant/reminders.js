// reminders.js — 主动提醒调度。
//
// 唯一入口 evaluate()，纯函数；同样的输入永远得到同样的候选列表（便于门禁回放）。
//
// 触发源（优先级从高到低）：
//   urgent  通知到点重弹（snooze 唤醒）
//   event   日程事件，命中 [at - leadMin, at + 5min] 窗口才触发，不补发迟到提醒
//   rule    场景规则：驻留时长 / CPU 持续忙 / 定点时刻 / 天气条件
//           以及跨场景节律（喝水、起身）：scene 写数组或 "*"，按「上次提醒 / 本次启动」
//           起算，不随场景切换重置——久坐和缺水本来就不该被一次切窗口洗掉。
//
// 抑制门（按顺序，任一命中即丢弃）：
//   总开关 → 安静模式 → 免打扰时段 → 场景安静级别 → 情绪可打断级别
// 所有抑制都写 reason，日志可审计「为什么没弹」。
'use strict';

const { dayKey, minuteOfDay, clockToMin, occurrenceMin, fingerprint } = require('./util');
const { interruptLevel } = require('./emotion');

const PRIO = { low: 0, normal: 1, high: 2, urgent: 3 };
const prioOf = (p) => (PRIO[p] ?? 1);

function quietNow(now, hours) {
  if (!Array.isArray(hours) || hours.length !== 2) return false;
  const h = now.getHours();
  const [a, b] = hours;
  return a < b ? (h >= a && h < b) : (h >= a || h < b);
}

function gate({ now, cfg, scene, emotionState, settings }, prio) {
  // 调用方常直接传 'normal'/'high' 字符串，必须归一成数值，
  // 否则 'normal' < 3 恒为 false，所有免打扰门会静默失效。
  const p = typeof prio === 'string' ? prioOf(prio) : prio;
  const s = settings || {};
  if (cfg.settings?.enabled === false) return 'assistant-disabled';
  if (s.enabled === false) return 'assistant-disabled';
  if (s.reminders === false) return 'reminders-off';
  if (s.quiet === true && p < PRIO.urgent) return 'quiet-mode';
  if (quietNow(now, s.quietHours || cfg.settings?.quietHours) && p < PRIO.urgent) return 'quiet-hours';
  const sq = Number((cfg.scenes?.[scene] || {}).quiet ?? 0);
  if (sq >= 2 && p < PRIO.urgent) return 'scene-rest';
  if (sq >= 1 && p < PRIO.high) return 'scene-low-interrupt';
  const il = interruptLevel(emotionState, cfg);
  if (il === 0 && p < PRIO.urgent) return 'emotion-low';
  if (il === 1 && p < PRIO.high && p !== PRIO.normal) return 'emotion-busy';
  return null;
}

function makeReminder({ id, key, title, body, kind, prio, scene, actions, now, source, extra = {} }) {
  return {
    // id 由 key 派生：同样的输入跨进程/跨次运行也得到同一张卡片。
    id: id || `${kind}-${fingerprint([key])}`,
    key,
    fp: key,
    kind,                 // 'event' | 'rule' | 'notification'
    source,
    title,
    body,
    priority: prio,
    rank: prioOf(prio),
    scene,
    actions: actions || ['done', 'dismiss'],
    receivedAt: now.getTime(),
    status: 'pending',
    wakeAt: 0,
    snoozeCount: 0,
    history: [],
    ...extra
  };
}

function evaluate(input) {
  const {
    now, cfg, events = [], scene = 'home', sceneSince = now.getTime(),
    emotionState, weather = null, sys = {}, settings = {},
    fired = {}, notifications = [], sessionMin = 0, userRules = []
  } = input;
  const min = minuteOfDay(now);
  const candidates = [];
  const suppressed = [];
  const newKeys = [];
  const today = dayKey(now);
  const ms = now.getTime();
  const sceneAgeMin = Math.max(0, (ms - sceneSince) / 60000);
  const busyMin = Math.max(0, Number(sys.busyForMs || 0) / 60000);
  // 本次启动已经跑了多久：跨场景节律没有「场景驻留」可依赖，就拿它当第一轮的锚点。
  const sessionAgeMin = Math.max(0, Number(sessionMin) || 0);

  const consider = (r) => {
    const why = gate({ now, cfg, scene, emotionState, settings }, r.priority);
    if (why) { suppressed.push({ key: r.key, reason: why }); return; }
    candidates.push(r);
    newKeys.push(r.key);
  };

  // --- 1) snooze 到点的通知：最高优先，不占用规则冷却 ---
  for (const n of notifications) {
    if (n.status !== 'snoozed' || !n.wakeAt || n.wakeAt > ms) continue;
    const key = `wake:${n.id}:${n.wakeAt}`;
    if (fired[key]) continue;
    consider(makeReminder({
      id: n.id, key, kind: 'notification', source: n.source,
      title: n.title, body: n.body, prio: 'high', scene,
      actions: n.actions, now,
      extra: { url: n.url, mailto: n.mailto, filePath: n.filePath, reentry: true }
    }));
  }

  // --- 2) 日程事件：只在窗口内触发，按「事件 id + 日期」去重 ---
  for (const e of events) {
    if (e.enabled === false) continue;
    const at = occurrenceMin(e, now);
    if (at == null) continue;
    const lead = Math.max(0, Number(e.leadMin ?? 10));
    if (min < at - lead || min > at + 5) continue;
    const key = `evt:${e.id}:${today}`;
    if (fired[key]) continue;
    consider(makeReminder({
      key, kind: 'event', source: 'calendar',
      title: `${e.title} · ${lead > 0 ? lead + ' 分钟后' : '现在'}`,
      body: e.body || '日程时间到了。',
      prio: e.priority || 'normal', scene: e.scene || scene,
      actions: e.actions || ['done', 'snooze'], now,
      extra: { url: e.url, mailto: e.mailto, filePath: e.filePath, eventId: e.id }
    }));
  }

  // --- 3) 场景规则 + 跨场景节律 ---
  const rules = [...(cfg.reminderRules || []), ...(Array.isArray(userRules) ? userRules : [])];
  for (const r of rules) {
    // 用户规则：days 是「周几」白名单；everyMin 是间隔提醒（不需要驻留时长）。
    if (Array.isArray(r.days) && r.days.length && !r.days.includes(now.getDay())) continue;
    const everyMin = Number(r.everyMin) || 0;
    const ruleScenes = r.scene == null ? [scene] : (Array.isArray(r.scene) ? r.scene : [r.scene]);
    if (!ruleScenes.includes('*') && !ruleScenes.includes(scene)) continue;
    // 多场景数组或 "*" 表示「多个场景共享一条节律」：喝水/起身不该因为切到另一个场景就重新计时。
    // 单元素数组仍按原场景规则看驻留时长，避免写法变化偷偷改语义。
    const sceneAgnostic = ruleScenes.includes('*') || (Array.isArray(r.scene) && r.scene.length > 1) || everyMin > 0;
    const cool = Number(everyMin ? everyMin : (r.cooldownMin ?? 60)) * 60000;
    const last = Number(fired[`rule:${r.id}`] || 0);
    if (last && ms - last < cool) continue;      // 冷却先看，避免再算条件
    const ageMin = sceneAgnostic
      ? (last ? (ms - last) / 60000 : sessionAgeMin)
      : sceneAgeMin;
    if (r.afterMin != null && ageMin < Number(r.afterMin)) continue;
    if (r.busyMin != null && busyMin < Number(r.busyMin)) continue;
    if (r.weather === 'rain' && !(weather && weather.rain)) continue;
    if (r.at != null) {
      const t = clockToMin(r.at);
      if (t == null || Math.abs(min - t) > 1) continue;
    }
    const key = `rule:${r.id}:${today}:${Math.floor(ms / Math.max(1, cool))}`;
    if (fired[key]) continue;
    consider(makeReminder({
      key, kind: 'rule', source: r.id,
      title: r.title, body: r.body,
      prio: r.priority || 'normal', scene,
      actions: r.actions || ['done', 'dismiss'], now,
      extra: r.pet ? { pet: r.pet } : {}
    }));
    newKeys.push(`rule:${r.id}`);   // 冷却键记当前时间
  }

  candidates.sort((a, b) => b.rank - a.rank || a.key.localeCompare(b.key));
  return { candidates, suppressed, newKeys, checkedAt: ms };
}

// 把候选真正落地成 fired 记录；服务层在「真的展示了卡片」之后调用，避免弹窗失败却算已提醒。
function commit(fired, reminder, now) {
  const next = { ...fired };
  next[reminder.key] = now.getTime();
  if (reminder.kind === 'rule') next[`rule:${reminder.source}`] = now.getTime();
  return next;
}

module.exports = { evaluate, commit, gate, quietNow, prioOf, PRIO, makeReminder };
