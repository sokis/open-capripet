// panel-data.js — F5「数据与恢复」：备份导出 / 导入（需重启）/ 按域清理。
// 只经 petAPI.botData；真正的文件选择、校验、写入都在主进程。
(function () {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const CLEAR_ROWS = [
    ["jobs", "已结束的任务记录", "含任务说明与结果原文；活动中的任务保留"],
    ["runs", "运行回执", "每次运行的用量 / 状态 / 上下文清单"],
    ["worklog", "工作日志", "脱敏后的动作记录"],
    ["automation", "事件去重账本", "清空后同一事件可以重新触发"],
    ["memory", "记忆与约定", "事实、约定、近期话题与提议"],
    ["notes", "随手记", "无时间的一句话记录"],
    ["skills", "技能模板", "不影响正在运行的任务"],
    ["toolPolicy", "本会话授权规则", "撤销全部「本会话允许」"],
    ["folders", "已授权文件夹", "移除全部可读文件夹授权"],
  ];
  let root = null, data = null, loading = false, lastLoad = 0, sig = "", msg = "";

  function paint() {
    if (!root) return;
    const domains = (data && data.domains) || [];
    const byId = Object.fromEntries(domains.map((d) => [d.id, d]));
    const exported = domains.filter((d) => d.exportable).map((d) => d.label || d.id);
    let html = `<div class="setgroup"><div class="ghead">备份与导入<span class="ghint">本机 · 不含密钥与聊天原文</span></div>
      <div class="desc">备份会导出：${esc(exported.join("、") || "记忆、例程、技能、提醒日程等")}。不会导出 API Key、聊天/会话原文、任务提示与结果原文、截图。</div>
      <div class="desc">导入会先校验格式与校验和，再自动备份当前文件后写入；导入完成需重启小羯后生效。</div>
      <div class="field" style="margin-top:8px">
        <button class="btn primary" data-data-action="export">导出备份…</button>
        <button class="btn" data-data-action="import">导入备份…</button>
        <button class="btn quiet" data-data-action="refresh">刷新</button>
      </div>
      ${msg ? `<div class="note" data-data-msg>${esc(msg)}</div>` : ""}</div>`;
    html += `<div class="setgroup"><div class="ghead">按域清理<span class="ghint">先确认再清，不静默删除</span></div><div class="rows">`;
    for (const [id, label, hint] of CLEAR_ROWS) {
      const d = byId[id];
      const count = d && typeof d.count === "number" ? ` · ${d.count} 条` : "";
      html += `<div class="row" data-data-domain="${esc(id)}"><div style="flex:1;min-width:0">
        <div class="lab">${esc(label)}<span class="desc">${esc(count)}</span></div>
        <div class="desc">${esc(hint)}</div></div>
        <button class="btn ghost" data-data-action="clear" data-domain="${esc(id)}">清空</button></div>`;
    }
    html += `</div></div>`;
    if (html !== sig) { sig = html; root.innerHTML = html; }
  }

  async function load(force = false) {
    if (!window.petAPI || !window.petAPI.botData || loading) return;
    if (!force && data && Date.now() - lastLoad < 3000) { paint(); return; }
    loading = true; lastLoad = Date.now();
    try {
      const r = await window.petAPI.botData("state");
      if (r && r.ok) data = r;
    } catch { /* 下次再拉 */ }
    loading = false; sig = ""; paint();
  }

  async function act(action, payload) {
    if (!window.petAPI || !window.petAPI.botData) return;
    try {
      if (action === "export") {
        msg = "选择保存位置…";
        const r = await window.petAPI.botData("export", {});
        if (!r || !r.ok) { msg = r && r.error === "E_CANCEL" ? "已取消导出" : "导出失败：" + ((r && r.error) || "未知错误"); sig = ""; paint(); return; }
        msg = `已导出 ${r.domains ? r.domains.length : 0} 项到 ${r.file || "备份文件"}`;
      } else if (action === "import") {
        if (!window.confirm("导入会用备份内容覆盖对应数据（当前文件会先自动备份）。继续？")) return;
        msg = "选择备份文件…";
        const r = await window.petAPI.botData("import", {});
        if (!r || !r.ok) { msg = r && r.error === "E_CANCEL" ? "已取消导入" : "导入失败：" + ((r && r.error) || "未知错误"); sig = ""; paint(); return; }
        msg = `已导入 ${r.imported ? r.imported.length : 0} 项${r.backupDir ? "（旧数据已备份）" : ""}；请重启小羯后生效。`;
      } else if (action === "clear") {
        const row = CLEAR_ROWS.find((x) => x[0] === payload.domain);
        if (!window.confirm(`清空「${row ? row[1] : payload.domain}」？此操作不可撤销（备份可帮你恢复部分数据）。`)) return;
        const r = await window.petAPI.botData("clear", { domain: payload.domain });
        if (!r || !r.ok) { msg = "清空失败：" + ((r && r.error) || "未知错误"); sig = ""; paint(); return; }
        msg = `已清空：${row ? row[1] : payload.domain}`;
      }
      await load(true);
    } catch (e) { msg = "操作失败：" + ((e && e.message) || "未知错误"); sig = ""; paint(); }
  }

  function render(el) {
    root = el;
    if (!data || Date.now() - lastLoad > 3000) void load();
    else paint();
  }

  document.addEventListener("click", (e) => {
    const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("[data-data-action]"));
    if (!b || !root || !root.contains(b)) return;
    e.preventDefault();
    const action = b.dataset.dataAction;
    if (action === "refresh") return void load(true);
    void act(action, { domain: b.dataset.domain });
  });

  window.PanelData = { render };
})();
