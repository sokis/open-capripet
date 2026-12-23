// panel-rules.js — 面板「设置 › 提醒规则」：默认规则只读 + 用户自定义规则增删。
//
// 规则唯一真源在宿主 `<userData>/assistant/rules.json`；这里只经 petAPI.assistantRules
// 读写，不在面板里另存。规则写清「什么时候响、响什么」，不支持 cron/脚本。
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // 与宿主 rules.js / 工具契约的 7 个场景一致：列表给中文名，表单给全部可选项。
  const SCENE_LABELS = { "*": "任意场景", work: "工作", home: "在家", out: "外出", leisure: "娱乐", social: "交流沟通", rest: "休息" };
  const SCENE_OPTIONS = [["*", "任意"], ["work", "工作"], ["home", "在家"], ["out", "外出"], ["leisure", "娱乐"], ["social", "交流沟通"], ["rest", "休息"]];

  let data = null;
  let sig = "";
  let loading = false;
  let lastLoad = 0;

  async function load() {
    const api = window.petAPI;
    if (!api || !api.assistantRules || loading) return;
    loading = true;
    lastLoad = Date.now();
    try {
      const r = await api.assistantRules("list");
      if (r && r.ok) data = r;
    } catch { /* 助理未就绪时下次再拉 */ }
    loading = false;
    paint();
  }

  async function act(action, payload) {
    const api = window.petAPI;
    if (!api || !api.assistantRules) return;
    const r = await api.assistantRules(action, payload);
    if (r && Array.isArray(r.rules)) data = { ...(data || {}), ...r };
    if (r && r.ok === false) say(errorText(r.error));
    paint();
  }

  function say(text) {
    if (!text) return;
    const el = $("#msg");
    if (el) el.textContent = text;
  }

  function errorText(code) {
    return ({
      "title-required": "先给这条提醒起个名字",
      "bad-time": "时间写成 15:00 这样",
      "bad-interval": "间隔要在 5–720 分钟之间",
      "need-at-or-interval": "选一种：定点时间，或每隔多久",
      "bad-scene": "场景不认识",
      "duplicate": "已经有一条同名提醒了",
      "too-many": "最多 20 条自定义提醒",
    }[code] || `没存上：${code}`);
  }

  function ruleRow(r) {
    const dayText = Array.isArray(r.days) && r.days.length
      ? `周${r.days.map((d) => "日一二三四五六"[d]).join("")}` : "";
    // at 规则自带「每天」，空 days 不再补一次；at + 周几时由周几限定，不再说「每天」。
    // everyMin 规则空 days 才补「每天」，否则出现「每 60 分钟 · 每天」。
    const when = r.at ? `${dayText ? "" : "每天 "}${esc(r.at)}` : `每 ${esc(r.everyMin)} 分钟`;
    const days = dayText ? ` · ${dayText}` : (r.at ? "" : " · 每天");
    const scene = ` · ${esc(SCENE_LABELS[r.scene] || r.scene || "任意场景")}`;
    return `<div class="row" data-rule-id="${esc(r.id)}"><div style="flex:1;min-width:0">
      <div class="lab">${esc(r.title)}</div>
      <div class="desc">${when}${days}${scene}${r.body ? " · " + esc(r.body) : ""}</div></div>
      <button class="btn ghost" data-rule="remove" data-id="${esc(r.id)}" aria-label="删掉这条提醒">删除</button></div>`;
  }

  function paint() {
    const el = $("#rules-inner");
    if (!el) return;
    if (!data || Date.now() - lastLoad > 4000) load();
    if (!data) return;
    const mine = data.rules || [];
    const defaults = data.defaults || [];
    let html = `<div class="setgroup"><div class="ghead">我的提醒<span class="ghint">本地 · 最多 20 条</span></div>`;
    if (mine.length) {
      html += `<div class="rows">${mine.map(ruleRow).join("")}</div>`;
    } else {
      html += `<div class="note">还没有自定义提醒。下面加一条，比如「每天 15:00 喝水」或「每 60 分钟 起来活动」。</div>`;
    }
    html += `<div class="rows" style="margin-top:10px">
      <div class="row"><input id="rule-title" maxlength="40" placeholder="提醒什么，例如：喝水" aria-label="提醒名称" style="flex:1"></div>
      <div class="row"><input id="rule-body" maxlength="120" placeholder="想让它说的一句话（可留空）" aria-label="提醒内容" style="flex:1"></div>
      <div class="row"><div class="lab">什么时候</div>
        <select id="rule-mode" aria-label="提醒方式" style="width:110px">
          <option value="at">每天几点</option><option value="every">每隔多久</option>
        </select>
        <input id="rule-at" type="time" value="15:00" aria-label="时间" style="width:100px">
        <select id="rule-every" aria-label="间隔分钟" style="width:100px">
          <option value="30">30 分钟</option><option value="60" selected>60 分钟</option>
          <option value="90">90 分钟</option><option value="120">120 分钟</option>
        </select></div>
      <div class="row"><div class="lab">场景</div>
        <select id="rule-scene" aria-label="场景" style="width:110px">
          ${SCENE_OPTIONS.map(([v, label]) => `<option value="${v}"${v === "*" ? " selected" : ""}>${label}</option>`).join("")}
        </select></div>
      <div class="row"><button class="btn primary" data-rule="add">加上这条提醒</button>
      <span class="desc">应用在后台也会用系统通知提醒你</span></div>
    </div></div>`;
    html += `<div class="setgroup"><div class="ghead">内置提醒<span class="ghint">只读 · 随宠物包</span></div><div class="rows">`;
    for (const d of defaults) {
      html += `<div class="row" data-default-rule="${esc(d.id)}"><div style="flex:1;min-width:0">
        <div class="lab">${esc(d.title)}</div>
        <div class="desc">${d.at ? "每天 " + esc(d.at) : d.afterMin != null ? "待了 " + esc(d.afterMin) + " 分钟后" : "按场景触发"}${d.body ? " · " + esc(d.body) : ""}</div></div></div>`;
    }
    html += `</div><div class="desc">内置提醒跟随场景/天气/系统状态，不能逐条改；嫌吵可以在「通用」里整体关掉主动提醒。</div></div>`;
    if (html === sig) return;
    sig = html;
    el.innerHTML = html;
  }

  function currentForm() {
    const mode = $("#rule-mode") ? $("#rule-mode").value : "at";
    const out = {
      title: $("#rule-title") ? $("#rule-title").value.trim() : "",
      body: $("#rule-body") ? $("#rule-body").value.trim() : "",
      scene: $("#rule-scene") ? $("#rule-scene").value : "*",
    };
    if (mode === "at") out.at = $("#rule-at") ? $("#rule-at").value : "15:00";
    else out.everyMin = Number($("#rule-every") ? $("#rule-every").value : 60);
    return out;
  }

  document.addEventListener("click", (e) => {
    const btn = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("[data-rule]"));
    if (!btn) return;
    e.preventDefault();
    if (btn.dataset.rule === "remove") return void act("remove", { id: btn.dataset.id });
    if (btn.dataset.rule === "add") {
      const payload = currentForm();
      if (!payload.title) { say("先写「提醒什么」"); return; }
      act("add", payload).then(() => { if (data && data.rules && data.rules.length) say("已加上"); });
    }
  });

  // 表单模式切换时只切控件的可编辑性，不重绘（否则正在输入的标题会被清掉）。
  document.addEventListener("change", (e) => {
    if (e.target && /** @type {HTMLElement} */ (e.target).id === "rule-mode") {
      const at = /** @type {HTMLInputElement} */ (e.target).value === "at";
      const a = $("#rule-at"), ev = $("#rule-every");
      if (a) a.disabled = !at;
      if (ev) ev.disabled = at;
    }
  });

  window.PanelRules = { render: paint, refresh: load };
})();
