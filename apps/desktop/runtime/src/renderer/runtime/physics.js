// runtime/physics.js — 物理引擎：弹簧跟随、抛掷、重力、弹跳与阻尼。

import { state } from "./state.js";

export function stepPhysics(dt) {
  if (!state.P.ready) return;
  const s = Math.min(dt, 32) / 16.67;   // 归一化到 60fps 步长，掉帧也不炸
  if (state.P.dragging) {
    state.P.vx = (state.P.vx + (state.P.tx - state.P.x) * 0.38 * s) * Math.pow(0.72, s);
    state.P.vy = (state.P.vy + (state.P.ty - state.P.y) * 0.38 * s) * Math.pow(0.72, s);
    state.P.x += state.P.vx * s;
    state.P.y += state.P.vy * s;
  } else if (state.P.bouncing) {
    state.P.vy += 0.85 * s;                    // 重力
    state.P.x += state.P.vx * s;
    state.P.y += state.P.vy * s;
    state.P.vx *= Math.pow(0.985, s);          // 空气阻力
    const floorY = Math.max(state.P.work.y,
      Math.min(state.P.groundY, state.P.work.y + state.P.work.height - state.P.h));
    if (state.P.y >= floorY) {
      state.P.y = floorY;
      if (Math.abs(state.P.vy) > 1.6) {
        state.P.vy = -Math.abs(state.P.vy) * 0.42;   // 弹跳能量衰减
        state.P.vx *= 0.82;
        state.squash = Math.min(1, 0.3 + Math.abs(state.P.vy) / 10);
      } else {
        state.P.vy = 0;
        state.P.vx *= 0.7;
        if (Math.abs(state.P.vx) < 0.25) {
          state.P.vx = 0; state.P.bouncing = false;
          state.P.groundY = state.P.y; state.P.tx = state.P.x; state.P.ty = state.P.y;
        }
      }
    }
  } else {
    // 目标由自主漫游驱动，阻尼跟随天然产生缓入缓出
    state.P.vx = (state.P.vx + (state.P.tx - state.P.x) * 0.28 * s) * Math.pow(0.82, s);
    state.P.x += state.P.vx * s;
    state.P.y += (state.P.ty - state.P.y) * 0.28 * s;
  }
  // 工作区边界是硬约束：越界就把位置钉回边界，弹跳中朝外的速度反向衰减。
  // 以前的「软边界」用 0.055 的弹簧慢慢拉回，600 尺寸贴边松手实测整窗越出
  // 屏幕 ~80px（窗口一小段时间真的在屏幕外）；拖动跟手弹簧的过冲同样会越界。
  const w = state.P.work;
  if (w && Number.isFinite(w.x) && Number.isFinite(w.y)
    && Number.isFinite(w.width) && Number.isFinite(w.height)) {
    const minX = w.x, maxX = Math.max(minX, w.x + w.width - state.P.w);
    const minY = w.y, maxY = Math.max(minY, w.y + w.height - state.P.h);
    const bouncing = !!state.P.bouncing;
    if (state.P.x < minX) {
      state.P.x = minX;
      if (bouncing && state.P.vx < 0) state.P.vx = -state.P.vx * 0.4;
    } else if (state.P.x > maxX) {
      state.P.x = maxX;
      if (bouncing && state.P.vx > 0) state.P.vx = -state.P.vx * 0.4;
    }
    if (state.P.y < minY) {
      state.P.y = minY;
      if (bouncing && state.P.vy < 0) state.P.vy = -state.P.vy * 0.4;
    } else if (state.P.y > maxY) {
      state.P.y = maxY;
      if (bouncing && state.P.vy > 0) state.P.vy = -state.P.vy * 0.4;
    }
  }
  // 只更新逻辑坐标。窗口是否搬动由 viewport.moveTo / step 决定，不在物理阶段发 IPC。
  const rx = Math.round(state.P.x), ry = Math.round(state.P.y);
  if (rx !== state.P.sx || ry !== state.P.sy) {
    state.P.sx = rx; state.P.sy = ry;
  }
}
