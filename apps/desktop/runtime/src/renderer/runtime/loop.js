// runtime/loop.js — 主循环：按固定顺序调用各子系统。

import { state } from "./state.js";
import { pick, speak } from "./bubble.js";
import { reportMoodApplied, settlePose, settleRingLocomotion, stepMemory, stepMood, stepRoam } from "./behavior.js";
import { drainArbiter } from "./intent.js";
import { applyDrive } from "./drive.js";
import { sayIdle, stampChatter, stepDrives } from "./drives.js";
import { setState } from "./machine.js";
import { stepPhysics } from "./physics.js";
import { invokeCap, stepAwareness, stepBehavior } from "./pointer.js";
import { clamp } from "../../../dist/vendor/renderer/pet-render-util.js";
import { ringPinOrigin } from "../capabilities/ring-layout.js";
import { planRingTickCaps } from "../capabilities/ring-liveness.js";
import { stepView } from "./view.js";
import { syncPointerIgnore } from "./assistant.js";
import { stepStory } from "./story.js";
import { stepBodyReport } from "./body-report.js";

export function tick(now) {
  requestAnimationFrame(tick);

  // 与窗口位置同频：120Hz 屏上一律隔帧渲染（60fps），被跳过的帧直接返回，
  // 保证「画出来的姿态」和「窗口挪到的位置」是同一帧的事实。
  if (now - state.lastFrameAt < state.FRAME_GAP) return;
  state.lastFrameAt = now;
  state.movedThisTick = false;
  state.ARBITER.tick += 1;
  drainArbiter();             // 上一 tick 挤不下的那条：这里补演（一 tick 一个）    // 动作预算按 tick 编号算，别用实际时间（掉了多少帧都不影响语义）
  const dt = state.lastTickAt ? Math.min(60, now - state.lastTickAt) : 16;
  state.lastTickAt = now;

  // v20 单帧流水线：先把所有「状态」算完，最后一次画，render 只读本帧真值。
  // 旧顺序把 render 夹在中间：位置/相位是 stepRoam 算的、POSE 是 settlePose
  // 兑现的，两者都在 render 之后 → 画面永远慢半拍，微动作还要再等一帧。
  stepMood(dt);            // 情绪先插值：下面所有表现参数都读同一份连续值
  stepDrives(now, dt);
  stepMemory(dt);         // 「记住你」的亲近度按时间退，不靠 tick 事件
  reportMoodApplied(now);
  stepAwareness(now, dt);  // 感知：视线目标 + rush/nudge 决策
  // AI 驱动优先：激活时本帧运动由 drive 接管，自主漫游整体让位。
  // 开环时暂停漫游/驱动走位，但把 locomotion 收成循环 idle，精灵帧继续走。
  // 剧情占用时不做自主漫游/AI 驱动走位（动作仍由播放器推进）。
  const storyOn = stepStory(now);
  if (state.RING && state.RING.open) settleRingLocomotion();
  else if (!storyOn && !applyDrive(now, dt)) stepRoam(now, dt);
  stepPhysics(dt);         // 物理：P.x/P.y 定稿，阴影 lift 取本帧真值
  stepView(now, dt);       // 视角：基于本帧位置与 walkDir 定朝向
  stepBehavior(now, dt);   // 行为：写 POSE 目标 + 微动作
  settlePose(dt);          // POSE 目标 → 弹簧实际值，本帧立即兑现
  // v20 帧顺序探针：记下 render 之前的最新真值，render 开头会核对它读到的
  // phase/POSE 是否与之一致，一致才说明画面没有慢半拍（门禁读 frameCoherent）。
  state.FEEL.beforeRender = { phase: state.GAIT.phase, x: state.P.x, lean: state.POSE_S.lean };
  const frame = {
    now, dt,
    pos: { x: state.P.x, y: state.P.y },
    state: state.state,
    seq: state.BEH.history.slice(-12).join(">") || "-",
    micro: state.BEH.microLog.length ? state.BEH.microLog.join(",") : "-",
    aware: state.AWARE.events.length ? state.AWARE.events.join(",") : "-",
    poseChanged: false,
    moved: false,
    onReport: () => { state.BEH.microLog.length = 0; state.AWARE.events.length = 0; },
    ringOpen: !!(state.RING && state.RING.open),
    // 开环时仍每帧钉住开花窗，禁止把窗口冻在原地。
    ringPin: (state.RING && state.RING.open)
      ? ringPinOrigin({ x: state.P.x, y: state.P.y }, state.RING.offset)
      : null,
  };
  state.currentFrame = frame;
  invokeCap("ring", "step", frame);
  const liveCaps = planRingTickCaps(frame.ringOpen);
  if (liveCaps.includes("viewport")) invokeCap("viewport", "step", frame);
  state.movedThisTick = !!frame.moved;
  // 穿透状态跟着「宠物在哪 + 光标在哪」走，而不是跟着 mousemove 走：
  // 宠物走到静止的光标底下时也必须立刻切成可点（40ms 节流在函数内部）。
  syncPointerIgnore();
  if (liveCaps.includes("renderer")) invokeCap("renderer", "draw", frame);
  invokeCap("telemetry", "collect", frame);
  state.currentFrame = null;
  const overlay = state.kernel.capabilities.get("render.overlay");
  if (overlay && typeof overlay.render === "function") {
    overlay.render(now, dt, state.P.w || window.innerWidth, state.P.h || window.innerHeight);
  }

  const behaviors = state.config.behaviors || {};
  if (state.state === "idle" && behaviors.idleTimeoutSec && now - state.sleepSince > behaviors.idleTimeoutSec * 1000) setState("sleep", { speakKind: "situation" });
  if (state.state === "sleep" && behaviors.sleepAutoWakeSec && now - state.sleepEnteredAt > behaviors.sleepAutoWakeSec * 1000) setState("idle", { speakKind: "solitude" });
  // 自主开口：无聊驱动（S2）。idleChat 仅门禁逃生舱：绕过准入但仍盖戳。
  const idleBubbleMs = (behaviors.idleBubbleSec ?? 8) * 1000;
  if (behaviors.idleChat === true) {
    // 门禁逃生舱：绕过准入但仍盖戳；间隔未到就什么都不做，不再落到导演分支。
    if (state.state === "idle" && !state.quiet && idleBubbleMs > 0
      && now - state.lastBubbleAt > idleBubbleMs && state.lines.idle && state.lines.idle.length) {
      if (speak(pick(state.lines.idle), { priority: "idle" })) {
        stampChatter(now);
        state.lastBubbleAt = now;
      }
    }
  } else if (state.state === "idle" && !state.quiet && !state.chatBeat) {
    sayIdle("solitude", () => (state.lines.idle && state.lines.idle.length ? pick(state.lines.idle) : ""), now);
  }
  // 没有 hover 事件时也让光照/视差缓慢游走。必须是「赋值」：
  // 写成 a*0.995 + sin 会逐帧累加，稳态振幅被放大 200 倍，把角色转没了。
  if (Date.now() - state.lastHoverAt > 1500) {
    // 没被指着时，身体朝向跟着全局光标缓慢转，再叠一层极慢的自主游走
    state.parallax.tx = clamp(Math.sin(now / 3400) * 0.18 + (state.awareOn ? state.AWARE.gazeX * 0.50 : 0), -1, 1);
    state.parallax.ty = clamp(Math.cos(now / 4300) * 0.12 + (state.awareOn ? state.AWARE.gazeY * 0.35 : 0), -1, 1);
  }
  // B0.1 身体感知：1Hz + 状态/动作/故事变化（签名去重）经 pet:percept 上报。
  stepBodyReport(now);
  // 几何看门狗（诊断）：关环且没 band 时，宠物画布应铺满基础窗 (0,0)。若偶发「宠物跑到画布右下角」，
  // 这里会把当时的 c 矩形 / P / window / offset / world 样式写进宿主日志（.gate.log）供定位。
  if (now - (state.geomWatchAt || 0) >= 500) {
    state.geomWatchAt = now;
    const cw = state.canvas, worldEl = state.petWorld;
    const closed = state.RING && state.RING.phase === "closed" && !state.RING.open;
    const bandOn = !!(state.BUBBLE && state.BUBBLE.mode === "band" && state.BUBBLE.id);
    if (cw && worldEl && closed && !bandOn && state.P && state.P.w) {
      try {
        const r = cw.getBoundingClientRect();
        if (r.x > 1 || r.y > 1 || Math.abs(r.width - state.P.w) > 2 || Math.abs(r.height - state.P.h) > 2) {
          const msg = `[geom] off c=${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} P=${Math.round(state.P.x)},${Math.round(state.P.y)},${state.P.w}x${state.P.h} win=${window.innerWidth}x${window.innerHeight} off=${JSON.stringify(state.RING.offset)} world=${String(worldEl.style.cssText).slice(0, 160)}`;
          if (window.petAPI && typeof window.petAPI.hostLog === "function") window.petAPI.hostLog(msg);
        }
      } catch { /* 看门狗不得影响主循环 */ }
    }
  }
}
