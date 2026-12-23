// panel-activity.js — 设置 › 高级 › 运行与授权：工具清单、生效授权、最近运行、工作日志。
// 只经 petAPI.botApproval / botRuns / companionMemory(worklog*) 读；不另开新一级导航。
(function () {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ERR = {
    "E_FEATURE_OFF": "AI 伙伴已停用",
    "E_APPROVAL_NOT_FOUND": "这条审批已经不在了",
    "E_NOT_FOUND": "这条授权规则已经不在了",
    "E_RUNS_NOT_READY": "运行记录还没就绪",
    "E_CANCEL": "已取消",
    "E_FOLDER_EXISTS": "这个文件夹已经在列表里了",
    "E_FOLDER_NOT_DIR": "只能添加文件夹",
    "E_FOLDER_LIMIT": "最多添加 10 个文件夹",
    "E_FOLDER_BAD": "这个文件夹不可用",
  };
  let root = null, data = null, loading = false, lastLoad = 0, sig = "";

  function say(text) { const el = document.querySelector("#msg"); if (el) el.textContent = text || ""; }
  function dateText(ms) {
    if (!ms) return "";
    try { return new Date(ms).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }); }
    catch { return ""; }
  }
  function dur(ms) {
    const n = Math.max(0, Number(ms) || 0);
    if (n < 1000) return `${n}ms`;
    if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
    return `${Math.floor(n / 60000)}m${Math.round((n % 60000) / 1000)}s`;
  }
  function statusText(s) {
    return ({ done: "完成", failed: "失败", cancelled: "已取消", timeout: "超时" }[s] || s || "未知");
  }
  function originText(k) {
    if (k === "chat") return "对话";
    if (String(k || "").startsWith("routine:")) return "例程";
    if (String(k || "").startsWith("skill:")) return "技能";
    return k || "对话";
  }
  function ruleRow(r) {
    const scope = r.match ? `仅 ${r.match.label || r.match.value}` : "整个工具";
    const exp = r.expiresAt ? `到期 ${dateText(r.expiresAt)}` : "本会话有效";
    const use = r.maxUses > 0 ? `已用 ${r.usedCount || 0}/${r.maxUses}` : "不限次数";
    return `<div class="row" data-activity-rule="${esc(r.id)}"><div style="flex:1;min-width:0">
      <div class="lab">${esc(r.label || r.tool)}</div>
      <div class="desc">${esc(originText(r.originKey))} · ${esc(scope)} · ${esc(exp)} · ${esc(use)}</div>
    </div><button class="btn ghost" data-activity-action="revoke" data-id="${esc(r.id)}">撤销</button></div>`;
  }
  function usageText(u) {
    if (!u) return "";
    const bits = [];
    const inp = Number(u.inputTokens) || 0;
    const out = Number(u.outputTokens) || 0;
    const total = Number(u.totalTokens) || (inp + out);
    if (total) bits.push(`${total >= 1000 ? (total / 1000).toFixed(1) + "k" : total} tokens`);
    if (u.costUsd != null) bits.push(`${u.costEstimated ? "估算 " : ""}$${Number(u.costUsd).toFixed(4)}`);
    return bits.join(" · ");
  }
  function contextHtml(c) {
    if (!c) return "";
    const parts = [];
    const secs = (c.sections || []).map((s) => `${s.key}(${s.chars}字)`).join("、");
    if (secs) parts.push("sections：" + secs);
    const mem = c.memory || {};
    const mb = [];
    if (mem.digest) mb.push("摘要");
    if ((mem.facts || []).length) mb.push("事实 " + mem.facts.join(", "));
    if ((mem.agreements || []).length) mb.push("约定 " + mem.agreements.join(", "));
    if ((mem.topics || []).length) mb.push("话题 " + mem.topics.join("、"));
    if (mb.length) parts.push("记忆：" + mb.join(" / "));
    const files = (c.files || []).map((f) => `${f.kind === "image" ? "图片" : f.kind === "folder" ? "文件夹" : "小桌子"} ${f.name || ""}${f.path && f.path !== f.name ? ":" + f.path : ""}`).join("、");
    if (files) parts.push("文件：" + files);
    if (!parts.length) return "";
    return `<details class="fold"><summary>这一轮带了什么</summary><div class="desc">${esc(parts.join("；"))}</div></details>`;
  }
  function runRow(r) {
    const source = r.label || originText(r.source) || r.source;
    const bits = [`${r.toolCalls || 0} 次工具`];
    if (r.approvalWaitMs) bits.push(`等确认 ${dur(r.approvalWaitMs)}`);
    if (r.queuedMs && r.queuedMs > 500) bits.push(`排队 ${dur(r.queuedMs)}`);
    if (r.steered) bits.push(`插话 ${r.steered} 次`);
    if (Array.isArray(r.plugins) && r.plugins.length) bits.push(`插件：${r.plugins.map((p) => p.name || p.id).join("、")}`);
    const u = usageText(r.usage);
    if (u) bits.push(u);
    if (r.provider || r.model) bits.push([r.provider, r.model].filter(Boolean).join(" / "));
    return `<div class="row"><div style="flex:1;min-width:0">
      <div class="lab">${esc(source)} <span class="desc">${esc(statusText(r.status))}</span></div>
      <div class="desc">${dateText(r.startedAt)} · ${esc(dur(r.durationMs))} · ${esc(bits.join(" · "))}${r.code ? " · " + esc(r.code) : ""}</div>
      ${contextHtml(r.context)}
    </div></div>`;
  }
  function logRow(e) {
    const ok = e.ok === false ? "未成" : "";
    return `<div class="row"><div style="flex:1;min-width:0">
      <div class="lab">${esc(e.label || e.tool)}</div>
      <div class="desc">${dateText(e.at)} · ${esc(e.decision || "")}${ok ? " · " + ok : ""}${e.risk ? " · " + esc(e.risk) : ""}${e.pluginName || e.pluginId ? ` · 插件「${esc(e.pluginName || e.pluginId)}」` : ""}</div>
    </div></div>`;
  }
  function toolRow(t) {
    const q = `${t.name} ${t.label} ${t.description}`.toLowerCase();
    return `<div class="row" data-tool-row="${esc(q)}"><div style="flex:1;min-width:0">
      <div class="lab">${esc(t.label)} <span class="desc">${esc(t.name)}${t.pluginName ? ` · 插件「${esc(t.pluginName)}」` : ""}</span></div>
      <div class="desc">${esc(t.description)}</div>
    </div><span class="desc">${t.policy === "allow" ? "自动允许" : "询问"} · ${esc(t.risk)}</span></div>`;
  }

  // ---------- W3 插件贡献（只读统一索引；停用走既有 pluginSetEnabled） ----------
  const CONTRIB_SOURCE = { builtin: "内置", installed: "已安装", manual: "开发", inbox: "收件箱" };
  function contribSummaryText(c) {
    const s = (c && c.summary) || {};
    const n = (v) => Number(v) || 0;
    const parts = [
      `来源 ${n(s.sources)}（启用 ${n(s.enabledSources)}）`,
      `面板 ${n(s.panels)}`, `设置 ${n(s.settings)}`,
      `命令 ${n(s.commands)}（已注册 ${n(s.commandHandlers)}）`,
      `Bot 工具 ${n(s.botTools)}`, `托盘 ${n(s.trayItems)}`, `事件 ${n(s.eventSubscriptions)}`,
      `任务 ${n(s.tasks)}（未完成 ${n(s.openTasks)}）`,
      `宿主订阅 ${n(s.hostSubscriptions)}（回调 ${n(s.hostSubscribers)}）`,
    ];
    return parts.join(" · ");
  }
  function contribToggleable(s) {
    if (s && s.toggleable === false) return false;
    const map = (data && data.pluginToggle) || {};
    if (map[s.pluginId] === false) return false;
    return true;
  }
  function contribSourceRow(s) {
    const c = s.counts || {};
    const bits = [
      `面板 ${c.panels || 0}`, `设置 ${c.settings || 0}`,
      `命令 ${c.commands || 0}（已注册 ${c.commandHandlers || 0}）`,
      `Bot 工具 ${c.botTools || 0}`, `托盘 ${c.trayItems || 0}`, `事件 ${c.eventSubscriptions || 0}`,
      `任务 ${c.tasks || 0}（未完成 ${c.openTasks || 0}）`,
    ];
    if (c.timers) bits.push(`定时器 ${c.timers}`);
    if (c.storageKeys) bits.push(`存储键 ${c.storageKeys}`);
    const err = s.lastError ? `<div class="desc">最近错误：${esc(String(s.lastError).slice(0, 120))}</div>` : "";
    const canDisable = s.enabled === true && contribToggleable(s);
    return `<div class="row" data-contrib-source="${esc(s.pluginId)}"><div style="flex:1;min-width:0">
      <div class="lab">${esc(s.pluginName || s.pluginId)} <span class="desc">${esc(s.pluginId)} · ${esc(CONTRIB_SOURCE[s.source] || s.source || "已安装")} · ${s.enabled ? "已启用" : "已停用"}</span></div>
      <div class="desc">${esc(bits.join(" · "))}</div>${err}
    </div>${canDisable ? `<button class="btn ghost" data-activity-action="disable-plugin" data-id="${esc(s.pluginId)}">停用</button>` : ""}</div>`;
  }
  function contribItemRow(it) {
    const kind = String((it && it.kind) || "");
    const pname = String((it && (it.pluginName || it.pluginId)) || "");
    const pid = String((it && it.pluginId) || "");
    const label = String((it && it.label) || "");
    const state = String((it && it.state) || "");
    return `<div class="row" data-contrib-item="${esc(kind)}"><div style="flex:1;min-width:0">
      <div class="lab">${esc(kind)} · ${esc(pname)}${pid && pid !== pname ? `（${esc(pid)}）` : ""} · ${esc(label)} · <span class="desc">${esc(state)}</span></div>
    </div></div>`;
  }
  function contribHtml() {
    const ci = data && data.contributions;
    let html = `<div class="setgroup" data-contrib-index><div class="ghead">插件贡献<span class="ghint">开发者 · 只读索引</span></div>`;
    if (!ci || !ci.summary) return html + `<div class="note">插件系统未就绪</div></div>`;
    const sources = Array.isArray(ci.bySource) ? ci.bySource : [];
    const items = Array.isArray(ci.items) ? ci.items : [];
    const hosts = Array.isArray(ci.hostSubscriptions) ? ci.hostSubscriptions : [];
    html += `<div class="desc" data-contrib-summary>${esc(contribSummaryText(ci))}</div>`;
    if (hosts.length) html += `<div class="desc">宿主订阅：${esc(hosts.map((h) => `${h.topic}（${h.count}）`).join("、"))}</div>`;
    html += `<div class="rows">`;
    if (!sources.length) html += `<div class="note">没有匹配的插件来源。</div>`;
    html += sources.map(contribSourceRow).join("") + `</div>`;
    html += `<details class="fold" data-contrib-items><summary>贡献条目（${items.length}${items.length > 40 ? "，仅显示前 40 条" : ""}）</summary><div class="rows">`;
    if (!items.length) html += `<div class="note">没有匹配的贡献条目。</div>`;
    html += items.slice(0, 40).map(contribItemRow).join("") + `</div></details>`;
    return html + `</div>`;
  }

  function paint() {
    if (!root || !data) return;
    const pending = data.pending || [];
    const rules = data.rules || [];
    const runs = data.runs || [];
    const worklog = data.worklog || [];
    const tools = data.tools || [];
    const folders = data.folders || [];
    let html = `<div class="setgroup"><div class="ghead">运行与授权<span class="ghint">本机 · 可撤销</span></div>
      <div class="desc">默认：低风险自动允许；中风险会先询问；高风险每次确认。本会话允许只在同一来源（对话 / 例程 / 技能）内有效。</div>
      <div class="btnrow"><button class="btn" data-activity-action="refresh">刷新</button></div>
      ${pending.length ? `<div class="note">有 ${pending.length} 个操作在等你确认，请到「陪伴」聊天页处理。</div>` : ""}</div>`;

    html += contribHtml();

    html += `<div class="setgroup"><div class="ghead">生效中的授权</div><div class="rows">`;
    if (!rules.length) html += `<div class="note">没有生效中的授权规则。撤销后同一来源内会重新询问。</div>`;
    html += rules.map(ruleRow).join("") + `</div></div>`;

    html += `<div class="setgroup"><div class="ghead">可读文件夹<span class="ghint">只读 · 由你点名</span></div>
      <div class="desc">只有这里添加的文件夹模型才可读取；每次读取仍会先征求同意，「本会话允许」只对该文件夹生效。文件夹之外的路径一律拒绝，不会导入或修改你的文件。</div>
      <div class="rows">`;
    if (!folders.length) html += `<div class="note">还没有添加可读文件夹。</div>`;
    html += folders.map((f) => `<div class="row" data-folder-id="${esc(f.id)}"><div style="flex:1;min-width:0">
      <div class="lab">${esc(f.name || f.path)}</div><div class="desc">${esc(f.path || "")}</div></div>
      <button class="btn ghost" data-activity-action="remove-folder" data-id="${esc(f.id)}">移除</button></div>`).join("");
    html += `</div><div class="btnrow"><button class="btn" data-activity-action="add-folder">添加文件夹…</button></div></div>`;

    html += `<div class="setgroup"><div class="ghead">最近运行<span class="ghint">只存元数据，不存原文</span></div><div class="rows">`;
    if (!runs.length) html += `<div class="note">还没有运行回执。聊天 / 例程 / 技能各跑一次后会出现。</div>`;
    html += runs.map(runRow).join("") + `</div>`;
    if (runs.length) html += `<div class="btnrow"><button class="btn quiet" data-activity-action="clear-runs">清空运行回执</button></div>`;
    html += `</div>`;

    html += `<div class="setgroup"><div class="ghead">它做过什么<span class="ghint">审计独立于记忆开关</span></div><div class="rows">`;
    if (!worklog.length) html += `<div class="note">还没有工作日志。</div>`;
    html += worklog.slice(0, 15).map(logRow).join("") + `</div>`;
    if (worklog.length) html += `<div class="btnrow"><button class="btn quiet" data-activity-action="clear-worklog">清空工作日志</button></div>`;
    html += `</div>`;

    html += `<details class="fold"><summary>已注册的工具（${tools.length}）</summary>
      <div class="desc">当前可用数取决于记忆 / 模型能力；这里只是清单，不是新的权限入口。</div>
      <div class="field"><input id="act-tool-search" placeholder="搜索工具…" aria-label="搜索工具" style="flex:1"></div>
      <div class="rows" id="act-tool-rows">${tools.map(toolRow).join("")}</div></details>`;
    if (html !== sig) { sig = html; root.innerHTML = html; }
  }

  async function load(force = false) {
    if (!window.petAPI || loading) return;
    if (!force && data && Date.now() - lastLoad < 4000) { paint(); return; }
    loading = true; lastLoad = Date.now();
    const api = window.petAPI;
    const one = async (fn) => { try { return await fn(); } catch { return null; } };
    const [ap, rn, wl, fd, ci, pl] = await Promise.all([
      api.botApproval ? one(() => api.botApproval("state", { withTools: true })) : Promise.resolve(null),
      api.botRuns ? one(() => api.botRuns("state")) : Promise.resolve(null),
      api.companionMemory ? one(() => api.companionMemory("worklogState")) : Promise.resolve(null),
      api.botFolders ? one(() => api.botFolders("state")) : Promise.resolve(null),
      api.pluginContributions ? one(() => api.pluginContributions()) : Promise.resolve(null),
      api.pluginList ? one(() => api.pluginList()) : Promise.resolve(null),
    ]);
    if (ap && ap.ok) data = { ...(data || {}), pending: ap.pending || [], rules: ap.rules || [], tools: ap.tools || [] };
    if (rn && rn.ok) data = { ...(data || {}), runs: rn.runs || [] };
    if (wl && wl.ok) data = { ...(data || {}), worklog: wl.worklog || [] };
    if (fd && fd.ok) data = { ...(data || {}), folders: fd.folders || [] };
    if (ci && ci.ok) {
      data = { ...(data || {}), contributions: {
        summary: ci.summary || null, bySource: ci.bySource || [], items: ci.items || [], hostSubscriptions: ci.hostSubscriptions || [],
      } };
    } else data = { ...(data || {}), contributions: null };
    if (pl && pl.ok && Array.isArray(pl.plugins)) {
      data = { ...(data || {}), pluginToggle: Object.fromEntries(pl.plugins
        .filter((p) => p && typeof p.id === "string").map((p) => [p.id, p.toggleable !== false])) };
    }
    if (!data) data = { pending: [], rules: [], tools: [], runs: [], worklog: [], folders: [], contributions: null, pluginToggle: {} };
    loading = false; sig = "";
    paint();
  }

  async function act(action, payload) {
    const api = window.petAPI;
    if (!api) return;
    try {
      if (action === "revoke") {
        const r = await api.botApproval("revoke", payload);
        if (!r || !r.ok) { say((r && ERR[r.error]) || "撤销失败"); return; }
        say("已撤销");
      } else if (action === "clear-runs") {
        if (!window.confirm("清空运行回执？不会清聊天、工作日志或例程。")) return;
        const r = await api.botRuns("clear");
        if (!r || !r.ok) { say((r && ERR[r.error]) || "清空失败"); return; }
        say("运行回执已清空");
      } else if (action === "clear-worklog") {
        if (!window.confirm("清空工作日志？")) return;
        const r = await api.companionMemory("worklogClear");
        if (!r || !r.ok) { say((r && ERR[r.error]) || "清空失败"); return; }
        say("工作日志已清空");
      } else if (action === "add-folder") {
        const r = await api.botFolders("add", {});
        if (!r || !r.ok) { say((r && ERR[r.error]) || (r && r.error === "E_CANCEL" ? "已取消" : "添加失败")); return; }
        say("已添加可读文件夹：" + ((r.folder && r.folder.name) || ""));
      } else if (action === "remove-folder") {
        const r = await api.botFolders("remove", { id: payload.id });
        if (!r || !r.ok) { say((r && ERR[r.error]) || "移除失败"); return; }
        say("已移除文件夹授权");
      } else if (action === "disable-plugin") {
        const id = payload && payload.id;
        if (!id) return;
        const src = ((data && data.contributions && data.contributions.bySource) || []).find((s) => s && s.pluginId === id);
        const name = (src && src.pluginName) || id;
        if (!window.confirm(`停用插件「${name}」？停用后托盘、事件与命令立即失效，声明项标为停用，任务保留。`)) return;
        const r = await api.pluginSetEnabled(id, false);
        if (!r || !r.ok) { say((r && (ERR[r.error] || r.error)) || "停用失败"); return; }
        say(`已停用插件「${name}」`);
      }
      sig = "";
      await load(true);
    } catch (e) { say("操作失败：" + ((e && e.message) || "未知错误")); }
  }

  function render(el) {
    root = el;
    if (!data || Date.now() - lastLoad > 4000) void load();
    else paint();
  }

  document.addEventListener("click", (e) => {
    const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("[data-activity-action]"));
    if (!b || !root || !root.contains(b)) return;
    e.preventDefault();
    const action = b.dataset.activityAction;
    if (action === "refresh") return void load(true);
    if (action === "revoke") return void act("revoke", { id: b.dataset.id });
    if (action === "remove-folder") return void act("remove-folder", { id: b.dataset.id });
    if (action === "disable-plugin") return void act("disable-plugin", { id: b.dataset.id });
    if (action === "add-folder" || action === "clear-runs" || action === "clear-worklog") return void act(action);
  });
  document.addEventListener("input", (e) => {
    if (!root || !e.target || /** @type {HTMLElement} */ (e.target).id !== "act-tool-search") return;
    const q = String(/** @type {HTMLInputElement} */ (e.target).value || "").trim().toLowerCase();
    for (const row of root.querySelectorAll("[data-tool-row]")) {
      row.hidden = !!q && !row.dataset.toolRow.includes(q);
    }
  });

  window.PanelActivity = { render };
})();
