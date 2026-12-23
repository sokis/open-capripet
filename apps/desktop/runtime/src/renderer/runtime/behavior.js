// runtime/behavior.js — 情绪、漫游与灵动层。

import { state } from "./state.js";
import { scaleMs } from "../../../dist/vendor/renderer/pet-timing.js";
import { pick } from "./bubble.js";
import { boredomWants, chainFactor, isWithdrawnNow, markApproachArrived, markApproachInterrupted, microFactor, noteInteraction, sayIdle } from "./drives.js";
import { setState } from "./machine.js";
import { clamp } from "../../../dist/vendor/renderer/pet-render-util.js";
import { activeList } from "./view.js";
import { microAllowed } from "../../../dist/vendor/renderer/pet-policy.js";
import { applyRingOpenLocomotion, shouldSettleOnRingOpen } from "../capabilities/ring-liveness.js";
import { pickRoamGoal } from "../../../dist/vendor/renderer/pet-roam.js";
import { edgePeekDecision, frontNoticeDecision } from "../../../dist/vendor/renderer/pet-roam.js";
import { stepWarmth, warmUp, warmWantsApproach } from "../../../dist/vendor/renderer/pet-roam.js";

// 接触记账：拖拽/聊天/点击都会把「亲近度」顶起来一点，之后慢慢退。
// 它不算驱力（不影响耐心/过刺激），只回答「刚才那份亲近还在不在」。
export function feelWarm(kind, now = performance.now()) {
  const before = state.MEMORY.warmth;
  state.MEMORY.warmth = warmUp(before, kind);
  if (state.MEMORY.warmth > before) { state.MEMORY.lastAt = now; state.MEMORY.bumps += 1; }
  return state.MEMORY.warmth;
}

export function stepMemory(dt) {
  state.MEMORY.warmth = stepWarmth(state.MEMORY.warmth, dt);
}

// 愿意靠近：驱力说「想」、或者记性说「刚才还亲着」。两条路进的是同一个靠近腿。
export function wantsApproach(now) {
  if (state.MEMORY && warmWantsApproach(state.MEMORY.warmth)) return true;
  return !!(boredomWants(now) && boredomWants(now).approach);
}

export function moodParams() {
  if (!moodOn()) return state.MOOD_NEUTRAL;
  const e = moodEnergy();
  return {
    valence: state.MOOD.cur.v, arousal: state.MOOD.cur.a, energy: e, warm: moodWarm(),
    speed: mRange("motion", "speed", e), accel: mRange("motion", "accel", e),
    pulse: mRange("motion", "pulse", e), rest: mRange("motion", "rest", e),
    dashChance: mRange("motion", "dashChance", e), lean: mRange("motion", "lean", e),
    breathFreq: mRange("visual", "breathFreq", e), breathAmp: mRange("visual", "breathAmp", e),
    bob: mRange("visual", "bob", e), fin: mRange("visual", "fin", e),
    glow: mRange("visual", "glow", e), rim: mRange("visual", "rim", e),
    interval: mRange("micro", "interval", e), blink: mRange("micro", "blink", 1 - e),
    poke: mRange("micro", "poke", e)
  };
}

// 临界阻尼弹簧的解析解：无过冲、无振荡，掉帧也不会因为 dt 变大而炸。
// 指数衰减保证从「压力大」切到「很好」是约 1.3s 的柔和渐变。
export function stepMood(dt) {
  const next = state.moodModel.step(state.MOOD.cur, state.MOOD.vel, state.MOOD.target, {
    springMs: moodCfg().springMs ?? 1350, dt
  });
  state.MOOD.cur = next.cur;
  state.MOOD.vel = next.vel;
}

export function setMoodFromBrief(b) {
  if (!b || !b.emotion) return;
  // 助理设置是持久化真值；pet:cmd 的临时覆盖只用于门禁取证。
  if (b.settings && typeof b.settings.moodRender === "boolean") state.MOOD_RENDER = b.settings.moodRender;
  const e = b.emotion;
  state.MOOD.target.v = clamp(Number(e.valence) || 0, -1, 1);
  state.MOOD.target.a = clamp(Number(e.arousal) || 0, 0, 1);
  state.MOOD.key = e.key || state.MOOD.key;
  state.MOOD.label = e.label || state.MOOD.label;
  state.MOOD.tone = e.tone || state.MOOD.tone;
  state.MOOD.confidence = e.confidence ?? state.MOOD.confidence;
  state.MOOD.source = e.source || state.MOOD.source;
  state.MOOD.manual = b.mood ? b.mood.manual : null;
  state.MOOD.aiEnabled = !!(b.mood && b.mood.aiEnabled);
  state.MOOD.updatedAt = performance.now();
  state.MOOD.updates++;
  // 情绪换了才挑一个偏好动作，且只记「想做」，真正播放交给 stepBehavior
  // 在空闲 + 冷却后平滑接入，绝不打断拖拽/抛掷/正在播的动作。
  if (state.MOOD.key !== state.MOOD.lastKey) {
    state.MOOD.lastKey = state.MOOD.key;
    const pool = (moodCfg().actions || {})[state.MOOD.key];
    state.MOOD.actionWant = pool && pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  }
}

// 把实际生效倍率回传主进程：面板显示的是运行态真值，不是把配置抄一遍
export function reportMoodApplied(now) {
  if (now - state.MOOD.lastReportAt < (moodCfg().reportMs ?? 1000)) return;
  state.MOOD.lastReportAt = now;
  const p = moodParams();
  state.MOOD.applied = p;
  if (window.petAPI.reportMoodApplied) {
    window.petAPI.reportMoodApplied({
      at: Date.now(), key: state.MOOD.key, label: state.MOOD.label,
      target: { ...state.MOOD.target }, cur: { ...state.MOOD.cur },
      params: p, view: state.VIEW.key, state: state.state
    });
  }
}

// 推进-滑行脉冲纯函数：均值为 1，但瞬时速度会在 0.8×~1.6× 之间摆。
// 2026-12：用户反馈走路「有时快有时慢、走走突然加速」——位移不再乘它；
// 保留纯函数给能力测试/调试相位对账，theta 仍驱动尾部摆动与起伏。
export function strokePulse(theta) {
  const sw = swimCfg();
  // 情绪只改脉冲「幅度」，不改整体倍率：均值恒为 1，净位移不受心情影响。
  return state.motionModel.pulse(theta, {
    pulsePhase: sw.pulsePhase ?? 0, pulse: sw.pulse ?? 0.2, moodPulse: moodParams().pulse
  });
}

// 由本帧实际走出的距离推进相位（用 clamp 之后的真实位移，撞墙时不会空划）。
// 位移锁相会让播放帧率随速度线性下降：专注情境把巡航压到 0.6×，20fps 就只剩 12fps，
// 看起来像慢动作。opts.minFps 给一个时间下限（按 dt 补足），走慢时脚步不被拖慢，
// 代价是低速时脚底轻微打滑、推进-滑行的「滑」段被抬平一些——比低帧慢动作好看。
export function advanceStroke(dist, spec, n, opts = {}) {
  if (!(dist > 0)) return;
  const stridePx = swimSpec(spec).stridePx ?? 112;
  const perStroke = framesPerStroke(spec, n);
  const minFps = Number(opts.minFps) > 0 ? Number(opts.minFps) : 0;
  const floorDist = minFps * (Number(opts.dt) || 0) / 1000 * stridePx / perStroke;
  const next = state.motionModel.advance(state.GAIT, Math.max(dist, floorDist), {
    stridePx,
    framesPerStroke: perStroke,
    loop: !!(spec && spec.loop),
    n
  });
  state.GAIT.theta = next.theta; state.GAIT.phase = next.phase; state.GAIT.moved = next.moved;
}

// 移动动画（walk/dash）的帧率下限：绝不被位移拖成慢动作。
//
// 规则：显式 behaviors.swim.minFps 是唯一时间下限（默认 16，上限为素材 fps）。
// 不再有隐藏的「素材 fps 的 80%」规则：那会把 0.6× 专注巡航的 capricorn
// （位移锁相 12fps）硬抬回 16fps，也会把 8fps 外部宠物钉死；下限太高就是滑步。
// capricorn 显式设 minFps=8（专注巡航 12fps 不被抬、起步/收步最低 8fps），
// 外部宠物导入设 minFps=4。上限仍是素材 fps——低帧包不该被补得比原画还快。
// 起步/收势位移很小时，纯锁相会让帧率继续往下掉；minFps 只负责防止掉到极端
// 慢动作，低到低于该值时才会出现短暂的轻微打滑——这是保底，不是常态。
export function walkMinFps(spec) {
  const cap = Number(spec && spec.fps) > 0 ? Number(spec.fps) : 20;
  const cfg = Number(swimCfg().minFps) > 0 ? Number(swimCfg().minFps) : 16;
  return Math.min(cap, cfg);
}

export function walkCruise() {
  // 情绪决定巡航速度：低落时慢悠悠，兴奋时明显加快。
  return state.motionModel.cruise({
    moveSpeed: state.config.animations.walk.moveSpeed,
    speedScale: roamCfg().speedScale,
    moodSpeed: moodParams().speed
  });
}

// 播放速率 = 基准速率 × 速度比。只用于「没有位移」的站定状态；
// walk/dash 的相位已由 advanceStroke 跟真实位移锁死，不再吃这个调制。
export function phaseRate(spec) {
  if (!spec.phase) return 1;
  const base = state.state === "dash" ? state.config.animations.dash.moveSpeed : walkCruise();
  // 站定状态没有位移，速度不参与播放速率；掉头刹车段虽然 v>0，但它不是「站定在动」
  const mv = (state.state === "walk" || state.state === "dash") ? state.MOT.v : 0;
  return state.motionModel.rate({ phase: spec.phase, mv, base });
}

export function roamCfg() {
  return (state.config.behaviors && state.config.behaviors.roam) || {};
}

// 光标世界坐标：只在感知开着时信它。关掉感知后主进程停止采样，AWARE.px 是陈旧坐标，
// 拿它当「你在哪」会让宠物走向一个早就不存在的点。
export function cursorWorld(now = performance.now()) {
  const a = state.AWARE;
  if (!a || !a.has) return null;
  if (!Number.isFinite(a.px) || !Number.isFinite(a.py)) return null;
  // 判据是「采样新鲜度」而不是感知开关：关掉感知后主进程不再推光标，
  // 旧坐标会把宠物引到一个早就不存在的点；开着时 20Hz 推进，prevAt 一直是新的。
  // 被门禁钉住（holdUntil）的光标算常新鲜：那段时间不推采样是故意的。
  const held = a.holdUntil && now < a.holdUntil;
  if (!held && a.prevAt && now - a.prevAt > 3000) return null;
  return { x: a.px, y: a.py };
}

export function roamGoalContext(now) {
  const cursor = cursorWorld();
  const center = { x: state.P.x + state.P.w / 2, y: state.P.y + state.P.h / 2 };
  const wants = boredomWants(now);
  return {
    work: state.P.work,
    size: { width: state.P.w, height: state.P.h },
    pos: { x: state.P.x, y: state.P.y },
    roam: roamCfg(),
    cursor,
    cursorDist: cursor ? Math.hypot(cursor.x - center.x, cursor.y - center.y) : Number.POSITIVE_INFINITY,
    wantApproach: wantsApproach(now) && !state.quiet && !state.reducedMotion,
    boredom: state.DRIVES ? Number(state.DRIVES.boredom) || 0 : 0,
    withdrawn: isWithdrawnNow(),
    recent: state.ROAM.recentGoals,
    gapPx: Math.max(48, state.P.w * 0.45),
  };
}

export function startRoam(now) {
  // 先决定去做什么（意图），落点由意图算出；forceGoal 只给门禁/调试用
  const ctx = roamGoalContext(now);
  const forced = state.ROAM.forceGoal || null;
  state.ROAM.forceGoal = null;
  const goal = pickRoamGoal({ ...ctx, forceKind: forced,
    wantApproach: forced === "approach" ? true : ctx.wantApproach });
  state.ROAM.goal = goal;
  state.ROAM.recentGoals.push(goal.kind);
  while (state.ROAM.recentGoals.length > 6) state.ROAM.recentGoals.shift();
  state.ROAM.target = goal.target;
  state.ROAM.legStartAt = now;
  state.ROAM.legTime = 0;
  state.ROAM.legs++;
  state.walkDir = state.ROAM.target.x >= state.P.x ? 1 : -1;
  // 新的一段路从「已经面对目标」开始，别继承上一段没做完的掉头
  state.MOT.turnTo = 0; state.MOT.turnUntil = 0;
  // 自主随机冲刺已关闭：用户反馈「走走突然加速」很诡异。dash 仍可由显式命令
  //（AI 驱动、剧情动作、门禁）触发，但不再按 dashChance 随机插入走路段。
  state.ROAM.dashAt = 0;
  setState("walk", { silent: true });
  if (!state.quiet && Math.random() < 0.22 && state.lines.idle && state.lines.idle.length) {
    sayIdle("solitude", () => pick(state.lines.idle));
  }
}

// 到了边上就探头：唯一入口（巡逻到边 force=true，其它情况受冷却/同侧去重约束）。
// 以前只有「巡逻到站」和「随机走到边上」两条路会探头，被拖到边上、被 AI 送过去都不理人。
function pokeEdge(now, force = false) {
  if (!state.P.work) return false;
  // 离开桌沿就重置「这一侧看过了」：否则探头一次之后，同一边永远不再看
  const w0 = state.P.work, e0 = roamCfg().edgePeekPx ?? 30;
  const nearAny = state.P.x <= w0.x + e0 || state.P.x >= w0.x + w0.width - state.P.w - e0;
  if (!nearAny) state.WORLD.edgeSeen = null;
  const d = edgePeekDecision({
    now, x: state.P.x, work: state.P.work,
    size: { width: state.P.w, height: state.P.h },
    edgePx: roamCfg().edgePeekPx ?? 30,
    state: state.state, quiet: state.quiet, chatBeat: state.chatBeat,
    dragging: state.P.dragging, pressing: state.pressing, seam: !!state.BEH.seam,
    seen: state.WORLD.edgeSeen, lastAt: state.WORLD.lastEdgeAt, force,
  });
  if (!d) return false;
  state.WORLD.edgeSeen = d.side;
  state.WORLD.lastEdgeAt = now;
  state.WORLD.lastAt = now;
  state.WORLD.lastKind = "edge";
  state.WORLD.notices += 1;
  setState(d.look, { speakKind: "solitude" });
  spawnFx("dot", 2);
  return true;
}

// 你换了前台应用 → 抬头看一眼（有光标就朝光标，没有就按上次朝向翻一下）。
// 只做「注意到」，不改场景判定（场景在助理侧），也不抢正在做的事。
export function noteFrontApp(prevBrief, brief, now = performance.now()) {
  const side = (() => {
    const c = cursorWorld(now);
    if (!c) return 1;
    const cx = state.P.x + state.P.w / 2;
    return c.x >= cx ? 1 : -1;
  })();
  const trace = { skip: null };
  const d = frontNoticeDecision({
    now,
    prev: prevBrief && prevBrief.frontApp,
    next: brief && brief.frontApp,
    state: state.state, quiet: state.quiet, chatBeat: state.chatBeat,
    dragging: state.P.dragging, seam: !!state.BEH.seam,
    lastAt: state.WORLD.lastFrontAt, cursorSide: side, trace,
  });
  state.WORLD.lastSkip = d ? null : (trace.skip || "unknown");
  state.WORLD.frontApp = brief && brief.frontApp ? brief.frontApp : state.WORLD.frontApp;
  state.WORLD.frontAppAt = now;
  if (!d) return false;
  state.WORLD.lastFrontAt = now;
  state.WORLD.lastAt = now;
  state.WORLD.lastKind = "front";
  state.WORLD.notices += 1;
  setState(d.look, { silent: true });
  spawnFx("dot", 2);
  return true;
}

export function arriveRoam(now) {
  if (state.DRIVES.approachActive) markApproachArrived(now);
  state.ROAM.target = null;
  setState("idle", { silent: true });
  state.P.tx = state.P.x; state.P.ty = state.P.y;
  const r = roamCfg();
  // 累了就多歇一会儿：休息时长跟着情绪能量走，不是固定随机
  const rest = r.restMs * (0.6 + Math.random() * 1.2) * moodParams().rest;
  state.ROAM.nextAt = now + rest;
  // 到站反应不跟 arrive 同帧发生：先站定一拍（transition.arriveSeamMs，默认 200ms），
  // 再转头看你/探头/做自己的事。以前是「走着走着这一帧就已经转过头了」。
  const arriveBase = Number(state.config.behaviors && state.config.behaviors.transition
    && state.config.behaviors.transition.arriveSeamMs) || 200;
  const seam = scaleMs(state.config, arriveBase, "arrive");
  state.BEH.seam = { at: now + seam, run: () => arriveByGoal(now, r) };
}

// 到站做什么由「这段路是为了什么」决定，不再按概率乱抽：
//   去看你 → 转头看你（并给一点反应）；巡桌沿 → 探头回望内侧；找地方待着 → 一定做点什么；
//   随机逛（兜底）→ 保留原来那套概率。
function arriveByGoal(now, r) {
  const kind = state.ROAM.goal ? state.ROAM.goal.kind : "wander";
  if (state.quiet) return;
  if (kind === "approach") {
    // 到了就该「看你」：按光标相对身体的方向转头，而不是随机左顾右盼
    const cursor = cursorWorld();
    const cx = state.P.x + state.P.w / 2;
    const side = cursor ? (cursor.x >= cx ? "look_right" : "look_left") : null;
    if (side) setState(side, { speakKind: "solitude" });
    spawnFx("dot", 2);
    return;
  }
  if (kind === "patrol") {
    // 目标是桌沿，到了必然探头——走同一个入口（force），别再自己 setState 一份
    if (!pokeEdge(now, true)) {
      const w = state.P.work;
      const nearLeft = w && state.P.x <= w.x + (r.edgePeekPx ?? 30);
      setState(nearLeft ? "look_right" : "look_left", { speakKind: "solitude" });
    }
    return;
  }
  if (kind === "nest") {
    // 「自己找的地方」到了就得做点什么：连一串小动作（链上每一拍都走 act 记账）
    const first = buildChain(now, Math.random() < 0.5 ? "look_left" : "look_right");
    if (first) setState(first, { silent: true });
    return;
  }
  // wander：兜底保留旧行为（连招 / 打招呼）。贴边探头不在这里掷骰子——
  // 站定后 stepRoam 的 pokeEdge 会给一次确定的探头（同侧去重 + 冷却）。
  if (Math.random() < 0.38) {
    const first = buildChain(now, Math.random() < 0.5 ? "look_left" : "look_right");
    if (first) setState(first, { silent: true });
  } else if (Math.random() < 0.2 && state.lines.greet && state.lines.greet.length) {
    sayIdle("solitude", () => pick(state.lines.greet));
  }
}

export function pauseRoam(now, ms) {
  markApproachInterrupted();
  state.ROAM.pauseUntil = now + ms;
  state.ROAM.target = null;
  if (state.state === "walk") { setState("idle", { silent: true }); state.P.tx = state.P.x; state.P.ty = state.P.y; }
  state.ROAM.nextAt = now + ms;
}

export function settleRingLocomotion() {
  if (!(state.RING && state.RING.open)) return false;
  const next = applyRingOpenLocomotion({
    state: state.state,
    NAV: state.NAV,
    P: state.P,
    ROAM: state.ROAM,
  });
  if (state.ROAM) state.ROAM.target = null;
  if (next.settled) {
    setState("idle", { silent: true });
    if (state.P) { state.P.tx = next.tx; state.P.ty = next.ty; }
    if (state.MOT) { state.MOT.v = 0; state.MOT.ve = 0; }
    return true;
  }
  return false;
}

/**
 * 开环安顿：把正在播的临时动作/张望/语义态收成 idle。
 * 只在 openRing 里调用一次（不能放进每帧的 settleRingLocomotion，否则环开着时
 * 点的表情会被下一帧立刻收掉）。这样用户打开菜单后点任何表情都能按正常优先级播放。
 */
export function settleRingTransient() {
  if (!(state.RING && state.RING.open)) return false;
  if (!shouldSettleOnRingOpen(state.state)) return false;
  state.ROAM.target = null;
  setState("idle", { silent: true });
  if (state.P) { state.P.tx = state.P.x; state.P.ty = state.P.y; }
  if (state.MOT) { state.MOT.v = 0; state.MOT.ve = 0; }
  return true;
}

// 动作之间的空拍：这一拍里不接新行为（不开新路、不演下一拍），到点再执行延后的那一拍。
// run 是 frame.finishAction / 到站反应这类「原本会立刻执行」的收尾逻辑。
// 空拍期间被打断（用户点它、拖它、环打开）就丢掉这一拍，不抢回来。
export function stepSeam(now) {
  const s = state.BEH.seam;
  if (!s) return false;
  if (now < s.at) return true;
  state.BEH.seam = null;
  if (state.state !== "idle") return true;
  try {
    if (typeof s.run === "function") s.run();
  } catch { /* 一拍失败不能让主循环掉帧 */ }
  return true;
}

export function stepRoam(now, dt) {
  if (state.RING && state.RING.open) {
    settleRingLocomotion();
    return;
  }
  // 空拍优先：动作收尾/到站反应之间的那一拍，先站完再动
  if (stepSeam(now)) return;
  const r = roamCfg();
  if (state.NAV.frozen) return;
  // AI 驱动由 loop.js 在 stepRoam 之前调用；这里不再反向依赖 drive。
  // 门禁会通过 pet:cmd 强制一段路程，此时不受「自主漫游开关」限制
  if (!state.NAV.forced && (!state.roamOn || r.enabled === false || state.reducedMotion)) return;
  if (!state.P.ready) return;
  if (state.state === "sleep" || state.P.dragging || state.P.bouncing) return;

  if (state.state === "dash") { stepDash(now, dt); return; }
  if (state.state !== "walk" && state.state !== "idle") return;

  if (state.state === "walk") stepWalk(now, dt);
  else if (state.state === "idle" && pokeEdge(now)) {
    // 站定在桌沿 → 先探头看一眼（不打断漫游节奏：下一次 idle 再决定去哪）
  } else if (state.chatBeat === "listening" || state.chatBeat === "thinking") {
    // 只在听/想期间锁住自主漫游；面板开着但不在回合中（open）允许短暂安顿后恢复闲逛。
    // 刻意的 drive/move 由 loop.js 里的 applyDrive 接管；到站后也不因 pauseUntil 被清零而恢复闲逛。
  } else if (now >= state.ROAM.nextAt && now >= state.ROAM.pauseUntil) {
    // 冲刺结束后回到 idle，但这一段路的目的地还在 → 接着走完，别半路杵着
    if (state.ROAM.target) { setState("walk", { silent: true }); return; }
    startRoam(now);
  }
}

// 站住的速度门槛：低于它才算「已经停下」，这时才允许翻面。
// 8px/s 在 128pt 窗口里约 0.13px/帧，肉眼就是静止。
const TURN_STOP_V = 8;

// 到站判定距离。旧值 10px 时，减速末段会在 8fps 下限里拖约 1.2s（腿每 125ms 才换帧），
// 停下来的观感像卡住；提前到 20px 把这段低速尾巴砍掉一半多，仍保持接近目标。
const ARRIVE_DIST = 20;

// 行走：加速 → 巡航 → 减速 → 站稳。速度本身带惯性，不会一进 walk 就是满速。
export function stepWalk(now, dt) {
  const r = roamCfg(), m = motionCfg();
  if (!state.ROAM.target) { arriveRoam(now); return; }
  const dx = state.ROAM.target.x - state.P.x, dy = state.ROAM.target.y - state.P.y;
  const dist = Math.hypot(dx, dy);
  state.ROAM.legTime += dt;
  if (dist < ARRIVE_DIST || state.ROAM.legTime > r.maxLegMs) { arriveRoam(now); return; }
  const dirX = dx / (dist || 1), dirY = dy / (dist || 1);

  // 掉头是两拍：先沿原航向刹住，站定之后才翻面、重新起步。
  // 之前的写法是先翻 walkDir 再降速，画面上是「朝旧方向滑着走却已经翻面」，
  // 而且刹车那 190ms 还在朝新方向倒退（倒着滑）。现在刹车走惯性，转身发生在零速点。
  if (state.MOT.turnTo) {
    if (state.MOT.v <= TURN_STOP_V || now >= state.MOT.turnUntil) {
      state.walkDir = state.MOT.turnTo;
      state.MOT.turnTo = 0; state.MOT.turnUntil = 0;
    }
  } else if (Math.abs(dx) > 12) {
    const nd = dx > 0 ? 1 : -1;
    if (nd !== state.walkDir) {
      state.MOT.turnTo = nd;
      // turnMs 是这段刹停的兜底上限；正常情况刹车曲线先落到 TURN_STOP_V
      state.MOT.turnUntil = now + (m.turnMs ?? 420);
    }
  }
  const turning = !!state.MOT.turnTo;

  const cruise = walkCruise();
  // 减速段：最后 easeDist 内按剩余距离线性收敛，速度自然归零而不是撞上去
  let want = cruise * clamp(dist / m.easeDist, 0.2, 1);
  if (turning) want = 0;                    // 刹停期只减速，不朝新方向推进
  // 加速度受限：踩油门比松油门慢，所以加速和制动用不同上限
  // 情绪也影响「起步/收势的利落程度」：高能量起步更干脆，疲惫时慢慢加速
  const acc = (want > state.MOT.v ? m.accelPx : m.brakePx) * moodParams().accel;
  state.MOT.v += clamp(want - state.MOT.v, -acc * dt / 1000, acc * dt / 1000);
  state.MOT.peak = Math.max(state.MOT.peak, state.MOT.v);

  // MOT.v 是包络（门禁读它），MOT.ve 才是真正推进窗口的速度。
  // 不再乘推进脉冲：走路速度只由 cruise 与加减速曲线控制，避免忽快忽慢。
  state.MOT.ve = state.MOT.v;
  const step = state.MOT.ve * dt / 1000;
  const ox = state.P.x, oy = state.P.y;
  const minX = state.P.work.x, maxX = state.P.work.x + state.P.work.width - state.P.w;
  const minY = state.P.work.y, maxY = state.P.work.y + state.P.work.height - state.P.h;
  if (turning) {
    // 刹车段沿原航向滑完惯性（不是朝新目标倒退）
    state.P.x = clamp(ox + (state.MOT.ux || dirX) * step, minX, maxX);
    state.P.y = clamp(oy + (state.MOT.uy || dirY) * step, minY, maxY);
  } else {
    // 直接写位置，不再「设目标让弹簧去追」。
    // 弹簧稳态只兑现命令速度的 2/3（vx=1.342Δ、每帧只兑现 vx·s），
    // 结果就是动画按 210px/s 划水、窗口只挪 140px/s —— 这就是滑步的根因。
    // 现在速度本身已经由加减速曲线保证平滑，弹簧这一层只剩副作用。
    const k = Math.min(1, step / Math.max(dist, 0.001));
    state.P.x = clamp(ox + dx * k, minX, maxX);
    state.P.y = clamp(oy + dy * k, minY, maxY);
    state.MOT.ux = dirX; state.MOT.uy = dirY;
  }
  state.P.tx = state.P.x; state.P.ty = state.P.y;
  state.P.vx = 0; state.P.vy = 0;
  // 帧索引按「当前视角这套素材的帧数」推进；换视角时 setView 已把相位等比换算，
  // 划水周期不会断拍，也不会出现步频跟位移脱节。
  // 下限是常量（不随速度占比收放）：起步 20px/s、收尾 18px/s 那 0.5s 才是慢动作最刺眼的地方。
  const walkSpec = state.config.animations.walk;
  advanceStroke(Math.hypot(state.P.x - ox, state.P.y - oy), walkSpec,
                activeList().length || 60, { dt, minFps: walkMinFps(walkSpec) });

  // 自主随机冲刺入口已移除；显式 dash 走 assistant / 门禁命令。
}

// 冲刺：速度是一条钟形包络（加速 → 巡航 → 收到 45%），不是「瞬间 210px/s」。
// 收尾保留 45% 而不是归零，正是为了交回行走时速度连续、不出现急停。
export function stepDash(now, dt) {
  const spec = state.config.animations.dash, m = motionCfg();
  const n = activeList().length || 31;                 // 当前视角帧数：相位锁相用它
  const nominal = (state.frames.dash && state.frames.dash.length) || 31;  // 冲刺时长仍用标称 31 帧，
  if (!state.DASH.on) {                                             // 不因视角帧数不同而忽长忽短
    state.DASH.on = true; state.DASH.t = 0; state.DASH.edge = 0; state.DASH.dist = 0;
    // 包络时长与素材时长对齐，动作播完位移也收完，不会「动作停了还在滑」
    state.DASH.dur = Math.max(360, nominal / (spec.fps || 22) * 1000);
    // 入口速度连续：从走路交棒过来时带着巡航速度冲进去，而不是从 0 重新起步。
    // 以前 k 从 0 开始，每段冲刺开头都会先把人钉在原地 ~100ms（91→0→210）。
    state.DASH.v0 = clamp(state.MOT.v, 0, spec.moveSpeed);
    state.MOT.peak = 0;
  }
  state.DASH.t += dt;
  const p = clamp(state.DASH.t / state.DASH.dur, 0, 1);
  const up = m.dashAccelPct ?? 0.22, down = m.dashDecelPct ?? 0.32;
  const endRatio = m.dashEndRatio ?? 0.45;
  const k = state.motionModel.dashEnvelope({
    p, up, down, endRatio, k0: state.DASH.v0 / Math.max(1, spec.moveSpeed)
  });
  state.MOT.v = spec.moveSpeed * k;
  state.MOT.peak = Math.max(state.MOT.peak, state.MOT.v);

  state.MOT.ve = state.MOT.v;
  const left = state.P.work.x, maxX = state.P.work.x + state.P.work.width - state.P.w;
  const ox = state.P.x;
  let nx = state.P.x + state.walkDir * state.MOT.ve * dt / 1000;
  state.DASH.dist += state.MOT.ve * dt / 1000;           // 包络积分：拿它和窗口真实位移对账
  if (nx <= left || nx >= maxX) {
    // 触边掉头：不贴墙空游，也不把速度清零（否则会「撞一下停住」）
    state.walkDir = -state.walkDir;
    state.DASH.edge++;
    state.squash = 0.42;
    if (state.DASH.edge === 1) spawnFx("dot", 2);
    nx = state.P.x + state.walkDir * state.MOT.ve * dt / 1000;
  }
  state.P.x = state.P.tx = clamp(nx, left, maxX);
  state.P.ty = state.P.y;
  state.P.vx = 0; state.P.vy = 0;
  // 冲刺收尾会掉到 45% 速度（210 → 94px/s），纯锁相只剩 ~10fps，同样要给下限。
  advanceStroke(Math.abs(state.P.x - ox), spec, n, { dt, minFps: walkMinFps(spec) });
}

export function settlePose(dt) {
  const k = swimCfg().poseSpring ?? 0.16;
  const s = Math.min(1.5, dt / 16.67);
  for (const key in state.POSE) {
    state.POSE_V[key] = (state.POSE_V[key] + (state.POSE[key] - state.POSE_S[key]) * k * s) * Math.pow(0.80, s);
    state.POSE_S[key] += state.POSE_V[key] * s;
    if (Math.abs(state.POSE_S[key]) < 0.0006 && Math.abs(state.POSE[key]) < 0.0006) {
      state.POSE_S[key] = 0; state.POSE_V[key] = 0;
    }
  }
}

export function spawnFx(kind, n = 4) {
  const box = document.getElementById("fx");
  if (!box || state.quiet || state.reducedMotion || !state.microOn) return;
  const colors = { star: "#ffd76a", dot: "#7fd4ff", zzz: "#8fb8ff", note: "#9be7c4", excl: "#ff9e7a" };
  for (let i = 0; i < n; i++) {
    const el = document.createElement("span");
    el.className = "fx " + kind;
    if (kind === "zzz") el.textContent = "Z";
    else if (kind === "note") el.textContent = "♪";
    else if (kind === "excl") el.textContent = "!";
    const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.3;
    const dist = 34 + Math.random() * 56;
    el.style.setProperty("--dx", (Math.cos(ang) * dist).toFixed(1) + "px");
    el.style.setProperty("--dy", (Math.sin(ang) * dist).toFixed(1) + "px");
    el.style.setProperty("--rot", ((Math.random() - 0.5) * 140).toFixed(0) + "deg");
    el.style.setProperty("--dur", (900 + Math.random() * 600).toFixed(0) + "ms");
    el.style.setProperty("--c", colors[kind] || "#7fd4ff");
    el.style.left = (46 + (Math.random() - 0.5) * 30) + "%";
    el.style.top = (34 + (Math.random() - 0.5) * 22) + "%";
    box.appendChild(el);
    el.addEventListener("animationend", () => el.remove(), { once: true });
  }
}

export function microEnv(t) {
  const attack = easeOutBack(clamp(t / 0.32, 0, 1));
  const release = 1 - easeInOutCubic(clamp((t - 0.42) / 0.58, 0, 1));
  return clamp(Math.min(attack, release), 0, 1.25);
}

export function stepMicro(now) {
  const m = state.BEH.micro;
  if (!m) return;
  const t = (now - m.start) / m.dur;
  if (t >= 1) { state.BEH.micro = null; return; }
  // 移动中只保留轻微视线/耳尾反应：幅度压到 60%，避免和位移抢注意力
  const e = microEnv(t) * (m.moving ? 0.6 : 1);
  switch (m.name) {
    case "tilt":   state.POSE.lean = Math.sin(t * Math.PI * 2) * 0.9 * e; break;
    case "nod":    state.POSE.nod = Math.sin(t * Math.PI * 2) * e; break;
    case "shake":  state.POSE.shake = e; break;
    case "hop":    state.POSE.hop = e; state.POSE.puff = -e * 0.4; break;
    case "puff":   state.POSE.puff = e; break;
    case "wag":    state.POSE.wag = Math.sin(t * Math.PI * 4) * e; break;
    case "blink":  state.POSE.squint = e; state.POSE.glow = e * 0.3; break;
    case "spin":   state.POSE.spin = e; state.POSE.glow = e * 0.4; break;
    case "flinch": state.POSE.lean = -e * 1.3; state.POSE.puff = -e * 0.5; break;
    case "sigh":   state.POSE.puff = -e * 0.8; state.POSE.nod = e * 0.5; break;
  }
}

export function pickMicro(now, force) {
  const c = microCfg();
  if (!state.microOn || c.enabled === false || state.reducedMotion) return;
  // 兜底：站定待机之外（walk/dash/动作播放/对话/拖拽）一律不出微表情。
  if (!microAllowed({
    microOn: state.microOn,
    reducedMotion: state.reducedMotion,
    playingActionId: state.playingActionId,
    chatBeat: state.chatBeat,
    dragging: state.P.dragging,
    state: state.state,
  })) return;
  if (state.state === "sleep" || state.state === "drag" || state.state === "drop") return;
  // 动作之间的空拍只站一拍，不叠微表情（否则「缝」被小动作填满）
  if (state.BEH && state.BEH.seam) return;
  if (!force && now < state.BEH.nextMicroAt) return;
  // 移动中只从 moving 池里挑：走路时突然原地蹦一下/转一圈，是「运动意图不清晰」的主因
  const moving = state.state === "walk" || state.state === "dash";
  const filtered = state.behaviorModel.filterMicros(state.MICROS, moving, state.BEH.recent);
  if (filtered.reset) state.BEH.recent.length = 0;
  if (!filtered.pool.length) return;
  // 情绪影响眨眼频率：紧绷/疲惫时更常眨眼，兴奋时更爱蹦跳抖毛（后者靠间隔体现）
  const wOf = (m) => m.w * (m.name === "blink" ? moodParams().blink : 1);
  const chosen = state.behaviorModel.pickWeighted(filtered.pool, wOf, Math.random);
  if (!chosen) return;
  state.BEH.micro = { name: chosen.name, start: now, dur: chosen.dur * (1.0 + Math.random() * 0.35), moving: moving && chosen.moving };
  state.BEH.recent.push(chosen.name);
  state.BEH.microLog.push(chosen.name);   // 区间累计，上报后清空，避免采样点错过短动作
  while (state.BEH.recent.length > (c.noRepeat ?? 4)) state.BEH.recent.shift();
  const iv = c.intervalMs ?? [1500, 3600];
  state.BEH.nextMicroAt = now + (iv[0] + Math.random() * (iv[1] - iv[0]))
                    * microFactor() * moodParams().interval;
  if (chosen.fx) spawnFx(chosen.fx, 3);
}

export function buildChain(now, prefer) {
  const c = microCfg();
  // 2~3 个而不是 1~3：宁可少而完整，也不要零碎单发的小动作把节奏打散
  const n = 2 + Math.floor(Math.random() * 2);
  const arr = [];
  const pair = (a) => {
    // 上浮 / 下沉必须成对：有去有回，不留半截动作
    if (a === "rise") arr.push("sink");
    else if (a === "sink") arr.push("rise");
    else if (a === "cheer") arr.push("land");
  };
  let prev = state.state;
  if (prefer) { arr.push(prefer); prev = prefer; pair(prefer); prev = arr[arr.length - 1]; }
  for (let i = arr.length; i < n; i++) {
    let pool = state.ATOMIC.filter(a => a !== prev && !arr.includes(a));
    // 语义约束：着陆只能接在离地动作之后，不再「没起跳就落地」
    pool = pool.filter(a => a !== "land" || state.AIR[prev]);
    // 镜像 / 反向动作不紧挨着放，避免左右来回抽
    if (state.OPPOSITE[prev]) pool = pool.filter(a => a !== state.OPPOSITE[prev]);
    if (!pool.length) break;
    const a = pool[Math.floor(Math.random() * pool.length)];
    arr.push(a);
    pair(a);
    prev = arr[arr.length - 1];
  }
  state.BEH.chain = arr.slice(1);
  const iv = c.idleActionMs ?? [5500, 13000];
  state.BEH.nextActionAt = now + (iv[0] + Math.random() * (iv[1] - iv[0])) * chainFactor();
  return arr[0];
}

/** 交互记账唯一入口：点击/滚轮/长按经这里；rush 正常路径经这里，低耐心克制路径直接走 noteInteraction（不播 fx）。 */
export function noteInteract(now, key = "click") {
  noteInteraction(now, key);
  feelWarm("click", now);
  state.BEH.nextMicroAt = now + 600;
  spawnFx("star", 4);
}

export function handleHover(e) {
  const r = state.canvas.getBoundingClientRect();
  state.lastHoverAt = Date.now();
  state.parallax.tx = clamp(((e.clientX - r.left) / r.width - 0.5) * 2, -1, 1);
  state.parallax.ty = clamp(((e.clientY - r.top) / r.height - 0.5) * 2, -1, 1);
  // 鼠标偶尔凑近时给个惊喜，但限频，避免变成一靠近就抽风
  const hn = performance.now();
  if (hn - state.BEH.lastHoverFxAt > 11000 && !state.pressing) {
    state.BEH.lastHoverFxAt = hn;
    spawnFx("note", 2);
    if (Math.random() < 0.5) pickMicro(hn, true);
  }
}

export function spawnRipple(e) {
  const box = document.getElementById("fx");
  if (!box || state.reducedMotion) return;
  const r = state.stageEl.getBoundingClientRect();
  const el = document.createElement("span");
  el.className = "ripple";
  el.style.left = (e.clientX - r.left) + "px";
  el.style.top = (e.clientY - r.top) + "px";
  box.appendChild(el);
  el.addEventListener("animationend", () => el.remove(), { once: true });
}

export const moodCfg = () => (state.config && state.config.behaviors && state.config.behaviors.mood) || {};

   // 门禁临时覆盖：优先级最高，brief 每 2s 推送不能把它冲掉
export const moodOn = () => state.MOOD_GATE !== null ? state.MOOD_GATE
  : (state.MOOD_RENDER === null ? moodCfg().enabled !== false : state.MOOD_RENDER);

export const mRange = (group, key, t) => {
  const r = ((moodCfg()[group] || {})[key]) ?? [1, 1];
  return r[0] + (r[1] - r[0]) * clamp(t, 0, 1);
};

// 能量以唤醒度为主，愉悦度做小幅修正；warm 直接由愉悦度映射到 0..1
export const moodEnergy = () => clamp(state.MOOD.cur.a * 0.82 + (state.MOOD.cur.v + 1) * 0.09, 0, 1);

export const moodWarm = () => clamp((state.MOOD.cur.v + 1) / 2, 0, 1);

export const motionCfg = () => (state.config.behaviors && state.config.behaviors.motion) || {};

export const swimCfg = () => (state.config.behaviors && state.config.behaviors.swim) || {};

export const swimSpec = (spec) => ({ ...swimCfg(), ...((spec && spec.swim) || {}) });

export const framesPerStroke = (spec, n) =>
  Math.max(1, n / (swimSpec(spec).strokesPerLoop ?? 2));

export const microCfg = () => (state.config.behaviors && state.config.behaviors.micro) || {};

// 微动作缓动：起手 easeOutBack 带一丝过冲（有弹性），收势 easeInOutCubic 慢慢归零。
// 原来是整段 sin(pi*t) 的均匀钟形，起落对称所以显得「机械」。
export const easeOutBack = (x) => {
  const c1 = 1.70158, c3 = c1 + 1, u = x - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
};

export const easeInOutCubic = (x) => x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
