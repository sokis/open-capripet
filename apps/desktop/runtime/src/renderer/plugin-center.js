// plugin-center.js — 助理面板「插件」页：全部插件操作都在这里点按钮完成。
// 只通过 window.petAPI 的 plugin* 方法走主进程；本文件不直接碰文件系统或插件代码。
//
// 收敛原则：
//   1. 每个插件卡只露一个主动作（启用/停用）和一个「更多」，其余收进更多；
//   2. 内置与自己的插件分节：核心内置不可停用/卸载，可选内置（AI 伙伴、天气效果）可开关；
//   3. 所有操作结果走底部浮层，并在新装插件卡上短暂高亮，不让反馈停在页顶。
(function () {
  const api = window.petAPI;
  const root = document.getElementById("plugin-center");
  if (!api || !root || !api.pluginList) return;

  let plugins = [];
  let catalog = [];
  let examples = [];
  let tasks = [];
  let openCapability = "";
  let discoverOpen = false;
  let message = "";
  let messageTone = "";
  let msgEl = null;
  let msgTimer = 0;
  let flashId = "";
  const openLogs = new Set();
  const openDetails = new Set();
  const openMore = new Set();
  const openSettings = new Set();
  const settingBusy = new Set();
  const logs = new Map();
  let busy = false;

  const view = document.getElementById("view-plugins");
  const visible = () => !!view && view.classList.contains("on");

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function button(label, onClick, opts = {}) {
    const b = node("button", opts.danger ? "pc-btn danger" : "pc-btn", label);
    if (opts.primary) b.classList.add("primary");
    if (opts.quiet) b.classList.add("quiet");
    b.addEventListener("click", async () => {
      if (busy) { setMessage("上一个操作还没结束", "warn"); return; }
      busy = true;
      const original = b.textContent;
      b.disabled = true;
      b.textContent = "处理中…";
      try {
        await onClick();
      } finally {
        busy = false;
        b.disabled = false;
        b.textContent = original;
      }
    });
    return b;
  }

  function paintMessage() {
    if (!msgEl) return;
    msgEl.textContent = message;
    msgEl.dataset.tone = messageTone || "";
    msgEl.classList.toggle("show", !!message);
  }

  function armMessageTimer() {
    clearTimeout(msgTimer);
    if (message && messageTone === "ok") {
      msgTimer = setTimeout(() => {
        message = "";
        messageTone = "";
        paintMessage();
      }, 2600);
    }
  }

  // 反馈只更新浮层，不重绘整页：否则按钮刚被点就被换成新 DOM，看起来像「没反应」。
  function setMessage(text, tone) {
    message = text;
    messageTone = tone || "";
    if (!msgEl) { render(); return; }
    paintMessage();
    armMessageTimer();
  }

  async function loadPlugins() {
    const [list, cat, taskRes] = await Promise.all([
      api.pluginList(),
      api.pluginCatalog ? api.pluginCatalog() : Promise.resolve(null),
      api.pluginTasks ? api.pluginTasks() : Promise.resolve(null),
    ]);
    if (!list || !list.ok) {
      setMessage("读取插件失败：" + ((list && list.error) || "未知错误"), "warn");
      return;
    }
    plugins = list.plugins || [];
    if (cat && cat.ok) {
      catalog = cat.capabilities || [];
      examples = cat.examples || [];
      if (!openCapability && catalog.length) openCapability = catalog[0].permission;
    }
    tasks = taskRes && taskRes.ok ? (taskRes.tasks || []) : [];
    render();
  }

  // 同一时刻只允许一次读取：进页与 view push 可能同时要求刷新，合并成一轮；
  // 进行中又被要求刷新则结束后补一轮，避免旧响应盖掉新状态，也不重复发请求。
  let refreshing = null;
  let refreshAgain = false;
  function refresh() {
    if (refreshing) { refreshAgain = true; return refreshing; }
    refreshing = (async () => {
      try {
        do { refreshAgain = false; await loadPlugins(); } while (refreshAgain);
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  async function run(label, fn) {
    setMessage(label + "…");
    let r = null;
    try {
      r = await fn();
      if (r && r.canceled) {
        setMessage("已取消");
        return r;
      }
      if (r && r.ok) setMessage(r.message || "完成", "ok");
      else setMessage("失败：" + ((r && r.error) || "未知错误"), "warn");
    } catch (e) {
      setMessage("失败：" + (e && e.message ? e.message : String(e)), "warn");
    }
    if (r && r.ok && r.id) {
      flashId = r.id;
      // 从「开发与示例」里装完，回到主页让新卡片可见，否则高亮在隐藏页里没人看得到。
      discoverOpen = false;
    }
    await refresh();
    if (flashId) {
      const el = root.querySelector(`[data-plugin-id="${flashId}"]`);
      if (el) {
        el.classList.add("is-flash");
        el.scrollIntoView({ block: "center" });
        setTimeout(() => el.classList.remove("is-flash"), 2200);
      }
      flashId = "";
    }
    return r;
  }

  function exampleName(id) {
    const hit = examples.find((e) => e.id === id);
    return hit ? hit.name : id;
  }

  function scrollTop() {
    const body = document.getElementById("body");
    if (body) body.scrollTop = 0;
  }

  function openDiscover() {
    discoverOpen = true;
    render();
    scrollTop();
  }

  function section(title, sub) {
    const wrap = node("div", "pc-section");
    const head = node("div", "pc-section-head");
    head.append(node("strong", null, title));
    if (sub) head.append(node("span", "pc-sub", sub));
    wrap.append(head);
    return wrap;
  }

  // ---------- 能力目录：回答「能开发什么」 ----------
  function renderGuide() {
    if (!catalog.length) return null;
    const wrap = node("div", "pc-guide");
    const head = node("div", "pc-guide-head");
    head.append(node("strong", null, "能做什么？"), node("span", "pc-sub", "点一种能力，看示例代码和对应模板"));
    wrap.append(head);

    const chips = node("div", "pc-chips");
    for (const cap of catalog) {
      const chip = button(cap.label, () => {
        openCapability = openCapability === cap.permission ? "" : cap.permission;
        render();
      });
      chip.classList.add("pc-chip");
      if (openCapability === cap.permission) chip.classList.add("on");
      chip.dataset.capability = cap.permission;
      chips.append(chip);
    }
    wrap.append(chips);

    const active = catalog.find((c) => c.permission === openCapability);
    if (active) {
      const detail = node("div", "pc-cap");
      detail.append(node("div", "pc-cap-title", active.label + " — " + active.summary));
      detail.append(node("pre", "pc-code", active.example));
      const acts = node("div", "pc-actions");
      acts.append(button("用这个模板新建", () => run("新建插件", () => api.pluginNew(active.template)), { primary: true }));
      if (active.sample && examples.some((e) => e.id === active.sample)) {
        acts.append(button("安装示例：" + exampleName(active.sample),
          () => run("安装示例", () => api.pluginInstallExample(active.sample))));
      }
      detail.append(acts);
      wrap.append(detail);
    }
    return wrap;
  }

  // ---------- AI 入口：把「写插件」交给外部 AI 编程助手 ----------
  function renderAi() {
    if (!api.pluginCopyPrompt) return null;
    const wrap = node("div", "pc-guide");
    wrap.dataset.ai = "1";
    const head = node("div", "pc-guide-head");
    head.append(node("strong", null, "AI 帮我做"),
      node("span", "pc-sub", "复制提示词给 AI 编程助手，插件写进开发收件箱后会自动加载"));
    wrap.append(head);
    const acts = node("div", "pc-actions");
    // 无参 pluginNew 会弹模板菜单（基础/提醒/小纸条/事件联动/面板示例）；面板模板没有
    // 对应的单一能力条目，必须有这个显式入口才可达。用 data-new-plugin 供 UI 测试定位。
    const newBtn = button("新建插件…", () => run("新建插件", () => api.pluginNew()), { primary: true });
    newBtn.dataset.newPlugin = "1";
    acts.append(
      newBtn,
      button("复制提示词", () => run("复制提示词", () => api.pluginCopyPrompt())),
      button("打开收件箱", () => run("打开收件箱", () => api.pluginOpenInbox())),
      button("加载开发插件…", () => run("加载开发插件", () => api.pluginLoadDev())),
    );
    wrap.append(acts);
    return wrap;
  }

  // ---------- 插件任务：创建/完成都看得见 ----------
  function dueText(dueAt) {
    if (!dueAt) return "不限时";
    const d = new Date(dueAt);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function renderTasks() {
    const open = tasks.filter((t) => t.status === "open");
    if (!open.length) return null;
    const wrap = section("插件任务", `${open.length} 条 · 也可以去「待办」处理`);
    for (const t of open) {
      const row = node("div", "pc-example");
      row.dataset.task = t.id;
      const top = node("div", "pc-example-top");
      top.append(node("strong", null, t.title),
        node("span", "pc-sub", `${t.pluginId} · ${dueText(t.dueAt)}`));
      row.append(top);
      const acts = node("div", "pc-actions");
      acts.append(
        button("完成", () => run("完成任务", () => api.pluginTaskDone(t.id)), { primary: true }),
        button("失败", () => run("标记失败", () => api.pluginTaskFail(t.id))),
      );
      row.append(acts);
      wrap.append(row);
    }
    return wrap;
  }

  // ---------- 示例插件：回答「有没有参照物」 ----------
  function renderExamples() {
    if (!examples.length) return null;
    const wrap = section("示例插件", "装一个试试，或复制成自己的");
    for (const ex of examples) {
      const row = node("div", "pc-example");
      row.dataset.example = ex.id;
      const top = node("div", "pc-example-top");
      top.append(node("strong", null, ex.name), node("span", "pc-sub", (ex.permissions || []).join(" · ")));
      const installed = plugins.some((p) => p.id === ex.id);
      const installBtn = button(installed ? "已安装" : "安装", () => {
        run("安装示例", () => api.pluginInstallExample(ex.id));
      }, { primary: !installed });
      installBtn.disabled = installed;
      top.append(installBtn);
      const moreBtn = node("button", "pc-btn pc-dots", openMore.has("ex:" + ex.id) ? "收起" : "⋯");
      moreBtn.title = "更多";
      moreBtn.addEventListener("click", () => {
        const key = "ex:" + ex.id;
        if (openMore.has(key)) openMore.delete(key); else openMore.add(key);
        render();
      });
      top.append(moreBtn);
      row.append(top);
      if (ex.description) row.append(node("div", "pc-sub", ex.description));
      if (openMore.has("ex:" + ex.id)) {
        const acts = node("div", "pc-actions pc-more");
        acts.append(
          button("复制成我的", () => run("复制示例", () => api.pluginCopyExample(ex.id))),
          button("打开目录", () => run("打开目录", () => api.pluginOpenExample(ex.id))),
        );
        row.append(acts);
      }
      wrap.append(row);
    }
    return wrap;
  }

  // ---------- 插件卡：主动作 + 更多 ----------
  function toggleDetails(id) {
    if (openDetails.has(id)) openDetails.delete(id); else openDetails.add(id);
    render();
  }

  function setControlValue(input, field, value) {
    if (field.type === "boolean") input.checked = value === true;
    else input.value = value == null ? "" : String(value);
  }

  async function saveSetting(p, field, control, row) {
    const key = `${p.id}:${field.key}`;
    if (settingBusy.has(key)) return;
    settingBusy.add(key);
    const previous = field.type === "boolean" ? control.checked : control.value;
    control.disabled = true;
    const err = row.querySelector(".pc-field-error");
    if (err) { err.textContent = ""; err.hidden = true; }
    try {
      const raw = field.type === "boolean" ? control.checked : control.value;
      const r = await api.pluginSetSetting(p.id, field.key, raw);
      if (!r || !r.ok) {
        setControlValue(control, field, p.values ? p.values[field.key] : field.default);
        if (err) { err.textContent = "保存失败：" + ((r && r.error) || "未知错误"); err.hidden = false; }
        return;
      }
      p.values = r.values || p.values;
      const next = p.values && Object.hasOwn(p.values, field.key) ? p.values[field.key] : previous;
      setControlValue(control, field, next);
      setMessage("已保存", "ok");
    } catch (e) {
      setControlValue(control, field, p.values ? p.values[field.key] : field.default);
      if (err) { err.textContent = "保存失败：" + (e && e.message ? e.message : String(e)); err.hidden = false; }
    } finally {
      control.disabled = false;
      settingBusy.delete(key);
    }
  }

  function renderSettings(p) {
    const wrap = node("div", "pc-settings");
    if (!p.enabled) wrap.append(node("div", "pc-settings-note", "启用后生效"));
    for (const field of p.settings || []) {
      const row = node("div", "pc-field");
      row.dataset.settingKey = field.key;
      const label = node("label", "pc-field-label", field.label);
      const id = `set-${p.id}-${field.key}`;
      label.htmlFor = id;
      let control;
      if (field.type === "boolean") {
        control = document.createElement("input");
        control.type = "checkbox";
        control.className = "pc-field-check";
      } else if (field.type === "select") {
        control = document.createElement("select");
        control.className = "pc-field-control";
        for (const opt of field.options || []) {
          const o = document.createElement("option");
          o.value = opt.value;
          o.textContent = opt.label;
          control.append(o);
        }
      } else {
        control = document.createElement("input");
        control.className = "pc-field-control";
        control.type = field.type === "number" ? "number" : "text";
        if (field.type === "number") {
          if (field.min != null) control.min = String(field.min);
          if (field.max != null) control.max = String(field.max);
          if (field.step != null) control.step = String(field.step);
        } else if (field.maxLength) {
          control.maxLength = field.maxLength;
        }
      }
      control.id = id;
      control.dataset.settingControl = field.key;
      const value = p.values && Object.hasOwn(p.values, field.key) ? p.values[field.key] : field.default;
      setControlValue(control, field, value);
      control.addEventListener("change", () => { void saveSetting(p, field, control, row); });
      row.append(label, control);
      if (field.unit) row.append(node("span", "pc-field-unit", field.unit));
      if (field.help) row.append(node("div", "pc-field-help", field.help));
      const err = node("div", "pc-field-error");
      err.hidden = true;
      row.append(err);
      wrap.append(row);
    }
    return wrap;
  }

  function renderCard(p) {
    const card = node("div", p.builtin ? "pc-card pc-card-builtin" : "pc-card");
    card.dataset.pluginId = p.id;

    const head = node("div", "pc-head");
    head.append(node("strong", "pc-name", p.name), node("span", "pc-ver", "v" + p.version));
    const devText = p.builtin
      ? "内置"
      : p.source === "inbox"
        ? (p.enabled ? "AI 开发中" : "AI · 已停")
        : (p.enabled ? "开发中" : "开发 · 已停");
    const badge = node("span", "pc-badge",
      p.dev ? devText : (p.enabled ? "运行中" : "已停用"));
    badge.dataset.tone = p.lastError ? "warn" : p.dev ? "dev" : p.enabled ? "on" : "off";
    head.append(badge);
    card.append(head);

    if (p.description) card.append(node("div", "pc-desc", p.description));
    const perms = p.permissions || [];
    const trays = (p.runtime && p.runtime.trayItems) || [];
    let usage = "";
    if (p.enabled && trays.length) usage = "菜单栏托盘 → " + trays.join(" / ");
    else if (p.enabled && perms.includes("assistant.task")) usage = "任务会出现在「待办」页";
    else if (!p.enabled && perms.includes("tray.contribution")) usage = "启用后会在菜单栏出现入口";
    if (usage) card.append(node("div", "pc-usage", "用法：" + usage));
    if (p.lastError) card.append(node("div", "pc-error", "最近错误：" + p.lastError));

    const hasSettings = !!(p.settings && p.settings.length);
    const settingsBtn = () => button(openSettings.has(p.id) ? "收起设置" : "设置", () => {
      if (openSettings.has(p.id)) openSettings.delete(p.id);
      else openSettings.add(p.id);
      render();
    });
    const actions = node("div", "pc-actions");
    if (p.builtin) {
      if (p.toggleable) {
        actions.append(button(p.enabled ? "停用" : "启用", () =>
          run(p.enabled ? "停用" : "启用", () => api.pluginSetEnabled(p.id, !p.enabled)),
          { primary: !p.enabled }));
      }
      if (hasSettings) actions.append(settingsBtn());
      actions.append(button(openDetails.has(p.id) ? "收起" : "详情", () => toggleDetails(p.id)));
    } else {
      actions.append(button(p.enabled ? "停用" : "启用", () =>
        run(p.enabled ? "停用" : "启用", () => api.pluginSetEnabled(p.id, !p.enabled)),
        { primary: !p.enabled }));
      if (hasSettings) actions.append(settingsBtn());
      actions.append(button(openMore.has(p.id) ? "收起" : "更多", () => {
        if (openMore.has(p.id)) openMore.delete(p.id); else openMore.add(p.id);
        render();
      }));
    }
    card.append(actions);

    if (!p.builtin && openMore.has(p.id)) {
      const more = node("div", "pc-actions pc-more");
      more.append(
        button("重载", () => run("重载", () => api.pluginReload(p.id))),
        button(openDetails.has(p.id) ? "收起详情" : "详情", () => toggleDetails(p.id)),
        button("日志", async () => {
          const r = await api.pluginLogs(p.id);
          if (r && r.ok) {
            logs.set(p.id, r.lines || "");
            openLogs.add(p.id);
            setMessage("日志已刷新", "ok");
            render();
          } else {
            setMessage("日志读取失败：" + ((r && r.error) || "未知错误"), "warn");
          }
        }),
        button("打开目录", () => run("打开目录", () => api.pluginOpenDir(p.id))),
        button("导出", () => run("导出插件包", () => api.pluginExport(p.id))),
        button("卸载", async () => {
          if (!window.confirm(`卸载插件「${p.name}」？插件文件、状态与本地数据都会被删除。`)) return;
          await run("卸载", () => api.pluginUninstall(p.id));
        }, { danger: true }),
      );
      card.append(more);
    }

    if (hasSettings && openSettings.has(p.id)) card.append(renderSettings(p));

    if (openDetails.has(p.id)) {
      const rt = p.runtime || {};
      const lines = [
        "权限：" + ((p.permissions && p.permissions.length) ? p.permissions.join(" · ") : "无"),
        "托盘项：" + ((rt.trayItems && rt.trayItems.length) ? rt.trayItems.join("、") : "无"),
        "定时器：" + (rt.timers || 0) + " 个",
        "事件：" + ((rt.events && rt.events.length) ? rt.events.join("、") : "无"),
        "存储键：" + ((rt.storageKeys && rt.storageKeys.length) ? rt.storageKeys.join("、") : "无"),
      ].join("\n");
      card.append(node("pre", "pc-logs", lines));
    }
    if (openLogs.has(p.id)) card.append(node("pre", "pc-logs", logs.get(p.id) || "（空）"));
    return card;
  }

  function render() {
    root.textContent = "";
    msgEl = null;

    msgEl = node("div", "pc-msg");
    root.append(msgEl);
    paintMessage();
    armMessageTimer();

    // 一级页：只放已安装的插件、内置与任务；开发/示例收进二级页。
    const main = node("div", "pc-main");
    main.hidden = discoverOpen;

    const bar = node("div", "pc-bar");
    bar.append(
      button("安装插件…", () => run("安装插件", () => api.pluginInstall())),
      button("刷新", () => run("刷新插件", () => api.pluginRefresh())),
    );
    main.append(bar);

    const mine = plugins.filter((p) => !p.builtin);
    const mineWrap = section("我的插件", mine.length ? `${mine.length} 个 · 点「启用」开始用` : "");
    mineWrap.dataset.section = "mine";
    // 二级入口放在小节标题右侧：始终看得见，又不占主页面板前部。
    const discoverLink = node("button", "pc-link", "开发与示例 ›");
    discoverLink.dataset.openDiscover = "1";
    discoverLink.addEventListener("click", openDiscover);
    mineWrap.querySelector(".pc-section-head").append(discoverLink);
    if (!mine.length) {
      mineWrap.append(node("div", "pc-empty",
        "还没有自己的插件。点「安装插件…」，或进「开发与示例」用模板新建。"));
    }
    for (const p of mine) mineWrap.append(renderCard(p));
    main.append(mineWrap);

    const builtin = plugins.filter((p) => p.builtin);
    if (builtin.length) {
      const builtinWrap = section("内置插件", "随应用提供 · 核心不可停用，可选内置可开关");
      builtinWrap.dataset.section = "builtin";
      for (const p of builtin) builtinWrap.append(renderCard(p));
      main.append(builtinWrap);
    }

    const taskList = renderTasks();
    if (taskList) main.append(taskList);

    root.append(main);

    // 二级页：能力目录 + 示例 + AI，进入后可返回。
    const disc = node("div", "pc-discover");
    disc.hidden = !discoverOpen;
    const back = node("button", "back-link", "‹ 返回插件");
    back.dataset.closeDiscover = "1";
    back.addEventListener("click", () => {
      discoverOpen = false;
      render();
      scrollTop();
    });
    disc.append(back);
    const devHead = node("div", "pc-section-head");
    devHead.append(node("strong", null, "开发与示例"),
      node("span", "pc-sub", "照着一个能跑的写，比看文档快"));
    disc.append(devHead);
    const devGuide = renderGuide();
    if (devGuide) disc.append(devGuide);
    const exampleList = renderExamples();
    if (exampleList) disc.append(exampleList);
    const ai = renderAi();
    if (ai) disc.append(ai);
    root.append(disc);
  }

  window.PluginCenter = {
    refresh,
    // 门禁要验「能力/示例/卡片真的渲染出来了」：直接读 DOM，而不是回报内存里的列表。
    debug: () => {
      const cards = /** @type {HTMLElement[]} */ ([...root.querySelectorAll("[data-plugin-id]")]);
      const idsOf = (sel) => [...root.querySelectorAll(sel)]
        .map((el) => /** @type {HTMLElement} */ (el).dataset.pluginId);
      return {
        count: cards.length,
        ids: cards.map((el) => el.dataset.pluginId),
        mineIds: idsOf('[data-section="mine"] [data-plugin-id]'),
        builtinIds: idsOf('[data-section="builtin"] [data-plugin-id]'),
        more: root.querySelectorAll(".pc-more").length,
        descriptions: root.querySelectorAll(".pc-desc").length,
        usage: root.querySelectorAll(".pc-usage").length,
        settingsFields: root.querySelectorAll("[data-setting-key]").length,
        settingsOpen: root.querySelectorAll(".pc-settings").length,
        discover: discoverOpen,
        visible: visible(),
        catalog: root.querySelectorAll("[data-capability]").length,
        examples: root.querySelectorAll("[data-example]").length,
        ai: root.querySelectorAll("[data-ai]").length,
        tasks: root.querySelectorAll("[data-task]").length,
      };
    },
  };

  // 进入插件页的入口不止一个（宠物 › 插件子 tab、「打开插件管理与开发」、设置 › 发现跳转、
  // 托盘 push…），最终都会让 #view-plugins 带上 .on。只观察这一个 class：隐藏→可见才刷新，
  // 不在每次重绘/隐藏时请求，也不重置 discoverOpen 等页内状态；初始可见交给下面的首次 refresh。
  let viewWasOn = visible();
  function onViewVisibilityChange() {
    const on = visible();
    if (on === viewWasOn) return;
    viewWasOn = on;
    if (on) void refresh();
  }
  const viewObserver = new MutationObserver(onViewVisibilityChange);
  if (view) viewObserver.observe(view, { attributes: true, attributeFilter: ["class"] });

  if (api.onPluginsChanged) api.onPluginsChanged(() => { if (visible()) refresh(); });
  if (api.onAssistantViewPush) {
    api.onAssistantViewPush((v) => {
      // assistant.js 先注册同一个事件并同步切好视图；记下可见态，避免随后的观察回调再刷一次。
      if (v === "plugins") { discoverOpen = false; viewWasOn = true; refresh(); }
    });
  }

  refresh();
})();
