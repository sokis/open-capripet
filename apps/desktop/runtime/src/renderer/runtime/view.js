// runtime/view.js — 多视角选择与切换。

import { state } from "./state.js";
import { sprite } from "./scene.js";

// 向左走时是否使用源图自己的 running-left 行（而不是镜像 running-right）。
// 只在 walk 生效；dash 仍走原来的镜像逻辑，避免改变冲刺时长/帧数语义。
export function directionalLeftActive() {
  if (state.state !== "walk") return false;
  if (!(state.walkDir < 0)) return false;
  const list = sprite().walkLeft;
  return Array.isArray(list) && list.length > 0;
}

// 当前真正的帧序列：移动状态优先用视角库，其余状态仍走原状态帧。
export function activeList() {
  // v16 止损：视角素材经美术复核判定为崩坏，整库停用，移动一律用原版正面帧。
  // 不删代码是为了重做时能直接复用选择逻辑，但绝不能让它偷偷生效。
  if (state.config.viewSets && state.config.viewSets.enabled === false) {
    if (directionalLeftActive()) return sprite().walkLeft;
    return sprite().frames[state.state];
  }
  if (movingNow() && state.viewFrames[state.VIEW.key] && state.viewFrames[state.VIEW.key].length) return state.viewFrames[state.VIEW.key];
  return sprite().frames[state.state];
}

export function chooseViewKey(dx, dy) {
  const r = viewRules();
  const s1 = r.sideMaxSlope ?? 0.14, s2 = r.q3MaxSlope ?? 0.36;
  const slope = Math.abs(dy) / Math.max(0.02, Math.abs(dx));
  state.VIEW.slope = slope;
  const right = dx >= 0;
  if (slope >= s2) return dy < 0 ? "back" : "front";
  if (slope >= s1) return right ? "q3_r" : "q3_l";
  return right ? "side_r" : "side_l";
}

export function setView(key, now) {
  if (!state.viewFrames[key] || !state.viewFrames[key].length || key === state.VIEW.key) return false;
  const oldN = activeList().length || 1;
  const newN = state.viewFrames[key].length;
  // 各视角帧数不同，直接沿用绝对相位会从动作中段开播。
  // 按「周期进度」等比换算，划水节奏在切视角时不断拍。
  state.GAIT.phase = (state.GAIT.phase % oldN) / oldN * newN;
  if (state.SWIM.lastTex) { state.SWIM.prevTex = state.SWIM.lastTex; state.SWIM.xfadeAt = now; }
  state.VIEW.key = key;
  state.VIEW.want = key;
  state.VIEW.wantAt = now;
  state.VIEW.lastAt = now;
  state.VIEW.switches++;
  return true;
}

export function stepView(now, dt) {
  // v16 美术回滚：整库停用后连方向状态机都不跑，避免调试快照里残留假视角。
  if (state.config.viewSets && state.config.viewSets.enabled === false) return;
  if (!movingNow()) return;
  let ux = state.walkDir >= 0 ? 1 : -1, uy = 0;
  if (state.ROAM.target) {
    const ddx = state.ROAM.target.x - state.P.x, ddy = state.ROAM.target.y - state.P.y;
    const L = Math.hypot(ddx, ddy);
    if (L > 4) { ux = ddx / L; uy = ddy / L; }
  }
  const k = Math.min(1, (viewRules().smooth ?? 0.12) * Math.min(dt, 32) / 16.67);
  state.VIEW.dx += (ux - state.VIEW.dx) * k;
  state.VIEW.dy += (uy - state.VIEW.dy) * k;
  const want = state.VIEW.forced || chooseViewKey(state.VIEW.dx, state.VIEW.dy);
  if (want !== state.VIEW.want) { state.VIEW.want = want; state.VIEW.wantAt = now; return; }
  if (want === state.VIEW.key) return;
  if (now - state.VIEW.wantAt < (viewRules().dwellMs ?? 160)) return;
  setView(want, now);
}

// 起步/切状态时立刻摆好方向，避免「先摆正面尾、再忽然转成侧面」的硬切。
export function snapView(now) {
  if (state.config.viewSets && state.config.viewSets.enabled === false) return;
  let ux = state.walkDir >= 0 ? 1 : -1, uy = 0;
  if (state.ROAM.target) {
    const ddx = state.ROAM.target.x - state.P.x, ddy = state.ROAM.target.y - state.P.y;
    const L = Math.hypot(ddx, ddy);
    if (L > 4) { ux = ddx / L; uy = ddy / L; }
  }
  state.VIEW.dx = ux; state.VIEW.dy = uy;
  const want = state.VIEW.forced || chooseViewKey(ux, uy);
  state.VIEW.want = want; state.VIEW.wantAt = now;
  if (want !== state.VIEW.key) setView(want, now);
}

export const viewRules = () => (state.config.viewSets && state.config.viewSets.rules) || {};

export const movingNow = () => state.state === "walk" || state.state === "dash";
