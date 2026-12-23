// runtime/bubble.js — 台词准入、气泡会话、完整文本与统一关闭。

import { state } from "./state.js";
import { admitSpeak } from "../../../dist/vendor/renderer/pet-policy.js";
import {
  bubbleBodyLimit, bubbleEpochExpiry, bubbleHoldMs, isBubbleAtBottom, nextStreamScrollTop,
  normalizeBubbleActions, segmentGraphemes,
} from "./bubble-model.js";

const LEAVE_GRACE_MS = 800;
const BAND_GROWTH_MS = 200;
const TAIL_GAP = 8;

// 尾巴高随气泡字号同比缩放（见 index.html 的 --bubble-tail）。--bubble-tail 是 clamp()
// 自定义属性，getPropertyValue 拿到的是未求值的 token 串，parseFloat 会是 NaN；
// 读 ::after 的 computed height 才是真正随窗口更新的像素值。
function bubbleTailMetrics(el = state.bubbleEl) {
  if (!el) return { tail: 8, gap: TAIL_GAP };
  let tail = 0;
  try { tail = parseFloat(getComputedStyle(el, "::after").height); } catch { /* 降级用默认 */ }
  if (!(tail > 0)) tail = 8;
  // 尾尖离宠物顶边 2px（旋转方块下半三角的垂直高度正好 = --bubble-tail），尺寸变大一起放大。
  return { tail, gap: tail + 2 };
}

export function pick(arr) {
  if (state.usedLines.length >= arr.length) state.usedLines.length = 0;
  let idx;
  do { idx = Math.floor(Math.random() * arr.length); } while (state.usedLines.includes(idx) && arr.length > 1);
  state.usedLines.push(idx);
  return arr[idx];
}

/**
 * 唯一说话入口：主次、共享冷却、对话中排队都在这里。
 * force 只负责穿透情境气泡开关，不绕过主次——低优先不能打断高优先。
 * duringChat 仅过刺激使用：对话中（含 listen/think/open）可出口，但不能斩断更高优先的 reply。
 */
export function speak(text, opts = {}) {
  const decision = admitSpeak({
    chatBeat: state.chatBeat,
    priority: opts.priority,
    duringChat: opts.duringChat === true,
    now: performance.now(),
    sayUntil: state.sayUntil,
    sayPriority: state.sayPriority,
  });
  if (!decision.ok) {
    if (decision.queue) state.sayPending = { text, opts };
    return false;
  }
  const shown = showBubble(text, opts);
  if (shown) state.sayPriority = decision.rank;
  return shown;
}

function currentBubble(id, generation) {
  const session = state.BUBBLE;
  return session && session.id === id && session.generation === generation;
}

function sendBubbleState(session, visible) {
  if (!session || !session.id || !window.petAPI || typeof window.petAPI.reportBubbleState !== "function") return;
  const expiresAt = visible
    ? bubbleEpochExpiry(session.expiresAt, performance.now(), Date.now())
    : null;
  try {
    window.petAPI.reportBubbleState({
      bubbleId: session.id,
      generation: session.generation,
      visible: !!visible,
      expiresAt,
      interactive: !!(session.actions.length > 0 || session.scrollable),
    });
  } catch { /* 状态上报失败不能留下不可关闭的 DOM */ }
}

function requestBand(session, height) {
  const viewport = state.kernel && state.kernel.capabilities && state.kernel.capabilities.get("viewport");
  const stageBusy = state.stageEl && (state.stageEl.classList.contains("entering") || state.stageEl.classList.contains("leaving"));
  // 收拢期间也不能申请 band：此时窗口仍是 310 开花窗、offset 还在，setBubbleBand 会把
  // 窗口按 base petRect 改成 160×202（或更晚和 restore 抢窗口），留下整窗拉伸/错位。
  if ((viewport && viewport.kind === "framed") || (state.RING && (state.RING.open || state.RING.phase === "closing"))
    || stageBusy || state.pressing || state.P.dragging || state.P.bouncing) return null;
  if (!window.petAPI || typeof window.petAPI.setBubbleBand !== "function") return null;
  try {
    return window.petAPI.setBubbleBand({
      bubbleId: session.id, generation: session.generation, height: Math.ceil(height),
    }) || null;
  } catch { /* IPC 失败由宿主强制收回兜底，renderer 明确使用 inline */ }
  return null;
}

function renderActionButtons(container, actions) {
  if (!container) return;
  const nodes = actions.map((action) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `bubble-action ${action.style}`;
    button.dataset.actionId = action.id;
    button.textContent = action.label;
    button.setAttribute("aria-label", action.label);
    return button;
  });
  container.replaceChildren(...nodes);
}

function ensureMeasureDom() {
  const measure = state.bubbleMeasureEl;
  if (!measure) return null;
  let text = measure.querySelector(".bubble-text");
  let actions = measure.querySelector(".bubble-actions");
  if (!text) {
    text = document.createElement("div");
    text.className = "bubble-text";
    measure.append(text);
  }
  if (!actions) {
    actions = document.createElement("div");
    actions.className = "bubble-actions";
    measure.append(actions);
  }
  return { measure, text, actions };
}

/** 测量完整正文与完整 actions；测量副本没有尾巴伪元素，尾部间距单独计算。 */
function measureBubble(text, actions) {
  const parts = ensureMeasureDom();
  if (!parts) return { boxHeight: 0, requestedHeight: 0 };
  parts.text.textContent = text;
  renderActionButtons(parts.actions, actions);
  parts.measure.classList.toggle("has-actions", actions.length > 0);
  const boxHeight = Math.ceil(parts.measure.getBoundingClientRect().height);
  const { tail, gap } = bubbleTailMetrics();
  return { boxHeight, requestedHeight: Math.ceil(boxHeight + gap + tail / 2) };
}

function resetBandWorld() {
  const world = state.petWorld || document.getElementById("petWorld");
  if (!world || (state.RING && state.RING.open)) return;
  world.style.inset = "0";
  world.style.left = world.style.top = world.style.width = world.style.height = world.style.bottom = "";
}

function invalidateWindowPointers() {
  state.lastHit = null;
  state.lastCheckAt = 0;
  const viewport = state.kernel && state.kernel.capabilities && state.kernel.capabilities.get("viewport");
  if (viewport) viewport.lastAck = null;
}

export function placeFramedBubble(height) {
  const viewport = state.kernel && state.kernel.capabilities && state.kernel.capabilities.get("viewport");
  const snap = viewport && viewport.kind === "framed" && viewport.snapshot ? viewport.snapshot() : null;
  const el = state.bubbleEl;
  if (!el) return;
  if (!snap) {
    el.classList.remove("framed-up");
    el.style.left = el.style.top = el.style.width = "";
    return;
  }
  const w = state.P.w || 128;
  const { gap } = bubbleTailMetrics(el);
  const above = snap.offset.y - height - gap;
  const canPlaceAbove = above >= 0;
  el.classList.toggle("framed-up", canPlaceAbove);
  el.style.left = `${snap.offset.x + w / 2}px`;
  el.style.top = `${canPlaceAbove ? above : snap.offset.y}px`;
  el.style.width = `${Math.max(80, w * 0.92)}px`;
}

function pointInRect(x, y, rect) {
  return !!rect && Number.isFinite(x) && Number.isFinite(y)
    && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

/** 只有真实控件捕获鼠标；普通正文与按钮间隙仍保持窗口原来的穿透语义。 */
export function hitBubbleInteractive(clientX, clientY) {
  const session = state.BUBBLE;
  const el = state.bubbleEl;
  if (!session || !session.id || !el || !el.classList.contains("show")) return false;
  const buttons = state.bubbleActionsEl ? state.bubbleActionsEl.querySelectorAll("button[data-action-id]") : [];
  for (const button of buttons) {
    if (pointInRect(clientX, clientY, button.getBoundingClientRect())) return true;
  }
  return !!(session.scrollable && state.bubbleTextEl
    && pointInRect(clientX, clientY, state.bubbleTextEl.getBoundingClientRect()));
}

/** 气泡和 band 空白都不能被当成宠物按下；空白是否穿透仍由 interactive 决定。 */
export function hitBubbleRegion(clientX, clientY) {
  const session = state.BUBBLE;
  const el = state.bubbleEl;
  if (!session || !session.id || !el || !el.classList.contains("show")) return false;
  if (pointInRect(clientX, clientY, el.getBoundingClientRect())) return true;
  if (session.mode !== "band") return false;
  const world = state.petWorld || document.getElementById("petWorld");
  if (!world) return false;
  const rect = world.getBoundingClientRect();
  return clientY >= 0 && clientY < rect.top && clientX >= 0 && clientX < (state.P.w || rect.width);
}

export function applyBubbleLayout(metrics) {
  const session = state.BUBBLE;
  const el = state.bubbleEl;
  const previous = session.layoutGeometry || "";
  const band = session.mode === "band";
  el.classList.toggle("band", band);
  el.style.setProperty("--bubble-granted", `${Math.max(0, session.band)}px`);
  const { tail, gap } = bubbleTailMetrics(el);
  const inlineLimit = Math.max(24, (state.P.h || 128) * 0.96);
  // granted 含尾巴间距；band 高度受限时若不扣掉它，气泡顶会高出窗口被 overflow:hidden 裁掉。
  const limit = band ? bubbleBodyLimit(session.band, tail, gap) : inlineLimit;
  // 打字机也按最终全文预留高度，避免逐字反复改变布局或扩窗。
  el.style.height = `${Math.max(0, Math.min(metrics.boxHeight, limit))}px`;
  const world = state.petWorld || document.getElementById("petWorld");
  if (band && world) {
    world.style.inset = "auto";
    world.style.left = "0";
    // 用 top=band 显式落位，而不是 bottom:0：主进程 setBounds 同步把窗口向上撑高后，
    // 渲染端的 innerHeight 要等 resize 才更新；在中间那几毫秒里 bottom:0 算出的 top 还是 0，
    // 宠物会先在窗口顶部露出一帧（＝ 42px 位置偏移）。top=band 不依赖新的 innerHeight，
    // 窗口一变大宠物就仍在屏幕原位。
    world.style.top = `${Math.max(0, session.band)}px`;
    world.style.bottom = "auto";
    world.style.width = `${state.P.w || 128}px`;
    world.style.height = `${state.P.h || 128}px`;
  } else resetBandWorld();
  placeFramedBubble(Math.min(metrics.boxHeight, limit));
  session.layoutGeometry = `${session.mode}:${session.band}`;
  if (previous !== session.layoutGeometry) invalidateWindowPointers();
}

function syncScrollable() {
  const session = state.BUBBLE;
  const text = state.bubbleTextEl;
  if (!session || !text) return false;
  const scrollable = text.scrollHeight > text.clientHeight + 1;
  session.scrollable = scrollable;
  state.bubbleEl.classList.toggle("scrollable", scrollable);
  state.bubbleEl.classList.toggle("at-end", scrollable && isBubbleAtBottom(text));
  text.tabIndex = scrollable ? 0 : -1;
  if (scrollable) {
    text.setAttribute("role", "region");
    text.setAttribute("aria-label", "气泡全文，可滚动");
  } else {
    text.removeAttribute("role");
    text.removeAttribute("aria-label");
  }
  return scrollable;
}

function armBubbleDeadline(deadline) {
  const session = state.BUBBLE;
  if (!session || !session.id) return;
  clearTimeout(state.bubbleTimer);
  session.expiresAt = deadline;
  state.sayUntil = deadline; // DOM 隐藏与优先级仲裁共用同一期限
  const id = session.id;
  const generation = session.generation;
  state.bubbleTimer = setTimeout(() => {
    if (currentBubble(id, generation)) dismissBubble({ reason: "expired", expectedId: id, expectedGeneration: generation });
  }, Math.max(0, deadline - performance.now()));
  sendBubbleState(session, true);
}

function changeInteraction() {
  const session = state.BUBBLE;
  if (!session || !session.id) return;
  const next = !!(session.hovered || session.focused);
  clearTimeout(session.leaveTimer);
  session.leaveTimer = 0;
  if (next === session.interacting) return;
  session.interacting = next;
  const id = session.id;
  const generation = session.generation;
  if (next) {
    session.remainingMs = Math.max(0, (session.expiresAt || performance.now()) - performance.now());
    session.expiresAt = null;
    clearTimeout(state.bubbleTimer);
    state.bubbleTimer = null;
    state.sayUntil = Infinity; // 只挡低优先级；高优先级仍可抢占并统一关闭
    sendBubbleState(session, true);
    return;
  }
  session.leaveTimer = setTimeout(() => {
    if (!currentBubble(id, generation) || state.BUBBLE.hovered || state.BUBBLE.focused) return;
    const deadline = performance.now() + Math.max(0, state.BUBBLE.remainingMs);
    armBubbleDeadline(deadline);
  }, LEAVE_GRACE_MS);
}

async function activateBubbleAction(actionId) {
  const session = state.BUBBLE;
  if (!session || !session.id || !state.bubbleEl.classList.contains("show")) return;
  if (!session.actions.some((action) => action.id === actionId)) return;
  if (!window.petAPI || typeof window.petAPI.invokeBubbleAction !== "function") return;
  const id = session.id;
  const generation = session.generation;
  try {
    const result = await window.petAPI.invokeBubbleAction({ bubbleId: id, generation, actionId });
    if (result && result.ok && currentBubble(id, generation)) dismissBubble({ reason: "action" });
  } catch { /* 动作失败由宿主进入对应面板/日志，不在 renderer 另建执行路径 */ }
}

function bindBubbleInteractions() {
  if (state.bubbleInteractionsBound) return;
  state.bubbleInteractionsBound = true;
  const el = state.bubbleEl;
  el.addEventListener("pointerenter", () => {
    if (!state.BUBBLE.id) return;
    state.BUBBLE.hovered = true;
    changeInteraction();
  });
  el.addEventListener("pointerleave", () => {
    if (!state.BUBBLE.id) return;
    state.BUBBLE.hovered = false;
    changeInteraction();
  });
  el.addEventListener("focusin", () => {
    if (!state.BUBBLE.id) return;
    state.BUBBLE.focused = true;
    changeInteraction();
  });
  el.addEventListener("focusout", (event) => {
    if (!state.BUBBLE.id) return;
    if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) return;
    state.BUBBLE.focused = false;
    changeInteraction();
  });
  el.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !state.BUBBLE.id) return;
    event.preventDefault();
    event.stopPropagation();
    dismissBubble({ reason: "escape" });
  });
  el.addEventListener("mousedown", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest(".bubble-text")) event.stopPropagation();
  });
  state.bubbleActionsEl.addEventListener("mousedown", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button[data-action-id]") : null;
    if (!target) return;
    // 按钮按下不能落到宠物拖拽/按压状态；不 preventDefault，点击可把键盘焦点带进可交互气泡。
    event.stopPropagation();
  });
  state.bubbleActionsEl.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button[data-action-id]") : null;
    if (!(target instanceof HTMLButtonElement)) return;
    event.preventDefault();
    event.stopPropagation();
    void activateBubbleAction(target.dataset.actionId);
  });
  // 原生 button 的 Enter 激活在 Electron 的 keyDown 注入/部分输入法下不触发 click；
  // 显式走同一个 click 入口（仍是白名单 + 幂等 registry），Space 继续用原生 keyup 激活。
  state.bubbleActionsEl.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const target = event.target instanceof Element ? event.target.closest("button[data-action-id]") : null;
    if (!(target instanceof HTMLButtonElement)) return;
    event.preventDefault();
    event.stopPropagation();
    target.click();
  });
  state.bubbleTextEl.addEventListener("scroll", () => {
    if (!state.BUBBLE.id) return;
    state.BUBBLE.following = isBubbleAtBottom(state.bubbleTextEl);
    state.bubbleEl.classList.toggle("at-end", state.BUBBLE.following);
  });
}

/**
 * 所有过期、抢占、开环、离场与宠物按下共用的唯一关闭入口。
 * 旧回调用 id/generation 失效；replace 保留 band，避免新气泡先缩再跳一次。
 */
export function dismissBubble(opts = {}) {
  const session = state.BUBBLE;
  if (!session) return false;
  if (opts.expectedId && !currentBubble(opts.expectedId, opts.expectedGeneration)) return false;
  const el = state.bubbleEl;
  const wasActive = !!(session.id || (el && el.classList.contains("show")));
  const id = session.id;
  const generation = session.generation;
  clearTimeout(state.bubbleTimer);
  clearInterval(state.typeTimer);
  clearTimeout(session.leaveTimer);
  state.bubbleTimer = null;
  state.typeTimer = null;
  session.leaveTimer = 0;

  if (id) sendBubbleState(session, false);
  if (id && !opts.preserveBand && !opts.fromHost && session.mode === "band") {
    try { window.petAPI.setBubbleBand({ bubbleId: id, generation, height: 0 }); } catch { /* 宿主仍有强制收回兜底 */ }
  }
  if (el && el.contains(document.activeElement) && state.canvas && typeof state.canvas.focus === "function") {
    try { state.canvas.focus({ preventScroll: true }); } catch { state.canvas.focus(); }
  }
  if (el) {
    el.classList.remove("show", "typing", "band", "scrollable", "at-end", "has-actions", "compact", "framed-up");
    el.style.height = "";
    el.style.left = el.style.top = el.style.width = "";
    el.style.removeProperty("--bubble-granted");
  }
  if (!opts.preserveBand) {
    resetBandWorld();
    invalidateWindowPointers();
  }
  session.layoutGeometry = null;
  session.generation += 1;
  session.id = null;
  session.key = null;
  session.mode = "inline";
  session.band = 0;
  session.expiresAt = null;
  session.remainingMs = 0;
  session.hovered = false;
  session.focused = false;
  session.interacting = false;
  session.following = true;
  session.chatMessageId = null;
  session.actions = [];
  state.sayUntil = 0;
  state.sayPriority = 0;
  return wasActive;
}

/** 落地/关闭后补发排队中的提醒（最多一条）。 */
export function flushPendingSay() {
  const pending = state.sayPending;
  if (!pending) return;
  state.sayPending = null;
  speak(pending.text, { ...pending.opts, priority: "task", force: true });
}

function updateBubbleContent(text, opts) {
  const session = state.BUBBLE;
  const textEl = state.bubbleTextEl;
  const previousScrollTop = textEl.scrollTop;
  const metrics = measureBubble(text, session.actions);
  session.contentHeight = metrics.boxHeight;
  session.requestedHeight = Math.max(session.requestedHeight, metrics.requestedHeight);
  if (session.mode === "band" && metrics.requestedHeight > session.band
    && performance.now() - session.lastBandAt >= BAND_GROWTH_MS) {
    const ack = requestBand(session, session.requestedHeight);
    if (ack && ack.ok && ack.mode === "band" && Number.isFinite(ack.granted) && ack.granted >= 24) {
      session.band = Math.max(session.band, ack.granted);
      session.lastBandAt = performance.now();
    } else if (ack && ack.mode === "inline" && session.mode === "band") {
      session.mode = "inline";
      session.band = 0;
    }
  }
  textEl.textContent = text;
  applyBubbleLayout(metrics);
  syncScrollable();
  textEl.scrollTop = nextStreamScrollTop({
    following: session.following,
    previousScrollTop,
    scrollHeight: textEl.scrollHeight,
    clientHeight: textEl.clientHeight,
  });
  session.following = isBubbleAtBottom(textEl);
  state.bubbleEl.classList.toggle("at-end", session.following);
  const typingMs = 0;
  const hold = bubbleHoldMs({
    holdMs: opts.holdMs ?? state.config.bubble.showMs ?? 2600,
    interactive: session.actions.length > 0 || session.scrollable,
    typingMs,
  });
  if (session.interacting) {
    session.remainingMs = Math.max(session.remainingMs, hold);
    sendBubbleState(session, true);
  } else {
    armBubbleDeadline(performance.now() + hold);
  }
  return true;
}

export function bubbleToastOptions(toast) {
  return {
    priority: toast.kind === "reply" ? "reply" : "task",
    instant: true, force: true, panel: toast.panel === true,
    holdMs: toast.holdMs, bubbleId: toast.bubbleId, bubbleKey: toast.bubbleKey,
    chatMessageId: toast.chatMessageId, actions: toast.actions,
  };
}

export function bubbleStreamOptions(stream) {
  const streamId = typeof stream.id === "string" && stream.id ? stream.id : null;
  const chatMessageId = typeof stream.chatMessageId === "string" && stream.chatMessageId
    ? stream.chatMessageId : streamId;
  return {
    priority: "chat", holdMs: 4000, instant: true,
    bubbleKey: streamId ? `assistant-stream:${streamId}` : undefined,
    chatMessageId,
  };
}

export function bubbleDebug() {
  const visible = state.bubbleEl.classList.contains("show");
  const session = state.BUBBLE;
  return {
    bubbleText: visible ? state.bubbleTextEl.textContent : null,
    bubbleActions: visible ? session.actions.map((action) => ({ id: action.id, label: action.label })) : [],
    bubbleId: visible ? session.id : null,
    bubbleMode: visible ? session.mode : null,
    bubbleBand: visible ? {
      granted: session.band, requested: session.requestedHeight,
      scrollable: session.scrollable, following: session.following,
      interacting: session.interacting, generation: session.generation,
      chatMessageId: session.chatMessageId,
    } : null,
  };
}

export function showBubble(text, opts = {}) {
  const bubbleCfg = state.config && state.config.bubble;
  if (!bubbleCfg) return false;
  if (!bubbleCfg.enabled && !opts.force) return false;
  if (typeof text !== "string" || !text.trim()) return false;
  if (state.RING && state.RING.open && !opts.allowInRing) return false;
  text = text
    .replaceAll("{name}", state.config.petName || "")
    .replaceAll("{address}", state.config.petAddress || "你");

  const key = typeof opts.bubbleKey === "string" && opts.bubbleKey ? opts.bubbleKey : null;
  if (key && state.BUBBLE.id && state.BUBBLE.key === key && state.bubbleEl.classList.contains("show")) {
    return updateBubbleContent(text, opts);
  }

  // 新气泡若因 pressing/dragging/bouncing/stageBusy 走 inline，requestBand 会直接 return null；
  // 但 preserveBand 的 dismiss 不会缩回上一气泡的 band —— 宿主会留着旧 band，之后 applyPetPos
  // 用它 frameForPet 把窗口重新撑高，而 renderer 的 petWorld 还是 inline → 宠物被纵向拉伸。
  // 因此先记下旧 band，新的 requestBand 没拿到 band 时必须显式把它收掉。
  const previousBand = state.BUBBLE.id && state.BUBBLE.mode === "band"
    ? { bubbleId: state.BUBBLE.id, generation: state.BUBBLE.generation } : null;
  dismissBubble({ reason: "replace", preserveBand: true });
  const session = state.BUBBLE;
  session.generation += 1;
  session.id = typeof opts.bubbleId === "string" && opts.bubbleId
    ? opts.bubbleId.slice(0, 96)
    : `r:${state.RENDERER_BOOT_ID}:${++state.bubbleSeq}`;
  session.key = key;
  session.chatMessageId = typeof opts.chatMessageId === "string" ? opts.chatMessageId : null;
  session.mode = "inline";
  session.band = 0;
  session.layoutGeometry = null;
  session.hovered = false;
  session.focused = false;
  session.interacting = false;
  session.following = true;
  session.actions = normalizeBubbleActions(opts.actions);

  bindBubbleInteractions();
  renderActionButtons(state.bubbleActionsEl, session.actions);
  state.bubbleEl.classList.toggle("has-actions", session.actions.length > 0);
  state.bubbleEl.dataset.tone = state.bubbleTone;
  state.bubbleEl.classList.remove("compact");

  const metrics = measureBubble(text, session.actions);
  session.contentHeight = metrics.boxHeight;
  session.requestedHeight = metrics.requestedHeight;
  const ack = requestBand(session, metrics.requestedHeight);
  const bandGranted = !!(ack && ack.ok && ack.mode === "band" && Number.isFinite(ack.granted) && ack.granted >= 24);
  if (bandGranted) {
    session.mode = "band";
    session.band = ack.granted;
  } else if (previousBand && window.petAPI && typeof window.petAPI.setBubbleBand === "function") {
    try { window.petAPI.setBubbleBand({ ...previousBand, height: 0 }); } catch { /* 宿主 forceCollapse 兜底 */ }
    invalidateWindowPointers();
  }
  session.lastBandAt = performance.now();
  applyBubbleLayout(metrics);

  const graphemes = segmentGraphemes(text);
  const b = bubbleCfg;
  const typing = b.typewriter && !opts.instant && !state.reducedMotion && graphemes.length > 1;
  state.bubbleTextEl.textContent = typing ? "" : text;
  state.bubbleEl.classList.toggle("typing", typing);
  state.bubbleEl.classList.add("show");
  syncScrollable();
  if (typing) {
    let index = 0;
    const id = session.id;
    const generation = session.generation;
    state.typeTimer = setInterval(() => {
      if (!currentBubble(id, generation)) { clearInterval(state.typeTimer); return; }
      index += 1;
      state.bubbleTextEl.textContent = graphemes.slice(0, index).join("");
      if (index >= graphemes.length) {
        clearInterval(state.typeTimer);
        state.typeTimer = null;
        state.bubbleEl.classList.remove("typing");
      }
    }, b.typeMs || 26);
  }
  const hold = bubbleHoldMs({
    holdMs: opts.holdMs ?? b.showMs ?? 2600,
    interactive: session.actions.length > 0 || session.scrollable,
    typingMs: typing ? graphemes.length * (b.typeMs || 26) : 0,
  });
  armBubbleDeadline(performance.now() + hold);
  return true;
}
