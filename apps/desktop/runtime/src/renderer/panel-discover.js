// panel-discover.js — 设置 › 发现：统一能力目录（功能 / 插件 / 资料片 / 宠物包 / 皮肤 / 情境）。
// 数据来自宿主 capabilities:list；启停只走 capabilitySetEnabled，不在前端猜默认状态。
// 交互只保留两种：行尾开关（启停）+ 轻量文字链接（去对应页面），不再每行摆一颗大按钮。
(function () {
  const KIND_ORDER = ['feature', 'plugin', 'dlc', 'pack', 'skin', 'env'];
  const KIND_TITLE = { feature: '功能', plugin: '插件', dlc: '内容扩展', pack: '宠物包', skin: '皮肤', env: '情境' };
  const TIER_TITLE = { core: '核心', default: '默认', 'opt-in': '可选', experimental: '实验' };
  const SOURCE_TITLE = { builtin: '内置', installed: '已安装', dev: '开发中', core: '系统' };

  let ctx = null;
  let lastEl = null;
  let lastSig = '';

  function configure(next) { ctx = next || null; }

  function escAttr(fn, value) { return fn(value == null ? '' : String(value)); }

  function switchHtml(e, esc) {
    return `<button type="button" class="sw${e.enabled ? ' on' : ''}" role="switch" aria-checked="${e.enabled}" aria-label="${e.enabled ? '停用' : '启用'} ${escAttr(esc, e.name || e.id)}" data-cap-toggle="1" data-cap-kind="${escAttr(esc, e.kind)}" data-cap-id="${escAttr(esc, e.id)}" data-cap-on="${e.enabled ? '1' : '0'}" data-cap-name="${escAttr(esc, e.name || e.id)}"></button>`;
  }

  function manageHtml(e, esc) {
    if (!e.manage) return '';
    // 可选能力还没启用时对应页面不存在，先不给死链接；核心/内容项直接给。
    if (e.toggleable && !e.enabled) return '';
    const label = e.manageLabel || (e.kind === 'feature' ? '打开' : '管理');
    return `<button type="button" class="cap-link" data-map-jump="${escAttr(esc, e.manage)}">${esc(label)}<span aria-hidden="true"> ›</span></button>`;
  }

  function metaHtml(e, esc) {
    const parts = [];
    if (e.toggleable) parts.push(KIND_TITLE[e.kind] || e.kind);
    if (e.tier && TIER_TITLE[e.tier]) parts.push(TIER_TITLE[e.tier]);
    if (e.kind !== 'feature' && e.kind !== 'env' && e.source && SOURCE_TITLE[e.source]) parts.push(SOURCE_TITLE[e.source]);
    if (e.version) parts.push('v' + e.version);
    if (!e.toggleable) {
      parts.push(e.tier === 'core' ? '始终启用' : (e.enabled ? '已启用' : '未启用'));
    }
    const link = manageHtml(e, esc);
    const meta = parts.map((p) => `<span class="cap-meta-item">${esc(p)}</span>`).join('<span class="cap-sep" aria-hidden="true">·</span>');
    return `<div class="cap-meta">${meta}${link ? `<span class="cap-sep" aria-hidden="true">·</span>${link}` : ''}</div>`;
  }

  function rowHtml(e, esc) {
    const desc = e.description ? `<div class="desc">${esc(e.description)}</div>` : '';
    return `<div class="row cap-row" data-cap-row="${escAttr(esc, e.id)}">
      <div class="cap-main">
        <div class="cap-title">${esc(e.name || e.id)}</div>
        ${desc}
        ${metaHtml(e, esc)}
      </div>
      ${e.toggleable ? switchHtml(e, esc) : ''}
    </div>`;
  }

  function rank(e) {
    // 可启用的排前面：未启用 → 已启用 → 始终启用/内容项；发现页先回答「还能开什么」。
    if (e.toggleable) return e.enabled ? 1 : 0;
    return 2;
  }

  function render(el, opts) {
    if (!el) return;
    const { catalog, esc } = opts || {};
    const escaper = esc || ((s) => String(s == null ? '' : s));
    if (!catalog || !Array.isArray(catalog.entries)) {
      if (lastEl !== el || lastSig !== 'loading') {
        el.innerHTML = `<div class="desc">正在读取能力目录…</div>`;
        lastEl = el; lastSig = 'loading';
      }
      return;
    }
    const sig = JSON.stringify(catalog.entries);
    if (el === lastEl && sig === lastSig) return;
    lastEl = el; lastSig = sig;

    const toggleable = catalog.entries.filter((e) => e.toggleable).sort((a, b) => rank(a) - rank(b));
    const fixed = catalog.entries.filter((e) => !e.toggleable);
    const fixedGroups = new Map();
    for (const e of fixed) {
      if (!fixedGroups.has(e.kind)) fixedGroups.set(e.kind, []);
      fixedGroups.get(e.kind).push(e);
    }
    const enabledToggleable = toggleable.filter((e) => e.enabled).length;
    let html = `<div class="setgroup"><div class="ghead">发现<span class="ghint">${catalog.entries.length} 项能力${toggleable.length ? `（${toggleable.length} 项可选）` : ''}</span></div>
      <div class="desc">开关立即生效；文字链接打开对应页面。停用只收起入口与行为，不删除数据。</div></div>`;

    if (toggleable.length) {
      html += `<div class="setgroup"><div class="ghead">可启用<span class="ghint">已开启 ${enabledToggleable}/${toggleable.length}</span></div><div class="rows">`;
      for (const e of toggleable) html += rowHtml(e, escaper);
      html += `</div></div>`;
    }
    if (fixed.length) {
      html += `<details class="fold cap-fixed"><summary>始终可用与随包内容<span class="ghint">${fixed.length} 项</span></summary>`;
      for (const kind of KIND_ORDER) {
        const list = fixedGroups.get(kind) || [];
        if (!list.length) continue;
        html += `<div class="setgroup"><div class="ghead">${KIND_TITLE[kind] || kind}<span class="ghint">${list.length} 项</span></div><div class="rows">`;
        for (const e of list) html += rowHtml(e, escaper);
        html += `</div></div>`;
      }
      html += `</details>`;
    }
    if (!catalog.entries.length) {
      html += `<div class="desc">还没有发现任何能力。</div>`;
    }
    el.innerHTML = html;
  }

  document.addEventListener('click', async (ev) => {
    const btn = /** @type {HTMLButtonElement | null} */ (/** @type {Element} */ (ev.target).closest('[data-cap-toggle]'));
    if (!btn || !ctx || !ctx.api || !ctx.api.capabilitySetEnabled) return;
    const id = btn.dataset.capId || '';
    const on = btn.dataset.capOn === '1';
    const name = btn.dataset.capName || id;
    if (!id || btn.disabled) return;
    btn.disabled = true;
    try {
      const r = await ctx.api.capabilitySetEnabled(id, !on);
      if (r && r.ok) {
        if (ctx.say) ctx.say(on ? `已停用：${name}` : `已启用：${name}`);
        if (ctx.refresh) await ctx.refresh();
      } else if (ctx.say) {
        ctx.say((r && r.error) || '操作失败');
      }
    } catch (err) {
      if (ctx.say) ctx.say((err && err.message) || '操作失败');
    } finally {
      btn.disabled = false;
    }
  });

  window.PanelDiscover = { render, configure };
})();
