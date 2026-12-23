// plugin-pages.js — 插件贡献的 list / form 页面（W2 作者闭环）。
// 插件只返回声明式 JSON 数据；宿主用固定 DOM 结构渲染，所有插件文本只走 textContent，
// 不拼 innerHTML、不解析 HTML/Markdown。插件拿不到 DOM，也不能改布局/颜色/字体。
//
// 对外：window.createPluginPages({api,S,esc,say,onRefresh}) → {render, invalidateAll}
//   render(el, contribution, plugin)  渲染/激活一个 list|form 页面（同页 key+version 不变时不重建 DOM）
//   invalidateAll()                   清空所有页面记录；之后到达的旧请求按记录身份被丢弃
(function () {
  'use strict';

  const EMPTY_FALLBACK = '还没有内容';
  const SUBMIT_FALLBACK = '提交';
  const DONE_FALLBACK = '已完成';
  const LOADING_TEXT = '正在读取…';
  const REFRESH_LABEL = '刷新';
  const REFRESHING_LABEL = '刷新中…';
  const RETRY_LABEL = '重试';
  const SUBMITTING_LABEL = '提交中…';
  const BUSY_LABEL = '处理中…';
  const DEFAULT_FAIL = '操作失败';
  const DEFAULT_LOAD_FAIL = '加载失败，请重试';
  const DEFAULT_SUBMIT_FAIL = '提交失败';
  const NO_API_TEXT = '当前版本不支持插件页面';

  const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const text = (v) => (v == null ? '' : String(v));
  const list = (v) => (Array.isArray(v) ? v : []);

  function errorText(error) {
    if (error && typeof error === 'object' && error.message) return String(error.message);
    const s = text(error);
    return s || '未知错误';
  }

  // ---------- 纯辅助（也经 createPluginPages.__test 暴露给 node:test，不依赖 DOM） ----------

  function fieldType(field) {
    const t = field && field.type;
    return t === 'number' || t === 'select' || t === 'boolean' ? t : 'text';
  }

  // manifest 字段默认值：text→string、number→number|''、select→string、boolean→boolean。
  function defaultFieldValue(field) {
    if (!isObject(field)) return '';
    const type = fieldType(field);
    if (type === 'boolean') return field.default === true;
    if (type === 'number') {
      if (field.default == null || field.default === '') return '';
      const n = Number(field.default);
      return Number.isFinite(n) ? n : '';
    }
    if (type === 'select') return field.default == null ? '' : text(field.default);
    return field.default == null ? '' : text(field.default);
  }

  function defaultsForFields(fields) {
    const out = {};
    for (const field of list(fields)) {
      if (!isObject(field) || typeof field.key !== 'string' || !field.key) continue;
      out[field.key] = defaultFieldValue(field);
    }
    return out;
  }

  function normalizeFields(fields) {
    return list(fields).filter((f) => isObject(f) && typeof f.key === 'string' && f.key !== '');
  }

  function normalizeSubmitLabel(label) {
    const s = text(label).trim();
    return s || SUBMIT_FALLBACK;
  }

  function normalizeAction(action, index) {
    if (!isObject(action)) return null;
    const command = text(action.command);
    if (!command) return null;
    return {
      id: text(action.id) || command || `action-${index}`,
      label: text(action.label) || command,
      command,
      payload: isObject(action.payload) ? action.payload : {},
      confirm: text(action.confirm),
      danger: action.danger === true,
    };
  }

  function normalizeItem(item) {
    if (!isObject(item)) return null;
    const rawId = text(item.id);
    return {
      id: rawId,
      title: text(item.title),
      meta: text(item.meta),
      badge: text(item.badge),
      actions: list(item.actions).map(normalizeAction).filter(Boolean),
    };
  }

  function normalizeListPanel(panel) {
    const p = isObject(panel) ? panel : {};
    return {
      summary: text(p.summary),
      empty: text(p.empty) || EMPTY_FALLBACK,
      items: list(p.items).map(normalizeItem).filter(Boolean),
    };
  }

  // ---------- 工厂 ----------
  function createPluginPages(opts) {
    const o = opts || {};
    const api = o.api || {};
    const S = o.S || {};
    const say = typeof o.say === 'function' ? o.say : null;
    const onRefresh = typeof o.onRefresh === 'function' ? o.onRefresh : null;
    /** ${pluginId}:${panelId} → 页面记录（DOM 根、数据、输入值、请求序号都在记录上） */
    const records = new Map();

    function pluginEnabled(pluginId) {
      const plugins = Array.isArray(S.plugins) ? S.plugins : null;
      if (!plugins) return true;
      const p = plugins.find((x) => x && x.id === pluginId);
      return !!p && p.enabled !== false;
    }

    function notify(msg) {
      if (!msg || !say) return;
      try { say(msg); } catch { /* 提示失败不影响页面状态 */ }
    }

    function refreshPanel() {
      if (!onRefresh) return;
      try { onRefresh(); } catch { /* 重渲染失败不影响已完成的动作 */ }
    }

    // 记录仍是当前记录（没被失效/替换）且插件仍启用，才允许异步结果落地。
    function isCurrent(record) {
      return records.get(record.key) === record && pluginEnabled(record.pluginId);
    }

    // 失效同插件其它页面（保留当前页）：表单提交/行操作成功后，切回列表要重新取数。
    // 被删掉的旧记录如果还有待处理请求，isCurrent() 会按身份校验丢弃它。
    function invalidateOthers(pluginId, keepKey) {
      for (const [key, rec] of Array.from(records)) {
        if (key === keepKey || rec.pluginId !== pluginId) continue;
        rec.seq += 1;
        records.delete(key);
      }
    }

    function invalidateAll() {
      records.clear();
    }

    function docOf(host) {
      return (host && host.ownerDocument) || (typeof document !== 'undefined' ? document : null);
    }

    function makeNode(record, tag, cls, value) {
      const node = record.doc.createElement(tag);
      if (cls) node.className = cls;
      if (value != null && value !== '') node.textContent = String(value);
      return node;
    }

    function setControlValue(control, type, value) {
      if (type === 'boolean') control.checked = value === true;
      else control.value = value == null ? '' : String(value);
    }

    function setAlert(record) {
      const r = record.refs;
      if (!r) return;
      if (r.msg) {
        r.msg.textContent = record.msg || '';
        r.msg.hidden = !record.msg;
      }
      if (r.error) r.error.hidden = !record.error;
      if (r.errorText) r.errorText.textContent = record.error || '';
    }

    // ---------- 列表页 DOM ----------

    function mountList(record) {
      const root = makeNode(record, 'div', 'pp-page');
      root.dataset.panelKind = 'list';
      root.dataset.pluginId = record.pluginId;
      root.dataset.panelId = record.panelId;

      const head = makeNode(record, 'div', 'pp-head');
      const summary = makeNode(record, 'div', 'pp-summary');
      const refresh = makeNode(record, 'button', 'btn quiet pp-refresh', REFRESH_LABEL);
      refresh.type = 'button';
      refresh.setAttribute('data-panel-refresh', '1');
      refresh.addEventListener('click', () => { void manualRefresh(record); });
      head.appendChild(summary);
      head.appendChild(refresh);

      const msg = makeNode(record, 'div', 'pp-msg');
      msg.setAttribute('role', 'status');
      msg.setAttribute('aria-live', 'polite');
      msg.hidden = true;

      const error = makeNode(record, 'div', 'pp-error');
      error.setAttribute('role', 'alert');
      error.hidden = true;
      const errorTextEl = makeNode(record, 'span', 'pp-error-text');
      const retry = makeNode(record, 'button', 'btn quiet pp-retry', RETRY_LABEL);
      retry.type = 'button';
      retry.setAttribute('data-panel-retry', '1');
      retry.setAttribute('data-panel-refresh', 'retry');
      retry.addEventListener('click', () => { void manualRefresh(record); });
      error.appendChild(errorTextEl);
      error.appendChild(retry);

      const loading = makeNode(record, 'div', 'pp-loading', LOADING_TEXT);
      loading.hidden = true;
      const empty = makeNode(record, 'div', 'pp-empty');
      empty.hidden = true;
      const items = makeNode(record, 'div', 'pp-list');
      items.hidden = true;

      root.appendChild(head);
      root.appendChild(error);
      root.appendChild(msg);
      root.appendChild(loading);
      root.appendChild(empty);
      root.appendChild(items);
      record.root = root;
      record.refs = { summary, refresh, msg, error, errorText: errorTextEl, retry, loading, empty, list: items };
    }

    function renderListItems(record) {
      const box = record.refs && record.refs.list;
      if (!box) return;
      box.textContent = '';
      const data = record.data;
      if (!data || !data.items.length) return;
      for (const item of data.items) {
        const row = makeNode(record, 'div', 'pp-item');
        row.dataset.itemId = item.id;
        const head = makeNode(record, 'div', 'pp-item-head');
        head.appendChild(makeNode(record, 'div', 'pp-item-title', item.title));
        if (item.badge) head.appendChild(makeNode(record, 'span', 'pp-badge', item.badge));
        row.appendChild(head);
        if (item.meta) row.appendChild(makeNode(record, 'div', 'pp-item-meta', item.meta));
        if (item.actions.length) {
          const actions = makeNode(record, 'div', 'pp-item-actions');
          for (const action of item.actions) {
            const btn = makeNode(record, 'button', action.danger ? 'btn danger pp-action' : 'btn pp-action');
            btn.type = 'button';
            btn.setAttribute('data-panel-action', action.id);
            btn.setAttribute('data-panel-command', action.command);
            btn.disabled = record.busy === true || record.loading === true;
            const pending = record.busy === true && record.busyAction === action.id;
            btn.textContent = pending ? BUSY_LABEL : action.label;
            btn.addEventListener('click', () => { void runAction(record, action); });
            actions.appendChild(btn);
          }
          row.appendChild(actions);
        }
        box.appendChild(row);
      }
    }

    function paintList(record) {
      const r = record.refs;
      if (!r) return;
      const data = record.data;
      const hasData = !!data;
      r.summary.textContent = hasData ? data.summary : '';
      r.refresh.disabled = record.loading === true || record.busy === true;
      r.refresh.textContent = record.loading === true && record.loaded ? REFRESHING_LABEL : REFRESH_LABEL;
      r.loading.hidden = !(record.loading === true && !record.loaded);
      r.loading.textContent = LOADING_TEXT;
      const emptyNow = hasData && data.items.length === 0;
      r.empty.hidden = !emptyNow;
      r.empty.textContent = emptyNow ? data.empty : '';
      r.list.hidden = !hasData || data.items.length === 0;
      setAlert(record);
      renderListItems(record);
      record.root.classList.toggle('is-busy', record.busy === true || record.loading === true);
    }

    async function manualRefresh(record) {
      if (!isCurrent(record)) return;
      if (record.loading === true || record.busy === true || record.submitting === true) return;
      record.msg = '';
      record.error = '';
      await load(record);
    }

    async function load(record) {
      if (record.kind !== 'list' || !isCurrent(record)) return;
      const seq = ++record.seq;
      record.loading = true;
      paintList(record);
      let res = null;
      try {
        if (typeof api.pluginPanelLoad !== 'function') throw new Error(NO_API_TEXT);
        res = await api.pluginPanelLoad(record.pluginId, record.panelId);
      } catch (error) {
        res = { ok: false, error: errorText(error) };
      }
      // 记录被失效/替换、或已有更新的一轮请求（刷新/重试/重进）→ 旧响应作废。
      if (records.get(record.key) !== record || record.seq !== seq || !pluginEnabled(record.pluginId)) return;
      record.loading = false;
      if (res && res.ok) {
        record.data = normalizeListPanel(res.panel);
        record.loaded = true;
        record.error = '';
      } else {
        // 失败保留旧数据（不闪空）；首载失败则只剩错误态 + 重试。
        record.error = text(res && res.error) || DEFAULT_LOAD_FAIL;
      }
      paintList(record);
    }

    async function runAction(record, action) {
      if (!isCurrent(record)) return;
      if (record.busy === true || record.loading === true || record.submitting === true) return;
      if (action.confirm) {
        let ok = false;
        try { ok = window.confirm(action.confirm); } catch { ok = false; }
        if (!ok) return;
      }
      record.busy = true;
      record.busyAction = action.id;
      record.error = '';
      record.msg = '';
      paintList(record);
      let res = null;
      try {
        if (typeof api.pluginPanelAction !== 'function') throw new Error(NO_API_TEXT);
        res = await api.pluginPanelAction(record.pluginId, record.panelId, action.command, action.payload || {});
      } catch (error) {
        res = { ok: false, error: errorText(error) };
      }
      if (!isCurrent(record)) return;
      record.busy = false;
      record.busyAction = '';
      if (res && res.ok) {
        record.msg = text(res.message) || DONE_FALLBACK;
        record.error = '';
        notify(record.msg);
        invalidateOthers(record.pluginId, record.key);
        await load(record);
        if (!isCurrent(record)) return;
        paintList(record);
        refreshPanel();
      } else {
        record.error = text(res && res.error) || DEFAULT_FAIL;
        record.msg = '';
        notify(record.error);
        paintList(record);
      }
    }

    // ---------- 表单页 DOM ----------

    function mountForm(record) {
      const root = makeNode(record, 'div', 'pp-page');
      root.dataset.panelKind = 'form';
      root.dataset.pluginId = record.pluginId;
      root.dataset.panelId = record.panelId;

      const form = makeNode(record, 'form', 'pp-form');
      form.setAttribute('novalidate', '');
      form.addEventListener('submit', (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        void submitForm(record);
      });

      const fieldsBox = makeNode(record, 'div', 'pp-fields');
      const controls = new Map();
      const fieldErrors = new Map();
      record.fields.forEach((field, index) => {
        const type = fieldType(field);
        const wrap = makeNode(record, 'div', type === 'boolean' ? 'pp-field pp-field-check' : 'pp-field');
        wrap.dataset.ppField = field.key;
        const id = `pp-${record.pluginId}-${record.panelId}-${index}`.replace(/[^A-Za-z0-9_-]/g, '-');
        const label = makeNode(record, 'label', 'pp-field-label', text(field.label) || field.key);
        label.htmlFor = id;
        if (field.required === true) {
          const req = makeNode(record, 'span', 'pp-req', ' *');
          req.setAttribute('aria-hidden', 'true');
          label.appendChild(req);
        }

        let control;
        if (type === 'select') {
          control = makeNode(record, 'select', 'pp-control');
          for (const opt of list(field.options)) {
            if (!isObject(opt)) continue;
            const option = makeNode(record, 'option', '', text(opt.label) || text(opt.value));
            option.value = text(opt.value);
            control.appendChild(option);
          }
        } else if (type === 'boolean') {
          control = makeNode(record, 'input', 'pp-check');
          control.type = 'checkbox';
        } else {
          control = makeNode(record, 'input', 'pp-control');
          control.type = type === 'number' ? 'number' : 'text';
          if (type === 'number') {
            if (field.min != null) control.min = String(field.min);
            if (field.max != null) control.max = String(field.max);
            if (field.step != null) control.step = String(field.step);
          } else if (field.maxLength != null) {
            control.maxLength = Number(field.maxLength);
          }
          if (field.placeholder != null) control.placeholder = text(field.placeholder);
        }
        control.id = id;
        control.name = field.key;
        control.setAttribute('data-panel-field', field.key);
        setControlValue(control, type, record.values[field.key]);

        // input 只写内存值（不落盘）；清掉该字段的旧错误。checkbox/select 再补 change 兜底。
        const onInput = () => {
          record.values[field.key] = type === 'boolean' ? !!control.checked : text(control.value);
          if (Object.hasOwn(record.fieldErrors, field.key)) {
            delete record.fieldErrors[field.key];
            paintFieldErrors(record);
          }
          if (record.error) {
            record.error = '';
            setAlert(record);
          }
        };
        control.addEventListener('input', onInput);
        if (type === 'boolean' || type === 'select') control.addEventListener('change', onInput);

        controls.set(field.key, control);
        wrap.appendChild(label);
        wrap.appendChild(control);
        if (field.help) wrap.appendChild(makeNode(record, 'div', 'pp-field-help', text(field.help)));
        const ferr = makeNode(record, 'div', 'pp-field-error');
        ferr.setAttribute('role', 'alert');
        ferr.hidden = true;
        wrap.appendChild(ferr);
        fieldErrors.set(field.key, ferr);
        fieldsBox.appendChild(wrap);
      });

      const actions = makeNode(record, 'div', 'pp-actions');
      const submit = makeNode(record, 'button', 'btn primary pp-submit', record.submitLabel);
      submit.type = 'submit';
      submit.setAttribute('data-panel-submit', '1');
      actions.appendChild(submit);

      const msg = makeNode(record, 'div', 'pp-msg');
      msg.setAttribute('role', 'status');
      msg.setAttribute('aria-live', 'polite');
      msg.hidden = true;
      const error = makeNode(record, 'div', 'pp-error');
      error.setAttribute('role', 'alert');
      error.hidden = true;
      const errorTextEl = makeNode(record, 'span', 'pp-error-text');
      error.appendChild(errorTextEl);

      form.appendChild(fieldsBox);
      form.appendChild(actions);
      form.appendChild(error);
      form.appendChild(msg);
      root.appendChild(form);
      record.root = root;
      record.refs = { form, submit, msg, error, errorText: errorTextEl, summary: null, refresh: null, retry: null, loading: null, empty: null, list: null };
      record.controls = controls;
      record.fieldErrorEls = fieldErrors;
    }

    function paintFieldErrors(record) {
      const els = record.fieldErrorEls;
      const errs = record.fieldErrors || {};
      for (const [key, node] of els) {
        // key 来自清单，可能是 toString/constructor 等 Object.prototype 上的名字：必须只认自有属性，
        // 否则空表单会拿继承的函数当错误文案显示出来。
        const message = text(Object.hasOwn(errs, key) ? errs[key] : '');
        node.textContent = message;
        node.hidden = !message;
      }
    }

    function paintForm(record) {
      const r = record.refs;
      if (!r) return;
      if (r.submit) {
        r.submit.disabled = record.submitting === true;
        r.submit.textContent = record.submitting === true ? SUBMITTING_LABEL : record.submitLabel;
      }
      paintFieldErrors(record);
      setAlert(record);
      record.root.classList.toggle('is-busy', record.submitting === true);
    }

    function resetFormValues(record) {
      record.values = { ...record.defaults };
      record.fieldErrors = {};
      for (const field of record.fields) {
        const control = record.controls && record.controls.get(field.key);
        if (control) setControlValue(control, fieldType(field), record.values[field.key]);
      }
    }

    function focusField(record, fieldKey) {
      const key = text(fieldKey);
      if (!key || !record.controls) return;
      const control = record.controls.get(key);
      if (!control) return;
      try {
        control.focus();
        if (typeof control.select === 'function' && control.tagName === 'INPUT' && control.type !== 'checkbox') control.select();
        if (typeof control.scrollIntoView === 'function') control.scrollIntoView({ block: 'nearest' });
      } catch { /* 聚焦失败不影响错误展示 */ }
    }

    async function submitForm(record) {
      if (record.kind !== 'form' || !isCurrent(record) || record.submitting === true) return;
      record.submitting = true;
      record.error = '';
      record.msg = '';
      record.fieldErrors = {};
      paintForm(record);
      const values = { ...record.values };
      let res = null;
      try {
        if (typeof api.pluginPanelSubmit !== 'function') throw new Error(NO_API_TEXT);
        res = await api.pluginPanelSubmit(record.pluginId, record.panelId, values);
      } catch (error) {
        res = { ok: false, error: errorText(error) };
      }
      // 提交期间记录被失效/替换，或插件已停用 → 旧响应不得覆盖新状态（也不再显示成功消息）。
      if (records.get(record.key) !== record || !pluginEnabled(record.pluginId)) return;
      record.submitting = false;
      if (res && res.ok) {
        record.msg = text(res.message) || DONE_FALLBACK;
        record.error = '';
        record.fieldErrors = {};
        resetFormValues(record);
        notify(record.msg);
        // 同插件其它页面（尤其「专注」列表）缓存失效：切回去会重新 load，看到刚建的任务。
        invalidateOthers(record.pluginId, record.key);
        paintForm(record);
        refreshPanel();
      } else {
        record.msg = '';
        record.error = text(res && res.error) || DEFAULT_SUBMIT_FAIL;
        record.fieldErrors = {};
        if (res && typeof res.field === 'string' && res.field) record.fieldErrors[res.field] = record.error;
        notify(record.error);
        paintForm(record);
        focusField(record, res && res.field);
      }
    }

    // ---------- 页面生命周期 ----------

    function makeRecord(el, contribution, plugin, kind, version) {
      const pluginId = text(contribution.pluginId || (plugin && plugin.id));
      const panelId = text(contribution.id);
      const fields = kind === 'form' ? normalizeFields(contribution.fields) : [];
      const defaults = defaultsForFields(fields);
      return {
        key: `${pluginId}:${panelId}`,
        el,
        doc: docOf(el),
        pluginId,
        panelId,
        kind,
        version,
        pluginName: text(contribution.pluginName || (plugin && plugin.name) || pluginId),
        panelLabel: text(contribution.label || panelId),
        submitLabel: normalizeSubmitLabel(contribution.submitLabel),
        fields,
        defaults,
        values: { ...defaults },
        data: null,
        loaded: false,
        loading: false,
        error: '',
        msg: '',
        fieldErrors: {},
        busy: false,
        busyAction: '',
        submitting: false,
        seq: 0,
        root: null,
        refs: null,
        controls: null,
        fieldErrorEls: null,
      };
    }

    function mount(record) {
      if (record.kind === 'form') mountForm(record);
      else mountList(record);
      record.el.textContent = '';
      record.el.appendChild(record.root);
    }

    function paint(record) {
      if (record.kind === 'form') paintForm(record);
      else paintList(record);
    }

    function render(el, contribution, plugin) {
      if (!el || !contribution || !contribution.id) return;
      const pluginId = text(contribution.pluginId || (plugin && plugin.id));
      const panelId = text(contribution.id);
      if (!pluginId || !panelId) return;
      const kind = contribution.kind === 'form' ? 'form' : 'list';
      const version = text(contribution.version != null && contribution.version !== ''
        ? contribution.version
        : (plugin && plugin.version));
      const key = `${pluginId}:${panelId}`;
      let record = records.get(key) || null;

      // 页面定义变了（插件升级/面板字段变化）→ 旧记录作废，旧请求随之失效。
      if (record && (record.kind !== kind || record.version !== version || record.el !== el)) {
        record.seq += 1;
        records.delete(key);
        record = null;
      }
      if (!pluginEnabled(pluginId)) {
        if (record) {
          record.seq += 1;
          records.delete(key);
          if (record.root && record.root.parentNode === el) el.textContent = '';
        }
        return;
      }
      if (record) {
        // 同一页面（key+version 不变）的 brief 重渲染：DOM 仍在原位 → 不重建、不丢表单输入。
        if (record.root && record.root.parentNode === el) return;
        // 之前被别的页面/视图顶掉了（el 已不含本页根）：用缓存数据/已输入值重新挂载。
        mount(record);
        paint(record);
        if (record.kind === 'list' && record.loading !== true) void load(record);
        return;
      }

      record = makeRecord(el, contribution, plugin, kind, version);
      records.set(key, record);
      mount(record);
      paint(record);
      if (kind === 'list') void load(record);
    }

    return { render, invalidateAll };
  }

  window.createPluginPages = createPluginPages;
  // 纯辅助（不依赖 DOM）供 node:test 直接断言；运行时行为另用最小假 DOM 测试。
  createPluginPages.__test = {
    EMPTY_FALLBACK,
    SUBMIT_FALLBACK,
    LOADING_TEXT,
    fieldType,
    defaultFieldValue,
    defaultsForFields,
    normalizeFields,
    normalizeSubmitLabel,
    normalizeListPanel,
    errorText,
  };
})();
