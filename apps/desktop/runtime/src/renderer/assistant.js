// assistant.js — 面板渲染：主进程推 brief/card，写回只经 petAPI.assistant*；按钮必须回显结果到 footer。
(() => {
  const api = window.petAPI;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const S = {
    brief: null, mood: null, items: [], tasks: [], pluginNames: {}, plugins: [], pluginsLoaded: false, packInfo: null, petSettings: null, extensions: [],
    catalog: null, features: null,
    view: 'todo', subs: { care: 'chat', pet: 'packs', settings: 'general' },
    flashId: null, msgTimer: null, undoId: null, undoTimer: null, openDiag: null, confirm: null, confirmTimer: null,
    chat: [], chatSig: '', chatStatus: null, voice: null, recording: null
  };
  // 核心一级 3 个（待办 / 宠物 / 设置）；其他页面由插件 panel 声明追加，见 panel-nav.js。
  const SUBTABS = {
    pet: [['packs', '宠物包'], ['stories', '剧情', 'pet.stories'], ['plugins', '插件'], ['memory', '记忆', 'pet.memory']],
    settings: [['general', '通用'], ['rules', '提醒规则', 'assistant.rules'], ['map', '发现']],
  };
  const VIEW_OF = {
    care: { chat: 'chat' },
    pet: { packs: 'packs', stories: 'stories', plugins: 'plugins', memory: 'memory' },
    settings: { general: 'settings', advanced: 'advanced', map: 'map', rules: 'rules' },
  };
  const MAIN_VIEWS = new Set(['todo', 'care', 'pet', 'settings']);
  // 旧页名继续可用：场景/情绪诊断已移进「高级与开发者」，旧入口重定向到高级页。
  const LEGACY_VIEW = {
    chat: 'care', scene: 'settings', mood: 'settings', events: 'todo',
    settings: 'settings', plugins: 'pet', agent: 'settings', packs: 'pet', system: 'settings',
    advanced: 'settings', map: 'settings', memory: 'pet', rules: 'settings', general: 'settings',   // S1–S3：托盘/功能地图直达高级页、地图、记忆与提醒规则
  };
  const LEGACY_SUB = { settings: 'general', general: 'general', plugins: 'plugins', packs: 'packs', agent: 'advanced', advanced: 'advanced', scene: 'advanced', mood: 'advanced', map: 'map', memory: 'memory', stories: 'stories', rules: 'rules' };
  function setView(v) { window.panelExtensions?.stop?.();
    if (MAIN_VIEWS.has(v)) { S.view = v; if (v === 'settings') S.subs.settings = 'general'; else if (v === 'pet') S.subs.pet = 'packs'; return; }
    if (!LEGACY_VIEW[v]) return;
    S.view = LEGACY_VIEW[v];
    const sub = LEGACY_SUB[v] || v;
    // 高级页不是常驻二级 tab，只能从设置底部进；旧入口进来后展开对应诊断折叠区。
    if ((VIEW_OF[S.view] || {})[sub]) S.subs[S.view] = sub;
    if (v === 'scene' || v === 'mood') S.openDiag = v;
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // 用户输入时跳过重绘，否则 2s 推送清空输入框；只认输入控件，按钮聚焦不算「忙」。
  const viewBusy = (el) => {
    const a = document.activeElement;
    return !!(a && el && el.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName));
  };

  const KIND = { event: '日程', rule: '主动提醒', notification: '通知', task: '待办' };
  const SOURCE = { calendar: '日程', webhook: '通知接口', mail: '邮件', internal: '本机', message: '消息', notification: '通知', system: '系统', bot: '小羯' };
  const KIND_ICON = {
    event: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="3.5" width="12" height="10.5" rx="2"/><path d="M2 6.5h12M5.5 2v3M10.5 2v3"/></svg>',
    rule: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.3l2 1.2"/></svg>',
    notification: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="3.5" width="12" height="9" rx="2"/><path d="M2.5 4.5L8 9l5.5-4.5"/></svg>'
  };
  const EMPTY_ICON = '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="16" cy="16" r="11"/><path d="M11 16.5l3.2 3.2L21 13"/></svg>';

  function hhmm(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function say(text) {
    $('#msg').textContent = text; clearTimeout(S.msgTimer);
    S.msgTimer = setTimeout(() => { $('#msg').textContent = ''; }, 3200);
  }

  async function refresh() {
    const [b, m, pt, pl, pi, st, bounds, login, about, cap] = await Promise.all([
      api.assistantBrief(),
      api.assistantMoodSnapshot ? api.assistantMoodSnapshot() : Promise.resolve(null),
      api.pluginTasks ? api.pluginTasks() : Promise.resolve(null),
      api.pluginList ? api.pluginList() : Promise.resolve(null),
      api.getActivePackInfo ? api.getActivePackInfo() : Promise.resolve(null),
      api.getSettings ? api.getSettings() : Promise.resolve(null),
      api.getMoveBounds ? api.getMoveBounds() : Promise.resolve(null),
      api.getLoginItem ? api.getLoginItem() : Promise.resolve(null),
      api.about ? api.about({ silent: true }) : Promise.resolve(null),
      api.capabilitiesList ? api.capabilitiesList() : Promise.resolve(null)
    ]);
    if (b && b.ok !== false) { S.brief = b; S.items = b.pending || []; }
    if (m && m.ok !== false) S.mood = m;
    if (pt && pt.ok) S.tasks = (pt.tasks || []).filter((t) => t.status === 'open');
    if (pl && pl.ok) {
      S.plugins = pl.plugins || [];
      S.pluginNames = Object.fromEntries(S.plugins.map((p) => [p.id, p.name || p.id]));
      S.pluginsLoaded = true;
    }
    if (pi && pi.ok !== false) S.packInfo = pi;
    if (st && st.ok !== false) { S.petSettings = st; if (window.panelExtensions) S.extensions = await window.panelExtensions.fetch(api); }
    if (bounds && bounds.win) S.petWidth = bounds.win.width;
    if (login && login.ok) S.loginItem = !!login.enabled;
    if (about && about.ok) S.about = about;
    if (cap && cap.ok) {
      S.catalog = cap;
      S.features = Object.fromEntries((cap.entries || []).filter((e) => e.kind === 'feature').map((e) => [e.id, e.enabled]));
    }
    render();
  }

  const chatUI = window.createChatUI({ api, S, $, esc, say,
    openSettings: () => { S.view = 'settings'; S.subs.settings = 'general'; render(); } });
  const panelViews = window.createPanelViews({ S, $, esc, viewBusy, setView, render });
  window.PanelDiscover?.configure({ api, refresh, say });

  // ---------- 状态头 ----------
  function renderHeader() {
    const b = S.brief;
    if (!b) return;
    $('#clock').textContent = b.clock ? b.clock.slice(-5) : '--:--';
    $('#clock2').textContent = b.manual ? '手动场景' : '自动';
    const set = (id, v, x, tone) => {
      const el = $(id);
      el.dataset.tone = tone || 'calm';
      el.querySelector('.v').textContent = v || '--';
      el.querySelector('.x').textContent = x || '';
    };
    const conf = Math.round((b.sceneConfidence || 0) * 100);
    set('#chip-scene', b.sceneLabel,
      b.manual ? '手动指定' : `${b.sceneReason}${conf ? ' · ' + conf + '%' : ''}`, b.sceneTone);
    set('#chip-emotion', b.emotion.label, `置信 ${Math.round((b.emotion.confidence || 0) * 100)}%`, b.emotion.tone);
    const w = b.weather;
    // 天气是 Open-Meteo 实时拉的：把数据源和更新时间摆出来，缓存时也标明，避免被当成写死的假值。
    const wSrc = w ? (w.stale ? '离线缓存' : 'Open-Meteo') : '';
    const wAt = w && w.fetchedAt ? ` ${hhmm(w.fetchedAt)}` : '';
    set('#chip-weather', w ? `${w.desc} ${w.temp == null ? '' : w.temp + '°'}` : '暂不可用 ›',
      w ? `${wSrc}${wAt} · ${w.city}${w.rainProb == null ? '' : ` · 降水 ${w.rainProb}%`}${w.wind != null && w.wind >= 30 ? ` · 风 ${w.wind}km/h` : ''}` : '点此去设置天气位置', 'curious');
    const chipW = $('#chip-weather');
    if (chipW) { chipW.title = w ? `数据源 ${wSrc} · 更新于 ${wAt.trim() || '未知'} · 位置 ${w.city}` : '还没有取到天气 · 点击去设置天气位置'; chipW.setAttribute('aria-label', w ? `天气 ${w.desc}，点击打开天气设置` : '天气暂不可用，点击去设置天气位置'); }
    const wh = b.weather && b.weather.hints && b.weather.hints[0];
    const baseHint = wh ? wh.text : (b.sceneHint || '');
    const envIds = (S.packInfo && S.packInfo.activeEnvIds) || [];
    const envNames = new Map(((S.packInfo && S.packInfo.envs) || []).map((e) => [e.id, e.name || e.id]));
    const envText = envIds.map((id) => envNames.get(id) || id).join(' + ');
    // UX-07：首行只留主状态；气泡暂停的完整解释与行为调节放进 tooltip/诊断，不再挤成三句两行。
    const hintText = b.bubblePaused ? `暂停了闲聊气泡 · ${baseHint || '提醒照常'}` : (baseHint || (envText ? `当前情境：${envText}` : ''));
    const hintDetail = [b.bubblePaused ? '当前情境暂停了闲聊气泡，提醒和插件动作仍会冒泡' : '', envText ? `行为调节：${envText}` : ''].filter(Boolean).join(' · ');
    $('#hint-text').textContent = hintText || '当前情境生效中';
    const hintEl = $('#hint'); if (hintEl) hintEl.title = [hintText, hintDetail].filter(Boolean).join(' · ') || '当前情境生效中';
    $('#stats').textContent = `今日提醒 ${b.stats.reminders} 次`;
    $('#badge').textContent = S.items.length;
  }

  // ---------- 待办：2s 推送不重播入场动画，内容没变不重建 DOM，签名只由数据决定 ----------
  let todoSig = '';
  function renderTodo() {
    const b = S.brief;
    const todoItems = S.items.filter((x) => x.status !== 'snoozed');
    const sched = S.items.filter((x) => x.status === 'snoozed' && x.wakeAt).length + ((b && b.events) || []).length;   // 待办只算要处理卡片；已安排 = 稍后提醒 + 日程
    const chatOn = !!document.querySelector('#tabs .tab[data-view="care"]');   // 已有陪伴 tab 时改口「再开点别的能力」，不提示去开启已开启的 AI 伙伴
    const sig = JSON.stringify([todoItems, S.tasks, S.flashId || '', sched, chatOn]);
    if (sig === todoSig) return;
    todoSig = sig;
    const existing = new Set([
      ...[...document.querySelectorAll('#todo-list [data-item]')].map((e) => 'i:' + /** @type {HTMLElement} */ (e).dataset.item),
      ...[...document.querySelectorAll('#todo-tasks [data-task-id]')].map((e) => 't:' + /** @type {HTMLElement} */ (e).dataset.taskId),
    ]);
    const fresh = (key) => (existing.has(key) ? '' : ' enter');
    let html = '';
    if (!todoItems.length) {
      html += `<div class="empty">${EMPTY_ICON}${sched ? `暂时没有要处理的事项<br>已安排 ${sched} 条提醒，见下方` : '暂时没有待处理事项<br>在上面输入「15 分钟后提醒我喝水」试试'}<br>${chatOn ? '想再开点别的能力？' : '想让小羯陪你聊聊？'}<button type="button" class="cap-link" data-cmd="open-discover">${chatOn ? '去设置 › 发现' : '去「设置 › 发现」开启 AI 伙伴'}</button></div>`;
    } else {
      html += `<div class="section" data-section="todo-now">要处理</div>`;
      for (const it of todoItems) {
        const kindLabel = KIND[it.kind] || it.kind, src = SOURCE[it.source] || it.source;
        const acts = (it.actions || []).map((a) => {
          const type = typeof a === 'string' ? a : a.type;
          const label = typeof a === 'string' ? (a === 'done' ? '完成' : a) : a.label;
          const val = typeof a === 'string' ? '' : (a.value ?? '');
          const primary = type === 'open_url' || type === 'open_mail' || type === 'open_file' || type === 'done';
          return `<button class="btn ${primary ? 'primary' : ''}" data-cmd="act" data-id="${esc(it.id)}"
            data-action="${esc(type)}" data-value="${esc(val)}">${esc(label)}</button>`;
        }).join('');
        html += `<div class="item${S.flashId === it.id ? ' flash' : ''}${fresh('i:' + it.id)}" data-item="${esc(it.id)}">
          <div class="top"><span class="dot ${esc(it.priority)}"></span>
            <span class="kind">${esc(kindLabel)}${src && src !== kindLabel ? ' · ' + esc(src) : ''}</span>
            <span class="time">${hhmm(it.receivedAt)}</span></div>
          <h3>${esc(it.title)}</h3>
          <p>${esc(it.body)}</p>
          ${it.sender ? `<div class="meta">来自 ${esc(it.sender)}</div>` : ''}
          ${it.status === 'opened' ? `<div class="meta" style="color:var(--accent)">已打开 · 处理完记得标记完成</div>` : ''}
          <div class="btnrow">${acts}</div>
        </div>`;
      }
    }
    $('#todo-list').innerHTML = html;
    // 插件事项只在存在时出现，不与「要处理」抢同等权重。
    let thtml = '';
    if (S.tasks.length) {
      thtml += `<div class="section" data-section="todo-tasks" style="margin-top:12px">插件事项</div>`;
      for (const t of S.tasks) {
        const due = typeof t.dueAt === 'number' ? hhmm(t.dueAt) : '无期限';
        const overdue = typeof t.dueAt === 'number' && t.dueAt <= Date.now();
        const who = S.pluginNames[t.pluginId] || t.pluginId;
        thtml += `<div class="item${fresh('t:' + t.id)}" data-task-id="${esc(t.id)}">
          <div class="top"><span class="dot ${overdue ? 'high' : 'low'}"></span>
            <span class="kind">插件任务 · ${esc(who)}</span>
            <span class="time">${esc(due)}${overdue ? ' · 已到期' : ''}</span></div>
          <h3>${esc(t.title)}</h3>
          <div class="btnrow">
            <button class="btn primary" data-cmd="task-done" data-id="${esc(t.id)}">完成</button>
            <button class="btn" data-cmd="task-fail" data-id="${esc(t.id)}">失败</button>
          </div>
        </div>`;
      }
    }
    $('#todo-tasks').innerHTML = thtml;
  }

  // ---------- 日程：默认收起；签名避免 2s 推送重建，否则失焦草稿会被清掉 ----------
  let eventsSig = '', eventsOpen = false, eventsFlash = '';
  function renderEvents(force = false) {
    const box = $('#events-inner');
    if (!box || viewBusy(box)) return;   // 正在填表时不重绘
    const b = S.brief;
    const snoozed = S.items.filter((x) => x.status === 'snoozed' && x.wakeAt);
    const list = (b && b.events) || [];
    const prev = box.querySelector('details[data-fold="todo-events"]');
    if (force) { eventsOpen = true; eventsSig = ''; } else if (prev) eventsOpen = prev.open;   // forceOpen：不读旧 open，也不走 sig 早退
    const sig = JSON.stringify([snoozed, list, (b && b.scenes) || [], eventsOpen, eventsFlash]);
    if (sig === eventsSig) return;
    eventsSig = sig;
    const count = snoozed.length + list.length;
    let html = `<details class="fold" data-fold="todo-events"${eventsOpen ? ' open' : ''}>
      <summary>日程与已安排${count ? `（${count}）` : ''}</summary>
      <div class="section" data-section="todo-scheduled">已安排</div>`;
    if (snoozed.length) {
      for (const it of snoozed) {
        html += `<div class="item" style="padding:8px 10px">
          <div class="top"><span class="dot low"></span>
          <span class="kind">稍后提醒</span><span class="time">${hhmm(it.wakeAt)}</span></div>
          <h3>${esc(it.title)}</h3>
          <div class="btnrow"><button class="btn ghost" data-cmd="act" data-id="${esc(it.id)}" data-action="done">完成</button></div></div>`;
      }
    }
    html += `<div class="section" style="margin-top:12px">日程（每天按时间自动提醒）</div>`;
    if (!list.length) html += `<div class="empty">${EMPTY_ICON}还没有日程</div>`;
    for (const e of list) {
      const rep = { none: '仅一次', daily: '每天', weekdays: '工作日', weekends: '周末' }[e.repeat] || e.repeat;
      html += `<div class="item${eventsFlash === e.id ? ' flash' : ''}" data-event-id="${esc(e.id)}"><div class="top"><span class="dot"></span>
        <span class="kind">${esc((((b && b.scenes) || []).find((s) => s && s.id === e.scene) || {}).label || e.scene || 'work')} · ${esc(rep)}</span><span class="time">${esc(e.repeat === 'none' ? hhmm(e.at) : e.at)}</span></div>
        <h3><span class="evt-title">${esc(e.title)}</span>${/^demo-/.test(String(e.id || '')) ? ' <span class="sample-tag" title="随包示例日程，可删除">示例</span>' : ''}</h3><p>${esc(e.body || '提前 ' + (e.leadMin ?? 10) + ' 分钟提醒')}</p>
        <div class="btnrow">${S.confirm === `del-event:${e.id}`
          ? `<button class="btn primary" data-cmd="del-event-confirm" data-id="${esc(e.id)}">确认删除</button><button class="btn ghost" data-cmd="del-event-cancel">取消</button>`
          : `<button class="btn ghost" data-cmd="del-event" data-id="${esc(e.id)}">删除</button>`}</div></div>`;
    }
    html += `<div class="section" style="margin-top:14px">添加一条</div>
      <div class="field"><input id="ev-title" placeholder="事项名称" aria-label="日程名称" style="flex:1"><input id="ev-at" placeholder="09:30" aria-label="日程时间" style="width:64px"></div>
      <div class="field">
        <select id="ev-repeat" aria-label="重复方式" style="flex:1"><option value="weekdays">工作日</option><option value="daily">每天</option><option value="weekends">周末</option><option value="none">仅一次（ISO 时间）</option></select>
        <select id="ev-scene" aria-label="日程场景" style="width:92px">${((b && b.scenes) || []).map(s => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join('')}</select>
      </div>
      <button class="btn primary" data-cmd="add-event" style="width:100%">加入日程</button>
    </details>`;
    box.innerHTML = html;
    if (force) { box.querySelector('.item.flash')?.scrollIntoView({ block: 'nearest' }); setTimeout(() => { eventsFlash = ''; eventsSig = ''; renderEvents(); }, 2400); }
  }
  // 删除日程先进入确认态，5 秒无操作自动回退；避免误点直接删掉。
  function armDel(id) {
    S.confirm = `del-event:${id}`; clearTimeout(S.confirmTimer);
    S.confirmTimer = setTimeout(() => { S.confirm = null; eventsSig = ''; renderEvents(); }, 5000);
    eventsSig = ''; renderEvents(); say('再点一次确认删除');
  }

  // ---------- 场景：分数/线索/门槛/历史全来自 scene.js，用户才能判断它是算出来的 ----------
  function renderScene() {
    const b = S.brief;
    if (!b) return;
    const ev = b.sceneEvidence || {};
    const scores = b.sceneScores || {};
    const scenes = b.scenes || [];
    const cur = b.scene;
    const labelOf = (id) => {
      const hit = scenes.find((s) => s.id === id);
      return hit ? hit.label : (id || '-');
    };
    const top = Math.max(0.001, ...scenes.map((s) => Number(scores[s.id] || 0)));

    // 1) 结论卡
    const conf = Math.round((b.sceneConfidence || 0) * 100);
    const left = b.manual ? Math.max(0, Math.round(((b.manualUntil || 0) - Date.now()) / 60000)) : 0;
    let html = `<div class="item" style="margin-bottom:10px">
      <div class="top"><span class="dot ${b.manual ? 'high' : ''}"></span>
        <span class="kind">${b.manual ? '手动覆盖 · ' + left + ' 分钟后失效' : '自动判定'}</span>
        <span class="time">已驻留 ${b.sceneAgeMin || 0} 分钟</span></div>
      <h3 style="font-size:14px;margin-top:7px">${esc(b.sceneLabel)}</h3>
      <p>${esc(b.sceneReason || '-')}${conf ? ` · 置信 ${conf}%` : ''}</p>
      ${b.sceneHint ? `<div class="meta">${esc(b.sceneHint)}</div>` : ''}
    </div>`;

    // 情境（env）是底层倍率，不是场景；让用户知道它此刻在影响什么。
    const active = (S.packInfo && S.packInfo.activeEnvIds) || [];
    if (active.length) {
      const names = new Map(((S.packInfo && S.packInfo.envs) || []).map((e) => [e.id, e.name || e.id]));
      html += `<div class="meta" data-section="active-envs" style="margin-bottom:10px">情境影响：${esc(active.map((id) => names.get(id) || id).join(' + '))}（调整速度 / 气泡 / 微动作，不改变场景）</div>`;
    }

    // 2) 评分条：条形长度按当前最高分归一化，0 分不画
    html += `<div class="section">候选评分 · 加权求和取最高分</div><div class="scores">`;
    for (const s of scenes) {
      const v = Number(scores[s.id] || 0);
      const pct = v <= 0 ? 0 : clamp((v / top) * 100, 3, 100);
      html += `<div class="score ${s.id === cur ? 'cur' : ''}">
        <span class="sk">${esc(s.label)}</span>
        <span class="sb"><i style="width:${pct.toFixed(1)}%"></i></span>
        <span class="sv">${v.toFixed(2)}</span></div>`;
    }
    html += `</div>`;

    // 3) 线索拆解
    const clue = (k, text, on) =>
      `<div class="clue"><div class="ck"><span class="cd ${on ? 'on' : ''}"></span>${esc(k)}</div>
        <div class="cv">${text}</div></div>`;
    html += `<div class="section" style="margin-top:12px">线索拆解</div>`;
    const rules = ev.rules || [];
    html += clue('时间规则', rules.length
      ? rules.map((r) => `${esc(r.from)}–${esc(r.to)} → ${esc(r.label)} <b>+${Number(r.weight).toFixed(2)}</b>`).join('<br>')
      : '当前时段没有命中的规则', rules.length > 0);

    const app = ev.app || {};
    let appTxt;
    if (!app.enabled) appTxt = '已在设置里关闭前台应用感知';
    else if (!app.name) appTxt = '正在读取前台应用…（每 4 秒采样一次）';
    else if (app.scene) appTxt = `${esc(app.name)} → ${esc(app.sceneLabel)} <b>+${Number(app.weight).toFixed(2)}</b>`;
    else appTxt = `${esc(app.name)} · 不在映射表里，不加分`;
    html += clue('前台应用', appTxt, !!app.scene);

    const evs = ev.events || [];
    html += clue('临近日程', evs.length
      ? evs.map((e) => `${esc(e.at)} ${esc(e.title)} <b>+${e.weight}</b>`).join('<br>')
      : '当前没有在进行中的日程', evs.length > 0);

    const w = ev.weather;
    html += clue('天气', w
      ? (w.rain ? `${esc(w.desc || '有雨')} → 居家 <b>+0.08</b> / 外出 <b>−0.04</b>` : `${esc(w.desc)} · 无加成`)
      : '天气暂不可用', !!(w && w.rain));

    // 4) 门槛：解释为什么边界时刻不会横跳
    html += `<div class="section" style="margin-top:12px">切换门槛</div>
      <div class="note">新场景要比当前领先 <b>≥ ${Number(ev.margin ?? 0.18).toFixed(2)}</b>，
      且当前场景已待满 <b>${Math.round(Number(ev.dwellMs ?? 180000) / 60000)}</b> 分钟，才允许切。
      这是 09:00、18:30 这些边界不来回横跳的原因。</div>`;

    // 5) App → 场景映射表：用网格行而不是 <pre>，后者会拆词并把不同场景挤成一行。
    const hints = ev.hints || {};
    const keys = Object.keys(hints);
    if (keys.length) {
      html += `<div class="section" style="margin-top:12px">App 映射表</div><div class="map">`;
      for (const k of keys) {
        const ws = hints[k] || [];
        const show = ws.slice(0, 5).join(' · ');
        const more = ws.length > 5 ? `  +${ws.length - 5}` : '';
        html += `<div class="maprow"><span class="mk">${esc(labelOf(k))}</span>
          <span class="mw">${esc(show)}${esc(more)}</span></div>`;
      }
      html += `</div>`;
    }

    // 6) 切换历史（from→to，倒序）
    const hist = (b.sceneHistory || []).slice().reverse();
    html += `<div class="section" style="margin-top:12px">最近切换（最多 6 条）</div>`;
    if (!hist.length) html += `<div class="note">还没有发生过切换</div>`;
    for (const h of hist) {
      html += `<div class="hist"><span class="ht">${hhmm(h.at)}</span>
        <span class="hb">${esc(h.from ? labelOf(h.from) : '首次判定')} → <b>${esc(labelOf(h.to))}</b></span>
        <span class="hr">${esc(h.reason || '')}</span></div>`;
    }
    if (html !== sceneSig) { sceneSig = html; $('#scene-inner').innerHTML = html; }
  }
  let sceneSig = '';

  // ---------- 设置、宠物与高级与开发者三个视图在 panel-views.js ----------；保持本文件不越过体量红线（check-size 上限 800 行）。

  // ---------- 情绪轨迹（近 24h 迷你曲线） ----------
  function renderTrack() {
    const pts = (S.brief && S.brief.emotionTrack) || [];
    const els = ['#mood-track'].map($).filter(Boolean);
    if (!els.length) return;
    const el = els[0];
    if (!pts.length) {
      els.forEach((x) => { x.innerHTML = '<div class="track-cap">还没有情绪记录 · 动一动我就会记</div>'; });
      return;
    }
    const W = 320, H = 54, P = 4;
    const xs = pts.map((_, i) => P + (W - 2 * P) * (pts.length === 1 ? 0.5 : i / (pts.length - 1)));
    const yv = (p) => H / 2 - clamp(p.v, -1, 1) * (H / 2 - P);
    const ya = (p) => H - P - clamp(p.a, 0, 1) * (H - 2 * P);
    const path = (fn) => pts.map((p, i) => `${i ? 'L' : 'M'}${xs[i].toFixed(1)},${fn(p).toFixed(1)}`).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="rgba(120,158,205,.25)" stroke-width="0.6"/>
      <path d="${path(ya)}" fill="none" stroke="#e2a634" stroke-width="1.2" opacity=".85" stroke-linejoin="round" stroke-linecap="round"/>
      <path d="${path(yv)}" fill="none" stroke="#2f7fd0" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
    </svg>
    <div class="track-cap"><span><i style="background:#2f7fd0"></i>愉悦度</span><span><i style="background:#e2a634"></i>唤醒度</span>
    <span style="margin-left:auto">${pts.length} 条记录</span></div>`;
    els.forEach((x) => { x.innerHTML = el.innerHTML; });
  }

  // ---------- 情绪工具：只认输入框聚焦为「忙」，按钮聚焦不能跳过重绘 ----------
  const moodBusy = () => {
    const a = document.activeElement, v = $('#mood-inner');
    return !!(a && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && v && v.contains(a));
  };

  function renderMood() {
    const el = $('#mood-inner');
    if (!el || moodBusy()) return;
    const s = S.mood, b = S.brief;
    if (!s || !b) { el.innerHTML = '<div class="note">正在读取情绪总线…</div>'; return; }
    const st = s.state || {}, fb = s.feedback || {};
    const v = clamp(Number(st.valence) || 0, -1, 1);
    const a = clamp(Number(st.arousal) || 0, 0, 1);
    const intensity = Number(fb.intensity ?? 0.7).toFixed(2);   // 无量纲强度，可 >1，别硬写成百分比
    const vPos = (v + 1) / 2 * 100;
    const vLeft = Math.min(50, vPos), vW = Math.abs(vPos - 50);
    const vColor = v >= 0 ? '#e2a634' : '#6d86b8';
    const manual = s.manual ? s.manual.key : null;

    let h = `<div class="mcard">
      <div class="mhead"><span class="mk">${esc(fb.label || '平静')}</span>
        <span class="ms">${esc(fb.key || '-')} · ${esc(st.source || s.feedback?.source || 'baseline')}</span>
        <span class="mint">强度 ${intensity}</span></div>
      <div class="meter"><span class="mk2">愉悦度</span>
        <span class="mb"><i style="left:${vLeft.toFixed(1)}%;width:${vW.toFixed(1)}%;background:${vColor}"></i></span>
        <span class="mv">${v.toFixed(2)}</span></div>
      <div class="meter"><span class="mk2">唤醒度</span>
        <span class="mb"><i style="left:0;width:${(a * 100).toFixed(1)}%;background:var(--accent)"></i></span>
        <span class="mv">${a.toFixed(2)}</span></div>
      <div class="mgrid" style="margin-top:8px">
        <div class="kv"><span class="k">置信度</span><span class="v">${Math.round((st.confidence || 0) * 100)}%</span></div>
        <div class="kv"><span class="k">手动锁定</span><span class="v ${manual ? 'on' : ''}">${manual ? esc(manual) : '自动'}</span></div>
      </div></div>`;

    h += `<div class="section">告诉我现在的心情</div><div class="pills">
      ${(s.moods || []).map((m) => `<button class="pill ${manual === m ? 'on' : ''}" data-cmd="mood" data-id="${esc(m)}">${esc(m)}</button>`).join('')}
      <button class="pill" data-cmd="mood-auto">回到自动</button></div>`;

    h += `<div class="section" style="margin-top:12px">手动微调 · 增量输入</div>
      <div class="mcard">
        <div class="slider"><label for="m-v">愉悦度</label><input type="range" id="m-v" min="-0.6" max="0.6" step="0.05" value="0"><span class="sv2" id="m-v-v">0.00</span></div>
        <div class="slider"><label for="m-a">唤醒度</label><input type="range" id="m-a" min="-0.5" max="0.5" step="0.05" value="0"><span class="sv2" id="m-a-v">0.00</span></div>
        <div class="field"><button class="btn" data-cmd="mood-nudge" style="flex:1">应用增量</button></div>
      </div>`;

    h += `<div class="desc" style="margin-top:10px">情绪是连续内部状态；心情是你手动告诉我的结果。
      远程 provider、情绪表现层与诊断曲线收在「设置 › 高级与开发者」。</div>`;

    if (h !== moodSig) {
      moodSig = h;
      el.innerHTML = h;
      const bind = (id, out) => {
        const r = $(id), o = $(out);
        if (r && o) r.addEventListener('input', () => { o.textContent = Number(r.value).toFixed(2); });
      };
      bind('#m-v', '#m-v-v'); bind('#m-a', '#m-a-v');
    }
  }
  let moodSig = '';

  // ---------- AI 接入：用户看到「它能做什么」，技术 id 只作小字辅助 ----------
  const SCOPE_INFO = {
    'agent.pet.write': ['驱动宠物', '移动 · 跟随 · 说话 · 姿态'],
    'agent.settings.write': ['修改设置', '音量、提醒间隔等'],
    'agent.telemetry.write': ['调整遥测', '档位、域覆盖与临时聚焦'],
    'agent.pack.write': ['切换包与皮肤', '情境与皮肤'],
    'agent.plugin.write': ['管理插件', '安装、启用、停用、卸载'],
    'agent.tray.write': ['托盘与退出', '显示、隐藏、召回、退出'],
  };
  let agentState = null;
  async function refreshAgent() {
    if (!api.agentStatus) return;
    const box = $('#agent-inner');
    if (!box || viewBusy(box)) return;
    try { agentState = await api.agentStatus(); } catch { return; }
    const scopes = agentState.scopes || {};
    const rows = Object.keys(scopes).map((k) => {
      const [label, desc] = SCOPE_INFO[k] || [k, ''];
      return `<div class="row"><div style="flex:1;min-width:0">
        <div class="lab">${esc(label)}</div>
        <div class="desc">${esc(desc)}${desc ? ' · ' : ''}<code>${esc(k)}</code></div></div>
        <button class="sw ${scopes[k] ? 'on' : ''}" role="switch" aria-checked="${!!scopes[k]}" data-scope="${esc(k)}" aria-label="${esc(label)}"></button></div>`;
    }).join('');
    box.innerHTML = `
      <div class="agent-card">
        <div class="agent-title">外部 Agent 接入
          <span class="${agentState.running ? 'agent-on' : 'agent-off'}">${agentState.running ? '运行中' : '未启动'}</span>
        </div>
        <div class="agent-line">socket：<code>${esc(agentState.socket || '-')}</code></div>
        <div class="agent-hint">授权后外部程序可经 socket 执行对应操作；关掉后调用返回 E_PERMISSION_DENIED。</div>
        <div class="rows">${rows}</div>
        <div class="agent-hint">试一下：<code>pnpm pet:tool pet.query</code> · <code>pnpm pet:tool pet.say --text "你好"</code></div>
      </div>`;
  }

  document.addEventListener('click', async (e) => {
    const sw = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.sw[data-scope]'));
    if (!sw || !api.agentSetScopes) return;
    const scope = sw.dataset.scope;
    const on = !sw.classList.contains('on');
    try {
      agentState = await api.agentSetScopes({ ...(agentState ? agentState.scopes : {}), [scope]: on });
      say(`${SCOPE_INFO[scope] ? SCOPE_INFO[scope][0] : scope} → ${on ? '已授权' : '已关闭'}`);
      void refreshAgent();
    } catch (err) {
      say(`授权失败：${err.message}`);
    }
  });

  const panelNav = window.createPanelNav({ S, $, esc, viewOf: VIEW_OF, subtabs: SUBTABS, api, say, onRefresh: render });

  function render() {
    renderHeader();
    panelNav.normalize();
    panelNav.renderTabs();
    renderTodo();
    renderScene();
    renderEvents();
    panelViews.renderSettings();
    renderMood();
    panelViews.renderPacks();
    panelViews.renderAdvanced(); panelViews.renderMap(); panelViews.renderMemory(); panelViews.renderStories(); panelViews.renderRules();
    renderTrack();
    const petName = (S.packInfo && S.packInfo.identity && S.packInfo.identity.petName)
      || (S.packInfo && S.packInfo.packName) || '小羯';
    const chatInput = $('#chat-input');
    if (chatInput && chatInput.placeholder !== `和${petName}说点什么…`) {
      chatInput.placeholder = `和${petName}说点什么…`;
      chatInput.setAttribute('aria-label', `和${petName}聊天`);
    }
    chatUI.render();
    const shown = panelNav.activeView();
    if (shown === 'advanced') void refreshAgent();
    if (shown === 'chat' && !S.chatStatus) void chatUI.refresh();
    panelNav.renderPluginPage();
    $('#body').classList.toggle('chat-mode', shown === 'chat');
    for (const t of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.tab'))) {
      const on = t.dataset.view === S.view;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', String(on));
    }
    panelNav.renderSubtabs();
    for (const v of document.querySelectorAll('.view')) v.classList.toggle('on', v.id === `view-${shown}`);
    if (S.openDiag) {
      const kind = S.openDiag; S.openDiag = null;
      const d = /** @type {HTMLDetailsElement | null} */ (document.querySelector(`#view-advanced details[data-fold="diag-${kind}"]`));
      if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); }
    }
  }

  // ---------- 动作（统一出口） ----------
  async function act(id, action, value) {
    const r = await api.assistantAct(id, action, value === '' ? undefined : value);
    say(r.ok ? (r.message || '已完成') : ('失败：' + r.error));
    if (r.ok && (action === 'done' || action === 'dismiss')) showUndo(id);
    await refresh();
  }

  // 完成/忽略后留一条可撤销路径，避免误点后无法恢复。
  function showUndo(id) {
    const el = $('#undo-btn'); if (!el) return;
    S.undoId = id; el.classList.remove('hidden'); clearTimeout(S.undoTimer);
    S.undoTimer = setTimeout(hideUndo, 8000);
  }
  function hideUndo() {
    const el = $('#undo-btn'); if (el) el.classList.add('hidden');
    S.undoId = null; clearTimeout(S.undoTimer);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
    const a = /** @type {HTMLElement | null} */ (document.activeElement);
    if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) { e.preventDefault(); a.blur(); return; }
    if (chatUI.cancelConfirm()) { e.preventDefault(); return; }
    if (S.confirm) {
      S.confirm = null; clearTimeout(S.confirmTimer); eventsSig = ''; renderEvents();
      e.preventDefault(); return;
    }
    e.preventDefault(); api.assistantHide(); window.panelExtensions?.stop?.();
  });

  document.addEventListener('click', async (e) => {
    if (/** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('#undo-btn'))) {
      const id = S.undoId;
      hideUndo();
      if (!id) return;
      const r = await api.assistantAct(id, 'undo');
      say(r.ok ? (r.message || '已撤销') : ('失败：' + r.error));
      await refresh();
      return;
    }
    const tab = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.tab'));
    if (tab) {
      S.view = tab.dataset.view; window.panelExtensions?.stop?.();
      // 点主 tab 回到该组默认页；高级页只能从设置底部进入。
      if (S.view === 'settings') S.subs.settings = 'general';
      if (S.view === 'pet' && (!S.packInfo || !S.petSettings)) void refresh();
      render(); return;
    }
    const sub = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.subtab'));
    if (sub) {
      S.subs[S.view] = sub.dataset.sub; window.panelExtensions?.stop?.();
      if (sub.dataset.sub === 'chat' && !S.chatStatus) void chatUI.refresh();
      render(); return;
    }
    if (/** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('#close'))) { api.assistantHide(); window.panelExtensions?.stop?.(); return; }
    const btn = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-cmd]'));
    if (!btn) return;
    const cmd = btn.dataset.cmd, id = btn.dataset.id;
    if (window.panelExtensions && await window.panelExtensions.command(cmd, id, btn, { api, say, refresh })) return;
    if (window.PanelPackActions && await window.PanelPackActions.command(cmd, id, { api, say, refresh, S })) return;
    switch (cmd) {
      case 'act': await act(id, btn.dataset.action, btn.dataset.value); break;
      case 'open-plugins': setView('plugins'); render(); break;
      case 'open-advanced': S.view = 'settings'; S.subs.settings = 'advanced'; render(); break;
      case 'open-weather': panelViews.openWeather(); break;
      case 'open-settings': S.view = 'settings'; S.subs.settings = 'general'; render(); break;
      case 'open-discover': S.view = 'settings'; S.subs.settings = 'map'; render(); break;
      case 'open-scene': S.openDiag = 'scene'; render(); break;
      case 'pet-toggle':   // 桌宠设置：开关 / 节奏档位都经 settings:set 单源写入
      case 'pet-tempo': {
        const tempo = cmd === 'pet-tempo';
        const val = tempo ? id : !btn.classList.contains('on');
        const r = await api.setSetting(tempo ? 'tempoPreset' : id, val);
        say(r.ok ? (tempo ? '节奏已切换' : '设置已保存') : (r.error || '保存失败'));
        await refresh(); break;
      }
      case 'identity-save': {
        const petNameEl = $('#ident-pet'), addressEl = $('#ident-addr');
        const r = await api.setIdentity({
          petName: (petNameEl && petNameEl.value || '').trim(),
          address: (addressEl && addressEl.value || '').trim(),
        });
        const why = r.error === 'identity-too-long' ? '名字最多 20 个字'
          : r.error === 'bad-identity-char' ? '称呼里不能用花括号'
          : (r.error || '保存失败');
        say(r.ok ? '称呼已保存' : why);
        await refresh(); break;
      }
      case 'identity-reset': {
        const r = await api.setIdentity({ petName: '', address: '' });
        say(r.ok ? '已恢复默认称呼' : (r.error || '恢复失败'));
        await refresh(); break;
      }
      case 'task-done': {
        const r = await api.pluginTaskDone(id);
        say(r.ok ? '完成了一件' : r.error); await refresh(); break;
      }
      case 'task-fail': {
        const r = await api.pluginTaskFail(id);
        say(r.ok ? '先放一放' : r.error); await refresh(); break;
      }
      case 'auto-scene': {
        const r = await api.assistantAutoScene(); say(r.ok ? '已恢复自动判定' : r.error); await refresh(); break;
      }
      case 'scene': {
        const r = await api.assistantSetScene(id, 120); say(r.ok ? '场景已切换' : r.error); await refresh(); break;
      }
      case 'mood': {
        const r = await api.assistantSetMood(id); say(r.ok ? `好的，记下了：${r.label || id}` : r.error); await refresh(); break;
      }
      case 'mood-auto': {
        const r = await api.assistantClearMood(); say(r.ok ? '已回到自动情绪' : r.error); await refresh(); break;
      }
      case 'mood-nudge': {
        const dv = Number($('#m-v').value), da = Number($('#m-a').value);
        if (!dv && !da) { say('先拖动一下滑块'); break; }
        const r = await api.assistantNudgeMood({ mode: 'delta', dv, da, source: 'panel', reason: '面板手动微调' });
        say(r.ok ? `已微调 · ${r.label || ''}` : ('失败：' + r.error));
        $('#m-v').value = 0; $('#m-a').value = 0; await refresh(); break;
      }
      case 'mood-render': {
        const on = !btn.classList.contains('on');
        const r = await api.assistantSetSetting('moodRender', on);
        say(r.ok ? (on ? '情绪表现已启用' : '情绪表现已关闭，画面回到原版') : r.error);
        btn.blur(); await refresh(); break;
      }
      case 'mood-ai': {
        const on = !btn.classList.contains('on');
        if (on && !($('#m-endpoint').value || '').trim()) { say('请先填写 AI 接口地址'); break; }
        const r = await api.assistantSetSetting('moodAi', on);
        say(r.ok ? (on ? 'AI 情绪接入已启用' : 'AI 情绪接入已关闭') : r.error);
        btn.blur(); await refresh(); break;
      }
      case 'mood-endpoint': {
        const r = await api.assistantSetSetting('moodAiEndpoint', $('#m-endpoint').value.trim());
        say(r.ok ? '接口地址已保存' : r.error); btn.blur(); await refresh(); break;
      }
      case 'toggle': {
        const on = !btn.classList.contains('on');
        const r = await api.assistantSetSetting(id, on); say(r.ok ? '设置已保存' : r.error); await refresh(); break;
      }
      case 'add-event': {
        const title = $('#ev-title').value.trim(), at = $('#ev-at').value.trim();
        if (!title || !at) { say('请填写名称和时间'); break; }
        const r = await api.assistantAddEvent({
          title, at, repeat: $('#ev-repeat').value, scene: $('#ev-scene').value,
          leadMin: 10, body: '日程提醒', actions: ['done', 'snooze']
        });
        say(r.ok ? '已加入日程' : r.error); await refresh(); break;
      }
      case 'del-event': armDel(id); break;
      case 'del-event-confirm': {
        const r = await api.assistantRemoveEvent(id); S.confirm = null; clearTimeout(S.confirmTimer); say(r.ok ? '已删除' : r.error); await refresh(); break;
      }
      case 'del-event-cancel': { S.confirm = null; clearTimeout(S.confirmTimer); eventsSig = ''; renderEvents(); break; }
      case 'location': {
        const r = await api.assistantSetLocation({
          name: $('#loc-name').value.trim(),
          latitude: Number($('#loc-lat').value), longitude: Number($('#loc-lon').value)
        });
        say(r.ok ? '位置已保存，正在刷新天气' : r.error); await refresh(); break;
      }
      case 'refresh-weather': {
        await api.assistantRefreshWeather();
        const nb = await api.assistantBrief();
        const nw = nb && nb.weather;
        say(nw
          ? `天气已刷新 · ${nw.city} ${nw.desc} ${nw.temp == null ? '' : nw.temp + '°'} · ${nw.fetchedAt ? hhmm(nw.fetchedAt) : '刚刚'}`
          : '刷新失败：检查网络或天气位置');
        await refresh(); break;
      }
      case 'test-notify': {
        const r = await api.assistantInject({
          title: '测试通知 · 设计评审', body: '点「打开」后会进入追问态，再标记完成。',
          sender: 'demo@example.com', kind: 'message', priority: 'normal',
          url: 'https://example.com/review', actions: ['open_url', 'snooze', 'done']
        });
        say(r.ok ? '已投递测试通知' : r.error); await refresh(); break;
      }
    }
  });

  // ---------- 快速提醒（自然语言一句话） ----------
  async function quickAdd() {
    const input = $('#qa-input');
    const text = input.value.trim();
    if (!text) { say('先写一句，比如「40分钟后 起身走动」'); return; }
    const r = await api.assistantQuickAdd(text);
    if (r.ok) {
      say(r.kind === 'note' ? '记下了 · 稍后提醒' : `已设好 · ${r.pretty} · ${r.event.title}`);
      input.value = '';
      await refresh();
      if (r.event) { eventsFlash = r.event.id; renderEvents(true); }   // 仅真有新增日程（含 fallback note）才展开并滚到新项；note 无 event 不展开
    } else {
      say(r.hint || `没听懂：${r.error}`);
    }
  }
  $('#qa-go').addEventListener('click', quickAdd);
  $('#qa-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') quickAdd(); });

  // ---------- 主进程推送 ----------
  api.onAssistantBriefPush(async (b) => {
    S.brief = b; S.items = b.pending || []; render();
    // 面板可能先于 PackHost 就绪；包/设置没拿到时用下一次 brief 补齐。
    if (!S.packInfo || !S.petSettings) void refresh();
    if (api.assistantMoodSnapshot) {
      const m = await api.assistantMoodSnapshot();
      if (m && m.ok !== false) { S.mood = m; render(); }
    }
  });
  api.onAssistantItemsPush((list) => { S.items = list; render(); });
  api.onAssistantCardPush((c) => {
    S.flashId = c.id;
    setView('todo');
    render();
    setTimeout(() => { S.flashId = null; render(); }, 2200);
  });

  // 托盘「提醒我…」：切到待办页并聚焦快速输入框
  api.onAssistantQuickaddFocus(() => {
    setView('todo');
    render();
    setTimeout(() => { const i = $('#qa-input'); if (i) i.focus(); }, 60);
  });

  // 主进程指定初始页（门禁截场景页取证也走这条）
  if (api.onAssistantViewPush) api.onAssistantViewPush((v) => { const i = v && typeof v === 'object' ? v : { view: v }; setView(i.view); render(); chatUI.navigate(i); });
  // 插件任务增删、插件启停都会推这条；待办页据此保持同步。
  if (api.onPluginsChanged) api.onPluginsChanged(() => { panelNav.invalidatePages?.(); refresh(); });
  if (api.onCapabilitiesChanged) api.onCapabilitiesChanged(() => { refresh(); });

  // 门禁读取的待办页真实快照：直接从 DOM 取，不回报内存列表。
  window.__assistantDebug = () => ({
    view: panelNav.activeView(),
    tasks: [...document.querySelectorAll('[data-task-id]')].map((el) => ({
      id: /** @type {HTMLElement} */ (el).dataset.taskId,
      text: (el.textContent || '').replace(/\s+/g, ' ').trim()
    })),
    msg: $('#msg') ? $('#msg').textContent : ''
  });

  chatUI.bind();
  api.assistantReady();
  refresh();
})();
