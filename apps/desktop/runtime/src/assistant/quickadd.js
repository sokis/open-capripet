// quickadd.js — 自然语言快速提醒解析。
//
// 输入一句话（托盘 / 面板直接输入），产出一条一次性日程事件的 ISO 触发时间。
// 纯函数、now 可注入，保证同一句子在自测与线上解析结果完全一致。
//
// 支持的表达（按匹配优先级）：
//   1. 相对时长     「40分钟后…」「半小时后…」「2小时后…」
//   2. 明早/明晚    「明早9点…」「明晚8点半…」
//   3. 日期 + 时刻  「今天/明天/后天 + (早上/上午/中午/下午/晚上)? + H点(:MM)(半)?」
//   4. 星期 + 时刻  「(下)周三 3点半…」「周五 18:20 …」（只说星期默认 9 点）
//   5. 裸时刻       「9点…」「14:30 …」（已过则顺延到明天）
// 时间词从原句剥离，剩下的话作为提醒标题；标题为空算解析失败，绝不生成空标题事件。
'use strict';

const CN_DIGIT = { 零: 0, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

// 中文数量词 → 数值：支持 「一/两/二…十」 与 「十/二十/十五」。
function cnNum(tok) {
  if (!tok) return null;
  if (/^\d+(\.\d+)?$/.test(tok)) return Number(tok);
  if (tok === '半') return 0.5;
  if (!/^[零一两二三四五六七八九十]+$/.test(tok)) return null;
  if (tok === '十') return 10;
  const m = /^([零一两二三四五六七八九]?)十([零一两二三四五六七八九]?)$/.exec(tok);
  if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0);
  if (tok.length === 1) return CN_DIGIT[tok];
  let sum = 0;
  for (const ch of tok) { const v = CN_DIGIT[ch]; if (v == null) return null; sum = sum * 10 + v; }
  return sum;
}

const pad2 = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:00`;
const fmtClock = (h, min) => `${pad2(h)}:${pad2(min)}`;

// 时段前缀 → 小时修正；返回 -1 表示无效组合（如「上午15点」）。
const PERIOD = {
  凌晨: (h) => (h >= 0 && h <= 6 ? h : -1),
  早上: (h) => (h >= 5 && h <= 11 ? h : -1),
  上午: (h) => (h >= 5 && h <= 11 ? h : -1),
  中午: (h) => (h === 11 || h === 12 ? 12 : -1),
  午后: (h) => (h > 0 && h < 6 ? 12 + h : -1),
  下午: (h) => (h > 0 && h < 12 ? 12 + h : h === 12 ? 12 : -1),
  傍晚: (h) => (h >= 5 && h <= 7 ? 12 + h : -1),
  晚上: (h) => (h > 0 && h < 12 ? 12 + h : h === 12 ? 24 : -1)   // 「晚上12点」= 午夜
};

// 「时段 + H点(半|MM)」 → { h, min }。时段可省略。
function matchClock(period, hTok, minTok) {
  const h = cnNum(hTok);
  if (h == null || !Number.isInteger(h) || h < 0 || h > 23) return null;
  let hh = h;
  if (period) {
    const f = PERIOD[period];
    if (!f) return null;
    const adj = f(h);
    if (adj == null || adj < 0) return null;
    hh = adj;
  }
  let min = 0;
  if (minTok === '半') min = 30;
  else if (minTok) { min = Number(minTok); if (min > 59) return null; }
  return { h: hh, min };
}

function addDays(now, days, h, min) {
  const d = new Date(now.getTime());
  d.setDate(d.getDate() + days);
  d.setHours(h, min, 0, 0);
  return d;
}

function prettyDate(t, prefix) {
  const p = prefix || '';
  return `${p}${pad2(t.getMonth() + 1)}-${pad2(t.getDate())} ${fmtClock(t.getHours(), t.getMinutes())}`;
}

// 剥离时间词 → 标题；去残留分隔符；空标题报错而不是生成空事件。
function finish(strip, matched, ms, pretty) {
  let title = strip.replace(matched, ' ')
    .replace(/^[\s，,。.·\-—:：]+/, '')
    .replace(/[\s，,。.·\-—:：]+$/, '')
    .trim();
  if (!title) return { ok: false, error: 'no-title', hint: '时间有了，但没写要提醒什么' };
  if (title.length > 60) title = title.slice(0, 60);
  return { ok: true, ms, iso: isoOf(new Date(ms)), title, pretty };
}

const WEEK = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
// 目标星期相对今天的天数（0=今天）。「下周X」从下周一数起；超过 14 天返回 null。
function dayToWeekday(now, wd, nextWeek) {
  const cur = now.getDay();
  let diff;
  if (nextWeek) {
    const toNextMonday = ((8 - cur) % 7) || 7;
    diff = toNextMonday + ((wd + 6) % 7);
  } else {
    diff = (wd - cur + 7) % 7;
  }
  return diff <= 14 ? diff : null;
}

// 解析入口。返回 { ok, iso, title, pretty, ms } 或 { ok:false, error, hint }。
function parse(input, now = new Date()) {
  const text = String(input || '').trim().replace(/\s+/g, ' ');
  if (!text) return { ok: false, error: 'empty' };
  const strip = text.replace(/^提醒我[^，。,.：:]*?[，, ]?/, '');

  // --- 1) 相对时长 ---
  let m = /((?:\d+|[一两二三四五六七八九十]+)\s*(?:个)?)\s*(?:分钟|分)后/.exec(strip);
  if (m) {
    const v = cnNum(m[1].replace(/[\s个]/g, ''));
    if (v != null) return finish(strip, m[0], now.getTime() + Math.round(v) * 60000, `${Math.round(v)} 分钟后`);
  }
  if ((m = /(半)(个)?(小时)后/.exec(strip))) {
    return finish(strip, m[0], now.getTime() + 30 * 60000, '半小时后');
  }
  m = /((?:\d+|[一两二三四五六七八九十]+)\s*(?:个)?)\s*(?:小时|钟头)后/.exec(strip);
  if (m) {
    const v = cnNum(m[1].replace(/[\s个]/g, ''));
    if (v != null) return finish(strip, m[0], now.getTime() + Math.round(v * 60) * 60000, `${Math.round(v)} 小时后`);
  }

  // --- 2) 明早 / 明晚 / 明中午（日期与时段合写） ---
  // 只处理这三个合写词：「后天上午…」交给分支 3，否则 exec 会在「大后天」里从句中
  // 抢走「后天上午」，把标题拆出一个孤零零的「大」。
  m = /(明早|明晚|明中午)\s*(\d{1,2}|[一两二三四五六七八九十]+)\s*(?:点\s*(半|\d{2})?|: ?(\d{2}))?/.exec(strip);
  if (m) {
    const day = 1;
    const per = { 明早: '上午', 明晚: '晚上', 明中午: '中午' }[m[1]];
    const minTok = m[3] === '半' ? '半' : (m[4] || m[3] || '');
    const c = matchClock(per, m[2], minTok);
    if (c) {
      const t = addDays(now, day, c.h, c.min);
      return finish(strip, m[0], t.getTime(), prettyDate(t, ''));
    }
  }

  // --- 3) 日期 + 时刻 ---
  m = /(大后天|后天|明天|今天|今晚)\s*(?:(凌晨|早上|上午|中午|午后|下午|傍晚|晚上)\s*)?(\d{1,2}|[一两二三四五六七八九十]+)\s*(?:点|:\s*)(半|\d{2})?/.exec(strip);
  if (m) {
    const day = { 今天: 0, 今晚: 0, 明天: 1, 后天: 2, 大后天: 3 }[m[1]];
    const period = m[2] || (m[1] === '今晚' ? '晚上' : '');
    const c = matchClock(period, m[3], m[4] || '');
    if (c) {
      const t = addDays(now, day, c.h, c.min);
      // 「今天8点」已过 → 明确报错，不静默顺延（半夜设早八点会变成今晚）
      if (day === 0 && t.getTime() <= now.getTime()) {
        return { ok: false, error: 'time-passed', hint: `今天 ${fmtClock(c.h, c.min)} 已经过去了，试试「明天」？` };
      }
      return finish(strip, m[0], t.getTime(), prettyDate(t, m[1] === '今天' || m[1] === '今晚' ? m[1] : ''));
    }
  }

  // --- 4) 星期 + 时刻（时刻可省，默认 9:00） ---
  // 组：1=下周? 2=星期 3=时段 4=小时 5=分钟
  m = /(下?)(?:周|星期|礼拜)([一二三四五六日天])\s*(?:(凌晨|早上|上午|中午|午后|下午|傍晚|晚上)\s*)?(\d{1,2}|[一两二三四五六七八九十]+)?\s*(?:点|:\s*)?(半|\d{2})?/.exec(strip);
  if (m) {
    const wd = WEEK[m[2]];
    const nextWeek = !!m[1];
    const hTok = m[4];
    const minTok = m[5] || '';
    const c = hTok ? matchClock(m[3] || '', hTok, minTok) : { h: 9, min: 0 };
    if (c) {
      let day = dayToWeekday(now, wd, nextWeek);
      let t = day == null ? null : addDays(now, day, c.h, c.min);
      // 今天已过 → 自动顺延到下周（「周三 8 点」晚上才说，就该是下周三）
      if (t && t.getTime() <= now.getTime()) {
        day = dayToWeekday(now, wd, true);
        t = day == null ? null : addDays(now, day, c.h, c.min);
      }
      if (t) return finish(strip, m[0], t.getTime(), prettyDate(t, nextWeek ? '下周' : ''));
    }
  }

  // --- 5a) 裸 HH:MM ---
  m = /(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/.exec(strip);
  if (m) {
    const c = matchClock('', m[1], m[2]);
    if (c) {
      let t = addDays(now, 0, c.h, c.min);
      let day = 0;
      if (t.getTime() <= now.getTime()) { day = 1; t = addDays(now, 1, c.h, c.min); }
      return finish(strip, m[0], t.getTime(), prettyDate(t, day === 1 ? '明天 ' : ''));
    }
  }

  // --- 5b) 裸 H点(半|MM)，可带时段前缀 ---
  m = /(?:^|\s)(凌晨|早上|上午|中午|午后|下午|傍晚|晚上)?\s*(\d{1,2}|[一两二三四五六七八九十]+)点(半|\d{2})?(?!\d)/.exec(strip);
  if (m) {
    const c = matchClock(m[1] || '', m[2], m[3] || '');
    if (c) {
      let t = addDays(now, 0, c.h, c.min);
      let day = 0;
      if (t.getTime() <= now.getTime()) { day = 1; t = addDays(now, 1, c.h, c.min); }
      return finish(strip, m[0], t.getTime(), prettyDate(t, day === 1 ? '明天 ' : ''));
    }
  }

  return { ok: false, error: 'no-time-found', hint: '没认出时间，试试「40分钟后」「明天9点半」「周五 18:00」' };
}

module.exports = { parse, _test: { cnNum, matchClock, addDays, dayToWeekday, PERIOD } };
