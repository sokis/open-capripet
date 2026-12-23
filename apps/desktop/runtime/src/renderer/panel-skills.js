// panel-skills.js — 设置 › 高级 › 技能模板：说明 + 允许工具集（纯数据，不执行代码）。
// 走 petAPI.botSkills；使用会经 routines.runAdHoc 作为独立后台任务执行。
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ERR = {
    "E_SKILL_NAME": "先给技能起个名字",
    "E_SKILL_INSTRUCTIONS": "写下这个技能要怎么用",
    "E_DUPLICATE": "已经有同名技能了",
    "E_LIMIT": "技能数量到上限了",
    "E_NOT_FOUND": "这条技能已经不在了",
  };
  let root = null, data = null, loading = false, lastLoad = 0, sig = "";

  function say(text) { const el = $("#msg"); if (el) el.textContent = text || ""; }

  function skillRow(s) {
    const tools = s.tools && s.tools.length ? s.tools.join(" · ") : "不允许工具";
    return `<div class="row" data-skill-id="${esc(s.id)}"><div style="flex:1;min-width:0">
      <div class="lab">${esc(s.name)}</div>
      <div class="desc">${esc(s.instructions).slice(0, 140)}</div>
      <div class="desc">允许：${esc(tools)}</div></div>
      <button class="btn primary" data-skill-action="use" data-id="${esc(s.id)}">用一次</button>
      <button class="btn ghost" data-skill-action="remove" data-id="${esc(s.id)}">删除</button></div>`;
  }

  function paint() {
    if (!root) return;
    if (!data) { if (!loading) void load(); return; }
    const skills = data.skills || [];
    let html = `<div class="setgroup"><div class="ghead">技能模板<span class="ghint">本机 · 纯数据</span></div>
      <div class="desc">把重复任务固化成「说明 + 允许的工具集」。点「用一次」会作为一次独立后台任务执行，结果回到聊天，不写进主对话上下文。技能不执行代码、不共享。</div>
      <div class="rows">`;
    if (!skills.length) html += `<div class="note">还没有技能模板。可以让 AI 提议保存，或在下面新建一条。</div>`;
    html += skills.map(skillRow).join("") + `</div></div>`;
    html += `<div class="setgroup"><div class="ghead">新技能<span class="ghint">最多 ${data.limits ? data.limits.skills : 20} 条</span></div>
      <div class="rows">
        <div class="row"><input id="sk-name" maxlength="40" placeholder="名字，例如：整理收件箱" aria-label="技能名字" style="flex:1"></div>
        <div class="row"><input id="sk-instructions" maxlength="1200" placeholder="用一次时要做什么" aria-label="技能说明" style="flex:1"></div>
        <div class="row"><input id="sk-tools" placeholder="允许的工具，逗号分隔；留空=不允许工具" aria-label="允许的工具" style="flex:1"></div>
        <div class="row"><button class="btn primary" data-skill-action="add">保存技能</button>
        <span class="desc">不会授权新工具：只缩小这次任务可用的工具范围。</span></div>
        <div class="desc">可用工具名：${esc((data.toolHints || []).join("、"))}</div>
      </div></div>`;
    if (html !== sig) { sig = html; root.innerHTML = html; }
  }

  async function load() {
    if (!window.petAPI || !window.petAPI.botSkills || loading) return;
    loading = true; lastLoad = Date.now();
    try {
      const r = await window.petAPI.botSkills("state");
      if (r && r.ok) data = r;
    } catch { /* 下次再拉 */ }
    loading = false;
    paint();
  }

  async function act(action, payload) {
    if (!window.petAPI || !window.petAPI.botSkills) return;
    try {
      const r = await window.petAPI.botSkills(action, payload);
      if (r && r.ok) {
        data = r; sig = "";
        if (action === "use") say("已开始，结果会回到聊天");
        else say("");
      } else if (r && r.error) say(ERR[r.error] || ("操作失败：" + r.error));
      paint();
    } catch (e) { say("操作失败：" + ((e && e.message) || "未知错误")); }
  }

  function render(el) {
    root = el;
    if (!data || Date.now() - lastLoad > 4000) void load();
    else paint();
  }

  document.addEventListener("click", (e) => {
    const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("[data-skill-action]"));
    if (!b || !root) return;
    e.preventDefault();
    const action = b.dataset.skillAction;
    if (action === "use") return void act("use", { id: b.dataset.id });
    if (action === "remove") return void act("remove", { id: b.dataset.id });
    if (action === "add") {
      const name = ($("#sk-name") || {}).value || "";
      const instructions = ($("#sk-instructions") || {}).value || "";
      const tools = ($("#sk-tools") || {}).value || "";
      if (!name.trim() || !instructions.trim()) { say("先填写技能名字和说明"); return; }
      return void act("add", { name, instructions, tools }).then(() => paint());
    }
  });

  window.PanelSkills = { render };
})();
