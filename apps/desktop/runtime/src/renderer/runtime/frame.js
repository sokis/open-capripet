// runtime/frame.js — 每帧绘制与朝向。

import { state, wantCfg } from "./state.js";
import { scaleMs } from "../../../dist/vendor/renderer/pet-timing.js";
import { framesPerStroke, moodOn, moodParams, phaseRate, swimCfg } from "./behavior.js";
import { setState } from "./machine.js";
import { sprite, texOf } from "./scene.js";
import { clamp } from "../../../dist/vendor/renderer/pet-render-util.js";
import { activeList, directionalLeftActive, movingNow } from "./view.js";
import { act } from "./intent.js";
import { findActionByState } from "../../../dist/vendor/renderer/pet-action-catalog.js";
import { sayIdle } from "./drives.js";
import { pick } from "./bubble.js";
import { advanceDurTime, isValidFrameDurations, phaseFromDurations, phaseStep } from "../../../dist/vendor/renderer/pet-timing.js";
import { GAZE_PROX_MIN, pickLookIndex } from "../../../dist/vendor/renderer/pet-roam.js";

export function stateFacing() {
  const a = (state.config.animations && state.config.animations[state.state]) || {};
  return a.facing || "front";
}

export function isFlipped() {
  // v18：walk/dash 素材是朝左的（鱼尾偏右 23~26px，见 assets/pet-profile.json）。
  // 以前误标 front，这里直接 return false，往右漫游时角色仍朝左 = 倒退。
  // 现在两者统一标 left，按 walkDir 镜像；规则一致，切状态也不会硬跳。
  // v15 视角库停用后 viewFrames 恒空，下面这条只留作重做时的保护。
  if (movingNow() && state.viewFrames[state.VIEW.key] && state.viewFrames[state.VIEW.key].length) return false;
  // 向左走且源图自带 running-left 行时，帧本身已经朝左，不能再镜像。
  if (directionalLeftActive()) return false;
  const face = stateFacing();
  if (face === "front") return false;                      // 正面视角镜像无意义
  const fc = (state.config.behaviors && state.config.behaviors.facing) || {};
  if (fc.mirrorOnMove === false) return false;
  const dir = state.walkDir >= 0 ? 1 : -1;                        // 最近一次移动方向
  return face === "left" ? dir > 0 : dir < 0;
}

export function captureGhostPixels(frame) {
  if (!frame || !state.GL.ok || !state.GL.renderer) return;
  // 生产路径不得做 GPU 回读：从 WebGL 画布 drawImage + getImageData 每帧都会强制
  // 一次 GPU→CPU 同步（实测 2~4ms/帧，走/跑状态几乎每帧都命中），偶发还会拖成
  // 几百毫秒的卡顿——它唯一的消费者是遥测/门禁的残影取证，用户侧没有功能收益。
  // 取证只在门禁（?gate）里跑；要看真实使用中的残影，用 --gate-* 复现。
  if (!state.GATE) return;
  if (!window.PetTelemetry || !window.PetTelemetry.ACTION_PROBE.test(state.state)) return;
  try {
    const tw = 64, th = 64;
    if (!state.ghostCvs) {
      state.ghostCvs = document.createElement("canvas");
      state.ghostCvs.width = tw; state.ghostCvs.height = th;
      state.ghostCtx = state.ghostCvs.getContext("2d", { willReadFrequently: true, alpha: true });
    }
    state.ghostCtx.clearRect(0, 0, tw, th);
    state.ghostCtx.drawImage(state.canvas, 0, 0, tw, th);
    frame.ghostPixels = state.ghostCtx.getImageData(0, 0, tw, th).data;
    frame.ghostSize = { width: tw, height: th };
  } catch { /* 探针失败不影响画面 */ }
}

/**
 * 首帧预热：shader 编译/链接 + 一次真实绘制 + 首张纹理上传。
 *
 * 实测第一次 renderer.render 会在驱动侧卡 300~400ms（ANGLE/Metal 链接程序、
 * 首张纹理上传、绘制管线首次压入）。它如果发生在「宠物已经登场之后」，
 * 用户看到的就是「先冻住一下再动」；挪到 boot 里、起循环之前做完，
 * 代价只是登场晚半拍，画面一出现就是满帧。
 */
export function warmupRender() {
  if (!state.GL || !state.GL.ok) return;
  const g = state.GL;
  const list = sprite() && sprite().frames ? sprite().frames[state.state] : null;
  const img = list && list.length ? list[0] : null;
  try {
    if (typeof g.renderer.compile === "function") g.renderer.compile(g.scene, g.camera);
    if (img) {
      g.U.uTexA.value = texOf(img);
      g.U.uTexB.value = g.U.uTexA.value;
      g.U.uTexPrev.value = g.U.uTexA.value;
    }
    g.renderer.render(g.scene, g.camera);
    g.renderer.clear();
  } catch (e) {
    console.warn("[pet] warmup 失败（不阻断启动）：", e);
  }
}


// 非循环动作播完后的去向：链上下一步 → 目录动作/原子状态，没链就回 spec.next。
// 单独抽出来是因为它现在可能被延后到「空拍」之后执行（见上面 LOCO_STATES）。
// 位移/手持状态之间的交接不插缝（dash→walk 是同一段移动，插了就变成每段冲刺后站一下）
const LOCO_STATES = new Set(["idle", "walk", "dash", "sleep", "drag", "drop"]);
// 空拍时长：内容可配 behaviors.transition.seamMs，再按节奏档位缩放（tempo.seam）
const seamBase = () => Number(state.config.behaviors && state.config.behaviors.transition
  && state.config.behaviors.transition.seamMs) || 150;
const seamMs = () => scaleMs(state.config, seamBase(), "seam");

function finishAction(from, now) {
  const spec = state.config.animations[from] || {};
  const head = state.BEH.chain.length ? state.BEH.chain[0] : null;
  let nxt = head || (spec.next || "idle");
  // v21 冲刺收尾：有未走完的路就交回 spec.next（配置单一真源，默认 walk），
  // 没目标才回 idle——不能再把 next 写死成 walk 让配置失效。
  if (from === "dash") nxt = state.ROAM.target ? (spec.next || "walk") : "idle";
  if (head) {
    if (from !== "dash") {
      const action = findActionByState(Array.isArray(state.config.actions) ? state.config.actions : [], nxt);
      if (action) {
        const r = act({
          source: "self", kind: "play", actionHint: action.id,
          state: nxt, chain: true, explicit: false, silent: true, instant: true,
        });
        if (r && r.ok) {
          state.BEH.chain.shift();
          if (nxt !== "idle" && Math.random() <= 0.45) {
            const arr = state.lines[nxt] || [];
            if (arr.length) sayIdle("solitude", () => pick(arr));
          }
          return;
        }
      }
    }
    state.BEH.chain.shift();
  }
  setState(nxt, { silent: nxt === "idle" || Math.random() > 0.45, speakKind: "solitude" });
  void now;
}

// 16 方向注视：只有带 look 帧的包（外部宠物 v2）才会命中。
// 条件：idle、感知开着、非减少动态、光标存在且够近，且不在对话/动作/星环/拖拽/
// 弹跳/空拍/冻结里；命中时用 look 行里最近的朝向帧替换 idle 帧。
// idle 相位仍照常推进（见 render），光标离开或方向失效后自然接回呼吸动画。
function gazeLook() {
  if (!state.awareOn || state.reducedMotion) return null;
  if (state.state !== "idle") return null;
  if (state.chatBeat || state.playingActionId) return null;
  // 星环展开/开合编排期间宠物被钉住，不叠注视帧（含收环动画阶段）。
  const ring = state.RING;
  if (ring && (ring.open || ring.phase === "arming" || ring.phase === "closing")) return null;
  if (state.P.dragging || state.P.bouncing || state.pressing) return null;
  if (state.BEH && state.BEH.seam) return null;
  if (state.NAV && state.NAV.frozen) return null;
  const looks = sprite() && sprite().looks;
  if (!Array.isArray(looks) || !looks.length) return null;
  const a = state.AWARE;
  if (!a || !a.has || !(a.prox >= GAZE_PROX_MIN)) return null;
  const cx = state.P.x + state.P.w * 0.5;
  const cy = state.P.y + state.P.h * 0.42;
  const index = pickLookIndex(looks, a.px - cx, a.py - cy);
  if (index < 0 || !looks[index] || !looks[index].img) return null;
  return { index, img: looks[index].img };
}

export function render(now, dt) {
  // v20 帧率无关：所有一阶低通用 follow(k)、衰减用 pow(base, s)。
  // 原来写死 0.18 / 0.12 / 0.09，60Hz 和 120Hz 屏幕的收敛时间差一倍。
  const s = clamp(dt / 16.67, 0.25, 3.6);
  const follow = (k) => 1 - Math.pow(1 - k, s);
  const spec = state.config.animations[state.state];
  const list = activeList();
  if (!list || !list.length) return;
  // v20 帧顺序核对：此刻的 phase/x/lean 必须等于 tick 里 render 之前记下的真值。
  // 若有任何一项被推迟到 render 之后才更新，这里就会不等，frameCoherent 变 false。
  const br = state.FEEL.beforeRender;
  if (br) {
    state.FEEL.checks++;
    const coherent = Math.abs(br.phase - state.GAIT.phase) < 0.0001 &&
                     Math.abs(br.x - state.P.x) < 0.01 &&
                     Math.abs(br.lean - state.POSE_S.lean) < 0.0001;
    if (!coherent) state.FEEL.mismatches++;
    state.FEEL.frameCoherent = state.FEEL.mismatches === 0;
  }
  const n = list.length;
  const frameMs = 1000 / (spec.fps || 12);
  // v17 取证：相位实际推进速率。若它偏离素材 fps，说明动画被动作语言拉伸了。
  let dph = state.GAIT.phase - (state.GAIT.lastSeenPhase ?? state.GAIT.phase);
  if (dph < -n / 2) dph += n;                    // 循环回绕
  state.GAIT.lastSeenPhase = state.GAIT.phase;
  const dSeen = now - (state.GAIT.lastSeenAt ?? now);
  state.GAIT.fpsEff = dSeen > 0 ? Math.max(0, dph) * 1000 / dSeen : 0;
  state.GAIT.lastSeenAt = now;
  // 相位累积（而不是 (now-stateStart)/frameMs）：播放速率由当前真实速度调制。
  // 停下前节奏跟着收、冲刺时略快，单帧最多推进 3 帧，掉帧也不会跳过半个动作。
  const elapsedMs = now - (state.GAIT.at || now);
  const pdt = elapsedMs / frameMs;
  state.GAIT.at = now;
  // 移动状态的相位由 stepWalk/stepDash 按「实际走过的距离」推进（锁相）；
  // 站定状态没有位移，才退回按时间播放 idle 呼吸、greet 这类动作。
  const moving = state.state === "walk" || state.state === "dash";
  // 逐帧时长路径：仅非位移状态、且时长数组与当前帧列表严格对齐时启用。
  // walk/dash 即使包上写了时长也保持位移锁相；没有时长的状态沿用原 fps/phase 逻辑。
  const durations = spec && spec.frameDurationsMs;
  if (!moving && isValidFrameDurations(durations, n)) {
    state.GAIT.durTime = advanceDurTime(state.GAIT.durTime, elapsedMs);
    const prev = state.GAIT.phase;
    state.GAIT.phase = phaseFromDurations(durations, state.GAIT.durTime, !!spec.loop).phase;
    const step = phaseStep(prev, state.GAIT.phase, n, !!spec.loop);
    state.GAIT.theta = (state.GAIT.theta + step / framesPerStroke(spec, n) * state.TAU) % (state.TAU * 1024);
  } else if (!moving) {
    const step = clamp(pdt, 0, 3);
    state.GAIT.phase += step * phaseRate(spec);
    state.GAIT.theta = (state.GAIT.theta + step / framesPerStroke(spec, n) * state.TAU) % (state.TAU * 1024);
  }
  let phase = Math.max(0, state.GAIT.phase);
  if (!spec.loop && phase >= n) {
    // 动作之间的「缝」：原子动作收尾不再同帧硬切到下一拍，先回 idle 站一拍
    // （behaviors.transition.seamMs，默认 150ms），再由 stepRoam 的 stepSeam() 开下一拍。
    // 走路/冲刺/拖拽这些位移状态不插缝——那是移动交接，插了就变成每段冲刺后站一下。
    if (state.BEH.seam) return;
    const from = state.state;
    if (!LOCO_STATES.has(from)) {
      state.BEH.seam = { at: now + seamMs(), run: () => finishAction(from, now) };
      setState("idle", { silent: true });
      return;
    }
    finishAction(from, now);
    return;
  }
  if (spec.loop) phase %= n;
  const idx = Math.min(n - 1, Math.floor(phase));
  const mix = Math.min(1, phase - idx);
  const nextIdx = spec.loop ? (idx + 1) % n : Math.min(n - 1, idx + 1);
  const flip = isFlipped();
  // 16 方向注视：只在 idle 且条件齐全时用 look 帧替换当前帧；idle 相位继续在后台推进。
  const gaze = gazeLook();
  const shown = gaze ? gaze.img : list[idx];
  // 注视期间画面由 look 帧决定，poseKey 也按 look 下标记，避免 idle 帧在后台推进时
  // 反复报「姿态变了」；方向切换时 poseKey 才变。
  const poseKey = gaze
    ? state.state + ":look:" + gaze.index + ":" + (flip ? 1 : 0)
    : state.state + ":" + idx + ":" + (flip ? 1 : 0);
  const poseChanged = poseKey !== state.lastPoseKey;
  if (poseChanged) state.lastPoseKey = poseKey;
  if (state.currentFrame) state.currentFrame.poseChanged = poseChanged;

  if (state.reducedMotion) { state.dragVel = state.dragTilt = state.poke = state.squash = state.pokeV = state.squashV = 0; }
  const walking = state.state === "walk";
  // v20：下面所有一阶低通 / 弹簧都按 dt 归一化，帧率无关。
  state.dragTilt += (state.dragVel - state.dragTilt) * follow(0.18);
  state.dragVel *= Math.pow(0.82, s);
  // 二阶弹簧：点一下是「压下去 → 弹回来」，不再是瞬间赋值 + 硬指数衰减
  state.pokeV = (state.pokeV - state.poke * 0.20 * s) * Math.pow(0.80, s);
  state.poke = clamp(state.poke + state.pokeV * s, -0.30, 1.20);
  state.squashV = (state.squashV - state.squash * 0.20 * s) * Math.pow(0.80, s);
  state.squash = clamp(state.squash + state.squashV * s, -0.30, 1.00);

  if (!state.GL.ok) { renderFlat(shown, flip); return; }

  const U = state.GL.U;
  U.uTexA.value = texOf(shown);
  U.uTexB.value = texOf(gaze ? shown : list[nextIdx]);
  state.SWIM.lastTex = U.uTexA.value;
  // v24：取消双帧 crossfade（两张不同姿态叠加=灰白鬼影，见 FRAG 注释）。
  // 切换瞬间只画新帧，柔化完全交给下面的 uEnter 缩放回弹。
  U.uXFade.value = 0;
  U.uTexPrev.value = U.uTexA.value;
  // 状态切换后 100ms 内 uEnter 由 1 二次缓出到 0：顶点轻微缩放回弹 + alpha 落定，
  // 这是现在唯一的切换柔化手段，平滑但不产生任何重影。
  const settleMs = (state.config.behaviors?.transition?.settleMs) || 100;
  const te = clamp((now - state.switchAt) / settleMs, 0, 1);
  U.uEnter.value = state.reducedMotion ? 0 : (1 - te) * (1 - te);
  // v32 对照：uMix 归零，只画当前帧。原来这里喂 phase 小数，让相邻两帧不同泳姿
  // 按 0..1 连续插值混合——两张轮廓同时存在，移动时就是用户看到的残影。
  // 光流 flow 被限制在几像素内，对姿态差异根本对不齐，混合等于把残影做实。
  U.uMix.value = 0;
  U.uFlip.value = flip ? 1 : 0;
  U.uTime.value = now / 1000;
  // 速度归一化形变已停用；相位只给帧计时/微动作/调试读取。
  const sw = swimCfg();
  // 相位仍用于帧计时、微动作与调试读取；它不再驱动程序化身体位移。
  const ph = state.GAIT.theta + (sw.pulsePhase ?? 0);
  U.uPhase.value = ph;
  // 2026-12：去掉所有待机/走路的亚像素程序化抖动：
  //   uBreath（呼吸缩放 ±1.4%）、uBob（上下起伏）、uWalk（下半身摆动）、
  //   uSecond（尾摆）都会让整只宠物出现 0.1~2px 的微动，叠在帧动画上像抖动。
  // 现在身体运动只来自帧素材本身；保留点击/拖拽/微动作/注视这些用户可感知的效果。
  U.uStretch.value = 0;
  U.uBreath.value = 0;
  U.uSquash.value = state.squash;
  U.uPoke.value = state.poke;
  // 倾斜只保留拖拽时的惯性反馈；走路前倾也归零（它同样造成下半身 0.1~1px 的位移）。
  U.uTilt.value = clamp(state.dragTilt / 10, -1, 1);
  U.uBob.value = 0;
  U.uWalk.value = 0;
  U.uLean.value = state.POSE_S.lean; U.uNod.value = state.POSE_S.nod;
  U.uShake.value = state.POSE_S.shake; U.uHop.value = state.POSE_S.hop;
  U.uPuff.value = state.POSE_S.puff; U.uWag.value = state.POSE_S.wag;
  U.uSpin.value = state.POSE_S.spin; U.uSquint.value = state.POSE_S.squint;
  U.uGlow.value = state.POSE_S.glow;
  U.uLightAmt.value = state.threeDOn ? 1 : 0;
  U.uRim.value = state.threeDOn ? 0.55 : 0;
  U.uDepth.value = state.threeDOn ? 1 : 0;
  // 情绪色彩默认关闭：冻结期 uMoodOn=0，片元着色器整段跳过，画面=v15
  const mp = moodParams();
  const moodActive = moodOn();
  U.uMoodOn.value = moodActive ? 1 : 0;
  U.uMoodWarm.value = mp.warm;
  U.uMoodEnergy.value = mp.energy;
  if (moodActive) {
    U.uGlow.value = state.POSE_S.glow + mp.glow;
    U.uRim.value = state.threeDOn ? 0.55 * mp.rim : 0;
  }
  U.uHover.value += ((state.stageEl.classList.contains("grab-hint") ? 1 : 0) - U.uHover.value) * follow(0.12);

  const tech = wantCfg("tech");
  const d = new Date();
  const hour = d.getHours() + d.getMinutes() / 60;
  const night = clamp((1 - Math.cos((hour - 13) / 12 * Math.PI)) / 2, 0, 1);
  U.uTech.value = state.techOn && !state.reducedMotion ? (tech.circuit ?? 1) : 0;
  U.uNight.value = state.techOn ? night * (tech.nightTint ?? 1) : 0;
  // 尾摆属于待机/走路亚像素抖动的一部分，关闭；tech 仍保留电路/夜色调。
  U.uSecond.value = 0;
  U.uProx.value = state.awareOn ? state.AWARE.prox : 0;
  U.uGaze.value.set(state.awareOn ? state.AWARE.gazeX : 0, state.awareOn ? -state.AWARE.gazeY : 0);

  state.parallax.x = clamp(state.parallax.x + (state.parallax.tx - state.parallax.x) * follow(0.08), -1, 1);
  state.parallax.y = clamp(state.parallax.y + (state.parallax.ty - state.parallax.y) * follow(0.08), -1, 1);
  U.uParallax.value.set(state.parallax.x, state.parallax.y);
  U.uLightDir.value.set(
    -0.45 + state.parallax.x * 0.45 + Math.sin(now / 2600) * 0.16 + (state.awareOn ? state.AWARE.gazeX * 0.30 : 0),
     0.62 + state.parallax.y * 0.22 + (state.awareOn ? -state.AWARE.gazeY * 0.18 : 0),
     0.65
  ).normalize();

  // 角度硬上限 ~12°，避免任何异常值把整个 plane 转到侧面压成一条线
  const wantRY = state.threeDOn ? clamp(state.parallax.x * 0.17 + (walking ? state.walkDir * 0.045 : 0) +
                  (state.awareOn ? state.AWARE.gazeX * 0.06 : 0), -0.22, 0.22) : 0;
  const wantRX = state.threeDOn ? clamp(-state.parallax.y * 0.10, -0.14, 0.14) : 0;
  // 基准角与微动作角分离，避免把 spin 累加进基准造成漂移
  state.GL._baseRY = (state.GL._baseRY || 0) + (wantRY - (state.GL._baseRY || 0)) * follow(0.09);
  state.GL._baseRX = (state.GL._baseRX || 0) + (wantRX - (state.GL._baseRX || 0)) * follow(0.09);
  state.GL.mesh.rotation.y = state.GL._baseRY + state.POSE_S.spin * 0.9;
  state.GL.mesh.rotation.x = state.GL._baseRX + state.POSE_S.nod * 0.05;

  // 抛掷离地时阴影缩小变淡，落地恢复 → 有「站在桌面上」的纵深
  const lift = state.P.bouncing ? Math.max(0, state.P.groundY - state.P.y) : 0;
  const k = Math.min(1, lift / 90);
  state.GL.shadowMat.uniforms.uOpacity.value = state.threeDOn ? 0.38 * (1 - k * 0.65) : 0;
  const sc = 1 - k * 0.35;
  state.GL.shadow.scale.set(sc, sc, 1);

  state.GL.renderer.clear();
  state.GL.renderer.render(state.GL.scene, state.GL.camera);
  // v22 视觉取证：直接读 WebGL drawing buffer 的真像素（不含气泡等 DOM 覆盖层），
  // 供 --gate-visual 判断「动画帧到底画成什么样」。只在取证请求时读一次，
  // 正常渲染零开销。readPixels 原点在左下，这里翻成图像习惯的左上。
  if (state.FEEL.grabRequest) {
    try {
      const gl = state.GL.renderer.getContext();
      // DPR=2 时 drawingBuffer 是 512×512，不能按逻辑 W/H=256 读（会只读到左下 1/4）。
      const bw = gl.drawingBufferWidth, bh = gl.drawingBufferHeight;
      const px = new Uint8Array(bw * bh * 4);
      gl.readPixels(0, 0, bw, bh, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const off = document.createElement("canvas");
      off.width = bw; off.height = bh;
      const oc = off.getContext("2d");
      const imgData = oc.createImageData(bw, bh);
      const row = bw * 4;
      for (let y = 0; y < bh; y++) {
        const src = (bh - 1 - y) * row, dst = y * row;
        for (let x = 0; x < row; x++) imgData.data[dst + x] = px[src + x];
      }
      oc.putImageData(imgData, 0, 0);
      state.FEEL.grabbed = off.toDataURL("image/png");
      // v28：顺手算像素统计，供运动画面门禁判断「角色完整 / 帧真在变」。
      // 只统计 alpha 主体占比与轻量 hash，开销可忽略（只在取证帧做）。
      let solid = 0, h = 2166136261;
      for (let i = 3; i < imgData.data.length; i += 4) {
        const a = imgData.data[i];
        if (a > 20) solid++;
        h = ((h ^ a) * 16777619) >>> 0;
      }
      state.FEEL.grabStats = { alphaRatio: solid / (bw * bh), hash: h };
    } catch (e) { state.FEEL.grabbed = "ERR:" + e.message; state.FEEL.grabStats = null; }
    state.FEEL.grabRequest = false;
  }
}

export function renderFlat(img, flip) {
  state.ctx2d.clearRect(0, 0, state.W, state.H);
  state.ctx2d.save();
  if (flip) { state.ctx2d.translate(state.W, 0); state.ctx2d.scale(-1, 1); }
  state.ctx2d.drawImage(img, 0, 0, state.W, state.H);
  state.ctx2d.restore();
}
