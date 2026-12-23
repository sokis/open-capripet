// scene.js — 场景引擎。
//
// 输入（全部显式，便于单测与回放）：
//   now      Date          当前时间
//   cfg      object        defaults.json
//   events   array         日程事件
//   appHint  string        前台应用名（可为 null，权限不足时降级）
//   weather  object|null   归一化天气
//   manual   object|null   { scene, until } 用户手动覆盖，until 为毫秒时间戳
//   prev     object        { scene, since, scores } 上一次判定结果
//
// 输出：{ scene, confidence, reason, scores, changed, dwellBlocked }
//
// 稳定性设计：
//   1) 手动覆盖 > 日程 > 时间规则 > 应用线索 > 天气，优先级固定；
//   2) 加权打分而非 if/else 硬切，多个线索可以互相印证；
//   3) 迟滞 + 最短驻留：新场景必须明显更优且上一场景已待够 minDwellMs，
//      否则维持原场景，避免在 09:00 / 18:30 这类边界反复横跳。
'use strict';

const { clamp, round2, minuteOfDay, inWindow, clockToMin, occurrenceMin } = require('./util');

function matchesRule(rule, date) {
  const m = minuteOfDay(date);
  const from = clockToMin(rule.from), to = clockToMin(rule.to);
  if (from == null || to == null) return false;
  if (Array.isArray(rule.days) && !rule.days.includes(date.getDay())) return false;
  return inWindow(m, from, to);
}

function appScene(name, cfg) {
  if (!name) return null;
  const low = String(name).toLowerCase();
  for (const [scene, words] of Object.entries(cfg.appHints || {})) {
    for (const w of words) {
      if (low.includes(String(w).toLowerCase())) return scene;
    }
  }
  return null;
}

// 日程在 [at - leadMin, at + 25min] 区间内视为「正在发生」，给场景一个强线索。
function activeEvents(events, now, cfg) {
  const m = minuteOfDay(now);
  const out = [];
  for (const e of events || []) {
    if (e.enabled === false) continue;
    const at = occurrenceMin(e, now);
    if (at == null) continue;
    const lead = Number(e.leadMin ?? 10);
    if (m >= at - lead && m <= at + 25) out.push(e);
  }
  return out;
}

function scoreScenes({ now, cfg, events, appHint, weather }) {
  const scores = {};
  for (const k of Object.keys(cfg.scenes || {})) scores[k] = 0;

  for (const r of cfg.timeRules || []) {
    if (matchesRule(r, now) && scores[r.scene] != null) {
      scores[r.scene] += Number(r.weight) || 0;
    }
  }

  const as = appScene(appHint, cfg);
  if (as && scores[as] != null) {
    // 应用线索权重 0.85：能越过 sceneMargin(0.18) 把周末的 home 推成 social，
    // 又恰好不高于工作时段规则（也是 0.85，同分时按 scenes 顺序保留 work），
    // 避免上班时回一条消息就被判成娱乐。
    scores[as] += Number(cfg.settings?.appHintWeight ?? 0.85);
  }

  for (const e of activeEvents(events, now, cfg)) {
    if (e.scene && scores[e.scene] != null) scores[e.scene] += 0.55;
  }

  if (weather && weather.rain) {
    if (scores.home != null) scores.home += 0.08;
    if (scores.out != null) scores.out -= 0.04;
  }
  for (const k in scores) scores[k] = round2(clamp(scores[k], -1, 3));
  return { scores, appScene: as };
}

function resolveScene(input) {
  const { now, cfg, events = [], appHint = null, weather = null, manual = null, prev = null } = input;
  const { scores, appScene: hintScene } = scoreScenes({ now, cfg, events, appHint, weather });
  const margin = Number(cfg.settings?.sceneMargin ?? 0.18);
  const dwell = Number(cfg.settings?.minDwellMs ?? 180000);
  const base = (cfg.settings?.defaultScene) || 'home';

  // 1) 手动覆盖：最高优先级，带过期时间，避免用户切一次就永远锁死
  if (manual && manual.scene && cfg.scenes?.[manual.scene] && now.getTime() < Number(manual.until || 0)) {
    const scene = manual.scene;
    return {
      scene, confidence: 1, reason: '手动指定', scores,
      changed: !!prev && prev.scene !== scene,
      dwellBlocked: false,
      since: prev && prev.scene === scene ? prev.since : now.getTime()
    };
  }

  // 2) 取最高分；全 0（无规则命中）时回落到默认场景
  let best = base, bestScore = -Infinity;
  for (const [k, v] of Object.entries(scores)) {
    if (v > bestScore) { bestScore = v; best = k; }
  }
  if (bestScore <= 0) best = base;

  // 3) 迟滞： incumbent 有「主场优势」，新场景要明显更优才换
  const prevScene = prev && cfg.scenes?.[prev.scene] ? prev.scene : null;
  let scene = best;
  let dwellBlocked = false;
  let reason = hintScene === best ? '时间 + 应用线索' : '时间规则';

  if (prevScene && prevScene !== best) {
    const prevScore = scores[prevScene] ?? 0;
    const enough = bestScore >= prevScore + margin;
    const since = Number(prev.since || 0);
    const dwellOk = now.getTime() - since >= dwell;
    if (!enough) { scene = prevScene; reason = '迟滞保持'; }
    else if (!dwellOk) { scene = prevScene; dwellBlocked = true; reason = '最短驻留'; }
    else reason = '多线索切换';
  }

  return {
    scene,
    confidence: round2(clamp(bestScore, 0, 1)),
    reason, scores,
    changed: !!prev && prev.scene !== scene,
    dwellBlocked,
    since: prev && prev.scene === scene ? (prev.since || now.getTime()) : now.getTime()
  };
}

module.exports = { resolveScene, scoreScenes, activeEvents, matchesRule, appScene };
