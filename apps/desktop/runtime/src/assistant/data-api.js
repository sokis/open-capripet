// data-api.js — 助理数据域的只读写入口（B3）：待办卡片 / 日程提醒 / 随手记。
// 工具与面板共用同一份 store 与 normalize：不新建旁路数据，也不直接改 JSON。
// 卡片「完成」仍走 AssistantService.act()（统一账本与情绪反馈）；这里只补 list/update/delete。
'use strict';

const PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);
const REPEATS = new Set(['none', 'daily', 'weekdays', 'weekends']);
const TIME_RE = /^(?:[01]?\d|2[0-3]):[0-5]\d$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const MAX_NOTES = 100;

function clean(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}
function fail(code) { return { ok: false, error: code }; }

module.exports = {
  // ---------- 随手记（notes.json）----------
  listNotes(opts = {}) {
    const includeDone = !!(opts && opts.includeDone);
    return (this.notes || [])
      .filter((n) => includeDone || !n.doneAt)
      .slice(-80)
      .map((n) => ({ id: n.id, text: n.text, at: n.at, doneAt: n.doneAt || 0, done: !!n.doneAt }));
  },

  addNote(text, at) {
    const t = clean(text, 160);
    if (!t) return fail('E_NOTE_EMPTY');
    const now = Number(at) || this.now().getTime();
    const note = { id: `n${now.toString(36)}-${(this.notes || []).length}-${Math.random().toString(36).slice(2, 6)}`, text: t, at: now, doneAt: 0 };
    this.notes = [...(this.notes || []), note].slice(-MAX_NOTES);
    this.store.write('notes.json', { version: 1, notes: this.notes });
    this.emit('notes', this.listNotes({ includeDone: true }));
    return { ok: true, note: { ...note } };
  },

  updateNote(id, patch) {
    const i = (this.notes || []).findIndex((n) => n.id === id);
    if (i < 0) return fail('E_NOTE_NOT_FOUND');
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = { ...this.notes[i] };
    if (p.text !== undefined) {
      const t = clean(p.text, 160);
      if (!t) return fail('E_NOTE_EMPTY');
      next.text = t;
    }
    if (p.done !== undefined) next.doneAt = p.done === true ? (next.doneAt || this.now().getTime()) : 0;
    if (p.doneAt !== undefined) next.doneAt = Math.max(0, Number(p.doneAt) || 0);
    this.notes = this.notes.map((n, k) => (k === i ? next : n));
    this.store.write('notes.json', { version: 1, notes: this.notes });
    this.emit('notes', this.listNotes({ includeDone: true }));
    return { ok: true, note: { ...next } };
  },

  completeNote(id) {
    const r = this.updateNote(id, { done: true });
    return r.ok ? { ...r, message: '已完成' } : r;
  },

  deleteNote(id) {
    const before = (this.notes || []).length;
    this.notes = (this.notes || []).filter((n) => n.id !== id);
    if (this.notes.length === before) return fail('E_NOTE_NOT_FOUND');
    this.store.write('notes.json', { version: 1, notes: this.notes });
    this.emit('notes', this.listNotes({ includeDone: true }));
    return { ok: true };
  },

  // ---------- 待办卡片（cards.json）----------
  listCards() {
    return (this.items || []).map((x) => this.publicItem(x));
  },

  updateCard(id, patch) {
    const i = (this.items || []).findIndex((x) => x.id === id);
    if (i < 0) return fail('E_CARD_NOT_FOUND');
    const cur = this.items[i];
    if (['done', 'dismissed'].includes(cur.status)) return fail('E_CARD_TERMINAL');
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = { ...cur };
    if (p.title !== undefined) {
      const title = String(p.title == null ? '' : p.title).trim().slice(0, 200);
      if (!title) return fail('E_CARD_TITLE');
      next.title = title;
    }
    if (p.body !== undefined) next.body = String(p.body == null ? '' : p.body).trim().slice(0, 1000);
    if (p.priority !== undefined) {
      if (!PRIORITIES.has(p.priority)) return fail('E_CARD_PRIORITY');
      next.priority = p.priority;
    }
    this.items = this.items.map((x, k) => (k === i ? next : x));
    this.store.write('cards.json', this.items);
    this.emit('items', this.items.map((x) => this.publicItem(x)));
    this.emitBrief(true);
    return { ok: true, item: this.publicItem(next) };
  },

  removeCard(id) {
    const i = (this.items || []).findIndex((x) => x.id === id);
    if (i < 0) return fail('E_CARD_NOT_FOUND');
    this.items = this.items.filter((x) => x.id !== id);
    this.store.write('cards.json', this.items);
    this.store.append('action-history.json', { at: this.now().getTime(), id, action: 'delete', status: 'removed' }, 300);
    this.emit('items', this.items.map((x) => this.publicItem(x)));
    this.emitBrief(true);
    return { ok: true };
  },

  // ---------- 日程提醒（events.json）----------
  listEvents() {
    return (this.events || []).map((e) => ({
      id: e.id, title: e.title, at: e.at, repeat: e.repeat, leadMin: e.leadMin,
      scene: e.scene, enabled: e.enabled !== false, priority: e.priority || 'normal',
      body: e.body || '', actions: Array.isArray(e.actions) ? e.actions.slice() : ['done', 'snooze'],
    }));
  },

  updateEvent(id, patch) {
    const i = (this.events || []).findIndex((e) => e.id === id);
    if (i < 0) return fail('E_EVENT_NOT_FOUND');
    const cur = this.events[i];
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = { ...cur };
    const effRepeat = p.repeat !== undefined ? p.repeat : next.repeat;
    if (p.repeat !== undefined && !REPEATS.has(p.repeat)) return fail('E_EVENT_REPEAT');
    if (p.title !== undefined) {
      const title = String(p.title == null ? '' : p.title).trim().slice(0, 120);
      if (!title) return fail('E_EVENT_TITLE');
      next.title = title;
    }
    if (p.at !== undefined) {
      const at = String(p.at == null ? '' : p.at).trim();
      const ok = effRepeat === 'none' ? ISO_RE.test(at) : TIME_RE.test(at);
      if (!at || at.length > 64 || !ok) return fail('E_EVENT_TIME');
      next.at = at;
    }
    if (p.repeat !== undefined) {
      // 改成每天/工作日/周末时，原有「仅一次」的 ISO 时间必须同时改成 HH:MM。
      if (effRepeat !== 'none' && !TIME_RE.test(String(next.at || ''))) return fail('E_EVENT_TIME');
      if (effRepeat === 'none' && !ISO_RE.test(String(next.at || ''))) return fail('E_EVENT_TIME');
      next.repeat = p.repeat;
    }
    if (p.leadMin !== undefined) {
      const n = Number(p.leadMin);
      if (!Number.isFinite(n) || n < 0 || n > 1440) return fail('E_EVENT_LEAD');
      next.leadMin = Math.floor(n);
    }
    if (p.priority !== undefined) {
      if (!PRIORITIES.has(p.priority)) return fail('E_EVENT_PRIORITY');
      next.priority = p.priority;
    }
    if (p.scene !== undefined) next.scene = clean(p.scene, 24) || '*';
    if (p.body !== undefined) next.body = String(p.body == null ? '' : p.body).trim().slice(0, 500);
    if (p.enabled !== undefined) next.enabled = p.enabled === true;
    if (p.actions !== undefined) {
      const allowed = new Set(['done', 'snooze', 'dismiss']);
      next.actions = Array.isArray(p.actions) ? p.actions.filter((a) => allowed.has(a)) : next.actions;
      if (!next.actions.length) next.actions = ['done', 'snooze'];
    }
    this.events = this.events.map((e, k) => (k === i ? next : e));
    this.store.write('events.json', this.events);
    // 时间/标题/启用状态变了，就让今天已触发的去重键失效，下一次评估能按新安排来。
    if (p.at !== undefined || p.title !== undefined || p.enabled !== undefined || p.repeat !== undefined) {
      for (const key of Object.keys(this.fired || {})) {
        if (key.startsWith(`evt:${id}:`)) delete this.fired[key];
      }
      this.store.write('fired.json', this.fired);
    }
    this.emitBrief(true);
    return { ok: true, event: { ...next } };
  },
};
