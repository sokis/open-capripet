// capabilities/ring-liveness.js — 星环打开时的存活策略：菜单不走开，宠物仍活着。

export function ringOpenMotionPolicy() {
  return {
    stepViewport: true,
    stepRender: true,
    stepMicro: true,
    holdRoam: true,
    holdApproach: true,
    holdCurious: true,
    holdNudge: true,
    holdActionChains: true,
    settleLocomotionToIdle: true,
    setNavFrozen: false,
  };
}

export function isLocomotionState(name) {
  return name === "walk" || name === "dash";
}

// 开环时除了走/跑，还要把正在播的临时动作/张望/语义态收成 idle：
// 否则菜单一开宠物还停在 greet/interact/crouch 之类的高优先级状态，
// 点环上的表情会被 canPlayOver 判 busy（用户看到的「现在动不了」）。
// 拖拽/弹跳/睡觉/落地不在这里收：拖拽时根本不能开环，睡觉应保留到用户点表情或休息。
const RING_OPEN_HOLD_STATES = new Set(["idle", "sleep", "drag", "drop", "walk", "dash"]);
export function shouldSettleOnRingOpen(stateName) {
  return typeof stateName === "string" && !RING_OPEN_HOLD_STATES.has(stateName);
}

/** 开环时必须继续调用的能力槽。与是否开环无关：开环不得丢掉视口或绘制。 */
export function planRingTickCaps(ringOpen, policy = ringOpenMotionPolicy()) {
  void ringOpen;
  const caps = [];
  if (policy.stepViewport) caps.push("viewport");
  if (policy.stepRender) caps.push("renderer");
  return caps;
}

/**
 * 把 walk/dash 收成循环 idle 的纯函数，供开环与单测共用。
 * 绝不把 NAV.frozen 设为 true（除非策略被改坏，单测会抓住）。
 */
export function applyRingOpenLocomotion(snapshot = {}) {
  const policy = ringOpenMotionPolicy();
  const next = {
    state: snapshot.state,
    settled: false,
    navFrozen: !!(snapshot.NAV && snapshot.NAV.frozen),
    target: snapshot.ROAM && snapshot.ROAM.target ? { ...snapshot.ROAM.target } : null,
    tx: snapshot.P ? snapshot.P.tx : undefined,
    ty: snapshot.P ? snapshot.P.ty : undefined,
  };
  if (policy.setNavFrozen) next.navFrozen = true;
  if (policy.settleLocomotionToIdle && isLocomotionState(snapshot.state)) {
    next.state = "idle";
    next.settled = true;
    next.target = null;
    if (snapshot.P) {
      next.tx = snapshot.P.x;
      next.ty = snapshot.P.y;
    }
  }
  return next;
}

/** 待命呼吸：沿用现有 lean/puff 语言，略加强，减动时静止。 */
export function ringAwaitingPose(now, opts = {}) {
  if (opts.reduced) return { puff: 0, lean: 0 };
  const t = (Number(now) || 0) / 1000;
  return {
    puff: Math.sin(t * 1.35) * 0.22,
    lean: Math.sin(t * 0.72) * 0.10,
  };
}
