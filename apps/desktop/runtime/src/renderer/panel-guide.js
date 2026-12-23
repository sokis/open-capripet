// 能力带路的有限展示层：宿主给 selector 与状态，插件/模型不写 HTML、不执行 DOM 回调。
(function () {
  let current = null;
  let queued = false;
  let clearTimer = null;

  function text(value, max = 160) {
    return typeof value === "string" ? value.slice(0, max) : "";
  }

  function render() {
    queued = false;
    document.querySelectorAll(".guide-target").forEach((el) => el.classList.remove("guide-target"));
    document.getElementById("guide-coach")?.remove();
    if (!current) return;
    const active = current.status === "active";
    if (active && current.target) {
      try { document.querySelector(current.target)?.classList.add("guide-target"); } catch { /* 非法 selector 不进 DOM */ }
    }
    const coach = document.createElement("div");
    coach.id = "guide-coach";
    coach.dataset.status = current.status;
    coach.setAttribute("role", "status");
    coach.setAttribute("aria-live", "polite");
    coach.textContent = active
      ? `${current.title}：${current.step}`
      : current.status === "done" ? `${current.title}：已完成` : current.status === "expired" ? `${current.title}：这次带路已结束` : "";
    if (coach.textContent) document.body.append(coach);
  }

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(render);
  }

  function apply(raw) {
    if (!raw || typeof raw.sessionId !== "string" || !raw.sessionId) return;
    clearTimeout(clearTimer);
    current = {
      sessionId: text(raw.sessionId, 80), capabilityId: text(raw.capabilityId, 80),
      title: text(raw.title, 40), step: text(raw.step, 160), target: text(raw.target, 160),
      status: ["active", "done", "expired", "replaced"].includes(raw.status) ? raw.status : "active",
    };
    render();
    if (current.status !== "active") clearTimer = setTimeout(() => { current = null; render(); }, 1800);
  }

  if (window.petAPI && typeof window.petAPI.onAssistantGuide === "function") window.petAPI.onAssistantGuide(apply);
  new MutationObserver((mutations) => {
    const coachOnly = mutations.every((m) => [...m.addedNodes, ...m.removedNodes]
      .every((node) => node instanceof Element && node.id === "guide-coach"));
    if (!coachOnly) schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.__guideDebug = () => current ? {
    ...current, highlighted: !!(current.target && document.querySelector(".guide-target")),
  } : null;
})();
