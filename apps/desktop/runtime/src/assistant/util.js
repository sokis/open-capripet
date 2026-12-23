// util.js — 助理模块共用纯函数。全部无副作用、无 Electron 依赖，便于单测。
'use strict';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const round2 = (v) => Math.round(v * 100) / 100;
const pad2 = (n) => String(n).padStart(2, '0');

// "09:45" -> 585（分钟）。非法输入返回 null，绝不抛异常打断调度器。
function clockToMin(s) {
  if (typeof s !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

function minuteOfDay(date) {
  return date.getHours() * 60 + date.getMinutes();
}

// 跨午夜窗口（23:00–07:00）也要能命中，所以不能简单 from<=x<=to。
function inWindow(min, fromMin, toMin) {
  if (fromMin === toMin) return true;
  if (fromMin < toMin) return min >= fromMin && min < toMin;
  return min >= fromMin || min < toMin;
}

function dayKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function stamp(date) {
  return `${dayKey(date)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

let seq = 0;
function uid(prefix) {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

// 稳定指纹：同一封邮件/同一条通知重复投递时只算一次。
function fingerprint(parts) {
  const s = parts.filter((p) => p != null && p !== '').join('|');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function safeParse(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

// 把英文星期缩写/中文写入的 repeat 归一，未知值一律按 'none' 处理。
function normalizeRepeat(r) {
  const v = String(r || 'none').toLowerCase();
  if (['none', 'daily', 'weekdays', 'weekends'].includes(v)) return v;
  if (/^weekly:/.test(v)) return v;
  return 'none';
}

function repeatMatches(repeat, date, atMin) {
  const r = normalizeRepeat(repeat);
  const d = date.getDay();
  if (r === 'weekdays') return d >= 1 && d <= 5;
  if (r === 'weekends') return d === 0 || d === 6;
  if (r.startsWith('weekly:')) {
    const days = r.slice(7).split(',').map(Number).filter((n) => n >= 0 && n <= 6);
    return days.includes(d);
  }
  return true; // none / daily
}

// 返回一个事件在今天（或最近一个匹配日）的触发分钟；不匹配返回 null。
function occurrenceMin(event, date) {
  // ISO 一次性事件必须先判断：它长得不像 "HH:mm"，先走 clockToMin 会被判成非法。
  if (typeof event.at === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(event.at)) {
    const t = new Date(event.at);
    if (Number.isNaN(t.getTime())) return null;
    if (dayKey(t) !== dayKey(date)) return null;
    return t.getHours() * 60 + t.getMinutes();
  }
  const atMin = typeof event.at === 'number' ? event.at : clockToMin(event.at);
  if (atMin == null) return null;
  return repeatMatches(event.repeat, date, atMin) ? atMin : null;
}

module.exports = {
  clamp, round2, pad2, clockToMin, minuteOfDay, inWindow,
  dayKey, stamp, uid, fingerprint, safeParse,
  normalizeRepeat, repeatMatches, occurrenceMin
};
