// panel-memory.js — 面板「宠物 › 记忆」：记忆 / 约定 / 后续 / 它做过什么。
//
// 数据只有一份：宿主 <userData>/companion/memory.json 与 agent/worklog.jsonl；
// 这里只经 petAPI.companionMemory 读写，不在面板里另存副本。
// 隐私原则：每一条都看得见、删得掉、清得空；模型写记忆/约定只能先出提议，由用户确认。
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  let data = null;
  let logEntries = [];
  let view = "facts";
  let sig = "";
  let loading = false;
  let lastLoad = 0;
  let confirmClear = false;
  let confirmLog = false;
  let confirmTimer = 0;

  const SOURCE = {
    manual: "你手动添加",
    chat: "聊天里提到",
    user: "你说「记住」",
    proposal: "你确认的提议",
  };

  function dateOf(ms) {
    const d = new Date(Number(ms) || 0);
    if (Number.isNaN(d.getTime())) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function timeOf(ms) {
    const d = new Date(Number(ms) || 0);
    if (Number.isNaN(d.getTime())) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function dateTimeLocal(ms) {
    const d = new Date(Number(ms) || 0);
    if (Number.isNaN(d.getTime())) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fullTime(ms) {
    return `${dateOf(ms)} ${timeOf(ms)}`;
  }

  async function load() {
    const api = window.petAPI;
    if (!api || !api.companionMemory || loading) return;
    loading = true;
    lastLoad = Date.now();
    try {
      const r = await api.companionMemory("state");
      if (r && r.ok) {
        data = r.state || data;
        logEntries = Array.isArray(r.worklog) ? r.worklog : logEntries;
      }
    } catch { /* 面板先于助理就绪时下次再拉 */ }
    loading = false;
    paint();
  }

  async function act(action, payload) {
    const api = window.petAPI;
    if (!api || !api.companionMemory) return;
    const r = await api.companionMemory(action, payload);
    if (r && r.state) data = r.state;
    if (r && Array.isArray(r.worklog)) logEntries = r.worklog;
    sig = "";
    if (r && r.ok) window.dispatchEvent(new CustomEvent("companion-memory-changed"));
    if (r && r.ok === false) {
      const err = r.error || "E_FAILED";
      if (err === "E_DUPLICATE") say("这条已经有了");
      else if (err === "E_LIMIT") say("已经到上限了，先删掉几条再加");
      else if (err === "E_FEATURE_OFF") say("记忆能力已关闭");
      else if (err === "E_THREAD_TIME") say("时间无效或超出范围（最早 5 分钟前、最晚一年内）");
      else if (err === "E_THREAD_LIMIT") say("后续事项已满 20 条，先删掉几条");
      else if (err === "E_THREAD_NOT_FOUND") say("没找到这条后续事项");
      else say("操作失败：" + err);
    }
    paint();
  }

  function say(text) {
    const el = $("#msg");
    if (el) el.textContent = text;
  }

  function proposalHtml(type) {
    const list = ((data && data.proposals) || []).filter((p) => p.type === type);
    let html = "";
    for (const p of list) {
      const isRule = type === "agreement";
      html += `<div class="proposal-card" data-proposal-id="${esc(p.id)}">
        <div class="ghead">它想${isRule ? "和你定一条约定" : "记住这件事"}<span class="ghint">待你确认</span></div>
        <div class="lab">${esc(p.text)}</div>
        <div class="desc">确认后才会保存；不确认就不会生效。</div>
        <div class="pills"><button class="btn primary" data-mem="proposalOk" data-id="${esc(p.id)}">${isRule ? "确认约定" : "确认记住"}</button>
        <button class="btn ghost" data-mem="proposalNo" data-id="${esc(p.id)}">不用</button></div></div>`;
    }
    return html;
  }

  function factsHtml() {
    const facts = data.facts || [];
    const recent = data.recent || [];
    const who = (data.profile && data.profile.name) || "";
    let html = proposalHtml("fact");
    html += `<div class="setgroup"><div class="ghead">它记得你<span class="ghint">只在本机 · 可逐条删</span></div>`;
    if (!who && !facts.length && !recent.length) {
      html += `<div class="note">还没有记忆。和它聊两句（比如「我叫阿泽，最近在写代码」），或在下面手动加一条；它会在问候和 AI 对话里用到。</div>`;
    } else {
      html += `<div class="rows">`;
      if (who) {
        html += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">怎么称呼你</div>
          <div class="desc">来自聊天里你说「我叫…」，可在「通用」里改称呼</div></div>
          <span class="btn ghost" style="pointer-events:none">${esc(who)}</span></div>`;
      }
      for (const f of facts) {
        const meta = SOURCE[f.source] || "聊天里提到";
        const stamp = f.verifiedAt ? "已确认 " + dateOf(f.verifiedAt) : "记于 " + dateOf(f.at);
        html += `<div class="row" data-mem-id="${esc(f.id)}"><div style="flex:1;min-width:0">
          <div class="lab">${esc(f.text)}</div>
          <div class="desc">${f.kind === "preference" ? "偏好" : "事实"} · ${esc(meta)} · ${esc(stamp)}</div></div>
          <button class="btn ghost" data-mem="remove" data-id="${esc(f.id)}" aria-label="删掉这条">删除</button></div>`;
      }
      html += `</div>`;
      if (recent.length) {
        html += `<div class="rows" style="margin-top:6px">`;
        for (const r of [...recent].reverse().slice(0, 5)) {
          html += `<div class="row"><div class="lab">${esc(r.day)}<span class="desc" style="display:block;font-size:11px;opacity:.6">${esc((r.topics || []).join("、") || "聊了聊")} · ${r.turns} 轮</span></div></div>`;
        }
        html += `</div>`;
      }
      if (data.digest) {
        html += `<div class="desc" style="margin-top:8px">AI 看到的是这段摘要（≤400 字）：<code>${esc(data.digest)}</code></div>`;
      }
    }
    html += `</div>`;
    html += `<div class="setgroup"><div class="ghead">手动加一条</div>
      <div class="row"><input id="mem-add" maxlength="80" placeholder="例如：我喜欢晚上写代码" aria-label="手动加一条记忆" style="flex:1">
      <button class="btn primary" data-mem="add">记住</button></div>
      <div class="desc">只用来记住你自己写下的偏好或事实；清空后它会忘掉，但聊天记录另存，不会一并删。</div>
      <div class="row"><div style="flex:1"><div class="lab">清空全部记忆</div>
      <div class="desc">删掉称呼、事实、约定与待确认的提议；不可撤销</div></div>
      <button class="btn ghost" data-mem="clear">${confirmClear ? "再点一次确认" : "清空"}</button></div></div>`;
    return html;
  }

  function rulesHtml() {
    const rules = data.agreements || [];
    let html = `<div class="setgroup"><div class="ghead">用户约定<span class="ghint">只有你能定 · 优先于记忆</span></div>
      <div class="desc">例如「上午九点前别催我」「回答别用敬语」。约定会写进 AI 的固定提示，优先级高于记忆和现场信息；它只能提议，确认后才生效，不会自动扩大工具权限。</div>`;
    html += proposalHtml("agreement");
    html += `<div class="rows">`;
    if (!rules.length) html += `<div class="note">还没有约定。在下面写一条，或等它提议后由你确认。</div>`;
    for (const r of rules) {
      html += `<div class="row" data-rule-id="${esc(r.id)}"><div style="flex:1;min-width:0">
        <div class="lab">${esc(r.text)}</div><div class="desc">约定 · ${esc(dateOf(r.at))}</div></div>
        <button class="btn ghost" data-mem="removeRule" data-id="${esc(r.id)}" aria-label="删掉这条约定">删除</button></div>`;
    }
    html += `</div></div>`;
    html += `<div class="setgroup"><div class="ghead">加一条约定</div>
      <div class="row"><input id="rule-add" maxlength="160" placeholder="例如：上午九点前别催我" aria-label="加一条约定" style="flex:1">
      <button class="btn primary" data-mem="addRule">定下</button></div>
      <div class="desc">只存放你主动定下的边界。删掉后，下一轮对话就不再遵守。</div></div>`;
    return html;
  }

  function logHtml() {
    let html = `<div class="setgroup"><div class="ghead">它做过什么<span class="ghint">带日期 · 脱敏</span></div>
      <div class="desc">只记动作名和结果，不记你的原话、参数、文件内容或密钥。这份日志不会自动当成记忆发给模型。</div>`;
    html += `<div class="rows">`;
    if (!logEntries.length) html += `<div class="note">还没有记录。它调用过的宠物动作、你确认或忽略的记忆提议会出现在这里。</div>`;
    for (const e of logEntries) {
      const outcome = e.decision === "accepted" ? "你已确认"
        : e.decision === "dismissed" ? "你没有采用"
          : e.decision === "proposed" ? "待你确认"
            : e.decision === "denied" ? "已拒绝"
              : e.decision === "expired" ? "超时拒绝"
                : e.decision === "error" || e.ok === false ? "失败" : "完成";
      const riskText = e.risk === "medium" ? " · 中风险" : e.risk === "high" ? " · 高风险" : "";
      html += `<div class="row" data-log-tool="${esc(e.tool)}"><div style="flex:1;min-width:0">
        <div class="lab">${esc(e.label)}</div>
        <div class="desc">${esc(e.day)} ${esc(timeOf(e.at))} · ${esc(outcome)}${riskText}${typeof e.ms === "number" ? " · " + e.ms + "ms" : ""}</div></div></div>`;
    }
    html += `</div></div>`;
    html += `<div class="setgroup"><div class="row"><div style="flex:1"><div class="lab">小桌子</div>
      <div class="desc">它能读写的工作文件夹，不碰你的其他文件</div></div>
      <button class="btn ghost" data-mem="openWorkspace">打开</button></div>
      <div class="row"><div style="flex:1"><div class="lab">清空工作日志</div>
      <div class="desc">只清空这份“它做过什么”；不影响记忆和约定</div></div>
      <button class="btn ghost" data-mem="worklogClear">${confirmLog ? "再点一次确认" : "清空"}</button></div></div>`;
    return html;
  }

  // ---- 「后续」分区：Thread（后续事项）+ 临时免打扰 ----
  const THREAD_SOURCE = { user: "你说「之后问问我」", manual: "你手动添加", proposal: "你确认的提议" };
  const THREAD_STATUS = { open: "待跟进", completed: "已完成", dismissed: "不再问", expired: "已过期" };

  function threadProposalHtml() {
    const list = ((data && data.proposals) || []).filter((p) => p.type === "thread");
    let html = "";
    for (const p of list) {
      html += `<div class="proposal-card" data-proposal-id="${esc(p.id)}">
        <div class="ghead">它想之后问问这件事<span class="ghint">待你确认</span></div>
        <div class="lab">${esc(p.text)}</div>
        <div class="desc">跟进时间：${esc(fullTime(p.followUpAt))} · 确认后才会记下；不确认不会主动问。</div>
        <div class="pills"><button class="btn primary" data-mem="proposalOk" data-id="${esc(p.id)}">确认</button>
        <button class="btn ghost" data-mem="proposalNo" data-id="${esc(p.id)}">不用</button></div></div>`;
    }
    return html;
  }

  function threadsHtml() {
    const threads = (data && data.threads) || [];
    const att = (data && data.attention) || {};
    const quietUntil = Number(att.quietUntil) || 0;
    const quieting = quietUntil > Date.now();
    let html = threadProposalHtml();
    html += `<div class="setgroup"><div class="ghead">后续事项<span class="ghint">最多 20 条 · 只在本机 · 可删</span></div>
      <div class="desc">你明确说「之后问问我」或确认过的事，到点会来问一次「后来怎么样」；最多一天两次、间隔半小时，安静或免打扰时不打扰。</div>`;
    html += `<div class="rows">`;
    if (!threads.length) html += `<div class="note">还没有后续事项。和它说「明天下午有汇报，之后问问我」，或在下面手动加一条。</div>`;
    const ordered = [...threads].sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || (a.followUpAt || 0) - (b.followUpAt || 0));
    for (const t of ordered) {
      const isOpen = t.status === "open";
      html += `<div class="row" data-thread-id="${esc(t.id)}"><div style="flex:1;min-width:0">
        <div class="lab">${esc(t.text)}</div>
        <div class="desc">跟进：${esc(fullTime(t.followUpAt))} · ${esc(THREAD_SOURCE[t.source] || "手动添加")} · ${esc(THREAD_STATUS[t.status] || t.status)}${t.lastFollowUpAt ? " · 已问过 " + esc(fullTime(t.lastFollowUpAt)) : ""}</div>
        <div class="pills" style="margin-top:4px">
          ${isOpen ? `<button class="btn ghost" data-mem="threadDone" data-id="${esc(t.id)}">完成</button>
          <button class="btn ghost" data-mem="threadDismiss" data-id="${esc(t.id)}">不再问</button>` : `<button class="btn ghost" data-mem="threadReopen" data-id="${esc(t.id)}">重新打开</button>`}
          <input type="datetime-local" data-thread-at="${esc(t.id)}" aria-label="改跟进时间" value="${esc(dateTimeLocal(t.followUpAt))}">
          <button class="btn ghost" data-mem="threadRetime" data-id="${esc(t.id)}">改期</button>
          <button class="btn ghost" data-mem="threadRemove" data-id="${esc(t.id)}">删除</button>
        </div></div></div>`;
    }
    html += `</div></div>`;
    html += `<div class="setgroup"><div class="ghead">手动加一条后续</div>
      <div class="row"><input id="thread-add-text" maxlength="80" placeholder="例如：明天下午的汇报" aria-label="后续事项" style="flex:1"></div>
      <div class="row"><input id="thread-add-at" type="datetime-local" aria-label="跟进时间" style="flex:1">
      <button class="btn primary" data-mem="threadAdd">记下</button></div>
      <div class="desc">到点后它会用一句固定的话问问你「后来怎么样」；不是新提醒，也不调用模型。</div></div>`;
    html += `<div class="setgroup"><div class="ghead">临时免打扰</div>`;
    if (quieting) {
      html += `<div class="row"><div style="flex:1"><div class="lab">现在不主动打扰</div>
        <div class="desc">到 ${esc(fullTime(quietUntil))} 前不问候、不跟进后续事项，也压住桌宠自主生活；你主动说话不受影响。</div></div>
        <button class="btn ghost" data-mem="attentionResume">恢复主动关心</button></div>`;
    } else {
      html += `<div class="note">现在没有临时免打扰。和它说「先别催我」或「两小时内别打扰我」可以临时安静下来。</div>`;
    }
    html += `</div>`;
    return html;
  }

  function listHtml() {
    if (!data) return "";
    const tabs = [
      ["facts", "记忆", (data.facts || []).length + (data.proposals || []).filter((p) => p.type === "fact").length],
      ["rules", "约定", (data.agreements || []).length + (data.proposals || []).filter((p) => p.type === "agreement").length],
      ["threads", "后续", (data.threads || []).filter((t) => t.status === "open").length + (data.proposals || []).filter((p) => p.type === "thread").length],
      ["log", "它做过什么", logEntries.length],
    ];
    let html = `<div class="pills mem-tabs" role="tablist" aria-label="记忆分区">`;
    for (const [id, label, n] of tabs) {
      html += `<button class="pill ${view === id ? "on" : ""}" role="tab" aria-selected="${view === id}" data-memview="${id}">${label}${n ? " · " + n : ""}</button>`;
    }
    html += `</div>`;
    html += view === "rules" ? rulesHtml() : view === "log" ? logHtml() : view === "threads" ? threadsHtml() : factsHtml();
    return html;
  }

  function paint() {
    const el = $("#memory-inner");
    if (!el) return;
    // 记忆/日志会在聊天里随时增加：面板开着时按 2.5s 节流重拉，别让用户看到过期快照。
    if (!data || Date.now() - lastLoad > 2500) void load();
    if (!data) return;
    const html = listHtml();
    if (html === sig) return;
    sig = html;
    el.innerHTML = html;
  }

  document.addEventListener("click", (e) => {
    const tab = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("[data-memview]"));
    if (tab) {
      e.preventDefault();
      view = tab.dataset.memview;
      confirmClear = false; confirmLog = false;
      sig = "";
      // 切分区时强制重拉：工作日志可能刚被聊天里的工具/确认写入。
      void load();
      paint();
      return;
    }
    const btn = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("[data-mem]"));
    if (!btn) return;
    e.preventDefault();
    const action = btn.dataset.mem;
    if (action === "remove") return void act("remove", { id: btn.dataset.id });
    if (action === "removeRule") return void act("removeRule", { id: btn.dataset.id });
    if (action === "threadDone") return void act("closeThread", { id: btn.dataset.id, status: "completed" });
    if (action === "threadDismiss") return void act("closeThread", { id: btn.dataset.id, status: "dismissed" });
    if (action === "threadReopen") return void act("reopenThread", { id: btn.dataset.id });
    if (action === "threadRemove") return void act("removeThread", { id: btn.dataset.id });
    if (action === "threadRetime") {
      const ti = /** @type {HTMLInputElement | null} */ (document.querySelector('[data-thread-at="' + btn.dataset.id + '"]'));
      const ms = ti && ti.value ? Date.parse(ti.value) : NaN;
      if (!Number.isFinite(ms)) { say("先选一个跟进时间"); return; }
      return void act("updateThread", { id: btn.dataset.id, followUpAt: ms });
    }
    if (action === "threadAdd") {
      const ti = $("#thread-add-text");
      const at = $("#thread-add-at");
      const text = ti ? ti.value.trim() : "";
      const ms = at && at.value ? Date.parse(at.value) : NaN;
      if (!text) { say("先写一句要跟进的事"); return; }
      if (!Number.isFinite(ms)) { say("先选一个跟进时间"); return; }
      if (ti) ti.value = "";
      return void act("addThread", { text, followUpAt: ms });
    }
    if (action === "attentionResume") return void act("attentionResume");
    if (action === "proposalOk" || action === "proposalNo") {
      return void act("resolveProposal", { id: btn.dataset.id, accept: action === "proposalOk" });
    }
    if (action === "openWorkspace") {
      if (window.petAPI && window.petAPI.botApproval) void window.petAPI.botApproval("openWorkspace");
      return;
    }
    if (action === "add") {
      const input = $("#mem-add");
      const text = input ? input.value.trim() : "";
      if (!text) { say("先写一句要它记住的话"); return; }
      input.value = "";
      return void act("add", { text, kind: "fact", source: "manual" });
    }
    if (action === "addRule") {
      const input = $("#rule-add");
      const text = input ? input.value.trim() : "";
      if (!text) { say("先写一条约定"); return; }
      input.value = "";
      return void act("addRule", { text });
    }
    if (action === "clear") {
      if (!confirmClear) {
        confirmClear = true; sig = ""; paint();
        clearTimeout(confirmTimer);
        confirmTimer = setTimeout(() => { confirmClear = false; sig = ""; paint(); }, 3200);
        return;
      }
      confirmClear = false;
      clearTimeout(confirmTimer);
      return void act("clear");
    }
    if (action === "worklogClear") {
      if (!confirmLog) {
        confirmLog = true; sig = ""; paint();
        clearTimeout(confirmTimer);
        confirmTimer = setTimeout(() => { confirmLog = false; sig = ""; paint(); }, 3200);
        return;
      }
      confirmLog = false;
      clearTimeout(confirmTimer);
      return void act("worklogClear");
    }
  });

  window.PanelMemory = { render: paint, refresh: load };
})();
