// runtime/assistant.js — 助理联动、对话节拍与首次引导。

import { state } from "./state.js";
import { handleDebugCmd } from "./debug-cmds.js";
import { resolveTempo as __tempo } from "../../../dist/vendor/renderer/pet-timing.js";
import { feelWarm, framesPerStroke, handleHover, moodEnergy, moodOn, noteFrontApp, pauseRoam, setMoodFromBrief, spawnFx, startRoam, strokePulse, swimCfg } from "./behavior.js";
import { bubbleDebug, bubbleStreamOptions, bubbleToastOptions, dismissBubble, hitBubbleInteractive, showBubble, speak, flushPendingSay } from "./bubble.js";
import { findAction } from "./actions.js";
import { act, actFromCommand } from "./intent.js";
import { isFlipped } from "./frame.js";
import { canInterrupt, setState } from "./machine.js";
import { driveDebug, playStageAnim } from "./pointer.js";
import { sprite, fitGLResolution } from "./scene.js";
import { clamp } from "../../../dist/vendor/renderer/pet-render-util.js";
import { activeList, chooseViewKey, movingNow, setView } from "./view.js";
import { drivesSnapshot, markApproachInterrupted, overstimSnapshot, postChatQuiet, recordPresence, sayIdle } from "./drives.js";
import { mindSnapshot } from "./mind.js";
import { openRingByGesture } from "../capabilities/ring-gesture.js";
import { storyStart, storyStop } from "./story.js";
import { applyAgentEvent, syncSemanticWithChat } from "./agent-state.js";

export function setClickThrough(on) {
  on = !!on;
  // 首帧一定 apply 一次（明确窗口放行）；之后只在开关真值变化时动作，
  // 否则每次推送其它设置都会重置 lastHit、把角色身上的鼠标瞬间穿透掉。
  if (state.hasAppliedClickThrough && on === state.clickThroughOn) return;
  state.hasAppliedClickThrough = true;
  if (on && !state.clickThroughWired) {
    state.clickThroughWired = true;
    document.addEventListener("mousemove", (e) => {
      if (!state.clickThroughOn) return;   // 关掉后监听器留着但不动作，避免反复装卸
      // 星环打开期间由 ring.js 统一决定「命中卫星就临时取消穿透」；
      // 这里再按宠物轮廓写一次会把卫星上的捕获状态抢回 true。
      if (state.RING && state.RING.open) return;
      handleHover(e);
      state.lastClientPoint = { x: e.clientX, y: e.clientY };
      // mousemove 只是「更快」的触发源；真正的节拍在 syncPointerIgnore 里（主循环每帧调），
      // 否则宠物自己走到静止的光标底下时，穿透状态会一直停在上一帧。
      syncPointerIgnore(e.clientX, e.clientY);
    });
  }
  state.clickThroughOn = on; state.lastHit = null; state.lastCheckAt = 0;
  if (on) {
    window.petAPI.applyClickThrough(true);   // 空白处立即穿透，随后由 mousemove 修正到角色身上
  } else {
    window.petAPI.applyClickThrough(false);
    state.stageEl.classList.remove("grab-hint");
  }
}

export function hitPetPoint(clientX, clientY) {
  const r = state.canvas.getBoundingClientRect();
  let x = Math.floor((clientX - r.left) / r.width * state.W);
  const y = Math.floor((clientY - r.top) / r.height * state.H);
  if (x < 0 || y < 0 || x >= state.W || y >= state.H) return false;
  if (isFlipped()) x = state.W - 1 - x;
  const m = movingNow() ? (state.viewMasks[state.VIEW.key] || sprite().masks[state.state]) : sprite().masks[state.state];
  return m ? m[(y * state.W + x) * 4 + 3] > 20 : true;
}

export function hitPet(e) { return hitPetPoint(e.clientX, e.clientY); }

/** 光标在窗口客户区里的位置：优先主进程 20Hz 的全局光标，退回最后一次 mousemove。 */
function cursorClientPoint() {
  const v = state.kernel.capabilities.get("viewport");
  const ack = v && v.lastAck;
  const org = ack && ack.ok && Number.isFinite(ack.gotX)
    ? { x: ack.gotX, y: ack.gotY }
    : { x: state.P.x, y: state.P.y };
  // 只在感知开着时信全局光标：关掉感知后主进程不再采样，AWARE.px 会是陈旧坐标，
  // 拿它做命中判定会让窗口停在一个错误的穿透状态（用户表现为「突然点不到宠物」）。
  if (state.awareOn && state.AWARE && state.AWARE.has && Number.isFinite(state.AWARE.px)) {
    return { x: state.AWARE.px - org.x, y: state.AWARE.py - org.y };
  }
  return state.lastClientPoint;
}

/**
 * 穿透判定的唯一真值，可被主循环按节拍调用（40ms 上限）。
 *
 * 为什么不能只在 mousemove 里算：鼠标不动、宠物自己走到光标底下时不会产生任何
 * mousemove，窗口就停在上一帧的穿透状态——要么点不到宠物（穿透中还穿透），
 * 要么整块小窗吃掉下面应用的点击。全局光标 20Hz 一直在，拿它算就与「谁在动」无关。
 * 星环打开时由 ring.js 统一接管（卫星可能在宠物轮廓外），这里直接让位。
 */
export function syncPointerIgnore(clientX, clientY) {
  if (!state.clickThroughOn) return false;
  if (state.RING && state.RING.open) return false;
  if (state.pressing || state.P.dragging) return false;
  const t = Date.now();
  const explicit = Number.isFinite(clientX) && Number.isFinite(clientY);
  // mousemove 带来的窗口内坐标比 20Hz 全局光标新：不被节流吞掉，进角色立刻变可点。
  if (!explicit && t - state.lastCheckAt < 40) return !!state.lastHit;
  state.lastCheckAt = t;
  const pt = explicit ? { x: clientX, y: clientY } : cursorClientPoint();
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
  const onBubble = hitBubbleInteractive(pt.x, pt.y);
  const onPet = !onBubble && hitPetPoint(pt.x, pt.y);
  const capture = onBubble || onPet;
  if (capture !== state.lastHit) {
    state.lastHit = capture;
    window.petAPI.applyClickThrough(!capture);
  }
  state.stageEl.classList.toggle("grab-hint", onPet);
  return capture;
}

export function viewportKindNow() { return (state.kernel.capabilities.get("viewport") || {}).kind || "windowed"; }

// framed 打开时，宠物矩形外必须始终穿透，避免整块工作区吞掉点击。
export function syncFramedPointerIgnore(e) {
  if (viewportKindNow() !== "framed") return;
  if (state.pressing || state.P.dragging) return;
  const capture = hitBubbleInteractive(e.clientX, e.clientY) || hitPet(e);
  if (state.clickThroughOn) return; // 已有穿透监听按命中切换
  window.petAPI.applyClickThrough(!capture);
}

// 等待期思考气泡：按等待阶段与用户这句话的语气换台词，避免固定三句循环。
const THINK = {
  ask: [["好问题，我想想", "curious"], ["这个得认真想想", "calm"]],
  cmd: [["好，我看看怎么弄", "calm"], ["这就去", "curious"]],
  long: [["这么长，我慢慢看", "calm"], ["我读一下", "curious"]],
  open: [["嗯…我想想", "calm"], ["让我理一下", "curious"], ["我在听", "calm"], ["稍等，我组织下", "calm"]],
  mid: [["别急，我在想", "calm"], ["快理清了", "curious"], ["让我把话捋顺", "calm"], ["有点意思", "curious"]],
  slow: [["还在想，快好了", "calm"], ["这个有点绕", "curious"], ["我在翻刚才的话", "calm"], ["马上就有答案了", "calm"]],
};
let thinkLineTimer = 0, thinkStartAt = 0, thinkStep = 0, thinkHint = null;
let thinkSeen = new Set();
function stopThinkLines() {
  if (thinkLineTimer) { clearInterval(thinkLineTimer); thinkLineTimer = 0; }
  thinkHint = null;
  thinkSeen = new Set();
}
function startThinkLines(hint) {
  if (thinkLineTimer) return;
  thinkStartAt = performance.now();
  thinkStep = 0;
  thinkHint = hint || null;
  thinkSeen = new Set();
  const step = () => {
    if (state.chatBeat !== "listening" && state.chatBeat !== "thinking") { stopThinkLines(); return; }
    const waited = performance.now() - thinkStartAt;
    let pool = THINK.open;
    if (thinkStep === 0) {
      if (thinkHint && thinkHint.ask) pool = THINK.ask;
      else if (thinkHint && thinkHint.cmd) pool = THINK.cmd;
      else if (thinkHint && thinkHint.len > 30) pool = THINK.long;
    } else if (waited >= 12000) pool = THINK.slow;
    else if (waited >= 4500) pool = THINK.mid;
    const avail = pool.filter(([text]) => !thinkSeen.has(text));
    const list = avail.length ? avail : pool;
    const [text, tone] = list[Math.floor(Math.random() * list.length)];
    thinkSeen.add(text);
    const old = state.bubbleTone;
    state.bubbleTone = tone;
    speak(text, { priority: "chat", holdMs: 2600 });
    state.bubbleTone = old;
    thinkStep += 1;
  };
  step();
  thinkLineTimer = setInterval(step, 3800);
}

// 门禁/调试指令：强制某个状态与朝向，冻结自动驾驶后截图取证
// ---------- 对话节拍 ----------
// 五拍：打开 → 听 → 想 → 落地 → 关闭。话术与动作仍由宿主决定，这里只让身体
// 配合节拍：对话中不漫游、不闲聊；打开看向使用者（不看面板）；听几乎静止；
// 想是连续一点点轻活，不是循环目录动作。
export function applyChatBeat(beat, extra) {
  const now = performance.now();
  const clearTimer = () => {
    if (state.chatBeatTimer) { clearInterval(state.chatBeatTimer); state.chatBeatTimer = 0; }
  };
  // 每次转入先清计时，避免想拍 interval 叠加，也避免未知/忽略转移把计时漏掉。
  clearTimer();
  const settleTowardUser = () => {
    // 包里没有单独的正面姿态，idle 就是面向使用者的安顿。不打断拖拽/抛掷。
    // failed 最短保持期内不回落（错误态要被看见）；拖拽/抛掷优先。
    if ((state.AGENT && state.AGENT.state === "failed" && state.AGENT.until > now) || state.P.dragging || state.P.bouncing || state.state === "drag" || state.state === "drop") return;
    if (state.state !== "idle") setState("idle", { silent: true });
    syncSemanticWithChat();
  };
  if (beat === "open") {
    state.chatBeat = "open";
    stopThinkLines();
    postChatQuiet(now);
    markApproachInterrupted();
    // 面板常开不等于对话进行中：安顿几秒后允许恢复自主漫游。
    pauseRoam(now, 4000);
    settleTowardUser();
    return;
  }
  if (beat === "sent") {
    state.chatBeat = "listening";
    recordPresence(now);
    feelWarm("chat", now);          // 你开口了：记性暖一点
    pauseRoam(now, 30 * 60 * 1000);
    settleTowardUser();
    startThinkLines(extra);
    return;
  }
  if (beat === "thinking") {
    if (state.chatBeat !== "listening") return;
    state.chatBeat = "thinking";
    pauseRoam(now, 30 * 60 * 1000);
    settleTowardUser();
    // 轻活在 stepBehavior 里按帧做连续微摆，这里不启计时、不切 look_left/right。
    startThinkLines();   // sent 已起则保持原轮播
    return;
  }
  if (beat === "reply") {
    // 原始 reply（例如 aiHost 错误/超时）可能在 thinking 时到达，必须先清计时。
    stopThinkLines();
    // 会话还在就回稳到 open（看向使用者）；已经结束则短暂停漫游。
    if (state.chatBeat) {
      state.chatBeat = "open";
      pauseRoam(now, 4000);
      settleTowardUser();
    } else {
      pauseRoam(now, 1500);
    }
    recordPresence(now);
    feelWarm("chat", now);          // 一轮对话落地：再记一次
    // 落地后补发排队中的提醒（听/想期间不抢戏，落地再补）。
    flushPendingSay();
    syncSemanticWithChat();
    return;
  }
  if (beat === "closed") {
    state.chatBeat = null;
    stopThinkLines();
    postChatQuiet(now);
    markApproachInterrupted();
    pauseRoam(now, 1500);
    flushPendingSay();
    syncSemanticWithChat();
  }
}

// 世界感快照（--gate-world 读它）：前台应用 + 两次「注意到」的记账。
function worldSnapshot() {
  const w = state.WORLD;
  return {
    frontApp: w.frontApp || null,
    frontAgeMs: w.frontAppAt ? Math.round(performance.now() - w.frontAppAt) : null,
    lastKind: w.lastKind || null,
    notices: w.notices || 0,
    lastNoticeAgeMs: w.lastAt ? Math.round(performance.now() - w.lastAt) : null,
    frontNoticeAgeMs: w.lastFrontAt ? Math.round(performance.now() - w.lastFrontAt) : null,
    edgeSeekAgeMs: w.lastEdgeAt ? Math.round(performance.now() - w.lastEdgeAt) : null,
    edgeSeen: w.edgeSeen || null,
    lastSkip: w.lastSkip || null,
  };
}

export function petDebug() {
  const goal = state.ROAM && state.ROAM.goal;
  return ({
  state: state.state, v: Math.round(state.MOT.v * 10) / 10, peak: Math.round(state.MOT.peak * 10) / 10,
  // 这一段路「去做什么」：kind + reason + 落点。门禁/DevTools 用它解释移动
  roamGoal: goal ? {
    kind: goal.kind, reason: goal.reason,
    x: Math.round(goal.target ? goal.target.x : 0),
    y: Math.round(goal.target ? goal.target.y : 0),
    ageMs: Math.round(performance.now() - (state.ROAM.legStartAt || 0)),
  } : null,
  roamGoalRecent: (state.ROAM && state.ROAM.recentGoals) ? state.ROAM.recentGoals.slice(-6) : [],
  // 世界感：前台应用 + 边缘探头记账（--gate-world 读它）
  world: worldSnapshot(),
  // 节奏档位（--gate-intent / 面板读它）：实际生效的倍数
  tempo: __tempo(state.config),
  roamCfg: (state.config && state.config.behaviors && state.config.behaviors.roam) || null,
  // 动作预算（--gate-loop 的 arbiter-* 读它）
  arbiter: {
    tick: state.ARBITER.tick,
    hourCount: (state.ARBITER.hourLog || []).length,
    lastTick: state.ARBITER.last ? state.ARBITER.last.tick : null,
    maxPerHour: state.ARBITER.maxPerHour,
    refusals: state.ARBITER.refusals,
  },
  // 「记住你」的亲近度（--gate-memory 的 interaction-colors-reaction 读它）
  memory: {
    warmth: Math.round((state.MEMORY.warmth || 0) * 1000) / 1000,
    bumps: state.MEMORY.bumps || 0,
    lastAgeMs: state.MEMORY.lastAt ? Math.round(performance.now() - state.MEMORY.lastAt) : null,
  },
  // 动作之间的空拍还剩多久（--gate-intent 用它解释「为什么这两拍之间有一站」）
  seamLeftMs: state.BEH && state.BEH.seam
    ? Math.max(0, Math.round(state.BEH.seam.at - performance.now())) : 0,
  // 门禁在渲染器侧计时，避免 executeJavaScript 卡顿把 idle→sleep 的测量起点推迟。
  sleepAfterMs: state.state === "sleep" && state.sleepEnteredAt && state.sleepSince
    ? Math.round(state.sleepEnteredAt - state.sleepSince) : null,
  dir: state.walkDir, phase: Math.round((state.GAIT.phase || 0) * 100) / 100,
  flip: isFlipped(), dash: state.DASH.on ? Math.round(state.DASH.t) : 0,
  dashDist: Math.round(state.DASH.dist), dashEdge: state.DASH.edge,
  // v14 划水相位总线：门禁拿它对账「动画推进量 vs 窗口真实位移」
  theta: Math.round(state.GAIT.theta * 1000) / 1000,
  moved: Math.round(state.GAIT.moved * 10) / 10,
  ve: Math.round((state.MOT.ve || 0) * 10) / 10,
  pulse: Math.round(strokePulse(state.GAIT.theta) * 1000) / 1000,
  fpsEff: Math.round((state.GAIT.fpsEff || 0) * 100) / 100,
  strokeFrames: framesPerStroke(state.config.animations[state.state], activeList().length || 60),
  pulsePhase: swimCfg().pulsePhase ?? 0,
  tilt: state.GL.U ? Math.round(state.GL.U.uTilt.value * 1000) / 1000 : 0,
  stretch: state.GL.U ? Math.round(state.GL.U.uStretch.value * 1000) / 1000 : 0,
  xfade: state.GL.U ? Math.round(state.GL.U.uXFade.value * 1000) / 1000 : 0,
  // v24：状态切换柔化改由 uEnter（100ms 缩放回弹）承担，门禁改验它。
  uEnter: state.GL.U ? Math.round(state.GL.U.uEnter.value * 1000) / 1000 : 0,
  frames: activeList().length,
  cfg: state.config.version,
  packId: state.packInfo ? state.packInfo.packId : null,
  skinId: state.packInfo ? state.packInfo.skinId : null,
  assetMode: state.assetMode,
  weatherFx: state.weatherFX.stats(),
  bootId: state.RENDERER_BOOT_ID,
  kernel: {
    capabilities: state.kernel.capabilities.list().map((c) => c.name),
    plugins: state.kernel.plugins.list(),
    hotswap: { ...state.HOTSWAP },
  },
  ...bubbleDebug(),
  chatBeat: state.chatBeat,
  chatBeatTimer: !!state.chatBeatTimer,
  catalog: (state.config.actions || []).map((a) => a.id),
  roamPaused: state.chatBeat === "listening" || state.chatBeat === "thinking"
    || performance.now() < (state.ROAM.pauseUntil || 0),
  overstim: overstimSnapshot(),
  drives: drivesSnapshot(),
  drivesConfig: (state.config.behaviors && state.config.behaviors.drives) || null,
  chain: (state.BEH.chain || []).slice(),
  // 托盘显示/隐藏的真值：门禁据此确认渲染器真的播了入场/离场，而不是只改窗口可见性。
  stageAnim: state.stageEl.classList.contains("leaving") ? "leaving"
    : state.stageEl.classList.contains("entering") ? "entering" : "",
  stageClasses: [...state.stageEl.classList].join(" "),
  enterAt: state.lastEnterAt,
  leaveAt: state.lastLeaveAt,
  // 最近一条明确通知（助理/插件）：气泡可能被后一条覆盖，门禁用此验证「确实送达过」。
  lastToast: state.lastToastText ? { text: state.lastToastText, at: state.lastToastAt } : null,
  recentToasts: state.recentToasts.slice(-5),
  // 统一闭环探针：门禁只看这一份账，不靠猜哪条路径写了什么。
  lastIntent: state.LAST_INTENT,
  intentLog: state.INTENT_LOG.slice(-8),
  intentCount: Number(state.INTENT_COUNT) || 0,
  mind: mindSnapshot(),
  playingActionId: state.playingActionId || null,
  reducedMotion: !!state.reducedMotion,
  effective: {
    packId: state.packInfo ? state.packInfo.packId : null,
    skinId: state.packInfo ? state.packInfo.skinId : null,
    language: state.config.language,
    envs: state.packInfo && Array.isArray(state.packInfo.activeEnvIds) ? state.packInfo.activeEnvIds : [],
    idleFps: state.config.animations.idle ? state.config.animations.idle.fps : null,
    roamSpeedScale: state.config.behaviors && state.config.behaviors.roam ? state.config.behaviors.roam.speedScale : null,
  },
  // v19 工程化：雪碧图资产源与各状态帧数，--gate-sprites 拿它对账 manifest
  assetSource: state.ASSET_SOURCE,
  glOk: !!state.GL.ok,
  frameCounts: Object.fromEntries(Object.entries(sprite().frames).map(([k, v]) => [k, v.length])),
  // v15 多视角运行态：门禁拿它验证「方向 → 视角」是真算的，不是写死的
  view: state.VIEW.key, viewWant: state.VIEW.want, viewSwitches: state.VIEW.switches,
  viewDx: Math.round(state.VIEW.dx * 1000) / 1000,
  viewDy: Math.round(state.VIEW.dy * 1000) / 1000,
  viewSlope: Math.round(state.VIEW.slope * 1000) / 1000,
  viewForced: state.VIEW.forced,
  viewFrames: Object.fromEntries(Object.entries(state.viewFrames).map(([k, v]) => [k, v.length])),
  // v16 情绪运行态：面板/门禁读的是实际插值结果与生效倍率，不是把配置抄一遍
  moodOn: moodOn(), moodOverride: state.MOOD_GATE !== null ? state.MOOD_GATE : state.MOOD_RENDER,
  uMoodOn: state.GL.U ? state.GL.U.uMoodOn.value : 0,
  mood: { v: Math.round(state.MOOD.cur.v * 1000) / 1000, a: Math.round(state.MOOD.cur.a * 1000) / 1000,
          tv: Math.round(state.MOOD.target.v * 1000) / 1000, ta: Math.round(state.MOOD.target.a * 1000) / 1000,
          key: state.MOOD.key, source: state.MOOD.source, updates: state.MOOD.updates,
          energy: Math.round(moodEnergy() * 1000) / 1000,
          params: state.MOOD.applied, manual: state.MOOD.manual, aiEnabled: state.MOOD.aiEnabled },
  x: Math.round(state.P.x), y: Math.round(state.P.y), turn: state.MOT.turnUntil > performance.now(),
  work: state.P.work ? { x: state.P.work.x, y: state.P.work.y, width: state.P.work.width, height: state.P.work.height } : null,
  size: { w: state.P.w, h: state.P.h },
  roamTarget: state.ROAM.target ? { x: Math.round(state.ROAM.target.x), y: Math.round(state.ROAM.target.y) } : null,
  // 光标世界坐标（屏幕坐标）：门禁据此验「靠近是不是真的朝你走」。
  // 同时给出采样年龄——过期坐标（感知关了/主进程停推）不能拿来当「你在哪」。
  cursor: state.AWARE && state.AWARE.has
    ? { x: Math.round(state.AWARE.px), y: Math.round(state.AWARE.py),
        ageMs: Math.round(performance.now() - (state.AWARE.prevAt || 0)) }
    : null,
  viewport: (() => {
    const v = state.kernel.capabilities.get("viewport");
    return v && typeof v.snapshot === "function" ? v.snapshot() : null;
  })(),
  telemetry: (window.__petTelemetry && window.__petTelemetry.peek) ? window.__petTelemetry.peek() : null,
  // v31 设置运行态真值（--gate-settings 读它）：验渲染端真的收到并生效，不是把配置抄一遍
  settings: { clickThroughOn: state.clickThroughOn, quiet: state.quiet, roamOn: state.roamOn, threeDOn: state.threeDOn, microOn: state.microOn, awareOn: state.awareOn, techOn: state.techOn,
              hud: state.sys.hud, monitor: state.sys.monitor, ringOnDoubleClick: state.ringOnDoubleClick !== false },
  // v20 体感探针（--gate-feel 读取）：帧顺序是否同帧兑现、点击是否即时压缩、
  // 抛掷是否取到平滑速度、游动中被冲近是否排队而非硬打断。
  feel: {
    frameCoherent: state.FEEL.frameCoherent, checks: state.FEEL.checks, mismatches: state.FEEL.mismatches,
    squash: Math.round(state.squash * 1000) / 1000,
    pressSquash: Math.round(state.pressSquash * 1000) / 1000,
    toss: state.lastToss,
    pressing: !!state.pressing,
    dragging: !!state.P.dragging,
    pendingRush: state.AWARE.pendingRushAt > 0
  }
});
}

export function bindAssistant() {
  // 目录动作真的播了才记账：门禁靠 lastToastText / 星特效取证。
  const notePlayed = (played, c) => {
    if (played.ok && c.bubble && !state.quiet) {
      state.lastToastText = c.bubble;
      state.lastToastAt = Date.now();
      spawnFx("star", 3);
    }
  };

  // ---------- 场景化助理联动 ----------
  // 助理只推「快照」和「轻提示」，桌宠本体照常跑物理/动画，两边互不抢状态机。
  function applyBrief(b) {
    if (!b) return;
    const prev = state.assistantBrief;
    state.assistantBrief = b;
    setMoodFromBrief(b);       // 情绪真值 → 临界阻尼弹簧目标（首帧也要接，不能等下一次变化）
    if (!prev) return;
    if (prev.scene !== b.scene) {
      if (state.state === "idle" && canInterrupt(state.state, "look_right")) setState("look_right", { silent: true });
      spawnFx("dot", 3);
      if (!state.quiet) {
        const old = state.bubbleTone; state.bubbleTone = b.sceneTone || "curious";
        sayIdle("situation", () => `切到「${b.sceneLabel}」啦`);
        state.bubbleTone = old;
      }
    } else if (prev.frontApp !== b.frontApp) {
      // 场景没变、但你换了前台应用 → 抬头看一眼（世界感：判据 4）
      noteFrontApp(prev, b, performance.now());
    } else if (prev.emotion.key !== b.emotion.key && state.state === "idle" && Math.random() < 0.55) {
      // 情绪标签变化只在空闲时轻回应，绝不打断拖拽 / 抛掷 / 原子动作
      setState("sink", { silent: true });
      if (!state.quiet && Math.random() < 0.4) {
        const old = state.bubbleTone; state.bubbleTone = b.emotion.tone || "calm";
        sayIdle("situation", () => b.emotion.bubble || "");
        state.bubbleTone = old;
      }
    }
  }
  window.petAPI.onAssistantBrief(applyBrief);
  state.applyBrief = applyBrief;      // 门禁 briefProbe 走同一条入口，不另写一套

  window.petAPI.onAssistantToast((t) => {
    if (!t || !t.text || state.quiet) return;
    state.lastToastText = t.text;
    state.lastToastAt = Date.now();
    state.recentToasts.push({ text: t.text, at: state.lastToastAt });
    if (state.recentToasts.length > 5) state.recentToasts.shift();
    const old = state.bubbleTone; state.bubbleTone = t.tone || "curious";
    // 通知走导演：reply 最高，任务提醒次之；force 只穿透情境开关，不绕过主次。
    const shown = speak(t.text, bubbleToastOptions(t));
    // 任务到期提醒只有真的显示才回执；被排队/抑制时宿主会稍后重试。
    if (shown && t.token && window.petAPI.ackAssistantToast) window.petAPI.ackAssistantToast(t.token);
    state.bubbleTone = old;
    spawnFx("star", 3);
  });

  // 模型流式文字：一有正文就停掉思考台词，头顶跟着真实回复走。
  window.petAPI.onAssistantStream?.((s) => {
    if (!s) return;
    if (s.tool) {
      const old = state.bubbleTone; state.bubbleTone = "curious";
      speak("我动一下", { priority: "chat", holdMs: 1600 });
      state.bubbleTone = old;
      return;
    }
    if (!s.text || !s.text.trim()) return;
    stopThinkLines();
    const old = state.bubbleTone; state.bubbleTone = "curious";
    speak(s.text, bubbleStreamOptions(s));
    state.bubbleTone = old;
  });

  window.petAPI.onPetCmd?.((c) => {
    if (!c || typeof c !== "object") return;
    if (c.type === "chatBeat") { applyChatBeat(c.beat, c); return; }
    if (c.type === "agentState") { applyAgentEvent(c); return; }
    if (c.type === "bubbleBandReset") { dismissBubble({ reason: "host-reset", fromHost: true }); return; }
    // 剧情：宿主只下发快照与启停，推进/打断都在渲染器（runtime/story.js）。
    if (c.type === "story") {
      if (c.op === "start") { storyStart(c.story, c.from); return; }
      if (c.op === "stop") { storyStop("user"); return; }
      return;
    }
    // 托盘显示/隐藏：窗口仍存在，只让画面淡入淡出；真正的 hide 由主进程延时执行。
    if (c.type === "enter") { playStageAnim(c.variant === "login" || c.variant === "launch" ? c.variant : "enter"); return; }
    if (c.type === "leave") { playStageAnim("leave"); return; }
    if (c.type === "quit") { playStageAnim("quit"); return; }
    // v21 门禁钩子：直接调 showBubble 验证入口守卫（空文本不弹气泡）。
    // 只服务于 --gate-feel，正常交互不经过这里；生产说话一律走 speak。
    if (c.type === "driveDebug") { driveDebug(c.name, c.opts || {}); return; }
    if (c.type === "bubbleProbe") {
      showBubble(c.text);
      return;
    }
    if (c.type === "moodRender") {
      // 门禁取证：临时覆盖情绪表现开关，证明情绪确实能作用到画面与运动。
      state.MOOD_GATE = (c.on === true) ? true : (c.on === false ? false : null);
      return;
    }
    if (c.type === "intent" && c.intent) {
      // 宿主旁路意图（天气/提醒/环境）：统一走 act，非 explicit，不能点播内容动作。
      act({ ...c.intent, explicit: false });
      return;
    }
    if (c.type === "action" && c.id) {
      // 统一入口：未知 id / 冷却 / 不可打断由 act→playAction 拒绝，调用方不得再 setState 兜底。
      const r = actFromCommand(c);
      notePlayed(r && r.ok ? r : { ok: false }, c);
      return;
    }
    if (c.type === "state" && c.state) {
      // 包级互动（interruptible）走目录入口；门禁强制切状态不带这个标记。
      if (c.interruptible) {
        const catalog = Array.isArray(state.config.actions) ? state.config.actions : [];
        const byState = catalog.find((a) => Array.isArray(a.states) && a.states.includes(c.state)) || null;
        const byId = findAction(catalog, c.state);
        const found = byState || byId;
        if (found) {
          const r = actFromCommand({ ...c, id: found.id, state: c.state });
          notePlayed(r && r.ok ? r : { ok: false }, c);
          return;
        }
        if (!canInterrupt(state.state, c.state)) return;
      }
      // 无 source 的是门禁/调试强制指令（保留旧行为）；有 source 的生产命令必须服从优先级，
      // 否则 ackTask 的 greet 能在拖拽/不可打断动作中途强切并冻结漫游 1.6s。
      if (c.source && !canInterrupt(state.state, c.state)) return;
      if (typeof c.dir === "number") state.walkDir = c.dir >= 0 ? 1 : -1;
      state.NAV.frozen = c.freeze !== false;
      state.NAV.forced = !state.NAV.frozen;          // 放行位移时不受「漫游开关」限制
      markApproachInterrupted();
      state.ROAM.target = null;
      state.ROAM.pauseUntil = performance.now() + 8000;
      state.MOT.v = 0; state.MOT.ve = 0; state.MOT.peak = 0; state.MOT.turnUntil = 0; state.MOT.turnTo = 0;
      setState(c.state, { silent: true });
      state.BEH.chain.length = 0;
      if (c.bubble && !state.quiet) {
        state.lastToastText = c.bubble;
        state.lastToastAt = Date.now();
        const old = state.bubbleTone; state.bubbleTone = c.tone || "curious";
        speak(c.bubble, { priority: "interaction", instant: true, force: true });
        state.bubbleTone = old;
        spawnFx("star", 3);
      }
      // 互动动作只需短暂保持；到时解除冻结，让状态机自己继续。
      if (typeof c.holdMs === "number" && c.holdMs > 0) {
        // 与 actions.js 同一令牌：后来的动作不该被上一条命令的解冻定时器提前解掉。
        const token = ++state.actionFreezeToken;
        setTimeout(() => {
          if (state.actionFreezeToken === token) state.NAV.frozen = false;
        }, Math.min(5000, c.holdMs));
      }
    } else if (c.type === "roam") {
      // 强制走一段已知长度的路：门禁据此采样加速/巡航/减速的速度曲线
      state.NAV.frozen = false;
      state.NAV.forced = true;
      state.BEH.chain.length = 0;
      // 若正在靠近，先中断再换目标，避免这段强制路被记成靠近到达。
      markApproachInterrupted();
      const to = c.to >= 0 ? 1 : -1;
      const span = typeof c.dist === "number" ? c.dist : 260;
      const maxX = state.P.work.x + state.P.work.width - state.P.w;
      state.ROAM.target = {
        x: clamp(state.P.x + to * span, state.P.work.x + 12, maxX - 12),
        y: clamp(state.P.y + (c.dy || 0), state.P.work.y, state.P.work.y + state.P.work.height - state.P.h)
      };
      state.ROAM.legTime = 0;
      state.ROAM.dashAt = 0;
      // 不在这里改 walkDir：让 stepWalk 自己从目标方向推出反向，
      // 否则「掉头」这一步会被指令提前吃掉，看不到刹停与转身。
      // 站定时直接面对新方向（本来就没速度，不需要刹车节拍）；
      // 已经在走则保留 walkDir，让 stepWalk 自己发现反向并触发转身。
      if (state.state !== "walk") { state.MOT.v = 0; state.MOT.ve = 0; state.MOT.turnUntil = 0; state.MOT.turnTo = 0; state.walkDir = to; }
      state.MOT.peak = 0;
      setState("walk", { silent: true });
    } else if (c.type === "dash") {
      // 强制一次冲刺：门禁据此确认速度是钟形包络而不是阶跃
      state.NAV.frozen = false;
      state.NAV.forced = true;
      // 保留当前路段目标：冲刺结束后要交回行走继续走完，而不是原地站住
      state.walkDir = c.to >= 0 ? 1 : -1;
      state.MOT.peak = 0;
      state.DASH.on = false;
      setState("dash", { silent: true });
    } else if (handleDebugCmd(c)) {
      // 门禁/调试用命令（探针动作 / 动作预算）：实现在 runtime/debug-cmds.js
    } else if (c.type === "briefProbe") {
      // 门禁：走真实 brief 入口注入一张快照（前台应用变化 → 世界反应），不另写一套逻辑
      if (typeof state.applyBrief === "function") state.applyBrief(c.brief);
    } else if (c.type === "roamGoal") {
      // 门禁/调试：强制下一段路的意图（kind 只决定「为什么走」，落点仍由 goal 算）。
      // now:true 时立刻起步，不等 restMs。
      if (typeof c.kind === "string") state.ROAM.forceGoal = c.kind;
      state.NAV.forced = true;
      if (c.now && state.state === "idle" && !state.P.dragging) {
        state.NAV.frozen = false;
        state.ROAM.nextAt = 0;
        startRoam(performance.now());
      }
    } else if (c.type === "view") {
      if (state.config.viewSets && state.config.viewSets.enabled === false) {
        // v16 美术回滚：视角库整库停用。残留的锁视角指令一律无效，
        // 运行态保持 front，门禁据此证明「崩坏素材不可能被画出来」。
        state.VIEW.forced = null; state.VIEW.key = "front"; state.VIEW.want = "front";
        if (c.freeze === true) state.NAV.frozen = true;
        if (c.state) setState(c.state, { silent: true });
      } else {
        // 门禁取证：锁死某个真实视角 / 解锁后回到按方向自动选。
        state.VIEW.forced = c.key || null;
        if (c.freeze === true) state.NAV.frozen = true;
        if (c.key) { setView(c.key, performance.now()); }
        else { state.VIEW.want = chooseViewKey(state.VIEW.dx, state.VIEW.dy); state.VIEW.wantAt = performance.now(); }
        if (c.state) setState(c.state, { silent: true });
      }
    } else if (c.type === "sync") {
      // 主进程可能刚改过窗口位置/尺寸（叫回来、换尺寸）。渲染端持有 P.x/P.w，
      // 不同步的话下一帧就会把窗口推回原处，用户看到的是「点了没反应」。
      // framed 下窗口矩形是工作区，不能把逻辑 pos 写成 win.x。
      window.petAPI.getMoveBounds().then(({ win: w, pet, work }) => {
        const vp = state.kernel.capabilities.get("viewport");
        const stable = pet || w;
        state.P.work = work;
        state.P.vx = 0; state.P.vy = 0;
        state.MOT.v = 0; state.MOT.ve = 0; state.MOT.turnUntil = 0; state.MOT.turnTo = 0;
        markApproachInterrupted();
        state.ROAM.target = null; state.ROAM.dashAt = 0;
        if (vp && vp.kind === "framed") {
          if (vp.work) state.P.work = vp.work;
        } else {
          state.P.x = state.P.tx = state.P.sx = stable.x;
          state.P.y = state.P.ty = state.P.sy = stable.y;
          state.P.w = stable.width; state.P.h = stable.height;
          state.P.groundY = stable.y;
          if (vp) vp.size = { width: stable.width, height: stable.height };
          if (vp && typeof vp.moveTo === "function") vp.moveTo(stable.x, stable.y);
          fitGLResolution();
          // 尺寸变更（面板滑块/托盘预设）走 sync：星环关着时上轮缓存的基础窗
          // 已过期，清掉，避免下次开环/关环按旧尺寸把宠物缩回去。
          if (state.RING && state.RING.phase === "closed") state.RING.baseSize = null;
        }
        if (c.unfreeze) { state.NAV.frozen = false; state.NAV.forced = false; }
        setState("idle", { silent: true });
      });
    } else if (c.type === "unfreeze") {
      state.NAV.frozen = false;
      state.NAV.forced = false;
    }
  });

  // v22 视觉取证：请求下一帧 render 后抓取纯 canvas 像素（dataURL），
  // 返回 Promise，最多等 500ms。含 state/phase 一起回，保证画面与状态对得上。
  window.__petGrab = () => new Promise((resolve) => {
    state.FEEL.grabbed = null;
    state.FEEL.grabStats = null;
    state.FEEL.grabRequest = true;
    const t0 = performance.now();
    const poll = () => {
      if (state.FEEL.grabbed !== null) {
        resolve({ png: state.FEEL.grabbed, stats: state.FEEL.grabStats,
                  state: state.state, phase: state.GAIT.phase, frames: activeList().length,
                  dir: state.walkDir, flip: isFlipped(), x: Math.round(state.P.x * 10) / 10,
                  v: Math.round(state.MOT.v * 10) / 10, ve: Math.round((state.MOT.ve || 0) * 10) / 10,
                  theta: Math.round(state.GAIT.theta * 100) / 100 });
      } else if (performance.now() - t0 > 500) {
        state.FEEL.grabRequest = false;
        resolve({ png: null, state: state.state, phase: state.GAIT.phase, error: "grab timeout (flat mode?)" });
      } else requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  });

  // 门禁读取的运行态快照：速度、相位、朝向、是否镜像，一次拿全
  window.__petWeatherPixels = () => state.weatherFX.pixels();



  // 视角素材的像素级指纹：门禁用它证明各视角真的是不同的画，
  // 而不是同一张图在 shader 里被压扁/旋转出来的「假 3D」。
  window.__petViewHash = () => {
    const list = state.viewFrames[state.VIEW.key] || activeList();
    if (!list || !list.length) return null;
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.clearRect(0, 0, 32, 32);
    g.drawImage(list[0], 0, 0, 32, 32);
    const d = g.getImageData(0, 0, 32, 32).data;
    const vals = [];
    let h = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.round((d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11) * (d[i + 3] / 255));
      vals.push(v); h = (h * 31 + v) >>> 0;
    }
    return { hash: h, vals, view: state.VIEW.key, n: list.length };
  };

  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (state.ringOnDoubleClick !== false) {
      if (state.RING && state.RING.open) return;
      openRingByGesture();
      return;
    }
    // 菜单位置交给主进程按当前鼠标位置弹出；不跨进程传屏幕坐标，
    // 透明 + Retina 窗口下坐标换算容易偏，菜单会飘离宠物。
    window.petAPI.contextMenu();
  });

  // 未开启穿透时也要有鼠标视差
  document.addEventListener("mousemove", (e) => {
    if (state.clickThroughOn) return;
    handleHover(e);
    syncPointerIgnore(e);
  });
}
