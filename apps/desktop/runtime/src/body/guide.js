// 能力带路：宿主导航与真实状态观察；renderer 只接收有界展示载荷。
"use strict";

const GUIDE_TIMEOUT_MS = 60000;

function createBodyGuide(deps = {}) {
  const now = deps.now || Date.now;
  const later = deps.setInterval || setInterval;
  const cancel = deps.clearInterval || clearInterval;
  let active = null;
  let timer = null;
  let seq = 0;

  function emit(status) {
    if (!active || typeof deps.pushToPanel !== "function") return;
    deps.pushToPanel("assistant:guide", {
      sessionId: active.sessionId, capabilityId: active.capabilityId, status,
      title: active.title, step: active.step, target: active.target,
    });
  }

  function finish(status) {
    if (!active) return;
    if (timer) cancel(timer);
    timer = null;
    active.status = status;
    active.finishedAt = now();
    emit(status);
  }

  function check() {
    if (!active || active.status !== "active") return;
    const value = Number(deps.sample && deps.sample(active.capabilityId));
    const changed = active.completion === "pack.count.increase"
      ? value > active.baseline : value !== active.baseline;
    if (changed) return finish("done");
    if (now() - active.startedAt >= GUIDE_TIMEOUT_MS) finish("expired");
  }

  function start(id) {
    let cap = null;
    try { cap = typeof deps.getCapability === "function" ? deps.getCapability(id) : null; } catch { cap = null; }
    if (!cap || !cap.guide || cap.guidePending) return { ok: false, code: "E_GUIDE_UNAVAILABLE" };
    if (active) finish("replaced");
    const guide = cap.guide;
    const stepIndex = Math.max(0, guide.steps.findIndex((step) => step.target));
    const step = guide.steps[stepIndex];
    active = {
      sessionId: `guide-${now().toString(36)}-${++seq}`, capabilityId: cap.id,
      title: guide.title, step: step.text, target: step.target || "",
      completion: guide.completion, baseline: Number(deps.sample && deps.sample(cap.id)) || 0,
      startedAt: now(), status: "active",
    };
    if (typeof deps.showPanelIntent === "function") {
      deps.showPanelIntent({ view: guide.deepLink && guide.deepLink.view }, {
        sessionId: active.sessionId, capabilityId: cap.id, title: active.title,
        step: active.step, target: active.target, status: "active",
      });
    }
    emit("active");
    timer = later(check, 100);
    check();
    return {
      ok: true, sessionId: active.sessionId, capabilityId: cap.id, status: active.status,
      title: guide.title, oneLiner: guide.oneLiner, step: step.text,
      stepIndex, stepsTotal: guide.steps.length,
    };
  }

  return {
    start,
    check,
    status: () => active ? { ...active } : null,
    dispose: () => { if (timer) cancel(timer); timer = null; active = null; },
  };
}

module.exports = { createBodyGuide, GUIDE_TIMEOUT_MS };
