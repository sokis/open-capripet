// capabilities/ring.js — 星环宿主能力槽：状态机、打开/关闭、宿主动作显式分派。
// 核心/资料片动作必须走 act→playAction；host:rest 走 setState("sleep") + canInterrupt。

import { state } from "../runtime/state.js";
import { act } from "../runtime/intent.js";
import { setState } from "../runtime/machine.js";
import { dismissBubble, speak } from "../runtime/bubble.js";
import { noteInteract, settleRingLocomotion, settleRingTransient } from "../runtime/behavior.js";
import { clearDrive } from "../runtime/drive.js";
import { markApproachInterrupted } from "../runtime/drives.js";
import { noteOverstim, refuseOverstim } from "../runtime/overstim.js";
import {
  TOGGLE_COOLDOWN_MS, AUTO_CLOSE_PAD, AUTO_CLOSE_AWAY_MS,
  AUTO_CLOSE_IDLE_MS, AUTO_CLOSE_FAR_PAD, AUTO_CLOSE_FAR_MS, HOVER_MS,
  canOpenRing, defaultHead,
  layoutRing, hitTest, outsideDistance, resolveRingCatalog, ringCorePoint, ringLabels,
} from "./ring-layout.js";
import {
  beginRetract, placeRingCore, flareRingCore, preludeIgnition,
  clearSlotNodes, renderSlots, showRingLayer, markRingAway,
} from "./ring-visual.js";

const COMPACT_LINE = "屏幕有点小，我先这样";
// 点击反馈：圆盘先压一下，再用标签确认结果；拒绝也必须有话，不能静默。
const HOST_CLOSE_DELAY_MS = 140;
const FAIL_TEXT = {
  cooldown: "还在冷却",
  busy: "现在动不了",
  overstim: "让我缓一下",
  unknown: "这个还不行",
  "no-state": "这个还不行",
};

function resetRingState() {
  state.RING.open = false;
  state.RING.mode = "full";
  state.RING.slots = [];
  state.RING.offset = { x: 0, y: 0 };
  state.RING.center = defaultHead(state.P.w || 128);
  state.RING.hovered = null;
  state.RING.hoverSince = 0;
  state.RING.hoverCandidate = null;
  state.RING.hoverCandidateAt = 0;
  state.RING.group = null;
  state.RING.layout = null;
  state.RING.awaySince = 0;
  state.RING.idleSince = 0;
  state.RING.cursor = null;
  state.RING.cursorScreen = null;
  state.RING.capture = null;
  state.RING.pressed = null;
  state.RING.flash = null;
  state.RING.hintUntil = 0;
  state.RING.hintFrom = 0;
  state.RING.demoUntil = 0;
  state.RING.compactSaid = false;
  state.RING.corePoint = null;
  state.RING.preBloom = false;
  state.RING.swapUntil = 0;
  state.RING.baseSize = null;
  state.RING.closeTrace = null;
  state.RING.phase = "closed";
}

export function ringGuards() {
  return {
    chatBeat: state.chatBeat,
    frozen: !!(state.NAV && state.NAV.frozen),
    dragging: !!(state.P && state.P.dragging),
    bouncing: !!(state.P && state.P.bouncing),
    pressing: !!state.pressing,
  };
}

export function canOpenNow() {
  return canOpenRing(ringGuards());
}

function cooldownOk(now) {
  return now - (state.RING.lastToggleAt || 0) >= TOGGLE_COOLDOWN_MS;
}

function applyWorldOffset() {
  const world = state.petWorld || document.getElementById("petWorld");
  if (!world) return;
  const S = state.P.w || 128;
  const off = state.RING.offset || { x: 0, y: 0 };
  if (!state.RING.open || (off.x === 0 && off.y === 0 && state.RING.mode === "compact")) {
    world.style.inset = "0";
    world.style.left = world.style.top = world.style.width = world.style.height = world.style.bottom = "";
    return;
  }
  world.style.inset = "auto";
  world.style.left = `${Math.round(off.x)}px`;
  world.style.top = `${Math.round(off.y)}px`;
  world.style.bottom = "";
  world.style.width = `${S}px`;
  world.style.height = `${S}px`;
}

// 开花窗缩回基础窗时，合成器会把上一帧按新尺寸缩放；透明窗上就会闪出
// 「小宠物残影」。缩回期间先隐藏宠物层，等新尺寸提交一帧后再显示。
function setWorldVisible(on) {
  const world = state.petWorld || document.getElementById("petWorld");
  if (!world) return;
  world.style.visibility = on ? "" : "hidden";
}

// 关环时间轴交给 visual（外环先收、内环后收），这里只等它走完。
// 注意要传「收环前的 layout」：closeRing 会在收环前清空 state.RING.layout。
function retractRing(layout) {
  const ms = beginRetract(layout);
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms + 20)));
}

// 等窗口尺寸/布局提交一帧；rAF 被节流时用定时器兜底，避免宠物层一直藏着。
function afterBloomPaint(ms = 80) {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (done) return; done = true; resolve(); };
    requestAnimationFrame(() => requestAnimationFrame(fin));
    setTimeout(fin, ms);
  });
}

// 关花窗收口：这是唯一允许改窗口边长的地方，开环失败/ blooming 中被关掉也走这里。
// 顺序必须是「隐藏宠物层 → 等这一帧透明画面合成 → 缩窗 → 等新尺寸合成 → 显示」。
// 只改 DOM 就立刻 setBounds 时，主进程可能赶在下一帧之前缩窗，WindowServer 会拿
// 带宠物的旧帧按新尺寸裁/缩放一帧，看到的就是「窗口突然变形」的残影。
// 用同一个 promise 合并并发调用（关环 + 开环 await 回来的关闭），避免两次隐-缩-显
// 把宠物在缩窗过程中重新露出来。
// 关环收口完成后，把渲染端的宠物尺寸/世界层对齐到「实际窗口」。
// 只要 renderer 在开花期间被 sync 或重载写坏过 P.w/offset，这里都会把宠物
// 重新拉回窗口大小；否则窗口已缩回 160、宠物仍按 286 画，只会露出左上角一块。
function resyncClosedWindow() {
  if (state.RING.open) return;
  // 关环收口后真实窗口才是唯一真源：不能拿可能过期的 RING.baseSize 回写 P.w
  // （窗口 600 而宠物按旧的 160 画 → 看起来「变小」）；本轮结束也丢弃这份缓存。
  state.P.w = window.innerWidth;
  state.P.h = window.innerHeight;
  state.RING.baseSize = null;
  state.RING.offset = { x: 0, y: 0 };
  applyWorldOffset();
  // 宿主开/关环会直接搬窗并改穿透：viewport 的 lastAck 与命中缓存都已过期，
  // 清掉让下一帧 viewport.step 重新取真实 bounds、syncPointerIgnore 重新落一次穿透。
  resetPointerSync();
  if (window.petAPI && typeof window.petAPI.hostLog === "function") {
    window.petAPI.hostLog(`[ring] close-sync win=${state.P.w}x${state.P.h} P=${Math.round(state.P.x)},${Math.round(state.P.y)}`);
  }
}

function resetPointerSync() {
  state.lastHit = null;
  state.lastCheckAt = 0;
  const vp = state.kernel && state.kernel.capabilities && state.kernel.capabilities.get("viewport");
  if (vp) vp.lastAck = null;
}

let baseRestore = null;
function restoreBaseWindow() {
  if (baseRestore) return baseRestore;
  baseRestore = (async () => {
    const base = state.RING.baseSize;
    const S = (base && base.w) || state.P.w || 128;
    const H = (base && base.h) || state.P.h || S;
    const trace = state.RING.closeTrace || (state.RING.closeTrace = {});
    trace.baseBefore = window.innerWidth;
    // 窗口已经是基础尺寸：只让主进程复位 open/穿透标志，不再隐-缩-显闪一次。
    if (window.innerWidth === S && window.innerHeight === H) {
      state.RING.offset = { x: 0, y: 0 };
      applyWorldOffset();
      trace.resized = false;
      trace.shrinkAt = performance.now();
      await requestBloom(false);
      trace.restoredAt = performance.now();
      trace.baseAfter = window.innerWidth;
      resyncClosedWindow();
      return;
    }
    setWorldVisible(false);
    trace.hiddenAt = performance.now();
    await afterBloomPaint();
    // 隐藏到缩窗之间又被打开（快速双击/调试口）：新环还在，不能再缩窗。
    if (state.RING.open) {
      setWorldVisible(true);
      trace.aborted = true;
      return;
    }
    state.RING.offset = { x: 0, y: 0 };
    applyWorldOffset();
    try {
      trace.shrinkAt = performance.now();
      await requestBloom(false);
      await afterBloomPaint();
    } finally {
      setWorldVisible(true);
    }
    trace.resized = true;
    trace.restoredAt = performance.now();
    trace.baseAfter = window.innerWidth;
    resyncClosedWindow();
  })().finally(() => { baseRestore = null; });
  return baseRestore;
}

// 开环前解析真正的基础窗尺寸。不能只看 state.P.w（托盘换尺寸后可能还没 sync），
// 也不能直接看 window.innerWidth（closeRing 收拢到一半时窗口还是开花尺寸）。
// 主进程的 base 是唯一的「星环语义」基础窗：开花中保留开花前尺寸，关环后就是
// 当前宠物窗。旧写法拿 pet 尺寸去猜「是否正在开花」（比 stored 大 1.5 倍就沿用
// stored），宠物变大后 600 会被误判成开花窗、退回上一次的 160，关环时就被缩回去。
async function resolveBaseSize() {
  const stored = state.RING.baseSize;
  let live = null;
  try {
    if (window.petAPI && typeof window.petAPI.getMoveBounds === "function") {
      const r = await window.petAPI.getMoveBounds();
      const base = r && (r.base || r.pet || r.win);
      if (base && base.width > 0 && base.height > 0) live = { w: base.width, h: base.height };
    }
  } catch { /* 取不到就用已知值 */ }
  if (!live) return stored || { w: state.P.w || 128, h: state.P.h || 128 };
  return live;
}

function bloomPayload(open) {
  const S = state.P.w || 128;
  // 开/关都用开环前解析出的真实基础窗，避免 P.w 过期或正在开花时把开花尺寸当成基础窗。
  const base = state.RING.baseSize;
  const baseW = (base && base.w) || state.P.w || 128;
  const baseH = (base && base.h) || state.P.h || baseW;
  return {
    open,
    head: defaultHead(S),
    size: S,
    base: { x: state.P.x, y: state.P.y, w: baseW, h: baseH },
    // 渲染端自己发起的收口已经做完整套隐藏/缩窗/复位；宿主兜底收口没有，
    // 主进程收到这个标记后不再回发 ringReset。
    fromRenderer: !open,
  };
}

async function requestBloom(open) {
  const api = window.petAPI && window.petAPI.ringBloom;
  if (typeof api !== "function") {
    return {
      ok: true, mode: "compact", bounds: null,
      center: defaultHead(state.P.w || 128), slots: null,
      reason: "no-ipc", offset: { x: 0, y: 0 },
    };
  }
  try {
    return await api(bloomPayload(open));
  } catch {
    return { ok: false, mode: "compact", center: defaultHead(state.P.w || 128), slots: [], offset: { x: 0, y: 0 } };
  }
}

function buildLayout(now) {
  const catalog = resolveRingCatalog(state.config);
  const S = state.P.w || 128;
  return layoutRing({
    mode: state.RING.mode,
    size: S,
    center: state.RING.center || defaultHead(S),
    core: catalog.core,
    groups: catalog.groups,
    openGroup: state.RING.group,
    labels: ringLabels(state.config),
    now,
    hoverId: state.RING.hovered,
    reduced: !!state.reducedMotion,
  });
}

export async function openRing(opts = {}) {
  const now = performance.now();
  if (state.RING.open) {
    // 已经开着时再次请求「演示保持」：延长不被光标远离收走的窗口。
    // 否则 playAction 清掉 demoUntil 后，随后的 open 只返回 already，环会按远离规则收掉。
    if (opts.demo) {
      state.RING.demoUntil = now + Math.max(800, Number(opts.demoMs) || 3400);
      markRingAway(false);
    }
    return { ok: true, already: true };
  }
  if (!opts.ignoreCooldown && !cooldownOk(now)) return { ok: false, reason: "cooldown" };
  if (!opts.force && !canOpenNow()) return { ok: false, reason: "guard" };
  // 开环只保留一个窗口事务；普通关闭会同步收回 band，宿主强制收回也不会重发 IPC。
  dismissBubble({ reason: "ring-open" });
  if (state.DRIVES && state.DRIVES.approachActive) markApproachInterrupted();
  if (state.DRIVE && state.DRIVE.active) clearDrive("ring");
  // 先把星核亮起来再做窗口开花：双击的第一帧就有反馈，不留 ~100ms 空窗。
  state.RING.open = true;
  state.RING.preBloom = true;
  state.RING.phase = "arming";
  state.RING.mode = "full";
  state.RING.center = defaultHead(state.P.w || 128);
  state.RING.offset = { x: 0, y: 0 };
  state.RING.corePoint = null;
  state.RING.swapUntil = 0;
  clearSlotNodes();
  // 上一次关环还在缩窗：等它收完（restore 看到 open=true 会放弃缩窗），再开新环，
  // 否则 bloom(true) 和 bloom(false) 交错，窗口会在「开花/基础」之间来回跳。
  if (baseRestore) await baseRestore;
  // 开环前的真实窗口尺寸：关环按它回，别被渲染端可能过期的 P.w 或开花中的 innerWidth 带偏。
  state.RING.baseSize = await resolveBaseSize();
  preludeIgnition();
  const plan = await requestBloom(true);
  if (!plan || plan.ok === false) {
    state.RING.open = false;
    state.RING.preBloom = false;
    state.RING.phase = "closed";
    state.RING.corePoint = null;
    showRingLayer(false);
    // bloom 可能已经被主进程应用了一部分（IPC 错误但窗口已放大）：统一走收口。
    await restoreBaseWindow();
    return { ok: false, reason: "bloom" };
  }
  state.RING.preBloom = false;
  // bloom 期间用户已经关掉（点本体 / 连点）：窗口交给正在收的 closeRing 收口；
  // 若没有 closeRing 在跑（dispose/unbind），这里自己安全收起。
  if (!state.RING.open) {
    const closing = state.RING.phase === "closing";
    state.RING.corePoint = null;
    if (!closing) state.RING.phase = "closed";
    showRingLayer(false);
    if (!closing) await restoreBaseWindow();
    return { ok: false, reason: "closed" };
  }
  state.RING.mode = plan.mode || "full";
  state.RING.center = plan.center || defaultHead(state.P.w || 128);
  state.RING.offset = plan.offset || { x: 0, y: 0 };
  state.RING.visibleSlots = Array.isArray(plan.slots) ? plan.slots : null;
  state.RING.group = null;
  state.RING.hovered = null;
  state.RING.hoverSince = 0;
  state.RING.pressed = null;
  state.RING.flash = null;
  // 「悬停看名字」只在本会话第一次开环、且不是 compact 时出现（compact 里它会压住脸）。
  // compact 不算「看过」：等第一次真正开满环再教，否则贴边开一次就再也没提示了。
  // 提示等开场编排走完（约 240ms）再淡入，别和星核、轨道描边抢第一眼。
  if (!state.RING.hinted && plan.mode !== "compact") {
    state.RING.hintUntil = now + 1800;
    state.RING.hintFrom = now + 240;
    state.RING.hinted = true;
  } else {
    state.RING.hintUntil = 0;
    state.RING.hintFrom = 0;
  }
  state.RING.capture = null;
  // 首次引导演示：给一段不被「光标远离 / 空闲」收走的窗口，让用户看见环长什么样。
  state.RING.demoUntil = opts.demo ? now + Math.max(800, Number(opts.demoMs) || 3400) : 0;
  state.RING.cursorScreen = state.AWARE && state.AWARE.has
    ? { x: state.AWARE.px, y: state.AWARE.py }
    : null;
  state.RING.lastToggleAt = now;
  state.RING.idleSince = now;
  state.RING.awaySince = 0;
  // 收起 walk/dash 到循环 idle，再把手上的临时动作/张望收掉，让星环上的表情立即可点；
  // 精灵帧与微动作继续；不得因此设置 NAV.frozen。
  settleRingLocomotion();
  settleRingTransient();
  applyWorldOffset();
  showRingLayer(true);
  clearSlotNodes();
  const layout = buildLayout(now);
  state.RING.layout = layout;
  // 同一屏幕位置：full 的环心 - 头顶偏移在这里换算成开花窗坐标。
  placeRingCore(ringCorePoint(layout.mode, layout.center, state.P.w || 128));
  renderSlots(layout);
  flareRingCore();
  if (state.RING.cursorScreen) {
    const cur = cursorToWindow(state.RING.cursorScreen.x, state.RING.cursorScreen.y);
    hoverAt(cur.x, cur.y, now);
    syncRingIgnore(cur.x, cur.y);
  }
  if (state.RING.mode === "compact" && !state.quiet && !opts.silent && !state.RING.compactSaid) {
    state.RING.compactSaid = true;
    speak(COMPACT_LINE, { priority: "interaction", allowInRing: true, instant: true });
  }
  state.RING.phase = "open";
  markRingAway(false);
  return { ok: true, mode: state.RING.mode };
}

export async function closeRing(opts = {}) {
  if (!state.RING.open && !opts.forceRestore) return { ok: true, already: true };
  const now = performance.now();
  if (!opts.skipCooldown && !cooldownOk(now) && state.RING.open) return { ok: false, reason: "cooldown" };
  const closingLayout = state.RING.layout;
  state.RING.closeTrace = { at: now, hiddenAt: 0, shrinkAt: 0, restoredAt: 0, baseBefore: 0, baseAfter: 0, resized: false };
  state.RING.open = false;
  state.RING.group = null;
  state.RING.hovered = null;
  state.RING.hoverSince = 0;
  state.RING.hoverCandidate = null;
  state.RING.hoverCandidateAt = 0;
  state.RING.layout = null;
  state.RING.visibleSlots = null;
  state.RING.cursor = null;
  state.RING.cursorScreen = null;
  state.RING.capture = null;
  state.RING.pressed = null;
  state.RING.flash = null;
  state.RING.hintUntil = 0;
  state.RING.hintFrom = 0;
  state.RING.demoUntil = 0;
  state.RING.corePoint = null;
  state.RING.preBloom = false;
  state.RING.lastToggleAt = now;
  state.ringClosedAt = now;
  state.RING.phase = "closing";
  // 关环后的「回神」窗口：不许马上起步 / 抽微表情 / 起新的动作链。
  // 否则收起菜单的同一帧宠物就转身走或者抽一下，看起来像被菜单甩了一下。
  if (state.BEH) {
    state.BEH.micro = null;
    state.BEH.chain.length = 0;
    state.BEH.nextMicroAt = now + 1500;
    state.BEH.nextActionAt = Math.max(state.BEH.nextActionAt || 0, now + 1000);
  }
  if (state.ROAM) {
    state.ROAM.target = null;
    state.ROAM.nextAt = Math.max(state.ROAM.nextAt || 0, now + 1000);
  }
  // 关环不得调用 markApproachArrived。
  await retractRing(closingLayout);
  // 收拢期间被重新打开（调试口/快速连点）：别把新环藏掉、也别再缩窗。
  if (state.RING.open) return { ok: true, reopened: true };
  showRingLayer(false);
  markRingAway(false);
  // compact 时窗口本来就是基础尺寸：restoreBaseWindow 只复位主进程 open/穿透，
  // 不隐不缩。若窗口因异常仍停在开花尺寸，它也会补一次安全的缩窗。
  await restoreBaseWindow();
  state.RING.phase = "closed";
  return { ok: true };
}

export async function toggleRing(opts = {}) {
  if (state.RING.open) return closeRing(opts);
  return openRing(opts);
}

function flashSlot(slotId, text, tone = "ok", now = performance.now()) {
  state.RING.flash = { slotId, text, tone, at: now };
  state.RING.pressed = null;
  state.RING.hintUntil = 0;
}

function hostCommand(id) {
  if (id === "host:rest") {
    // 星环上的「休息」是用户明确的宿主指令：环已经打开（聊天/冻结/拖拽/弹跳都进不来），
    // 不能因为宠物正在张望或播一个临时动作就报「现在动不了」。
    const g = ringGuards();
    if (g.chatBeat || g.frozen || g.dragging || g.bouncing) return { ok: false, reason: "busy" };
    setState("sleep");
    return { ok: true };
  }
  if (id === "host:chat" || id === "host:notes" || id === "host:more") {
    if (window.petAPI && typeof window.petAPI.ringHost === "function") {
      window.petAPI.ringHost(id === "host:chat" ? "chat" : id === "host:notes" ? "notes" : "more");
    }
    return { ok: true, host: true };
  }
  return { ok: false, reason: "unknown" };
}

export function activateSlot(id, now = performance.now()) {
  if (!state.RING.open || !id) return { ok: false };
  // 用户一旦真的开始操作，演示就结束，环不再按演示时长自动收走。
  state.RING.demoUntil = 0;
  if (id.startsWith("group:")) {
    const gid = id.slice(6);
    state.RING.group = state.RING.group === gid ? null : gid;
    // 二级菜单是「换一圈」而不是重开：给新建槽位一个短的换位窗口，
    // 旧槽位在 ring-visual 里淡出，不会再出现「内环空 200ms 再长出来」。
    state.RING.swapUntil = performance.now() + 420;
    const group = resolveRingCatalog(state.config).groups.find((g) => g.id === gid);
    flashSlot(id, state.RING.group ? `${group && group.label || "展开"} · 选一个` : "收起来了", "ok", now);
    return { ok: true, group: state.RING.group };
  }
  if (id.startsWith("host:")) {
    const played = hostCommand(id);
    if (played.ok && id === "host:rest") noteInteract(now, "ring");
    if (played.ok) {
      const labels = ringLabels(state.config);
      const text = id === "host:rest" ? "睡一会儿" : id === "host:more" ? "打开菜单" : `打开${labels[id] || "面板"}`;
      flashSlot(id, text, "ok", now);
      // 先让圆盘和标签亮一下，再把环收掉；宿主动作本身是开面板/睡觉。
      setTimeout(() => { if (state.RING.open) void closeRing({ skipCooldown: true }); }, HOST_CLOSE_DELAY_MS);
    } else {
      flashSlot(id, FAIL_TEXT[played.reason] || "现在不行", "fail", now);
    }
    return played;
  }
  if (noteOverstim(now)) {
    refuseOverstim(now);
    flashSlot(id, FAIL_TEXT.overstim, "fail", now);
    return { ok: false, reason: "overstim" };
  }
  let played = act({ source: "ring", kind: "play", actionHint: id, explicit: true });
  if (played && !played.ok && played.reason === "busy" && settleRingTransient()) {
    // 开环后若又被自动动作/张望占了状态，用户明确点的表情优先：
    // 先把临时状态收成 idle 再走一次正常仲裁（仍尊重冷却/状态存在/过刺激）。
    played = act({ source: "ring", kind: "play", actionHint: id, explicit: true });
  }
  if (played && played.ok) {
    noteInteract(now, "ring");
    flashSlot(id, "接住了", "ok", now);
  } else {
    flashSlot(id, FAIL_TEXT[played && played.reason] || "这个还不行", "fail", now);
  }
  return played;
}

export function hitRingAt(x, y) {
  if (!state.RING.open || !state.RING.layout) return null;
  return hitTest(state.RING.layout, x, y);
}

export function pointInPetWorld(x, y) {
  const S = state.P.w || 128;
  const off = state.RING.offset || { x: 0, y: 0 };
  return x >= off.x && y >= off.y && x < off.x + S && y < off.y + S;
}

function cursorToWindow(screenX, screenY) {
  const off = state.RING.offset || { x: 0, y: 0 };
  return { x: screenX - (state.P.x - off.x), y: screenY - (state.P.y - off.y) };
}

export function stepRing(now) {
  if (!state.RING.open) return;
  // 只有 phase==="open" 才是可交互态：arming/closing 期间不重建槽位、不结算悬停。
  if (state.RING.phase !== "open") return;
  if (state.RING.preBloom) return;
  const layout = buildLayout(now);
  state.RING.layout = layout;
  // 悬停不能只在 mousemove 时结算：80ms 防抖期间鼠标停住就再没有事件，
  // 结果圆盘永远不亮。这里每帧用最近一次指针位置续算，标签也才有机会出现。
  if (state.RING.cursorScreen) {
    const cur = cursorToWindow(state.RING.cursorScreen.x, state.RING.cursorScreen.y);
    hoverAt(cur.x, cur.y, now);
    syncRingIgnore(cur.x, cur.y);
  }
  renderSlots(layout);
  if (state.ringEl) state.ringEl.classList.toggle("has-hover", !!state.RING.hovered);

  if (state.RING.hovered && state.AWARE) {
    const slot = layout.slots.find((s) => s.id === state.RING.hovered);
    if (slot) {
      const dx = slot.x - layout.center.x;
      const dy = slot.y - layout.center.y;
      const len = Math.hypot(dx, dy) || 1;
      state.AWARE.tgx = Math.max(-1, Math.min(1, dx / len));
      state.AWARE.tgy = Math.max(-1, Math.min(1, dy / len));
    }
  }

  // 演示窗口内不按「光标远离 / 无悬停」收环：首次引导时用户的手不一定在宠物附近，
  // 自动收走会让「这是星环」的演示变成闪一下。用户一操作 activateSlot 会提前结束演示。
  if (now >= (state.RING.demoUntil || 0)) {
    const cur = cursorToWindow(state.AWARE.px || 0, state.AWARE.py || 0);
    const away = outsideDistance(layout, cur.x, cur.y);
    // 离开环就先变暗（退场预告），再按远近决定收起延迟：不要让环「愣住」。
    markRingAway(away > 24);
    if (away > AUTO_CLOSE_PAD) {
      if (!state.RING.awaySince) state.RING.awaySince = now;
      // 甩得很远就快速收（450ms），只是慢慢移开才等 1.2s：前者别让人以为环卡住了。
      const waitMs = away > AUTO_CLOSE_FAR_PAD ? AUTO_CLOSE_FAR_MS : AUTO_CLOSE_AWAY_MS;
      if (now - state.RING.awaySince >= waitMs) {
        // 下钻时先退回主环，再远离才收环；一次甩鼠标不该直接把环收掉。
        if (state.RING.group) { state.RING.group = null; state.RING.awaySince = now; }
        else void closeRing({ skipCooldown: true });
      }
    } else {
      state.RING.awaySince = 0;
    }
    if (state.RING.hovered) state.RING.idleSince = now;
    else if (state.RING.idleSince && now - state.RING.idleSince >= AUTO_CLOSE_IDLE_MS) {
      void closeRing({ skipCooldown: true });
    }
  }
}

function hoverAt(x, y, now = performance.now()) {
  const hit = hitRingAt(x, y);
  const next = hit ? hit.id : null;
  // 防抖计时必须挂在「候选」上，不能挂在已生效的 hovered 上：
  // 每帧续算时 hovered 仍是旧值，会把 candidateAt 每帧重置，hover 永远到不了。
  if (next !== state.RING.hoverCandidate) {
    state.RING.hoverCandidate = next;
    state.RING.hoverCandidateAt = now;
    if (!next) { state.RING.hovered = null; state.RING.hoverSince = 0; }
  }
  if (next && now - (state.RING.hoverCandidateAt || 0) >= HOVER_MS) {
    if (state.RING.hovered !== next) {
      state.RING.hovered = next;
      state.RING.hoverSince = now;
      state.RING.idleSince = now;
      state.RING.hintUntil = 0;
    }
  }
  return next;
}

function syncRingIgnore(clientX, clientY) {
  const hitSat = !!hitRingAt(clientX, clientY);
  const inPet = pointInPetWorld(clientX, clientY);
  const capture = hitSat || inPet;
  if (state.RING.capture === capture) return;
  state.RING.capture = capture;
  if (window.petAPI && window.petAPI.applyClickThrough) {
    window.petAPI.applyClickThrough(!capture);
  }
}

export function ringState() {
  const catalog = resolveRingCatalog(state.config);
  return {
    open: !!state.RING.open,
    phase: state.RING.phase || "closed",
    mode: state.RING.mode,
    offset: { ...(state.RING.offset || { x: 0, y: 0 }) },
    center: { ...(state.RING.center || { x: 0, y: 0 }) },
    base: { x: state.P.x, y: state.P.y, w: state.P.w, h: state.P.h },
    hovered: state.RING.hovered,
    group: state.RING.group,
    capture: state.RING.capture,
    flash: state.RING.flash ? { ...state.RING.flash } : null,
    pressed: state.RING.pressed,
    slots: (state.RING.layout && state.RING.layout.slots || []).map((s) => ({
      id: s.id, kind: s.kind, ring: s.ring, x: Math.round(s.x), y: Math.round(s.y), angle: s.angle,
    })),
    core: catalog.core,
    groups: catalog.groups.map((g) => ({ id: g.id, label: g.label, actions: g.actions.slice() })),
    ringOnDoubleClick: state.ringOnDoubleClick !== false,
    closedAt: state.ringClosedAt || 0,
    // 关花窗的时序取证：hiddenAt → shrinkAt → restoredAt（均为 performance.now）。
    // 门禁断言「先合成透明帧，再缩窗」，别让 setBounds 抢在隐藏前面。
    closeTrace: state.RING.closeTrace ? { ...state.RING.closeTrace } : null,
    approachActive: !!(state.DRIVES && state.DRIVES.approachActive),
    approachLegEndedAt: state.DRIVES ? state.DRIVES.approachLegEndedAt : 0,
    roamTarget: state.ROAM && state.ROAM.target ? { ...state.ROAM.target } : null,
  };
}

export async function ringDebug(name, opts = {}) {
  if (name === "open") {
    return openRing({
      force: opts.force !== false,
      silent: !!opts.silent,
      ignoreCooldown: true,
      // 门禁/取证需要「按住不自动收」：只用演示窗口，不改变产品的远离收环规则。
      demo: opts.demo === true,
      demoMs: opts.demoMs,
    });
  }
  if (name === "close") return closeRing({ skipCooldown: true, forceRestore: true });
  if (name === "toggle") return toggleRing({ force: true });
  if (name === "hover" && opts.id) {
    state.RING.hovered = opts.id;
    state.RING.hoverSince = performance.now() - (opts.holdMs || 200);
    return { ok: true, hovered: opts.id };
  }
  if (name === "play" && opts.id) return activateSlot(opts.id);
  if (name === "state") return ringState();
  return { ok: false, reason: "unknown" };
}

let ringResizeHandler = null;
let ringMoveHandler = null;
let ringDownHandler = null;
let ringUpHandler = null;
let ringClickHandler = null;

function ringWindowOrigin() {
  const off = state.RING.offset || { x: 0, y: 0 };
  return { x: (state.P.x || 0) - off.x, y: (state.P.y || 0) - off.y };
}

export function bindRing() {
  if (state.ringBound) return;
  resetRingState();
  state.ringEl = document.getElementById("ring");
  state.ringOrbitEl = document.getElementById("ringOrbit");
  state.ringSlotsEl = document.getElementById("ringSlots");
  state.ringLabelEl = document.getElementById("ringLabel");
  state.ringHintEl = document.getElementById("ringHint");
  state.ringCoreEl = document.getElementById("ringCore");
  state.petWorld = document.getElementById("petWorld") || state.stageEl;
  if (state.ringOrbitEl) {
    ringResizeHandler = () => {
      const w = state.ringEl ? state.ringEl.clientWidth : window.innerWidth;
      const h = state.ringEl ? state.ringEl.clientHeight : window.innerHeight;
      state.ringOrbitEl.setAttribute("viewBox", `0 0 ${w} ${h}`);
      state.ringOrbitEl.setAttribute("width", String(w));
      state.ringOrbitEl.setAttribute("height", String(h));
    };
    ringResizeHandler();
    window.addEventListener("resize", ringResizeHandler);
  }
  if (state.ringEl) {
    // 监听必须挂在 window，而不是 #ring：环本身 pointer-events:none，
    // 空白区的 mousemove 根本不会落到它身上，卫星就永远没机会被悬停/捕获。
    ringMoveHandler = (e) => {
      if (!state.RING.open) return;
      const origin = ringWindowOrigin();
      state.RING.cursor = { x: e.clientX, y: e.clientY };
      state.RING.cursorScreen = { x: e.clientX + origin.x, y: e.clientY + origin.y };
      hoverAt(e.clientX, e.clientY);
      syncRingIgnore(e.clientX, e.clientY);
    };
    ringDownHandler = (e) => {
      if (!state.RING.open) return;
      const btn = e.target && e.target.closest && e.target.closest(".ring-sat");
      if (btn && btn.dataset.id) state.RING.pressed = btn.dataset.id;
    };
    ringUpHandler = () => { state.RING.pressed = null; };
    ringClickHandler = (e) => {
      if (!state.RING.open) return;
      const btn = e.target && e.target.closest && e.target.closest(".ring-sat");
      if (btn && btn.dataset.id) {
        e.preventDefault();
        e.stopPropagation();
        activateSlot(btn.dataset.id);
      }
    };
    window.addEventListener("mousemove", ringMoveHandler, true);
    window.addEventListener("mousedown", ringDownHandler, true);
    window.addEventListener("mouseup", ringUpHandler, true);
    window.addEventListener("click", ringClickHandler, true);
  }
  window.petAPI && window.petAPI.onPetCmd && window.petAPI.onPetCmd((c) => {
    if (!state.ringBound || !c || !c.type) return;
    if (c.type === "ring") {
      if (c.open === false) void closeRing({ skipCooldown: true, forceRestore: true });
      else void openRing({ force: true, silent: !!c.silent });
      return;
    }
    if (c.type === "ringDebug") void ringDebug(c.name, c.opts || {});
    if (c.type === "ringReset") {
      // 宿主兜底缩窗（渲染端没走完/卡住）后，强制把渲染端的尺寸、世界层和位置
      // 对齐到主进程刚缩到的基础窗，避免「窗口 160、宠物还按 286 画」只露左上角。
      // 这里必须强制关：主进程已经按「环已收」缩了窗，渲染端若还保持 open 就会
      // 在 160 窗里继续用开花布局。之后用户重新开环会再走 bloom(true) 重新展开。
      state.RING.open = false;
      state.RING.phase = "closed";
      state.RING.layout = null;
      state.RING.offset = { x: 0, y: 0 };
      state.RING.preBloom = false;
      state.RING.baseSize = null;
      showRingLayer(false);
      setWorldVisible(true);
      const b = c.base || null;
      state.P.w = (b && b.width) || window.innerWidth;
      state.P.h = (b && b.height) || window.innerHeight;
      if (b && Number.isFinite(b.x)) state.P.x = state.P.tx = b.x;
      if (b && Number.isFinite(b.y)) state.P.y = state.P.ty = b.y;
      applyWorldOffset();
      resetPointerSync();
    }
  });
  state.ringBound = true;
}

function unbindRing() {
  if (!state.ringBound) return;
  state.ringBound = false;
  if (ringResizeHandler) window.removeEventListener("resize", ringResizeHandler);
  if (ringMoveHandler) window.removeEventListener("mousemove", ringMoveHandler, true);
  if (ringDownHandler) window.removeEventListener("mousedown", ringDownHandler, true);
  if (ringUpHandler) window.removeEventListener("mouseup", ringUpHandler, true);
  if (ringClickHandler) window.removeEventListener("click", ringClickHandler, true);
  ringResizeHandler = ringMoveHandler = ringDownHandler = ringUpHandler = ringClickHandler = null;
  clearSlotNodes();
  resetRingState();
}

/** 宿主能力槽：生命周期交给 state.kernel.capabilities；第三方不能注册。 */
export function createRingCapability() {
  return {
    id: "ring.host",
    disabled: false,
    setup() { bindRing(); },
    step(frame) { stepRing(frame && frame.now); },
    dispose() { unbindRing(); },
    open: openRing,
    close: closeRing,
    toggle: toggleRing,
    activate: activateSlot,
    hitTest: hitRingAt,
    state: ringState,
    debug: ringDebug,
  };
}

export { COMPACT_LINE };
