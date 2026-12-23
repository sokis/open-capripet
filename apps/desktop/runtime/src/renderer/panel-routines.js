// panel-routines.js — 设置 › 高级 › AI 例程：定时或事件触发让 Bot 跑一次任务。
// 数据只在宿主 agent/routines.json + agent/jobs.json；这里只经 petAPI.botRoutines 读写。
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ERR = {
    "bad-trigger": "触发条件不对：检查时间、间隔、场景或天气；冷却 0–86400 秒",
    "E_ROUTINE_NAME": "先给例程起个名字",
    "E_ROUTINE_PROMPT": "写下到点要它做什么",
    "E_DUPLICATE": "已经有同名例程了",
    "E_LIMIT": "例程数量到上限了",
    "E_ROUTINE_NOT_FOUND": "例程已经不在了",
    "E_JOB_ACTIVE": "这个例程已有任务在排队 / 运行，等它结束再重试",
    "E_ARTIFACT": "这个文件不是该任务的产物",
    "E_FEATURE_OFF": "AI 伙伴已停用",
  };
  const ERR_TEXT = {
    E_AI_TIMEOUT: "超时了：这轮预算用完；可以调大预算再试",
    E_AI_ABORTED: "已取消",
    E_RESTARTED: "应用重启时被中断",
    E_AI_DOWN: "模型服务不可用",
    E_AI_CONSENT: "云端模型尚未同意出网",
    E_AI_NO_KEY: "缺少 API Key",
    E_AI_NO_MODEL: "没有可用模型",
    E_AI_UNSUPPORTED: "当前模型不支持这个能力",
    E_AI_LARGE: "模型回复太大",
    E_FEATURE_OFF: "AI 伙伴已停用",
    E_ROUTINE_REMOVED: "例程已删除",
    E_AI_NO_AGENT: "模型运行时不可用",
  };
  const SCENES = [["home", "居家"], ["work", "办公"], ["out", "外出"], ["leisure", "娱乐"], ["social", "交流"], ["rest", "休息"]];
  const WEATHERS = [["clear", "晴"], ["rain", "雨"], ["snow", "雪"], ["storm", "雷暴"], ["wind", "风"]];
  let root = null, data = null, loading = false, lastLoad = 0, sig = "", editingId = "";

  function say(text) { const el = $("#msg"); if (el) el.textContent = text || ""; }
  function dateText(ms) {
    try { return new Date(ms).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }); }
    catch { return ""; }
  }
  function statusText(s) {
    return ({ queued: "排队中", running: "运行中", waiting_approval: "等你确认", done: "完成", failed: "失败", cancelled: "已取消", expired: "已过期" }[s] || s || "未知");
  }
  function errorText(code) { return ERR_TEXT[code] || code || "没有说明"; }
  function lastText(r) {
    if (!r.lastStatus) return "还没运行过";
    return `上次：${statusText(r.lastStatus)}${r.lastRunAt ? " · " + dateText(r.lastRunAt) : ""}`;
  }
  function toolsText(r) {
    if (r.allowedTools == null) return "";
    if (!Array.isArray(r.allowedTools) || r.allowedTools.length === 0) return " · 不允许任何工具";
    return " · 工具白名单：" + r.allowedTools.join(", ");
  }
  function usageText(j) {
    const u = j && j.usage;
    if (!u) return "";
    const total = Number(u.totalTokens) || 0;
    const bits = [total ? `${total >= 1000 ? (total / 1000).toFixed(1) + "k" : total} tokens` : ""];
    if (u.costUsd != null) bits.push(`${u.costEstimated ? "估算 " : ""}$${Number(u.costUsd).toFixed(4)}`);
    return bits.filter(Boolean).join(" · ");
  }
  function triggerOptions(selected) {
    return [["daily", "每天定时"], ["interval", "每隔几分钟"], ["manual", "只手动运行"],
      ["mail", "收到新邮件时"], ["webhook", "收到 webhook / 文件投递时"], ["task_due", "任务到期时"],
      ["scene", "进入某场景时"], ["weather", "天气变为…时"]]
      .map(([v, l]) => `<option value="${v}" ${v === selected ? "selected" : ""}>${l}</option>`).join("");
  }

  function routineRow(r) {
    return `<div class="row" data-routine-id="${esc(r.id)}"><div style="flex:1;min-width:0">
      <div class="lab">${esc(r.name)}</div>
      <div class="desc">${esc(r.triggerLabel)} · ${r.enabled ? "已启用" : "未启用"} · ${esc(lastText(r))}${esc(toolsText(r))}</div>
      <div class="desc">${esc(r.prompt).slice(0, 120)}</div></div>
      <button class="sw ${r.enabled ? "on" : ""}" role="switch" aria-checked="${!!r.enabled}" data-routine-action="toggle" data-id="${esc(r.id)}" aria-label="启停例程 ${esc(r.name)}"></button>
      <button class="btn ghost" data-routine-action="run" data-id="${esc(r.id)}">立即运行</button>
      <button class="btn ghost" data-routine-action="edit" data-id="${esc(r.id)}">编辑</button>
      <button class="btn ghost" data-routine-action="duplicate" data-id="${esc(r.id)}">复制</button>
      <button class="btn ghost" data-routine-action="remove" data-id="${esc(r.id)}">删除</button></div>`;
  }

  function jobRow(j) {
    const active = j.status === "queued" || j.status === "running" || j.status === "waiting_approval";
    const artifacts = Array.isArray(j.artifacts) ? j.artifacts : [];
    let detail = "";
    if (j.status === "done" && j.text) detail = `<div class="desc">${esc(String(j.text).slice(0, 300))}</div>`;
    else if (j.error) detail = `<div class="desc">${esc(errorText(j.error))}</div>`;
    const art = artifacts.length ? `<div class="desc">产物：${artifacts.map((p) =>
      `<button class="btn quiet" data-routine-action="open-artifact" data-job="${esc(j.id)}" data-path="${esc(p)}">${esc(p)}</button>`).join(" ")}</div>` : "";
    const use = usageText(j);
    const useHtml = use ? `<div class="desc">这一轮用量：${esc(use)}</div>` : "";
    return `<div class="row" data-job-id="${esc(j.id)}"><div style="flex:1;min-width:0">
      <div class="lab">${esc(j.routineName || "例程")} <span class="desc">${esc(statusText(j.status))}</span></div>
      <div class="desc">${esc(j.triggerLabel || "")}${j.triggerLabel ? " · " : ""}${dateText(j.createdAt)}${j.triggerLabel && j.triggerLabel !== "手动运行" ? "" : ""}</div>
      ${j.eventLabel ? `<div class="desc">事件：${esc(j.eventLabel)}</div>` : ""}
      ${detail}${useHtml}${art}</div>
      ${active ? `<button class="btn ghost" data-routine-action="cancel" data-job="${esc(j.id)}">取消</button>` : ""}
      ${["failed", "cancelled", "expired"].includes(j.status) ? `<button class="btn ghost" data-routine-action="retry" data-job="${esc(j.id)}">重试</button>` : ""}
    </div>`;
  }

  function fillForm(r) {
    if (!r) return;
    const set = (id, value) => { const el = $(id); if (el) el.value = value; };
    set("#rt-name", r.name || "");
    set("#rt-prompt", r.prompt || "");
    set("#rt-trigger", r.trigger && r.trigger.kind || "daily");
    set("#rt-time", r.trigger && r.trigger.time || "");
    set("#rt-every", r.trigger && r.trigger.everyMin || "");
    set("#rt-scene", r.trigger && r.trigger.scene || "home");
    set("#rt-weather", r.trigger && r.trigger.weather || "rain");
    set("#rt-cooldown", r.trigger && r.trigger.cooldownSec != null ? r.trigger.cooldownSec : "");
    set("#rt-tools", Array.isArray(r.allowedTools) ? r.allowedTools.join(", ") : "");
    set("#rt-budget", Math.round((r.budgetMs || 120000) / 1000));
    set("#rt-calls", r.maxToolCalls || 8);
  }

  function paint() {
    if (!root) return;
    if (!data) { if (!loading) void load(); return; }
    const routines = data.routines || [];
    const jobs = (data.jobs || []).slice(0, 10);
    let html = `<div class="setgroup"><div class="ghead">AI 例程<span class="ghint">只在应用运行时生效</span></div>
      <div class="desc">例程和提醒不一样：提醒到点只提醒你；例程到点或遇到事件会让 AI 真去跑一次任务（可使用小桌子等工具，需要审批的仍会先问你）。结果会回到聊天，不写进主对话上下文。</div>`;
    html += `<div class="rows">`;
    if (!routines.length) html += `<div class="note">还没有例程。可以先用下面的模板，或自己写一条；新建后默认关闭，打开开关才会生效。</div>`;
    html += routines.map(routineRow).join("") + `</div>`;
    if ((data.templates || []).length) {
      html += `<div class="desc" style="margin-top:8px">模板：${data.templates.map((t) =>
        `<button class="btn quiet" data-routine-action="template" data-template="${esc(t.id)}" title="${esc(t.description)}">${esc(t.name)}</button>`).join(" ")}</div>`;
    }
    html += `</div>`;

    html += `<div class="setgroup"><div class="ghead">${editingId ? "编辑例程" : "新建例程"}<span class="ghint">最多 ${data.limits ? data.limits.routines : 20} 条</span></div>
      <div class="rows">
        <div class="row"><input id="rt-name" maxlength="40" placeholder="名字，例如：早间简报" aria-label="例程名字" style="flex:1"></div>
        <div class="row"><input id="rt-prompt" maxlength="1000" placeholder="要它做什么，例如：用两句话总结今天最重要的一件事" aria-label="例程任务说明" style="flex:1"></div>
        <div class="row"><select id="rt-trigger" aria-label="触发方式">${triggerOptions("daily")}</select>
          <input id="rt-time" maxlength="5" placeholder="08:30" aria-label="每天的时间" style="width:74px">
          <input id="rt-every" type="number" min="5" max="1440" placeholder="分钟" aria-label="间隔分钟" style="width:84px"></div>
        <div class="row"><select id="rt-scene" aria-label="进入哪个场景">${SCENES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
          <select id="rt-weather" aria-label="天气">${WEATHERS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
          <input id="rt-cooldown" type="number" min="0" max="86400" placeholder="事件冷却秒" aria-label="事件冷却秒" style="width:110px"></div>
        <div class="row"><input id="rt-tools" placeholder="允许工具，逗号分隔；留空=按默认权限" aria-label="允许工具" style="flex:1">
          <input id="rt-budget" type="number" min="1" max="3600" placeholder="预算秒" aria-label="本轮预算秒" style="width:86px">
          <input id="rt-calls" type="number" min="1" max="50" placeholder="最多工具" aria-label="最多工具次数" style="width:86px"></div>
        <div class="row"><button class="btn primary" data-routine-action="add">${editingId ? "保存修改" : "添加例程"}</button>
          ${editingId ? `<button class="btn quiet" data-routine-action="cancel-edit">取消编辑</button>` : ""}
        <span class="desc">新建后默认关闭；事件触发也遵守安静时段、每日上限、冷却和预算。</span></div>
      </div></div>`;

    html += `<div class="setgroup"><div class="ghead">最近运行<span class="ghint">单并发 · 有预算</span>
      <button class="btn quiet" data-routine-action="open-workspace">打开小桌子</button></div><div class="rows">`;
    if (!jobs.length) html += `<div class="note">还没有运行记录。</div>`;
    html += jobs.map(jobRow).join("") + `</div></div>`;
    if (html !== sig) {
      sig = html; root.innerHTML = html;
      if (editingId) fillForm(routines.find((r) => r.id === editingId));
    }
  }

  async function load() {
    if (!window.petAPI || !window.petAPI.botRoutines || loading) return;
    loading = true; lastLoad = Date.now();
    try {
      const r = await window.petAPI.botRoutines("state");
      if (r && r.ok) data = r;
    } catch { /* 下次渲染再拉 */ }
    loading = false;
    paint();
  }

  async function act(action, payload) {
    if (!window.petAPI || !window.petAPI.botRoutines) return null;
    try {
      const r = await window.petAPI.botRoutines(action, payload);
      if (r && r.ok) { data = r; sig = ""; if (action !== "run" && action !== "cancel" && action !== "retry") say(""); }
      else if (r && r.error) say(ERR[r.error] || ("操作失败：" + r.error));
      paint();
      return r;
    } catch (e) { say("操作失败：" + ((e && e.message) || "未知错误")); return null; }
  }

  function render(el) {
    root = el;
    if (!data || Date.now() - lastLoad > 4000) void load();
    else paint();
  }

  function readTrigger() {
    const kind = ($("#rt-trigger") || {}).value || "daily";
    const val = (id) => String(($(id) || {}).value || "").trim();
    const base = { kind };
    if (kind === "daily") return { ...base, time: val("#rt-time") };
    if (kind === "interval") return { ...base, everyMin: Number(val("#rt-every") || 0) };
    if (kind === "scene") return { ...base, scene: val("#rt-scene") || "home" };
    if (kind === "weather") return { ...base, weather: val("#rt-weather") || "rain" };
    if (kind !== "manual") {
      const cd = val("#rt-cooldown");
      if (cd !== "") base.cooldownSec = Number(cd);
    }
    return base;
  }

  document.addEventListener("click", (e) => {
    const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("[data-routine-action]"));
    if (!b || !root || !root.contains(b)) return;
    e.preventDefault();
    const action = b.dataset.routineAction;
    if (action === "template") return void act("template", { id: b.dataset.template });
    if (action === "add") {
      const name = (($("#rt-name") || {}).value || "").trim();
      const prompt = (($("#rt-prompt") || {}).value || "").trim();
      const toolsRaw = String((($("#rt-tools") || {}).value || "")).trim();
      const budgetSec = Number((($("#rt-budget") || {}).value || 0));
      const calls = Number((($("#rt-calls") || {}).value || 0));
      if (!name || !prompt) { say("先填写例程名字和任务说明"); return; }
      const patch = {
        name, prompt, trigger: readTrigger(),
        allowedTools: toolsRaw ? toolsRaw.split(/[\s,，]+/).filter(Boolean) : null,
        ...(budgetSec > 0 ? { budgetMs: Math.round(budgetSec * 1000) } : {}),
        ...(calls > 0 ? { maxToolCalls: calls } : {}),
      };
      const done = editingId
        ? act("update", { id: editingId, patch })
        : act("add", { ...patch, enabled: false });
      return void done.then((r) => { if (r && r.ok) editingId = ""; sig = ""; paint(); });
    }
    if (action === "cancel-edit") { editingId = ""; sig = ""; paint(); return; }
    if (action === "edit") {
      const r = (data.routines || []).find((x) => x.id === b.dataset.id);
      if (!r) return;
      editingId = r.id; sig = ""; paint();
      return;
    }
    if (action === "duplicate") {
      const r = (data.routines || []).find((x) => x.id === b.dataset.id);
      if (!r) return;
      const names = new Set((data.routines || []).map((x) => String(x.name || "").toLowerCase()));
      let name = (r.name + " 副本").slice(0, 40), n = 2;
      while (names.has(name.toLowerCase())) name = (r.name + " 副本" + (n++)).slice(0, 40);
      return void act("add", { name, prompt: r.prompt, trigger: r.trigger, allowedTools: r.allowedTools,
        budgetMs: r.budgetMs, maxToolCalls: r.maxToolCalls, maxRunsPerDay: r.maxRunsPerDay, enabled: false });
    }
    if (action === "toggle") {
      const r = (data.routines || []).find((x) => x.id === b.dataset.id);
      if (!r) return;
      return void act("toggle", { id: r.id, enabled: !r.enabled });
    }
    if (action === "run") return void act("run", { id: b.dataset.id });
    if (action === "remove") return void act("remove", { id: b.dataset.id });
    if (action === "cancel") return void act("cancel", { id: b.dataset.job });
    if (action === "retry") return void act("retry", { id: b.dataset.job });
    if (action === "open-artifact") return void act("openArtifact", { id: b.dataset.job, path: b.dataset.path });
    if (action === "open-workspace") {
      return void window.petAPI.botApproval("openWorkspace").catch(() => null);
    }
  });

  if (window.petAPI && window.petAPI.onBotRoutines) {
    window.petAPI.onBotRoutines(() => { if (root) void load(); });
  }
  window.PanelRoutines = { render };
})();
