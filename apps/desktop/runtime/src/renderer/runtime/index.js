// runtime/index.js — 组装绑定、门禁门面与启动；主循环见 loop.js。
// 模块之间用 import/export 传递函数，用 state.js 的 store 读写可变状态。
import { state, uiEvent, bootConfig, legacyBase, assetUrl, wantCfg } from "./state.js";
import { clamp } from "../../../dist/vendor/renderer/pet-render-util.js";
import { dismissBubble, pick, showBubble, speak } from "./bubble.js";
import { loadLines, reloadPersonaLines, loadImage } from "./media.js";
import { activeList, chooseViewKey, setView, stepView, snapView, viewRules, movingNow } from "./view.js";
import { setState, canInterrupt } from "./machine.js";
import { stepPhysics } from "./physics.js";
import { sprite, disposeTex, createSpriteProvider, bootKernelPlugins, hotSwapSkin, texOf, initGL, initFlat, readAtlasManifest, framesFromAtlas, fitGLResolution } from "./scene.js";
import { loadAll } from "./assets.js";
import { stateFacing, isFlipped, captureGhostPixels, render, renderFlat, warmupRender } from "./frame.js";
import { moodParams, stepMood, setMoodFromBrief, reportMoodApplied, strokePulse, advanceStroke, walkCruise, phaseRate, roamCfg, startRoam, arriveRoam, pauseRoam, stepRoam, stepWalk, stepDash, settlePose, spawnFx, microEnv, stepMicro, pickMicro, buildChain, noteInteract, handleHover, spawnRipple, moodCfg, moodOn, mRange, moodEnergy, moodWarm, motionCfg, swimCfg, swimSpec, framesPerStroke, microCfg, easeOutBack, easeInOutCubic } from "./behavior.js";
import { clampDriveTarget, reportDrive, clearDrive, onDriveCommand, applyDrive, bindDrive } from "./drive.js";
import { logAware, stepAwareness, stepBehavior, invokeCap, placeViewport, bindDisplayMetrics, installRendererCapabilities, playStageAnim, onSysStats, bindPointer, driveDebug } from "./pointer.js";
import { noteOverstim, refuseOverstim } from "./overstim.js";
import { sayIdle } from "./drives.js";
import { clickReactions, pushVel, releaseVel, abortPress, applyConfigPatch, applySettings, bindUi } from "./ui.js";
import { playAction, findAction } from "./actions.js";
import { setClickThrough, hitPet, viewportKindNow, syncPointerIgnore, applyChatBeat, petDebug, bindAssistant } from "./assistant.js";
import { runOnboarding, skipOnboarding, ONBOARD_STEPS } from "./onboarding.js";
import { debugAct } from "./intent.js";
import { tick } from "./loop.js";
import { storySnapshot } from "./story.js";
import { createRingCapability, ringState, ringDebug } from "../capabilities/ring.js";
import { installBodyReporter } from "./body-report.js";

bindDrive();
bindUi();
bindPointer();
bindAssistant();
installBodyReporter();
const ringCapability = createRingCapability();
state.kernel.capabilities.register("ring", ringCapability);
ringCapability.setup();

const api = {
  uiEvent,
  bootConfig,
  legacyBase,
  assetUrl,
  wantCfg,
  clamp,
  dismissBubble,
  pick,
  showBubble,
  loadLines,
  reloadPersonaLines,
  loadImage,
  activeList,
  chooseViewKey,
  setView,
  stepView,
  snapView,
  viewRules,
  movingNow,
  setState,
  canInterrupt,
  stepPhysics,
  sprite,
  disposeTex,
  createSpriteProvider,
  bootKernelPlugins,
  hotSwapSkin,
  texOf,
  initGL,
  initFlat,
  readAtlasManifest,
  framesFromAtlas,
  loadAll,
  stateFacing,
  isFlipped,
  captureGhostPixels,
  render,
  renderFlat,
  moodParams,
  stepMood,
  setMoodFromBrief,
  reportMoodApplied,
  strokePulse,
  advanceStroke,
  walkCruise,
  phaseRate,
  roamCfg,
  startRoam,
  arriveRoam,
  pauseRoam,
  stepRoam,
  stepWalk,
  stepDash,
  settlePose,
  spawnFx,
  microEnv,
  stepMicro,
  pickMicro,
  buildChain,
  noteInteract,
  handleHover,
  spawnRipple,
  moodCfg,
  moodOn,
  mRange,
  moodEnergy,
  moodWarm,
  motionCfg,
  swimCfg,
  swimSpec,
  framesPerStroke,
  microCfg,
  easeOutBack,
  easeInOutCubic,
  clampDriveTarget,
  reportDrive,
  clearDrive,
  onDriveCommand,
  applyDrive,
  bindDrive,
  logAware,
  stepAwareness,
  stepBehavior,
  invokeCap,
  placeViewport,
  bindDisplayMetrics,
  installRendererCapabilities,
  playStageAnim,
  onSysStats,
  bindPointer,
  noteOverstim,
  refuseOverstim,
  clickReactions,
  playAction,
  findAction,
  pushVel,
  releaseVel,
  abortPress,
  applyConfigPatch,
  applySettings,
  bindUi,
  setClickThrough,
  hitPet,
  viewportKindNow,
  syncPointerIgnore,
  runOnboarding,
  skipOnboarding,
  applyChatBeat,
  petDebug,
  bindAssistant,
  tick
};

// 门禁与 DevTools 的薄门面：函数来自真实 export，字段转发到 store。
// 模块之间不得通过这个全局通信。
window.PetRuntime = new Proxy(api, {
  get(target, prop, receiver) {
    if (prop in target) return Reflect.get(target, prop, receiver);
    if (typeof prop === "string" && prop in state) return state[prop];
    return undefined;
  },
  set(_target, prop, value) {
    if (typeof prop === "string" && prop in state) {
      state[prop] = value;
      return true;
    }
    return false;
  },
  has(target, prop) {
    return prop in target || (typeof prop === "string" && prop in state);
  }
});
window.__petDebug = petDebug;
window.__petDebug.onboardSteps = ONBOARD_STEPS;
window.__petDebug.driveDebug = driveDebug;
window.__petDebug.ringState = ringState;
window.__petDebug.ringDebug = ringDebug;
window.__petDebug.actIntent = debugAct;
window.__petDebug.storyState = storySnapshot;

export async function boot() {
  try {
    state.packInfo = typeof window.petAPI.getActivePackInfo === "function"
      ? await window.petAPI.getActivePackInfo().catch(() => null)
      : null;
    state.config = await bootConfig();
    if (state.pendingConfigPatch) {
      const p = state.pendingConfigPatch;
      state.pendingConfigPatch = null;
      applyConfigPatch(p);
    }
    await bootKernelPlugins();
    await loadAll();
    // GL 就绪、素材齐了先预热一次（详见 warmupRender）：把 300~400ms 的
    // 首帧编译成本挡在「宠物登场」之前，别让它变成用户看见的第一下卡顿。
    warmupRender();
    const { win, pet, work, base, displays } = await window.petAPI.getMoveBounds();
    // 整窗重载可能发生在星环开花期间（换包/换肤/扩展）。live 窗是开花尺寸，
    // 不能拿它当宠物基础尺寸：先把开花窗收回去，再用开环前的 base 建立 P。
    const baseW = (base && base.width) || win.width;
    const baseH = (base && base.height) || win.height;
    const wasBloomed = win.width > baseW * 1.5 + 1 || win.height > baseH * 1.5 + 1;
    if (wasBloomed && window.petAPI && typeof window.petAPI.ringBloom === "function") {
      try {
        await window.petAPI.ringBloom({
          open: false,
          base: {
            x: (base && Number.isFinite(base.x)) ? base.x : win.x,
            y: (base && Number.isFinite(base.y)) ? base.y : win.y,
            w: baseW, h: baseH,
          },
        });
      } catch { /* 收不回去也按 base 建 P，至少不再把开花尺寸当基础尺寸 */ }
    }
    const stable = pet || (wasBloomed ? base : win) || win;
    const px = stable.x;
    const py = stable.y;
    state.P.x = state.P.tx = state.P.sx = px;
    state.P.y = state.P.ty = state.P.sy = py;
    state.P.w = stable.width;
    state.P.h = stable.height;
    state.P.work = work; state.P.groundY = py;
    fitGLResolution();
    state.displayAreas = Array.isArray(displays) && displays.length ? displays : (work ? [work] : []);
    state.P.ready = true;
    await installRendererCapabilities({ win: { x: px, y: py, width: state.P.w, height: state.P.h }, base: { width: baseW, height: baseH }, work });
    const t0 = performance.now();
    state.stateStart = state.switchAt = t0;
    state.ROAM.nextAt = t0 + 2600;                  // 打完招呼就开始溜达
    state.DRIVES.lastInteractAt = t0;
    state.BEH.lastHoverFxAt = t0;
    state.BEH.nextMicroAt = t0 + 3200;              // 开场先安静几秒再开始小动作
    state.BEH.nextActionAt = t0 + 6500;
    state.AWARE.prevAt = state.AWARE.lastMoveAt = t0;
    state.AWARE.lastNudgeAt = t0;
    state.AWARE.lastSurpriseAt = t0 - 10000;  // 开场就允许一次「被快甩过来的鼠标吓一跳」
    state.AWARE.lastCuriousAt = t0 - 30000;   // 首次「久未互动」不必等满一个冷却周期
    // 启动动作由主进程的 enter（launch/login）决定，boot 这里先保持 idle。
    setState("idle", { silent: true });
    requestAnimationFrame(tick);
    if (!state.GATE && state.config.bubble && state.config.bubble.enabled) {
      window.petAPI.getOnboarded().then((done) => {
        if (!done) return runOnboarding();
        // 启动时打一声招呼：只一次，安静模式不打扰。
        const arr = state.lines.greet || state.lines.idle || [];
        if (arr.length) {
          setTimeout(() => {
            sayIdle("boot", () => pick(arr), performance.now());
          }, 1000);
        }
      });
    } else if (!state.GATE && state.config.bubble && !state.config.bubble.enabled && !state.quiet && !state.bubblePauseExplained) {
      // 情境把闲聊气泡关了：启动时解释一次，别让用户以为小羯坏了。
      state.bubblePauseExplained = true;
      try { sessionStorage.setItem("bubblePauseExplained", "1"); } catch { /* 忽略 */ }
      setTimeout(() => speak(
        "专注模式：我先安静陪着，重要提醒照样会响",
        { priority: "idle", force: true, instant: true }), 1200);
    }
  } catch (e) {
    window.petAPI.rendererError({ reason: "boot", message: String(e) });
  }
}

export { state, tick, applyChatBeat, petDebug };
