// runtime/drive.js — AI 驱动覆盖层：把目标写进 ROAM，以 walk 推进，并上报到达/打断。

import { state } from "./state.js";
import { stepWalk } from "./behavior.js";
import { canInterrupt, setState } from "./machine.js";
import { findAction } from "./actions.js";
import { act } from "./intent.js";
import { clamp } from "../../../dist/vendor/renderer/pet-render-util.js";
import { markApproachInterrupted } from "./drives.js";

export function clampDriveTarget(x, y) {
  const w = state.P.work;
  if (!w) return { x, y };
  return {
    x: clamp(x, w.x, w.x + w.width - state.P.w),
    y: clamp(y, w.y, w.y + w.height - state.P.h),
  };
}

export function reportDrive(status, extra) {
  state.DRIVE.lastDriveReportAt = performance.now();
  try {
    if (window.petAPI && window.petAPI.petDriveState) {
      window.petAPI.petDriveState({
        status,
        mode: state.DRIVE.mode,
        pos: { x: Math.round(state.P.x), y: Math.round(state.P.y) },
        state: state.state,
        ...(extra || {}),
      });
    }
  } catch { /* 上报失败不影响运动 */ }
}

// 用户点击/拖拽、宿主 stop、到达都走这里，保证只发一次 interrupted。
export function clearDrive(reason) {
  const D = state.DRIVE;
  if (!D.active) return;
  // 先中断靠近腿，再丢目标：避免下一帧 stepWalk → arriveRoam 被当成到达、误入 rush 宽限。
  markApproachInterrupted();
  D.active = false;
  D.mode = null;
  D.target = null;
  state.ROAM.target = null;
  reportDrive("interrupted", { reason });
}

// 主进程 → 渲染器。跟随模式由主进程按节奏重发 follow，渲染器不自己判断光标。
export function onDriveCommand(cmd) {
  const D = state.DRIVE;
  if (!cmd || typeof cmd !== "object") return;
  if (cmd.type === "stop") { clearDrive("host"); return; }
  if (cmd.type === "move") {
    if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) return;
    D.active = true; D.mode = "move";
    D.target = clampDriveTarget(cmd.x, cmd.y);
    reportDrive("accepted");
    return;
  }
  if (cmd.type === "follow") {
    D.active = true; D.mode = "follow";
    if (Number.isFinite(cmd.x) && Number.isFinite(cmd.y)) {
      D.target = clampDriveTarget(cmd.x, cmd.y);
    }
    // 跟随每 100ms 一条指令，只按节流上报，不刷屏
    if (performance.now() - D.lastDriveReportAt > 1000) reportDrive("accepted");
    return;
  }
  if (cmd.type === "pose") {
    if (typeof cmd.state !== "string" || !cmd.state) return;
    // 能映射到目录动作的姿态也走 act(source:agent)：与点击/卡片/剧情同一套仲裁与反馈；
    // 映射不到（idle/sleep 这类非目录状态）才退回 canInterrupt + setState。
    const catalog = Array.isArray(state.config && state.config.actions) ? state.config.actions : [];
    const action = findAction(catalog, cmd.state)
      || catalog.find((a) => Array.isArray(a.states) && a.states.includes(cmd.state))
      || null;
    if (action) {
      const r = act({
        source: "agent", kind: "play", actionHint: action.id,
        state: cmd.state, explicit: true, silent: true, instant: true,
      });
      if (r && r.ok) reportDrive("accepted");
      else reportDrive("denied", { reason: (r && r.reason) || "priority", wanted: cmd.state });
      return;
    }
    // 目录外强切姿态会绕过状态优先级：高优先级动作（拖拽/落地/互动）时拒绝。
    if (canInterrupt(state.state, cmd.state)) {
      setState(cmd.state, { silent: true });
      reportDrive("accepted");
    } else {
      reportDrive("denied", { reason: "priority", wanted: cmd.state });
    }
    return;
  }
  if (cmd.type === "wander") {
    // AI 驱动让位给自主漫游；intensity 先存着，M1 只保证开关语义。
    clearDrive("wander");
    state.roamOn = cmd.on !== false;
    if (Number.isFinite(cmd.intensity)) state.ROAM.intensity = clamp(cmd.intensity, 0, 1);
  }
}

// 帧内接管：返回 true 表示本帧由 drive 处理，自主漫游跳过。
export function applyDrive(now, dt) {
  const D = state.DRIVE;
  if (!D.active) return false;
  if (!state.P.ready) return true;
  if (state.P.dragging || state.P.bouncing) { clearDrive("user"); return true; }
  if (state.state === "sleep") setState("idle", { silent: true });
  if (!D.target) return true;
  // 接管靠近腿时先中断，到达不应记成 approach 宽限。
  if (state.DRIVES && state.DRIVES.approachActive) markApproachInterrupted();
  state.ROAM.target = D.target;
  // AI 驱动不受自主漫游的单段超时限制（那会把长距离移动误判成「到了」并清掉目标）；
  // 到达由 stepWalk 的距离判定，用户随时可打断。
  state.ROAM.legTime = 0;
  // 清掉自主暂停只影响闲逛计时；对话中的漫游锁看 chatBeat，不看 pauseUntil。
  state.ROAM.pauseUntil = 0;
  if (state.state !== "walk" && state.state !== "dash") setState("walk", { silent: true });
  stepWalk(now, dt);
  if (!state.ROAM.target) {
    // stepWalk 到站后调 arriveRoam 清空 target —— 这一帧就是到达。
    D.active = false; D.mode = null;
    reportDrive("arrived");
  }
  return true;
}

export function bindDrive() {

  // 位置由主进程从 win.getBounds() 直接读（窗口跟随宠物），状态走既有的 pet:state，
  // 所以这里不需要再报位置心跳。
  if (window.petAPI && window.petAPI.onPetDrive) {
    window.petAPI.onPetDrive((cmd) => onDriveCommand(cmd));
  }
}
