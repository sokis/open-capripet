// panel-models.js — 面板「设置 › 通用 › AI 模型」。
// 数据只有一份：宿主 <userData>/agent/ai.json（配置）与系统钥匙串（Key）。
// 这里只经 petAPI.ai* 读写；Key 输入框只写不读，读取接口只返回 hasKey/末四位。
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  let data = null;       // { config, providers, persistentKeys }
  let draft = null;      // 可编辑副本（不含 Key）
  let loaded = false;
  let loading = false;
  let models = [];
  let note = "";
  let noteTone = "";
  let busy = false;
  let confirmKey = false;
  let confirmTimer = 0;

  function say(text) {
    const el = $("#msg");
    if (el) el.textContent = text;
  }

  function providerOf(id) {
    return ((data && data.providers) || []).find((p) => p.id === id) || null;
  }

  function isLocal(raw) {
    try {
      const u = new URL(String(raw || ""));
      return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
    } catch { return false; }
  }

  function needsConsent(p, baseUrl) {
    if (!p) return false;
    if (p.kind === "cloud") return true;
    // custom 始终显示同意项：远程 https 才实际需要；本机地址保存时宿主会忽略它。
    if (p.kind === "custom") return true;
    return false;
  }

  function savedProviderMatches() {
    return !!(data && draft && data.config && draft.provider === data.config.provider);
  }

  function html() {
    const p = providerOf(draft.provider) || { label: draft.provider, kind: "cloud" };
    const isCustom = p.kind === "custom";
    const editableBase = p.kind === "custom" || p.kind === "local";
    const keyRelevant = p.kind === "cloud" || p.kind === "custom";
    const savedKey = savedProviderMatches()
      ? { has: !!data.config.hasKey, hint: data.config.keyHint || "" }
      : { has: false, hint: "" };
    const consent = needsConsent(p, draft.baseUrl);
    const feat = draft.features || { tools: true, images: false };
    const modelInfo = (models || []).find((m) => m.id === draft.model);
    const thinkingHelp = modelInfo && modelInfo.reasoning === false
      ? "当前模型不支持推理档位，发送时自动用 off"
      : "仅对支持推理的模型生效；不支持时自动用 off";
    const imagesHelp = modelInfo
      ? ((modelInfo.input || []).includes("image")
        ? "当前模型声明支持图片；开启后模型可在你确认后截屏，或让你自己选一张图给它看"
        : "当前模型未声明支持图片")
      : (p.kind === "local" || p.kind === "custom"
        ? "仅模型支持图片时生效；开启后可在你确认后截屏 / 你自己选图；可用「加载模型」查看"
        : "仅模型支持图片时生效；开启后可在你确认后截屏 / 你自己选图");
    const modelHelp = noteTone === "error"
      ? (p.kind === "local" ? "留空时自动取本机第一个模型" : "可手填模型 ID；点「加载模型」拉取目录")
      : (note || (p.kind === "local" ? "留空时自动取本机第一个模型" : "可手填模型 ID；点「加载模型」拉取目录"));
    const preset = isCustom
      ? ((p.presets || []).find((x) => x.baseUrl && x.baseUrl === draft.baseUrl) || p.presets?.[0] || { id: "custom", label: "自定义地址", baseUrl: "" })
      : null;
    const providers = (data && data.providers) || [];
    let out = `<div class="setgroup"><div class="ghead">AI 模型<span class="ghint">单会话 · 聊天原文不进遥测</span></div>`;
    if (data && data.config && data.config.validation) {
      out += `<div class="note">当前配置不可用：${esc(data.config.validation.message || data.config.validation.code)}</div>`;
    }
    out += `<div class="rows">
      <div class="row"><div style="flex:1;min-width:0"><div class="lab">模型服务</div>
        <div class="desc">本机或云端；切到云端前需要勾选下方「允许联网」</div></div>
        <select id="am-provider" aria-label="模型服务">
          ${providers.map((x) => `<option value="${esc(x.id)}" ${x.id === draft.provider ? "selected" : ""}>${esc(x.label)}</option>`).join("")}
        </select></div>`;
    if (isCustom) {
      out += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">常用服务</div>
        <div class="desc">只帮你填地址；模型名按服务商要求手填</div></div>
        <select id="am-preset" aria-label="常用服务">
          ${(p.presets || []).map((x) => `<option value="${esc(x.id)}" ${x.id === preset.id ? "selected" : ""}>${esc(x.label)}</option>`).join("")}
        </select></div>`;
    }
    if (editableBase) {
      out += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">服务地址</div>
        <div class="desc">${p.kind === "local" ? "只允许本机回环地址；Ollama 默认 http://127.0.0.1:11434" : "本机 http 或远程 https；远程地址会带上你的 API Key"}</div></div></div>
        <div class="field"><input id="am-base" maxlength="500" autocomplete="off" spellcheck="false" value="${esc(draft.baseUrl || "")}" placeholder="${esc(p.defaultBaseUrl || "https://…/v1")}" aria-label="模型服务地址" style="flex:1"></div>`;
    }
    out += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">模型</div>
      <div class="desc">${esc(modelHelp)}</div></div>
      <button type="button" class="btn" data-ai-cmd="models">加载模型</button></div>
      <div class="field"><input id="am-model" maxlength="300" list="am-model-list" autocomplete="off" spellcheck="false" value="${esc(draft.model || "")}" placeholder="${p.kind === "local" ? "例如 qwen2.5:7b（可留空）" : "例如 deepseek-chat / kimi-k2.6"}" aria-label="模型名称" style="flex:1">
      <datalist id="am-model-list">${models.map((m) => `<option value="${esc(m.id)}">${esc(m.name && m.name !== m.id ? m.name : m.id)}</option>`).join("")}</datalist></div>`;
    if (keyRelevant) {
      out += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">API Key</div>
        <div class="desc">${savedKey.has
          ? `已保存 ${esc(savedKey.hint)} · Key 存系统钥匙串，界面不会回显原文`
          : (p.needsKey ? "还没有保存 Key" : "可选（部分兼容服务要求填写）")}</div></div>
        <button type="button" class="btn ghost" data-ai-cmd="clear-key" ${savedKey.has ? "" : "disabled"}>${confirmKey ? "再点一次" : "清除 Key"}</button></div>
        <div class="field"><input id="am-key" type="password" maxlength="8192" autocomplete="off" spellcheck="false" placeholder="${savedKey.has ? "输入新 Key 可替换已保存的" : "输入 API Key"}" aria-label="模型 API Key" style="flex:1"></div>`;
    }
    out += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">推理档位</div>
      <div class="desc">${esc(thinkingHelp)}</div></div>
      <select id="am-thinking" aria-label="推理档位">
        ${[["off", "关"], ["minimal", "最少"], ["low", "低"], ["medium", "中"], ["high", "高"]].map(([k, label]) =>
          `<option value="${k}" ${(draft.thinkingLevel || "off") === k ? "selected" : ""}>${label}</option>`).join("")}
      </select></div>`;
    out += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">工具调用</div>
      <div class="desc">允许模型移动、互动宠物；关闭后只聊天，不把宠物动作工具发给模型</div></div>
      <input id="am-tools" type="checkbox" ${feat.tools !== false ? "checked" : ""} aria-label="工具调用" style="width:auto"></div>`;
    out += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">图片输入</div>
      <div class="desc">${esc(imagesHelp)}</div></div>
      <input id="am-images" type="checkbox" ${feat.images === true ? "checked" : ""} aria-label="图片输入" style="width:auto"></div>`;
    if (consent) {
      out += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">允许联网发送</div>
        <div class="desc">同意后，对话、记忆摘要、当前场景/情绪/天气、工具定义与结果会发送到 ${esc(p.label)} 所对应的服务商；勾选即表示你同意，可随时取消勾选并保存来撤回。</div></div>
        <input id="am-consent" type="checkbox" ${draft.consent ? "checked" : ""} aria-label="允许联网发送" style="width:auto"></div>`;
    }
    out += `</div>
      <div class="note">凭据保存${data && data.persistentKeys ? "在系统钥匙串" : "在当前进程内存（系统钥匙串不可用，重启后需重新输入）"}；聊天与模型文本不进遥测。本机 Ollama 不需要 Key。</div>
      ${noteTone === "error" ? `<div class="note" role="alert">${esc(note)}</div>` : ""}
      <div class="field" style="margin-top:10px">
        <button type="button" class="btn primary" data-ai-cmd="save" ${busy ? "disabled" : ""}>保存</button>
        <button type="button" class="btn" data-ai-cmd="test" ${busy ? "disabled" : ""}>测试连接</button>
      </div>
      <div class="desc">「测试连接」使用已保存的配置与 Key；改了表单请先保存。</div>
    </div>`;
    return out;
  }

  async function load() {
    const api = window.petAPI;
    if (!api || !api.aiConfigGet || loading) return;
    loading = true;
    try {
      const r = await api.aiConfigGet();
      if (r && r.ok) {
        data = r;
        draft = { ...r.config };
        loaded = true;
        models = [];
      }
    } catch { /* 面板先于主进程就绪时下次 ensure 再拉 */ }
    loading = false;
    paint();
  }

  function paint() {
    const el = $("#ai-models-inner");
    if (!el) return;
    if (!data || !draft) {
      if (!el.firstChild) el.innerHTML = `<div class="desc">正在读取模型配置…</div>`;
      return;
    }
    el.innerHTML = html();
    el.dataset.mounted = "1";
  }

  function ensure() {
    const el = $("#ai-models-inner");
    if (!el) return;
    if (!loaded && !loading) { if (!el.firstChild) el.innerHTML = `<div class="desc">正在读取模型配置…</div>`; return void load(); }
    if (!el.firstChild) paint();
  }

  function fromDom() {
    const provider = $("#am-provider");
    if (provider) draft.provider = provider.value;
    const model = $("#am-model");
    if (model) draft.model = model.value.trim();
    const base = $("#am-base");
    if (base) draft.baseUrl = base.value.trim();
    const thinking = $("#am-thinking");
    if (thinking) draft.thinkingLevel = thinking.value;
    const consent = $("#am-consent");
    if (consent) draft.consent = !!consent.checked;
    const tools = $("#am-tools");
    const images = $("#am-images");
    draft.features = {
      ...(draft.features || {}),
      ...(tools ? { tools: !!tools.checked } : {}),
      ...(images ? { images: !!images.checked } : {}),
    };
  }

  function providerChanged() {
    const sel = $("#am-provider");
    if (!sel || !draft) return;
    fromDom();
    const p = providerOf(sel.value);
    draft.provider = sel.value;
    draft.model = "";
    draft.consent = false;
    models = [];
    note = "";
    noteTone = "";
    if (!p) { paint(); return; }
    if (p.kind === "cloud") draft.baseUrl = "";
    else if (p.kind === "local") draft.baseUrl = p.defaultBaseUrl || "";
    else draft.baseUrl = "";
    paint();
  }

  function presetChanged() {
    const sel = $("#am-preset");
    if (!sel || !draft) return;
    const p = providerOf(draft.provider);
    const preset = (p && p.presets || []).find((x) => x.id === sel.value);
    if (!preset) return;
    draft.baseUrl = preset.baseUrl || "";
    draft.model = "";
    models = [];
    note = "";
    noteTone = "";
    const base = $("#am-base");
    if (base) base.value = draft.baseUrl;
    const model = $("#am-model");
    if (model) model.value = "";
    // 不整块重绘，避免打断输入。
    const el = $("#ai-models-inner");
    if (el) el.innerHTML = html();
  }

  async function save() {
    const api = window.petAPI;
    if (!api || busy || !draft) return;
    fromDom();
    note = "";
    noteTone = "";
    busy = true;
    const keyInput = $("#am-key");
    const key = keyInput ? keyInput.value.trim() : "";
    const provider = draft.provider;
    try {
      const patch = {
        provider,
        model: draft.model,
        baseUrl: draft.baseUrl,
        thinkingLevel: draft.thinkingLevel,
        features: draft.features,
        consent: !!draft.consent,
      };
      let r = await api.aiConfigSet(patch);
      if (!r || !r.ok) {
        note = (r && (r.error || r.code)) || "保存失败";
        noteTone = "error";
        say(note);
        busy = false;
        paint();
        return;
      }
      if (key) {
        const k = await api.aiKeySet(provider, key);
        if (!k || !k.ok) {
          note = (k && (k.error || k.code)) || "API Key 保存失败";
          noteTone = "error";
          say(note);
        } else {
          say(k.persistent ? "已保存" : "已保存（系统钥匙串不可用，仅本次运行有效）");
        }
      } else {
        say("模型配置已保存");
      }
      if (noteTone !== "error") note = key ? "配置与 Key 已保存" : "模型配置已保存";
      if (window.dispatchEvent) window.dispatchEvent(new CustomEvent("ai-model-config-changed"));
    } catch (e) {
      note = e && e.message ? e.message : "保存失败";
      noteTone = "error";
      say(note);
    }
    busy = false;
    loaded = false;
    await load();
    if (!noteTone) noteTone = "";
  }

  async function loadModels() {
    const api = window.petAPI;
    if (!api || busy || !draft) return;
    fromDom();
    busy = true;
    try {
      const r = await api.aiModels(draft.provider, draft.baseUrl);
      if (r && r.ok) {
        models = r.models || [];
        note = models.length ? `已加载 ${models.length} 个模型；可直接在上方输入框选择` : "服务没有返回模型，可手动填写模型 ID";
        noteTone = "";
        say(note);
      } else {
        note = (r && (r.error || r.code)) || "加载模型失败";
        noteTone = "error";
        say(note);
      }
    } catch (e) {
      note = (e && e.message) || "加载模型失败";
      noteTone = "error";
      say(note);
    }
    busy = false;
    paint();
  }

  async function test() {
    const api = window.petAPI;
    if (!api || busy || !draft) return;
    busy = true;
    try {
      const r = await api.aiTest();
      if (r && r.ok) {
        note = `连接成功 · ${r.provider || ""}${r.model ? " · " + r.model : ""}${r.text ? " · " + r.text.slice(0, 60) : ""}`;
        noteTone = "";
      } else {
        note = `${(r && (r.error || r.code)) || "连接失败"}`;
        noteTone = "error";
      }
      say(note);
    } catch (e) {
      note = (e && e.message) || "连接失败";
      noteTone = "error";
      say(note);
    }
    busy = false;
    paint();
  }

  async function clearKey() {
    const api = window.petAPI;
    if (!api || busy || !draft) return;
    fromDom();
    if (!confirmKey) {
      confirmKey = true;
      clearTimeout(confirmTimer);
      confirmTimer = setTimeout(() => { confirmKey = false; paint(); }, 3200);
      paint();
      return;
    }
    confirmKey = false;
    clearTimeout(confirmTimer);
    busy = true;
    try {
      const r = await api.aiKeyClear(draft.provider);
      say(r && r.ok ? "已清除该服务的 API Key" : ((r && (r.error || r.code)) || "清除失败"));
      if (r && r.ok) { note = "已清除该服务的 API Key"; noteTone = ""; }
      if (window.dispatchEvent) window.dispatchEvent(new CustomEvent("ai-model-config-changed"));
    } catch (e) {
      say((e && e.message) || "清除失败");
    }
    busy = false;
    loaded = false;
    await load();
  }

  document.addEventListener("click", (e) => {
    const btn = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("[data-ai-cmd]"));
    if (!btn) return;
    e.preventDefault();
    const cmd = btn.dataset.aiCmd;
    if (cmd === "save") void save();
    else if (cmd === "test") void test();
    else if (cmd === "models") void loadModels();
    else if (cmd === "clear-key") void clearKey();
  });
  document.addEventListener("change", (e) => {
    if (e.target && /** @type {HTMLElement} */ (e.target).id === "am-provider") providerChanged();
    else if (e.target && /** @type {HTMLElement} */ (e.target).id === "am-preset") presetChanged();
  });
  document.addEventListener("input", (e) => {
    if (!draft) return;
    if (e.target && /** @type {HTMLElement} */ (e.target).id === "am-model") draft.model = /** @type {HTMLInputElement} */ (e.target).value.trim();
    else if (e.target && /** @type {HTMLElement} */ (e.target).id === "am-base") draft.baseUrl = /** @type {HTMLInputElement} */ (e.target).value.trim();
    else if (e.target && /** @type {HTMLElement} */ (e.target).id === "am-thinking") draft.thinkingLevel = /** @type {HTMLInputElement} */ (e.target).value;
  });

  window.PanelModels = { ensure, paint, refresh: () => { loaded = false; load(); } };
})();
