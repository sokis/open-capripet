// panel-nav.js — 助理面板的一级/二级导航，以及插件贡献页的宿主渲染。
// 核心壳只固定 待办/宠物/设置；其余页面来自已启用插件 plugin.json 的 panel 声明。
// 宿主只按 kind 渲染有限组件（chat / info / list / form），插件不写 HTML/CSS、拿不到 DOM。
(function () {
  function createPanelNav(opts) {
    const { S, $, esc, viewOf, subtabs } = opts;

    function panelContributions() {
      const out = [];
      for (const p of S.plugins || []) {
        if (!p || p.enabled === false) continue;
        for (const c of p.panel || []) {
          if (!c || !c.id || !c.zone || !c.kind) continue;
          out.push({
            ...c,
            key: `${p.id}:${c.id}`,
            pluginId: p.id,
            pluginName: p.name || p.id,
            version: p.version || '',
            builtin: !!p.builtin,
          });
        }
      }
      return out;
    }

    function activeView() {
      if (S.view === 'todo') return 'todo';
      if (S.view === 'care') return 'chat';
      if (S.view.startsWith('plugin:')) return 'plugin';
      if (S.view === 'pet' || S.view === 'settings') {
        const sub = S.subs[S.view] || '';
        if (sub.startsWith('plugin:')) return 'plugin';
      }
      return (viewOf[S.view] || {})[S.subs[S.view]] || S.view;
    }

    const CORE_TABS = [
      { view: 'todo', label: '待办', order: 10, badge: true },
      { view: 'pet', label: '宠物', order: 30, badge: false },
      { view: 'settings', label: '设置', order: 40, badge: false },
    ];
    function mainTabs() {
      const tabs = CORE_TABS.map((t) => ({ ...t }));
      const seen = new Set(tabs.map((t) => t.view));
      for (const c of panelContributions()) {
        // main 区只接受内置插件；第三方页面走 pet/settings 二级页，一级导航不无限增长。
        if (c.zone !== 'main' || !c.builtin) continue;
        const view = c.kind === 'chat' ? 'care' : `plugin:${c.key}`;
        if (seen.has(view)) continue;
        seen.add(view);
        tabs.push({ view, label: c.label, order: Number.isInteger(c.order) ? c.order : 25, badge: false });
      }
      return tabs.sort((a, b) => a.order - b.order);
    }

    function activePluginKey() {
      if (S.view.startsWith('plugin:')) return S.view.slice('plugin:'.length);
      if (S.view === 'pet' || S.view === 'settings') {
        const sub = S.subs[S.view] || '';
        if (sub.startsWith('plugin:')) return sub.slice('plugin:'.length);
      }
      return null;
    }

    const featureOff = (id) => !!(id && S.features && S.features[id] === false);
    function subAllowed(group, sub) {
      if (!sub) return false;
      if (sub.startsWith('plugin:')) {
        return panelContributions().some((c) => c.zone === group && `plugin:${c.key}` === sub);
      }
      const entry = (subtabs[group] || []).find(([id]) => id === sub);
      if (entry) return !featureOff(entry[2]);
      // 不是二级 tab 的隐藏深层页（如 settings › advanced）由 viewOf 声明，也必须放行；
      // 以前只查 visible subtabs，会把高级页当成非法页面立刻退回通用设置。
      return !!(viewOf[group] && viewOf[group][sub]);
    }

    // 插件停用/卸载后，停留在旧页面上的用户要回到核心默认页，不能留一个死入口。
    function normalize() {
      const pluginsReady = !!S.pluginsLoaded;
      const contribs = panelContributions();
      const has = (key) => contribs.some((c) => c.key === key);
      const hasChat = contribs.some((c) => c.kind === 'chat' && c.zone === 'main' && c.builtin);
      if (pluginsReady) {
        if (S.view === 'care' && !hasChat) S.view = 'todo';
        if (S.view.startsWith('plugin:') && !has(S.view.slice('plugin:'.length))) S.view = 'todo';
      }
      if (S.view === 'pet' || S.view === 'settings') {
        const cur = S.subs[S.view] || '';
        if (pluginsReady && cur.startsWith('plugin:') && !has(cur.slice('plugin:'.length))) {
          S.subs[S.view] = S.view === 'pet' ? 'packs' : 'general';
        }
        // 功能开关只等能力目录；插件页才等插件列表。两者任一失败都不能让导航卡在死页。
        const canValidate = !cur.startsWith('plugin:') || pluginsReady;
        if (canValidate && !subAllowed(S.view, S.subs[S.view])) {
          const first = (subtabs[S.view] || []).find(([, , featureId]) => !featureOff(featureId));
          const firstPlugin = panelContributions().find((c) => c.zone === S.view && c.kind !== 'chat');
          S.subs[S.view] = first
            ? first[0]
            : (firstPlugin ? `plugin:${firstPlugin.key}` : (S.view === 'pet' ? 'packs' : 'general'));
        }
      }
    }

    let tabsSig = '';
    function renderTabs() {
      const el = $('#tabs');
      if (!el) return;
      const tabs = mainTabs();
      const sig = JSON.stringify([tabs, S.items.length]);
      if (sig === tabsSig) return;
      tabsSig = sig;
      el.innerHTML = tabs.map((t) =>
        `<button class="tab${t.view === S.view ? ' on' : ''}" data-view="${esc(t.view)}" role="tab" aria-selected="${t.view === S.view}">${esc(t.label)}${t.badge ? `<span class="badge" id="badge">${S.items.length}</span>` : ''}</button>`).join('');
    }

    function renderSubtabs() {
      const box = $('#subtabs');
      if (!box) return;
      const base = (subtabs[S.view] || []).filter(([, , featureId]) => !featureOff(featureId));
      const extra = (S.view === 'pet' || S.view === 'settings')
        ? panelContributions().filter((c) => c.zone === S.view && c.kind !== 'chat')
          .map((c) => [`plugin:${c.key}`, c.label])
        : [];
      if ((!base.length && !extra.length) || S.subs[S.view] === 'advanced') {
        box.classList.add('hidden');
        box.innerHTML = '';
        return;
      }
      box.classList.remove('hidden');
      const cur = S.subs[S.view];
      // 插件 panel.label 是不可信文本（W2 起第三方可声明 list/form 页）：DOM 拼 HTML 时必须转义，
      // 否则一个 `<img onerror=…>` 标签就能在面板渲染进程执行脚本。id 同样走 esc 兜底。
      box.innerHTML = [...base, ...extra].map(([id, label]) =>
        `<button class="subtab${id === cur ? ' on' : ''}" role="tab" aria-selected="${id === cur}" data-sub="${esc(id)}">${esc(label)}</button>`).join('');
    }

    // 插件贡献页的宿主渲染：只有 kind 决定的有限组件，不认识就明确说，不拼插件 HTML。
    // list/form 委托给 plugin-pages.js（创建一次、按页缓存）；info 仍由这里渲染。
    let pageSig = '';
    let pageKey = '';
    let pages = opts.pages || null;
    let pluginShapeSig = null;

    function ensurePages() {
      if (pages) return pages;
      const factory = window.createPluginPages;
      if (typeof factory !== 'function' || !opts.api) return null;
      try {
        pages = factory({
          api: opts.api, S, esc,
          say: typeof opts.say === 'function' ? opts.say : () => {},
          onRefresh: typeof opts.onRefresh === 'function' ? opts.onRefresh : () => {},
        });
      } catch (e) { pages = null; }
      return pages;
    }

    // 只取会影响页面缓存的结构字段（id/启停/版本/内置 + 面板定义）；任务增删、设置值变化不算。
    // plugins:changed 在 ctx.task.add/complete 时也会发（main.js onTaskEvent），不能一看事件就清缓存，
    // 否则正在提交的表单记录会被删掉、成功消息与输入都丢掉。
    function pluginShape() {
      return JSON.stringify((S.plugins || []).map((p) => ({
        id: p && p.id, enabled: !(p && p.enabled === false), version: (p && p.version) || '',
        builtin: !!(p && p.builtin),
        panel: ((p && p.panel) || []).map((c) => ({
          id: c && c.id, label: (c && c.label) || '', kind: (c && c.kind) || '', zone: (c && c.zone) || '',
          order: c && Number.isInteger(c.order) ? c.order : null, command: (c && c.command) || '',
          submitLabel: (c && c.submitLabel) || '', fields: (c && c.fields) || null,
        })),
      })));
    }

    function clearPagesCache(shape) {
      pluginShapeSig = shape === undefined ? pluginShape() : shape;
      pageSig = '';
      pageKey = '';
      if (pages) pages.invalidateAll();
    }

    // 供 assistant.js 的 onPluginsChanged 调用：此时 S.plugins 往往还是旧的（refresh 尚未回来），
    // 所以先记下；等 renderPluginPage() 拿到刷新后的列表，结构指纹变了才真正 invalidateAll。
    // 传 true 强制清（测试/显式失效用）。
    function invalidatePages(force) {
      if (force === true) { clearPagesCache(); return; }
      const shape = pluginShape();
      if (pluginShapeSig !== null && shape !== pluginShapeSig) clearPagesCache(shape);
    }

    function renderPluginPage() {
      const el = $('#plugin-page-inner');
      if (!el) return;
      const shape = pluginShape();
      if (pluginShapeSig === null) pluginShapeSig = shape;
      else if (shape !== pluginShapeSig) clearPagesCache(shape);

      const key = activePluginKey();
      const c = key ? panelContributions().find((x) => x.key === key) : null;
      if (!c) {
        // 无贡献/回退到其它页：把上次的插件页 DOM 清掉（停用后不能残留 .pp-page）。
        pageKey = '';
        pageSig = '';
        if (el.innerHTML) el.innerHTML = '';
        if (typeof el.textContent === 'string' && el.textContent) el.textContent = '';
        return;
      }
      const p = (S.plugins || []).find((x) => x.id === c.pluginId) || {};
      // 切换页面或 kind/version 变化时重置签名：info 不能因为旧 pageSig 相同而跳过刷新。
      const sigKey = `${c.kind}|${c.key}|${c.version || ''}`;
      if (sigKey !== pageKey) { pageKey = sigKey; pageSig = ''; }
      if (c.kind === 'list' || c.kind === 'form') {
        const pg = ensurePages();
        if (pg) {
          pageSig = '';
          pg.render(el, c, p);
          return;
        }
        const html = `<div class="note">插件页面渲染器未加载（plugin-pages.js）。</div>`;
        if (html !== pageSig) { pageSig = html; el.innerHTML = html; }
        return;
      }
      let html = '';
      if (c.kind === 'info') {
        const perms = (p.permissions || []).map((x) => `<code>${esc(x)}</code>`).join(' · ') || '—';
        const caps = (p.capabilities || []).map((x) => `<code>${esc(x)}</code>`).join(' · ') || '—';
        html = `<div class="setgroup"><div class="ghead">${esc(c.pluginName)}<span class="ghint">插件页面</span></div>
          <div class="desc">${esc(p.description || '这个插件没有填写说明。')}</div>
          <div class="rows">
            <div class="row"><div class="lab">版本</div><span class="desc">${esc(p.version || c.version || '—')}</span></div>
            <div class="row"><div class="lab">声明能力</div><span class="desc">${caps}</span></div>
            <div class="row"><div class="lab">权限</div><span class="desc">${perms}</span></div>
          </div>
          <div class="field" style="margin-top:10px"><button class="btn" data-cmd="open-plugins">打开插件管理</button></div>
          <div class="desc">页面内容由插件声明、宿主按 kind 渲染；插件运行在沙箱里，拿不到 DOM 与窗口。</div></div>`;
      } else {
        html = `<div class="note">这个插件贡献的页面类型「${esc(c.kind)}」当前版本还不支持。</div>`;
      }
      if (html !== pageSig) { pageSig = html; el.innerHTML = html; }
    }

    return { activeView, normalize, renderTabs, renderSubtabs, renderPluginPage, panelContributions, invalidatePages };
  }
  window.createPanelNav = createPanelNav;
})();
