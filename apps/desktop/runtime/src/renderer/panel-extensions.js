// panel-extensions.js — 面板「资料片/内容包」：列表、详情、剧情播放。
// 剧情内容是 DLC 包内数据；这里只做通用展示与按步下发，不硬编码任何资料片。
(function () {
  let API = null;
  let SAY = null;
  let ESC = (s) => String(s == null ? '' : s);
  let EXTS = [];
  let detail = null;
  let playing = -1;
  let timer = null;
  let reqSeq = 0;
  let lastEl = null;
  let lastHtml = '';

  async function fetch(api) {
    if (!api.extensionsList) return [];
    const r = await api.extensionsList();
    return r && r.ok !== false ? (r.extensions || []) : [];
  }

  function stopTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  // 停止只终止面板的播放链；已下发的单步由渲染器按 holdMs 自然结束。
  function stop() {
    stopTimer();
    playing = -1;
    reqSeq += 1;
    sync();
  }

  function resetDetail(id) {
    if (detail && (!id || detail.id === id)) { detail = null; playing = -1; stopTimer(); reqSeq += 1; }
  }

  function body() {
    let html = '';
    if (detail) {
      const d = detail;
      html += `<button class="back-link" data-cmd="ext-back">← 返回资料片</button>`;
      html += `<div class="section">${ESC(d.name)}</div><div class="note">${ESC(d.intro)}</div>`;
      html += `<div class="note" style="opacity:.75">启用后它会自己在合适场景演这些动作（不用你点）；想立刻看一遍就点下面的「播放剧情」。</div>`;
      if (d.storyError) html += `<div class="note" style="color:#c66">剧情配置有误，已回退为动作预览：${ESC(d.storyError)}</div>`;
      const hasSteps = d.steps.length > 0;
      const st = d.story;
      const prog = st && st.progress;
      const done = !!(prog && prog.status === 'done');
      const paused = !!(prog && prog.status === 'paused');
      const playLabel = paused && !done
        ? `继续（${Math.min((prog.beat || 0) + 1, st.total)}/${st.total}）`
        : done ? '重看' : '播放剧情';
      const canPlay = !!(st && st.total > 0 && st.available !== false) || hasSteps;
      html += `<div class="btnrow" style="margin-top:10px">
        <button class="btn primary" data-cmd="ext-play" ${canPlay ? '' : 'disabled'}>${playLabel}</button>
        <button class="btn ghost" data-cmd="ext-stop">停止</button>
      </div>`;
      if (st && st.available === false) html += `<div class="note">现在不适合演这段（场景/天气/时段不匹配）。</div>`;
      if (st && st.total) {
        html += `<div class="note">剧情 ${st.total} 拍${prog ? ` · 已看 ${Math.min((prog.beat || 0) + (done ? 1 : 0), st.total)}/${st.total}` : ''}</div>`;
        html += `<div class="rows" style="margin-top:8px">`;
        st.beats.forEach((b, i) => {
          const text = (b.lines || []).map((l) => `${l.who === 'narration' ? '旁白' : '它'}：${l.text}`).join('<br>');
          html += `<div class="row"><div class="lab" style="font-size:12px">${i + 1}. ${b.action ? ESC(b.action) + ' · ' : ''}${text || '<span class="desc">（无台词）</span>'}</div></div>`;
        });
        html += `</div>`;
      } else if (!hasSteps) {
        html += `<div class="note">该资料片暂无可播放步骤。</div>`;
      }
      html += `<div class="rows" style="margin-top:10px">`;
      d.steps.forEach((s, i) => {
        html += `<div class="row"><div class="lab">${i + 1}. ${ESC(s.label)}${s.line ? `<span class="desc" style="display:block;font-size:11px;opacity:.6">${ESC(s.line)}</span>` : ''}</div>
          <button class="btn ghost" data-cmd="ext-step" data-idx="${i}">试播</button></div>`;
      });
      html += `</div>`;
      if (playing >= 0 && d.steps[playing]) {
        const cur = d.steps[playing];
        html += `<div class="note" style="margin-top:8px">正在播放 ${playing + 1}/${d.steps.length}：${ESC(cur.label)}${cur.line ? ' — ' + ESC(cur.line) : ''}</div>`;
      }
      return html;
    }
    html += `<div class="section" style="margin-top:12px">资料片 / 内容包</div>`;
    if (!EXTS.some((x) => x.enabled)) {
      html += `<div class="note">资料片默认关闭。每个启用后给宠物叠加 3–8 个新动作（合计 +14），不改包本体；入口总览在「设置 › 发现」。</div>`;
    }
    const install = `<button class="btn" data-cmd="ext-install" style="width:100%;margin-top:8px">安装资料片目录…</button>`;
    if (!EXTS.length) {
      return `${html}<div class="note">还没有资料片。安装后可为宠物叠加新动作，不改包本体。</div>${install}`;
    }
    html += `<div class="rows">`;
    for (const x of EXTS) {
      const openable = !!x.enabled;
      html += `<div class="row"><div class="lab"${openable ? ` data-cmd="ext-open" data-id="${ESC(x.id)}" style="cursor:pointer"` : ''}>${ESC(x.name || x.id)}
          <span class="desc" style="display:block;font-size:11px;opacity:.6">${x.builtin ? '内置' : '已安装'} · v${ESC(x.version || '-')}${openable ? ' · 点开看剧情' : ' · 启用后查看剧情'}</span></div>
        <button class="sw ${x.enabled ? 'on' : ''}" role="switch" aria-checked="${!!x.enabled}" data-cmd="ext-toggle" data-id="${ESC(x.id)}" aria-label="${ESC(x.name || x.id)}"></button>
        ${x.builtin ? '' : `<button class="btn ghost" data-cmd="ext-uninstall" data-id="${ESC(x.id)}">删除</button>`}</div>`;
    }
    return `${html}</div>${install}`;
  }

  function render(exts, esc) {
    if (esc) ESC = esc;
    EXTS = exts || [];
    const sig = detail ? 'd:' + detail.id : 'l:' + EXTS.map((x) => x.id + (x.enabled ? '1' : '0')).join(',');
    queueMicrotask(sync);
    return `<div id="ext-body" data-sig="${ESC(sig)}"></div>`;
  }

  function sync() {
    const el = document.getElementById('ext-body');
    if (!el) { lastEl = null; lastHtml = ''; return; }
    const html = body();
    if (el === lastEl && html === lastHtml) return;   // 面板心跳重绘不重复写同一份内容
    el.innerHTML = html;
    lastEl = el;
    lastHtml = html;
  }

  async function openDetail(id, say) {
    if (say) SAY = say;
    const my = ++reqSeq;
    let r;
    try {
      r = await API.extensionsDetail(id);
    } catch (error) {
      if (my !== reqSeq) return false;
      if (say) say('详情不可用：' + ((error && error.message) || '未知错误'));
      return false;
    }
    if (my !== reqSeq) return false;
    if (!r || r.ok === false) { if (say) say('详情不可用：' + ((r && r.error) || '未知错误')); return false; }
    detail = r; playing = -1; stopTimer(); return true;   // 不再在这里 sync，由调用方负责
  }

  function sendPreview(s, stopOnFail) {
    const id = detail.id;
    Promise.resolve(API.extensionsPreview({ id, action: s.action, state: s.state, line: s.line, holdMs: s.holdMs }))
      .then((r) => {
        if (r && r.ok !== false) return;
        if (SAY) SAY('预览失败：' + ((r && r.error) || '未知错误'));
        if (stopOnFail) stop();
      })
      .catch(() => { if (stopOnFail) stop(); });
  }

  function playStep(i) {
    if (!detail || i < 0 || i >= detail.steps.length) { stop(); return; }
    const s = detail.steps[i];
    playing = i;
    sendPreview(s, true);
    sync();
    timer = setTimeout(() => {
      if (playing === i) playStep(i + 1);
    }, s.holdMs);
  }

  // 单个动作试播：只播一次，不链式进入下一步。
  function previewOne(i) {
    if (!detail || i < 0 || i >= detail.steps.length) return;
    stopTimer();
    playing = -1;
    sendPreview(detail.steps[i], false);
    sync();
  }

  async function command(cmd, id, btn, { api, say, refresh }) {
    if (!cmd || !cmd.startsWith('ext-')) return false;
    API = api;
    if (cmd === 'ext-toggle') {
      const cur = (EXTS.find((x) => x.id === id) || {}).enabled;
      const on = !cur;
      const r = await api.extensionsSetEnabled(id, on);
      say(r.ok ? `资料片${on ? '已启用' : '已停用'}` : ('失败：' + (r.error || '未知错误')));
      if (r.ok && !on) resetDetail(id);
      await refresh();
      if (r.ok && on) {
        await openDetail(id, say);
        sync();
        // 启用后立刻演一次第一个动作：否则用户会以为「装了 DLC 宠物毫无变化」——
        // 自主要等到无聊值跨过门槛（资料片 0.22，约一分钟静默）才会出现。
        if (detail && detail.steps && detail.steps.length) previewOne(0);
      }
      return true;
    }
    if (cmd === 'ext-open') {
      if (await openDetail(id, say)) sync();
      return true;
    }
    // 返回列表：作废在途详情请求并停止播放链，已下发单步自然结束。
    if (cmd === 'ext-back') { reqSeq += 1; detail = null; stop(); return true; }
    if (cmd === 'ext-play') {
      // 有剧情走引擎（节拍器在渲染器，进度落盘、可被打断续播）；没有才回退旧的逐拍预览。
      if (detail && detail.storyKey && api.storiesStart) {
        stopTimer();
        const r = await api.storiesStart(detail.storyKey);
        say(r && r.ok ? '剧情开始' : ('无法开始：' + ((r && r.error) || '未知错误')));
        await openDetail(detail.id, say);
        sync();
        return true;
      }
      stopTimer(); playStep(0); return true;
    }
    if (cmd === 'ext-stop') {
      if (detail && detail.storyKey && api.storiesStop) await api.storiesStop(detail.storyKey);
      stop(); return true;
    }
    if (cmd === 'ext-step') { previewOne(Number(btn.dataset.idx || 0)); return true; }
    if (cmd === 'ext-install') {
      const r = await api.extensionsInstall();
      if (r && r.error === 'canceled') return true;
      say(r.ok ? '资料片已安装' : ('安装失败：' + (r.error || '未知错误')));
    } else if (cmd === 'ext-uninstall') {
      const r = await api.extensionsUninstall(id);
      say(r.ok ? '资料片已删除' : ('删除失败：' + (r.error || '未知错误')));
      resetDetail(id);
    }
    await refresh();
    return true;
  }

  // 面板隐藏（切到后台/最小化）时停止播放链，避免无人观看时继续下发。
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });

  window.panelExtensions = { fetch, render, command, stop };
})();
