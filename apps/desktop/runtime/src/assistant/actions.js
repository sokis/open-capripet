// actions.js — 「带我完成后续处理」的状态机。
//
// item 状态：pending → opened → done / snoozed → (到点) pending → done / dismissed
//   open_url / open_mail / open_file  先执行动作，再把卡片切到「处理完了吗」的追问态
//   done                             结束并给情绪正反馈（signal: completed）
//   snooze                           写入 wakeAt，由提醒调度器到点重新弹出
//   dismiss                          结束，给弱负反馈（signal: dismissed）
//
// 执行副作用全部通过 ctx 注入（open / openPanel / addEvent / log），
// 因此模块本身纯函数、可在自测里完整回放。
'use strict';

const path = require('path');
const { clamp } = require('./util');

const TERMINAL = new Set(['done', 'dismissed']);

// 外部通知内容不可信：只允许安全 scheme / 绝对路径，错误目标一律不执行。
function isSafeTarget(type, target) {
  const t = String(target == null ? '' : target).trim();
  if (!t) return false;
  if (type === 'open_file') {
    if (t.includes('\0') || t.startsWith('~') || !path.isAbsolute(t)) return false;
    if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return false;   // file:// 等 scheme 形式
    return true;
  }
  let u;
  try { u = new URL(t); } catch { return false; }
  if (type === 'open_url') return u.protocol === 'http:' || u.protocol === 'https:';
  if (type === 'open_mail') return u.protocol === 'mailto:';
  return false;
}

function resolveActions(item, cfg) {
  const labels = cfg.actionLabels || {};
  const names = Array.isArray(item.actions) && item.actions.length
    ? item.actions
    : ['done', 'dismiss'];
  return names.map((a) => {
    const type = typeof a === 'string' ? a : a.type;
    const value = typeof a === 'string' ? undefined : a.value;
    return {
      type,
      label: (typeof a === 'object' && a.label) || labels[type] || type,
      value
    };
  });
}

// 打开类动作需要目标；没有目标时按钮自动隐藏，避免点了没反应。
function actionTarget(type, action, item) {
  if (type === 'open_file') return action.value || item.filePath;
  if (type === 'open_mail') return action.value || item.mailto || item.url;
  return action.value || item.url;
}

function availableActions(item, cfg) {
  return resolveActions(item, cfg).filter((a) => {
    if (['open_url', 'open_file', 'open_mail'].includes(a.type)) {
      return isSafeTarget(a.type, actionTarget(a.type, a, item));
    }
    return true;
  });
}

function runAction(item, action, ctx, cfg, now) {
  const t = typeof action === 'string' ? action : action.type;
  const value = typeof action === 'string' ? undefined : action.value;
  const ts = now.getTime ? now.getTime() : Number(now);
  // 记下动作前的状态，撤销时原样恢复。
  const prev = {
    status: item.status, wakeAt: item.wakeAt, snoozeCount: item.snoozeCount,
    actions: item.actions, completedAt: item.completedAt,
  };
  const next = { ...item, history: [...(item.history || []), { at: ts, action: t, prev }] };
  let signal = null, message = '', ok = true;

  switch (t) {
    case 'open_url':
    case 'open_mail':
    case 'open_file': {
      const target = actionTarget(t, { value }, item);
      if (!target) { ok = false; message = '没有可打开的目标'; break; }
      if (!isSafeTarget(t, target)) { ok = false; message = '不安全的打开目标，已拒绝'; break; }
      try {
        if (t === 'open_file') ctx.openPath?.(target);
        else ctx.open?.(target);
        next.status = 'opened';
        // 追问态：把后续处理收敛成「完成 / 稍后」两步，用户不会卡在半路
        next.actions = ['done', 'snooze'];
        message = t === 'open_file' ? '已打开文件，处理完记得标记完成' : '已打开，处理完记得标记完成';
      } catch (e) { ok = false; message = `打开失败：${e.message}`; }
      break;
    }
    case 'open_panel':
      ctx.openPanel?.(item);
      message = '助理面板已展开';
      break;
    case 'snooze': {
      const mins = clamp(Number(value ?? item.snoozeMin ?? 10), 1, 720);
      next.status = 'snoozed';
      next.wakeAt = ts + mins * 60000;
      next.snoozeCount = (item.snoozeCount || 0) + 1;
      signal = 'snoozed';
      message = `${mins} 分钟后再提醒`;
      break;
    }
    case 'add_event':
      ctx.addEvent?.(item);
      next.status = 'done';
      next.completedAt = ts;
      signal = 'completed';
      message = '已记入日程';
      break;
    case 'done':
      next.status = 'done';
      next.completedAt = ts;
      signal = 'completed';
      message = '已标记完成';
      break;
    case 'dismiss':
      next.status = 'dismissed';
      next.completedAt = ts;
      signal = 'dismissed';
      message = '已忽略';
      break;
    case 'undo': {
      const hist = [...(item.history || [])];
      let idx = -1;
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i] && hist[i].prev && hist[i].action !== 'undo') { idx = i; break; }
      }
      if (idx < 0) { ok = false; message = '没有可撤销的动作'; break; }
      const p = hist[idx].prev;
      next.status = p.status;
      next.wakeAt = p.wakeAt;
      next.snoozeCount = p.snoozeCount;
      next.actions = p.actions;
      if (p.completedAt === undefined) delete next.completedAt;
      else next.completedAt = p.completedAt;
      next.history = [...hist.slice(0, idx), ...hist.slice(idx + 1)];
      message = '已撤销';
      break;
    }
    default:
      ok = false;
      message = `未知动作：${t}`;
  }
  if (ok) ctx.log?.(`[action] ${item.id} ${t} -> ${next.status}${message ? ' ' + message : ''}`);
  return { ok, item: next, signal, message };
}

function isTerminal(item) { return TERMINAL.has(item.status); }

module.exports = { resolveActions, availableActions, runAction, isTerminal, isSafeTarget, TERMINAL };
