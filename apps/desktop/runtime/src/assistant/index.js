// index.js — AssistantService：把各模块编排成一条稳定的 1s 心跳。
//
//   ┌────────────┐   ┌──────────┐   ┌─────────┐
//   │ 输入源      │→ │ 判定层    │→ │ 输出     │
//   │ 时间/日程   │  │ scene    │  │ brief    │  桌宠色调 / 面板
//   │ 交互/系统   │  │ emotion  │  │ card     │  提醒 / 邮件卡片
//   │ 天气/通知   │  │ weather  │  │ toast    │  轻提示
//   │ 手动覆盖    │  │ reminder │  │ log      │  门禁审计
//   └────────────┘   └──────────┘   └─────────┘
//
// 所有外部副作用（打开链接、弹窗、写盘、日志）通过 ctx 注入；
// now 可注入，整套状态机可离线回放，这是「预期表现稳定」的基础。
'use strict';

const { EventEmitter } = require('events');
const path = require('path');
const platform = require('../hostkit/platform');
const { Store } = require('./store');
const sceneMod = require('./scene');
const emotionMod = require('./emotion');
const moodBusMod = require('./mood-provider');
const weatherMod = require('./weather');
const reminderMod = require('./reminders');
const inboxMod = require('./inbox');
const actionMod = require('./actions');
const quickaddMod = require('./quickadd');
const settingsMod = require('./settings-model');
const feedbackMod = require('./action-feedback');
const { clamp, round2, stamp } = require('./util');
const { createMemory } = require('../companion/memory.js');
const { createWorklog } = require('../companion/worklog.js');
const { createThreadCards } = require('./thread-cards.js');

const DEFAULTS = path.join(__dirname, 'defaults.json');
const SIGNAL_COOLDOWN = {
  busyCpu: 90000, lateNight: 600000, rain: 1800000,
  interaction: 20000, greeting: 120000
};
class AssistantService extends EventEmitter {
  constructor({ userDataDir, ctx = {}, now, fetchImpl, featureEnabled }) {
    super();
    this.featureEnabled = typeof featureEnabled === "function" ? featureEnabled : () => true;
    this.store = new Store(path.join(userDataDir, 'assistant'));
    this.ctx = ctx;
    this.now = now || (() => new Date());
    this.memory = createMemory({ dir: path.join(userDataDir, 'companion'), now: () => this.now(), log: (m) => this.log && this.log(m), onName: ctx.onMemoryName, onChange: (evt) => { if (this.threadCards) this.threadCards.onMemoryChange(evt); } });
    this.worklog = createWorklog({ file: path.join(userDataDir, 'agent', 'worklog.jsonl'), now: () => this.now(), log: (m) => this.log && this.log(m) });
    this.startedAt = this.now().getTime();   // 跨场景节律的启动锚点，不随场景切换重置
    this.fetchImpl = fetchImpl || null;
    this.stopped = true;
    this.cfg = this.store.read('config.json', null) || require(DEFAULTS);
    // 用户可编辑的三份数据：设置 / 日程 / 位置。首次运行从内置模板播种。
    const seeded = this.store.seed('settings.json', DEFAULTS);
    this.settings = { ...(this.cfg.settings || {}), ...(seeded.settings || {}) };
    this.webhookDisabledNotice = false;
    this.migrateSettings();
    this.events = this.store.read('events.json', null) || (this.cfg.events || []).map((e) => ({ ...e }));
    this.store.write('events.json', this.events);
    if (this.cfg.location) this.location = { ...this.cfg.location };
    this.sceneState = this.store.read('scene.json', { scene: 'home', since: 0, scores: {} });
    this.emotion = this.store.read('emotion.json', emotionMod.initial(this.cfg));
    this.fired = this.store.read('fired.json', {});
    this.items = this.store.read('cards.json', []);
    // B3 随手记：无时间的一句话除了原有插件任务 / 30 分钟兜底提醒，也在这里留一份可读写的记录。
    const rawNotes = this.store.read('notes.json', { version: 1, notes: [] });
    this.notes = Array.isArray(rawNotes && rawNotes.notes)
      ? rawNotes.notes.filter((n) => n && typeof n.text === 'string' && n.id).slice(-100)
      : [];
    this.weather = this.store.read('weather.json', null);
    this.manual = this.store.read('manual.json', null);
    this.signalAt = {};
    this.frontApp = null;
    // 自己的进程名要排除：桌宠/面板一显示就可能成为「前台应用」，
    // 读回来是自己就对场景毫无信息量，还会把真实线索挤掉。
    this.selfNames = new Set(
      (ctx.selfApp || ['Electron', '小羯桌宠', 'capricorn-pet']).map((s) => String(s).toLowerCase())
    );
    // 情绪轨迹：内存缓存历史，brief 里只带近 24h 降采样后的点，面板画曲线用
    this.emotionTrack = Array.isArray(this.store.read('emotion-history.json', []))
      ? this.store.read('emotion-history.json', []) : [];
    this.sys = { cpu: 0, busy: false, busyForMs: 0, lastAt: 0 };
    this.lastEmotionAt = this.now().getTime();
    this.lastWeatherAt = 0;
    this.lastBriefAt = 0;
    this.lastCardAt = 0;
    this.cardQueue = [];
    this.stats = { cards: 0, reminders: 0, notifications: 0, sceneChanges: 0, actions: 0 };
    feedbackMod.bind(this);
    // v16 情绪总线：本地规则是默认 provider，远程 AI 是可选第二来源；未启用时不发请求。
    this.manualMood = this.store.read('manual-mood.json', null) || null;
    // 渲染端每 1s 上报「情绪实际生效的表现倍率」，面板显示的是运行态真值，
    // 不是把配置公式抄一遍给人看。
    this.moodApplied = null;
    this.moodAppliedAt = 0;
    this._moodPolling = false;
    this.moodBus = new moodBusMod.MoodBus({
      log: (s) => this.log(s), fetchImpl: this.fetchImpl
    });
    this.localMoodProvider = moodBusMod.createLocalProvider();
    this.moodBus.register(this.localMoodProvider);
    this.moodBus.register(moodBusMod.createRemoteProvider({
      settings: () => this.settings,
      fetchImpl: this.fetchImpl,
      log: (s) => this.log(s)
    }));

    this.hub = new inboxMod.AdapterHub({
      cfg: { settings: this.settings }, store: this.store,
      push: (raw, source) => this.push(raw, source),
      log: (s) => this.log(s)
    });
    // M3：Thread ↔ 卡片队列适配（到期候选 / 展示记账 / 动作同步 / 记忆变更清理）。
    this.threadCards = createThreadCards(this);
  }

  log(s) {
    try { this.ctx.log?.(s); } catch { /* 日志失败不影响业务 */ }
    this.emit('log', s);
  }

  // 一次性设置迁移，settings.json 的 version 就是游标。
  // 老版本把 frontmostApp 默认关掉，理由是「读前台应用需要辅助功能授权、会弹框」；
  // 现在改用 lsappinfo（免授权），这个理由不成立了。留着 false 的后果是：
  // 前台应用线索永久为空，场景又退回「只看时间」，用户还以为是写死的。
  // 迁移后用户再手动关掉，会被记住，不会被反复打开。
  migrateSettings() {
    const r = settingsMod.migrateSettingsFile(this.store.read('settings.json', {}));
    if (!r) return;
    this.store.write('settings.json', r.next);
    this.settings = { ...this.settings, ...r.next.settings };
    this.webhookDisabledNotice = r.webhookDisabled;
    r.notes.forEach((n) => this.log(n));
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.hub.start();
    this.timer = setInterval(() => this.tick(), Math.max(250, Number(this.settings.tickMs || 1000)));
    // 启动时恢复一小时内未处理的卡片，避免重启就丢提醒
    const cutoff = this.now().getTime() - 3600000;
    for (const it of this.items) {
      if (it.status === 'pending' && it.receivedAt > cutoff) this.cardQueue.push(it.id);
    }
    this.refreshWeather();
    this.tick();
    this.log(`[assistant] ON scene=${this.sceneState.scene} weather=${this.weather ? 'cached' : 'off'} ` +
             `events=${this.events.length} webhook=${this.settings.webhook === true}`);
    if (this.webhookDisabledNotice) {
      this.webhookDisabledNotice = false;
      this.emit('toast', {
        text: '本地通知接口已默认关闭：之前启用但没有设置 token。需要时在设置里重新开启，会自动生成 token。',
        tone: 'curious'
      });
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    this.hub.stop();
    this.persist();
    this.log('[assistant] OFF');
  }

  persist() {
    this.store.write('scene.json', this.sceneState);
    this.store.write('emotion.json', this.emotion);
    this.store.write('fired.json', this.fired);
    this.store.write('cards.json', this.items);
  }

  // ---------- 输入 ----------
  setSysStats(s) {
    if (!s || s.off) return;
    const t = this.now().getTime();
    const dt = this.sys.lastAt ? Math.max(0, t - this.sys.lastAt) : 0;
    this.sys.cpu = Number(s.cpu) || 0;
    this.sys.busy = !!s.busy;
    this.sys.busyForMs = s.busy ? this.sys.busyForMs + dt : 0;
    this.sys.lastAt = t;
    if (s.busy) this.signal('busyCpu');
  }

  signal(key, meta = {}) {
    const cd = SIGNAL_COOLDOWN[key] || 0;
    const t = this.now().getTime();
    if (cd && t - (this.signalAt[key] || 0) < cd) return false;
    this.signalAt[key] = t;
    const r = emotionMod.observe(this.emotion, key, this.cfg, this.now(), meta);
    if (!r.record) return false;
    // 本地规则也走同一条总线留痕，面板能回答「是谁改了心情」
    const sig = (this.cfg.emotion?.signals || {})[key] || {};
    const w = Number(sig.weight) || 0.1;
    this.localMoodProvider.mark();
    this.moodBus.record({
      mode: 'delta', dv: (Number(sig.valence) || 0) * w,
      da: (Number(sig.arousal) || 0) * w, weight: w,
      source: 'local-rules', reason: key
    });
    return this.commitEmotion(r.state, r.record);
  }

  // 所有情绪写入的唯一出口：状态、历史、内存轨迹、brief 推送一次做完，
  // 避免新增 provider 时漏掉某一处，造成面板与桌宠看到的情绪不一致。
  commitEmotion(next, record) {
    this.emotion = next;
    if (record) {
      this.store.append('emotion-history.json', record, 500);
      this.emotionTrack.push(record);
      while (this.emotionTrack.length > 500) this.emotionTrack.shift();
    }
    this.emitBrief(true);
    return true;
  }

  // 外部情绪输入（AI/webhook/门禁/传感器）统一入口：target 按置信度混合、delta 按权重混合；
  // 手动锁定时外部 target 不会冲掉用户选择，但仍留痕可审计。
  applyMoodInput(input, opts = {}) {
    // recorded=true：已在 moodBus.poll 里记过，别再记（否则远程情绪一次 poll 在审计里记两条）
    const n = opts.recorded ? input : this.moodBus.record(input);
    if (!n) return { ok: false, error: 'bad-mood-input' };
    if (this.manualMood && !opts.force && n.mode === 'target' && n.source !== 'explicit') {
      return { ok: false, error: 'manual-hold' };
    }
    const t = this.now().getTime();
    let next;
    if (n.mode === 'delta') {
      const w = n.weight * (this.manualMood && !opts.force ? 0.30 : 1);
      next = {
        ...this.emotion,
        valence: round2(clamp(this.emotion.valence + n.dv * w, -1, 1)),
        arousal: round2(clamp(this.emotion.arousal + n.da * w, 0, 1)),
        confidence: round2(clamp(this.emotion.confidence + 0.04 * w, 0, 1)),
        observations: (this.emotion.observations || 0) + 1,
        updatedAt: t, source: n.source
      };
    } else {
      const w = clamp(n.confidence, 0, 1) * 0.55;
      next = {
        ...this.emotion,
        valence: round2(clamp(this.emotion.valence + (n.valence - this.emotion.valence) * w, -1, 1)),
        arousal: round2(clamp(this.emotion.arousal + (n.arousal - this.emotion.arousal) * w, 0, 1)),
        confidence: round2(clamp(Math.max(this.emotion.confidence, n.confidence * 0.9), 0, 1)),
        observations: (this.emotion.observations || 0) + 1,
        updatedAt: t, source: n.source
      };
    }
    const record = emotionMod.entry(this.now(), n.source, next, { reason: n.reason, mode: n.mode });
    this.commitEmotion(next, record);
    return { ok: true, source: n.source, valence: next.valence, arousal: next.arousal,
             label: emotionMod.feedback(next, this.cfg).label };
  }

  // 给未来 AI / 集成方用的一句话接口，主进程 IPC 和 webhook 都调到这
  nudgeMood(raw = {}) {
    return this.applyMoodInput({
      mode: raw.mode === 'delta' ? 'delta' : 'target',
      valence: raw.valence, arousal: raw.arousal,
      dv: raw.dv, da: raw.da, weight: raw.weight,
      confidence: raw.confidence ?? 0.6,
      source: String(raw.source || 'external').slice(0, 40),
      reason: String(raw.reason || '外部情绪输入').slice(0, 160)
    });
  }

  setScene(scene, minutes = 120) {
    if (!this.cfg.scenes?.[scene]) return { ok: false, error: 'unknown-scene' };
    this.manual = { scene, until: this.now().getTime() + clamp(Number(minutes), 1, 720) * 60000 };
    this.store.write('manual.json', this.manual);
    this.sceneState.since = 0;   // 允许立即生效，不受最短驻留挡住
    this.tick();
    return { ok: true, scene, until: this.manual.until };
  }

  clearScene() {
    this.manual = { scene: null, until: 0 };
    this.store.write('manual.json', this.manual);
    this.sceneState.since = 0;   // 清除手动覆盖应立即回到自动判定，不受最短驻留限制
    this.tick();
    return { ok: true };
  }

  setMood(mood) {
    const r = emotionMod.explicit(this.emotion, mood, this.cfg, this.now());
    if (!r.record) return { ok: false, error: 'unknown-mood' };
    // 「设置我的心情」是用户明确表态：锁定到再次手动修改或点「回到自动」，
    // 外部弱信号不能把它冲掉，否则用户刚选完就被 AI 改回去，会非常烦躁。
    this.manualMood = { key: mood, at: this.now().getTime() };
    this.store.write('manual-mood.json', this.manualMood);
    this.moodBus.record({
      mode: 'target', valence: (this.cfg.emotion?.explicitMoods || {})[mood]?.valence,
      arousal: (this.cfg.emotion?.explicitMoods || {})[mood]?.arousal,
      confidence: 1, source: 'explicit', reason: `用户手动设定：${mood}`
    });
    this.commitEmotion(r.state, r.record);
    this.tick();
    return { ok: true, mood, label: emotionMod.feedback(this.emotion, this.cfg).label,
             manual: true };
  }

  clearMood() {
    this.manualMood = null;
    this.store.write('manual-mood.json', null);
    this.tick();
    this.emitBrief(true);
    return { ok: true, manual: false };
  }

  setSetting(key, value) {
    if (!(key in (this.cfg.settings || {}))) return { ok: false, error: 'unknown-setting' };
    const cur = this.store.read('settings.json', {});
    cur.settings = { ...(cur.settings || {}) };
    // 开启 webhook 却没有 token：生成随机 token，否则接口拒绝启动。
    const generatedToken = key === 'webhook' && value === true
      ? settingsMod.ensureWebhookToken(this.settings) : null;
    if (generatedToken) cur.settings.webhookToken = generatedToken;
    this.settings[key] = value;
    cur.settings[key] = value;
    this.store.write('settings.json', cur);
    if (key === 'webhook' || key === 'webhookPort' || key === 'webhookToken' || key === 'mail') {
      this.hub.stop();
      this.hub.cfg = { settings: this.settings };
      this.hub.start();
    }
    this.log(`[assistant] setting ${key}=${settingsMod.settingLogText(key, value)}`);
    this.emitBrief(true);
    return generatedToken ? { ok: true, token: generatedToken } : { ok: true };
  }

  setLocation(loc) {
    if (!Number.isFinite(Number(loc.latitude)) || !Number.isFinite(Number(loc.longitude))) {
      return { ok: false, error: 'bad-location' };
    }
    this.location = {
      name: String(loc.name || '当前位置').slice(0, 40),
      latitude: Number(loc.latitude), longitude: Number(loc.longitude), timezone: 'auto'
    };
    this.cfg = { ...this.cfg, location: this.location };
    this.lastWeatherAt = 0;
    this.refreshWeather();
    return { ok: true, location: this.location };
  }

  addEvent(e) {
    if (!e || !e.title || !e.at) return { ok: false, error: 'title/at required' };
    this._eventSeq = (this._eventSeq || 0) + 1; // 同一毫秒会撞 Date.now()，序号保证 id 唯一
    const item = {
      id: `evt-${Date.now().toString(36)}-${this._eventSeq.toString(36)}`, repeat: 'none', leadMin: 10,
      scene: 'work', enabled: true, actions: ['done', 'snooze'], ...e
    };
    this.events.push(item);
    this.store.write('events.json', this.events);
    return { ok: true, event: item };
  }

  removeEvent(id) {
    const n = this.events.length;
    this.events = this.events.filter((e) => e.id !== id);
    this.store.write('events.json', this.events);
    return { ok: this.events.length < n };
  }

  // 自然语言快速提醒：一句话 → 一次性日程事件（ISO 触发时间）。
  // 解析失败原样返回 error/hint，绝不静默造出空标题或时间已过的事件。
  quickAdd(text) {
    const raw = String(text || "").trim().slice(0, 200);
    const r = quickaddMod.parse(text, this.now());
    if (!r.ok) {
      // 没写时间的句子先交给插件；核心记录不依赖示例插件，没人接单时由宿主建成 30 分钟提醒。
      if (r.error === "no-time-found" && raw) {
        const noteRec = this.addNote(raw);
        const handled = this.ctx.note ? this.ctx.note(raw) : 0;
        if (handled > 0) {
          this.log(`[note] "${raw.slice(0, 40)}" -> ${handled} plugin(s)`);
          return { ok: true, kind: "note", text: raw, ...(noteRec.ok ? { noteId: noteRec.note.id } : {}) };
        }
        const at = new Date(this.now().getTime() + 30 * 60 * 1000);
        const iso = `${stamp(at).replace(' ', 'T')}:00`;
        const added = this.addEvent({
          title: `回看：${raw.slice(0, 60)}`,
          at: iso,
          repeat: 'none',
          leadMin: 0,
          scene: this.sceneState.scene,
          priority: 'normal',
          body: '随手记 · 30 分钟后',
          actions: ['done', 'snooze']
        });
        if (!added.ok) return added;
        this.emit("toast", { text: "记下了，30 分钟后提醒你", tone: "calm" });
        this.emitBrief(true);
        return { ok: true, kind: "note", text: raw, event: added.event, fallback: true, ...(noteRec.ok ? { noteId: noteRec.note.id } : {}) };
      }
      return r;
    }
    const added = this.addEvent({
      title: r.title,
      at: r.iso,                        // 一次性 ISO；reminders 只在当天命中
      repeat: 'none',
      leadMin: 0,                       // 到点就弹，不再提前
      scene: this.sceneState.scene,
      priority: 'high',
      body: `快速提醒 · ${r.pretty}`,
      actions: ['done', 'snooze']
    });
    if (!added.ok) return added;
    // 桌宠也确认一句：用户可能是从托盘进来的，不一定会看面板。
    this.emit("toast", { text: "已设好提醒", tone: "calm" });
    this.log(`[quickadd] "${r.title}" at=${r.iso} (${r.pretty})`);
    // 若触发点已落在当前评估窗口内（比如「1分钟后」），立即让调度器看一眼
    this.tick();
    this.emitBrief(true);
    return { ok: true, event: added.event, pretty: r.pretty, iso: r.iso };
  }

  // ---------- 通知接入 ----------
  push(raw, source = 'internal') {
    // bot 新建的待办（如 todo_create）不受入站总开关影响；去重与免打扰 gate 照旧。
    if (this.settings.notifications === false && source !== 'internal' && source !== 'bot') return false;
    const item = inboxMod.normalize(raw, source, this.now(), this.cfg);
    if (!item) return false;
    const r = inboxMod.merge(this.items, item, Number(this.settings.maxCards || 6) * 4);
    if (!r.added) { this.log(`[inbox] duplicate ${item.fp}`); return false; }
    this.items = r.list;
    this.stats.notifications++;
    this.store.write('cards.json', this.items);
    this.log(`[inbox] ${source} ${item.kind} "${item.title}" prio=${item.priority}`);
    // F3：同一入站通知只通过去重后的这一条路径递给自动化触发器。
    try { this.emit('inbound', { source, item }); } catch { /* 监听者失败不影响提醒 */ }
    // 及时性：邮件/通知不走 20s 节流，但仍过免打扰门
    // 用通知自身的优先级过门：urgent 可以穿透深夜，normal 必须安静等待
    const why = reminderMod.gate({ now: this.now(), cfg: this.cfg, scene: this.sceneState.scene, emotionState: this.emotion, settings: this.settings }, item.priority);
    if (why) {
      this.log(`[inbox] held ${item.id} reason=${why}`);
      this.cardQueue.push(item.id);   // 免打扰结束后补弹
    } else {
      this.showCard(item, true);
    }
    this.emitBrief(true);
    return true;
  }

  // ---------- 心跳 ----------
  tick() {
    const now = this.now();
    const t = now.getTime();

    // 前台应用线索默认关闭：macOS 需要辅助功能权限，不能默默弹授权框
    if (this.settings.frontmostApp !== false && t - (this._appAt || 0) > 4000) {
      this._appAt = t;
      this.readFrontApp();
    } else if (this.settings.frontmostApp === false) {
      this.frontApp = null;
    }

    // 情绪随时间回归基线
    const dt = Math.max(0, t - this.lastEmotionAt);
    if (dt > 1000) {
      this.emotion = emotionMod.decay(this.emotion, dt, this.cfg);
      this.lastEmotionAt = t;
    }
    // 外部 provider 周期采样。默认只有本地规则；remote-ai 没在设置里打开时
    // 连一次请求都不会发。poll 是异步的，用闸门防止慢接口堆积。
    if (!this._moodPolling) {
      this._moodPolling = true;
      this.moodBus.poll({
        scene: this.sceneState.scene, frontApp: this.frontApp,
        weather: this.weather, sys: this.sys,
        emotion: {
          valence: this.emotion.valence, arousal: this.emotion.arousal,
          label: emotionMod.feedback(this.emotion, this.cfg).key
        }
      }, t).then((inputs) => {
        for (const i of inputs) this.applyMoodInput(i, { recorded: true });
      }).catch(() => {}).finally(() => { this._moodPolling = false; });
    }
    if (this.sceneState.scene === 'rest') this.signal('lateNight');
    if (this.weather && this.weather.rain) this.signal('rain');

    // 场景判定（自动关闭时保持手动/当前场景）
    if (this.settings.autoScene !== false) {
      const res = sceneMod.resolveScene({
        now, cfg: this.cfg, events: this.events, appHint: this.frontApp,
        weather: this.weather, manual: this.manual, prev: this.sceneState
      });
      // 注意顺序：from 必须取自「覆盖之前」的状态。
      // 之前是先赋值再读 this.sceneState.scene，导致历史里 from 恒等于 to，
      // 记录看起来有内容、其实全是「自己切到自己」。
      const prevScene = this.sceneState.scene;
      const changed = res.scene !== prevScene;
      this.sceneState = { scene: res.scene, since: res.since, scores: res.scores, reason: res.reason, confidence: res.confidence };
      // prevScene 为空说明这是本次安装的首次判定——那是「初始化」，不是「切换」，
      // 记进历史只会得到一条 from 为空的假记录。
      if (changed && prevScene) {
        this.stats.sceneChanges++;
        this.store.append('scene-history.json', { at: t, from: prevScene, to: res.scene, reason: res.reason, scores: res.scores }, 300);
        this.log(`[scene] ${res.scene} (${res.reason}) ${JSON.stringify(res.scores)}`);
        this.emit('scene', { scene: res.scene, ...res });
        this.emitBrief(true);
      }
    }

    // 天气刷新：TTL 到期才请求，失败自动用缓存
    if (this.settings.weather !== false && t - this.lastWeatherAt > Number(this.cfg.weather?.ttlMs || 1800000)) {
      this.lastWeatherAt = t;
      this.refreshWeather();
    }

    // 提醒评估
    if (this.settings.reminders !== false) {
      const r = reminderMod.evaluate({
        now, cfg: this.cfg, events: this.events,
        scene: this.sceneState.scene, sceneSince: this.sceneState.since || t,
        sessionMin: Math.max(0, (t - this.startedAt) / 60000),
        emotionState: this.emotion, weather: this.weather, sys: this.sys,
        settings: this.settings, fired: this.fired, notifications: this.items,
        userRules: this.featureEnabled("assistant.rules") ? (this.userRules || []) : [],
      });
      for (const why of r.suppressed) this.log(`[reminder] held ${why.key} reason=${why.reason}`);
      for (const cand of r.candidates) {
        // snooze 唤醒复用原卡片，不新建重复项；下面的 wake 循环会把它重置为 pending
        if (cand.kind === 'notification') { this.cardQueue.push(cand.id); continue; }
        const merged = inboxMod.merge(this.items, cand, Number(this.settings.maxCards || 6) * 4);
        if (!merged.added) continue;
        this.items = merged.list;
        this.cardQueue.push(cand.id);
        this.stats.reminders++;
      }
    }

    // 到点补弹：snoozed 卡片重新入队
    for (const it of this.items) {
      if (it.status === 'snoozed' && it.wakeAt && it.wakeAt <= t && it.wakeAt > (it._wakeHandledAt || 0)) {
        it._wakeHandledAt = t;
        it.status = 'pending';
        it.shownAt = 0;
        if (!this.cardQueue.includes(it.id)) this.cardQueue.push(it.id);
        this.log(`[reminder] wake ${it.id}`);
      }
    }

    this.threadCards.evaluate(t);
    this.pump(t);
    if (t - this.lastBriefAt > 2000) this.emitBrief();
    if (t - (this._persistAt || 0) > 10000) { this._persistAt = t; this.persist(); }
  }

  // 前台应用是场景判定里唯一的「实时外部输入」。用 lsappinfo 而不是 osascript：
  // 后者问 System Events 需要辅助功能授权，默认弹框、用户一拒就永久失效，
  // 于是这条线索一直静默为空——场景看起来就只剩「看表」。
  readFrontApp() {
    platform.frontAppName((name) => {
      let next = name || null;
      // 前台是小羯自己（刚启动被 open 激活、刚点开面板）时不算线索，保留上一次真实值。
      // 每个「自己在前台」的时段只记一行，既不刷屏，又能看出采样确实在跑。
      if (next && this.selfNames.has(String(next).toLowerCase())) {
        if (!this._selfFront) {
          this._selfFront = true;
          this.log(`[frontapp] self (${next}) 忽略，沿用 ${this.frontApp || '-'}`);
        }
        this.frontAppAt = this.now().getTime();
        return;
      }
      this._selfFront = false;
      const prev = this.frontApp;
      this.frontApp = next;
      this.frontAppAt = this.now().getTime();
      // 只在变化时记一行：这条日志是「前台应用线索真的在跑」的运行时证据，
      // 面板上「前台应用」那一行显示的也是这个值。
      if (next !== prev) {
        const mapped = next ? sceneMod.appScene(next, this.cfg) : null;
        this.log(`[frontapp] ${prev || '-'} -> ${next || '-'} (${mapped || '未映射'})`);
      }
    });
  }

  async refreshWeather() {
    if (this.settings.weather === false) return;
    this.lastWeatherAt = this.now().getTime();   // 防止 tick 与显式刷新重复发请求
    const r = await weatherMod.refresh({
      cfg: { ...this.cfg, location: this.location || this.cfg.location },
      store: this.store, now: this.now(), fetchImpl: this.fetchImpl
    });
    if (r.weather) this.weather = r.weather;
    this.log(`[weather] ${r.from} ${r.weather ? weatherMod.summary(r.weather) : r.error || 'unavailable'}`);
    this.emitBrief(true);
  }

  pump(t) {
    const interval = 20000;   // 普通提醒最多 20s 一张，避免刷屏
    while (this.cardQueue.length) {
      const id = this.cardQueue[0];
      const item = this.items.find((x) => x.id === id);
      if (!item || ['done', 'dismissed', 'snoozed'].includes(item.status) || item.shownAt) {
        this.cardQueue.shift(); continue;
      }
      if (t - this.lastCardAt < interval) break;
      // 排队项在「真正展示前」必须再过一次门：否则 push 判了免打扰，
      // 下一秒 pump 又会把它弹出来，安静时段形同虚设。
      const why = reminderMod.gate({
        now: this.now(), cfg: this.cfg, scene: this.sceneState.scene,
        emotionState: this.emotion, settings: this.settings
      }, item.priority || 'normal');
      if (why) {
        if (this._lastHoldReason !== why) {
          this._lastHoldReason = why;
          this.log(`[card] queue held reason=${why} pending=${this.cardQueue.length}`);
        }
        break;  // 保留在队首，免打扰结束后自动补弹
      }
      this._lastHoldReason = null;
      this.cardQueue.shift();
      this.showCard(item, false);
      break;
    }
  }

  showCard(item, immediate) {
    const t = this.now().getTime();
    if (!immediate && t - this.lastCardAt < 3000) { this.cardQueue.unshift(item.id); return; }
    item.shownAt = t;
    this.lastCardAt = t;
    this.stats.cards++;
    // 只有调度器产出的 event/rule 需要记 fired；通知类没有 key，不污染冷却表
    if (item.kind === 'event' || item.kind === 'rule') {
      this.fired = reminderMod.commit(this.fired, item, this.now());
    }
    this.store.write('cards.json', this.items);
    this.store.write('fired.json', this.fired);
    this.log(`[card] ${item.kind}/${item.source} "${item.title}" scene=${this.sceneState.scene}`);
    // 卡片只发一次 card；气泡由 host 的 card 监听统一发，避免同一条提醒两次 toast。
    this.emit('card', this.publicItem(item));
    this.threadCards.onShown(item, t);
    this.emitBrief(true);
  }

  publicItem(x) {
    return { ...x, actions: actionMod.availableActions(x, this.cfg) };
  }

  // ---------- 输出 ----------
  track24h() {
    const cutoff = this.now().getTime() - 24 * 3600000;
    const pts = this.emotionTrack
      .filter((x) => x && Number(x.at) >= cutoff)
      .slice(-160)
      .map((x) => ({ at: x.at, v: x.valence, a: x.arousal, label: x.label }));
    if (pts.length <= 80) return pts;
    const step = Math.ceil(pts.length / 80);
    return pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  }

  // 场景判定依据：把「命中哪些规则、前台应用映射到哪个场景、日程在不在窗口内、
  // 换场景的门槛多高」逐项算出来给面板。
  // 这些值都由 scene.js 的同一套函数现算，跟 resolveScene 用的是同一个真相源——
  // 面板显示的数字和真正参与打分的数字不可能对不上。
  sceneEvidence() {
    const cfg = this.cfg;
    const now = this.now();
    const appW = Number(cfg.settings?.appHintWeight ?? 0.85);
    const label = (k) => (cfg.scenes?.[k] || {}).label || k;
    const rules = (cfg.timeRules || [])
      .filter((r) => sceneMod.matchesRule(r, now))
      .map((r) => ({
        scene: r.scene, label: label(r.scene),
        from: r.from, to: r.to, weight: Number(r.weight) || 0
      }));
    const events = sceneMod.activeEvents(this.events || [], now, cfg)
      .map((e) => ({ title: e.title, at: e.at, scene: e.scene, weight: 0.55 }));
    const hintScene = this.frontApp ? sceneMod.appScene(this.frontApp, cfg) : null;
    return {
      rules,
      app: {
        name: this.frontApp || null,
        scene: hintScene,
        sceneLabel: hintScene ? label(hintScene) : null,
        weight: appW,
        at: this.frontAppAt || 0,
        enabled: this.settings.frontmostApp !== false
      },
      events,
      weather: this.weather ? { rain: !!this.weather.rain, desc: this.weather.desc || '' } : null,
      margin: Number(cfg.settings?.sceneMargin ?? 0.18),
      dwellMs: Number(cfg.settings?.minDwellMs ?? 180000),
      // 映射表原样带过去，面板可以展示「哪个 App 会算成哪个场景」
      hints: cfg.appHints || {},
      weights: { time: 1, app: appW, event: 0.55, rain: 0.08 }
    };
  }

  brief() {
    const scene = this.sceneState.scene;
    const meta = this.cfg.scenes?.[scene] || { label: scene, tone: 'calm' };
    const fb = emotionMod.feedback(this.emotion, this.cfg);
    const wh = weatherMod.hints(this.weather, scene);
    const pending = this.items.filter((x) => !['done', 'dismissed'].includes(x.status));
    return {
      enabled: this.settings.enabled !== false,
      scene, sceneLabel: meta.label, sceneTone: meta.tone, sceneHint: meta.hint,
      sceneReason: this.sceneState.reason || '-',
      // 判定依据：面板要能把「为什么是这个场景」摊开给用户看，
      // 只给一个结论字符串的话，用户没法判断它是真算的还是写死的。
      sceneConfidence: this.sceneState.confidence ?? 0,
      sceneScores: this.sceneState.scores || {},
      sceneSince: this.sceneState.since || 0,
      sceneAgeMin: Math.max(0, Math.round((this.now().getTime() - (this.sceneState.since || 0)) / 60000)),
      frontApp: this.frontApp || null,
      frontAppScene: this.frontApp ? sceneMod.appScene(this.frontApp, this.cfg) : null,
      sceneHistory: (this.store.read('scene-history.json', []) || []).slice(-6),
      // 线索拆解：面板要能摊开「谁给了分、给了多少」，否则用户只能看到一个结论字符串
      sceneEvidence: this.sceneEvidence(),
      manual: !!(this.manual && this.manual.scene && this.now().getTime() < this.manual.until),
      manualUntil: this.manual ? this.manual.until : 0,
      emotion: {
        key: fb.key, label: fb.label, tone: fb.tone, bubble: fb.bubble,
        valence: this.emotion.valence, arousal: this.emotion.arousal,
        confidence: this.emotion.confidence, intensity: fb.intensity ?? 0.7,
        pet: fb.pet || 'idle', source: this.emotion.source || 'baseline'
      },
      // 情绪总线的轻量元信息：渲染端据此知道是否手动锁定、AI 来源是否启用
      mood: {
        manual: this.manualMood ? this.manualMood.key : null,
        source: this.emotion.source || 'baseline',
        aiEnabled: this.settings.moodAi === true && !!this.settings.moodAiEndpoint,
        providers: this.moodBus.providers().map((p) => ({ id: p.id, state: p.state }))
      },
      weather: this.weather ? {
        ...this.weather, summary: weatherMod.summary(this.weather), hints: wh
      } : null,
      pending: pending.map((x) => this.publicItem(x)),
      events: this.events,
      // 情绪轨迹：近 24h、最多 80 个点（valence -1..1 / arousal 0..1），面板画迷你曲线
      emotionTrack: this.track24h(),
      settings: this.settings,
      location: this.location || this.cfg.location,
      moods: Object.keys(this.cfg.emotion?.explicitMoods || {}),
      scenes: Object.entries(this.cfg.scenes || {}).map(([k, v]) => ({ id: k, label: v.label })),
      stats: this.stats,
      clock: stamp(this.now()),
      // 临时免打扰（Attention）：渲染器 mind.js 读它压住自主生活；面板可显示截止时间。
      attention: {
        quietUntil: Number((this.memory && this.memory.attention && this.memory.attention().quietUntil) || 0)
      }
    };
  }

  emitBrief(force = false) {
    const t = this.now().getTime();
    if (!force && t - this.lastBriefAt < 2000) return;
    this.lastBriefAt = t;
    this.emit('brief', this.brief());
  }

  debug() {   // 门禁：注入通知/快进时间/取内部状态
    return {
      scene: this.sceneState, emotion: this.emotion, weather: this.weather,
      fired: this.fired, items: this.items, settings: this.settings, stats: this.stats,
      actions: this.actionLog.slice(-16),
      // 分账要能看得见：动作 / 卡片 / 本地微反应各有各的计数（门禁按种类断言）
      actionCount: this.actionCount || 0,
      cardCount: this.cardCount || 0,
      microCount: this.microCount || 0,
    };
  }
}

// 卡片动作方法组（act）：执行 + 落盘 + 广播 + 账本，见 card-actions.js
Object.assign(AssistantService.prototype, require('./card-actions'));
// 视图/回报方法组（moodSnapshot 等），见 views.js
Object.assign(AssistantService.prototype, require('./views'));
// B3 助理数据域：待办 / 提醒 / 随手记的 list / update / complete / delete（见 data-api.js）
Object.assign(AssistantService.prototype, require('./data-api'));

module.exports = { AssistantService, DEFAULTS };
