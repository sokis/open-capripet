// panel-stories.js — 面板「宠物 › 剧情」：主线 + 支线列表、进度、播放/继续。
// 播放由渲染器节拍器承担（runtime/story.js），这里只读列表与下发 start/stop。
(function () {
  let el = null;
  let list = [];
  let busy = false;
  let ESC = (s) => String(s == null ? '' : s);

  const api = () => /** @type {Window["petAPI"]} */ (window.petAPI || {});

  async function load() {
    const r = await api().storiesList?.();
    list = r && r.ok !== false ? (r.stories || []) : [];
    return list;
  }

  function rows() {
    if (!list.length) {
      return `<div class="note">还没有剧情。资料片启用后会自动出现在这里；宠物包自带主线（packs/&lt;id&gt;/story.json）。</div>`;
    }
    return list.map((s) => {
      const p = s.progress;
      const done = !!(p && p.status === 'done');
      const paused = !!(p && p.status === 'paused');
      const seen = p && Number.isFinite(p.beat) ? (done ? s.total : Math.min(p.beat + 1, s.total)) : 0;
      const label = s.owner.kind === 'pack' ? '主线' : `支线 · ${ESC(s.owner.name)}`;
      const play = paused && !done ? `继续（${seen}/${s.total}）` : done ? '重看' : '播放';
      const dis = s.available === false || !s.total;
      return `<div class="row" data-key="${ESC(s.key)}">
        <div class="lab">${ESC(s.title || '未命名剧情')}
          <span class="desc" style="display:block;font-size:11px;opacity:.65">${label} · ${s.total} 拍 · 已看 ${seen}/${s.total}${s.available === false ? ' · 现在不适合' : ''}</span>
        </div>
        <button class="btn ghost" data-story-play="${ESC(s.key)}" ${dis ? 'disabled' : ''}>${play}</button>
      </div>`;
    }).join('');
  }

  function renderHtml() {
    return `<div class="section">剧情</div>
      <div class="note">它自己的故事：主线跟着角色包走，资料片提供支线。看到一半拖它一下会停下，回来点「继续」接着演。</div>
      <div class="rows" id="story-rows">${rows()}</div>`;
  }

  async function start(key) {
    if (busy) return;
    busy = true;
    const r = await api().storiesStart?.(key);
    busy = false;
    if (r && r.ok === false) {
      const node = el && el.querySelector('#story-msg');
      if (node) node.textContent = r.error === 'not-now' ? '现在不适合演（场景/天气/时段不匹配）' : `无法开始：${r.error || '未知错误'}`;
      return;
    }
    setTimeout(() => { void refresh(); }, 1500);
  }

  async function refresh() {
    await load();
    if (el) el.innerHTML = renderHtml();
  }

  function bind(root) {
    root.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest && e.target.closest('[data-story-play]');
      if (!btn) return;
      void start(btn.getAttribute('data-story-play'));
    });
  }

  async function render(mount, esc) {
    if (esc) ESC = esc;
    if (!mount) return;
    if (mount !== el) { el = mount; bind(el); }
    await refresh();
  }

  window.PanelStories = { render, refresh };
})();
