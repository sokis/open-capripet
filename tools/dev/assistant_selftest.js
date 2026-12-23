#!/usr/bin/env node
// assistant_selftest.js — 场景化助理纯 Node 自测（不启动 Electron、不联网）。
// 目标：把「输入 → 触发条件 → 预期表现」逐条钉死，任何回归都能立刻定位。
// 用法：node tools/assistant_selftest.js
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const A = path.join(__dirname, '..', '..', 'apps', 'desktop', 'runtime', 'src', 'assistant');
const util = require(path.join(A, 'util'));
const sceneMod = require(path.join(A, 'scene'));
const emotionMod = require(path.join(A, 'emotion'));
const weatherMod = require(path.join(A, 'weather'));
const reminderMod = require(path.join(A, 'reminders'));
const inboxMod = require(path.join(A, 'inbox'));
const actionMod = require(path.join(A, 'actions'));
const { AssistantService } = require(path.join(A, 'index'));

const defaults = require(path.join(A, 'defaults.json'));
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log(`  PASS  ${name}`); }
  catch (e) { fail++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
}
const d = (s) => new Date(s);
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'pet-assistant-')); }
function mkService(nowFn, extra = {}) {
  return new AssistantService({
    userDataDir: tmp(), now: nowFn, ctx: { log: () => {} },
    fetchImpl: async () => { throw new Error('offline'); }, ...extra
  });
}

console.log('\n[1] util · 时间与重复规则');
t('clockToMin 解析与非法值', () => {
  assert.strictEqual(util.clockToMin('09:45'), 585);
  assert.strictEqual(util.clockToMin('25:00'), null);
  assert.strictEqual(util.clockToMin('abc'), null);
});
t('跨午夜窗口 23:00-07:00', () => {
  assert(util.inWindow(23 * 60 + 30, 23 * 60, 7 * 60));
  assert(util.inWindow(6 * 60, 23 * 60, 7 * 60));
  assert(!util.inWindow(12 * 60, 23 * 60, 7 * 60));
});
t('occurrenceMin weekdays / 一次性 ISO', () => {
  assert.strictEqual(util.occurrenceMin({ at: '09:45', repeat: 'weekdays' }, d('2026-11-12T10:00:00+08:00')), 585);
  assert.strictEqual(util.occurrenceMin({ at: '09:45', repeat: 'weekdays' }, d('2026-11-15T10:00:00+08:00')), null);
  assert.strictEqual(util.occurrenceMin({ at: '2026-11-12T14:00:00+08:00' }, d('2026-11-12T10:00:00+08:00')), 840);
  assert.strictEqual(util.occurrenceMin({ at: '2026-11-13T14:00:00+08:00' }, d('2026-11-12T10:00:00+08:00')), null);
});

console.log('\n[2] scene · 场景判定与迟滞');
const wk = d('2026-11-12T10:00:00+08:00');       // 周四 10:00
const night = d('2026-11-12T23:30:00+08:00');
t('工作日 10:00 → work', () => {
  assert.strictEqual(sceneMod.resolveScene({ now: wk, cfg: defaults }).scene, 'work');
});
t('23:30 → rest', () => {
  assert.strictEqual(sceneMod.resolveScene({ now: night, cfg: defaults }).scene, 'rest');
});
t('周末 10:00 → home', () => {
  assert.strictEqual(sceneMod.resolveScene({ now: d('2026-11-15T10:00:00+08:00'), cfg: defaults }).scene, 'home');
});
t('前台应用线索可把社交场景推上来', () => {
  const r = sceneMod.resolveScene({ now: d('2026-11-15T10:00:00+08:00'), cfg: defaults, appHint: 'WeChat', prev: { scene: 'home', since: 0 } });
  assert.strictEqual(r.scene, 'social');
});
t('手动覆盖优先且带过期', () => {
  const r = sceneMod.resolveScene({ now: wk, cfg: defaults, manual: { scene: 'out', until: wk.getTime() + 60000 } });
  assert.strictEqual(r.scene, 'out');
  const e = sceneMod.resolveScene({ now: wk, cfg: defaults, manual: { scene: 'out', until: wk.getTime() - 1 } });
  assert.strictEqual(e.scene, 'work');
});
t('迟滞：分差不足时维持原场景', () => {
  // 造一个「两个场景只差 0.10」的局面，margin=0.18 应挡住切换
  const cfg = {
    ...defaults,
    timeRules: [
      { from: '00:00', to: '23:59', scene: 'work', weight: 0.70 },
      { from: '00:00', to: '23:59', scene: 'social', weight: 0.80 }
    ]
  };
  const prev = { scene: 'work', since: wk.getTime() - 600000, scores: {} };
  const r = sceneMod.resolveScene({ now: wk, cfg, prev });
  assert.strictEqual(r.scene, 'work');
  assert.strictEqual(r.reason, '迟滞保持');
});
t('最短驻留：分差够但驻留不足也不切', () => {
  const boundary = d('2026-11-12T18:35:00+08:00');
  const prev = { scene: 'work', since: boundary.getTime() - 1000, scores: {} };
  const r = sceneMod.resolveScene({ now: boundary, cfg: defaults, prev });
  assert(r.dwellBlocked);
  assert.strictEqual(r.scene, 'work');
});

console.log('\n[3] emotion · 识别 / 记录 / 衰减 / 反馈');
t('completed 提升愉悦度并产出可追溯记录', () => {
  const s = emotionMod.initial(defaults);
  const r = emotionMod.observe(s, 'completed', defaults, wk);
  assert(r.state.valence > s.valence);
  assert.strictEqual(r.record.source, 'completed');
  assert.strictEqual(r.record.label, emotionMod.labelOf(r.state));
});
t('显式心情是高权重强信号', () => {
  const r = emotionMod.explicit(emotionMod.initial(defaults), '压力大', defaults, wk);
  assert.strictEqual(r.state.confidence, 1);
  assert(emotionMod.labelOf(r.state) === 'stressed' || r.state.valence < 0);
});
t('未知信号/心情不改变状态', () => {
  const s = emotionMod.initial(defaults);
  assert.strictEqual(emotionMod.observe(s, 'nope', defaults, wk).state, s);
  assert.strictEqual(emotionMod.explicit(s, 'nope', defaults, wk).state, s);
});
t('衰减单调回归基线', () => {
  let s = emotionMod.explicit(emotionMod.initial(defaults), '很好', defaults, wk).state;
  const before = s.valence;
  s = emotionMod.decay(s, 3600000, defaults);
  assert(s.valence < before && s.valence > defaults.emotion.baseline.valence);
});
t('疲惫/低落自动降低可打断级别', () => {
  const low = { valence: -0.7, arousal: 0.1, confidence: 1 };
  assert.strictEqual(emotionMod.interruptLevel(low, defaults), 0);
});

console.log('\n[4] weather · 解析 / 缓存 / 场景化提示');
const mockJson = {
  current: { temperature_2m: 29.4, relative_humidity_2m: 81, weather_code: 63, wind_speed_10m: 12.3, is_day: 1 },
  daily: { precipitation_probability_max: [88], temperature_2m_max: [31], temperature_2m_min: [25] }
};
t('Open-Meteo 归一化', () => {
  const w = weatherMod.parseOpenMeteo(mockJson, defaults, wk, defaults.location);
  assert.strictEqual(w.temp, 29);
  assert.strictEqual(w.rain, true);
  assert.strictEqual(w.rainProb, 88);
  assert.strictEqual(w.desc, '中雨');
});
t('缺字段不崩，给安全默认值', () => {
  const w = weatherMod.parseOpenMeteo({ current: {} }, defaults, wk, defaults.location);
  assert.strictEqual(w.temp, null);
  assert.strictEqual(w.desc, '天气未知');
});
t('外出 + 雨 → 带伞提示；居家不提示带伞', () => {
  const w = weatherMod.parseOpenMeteo(mockJson, defaults, wk, defaults.location);
  const outHints = weatherMod.hints(w, 'out').map((h) => h.id);
  const homeHints = weatherMod.hints(w, 'home').map((h) => h.id);
  assert(outHints.includes('rain-umbrella'));
  assert(!homeHints.includes('rain-umbrella'));
});
t('同一输入两次解析结果完全一致', () => {
  const a = weatherMod.parseOpenMeteo(mockJson, defaults, wk, defaults.location);
  const b = weatherMod.parseOpenMeteo(mockJson, defaults, wk, defaults.location);
  assert.deepStrictEqual(a, b);
});

console.log('\n[5] reminders · 触发 / 去重 / 门控 / 排序');
const baseInput = {
  now: wk, cfg: defaults, scene: 'work', sceneSince: wk.getTime() - 3600000,
  emotionState: emotionMod.initial(defaults), weather: null,
  sys: {}, settings: {}, fired: {}, notifications: []
};
const evCount = (r) => r.candidates.filter((c) => c.kind === 'event').length;
t('日程在提前量窗口内触发，窗口外不触发', () => {
  const ev = [{ id: 'e1', title: '站会', at: '10:05', repeat: 'weekdays', leadMin: 10, scene: 'work' }];
  assert.strictEqual(evCount(reminderMod.evaluate({ ...baseInput, events: ev })), 1);
  const late = d('2026-11-12T10:30:00+08:00');
  assert.strictEqual(evCount(reminderMod.evaluate({ ...baseInput, now: late, events: ev })), 0);
});
t('fired 去重：同一事件一天只弹一次', () => {
  const ev = [{ id: 'e1', title: '站会', at: '10:05', repeat: 'weekdays', leadMin: 10 }];
  const fired = { 'evt:e1:2026-11-12': wk.getTime() };
  assert.strictEqual(evCount(reminderMod.evaluate({ ...baseInput, events: ev, fired })), 0);
});
t('场景驻留 50 分钟才触发起身提醒', () => {
  const early = reminderMod.evaluate({ ...baseInput, sceneSince: wk.getTime() - 60000 });
  assert(!early.candidates.some((c) => c.source === 'work-break'));
  const later = reminderMod.evaluate({ ...baseInput });
  assert(later.candidates.some((c) => c.source === 'work-break'));
});
t('天气条件规则：无雨不触发带伞', () => {
  const r = reminderMod.evaluate({ ...baseInput, scene: 'out', weather: null, sceneSince: wk.getTime() - 3600000 });
  assert(!r.candidates.some((c) => c.source === 'out-rain'));
  const w = weatherMod.parseOpenMeteo(mockJson, defaults, wk, defaults.location);
  const r2 = reminderMod.evaluate({ ...baseInput, scene: 'out', weather: w, sceneSince: wk.getTime() - 3600000 });
  assert(r2.candidates.some((c) => c.source === 'out-rain'));
});
t('休息场景只放行 urgent，并写出抑制原因', () => {
  const r = reminderMod.evaluate({ ...baseInput, scene: 'rest', events: [{ id: 'x', title: 'x', at: '10:05', leadMin: 10 }] });
  assert.strictEqual(r.candidates.length, 0);
  assert.strictEqual(r.suppressed[0].reason, 'scene-rest');
});
t('免打扰时段压制普通提醒', () => {
  const r = reminderMod.evaluate({ ...baseInput, now: night, events: [{ id: 'x', title: 'x', at: '23:30', leadMin: 10 }] });
  assert(r.suppressed.some((s) => s.reason === 'quiet-hours'));
});
t('情绪低落时只放行 urgent', () => {
  const low = { valence: -0.7, arousal: 0.1, confidence: 1 };
  const r = reminderMod.evaluate({ ...baseInput, emotionState: low, events: [{ id: 'x', title: 'x', at: '10:05', leadMin: 10 }] });
  assert(r.suppressed.some((s) => s.reason === 'emotion-low'));
});
t('候选按优先级降序，同优先级按 key 稳定排序', () => {
  const r = reminderMod.evaluate({ ...baseInput });
  const ranks = r.candidates.map((c) => c.rank);
  assert.deepStrictEqual(ranks, [...ranks].sort((a, b) => b - a));
});
t('同样输入两次结果完全一致（确定性）', () => {
  const a = reminderMod.evaluate(baseInput), b = reminderMod.evaluate(baseInput);
  assert.deepStrictEqual(a.candidates, b.candidates);
  assert.deepStrictEqual(a.suppressed, b.suppressed);
});

console.log('\n[6] inbox + actions · 去重与后续处理状态机');
t('normalize 收敛字段并生成稳定指纹', () => {
  const raw = { title: '报销单', body: '请审批', sender: 'finance', url: 'https://example.com/a', priority: 'normal' };
  const a = inboxMod.normalize(raw, 'webhook', wk, defaults);
  const b = inboxMod.normalize({ ...raw }, 'webhook', wk, defaults);
  assert.strictEqual(a.fp, b.fp);
  assert.strictEqual(a.status, 'pending');
  assert.deepStrictEqual(a.actions, ['open_url', 'snooze', 'done']);
});
t('重复投递被去重', () => {
  const n = inboxMod.normalize({ title: 'A', body: 'B' }, 'webhook', wk, defaults);
  assert.strictEqual(inboxMod.merge([n], n, 10).added, false);
});
t('空内容不产生通知', () => {
  assert.strictEqual(inboxMod.normalize({ title: '', body: '' }, 'webhook', wk, defaults), null);
});
t('打开 → 追问态 → 完成，产出 completed 信号', () => {
  let calls = [];
  const item = inboxMod.normalize({ title: '邮件', body: '看一眼', url: 'https://x' }, 'webhook', wk, defaults);
  const ctx = { open: (u) => calls.push(u), log: () => {} };
  const r1 = actionMod.runAction(item, 'open_url', ctx, defaults, wk);
  assert.strictEqual(r1.item.status, 'opened');
  assert.deepStrictEqual(calls, ['https://x']);
  assert.deepStrictEqual(r1.item.actions, ['done', 'snooze']);
  const r2 = actionMod.runAction(r1.item, 'done', ctx, defaults, wk);
  assert.strictEqual(r2.item.status, 'done');
  assert.strictEqual(r2.signal, 'completed');
  assert(actionMod.isTerminal(r2.item));
});
t('snooze 写入 wakeAt 且分钟数被夹在合法区间', () => {
  const item = inboxMod.normalize({ title: 'A', body: 'B' }, 'webhook', wk, defaults);
  const r = actionMod.runAction(item, { type: 'snooze', value: 99999 }, { log: () => {} }, defaults, wk);
  assert.strictEqual(r.item.status, 'snoozed');
  assert.strictEqual(r.item.wakeAt, wk.getTime() + 720 * 60000);
});
t('无目标的打开按钮被隐藏，点了也不炸', () => {
  const item = inboxMod.normalize({ title: 'A', body: 'B', actions: ['open_url', 'done'] }, 'webhook', wk, defaults);
  assert.deepStrictEqual(actionMod.availableActions(item, defaults).map((a) => a.type), ['done']);
});

console.log('\n[7] AssistantService · 端到端编排');
t('服务启动态 brief 结构完整', () => {
  const svc = mkService(() => wk);
  svc.settings.weather = false;
  svc.tick();
  const b = svc.brief();
  assert.strictEqual(b.scene, 'work');
  assert(b.emotion.key && b.emotion.label && b.emotion.tone);
  assert(Array.isArray(b.pending) && Array.isArray(b.events) && Array.isArray(b.moods));
  assert.strictEqual(b.scenes.length, 6);
  svc.stop();
});
t('收到邮件即时弹卡片，并同步 brief', () => {
  const svc = mkService(() => wk);
  svc.settings.weather = false;
  svc.tick();
  let card = null;
  svc.on('card', (c) => { card = c; });
  const ok = svc.push({ title: '新邮件 · 周报', body: '请查收', sender: 'boss', url: 'https://mail/x' }, 'webhook');
  assert(ok && card && card.title.includes('周报'));
  assert.strictEqual(svc.brief().pending.length, 1);
  svc.stop();
});
t('免打扰时邮件不即时弹，但会排队补弹', () => {
  const svc = mkService(() => night);
  svc.settings.weather = false;
  svc.tick();
  let card = null;
  svc.on('card', (c) => { card = c; });
  svc.push({ title: '夜间邮件', body: 'x' }, 'webhook');
  assert.strictEqual(card, null);
  assert(svc.cardQueue.length >= 1);
  svc.stop();
});
t('排队卡片在免打扰期间不会被 pump 偷偷弹出', () => {
  const svc = mkService(() => night);
  svc.settings.weather = false;
  svc.tick();
  let card = null;
  svc.on('card', (c) => { card = c; });
  svc.push({ title: '夜间排队', body: 'x' }, 'webhook');
  for (let i = 0; i < 5; i++) svc.tick();
  assert.strictEqual(card, null);
  assert(svc.debug().items[0].shownAt == null);
  svc.stop();
});
t('urgent 通知穿透免打扰即时弹出', () => {
  const svc = mkService(() => night);
  svc.settings.weather = false;
  svc.tick();
  let card = null;
  svc.on('card', (c) => { card = c; });
  svc.push({ title: '紧急审批', body: 'x', priority: 'urgent' }, 'webhook');
  assert(card && card.title === '紧急审批');
  svc.stop();
});
t('免打扰结束后排队卡片自动补弹', () => {
  let t = night.getTime();
  const svc = mkService(() => new Date(t));
  svc.settings.weather = false;
  svc.tick();
  let card = null;
  svc.on('card', (c) => { card = c; });
  svc.push({ title: '补弹测试', body: 'x' }, 'webhook');
  assert.strictEqual(card, null);
  t = d('2026-11-12T08:10:00+08:00').getTime();
  svc.setScene('work', 60);   // 手动越过场景安静级别；08:10 已出免打扰时段
  svc.pump(t);
  assert(card && card.title === '补弹测试');
  svc.stop();
});
t('动作完成 → 情绪收到 completed 正反馈', () => {
  const svc = mkService(() => wk);
  svc.settings.weather = false;
  svc.tick();
  svc.push({ title: '待办', body: '处理一下' }, 'internal');
  const id = svc.items[0].id;
  const before = svc.emotion.valence;
  const r = svc.act(id, 'done');
  assert(r.ok && r.item.status === 'done');
  assert(svc.emotion.valence > before);
  svc.stop();
});
t('手动切场景立即生效，清除后回到自动判定', () => {
  const svc = mkService(() => wk);
  svc.settings.weather = false;
  svc.tick();
  assert.strictEqual(svc.setScene('social', 30).ok, true);
  assert.strictEqual(svc.brief().scene, 'social');
  assert(svc.brief().manual);
  svc.clearScene();
  assert.strictEqual(svc.brief().scene, 'work');
  svc.stop();
});
t('设置心情改变反馈色与桌宠动作偏好', () => {
  const svc = mkService(() => wk);
  svc.settings.weather = false;
  svc.tick();
  const r = svc.setMood('有点累');
  assert(r.ok);
  const fb = emotionMod.feedback(svc.emotion, defaults);
  assert(['tired', 'low', 'calm'].includes(fb.key));
  svc.stop();
});
t('两个服务同样输入 → 场景与情绪标签一致（可回放）', () => {
  const a = mkService(() => wk), b = mkService(() => wk);
  a.settings.weather = false; b.settings.weather = false;
  a.tick(); b.tick();
  a.push({ title: 'M', body: 'B' }, 'webhook');
  b.push({ title: 'M', body: 'B' }, 'webhook');
  a.act(a.items[0].id, 'done');
  b.act(b.items[0].id, 'done');
  assert.strictEqual(a.brief().scene, b.brief().scene);
  assert.strictEqual(a.brief().emotion.key, b.brief().emotion.key);
  assert.strictEqual(a.brief().pending.length, b.brief().pending.length);
  a.stop(); b.stop();
});
t('损坏的持久化文件不会让服务崩溃', () => {
  const dir = tmp();
  const st = new (require(path.join(A, 'store')).Store)(path.join(dir, 'assistant'));
  fs.writeFileSync(st.file('cards.json'), '{broken', 'utf8');
  assert.deepStrictEqual(st.read('cards.json', []), []);
});

console.log('\n[9] quickadd · 自然语言快速提醒');
const quickadd = require(path.join(A, 'quickadd'));
const QN = d('2026-11-12T10:00:00+08:00');   // 周四 10:00
t('相对分钟：40分钟后 提交周报', () => {
  const r = quickadd.parse('40分钟后 提交周报', QN);
  assert.ok(r.ok);
  assert.strictEqual(r.iso, '2026-11-12T10:40:00');
  assert.strictEqual(r.title, '提交周报');
});
t('中文数字 + 半小时后', () => {
  const r = quickadd.parse('二十分钟后起身走动', QN);
  assert.ok(r.ok && r.iso === '2026-11-12T10:20:00' && r.title === '起身走动');
  const h = quickadd.parse('半小时后喝水', QN);
  assert.ok(h.ok && h.iso === '2026-11-12T10:30:00');
  const two = quickadd.parse('两小时后关空调', QN);
  assert.ok(two.ok && two.iso === '2026-11-12T12:00:00' && two.title === '关空调');
});
t('明天 + 时刻：明天9点半 站会', () => {
  const r = quickadd.parse('明天9点半 站会', QN);
  assert.ok(r.ok && r.iso === '2026-11-13T09:30:00' && r.title === '站会');
});
t('下午修正：明天下午3点 开评审', () => {
  const r = quickadd.parse('明天下午3点 开评审', QN);
  assert.ok(r.ok && r.iso === '2026-11-13T15:00:00');
});
t('明早 / 明晚 合写时段', () => {
  const a = quickadd.parse('明早八点 起床', QN);
  assert.ok(a.ok && a.iso === '2026-11-13T08:00:00' && a.title === '起床');
  const b = quickadd.parse('明晚8点 播客', QN);
  assert.ok(b.ok && b.iso === '2026-11-13T20:00:00');
});
t('后天 / 大后天', () => {
  const r = quickadd.parse('后天 14:30 领快递', QN);
  assert.ok(r.ok && r.iso === '2026-11-14T14:30:00' && r.title === '领快递');
});
t('今天 + 已过时刻 → 明确报错不静默顺延', () => {
  const r = quickadd.parse('今天9点 早会复盘', QN);
  assert.ok(!r.ok);
  assert.strictEqual(r.error, 'time-passed');
});
t('星期：周五 18:20 健身（周四说）', () => {
  const r = quickadd.parse('周五 18:20 健身', QN);
  assert.ok(r.ok && r.iso === '2026-11-13T18:20:00' && r.title === '健身');
});
t('星期已过自动顺延 + 只说星期默认 9 点', () => {
  const r = quickadd.parse('周三 领材料', QN);   // 周四说的周三 → 下周三 9:00
  assert.ok(r.ok && r.iso === '2026-11-18T09:00:00');
  const nx = quickadd.parse('下周三交房租', QN);
  assert.ok(nx.ok && nx.iso === '2026-11-18T09:00:00' && nx.title === '交房租');
});
t('裸时刻：未来保持今天、已过顺延明天', () => {
  const r = quickadd.parse('14:30 体检', QN);          // 10:00 说 14:30 → 今天
  assert.ok(r.ok && r.iso === '2026-11-12T14:30:00');
  const e = quickadd.parse('8:30 早餐', QN);           // 10:00 说 8:30 → 明天
  assert.ok(e.ok && e.iso === '2026-11-13T08:30:00');
});
t('裸「点」制 + 时段前缀：晚上8点 复盘', () => {
  const r = quickadd.parse('晚上8点 复盘', QN);
  assert.ok(r.ok && r.iso === '2026-11-12T20:00:00');
  const n = quickadd.parse('9点站会', QN);
  assert.ok(n.ok && n.iso === '2026-11-13T09:00:00' && n.title === '站会');
});
t('「提醒我」前缀被剥离', () => {
  const r = quickadd.parse('提醒我 45分钟后去热饭', QN);
  assert.ok(r.ok && r.title === '去热饭' && r.iso === '2026-11-12T10:45:00');
});
t('失败路径：无时间 / 只有时间无标题 / 空', () => {
  assert.strictEqual(quickadd.parse('去开会', QN).error, 'no-time-found');
  assert.strictEqual(quickadd.parse('40分钟后', QN).error, 'no-title');
  assert.strictEqual(quickadd.parse('', QN).error, 'empty');
});
t('quickAdd 服务端到端：事件入库且到点触发候选', () => {
  const svc = mkService(() => d('2026-11-12T10:00:00+08:00'));
  const r = svc.quickAdd('40分钟后 提交周报');
  assert.ok(r.ok && r.pretty === '40 分钟后');
  const ev = svc.events;
  assert.strictEqual(ev.length, defaults.events.length + 1);
  // 快进 41 分钟：evaluate 应产出该事件的候选
  const out = reminderMod.evaluate({
    now: d('2026-11-12T10:41:00+08:00'), cfg: defaults,
    events: [ev[ev.length - 1]], scene: 'home',
    emotionState: emotionMod.initial(defaults), settings: {}
  });
  assert.strictEqual(out.candidates.length, 1);
  assert.ok(out.candidates[0].title.includes('提交周报'));
});

console.log(`\n[selftest] ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
