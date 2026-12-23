// runtime/pointer.js — 鼠标感知、能力安装与系统状态条。

import { state, wantCfg } from "./state.js";
import { buildChain, feelWarm, microCfg, noteInteract, pickMicro, roamCfg, spawnFx, startRoam, stepMicro, wantsApproach } from "./behavior.js";
import { microAllowed } from "../../../dist/vendor/renderer/pet-policy.js";
import { ringAwaitingPose } from "../capabilities/ring-liveness.js";
import { dismissBubble, pick, placeFramedBubble, speak } from "./bubble.js";
import { boredomWants, driveParams, isWithdrawnNow, markApproachStart, noteInteraction, sayIdle, shouldSuppressRush } from "./drives.js";
import { approachTarget } from "../../../dist/vendor/renderer/pet-roam.js";
import { chooseApproachGait as modelChoose } from "./drive-model.js";
import { captureGhostPixels, render } from "./frame.js";
import { canInterrupt, setState } from "./machine.js";
import { noteLocal } from "./action-lifecycle.js";
import { clamp } from "../../../dist/vendor/renderer/pet-render-util.js";
import { act, maybeSelfAction } from "./intent.js";
import { findActionByState } from "../../../dist/vendor/renderer/pet-action-catalog.js";

export function logAware(name) {
  state.AWARE.events.push(name);
  while (state.AWARE.events.length > 24) state.AWARE.events.shift();
}

export function stepAwareness(now, dt) {
  // 与帧率无关的平滑系数；关掉开关时目标归零，视线自然回正而不是僵住
  const k = Math.min(1, 0.10 * dt / 16.67);
  const ax = state.awareOn ? state.AWARE.tgx : 0;
  const ay = state.awareOn ? state.AWARE.tgy : 0;
  const ap = state.awareOn ? state.AWARE.tprox : 0;
  state.AWARE.gazeX += (ax - state.AWARE.gazeX) * k;
  state.AWARE.gazeY += (ay - state.AWARE.gazeY) * k;
  state.AWARE.prox += (ap - state.AWARE.prox) * k;
  if (!state.awareOn || state.reducedMotion) return;
  if (!state.AWARE.has) return;
  // 对话中只保留连续视线，不触发欢呼/张望/打招呼这类目录动作。
  if (state.chatBeat) return;
  const c = wantCfg("aware");
  const stillMs = now - state.AWARE.lastMoveAt;
  const free = state.state === "idle" && !state.P.dragging && !state.P.bouncing && !state.pressing;
  // v20：兑现游动期间排队的惊喜。只在站定 280ms 后触发（让 arriveRoam 的动作
  // 先落稳），且 2s 内有效，避免很久以前的接近突然冒出来。优先级高于好奇张望。
  if (state.awarenessModel.shouldDeferredRush({
    free, pendingRushAt: state.AWARE.pendingRushAt, now, stillMs,
    lastSurpriseAt: state.AWARE.lastSurpriseAt, cfg: c
  })) {
    state.AWARE.pendingRushAt = 0;
    if (shouldSuppressRush(now)) { logAware("rush-suppressed"); return; }
    reactRush(now);
    logAware("rush-deferred");
    return;
  }
  runCurious(now);
  runNudge(now);
}

function runCurious(now, force = false) {
  if (state.RING && state.RING.open) return false;
  if (!force && state.state === "idle" && !state.quiet && !state.NAV.frozen
    && !state.P.dragging && !state.P.bouncing && !state.pressing
    && boredomWants(now).approach) return false; // 靠近优先，仅在本拍真可能靠近时让路
  const c = wantCfg("aware");
  const stillMs = now - state.AWARE.lastMoveAt;
  const free = state.state === "idle" && !state.P.dragging && !state.P.bouncing && !state.pressing;
  if (!force && !state.awarenessModel.shouldCurious({
    free, stillMs, now, lastCuriousAt: state.AWARE.lastCuriousAt, cfg: c,
  })) return false;
  state.AWARE.lastCuriousAt = now;
  const side = state.AWARE.gazeX >= 0 ? "look_right" : "look_left";
  setState(side, { silent: true });
  const arr = state.lines[side] || state.lines.idle || [];
  if (!state.quiet && arr.length) sayIdle("aware", () => pick(arr));
  spawnFx("note", 2);
  logAware("curious");
  return true;
}

function runNudge(now, force = false) {
  if (state.RING && state.RING.open) return false;
  if (!force && state.state === "idle" && !state.quiet && !state.NAV.frozen
    && !state.P.dragging && !state.P.bouncing && !state.pressing
    && boredomWants(now).approach) return false; // 靠近优先，仅在本拍真可能靠近时让路
  const c = wantCfg("aware");
  const stillMs = now - state.AWARE.lastMoveAt;
  const free = state.state === "idle" && !state.P.dragging && !state.P.bouncing && !state.pressing;
  if (!force && !state.awarenessModel.shouldNudge({
    free, prox: state.AWARE.prox, stillMs, now, lastNudgeAt: state.AWARE.lastNudgeAt, cfg: c, rnd: Math.random(),
  })) return false;
  state.AWARE.lastNudgeAt = now;
  setState("greet", { silent: true });
  const arr = state.lines.greet || state.lines.idle || [];
  if (!state.quiet && arr.length) sayIdle("aware", () => pick(arr));
  spawnFx("star", 3);
  logAware("nudge");
  return true;
}

export function stepBehavior(now, dt) {
  // 统一归零：即使关掉灵动开关，POSE 也不会残留上一帧的形变
  for (const k in state.POSE) state.POSE[k] = 0;
  const c = microCfg();
  const microOff = !state.microOn || c.enabled === false;
  // 微表情只给站定待机：移动/动作播放只由帧素材表达（2026-12-05 收口）。
  const microOk = !microOff && microAllowed({
    microOn: state.microOn,
    reducedMotion: state.reducedMotion,
    playingActionId: state.playingActionId,
    chatBeat: state.chatBeat,
    dragging: state.P.dragging,
    ringOpen: !!(state.RING && state.RING.open),
    ringClosedAgoMs: state.ringClosedAt ? performance.now() - state.ringClosedAt : Infinity,
    state: state.state,
  });
  if (!microOk) state.BEH.micro = null;
  if (microOff) {
    state.BEH.micro = null;
  } else {
    const bored = state.DRIVES.boredom >= 0.5;
    if (microOk) stepMicro(now);

    const hour = new Date().getHours();
    const qh = c.quietHours || [23, 6];
    const night = hour >= qh[0] || hour < qh[1];

    // idle 时按节奏插入 1~3 个原子动作连播：单向序列 + 不重复 + 排除镜像动作。
    // 对话中保持几乎静止，不跑 look/cheer 这类目录动作链。
    // 空拍期间（state.BEH.seam）不插新链：那一拍就是给上一拍收势的，插了就没缝了。
    if (!state.RING?.open && !state.chatBeat && state.state === "idle" && !state.BEH.seam && !state.NAV.frozen && !state.BEH.chain.length && now >= state.BEH.nextActionAt && !state.P.dragging && !state.P.bouncing) {
      // 先让 DLC/基础目录里的自主内容自己发生；发生了就不再叠基础动作链。
      // 没有匹配项（旧包/低无聊/全部冷却）时退回原来的 1~3 个原子动作。
      if (!maybeSelfAction(now)) {
        let prefer = null;
        if (night && Math.random() < 0.4) prefer = "sink";
        else if (bored && Math.random() < 0.5) prefer = Math.random() < 0.5 ? "look_left" : "look_right";
        const wantSpeak = Math.random() > 0.4;
        const first = buildChain(now, prefer);
        if (first) {
          // 基础链首拍也进 act：能映射到目录动作的就记一次 ActionResult/反馈，
          // 映射不到（sink 等）才退回 setState。链的后续拍仍由 frame.js 推进。
          const action = findActionByState(state.config.actions || [], first);
          let played = false;
          if (action) {
            const r = act({
              source: "self", kind: "play", actionHint: action.id,
              state: first, chain: true, explicit: false, silent: true, instant: true,
            });
            played = !!(r && r.ok);
            if (played && wantSpeak) {
              const arr = state.lines[first] || [];
              if (arr.length) sayIdle("solitude", () => pick(arr));
            }
          }
          if (!played) setState(first, { silent: !wantSpeak, speakKind: "solitude" });
        }
        if (night && Math.random() < 0.3) spawnFx("zzz", 3);
      }
    }
    if (!state.RING?.open && !state.chatBeat && state.state === "idle" && !state.NAV.frozen
      && !state.P.dragging && !state.P.bouncing && !state.pressing
      && boredomWants(now).approach) {
      startApproach(now);
    }
    if (microOk && !state.BEH.micro && now >= state.BEH.nextMicroAt) pickMicro(now);
  }
  // 想拍：连续一点点轻活（微摆），不是循环目录动作、点头加载条。减动时保持静止。
  if (state.chatBeat === "thinking" && !state.reducedMotion && !microOff) {
    const t = now / 1000;
    state.POSE.lean += Math.sin(t * 1.15) * 0.16;
    state.POSE.nod += Math.sin(t * 0.9) * 0.08;
  }
  // 开环待命：精灵帧与微动作继续，呼吸略加强，看起来在等而不是被禁用。
  if (state.RING && state.RING.open && !state.reducedMotion && !microOff) {
    const pose = ringAwaitingPose(now);
    state.POSE.puff += pose.puff;
    state.POSE.lean += pose.lean;
  }
}

function startApproach(now, force = false) {
  if (state.RING && state.RING.open) return false;
  if (now - (state.ringClosedAt || 0) < 1000) return false;   // 关环回神期不主动靠近

  if (state.chatBeat || state.quiet || state.NAV.frozen || state.P.dragging || state.pressing) return false;
  if (state.reducedMotion) return false;
  if (!force && state.state !== "idle") return false;
  if (state.DRIVES.postChatUntil > now) return false;
  const p = driveParams();
  if (!p) return false;
  if (isWithdrawnNow()) return false;
  if (now - state.DRIVES.lastApproachAt < p.boredom.approachCooldownMs) return false;
  if (!force && !wantsApproach(now)) return false;

  const hasCursor = !!state.AWARE.has;
  const gaze = hasCursor ? state.AWARE.gazeX : 0;
  const dir = Math.abs(gaze) < 0.05 ? (Math.random() < 0.5 ? -1 : 1) : Math.sign(gaze);
  const cx = state.P.x + state.P.w / 2;
  const cy = state.P.y + state.P.h / 2;
  const dist = hasCursor ? Math.hypot(state.AWARE.px - cx, state.AWARE.py - cy) : 0;
  const w = state.P.work;
  // 漫游关掉时只「张望」不走路：靠近仍然发生，但不偷偷违反运动开关。
  const roamEnabled = state.roamOn !== false && roamCfg().enabled !== false;
  // 无光标只张望，不把 dist 当成 Infinity 走到空处；强制口仍可在「有光标但已很近」时走路。
  const gait = modelChoose({
    hasCursor,
    dist: (force && hasCursor) ? Number.POSITIVE_INFINITY : dist,
    walkPx: p.boredom.approachWalkPx,
    roamEnabled,
    hasWork: !!w,
  });

  if (gait !== "walk") {
    noteLocal("arrive", dir < 0 ? "look_left" : "look_right");   // 到站探头：本地微反应
    setState(dir < 0 ? "look_left" : "look_right", { silent: true });
    sayIdle("solitude", () => (state.lines.idle && state.lines.idle.length ? pick(state.lines.idle) : ""));
    state.DRIVES.lastApproachAt = now;
    logAware("approach-look");
    return true;
  }

  // 朝光标走、停在它旁边（不是「朝那个方向挪一小段」）：落点由 goal 算，
  // 距离预算仍是 behaviors.drives.boredom.approachWalkPx。
  const target = hasCursor
    ? approachTarget({
      work: w,
      size: { width: state.P.w, height: state.P.h },
      pos: { x: state.P.x, y: state.P.y },
      cursor: { x: state.AWARE.px, y: state.AWARE.py },
      cursorDist: dist,
      gapPx: Math.max(48, state.P.w * 0.45),
      walkPx: p.boredom.approachWalkPx,
    })
    : { x: clamp(cx + dir * 90, w.x + 12, w.x + w.width - state.P.w - 12),
        y: clamp(state.P.y, w.y, w.y + w.height - state.P.h) };
  state.ROAM.goal = { kind: "approach", reason: "cursor", target };
  state.ROAM.target = target;
  state.ROAM.legTime = 0;
  state.ROAM.dashAt = 0;
  state.walkDir = dir;
  setState("walk", { silent: true });
  markApproachStart(now);
  logAware("approach-walk");
  return true;
}

export function invokeCap(kind, method, frame) {
  const cap = state.kernel.capabilities.get(kind);
  if (!cap || cap.disabled) return;
  if (typeof cap[method] !== "function") return;
  try {
    cap[method](frame);
  } catch (err) {
    cap.disabled = true;
    const msg = `[cap] ${kind}.${method} 失败，已停用：${err && err.message ? err.message : err}`;
    console.warn(msg, err);
    if (window.petAPI.hostLog) window.petAPI.hostLog(msg);
  }
}

export function placeViewport(snap) {
  if (!state.petLayer) return;
  if (snap && snap.kind === "framed") {
    const w = state.P.w || 128, h = state.P.h || 128;
    state.petLayer.classList.add("content-anchored");
    state.petLayer.style.left = snap.offset.x + "px";
    state.petLayer.style.top = snap.offset.y + "px";
    state.petLayer.style.width = w + "px";
    state.petLayer.style.height = h + "px";
    if (state.bubbleEl && state.bubbleEl.classList.contains("show")) {
      placeFramedBubble(state.bubbleEl.getBoundingClientRect().height);
    }
  } else {
    state.petLayer.classList.remove("content-anchored");
    state.petLayer.style.left = "";
    state.petLayer.style.top = "";
    state.petLayer.style.width = "";
    state.petLayer.style.height = "";
    if (state.bubbleEl) {
      state.bubbleEl.classList.remove("framed-up");
      state.bubbleEl.style.left = "";
      state.bubbleEl.style.top = "";
      state.bubbleEl.style.width = "";
    }
  }
}

export function bindDisplayMetrics() {
  if (!window.petAPI.onDisplayMetrics) return;
  window.petAPI.onDisplayMetrics((info) => {
    const v = state.kernel.capabilities.get("viewport");
    if (!v || v.disabled) return;
    const areas = (info && info.displays) || [info && info.work, info && info.primary].filter(Boolean);
    state.displayAreas = Array.isArray(areas) ? areas.filter(Boolean) : [];
    const workNear = (info && (info.work || info.primary)) || state.P.work;
    const sx = state.P.w || 128, sy = state.P.h || 128;
    if (v.kind === "framed") {
      const wa = (info && info.primary) || workNear;
      if (!wa) return;
      v.work = wa;
      state.P.work = wa;
      try { v.setup(v.ctx, { pos: v.pos, work: wa, size: v.size || { width: sx, height: sy } }); }
      catch (err) { if (window.petAPI.hostLog) window.petAPI.hostLog(`[viewport] framed 屏幕变化失败：${err && err.message ? err.message : err}`); }
      return;
    }
    const onSome = areas.some((a) =>
      state.P.x >= a.x - sx && state.P.x < a.x + a.width && state.P.y >= a.y - sy && state.P.y < a.y + a.height);
    if (!onSome && workNear && window.PetViewport) {
      const c = window.PetViewport.clampPos({ x: state.P.x, y: state.P.y }, workNear, { width: sx, height: sy });
      state.P.x = state.P.tx = c.x; state.P.y = state.P.ty = c.y;
      v.moveTo(c.x, c.y);
      state.P.work = workNear;
      v.work = workNear;
    } else if (areas.length) {
      const nearest = areas.find((a) =>
        state.P.x >= a.x - sx && state.P.x < a.x + a.width && state.P.y >= a.y - sy && state.P.y < a.y + a.height) || workNear;
      if (nearest) { state.P.work = nearest; v.work = nearest; }
    }
  });
}

export async function installRendererCapabilities(init) {
  const api = window.petAPI;
  const host = {
    window: {
      setPos: (x, y) => api.setPos(x, y),
      setFrame: (b) => api.setFrame ? api.setFrame(b) : { ok: false, moved: false, dx: 0, dy: 0 },
      getWorkArea: () => api.getMoveBounds(),
      show: () => api.showWindow && api.showWindow(),
      hide: () => api.hideWindow && api.hideWindow(),
      setIgnoreMouse: (v) => api.applyClickThrough(v)
    },
    clock: { now: () => Date.now() },
    input: { onPointer: (cb) => api.onGlobalPointer(cb) },
    perf: {
      report: (sample) => api.reportFps(sample.fps, sample.seq, sample.micro, sample.aware, sample.pos, sample.extra),
      ghost: (payload) => api.reportGhost && api.reportGhost(payload)
    },
    log: (msg) => { console.warn(msg); if (api.hostLog) api.hostLog(String(msg)); }
  };
  const capCtx = { host, capabilities: state.kernel.capabilities };
  let kind = "windowed";
  try {
    const raw = api.getViewportKind ? await api.getViewportKind() : "windowed";
    kind = window.PetViewport.resolveViewportKind({ explicit: raw });
  } catch (err) {
    host.log(`[viewport] 读取实现名失败，保持 windowed：${err && err.message ? err.message : err}`);
    kind = "windowed";
  }
  let viewport = window.PetViewport.createViewport(kind);
  // 画布边长是宠物基础窗尺寸；base 区分“600 的自定义大小”和 framed/开花时的工作区窗口。
  const baseSize = init.base || init.win;
  const petW = baseSize && baseSize.width > 0 ? Math.round(baseSize.width) : 128;
  const petH = baseSize && baseSize.height > 0 ? Math.round(baseSize.height) : 128;
  const initArg = {
    pos: { x: init.win.x, y: init.win.y },
    work: init.work,
    size: { width: petW, height: petH }
  };
  try {
    viewport.setup(capCtx, initArg);
  } catch (err) {
    host.log(`[viewport] ${kind} setup 失败：${err && err.message ? err.message : err}`);
    if (kind === "framed") {
      viewport = window.PetViewport.createViewport("windowed");
      viewport.setup(capCtx, initArg);
    } else {
      throw err;
    }
  }
  const rendererCap = window.PetRenderer.createRenderer({
    place: placeViewport,
    draw: (frame) => render(frame.now, frame.dt),
    captureGhost: captureGhostPixels
  });
  const telemetry = window.PetTelemetry.createTelemetry();
  state.kernel.capabilities.register("viewport", viewport);
  state.kernel.capabilities.register("renderer", rendererCap);
  state.kernel.capabilities.register("telemetry", telemetry);
  rendererCap.setup(capCtx);
  telemetry.setup(capCtx);
  bindDisplayMetrics();
  window.__petTelemetry = telemetry;
  window.__petViewport = viewport;
}

// 入场 / 离场：扩展现有 stage 动画，不新建一套系统。
// 手动启动落地、登录项轻声淡入、隐藏先招手再缩淡、退出蜷起后淡出。
export function playStageAnim(kind) {
  const el = state.stageEl;
  if (!el) return;
  clearTimeout(state.stageAnimTimer);
  el.classList.remove("entering", "leaving", "launch", "login", "quit", "reduced");
  // 强制回流：连续两次显示/隐藏时，动画必须从头播，而不是沿用上一轮的末帧。
  void el.offsetWidth;

  if (kind === "leave" || kind === "quit") {
    state.lastLeaveAt = Date.now();
    dismissBubble({ reason: kind });
    if (kind === "quit") {
      // 退出是终态，直接蜷起，不再让优先级仲裁把睡眠拦回去。
      setState("sleep", { silent: true });
      if (!state.quiet) speak("晚安", { priority: "interaction", force: true });
    } else if (!state.reducedMotion && canInterrupt(state.state, "greet")) {
      setState("greet", { silent: true });
    }
    const apply = () => {
      el.classList.add("leaving");
      if (kind === "quit") el.classList.add("quit");
      if (state.reducedMotion) el.classList.add("reduced");
    };
    // 隐藏先招手 240ms，再缩淡 260ms；主进程等 520ms 后 hide。
    if (kind === "leave" && !state.reducedMotion) state.stageAnimTimer = setTimeout(apply, 240);
    else apply();
    return;
  }

  state.lastEnterAt = Date.now();
  const variant = kind === "launch" || kind === "login" ? kind : "enter";
  el.classList.add("entering");
  if (variant !== "enter") el.classList.add(variant);
  if (state.reducedMotion) el.classList.add("reduced");

  if (variant === "launch" && !state.reducedMotion) {
    if (canInterrupt(state.state, "land")) setState("land", { silent: true });
    state.stageAnimTimer = setTimeout(() => {
      el.classList.remove("entering", "launch", "reduced");
      if (canInterrupt(state.state, "greet")) setState("greet", { silent: true });
    }, 500);
    return;
  }
  if (variant === "login") {
    state.stageAnimTimer = setTimeout(() => el.classList.remove("entering", "login", "reduced"), 180);
    return;
  }
  // 托盘显示恢复：放大 + 淡入，同时打招呼；减少动态时只做 120ms 淡入。
  if (canInterrupt(state.state, "greet")) setState("greet", { silent: true });
  state.stageAnimTimer = setTimeout(() => el.classList.remove("entering", "reduced"), 320);
}

// ---------- 系统状态联动 ----------
export function onSysStats(s) {
  if (!s) return;
  const off = !!s.off;
  const mon = (state.config.behaviors && state.config.behaviors.systemMonitor) || {};
  if (!off && state.sys.hud && state.sys.monitor) {
    const mem = s.mem == null ? "--" : s.mem + "%";
    const disk = s.disk == null ? "--" : s.disk + "%";
    state.hudEl.textContent = `CPU ${s.cpu}% · 内存 ${mem} · 磁盘 ${disk}${s.busy ? " · 忙" : ""}`;
    state.hudEl.classList.add("show");
    state.hudEl.classList.toggle("busy", !!s.busy);
  } else state.hudEl.classList.remove("show");
  state.busyDot.classList.toggle("on", !off && state.sys.monitor && !!s.busy);
  const now = Date.now();
  if (!off && s.busy && state.sys.monitor) {
    if (!state.busySince) state.busySince = now;
    if (now - state.busySince > (mon.busyHoldMs || 6000) && now - state.lastBusyAt > (mon.cooldownMs || 45000) &&
        state.state === "idle" && !state.quiet && !state.reducedMotion) {
      state.lastBusyAt = now;
      startRoam(performance.now());
      sayIdle("aware", () => "检测到你在冲刺，我也来加速");
      spawnFx("dot", 4);
      pickMicro(performance.now(), true);
    }
  } else state.busySince = 0;
}

function handlePointerSample(p, allowRush = true) {
  const now = performance.now();
  // 门禁用：注入的光标要能压住真实光标一段时间，否则主进程 20Hz 的推送会把它顶掉，
  // 断言就变成「按真实鼠标位置随机通过」。生产路径永远不设这个值。
  if (state.AWARE.holdUntil && now < state.AWARE.holdUntil) return;
  const dt = Math.max(16, now - state.AWARE.prevAt);
  const c = wantCfg("aware");
  // 窗口坐标系与 screen.getCursorScreenPoint() 同为全局屏幕坐标，可直接相减
  const cx = state.P.x + state.P.w * 0.5, cy = state.P.y + state.P.h * 0.42;
  const dx = p.x - cx, dy = p.y - cy;
  const R = Math.max(120, state.P.w * (c.radiusPx || 3.2));
  state.AWARE.prevProx = state.AWARE.tprox;
  state.AWARE.tprox = clamp(1 - Math.hypot(dx, dy) / R, 0, 1);
  state.AWARE.tgx = clamp(dx / (state.P.w * 2.4), -1, 1);
  state.AWARE.tgy = clamp(dy / (state.P.h * 2.4), -1, 1);
  const speed = state.AWARE.has ? Math.hypot(p.x - state.AWARE.px, p.y - state.AWARE.py) / dt : 0;
  state.AWARE.px = p.x; state.AWARE.py = p.y;
  state.AWARE.prevAt = now;
  state.AWARE.lastMoveAt = now;
  state.AWARE.has = true;

  // 光标从远处快速冲过来 → 惊喜反应。限频 + 只在 idle 系动作里触发，
  // 免得变成「一靠近就抽风」。
  // 「明显朝我靠近」比「上一帧必须很远」更贴合真实鼠标轨迹：
  // 一次快甩可能在 50ms 内从窗外掠到身边，也可能分两三帧才进来。
  const approach = state.AWARE.tprox - state.AWARE.prevProx;
  const rushed = state.awarenessModel.shouldRush({
    speed, prox: state.AWARE.tprox, approach, now, lastSurpriseAt: state.AWARE.lastSurpriseAt,
    cfg: c, state: state.state, pressing: state.pressing
  });
  if (rushed && allowRush) {
    // v20：正在游动 / 冲刺时不要硬插一个 cheer——那会把一段路掐断，
    // 看起来像「抽一下」。记账，等站定再兑现；站着时立即反应。
    // 靠近腿进行中 / 宽限期内先压住，别把自己的靠近当成你的靠近。
    if (shouldSuppressRush(now)) { state.DRIVES.rushSuppressed += 1; logAware("rush-suppressed"); return; }
    if (state.state === "walk" || state.state === "dash") {
      state.AWARE.pendingRushAt = now;
      logAware("rush-queued");
    } else {
      reactRush(now);
    }
  }
}

/** 一次真实 rush：低耐心时收着（别过脸 + 短拒），否则欢呼。 */
function reactRush(now) {
  state.AWARE.lastSurpriseAt = now;
  if (isWithdrawnNow()) {
    noteInteraction(now, "rush");
    const w = state.P.work;
    const side = w && state.P.x < w.x + w.width / 2 ? "look_left" : "look_right";
    noteLocal("peek", side);   // 烦躁时的张望：本地微反应
    if (canInterrupt(state.state, side)) setState(side, { silent: true });
    if (!state.quiet && !state.chatBeat) {
      const lines = (state.lines && state.lines.refuse) || [];
      const line = lines.length ? pick(lines) : pick(["先让我缓缓。", "别突然凑这么近。"]);
      speak(line, { priority: "interaction", force: true });
    }
    logAware("rush-withdrawn");
    return;
  }
  setState(Math.random() < 0.55 ? "cheer" : "rise", { silent: true });
  spawnFx("star", 5);
  if (!state.quiet) speak("呀，你来啦", { priority: "interaction", force: true });
  noteInteract(now, "rush");
  logAware("rush");
}

export function bindPointer() {
  window.petAPI.onGlobalPointer(handlePointerSample);
}

/** 门禁确定性触发口：跳过阈值/感知判定；approach 仍受冷却、quiet、chatBeat、postChat、withdrawn、拖动与 idle 约束；curious/nudge 会直接执行感知反应（force 绕过 shouldCurious/shouldNudge 与 stepAwareness 层守卫）。 */
export function driveDebug(name, opts = {}) {
  const now = performance.now();
  if (name === "curious") return runCurious(now, true);
  if (name === "nudge") return runNudge(now, true);
  if (name === "approach") return startApproach(now, true);
  if (name === "cursor") return injectCursor(opts, now);
  // 门禁确定性触发：直接把驱力放到指定值，避免靠自然等待/时序抖动。
  if (name === "boredom") {
    state.DRIVES.boredom = Math.max(0, Math.min(1, Number(opts.value) || 0));
    return true;
  }
  if (name === "reset") {
    state.DRIVES.patience = 1;
    state.DRIVES.boredom = 0;
    state.DRIVES.annoyedUntil = 0;
    state.DRIVES.hits = [];
    return true;
  }
  // 门禁只测某一条行为时，先停掉基础动作链，避免链把 idle 窗口全部占满造成假阴性。
  if (name === "pauseChain") {
    state.BEH.chain.length = 0;
    state.BEH.nextActionAt = now + 60000;
    return true;
  }
  return false;
}

function injectCursor(opts, now) {
  const cx = state.P.x + state.P.w * 0.5;
  const cy = state.P.y + state.P.h * 0.42;
  const dist = Number.isFinite(opts.dist) ? opts.dist : 40;
  state.AWARE.px = cx + dist + 320;
  state.AWARE.py = cy + 40;
  state.AWARE.prevAt = now - 40;
  state.AWARE.prevProx = 0;
  state.AWARE.tprox = 0;
  state.AWARE.has = true;
  handlePointerSample({ x: cx + dist, y: cy + Math.sin(now) * 8 }, opts.rush !== false);
  // holdMs 必须在注入之后才置上：handlePointerSample 在 hold 期间会直接返回，
  // 先置 hold 会让这次注入被自己挡住（门禁里表现为「没有 approach 意图」）。
  state.AWARE.holdUntil = Number(opts.holdMs) > 0 ? now + Number(opts.holdMs) : 0;
  return true;
}
